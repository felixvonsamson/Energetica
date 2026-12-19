#!.venv/bin/python
# Pyright flags a comparison with a literal the backend's type no longer has, such as a renamed checkpoint kind.
# pyright: reportUnnecessaryComparison=true
"""Fill a Workshop session with five bot players. See README.md beside this file.

.venv/bin/python scripts/workshop_bots/run.py setup                       # once: accounts and roster
.venv/bin/python scripts/workshop_bots/run.py live --plan blackout        # bots play while you facilitate
.venv/bin/python scripts/workshop_bots/run.py headless --plan blackout    # bots and a stand-in, no browser
"""

from __future__ import annotations

import argparse
import os
import random
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from api import Api, ApiError, Facilitator, LoginError, Plan
from energetica.workshop.facilities import FacilityId
from energetica.workshop.schemas import WorkshopSessionOut
from energetica.workshop.seasons import SEASONS, Season
from energetica.workshop.session import Checkpoint, Finished, Investment, NotStarted, Recap, TradingPeriod
from market import Ctx, PeriodView, read_period
from strategies import PERSONAS, STAND_IN, Prices, Strategy

HERE = Path(__file__).resolve().parent
PLANS = HERE / "plans"
SLUG = os.environ.get("ENERGETICA_INSTANCE_SLUG", "workshop-demo")
# Run from the repo root, like the local-development docs.
LOBBY_SERVICE_SOCKET = os.environ.get("ENERGETICA_LOBBY_SERVICE_SOCKET", ".energetica-dev/lobby-service.sock")

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}

_print_lock = threading.Lock()


def log(message: str) -> None:
    with _print_lock:
        print(f"{time.strftime('%H:%M:%S')} {message}", flush=True)


class History:
    """The public view of every settled period, read once each and shared by all bots."""

    def __init__(self, api: Api):
        self.api = api
        self.views: dict[tuple[int, Season], PeriodView] = {}
        self.lock = threading.Lock()

    def until(self, session: WorkshopSessionOut) -> list[PeriodView]:
        with self.lock:
            checkpoint = session.checkpoint
            current = 0 if isinstance(checkpoint, NotStarted | Finished) else checkpoint.round
            for round_number in range(1, current + 1):
                for season in SEASONS:
                    if (round_number, season) not in self.views:
                        view = read_period(self.api, round_number, season)
                        if view is not None:
                            self.views[(round_number, season)] = view
            return [self.views[key] for key in sorted(self.views, key=lambda k: (k[0], SEASONS.index(k[1])))]


class Bot:
    """One bot, in a seat named after its strategy, and the strategy that plays it."""

    def __init__(self, strategy: Strategy, *, code: str, live: bool):
        self.strategy = strategy
        self.name = strategy.name
        self.api = Api(strategy.name, code=code)
        self.live = live
        self.memory: dict[str, Any] = {}
        self.handled: set[Checkpoint] = set()
        self.notes_shown = 0

    def context(self, session: WorkshopSessionOut, checkpoint: Investment | TradingPeriod, history: History) -> Ctx:
        round_number = checkpoint.round
        recap = None
        if round_number > 1:
            try:
                recap = self.api.recap(round_number - 1)
            except ApiError:
                pass
        fuel = self.api.fuel()
        me = self.api.seat_id or next(p.seat_id for p in session.players if p.name == self.name)
        return Ctx(
            me=me,
            session=session,
            round=round_number,
            season=checkpoint.season if isinstance(checkpoint, TradingPeriod) else None,
            money=self.api.selection().money,
            fleet=self.api.fleet(),
            offered={f.id: f for f in self.api.facilities() if f.for_sale},
            # Only the fuels the bot's operating facilities burn: the server refuses an order for any other (#1512).
            fuel={line.fuel: line for line in fuel.fuels if line.burned},
            procurement=fuel.procurement,
            history=history.until(session),
            recap=recap,
            loan=self.api.loan(),
            memory=self.memory,
        )

    def pause(self, low: float, high: float) -> None:
        """Think like a person would, in live runs only."""
        if self.live:
            time.sleep(random.uniform(low, high))

    def handle(self, session: WorkshopSessionOut, history: History) -> None:
        """Act once on the session's current checkpoint."""
        checkpoint = session.checkpoint
        if checkpoint in self.handled or not isinstance(checkpoint, Investment | TradingPeriod):
            return
        self.handled.add(checkpoint)
        try:
            if isinstance(checkpoint, Investment):
                self.pause(5, 25)
                if self.moved_on(checkpoint):
                    return
                self.invest(session, checkpoint, history)
            else:
                self.pause(3, 15)
                if self.moved_on(checkpoint):
                    return
                self.trade(session, checkpoint, history)
        except ApiError as error:
            # Most often the facilitator closed the window before the bot was done.
            log(f"{self.name}: {error}")
        except httpx.TransportError as error:
            # A dropped connection on a request that is not safe to send again: the bot skips the rest of its turn.
            log(f"{self.name}: lost the connection: {error!r}")
        self.show_notes()

    def invest(self, session: WorkshopSessionOut, checkpoint: Investment, history: History) -> None:
        ctx = self.context(session, checkpoint, history)
        if self.api.vote().held:
            ballot = self.strategy.ballot(ctx)
            if ballot:
                self.api.cast_ballot(ballot)
                log(f"{self.name} votes {ballot}")
        if ctx.loan.available and self.strategy.wants_loan(ctx):
            self.api.take_loan()
            ctx.money += ctx.loan.amount
            log(f"{self.name} takes the {ctx.loan.amount / 1e6:.0f}M loan")
        picked: list[FacilityId] = []
        for facility in self.strategy.invest(ctx):
            try:
                self.api.select(facility)
            except ApiError as error:
                log(f"{self.name} cannot pick {facility}: {error}")
                break
            picked.append(facility)
            self.pause(0.5, 2)
        # Keyed by the plain string, so the log shows 'coal_burner' rather than the enum's repr.
        counts = {str(facility): picked.count(facility) for facility in dict.fromkeys(picked)}
        log(f"{self.name} picks {counts or 'nothing'} (cash {ctx.money / 1e6:.1f}M)")

    def moved_on(self, checkpoint: Checkpoint) -> bool:
        """Whether the session left ``checkpoint`` while the bot was thinking. Only live runs pause, so only they check.

        The next season's window accepts prices and fuel orders too, so a late write would land in the wrong season.
        """
        if not self.live or self.api.session().checkpoint == checkpoint:
            return False
        log(f"{self.name}: too slow, the session has moved on from {checkpoint}")
        return True

    def set_prices(self, prices: Prices, checkpoint: Checkpoint) -> None:
        for (facility, side), price in prices.items():
            if self.moved_on(checkpoint):
                return
            self.api.set_price(facility, side, price)
            self.pause(0.3, 1.5)
        if prices:
            log(f"{self.name} prices " + ", ".join(f"{f} {s} {p:g}" for (f, s), p in prices.items()))

    def trade(self, session: WorkshopSessionOut, checkpoint: TradingPeriod, history: History) -> None:
        ctx = self.context(session, checkpoint, history)
        self.set_prices(self.strategy.prices(ctx), checkpoint)
        if ctx.procurement == "manual" and not self.moved_on(checkpoint):
            for fuel, quantity in self.strategy.fuel_orders(ctx).items():
                self.api.set_fuel_order(fuel, quantity)
                need = ctx.fuel[fuel].season_need or 1
                log(
                    f"{self.name} orders {quantity / need:.0%} of its {fuel} need (holds "
                    f"{ctx.fuel[fuel].stock / need:.0%})"
                )
        if self.live:
            # Second thoughts partway through the window, unless the facilitator moves on first.
            remaining = session.phase_timer.remaining_seconds if session.phase_timer is not None else 60
            deadline = time.monotonic() + random.uniform(0.3, 0.6) * remaining
            while time.monotonic() < deadline:
                time.sleep(1)
                if self.api.session().checkpoint != checkpoint:
                    return
            self.set_prices(self.strategy.revise_prices(ctx), checkpoint)

    def show_notes(self) -> None:
        notes = self.memory.get("notes", [])
        for note in notes[self.notes_shown :]:
            log(f"   {self.name}: {note}")
        self.notes_shown = len(notes)


def load_plan(name: str | None) -> Plan | None:
    """The plan in plans/ or the JSON file ``name``, checked against the backend's lever and event models."""
    if name is None:
        return None
    path = Path(name) if Path(name).exists() else PLANS / f"{name}.json"
    return Plan.model_validate_json(path.read_text())


def make_bots(names: list[str], seed: int, facilitator: Facilitator, *, live: bool) -> list[Bot]:
    """
    A bot for each of ``names``, each in a seat named after it, which ``facilitator`` creates the first time. In a
    Run with teams, the bots are dealt out over the teams in turn.
    """
    strategies = {**PERSONAS, STAND_IN.name: STAND_IN}
    teams = facilitator.team_names()
    return [
        Bot(
            strategies[name](seed=seed),
            code=facilitator.seat_code(name, None if teams is None else teams[index % len(teams)]),
            live=live,
        )
        for index, name in enumerate(names)
    ]


def balance_summary(bots: list[Bot], round_count: int) -> None:
    """Each bot's operating income per season and its cash now, in millions."""
    for bot in bots:
        cash = bot.api.selection().money
        rounds = []
        for round_number in range(1, round_count + 1):
            try:
                sheet = bot.api.balance_sheet(round_number)
            except ApiError:
                continue
            cells = [f"{s.sheet.operating_income / 1e6:7.1f}" if s.sheet else "      -" for s in sheet.seasons]
            rounds.append(f"R{round_number}" + "".join(cells))
        log(f"{bot.name:9s} " + " |".join(rounds) + f" | cash {cash / 1e6:.1f}")


def scoreboard(api: Api) -> None:
    """The final scores and what they are made of, in millions."""
    log("player     score = operating profit - investments - carbon tax + residual value")
    for score in api.scoreboard().scores:
        parts = (score.score, score.operating_profit, score.investments, score.carbon_tax, score.residual_value)
        log(f"{score.name:9s} " + "".join(f"{part / 1e6:10.1f}" for part in parts))


# --- commands --------------------------------------------------------------------------------------------------


def setup(args: argparse.Namespace) -> None:
    """Create the facilitator's account and grant it the Run. Bots and players take seats instead (ADR-0012), which
    ``live`` and ``headless`` create through the facilitator.
    """
    remote = [
        f"{variable}={url}"
        for variable in ("ENERGETICA_LOBBY_URL", "ENERGETICA_APP_URL")
        if (url := os.environ.get(variable)) and urlparse(url).hostname not in LOCAL_HOSTS
    ]
    if remote:
        sys.exit(
            f"setup only works on a local Run, but {' and '.join(remote)}. It creates the facilitator's account "
            "through the local lobby service with the password <name>1234. On a deployed Run, pass the facilitator's "
            "password to the bots with ENERGETICA_FACILITATOR_PASSWORD or ENERGETICA_BOT_PASSWORDS."
        )
    # Only this command needs the backend.
    from energetica.identity.lobby_service_client import LobbyServiceClient  # noqa: PLC0415

    service = LobbyServiceClient.connect("workshop-bots", socket_path=Path(LOBBY_SERVICE_SOCKET))
    name = args.facilitator
    account = service.get_account_by_username(name)
    account_id = (
        account.account_id
        if account is not None
        else service.create_account(username=name, password=f"{name}1234").account_id
    )
    service.grant_facilitator(account_id, slug=SLUG)
    log(f"facilitator ready: {name}, with the password {name}1234")


def live(args: argparse.Namespace) -> None:
    """Enter the bots and play every checkpoint as the facilitator reaches it, until the session is over."""
    plan = load_plan(args.plan)
    # The facilitator creates the bots' seats, and the seat you play in.
    try:
        facilitator = Facilitator(args.facilitator)
    except LoginError as error:
        sys.exit(
            f"cannot log in as the facilitator {args.facilitator} to create the seats: {error}. Provide its password "
            "in ENERGETICA_BOT_PASSWORDS or ENERGETICA_FACILITATOR_PASSWORD."
        )
    bots = make_bots(args.bots.split(","), args.seed, facilitator, live=True)
    log(f"bots entered: {', '.join(bot.name for bot in bots)}")
    teams = facilitator.team_names()
    code = facilitator.seat_code(args.player, None if teams is None else teams[0])
    log(f"your seat, {args.player}, has the code {code}: open /app/seat/<code> on the Run")
    if plan is not None:
        # Once the session has started, some Rounds are locked and the server refuses the whole plan.
        if isinstance(facilitator.checkpoint(), NotStarted):
            facilitator.apply_plan(plan)
            log(f"applied the {args.plan} plan; check it on the console before you start")
        else:
            log(f"the session has started, so the {args.plan} plan is not applied again")
    history = History(bots[0].api)
    threads: dict[str, threading.Thread] = {}
    last_checkpoint = None
    while True:
        session = bots[0].api.session()
        checkpoint = session.checkpoint
        if checkpoint != last_checkpoint:
            log(f"== {checkpoint}")
            if isinstance(checkpoint, Recap | Finished):
                balance_summary(bots, session.round_count)
            last_checkpoint = checkpoint
        if isinstance(checkpoint, Finished):
            scoreboard(bots[0].api)
            return
        for bot in bots:
            thread = threads.get(bot.name)
            if thread is None or not thread.is_alive():
                threads[bot.name] = threading.Thread(target=bot.handle, args=(session, history), daemon=True)
                threads[bot.name].start()
        time.sleep(1)


def headless(args: argparse.Namespace) -> None:
    """Play a whole session at once: the bots, a stand-in for the human player, and the facilitator."""
    facilitator = Facilitator(args.facilitator)
    bots = make_bots([*args.bots.split(","), STAND_IN.name], args.seed, facilitator, live=False)
    plan = load_plan(args.plan)
    if plan is not None:
        facilitator.apply_plan(plan)
    history = History(facilitator)
    while True:
        session = facilitator.session()
        checkpoint = session.checkpoint
        if isinstance(checkpoint, Finished):
            break
        for bot in bots:
            bot.handle(session, history)
        if isinstance(checkpoint, TradingPeriod):
            facilitator.advance_to_next_checkpoint()
            view = read_period(facilitator, checkpoint.round, checkpoint.season)
            if view is not None:
                log(
                    f"-- R{view.round} {view.season}: mean price {view.mean_price:.0f}, peak must-serve "
                    f"{view.peak_must_serve / 1e6:.0f} MW{', BLACKOUT' if view.blackout else ''}"
                )
        else:
            facilitator.advance()
            if isinstance(checkpoint, Investment):
                time.sleep(1.5)  # the purchase happens just after the phase closes
                facilitator.advance()
            if isinstance(checkpoint, Recap):
                balance_summary(bots, session.round_count)
    scoreboard(facilitator)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("setup", "live", "headless"):
        command = commands.add_parser(name)
        command.add_argument("--facilitator", default="prof", help="the facilitator's username")
        if name == "live":
            command.add_argument("--player", default="player", help="the name of the seat you play in")
        if name != "setup":
            command.add_argument("--bots", default=",".join(PERSONAS), help="which personas to run")
            command.add_argument("--plan", help="a plan in plans/ (blackout, blackout-full-season) or a JSON file")
            command.add_argument("--seed", type=int, default=1, help="changes the random choices of the bots")
    args = parser.parse_args()
    commands_by_name: dict[str, Callable[[argparse.Namespace], None]] = {
        "setup": setup,
        "live": live,
        "headless": headless,
    }
    try:
        commands_by_name[args.command](args)
    except LoginError as error:
        sys.exit(str(error))
    except KeyboardInterrupt:
        sys.exit(130)


if __name__ == "__main__":
    main()
