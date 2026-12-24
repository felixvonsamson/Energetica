"""Unit tests for natural demand growth in a Workshop session (#1226): when each Round's factor is worked out, how it
moves the amplitude, and that it is saved. The formula itself is tested in ``test_demand_growth.py``.
"""

from __future__ import annotations

import pytest

from energetica.workshop.demand_block import PER_PLAYER_BASE_AMPLITUDE
from energetica.workshop.demand_growth import growth_factor
from energetica.workshop.facilities import FacilityId
from energetica.workshop.round_plan import PlannedEvent
from energetica.workshop.session import Recap, TradingPeriod, WorkshopSession

from ..._workshop_harness import SessionHarness

PLAYERS = 2
BASE_AMPLITUDE = PER_PLAYER_BASE_AMPLITUDE * PLAYERS


def _session(harness: SessionHarness, *, round_count: int = 3) -> WorkshopSession:
    """A session in Round 1's Investment phase, in which two players each pick six coal burners and a wind turbine:
    enough to keep the lights on.
    """
    session = harness.open(round_count=round_count)
    for seat_id in range(1, PLAYERS + 1):
        harness.enter(session, f"p{seat_id}", cash=1_000_000_000.0)
    session.advance()
    harness.keep_the_lights_on(session)
    for seat_id in range(1, PLAYERS + 1):
        session.select(seat_id, FacilityId.ONSHORE_WIND_TURBINE)
    return session


def _average_profit(session: WorkshopSession, round_number: int) -> float:
    players = SessionHarness.players(session)
    return sum(
        result.operating_profit
        for player in players
        for result in player.trading_results
        if result.round == round_number
    ) / len(players)


def test_the_growth_is_worked_out_from_the_rooms_profit_when_the_recap_opens(harness: SessionHarness) -> None:
    session = _session(harness)
    harness.advance_to(session, TradingPeriod(round=1, season="winter"))
    harness.close_and_settle(session)
    assert session.state.demand_growth == {}
    session.advance()
    assert session.checkpoint == Recap(round=1)
    assert session.state.demand_growth == {2: pytest.approx(growth_factor(_average_profit(session, 1)))}


def test_each_round_grows_from_the_one_before(harness: SessionHarness) -> None:
    session = _session(harness)
    harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    assert harness.demand_amplitude(session) == pytest.approx(BASE_AMPLITUDE * session.state.demand_growth[2])
    harness.close_and_settle(session)
    harness.advance_to(session, TradingPeriod(round=3, season="spring"))
    grown = session.state.demand_growth[2] * session.state.demand_growth[3]
    assert session.state.demand_growth[3] == pytest.approx(growth_factor(_average_profit(session, 2)))
    assert harness.demand_amplitude(session) == pytest.approx(BASE_AMPLITUDE * grown)


def test_events_move_demand_on_top_of_the_growth(harness: SessionHarness) -> None:
    session = _session(harness)
    session.plan_event(2, PlannedEvent(event="demand.ev_tipping_point", severity="base"))
    harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    assert harness.demand_amplitude(session) == pytest.approx(BASE_AMPLITUDE * session.state.demand_growth[2] * 1.12)


def test_the_recap_tells_the_growth_into_the_next_round(harness: SessionHarness) -> None:
    session = _session(harness)
    harness.advance_to(session, Recap(round=1))
    year_ahead = session.recap(1).year_ahead
    assert year_ahead is not None
    assert year_ahead.demand_growth == pytest.approx(session.state.demand_growth[2])


def test_demand_does_not_grow_after_the_last_round(harness: SessionHarness) -> None:
    session = _session(harness, round_count=1)
    harness.advance_to(session, Recap(round=1))
    assert session.state.demand_growth == {}


def test_the_growth_survives_a_restart(harness: SessionHarness) -> None:
    session = _session(harness)
    harness.advance_to(session, Recap(round=1))
    reloaded = harness.open()
    assert reloaded.state.demand_growth == session.state.demand_growth
    assert 2 in reloaded.state.demand_growth
