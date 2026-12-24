"""Unit tests for events in a Workshop session (#1012): what they do once they fire. Planning them is tested with
the Round plans (#1190).
"""

from __future__ import annotations

import pytest

from energetica.workshop.demand_block import PER_PLAYER_BASE_AMPLITUDE
from energetica.workshop.events import FiredEvent, InvalidPickError
from energetica.workshop.facilities import CATALOG, FacilityId, Fuel
from energetica.workshop.round_plan import PlannedEvent
from energetica.workshop.session import Investment, Recap, TradingPeriod, WorkshopSession

from ..._workshop_harness import SessionHarness

# These tests play several Rounds with a small fleet, so grown demand would black them out (#1226).
pytestmark = pytest.mark.usefixtures("no_demand_growth")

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


def test_an_invalid_pick_is_refused(harness: SessionHarness) -> None:
    session = _session(harness)
    with pytest.raises(InvalidPickError):
        session.plan_event(2, PlannedEvent(event="climate.flood", severity="minor", season="spring"))
    assert session.plans[1].events == []


def test_fired_events_survive_a_restart(harness: SessionHarness) -> None:
    session = _session(harness)
    session.plan_event(2, PlannedEvent(event="demand.recession", severity="base"))
    harness.advance_to(session, Investment(round=2))
    reloaded = harness.open()
    assert reloaded.fired_events == session.fired_events
    assert len(reloaded.fired_events) == 1


def test_a_climate_event_moves_demand_in_its_trading_period_only(harness: SessionHarness) -> None:
    session = _session(harness)
    heatwave = PlannedEvent(event="climate.heatwave", severity="major", season="summer")
    session.plan_event(2, heatwave)
    harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    assert harness.demand_amplitude(session) == pytest.approx(BASE_AMPLITUDE)
    harness.close_and_settle(session)
    session.advance()  # summer opens: the heatwave fires
    assert session.fired_events == [FiredEvent.of(heatwave, round_number=2, season="summer")]
    assert harness.demand_amplitude(session) == pytest.approx(BASE_AMPLITUDE * 1.16)
    harness.close_and_settle(session)
    session.advance()  # autumn: the heatwave is over
    assert harness.demand_amplitude(session) == pytest.approx(BASE_AMPLITUDE)


def test_a_demand_shift_fires_with_its_round_and_lasts(harness: SessionHarness) -> None:
    session = _session(harness)
    session.plan_event(2, PlannedEvent(event="demand.ev_tipping_point", severity="base"))
    harness.advance_to(session, TradingPeriod(round=1, season="spring"))
    assert harness.demand_amplitude(session) == pytest.approx(BASE_AMPLITUDE)
    harness.advance_to(session, Investment(round=2))
    assert session.fired_events[0].round == 2
    assert session.fired_events[0].season is None
    for season in ("spring", "summer"):
        harness.advance_to(session, TradingPeriod(round=2, season=season))
        assert harness.demand_amplitude(session) == pytest.approx(BASE_AMPLITUDE * 1.12)


def test_a_disaster_taxes_every_players_revenue_in_its_period(harness: SessionHarness) -> None:
    session = _session(harness)
    session.plan_event(2, PlannedEvent(event="climate.flood", severity="major", season="spring"))
    harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    harness.close_and_settle(session)
    for player in harness.players(session):
        result = player.trading_results[-1]
        assert result.revenue_tax_rate == pytest.approx(0.18)
        assert result.revenue_tax == pytest.approx(0.18 * result.revenue)
        assert result.revenue_tax > 0
    session.advance()
    harness.close_and_settle(session)
    for player in harness.players(session):
        assert player.trading_results[-1].revenue_tax_rate == 0.0


def test_a_facility_price_shock_moves_the_price_for_its_round_only(harness: SessionHarness) -> None:
    session = _session(harness)
    session.plan_event(2, PlannedEvent(event="geo.wind_supply_war", severity="base"))
    harness.advance_to(session, Recap(round=1))
    session.advance()  # Round 2's Investment phase: the shock fires
    assert session.checkpoint == Investment(round=2)
    wind = CATALOG[FacilityId.ONSHORE_WIND_TURBINE].base_price
    assert session.facility_price(FacilityId.ONSHORE_WIND_TURBINE) == pytest.approx(wind * 1.25)
    assert session.facility_price(FacilityId.COAL_BURNER) == CATALOG[FacilityId.COAL_BURNER].base_price
    player = harness.player(session, 1)
    money = player.money
    session.select(1, FacilityId.ONSHORE_WIND_TURBINE)
    session.advance()  # close the Investment phase
    session.buy_selections()
    assert player.money == pytest.approx(money - wind * 1.25)
    assert player.purchases[-1].price == pytest.approx(wind * 1.25)
    harness.advance_to(session, Investment(round=3))
    assert session.facility_price(FacilityId.ONSHORE_WIND_TURBINE) == wind


def test_a_fuel_shock_lands_with_its_trading_period(harness: SessionHarness) -> None:
    session = _session(harness)
    session.plan_event(2, PlannedEvent(event="geo.gas_pipeline_disruption", severity="base", season="summer"))
    # The same slot: it takes the gas disruption's place.
    session.plan_event(
        2, PlannedEvent(event="geo.conflict_resolution", severity="base", fuel=Fuel.COAL, season="summer")
    )
    harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    assert not session.fuel_prices[Fuel.COAL].shocked
    harness.advance_to(session, TradingPeriod(round=2, season="summer"))
    assert session.fuel_prices[Fuel.COAL].shocked
    assert session.fuel_prices[Fuel.COAL].shock == pytest.approx(0.70)
    assert not session.fuel_prices[Fuel.GAS].shocked


def test_session_emissions_count_running_but_not_building(harness: SessionHarness) -> None:
    session = _session(harness)
    assert session.emissions() == 0
    session.advance()  # close the Investment phase
    session.buy_selections()
    # Building emits nothing in the workshop (#1414).
    assert session.emissions() == 0
    harness.advance_to(session, TradingPeriod(round=1, season="spring"))
    harness.close_and_settle(session)
    assert session.emissions() > 0
