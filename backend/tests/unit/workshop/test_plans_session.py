"""Unit tests for Round plans in a Workshop session (#1190): each Round's levers and events, locked a Round ahead."""

from __future__ import annotations

from datetime import timedelta

import pytest

from energetica.workshop.events import FiredEvent, InvalidPickError
from energetica.workshop.round_format import RoundFormat
from energetica.workshop.round_plan import (
    DEFAULT_PLAN,
    InvalidLeversError,
    LeverChanges,
    PlannedEvent,
    plans_from,
)
from energetica.workshop.session import (
    Investment,
    NoEventsInRoundOneError,
    NoSuchRoundError,
    PhaseTimers,
    Recap,
    RoundLockedError,
    TradingPeriod,
    WorkshopSession,
)

from ..._workshop_harness import SessionHarness

# These tests play several Rounds with a small fleet, so grown demand would black them out (#1226).
pytestmark = pytest.mark.usefixtures("no_demand_growth")

FULL_SEASON = RoundFormat(trading_format="full_season", storage="all")


def _session(harness: SessionHarness, *, round_count: int = 3, players: int = 2) -> WorkshopSession:
    """A session before Round 1, with ``players`` players who each hold plenty of money and own nothing yet."""
    session = harness.open(round_count=round_count)
    for seat_id in range(1, players + 1):
        harness.enter(session, f"p{seat_id}", cash=1_000_000_000.0)
    return session


def test_each_round_starts_with_its_own_copy_of_the_default_plan(harness: SessionHarness) -> None:
    session = _session(harness, round_count=4)

    assert session.plans == plans_from(DEFAULT_PLAN, round_count=4)


def test_no_round_is_locked_before_the_session_starts(harness: SessionHarness) -> None:
    session = _session(harness)

    assert session.locked_rounds() == 0
    session.set_levers(1, LeverChanges(fuel_procurement="manual"))
    assert session.current_format() == RoundFormat()
    assert session.fuel_procurement == "manual"


def test_round_one_locks_when_the_session_starts_and_the_next_round_at_each_recap(harness: SessionHarness) -> None:
    session = _session(harness)
    session.advance()
    assert session.locked_rounds() == 1
    with pytest.raises(RoundLockedError):
        session.set_levers(1, LeverChanges(fuel_procurement="manual"))
    session.set_levers(2, LeverChanges(fuel_procurement="manual"))

    harness.keep_the_lights_on(session)
    harness.advance_to(session, Recap(round=1))
    assert session.locked_rounds() == 2
    with pytest.raises(RoundLockedError):
        session.set_levers(2, LeverChanges(storage="off"))
    with pytest.raises(RoundLockedError):
        session.plan_event(2, PlannedEvent(event="demand.recession", severity="base"))
    assert session.plans[1].levers.fuel_procurement == "manual"
    session.set_levers(3, LeverChanges(storage="off"))

    harness.advance_to(session, Recap(round=2))
    assert session.locked_rounds() == 3
    harness.advance_to(session, Recap(round=3))
    assert session.locked_rounds() == 3


def test_a_round_the_session_does_not_have_is_refused(harness: SessionHarness) -> None:
    session = _session(harness)

    for round_number in (0, 4):
        with pytest.raises(NoSuchRoundError):
            session.set_levers(round_number, LeverChanges())
        with pytest.raises(NoSuchRoundError):
            session.plan_event(round_number, PlannedEvent(event="demand.recession", severity="base"))


def test_a_lever_change_carries_to_every_later_round_and_survives_a_restart(harness: SessionHarness) -> None:
    session = _session(harness, round_count=4)

    session.set_levers(2, LeverChanges(trading_format="full_season", storage="all"))

    expected = [RoundFormat(), FULL_SEASON, FULL_SEASON, FULL_SEASON]
    assert [plan.levers.round_format for plan in session.plans] == expected
    reopened = harness.open()
    assert reopened.plans == session.plans


def test_a_lever_change_that_would_leave_a_later_round_invalid_is_refused(harness: SessionHarness) -> None:
    session = _session(harness, round_count=3)
    session.set_levers(2, LeverChanges(trading_format="full_season"))
    session.set_levers(3, LeverChanges(storage="all"))
    plans = session.plans

    with pytest.raises(InvalidLeversError) as refused:
        session.set_levers(2, LeverChanges(trading_format="representative_week"))

    assert refused.value.round_number == 3
    assert session.plans == plans
    assert harness.open().plans == plans


def test_each_round_runs_with_its_own_levers(harness: SessionHarness) -> None:
    session = _session(harness)
    session.set_levers(2, LeverChanges(clearings_per_day=96, fuel_procurement="manual"))
    session.advance()
    harness.keep_the_lights_on(session)

    harness.advance_to(session, TradingPeriod(round=1, season="spring"))
    assert session.current_format() == RoundFormat()
    assert session.fuel_procurement == "automatic"
    harness.advance_to(session, Investment(round=2))
    assert session.current_format() == RoundFormat(clearings_per_day=96)
    harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    assert session.fuel_procurement == "manual"


def test_the_timers_stay_live_and_apply_to_the_next_phase_that_opens(harness: SessionHarness) -> None:
    session = _session(harness)
    session.set_timers(PhaseTimers(investment_minutes=3, price_setting_minutes=2))
    session.advance()
    assert session.phase_timer is not None
    assert session.phase_timer.duration == timedelta(minutes=3)

    session.set_timers(PhaseTimers(investment_minutes=3, price_setting_minutes=7))
    harness.keep_the_lights_on(session)
    session.advance()  # close the Investment phase
    session.advance()
    assert session.phase_timer is not None
    assert session.phase_timer.duration == timedelta(minutes=7)
    assert harness.open().timers == session.timers


def test_round_one_holds_no_events(harness: SessionHarness) -> None:
    session = _session(harness)

    with pytest.raises(NoEventsInRoundOneError):
        session.plan_event(1, PlannedEvent(event="climate.flood", severity="major", season="spring"))
    assert session.plans[0].events == []


def test_an_event_planned_without_the_season_it_needs_is_refused(harness: SessionHarness) -> None:
    session = _session(harness)

    with pytest.raises(InvalidPickError):
        session.plan_event(2, PlannedEvent(event="climate.flood", severity="major"))


def test_planned_events_fire_at_their_round_and_season_and_never_carry(harness: SessionHarness) -> None:
    session = _session(harness)
    wildfire = PlannedEvent(event="climate.wildfire", severity="major", season="summer")
    recession = PlannedEvent(event="demand.recession", severity="base")
    assert session.plan_event(2, wildfire)
    assert session.plan_event(2, recession)
    assert not session.plan_event(2, recession)
    session.advance()
    harness.keep_the_lights_on(session)

    harness.advance_to(session, Investment(round=2))
    assert session.fired_events == [FiredEvent.of(recession, round_number=2, season=None)]
    harness.advance_to(session, TradingPeriod(round=2, season="summer"))
    assert session.fired_events[-1] == FiredEvent.of(wildfire, round_number=2, season="summer")
    harness.advance_to(session, Investment(round=3))
    assert len(session.fired_events) == 2
    assert session.plans[2].events == []
    assert [status for _, status in session.plans_view().statuses[1]] == ["fired", "fired"]


def test_a_planned_event_can_be_dropped_before_its_round_locks(harness: SessionHarness) -> None:
    session = _session(harness)
    session.plan_event(2, PlannedEvent(event="climate.wildfire", severity="major", season="summer"))

    assert not session.unplan_event(2, "climate.wildfire", "spring")
    assert session.unplan_event(2, "climate.wildfire", "summer")
    assert session.plans[1].events == []


def test_an_event_planned_for_a_season_after_a_blackout_still_fires(harness: SessionHarness) -> None:
    session = _session(harness, round_count=2, players=1)
    wildfire = PlannedEvent(event="climate.wildfire", severity="major", season="summer")
    session.plan_event(2, wildfire)
    session.advance()
    harness.keep_the_lights_on(session)
    harness.advance_to(session, Recap(round=1))
    # Take the player's facilities away: with nothing to meet the demand, the grid goes down in spring.
    harness.set_owned_facilities(session, 1, [])

    harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    session.advance()  # close the price-setting window
    harness.close_and_settle(session)
    assert {blackout.season for blackout in session.blackouts if blackout.round == 2} == {"spring"}
    session.advance()

    assert session.checkpoint == TradingPeriod(round=2, season="summer")
    assert session.plans_view().statuses[1] == [(wildfire, "fired")]


def test_picks_the_catalog_no_longer_allows_are_dropped_on_restart(harness: SessionHarness) -> None:
    session = _session(harness)
    session.plan_event(2, PlannedEvent(event="climate.wildfire", severity="major", season="summer"))
    # The wildfire has no minor severity, as if a catalog edit had removed the one planned.
    harness.path.write_text(harness.path.read_text().replace('"major"', '"minor"'))

    assert harness.open().plans[1].events == []
