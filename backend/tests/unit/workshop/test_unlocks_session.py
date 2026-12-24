"""Unit tests for tech-grade unlocks in a Workshop session (#1011): spend on a base tier unlocking its upgrade from
the next Round, Concentrated solar power's Round gate, and the storage lever's unlock of full-season storage, read from
each Round's plan (#1190).
"""

from __future__ import annotations

from energetica.workshop.facilities import FacilityId
from energetica.workshop.round_plan import LeverChanges
from energetica.workshop.session import (
    Investment,
    Recap,
    WorkshopSession,
)
from energetica.workshop.unlocks import Unlock

from ..._workshop_harness import SessionHarness

# With four players, nuclear's threshold is two starting budgets: 100,000,000. One nuclear reactor costs 53,000,000 in
# a 3-Round session, so two cross it and one does not.
PLAYERS = 4


def _session(harness: SessionHarness, *, round_count: int = 3) -> WorkshopSession:
    """A session in Round 1's Investment phase, with ``PLAYERS`` players who each hold plenty of money."""
    session = harness.open(round_count=round_count)
    for seat_id in range(1, PLAYERS + 1):
        harness.enter(session, f"p{seat_id}", cash=1_000_000_000.0)
    session.advance()
    return session


def _offered(session: WorkshopSession) -> set[FacilityId]:
    return {facility.id for facility in session.offered_facilities()}


def test_an_upgrade_unlocks_from_the_next_round_once_the_room_has_spent_enough_on_its_base_tier(
    harness: SessionHarness,
) -> None:
    session = _session(harness)
    session.select(1, FacilityId.NUCLEAR_REACTOR)
    session.select(2, FacilityId.NUCLEAR_REACTOR)

    harness.advance_to(session, Recap(round=1))

    assert FacilityId.NUCLEAR_REACTOR_GEN4 not in _offered(session)
    assert session.state.unlocks == [
        Unlock(facility=FacilityId.NUCLEAR_REACTOR_GEN4, round=2, trigger="investment_threshold")
    ]
    harness.advance_to(session, Investment(round=2))
    assert FacilityId.NUCLEAR_REACTOR_GEN4 in _offered(session)


def test_spend_below_the_threshold_unlocks_nothing(harness: SessionHarness) -> None:
    session = _session(harness)
    session.select(1, FacilityId.NUCLEAR_REACTOR)

    harness.advance_to(session, Investment(round=2))

    assert session.state.unlocks == []
    assert FacilityId.NUCLEAR_REACTOR_GEN4 not in _offered(session)


def test_spend_carries_over_from_round_to_round(harness: SessionHarness) -> None:
    session = _session(harness)
    session.select(1, FacilityId.NUCLEAR_REACTOR)
    harness.advance_to(session, Investment(round=2))
    # Round 1 blacked out, which reset everyone's cash to the starting budget.
    harness.set_cash(session, 2, 1_000_000_000.0)
    session.select(2, FacilityId.NUCLEAR_REACTOR)

    harness.advance_to(session, Investment(round=3))

    assert (
        Unlock(facility=FacilityId.NUCLEAR_REACTOR_GEN4, round=3, trigger="investment_threshold")
        in session.state.unlocks
    )


def test_unlocks_survive_a_restart(harness: SessionHarness) -> None:
    session = _session(harness)
    session.select(1, FacilityId.NUCLEAR_REACTOR)
    session.select(2, FacilityId.NUCLEAR_REACTOR)
    harness.advance_to(session, Investment(round=2))

    reopened = harness.open()

    assert reopened.state.unlocks == session.state.unlocks
    assert FacilityId.NUCLEAR_REACTOR_GEN4 in _offered(reopened)


def test_concentrated_solar_power_unlocks_from_round_three(harness: SessionHarness) -> None:
    session = _session(harness)
    harness.advance_to(session, Investment(round=2))
    assert FacilityId.CSP_SOLAR not in _offered(session)

    harness.advance_to(session, Investment(round=3))

    assert session.state.unlocks == [Unlock(facility=FacilityId.CSP_SOLAR, round=3, trigger="round_gate")]
    assert FacilityId.CSP_SOLAR in _offered(session)


def test_the_last_rounds_end_unlocks_nothing(harness: SessionHarness) -> None:
    session = _session(harness, round_count=1)
    session.select(1, FacilityId.NUCLEAR_REACTOR)
    session.select(2, FacilityId.NUCLEAR_REACTOR)

    harness.advance_to(session, Recap(round=1))

    assert session.state.unlocks == []


def test_full_season_storage_unlocks_at_the_recap_before_the_first_round_to_allow_every_storage_type(
    harness: SessionHarness,
) -> None:
    session = _session(harness)
    session.set_levers(2, LeverChanges(trading_format="full_season", storage="all"))

    harness.advance_to(session, Recap(round=1))

    assert session.state.unlocks == [
        Unlock(facility=FacilityId.HYDROGEN_STORAGE, round=2, trigger="format_lever"),
        Unlock(facility=FacilityId.PUMPED_HYDRO, round=2, trigger="format_lever"),
    ]
    assert not {FacilityId.HYDROGEN_STORAGE, FacilityId.PUMPED_HYDRO} & _offered(session)
    session.advance()  # Round 2
    assert {FacilityId.HYDROGEN_STORAGE, FacilityId.PUMPED_HYDRO} <= _offered(session)


def test_full_season_storage_unlocks_with_round_one_if_it_allows_every_storage_type(harness: SessionHarness) -> None:
    session = harness.open()
    session.set_levers(1, LeverChanges(trading_format="full_season", storage="all"))

    session.advance()

    assert session.state.unlocks == [
        Unlock(facility=FacilityId.HYDROGEN_STORAGE, round=1, trigger="format_lever"),
        Unlock(facility=FacilityId.PUMPED_HYDRO, round=1, trigger="format_lever"),
    ]
    assert {FacilityId.HYDROGEN_STORAGE, FacilityId.PUMPED_HYDRO} <= _offered(session)


def test_full_season_storage_stays_unlocked_once_a_later_round_switches_storage_back(harness: SessionHarness) -> None:
    session = _session(harness)
    session.set_levers(2, LeverChanges(trading_format="full_season", storage="all"))
    session.set_levers(3, LeverChanges(trading_format="representative_week", storage="batteries"))

    harness.advance_to(session, Investment(round=3))

    assert [unlock.facility for unlock in session.state.unlocks if unlock.trigger == "format_lever"] == [
        FacilityId.HYDROGEN_STORAGE,
        FacilityId.PUMPED_HYDRO,
    ]
    assert not {FacilityId.HYDROGEN_STORAGE, FacilityId.PUMPED_HYDRO} & _offered(session)
