"""Workshop teams (#1384): the config that sets them, entering a Run with teams, and the team scores."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from energetica.identity.instance_config import InstanceConfig, Team, WorkshopRun
from energetica.workshop.facilities import FacilityId
from energetica.workshop.session import Finished, NotOnATeamError
from energetica.workshop.trading import FacilityPerformance, TradingResult

from ..._workshop_harness import SessionHarness, workshop_config

AXPO = {"name": "Axpo", "members": ["laufenbourg", "regensdorf"]}
ROMANDE = {"name": "Romande Energie", "members": ["romanel", "veytaux"]}


def _teams(config: InstanceConfig) -> list[Team] | None:
    assert isinstance(config.run, WorkshopRun)
    return config.run.teams


def _result(round_number: int, revenue: float) -> TradingResult:
    performance = FacilityPerformance(
        generation=0.0,
        sold=0.0,
        dumped=0.0,
        bought=0.0,
        revenue=revenue,
        dump_cost=0.0,
        purchase_cost=0.0,
        om=0.0,
        emissions=0.0,
        capacity_factor=0.0,
    )
    return TradingResult(
        round=round_number,
        season="spring",
        facilities={FacilityId.GAS_BURNER: performance},
        carbon_tax_rate=0.0,
        carbon_tax_share=0.0,
    )


# --- the config -----------------------------------------------------------------------------


def test_a_run_without_teams_has_none() -> None:
    assert _teams(workshop_config()) is None


def test_teams_are_read_in_the_order_written() -> None:
    config = workshop_config([AXPO, ROMANDE])

    assert _teams(config) == [
        Team(name="Axpo", members=["laufenbourg", "regensdorf"]),
        Team(name="Romande Energie", members=["romanel", "veytaux"]),
    ]


@pytest.mark.parametrize(
    "teams",
    [
        pytest.param([AXPO], id="one team"),
        pytest.param([], id="no teams"),
        pytest.param([AXPO, {"name": "Romande Energie", "members": ["romanel"]}], id="uneven sizes"),
        pytest.param([{"name": "Axpo", "members": []}, {"name": "Romande Energie", "members": []}], id="empty teams"),
        pytest.param([AXPO, {"name": "", "members": ["romanel", "veytaux"]}], id="empty name"),
        pytest.param([AXPO, {"name": "  ", "members": ["romanel", "veytaux"]}], id="blank name"),
        pytest.param([AXPO, {"name": "Axpo", "members": ["romanel", "veytaux"]}], id="same name"),
        pytest.param([AXPO, {"name": "Romande Energie", "members": ["romanel", "regensdorf"]}], id="shared member"),
        pytest.param([{"name": "Axpo", "members": ["bex", "bex"]}, ROMANDE], id="member twice in a team"),
    ],
)
def test_a_malformed_team_list_rejects_the_file(teams: list[dict[str, Any]]) -> None:
    with pytest.raises(ValidationError):
        workshop_config(teams)


# --- entering -------------------------------------------------------------------------------


def test_without_teams_a_player_has_no_team(harness: SessionHarness) -> None:
    session = harness.open()

    assert harness.enter(session, "alice").team is None


def test_a_player_enters_on_their_team(harness: SessionHarness) -> None:
    session = harness.open(workshop_config([AXPO, ROMANDE]))

    assert harness.enter(session, "veytaux").team == "Romande Energie"


def test_a_seat_on_no_team_cannot_be_created_in_a_run_with_teams(harness: SessionHarness) -> None:
    session = harness.open(workshop_config([AXPO, ROMANDE]))

    with pytest.raises(NotOnATeamError):
        session.create_seat("alice")

    assert session.seats() == []


def test_a_player_keeps_their_team_after_a_restart(harness: SessionHarness) -> None:
    harness.enter(harness.open(workshop_config([AXPO, ROMANDE])), "romanel")

    reopened = harness.open(workshop_config([AXPO, ROMANDE]))

    player = reopened.player(1)
    assert player is not None
    assert player.team == "Romande Energie"


def test_editing_the_file_does_not_move_a_player_who_has_entered(harness: SessionHarness) -> None:
    harness.enter(harness.open(workshop_config([AXPO, ROMANDE])), "romanel")
    moved = {"name": "Axpo", "members": ["laufenbourg", "romanel"]}

    reopened = harness.open(workshop_config([moved, {"name": "Romande Energie", "members": ["regensdorf", "veytaux"]}]))

    assert harness.enter(reopened, "romanel").team == "Romande Energie"


# --- the scoreboard -------------------------------------------------------------------------


def test_without_teams_the_scoreboard_has_no_team_ranking(harness: SessionHarness) -> None:
    session = harness.open()
    harness.enter(session, "alice")

    board = session.scoreboard()

    assert board.teams is None
    assert board.scores[0].team is None


def test_each_score_names_the_players_team(harness: SessionHarness) -> None:
    session = harness.open(workshop_config([AXPO, ROMANDE]))
    harness.enter(session, "laufenbourg")

    assert session.scoreboard().scores[0].team == "Axpo"


def test_a_team_scores_the_sum_of_its_members_and_ranks_highest_first(harness: SessionHarness) -> None:
    session = harness.open(workshop_config([AXPO, ROMANDE]), round_count=1)
    for name, revenue in (("laufenbourg", 100.0), ("regensdorf", 200.0), ("romanel", 500.0), ("veytaux", 50.0)):
        player = harness.enter(session, name)
        harness.set_trading_results(session, player.seat_id, [_result(1, revenue)])
    harness.set_checkpoint(session, Finished())  # so that every Trading result counts

    teams = session.scoreboard().teams

    assert teams is not None
    assert [(team.name, team.score, team.operating_profit) for team in teams] == [
        ("Romande Energie", 550.0, 550.0),
        ("Axpo", 300.0, 300.0),
    ]
    assert teams[0].seat_ids == [3, 4]


def test_a_team_whose_members_never_entered_scores_nothing(harness: SessionHarness) -> None:
    session = harness.open(workshop_config([AXPO, ROMANDE]), round_count=1)
    harness.enter(session, "laufenbourg")
    harness.set_trading_results(session, 1, [_result(1, 100.0)])
    harness.set_checkpoint(session, Finished())  # so that every Trading result counts

    teams = session.scoreboard().teams

    assert teams is not None
    assert [(team.name, team.score, team.seat_ids) for team in teams] == [
        ("Axpo", 100.0, [1]),
        ("Romande Energie", 0.0, []),
    ]


def test_teams_on_the_same_score_keep_the_order_in_the_file(harness: SessionHarness) -> None:
    session = harness.open(workshop_config([AXPO, ROMANDE]), round_count=1)
    harness.set_checkpoint(session, Finished())  # so that every Trading result counts

    teams = session.scoreboard().teams

    assert teams is not None
    assert [team.name for team in teams] == ["Axpo", "Romande Energie"]
