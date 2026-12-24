"""The shared harness for tests of a Workshop session (#1612), which the ``harness`` fixture provides.

It gives a test a clock to move, a save to fail, one call to reach a checkpoint, a synchronous "settle now", and named
helpers that set up a starting position. Every method takes the session it acts on, so it works the same on a session
the test opened and on one an app opened from the harness's ``clock``.

Tests must not write the session's or a player's attributes themselves. When a test needs a starting position that no
helper gives, add a helper here. That keeps this module the only one that knows how the session holds its state.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, cast

import pytest

from energetica.identity.instance_config import InstanceConfig
from energetica.workshop import session as session_module
from energetica.workshop.facilities import FacilityId, Fuel
from energetica.workshop.fleet import OwnedFacility
from energetica.workshop.fuel import FuelPrice
from energetica.workshop.player import WorkshopPlayer
from energetica.workshop.round_plan import RoundPlan
from energetica.workshop.session import DEFAULT_ROUND_COUNT, Checkpoint, Finished, TradingPeriod, WorkshopSession

WORKSHOP_CONFIG = InstanceConfig.model_validate(
    {
        "name": "Workshop",
        "advertised": False,
        "starts_at": "2026-03-01T00:00:00Z",
        "run": {"mode": "workshop"},
    }
)


class Clock:
    """A clock the test moves by hand. Until it does, every phase stays open until the facilitator closes it."""

    def __init__(self) -> None:
        self.now = datetime(2026, 10, 4, 9, 0, tzinfo=timezone.utc)

    def __call__(self) -> datetime:
        return self.now

    def tick(self, **elapsed: float) -> None:
        """Move the clock forward by ``elapsed``, given as :class:`~datetime.timedelta` arguments."""
        self.now += timedelta(**elapsed)


class _PlayerView:
    """Reads a player's attributes from the session each time, so that a test holding it always sees the player as they
    are now, even if the session replaces the player's object. It cannot be written to.
    """

    __slots__ = ("_session", "_seat_id")

    def __init__(self, session: WorkshopSession, seat_id: int) -> None:
        self._session = session
        self._seat_id = seat_id

    def __getattr__(self, name: str) -> Any:
        return getattr(_player(self._session, self._seat_id), name)


def _player(session: WorkshopSession, seat_id: int) -> WorkshopPlayer:
    player = session.player(seat_id)
    assert player is not None, f"nobody has entered seat {seat_id}"
    return player


def enter(session: WorkshopSession, name: str, *, team: str | None = None) -> WorkshopPlayer:
    """Enter the seat named ``name``, creating it the first time, and return its player.

    Seats get ids in the order they are created, from 1. In a Run with teams, a seat created without a ``team`` goes on
    the team whose config lists ``name``.
    """
    seat = next((seat for seat in session.seats() if seat.name == name), None)
    if seat is None:
        if team is None and session.teams is not None:
            team = next(team.name for team in session.teams if name in team.members)
        seat = session.create_seat(name, team=team)
    return session.join(seat.seat_id)


class SessionHarness:
    """Drives Workshop sessions in one test. Get one from the ``harness`` fixture."""

    def __init__(self, path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.path = path
        """The file :meth:`open` saves the session to."""
        self.clock = Clock()
        """The clock of every session :meth:`open` returns."""
        self._monkeypatch = monkeypatch

    def open(self, *, round_count: int = DEFAULT_ROUND_COUNT) -> WorkshopSession:
        """Start a session of ``round_count`` Rounds or, if this harness has already started one, open it again from its
        file as a restart does.
        """
        return WorkshopSession.open(WORKSHOP_CONFIG, self.path, round_count=round_count, clock=self.clock)

    def fail_next_save(self) -> None:
        """Make the next save of a session raise ``OSError``. The saves after it work again."""
        real_write = session_module.write_atomically

        def failing_write(path: Path, text: str) -> None:
            self._monkeypatch.setattr(session_module, "write_atomically", real_write)
            raise OSError("disk full")

        self._monkeypatch.setattr(session_module, "write_atomically", failing_write)

    # --- moving the session on ------------------------------------------------------------------

    @staticmethod
    def settle_now(session: WorkshopSession) -> bool:
        """Do what the app's loop does once a phase has closed, and return whether a Trading period was settled.

        It takes the loop's four steps in the same order: buy any waiting selections, start settling, simulate, and
        finish settling. Like the loop, it does nothing while the phase is still open.
        ``test_settling_parity.py`` checks that the two agree.
        """
        session.buy_selections()
        job = session.start_settlement()
        if job is None:
            return False
        try:
            outcome = session.run_settlement(job)
        except BaseException:
            session.abandon_settlement(job)
            raise
        session.finish_settlement(job, outcome)
        return True

    @classmethod
    def close_and_settle(cls, session: WorkshopSession) -> None:
        """Settle the current Trading period, first closing its price-setting window if it is still open."""
        if session.price_setting_open():
            session.advance()
        assert cls.settle_now(session), "no Trading period was waiting to be settled"

    @classmethod
    def advance(cls, session: WorkshopSession) -> Checkpoint:
        """Move on to the next checkpoint as the facilitator does, and return it: close the phase if it is still open,
        wait for the app to settle it, and advance.
        """
        if session.investment_open() or session.price_setting_open():
            session.advance()
        cls.settle_now(session)
        return session.advance()

    @classmethod
    def advance_to(cls, session: WorkshopSession, checkpoint: Checkpoint) -> None:
        """Move the session on to ``checkpoint``, settling each Trading period on the way. A phase at ``checkpoint`` is
        left open.
        """
        start = session.checkpoint
        while session.checkpoint != checkpoint:
            assert not isinstance(session.checkpoint, Finished), f"{checkpoint!r} does not come after {start!r}"
            cls.advance(session)

    @classmethod
    def demand_amplitude(cls, session: WorkshopSession) -> float:
        """The demand amplitude the current Trading period is simulated with. This closes its price-setting window, and
        leaves the period waiting to be settled.
        """
        assert isinstance(session.checkpoint, TradingPeriod)
        if session.price_setting_open():
            session.advance()
        job = session.start_settlement()
        assert job is not None
        session.abandon_settlement(job)
        return job.demand_amplitude

    # --- the players ----------------------------------------------------------------------------

    @staticmethod
    def player(session: WorkshopSession, seat_id: int) -> WorkshopPlayer:
        """The player in seat ``seat_id``, to read from. It always shows the player as they are now, so a test that
        compares with an earlier value must keep the value rather than the player.
        """
        return cast(WorkshopPlayer, _PlayerView(session, _player(session, seat_id).seat_id))

    @classmethod
    def players(cls, session: WorkshopSession) -> list[WorkshopPlayer]:
        """Every player, in the order of their seats, each as :meth:`player` gives them."""
        return [cls.player(session, seat.seat_id) for seat in session.seats() if session.player(seat.seat_id)]

    # --- setting up a starting position ---------------------------------------------------------
    #
    # A position set here is not saved until the session's next change.

    @classmethod
    def enter(
        cls, session: WorkshopSession, name: str, *, team: str | None = None, cash: float | None = None
    ) -> WorkshopPlayer:
        """Enter the seat named ``name``, creating it the first time, and return its player as :meth:`player` does. They
        hold the starting budget unless ``cash`` is given.
        """
        seat_id = enter(session, name, team=team).seat_id
        if cash is not None:
            cls.set_cash(session, seat_id, cash)
        return cls.player(session, seat_id)

    @staticmethod
    def set_cash(session: WorkshopSession, seat_id: int, cash: float) -> None:
        """Give the player exactly ``cash``."""
        _player(session, seat_id).money = cash

    @staticmethod
    def set_owned_facilities(session: WorkshopSession, seat_id: int, owned: Iterable[OwnedFacility]) -> None:
        """Have the player own exactly ``owned``, without having paid for them."""
        _player(session, seat_id).owned_facilities = list(owned)

    @staticmethod
    def set_fuel_stock(session: WorkshopSession, seat_id: int, stock: dict[Fuel, float]) -> None:
        """Have the player hold exactly ``stock``, in kg of each fuel."""
        _player(session, seat_id).fuel_stock = dict(stock)

    @staticmethod
    def set_fuel_prices(session: WorkshopSession, prices: dict[Fuel, FuelPrice]) -> None:
        """Set each fuel's price in the current Trading period."""
        session.fuel_prices = dict(prices)

    @staticmethod
    def set_plans(session: WorkshopSession, plans: list[RoundPlan]) -> None:
        """Give the Rounds ``plans``, including ones the facilitator could not make."""
        session.plans = list(plans)

    @classmethod
    def keep_the_lights_on(cls, session: WorkshopSession) -> None:
        """In an Investment phase, have every player pick enough coal burners to meet the demand."""
        for player in cls.players(session):
            for _ in range(6):
                session.select(player.seat_id, FacilityId.COAL_BURNER)
