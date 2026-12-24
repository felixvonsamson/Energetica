"""Unit tests for adding a Round to a running Workshop session (#1298)."""

from __future__ import annotations

import pytest

from energetica.workshop.facilities import FacilityId, session_price
from energetica.workshop.loan import LOAN_PAYMENT
from energetica.workshop.round_format import RoundFormat
from energetica.workshop.round_plan import LeverChanges, PlannedEvent
from energetica.workshop.session import (
    Finished,
    Investment,
    LastRecapOpenError,
    Recap,
    WorkshopSession,
)

from ..._workshop_harness import SessionHarness

# These tests play several Rounds with a small fleet, so grown demand would black them out (#1226).
pytestmark = pytest.mark.usefixtures("no_demand_growth")


def _session(harness: SessionHarness, *, round_count: int = 3, players: int = 2) -> WorkshopSession:
    """A session before Round 1, with ``players`` players who each hold plenty of money and own nothing yet."""
    session = harness.open(round_count=round_count)
    for seat_id in range(1, players + 1):
        harness.enter(session, f"p{seat_id}", cash=1_000_000_000.0)
    return session


def test_an_added_round_is_played_before_the_session_finishes(harness: SessionHarness) -> None:
    session = _session(harness, round_count=1)
    session.advance()
    harness.keep_the_lights_on(session)

    session.add_round()

    assert session.round_count == 2
    harness.advance_to(session, Recap(round=1))
    assert session.recap(1).round_count == 2
    session.advance()
    assert session.checkpoint == Investment(round=2)
    harness.advance_to(session, Recap(round=2))
    session.advance()
    assert session.checkpoint == Finished()


def test_the_added_round_copies_the_last_rounds_levers_without_its_events(harness: SessionHarness) -> None:
    session = _session(harness, round_count=2)
    session.set_levers(2, LeverChanges(trading_format="full_season", storage="all", fuel_procurement="manual"))
    session.plan_event(2, PlannedEvent(event="demand.recession", severity="base"))

    session.add_round()

    assert session.plans[2].levers == session.plans[1].levers
    assert session.plans[2].levers.round_format == RoundFormat(trading_format="full_season", storage="all")
    assert session.plans[2].events == []


def test_the_added_round_can_be_planned_and_survives_a_restart(harness: SessionHarness) -> None:
    session = _session(harness, round_count=1)
    session.advance()
    session.add_round()

    assert session.locked_rounds() == 1
    session.plan_event(2, PlannedEvent(event="demand.recession", severity="base"))

    reopened = harness.open()
    assert reopened.round_count == 2
    assert reopened.plans == session.plans


def test_no_round_can_be_added_once_the_last_recap_opens(harness: SessionHarness) -> None:
    session = _session(harness, round_count=1)
    session.advance()
    harness.keep_the_lights_on(session)
    harness.advance_to(session, Recap(round=1))

    with pytest.raises(LastRecapOpenError):
        session.add_round()
    session.advance()
    with pytest.raises(LastRecapOpenError):
        session.add_round()
    assert session.round_count == 1


def test_prices_stay_those_of_the_length_the_session_started_with(harness: SessionHarness) -> None:
    session = _session(harness, round_count=3)
    session.advance()
    nuclear = session.facility_price(FacilityId.NUCLEAR_REACTOR)

    session.add_round()

    assert nuclear == session_price(FacilityId.NUCLEAR_REACTOR, 3)
    assert nuclear != session_price(FacilityId.NUCLEAR_REACTOR, 4)
    assert session.facility_price(FacilityId.NUCLEAR_REACTOR) == nuclear
    reopened = harness.open()
    assert reopened.facility_price(FacilityId.NUCLEAR_REACTOR) == nuclear


def test_a_round_added_before_the_session_starts_prices_for_the_new_length(harness: SessionHarness) -> None:
    session = _session(harness, round_count=3)

    session.add_round()

    assert session.facility_price(FacilityId.NUCLEAR_REACTOR) == session_price(FacilityId.NUCLEAR_REACTOR, 4)


def test_residual_value_keeps_the_price_the_session_started_with(harness: SessionHarness) -> None:
    session = _session(harness, round_count=3, players=1)
    session.advance()
    harness.keep_the_lights_on(session)
    session.select(1, FacilityId.NUCLEAR_REACTOR)
    harness.advance_to(session, Recap(round=1))
    before = session.scoreboard().scores[0].residual_value

    session.add_round()

    # The facilities have the same lifetime left after Round 1, so only a change of price could move the value.
    assert session.scoreboard().scores[0].residual_value == before


def test_a_loan_payment_due_after_the_old_end_is_taken_as_the_added_round_starts(harness: SessionHarness) -> None:
    session = _session(harness, round_count=3, players=1)
    harness.advance_to(session, Investment(round=1))
    harness.keep_the_lights_on(session)
    harness.advance_to(session, Investment(round=2))
    session.take_loan(1)
    harness.advance_to(session, Investment(round=3))  # takes the first payment
    session.add_round()

    harness.advance_to(session, Recap(round=3))
    money = harness.player(session, 1).money
    session.advance()  # Round 4
    player = harness.player(session, 1)
    assert player.loan is not None and player.loan.payments_made == 2
    assert player.money == money - LOAN_PAYMENT


def test_the_loan_can_be_taken_in_what_was_the_last_round(harness: SessionHarness) -> None:
    session = _session(harness, round_count=1)
    session.advance()

    session.add_round()

    session.take_loan(1)
    assert harness.player(session, 1).loan is not None
