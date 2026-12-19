"""A Workshop Run's session: the facilitator-paced state machine and the state it carries (#994).

A session runs a configured number of Rounds. Each Round has one Investment phase, then four Trading
periods (spring, summer, autumn, winter), then a Recap. Each of those is a **checkpoint**: the
session sits at one until the facilitator advances it, however long that takes. There is no timeout
and no separate pause. The session also has a checkpoint before Round 1, while players
arrive, and one after the last Recap, when the session is over.

    NotStarted → [Investment → TradingPeriod ×4 → Recap] × round_count → Finished

The Investment phase and each Trading period's price-setting window also get a countdown, a
:class:`~energetica.workshop.phase_timer.PhaseTimer` (#996). It tells players how long they have, and
the facilitator can extend it. Running out of time closes the window but does not advance the session.
Players change their prices only while a price-setting window is open (#1002). Once it closes, the
Trading period is settled (#1003): its prices are recorded, and the engine in
:mod:`~energetica.workshop.trading` clears the days the Round's format simulates and pays each player.

If the grid goes down in a Trading period (a blackout, #1005), it comes back a day later with demand rationed, and the
Round goes on (#1286, :mod:`~energetica.workshop.blackout`). Each blackout is recorded with its Trading period and the
day and minute it happened, and each Trading period after it in the Round starts from the rationing it left. When the
Recap opens, each blackout in the Round costs every player a share of their operating profit for it.

A full season can take a minute to simulate, so settling happens in three steps (#1004).
:meth:`WorkshopSession.start_settlement` takes what the engine needs under the session's lock,
:meth:`WorkshopSession.run_settlement` runs the engine without holding it, reporting each day it has done, and
:meth:`WorkshopSession.finish_settlement` pays the players. The app runs the middle step in the background. The session
cannot advance while a period is being simulated. Paying the players also charges them for fuel (#1009) and saves the
period's :class:`~energetica.workshop.period_record.TradingPeriodRecord`, every settlement point it cleared, to its own
file in :attr:`WorkshopSession.records_dir`, for the period's review (#1007).

:class:`WorkshopSession` holds a Run's whole state: the current checkpoint, the Round count, the
Round plans and phase timers, the running phase's countdown, and the Run's single shared
Network. It is saved to a JSON file after
every change and reloaded from it on start, so a restart resumes the session where it was. This is
Workshop's own persistence. It shares nothing with the persistent world's model store or checkpoints
(#1049), and the file follows the shape of the session rather than of any persistent-world object.

Each Round has its own plan (#1190, :mod:`~energetica.workshop.round_plan`): its format, its fuel procurement and
its events. The facilitator edits any Round whose plan is not locked yet. Round 1's plan locks when the session starts,
and Round N+1's when Recap N opens, so the Recap can tell players what is coming. Which Rounds are locked follows from
the checkpoint, so it is not saved. The phase timers are not part of any plan: they apply to the next phase that
opens.

Fuel is priced and bought once per Trading period (#1009, :mod:`~energetica.workshop.fuel`). When a Trading
period opens, every fuel gets its price for the season, and under manual procurement each player's fuel order
starts from its default. Players change their orders while the price-setting window is open, and settling the
period charges for the fuel at the season's price.

An event planned for a Round (#1012, :mod:`~energetica.workshop.events`) fires when the Round's Investment phase
opens, and one planned for a season when that season's Trading period opens. The session keeps every event that
fired, and works out their effects from that list: the demand block's amplitude when a period is simulated, the
revenue tax when it is settled, the facility prices of the Round, and fuel shocks when a period opens.

Demand also grows from Round to Round (#1226, :mod:`~energetica.workshop.demand_growth`). When Recap N opens, the
session works out Round N+1's growth factor from the room's average operating profit per player in Round N, and keeps
it. A Round's amplitude is Round 1's times every factor up to it, before the events move it.

A Round whose plan turns on the carbon tax vote holds one in its Investment phase (#1014,
:mod:`~energetica.workshop.votes`). Players cast their ballots while the phase is open, and the vote is counted when
the session leaves it. The session keeps each vote's outcome and the ballots of the vote in progress, never a tally.
Once a vote passes, each Trading period settles the carbon tax (#1015, :mod:`~energetica.workshop.carbon_tax`).

Each player can take one loan per session in an Investment phase, and cancel it until the phase closes (#1225,
:mod:`~energetica.workshop.loan`). Its payments are taken as the Rounds after it start, and any still owed when the
session finishes.

The session ranks the players by their score all game (#1017, #1250, :mod:`~energetica.workshop.score`). It
counts the Rounds completed so far, so it changes as each Recap opens, and is final once the session is
:class:`Finished`. In a Run with teams, the facilitator can set each team's bonus multiplier on its score
at any time, for example to reward a quiz held outside the game.

The control room (#1289, :mod:`~energetica.workshop.control_room`) shows the whole room what the session has done so
far. The clearing prices it summarises come from each period's record, so the session keeps each period's summary once
worked out, from the record in memory as it settles or from the saved one the first time it is asked for.
"""

from __future__ import annotations

import json
import math
import random
import secrets
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Literal, NamedTuple

from pydantic import BaseModel, Field

from energetica.identity.instance_config import Team, WorkshopRun
from energetica.kernel.atomic_file import write_atomically
from energetica.workshop.blackout import Blackout, blackout_cost, rationing, round_blackouts
from energetica.workshop.carbon_tax import carbon_tax_rate, settle_carbon_tax
from energetica.workshop.control_room import (
    FUEL_HISTORY_POINTS,
    HISTORY_SEASONS,
    CapacityOutlook,
    CarbonTaxStatus,
    ControlRoom,
    DurationCurve,
    FuelQuote,
    PriceSummary,
    SeasonFigures,
    alarms,
    blackout_risk,
    price_summary,
    room_capacity,
    room_generation,
    room_prices,
    round_emissions,
)
from energetica.workshop.demand_block import (
    DEMAND_TIERS,
    PER_PLAYER_BASE_AMPLITUDE,
    national_demand_curve,
    round_one_amplitude,
)
from energetica.workshop.demand_growth import growth_factor, growth_through
from energetica.workshop.events import (
    FiredEvent,
    demand_factor,
    facility_price_factor,
    fuel_shocks,
    hydro_output_factor,
    revenue_tax_rate,
)
from energetica.workshop.facilities import CATALOG, FacilityId, Fuel, WorkshopFacility, session_price
from energetica.workshop.fleet import OwnedFacility, Purchase, is_operating, lifetime_left
from energetica.workshop.fuel import (
    CATALOG_FUEL_PRICES,
    FUEL_NAMES,
    FuelPrice,
    FuelProcurement,
    FuelPurchase,
    burned_fuels,
    capped_order,
    default_orders,
    fuel_price_history,
    next_fuel_price,
    season_need,
)
from energetica.workshop.game_error import WorkshopError, WorkshopErrorCode
from energetica.workshop.loan import LOAN_AMOUNT, LOAN_PAYMENT, Loan, payments_due
from energetica.workshop.network import WorkshopNetwork
from energetica.workshop.operating_profit import round_operating_profit
from energetica.workshop.period_record import TradingPeriodRecord
from energetica.workshop.phase_timer import PhaseTimer
from energetica.workshop.player import round_start_money
from energetica.workshop.prices import (
    PRICE_CEILING,
    PRICE_FLOOR,
    LockedPrices,
    MarketFacility,
    MarketPrices,
    PlayerQuotes,
    PriceSheet,
    PriceSide,
    is_storage,
    quoted,
)
from energetica.workshop.recap import WorkshopRecap, average_price, emissions, recap
from energetica.workshop.round_format import RoundFormat
from energetica.workshop.round_plan import (
    DEFAULT_PLAN,
    EventStatus,
    LeverChanges,
    PlannedEvent,
    RoundPlan,
    event_status,
    plans_from,
    still_valid,
    with_event,
    with_levers,
    without_event,
)
from energetica.workshop.score import Scoreboard, ranked, ranked_teams
from energetica.workshop.seasons import SEASONS, Season
from energetica.workshop.seats import SEAT_NAME_MAX_LENGTH, Seat, name_key, new_code, new_token, normalize_code
from energetica.workshop.setup import open_workshop_run
from energetica.workshop.storage import keep_what_fits
from energetica.workshop.trading import (
    Bidder,
    TradingOutcome,
    TradingResult,
    cleared_day_count,
    peak_demand_factor,
    simulate_trading_period,
)
from energetica.workshop.unlocks import (
    Unlock,
    available_facilities,
    format_lever_unlocks,
    invested,
    round_end_unlocks,
    unlock_thresholds,
)
from energetica.workshop.votes import CARBON_TAX_RATE, Ballot, VoteOutcome, carbon_tax_since, passes, vote_held
from energetica.workshop.weather import AverageOutput, capacity_factor, representative_weather, season_output

if TYPE_CHECKING:
    from energetica.identity.instance_config import InstanceConfig
    from energetica.workshop.player import WorkshopPlayer

# How many Rounds a session runs unless the facilitator chooses otherwise (#992). A placeholder, like
# every other Workshop magnitude.
DEFAULT_ROUND_COUNT = 3

# How many different weather seeds there are. The noise behind ``sim.renewables`` repeats after 256.
WEATHER_SEEDS = 256

# What is left of a fuel stock burned to the end, as a share of what was held, below which it counts as empty:
# spreading the stock over the clearings leaves a rounding error (#1010).
_EMPTY_STOCK = 1e-9

Clock = Callable[[], datetime]


def utc_now() -> datetime:
    """The current time in UTC: the clock a session times its phases with, unless a test gives another."""
    return datetime.now(timezone.utc)


class NotStarted(BaseModel):
    """Before Round 1: players are arriving and nothing is open yet."""

    model_config = {"frozen": True, "extra": "forbid"}
    kind: Literal["not_started"] = "not_started"


class Investment(BaseModel):
    """A Round's Investment phase, where players build facilities and buy fuel."""

    model_config = {"frozen": True, "extra": "forbid"}
    kind: Literal["investment"] = "investment"
    round: int = Field(ge=1)


class TradingPeriod(BaseModel):
    """One of a Round's four Trading periods, one per season."""

    model_config = {"frozen": True, "extra": "forbid"}
    kind: Literal["trading_period"] = "trading_period"
    round: int = Field(ge=1)
    season: Season


class Recap(BaseModel):
    """The close of a Round, telling the story of what happened in it."""

    model_config = {"frozen": True, "extra": "forbid"}
    kind: Literal["recap"] = "recap"
    round: int = Field(ge=1)


class Finished(BaseModel):
    """After the last Round's Recap. The session cannot advance any further."""

    model_config = {"frozen": True, "extra": "forbid"}
    kind: Literal["finished"] = "finished"


Checkpoint = Annotated[NotStarted | Investment | TradingPeriod | Recap | Finished, Field(discriminator="kind")]


class SessionFinishedError(WorkshopError):
    """Raised when advancing a session that is already :class:`Finished`."""

    code = WorkshopErrorCode.WORKSHOP_SESSION_FINISHED


class NotOnATeamError(WorkshopError):
    """Raised when creating a seat on no team in a Run with teams (#1384)."""

    code = WorkshopErrorCode.WORKSHOP_NOT_ON_A_TEAM


class NoSuchTeamError(WorkshopError):
    """
    Raised when naming a team the Run does not have, or any team in a Run without teams: for a bonus multiplier or
    a seat.
    """

    code = WorkshopErrorCode.WORKSHOP_NO_SUCH_TEAM


class NoSuchSeatError(WorkshopError):
    """Raised when entering a seat the Run does not have (ADR-0012)."""

    code = WorkshopErrorCode.WORKSHOP_NO_SUCH_SEAT
    status_code = 404


class SeatNameTakenError(WorkshopError):
    """Raised when creating a seat with the name of another, ignoring case (ADR-0012)."""

    code = WorkshopErrorCode.WORKSHOP_SEAT_NAME_TAKEN
    status_code = 409


class SavedWithAccountsError(ValueError):
    """
    Raised when opening a session saved before seats, whose players are accounts (ADR-0012). It is not converted:
    the Run has to start over.
    """


class InvestmentClosedError(WorkshopError):
    """Raised when changing a selection while no Investment phase is open (#999)."""

    code = WorkshopErrorCode.WORKSHOP_INVESTMENT_CLOSED


class FacilityNotOfferedError(WorkshopError):
    """Raised when selecting a facility the session does not offer yet (#999)."""

    code = WorkshopErrorCode.WORKSHOP_FACILITY_NOT_OFFERED


class NotEnoughMoneyError(WorkshopError):
    """Raised when a selection would cost more than the player has (#999)."""

    code = WorkshopErrorCode.WORKSHOP_NOT_ENOUGH_MONEY


class FacilityLimitReachedError(WorkshopError):
    """Raised when selecting a facility the player already has as many of as it allows (#1223)."""

    code = WorkshopErrorCode.WORKSHOP_FACILITY_LIMIT_REACHED


class NotSelectedError(WorkshopError):
    """Raised when removing a facility that is not in the player's selection (#999)."""

    code = WorkshopErrorCode.WORKSHOP_NOT_SELECTED


class NoPhaseRunningError(WorkshopError):
    """Raised when extending a phase while none is open: the checkpoint is not timed, or its time is up."""

    code = WorkshopErrorCode.WORKSHOP_NO_PHASE_RUNNING


class NoMarketPricesError(WorkshopError):
    """Raised when reading the room's prices for a Trading period that has not started (#1299)."""

    code = WorkshopErrorCode.WORKSHOP_NO_MARKET_PRICES
    status_code = 404


class PriceSettingClosedError(WorkshopError):
    """Raised when changing a price while no price-setting window is open (#1002)."""

    code = WorkshopErrorCode.WORKSHOP_PRICE_SETTING_CLOSED


class PriceBelowFloorError(WorkshopError):
    """Raised when a price is below Workshop's price floor, or is not a finite number (#1002)."""

    code = WorkshopErrorCode.WORKSHOP_PRICE_BELOW_FLOOR


class PriceAboveCeilingError(WorkshopError):
    """Raised when a price is above Workshop's price ceiling (#1221)."""

    code = WorkshopErrorCode.WORKSHOP_PRICE_ABOVE_CEILING


class NotStorageError(WorkshopError):
    """Raised when setting a buy price for a facility that is not storage (#1002)."""

    code = WorkshopErrorCode.WORKSHOP_NOT_STORAGE


class FuelNotManualError(WorkshopError):
    """Raised when ordering fuel while fuel procurement is automatic (#1009)."""

    code = WorkshopErrorCode.WORKSHOP_FUEL_NOT_MANUAL


class FuelNotBurnedError(WorkshopError):
    """Raised when ordering a fuel none of the player's operating facilities burn (#1009)."""

    code = WorkshopErrorCode.WORKSHOP_FUEL_NOT_BURNED


class InvalidFuelQuantityError(WorkshopError):
    """Raised when a fuel order is negative or not a finite number (#1009)."""

    code = WorkshopErrorCode.WORKSHOP_INVALID_FUEL_QUANTITY


class NoSuchRoundError(WorkshopError):
    """Raised when editing the plan of a Round the session does not have (#1190)."""

    code = WorkshopErrorCode.WORKSHOP_NO_SUCH_ROUND
    status_code = 404


class RoundLockedError(WorkshopError):
    """Raised when editing the plan of a Round that is locked (#1190)."""

    code = WorkshopErrorCode.WORKSHOP_ROUND_LOCKED


class NoEventsInRoundOneError(WorkshopError):
    """Raised when planning an event for Round 1, which holds none: no Recap comes before it to tell of it (#1190)."""

    code = WorkshopErrorCode.WORKSHOP_NO_EVENTS_IN_ROUND_ONE


class NoVoteError(WorkshopError):
    """Raised when casting a ballot in a Round that holds no vote (#1014)."""

    code = WorkshopErrorCode.WORKSHOP_NO_VOTE


class NoVoteInRoundOneError(WorkshopError):
    """Raised when proposing a vote for Round 1: no Recap comes before it to announce the vote (#1014)."""

    code = WorkshopErrorCode.WORKSHOP_NO_VOTE_IN_ROUND_ONE


class CarbonTaxPassedError(WorkshopError):
    """Raised when proposing a carbon tax once one has passed: it is in force for good (#1014)."""

    code = WorkshopErrorCode.WORKSHOP_CARBON_TAX_PASSED


class RecapNotOpenError(WorkshopError):
    """Raised when reading the Recap of a Round whose Recap has not opened yet (#1013)."""

    code = WorkshopErrorCode.WORKSHOP_RECAP_NOT_OPEN


class SettlementRunningError(WorkshopError):
    """Raised when advancing while the Trading period is being simulated (#1004)."""

    code = WorkshopErrorCode.WORKSHOP_SETTLEMENT_RUNNING


class LoanLastRoundError(WorkshopError):
    """Raised when taking the loan in the last Round, which leaves no Round to pay it back in (#1225)."""

    code = WorkshopErrorCode.WORKSHOP_LOAN_LAST_ROUND


class LoanTakenError(WorkshopError):
    """Raised when taking the loan a second time (#1225)."""

    code = WorkshopErrorCode.WORKSHOP_LOAN_TAKEN


class NoLoanError(WorkshopError):
    """Raised when cancelling the loan of a player who has not taken it (#1225)."""

    code = WorkshopErrorCode.WORKSHOP_NO_LOAN


class LoanFinalError(WorkshopError):
    """Raised when cancelling a loan taken in an earlier Investment phase, which is final (#1225)."""

    code = WorkshopErrorCode.WORKSHOP_LOAN_FINAL


class LoanNeededError(WorkshopError):
    """Raised when cancelling the loan while the player's selection costs more than their cash without it (#1247)."""

    code = WorkshopErrorCode.WORKSHOP_LOAN_NEEDED


class LastRecapOpenError(WorkshopError):
    """Raised when adding a Round once the last Round's Recap has opened, which shows the final scores (#1298)."""

    code = WorkshopErrorCode.WORKSHOP_LAST_RECAP_OPEN


class SettlementCancelledError(Exception):
    """Raised by :meth:`WorkshopSession.run_settlement` when its job is cancelled, such as when the app stops."""


def next_checkpoint(checkpoint: Checkpoint, *, round_count: int) -> Checkpoint:
    """The checkpoint that follows ``checkpoint`` in a session of ``round_count`` Rounds."""
    match checkpoint:
        case NotStarted():
            return Investment(round=1)
        case Investment(round=round_number):
            return TradingPeriod(round=round_number, season=SEASONS[0])
        case TradingPeriod(round=round_number, season=season) if season != SEASONS[-1]:
            return TradingPeriod(round=round_number, season=SEASONS[SEASONS.index(season) + 1])
        case TradingPeriod(round=round_number):
            return Recap(round=round_number)
        case Recap(round=round_number) if round_number < round_count:
            return Investment(round=round_number + 1)
        case Recap():
            return Finished()
        case Finished():
            raise SessionFinishedError("the session is over")


def locked_rounds(checkpoint: Checkpoint, *, round_count: int) -> int:
    """How many Rounds have a locked plan at ``checkpoint``: Rounds 1 to the number returned (#1190).

    Round 1 locks when the session starts, and each later Round when the Recap before it opens.
    """
    match checkpoint:
        case NotStarted():
            return 0
        case Investment(round=round_number) | TradingPeriod(round=round_number):
            return round_number
        case Recap(round=round_number):
            return min(round_number + 1, round_count)
        case Finished():
            return round_count


def recap_open(checkpoint: Checkpoint, round_number: int) -> bool:
    """Whether Round ``round_number``'s Recap has opened at ``checkpoint`` (#1013)."""
    match checkpoint:
        case NotStarted():
            return False
        case Investment(round=current) | TradingPeriod(round=current):
            return current > round_number
        case Recap(round=current):
            return current >= round_number
        case Finished():
            return True


def _period_key(period: TradingPeriod | LockedPrices) -> tuple[int, int]:
    """Sorts Trading periods into the order they are played in."""
    return period.round, SEASONS.index(period.season)


def completed_rounds(checkpoint: Checkpoint, *, round_count: int) -> int:
    """How many Rounds are completed at ``checkpoint``: a Round is once its Recap opens (#1250)."""
    match checkpoint:
        case NotStarted():
            return 0
        case Investment(round=current) | TradingPeriod(round=current):
            return current - 1
        case Recap(round=current):
            return current
        case Finished():
            return round_count


class PhaseTimers(BaseModel):
    """How long each timed phase is open when it starts (#986). The facilitator changes them at any time, and a change
    applies to the next phase that opens. They belong to the session, not to any Round's plan.
    """

    model_config = {"frozen": True, "extra": "forbid"}

    investment_minutes: int = Field(default=8, ge=1)
    price_setting_minutes: int = Field(default=5, ge=1)


def phase_duration(checkpoint: Checkpoint, timers: PhaseTimers) -> timedelta | None:
    """How long the phase opened at ``checkpoint`` runs, or ``None`` if that checkpoint is not timed.

    A Trading period's timer is its price-setting window.
    """
    match checkpoint:
        case Investment():
            return timedelta(minutes=timers.investment_minutes)
        case TradingPeriod():
            return timedelta(minutes=timers.price_setting_minutes)
        case _:
            return None


@dataclass(frozen=True, slots=True)
class SettlementProgress:
    """How far the simulation of a Trading period has got (#1004)."""

    period: TradingPeriod
    days_done: int
    days_total: int


@dataclass(frozen=True, slots=True)
class SettlementJob:
    """What the engine needs to simulate one Trading period, taken from the session when it starts."""

    period: TradingPeriod
    bidders: list[Bidder]
    round_format: RoundFormat
    demand_amplitude: float
    """The amplitude the period is simulated with, after the events that move it."""
    base_demand_amplitude: float
    """The session's Round-1 amplitude, before any growth or event, kept once the period is settled."""
    weather_seed: int
    rationing: float = 1.0
    """What demand starts the period at, after the blackouts earlier in its Round (#1286)."""
    hydro_output: float = 1.0
    """What every dam's output is multiplied by, after the events that move it: less than 1 in a drought."""
    # Set to stop the simulation after the day it is on.
    cancelled: threading.Event = field(default_factory=threading.Event)


class EventsView(NamedTuple):
    """The events fired, and what the climate suggestion goes on, for the facilitator (#1012)."""

    fired: list[FiredEvent]
    emissions: float
    """The CO₂ every player has emitted so far, in kg."""
    players: int


class PlansView(NamedTuple):
    """Every Round's plan and which are locked, for the facilitator (#1190)."""

    plans: list[RoundPlan]
    locked_rounds: int
    """Rounds 1 to this one are locked."""
    statuses: list[list[tuple[PlannedEvent, EventStatus]]]
    """Each Round's planned events, each with whether it fired, was skipped, or is still to come."""
    fired: list[FiredEvent]
    """Every event that fired in the session, in order."""


class UnlockProgress(NamedTuple):
    """How far each technology is from unlocking its upgrade, for the facilitator (#1011)."""

    thresholds: dict[FacilityId, float]
    """The spend on each base tier that unlocks its upgrade, with the players the session has now."""
    invested: dict[FacilityId, float]
    """The money every player has spent on each base tier so far."""
    unlocks: list[Unlock]
    """Every facility unlocked so far, in order."""


#: How many Trading-period records the session keeps in memory once read.
LOADED_RECORDS = 3


class _SavedPlayer(BaseModel):
    seat_id: int
    name: str
    team: str | None
    money: float
    owned_facilities: list[OwnedFacility]
    purchases: list[Purchase]
    selection: list[FacilityId]
    stored_energy: dict[FacilityId, float]
    prices: PriceSheet
    locked_prices: list[LockedPrices]
    trading_results: list[TradingResult]
    fuel_stock: dict[Fuel, float]
    fuel_order: dict[Fuel, float]
    # None for a session saved before loans (#1225).
    loan: Loan | None = None


#: The version of the saved session's shape. A file without one was saved before seats, with accounts (ADR-0012).
STATE_VERSION = 2


class _SavedSession(BaseModel):
    """The JSON file a session is saved to."""

    model_config = {"extra": "forbid"}

    version: Literal[2]
    # A random id that tells this session apart from any earlier one of the same Run, whose seat ids it reuses.
    session_id: str
    seats: list[Seat]
    # The id the next seat gets. Ids are never reused, so this is not worked out from the seats.
    next_seat_id: int = Field(ge=1)
    checkpoint: Checkpoint
    round_count: int = Field(ge=1)
    # None for a session saved before Rounds could be added (#1298): its prices follow its Round count.
    price_round_count: int | None = Field(default=None, ge=1)
    timers: PhaseTimers
    phase_timer: PhaseTimer | None
    players: list[_SavedPlayer]
    weather_seed: int
    demand_amplitude: float | None
    settled_period: TradingPeriod | None
    blackouts: list[Blackout]
    recorded_periods: list[TradingPeriod]
    fuel_prices: dict[Fuel, FuelPrice]
    unlocks: list[Unlock]
    plans: list[RoundPlan]
    fired_events: list[FiredEvent]
    # Empty for a session saved before peak demand was kept (#1013).
    peak_demand: dict[int, float] = {}
    # Empty for a session saved before votes (#1014).
    ballots: dict[int, Ballot] = {}
    vote_outcomes: list[VoteOutcome] = []
    demand_growth: dict[int, float]
    # Each team's bonus multiplier, by team name. Empty for a session saved before bonus multipliers.
    bonus_multipliers: dict[str, float] = {}


class WorkshopSession:
    """A Workshop Run's whole state, saved to ``path`` after every change.

    Open one per Run with :meth:`open` and keep it for the life of the process. Opening it twice
    against the same file gives two objects that each overwrite the other's saves.
    """

    def __init__(
        self,
        *,
        network: WorkshopNetwork,
        path: Path,
        checkpoint: Checkpoint,
        round_count: int,
        session_id: str | None = None,
        seats: list[Seat] | None = None,
        next_seat_id: int = 1,
        price_round_count: int | None = None,
        plans: list[RoundPlan] | None = None,
        timers: PhaseTimers | None = None,
        phase_timer: PhaseTimer | None = None,
        weather_seed: int | None = None,
        demand_amplitude: float | None = None,
        settled_period: TradingPeriod | None = None,
        blackouts: list[Blackout] | None = None,
        recorded_periods: list[TradingPeriod] | None = None,
        fuel_prices: dict[Fuel, FuelPrice] | None = None,
        unlocks: list[Unlock] | None = None,
        fired_events: list[FiredEvent] | None = None,
        peak_demand: dict[int, float] | None = None,
        ballots: dict[int, Ballot] | None = None,
        vote_outcomes: list[VoteOutcome] | None = None,
        demand_growth: dict[int, float] | None = None,
        teams: list[Team] | None = None,
        bonus_multipliers: dict[str, float] | None = None,
        clock: Clock = utc_now,
    ) -> None:
        if round_count < 1:
            raise ValueError(f"a session needs at least one Round, not {round_count}")
        self.network = network
        self.session_id = uuid.uuid4().hex if session_id is None else session_id
        # The Run's seats by id, in the order they were created (ADR-0012). A seat gets a player in the network the
        # first time someone enters it. Never changed in place, only replaced, so lookups can read it without the lock.
        self._seats: dict[int, Seat] = {} if seats is None else {seat.seat_id: seat for seat in seats}
        self._next_seat_id = next_seat_id
        # The Run's teams from its config (#1384), or None for a Run without teams. Read when the session opens. Only
        # their names count: each seat names its own team.
        self.teams = teams
        # Each team's bonus multiplier on its score, by team name, as the facilitator set it. A team left out is
        # multiplied by 1.
        self.bonus_multipliers = {} if bonus_multipliers is None else bonus_multipliers
        self.path = path
        self.checkpoint: Checkpoint = checkpoint
        self.round_count = round_count
        # The Round count the facility prices are set for (#1306): the count the session started with. Prices are fixed
        # for the whole session, so a Round added once it has started leaves them alone (#1298).
        self.price_round_count = round_count if price_round_count is None else price_round_count
        # One plan per Round, in order (#1190). A new session copies them from the default plan.
        # An event the catalog no longer allows, such as one of an event or severity since removed, is dropped, so it
        # never blocks an advance.
        plans = plans_from(DEFAULT_PLAN, round_count=round_count) if plans is None else plans
        if len(plans) != round_count:
            raise ValueError(f"a session of {round_count} Rounds needs as many plans, not {len(plans)}")
        self.plans = [
            plan.model_copy(update={"events": [event for event in plan.events if still_valid(event)]}) for plan in plans
        ]
        self.timers = PhaseTimers() if timers is None else timers
        self.phase_timer = phase_timer
        # The random seed of the Run's weather, which the renewables' output follows (#1003).
        self.weather_seed = random.randrange(WEATHER_SEEDS) if weather_seed is None else weather_seed
        # The demand block's Round-1 amplitude, in W. Set from the headcount when the first Trading period settles,
        # and kept for the rest of the session. Demand growth (#1226) and events (#1012) move it from there.
        self.demand_amplitude = demand_amplitude
        # Each Round's demand growth factor, by Round, from Round 2 on. Set when the Recap before it opens (#1226).
        self.demand_growth = {} if demand_growth is None else demand_growth
        # The last Trading period settled, so that none is settled twice.
        self.settled_period = settled_period
        # Every Trading period the grid went down in, in order (#1005).
        self.blackouts = [] if blackouts is None else blackouts
        # Every settled Trading period whose record is saved, in order (#1007). A file in the records folder
        # that is not listed here, such as one left by an earlier Run, is never read.
        self.recorded_periods = [] if recorded_periods is None else recorded_periods
        # Each fuel's price in the current Trading period, set when it opens (#1009). Empty before the first one.
        self.fuel_prices = {} if fuel_prices is None else fuel_prices
        # Every facility unlocked so far, in order (#1011). Kept rather than worked out again from the purchases,
        # since the threshold moves with the headcount, and an unlock that has been announced must stay.
        self.unlocks = [] if unlocks is None else unlocks
        # Every event that fired, in order (#1012). Their effects are worked out from this list.
        self.fired_events = [] if fired_events is None else fired_events
        # Each Round's peak demand, in W: the most the market cleared at one settlement point of its Trading periods,
        # overwritten whenever a period clears more (#1013). A Round no period has cleared in is left out.
        self.peak_demand = {} if peak_demand is None else peak_demand
        # Each player's ballot in the vote in progress, by seat id (#1014). Emptied when the vote is counted.
        self.ballots: dict[int, Ballot] = {} if ballots is None else ballots
        # Every vote's outcome, in order (#1014).
        self.vote_outcomes = [] if vote_outcomes is None else vote_outcomes
        # The records read most recently, newest last. A full season's record takes about half a second to
        # read and a hundred megabytes to hold, so a few are kept for the pages reviewing them.
        self._loaded_records: dict[TradingPeriod, TradingPeriodRecord] = {}
        # Requests read records on worker threads. Apart from the session's lock, so reading a record
        # never holds up a change to the session.
        self._records_lock = threading.Lock()
        # What each settled Trading period's clearing prices looked like, for the control room (#1289). Worked out once
        # per period, as it settles or from its record the first time it is asked for, since a record is slow to read.
        # None for a period whose record has no settled price, or that has no record.
        self._price_summaries: dict[TradingPeriod, PriceSummary | None] = {}
        # Held while a summary is worked out from a record, so that pages opening together read each record once.
        self._summaries_lock = threading.Lock()
        # How far the Trading period being simulated has got, or None if none is. Not saved: a period
        # whose simulation a restart cut short is simulated again from the start.
        self.settlement: SettlementProgress | None = None
        self.clock = clock
        # Makes each change and the save that follows it one step, so two requests can neither
        # advance from the same checkpoint nor save over each other's change.
        self._lock = threading.Lock()

    @classmethod
    def open(
        cls,
        config: InstanceConfig,
        path: Path,
        *,
        round_count: int = DEFAULT_ROUND_COUNT,
        clock: Clock = utc_now,
    ) -> WorkshopSession:
        """Reload the session saved at ``path``, or start a new one there if there is none.

        ``round_count`` applies only to a new session; a reloaded one keeps the count it was saved
        with. A file that exists but cannot be read raises ``ValueError`` rather than starting over,
        since starting over would discard a running session. Like :func:`open_workshop_run`, this
        raises :class:`~energetica.workshop.setup.NotAWorkshopRunError` unless ``config`` is a
        Workshop Run. ``clock`` gives the current time that phase timers count from.
        """
        network = open_workshop_run(config)
        teams = config.run.teams if isinstance(config.run, WorkshopRun) else None
        if not path.exists():
            session = cls(
                network=network,
                path=path,
                checkpoint=NotStarted(),
                round_count=round_count,
                teams=teams,
                clock=clock,
            )
            session._save(session.checkpoint, session.phase_timer)
            return session
        text = path.read_text(encoding="utf-8")
        _refuse_saved_with_accounts(text, path)
        saved = _SavedSession.model_validate_json(text)
        for player in saved.players:
            network.restore(
                seat_id=player.seat_id,
                name=player.name,
                team=player.team,
                money=player.money,
                owned_facilities=player.owned_facilities,
                purchases=player.purchases,
                selection=player.selection,
                stored_energy=player.stored_energy,
                prices=player.prices,
                locked_prices=player.locked_prices,
                trading_results=player.trading_results,
                fuel_stock=player.fuel_stock,
                fuel_order=player.fuel_order,
                loan=player.loan,
            )
        return cls(
            network=network,
            path=path,
            checkpoint=saved.checkpoint,
            round_count=saved.round_count,
            session_id=saved.session_id,
            seats=saved.seats,
            next_seat_id=saved.next_seat_id,
            price_round_count=saved.price_round_count,
            plans=saved.plans,
            timers=saved.timers,
            phase_timer=saved.phase_timer,
            weather_seed=saved.weather_seed,
            demand_amplitude=saved.demand_amplitude,
            settled_period=saved.settled_period,
            blackouts=saved.blackouts,
            recorded_periods=saved.recorded_periods,
            fuel_prices=saved.fuel_prices,
            unlocks=saved.unlocks,
            fired_events=saved.fired_events,
            peak_demand=saved.peak_demand,
            ballots=saved.ballots,
            vote_outcomes=saved.vote_outcomes,
            demand_growth=saved.demand_growth,
            teams=teams,
            bonus_multipliers=saved.bonus_multipliers,
            clock=clock,
        )

    @property
    def records_dir(self) -> Path:
        """The folder each settled Trading period's record is saved in, beside the session file."""
        return self.path.parent / f"{self.path.stem}_periods"

    def record_path(self, period: TradingPeriod) -> Path:
        """Where ``period``'s record is saved."""
        return self.records_dir / f"round-{period.round}-{period.season}.npz"

    def period_record(self, period: TradingPeriod) -> TradingPeriodRecord | None:
        """What ``period`` did at each settlement point, or None if it has no record: it has not been settled,
        or was settled before records were kept.
        """
        if period not in self.recorded_periods:
            return None
        with self._records_lock:
            loaded = self._loaded_records
            record = loaded.pop(period, None)
            if record is None:
                record = TradingPeriodRecord.load(self.record_path(period))
                while len(loaded) >= LOADED_RECORDS:
                    del loaded[next(iter(loaded))]
            loaded[period] = record
            return record

    def player(self, seat_id: int) -> WorkshopPlayer | None:
        """The seat's player, or ``None`` if nobody has entered the seat yet."""
        return self.network.members.get(seat_id)

    def seats(self) -> list[Seat]:
        """The Run's seats, in the order they were created."""
        return list(self._seats.values())

    def seat(self, seat_id: int) -> Seat | None:
        """The seat with ``seat_id``, or None if the Run has none."""
        return self._seats.get(seat_id)

    def seat_by_code(self, typed: str) -> Seat | None:
        """The seat whose code ``typed`` is, however it was typed, or None if no seat has it."""
        code = normalize_code(typed)
        if code is None:
            return None
        return next((seat for seat in self._seats.values() if seat.code == code), None)

    def seat_by_token(self, token: str) -> Seat | None:
        """The seat whose cookie holds ``token``, or None if no seat's does."""
        return next((seat for seat in self._seats.values() if secrets.compare_digest(seat.token, token)), None)

    def create_seat(self, name: str, *, team: str | None = None) -> Seat:
        """
        Create a seat named ``name`` on ``team``, with a new code, and give it the next id. Nobody is in it yet.

        Raises :class:`SeatNameTakenError` if another seat has the name, ignoring case, and ``ValueError`` if the name
        is blank or too long. In a Run with teams the seat must be on one of them, or this raises
        :class:`NotOnATeamError`, and naming a team the Run does not have raises :class:`NoSuchTeamError`.
        """
        name = name.strip()
        if not name or len(name) > SEAT_NAME_MAX_LENGTH:
            raise ValueError(f"a seat's name must hold more than spaces, and at most {SEAT_NAME_MAX_LENGTH} characters")
        with self._lock:
            if any(name_key(seat.name) == name_key(name) for seat in self._seats.values()):
                raise SeatNameTakenError(f"a seat is already named {name!r}")
            team_names = None if self.teams is None else {team.name for team in self.teams}
            if team is None and team_names is not None:
                raise NotOnATeamError(f"the seat {name!r} needs a team, since the Run has teams")
            if team is not None and (team_names is None or team not in team_names):
                raise NoSuchTeamError(f"the Run has no team named {team!r}")
            codes = {seat.code for seat in self._seats.values()}
            code = new_code()
            while code in codes:
                code = new_code()
            seat = Seat(seat_id=self._next_seat_id, name=name, team=team, code=code, token=new_token())
            before = self._seats
            # A new dictionary rather than a change to the one in place, so that a lookup reading the seats on another
            # thread, without the lock, never sees the dictionary change size under it.
            self._seats = {**before, seat.seat_id: seat}
            self._next_seat_id += 1
            try:
                self._save(self.checkpoint, self.phase_timer)
            except BaseException:
                # Undo the seat, so the session matches the file.
                self._seats = before
                self._next_seat_id -= 1
                raise
            return seat

    def current_round(self) -> int:
        """The Round the session is in. Round 1 before it starts, and the last Round once it is finished."""
        match self.checkpoint:
            case NotStarted():
                return 1
            case Finished():
                return self.round_count
            case _:
                return self.checkpoint.round

    def current_format(self) -> RoundFormat:
        """The current Round's format. Before Round 1 starts, the format it will start with."""
        return self.plans[self.current_round() - 1].levers.round_format

    @property
    def fuel_procurement(self) -> FuelProcurement:
        """How players get fuel in the current Round (#1009). Before Round 1 starts, how they will in it."""
        return self.plans[self.current_round() - 1].levers.fuel_procurement

    def locked_rounds(self) -> int:
        """How many Rounds have a locked plan: Rounds 1 to the number returned (#1190)."""
        return locked_rounds(self.checkpoint, round_count=self.round_count)

    def offered_facilities(self) -> list[WorkshopFacility]:
        """The facilities players can buy in the current Round."""
        unlocked = {unlock.facility for unlock in self.unlocks if unlock.round <= self.current_round()}
        return available_facilities(self.current_format().storage, unlocked)

    def facility_price(self, facility: FacilityId, round_number: int | None = None) -> float:
        """What ``facility`` costs in Round ``round_number``, by default the current one: its price for the length the
        session started with (#1306, #1298), moved by any price shock (#1012).
        """
        if round_number is None:
            round_number = self.current_round()
        price = session_price(facility, self.price_round_count)
        return price * facility_price_factor(self.fired_events, facility, round_number)

    def facility_prices(self, round_number: int | None = None) -> dict[FacilityId, float]:
        """What each facility costs in Round ``round_number``, by default the current one."""
        return {facility: self.facility_price(facility, round_number) for facility in CATALOG}

    def emissions(self) -> float:
        """The CO₂ every player's facilities have emitted so far, in kg. Building them emits nothing (#1414)."""
        return emissions(result for player in self.network.players() for result in player.trading_results)

    def unlock_progress(self) -> UnlockProgress:
        """How far each technology is from unlocking, read in one step so its parts agree (#1011)."""
        with self._lock:
            return UnlockProgress(self._unlock_thresholds(), self._invested(), list(self.unlocks))

    def _invested(self) -> dict[FacilityId, float]:
        """The money every player has spent on each base tier so far. The caller holds the lock."""
        return invested(purchase for player in self.network.players() for purchase in player.purchases)

    def _unlock_thresholds(self) -> dict[FacilityId, float]:
        """The spend on each base tier that unlocks its upgrade, with the players the session has now. The caller
        holds the lock.
        """
        return unlock_thresholds(len(self.network.players()))

    def investment_open(self) -> bool:
        """Whether players can change their selection: the session is in an Investment phase and its time
        has not run out.
        """
        return (
            isinstance(self.checkpoint, Investment)
            and self.phase_timer is not None
            and self.phase_timer.is_active(self.clock())
        )

    def price_setting_open(self) -> bool:
        """Whether players can change their prices: the session is in a Trading period and its
        price-setting window has not run out.
        """
        return (
            isinstance(self.checkpoint, TradingPeriod)
            and self.phase_timer is not None
            and self.phase_timer.is_active(self.clock())
        )

    def upcoming_checkpoint(self) -> Checkpoint | None:
        """The checkpoint :meth:`advance` would move to, or ``None`` once the session is finished."""
        if isinstance(self.checkpoint, Finished):
            return None
        return self._next_checkpoint()

    def _next_checkpoint(self) -> Checkpoint:
        """The checkpoint after the current one."""
        return next_checkpoint(self.checkpoint, round_count=self.round_count)

    def advance(self) -> Checkpoint:
        """Move to the next checkpoint and return it. The only way the session changes phase.

        While the Investment phase or a price-setting window is open, advancing closes it instead, and
        the session stays where it is. The app then buys the selections or simulates the Trading period,
        as when the time runs out (#1004). A Trading period can only be left once it is settled: until
        then, advancing does nothing more.

        A timed checkpoint starts its phase's countdown now. Leaving an Investment phase also buys any
        selection still waiting, so none is lost if the facilitator advances before the purchase at the
        phase's end has happened. Starting a new Round's Investment phase
        retires every facility whose lifetime has ended, and tops up any player below the cash floor (#1016). Before
        that, it takes any loan payment due (#1225), and finishing
        the session takes any still owed. Opening a Trading period sets the season's fuel prices
        and each player's default fuel order (#1009). Opening either fires the events planned for it (#1012). Leaving an
        Investment phase counts its vote, if it held one (#1014).
        Opening a Recap locks the next Round's plan (#1190), works out how much demand grows into it (#1226), and
        charges the cost of the Round's blackouts (#1286). Raises
        :class:`SettlementRunningError` while the Trading period is being simulated, and
        :class:`SessionFinishedError` once the session is :class:`Finished`.
        """
        with self._lock:
            if self.settlement is not None:
                raise SettlementRunningError("the Trading period is being simulated")
            if self.phase_timer is not None and self.phase_timer.is_active(self.clock()):
                phase_timer = self.phase_timer.closed_at(self.clock())
                self._save(self.checkpoint, phase_timer)
                self.phase_timer = phase_timer
                return self.checkpoint
            if isinstance(self.checkpoint, TradingPeriod) and self.settled_period != self.checkpoint:
                return self.checkpoint
            checkpoint = self._next_checkpoint()
            duration = phase_duration(checkpoint, self.timers)
            phase_timer = None if duration is None else PhaseTimer(started_at=self.clock(), duration=duration)
            # Saved before it is applied, so a failed write leaves the session where the file says. A purchase,
            # retirement, round-start cash or new fuel price is saved in the same write, so it happens only if the
            # advance does.
            undos: list[Callable[[], None]] = []
            try:
                if isinstance(self.checkpoint, Investment):
                    undos.append(self._apply_purchases(self.checkpoint.round)[1])
                    undos.append(self._count_vote(self.checkpoint.round))
                elif isinstance(checkpoint, Investment):
                    undos.append(self._apply_retirement(checkpoint.round)[1])
                    undos.append(self._apply_round_start_money(checkpoint.round))
                elif isinstance(checkpoint, Finished):
                    undos.append(self._apply_loan_payments(self.round_count + 1))
                if isinstance(checkpoint, Recap):
                    undos.append(self._grow_demand(checkpoint.round))
                    undos.append(self._charge_blackout_cost(checkpoint.round))
                undos.append(self._fire_events(checkpoint))
                if isinstance(checkpoint, TradingPeriod):
                    undos.append(self._open_fuel_market(checkpoint))
                undos.append(self._apply_unlocks(checkpoint))
                self._save(checkpoint, phase_timer)
            except BaseException:
                # Undo the changes, so the session matches the file and the next advance retries them.
                for undo in reversed(undos):
                    undo()
                raise
            self.checkpoint = checkpoint
            self.phase_timer = phase_timer
            return checkpoint

    def extend_phase(self, by: timedelta) -> PhaseTimer:
        """Give the running phase ``by`` more time, and return its timer.

        Raises :class:`NoPhaseRunningError` if no phase is open: the checkpoint is not timed, or its
        time has run out. A closed window is never reopened, since what follows it may already rely
        on it being closed.
        """
        with self._lock:
            if self.phase_timer is None or not self.phase_timer.is_active(self.clock()):
                raise NoPhaseRunningError("no phase is running")
            phase_timer = self.phase_timer.extended(by)
            self._save(self.checkpoint, phase_timer)
            self.phase_timer = phase_timer
            return phase_timer

    def select(self, seat_id: int, facility: FacilityId) -> None:
        """Add one ``facility`` to the player's selection, to be bought when the Investment phase closes."""
        with self._lock:
            if not self.investment_open():
                raise InvestmentClosedError("the Investment phase is not open")
            if facility not in {offered.id for offered in self.offered_facilities()}:
                raise FacilityNotOfferedError(f"{facility} is not offered")
            player = self.network.members[seat_id]
            if player.at_limit(facility):
                raise FacilityLimitReachedError(f"the player already has as many {facility} as allowed")
            if player.selection_cost(self.facility_prices()) + self.facility_price(facility) > player.money:
                raise NotEnoughMoneyError("the selection would cost more than the player has")
            self._set_selection(player, [*player.selection, facility])

    def deselect(self, seat_id: int, facility: FacilityId) -> None:
        """Take one ``facility`` out of the player's selection: the copy picked last."""
        with self._lock:
            if not self.investment_open():
                raise InvestmentClosedError("the Investment phase is not open")
            player = self.network.members[seat_id]
            if facility not in player.selection:
                raise NotSelectedError(f"{facility} is not selected")
            selection = list(player.selection)
            del selection[len(selection) - 1 - selection[::-1].index(facility)]
            self._set_selection(player, selection)

    def take_loan(self, seat_id: int) -> None:
        """Lend the player :data:`~energetica.workshop.loan.LOAN_AMOUNT`, added to their cash straight away (#1225).

        Only while the Investment phase is open, in any Round but the last, and once per session.
        """
        with self._lock:
            if not self.investment_open():
                raise InvestmentClosedError("the Investment phase is not open")
            round_number = self.current_round()
            if round_number >= self.round_count:
                raise LoanLastRoundError("no Round is left to pay the loan back in")
            player = self.network.members[seat_id]
            if player.loan is not None:
                raise LoanTakenError("the player has already taken the loan")
            self._set_loan(player, Loan(round=round_number), player.money + LOAN_AMOUNT)

    def cancel_loan(self, seat_id: int) -> None:
        """Take back the loan the player took in this Investment phase (#1225).

        Only while the phase is open, and only if the player's selection still fits their cash without the loan.
        """
        with self._lock:
            if not self.investment_open():
                raise InvestmentClosedError("the Investment phase is not open")
            player = self.network.members[seat_id]
            if player.loan is None:
                raise NoLoanError("the player has not taken the loan")
            if player.loan.round != self.current_round():
                raise LoanFinalError("the loan was taken in an earlier Investment phase")
            money = player.money - LOAN_AMOUNT
            if player.selection_cost(self.facility_prices()) > money:
                raise LoanNeededError("the selection would cost more than the player has without the loan")
            self._set_loan(player, None, money)

    def _set_loan(self, player: WorkshopPlayer, loan: Loan | None, money: float) -> None:
        """Give ``player`` the loan ``loan`` and the cash ``money``, and save them. The caller holds the lock."""
        before = player.loan, player.money
        player.loan, player.money = loan, money
        try:
            self._save(self.checkpoint, self.phase_timer)
        except BaseException:
            # Undo the change, so the session matches the file.
            player.loan, player.money = before
            raise

    def _set_selection(self, player: WorkshopPlayer, selection: list[FacilityId]) -> None:
        """Give ``player`` the selection ``selection`` and save it. The caller holds the lock."""
        before = player.selection
        player.selection = selection
        try:
            self._save(self.checkpoint, self.phase_timer)
        except BaseException:
            # Undo the change, so the session matches the file.
            player.selection = before
            raise

    def buy_selections(self) -> bool:
        """Buy every player's selection if the Investment phase's time has run out, and return whether
        anything changed.

        Each selected facility is paid for in full and owned from the Round it is bought in. Stored
        energy that no longer fits its storage type is then lost (#1001). Nothing happens while the
        phase is open, or outside an Investment phase.
        """
        with self._lock:
            if not isinstance(self.checkpoint, Investment) or self.investment_open():
                return False
            return self._buy_selections(self.checkpoint.round, checkpoint=self.checkpoint, phase_timer=self.phase_timer)

    def _buy_selections(self, round_number: int, *, checkpoint: Checkpoint, phase_timer: PhaseTimer | None) -> bool:
        """Buy every player's selection in Round ``round_number``, drop the stored energy that no longer
        fits, and return whether anything changed.

        This is saved with the session at ``checkpoint`` with ``phase_timer``, and nothing is saved if
        nothing changed. The caller holds the lock.
        """
        changed, undo = self._apply_purchases(round_number)
        if not changed:
            return False
        try:
            self._save(checkpoint, phase_timer)
        except BaseException:
            # Undo the purchase, so the session matches the file and the next attempt retries it.
            undo()
            raise
        return True

    def _apply_purchases(self, round_number: int) -> tuple[bool, Callable[[], None]]:
        """Buy every player's selection in Round ``round_number`` and drop the stored energy that no longer fits,
        without saving. Returns whether anything changed, and what undoes it. The caller holds the lock.
        """
        players = self.network.players()
        before = [
            (
                player.money,
                list(player.owned_facilities),
                list(player.purchases),
                list(player.selection),
                dict(player.stored_energy),
            )
            for player in players
        ]
        prices = self.facility_prices(round_number)
        for player in players:
            player.money -= player.selection_cost(prices)
            player.owned_facilities.extend(
                OwnedFacility(facility=facility, built_round=round_number) for facility in player.selection
            )
            player.purchases.extend(
                Purchase(facility=facility, round=round_number, price=prices[facility]) for facility in player.selection
            )
            player.selection.clear()
            player.stored_energy = keep_what_fits(
                player.stored_energy, player.owned_facilities, current_round=round_number
            )
        changed = any(
            (player.owned_facilities, player.stored_energy) != (owned_facilities, stored_energy)
            for player, (_, owned_facilities, _, _, stored_energy) in zip(players, before, strict=True)
        )

        def undo() -> None:
            for player, (money, owned_facilities, purchases, selection, stored_energy) in zip(
                players, before, strict=True
            ):
                player.money, player.owned_facilities, player.selection = money, owned_facilities, selection
                player.purchases = purchases
                player.stored_energy = stored_energy

        return changed, undo

    def _apply_unlocks(self, checkpoint: Checkpoint) -> Callable[[], None]:
        """Unlock what the move to ``checkpoint`` unlocks, without saving. Returns what undoes it.

        At a Round's Recap, an upgrade whose base tier has had enough spent on it unlocks from the next Round, and
        so does Concentrated solar power once that Round is far enough on. Full-season storage unlocks there too if
        the next Round's plan allows every storage type, so the Recap can announce it. That plan is locked from the
        Recap on. The last Round's Recap unlocks nothing. Round 1 has no Recap before it, so full-season storage
        unlocks when its Investment phase opens if its plan allows every type. The caller holds the lock.
        """
        before = self.unlocks
        unlocked = {unlock.facility for unlock in before}
        match checkpoint:
            case Recap(round=round_number) if round_number < self.round_count:
                new = [
                    *round_end_unlocks(
                        next_round=round_number + 1,
                        spent=self._invested(),
                        thresholds=self._unlock_thresholds(),
                        unlocked=unlocked,
                    ),
                    *format_lever_unlocks(
                        round_number=round_number + 1,
                        storage=self.plans[round_number].levers.round_format.storage,
                        unlocked=unlocked,
                    ),
                ]
            case Investment(round=1):
                new = format_lever_unlocks(
                    round_number=1, storage=self.plans[0].levers.round_format.storage, unlocked=unlocked
                )
            case _:
                new = []
        self.unlocks = [*before, *new]

        def undo() -> None:
            self.unlocks = before

        return undo

    def _apply_retirement(self, round_number: int) -> tuple[bool, Callable[[], None]]:
        """Retire every facility past its lifetime in Round ``round_number``, without saving. Returns whether any
        was, and what undoes it.

        Retirement needs no player action and pays nothing back (#992 §6). The caller holds the lock.
        """
        before = {player: list(player.owned_facilities) for player in self.network.players()}
        for player in before:
            player.owned_facilities = [
                owned
                for owned in player.owned_facilities
                if lifetime_left(owned, current_round=round_number).rounds > 0
            ]

        def undo() -> None:
            for player, owned in before.items():
                player.owned_facilities = owned

        return any(player.owned_facilities != owned for player, owned in before.items()), undo

    def _apply_round_start_money(self, round_number: int) -> Callable[[], None]:
        """Set every player's cash for the start of Round ``round_number``, without saving. Returns what undoes it.

        Any loan payment due is taken first (#1225). Then a player below the floor is topped up to it (#1016). Round 1
        starts from the starting budget every player joined with, so it is left alone. The caller holds the lock.
        """
        if round_number == 1:
            return lambda: None
        undo_payments = self._apply_loan_payments(round_number)
        before = {player: player.money for player in self.network.players()}
        for player, money in before.items():
            player.money = round_start_money(money)

        def undo() -> None:
            for player, money in before.items():
                player.money = money
            undo_payments()

        return undo

    def _apply_loan_payments(self, round_number: int) -> Callable[[], None]:
        """Take every loan payment due by the start of Round ``round_number``, without saving (#1225). A Round after
        the last takes those due when the session ends. Returns what undoes it. The caller holds the lock.
        """
        before = {player: (player.money, player.loan) for player in self.network.players()}
        for player in before:
            if player.loan is None:
                continue
            due = payments_due(player.loan, round_number=round_number)
            if due:
                player.money -= due * LOAN_PAYMENT
                player.loan = player.loan.model_copy(update={"payments_made": player.loan.payments_made + due})

        def undo() -> None:
            for player, (money, loan) in before.items():
                player.money, player.loan = money, loan

        return undo

    def _grow_demand(self, round_number: int) -> Callable[[], None]:
        """Work out how much demand grows from Round ``round_number`` to the next, without saving (#1226). Returns
        what undoes it.

        The factor follows the room's average operating profit per player in the Round, counting every player in the
        session now, before any blackout cost. The last Round has no next one, so it is left alone. The caller holds
        the lock.
        """
        players = self.network.players()
        if round_number >= self.round_count or not players:
            return lambda: None
        profit = sum(
            result.operating_profit
            for player in players
            for result in player.trading_results
            if result.round == round_number
        )
        before = self.demand_growth
        self.demand_growth = {**before, round_number + 1: growth_factor(profit / len(players))}

        def undo() -> None:
            self.demand_growth = before

        return undo

    def _charge_blackout_cost(self, round_number: int) -> Callable[[], None]:
        """Charge every player the cost of Round ``round_number``'s blackouts, a share of their operating profit for
        it, without saving (#1286). Returns what undoes it. The caller holds the lock.
        """
        count = len(round_blackouts(self.blackouts, round_number))
        before = {player: player.money for player in self.network.players()}
        for player in before:
            player.money -= blackout_cost(round_operating_profit(player.trading_results, round_number), count)

        def undo() -> None:
            for player, money in before.items():
                player.money = money

        return undo

    def _open_fuel_market(self, period: TradingPeriod) -> Callable[[], None]:
        """Set each fuel's price for ``period``, and under manual procurement start each player's fuel order from its
        default, without saving. Returns what undoes it.

        A fuel shock that fired for ``period`` lands now. The caller holds the lock, and has fired the events.
        """
        players = self.network.players()
        before = self.fuel_prices
        orders = [player.fuel_order for player in players]
        period_index = (period.round - 1) * len(SEASONS) + SEASONS.index(period.season)
        shocks = fuel_shocks(self.fired_events, period.round, period.season)
        procurement = self.plans[period.round - 1].levers.fuel_procurement
        self.fuel_prices = {
            fuel: next_fuel_price(
                fuel,
                self.fuel_prices.get(fuel),
                seed=self.weather_seed,
                period_index=period_index,
                shock=shocks.get(fuel),
            )
            for fuel in Fuel
        }
        if procurement == "manual":
            for player in players:
                player.fuel_order = default_orders(self.fuel_needs(player, period.round), stocks=player.fuel_stock)

        def undo() -> None:
            self.fuel_prices = before
            for player, order in zip(players, orders, strict=True):
                player.fuel_order = order

        return undo

    @staticmethod
    def fuel_needs(player: WorkshopPlayer, round_number: int) -> dict[Fuel, float]:
        """The season need of each fuel the player's facilities operating in ``round_number`` burn."""
        fleet = player.owned_facilities
        return {
            fuel: season_need(fuel, fleet, current_round=round_number)
            for fuel in burned_fuels(fleet, current_round=round_number)
        }

    def set_price(self, seat_id: int, facility: FacilityId, side: PriceSide, price: float) -> None:
        """Set the price the player offers ``facility``'s power at, per MWh: its ``"sell"`` price, or for
        storage its ``"buy"`` price too. Only while the price-setting window is open.

        A price must lie between :data:`~energetica.workshop.prices.PRICE_FLOOR` and
        :data:`~energetica.workshop.prices.PRICE_CEILING`, both included.
        """
        with self._lock:
            if not self.price_setting_open():
                raise PriceSettingClosedError("the price-setting window is not open")
            if not (math.isfinite(price) and price >= PRICE_FLOOR):
                raise PriceBelowFloorError(f"{price} is not a price of at least {PRICE_FLOOR}")
            if price > PRICE_CEILING:
                raise PriceAboveCeilingError(f"{price} is above the price ceiling of {PRICE_CEILING}")
            if side == "buy" and not is_storage(facility):
                raise NotStorageError(f"{facility} is not storage, so it does not buy")
            player = self.network.members[seat_id]
            before = player.prices
            player.prices = before.with_price(facility, side, price)
            try:
                self._save(self.checkpoint, self.phase_timer)
            except BaseException:
                # Undo the change, so the session matches the file.
                player.prices = before
                raise

    def set_fuel_order(self, seat_id: int, fuel: Fuel, quantity: float) -> float:
        """Set how much ``fuel`` the player buys when the price-setting window closes, in kg, and return the
        quantity set. Only under manual procurement, while the window is open, and for a fuel the player's
        operating facilities burn.

        A quantity that would take the player's stock over the stockpile limit is cut down to fit.
        """
        with self._lock:
            if not self.price_setting_open():
                raise PriceSettingClosedError("the price-setting window is not open")
            if self.fuel_procurement != "manual":
                raise FuelNotManualError("fuel procurement is automatic")
            if not (math.isfinite(quantity) and quantity >= 0):
                raise InvalidFuelQuantityError(f"{quantity} is not a quantity of fuel")
            player = self.network.members[seat_id]
            needs = self.fuel_needs(player, self.current_round())
            if fuel not in needs:
                raise FuelNotBurnedError(f"no operating facility of the player burns {fuel}")
            quantity = capped_order(quantity, stock=player.fuel_stock.get(fuel, 0.0), need=needs[fuel])
            before = player.fuel_order
            player.fuel_order = {**before, fuel: quantity}
            try:
                self._save(self.checkpoint, self.phase_timer)
            except BaseException:
                # Undo the change, so the session matches the file.
                player.fuel_order = before
                raise
            return quantity

    def events_view(self) -> EventsView:
        """The events fired, and what the climate suggestion goes on, read in one step so its parts agree (#1012)."""
        with self._lock:
            return EventsView(list(self.fired_events), self.emissions(), len(self.network.players()))

    def recap(self, round_number: int) -> WorkshopRecap:
        """The Recap that closes Round ``round_number`` (#1013).

        Raises :class:`NoSuchRoundError` if the session has no such Round, and :class:`RecapNotOpenError` until its
        Recap opens, so that no headline is told before.
        """
        with self._lock:
            if not 1 <= round_number <= self.round_count:
                raise NoSuchRoundError(f"the session has no Round {round_number}")
            if not recap_open(self.checkpoint, round_number):
                raise RecapNotOpenError(f"Round {round_number}'s Recap has not opened")
        # Worked out without the lock, since it takes a moment the first time, and the weather seed never changes.
        weather: dict[Season, AverageOutput] = {
            season: season_output(self.weather_seed, round_number, season) for season in SEASONS
        }
        with self._lock:
            players = self.network.players()
            return recap(
                round_number,
                round_count=self.round_count,
                plans=self.plans,
                fired=self.fired_events,
                blackouts=self.blackouts,
                unlocks=self.unlocks,
                purchases=[purchase for player in players for purchase in player.purchases],
                results=[result for player in players for result in player.trading_results],
                peak_demand=self.peak_demand.get(round_number),
                vote_outcomes=self.vote_outcomes,
                weather=weather,
                demand_growth=self.demand_growth.get(round_number + 1, 1.0),
            )

    def market_prices(self, period: TradingPeriod) -> MarketPrices:
        """Every player's prices for ``period``, each next to the one it ran at in their last Trading period
        with it (#1299): the prices it ran at once it is settled, and the prices players are setting while it is
        the current period. A player shows prices only for the facility types they had operating.

        Raises :class:`NoMarketPricesError` if ``period`` is neither, because it has not started.
        """
        with self._lock:
            return self._market_prices(period)

    def _market_prices(self, period: TradingPeriod) -> MarketPrices:
        """:meth:`market_prices`. The caller holds the lock."""
        players = self.network.players()
        ran_at = [
            next(
                (locked.prices for locked in player.locked_prices if _period_key(locked) == _period_key(period)),
                None,
            )
            for player in players
        ]
        if period in self.recorded_periods or any(sheet is not None for sheet in ran_at):
            live = False
            sheets = [PriceSheet(sell={}, buy={}) if sheet is None else sheet for sheet in ran_at]
        elif self.checkpoint == period:
            live = self.price_setting_open()
            sheets = [
                player.prices.only(
                    {
                        owned.facility
                        for owned in player.owned_facilities
                        if is_operating(owned, current_round=period.round)
                    }
                )
                for player in players
            ]
        else:
            raise NoMarketPricesError(f"{period} has not started")
        quotes = []
        for player, sheet in zip(players, sheets, strict=True):
            earlier = [locked for locked in player.locked_prices if _period_key(locked) < _period_key(period)]
            sell, buy = quoted(sheet, earlier)
            quotes.append(PlayerQuotes(seat_id=player.seat_id, name=player.name, sell=sell, buy=buy))
        quoted_types = {facility for sheet in sheets for facility in [*sheet.sell, *sheet.buy]}
        facilities = [
            MarketFacility(id=facility, name=CATALOG[facility].name) for facility in CATALOG if facility in quoted_types
        ]
        return MarketPrices(round=period.round, season=period.season, live=live, facilities=facilities, players=quotes)

    def control_room(self) -> ControlRoom:
        """Everything the control room shows (#1289), read in one step so its parts agree. Only the clearing prices
        come from each period's record, read outside the lock the first time, since a record is slow to read.
        """
        with self._lock:
            last = self.settled_period
            settled = self._settled_periods()
            history = settled[-HISTORY_SEASONS:]
            # The current Trading period's prices show while they are being set, and until it is settled.
            priced = list(settled)
            if isinstance(self.checkpoint, TradingPeriod) and self.checkpoint != last:
                priced.append(self.checkpoint)
            players = self.network.players()
            results = [result for player in players for result in player.trading_results]
            started = not isinstance(self.checkpoint, NotStarted)
            vote_open = self.investment_open() and self.vote_held()
            current_round = self.current_round()
            # Every Trading period opened so far set the fuel prices, with any shock that landed in it.
            opened_shocks = [fuel_shocks(self.fired_events, period.round, period.season) for period in priced]
            fuels = [
                FuelQuote(
                    fuel=fuel,
                    name=FUEL_NAMES[fuel],
                    price=self.fuel_price(fuel),
                    change=None if (price := self.fuel_prices.get(fuel)) is None else price.change,
                    shocked=price is not None and price.shocked,
                    history=fuel_price_history(
                        fuel,
                        seed=self.weather_seed,
                        shocks=[shocks.get(fuel) for shocks in opened_shocks],
                        points=FUEL_HISTORY_POINTS,
                    ),
                )
                for fuel in Fuel
            ]
            raised = alarms(
                fired=self.fired_events,
                blackouts=self.blackouts,
                unlocks=self.unlocks,
                vote_outcomes=self.vote_outcomes,
                vote_open=current_round if vote_open else None,
            )
            emitted = round_emissions(
                results,
                rounds=current_round if started else 0,
                completed=completed_rounds(self.checkpoint, round_count=self.round_count),
            )
            carbon_tax = CarbonTaxStatus(rate=CARBON_TAX_RATE, since=self.carbon_tax_since(), vote_open=vote_open)
            prices = [room_prices(market) for market in self._recent_market_prices(priced)]
            capacity = self._capacity_outlook(current_round)
        summaries = {period: self._price_summary(period) for period in history}
        seasons = []
        for period in history:
            ran = [result for result in results if (result.round, result.season) == (period.round, period.season)]
            summary = summaries[period]
            seasons.append(
                SeasonFigures(
                    round=period.round,
                    season=period.season,
                    average_price=average_price(ran),
                    price_low=None if summary is None else summary.low,
                    price_high=None if summary is None else summary.high,
                    generation=room_generation(ran),
                )
            )
        curve = next(
            (
                DurationCurve(round=period.round, season=period.season, prices=summary.duration_curve)
                for period in reversed(history)
                if (summary := summaries[period]) is not None
            ),
            None,
        )
        return ControlRoom(
            alarms=raised,
            emissions=emitted,
            carbon_tax=carbon_tax,
            capacity=capacity,
            seasons=seasons,
            duration_curve=curve,
            room_prices=prices,
            fuels=fuels,
        )

    def _capacity_outlook(self, round_number: int) -> CapacityOutlook:
        """The room's capacity in Round ``round_number`` against its must-serve peak (#1287): the peak of the season
        whose Trading period the session is in, or else the highest of the Round's seasons. Facilities selected in its
        open Investment phase count as if bought, and those still under construction do not. The peak counts the
        Round's events, those still planned too, and leaves out rationing. So does the capacity: a drought cuts what
        dams produce in its season, and in the Round's outlook the driest season counts. The caller holds the lock.
        """
        players = self.network.players()
        plan = self.plans[round_number - 1]
        # The Round's events that are still to fire count as if they had.
        events = [
            *self.fired_events,
            *(
                FiredEvent.of(planned, round_number=round_number, season=planned.season)
                for planned in plan.events
                if event_status(planned, round_number, fired=self.fired_events) == "planned"
            ),
        ]
        amplitude = self._base_amplitude() * growth_through(self.demand_growth, round_number)

        def season_peak(season: Season) -> float:
            return (
                amplitude
                * demand_factor(events, round_number, season)
                * peak_demand_factor(plan.levers.round_format, season)
            )

        round_peak = max(season_peak(season) for season in SEASONS)
        season = self.checkpoint.season if isinstance(self.checkpoint, TradingPeriod) else None
        peak = round_peak if season is None else season_peak(season)
        tiers = sum(tier.share for tier in DEMAND_TIERS)
        selecting = self.checkpoint == Investment(round=round_number)
        fleet = [
            owned
            for player in players
            for owned in [
                *player.owned_facilities,
                *(
                    OwnedFacility(facility=facility, built_round=round_number)
                    for facility in (player.selection if selecting else [])
                ),
            ]
        ]
        facilities = [owned.facility for owned in fleet if is_operating(owned, current_round=round_number)]
        capacity_factors = {
            facility: factor
            for facility in set(facilities)
            if (factor := capacity_factor(self.weather_seed, facility)) is not None
        }
        hydro_output = min(
            hydro_output_factor(events, round_number, each) for each in (SEASONS if season is None else (season,))
        )
        capacity = room_capacity(facilities, capacity_factors, hydro_output=hydro_output)
        return CapacityOutlook(
            round=round_number,
            season=season,
            must_serve_peak=peak,
            all_tiers_peak=peak * tiers,
            round_all_tiers_peak=round_peak * tiers,
            room=capacity,
            risk=blackout_risk(peak, capacity),
        )

    def _base_amplitude(self) -> float:
        """The demand block's Round-1 amplitude: kept once the first Trading period settles, and until then worked out
        from the players who have entered. The caller holds the lock.
        """
        if self.demand_amplitude is not None:
            return self.demand_amplitude
        return round_one_amplitude(PER_PLAYER_BASE_AMPLITUDE, headcount=len(self.network.players()))

    def _recent_market_prices(self, periods: list[TradingPeriod]) -> list[MarketPrices]:
        """The room's prices in the last :data:`HISTORY_SEASONS` of ``periods`` that have any. A period settled
        before records were kept, in which nobody had anything operating, has none. The caller holds the lock.
        """
        markets = []
        for period in reversed(periods):
            if len(markets) == HISTORY_SEASONS:
                break
            try:
                markets.append(self._market_prices(period))
            except NoMarketPricesError:
                continue
        return markets[::-1]

    def _settled_periods(self) -> list[TradingPeriod]:
        """Every Trading period settled so far, in order. The caller holds the lock."""
        last = self.settled_period
        if last is None:
            return []
        return [
            period
            for round_number in range(1, last.round + 1)
            for season in SEASONS
            if _period_key(period := TradingPeriod(round=round_number, season=season)) <= _period_key(last)
        ]

    def _price_summary(self, period: TradingPeriod) -> PriceSummary | None:
        """What settled ``period``'s clearing prices looked like, worked out from its record the first time."""
        with self._summaries_lock:
            if period not in self._price_summaries:
                record = self.period_record(period)
                self._price_summaries[period] = None if record is None else price_summary(record.price)
            return self._price_summaries[period]

    def scoreboard(self) -> Scoreboard:
        """Every player's score after the Rounds completed so far, highest first (#1017, #1250), and in a Run with
        teams every team's (#1384). Final once the session is :class:`Finished`.
        """
        with self._lock:
            completed = completed_rounds(self.checkpoint, round_count=self.round_count)
            scores = ranked(
                self.network.players(), completed_rounds=completed, price_round_count=self.price_round_count
            )
            return Scoreboard(
                completed_rounds=completed,
                final=isinstance(self.checkpoint, Finished),
                scores=scores,
                teams=None if self.teams is None else ranked_teams(self.teams, scores, self.bonus_multipliers),
            )

    def plans_view(self) -> PlansView:
        """Every Round's plan, which are locked, and what became of each planned event, read in one step so its parts
        agree (#1190).
        """
        with self._lock:
            statuses: list[list[tuple[PlannedEvent, EventStatus]]] = [
                [
                    (
                        planned,
                        event_status(planned, round_number, fired=self.fired_events),
                    )
                    for planned in plan.events
                ]
                for round_number, plan in enumerate(self.plans, start=1)
            ]
            return PlansView(list(self.plans), self.locked_rounds(), statuses, list(self.fired_events))

    def set_levers(self, round_number: int, changes: LeverChanges) -> bool:
        """Apply ``changes`` to Round ``round_number``'s levers, and carry each lever that changed to every later
        Round. A lever ``changes`` leaves out stays as it is. Returns whether the plans changed.

        Raises :class:`NoSuchRoundError` if the session has no such Round, :class:`RoundLockedError` if its plan is
        locked, and :class:`~energetica.workshop.round_plan.InvalidLeversError` if the change would leave the Round or
        a later one invalid. A carbon tax vote cannot be proposed for Round 1, which raises
        :class:`NoVoteInRoundOneError`, nor once a carbon tax has passed, which raises :class:`CarbonTaxPassedError`.
        A refused change changes nothing.
        """
        with self._lock:
            self._check_editable(round_number)
            if changes.carbon_tax_vote:
                if round_number == 1:
                    raise NoVoteInRoundOneError("Round 1 holds no vote")
                if carbon_tax_since(self.vote_outcomes) is not None:
                    raise CarbonTaxPassedError("a carbon tax has passed already")
            return self._set_plans(with_levers(self.plans, round_number, changes))

    def plan_event(self, round_number: int, planned: PlannedEvent) -> bool:
        """Plan an event for Round ``round_number``, in place of any planned for the same slot. Returns whether the
        plan changed.

        Raises :class:`NoSuchRoundError` if the session has no such Round, :class:`RoundLockedError` if its plan is
        locked, :class:`NoEventsInRoundOneError` for Round 1, and
        :class:`~energetica.workshop.events.InvalidPickError` if the pick is not one the facilitator can make, or
        lacks the season a seasonal event needs.
        """
        with self._lock:
            self._check_editable(round_number)
            if round_number == 1:
                raise NoEventsInRoundOneError("Round 1 holds no events")
            plans = list(self.plans)
            plans[round_number - 1] = with_event(plans[round_number - 1], planned)
            return self._set_plans(plans)

    def unplan_event(self, round_number: int, event_id: str, season: Season | None) -> bool:
        """Drop the event ``event_id`` planned for Round ``round_number``'s ``season``, or for the Round if None.
        Returns whether it was planned. Raises like :meth:`plan_event`.
        """
        with self._lock:
            self._check_editable(round_number)
            plans = list(self.plans)
            plans[round_number - 1] = without_event(plans[round_number - 1], event_id, season)
            return self._set_plans(plans)

    def add_round(self) -> None:
        """Add a Round after the last one (#1298). Its plan copies the last Round's levers, without its events, and
        stays open to change until it locks. Before the session starts, the facility prices follow the new length too;
        once it has started, they stay as they were.

        Raises :class:`LastRecapOpenError` once the last Round's Recap has opened, since it shows the final scores.
        """
        with self._lock:
            if recap_open(self.checkpoint, self.round_count):
                raise LastRecapOpenError("the last Round's Recap has opened")
            before = self.round_count, self.price_round_count, self.plans
            self.round_count += 1
            if isinstance(self.checkpoint, NotStarted):
                self.price_round_count = self.round_count
            self.plans = [*self.plans, RoundPlan(levers=self.plans[-1].levers)]
            try:
                self._save(self.checkpoint, self.phase_timer)
            except BaseException:
                # Undo the change, so the session matches the file.
                self.round_count, self.price_round_count, self.plans = before
                raise

    def _check_editable(self, round_number: int) -> None:
        """Raise unless the session has Round ``round_number`` and its plan is not locked. The caller holds the lock."""
        if not 1 <= round_number <= self.round_count:
            raise NoSuchRoundError(f"the session has no Round {round_number}")
        if round_number <= self.locked_rounds():
            raise RoundLockedError(f"Round {round_number}'s plan is locked")

    def _set_plans(self, plans: list[RoundPlan]) -> bool:
        """Replace the plans with ``plans`` and save them, unless they are the same, and return whether they changed.
        The caller holds the lock.
        """
        if plans == self.plans:
            return False
        before, self.plans = self.plans, plans
        try:
            self._save(self.checkpoint, self.phase_timer)
        except BaseException:
            # Undo the change, so the session matches the file.
            self.plans = before
            raise
        return True

    def _fire_events(self, checkpoint: Checkpoint) -> Callable[[], None]:
        """Fire the events planned for ``checkpoint``, if it is a boundary, without saving. Returns what undoes it.

        An Investment phase fires the events planned for its Round, and a Trading period those planned for its
        season. The caller holds the lock.
        """
        match checkpoint:
            case TradingPeriod(round=round_number, season=season):
                fired_season: Season | None = season
            case Investment(round=round_number):
                fired_season = None
            case _:
                return lambda: None
        before = self.fired_events
        self.fired_events = [
            *before,
            *(
                FiredEvent.of(planned, round_number=round_number, season=fired_season)
                for planned in self.plans[round_number - 1].events
                if planned.season == fired_season
            ),
        ]

        def undo() -> None:
            self.fired_events = before

        return undo

    def vote_held(self, round_number: int | None = None) -> bool:
        """Whether Round ``round_number``, by default the current one, holds a carbon tax vote (#1014)."""
        if round_number is None:
            round_number = self.current_round()
        return vote_held(
            lever=self.plans[round_number - 1].levers.carbon_tax_vote,
            round_number=round_number,
            outcomes=self.vote_outcomes,
        )

    def carbon_tax_since(self) -> int | None:
        """The Round whose vote put the carbon tax in force, or None if none has passed (#1014)."""
        return carbon_tax_since(self.vote_outcomes)

    def vote_passed(self, round_number: int) -> bool | None:
        """Whether Round ``round_number``'s vote passed, or None if the Round has no counted vote."""
        return next((outcome.passed for outcome in self.vote_outcomes if outcome.round == round_number), None)

    def ballot(self, seat_id: int) -> Ballot | None:
        """The player's ballot in the vote in progress, or None if they have not cast one."""
        return self.ballots.get(seat_id)

    def cast_ballot(self, seat_id: int, ballot: Ballot) -> None:
        """Cast the player's ``ballot`` in the current Round's vote, in place of any they cast before. Only while the
        Investment phase is open.

        Raises :class:`InvestmentClosedError` if it is not, and :class:`NoVoteError` if the Round holds no vote.
        """
        with self._lock:
            if not self.investment_open():
                raise InvestmentClosedError("the Investment phase is not open")
            if not self.vote_held():
                raise NoVoteError("this Round holds no vote")
            before = self.ballots
            self.ballots = {**before, seat_id: ballot}
            try:
                self._save(self.checkpoint, self.phase_timer)
            except BaseException:
                # Undo the change, so the session matches the file.
                self.ballots = before
                raise

    def _count_vote(self, round_number: int) -> Callable[[], None]:
        """Count Round ``round_number``'s vote, if it held one, without saving. Returns what undoes it.

        The outcome is kept and the ballots dropped. The lever then turns off in every later Round, whatever the
        outcome and whether it was carried there or turned on there: it starts a vote, and this one is over. Those
        Rounds are not locked yet, since the next Recap has not opened. The caller holds the lock.
        """
        if not self.vote_held(round_number):
            return lambda: None
        ballots, outcomes, plans = self.ballots, self.vote_outcomes, self.plans
        self.vote_outcomes = [*outcomes, VoteOutcome(round=round_number, passed=passes(ballots.values()))]
        self.ballots = {}
        self.plans = [
            *plans[:round_number],
            *(
                plan.model_copy(update={"levers": plan.levers.model_copy(update={"carbon_tax_vote": False})})
                for plan in plans[round_number:]
            ),
        ]

        def undo() -> None:
            self.ballots, self.vote_outcomes, self.plans = ballots, outcomes, plans

        return undo

    def set_bonus_multipliers(self, multipliers: dict[str, float]) -> None:
        """Set the bonus multiplier of each team ``multipliers`` names, by team name. A team it leaves out keeps its
        multiplier. Raises :class:`NoSuchTeamError` if it names a team the Run does not have, and changes nothing.
        """
        with self._lock:
            names = set() if self.teams is None else {team.name for team in self.teams}
            unknown = set(multipliers) - names
            if unknown:
                raise NoSuchTeamError(f"the Run has no team named {', '.join(sorted(unknown))}")
            before = self.bonus_multipliers
            self.bonus_multipliers = {**before, **multipliers}
            try:
                self._save(self.checkpoint, self.phase_timer)
            except BaseException:
                # Undo the change, so the session matches the file.
                self.bonus_multipliers = before
                raise

    def set_timers(self, timers: PhaseTimers) -> None:
        """Replace the phase timers with ``timers``. They apply to the next phase that opens."""
        with self._lock:
            before, self.timers = self.timers, timers
            try:
                self._save(self.checkpoint, self.phase_timer)
            except BaseException:
                # Undo the change, so the session matches the file.
                self.timers = before
                raise

    def start_settlement(self) -> SettlementJob | None:
        """Start settling the Trading period if its price-setting window has run out, and return what the
        engine needs to simulate it.

        Returns ``None`` while the window is open, outside a Trading period, while the period is being
        simulated, and once it is settled. Otherwise the period counts as being simulated until
        :meth:`finish_settlement` or :meth:`abandon_settlement`. The first Trading period also fixes the
        demand block's amplitude from the headcount, once it is settled. Demand growth (#1226) and the events that
        fired (#1012) move the amplitude the period is simulated with.
        """
        with self._lock:
            period = self.checkpoint
            if (
                not isinstance(period, TradingPeriod)
                or self.price_setting_open()
                or self.settlement is not None
                or self.settled_period == period
            ):
                return None
            players = self.network.players()
            base_amplitude = self._base_amplitude()
            round_format = self.current_format()
            job = SettlementJob(
                period=period,
                # Copies, so the engine never reads a list the session changes.
                bidders=[
                    Bidder(
                        player.seat_id,
                        list(player.owned_facilities),
                        player.prices,
                        dict(player.stored_energy),
                        fuel=self._fuel_held(player),
                    )
                    for player in players
                ],
                round_format=round_format,
                demand_amplitude=base_amplitude
                * growth_through(self.demand_growth, period.round)
                * demand_factor(self.fired_events, period.round, period.season),
                base_demand_amplitude=base_amplitude,
                weather_seed=self.weather_seed,
                rationing=rationing(self.blackouts, period.round, period.season),
                hydro_output=hydro_output_factor(self.fired_events, period.round, period.season),
            )
            self.settlement = SettlementProgress(period, 0, cleared_day_count(period.season, round_format))
            return job

    def run_settlement(self, job: SettlementJob) -> TradingOutcome:
        """Simulate ``job``'s Trading period, keeping :attr:`settlement` up to date after each day.

        Holds no lock and changes nothing else, so it can run on another thread while the session serves
        requests. A failure here changes nothing: call :meth:`abandon_settlement` to try again later.
        Raises :class:`SettlementCancelledError` once ``job.cancelled`` is set, after the day it is on.
        """

        def on_day_done(days_done: int) -> None:
            if job.cancelled.is_set():
                raise SettlementCancelledError(f"the simulation of {job.period} was cancelled")
            settlement = self.settlement
            if settlement is not None and settlement.period == job.period:
                self.settlement = replace(settlement, days_done=days_done)

        return simulate_trading_period(
            job.bidders,
            round_number=job.period.round,
            season=job.period.season,
            round_format=job.round_format,
            amplitude=job.demand_amplitude,
            curve=national_demand_curve(),
            weather=representative_weather(job.weather_seed, job.period.round),
            rationing=job.rationing,
            hydro_output=job.hydro_output,
            on_day_done=on_day_done,
        )

    def abandon_settlement(self, job: SettlementJob) -> None:
        """Give up settling ``job``'s Trading period, so that :meth:`start_settlement` starts it again."""
        with self._lock:
            if self.settlement is not None and self.settlement.period == job.period:
                self.settlement = None

    def finish_settlement(self, job: SettlementJob, outcome: TradingOutcome) -> None:
        """Settle ``job``'s Trading period with ``outcome``, what :meth:`run_settlement` made of it.

        Each player's prices are recorded, holding the prices of the facility types they had operating
        (#1002). Each player is paid what it made, less any revenue tax a climate event took (#1012) and the fuel it
        paid for (:meth:`_fuel_payment`), and pays or gets back any carbon tax (#1015,
        :mod:`~energetica.workshop.carbon_tax`). Their storage keeps the energy it ends with, and a player with anything
        operating gets a result. A player with nothing operating gets no price record, and gets a result only to hold
        their share of a carbon tax. One who joined while the period was being simulated gets neither. If the
        grid went down, each blackout is recorded with the day and minute it happened at.

        It is saved even if no player had anything operating, since the session must remember that the
        period is settled. If the save fails, nothing changes and the period still counts as being
        simulated, so the caller can try again with the same ``outcome`` rather than simulate it again.
        """
        with self._lock:
            self._settle(job, outcome)
            self.settlement = None

    def _settle(self, job: SettlementJob, outcome: TradingOutcome) -> None:
        """Apply ``outcome`` to the session and save it. The caller holds the lock."""
        period = job.period
        if self.checkpoint != period or self.settled_period == period:
            raise RuntimeError(f"{period} is not waiting to be settled")
        players = [self.network.members[bidder.player_id] for bidder in job.bidders]
        # Worked out before anything changes, so a failure here leaves the session as it was.
        tax_rate = revenue_tax_rate(self.fired_events, period.round, period.season)
        summary = price_summary(outcome.record.price)
        traded = {player.seat_id: outcome.results.get(player.seat_id) for player in players}
        results = settle_carbon_tax(
            {
                player: None if result is None else result.model_copy(update={"revenue_tax_rate": tax_rate})
                for player, result in traded.items()
            },
            rate=carbon_tax_rate(self.vote_outcomes, period.round),
            round_number=period.round,
            season=period.season,
        )
        paid = {
            player.seat_id: self._fuel_payment(player, result)
            for player in players
            if (result := results.get(player.seat_id)) is not None
        }
        before = [
            (
                player.money,
                list(player.locked_prices),
                dict(player.stored_energy),
                list(player.trading_results),
                dict(player.fuel_stock),
            )
            for player in players
        ]
        previous_amplitude, settled_period, blackouts = self.demand_amplitude, self.settled_period, self.blackouts
        recorded_periods, peak_demand = self.recorded_periods, self.peak_demand
        self.demand_amplitude = job.base_demand_amplitude
        peak = outcome.peak_demand
        if peak is not None and peak > peak_demand.get(period.round, -math.inf):
            self.peak_demand = {**peak_demand, period.round: peak}
        self.blackouts = [
            *blackouts,
            *(
                Blackout(round=period.round, season=period.season, day=day, minute=minute)
                for day, minute in map(outcome.record.time_of, outcome.blackouts)
            ),
        ]
        for player in players:
            operating = {
                owned.facility for owned in player.owned_facilities if is_operating(owned, current_round=period.round)
            }
            if operating:
                player.locked_prices.append(
                    LockedPrices(round=period.round, season=period.season, prices=player.prices.only(operating))
                )
        for player in players:
            player.stored_energy = outcome.stored_energy[player.seat_id]
            if player.seat_id in paid:
                result, player.fuel_stock = paid[player.seat_id]
                player.money += result.operating_profit - result.carbon_tax
                player.trading_results.append(result)
        self.settled_period = period
        try:
            # Listed only once its record is written: a page reading records does not take the session's
            # lock, so it may look in between.
            outcome.record.save(self.record_path(period))
            self.recorded_periods = [*recorded_periods, period]
            self._save(self.checkpoint, self.phase_timer)
        except BaseException:
            # Undo the settlement, so the session matches the file and the next attempt retries it.
            for player, (money, locked_prices, stored_energy, trading_results, fuel_stock) in zip(
                players, before, strict=True
            ):
                player.money, player.locked_prices = money, locked_prices
                player.stored_energy, player.trading_results = stored_energy, trading_results
                player.fuel_stock = fuel_stock
            self.demand_amplitude, self.settled_period, self.blackouts = previous_amplitude, settled_period, blackouts
            self.recorded_periods, self.peak_demand = recorded_periods, peak_demand
            raise
        with self._summaries_lock:
            self._price_summaries[period] = summary

    def _fuel_held(self, player: WorkshopPlayer) -> dict[Fuel, float] | None:
        """The fuel ``player``'s facilities can burn in the Trading period being settled: under manual procurement,
        their stock plus their order (#1010). None under automatic procurement, where fuel never runs short.
        The caller holds the lock.
        """
        if self.fuel_procurement != "manual":
            return None
        held = dict(player.fuel_stock)
        for fuel, quantity in player.fuel_order.items():
            held[fuel] = held.get(fuel, 0.0) + quantity
        return held

    def _fuel_payment(self, player: WorkshopPlayer, result: TradingResult) -> tuple[TradingResult, dict[Fuel, float]]:
        """What ``player`` pays for the fuel of the Trading period ``result`` is for: the result with the fuel they paid
        for, and their stock afterwards. Changes nothing. The caller holds the lock.

        Under manual procurement, the player pays for their order, which joins their stock, and the period's burn
        comes out of it. Their facilities could burn no more than that (:meth:`_fuel_held`). Under automatic
        procurement, the burn comes out of their stock first, and they pay for the rest. Either way it is at the
        season's price.
        """
        burned: dict[Fuel, float] = {}
        for facility, performance in result.facilities.items():
            fuel = CATALOG[facility].fuel_type
            if fuel is not None:
                burned[fuel] = burned.get(fuel, 0.0) + performance.fuel_burned
        stock = dict(player.fuel_stock)
        bought: dict[Fuel, float] = {}
        if self.fuel_procurement == "manual":
            for fuel, quantity in player.fuel_order.items():
                if fuel in burned:
                    bought[fuel] = quantity
                    stock[fuel] = stock.get(fuel, 0.0) + quantity
            for fuel, amount in burned.items():
                held = stock.get(fuel, 0.0)
                # Burning all of it can leave a rounding error either side of zero, which counts as none.
                stock[fuel] = held - amount if held - amount > held * _EMPTY_STOCK else 0.0
        else:
            for fuel, amount in burned.items():
                from_stock = min(stock.get(fuel, 0.0), amount)
                stock[fuel] = stock.get(fuel, 0.0) - from_stock
                bought[fuel] = amount - from_stock
        purchases = [
            FuelPurchase(fuel=fuel, quantity=quantity, price=self.fuel_price(fuel))
            for fuel, quantity in bought.items()
            if quantity > 0
        ]
        stock = {fuel: amount for fuel, amount in stock.items() if amount > 0}
        return result.model_copy(update={"fuel": purchases}), stock

    def fuel_price(self, fuel: Fuel) -> float:
        """``fuel``'s price per kg this season. Its catalog price if the season has none, as in a session saved
        during a Trading period before fuel had prices.
        """
        price = self.fuel_prices.get(fuel)
        return price.price if price is not None else CATALOG_FUEL_PRICES[fuel]

    def join(self, seat_id: int) -> WorkshopPlayer:
        """
        Give the seat a player in the Run's Network the first time someone enters it, or return its player.

        The player takes the seat's name and team. Raises :class:`NoSuchSeatError` if the Run has no such seat.
        """
        with self._lock:
            seat = self._seats.get(seat_id)
            if seat is None:
                raise NoSuchSeatError(f"the Run has no seat {seat_id}")
            is_new = seat_id not in self.network.members
            player = self.network.join(seat)
            if is_new:
                try:
                    self._save(self.checkpoint, self.phase_timer)
                except BaseException:
                    # Undo the join, so the session matches the file and the next entry retries it.
                    del self.network.members[seat_id]
                    raise
            return player

    def _save(self, checkpoint: Checkpoint, phase_timer: PhaseTimer | None) -> None:
        """Write the session to its file as it would be at ``checkpoint`` with ``phase_timer``."""
        saved = _SavedSession(
            version=STATE_VERSION,
            session_id=self.session_id,
            seats=list(self._seats.values()),
            next_seat_id=self._next_seat_id,
            checkpoint=checkpoint,
            round_count=self.round_count,
            price_round_count=self.price_round_count,
            timers=self.timers,
            phase_timer=phase_timer,
            players=[
                _SavedPlayer(
                    seat_id=player.seat_id,
                    name=player.name,
                    team=player.team,
                    money=player.money,
                    owned_facilities=player.owned_facilities,
                    purchases=player.purchases,
                    selection=player.selection,
                    stored_energy=player.stored_energy,
                    prices=player.prices,
                    locked_prices=player.locked_prices,
                    trading_results=player.trading_results,
                    fuel_stock=player.fuel_stock,
                    fuel_order=player.fuel_order,
                    loan=player.loan,
                )
                for player in self.network.players()
            ],
            weather_seed=self.weather_seed,
            demand_amplitude=self.demand_amplitude,
            settled_period=self.settled_period,
            blackouts=self.blackouts,
            recorded_periods=self.recorded_periods,
            fuel_prices=self.fuel_prices,
            unlocks=self.unlocks,
            plans=self.plans,
            fired_events=self.fired_events,
            peak_demand=self.peak_demand,
            ballots=self.ballots,
            vote_outcomes=self.vote_outcomes,
            demand_growth=self.demand_growth,
            bonus_multipliers=self.bonus_multipliers,
        )
        write_atomically(self.path, saved.model_dump_json(indent=2))


def _refuse_saved_with_accounts(text: str, path: Path) -> None:
    """Raise :class:`SavedWithAccountsError` if ``text``, read from ``path``, is a session saved before seats."""
    try:
        saved = json.loads(text)
    except json.JSONDecodeError:
        # Not this check's to report: reading it as a session fails with its own message.
        return
    if isinstance(saved, dict) and "version" not in saved:
        raise SavedWithAccountsError(
            f"The Workshop session at {path} was saved before seats (ADR-0012), with accounts as its players. "
            "It cannot be converted. Start the Run over by deleting the file, or by starting the server with "
            "--rm_instance."
        )
