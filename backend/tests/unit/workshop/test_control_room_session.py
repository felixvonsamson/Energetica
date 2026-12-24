"""Unit tests for the control room in a running Workshop session (#1289): what it reads, and when."""

from __future__ import annotations

from pathlib import Path

import pytest

from energetica.workshop.control_room import (
    FUEL_HISTORY_POINTS,
    HISTORY_SEASONS,
    HYDRO_GUARANTEED_SHARE,
    BlackoutRisk,
    PowerSource,
)
from energetica.workshop.demand_block import DEMAND_TIERS
from energetica.workshop.events import EVENTS
from energetica.workshop.facilities import CATALOG, FacilityId, Fuel
from energetica.workshop.fuel import CATALOG_FUEL_PRICES
from energetica.workshop.round_plan import LeverChanges, PlannedEvent
from energetica.workshop.seasons import SEASONS
from energetica.workshop.session import Investment, TradingPeriod, WorkshopSession

from ..._workshop_harness import SessionHarness


def _investing(harness: SessionHarness, path: Path | None = None) -> WorkshopSession:
    """A session in Round 1's Investment phase, in which one player picks enough coal burners and a wind turbine to
    keep the lights on. It is saved to ``path`` instead of the harness's own if one is given.
    """
    session = harness.open(path=path)
    harness.enter(session, "p1", cash=1_000_000_000.0)
    harness.advance_to(session, Investment(round=1))
    harness.keep_the_lights_on(session)
    session.select(1, FacilityId.ONSHORE_WIND_TURBINE)
    return session


def _settle_next(harness: SessionHarness, session: WorkshopSession) -> None:
    """Advance to the next Trading period and settle it, as the facilitator and the app do."""
    harness.advance(session)
    while not isinstance(session.checkpoint, TradingPeriod):
        harness.advance(session)
    harness.close_and_settle(session)


def test_a_session_that_has_not_started_shows_only_the_fuel_catalog_prices(harness: SessionHarness) -> None:
    room = harness.open().control_room()

    assert room.alarms == []
    assert room.emissions == []
    assert room.seasons == []
    assert room.duration_curve is None
    assert room.room_prices == []
    assert [(fuel.fuel, fuel.price, fuel.change) for fuel in room.fuels] == [
        (fuel, CATALOG_FUEL_PRICES[fuel], None) for fuel in Fuel
    ]
    assert not room.carbon_tax.vote_open
    assert room.carbon_tax.since is None
    assert all(fuel.history[-1] == CATALOG_FUEL_PRICES[fuel.fuel] for fuel in room.fuels)


def test_a_settled_season_shows_its_prices_generation_and_duration_curve(harness: SessionHarness) -> None:
    session = _investing(harness)
    _settle_next(harness, session)

    room = session.control_room()

    [spring] = room.seasons
    assert (spring.round, spring.season) == (1, "spring")
    assert spring.average_price is not None
    assert spring.price_low is not None and spring.price_high is not None
    assert spring.price_low <= spring.price_high
    assert spring.generation[PowerSource.COAL] > 0
    assert spring.generation[PowerSource.WIND] > 0
    assert room.duration_curve is not None
    assert (room.duration_curve.round, room.duration_curve.season) == (1, "spring")
    assert room.duration_curve.prices == sorted(room.duration_curve.prices, reverse=True)
    [prices] = room.room_prices
    assert (prices.round, prices.season, prices.live) == (1, "spring", False)
    assert set(prices.boxes) == {"coal", "wind"}
    [round_one] = room.emissions
    assert round_one.emissions > 0
    assert not round_one.complete


def test_the_open_price_setting_window_shows_live_prices(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.advance()  # Close the Investment phase.
    session.advance()  # Spring opens.
    session.set_price(1, FacilityId.COAL_BURNER, "sell", 80.0)

    [prices] = session.control_room().room_prices

    assert (prices.round, prices.season, prices.live) == (1, "spring", True)
    assert prices.boxes["coal"].median == 80.0


def test_the_summaries_of_settled_seasons_are_read_back_from_their_records_after_a_restart(
    harness: SessionHarness,
) -> None:
    session = _investing(harness)
    _settle_next(harness, session)
    before = session.control_room()

    after = harness.open().control_room()

    assert after.seasons == before.seasons
    assert after.duration_curve == before.duration_curve


@pytest.mark.usefixtures("no_demand_growth")
def test_charts_over_seasons_show_at_most_the_last_eight(harness: SessionHarness) -> None:
    session = _investing(harness)
    for _ in range(HISTORY_SEASONS + 1):
        _settle_next(harness, session)

    room = session.control_room()

    assert [(season.round, season.season) for season in room.seasons][0] == (1, "summer")
    assert len(room.seasons) == HISTORY_SEASONS
    assert len(room.room_prices) == HISTORY_SEASONS
    assert room.room_prices[-1].season == "spring"
    assert [emissions.complete for emissions in room.emissions] == [True, True, False]


def test_an_open_vote_shows_in_the_carbon_tax_status_and_the_alarms(harness: SessionHarness) -> None:
    session = _investing(harness)
    session.set_levers(2, LeverChanges(carbon_tax_vote=True))
    harness.advance_to(session, Investment(round=2))

    room = session.control_room()

    assert room.carbon_tax.vote_open
    assert room.alarms[0].kind == "vote"
    assert [emissions.complete for emissions in room.emissions] == [True, False]


def test_each_fuels_history_ends_with_this_seasons_price(harness: SessionHarness) -> None:
    session = _investing(harness)
    _settle_next(harness, session)
    session.advance()  # Summer opens.

    room = session.control_room()

    for fuel in room.fuels:
        assert len(fuel.history) == FUEL_HISTORY_POINTS
        assert fuel.history[-1] == pytest.approx(session.fuel_prices[fuel.fuel].price)
        assert fuel.history[-2] == pytest.approx(session.fuel_prices[fuel.fuel].previous_price)


# --- capacity against demand (#1287) ------------------------------------------------------------


@pytest.mark.usefixtures("no_demand_growth")
def test_the_peak_is_each_seasons_in_its_trading_period_and_else_the_rounds(harness: SessionHarness) -> None:
    session = _investing(harness)
    round_peak = session.control_room().capacity
    season_peaks = []
    for _ in SEASONS:
        _settle_next(harness, session)
        season_peaks.append(session.control_room().capacity)

    assert (round_peak.round, round_peak.season) == (1, None)
    assert [outlook.season for outlook in season_peaks] == list(SEASONS)
    # The engine records the highest must-serve demand it cleared in the Round.
    assert round_peak.must_serve_peak == pytest.approx(session.state.peak_demand[1])
    assert round_peak.must_serve_peak == pytest.approx(max(outlook.must_serve_peak for outlook in season_peaks))
    for outlook in [round_peak, *season_peaks]:
        assert outlook.all_tiers_peak == pytest.approx(
            sum(tier.share for tier in DEMAND_TIERS) * outlook.must_serve_peak
        )
        assert outlook.round_all_tiers_peak == pytest.approx(round_peak.all_tiers_peak)


@pytest.mark.usefixtures("no_demand_growth")
def test_a_seasonal_event_counts_towards_the_peak_while_planned_and_alarms_once_it_fires(
    harness: SessionHarness, tmp_path: Path
) -> None:
    calm = _investing(harness)
    cold = _investing(harness, tmp_path / "cold.json")
    cold.plan_event(2, PlannedEvent(event="climate.cold_snap", severity="major", season="winter"))
    magnitude = EVENTS["climate.cold_snap"].magnitude["major"]
    for session in (calm, cold):
        harness.advance_to(session, Investment(round=2))

    # Winter has the Round's highest demand, so a cold snap then raises the Round's peak by its whole magnitude.
    planned = cold.control_room()
    assert planned.capacity.must_serve_peak == pytest.approx(calm.control_room().capacity.must_serve_peak * magnitude)
    assert not any(alarm.kind == "event" and alarm.season == "winter" for alarm in planned.alarms)

    harness.advance_to(cold, TradingPeriod(round=2, season="winter"))
    fired = cold.control_room()

    assert fired.capacity.season == "winter"
    assert fired.capacity.must_serve_peak == pytest.approx(planned.capacity.must_serve_peak)
    assert fired.alarms[0].kind == "event"
    assert fired.alarms[0].season == "winter"


def test_selected_facilities_count_towards_the_rounds_capacity(harness: SessionHarness) -> None:
    session = _investing(harness)
    coal = CATALOG[FacilityId.COAL_BURNER].base_power_generation
    before = session.control_room().capacity.room.controllable

    session.select(1, FacilityId.COAL_BURNER)

    assert session.control_room().capacity.room.controllable == pytest.approx(before + coal)


def test_a_drought_cuts_hydros_capacity_in_its_season_and_in_the_rounds_outlook(
    harness: SessionHarness, tmp_path: Path
) -> None:
    calm = _investing(harness)
    dry = _investing(harness, tmp_path / "dry.json")
    dry.plan_event(2, PlannedEvent(event="climate.drought", severity="major", season="summer"))
    for session in (calm, dry):
        session.select(1, FacilityId.SMALL_WATER_DAM)
        harness.advance_to(session, Investment(round=2))
    hydro = HYDRO_GUARANTEED_SHARE * CATALOG[FacilityId.SMALL_WATER_DAM].base_power_generation

    # The Round's outlook counts its driest season.
    assert calm.control_room().capacity.room.controllable - dry.control_room().capacity.room.controllable == (
        pytest.approx(hydro / 2)
    )
    for session in (calm, dry):
        harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    # Each session draws its own weather, so only the parts that do not depend on it compare.
    assert dry.control_room().capacity.room.controllable == pytest.approx(
        calm.control_room().capacity.room.controllable
    )
    assert dry.control_room().capacity.room.total == pytest.approx(calm.control_room().capacity.room.total)
    for session in (calm, dry):
        harness.advance_to(session, TradingPeriod(round=2, season="summer"))
    assert calm.control_room().capacity.room.controllable - dry.control_room().capacity.room.controllable == (
        pytest.approx(hydro / 2)
    )


def test_facilities_under_construction_do_not_count(harness: SessionHarness) -> None:
    session = _investing(harness)
    before = session.control_room().capacity.room

    # A nuclear reactor takes Rounds to build.
    session.select(1, FacilityId.NUCLEAR_REACTOR)

    assert session.control_room().capacity.room == before


def test_a_room_with_nothing_built_is_sure_to_black_out(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "p1")

    outlook = session.control_room().capacity

    assert outlook.must_serve_peak > 0
    assert outlook.risk == BlackoutRisk.GUARANTEED
