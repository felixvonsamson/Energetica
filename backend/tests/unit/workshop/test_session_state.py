"""The session state (#1614): the one value a session holds everything it saves in, and the file it is saved to."""

from __future__ import annotations

import json
import shutil
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from types import NoneType

import pytest
from pydantic import BaseModel

from energetica.workshop.facilities import FacilityId, Fuel
from energetica.workshop.fleet import OwnedFacility
from energetica.workshop.round_plan import LeverChanges, PlannedEvent
from energetica.workshop.session import (
    Checkpoint,
    Finished,
    Investment,
    PhaseTimers,
    Recap,
    TradingPeriod,
    WorkshopSession,
)

from ..._workshop_harness import SessionHarness, constructed_player, workshop_config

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


HEATWAVE = PlannedEvent(event="climate.heatwave", severity="major", season="summer")


def _open_for_every_change(harness: SessionHarness) -> WorkshopSession:
    """A session in Round 2's Investment phase, with a vote held, manual fuel, two players and an empty seat."""
    session = harness.open(workshop_config(TEAMS))
    for name in ("alice", "bob"):
        harness.enter(session, name)
    harness.seat(session, "carol")
    session.set_levers(1, LeverChanges(fuel_procurement="manual"))
    session.set_levers(2, LeverChanges(carbon_tax_vote=True))
    session.plan_event(3, HEATWAVE)
    harness.advance_to(session, Investment(round=1))
    session.select(1, FacilityId.COAL_BURNER)
    harness.advance_to(session, Investment(round=2))
    session.take_loan(2)
    session.select(1, FacilityId.COAL_BURNER)
    return session


IN_INVESTMENT = Investment(round=2)
IN_PRICE_SETTING = TradingPeriod(round=2, season="spring")

# Every action a player or the facilitator takes on top of advancing, with the checkpoint it is taken at.
SINGLE_CHANGES: dict[str, tuple[Checkpoint, Callable[[WorkshopSession], object]]] = {
    "select": (IN_INVESTMENT, lambda session: session.select(2, FacilityId.COAL_BURNER)),
    "deselect": (IN_INVESTMENT, lambda session: session.deselect(1, FacilityId.COAL_BURNER)),
    "take_loan": (IN_INVESTMENT, lambda session: session.take_loan(1)),
    "cancel_loan": (IN_INVESTMENT, lambda session: session.cancel_loan(2)),
    "cast_ballot": (IN_INVESTMENT, lambda session: session.cast_ballot(1, "yes")),
    "set_price": (IN_PRICE_SETTING, lambda session: session.set_price(1, FacilityId.COAL_BURNER, "sell", 95.0)),
    "set_fuel_order": (IN_PRICE_SETTING, lambda session: session.set_fuel_order(1, Fuel.COAL, 1.0)),
    "join": (IN_INVESTMENT, lambda session: session.join(3)),
    "create_seat": (IN_INVESTMENT, lambda session: session.create_seat("dave", team="Axpo")),
    "set_levers": (IN_INVESTMENT, lambda session: session.set_levers(3, LeverChanges(fuel_procurement="automatic"))),
    "plan_event": (
        IN_INVESTMENT,
        lambda session: session.plan_event(3, HEATWAVE.model_copy(update={"severity": "minor"})),
    ),
    "unplan_event": (IN_INVESTMENT, lambda session: session.unplan_event(3, HEATWAVE.event, HEATWAVE.season)),
    "set_timers": (IN_INVESTMENT, lambda session: session.set_timers(PhaseTimers(investment_minutes=20))),
    "set_bonus_multipliers": (IN_INVESTMENT, lambda session: session.set_bonus_multipliers({"Axpo": 1.5})),
    "add_round": (IN_INVESTMENT, lambda session: session.add_round()),
    "extend_phase": (IN_INVESTMENT, lambda session: session.extend_phase(timedelta(minutes=2))),
}

# Every kind of step that advancing takes, with the checkpoint it leaves.
ADVANCES: dict[str, Checkpoint] = {
    "advance out of an Investment phase": IN_INVESTMENT,
    "advance to the next Trading period": IN_PRICE_SETTING,
    "advance to a Recap": TradingPeriod(round=2, season="winter"),
    "advance to a new Round": Recap(round=2),
    "advance to the end": Recap(round=3),
}

CLOSING_A_PHASE = "advance to close a phase"
BUYING = "buy_selections"
SETTLING = "finish_settlement"

EVERY_CHANGE = [*SINGLE_CHANGES, CLOSING_A_PHASE, *ADVANCES, BUYING, SETTLING]


def _ready_to(action: str, harness: SessionHarness, session: WorkshopSession) -> Callable[[], object]:
    """Move ``session`` on to where ``action`` can be taken, and return what takes it."""
    if action in SINGLE_CHANGES:
        checkpoint, change = SINGLE_CHANGES[action]
        harness.advance_to(session, checkpoint)
        return lambda: change(session)
    if action in ADVANCES:
        harness.advance_to(session, ADVANCES[action])
        if isinstance(session.checkpoint, TradingPeriod):
            harness.close_and_settle(session)
        # Any selection is still waiting, so that leaving an Investment phase buys it.
        harness.clock.tick(minutes=60)
        return session.advance
    if action == CLOSING_A_PHASE:
        harness.advance_to(session, IN_INVESTMENT)
        return session.advance
    if action == BUYING:
        harness.advance_to(session, IN_INVESTMENT)
        harness.clock.tick(minutes=60)
        return session.buy_selections
    assert action == SETTLING
    harness.advance_to(session, IN_PRICE_SETTING)
    session.advance()
    job = session.start_settlement()
    assert job is not None
    outcome = session.run_settlement(job)
    return lambda: session.finish_settlement(job, outcome)


@pytest.mark.parametrize("action", EVERY_CHANGE)
def test_a_change_replaces_the_session_state_and_leaves_the_one_before_as_it_was(
    harness: SessionHarness, action: str
) -> None:
    session = _open_for_every_change(harness)
    change = _ready_to(action, harness, session)
    before = session.state
    content_before = before.model_dump_json()

    change()

    assert session.state != before
    assert before.model_dump_json() == content_before
    assert harness.open(workshop_config(TEAMS)).state == session.state


@pytest.mark.parametrize("action", EVERY_CHANGE)
def test_a_change_that_cannot_be_saved_leaves_the_session_state_as_it_was(harness: SessionHarness, action: str) -> None:
    session = _open_for_every_change(harness)
    change = _ready_to(action, harness, session)
    before = session.state
    content_before = before.model_dump_json()

    harness.fail_next_save()
    with pytest.raises(OSError, match="disk full"):
        change()

    assert session.state is before
    assert before.model_dump_json() == content_before
    # The session still works: the same change goes through once it can be saved.
    change()
    assert session.state != before


def test_an_advance_that_cannot_be_saved_is_retried_with_the_same_outcome(harness: SessionHarness) -> None:
    """The same session is played twice from one file, once with a save that fails at each step."""
    played: list[str] = []
    _open_for_every_change(harness)
    start = harness.path.read_text(encoding="utf-8")
    started_at = harness.clock.now
    for fails in (False, True):
        harness.path.write_text(start, encoding="utf-8")
        harness.clock.now = started_at
        session = harness.open(workshop_config(TEAMS))
        while not isinstance(session.checkpoint, Finished):
            harness.clock.tick(minutes=60)
            harness.settle_now(session)
            if fails:
                harness.fail_next_save()
                with pytest.raises(OSError, match="disk full"):
                    session.advance()
            session.advance()
        played.append(session.state.model_dump_json())
    assert played[0] == played[1]


@pytest.mark.parametrize(
    "action",
    [
        "cast_ballot",
        "set_price",
        "set_fuel_order",
        "join",
        "set_levers",
        "plan_event",
        "unplan_event",
        "set_timers",
        "set_bonus_multipliers",
        BUYING,
    ],
)
def test_a_change_that_leaves_the_session_state_equal_is_not_saved(harness: SessionHarness, action: str) -> None:
    session = _open_for_every_change(harness)
    change = _ready_to(action, harness, session)
    change()
    before = session.state

    # Fails if anything is saved.
    harness.fail_next_save()
    change()

    assert session.state is before


def _shared_mutable_values(one: object, other: object, path: str) -> list[str]:
    """Where ``one`` and ``other``, a session state from before a change and one from after it, hold the same object
    that can be changed in place.
    """
    if isinstance(one, (str, int, float, tuple, NoneType)):
        return []
    if isinstance(one, BaseModel) and one.model_config.get("frozen"):
        return []
    if one is other:
        return [path]
    pairs: list[tuple[object, object, object]]
    if isinstance(one, BaseModel):
        pairs = [(name, value, getattr(other, name)) for name, value in one]
    elif isinstance(one, dict) and isinstance(other, dict):
        pairs = [(key, value, other[key]) for key, value in one.items()]
    elif isinstance(one, list) and isinstance(other, list):
        pairs = list(zip(range(len(one)), one, other, strict=False))
    else:
        return [f"{path} holds a {type(one).__name__}, which this check does not know"]
    return [shared for name, a, b in pairs for shared in _shared_mutable_values(a, b, f"{path}.{name}")]


def test_a_change_shares_nothing_that_can_change_with_the_state_before_it(harness: SessionHarness) -> None:
    """Guards the working copy of a transaction against a new field whose content it does not copy."""
    shutil.copy(SAVED_V2, harness.path)
    session = harness.open(workshop_config(TEAMS))
    before = session.state

    session.set_timers(PhaseTimers(investment_minutes=20))

    assert session.state is not before
    assert _shared_mutable_values(before, session.state, "state") == []
