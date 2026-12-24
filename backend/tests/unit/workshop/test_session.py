"""Unit tests for a Workshop Run's session state (#994): the facilitator-paced state machine that runs
Round → Investment → four Trading periods → Recap, and the saved copy that lets it survive a restart.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import timedelta
from pathlib import Path

import pytest

from energetica.identity.instance_config import InstanceConfig
from energetica.workshop import session as session_module
from energetica.workshop.blackout import Blackout
from energetica.workshop.demand_block import (
    PER_PLAYER_BASE_AMPLITUDE,
    SettlementPeriod,
    national_demand_curve,
    nominal_demand,
    round_one_amplitude,
)
from energetica.workshop.demand_growth import growth_factor
from energetica.workshop.facilities import CATALOG, FacilityId
from energetica.workshop.fleet import OwnedFacility, Purchase, lifetime_left, om_owed
from energetica.workshop.operating_profit import round_operating_profit
from energetica.workshop.period_record import TradingPeriodRecord
from energetica.workshop.phase_timer import PhaseTimer
from energetica.workshop.player import WORKSHOP_CASH_FLOOR, WORKSHOP_STARTING_BUDGET, WorkshopPlayer
from energetica.workshop.prices import (
    DEFAULT_PRICES,
    PRICE_CEILING,
    PRICE_FLOOR,
    LockedPrices,
    MarketFacility,
    PlayerQuotes,
    PriceSheet,
    PriceSide,
    QuotedPrice,
)
from energetica.workshop.round_format import RoundFormat
from energetica.workshop.round_plan import LeverChanges, RoundLevers
from energetica.workshop.score import ranked, score
from energetica.workshop.seasons import representative_week
from energetica.workshop.session import (
    SEASONS,
    Checkpoint,
    FacilityLimitReachedError,
    FacilityNotOfferedError,
    Finished,
    Investment,
    InvestmentClosedError,
    NoMarketPricesError,
    NoPhaseRunningError,
    NotEnoughMoneyError,
    NotSelectedError,
    NotStarted,
    NotStorageError,
    PriceAboveCeilingError,
    PriceBelowFloorError,
    PriceSettingClosedError,
    Recap,
    SessionFinishedError,
    SettlementCancelledError,
    SettlementProgress,
    SettlementRunningError,
    TradingPeriod,
    WorkshopSession,
    completed_rounds,
    next_checkpoint,
)
from energetica.workshop.setup import NotAWorkshopRunError
from energetica.workshop.trading import RATIONING, Bidder, TradingOutcome, demand_scale, simulate_trading_period
from energetica.workshop.unlocks import Unlock
from energetica.workshop.weather import representative_weather

from ..._workshop_harness import SessionHarness

FREEPLAY_CONFIG = InstanceConfig.model_validate(
    {
        "name": "Persistent",
        "advertised": True,
        "starts_at": "2026-03-01T00:00:00Z",
        "access": {"policy": "public"},
        "run": {"mode": "freeplay"},
    }
)


def _one_round(round_number: int) -> list[Checkpoint]:
    return [
        Investment(round=round_number),
        *(TradingPeriod(round=round_number, season=season) for season in SEASONS),
        Recap(round=round_number),
    ]


# --- the state machine ----------------------------------------------------------------------


def test_seasons_run_spring_to_winter() -> None:
    assert SEASONS == ("spring", "summer", "autumn", "winter")


def test_advancing_walks_every_round_in_order_and_then_finishes() -> None:
    checkpoint: Checkpoint = NotStarted()
    visited = []
    while not isinstance(checkpoint, Finished):
        checkpoint = next_checkpoint(checkpoint, round_count=2)
        visited.append(checkpoint)

    assert visited == [*_one_round(1), *_one_round(2), Finished()]


def test_a_single_round_session_finishes_after_its_recap() -> None:
    assert next_checkpoint(Recap(round=1), round_count=1) == Finished()


def test_nothing_follows_the_end_of_the_session() -> None:
    with pytest.raises(SessionFinishedError):
        next_checkpoint(Finished(), round_count=3)


# --- the session ----------------------------------------------------------------------------


def test_a_new_session_waits_for_the_facilitator_before_round_one(harness: SessionHarness) -> None:
    session = harness.open()

    assert session.checkpoint == NotStarted()
    assert harness.players(session) == []


def test_opening_rejects_a_freeplay_run(harness: SessionHarness) -> None:
    with pytest.raises(NotAWorkshopRunError):
        harness.open(FREEPLAY_CONFIG)


def test_the_session_sits_at_its_checkpoint_until_advanced(harness: SessionHarness) -> None:
    session = harness.open()
    harness.advance(session)

    harness.enter(session, "alice")

    assert session.checkpoint == Investment(round=1)


def test_an_empty_round_advances_through_to_recap_and_into_round_two(harness: SessionHarness) -> None:
    session = harness.open(round_count=2)

    visited = [harness.advance(session) for _ in range(7)]

    assert visited == [*_one_round(1), Investment(round=2)]
    assert session.checkpoint == Investment(round=2)


def test_advancing_past_the_end_raises_and_leaves_the_session_finished(harness: SessionHarness) -> None:
    session = harness.open(round_count=1)
    for _ in range(7):
        harness.advance(session)
    assert session.checkpoint == Finished()

    with pytest.raises(SessionFinishedError):
        harness.advance(session)
    assert session.checkpoint == Finished()


def test_everyone_who_joins_is_in_the_one_session(harness: SessionHarness) -> None:
    session = harness.open()

    alice = harness.enter(session, "alice")
    bob = harness.enter(session, "bob")

    assert [player.seat_id for player in harness.players(session)] == [alice.seat_id, bob.seat_id]


def test_round_count_must_be_positive(harness: SessionHarness) -> None:
    with pytest.raises(ValueError):
        harness.open(round_count=0)


# --- surviving a restart --------------------------------------------------------------------


def test_the_checkpoint_survives_a_restart(harness: SessionHarness) -> None:
    session = harness.open(round_count=2)
    for _ in range(3):
        harness.advance(session)

    reopened = harness.open()

    assert reopened.checkpoint == TradingPeriod(round=1, season="summer")
    assert reopened.round_count == 2


def test_players_survive_a_restart(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice", cash=123.0)
    harness.enter(session, "bob")
    harness.advance(session)

    reopened = harness.open()

    players = harness.players(reopened)
    assert [(p.seat_id, p.name, p.money) for p in players] == [(1, "alice", 123.0), (2, "bob", 50_000_000.0)]


def test_owned_facilities_survive_a_restart(harness: SessionHarness) -> None:
    session = harness.open()
    owned = [
        OwnedFacility(facility=FacilityId.ONSHORE_WIND_TURBINE, built_round=1),
        OwnedFacility(facility=FacilityId.NUCLEAR_REACTOR, built_round=1),
    ]
    harness.enter(session, "alice", owned=owned)
    harness.enter(session, "bob")
    harness.advance(session)

    reopened = harness.open()

    assert [player.owned_facilities for player in harness.players(reopened)] == [owned, []]


def test_a_rejoin_after_a_restart_returns_the_saved_player(harness: SessionHarness) -> None:
    harness.enter(harness.open(), "alice")

    reopened = harness.open()
    player = harness.enter(reopened, "alice")

    assert [player.seat_id for player in harness.players(reopened)] == [player.seat_id]


def test_the_round_count_given_on_reopening_does_not_override_the_saved_one(harness: SessionHarness) -> None:
    harness.open(round_count=2)

    assert harness.open(round_count=5).round_count == 2


def test_an_unreadable_saved_session_fails_loudly_rather_than_starting_over(harness: SessionHarness) -> None:
    """Starting a fresh session over a broken file would silently throw away a running session."""
    harness.path.write_text("{not json", encoding="utf-8")

    with pytest.raises(ValueError):
        harness.open()


def test_a_session_is_saved_as_soon_as_it_is_opened(harness: SessionHarness) -> None:
    harness.open()

    assert harness.path.exists()


def test_a_failed_save_leaves_the_checkpoint_where_it_was(harness: SessionHarness) -> None:
    session = harness.open()
    harness.fail_next_save()

    with pytest.raises(OSError):
        harness.advance(session)

    assert session.checkpoint == NotStarted()


def test_a_failed_save_undoes_the_join(harness: SessionHarness) -> None:
    session = harness.open()
    harness.fail_next_save()

    with pytest.raises(OSError):
        harness.enter(session, "alice")

    assert harness.players(session) == []


# --- phase timers (#996) --------------------------------------------------------------------


def test_no_phase_is_timed_before_the_session_starts(harness: SessionHarness) -> None:
    session = harness.open()

    assert session.phase_timer is None


def test_the_investment_phase_opens_with_eight_minutes(harness: SessionHarness) -> None:
    session = harness.open()

    harness.advance(session)

    assert session.phase_timer == PhaseTimer(started_at=harness.clock.now, duration=timedelta(minutes=8))


def test_each_trading_period_opens_its_own_five_minute_price_setting_window(harness: SessionHarness) -> None:
    session = harness.open()
    harness.advance(session)

    for _ in SEASONS:
        harness.clock.tick(minutes=20)
        harness.advance(session)
        assert session.phase_timer == PhaseTimer(started_at=harness.clock.now, duration=timedelta(minutes=5))


def test_recap_and_the_end_of_the_session_are_not_timed(harness: SessionHarness) -> None:
    session = harness.open(round_count=1)
    for _ in range(6):
        harness.advance(session)
    assert session.checkpoint == Recap(round=1)
    assert session.phase_timer is None

    harness.advance(session)

    assert session.checkpoint == Finished()
    assert session.phase_timer is None


def test_running_out_of_time_does_not_advance_the_session(harness: SessionHarness) -> None:
    session = harness.open()
    harness.advance(session)

    harness.clock.tick(hours=5)

    assert session.checkpoint == Investment(round=1)
    assert session.phase_timer is not None
    assert not session.phase_timer.is_active(harness.clock.now)


def test_the_facilitator_extends_the_running_phase(harness: SessionHarness) -> None:
    session = harness.open()
    harness.advance(session)
    harness.clock.tick(minutes=7)

    timer = session.extend_phase(timedelta(minutes=2))

    assert session.phase_timer == timer
    assert timer.remaining(harness.clock.now) == timedelta(minutes=3)


def test_a_phase_cannot_be_extended_when_none_is_running(harness: SessionHarness) -> None:
    session = harness.open()

    with pytest.raises(NoPhaseRunningError):
        session.extend_phase(timedelta(minutes=1))


def test_a_phase_that_has_closed_cannot_be_extended(harness: SessionHarness) -> None:
    """Once a window closes its results may be computed, so reopening it is not allowed."""
    session = harness.open()
    harness.advance(session)
    harness.clock.tick(minutes=8)

    with pytest.raises(NoPhaseRunningError):
        session.extend_phase(timedelta(minutes=1))
    assert session.phase_timer == PhaseTimer(
        started_at=harness.clock.now - timedelta(minutes=8), duration=timedelta(minutes=8)
    )


def test_advancing_drops_the_previous_phases_extensions(harness: SessionHarness) -> None:
    session = harness.open()
    harness.advance(session)
    session.extend_phase(timedelta(minutes=4))

    harness.advance(session)

    assert session.phase_timer is not None
    assert session.phase_timer.extensions == ()


def test_a_phase_timer_and_its_extensions_survive_a_restart(harness: SessionHarness) -> None:
    session = harness.open()
    harness.advance(session)
    session.extend_phase(timedelta(minutes=2))

    reopened = harness.open()

    assert reopened.phase_timer == session.phase_timer


def test_a_failed_save_leaves_the_phase_unextended(harness: SessionHarness) -> None:
    session = harness.open()
    harness.advance(session)
    before = session.phase_timer
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.extend_phase(timedelta(minutes=1))

    assert session.phase_timer == before


# --- the investment selection (#999) --------------------------------------------------------


def _investing(harness: SessionHarness, *, money: float = 200_000_000.0) -> WorkshopSession:
    """A session in Round 1's Investment phase, with Alice (account 1) holding ``money``."""
    session = harness.open()
    harness.enter(session, "alice", cash=money)
    harness.advance(session)
    return session


def test_a_player_selects_facilities_during_the_investment_window_without_paying_yet(harness: SessionHarness) -> None:
    session = _investing(harness)

    session.select(1, FacilityId.GAS_BURNER)
    session.select(1, FacilityId.GAS_BURNER)
    session.select(1, FacilityId.SMALL_WATER_DAM)

    alice = harness.player(session, 1)
    assert alice.selection == [FacilityId.GAS_BURNER, FacilityId.GAS_BURNER, FacilityId.SMALL_WATER_DAM]
    assert alice.money == 200_000_000.0
    assert alice.owned_facilities == []


def test_selecting_after_the_investment_timer_runs_out_is_rejected(harness: SessionHarness) -> None:
    session = _investing(harness)
    harness.clock.tick(minutes=8)

    with pytest.raises(InvestmentClosedError):
        session.select(1, FacilityId.GAS_BURNER)

    assert harness.player(session, 1).selection == []


def test_selecting_before_the_session_starts_is_rejected(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice")

    with pytest.raises(InvestmentClosedError):
        session.select(1, FacilityId.GAS_BURNER)


def test_a_selection_cannot_cost_more_than_the_players_money(harness: SessionHarness) -> None:
    # A gas burner costs 8,000,000 and, in a 3-Round session, a small water dam 22,000,000.
    session = _investing(harness, money=40_000_000.0)
    session.select(1, FacilityId.GAS_BURNER)
    session.select(1, FacilityId.SMALL_WATER_DAM)

    with pytest.raises(NotEnoughMoneyError):
        session.select(1, FacilityId.SMALL_WATER_DAM)

    assert harness.player(session, 1).selection == [FacilityId.GAS_BURNER, FacilityId.SMALL_WATER_DAM]


@pytest.mark.parametrize(
    ("round_count", "reactor", "dam"),
    [(3, 53_000_000, 22_000_000), (4, 60_000_000, 25_000_000), (5, 70_000_000, 25_000_000)],
)
def test_nuclear_and_dams_are_priced_for_the_sessions_length(
    harness: SessionHarness, round_count: int, reactor: float, dam: float
) -> None:
    session = harness.open(round_count=round_count)

    assert session.facility_price(FacilityId.NUCLEAR_REACTOR, round_number=1) == reactor
    assert session.facility_price(FacilityId.SMALL_WATER_DAM, round_number=1) == dam
    assert session.facility_price(FacilityId.GAS_BURNER, round_number=1) == CATALOG[FacilityId.GAS_BURNER].base_price


def test_a_selection_can_spend_every_last_coin(harness: SessionHarness) -> None:
    session = _investing(harness, money=16_000_000.0)

    session.select(1, FacilityId.GAS_BURNER)
    session.select(1, FacilityId.GAS_BURNER)

    assert harness.player(session, 1).selection == [FacilityId.GAS_BURNER, FacilityId.GAS_BURNER]


# --- the dam limit (#1223) ------------------------------------------------------------------

SMALL_DAM = FacilityId.SMALL_WATER_DAM
LARGE_DAM = FacilityId.LARGE_WATER_DAM


def test_a_player_can_select_at_most_three_of_each_dam(harness: SessionHarness) -> None:
    session = _investing(harness, money=500_000_000.0)
    harness.set_unlocks(session, [Unlock(facility=LARGE_DAM, round=1, trigger="investment_threshold")])
    for _ in range(3):
        session.select(1, SMALL_DAM)
        session.select(1, LARGE_DAM)

    with pytest.raises(FacilityLimitReachedError):
        session.select(1, SMALL_DAM)
    with pytest.raises(FacilityLimitReachedError):
        session.select(1, LARGE_DAM)

    assert harness.player(session, 1).selection == [SMALL_DAM, LARGE_DAM] * 3


def test_only_dams_are_limited() -> None:
    limited = {facility.id: facility.max_owned for facility in CATALOG.values() if facility.max_owned is not None}

    assert limited == {SMALL_DAM: 3, LARGE_DAM: 3}


def test_a_facility_without_a_limit_can_be_selected_any_number_of_times(harness: SessionHarness) -> None:
    session = _investing(harness, money=500_000_000.0)

    for _ in range(4):
        session.select(1, FacilityId.GAS_BURNER)

    assert harness.player(session, 1).selection == [FacilityId.GAS_BURNER] * 4


def test_removing_a_selected_dam_frees_its_place(harness: SessionHarness) -> None:
    session = _investing(harness)
    for _ in range(3):
        session.select(1, SMALL_DAM)

    session.deselect(1, SMALL_DAM)
    session.select(1, SMALL_DAM)

    assert harness.player(session, 1).selection == [SMALL_DAM] * 3


def test_dams_already_owned_count_towards_the_limit(harness: SessionHarness) -> None:
    session = _investing(harness)
    harness.set_owned_facilities(session, 1, [OwnedFacility(facility=SMALL_DAM, built_round=1)] * 2)
    session.select(1, SMALL_DAM)

    with pytest.raises(FacilityLimitReachedError):
        session.select(1, SMALL_DAM)


def test_dams_under_construction_count_towards_the_limit(harness: SessionHarness) -> None:
    # Dams have no construction lag, so one built in a later Round stands in for one still under construction.
    session = _investing(harness)
    under_construction = OwnedFacility(facility=SMALL_DAM, built_round=2)
    assert lifetime_left(under_construction, current_round=1).under_construction
    harness.set_owned_facilities(session, 1, [under_construction] * 3)

    with pytest.raises(FacilityLimitReachedError):
        session.select(1, SMALL_DAM)


def test_a_dam_can_be_bought_again_once_one_retires(harness: SessionHarness) -> None:
    # A small dam works for 6 Rounds, so one built in Round -4 works in Round 1 and retires as Round 2 starts.
    session = harness.open()
    alice = harness.enter(session, "alice", owned=[OwnedFacility(facility=SMALL_DAM, built_round=-4)] * 3)
    harness.advance(session)
    with pytest.raises(FacilityLimitReachedError):
        session.select(1, SMALL_DAM)
    harness.advance_to(session, Investment(round=2))
    harness.set_cash(session, 1, 500_000_000.0)

    for _ in range(3):
        session.select(1, SMALL_DAM)
    with pytest.raises(FacilityLimitReachedError):
        session.select(1, SMALL_DAM)

    assert alice.owned_facilities == []


def test_a_facility_the_session_does_not_offer_cannot_be_selected(harness: SessionHarness) -> None:
    session = _investing(harness)

    with pytest.raises(FacilityNotOfferedError):
        session.select(1, FacilityId.CSP_SOLAR)


def test_a_player_removes_one_copy_from_their_selection(harness: SessionHarness) -> None:
    session = _investing(harness)
    for facility in (FacilityId.GAS_BURNER, FacilityId.SMALL_WATER_DAM, FacilityId.GAS_BURNER):
        session.select(1, facility)

    session.deselect(1, FacilityId.GAS_BURNER)

    assert harness.player(session, 1).selection == [FacilityId.GAS_BURNER, FacilityId.SMALL_WATER_DAM]


def test_removing_a_facility_that_is_not_selected_is_rejected(harness: SessionHarness) -> None:
    session = _investing(harness)

    with pytest.raises(NotSelectedError):
        session.deselect(1, FacilityId.GAS_BURNER)


def test_removing_after_the_investment_timer_runs_out_is_rejected(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    harness.clock.tick(minutes=8)

    with pytest.raises(InvestmentClosedError):
        session.deselect(1, FacilityId.GAS_BURNER)

    assert harness.player(session, 1).selection == [FacilityId.GAS_BURNER]


def test_every_players_selection_is_bought_once_the_investment_timer_runs_out(harness: SessionHarness) -> None:
    session = _investing(harness)
    harness.enter(session, "bob", cash=50_000_000.0)
    session.select(1, FacilityId.GAS_BURNER)
    session.select(1, FacilityId.NUCLEAR_REACTOR)
    session.select(2, FacilityId.SMALL_WATER_DAM)
    harness.clock.tick(minutes=8)

    assert session.buy_selections() is True

    alice, bob = harness.player(session, 1), harness.player(session, 2)
    assert alice.owned_facilities == [
        OwnedFacility(facility=FacilityId.GAS_BURNER, built_round=1),
        OwnedFacility(facility=FacilityId.NUCLEAR_REACTOR, built_round=1),
    ]
    assert alice.money == 200_000_000.0 - 8_000_000 - 53_000_000  # the reactor and dam at their 3-Round prices
    assert bob.owned_facilities == [OwnedFacility(facility=FacilityId.SMALL_WATER_DAM, built_round=1)]
    assert bob.money == 50_000_000.0 - 22_000_000
    assert alice.selection == bob.selection == []


def test_nothing_is_bought_while_the_investment_timer_runs(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    harness.clock.tick(minutes=7)

    assert session.buy_selections() is False

    assert harness.player(session, 1).selection == [FacilityId.GAS_BURNER]
    assert harness.player(session, 1).owned_facilities == []


def test_buying_twice_charges_once(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    harness.clock.tick(minutes=8)
    session.buy_selections()

    assert session.buy_selections() is False

    assert harness.player(session, 1).money == 200_000_000.0 - 8_000_000
    assert len(harness.player(session, 1).owned_facilities) == 1


def test_advancing_while_the_investment_phase_is_open_closes_it_and_stays(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    harness.clock.tick(minutes=3)

    assert session.advance() == Investment(round=1)

    assert not session.investment_open()
    with pytest.raises(InvestmentClosedError):
        session.select(1, FacilityId.GAS_BURNER)
    assert session.buy_selections()
    assert session.advance() == TradingPeriod(round=1, season="spring")


def test_advancing_out_of_the_investment_phase_buys_any_selection_left(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    harness.clock.tick(minutes=8)

    session.advance()

    alice = harness.player(session, 1)
    assert alice.owned_facilities == [OwnedFacility(facility=FacilityId.GAS_BURNER, built_round=1)]
    assert alice.money == 200_000_000.0 - 8_000_000
    assert alice.selection == []


def test_a_selection_survives_a_restart(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    session.select(1, FacilityId.SMALL_WATER_DAM)
    session.deselect(1, FacilityId.SMALL_WATER_DAM)

    reopened = harness.open()

    assert harness.player(reopened, 1).selection == [FacilityId.GAS_BURNER]


def test_a_purchase_survives_a_restart(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    harness.clock.tick(minutes=8)
    session.buy_selections()

    reopened = harness.open()

    alice = harness.player(reopened, 1)
    assert alice.owned_facilities == [OwnedFacility(facility=FacilityId.GAS_BURNER, built_round=1)]
    assert alice.money == 200_000_000.0 - 8_000_000
    assert alice.selection == []


def test_each_purchase_is_kept_with_its_round_and_price_and_survives_a_restart(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    session.select(1, FacilityId.GAS_BURNER)
    harness.clock.tick(minutes=8)
    session.buy_selections()

    reopened = harness.open()

    gas = Purchase(facility=FacilityId.GAS_BURNER, round=1, price=8_000_000)
    assert harness.player(reopened, 1).purchases == [gas, gas]


def test_a_failed_save_undoes_the_selection_change(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.select(1, FacilityId.SMALL_WATER_DAM)
    harness.fail_next_save()
    with pytest.raises(OSError):
        session.deselect(1, FacilityId.GAS_BURNER)

    assert harness.player(session, 1).selection == [FacilityId.GAS_BURNER]


def test_a_failed_save_undoes_the_purchase(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    harness.clock.tick(minutes=8)
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.buy_selections()

    alice = harness.player(session, 1)
    assert (alice.money, alice.owned_facilities, alice.selection) == (200_000_000.0, [], [FacilityId.GAS_BURNER])


def test_an_advance_that_fails_to_save_does_not_buy_the_selection(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.select(1, FacilityId.GAS_BURNER)
    harness.clock.tick(minutes=8)
    # Only the save that moves the session on fails. A purchase saved on its own beforehand would get through.
    harness.fail_next_save(at=TradingPeriod(round=1, season="spring"))

    # Advanced at once, before the app has bought the selection as `harness.advance` would have it do.
    with pytest.raises(OSError):
        session.advance()

    for kept in (session, harness.open()):
        alice = harness.player(kept, 1)
        assert kept.checkpoint == Investment(round=1)
        assert (alice.money, alice.owned_facilities, alice.selection) == (200_000_000.0, [], [FacilityId.GAS_BURNER])


# --- automatic retirement (#1000) -----------------------------------------------------------

# A PV solar farm built in Round 1 works in Rounds 1 and 2. A nuclear reactor built in Round 1 works
# from Round 2 to Round 7.
SOLAR = OwnedFacility(facility=FacilityId.PV_SOLAR, built_round=1)
REACTOR = OwnedFacility(facility=FacilityId.NUCLEAR_REACTOR, built_round=1)


def _owning_solar_and_reactor(harness: SessionHarness) -> WorkshopSession:
    """A session at Round 2's Recap, with Alice (account 1) owning ``SOLAR`` and ``REACTOR``."""
    session = harness.open()
    harness.enter(session, "alice", owned=[SOLAR, REACTOR])
    harness.advance_to(session, Recap(round=2))
    return session


def test_a_facility_stays_on_the_roster_through_its_last_round(harness: SessionHarness) -> None:
    session = _owning_solar_and_reactor(harness)

    assert harness.player(session, 1).owned_facilities == [SOLAR, REACTOR]


def test_a_facility_retires_by_itself_the_round_after_its_lifetime_ends(harness: SessionHarness) -> None:
    session = _owning_solar_and_reactor(harness)

    harness.advance(session)

    assert session.checkpoint == Investment(round=3)
    assert harness.player(session, 1).owned_facilities == [REACTOR]


def test_a_retirement_survives_a_restart(harness: SessionHarness) -> None:
    session = _owning_solar_and_reactor(harness)
    harness.advance(session)

    reopened = harness.open()

    assert harness.player(reopened, 1).owned_facilities == [REACTOR]


def test_an_advance_that_fails_to_save_retires_nothing(harness: SessionHarness) -> None:
    session = _owning_solar_and_reactor(harness)
    harness.fail_next_save()

    with pytest.raises(OSError):
        harness.advance(session)

    assert session.checkpoint == Recap(round=2)
    assert harness.player(session, 1).owned_facilities == [SOLAR, REACTOR]


# --- storage reinvest-or-lose (#1001) -------------------------------------------------------

# Lithium-ion batteries last one Round, so batteries built in Round 1 retire as Round 2 starts.
BATTERIES = FacilityId.LITHIUM_ION_BATTERIES
BATTERY_CAPACITY = CATALOG[BATTERIES].base_storage_capacity or 0.0


def _batteries_retiring(harness: SessionHarness) -> WorkshopSession:
    """A session in Round 2's open Investment phase. Alice (account 1) owned three batteries in Round 1,
    which held half their capacity when they retired.
    """
    session = harness.open()
    harness.enter(session, "alice", owned=[OwnedFacility(facility=BATTERIES, built_round=1)] * 3)
    harness.advance_to(session, Recap(round=1))
    # Set after Round 1's Trading periods, which charge and discharge the batteries.
    harness.set_stored_energy(session, 1, {BATTERIES: 1.5 * BATTERY_CAPACITY})
    harness.advance(session)
    # Set once Round 2 has started, which sets every player's cash for it (#1016).
    harness.set_cash(session, 1, 10_000_000.0)
    return session


def test_retired_storage_keeps_its_energy_while_the_investment_phase_is_open(harness: SessionHarness) -> None:
    session = _batteries_retiring(harness)

    alice = harness.player(session, 1)
    assert alice.owned_facilities == []
    assert alice.stored_energy == {BATTERIES: 1.5 * BATTERY_CAPACITY}


def test_storage_bought_to_replace_retired_storage_takes_its_energy(harness: SessionHarness) -> None:
    session = _batteries_retiring(harness)
    session.select(1, BATTERIES)
    session.select(1, BATTERIES)
    harness.clock.tick(minutes=8)

    session.buy_selections()

    assert harness.player(session, 1).stored_energy == {BATTERIES: 1.5 * BATTERY_CAPACITY}


def test_energy_the_replacement_cannot_hold_is_lost(harness: SessionHarness) -> None:
    session = _batteries_retiring(harness)
    session.select(1, BATTERIES)
    harness.clock.tick(minutes=8)

    session.buy_selections()

    assert harness.player(session, 1).stored_energy == {BATTERIES: pytest.approx(BATTERY_CAPACITY)}


def test_energy_is_lost_when_the_investment_phase_closes_without_a_replacement(harness: SessionHarness) -> None:
    session = _batteries_retiring(harness)

    harness.advance(session)

    assert harness.player(session, 1).stored_energy == {}


def test_stored_energy_survives_a_restart(harness: SessionHarness) -> None:
    _batteries_retiring(harness)

    reopened = harness.open()

    assert harness.player(reopened, 1).stored_energy == {BATTERIES: 1.5 * BATTERY_CAPACITY}


def test_a_failed_save_keeps_the_energy_that_would_be_lost(harness: SessionHarness) -> None:
    session = _batteries_retiring(harness)
    harness.fail_next_save()

    with pytest.raises(OSError):
        harness.advance(session)

    assert harness.player(session, 1).stored_energy == {BATTERIES: 1.5 * BATTERY_CAPACITY}


# --- price setting (#1002) ------------------------------------------------------------------

GAS = FacilityId.GAS_BURNER


def _trading(harness: SessionHarness) -> WorkshopSession:
    """A session in Round 1's spring Trading period, its price-setting window open. Alice (account 1) owns
    six gas burners, enough to keep the grid up, and batteries.
    """
    session = harness.open()
    owned = [OwnedFacility(facility=GAS, built_round=1)] * 6 + [OwnedFacility(facility=BATTERIES, built_round=1)]
    harness.enter(session, "alice", owned=owned)
    harness.advance(session)
    harness.advance(session)
    return session


def test_a_player_starts_with_the_default_prices(harness: SessionHarness) -> None:
    session = harness.open()

    assert harness.enter(session, "alice").prices == DEFAULT_PRICES


def test_a_player_changes_prices_while_the_price_setting_window_is_open(harness: SessionHarness) -> None:
    session = _trading(harness)

    session.set_price(1, GAS, "sell", 80.0)
    session.set_price(1, GAS, "sell", 90.0)
    session.set_price(1, BATTERIES, "buy", 30.0)

    prices = harness.player(session, 1).prices
    assert (prices.sell[GAS], prices.buy[BATTERIES]) == (90.0, 30.0)


def test_a_price_can_go_down_to_the_floor_but_not_below(harness: SessionHarness) -> None:
    session = _trading(harness)

    session.set_price(1, GAS, "sell", PRICE_FLOOR)
    with pytest.raises(PriceBelowFloorError):
        session.set_price(1, GAS, "sell", PRICE_FLOOR - 0.01)

    assert harness.player(session, 1).prices.sell[GAS] == PRICE_FLOOR


@pytest.mark.parametrize(("facility", "side"), [(GAS, "sell"), (BATTERIES, "buy")], ids=["sell", "storage buy"])
def test_a_price_can_go_up_to_the_ceiling_but_not_above(
    harness: SessionHarness, facility: FacilityId, side: PriceSide
) -> None:
    session = _trading(harness)

    session.set_price(1, facility, side, PRICE_CEILING)
    with pytest.raises(PriceAboveCeilingError):
        session.set_price(1, facility, side, PRICE_CEILING + 0.01)

    prices = harness.player(session, 1).prices
    assert (prices.sell if side == "sell" else prices.buy)[facility] == PRICE_CEILING


def test_a_facility_that_is_not_storage_has_no_buy_price(harness: SessionHarness) -> None:
    session = _trading(harness)

    with pytest.raises(NotStorageError):
        session.set_price(1, GAS, "buy", 10.0)


@pytest.mark.parametrize("price", [float("nan"), float("inf")])
def test_a_price_must_be_a_finite_number(harness: SessionHarness, price: float) -> None:
    session = _trading(harness)

    with pytest.raises(PriceBelowFloorError):
        session.set_price(1, GAS, "sell", price)


def test_prices_are_locked_once_the_window_runs_out(harness: SessionHarness) -> None:
    session = _trading(harness)
    harness.clock.tick(minutes=5)

    with pytest.raises(PriceSettingClosedError):
        session.set_price(1, GAS, "sell", 80.0)

    assert harness.player(session, 1).prices == DEFAULT_PRICES


def test_prices_cannot_be_set_outside_a_trading_period(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice")

    with pytest.raises(PriceSettingClosedError):
        session.set_price(1, GAS, "sell", 80.0)
    harness.advance(session)
    with pytest.raises(PriceSettingClosedError):
        session.set_price(1, GAS, "sell", 80.0)


def test_the_prices_of_a_completed_period_are_kept_for_the_types_the_player_had_operating(
    harness: SessionHarness,
) -> None:
    session = _trading(harness)
    session.set_price(1, GAS, "sell", 80.0)

    harness.advance(session)

    assert harness.player(session, 1).locked_prices == [
        LockedPrices(
            round=1,
            season="spring",
            prices=PriceSheet(sell={GAS: 80.0, BATTERIES: 150.0}, buy={BATTERIES: 60.0}),
        )
    ]


def test_the_next_window_starts_from_the_last_periods_prices(harness: SessionHarness) -> None:
    session = _trading(harness)
    session.set_price(1, GAS, "sell", 80.0)
    harness.advance(session)

    session.set_price(1, BATTERIES, "sell", 700.0)
    harness.advance(session)

    [spring, summer] = harness.player(session, 1).locked_prices
    assert (spring.season, spring.prices.sell) == ("spring", {GAS: 80.0, BATTERIES: 150.0})
    assert (summer.season, summer.prices.sell) == ("summer", {GAS: 80.0, BATTERIES: 700.0})


def test_a_player_with_nothing_operating_keeps_no_prices_for_the_period(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice", owned=[OwnedFacility(facility=FacilityId.NUCLEAR_REACTOR, built_round=1)])
    for _ in range(3):
        harness.advance(session)

    assert harness.player(session, 1).locked_prices == []


def test_prices_survive_a_restart(harness: SessionHarness) -> None:
    session = _trading(harness)
    session.set_price(1, GAS, "sell", 80.0)
    harness.advance(session)
    session.set_price(1, GAS, "sell", 70.0)

    reopened = harness.open()

    alice = harness.player(reopened, 1)
    assert alice.prices.sell[GAS] == 70.0
    assert [locked.prices.sell[GAS] for locked in alice.locked_prices] == [80.0]


def test_a_failed_save_undoes_the_price_change(harness: SessionHarness) -> None:
    session = _trading(harness)
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.set_price(1, GAS, "sell", 80.0)

    assert harness.player(session, 1).prices == DEFAULT_PRICES


def test_an_advance_that_fails_to_save_keeps_no_prices(harness: SessionHarness) -> None:
    session = _trading(harness)
    harness.fail_next_save()

    with pytest.raises(OSError):
        harness.advance(session)

    assert session.checkpoint == TradingPeriod(round=1, season="spring")
    assert harness.player(session, 1).locked_prices == []


# --- the room's prices (#1299) ----------------------------------------------------------------


def _quote(price: float, previous: float | None = None, *, default: float) -> QuotedPrice:
    return QuotedPrice(price=price, previous=previous, default=default)


def test_the_room_sees_every_players_live_prices_for_the_types_they_have_operating(harness: SessionHarness) -> None:
    session = _trading(harness)
    harness.enter(session, "bob")
    session.set_price(1, GAS, "sell", 80.0)

    room = session.market_prices(TradingPeriod(round=1, season="spring"))

    assert room.live
    assert room.players == [
        PlayerQuotes(
            seat_id=1,
            name="alice",
            sell={GAS: _quote(80.0, default=90.0), BATTERIES: _quote(150.0, default=150.0)},
            buy={BATTERIES: _quote(60.0, default=60.0)},
        ),
        PlayerQuotes(seat_id=2, name="bob", sell={}, buy={}),
    ]


def test_the_room_lists_every_type_someone_has_a_price_for_in_catalog_order(harness: SessionHarness) -> None:
    session = _trading(harness)
    harness.enter(session, "bob")
    harness.advance(session)

    room = session.market_prices(TradingPeriod(round=1, season="spring"))

    # Whatever the reader owns or can buy now: a settled period lists the types it ran.
    assert room.facilities == [
        MarketFacility(id=facility, name=CATALOG[facility].name) for facility in CATALOG if facility in (GAS, BATTERIES)
    ]


def test_each_price_is_compared_with_the_one_the_last_period_ran_at(harness: SessionHarness) -> None:
    session = _trading(harness)
    session.set_price(1, GAS, "sell", 90.0)
    harness.advance(session)

    session.set_price(1, GAS, "sell", 200.0)
    session.set_price(1, GAS, "sell", 150.0)
    [alice] = session.market_prices(TradingPeriod(round=1, season="summer")).players

    assert alice.sell == {
        GAS: _quote(150.0, previous=90.0, default=90.0),
        BATTERIES: _quote(150.0, previous=150.0, default=150.0),
    }
    assert alice.buy == {BATTERIES: _quote(60.0, previous=60.0, default=60.0)}


def test_a_settled_period_shows_the_prices_it_ran_at(harness: SessionHarness) -> None:
    session = _trading(harness)
    session.set_price(1, GAS, "sell", 90.0)
    harness.advance(session)
    session.set_price(1, GAS, "sell", 120.0)
    harness.advance(session)
    session.set_price(1, GAS, "sell", 50.0)

    room = session.market_prices(TradingPeriod(round=1, season="summer"))

    assert not room.live
    [alice] = room.players
    assert alice.sell[GAS] == _quote(120.0, previous=90.0, default=90.0)


def test_prices_stop_being_live_when_the_window_closes(harness: SessionHarness) -> None:
    session = _trading(harness)
    session.advance()

    room = session.market_prices(TradingPeriod(round=1, season="spring"))

    assert not room.live
    assert room.players[0].sell[GAS] == _quote(DEFAULT_PRICES.sell[GAS], default=DEFAULT_PRICES.sell[GAS])


def test_a_period_that_has_not_started_has_no_prices(harness: SessionHarness) -> None:
    session = _trading(harness)

    with pytest.raises(NoMarketPricesError):
        session.market_prices(TradingPeriod(round=1, season="summer"))
    with pytest.raises(NoMarketPricesError):
        session.market_prices(TradingPeriod(round=2, season="spring"))


# --- the Trading-period engine (#1003) ------------------------------------------------------

FLEET = [
    OwnedFacility(facility=FacilityId.COMBINED_CYCLE, built_round=1),
    OwnedFacility(facility=FacilityId.COMBINED_CYCLE, built_round=1),
    OwnedFacility(facility=FacilityId.COMBINED_CYCLE, built_round=1),
    OwnedFacility(facility=FacilityId.ONSHORE_WIND_TURBINE, built_round=1),
    OwnedFacility(facility=BATTERIES, built_round=1),
]


def _pricing(harness: SessionHarness) -> WorkshopSession:
    """A session in Round 1's spring Trading period, its price-setting window open. Alice (account 1) owns
    ``FLEET`` and starts with a quarter of her batteries charged.
    """
    session = harness.open()
    harness.enter(session, "alice", owned=FLEET)
    harness.set_stored_energy(session, 1, {BATTERIES: BATTERY_CAPACITY / 4})
    harness.advance(session)
    harness.advance(session)
    return session


def _expected_outcome(session: WorkshopSession, alice: WorkshopPlayer) -> TradingOutcome:
    """What the engine makes of Alice's spring, run directly on the session's inputs."""
    assert session.demand_amplitude is not None
    return simulate_trading_period(
        [Bidder(1, FLEET, alice.prices, {BATTERIES: BATTERY_CAPACITY / 4})],
        round_number=1,
        season="spring",
        round_format=session.current_format(),
        amplitude=session.demand_amplitude,
        curve=national_demand_curve(),
        weather=representative_weather(session.weather_seed),
    )


def test_a_trading_period_settles_once_its_price_setting_window_runs_out(harness: SessionHarness) -> None:
    session = _pricing(harness)
    session.set_price(1, FacilityId.COMBINED_CYCLE, "sell", 90.0)
    harness.clock.tick(minutes=5)

    assert harness.settle_now(session)

    alice = harness.player(session, 1)
    expected = _expected_outcome(session, alice)
    [result] = alice.trading_results
    # Fuel procurement is automatic, so settling adds the fuel the plants burned (#1009).
    assert result == expected.results[1].model_copy(update={"fuel": result.fuel})
    assert result.fuel_cost > 0
    assert (result.round, result.season) == (1, "spring")
    assert result.facilities[FacilityId.COMBINED_CYCLE].revenue > 0
    assert alice.money == pytest.approx(WORKSHOP_STARTING_BUDGET + result.operating_profit)
    assert alice.stored_energy == expected.stored_energy[1]
    assert [locked.prices.sell[FacilityId.COMBINED_CYCLE] for locked in alice.locked_prices] == [90.0]


def test_the_demand_scales_with_the_players_in_the_first_trading_period(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.enter(session, "bob")
    harness.clock.tick(minutes=5)
    harness.settle_now(session)

    assert session.demand_amplitude == pytest.approx(round_one_amplitude(PER_PLAYER_BASE_AMPLITUDE, headcount=2))

    harness.enter(session, "carol")
    harness.advance(session)
    harness.clock.tick(minutes=5)
    harness.settle_now(session)

    assert session.demand_amplitude == pytest.approx(round_one_amplitude(PER_PLAYER_BASE_AMPLITUDE, headcount=2))


def test_nothing_settles_while_the_price_setting_window_is_open(harness: SessionHarness) -> None:
    session = _pricing(harness)

    assert not harness.settle_now(session)

    alice = harness.player(session, 1)
    assert (alice.trading_results, alice.locked_prices) == ([], [])


def test_a_trading_period_settles_only_once(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)
    harness.settle_now(session)
    money = harness.player(session, 1).money

    assert not harness.settle_now(session)
    harness.advance(session)

    alice = harness.player(session, 1)
    assert alice.money == money
    assert len(alice.trading_results) == len(alice.locked_prices) == 1


def test_advancing_before_the_window_runs_out_closes_it_and_waits_for_the_settlement(harness: SessionHarness) -> None:
    session = _pricing(harness)

    assert session.advance() == TradingPeriod(round=1, season="spring")

    assert not session.price_setting_open()
    assert harness.settle_now(session)
    assert session.advance() == TradingPeriod(round=1, season="summer")
    alice = harness.player(session, 1)
    assert [(result.round, result.season) for result in alice.trading_results] == [(1, "spring")]


def test_the_session_cannot_advance_while_the_period_is_being_simulated(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)
    job = session.start_settlement()
    assert job is not None

    with pytest.raises(SettlementRunningError):
        session.advance()

    session.finish_settlement(job, session.run_settlement(job))
    assert session.advance() == TradingPeriod(round=1, season="summer")


def test_a_period_being_simulated_is_not_started_twice(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)

    assert session.start_settlement() is not None
    assert session.start_settlement() is None


def test_the_simulation_reports_its_progress(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)
    assert session.settlement is None
    job = session.start_settlement()
    assert job is not None

    assert session.settlement == SettlementProgress(TradingPeriod(round=1, season="spring"), 0, 14)
    outcome = session.run_settlement(job)
    assert session.settlement == SettlementProgress(TradingPeriod(round=1, season="spring"), 14, 14)
    session.finish_settlement(job, outcome)
    assert session.settlement is None


def test_an_abandoned_simulation_starts_again(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)
    job = session.start_settlement()
    assert job is not None

    session.abandon_settlement(job)

    assert session.settlement is None
    assert session.start_settlement() is not None


def test_a_player_who_joins_during_the_simulation_gets_nothing_from_it(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)
    job = session.start_settlement()
    assert job is not None

    bob = harness.enter(session, "bob")
    session.finish_settlement(job, session.run_settlement(job))

    assert (bob.money, bob.trading_results) == (WORKSHOP_STARTING_BUDGET, [])
    assert len(harness.player(session, 1).trading_results) == 1


def test_every_trading_period_of_a_round_settles(harness: SessionHarness) -> None:
    session = _pricing(harness)
    for _ in SEASONS:
        harness.advance(session)

    assert session.checkpoint == Recap(round=1)
    seasons = [result.season for result in harness.player(session, 1).trading_results]
    assert seasons == list(SEASONS)


def test_a_settlement_survives_a_restart(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)
    harness.settle_now(session)

    reopened = harness.open()

    before, after = harness.player(session, 1), harness.player(reopened, 1)
    assert after.trading_results == before.trading_results
    assert (after.money, after.stored_energy) == (before.money, before.stored_energy)
    assert (reopened.weather_seed, reopened.demand_amplitude) == (session.weather_seed, session.demand_amplitude)
    assert not harness.settle_now(reopened)


def test_a_session_keeps_its_weather_seed(harness: SessionHarness) -> None:
    session = harness.open()

    assert harness.open().weather_seed == session.weather_seed


def test_a_failed_save_settles_nothing(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)
    alice = harness.player(session, 1)
    before = (alice.money, dict(alice.stored_energy))
    job = session.start_settlement()
    assert job is not None
    outcome = session.run_settlement(job)
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.finish_settlement(job, outcome)

    assert (alice.money, alice.stored_energy) == before
    assert (alice.trading_results, alice.locked_prices) == ([], [])
    assert session.demand_amplitude is None
    # The period still counts as being simulated, so the same result is settled again rather than a new run.
    assert session.start_settlement() is None
    session.finish_settlement(job, outcome)
    assert len(alice.trading_results) == 1
    assert session.settlement is None


def test_a_settled_period_keeps_its_record_across_a_restart(harness: SessionHarness) -> None:
    session = _pricing(harness)
    spring = TradingPeriod(round=1, season="spring")
    assert session.period_record(spring) is None
    harness.clock.tick(minutes=5)

    assert harness.settle_now(session)

    record = session.period_record(spring)
    assert record is not None
    assert (record.round, record.season, record.point_count) == (1, "spring", 7 * 24)
    reopened = harness.open()
    reloaded = reopened.period_record(spring)
    assert reloaded is not None
    assert reloaded.pools == record.pools
    assert reopened.period_record(TradingPeriod(round=1, season="summer")) is None


def test_a_period_is_listed_only_once_its_record_is_written(
    harness: SessionHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A page reading records does not wait for the session's lock, so it must never find a period listed
    # before its record exists.
    session = _pricing(harness)
    spring = TradingPeriod(round=1, season="spring")
    harness.clock.tick(minutes=5)
    listed_while_writing: list[bool] = []
    real_save = TradingPeriodRecord.save

    def save(record: TradingPeriodRecord, record_path: Path) -> None:
        listed_while_writing.append(spring in session.state.recorded_periods)
        real_save(record, record_path)

    monkeypatch.setattr(TradingPeriodRecord, "save", save)

    assert harness.settle_now(session)

    assert listed_while_writing == [False]
    assert spring in session.state.recorded_periods


def test_a_record_read_once_is_kept_in_memory(harness: SessionHarness) -> None:
    session = _pricing(harness)
    spring = TradingPeriod(round=1, season="spring")
    harness.clock.tick(minutes=5)
    assert harness.settle_now(session)

    first = session.period_record(spring)
    session.record_path(spring).unlink()

    assert session.period_record(spring) is first


def test_a_record_the_session_does_not_list_is_never_read(harness: SessionHarness) -> None:
    # The record is written, then the session's own save fails, so the period is not settled.
    session = _pricing(harness)
    spring = TradingPeriod(round=1, season="spring")
    harness.clock.tick(minutes=5)
    job = session.start_settlement()
    assert job is not None
    outcome = session.run_settlement(job)
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.finish_settlement(job, outcome)

    assert session.record_path(spring).exists()
    assert session.period_record(spring) is None


def test_a_cancelled_simulation_stops_and_changes_nothing(harness: SessionHarness) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)
    job = session.start_settlement()
    assert job is not None

    job.cancelled.set()

    with pytest.raises(SettlementCancelledError):
        session.run_settlement(job)
    assert harness.player(session, 1).trading_results == []


def test_a_trading_period_settles_to_the_scaled_week_worked_out_by_hand(harness: SessionHarness) -> None:
    # Four combined cycles (320 MW) asking 100 meet every tier of demand willing to pay at least 100: 160% of
    # nominal demand, which stays under 190 MW for one player in spring. Above them the next tier pays only 80, so
    # every hourly clearing sells 1.6 x nominal demand at 100.
    session = harness.open()
    plants = [OwnedFacility(facility=FacilityId.COMBINED_CYCLE, built_round=1)] * 4
    harness.enter(session, "alice", owned=plants)
    harness.advance(session)
    harness.advance(session)
    session.set_price(1, FacilityId.COMBINED_CYCLE, "sell", 100.0)
    harness.clock.tick(minutes=5)

    harness.settle_now(session)

    # The week's demand is scaled to the season's average.
    curve = national_demand_curve()
    amplitude = round_one_amplitude(PER_PLAYER_BASE_AMPLITUDE, headcount=1) * demand_scale(
        "spring", RoundFormat(), curve
    )
    hourly = [
        1.6 * nominal_demand(amplitude, curve, SettlementPeriod(day, hour, 24))
        for day in representative_week("spring")
        for hour in range(24)
    ]
    alice = harness.player(session, 1)
    [result] = alice.trading_results
    plant = result.facilities[FacilityId.COMBINED_CYCLE]
    assert plant.sold == pytest.approx(sum(hourly) * 13)
    assert plant.revenue == pytest.approx(sum(hourly) / 1e6 * 100 * 13)
    om = 4 * om_owed(plants[0], current_round=1, production=[output / 4 for output in hourly])
    assert plant.om == pytest.approx(om)
    # Fuel procurement is automatic, so the plants' fuel is paid for too (#1009).
    assert alice.money == pytest.approx(WORKSHOP_STARTING_BUDGET + plant.revenue - om - result.fuel_cost)


def test_a_failed_simulation_settles_nothing(harness: SessionHarness, monkeypatch: pytest.MonkeyPatch) -> None:
    session = _pricing(harness)
    harness.clock.tick(minutes=5)

    def unreadable_curve() -> None:
        raise OSError("the demand curve cannot be read")

    with monkeypatch.context() as patch:
        patch.setattr(session_module, "national_demand_curve", unreadable_curve)
        with pytest.raises(OSError):
            harness.settle_now(session)

    alice = harness.player(session, 1)
    assert (alice.trading_results, alice.locked_prices) == ([], [])
    assert session.demand_amplitude is None
    assert harness.settle_now(session)
    assert len(alice.locked_prices) == 1


# --- round format: full-season mode, clearings per day and storage (#1004) ------------------

HYDROGEN = FacilityId.HYDROGEN_STORAGE
FULL_SEASON = {"trading_format": "full_season", "storage": "all"}


def _set_format(session: WorkshopSession, round_number: int, **round_format: object) -> None:
    """Set Round ``round_number``'s format to ``round_format``, keeping its other levers. The change carries to every
    later Round.
    """
    session.set_levers(round_number, LeverChanges(**RoundFormat.model_validate(round_format).model_dump()))


def test_a_session_starts_with_representative_weeks_hourly_clearings_and_batteries_only(
    harness: SessionHarness,
) -> None:
    session = harness.open()

    assert session.current_format() == RoundFormat()


def test_the_facilitator_changes_the_levers_and_they_survive_a_restart(harness: SessionHarness) -> None:
    session = harness.open()
    levers = RoundLevers(round_format=RoundFormat(trading_format="full_season", clearings_per_day=96))

    session.set_levers(1, LeverChanges(trading_format="full_season", clearings_per_day=96))

    assert session.plans[0].levers == levers
    assert harness.open().plans[0].levers == levers


def test_a_failed_save_undoes_the_lever_change(harness: SessionHarness) -> None:
    session = harness.open()
    harness.fail_next_save()

    with pytest.raises(OSError):
        _set_format(session, 1, clearings_per_day=288)

    assert [plan.levers for plan in session.plans] == [RoundLevers()] * session.round_count


def test_before_round_one_the_format_follows_its_plan(harness: SessionHarness) -> None:
    session = harness.open()

    _set_format(session, 1, **FULL_SEASON)

    assert session.current_format().trading_format == "full_season"


def test_each_round_runs_with_the_format_of_its_plan(harness: SessionHarness) -> None:
    session = harness.open()
    harness.advance(session)

    _set_format(session, 2, clearings_per_day=288, **FULL_SEASON)

    assert session.current_format() == RoundFormat()
    harness.advance_to(session, Investment(round=2))
    assert session.current_format() == RoundFormat(trading_format="full_season", clearings_per_day=288, storage="all")


def test_a_rounds_format_survives_a_restart(harness: SessionHarness) -> None:
    session = harness.open()
    _set_format(session, 1, **FULL_SEASON)
    harness.advance(session)
    _set_format(session, 2, trading_format="full_season", storage="off")

    reopened = harness.open()

    assert reopened.current_format() == RoundFormat(trading_format="full_season", storage="all")
    assert reopened.plans[1].levers.round_format.storage == "off"


def test_hydrogen_storage_can_be_bought_only_in_a_round_allowing_every_storage_type(harness: SessionHarness) -> None:
    session = _investing(harness)
    with pytest.raises(FacilityNotOfferedError):
        session.select(1, HYDROGEN)

    _set_format(session, 2, **FULL_SEASON)
    harness.advance_to(session, Investment(round=2))
    session.select(1, HYDROGEN)

    assert harness.player(session, 1).selection == [HYDROGEN]


def test_without_storage_no_battery_can_be_bought(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice")
    _set_format(session, 1, storage="off")
    harness.advance(session)

    with pytest.raises(FacilityNotOfferedError):
        session.select(1, BATTERIES)


def test_storage_built_in_a_full_season_keeps_running_after_switching_back(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice", owned=[OwnedFacility(facility=HYDROGEN, built_round=1)])
    _set_format(session, 1, **FULL_SEASON)
    _set_format(session, 3)
    harness.advance_to(session, TradingPeriod(round=3, season="spring"))

    assert HYDROGEN not in {facility.id for facility in session.offered_facilities()}
    harness.clock.tick(minutes=5)
    harness.settle_now(session)
    [*_, result] = harness.player(session, 1).trading_results
    assert (result.round, list(result.facilities)) == (3, [HYDROGEN])


def test_a_full_season_trading_period_simulates_every_day_of_its_season(harness: SessionHarness) -> None:
    session = harness.open()
    # Two combined cycles meet the must-serve demand of one player, so the grid never goes down.
    plants = [OwnedFacility(facility=FacilityId.COMBINED_CYCLE, built_round=1)] * 2
    harness.enter(session, "alice", owned=plants)
    _set_format(session, 1, trading_format="full_season")
    harness.advance(session)
    harness.advance(session)
    harness.clock.tick(minutes=5)
    job = session.start_settlement()
    assert job is not None
    reported: list[int] = []
    real_simulate = session_module.simulate_trading_period

    def recording(*args: object, on_day_done: Callable[[int], None], **kwargs: object) -> TradingOutcome:
        def report(days_done: int) -> None:
            on_day_done(days_done)
            assert session.settlement is not None
            reported.append(session.settlement.days_done)

        return real_simulate(*args, on_day_done=report, **kwargs)  # type: ignore[arg-type]

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(session_module, "simulate_trading_period", recording)
        session.finish_settlement(job, session.run_settlement(job))

    assert reported == list(range(1, 92))
    [result] = harness.player(session, 1).trading_results
    assert result.facilities[FacilityId.COMBINED_CYCLE].generation > 0


# --- blackout -----------------------------------------------------------------------------------


def _blacked_out(harness: SessionHarness) -> WorkshopSession:
    """A session in Round 1's settled spring Trading period, in which the grid went down: Alice (account 1)
    owns nothing, so nothing meets the must-serve demand her presence brings. It goes down at the first clearing, and
    again each time it restarts, a day later.
    """
    session = harness.open()
    harness.enter(session, "alice")
    harness.advance(session)
    harness.advance(session)
    harness.clock.tick(minutes=5)
    harness.settle_now(session)
    return session


def test_each_blackout_is_recorded_with_the_day_and_minute_it_happened(harness: SessionHarness) -> None:
    session = _blacked_out(harness)

    assert session.blackouts == [
        Blackout(round=1, season="spring", day=day, minute=0) for day in representative_week("spring")
    ]


def test_the_round_goes_on_after_a_blackout(harness: SessionHarness) -> None:
    session = _blacked_out(harness)

    assert session.upcoming_checkpoint() == TradingPeriod(round=1, season="summer")
    visited = [harness.advance(session) for _ in range(5)]

    assert visited == [
        *(TradingPeriod(round=1, season=season) for season in SEASONS[1:]),
        Recap(round=1),
        Investment(round=2),
    ]


def test_the_next_trading_period_starts_from_the_rationing_of_the_blackouts_before_it(harness: SessionHarness) -> None:
    session = _blacked_out(harness)
    harness.advance(session)
    harness.clock.tick(minutes=5)

    job = session.start_settlement()

    assert job is not None
    assert job.rationing == pytest.approx(RATIONING ** len(session.blackouts))


def test_rationing_ends_with_the_round(harness: SessionHarness) -> None:
    session = _blacked_out(harness)
    harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    harness.clock.tick(minutes=5)

    job = session.start_settlement()

    assert job is not None
    assert job.rationing == 1.0


def test_a_blackout_survives_a_restart(harness: SessionHarness) -> None:
    session = _blacked_out(harness)

    reopened = harness.open()

    assert reopened.blackouts == session.blackouts


def test_a_failed_save_records_no_blackout(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice")
    harness.advance(session)
    harness.advance(session)
    harness.clock.tick(minutes=5)
    job = session.start_settlement()
    assert job is not None
    outcome = session.run_settlement(job)
    assert outcome.blackouts
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.finish_settlement(job, outcome)

    assert session.blackouts == []


# --- the budget floor (#1016) and the blackout cost (#1286) ---------------------------------------

FLOOR = WORKSHOP_CASH_FLOOR


def _at_round_one_recap(harness: SessionHarness) -> WorkshopSession:
    """A session at Round 1's Recap, with Alice (account 1) and Bob (account 2), and no blackout: both own
    ``FLEET``, which keeps the grid up.
    """
    session = harness.open()
    for name in ("alice", "bob"):
        harness.enter(session, name, owned=FLEET)
    harness.advance_to(session, Recap(round=1))
    assert session.blackouts == []
    return session


def test_a_player_below_the_floor_is_topped_up_to_exactly_it_as_the_round_starts(harness: SessionHarness) -> None:
    session = _at_round_one_recap(harness)
    harness.set_cash(session, 1, 6_000_000.0)

    harness.advance(session)

    assert session.checkpoint == Investment(round=2)
    assert harness.player(session, 1).money == FLOOR


def test_a_player_in_debt_is_topped_up_to_the_floor(harness: SessionHarness) -> None:
    session = _at_round_one_recap(harness)
    harness.set_cash(session, 1, -15_000_000.0)

    harness.advance(session)

    assert harness.player(session, 1).money == FLOOR


def test_the_floor_top_up_leaves_the_final_score_unchanged(harness: SessionHarness) -> None:
    session = _at_round_one_recap(harness)
    alice = harness.player(session, 1)
    harness.set_cash(session, 1, -15_000_000.0)
    before = score(alice, completed_rounds=session.round_count, price_round_count=session.price_round_count)

    harness.advance(session)

    assert alice.money == FLOOR
    assert score(alice, completed_rounds=session.round_count, price_round_count=session.price_round_count) == before


def test_cash_above_the_floor_carries_forward(harness: SessionHarness) -> None:
    session = _at_round_one_recap(harness)
    harness.set_cash(session, 1, FLOOR + 1.0)
    harness.set_cash(session, 2, 150_000_000.0)

    harness.advance(session)

    assert harness.player(session, 1).money == FLOOR + 1.0
    assert harness.player(session, 2).money == 150_000_000.0


def test_a_top_up_survives_a_restart(harness: SessionHarness) -> None:
    session = _at_round_one_recap(harness)
    harness.set_cash(session, 1, 6_000_000.0)
    harness.advance(session)

    reopened = harness.open()

    assert harness.player(reopened, 1).money == FLOOR


def test_an_advance_that_fails_to_save_tops_up_nobody(harness: SessionHarness) -> None:
    session = _at_round_one_recap(harness)
    harness.set_cash(session, 1, 6_000_000.0)
    harness.fail_next_save()

    with pytest.raises(OSError):
        harness.advance(session)

    assert session.checkpoint == Recap(round=1)
    assert harness.player(session, 1).money == 6_000_000.0


def test_round_one_starts_with_the_cash_each_player_holds(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice", cash=6_000_000.0)

    harness.advance(session)

    assert session.checkpoint == Investment(round=1)
    assert harness.player(session, 1).money == 6_000_000.0


def test_no_top_up_happens_inside_a_round(harness: SessionHarness) -> None:
    session = _at_round_one_recap(harness)
    harness.advance(session)
    harness.set_cash(session, 1, 6_000_000.0)

    harness.advance(session)

    assert session.checkpoint == TradingPeriod(round=2, season="spring")
    assert harness.player(session, 1).money < FLOOR


def _blacked_out_twice_in_winter(harness: SessionHarness) -> WorkshopSession:
    """A session in Round 1's settled winter Trading period, with Alice (account 1) and Bob (account 2) owning
    ``FLEET``, and two blackouts recorded in it.
    """
    session = harness.open()
    for name in ("alice", "bob"):
        harness.enter(session, name, owned=FLEET)
    harness.advance_to(session, TradingPeriod(round=1, season="winter"))
    harness.close_and_settle(session)
    harness.set_blackouts(
        session,
        [Blackout(round=1, season="winter", day=day, minute=18 * 60) for day in representative_week("winter")[:2]],
    )
    return session


def test_each_blackout_costs_every_player_thirty_percent_of_the_rounds_remaining_operating_profit_as_the_recap_opens(
    harness: SessionHarness,
) -> None:
    session = _blacked_out_twice_in_winter(harness)
    players = harness.players(session)
    before = [player.money for player in players]
    profits = [round_operating_profit(player.trading_results, 1) for player in players]
    assert all(profit > 0 for profit in profits)

    assert session.advance() == Recap(round=1)

    assert [player.money for player in players] == pytest.approx(
        [money - 0.51 * profit for money, profit in zip(before, profits, strict=True)]
    )


def test_the_blackout_cost_leaves_every_score_unchanged(harness: SessionHarness) -> None:
    session = _blacked_out_twice_in_winter(harness)
    players = harness.players(session)
    before = [score(player, completed_rounds=1, price_round_count=session.price_round_count) for player in players]

    session.advance()

    assert [
        score(player, completed_rounds=1, price_round_count=session.price_round_count) for player in players
    ] == before


def test_demand_growth_counts_the_operating_profit_before_the_blackout_cost(harness: SessionHarness) -> None:
    session = _blacked_out_twice_in_winter(harness)
    players = harness.players(session)
    average = sum(round_operating_profit(player.trading_results, 1) for player in players) / len(players)

    session.advance()

    assert session.state.demand_growth[2] == pytest.approx(growth_factor(average))


def test_a_recap_that_fails_to_save_charges_no_blackout_cost(harness: SessionHarness) -> None:
    session = _blacked_out_twice_in_winter(harness)
    players = harness.players(session)
    before = [player.money for player in players]
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.advance()

    assert [player.money for player in players] == before


def test_a_blackout_no_longer_resets_anyones_cash(harness: SessionHarness) -> None:
    session = _blacked_out(harness)
    harness.enter(session, "bob")
    harness.advance_to(session, Recap(round=1))
    harness.set_cash(session, 1, 6_000_000.0)
    harness.set_cash(session, 2, 150_000_000.0)

    harness.advance(session)

    assert session.checkpoint == Investment(round=2)
    assert harness.player(session, 1).money == FLOOR
    assert harness.player(session, 2).money == 150_000_000.0


# --- the scoreboard all game (#1250) -------------------------------------------------------------


@pytest.mark.parametrize(
    ("checkpoint", "completed"),
    [
        (NotStarted(), 0),
        (Investment(round=1), 0),
        (TradingPeriod(round=1, season="winter"), 0),
        (Recap(round=1), 1),
        (Investment(round=2), 1),
        (Recap(round=3), 3),
        (Finished(), 3),
    ],
)
def test_a_round_is_completed_once_its_recap_opens(checkpoint: Checkpoint, completed: int) -> None:
    assert completed_rounds(checkpoint, round_count=3) == completed


def test_the_scoreboard_counts_the_rounds_completed_so_far(harness: SessionHarness) -> None:
    session = harness.open()
    for name in ("alice", "bob"):
        harness.enter(session, name, owned=FLEET)
    players = harness.players(session)

    board = session.scoreboard()
    assert (board.completed_rounds, board.final) == (0, False)
    assert board.scores == ranked(players, completed_rounds=0, price_round_count=session.price_round_count)

    harness.advance_to(session, TradingPeriod(round=2, season="summer"))
    # Round 2's spring is settled, but the Round is not completed, so it is not counted yet.
    board = session.scoreboard()
    assert (board.completed_rounds, board.final) == (1, False)
    assert board.scores == ranked(players, completed_rounds=1, price_round_count=session.price_round_count)
    assert board.scores != ranked(players, completed_rounds=2, price_round_count=session.price_round_count)

    while not isinstance(session.checkpoint, Finished):
        harness.advance(session)
    board = session.scoreboard()
    assert (board.completed_rounds, board.final) == (session.round_count, True)
    assert board.scores == ranked(
        players, completed_rounds=session.round_count, price_round_count=session.price_round_count
    )
