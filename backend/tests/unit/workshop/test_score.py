"""The score and the scoreboard (#1017, #1222, #1250), worked out from constructed players."""

from __future__ import annotations

import pytest

from energetica.identity.instance_config import Team
from energetica.workshop.blackout import blackout_cost
from energetica.workshop.facilities import CATALOG, FacilityId
from energetica.workshop.fleet import OwnedFacility, Purchase
from energetica.workshop.loan import LOAN_COST, Loan
from energetica.workshop.player import round_start_money
from energetica.workshop.score import Score, ranked, ranked_teams, residual_value, score
from energetica.workshop.trading import FacilityPerformance, TradingResult

from ..._workshop_harness import constructed_player

GAS = FacilityId.GAS_BURNER  # lifetime 3, no construction lag
NUCLEAR = FacilityId.NUCLEAR_REACTOR  # lifetime 6, construction lag 1
BATTERIES = FacilityId.LITHIUM_ION_BATTERIES  # lifetime 1
ROUNDS = 5


def _result(
    round_number: int,
    revenue: float,
    *,
    emissions: float = 0.0,
    carbon_tax_rate: float = 0.0,
    carbon_tax_share: float = 0.0,
) -> TradingResult:
    performance = FacilityPerformance(
        generation=0.0,
        sold=0.0,
        dumped=0.0,
        bought=0.0,
        revenue=revenue,
        dump_cost=0.0,
        purchase_cost=0.0,
        om=0.0,
        emissions=emissions,
        capacity_factor=0.0,
    )
    return TradingResult(
        round=round_number,
        season="spring",
        facilities={GAS: performance},
        carbon_tax_rate=carbon_tax_rate,
        carbon_tax_share=carbon_tax_share,
    )


def test_a_facility_is_worth_its_price_times_the_share_of_its_lifetime_left_after_the_session() -> None:
    # Built in Round 4, it works Rounds 4 to 6, so after a 5-Round session it has Round 6 left.
    owned = OwnedFacility(facility=GAS, built_round=4)

    assert residual_value(owned, completed_rounds=ROUNDS, price_round_count=ROUNDS) == pytest.approx(
        CATALOG[GAS].base_price / 3
    )


def test_a_facility_whose_life_ends_with_the_last_round_is_worth_nothing() -> None:
    assert (
        residual_value(OwnedFacility(facility=GAS, built_round=3), completed_rounds=ROUNDS, price_round_count=ROUNDS)
        == 0.0
    )
    assert (
        residual_value(
            OwnedFacility(facility=BATTERIES, built_round=ROUNDS), completed_rounds=ROUNDS, price_round_count=ROUNDS
        )
        == 0.0
    )


def test_a_facility_still_under_construction_pays_back_its_full_price() -> None:
    owned = OwnedFacility(facility=NUCLEAR, built_round=ROUNDS)

    assert residual_value(owned, completed_rounds=ROUNDS, price_round_count=ROUNDS) == CATALOG[NUCLEAR].base_price


def test_a_facility_priced_for_a_short_session_is_worth_that_price() -> None:
    # A reactor costs 53,000,000 in a session of 3 Rounds, and one bought in the last Round is still being built.
    owned = OwnedFacility(facility=NUCLEAR, built_round=3)

    assert residual_value(owned, completed_rounds=3, price_round_count=3) == 53_000_000


def test_stored_energy_is_not_worth_anything() -> None:
    owned = [OwnedFacility(facility=FacilityId.PUMPED_HYDRO, built_round=ROUNDS)]
    empty = constructed_player(1, "empty", owned=owned)
    full = constructed_player(2, "full", owned=owned, stored_energy={FacilityId.PUMPED_HYDRO: 4e9})

    assert (
        score(full, completed_rounds=ROUNDS, price_round_count=ROUNDS).residual_value
        == score(empty, completed_rounds=ROUNDS, price_round_count=ROUNDS).residual_value
    )


def test_the_score_is_operating_profit_less_investments_and_carbon_tax_plus_residual_value() -> None:
    alice = constructed_player(
        trading_results=[
            _result(1, 50_000.0),
            _result(3, 25_000.0, emissions=1_000.0, carbon_tax_rate=2.0, carbon_tax_share=500.0),
        ],
        owned=[
            OwnedFacility(facility=GAS, built_round=4),
            OwnedFacility(facility=NUCLEAR, built_round=ROUNDS),
        ],
        # The price paid counts, price shock and all, and so does a facility that has since retired.
        purchases=[
            Purchase(facility=GAS, round=1, price=30_000.0),
            Purchase(facility=GAS, round=4, price=45_000.0),
            Purchase(facility=NUCLEAR, round=ROUNDS, price=200_000.0),
        ],
    )

    result = score(alice, completed_rounds=ROUNDS, price_round_count=ROUNDS)

    residual = CATALOG[GAS].base_price / 3 + CATALOG[NUCLEAR].base_price
    assert result.operating_profit == pytest.approx(75_000.0)
    assert result.investments == pytest.approx(275_000.0)
    assert result.carbon_tax == pytest.approx(1_000.0 * 2.0 - 500.0)
    assert result.residual_value == pytest.approx(residual)
    assert result.score == pytest.approx(75_000.0 - 275_000.0 - 1_500.0 + residual)


def test_a_carbon_tax_share_above_what_the_player_paid_raises_their_score() -> None:
    alice = constructed_player(
        trading_results=[_result(1, 0.0, emissions=100.0, carbon_tax_rate=1.0, carbon_tax_share=400.0)]
    )

    result = score(alice, completed_rounds=ROUNDS, price_round_count=ROUNDS)

    assert result.carbon_tax == pytest.approx(-300.0)
    assert result.score == pytest.approx(300.0)


@pytest.mark.parametrize(
    "money",
    [
        pytest.param(-243_000_000.0, id="deep in debt"),
        pytest.param(round_start_money(-243_000_000.0), id="after the floor top-up"),
        pytest.param(200_000_000.0, id="rich"),
        pytest.param(200_000_000.0 - blackout_cost(50_000.0, 2), id="after a blackout cost"),
    ],
)
def test_cash_has_no_effect_on_the_score(money: float) -> None:
    results, purchases = [_result(1, 50_000.0)], [Purchase(facility=GAS, round=1, price=30_000.0)]
    before = constructed_player(trading_results=results, purchases=purchases)
    after = constructed_player(trading_results=results, purchases=purchases, cash=money)

    assert score(after, completed_rounds=ROUNDS, price_round_count=ROUNDS) == score(
        before, completed_rounds=ROUNDS, price_round_count=ROUNDS
    )


def test_the_scoreboard_ranks_the_highest_score_first() -> None:
    players = [
        constructed_player(seat_id, name, trading_results=[_result(1, profit)])
        for seat_id, (name, profit) in enumerate((("low", 100.0), ("high", 900.0), ("middle", 500.0)), start=1)
    ]

    board = ranked(players, completed_rounds=ROUNDS, price_round_count=ROUNDS)

    assert [row.name for row in board] == ["high", "middle", "low"]


def test_a_mid_game_score_leaves_out_what_happened_after_the_last_completed_round() -> None:
    alice = constructed_player(
        trading_results=[_result(1, 50_000.0), _result(2, 25_000.0), _result(3, 10_000.0)],
        owned=[OwnedFacility(facility=GAS, built_round=1), OwnedFacility(facility=GAS, built_round=3)],
        purchases=[Purchase(facility=GAS, round=1, price=30_000.0), Purchase(facility=GAS, round=3, price=40_000.0)],
        loan=Loan(round=3),
    )

    result = score(alice, completed_rounds=2, price_round_count=ROUNDS)

    # The gas burner built in Round 1 works Rounds 1 to 3, so after Round 2 it has Round 3 left.
    residual = CATALOG[GAS].base_price / 3
    assert result.operating_profit == pytest.approx(75_000.0)
    assert result.investments == pytest.approx(30_000.0)
    assert result.residual_value == pytest.approx(residual)
    assert result.score == pytest.approx(75_000.0 - 30_000.0 + residual)


def test_a_loan_counts_from_the_round_it_was_taken_in() -> None:
    alice = constructed_player(loan=Loan(round=2))

    assert score(alice, completed_rounds=1, price_round_count=ROUNDS).investments == 0.0
    assert score(alice, completed_rounds=2, price_round_count=ROUNDS).investments == LOAN_COST


def test_before_the_first_round_completes_everyone_scores_nothing() -> None:
    alice = constructed_player(
        trading_results=[_result(1, 50_000.0)],
        owned=[OwnedFacility(facility=GAS, built_round=1)],
        purchases=[Purchase(facility=GAS, round=1, price=30_000.0)],
    )

    assert score(alice, completed_rounds=0, price_round_count=ROUNDS).score == 0.0


def _score(seat_id: int, team: str, operating_profit: float) -> Score:
    return Score(
        seat_id=seat_id,
        name=f"player{seat_id}",
        team=team,
        operating_profit=operating_profit,
        investments=0.0,
        carbon_tax=0.0,
        residual_value=0.0,
        score=operating_profit,
    )


TEAMS = [Team(name="Axpo", members=["a", "b"]), Team(name="Romande Energie", members=["c", "d"])]


def test_a_team_scores_the_sum_of_its_members_scores_times_its_bonus_multiplier() -> None:
    scores = [_score(1, "Axpo", 100.0), _score(2, "Axpo", 50.0), _score(3, "Romande Energie", 120.0)]

    teams = ranked_teams(TEAMS, scores, {"Romande Energie": 1.5})

    assert [(team.name, team.bonus_multiplier, team.score) for team in teams] == [
        ("Romande Energie", 1.5, 180.0),
        ("Axpo", 1.0, 150.0),
    ]
    # The parts stay the plain sums, so they add up to the score before the multiplier.
    assert teams[0].operating_profit == 120.0


def test_a_bonus_multiplier_can_change_the_teams_ranking() -> None:
    scores = [_score(1, "Axpo", 100.0), _score(3, "Romande Energie", 90.0)]

    assert [team.name for team in ranked_teams(TEAMS, scores, {})] == ["Axpo", "Romande Energie"]
    assert [team.name for team in ranked_teams(TEAMS, scores, {"Romande Energie": 1.2})] == [
        "Romande Energie",
        "Axpo",
    ]
