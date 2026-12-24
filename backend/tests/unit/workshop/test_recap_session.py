"""Unit tests for the Recap in a running Workshop session (#1013): when it opens, and what it reads."""

from __future__ import annotations

import pytest

from energetica.workshop.facilities import FacilityId
from energetica.workshop.round_plan import PlannedEvent
from energetica.workshop.seasons import SEASONS
from energetica.workshop.session import (
    Investment,
    NoSuchRoundError,
    Recap,
    RecapNotOpenError,
    TradingPeriod,
    WorkshopSession,
)
from energetica.workshop.weather import NORMAL_OUTPUT, season_output

from ..._workshop_harness import SessionHarness


def _session(harness: SessionHarness) -> WorkshopSession:
    """A session of two Rounds in Round 1's Investment phase, in which one player picks enough coal burners and a
    wind turbine to keep the lights on.
    """
    session = harness.open(round_count=2)
    harness.enter(session, "p1", cash=1_000_000_000.0)
    harness.advance_to(session, Investment(round=1))
    harness.keep_the_lights_on(session)
    session.select(1, FacilityId.ONSHORE_WIND_TURBINE)
    return session


def test_a_recap_cannot_be_read_before_it_opens(harness: SessionHarness) -> None:
    session = _session(harness)
    with pytest.raises(RecapNotOpenError):
        session.recap(1)
    with pytest.raises(NoSuchRoundError):
        session.recap(3)


# Grown demand would black out Round 2.
@pytest.mark.usefixtures("no_demand_growth")
def test_the_recap_reports_the_round_just_played_and_the_one_coming(harness: SessionHarness) -> None:
    session = _session(harness)
    session.plan_event(2, PlannedEvent(event="demand.ev_tipping_point", severity="base"))
    session.plan_event(2, PlannedEvent(event="climate.heatwave", severity="major", season="summer"))
    harness.advance_to(session, Recap(round=1))
    recap = session.recap(1)
    assert recap.stories == []
    assert recap.figures.energy_sold > 0
    assert recap.figures.emissions_round > 0
    assert recap.year_ahead is not None
    assert recap.year_ahead.stories == []
    assert recap.year_ahead.demand_article.event == "demand.ev_tipping_point"
    assert [forecast.season for forecast in recap.year_ahead.forecasts] == ["summer"]
    assert recap.year_ahead.demand is not None
    assert recap.year_ahead.demand_growth == pytest.approx(session.state.demand_growth[2])
    assert recap.year_ahead.demand.peak_next_round == pytest.approx(
        recap.year_ahead.demand.peak_this_round * session.state.demand_growth[2] * 1.12
    )
    harness.advance_to(session, Recap(round=2))
    recap = session.recap(2)
    # The tipping point was told in the Year Ahead before, so only the heatwave is told.
    assert [story.event for story in recap.stories] == ["climate.heatwave"]
    assert recap.year_ahead is None
    # An earlier Recap stays as it was told.
    assert session.recap(1).year_ahead is not None


def test_each_rounds_peak_demand_is_the_most_any_of_its_periods_cleared(harness: SessionHarness) -> None:
    session = _session(harness)
    peaks: list[float] = []
    for season in SEASONS:
        harness.advance_to(session, TradingPeriod(round=1, season=season))
        session.advance()  # closes the price-setting window
        job = session.start_settlement()
        assert job is not None
        outcome = session.run_settlement(job)
        assert outcome.peak_demand is not None
        peaks.append(outcome.peak_demand)
        session.finish_settlement(job, outcome)
    harness.advance_to(session, Recap(round=1))
    assert session.state.peak_demand == {1: max(peaks)}
    recap = session.recap(1)
    assert recap.year_ahead is not None
    assert recap.year_ahead.demand is not None
    assert recap.year_ahead.demand.peak_this_round == max(peaks)
    assert harness.open().state.peak_demand == {1: max(peaks)}


def test_the_recap_tells_the_weather_of_each_season_the_round_played(harness: SessionHarness) -> None:
    session = _session(harness)
    harness.advance_to(session, Recap(round=1))
    weather = session.recap(1).weather
    assert [report.season for report in weather] == ["spring", "summer", "autumn", "winter"]
    spring = season_output(session.weather_seed, 1, "spring")
    assert weather[0].wind == pytest.approx(spring.wind / NORMAL_OUTPUT["spring"].wind - 1)
    assert weather[0].solar == pytest.approx(spring.solar / NORMAL_OUTPUT["spring"].solar - 1)


def test_the_recap_tells_every_seasons_weather_and_blackouts_after_a_blackout(harness: SessionHarness) -> None:
    # A player who owns nothing cannot meet the demand they bring, so the grid goes down in every season.
    session = harness.open(round_count=2)
    harness.enter(session, "p1")
    harness.advance_to(session, Recap(round=1))
    recap = session.recap(1)
    assert recap.blackouts == session.blackouts
    assert {blackout.season for blackout in recap.blackouts} == set(SEASONS)
    assert [report.season for report in recap.weather] == list(SEASONS)
