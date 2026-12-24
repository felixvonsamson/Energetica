"""The session state (#1614): the one value a session holds everything it saves in, and the file it is saved to."""

from __future__ import annotations

import json
import shutil
from datetime import timedelta
from pathlib import Path

import pytest

from energetica.workshop.facilities import FacilityId
from energetica.workshop.fleet import OwnedFacility
from energetica.workshop.round_plan import LeverChanges, PlannedEvent
from energetica.workshop.session import Investment, TradingPeriod

from ...workshop_harness import SessionHarness, constructed_player, workshop_config

# A session file written by the code from before the session state existed (commit 37d61d84), and never to be
# regenerated: it stands for the workshops in progress when a new version is deployed. The session is in Round 3's
# Investment phase, with a selection made, a ballot cast and the phase extended. Behind it are two full-season Rounds
# with manual fuel, a loan, a vote, a blackout, events, unlocks and an added Round. One of its three seats was never
# entered.
SAVED_V2 = Path(__file__).parent / "data" / "session_state_v2.json"
TEAMS = [{"name": "Axpo", "members": ["alice", "dave"]}, {"name": "Romande", "members": ["bob", "carol"]}]


def test_a_version_2_file_opens_and_saves_back_to_the_same_content(harness: SessionHarness) -> None:
    shutil.copy(SAVED_V2, harness.path)
    before = json.loads(SAVED_V2.read_text(encoding="utf-8"))
    session = harness.open(workshop_config(TEAMS))

    # A change and its reverse, so that the session has written the file itself.
    session.set_bonus_multipliers({"Axpo": 2.0})
    assert json.loads(harness.path.read_text(encoding="utf-8")) != before
    session.set_bonus_multipliers({"Axpo": 1.25})

    assert json.loads(harness.path.read_text(encoding="utf-8")) == before


@pytest.mark.parametrize("field", ["peak_demand", "ballots", "vote_outcomes", "price_round_count", "bonus_multipliers"])
def test_a_file_that_lacks_a_field_of_the_session_is_refused(harness: SessionHarness, field: str) -> None:
    saved = json.loads(SAVED_V2.read_text(encoding="utf-8"))
    del saved[field]
    harness.path.write_text(json.dumps(saved), encoding="utf-8")

    with pytest.raises(ValueError, match=field):
        harness.open(workshop_config(TEAMS))


@pytest.mark.parametrize("field", ["seat_id", "money", "loan"])
def test_a_file_that_lacks_a_field_of_a_player_is_refused(harness: SessionHarness, field: str) -> None:
    saved = json.loads(SAVED_V2.read_text(encoding="utf-8"))
    del saved["players"][1][field]
    harness.path.write_text(json.dumps(saved), encoding="utf-8")

    with pytest.raises(ValueError, match=field):
        harness.open(workshop_config(TEAMS))


def test_a_session_played_through_several_rounds_reopens_with_an_equal_state(harness: SessionHarness) -> None:
    session = harness.open()
    session.set_levers(1, LeverChanges(fuel_procurement="manual"))
    session.set_levers(2, LeverChanges(carbon_tax_vote=True))
    session.plan_event(2, PlannedEvent(event="climate.heatwave", severity="major", season="summer"))
    for name in ("alice", "bob"):
        harness.enter(session, name)
    harness.seat(session, "carol")
    harness.advance_to(session, Investment(round=1))
    session.take_loan(1)
    for facility in (FacilityId.COAL_BURNER, FacilityId.LITHIUM_ION_BATTERIES):
        session.select(1, facility)
    harness.advance_to(session, Investment(round=2))
    session.cast_ballot(1, "yes")
    session.add_round()
    harness.advance_to(session, TradingPeriod(round=3, season="summer"))
    session.set_price(1, FacilityId.COAL_BURNER, "sell", 95.0)
    session.extend_phase(timedelta(minutes=2))

    reopened = harness.open()

    assert reopened.state is not session.state
    assert reopened.state == session.state
    # The Rounds really were played, so the states compared are full.
    assert session.state.settled_period == TradingPeriod(round=3, season="spring")
    assert session.state.players[1].trading_results and session.state.fired_events and session.state.vote_outcomes


def test_the_session_state_holds_the_players_by_seat_id(harness: SessionHarness) -> None:
    session = harness.open()
    harness.seat(session, "carol")
    bob, alice = harness.seat(session, "bob"), harness.seat(session, "alice")

    session.join(alice.seat_id)
    session.join(bob.seat_id)

    assert {seat_id: player.name for seat_id, player in session.state.players.items()} == {3: "alice", 2: "bob"}
    # In the order they joined, also after a restart.
    assert list(harness.open().state.players) == [3, 2]


def test_players_with_the_same_fields_are_equal() -> None:
    owned = [OwnedFacility(facility=FacilityId.COAL_BURNER, built_round=1)]

    assert constructed_player(owned=owned) == constructed_player(owned=owned)
    assert constructed_player(owned=owned) != constructed_player()
    assert constructed_player(cash=1.0) != constructed_player(cash=2.0)


def test_new_players_do_not_share_what_they_hold(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice")
    harness.enter(session, "bob")
    harness.advance_to(session, Investment(round=1))
    session.select(1, FacilityId.COAL_BURNER)

    harness.advance(session)

    assert session.state.players[1].owned_facilities
    assert not session.state.players[2].owned_facilities
