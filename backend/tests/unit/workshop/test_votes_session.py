"""Unit tests for carbon tax votes in a Workshop session (#1014): proposed in a Round's plan, cast in its Investment
phase, and told when it closes.
"""

from __future__ import annotations

import pytest

from energetica.workshop.round_plan import LeverChanges, with_levers
from energetica.workshop.session import (
    CarbonTaxPassedError,
    Investment,
    InvestmentClosedError,
    NoVoteError,
    NoVoteInRoundOneError,
    Recap,
    TradingPeriod,
    WorkshopSession,
)
from energetica.workshop.votes import CARBON_TAX_RATE, VoteOutcome

from ..._workshop_harness import SessionHarness


def _session(harness: SessionHarness, *, round_count: int = 3, players: int = 3) -> WorkshopSession:
    """A session before Round 1, with ``players`` players who each hold plenty of money and own nothing yet."""
    session = harness.open(round_count=round_count)
    for seat_id in range(1, players + 1):
        harness.enter(session, f"p{seat_id}", cash=1_000_000_000.0)
    return session


def _vote_in_round_one(harness: SessionHarness) -> WorkshopSession:
    """A session in Round 1's Investment phase, which holds a vote.

    The facilitator cannot propose a vote for Round 1, but a default plan could, and it keeps the tests short.
    """
    session = _session(harness)
    harness.set_plans(session, with_levers(session.plans, 1, LeverChanges(carbon_tax_vote=True)))
    session.advance()
    return session


def test_a_round_holds_a_vote_when_its_plan_proposes_one(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)

    assert session.vote_held()
    session.cast_ballot(1, "yes")
    assert session.ballot(1) == "yes"


def test_the_facilitator_cannot_propose_a_vote_for_round_one(harness: SessionHarness) -> None:
    session = _session(harness)

    with pytest.raises(NoVoteInRoundOneError):
        session.set_levers(1, LeverChanges(carbon_tax_vote=True))
    session.set_levers(1, LeverChanges(carbon_tax_vote=False))


def test_a_round_whose_plan_proposes_no_vote_refuses_a_ballot(harness: SessionHarness) -> None:
    session = _session(harness)
    session.advance()

    assert not session.vote_held()
    with pytest.raises(NoVoteError):
        session.cast_ballot(1, "yes")


def test_a_ballot_is_refused_once_the_investment_phase_closes(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    harness.clock.tick(hours=1)

    with pytest.raises(InvestmentClosedError):
        session.cast_ballot(1, "yes")


def test_a_player_can_change_their_ballot_while_the_phase_is_open(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    session.cast_ballot(1, "yes")
    session.cast_ballot(1, "no")

    assert session.ballot(1) == "no"


def test_the_vote_passes_when_the_investment_phase_closes_with_more_yes_than_no(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    session.cast_ballot(1, "yes")
    session.cast_ballot(2, "yes")
    session.cast_ballot(3, "no")
    assert session.state.vote_outcomes == []

    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    assert session.state.vote_outcomes == [VoteOutcome(round=1, passed=True)]
    assert session.carbon_tax_since() == 1


def test_players_who_do_not_vote_are_not_counted(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    session.cast_ballot(1, "yes")

    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    assert session.state.vote_outcomes == [VoteOutcome(round=1, passed=True)]


def test_a_tie_fails(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    session.cast_ballot(1, "yes")
    session.cast_ballot(2, "no")

    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    assert session.state.vote_outcomes == [VoteOutcome(round=1, passed=False)]
    assert session.carbon_tax_since() is None


def test_a_vote_nobody_casts_a_ballot_in_fails(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)

    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    assert session.state.vote_outcomes == [VoteOutcome(round=1, passed=False)]


def test_the_ballots_are_not_kept_once_the_vote_closes(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    session.cast_ballot(1, "yes")

    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    assert session.ballot(1) is None


def test_a_failed_vote_turns_the_lever_off_in_the_later_rounds(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)

    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    assert [plan.levers.carbon_tax_vote for plan in session.plans] == [True, False, False]


def test_a_vote_turns_the_lever_off_even_where_it_was_turned_on_on_its_own(harness: SessionHarness) -> None:
    session = _session(harness, round_count=4)
    harness.set_plans(session, with_levers(session.plans, 1, LeverChanges(carbon_tax_vote=True)))
    harness.set_plans(session, with_levers(session.plans, 2, LeverChanges(carbon_tax_vote=False)))
    session.set_levers(3, LeverChanges(carbon_tax_vote=True))
    session.advance()

    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    assert [plan.levers.carbon_tax_vote for plan in session.plans] == [True, False, False, False]


def test_the_facilitator_can_propose_the_tax_again_after_a_failed_vote(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    harness.keep_the_lights_on(session)
    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    session.set_levers(2, LeverChanges(carbon_tax_vote=True))
    harness.advance_to(session, Investment(round=2))

    assert session.vote_held()


def test_a_passed_carbon_tax_cannot_be_proposed_again(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    session.cast_ballot(1, "yes")
    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    assert [plan.levers.carbon_tax_vote for plan in session.plans] == [True, False, False]
    with pytest.raises(CarbonTaxPassedError):
        session.set_levers(2, LeverChanges(carbon_tax_vote=True))
    # Other levers still change.
    session.set_levers(2, LeverChanges(fuel_procurement="manual"))


def test_a_passed_carbon_tax_stays_in_force_for_the_rest_of_the_session(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    session.cast_ballot(1, "yes")
    harness.keep_the_lights_on(session)
    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    harness.advance_to(session, Investment(round=2))

    assert session.carbon_tax_since() == 1
    assert not session.vote_held()


def test_the_vote_and_its_ballots_survive_a_restart(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    session.cast_ballot(1, "yes")

    reloaded = harness.open()
    assert reloaded.ballot(1) == "yes"

    harness.advance_to(reloaded, TradingPeriod(round=1, season="spring"))
    again = harness.open()
    assert again.state.vote_outcomes == [VoteOutcome(round=1, passed=True)]


def test_the_recap_announces_a_vote_planned_for_the_next_round(harness: SessionHarness) -> None:
    session = _session(harness)
    session.set_levers(2, LeverChanges(carbon_tax_vote=True))
    session.advance()
    harness.keep_the_lights_on(session)

    harness.advance_to(session, Recap(round=1))

    year_ahead = session.recap(1).year_ahead
    assert year_ahead is not None
    assert year_ahead.carbon_tax_vote is not None


def test_the_recap_announces_no_vote_when_none_is_planned(harness: SessionHarness) -> None:
    session = _session(harness)
    session.advance()
    harness.keep_the_lights_on(session)

    harness.advance_to(session, Recap(round=1))

    year_ahead = session.recap(1).year_ahead
    assert year_ahead is not None
    assert year_ahead.carbon_tax_vote is None


def test_a_passed_carbon_tax_is_settled_each_trading_period_and_shared_out(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    session.cast_ballot(1, "yes")
    harness.keep_the_lights_on(session)
    harness.advance_to(session, TradingPeriod(round=1, season="spring"))
    players = harness.players(session)
    before = {player.seat_id: player.money for player in players}

    harness.close_and_settle(session)

    results = {player.seat_id: player.trading_results[-1] for player in players}
    for player in players:
        result = results[player.seat_id]
        assert result.carbon_tax_rate == CARBON_TAX_RATE
        # Only what the facilities emitted is taxed: building emits nothing (#1414).
        assert result.carbon_tax_paid == pytest.approx(result.emissions * CARBON_TAX_RATE)
        assert player.money - before[player.seat_id] == pytest.approx(result.operating_profit - result.carbon_tax)
    # Everything paid comes back, shared out equally.
    assert sum(result.carbon_tax for result in results.values()) == pytest.approx(0.0, abs=1e-6)
    assert len({result.carbon_tax_share for result in results.values()}) == 1

    session.advance()
    harness.close_and_settle(session)

    assert all(player.trading_results[-1].carbon_tax_share > 0 for player in players)


def test_without_a_passed_vote_no_carbon_tax_is_settled(harness: SessionHarness) -> None:
    session = _vote_in_round_one(harness)
    harness.keep_the_lights_on(session)
    harness.advance_to(session, TradingPeriod(round=1, season="spring"))

    harness.close_and_settle(session)

    for player in harness.players(session):
        assert player.trading_results[-1].carbon_tax_rate == 0
        assert player.trading_results[-1].carbon_tax == 0
