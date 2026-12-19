"""Seats in a Workshop session (ADR-0012, #1579): creating them, entering them, and keeping them across a restart."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from energetica.identity.instance_config import InstanceConfig
from energetica.workshop.seats import CODE_ALPHABET, normalize_code
from energetica.workshop.session import (
    NoSuchSeatError,
    NoSuchTeamError,
    NotOnATeamError,
    SavedWithAccountsError,
    SeatNameTakenError,
    WorkshopSession,
)


def _config(teams: list[dict[str, Any]] | None = None) -> InstanceConfig:
    run: dict[str, Any] = {"mode": "workshop"}
    if teams is not None:
        run["teams"] = teams
    return InstanceConfig.model_validate(
        {"name": "Workshop", "advertised": False, "starts_at": "2026-03-01T00:00:00Z", "run": run}
    )


TEAMS = [{"name": "Axpo", "members": ["a"]}, {"name": "Romande", "members": ["b"]}]


@pytest.fixture
def path(tmp_path: Path) -> Path:
    return tmp_path / "workshop_session.json"


def test_seat_ids_count_from_one(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)

    first = session.create_seat("Alpine Power")
    second = session.create_seat("Lakeside Energy")

    assert (first.seat_id, second.seat_id) == (1, 2)
    assert [seat.name for seat in session.seats()] == ["Alpine Power", "Lakeside Energy"]


def test_a_seat_code_reads_like_k7qf_2mxp(path: Path) -> None:
    seat = WorkshopSession.open(_config(), path).create_seat("Alpine Power")

    head, tail = seat.code.split("-")
    assert len(head) == len(tail) == 4
    assert set(head + tail) <= set(CODE_ALPHABET)


def test_seat_names_are_unique_ignoring_case(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)
    session.create_seat("Alpine Power")

    with pytest.raises(SeatNameTakenError):
        session.create_seat("  alpine POWER ")


def test_a_seat_name_is_stripped_and_must_hold_more_than_spaces(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)

    assert session.create_seat("  Alpine Power ").name == "Alpine Power"
    with pytest.raises(ValueError):
        session.create_seat("   ")


def test_a_seat_is_found_by_its_code_however_it_is_typed(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)
    seat = session.create_seat("Alpine Power")
    typed = seat.code.replace("-", " ").lower()

    assert session.seat_by_code(typed) == seat
    assert session.seat_by_code("not a code") is None


def test_codes_that_cannot_be_seat_codes_are_refused() -> None:
    assert normalize_code("K7QF-2MX") is None
    assert normalize_code("K7QF-2MX0") is None
    assert normalize_code("k7qf2mxp") == "K7QF-2MXP"


def test_a_seat_is_found_by_its_token(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)
    seat = session.create_seat("Alpine Power")

    assert session.seat_by_token(seat.token) == seat
    assert session.seat_by_token("not a token") is None


def test_a_seat_has_no_player_until_someone_enters_it(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)
    seat = session.create_seat("Alpine Power")

    assert session.player(seat.seat_id) is None
    assert session.network.players() == []


def test_entering_a_seat_gives_it_one_player_named_after_it(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)
    seat = session.create_seat("Alpine Power")

    player = session.join(seat.seat_id)

    assert session.join(seat.seat_id) is player
    assert (player.seat_id, player.name, player.team) == (seat.seat_id, "Alpine Power", None)
    assert session.player(seat.seat_id) is player


def test_entering_a_seat_that_does_not_exist_is_refused(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)

    with pytest.raises(NoSuchSeatError):
        session.join(7)


def test_a_seat_in_a_run_with_teams_is_on_one_of_its_teams(path: Path) -> None:
    session = WorkshopSession.open(_config(TEAMS), path)

    seat = session.create_seat("Alpine Power", team="Axpo")

    assert session.join(seat.seat_id).team == "Axpo"
    with pytest.raises(NotOnATeamError):
        session.create_seat("Lakeside Energy")
    with pytest.raises(NoSuchTeamError):
        session.create_seat("Lakeside Energy", team="Nowhere")


def test_a_seat_in_a_run_without_teams_has_no_team(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)

    with pytest.raises(NoSuchTeamError):
        session.create_seat("Alpine Power", team="Axpo")


def test_a_restart_keeps_every_seat_its_code_and_its_player(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)
    entered = session.create_seat("Alpine Power")
    empty = session.create_seat("Lakeside Energy")
    session.join(entered.seat_id)

    reopened = WorkshopSession.open(_config(), path)

    assert reopened.seats() == [entered, empty]
    assert reopened.seat_by_code(entered.code) == entered
    player = reopened.player(entered.seat_id)
    assert player is not None and player.name == "Alpine Power"
    assert reopened.player(empty.seat_id) is None
    assert reopened.create_seat("Third").seat_id == 3


def test_a_session_keeps_its_id_across_a_restart(path: Path) -> None:
    session = WorkshopSession.open(_config(), path)

    assert WorkshopSession.open(_config(), path).session_id == session.session_id
    path.unlink()
    assert WorkshopSession.open(_config(), path).session_id != session.session_id


def test_a_session_saved_with_accounts_is_refused_with_a_message(path: Path) -> None:
    WorkshopSession.open(_config(), path)
    saved = json.loads(path.read_text(encoding="utf-8"))
    # What a session saved before seats looked like: no version, and players keyed by account.
    del saved["version"], saved["seats"], saved["session_id"]
    saved["players"] = [{"account_id": 4, "username": "alice"}]
    path.write_text(json.dumps(saved), encoding="utf-8")

    with pytest.raises(SavedWithAccountsError, match="accounts"):
        WorkshopSession.open(_config(), path)


def test_a_failed_save_undoes_the_new_seat(path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    session = WorkshopSession.open(_config(), path)

    def fail(*_: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(session, "_save", fail)
    with pytest.raises(OSError):
        session.create_seat("Alpine Power")
    monkeypatch.undo()

    assert session.seats() == []
    assert session.create_seat("Alpine Power").seat_id == 1
