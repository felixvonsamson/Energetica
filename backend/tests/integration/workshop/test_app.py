"""Integration tests for the Workshop app (#994): what the backend serves when it starts a Workshop
Run instead of the persistent world.

These build the Workshop app directly. ``test_instance_app_starts_workshop_without_the_persistent_world``
checks the dispatch that ``main.py`` goes through, in a fresh interpreter, because the test process
has already imported the persistent world.
"""

from __future__ import annotations

import json
import math
import os
import sqlite3
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx import Response

from energetica.identity import web
from energetica.identity.instance_config import load_instance_config
from energetica.identity.lobby_service_client import LobbyServiceUnavailable
from energetica.kernel.session_cookie import SESSION_COOKIE_NAME
from energetica.workshop import app as workshop_app
from energetica.workshop import session as session_module
from energetica.workshop.app import create_workshop_app
from energetica.workshop.credentials import CredentialLine, WorkshopCredentials, write_credentials
from energetica.workshop.facilities import CATALOG, FacilityId, Fuel, session_price
from energetica.workshop.fleet import OwnedFacility, Purchase
from energetica.workshop.fuel import CATALOG_FUEL_PRICES, season_need
from energetica.workshop.round_format import TradingFormat
from energetica.workshop.round_plan import LeverChanges, with_levers
from energetica.workshop.seasons import representative_week
from energetica.workshop.seats import SEAT_COOKIE_NAME
from energetica.workshop.session import Investment, Recap, SessionState, TradingPeriod, WorkshopSession
from energetica.workshop.trading import TradingOutcome
from energetica.workshop.votes import CARBON_TAX_RATE

from ..._workshop_harness import SessionHarness
from .. import _session_helpers
from .. import _socketio_helpers as socket
from .._session_helpers import grant_facilitator, make_account

SLUG = "workshop-autumn"
_BACKEND_ROOT = Path(__file__).resolve().parents[3]

WORKSHOP_JSON = {
    "name": "Workshop",
    "advertised": False,
    "starts_at": "2026-03-01T00:00:00Z",
    "run": {"mode": "workshop"},
}

ENTER_URL = "/api/v1/workshop:enter"
SESSION_URL = "/api/v1/workshop/session"
ADVANCE_URL = "/api/v1/workshop/session:advance"
EXTEND_URL = "/api/v1/workshop/session:extend-phase"
FACILITIES_URL = "/api/v1/workshop/facilities"
FLEET_URL = "/api/v1/workshop/fleet"
SELECTION_URL = "/api/v1/workshop/selection"
PRICES_URL = "/api/v1/workshop/prices"
MARKET_PRICES_URL = "/api/v1/workshop/periods/{round}/{season}/prices"
BALANCE_SHEET_URL = "/api/v1/workshop/rounds/{round}/balance-sheet"
FUEL_URL = "/api/v1/workshop/fuel"
RECAP_URL = "/api/v1/workshop/rounds/{round}/recap"
FACILITATOR_ACCESS_URL = "/api/v1/facilitator/access"
FACILITATOR_ROSTER_URL = "/api/v1/facilitator/roster"
CREDENTIALS_URL = "/api/v1/workshop/credentials"
FEEDBACK_URL = "/api/v1/workshop/feedback"
SEATS_URL = "/api/v1/workshop/seats"
SEAT_ENTER_URL = "/api/v1/workshop/seats:enter"


@pytest.fixture
def session_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Configure this process as the Workshop Run ``SLUG`` and return where its session is saved."""
    config_dir = tmp_path / "etc"
    monkeypatch.setenv("ENERGETICA_INSTANCE_SLUG", SLUG)
    monkeypatch.setenv("ENERGETICA_INSTANCE_CONFIG_DIR", str(config_dir))
    monkeypatch.setenv("ENERGETICA_LANDING_DIR", str(tmp_path / "landing"))
    instance_json = config_dir / SLUG / "instance.json"
    instance_json.parent.mkdir(parents=True)
    instance_json.write_text(json.dumps(WORKSHOP_JSON), encoding="utf-8")
    return tmp_path / "instance" / "workshop_session.json"


def _client(session_path: Path) -> TestClient:
    config = load_instance_config()
    assert config is not None
    return TestClient(create_workshop_app(config, session_path=session_path))


def _player(client: TestClient, name: str, *, team: str | None = None) -> int:
    """Switch ``client`` to the seat named ``name``, creating it the first time, and return its id.

    It drops any lobby session, which would otherwise win, and enters the seat by its code as a player does. In a Run
    with teams, a seat created without a ``team`` goes on the team whose config lists ``name``.
    """
    seat = SessionHarness.seat(client.app.state.workshop_session, name, team=team)  # type: ignore[attr-defined]
    client.cookies.delete(SESSION_COOKIE_NAME)
    assert client.post(SEAT_ENTER_URL, json={"code": seat.code}).status_code == 200
    return seat.seat_id


class _Facilitator(int):
    """The facilitator's account id, which :func:`authenticate` tells apart from a seat id."""


def _facilitator(client: TestClient) -> _Facilitator:
    """Switch ``client`` to the facilitator, "prof", creating their account the first time."""
    existing = web.lobby_service().get_account_by_username("prof")
    account_id = make_account("prof") if existing is None else existing.account_id
    grant_facilitator(account_id, SLUG)
    facilitator = _Facilitator(account_id)
    authenticate(client, facilitator)
    return facilitator


def authenticate(client: TestClient, who: int) -> None:
    """Switch ``client`` to ``who``: the facilitator, by their lobby session, or else the seat with that id, by its
    cookie alone.
    """
    if isinstance(who, _Facilitator):
        _session_helpers.authenticate(client, who)
        return
    session: WorkshopSession = client.app.state.workshop_session  # type: ignore[attr-defined]
    seat = session.seat(who)
    assert seat is not None
    client.cookies.delete(SESSION_COOKIE_NAME)
    client.cookies.set(SEAT_COOKIE_NAME, seat.token)


def _stranger(client: TestClient) -> None:
    """Switch ``client`` to someone with an ordinary lobby account and no seat."""
    client.cookies.delete(SEAT_COOKIE_NAME)
    _session_helpers.authenticate(client, make_account("stranger"))


def _advance(client: TestClient) -> Response:
    """Move on to the next checkpoint as the facilitator does: advance once to close a window that is still
    open, wait for a Trading period to be settled, and advance again.

    The app settles the period in the background while the client is entered. Otherwise the test settles
    it here, the same way.
    """
    session: WorkshopSession = client.app.state.workshop_session  # type: ignore[attr-defined]
    if session.phase_timer is not None and session.phase_timer.is_active(session.clock()):
        client.post(ADVANCE_URL)
    period = session.checkpoint
    if isinstance(period, TradingPeriod):
        SessionHarness.settle_now(session)
        deadline = time.monotonic() + 5
        while session.settled_period != period and time.monotonic() < deadline:
            time.sleep(0.01)
    return client.post(ADVANCE_URL)


def _checkpoint(kind: str, round_number: int | None = None, season: str | None = None) -> dict:
    checkpoint: dict = {"kind": kind}
    if round_number is not None:
        checkpoint["round"] = round_number
    if season is not None:
        checkpoint["season"] = season
    return checkpoint


# --- the route surface -----------------------------------------------------------------------


def test_serves_none_of_the_persistent_world(session_path: Path) -> None:
    app = create_workshop_app(load_instance_config(), session_path=session_path)
    paths = {getattr(route, "path", None) for route in app.routes}

    assert "/api/v1/auth/me" not in paths
    assert not any(path and path.startswith("/api/v1/facilities") for path in paths)


def test_health_check_is_ok(session_path: Path) -> None:
    response = _client(session_path).get("/healthz")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


# --- entering the Run -----------------------------------------------------------------------


def test_entering_without_a_seat_or_a_session_is_401(session_path: Path) -> None:
    assert _client(session_path).post(ENTER_URL).status_code == 401


def test_a_lobby_session_without_a_facilitator_grant_does_not_enter(session_path: Path) -> None:
    client = _client(session_path)
    _stranger(client)

    assert client.post(ENTER_URL).status_code == 401


def test_a_player_entering_is_placed_into_the_shared_network(session_path: Path) -> None:
    client = _client(session_path)
    seat_id = _player(client, "alice")
    code = client.app.state.workshop_session.seat(seat_id).code  # type: ignore[attr-defined]

    response = client.post(ENTER_URL)

    assert response.status_code == 200
    assert response.json() == {
        "role": "player",
        "player": {"seat_id": seat_id, "name": "alice", "team": None, "money": 50_000_000.0, "code": code},
    }
    assert [player["name"] for player in client.get(SESSION_URL).json()["players"]] == ["alice"]


def test_entering_twice_keeps_one_place_in_the_network(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    client.post(ENTER_URL)
    client.post(ENTER_URL)

    assert len(client.get(SESSION_URL).json()["players"]) == 1


def test_a_facilitator_entering_is_not_placed_into_the_network(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    response = client.post(ENTER_URL)

    assert response.status_code == 200
    assert response.json() == {"role": "facilitator", "player": None}
    assert client.get(SESSION_URL).json()["players"] == []


# --- seats (ADR-0012) -----------------------------------------------------------------------


def test_the_facilitator_creates_seats_and_reads_their_codes(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    created = client.post(SEATS_URL, json={"name": "Alpine Power"})
    listed = client.get(SEATS_URL)

    assert created.status_code == 200
    seat = created.json()
    assert (seat["seat_id"], seat["name"], seat["team"], seat["entered"]) == (1, "Alpine Power", None, False)
    assert listed.json() == [seat]
    # A code enters its seat, so it must not linger in a cache.
    assert listed.headers["cache-control"] == "no-store"


def test_a_seat_name_taken_ignoring_case_is_refused(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    client.post(SEATS_URL, json={"name": "Alpine Power"})

    response = client.post(SEATS_URL, json={"name": "ALPINE power"})

    assert response.status_code == 409
    assert response.json()["game_exception_type"] == "WORKSHOP_SEAT_NAME_TAKEN"


def test_a_player_cannot_create_or_list_seats(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    assert client.post(SEATS_URL, json={"name": "Lakeside"}).status_code == 403
    assert client.get(SEATS_URL).status_code == 403


def test_a_seat_entered_with_its_code_gets_back_in_from_another_browser(session_path: Path) -> None:
    first = _client(session_path)
    _facilitator(first)
    code = first.post(SEATS_URL, json={"name": "Alpine Power"}).json()["code"]
    first.cookies.clear()
    first.post(SEAT_ENTER_URL, json={"code": code})
    seat_id = first.post(ENTER_URL).json()["player"]["seat_id"]
    second = TestClient(first.app)

    response = second.post(SEAT_ENTER_URL, json={"code": code.replace("-", "").lower()})

    assert response.status_code == 200
    assert response.json() == {"name": "Alpine Power"}
    # Both browsers are in the one seat at once.
    assert second.post(ENTER_URL).json()["player"]["seat_id"] == seat_id
    assert first.post(ENTER_URL).json()["player"]["seat_id"] == seat_id
    assert len(second.get(SESSION_URL).json()["players"]) == 1


def test_the_seat_cookie_is_host_only_and_http_only(session_path: Path) -> None:
    client = _client(session_path)
    seat = client.app.state.workshop_session.create_seat("Alpine Power")  # type: ignore[attr-defined]

    response = client.post(SEAT_ENTER_URL, json={"code": seat.code})

    cookie = response.headers["set-cookie"].lower()
    assert cookie.startswith("energetica_seat=")
    assert "httponly" in cookie
    # No Domain attribute, so the browser sends it back only to this Run's own hostname.
    assert "domain=" not in cookie


def test_a_code_no_seat_has_is_refused(session_path: Path) -> None:
    client = _client(session_path)

    response = client.post(SEAT_ENTER_URL, json={"code": "AAAA-AAAA"})

    assert response.status_code == 404
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_SUCH_SEAT"
    assert "set-cookie" not in response.headers


def test_a_seat_cookie_no_seat_holds_is_401(session_path: Path) -> None:
    client = _client(session_path)
    client.cookies.set("energetica_seat", "made-up")

    assert client.post(ENTER_URL).status_code == 401


def test_the_facilitators_session_wins_over_a_seat_cookie(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")
    _facilitator(client)

    assert client.post(ENTER_URL).json() == {"role": "facilitator", "player": None}


def test_a_seat_enters_while_the_lobby_service_is_down(session_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(session_path)
    stranger = make_account("stranger")
    seat_id = _player(client, "alice")
    # The browser also holds a lobby session, as anyone with an account does on the Run's domain.
    _session_helpers.authenticate(client, stranger)

    def down(*_: object, **__: object) -> None:
        raise LobbyServiceUnavailable("timed out")

    monkeypatch.setattr(web.lobby_service(), "resolve_session", down)

    assert client.post(ENTER_URL).json()["player"]["seat_id"] == seat_id


def test_without_a_seat_a_lobby_outage_is_a_503(session_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(session_path)
    _facilitator(client)

    def down(*_: object, **__: object) -> None:
        raise LobbyServiceUnavailable("timed out")

    monkeypatch.setattr(web.lobby_service(), "resolve_session", down)

    assert client.post(ENTER_URL).status_code == 503


def test_a_private_run_lets_a_seat_in_without_any_membership(session_path: Path) -> None:
    # A Workshop Run with no access block, as here, is private.
    client = _client(session_path)
    _player(client, "alice")

    assert client.post(ENTER_URL).status_code == 200


def test_a_restart_keeps_every_seat_its_code_and_its_player(session_path: Path) -> None:
    client = _client(session_path)
    seat_id = _player(client, "alice")
    client.post(ENTER_URL)
    seat_cookie = client.cookies.get("energetica_seat")
    assert seat_cookie is not None

    restarted = _client(session_path)
    restarted.cookies.set("energetica_seat", seat_cookie)

    assert restarted.post(ENTER_URL).json()["player"]["seat_id"] == seat_id
    assert [player["name"] for player in restarted.get(SESSION_URL).json()["players"]] == ["alice"]


def test_a_run_whose_session_was_saved_with_accounts_does_not_start(session_path: Path) -> None:
    _client(session_path)
    saved = json.loads(session_path.read_text(encoding="utf-8"))
    del saved["version"]
    session_path.write_text(json.dumps(saved), encoding="utf-8")

    with pytest.raises(session_module.SavedWithAccountsError, match="saved before seats"):
        _client(session_path)


TEAMS = [
    {"name": "Axpo", "members": ["laufenbourg", "regensdorf"]},
    {"name": "Romande Energie", "members": ["romanel", "veytaux"]},
]


def _with_teams(session_path: Path) -> None:
    """Rewrite the Run's config so it has :data:`TEAMS` (#1384)."""
    instance_json = session_path.parent.parent / "etc" / SLUG / "instance.json"
    instance_json.write_text(
        json.dumps({**WORKSHOP_JSON, "run": {"mode": "workshop", "teams": TEAMS}}), encoding="utf-8"
    )


def test_a_player_enters_on_their_seats_team_and_the_session_lists_the_teams(session_path: Path) -> None:
    _with_teams(session_path)
    client = _client(session_path)
    _player(client, "romanel")

    assert client.post(ENTER_URL).json()["player"]["team"] == "Romande Energie"
    session = client.get(SESSION_URL).json()
    assert [player["team"] for player in session["players"]] == ["Romande Energie"]
    # Each team lists the seats on it, not the config's usernames.
    assert session["teams"] == [{"name": "Axpo", "members": []}, {"name": "Romande Energie", "members": ["romanel"]}]


def test_a_seat_on_no_team_cannot_be_created_in_a_run_with_teams(session_path: Path) -> None:
    _with_teams(session_path)
    client = _client(session_path)
    _facilitator(client)

    response = client.post(SEATS_URL, json={"name": "alice"})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_NOT_ON_A_TEAM"
    assert client.post(SEATS_URL, json={"name": "alice", "team": "Axpo"}).json()["team"] == "Axpo"


def test_a_facilitator_on_no_team_enters_a_run_with_teams(session_path: Path) -> None:
    _with_teams(session_path)
    client = _client(session_path)
    _facilitator(client)

    assert client.post(ENTER_URL).json() == {"role": "facilitator", "player": None}


def test_a_run_without_teams_lists_none(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    assert client.get(SESSION_URL).json()["teams"] is None


# --- the credentials (#1385) ----------------------------------------------------------------


def _write_credentials(session_path: Path, expires_at: datetime) -> WorkshopCredentials:
    """Write the credentials file the setup script writes, beside the session."""
    credentials = WorkshopCredentials(
        expires_at=expires_at,
        accounts=[
            CredentialLine(team="Axpo", username="laufenbourg", password="k7mp3xq9rt"),
            CredentialLine(team="Romande Energie", username="romanel", password="b4nw8zd2hc"),
        ],
    )
    write_credentials(session_path.with_name("workshop_credentials.json"), credentials)
    return credentials


def test_the_facilitator_reads_the_credentials(session_path: Path) -> None:
    credentials = _write_credentials(session_path, datetime.now(timezone.utc) + timedelta(days=7))
    client = _client(session_path)
    _facilitator(client)

    response = client.get(CREDENTIALS_URL)

    assert response.status_code == 200
    assert WorkshopCredentials.model_validate(response.json()) == credentials
    # The passwords must not linger in a cache.
    assert response.headers["cache-control"] == "no-store"


def test_a_player_cannot_read_the_credentials(session_path: Path) -> None:
    _write_credentials(session_path, datetime.now(timezone.utc) + timedelta(days=7))
    client = _client(session_path)
    _player(client, "alice")

    assert client.get(CREDENTIALS_URL).status_code == 403


def test_a_run_without_a_credentials_file_has_none(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    response = client.get(CREDENTIALS_URL)

    assert response.status_code == 200
    assert response.json() is None


def test_expired_credentials_are_deleted_when_the_run_starts(session_path: Path) -> None:
    _write_credentials(session_path, datetime.now(timezone.utc) - timedelta(minutes=1))

    _client(session_path)

    assert not session_path.with_name("workshop_credentials.json").exists()


def test_a_run_with_an_unreadable_credentials_file_still_starts(session_path: Path) -> None:
    path = session_path.with_name("workshop_credentials.json")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("not json", encoding="utf-8")

    client = _client(session_path)
    _player(client, "alice")

    assert client.get(SESSION_URL).status_code == 200


def test_credentials_that_expire_while_the_run_is_up_are_no_longer_served(
    session_path: Path, harness: SessionHarness
) -> None:
    _write_credentials(session_path, harness.clock.now + timedelta(days=7))
    config = load_instance_config()
    assert config is not None
    client = TestClient(create_workshop_app(config, session_path=session_path, clock=harness.clock))
    _facilitator(client)
    harness.clock.tick(days=7)

    assert client.get(CREDENTIALS_URL).json() is None
    assert not session_path.with_name("workshop_credentials.json").exists()


# --- the session ----------------------------------------------------------------------------


def test_a_new_session_has_not_started(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    body = client.get(SESSION_URL).json()

    assert body["checkpoint"] == _checkpoint("not_started")
    assert body["round_count"] == 3


def test_the_session_names_the_checkpoint_an_advance_moves_to(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    assert client.get(SESSION_URL).json()["next_checkpoint"] == _checkpoint("investment", 1)

    body = client.post(ADVANCE_URL).json()

    assert body["checkpoint"] == _checkpoint("investment", 1)
    assert body["next_checkpoint"] == _checkpoint("trading_period", 1, "spring")


def test_the_session_lists_every_blackout_with_when_it_happened(session_path: Path) -> None:
    # Alice owns nothing, so nothing meets her must-serve demand and the grid goes down in spring.
    client = _client(session_path)
    _player(client, "alice")
    client.post(ENTER_URL)
    _facilitator(client)
    assert client.get(SESSION_URL).json()["blackouts"] == []

    for _ in range(2):
        _advance(client)
    # Closes the price-setting window, then settles the period as the app does in the background.
    client.post(ADVANCE_URL)
    session: WorkshopSession = client.app.state.workshop_session  # type: ignore[attr-defined]
    assert SessionHarness.settle_now(session)

    body = client.get(SESSION_URL).json()
    assert body["checkpoint"] == _checkpoint("trading_period", 1, "spring")
    first = representative_week("spring")[0]
    assert body["blackouts"][0] == {"round": 1, "season": "spring", "day": first, "minute": 0}
    assert body["next_checkpoint"] == _checkpoint("trading_period", 1, "summer")


def test_reading_the_session_needs_entry(session_path: Path) -> None:
    client = _client(session_path)
    _stranger(client)

    assert client.get(SESSION_URL).status_code == 401


def test_a_player_cannot_advance_the_session(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    assert client.post(ADVANCE_URL).status_code == 403
    assert client.get(SESSION_URL).json()["checkpoint"] == _checkpoint("not_started")


def test_the_facilitator_advances_an_empty_round_to_recap_and_into_round_two(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    visited = [_advance(client).json()["checkpoint"] for _ in range(8)]

    assert visited == [
        _checkpoint("investment", 1),
        _checkpoint("trading_period", 1, "spring"),
        _checkpoint("trading_period", 1, "summer"),
        _checkpoint("trading_period", 1, "autumn"),
        _checkpoint("trading_period", 1, "winter"),
        _checkpoint("recap", 1),
        _checkpoint("investment", 2),
        _checkpoint("trading_period", 2, "spring"),
    ]


def test_advancing_a_finished_session_is_an_error(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    # Three Rounds of six checkpoints each, plus the step into the first Round and the step out of the last.
    for _ in range(3 * 6 + 1):
        assert _advance(client).status_code == 200
    finished = client.get(SESSION_URL).json()
    assert finished["checkpoint"] == _checkpoint("finished")
    assert finished["next_checkpoint"] is None

    response = client.post(ADVANCE_URL)

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_SESSION_FINISHED"


def test_the_session_survives_a_restart(session_path: Path) -> None:
    client = _client(session_path)
    account_id = _player(client, "alice")
    client.post(ENTER_URL)
    _facilitator(client)
    for _ in range(2):
        _advance(client)

    restarted = _client(session_path)
    authenticate(restarted, account_id)
    body = restarted.get(SESSION_URL).json()

    assert body["checkpoint"] == _checkpoint("trading_period", 1, "spring")
    assert [player["name"] for player in body["players"]] == ["alice"]


# --- phase timers (#996) --------------------------------------------------------------------


def test_no_phase_is_timed_before_the_session_starts(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    assert client.get(SESSION_URL).json()["phase_timer"] is None


def test_the_investment_phase_counts_down_from_eight_minutes(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    timer = client.post(ADVANCE_URL).json()["phase_timer"]

    assert 470 < timer["remaining_seconds"] <= 480


def test_the_facilitator_extends_the_running_phase(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    client.post(ADVANCE_URL)

    response = client.post(EXTEND_URL, json={"minutes": 2})

    assert response.status_code == 200
    assert 590 < response.json()["phase_timer"]["remaining_seconds"] <= 600


def test_a_player_cannot_extend_the_phase(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    client.post(ADVANCE_URL)
    _player(client, "alice")

    assert client.post(EXTEND_URL, json={"minutes": 2}).status_code == 403
    assert client.get(SESSION_URL).json()["phase_timer"]["remaining_seconds"] <= 480


def test_extending_when_no_phase_is_running_is_an_error(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    response = client.post(EXTEND_URL, json={"minutes": 2})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_PHASE_RUNNING"


@pytest.mark.parametrize("minutes", [0, -1, 61])
def test_an_extension_must_be_between_one_minute_and_an_hour(session_path: Path, minutes: int) -> None:
    client = _client(session_path)
    _facilitator(client)
    client.post(ADVANCE_URL)

    assert client.post(EXTEND_URL, json={"minutes": minutes}).status_code == 422


# --- the facility catalog and fleet (#998) ---------------------------------------------------


def test_the_catalog_offers_every_base_tier_and_nothing_unlockable(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    response = client.get(FACILITIES_URL)

    assert response.status_code == 200
    assert [facility["id"] for facility in response.json()] == [
        "onshore_wind_turbine",
        "coal_burner",
        "gas_burner",
        "small_water_dam",
        "nuclear_reactor",
        "pv_solar",
        "lithium_ion_batteries",
    ]


def test_the_catalog_gives_fuel_use_in_kg_per_mwh_for_fuel_burning_facilities_only(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    fuel_use = {facility["id"]: facility["fuel_use"] for facility in client.get(FACILITIES_URL).json()}

    assert fuel_use["coal_burner"] == 400.0
    assert fuel_use["gas_burner"] == 225.0
    assert fuel_use["nuclear_reactor"] == 0.04
    assert fuel_use["onshore_wind_turbine"] is None
    assert fuel_use["lithium_ion_batteries"] is None


def test_the_catalog_gives_a_capacity_factor_for_renewable_facilities_only(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    factors = {facility["id"]: facility["capacity_factor"] for facility in client.get(FACILITIES_URL).json()}

    for renewable in ("onshore_wind_turbine", "small_water_dam", "pv_solar"):
        assert 0 < factors[renewable] < 1
    for other in ("coal_burner", "gas_burner", "nuclear_reactor", "lithium_ion_batteries"):
        assert factors[other] is None


def test_the_catalog_splits_the_om_into_a_fixed_cost_per_season_and_a_variable_cost_per_mwh(
    session_path: Path,
) -> None:
    client = _client(session_path)
    _player(client, "alice")

    coal = next(facility for facility in client.get(FACILITIES_URL).json() if facility["id"] == "coal_burner")

    assert coal["om_fixed_per_season"] == pytest.approx(250_000)
    assert coal["om_variable_per_mwh"] == pytest.approx(13.08, abs=0.01)
    assert coal["full_output_per_season"] == pytest.approx(76_440e6)


def test_the_catalog_prices_a_long_lived_facility_for_the_sessions_length_without_a_price_shock(
    session_path: Path,
) -> None:
    client = _client(session_path)
    _player(client, "alice")

    nuclear = next(facility for facility in client.get(FACILITIES_URL).json() if facility["id"] == "nuclear_reactor")

    # A short session's lower price is not a price shock, so the price before shocks is the same.
    assert nuclear["price"] == session_price(FacilityId.NUCLEAR_REACTOR, 3)
    assert nuclear["base_price"] == nuclear["price"]


def test_a_new_players_fleet_is_empty(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")
    client.post(ENTER_URL)

    response = client.get(FLEET_URL)

    assert response.status_code == 200
    assert response.json() == []


def test_the_fleet_shows_how_long_each_owned_facility_has_left(session_path: Path) -> None:
    app = create_workshop_app(load_instance_config(), session_path=session_path)
    client = TestClient(app)
    account_id = _player(client, "alice")
    client.post(ENTER_URL)
    # Handed to the player directly, so the test is about the fleet alone and not about buying.
    SessionHarness.set_owned_facilities(
        app.state.workshop_session,
        account_id,
        [
            OwnedFacility(facility=FacilityId.ONSHORE_WIND_TURBINE, built_round=1),
            OwnedFacility(facility=FacilityId.NUCLEAR_REACTOR, built_round=1),
        ],
    )

    assert client.get(FLEET_URL).json() == [
        {"facility": "onshore_wind_turbine", "built_round": 1, "rounds_left": 2, "under_construction": False},
        {"facility": "nuclear_reactor", "built_round": 1, "rounds_left": 6, "under_construction": True},
    ]


def test_a_facilitator_owns_no_fleet(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    assert client.get(FLEET_URL).json() == []


@pytest.mark.parametrize("url", [FACILITIES_URL, FLEET_URL])
def test_the_catalog_and_fleet_need_entry(session_path: Path, url: str) -> None:
    client = _client(session_path)
    _stranger(client)

    assert client.get(url).status_code == 401


# --- the investment selection (#999) --------------------------------------------------------


def _investing(
    session_path: Path, harness: SessionHarness, *usernames: str, levers: LeverChanges | None = None
) -> tuple[FastAPI, TestClient, int, list[int]]:
    """An app in Round 1's Investment phase, with each of ``usernames`` entered and holding 50,000,000. Round 1 runs
    with ``levers``, by default those of the default plan.

    Returns the app, a client left signed in as the facilitator, and the facilitator's and players'
    account ids.
    """
    app = create_workshop_app(load_instance_config(), session_path=session_path, clock=harness.clock)
    client = TestClient(app)
    account_ids = []
    for username in usernames:
        account_ids.append(_player(client, username))
        client.post(ENTER_URL)
        harness.set_cash(app.state.workshop_session, account_ids[-1], 50_000_000.0)
    facilitator = _facilitator(client)
    if levers is not None:
        # Set as a default plan would: the facilitator cannot propose a vote for Round 1.
        session: WorkshopSession = app.state.workshop_session
        harness.set_plans(session, with_levers(session.plans, 1, levers))
    client.post(ADVANCE_URL)
    return app, client, facilitator, account_ids


def test_a_player_selects_facilities_to_buy_when_the_investment_phase_closes(
    session_path: Path, harness: SessionHarness
) -> None:
    _, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)

    client.post(SELECTION_URL, json={"facility": "gas_burner"})
    response = client.post(SELECTION_URL, json={"facility": "coal_burner"})

    assert response.status_code == 200
    assert response.json() == {
        "facilities": ["gas_burner", "coal_burner"],
        "total_cost": 18_000_000.0,
        "money": 50_000_000.0,
        "stored_energy_at_risk": {},
    }
    assert client.get(SELECTION_URL).json() == response.json()
    assert client.get(FLEET_URL).json() == []


def test_a_player_removes_a_facility_from_their_selection(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    client.post(SELECTION_URL, json={"facility": "gas_burner"})

    response = client.delete(f"{SELECTION_URL}/gas_burner")

    assert response.status_code == 200
    assert response.json()["facilities"] == []


def _investing_after(
    session_path: Path, harness: SessionHarness, trading_format: TradingFormat
) -> tuple[FastAPI, TestClient, int]:
    """An app in Round 2's Investment phase after a Round 1 played in ``trading_format``, with Alice entered,
    signed in, and holding 100,000,000 and 450,000,000 Wh of battery energy her facilities cannot hold.

    Returns the app, the client, and Alice's account id.
    """
    app, client, _, [alice] = _investing(
        session_path, harness, "alice", levers=LeverChanges(trading_format=trading_format)
    )
    # Set directly: playing a full-season Round through is slow.
    session: WorkshopSession = app.state.workshop_session
    harness.set_checkpoint(session, Investment(round=2))
    harness.set_stored_energy(session, alice, {FacilityId.LITHIUM_ION_BATTERIES: 450_000_000.0})
    harness.set_cash(session, alice, 100_000_000.0)
    authenticate(client, alice)
    return app, client, alice


def test_the_selection_says_how_much_stored_energy_it_does_not_yet_hold(
    session_path: Path, harness: SessionHarness
) -> None:
    _, client, _ = _investing_after(session_path, harness, "full_season")

    assert client.get(SELECTION_URL).json()["stored_energy_at_risk"] == {"lithium_ion_batteries": 450_000_000.0}
    response = client.post(SELECTION_URL, json={"facility": "lithium_ion_batteries"})
    assert response.json()["stored_energy_at_risk"] == {"lithium_ion_batteries": 150_000_000.0}
    response = client.post(SELECTION_URL, json={"facility": "lithium_ion_batteries"})
    assert response.json()["stored_energy_at_risk"] == {}


def test_the_selection_puts_no_stored_energy_at_risk_after_a_representative_week(
    session_path: Path, harness: SessionHarness
) -> None:
    _, client, _ = _investing_after(session_path, harness, "representative_week")

    assert client.get(SELECTION_URL).json()["stored_energy_at_risk"] == {}


def test_the_selection_puts_no_stored_energy_at_risk_in_round_1(session_path: Path, harness: SessionHarness) -> None:
    app, client, _, [alice] = _investing(
        session_path, harness, "alice", levers=LeverChanges(trading_format="full_season")
    )
    authenticate(client, alice)
    stored = {FacilityId.LITHIUM_ION_BATTERIES: 500_000_000.0}
    harness.set_stored_energy(app.state.workshop_session, alice, stored)

    assert client.get(SELECTION_URL).json()["stored_energy_at_risk"] == {}


@pytest.mark.parametrize(
    ("request_selection", "error"),
    [
        (lambda client: client.post(SELECTION_URL, json={"facility": "nuclear_reactor"}), "WORKSHOP_NOT_ENOUGH_MONEY"),
        (lambda client: client.post(SELECTION_URL, json={"facility": "csp_solar"}), "WORKSHOP_FACILITY_NOT_OFFERED"),
        (lambda client: client.delete(f"{SELECTION_URL}/coal_burner"), "WORKSHOP_NOT_SELECTED"),
    ],
    ids=["too expensive", "not offered", "not selected"],
)
def test_a_selection_change_the_rules_forbid_is_an_error(
    session_path: Path, harness: SessionHarness, request_selection: Callable[[TestClient], Response], error: str
) -> None:
    app, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    harness.set_cash(app.state.workshop_session, alice, 100_000_000.0)
    client.post(SELECTION_URL, json={"facility": "nuclear_reactor"})
    harness.set_cash(app.state.workshop_session, alice, 90_000_000.0)

    response = request_selection(client)

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == error


def test_selecting_once_the_investment_timer_runs_out_is_an_error(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    harness.clock.tick(minutes=8)

    response = client.post(SELECTION_URL, json={"facility": "gas_burner"})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_INVESTMENT_CLOSED"


def test_a_facilitator_has_no_selection(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, _ = _investing(session_path, harness)

    assert client.get(SELECTION_URL).status_code == 403
    assert client.post(SELECTION_URL, json={"facility": "gas_burner"}).status_code == 403


# --- the loan (#1225) ----------------------------------------------------------------------------

LOAN_URL = "/api/v1/workshop/loan"


def test_a_player_takes_the_loan_and_cancels_it(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    assert client.get(LOAN_URL).json() == {
        "amount": 50_000_000.0,
        "payment": 35_000_000.0,
        "payment_count": 2,
        "available": True,
        "taken_round": None,
        "cancellable": False,
        "payments": [],
    }

    taken = client.post(LOAN_URL)

    assert taken.status_code == 200
    assert taken.json()["available"] is False
    assert taken.json()["taken_round"] == 1
    assert taken.json()["cancellable"] is True
    assert taken.json()["payments"] == [
        {"round": 2, "amount": 35_000_000.0, "paid": False},
        {"round": 3, "amount": 35_000_000.0, "paid": False},
    ]
    assert client.get(SELECTION_URL).json()["money"] == 100_000_000.0

    cancelled = client.delete(LOAN_URL)

    assert cancelled.status_code == 200
    assert cancelled.json()["taken_round"] is None
    assert client.get(SELECTION_URL).json()["money"] == 50_000_000.0


@pytest.mark.parametrize(
    ("request_loan", "error"),
    [
        (lambda client: client.post(LOAN_URL), "WORKSHOP_LOAN_TAKEN"),
        (lambda client: client.delete(LOAN_URL), "WORKSHOP_LOAN_NEEDED"),
    ],
    ids=["taken twice", "cancel needed"],
)
def test_a_loan_change_the_rules_forbid_is_an_error(
    session_path: Path, harness: SessionHarness, request_loan: Callable[[TestClient], Response], error: str
) -> None:
    _, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    client.post(LOAN_URL)
    client.post(SELECTION_URL, json={"facility": "nuclear_reactor"})

    response = request_loan(client)

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == error


def test_cancelling_without_a_loan_is_an_error(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)

    response = client.delete(LOAN_URL)

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_LOAN"


def test_a_facilitator_has_no_loan(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, _ = _investing(session_path, harness)

    assert client.get(LOAN_URL).status_code == 403
    assert client.post(LOAN_URL).status_code == 403


def test_players_buy_their_own_selections_when_the_facilitator_advances(
    session_path: Path, harness: SessionHarness
) -> None:
    _, client, facilitator, [alice, bob] = _investing(session_path, harness, "alice", "bob")
    authenticate(client, alice)
    client.post(SELECTION_URL, json={"facility": "gas_burner"})
    authenticate(client, bob)
    client.post(SELECTION_URL, json={"facility": "small_water_dam"})
    harness.clock.tick(minutes=8)

    authenticate(client, facilitator)
    client.post(ADVANCE_URL)

    authenticate(client, alice)
    assert [owned["facility"] for owned in client.get(FLEET_URL).json()] == ["gas_burner"]
    assert client.get(SELECTION_URL).json() == {
        "facilities": [],
        "total_cost": 0.0,
        "money": 42_000_000.0,
        "stored_energy_at_risk": {},
    }
    authenticate(client, bob)
    assert [owned["facility"] for owned in client.get(FLEET_URL).json()] == ["small_water_dam"]
    assert client.get(SELECTION_URL).json()["money"] == 28_000_000.0  # a small dam costs 22M in a 3-Round session


def test_selections_are_bought_as_soon_as_the_investment_timer_runs_out(
    session_path: Path, harness: SessionHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workshop_app, "PHASE_CHECK_INTERVAL_SECONDS", 0.01)
    app, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    client.post(SELECTION_URL, json={"facility": "gas_burner"})

    # Entering the client runs the app's startup, which starts the purchase task.
    with client:
        harness.clock.tick(minutes=8)
        _wait_for_fleet(client, size=1)

        assert [owned["facility"] for owned in client.get(FLEET_URL).json()] == ["gas_burner"]
        assert client.get(SESSION_URL).json()["checkpoint"] == _checkpoint("investment", 1)


def test_a_failed_notification_does_not_stop_later_purchases(
    session_path: Path, harness: SessionHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workshop_app, "PHASE_CHECK_INTERVAL_SECONDS", 0.01)

    async def failing_invalidate(app: FastAPI) -> None:
        raise ConnectionError("the Socket.IO server is down")

    monkeypatch.setattr(workshop_app, "invalidate_session", failing_invalidate)
    _, client, facilitator, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    client.post(SELECTION_URL, json={"facility": "gas_burner"})

    with client:
        harness.clock.tick(minutes=8)
        _wait_for_fleet(client, size=1)
        # On to Round 2's Investment phase: four Trading periods, the Recap, then Investment.
        authenticate(client, facilitator)
        for _ in range(6):
            _advance(client)
        authenticate(client, alice)
        client.post(SELECTION_URL, json={"facility": "small_water_dam"})
        harness.clock.tick(minutes=8)
        _wait_for_fleet(client, size=2)

        assert [owned["facility"] for owned in client.get(FLEET_URL).json()] == ["gas_burner", "small_water_dam"]


def test_a_trading_period_settles_as_soon_as_its_price_setting_window_runs_out(
    session_path: Path, harness: SessionHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workshop_app, "PHASE_CHECK_INTERVAL_SECONDS", 0.01)
    app, client, facilitator, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    client.post(SELECTION_URL, json={"facility": "gas_burner"})
    authenticate(client, facilitator)
    _advance(client)
    authenticate(client, alice)

    with client:
        harness.clock.tick(minutes=5)
        deadline = time.monotonic() + 5
        while not app.state.workshop_session.player(alice).trading_results and time.monotonic() < deadline:
            time.sleep(0.01)

        [result] = app.state.workshop_session.player(alice).trading_results
        assert (result.round, result.season) == (1, "spring")
        assert client.get(SELECTION_URL).json()["money"] == pytest.approx(42_000_000.0 + result.operating_profit)
        assert client.get(SESSION_URL).json()["checkpoint"] == _checkpoint("trading_period", 1, "spring")


def _wait_for_fleet(client: TestClient, *, size: int) -> None:
    """Wait up to five seconds for the signed-in player's fleet to reach ``size`` facilities."""
    deadline = time.monotonic() + 5
    while len(client.get(FLEET_URL).json()) < size and time.monotonic() < deadline:
        time.sleep(0.01)


# --- price setting (#1002) ------------------------------------------------------------------


def _trading(session_path: Path, harness: SessionHarness) -> tuple[TestClient, int, int]:
    """An app in Round 1's spring Trading period, its price-setting window open. Alice owns a gas burner.

    Returns a client left signed in as Alice, and the facilitator's and Alice's account ids.
    """
    app, client, facilitator, [alice] = _investing(session_path, harness, "alice")
    harness.set_owned_facilities(
        app.state.workshop_session, alice, [OwnedFacility(facility=FacilityId.GAS_BURNER, built_round=1)]
    )
    _advance(client)
    authenticate(client, alice)
    return client, facilitator, alice


def test_a_player_reads_their_prices_and_the_price_range(session_path: Path, harness: SessionHarness) -> None:
    client, _, _ = _trading(session_path, harness)

    response = client.get(PRICES_URL)

    assert response.status_code == 200
    body = response.json()
    assert body["price_range"] == {"floor": -25.0, "ceiling": 1000.0}
    assert body["sell"]["gas_burner"] == 90.0
    assert body["buy"] == {
        "lithium_ion_batteries": 60.0,
        "solid_state_batteries": 60.0,
        "hydrogen_storage": 35.0,
        "pumped_hydro": 30.0,
    }


def test_a_player_sets_a_price_while_the_window_is_open(session_path: Path, harness: SessionHarness) -> None:
    client, _, _ = _trading(session_path, harness)

    client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": 80.0})
    response = client.put(f"{PRICES_URL}/lithium_ion_batteries/buy", json={"price": -25.0})

    assert response.status_code == 200
    assert response.json()["sell"]["gas_burner"] == 80.0
    assert response.json()["buy"]["lithium_ion_batteries"] == -25.0
    assert client.get(PRICES_URL).json() == response.json()


@pytest.mark.parametrize(
    ("url", "price", "error"),
    [
        (f"{PRICES_URL}/gas_burner/sell", -25.01, "WORKSHOP_PRICE_BELOW_FLOOR"),
        (f"{PRICES_URL}/gas_burner/sell", 1000.01, "WORKSHOP_PRICE_ABOVE_CEILING"),
        (f"{PRICES_URL}/gas_burner/buy", 10.0, "WORKSHOP_NOT_STORAGE"),
    ],
    ids=["below the floor", "above the ceiling", "buy price for a facility that is not storage"],
)
def test_a_price_the_rules_forbid_is_an_error(
    session_path: Path, harness: SessionHarness, url: str, price: float, error: str
) -> None:
    client, _, _ = _trading(session_path, harness)

    response = client.put(url, json={"price": price})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == error


def test_a_price_must_be_given(session_path: Path, harness: SessionHarness) -> None:
    client, _, _ = _trading(session_path, harness)

    assert client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": None}).status_code == 422
    assert client.put(f"{PRICES_URL}/gas_burner/sell", json={}).status_code == 422


def test_setting_a_price_once_the_window_runs_out_is_an_error(session_path: Path, harness: SessionHarness) -> None:
    client, _, _ = _trading(session_path, harness)
    harness.clock.tick(minutes=5)

    response = client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": 80.0})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_PRICE_SETTING_CLOSED"


def test_a_settled_periods_room_prices_are_the_ones_it_ran_at(session_path: Path, harness: SessionHarness) -> None:
    client, facilitator, alice = _trading(session_path, harness)
    client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": 80.0})

    authenticate(client, facilitator)
    _advance(client)
    authenticate(client, alice)
    client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": 50.0})

    spring = client.get(MARKET_PRICES_URL.format(round=1, season="spring")).json()
    assert not spring["live"]
    assert spring["players"][0]["sell"] == {"gas_burner": {"price": 80.0, "previous": None, "default": 90.0}}


def test_everyone_in_the_run_reads_the_rooms_prices(session_path: Path, harness: SessionHarness) -> None:
    client, facilitator, _ = _trading(session_path, harness)
    client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": 80.0})
    alice_sees = client.get(MARKET_PRICES_URL.format(round=1, season="spring")).json()

    authenticate(client, facilitator)

    assert client.get(MARKET_PRICES_URL.format(round=1, season="spring")).json() == alice_sees
    assert alice_sees["live"]
    [alice] = alice_sees["players"]
    assert (alice["name"], alice["sell"]) == (
        "alice",
        {"gas_burner": {"price": 80.0, "previous": None, "default": 90.0}},
    )


def test_a_period_that_has_not_started_has_no_room_prices(session_path: Path, harness: SessionHarness) -> None:
    client, _, _ = _trading(session_path, harness)

    response = client.get(MARKET_PRICES_URL.format(round=1, season="summer"))

    assert response.status_code == 404
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_MARKET_PRICES"


def test_a_facilitator_has_no_prices(session_path: Path, harness: SessionHarness) -> None:
    client, facilitator, _ = _trading(session_path, harness)
    authenticate(client, facilitator)

    assert client.get(PRICES_URL).status_code == 403
    assert client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": 80.0}).status_code == 403


# --- fuel (#1009) ---------------------------------------------------------------------------


def _fuel_trading(session_path: Path, harness: SessionHarness, *, manual: bool = True) -> tuple[TestClient, int, int]:
    """An app in Round 1's spring price-setting window, with Alice owning six gas burners, enough to meet demand.
    Fuel procurement is manual unless ``manual`` is false.

    Returns a client left signed in as Alice, and the facilitator's and Alice's account ids.
    """
    levers = LeverChanges(fuel_procurement="manual" if manual else "automatic")
    app, client, facilitator, [alice] = _investing(session_path, harness, "alice", levers=levers)
    session: WorkshopSession = app.state.workshop_session
    harness.set_owned_facilities(session, alice, [OwnedFacility(facility=FacilityId.GAS_BURNER, built_round=1)] * 6)
    _advance(client)
    authenticate(client, alice)
    return client, facilitator, alice


def test_a_player_reads_the_fuel_they_buy_this_season(session_path: Path, harness: SessionHarness) -> None:
    client, _, alice = _fuel_trading(session_path, harness)
    session: WorkshopSession = client.app.state.workshop_session  # type: ignore[attr-defined]
    need = season_need(Fuel.GAS, harness.player(session, alice).owned_facilities, current_round=1)

    response = client.get(FUEL_URL)

    assert response.status_code == 200
    body = response.json()
    assert [line["fuel"] for line in body["fuels"]] == ["coal", "gas", "uranium"]
    assert body == {
        "procurement": "manual",
        "fuels": [
            _unburned_fuel_line(session, Fuel.COAL, "Coal"),
            {
                "fuel": "gas",
                "name": "Gas",
                "burned": True,
                "price": session.fuel_prices[Fuel.GAS].price,
                "change": None,
                "shocked": False,
                "stock": 0.0,
                "season_need": pytest.approx(need),
                "need_by_facility": [
                    {"facility": "gas_burner", "name": "Gas burner", "count": 6, "need": pytest.approx(need)}
                ],
                "stockpile_limit": pytest.approx(3 * need),
                "order": math.ceil(need / 1_000) * 1_000.0,
                "ran_out": False,
            },
            _unburned_fuel_line(session, Fuel.URANIUM, "Uranium"),
        ],
    }


def _gas_line(body: dict) -> dict:
    """The gas line of a fuel response, the fuel Alice's gas burners burn."""
    return next(line for line in body["fuels"] if line["fuel"] == "gas")


def _unburned_fuel_line(session: WorkshopSession, fuel: Fuel, name: str) -> dict:
    """The line of a fuel the player does not burn: its price, but nothing to order (#1290)."""
    price = session.fuel_prices[fuel]
    return {
        "fuel": fuel.value,
        "name": name,
        "burned": False,
        "price": price.price,
        "change": price.change,
        "shocked": price.shocked,
        "stock": 0.0,
        "season_need": 0.0,
        "need_by_facility": [],
        "stockpile_limit": 0.0,
        "order": None,
        "ran_out": False,
    }


def test_under_automatic_procurement_a_player_sees_prices_but_orders_nothing(
    session_path: Path, harness: SessionHarness
) -> None:
    client, _, _ = _fuel_trading(session_path, harness, manual=False)

    body = client.get(FUEL_URL).json()

    assert body["procurement"] == "automatic"
    assert [(line["fuel"], line["order"]) for line in body["fuels"]] == [
        ("coal", None),
        ("gas", None),
        ("uranium", None),
    ]


def test_a_player_sets_their_order_and_it_is_capped_by_the_stockpile_limit(
    session_path: Path, harness: SessionHarness
) -> None:
    client, _, _ = _fuel_trading(session_path, harness)

    response = client.put(f"{FUEL_URL}/gas", json={"quantity": 1_000.0})
    capped = client.put(f"{FUEL_URL}/gas", json={"quantity": 1e15})

    assert response.status_code == 200
    assert _gas_line(response.json())["order"] == 1_000.0
    line = _gas_line(capped.json())
    assert line["order"] == pytest.approx(line["stockpile_limit"])
    assert client.get(FUEL_URL).json() == capped.json()


@pytest.mark.parametrize(
    ("manual", "fuel", "error"),
    [(False, "gas", "WORKSHOP_FUEL_NOT_MANUAL"), (True, "coal", "WORKSHOP_FUEL_NOT_BURNED")],
    ids=["automatic procurement", "a fuel the player does not burn"],
)
def test_an_order_the_rules_forbid_is_an_error(
    session_path: Path, harness: SessionHarness, manual: bool, fuel: str, error: str
) -> None:
    client, _, _ = _fuel_trading(session_path, harness, manual=manual)

    response = client.put(f"{FUEL_URL}/{fuel}", json={"quantity": 100.0})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == error


def test_ordering_once_the_window_runs_out_is_an_error(session_path: Path, harness: SessionHarness) -> None:
    client, _, _ = _fuel_trading(session_path, harness)
    harness.clock.tick(minutes=5)

    response = client.put(f"{FUEL_URL}/gas", json={"quantity": 100.0})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_PRICE_SETTING_CLOSED"


@pytest.mark.parametrize("body", [{"quantity": -1.0}, {"quantity": None}, {}], ids=["negative", "null", "missing"])
def test_an_order_must_be_a_quantity(session_path: Path, harness: SessionHarness, body: dict) -> None:
    client, _, _ = _fuel_trading(session_path, harness)

    assert client.put(f"{FUEL_URL}/gas", json=body).status_code == 422
    assert client.put(f"{FUEL_URL}/wood", json={"quantity": 1.0}).status_code == 422


def test_before_the_first_season_every_fuel_is_at_its_catalog_price(
    session_path: Path, harness: SessionHarness
) -> None:
    # As on the control room, so a player has a fuel price to plan with in Round 1's Investment phase.
    _, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)

    body = client.get(FUEL_URL).json()

    assert [(line["fuel"], line["price"], line["change"]) for line in body["fuels"]] == [
        (fuel.value, CATALOG_FUEL_PRICES[fuel], None) for fuel in Fuel
    ]


def test_the_facilitator_has_no_fuel(session_path: Path, harness: SessionHarness) -> None:
    client, facilitator, _ = _fuel_trading(session_path, harness)
    authenticate(client, facilitator)

    assert client.get(FUEL_URL).status_code == 403


def test_the_fuel_paid_for_shows_on_the_balance_sheet(session_path: Path, harness: SessionHarness) -> None:
    client, facilitator, alice = _fuel_trading(session_path, harness)
    # As much as the stockpile limit allows, more than the season burns, so some is left over.
    line = _gas_line(client.put(f"{FUEL_URL}/gas", json={"quantity": 1e15}).json())
    quantity, price = line["order"], line["price"]

    authenticate(client, facilitator)
    _advance(client)
    authenticate(client, alice)

    spring = client.get(BALANCE_SHEET_URL.format(round=1)).json()["seasons"][0]["sheet"]
    assert spring["fuel"] == [
        {
            "fuel": "gas",
            "name": "Gas",
            "quantity": quantity,
            "price": pytest.approx(price),
            "cost": pytest.approx(quantity * price),
        }
    ]
    assert spring["fuel_total"] == pytest.approx(quantity * price)
    assert _gas_line(client.get(FUEL_URL).json())["stock"] > 0


def test_a_player_reads_that_their_fuel_ran_out_last_season(session_path: Path, harness: SessionHarness) -> None:
    client, facilitator, alice = _fuel_trading(session_path, harness)
    client.put(f"{FUEL_URL}/gas", json={"quantity": 1_000.0})

    authenticate(client, facilitator)
    _advance(client)
    authenticate(client, alice)

    assert _gas_line(client.get(FUEL_URL).json())["ran_out"] is True


def test_a_run_out_from_an_earlier_period_is_not_reported(session_path: Path, harness: SessionHarness) -> None:
    # A player with nothing operating in a period gets no result for it, so their last result can be older than
    # the last settled period. Its warning is not about last season.
    client, facilitator, alice = _fuel_trading(session_path, harness)
    client.put(f"{FUEL_URL}/gas", json={"quantity": 1_000.0})
    authenticate(client, facilitator)
    _advance(client)
    authenticate(client, alice)
    session: WorkshopSession = client.app.state.workshop_session  # type: ignore[attr-defined]
    [*earlier, last] = harness.player(session, alice).trading_results
    harness.set_trading_results(session, alice, [*earlier, last.model_copy(update={"season": "winter"})])

    assert _gas_line(client.get(FUEL_URL).json())["ran_out"] is False


# --- round format: full-season mode, clearings per day and storage (#1004) ------------------

PLANS_URL = "/api/v1/workshop/plans"
LEVERS_URL = "/api/v1/workshop/plans/{round}/levers"
ADD_ROUND_URL = "/api/v1/workshop/plans:add"
TIMERS_URL = "/api/v1/workshop/timers"


# --- balance sheet (#1008) ------------------------------------------------------------------


def test_a_players_balance_sheet_fills_in_as_the_rounds_seasons_settle(
    session_path: Path, harness: SessionHarness
) -> None:
    app, client, facilitator, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    client.post(SELECTION_URL, json={"facility": "gas_burner"})
    authenticate(client, facilitator)
    _advance(client)

    authenticate(client, alice)
    before = client.get(BALANCE_SHEET_URL.format(round=1)).json()
    assert [season["status"] for season in before["seasons"]] == ["upcoming"] * 4
    assert before["total"] is None
    assert before["investments"] == [{"facility": "gas_burner", "name": "Gas burner", "count": 1, "cost": 8_000_000.0}]
    assert before["net_profit"] == pytest.approx(-8_000_000.0)

    authenticate(client, facilitator)
    _advance(client)

    authenticate(client, alice)
    after = client.get(BALANCE_SHEET_URL.format(round=1)).json()
    [result] = app.state.workshop_session.player(alice).trading_results
    # One gas burner cannot meet the must-serve demand, so the grid goes down, and the Round goes on.
    assert [season["status"] for season in after["seasons"]] == ["settled", "upcoming", "upcoming", "upcoming"]
    assert after["seasons"][0]["blackout_count"] > 0
    assert after["total"]["operating_income"] == pytest.approx(result.operating_profit)
    cost = after["blackout_cost_share"] * max(0.0, result.operating_profit)
    assert after["blackout_cost"] == pytest.approx(cost)
    assert after["net_profit"] == pytest.approx(result.operating_profit - 8_000_000.0 - cost)


def test_a_balance_sheet_is_the_players_own_and_only_for_the_sessions_rounds(session_path: Path) -> None:
    client = _client(session_path)
    alice = _player(client, "alice")
    client.post(ENTER_URL)
    facilitator = _facilitator(client)

    authenticate(client, alice)
    assert client.get(BALANCE_SHEET_URL.format(round=1)).status_code == 200
    response = client.get(BALANCE_SHEET_URL.format(round=0))
    assert response.status_code == 404
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_SUCH_ROUND"
    assert client.get(BALANCE_SHEET_URL.format(round=99)).status_code == 404
    authenticate(client, facilitator)
    assert client.get(BALANCE_SHEET_URL.format(round=1)).status_code == 403


def _levers(**changes: object) -> dict:
    """A change to the levers given, leaving the others as they are."""
    return changes


def _round_formats(client: TestClient) -> list[dict]:
    return [plan["levers"]["round_format"] for plan in client.get(PLANS_URL).json()["rounds"]]


def test_the_facilitator_reads_and_changes_a_rounds_levers(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    default = {"trading_format": "representative_week", "clearings_per_day": 24, "storage": "batteries"}
    round_format = {"trading_format": "full_season", "clearings_per_day": 96, "storage": "all"}

    assert _round_formats(client) == [default] * 3
    response = client.patch(LEVERS_URL.format(round=2), json=_levers(**round_format))

    assert response.status_code == 200
    assert [plan["levers"]["round_format"] for plan in response.json()["rounds"]] == [default, *[round_format] * 2]
    assert client.get(PLANS_URL).json() == response.json()
    client.patch(LEVERS_URL.format(round=1), json=_levers(**round_format))
    # Before Round 1 starts, the session shows the format it will start with.
    assert client.get(SESSION_URL).json()["round_format"] == round_format


def test_a_locked_round_cannot_change(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    assert [plan["locked"] for plan in client.get(PLANS_URL).json()["rounds"]] == [False] * 3
    client.post(ADVANCE_URL)

    response = client.patch(LEVERS_URL.format(round=1), json=_levers(storage="off"))

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_ROUND_LOCKED"
    assert [plan["locked"] for plan in client.get(PLANS_URL).json()["rounds"]] == [True, False, False]


def test_a_change_that_would_leave_a_later_round_invalid_is_refused(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    client.patch(LEVERS_URL.format(round=2), json=_levers(trading_format="full_season"))
    client.patch(LEVERS_URL.format(round=3), json=_levers(storage="all"))
    before = client.get(PLANS_URL).json()

    response = client.patch(LEVERS_URL.format(round=2), json=_levers(trading_format="representative_week"))

    assert response.status_code == 400
    assert response.json() == {"game_exception_type": "WORKSHOP_LEVERS_INVALID", "kwargs": {"round": 3}}
    assert client.get(PLANS_URL).json() == before


def test_a_round_the_session_does_not_have_is_not_found(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    response = client.patch(LEVERS_URL.format(round=4), json=_levers())
    assert response.status_code == 404
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_SUCH_ROUND"


def test_the_facilitator_adds_a_round_that_copies_the_last_rounds_levers(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    round_format = {"trading_format": "full_season", "clearings_per_day": 96, "storage": "all"}
    client.patch(LEVERS_URL.format(round=3), json=_levers(**round_format))
    client.post(ADVANCE_URL)

    response = client.post(ADD_ROUND_URL)

    assert response.status_code == 200
    rounds = response.json()["rounds"]
    assert [plan["locked"] for plan in rounds] == [True, False, False, False]
    assert rounds[3]["levers"] == rounds[2]["levers"]
    assert rounds[3]["events"] == []
    assert client.get(SESSION_URL).json()["round_count"] == 4


def test_the_facilitator_reads_and_changes_the_timers(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    assert client.get(TIMERS_URL).json() == {"investment_minutes": 8, "price_setting_minutes": 5}
    response = client.put(TIMERS_URL, json={"investment_minutes": 3, "price_setting_minutes": 2})

    assert response.json() == {"investment_minutes": 3, "price_setting_minutes": 2}
    client.post(ADVANCE_URL)
    assert client.get(SESSION_URL).json()["phase_timer"]["remaining_seconds"] == pytest.approx(180, abs=5)


@pytest.mark.parametrize(
    "round_format",
    [{"clearings_per_day": 48}, {"storage": "everything"}, {"no_such_lever": 1}, {"round_format": {}}],
    ids=["48 clearings", "unknown storage", "unknown lever", "the nested shape"],
)
def test_levers_that_are_not_allowed_are_rejected(session_path: Path, round_format: dict) -> None:
    client = _client(session_path)
    _facilitator(client)

    assert client.patch(LEVERS_URL.format(round=1), json=_levers(**round_format)).status_code == 422
    assert _round_formats(client)[0]["storage"] == "batteries"


def test_a_change_that_would_leave_the_round_itself_invalid_is_refused(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    response = client.patch(LEVERS_URL.format(round=1), json=_levers(storage="all"))

    assert response.status_code == 400
    assert response.json() == {"game_exception_type": "WORKSHOP_LEVERS_INVALID", "kwargs": {"round": 1}}
    assert _round_formats(client)[0]["storage"] == "batteries"


def test_a_lever_left_out_of_a_change_stays_as_it_is(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    client.patch(LEVERS_URL.format(round=2), json=_levers(fuel_procurement="manual"))

    response = client.patch(LEVERS_URL.format(round=2), json=_levers(clearings_per_day=96))

    rounds = response.json()["rounds"]
    assert [plan["levers"]["fuel_procurement"] for plan in rounds] == ["automatic", "manual", "manual"]
    assert [plan["levers"]["round_format"]["clearings_per_day"] for plan in rounds] == [24, 96, 96]


def test_only_the_facilitator_sees_and_changes_the_levers(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")

    assert client.get(PLANS_URL).status_code == 403
    assert client.patch(LEVERS_URL.format(round=2), json=_levers(clearings_per_day=96)).status_code == 403
    assert client.post(ADD_ROUND_URL).status_code == 403
    assert client.get(TIMERS_URL).status_code == 403
    assert client.put(TIMERS_URL, json={"investment_minutes": 3, "price_setting_minutes": 2}).status_code == 403


def test_the_facilities_on_offer_follow_the_rounds_storage_lever(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    client.patch(LEVERS_URL.format(round=1), json=_levers(storage="off"))
    client.post(ADVANCE_URL)

    offered = {facility["id"] for facility in client.get(FACILITIES_URL).json()}
    assert "lithium_ion_batteries" not in offered

    client.patch(LEVERS_URL.format(round=2), json=_levers(trading_format="full_season", storage="all"))
    assert "hydrogen_storage" not in {facility["id"] for facility in client.get(FACILITIES_URL).json()}
    while client.get(SESSION_URL).json()["checkpoint"] != _checkpoint("investment", 2):
        _advance(client)

    offered = {facility["id"] for facility in client.get(FACILITIES_URL).json()}
    assert {"lithium_ion_batteries", "hydrogen_storage", "pumped_hydro"} <= offered


def test_storage_a_player_owns_is_still_listed_once_it_is_no_longer_for_sale(
    session_path: Path, harness: SessionHarness
) -> None:
    # Hydrogen storage lasts three Rounds, so Alice's still works in Round 2, when no storage is for sale.
    app, client, facilitator, [alice] = _investing(session_path, harness, "alice")
    harness.set_owned_facilities(
        app.state.workshop_session, alice, [OwnedFacility(facility=FacilityId.HYDROGEN_STORAGE, built_round=1)]
    )
    client.patch(LEVERS_URL.format(round=2), json=_levers(storage="off"))
    while client.get(SESSION_URL).json()["checkpoint"] != _checkpoint("investment", 2):
        _advance(client)

    authenticate(client, alice)
    facilities = {facility["id"]: facility["for_sale"] for facility in client.get(FACILITIES_URL).json()}
    assert facilities["hydrogen_storage"] is False
    assert facilities["gas_burner"] is True
    assert "lithium_ion_batteries" not in facilities
    authenticate(client, facilitator)
    assert "hydrogen_storage" not in {facility["id"] for facility in client.get(FACILITIES_URL).json()}


def test_advancing_while_the_investment_phase_is_open_closes_it_and_buys_the_selections(
    session_path: Path, harness: SessionHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workshop_app, "PHASE_CHECK_INTERVAL_SECONDS", 0.01)
    _, client, facilitator, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    client.post(SELECTION_URL, json={"facility": "gas_burner"})

    with client:
        authenticate(client, facilitator)
        body = client.post(ADVANCE_URL).json()
        assert body["checkpoint"] == _checkpoint("investment", 1)
        assert body["phase_timer"]["remaining_seconds"] == 0

        authenticate(client, alice)
        _wait_for_fleet(client, size=1)
        assert [owned["facility"] for owned in client.get(FLEET_URL).json()] == ["gas_burner"]


#: Two combined cycles: enough to meet one player's must-serve demand, so the grid stays up (#1005).
GRID_KEEPING_FLEET = [OwnedFacility(facility=FacilityId.COMBINED_CYCLE, built_round=1)] * 2


def test_the_session_shows_the_simulation_running_and_cannot_advance_meanwhile(
    session_path: Path, harness: SessionHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workshop_app, "PHASE_CHECK_INTERVAL_SECONDS", 0.01)
    release = threading.Event()
    real_simulate = session_module.simulate_trading_period

    def held_after_the_first_day(*args: Any, on_day_done: Callable[[int], None], **kwargs: Any) -> TradingOutcome:
        on_day_done(1)
        release.wait(timeout=5)
        return real_simulate(*args, on_day_done=on_day_done, **kwargs)

    monkeypatch.setattr(session_module, "simulate_trading_period", held_after_the_first_day)
    app, client, _, [alice] = _investing(session_path, harness, "alice")
    harness.set_owned_facilities(app.state.workshop_session, alice, GRID_KEEPING_FLEET)
    _advance(client)

    with client:
        harness.clock.tick(minutes=5)
        deadline = time.monotonic() + 5
        while client.get(SESSION_URL).json()["settlement"] is None and time.monotonic() < deadline:
            time.sleep(0.01)

        assert client.get(SESSION_URL).json()["settlement"] == {"days_done": 1, "days_total": 14}
        response = client.post(ADVANCE_URL)
        assert response.status_code == 400
        assert response.json()["game_exception_type"] == "WORKSHOP_SETTLEMENT_RUNNING"

        release.set()
        deadline = time.monotonic() + 5
        while client.get(SESSION_URL).json()["settlement"] is not None and time.monotonic() < deadline:
            time.sleep(0.01)
        assert len(app.state.workshop_session.player(alice).trading_results) == 1
        assert client.post(ADVANCE_URL).json()["checkpoint"] == _checkpoint("trading_period", 1, "summer")


def test_advancing_before_the_window_runs_out_closes_it_and_the_period_settles_in_the_background(
    session_path: Path, harness: SessionHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    app, client, _, [alice] = _investing(session_path, harness, "alice")
    harness.set_owned_facilities(app.state.workshop_session, alice, GRID_KEEPING_FLEET)
    _advance(client)

    with client:
        body = client.post(ADVANCE_URL).json()
        assert body["checkpoint"] == _checkpoint("trading_period", 1, "spring")
        assert body["phase_timer"]["remaining_seconds"] == 0
        # The advance has the app check now, so this does not wait for the interval.
        deadline = time.monotonic() + 5
        while not app.state.workshop_session.player(alice).trading_results and time.monotonic() < deadline:
            time.sleep(0.01)

        assert len(app.state.workshop_session.player(alice).trading_results) == 1
        assert client.post(ADVANCE_URL).json()["checkpoint"] == _checkpoint("trading_period", 1, "summer")


# --- answers while the session changes (#1611) ----------------------------------------------


def _closing_summer_out_of_gas(session_path: Path, harness: SessionHarness) -> tuple[int, Callable[..., object]]:
    """A session whose summer is waiting to be settled, in which Alice ran out of gas in spring and will again. Returns
    her seat, and the change that settles summer.
    """
    client, facilitator, alice = _fuel_trading(session_path, harness)
    client.put(f"{FUEL_URL}/gas", json={"quantity": 1_000.0})
    authenticate(client, facilitator)
    _advance(client)  # settles spring and opens summer
    authenticate(client, alice)
    client.put(f"{FUEL_URL}/gas", json={"quantity": 2_000.0})
    authenticate(client, facilitator)
    client.post(ADVANCE_URL)  # closes summer's window
    return alice, harness.settle_now


def _recap_before_batteries_retire(session_path: Path, harness: SessionHarness) -> tuple[int, Callable[..., object]]:
    """A session at the Recap of a full-season Round 1, in which Alice has no money left and owns batteries that retire
    after it. Returns her seat, and the change that opens Round 2.
    """
    app, _, _, [alice] = _investing(
        session_path, harness, "alice", levers=LeverChanges(trading_format="full_season", storage="all")
    )
    session: WorkshopSession = app.state.workshop_session
    batteries = OwnedFacility(facility=FacilityId.LITHIUM_ION_BATTERIES, built_round=1)
    harness.set_owned_facilities(session, alice, [batteries])
    harness.set_stored_energy(session, alice, {FacilityId.LITHIUM_ION_BATTERIES: 100_000_000.0})
    harness.set_cash(session, alice, 0.0)
    session.advance()  # closes the Investment phase
    # Set directly: playing a full-season Round through is slow.
    harness.set_checkpoint(session, Recap(round=1))
    # Saves the position set above.
    session.create_seat("bob")
    return alice, WorkshopSession.advance


@pytest.mark.parametrize(
    ("position", "url"),
    [
        (_closing_summer_out_of_gas, BALANCE_SHEET_URL.format(round=1)),
        (_closing_summer_out_of_gas, FUEL_URL),
        (_recap_before_batteries_retire, FLEET_URL),
        (_recap_before_batteries_retire, SELECTION_URL),
    ],
    ids=["balance sheet", "fuel", "fleet", "selection"],
)
def test_an_answer_never_mixes_the_session_from_before_and_after_a_change(
    session_path: Path,
    harness: SessionHarness,
    monkeypatch: pytest.MonkeyPatch,
    position: Callable[[Path, SessionHarness], tuple[int, Callable[..., object]]],
    url: str,
) -> None:
    alice, change = position(session_path, harness)
    saved = session_path.read_bytes()

    def reopen() -> tuple[TestClient, WorkshopSession]:
        session_path.write_bytes(saved)
        app = create_workshop_app(load_instance_config(), session_path=session_path, clock=harness.clock)
        client = TestClient(app)
        authenticate(client, alice)
        return client, app.state.workshop_session

    client, session = reopen()
    before = client.get(url).json()
    change(session)
    after = client.get(url).json()
    assert before != after

    read_state = WorkshopSession.state.fget
    assert read_state is not None
    # Answer the request again and again, with the change happening right after its first look at the session, then
    # right after its second, and so on until it looks too few times for the change to happen.
    for change_after in range(1, 100):
        client, session = reopen()
        looks = 0

        def look_then_change(self: WorkshopSession) -> SessionState:
            nonlocal looks
            state = read_state(self)
            looks += 1
            if looks == change_after:
                change(self)
            return state

        with monkeypatch.context() as patched:
            patched.setattr(WorkshopSession, "state", property(look_then_change))
            answer = client.get(url).json()
        if looks < change_after:
            break
        assert answer in (before, after)
    else:
        pytest.fail("the request never stopped looking at the session")


# --- pushing changes to open pages ---------------------------------------------------------


def test_a_joined_player_and_the_facilitator_can_connect_a_socket(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")
    assert socket.is_admitted(socket.connect(client)[1])

    _facilitator(client)
    assert socket.is_admitted(socket.connect(client)[1])


def test_a_socket_without_a_session_is_refused(session_path: Path) -> None:
    _, answer = socket.connect(_client(session_path))

    assert answer == {"message": "NOT_AUTHENTICATED"}


def test_a_socket_for_an_account_without_a_seat_is_refused(session_path: Path) -> None:
    client = _client(session_path)
    _stranger(client)

    _, answer = socket.connect(client)

    assert answer == {"message": "NOT_AUTHENTICATED"}


def test_advancing_tells_every_open_page_to_reread_the_session(session_path: Path) -> None:
    # One client, so one event loop, serves every request: the server's queues belong to it.
    with TestClient(create_workshop_app(load_instance_config(), session_path=session_path)) as client:
        _player(client, "alice")
        player_sid, _ = socket.connect(client)
        _facilitator(client)
        facilitator_sid, _ = socket.connect(client)

        assert client.post(ADVANCE_URL).status_code == 200

        invalidate = ["invalidate", {"queries": [["workshop", "session"]]}]
        assert socket.poll(client, player_sid) == [invalidate]
        assert socket.poll(client, facilitator_sid) == [invalidate]


def test_a_seats_first_entry_tells_every_open_page_to_reread_the_session(session_path: Path) -> None:
    with TestClient(create_workshop_app(load_instance_config(), session_path=session_path)) as client:
        _facilitator(client)
        facilitator_sid, _ = socket.connect(client)
        _player(client, "alice")

        assert client.post(ENTER_URL).status_code == 200
        invalidate = ["invalidate", {"queries": [["workshop", "session"]]}]
        assert socket.poll(client, facilitator_sid) == [invalidate]


def test_setting_a_price_tells_every_open_page_to_reread_the_rooms_prices(
    session_path: Path, harness: SessionHarness
) -> None:
    client, facilitator, alice = _trading(session_path, harness)

    with client:
        authenticate(client, facilitator)
        facilitator_sid, _ = socket.connect(client)
        authenticate(client, alice)

        assert client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": 80.0}).status_code == 200

        invalidate = [
            "invalidate",
            {"queries": [["workshop", "session", "market-prices"], ["workshop", "session", "control-room"]]},
        ]
        assert socket.poll(client, facilitator_sid) == [invalidate]


def test_a_burst_of_price_changes_rereads_the_rooms_prices_at_most_every_half_second(
    session_path: Path, harness: SessionHarness
) -> None:
    client, facilitator, alice = _trading(session_path, harness)
    invalidate = [
        "invalidate",
        {"queries": [["workshop", "session", "market-prices"], ["workshop", "session", "control-room"]]},
    ]

    with client:
        authenticate(client, facilitator)
        facilitator_sid, _ = socket.connect(client)
        authenticate(client, alice)

        started = time.monotonic()
        for price in (80.0, 81.0, 82.0):
            client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": price})

        # The first change is sent at once, and the rest wait for the interval to pass.
        assert socket.poll(client, facilitator_sid) == [invalidate]
        assert time.monotonic() - started < 0.5
        # Then they are sent together, once.
        assert socket.poll(client, facilitator_sid) == [invalidate]
        assert time.monotonic() - started >= 0.5


def _poll_until(client: TestClient, sid: str, event: str) -> list:
    """Every packet queued for ``sid`` up to and including the first ``event``."""
    packets: list = []
    deadline = time.monotonic() + 5
    while not any(packet[0] == event for packet in packets) and time.monotonic() < deadline:
        packets += socket.poll(client, sid)
    return packets


def test_a_running_simulation_tells_every_open_page_how_far_it_has_got(
    session_path: Path, harness: SessionHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workshop_app, "PHASE_CHECK_INTERVAL_SECONDS", 0.01)
    release = threading.Event()
    real_simulate = session_module.simulate_trading_period

    def held_after_the_first_day(*args: Any, on_day_done: Callable[[int], None], **kwargs: Any) -> TradingOutcome:
        on_day_done(1)
        release.wait(timeout=5)
        return real_simulate(*args, on_day_done=on_day_done, **kwargs)

    monkeypatch.setattr(session_module, "simulate_trading_period", held_after_the_first_day)
    app, client, _, [alice] = _investing(session_path, harness, "alice")
    harness.set_owned_facilities(app.state.workshop_session, alice, GRID_KEEPING_FLEET)
    _advance(client)
    invalidate = ["invalidate", {"queries": [["workshop", "session"]]}]

    with client:
        facilitator_sid, _ = socket.connect(client)
        # Closes the price-setting window, so the period is simulated.
        client.post(ADVANCE_URL)

        # Starting the run re-reads the session. Each day after that only sends the progress.
        packets = _poll_until(client, facilitator_sid, "settlement_progress")
        assert packets[-1] == ["settlement_progress", {"days_done": 1, "days_total": 14}]
        assert packets[:-1] and all(packet == invalidate for packet in packets[:-1])

        release.set()
        # Finishing the run re-reads the session, which then has the period's results. The days cleared after the
        # release may send their progress first.
        packets = _poll_until(client, facilitator_sid, "invalidate")
        assert packets[-1] == invalidate
        assert all(packet[0] == "settlement_progress" for packet in packets[:-1])


def test_extending_tells_every_open_page_to_reread_the_session(session_path: Path) -> None:
    with TestClient(create_workshop_app(load_instance_config(), session_path=session_path)) as client:
        _player(client, "alice")
        player_sid, _ = socket.connect(client)
        _facilitator(client)
        client.post(ADVANCE_URL)
        socket.poll(client, player_sid)

        assert client.post(EXTEND_URL, json={"minutes": 1}).status_code == 200

        assert socket.poll(client, player_sid) == [["invalidate", {"queries": [["workshop", "session"]]}]]


# --- starting the backend -------------------------------------------------------------------


def test_instance_app_starts_workshop_without_the_persistent_world(session_path: Path, tmp_path: Path) -> None:
    """``main.py`` builds its app with ``create_instance_app``. For a Workshop Run that must give the
    Workshop app and never import ``energetica.freeplay``, whose import builds the persistent
    world's game engine.
    """
    code = (
        "import json, sys\n"
        "from energetica.entry import create_instance_app\n"
        "app = create_instance_app(env='dev')\n"
        "paths = sorted(getattr(route, 'path', '') for route in app.routes)\n"
        "loaded = sorted(m for m in sys.modules if m.startswith('energetica.freeplay'))\n"
        "print(json.dumps({'paths': paths, 'freeplay': loaded}))\n"
    )
    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join(filter(None, [str(_BACKEND_ROOT / "src"), os.environ.get("PYTHONPATH")])),
    }
    result = subprocess.run(
        [sys.executable, "-c", code], cwd=tmp_path, env=env, capture_output=True, text=True, check=True
    )
    output = json.loads(result.stdout.strip().splitlines()[-1])

    assert output["freeplay"] == []
    assert SESSION_URL in output["paths"]


# --- Trading-period review (#1007) ----------------------------------------------------------

PERIOD_URL = "/api/v1/workshop/periods/1/spring"


def test_everyone_reviews_a_settled_period_at_each_settlement_point(
    session_path: Path, harness: SessionHarness
) -> None:
    client, facilitator, alice = _trading(session_path, harness)
    client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": 80.0})
    response = client.get(PERIOD_URL)
    assert response.status_code == 404
    assert response.json()["detail"] == "WORKSHOP_NO_PERIOD_RECORD"
    authenticate(client, facilitator)
    _advance(client)

    for account in (alice, facilitator):
        authenticate(client, account)
        period = client.get(PERIOD_URL).json()
        assert (period["clearings_per_day"], len(period["days"])) == (24, 7)

        days = client.get(f"{PERIOD_URL}/days/0/7").json()
        assert (days["first_point"], days["days"], len(days["price"])) == (0, period["days"], 7 * 24)
        [pool] = days["pools"]
        assert (pool["player_id"], pool["facility"]) == (alice, "gas_burner")
        assert len(pool["generation"]) == 7 * 24
        # A gas burner stores nothing.
        assert (pool["stored"], pool["storage_capacity"]) == ([0.0] * 7 * 24, 0.0)
        assert [tier["tier"] for tier in days["tiers"]][0] == "must_serve"

        # Long series go compressed.
        assert client.get(f"{PERIOD_URL}/days/0/7").headers["content-encoding"] == "gzip"
        # Power is in whole watts.
        assert all(isinstance(value, int) for value in pool["generation"])

        later = client.get(f"{PERIOD_URL}/days/2/3").json()
        assert (later["first_point"], later["days"]) == (2 * 24, period["days"][2:5])
        assert later["price"] == days["price"][2 * 24 : 5 * 24]

        order = client.get(f"{PERIOD_URL}/points/0/merit-order").json()
        assert order["offers"]["player_id"] == [alice]
        assert order["offers"]["price"] == [80.0]
        # The must-serve tier bids at any price, which JSON carries as null.
        assert order["demands"]["facility"][0] == "must_serve"
        assert order["demands"]["price"][0] is None


def test_everyone_reads_a_settled_period_s_overview(session_path: Path, harness: SessionHarness) -> None:
    client, facilitator, alice = _trading(session_path, harness)
    authenticate(client, facilitator)
    _advance(client)
    authenticate(client, alice)

    days = client.get(f"{PERIOD_URL}/days/0/7").json()
    overview = client.get(f"{PERIOD_URL}/overview").json()
    [generation] = [pool["generation"] for pool in days["pools"]]
    [daily] = overview["daily_energy"]
    assert daily["facility"] == "gas_burner"
    # Hourly points, so each day's energy in Wh is the sum of its power in W.
    assert daily["values"] == pytest.approx([sum(generation[day * 24 : (day + 1) * 24]) for day in range(7)])
    assert (overview["points_per_day"], len(overview["power"][0]["values"])) == (8, 7 * 8)
    assert len(overview["price_mean"]) == 7
    assert len(overview["hourly_price"]) == 7 * 24


def test_a_period_has_only_the_days_and_points_it_simulated(session_path: Path, harness: SessionHarness) -> None:
    client, facilitator, alice = _trading(session_path, harness)
    authenticate(client, facilitator)
    _advance(client)
    authenticate(client, alice)

    for first_day, count in ((7, 1), (5, 3), (0, 0), (-1, 2)):
        response = client.get(f"{PERIOD_URL}/days/{first_day}/{count}")
        assert response.status_code == 404
        assert response.json()["detail"] == "WORKSHOP_NO_SUCH_DAYS"
    response = client.get(f"{PERIOD_URL}/points/{7 * 24}/merit-order")
    assert response.status_code == 404
    assert response.json()["detail"] == "WORKSHOP_NO_SUCH_POINT"
    assert client.get("/api/v1/workshop/periods/1/summer").status_code == 404


def test_reviewing_a_period_needs_entry(session_path: Path, harness: SessionHarness) -> None:
    client, facilitator, _ = _trading(session_path, harness)
    authenticate(client, facilitator)
    _advance(client)
    _stranger(client)

    assert client.get(PERIOD_URL).status_code == 401


# --- tech-grade unlocks (#1011) --------------------------------------------------------------

UNLOCKS_URL = "/api/v1/workshop/unlocks"


def test_the_facilitator_sees_how_far_each_technology_is_from_unlocking(
    session_path: Path, harness: SessionHarness
) -> None:
    app, client, facilitator, [alice, _] = _investing(session_path, harness, "alice", "bob")
    authenticate(client, alice)
    client.post(SELECTION_URL, json={"facility": "gas_burner"})
    authenticate(client, facilitator)
    client.post(ADVANCE_URL)  # closes the Investment phase
    harness.settle_now(app.state.workshop_session)  # as the app does in the background

    response = client.get(UNLOCKS_URL)

    assert response.status_code == 200
    body = response.json()
    assert body["csp_unlock_round"] == 3
    assert body["unlocks"] == []
    technologies = {technology["base"]: technology for technology in body["technologies"]}
    assert technologies["gas_burner"] == {
        "base": "gas_burner",
        "base_name": "Gas burner",
        "upgrade": "combined_cycle",
        "upgrade_name": "Combined cycle",
        "invested": 8_000_000.0,
        # Two fifths of two starting budgets of 50,000,000.
        "threshold": 40_000_000.0,
        "unlocked_round": None,
    }
    assert technologies["coal_burner"]["invested"] == 0.0
    assert len(technologies) == 7


def test_the_progress_shows_the_round_an_upgrade_unlocked_from(session_path: Path, harness: SessionHarness) -> None:
    _, client, facilitator, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    # Past nuclear's threshold of half one starting budget, and bought with the loan.
    client.post(LOAN_URL)
    client.post(SELECTION_URL, json={"facility": "nuclear_reactor"})
    authenticate(client, facilitator)
    while client.get(SESSION_URL).json()["checkpoint"]["kind"] != "recap":
        _advance(client)

    body = client.get(UNLOCKS_URL).json()

    nuclear = next(technology for technology in body["technologies"] if technology["base"] == "nuclear_reactor")
    assert nuclear["unlocked_round"] == 2
    assert body["unlocks"] == [{"facility": "nuclear_reactor_gen4", "round": 2, "trigger": "investment_threshold"}]


def test_players_never_see_unlock_progress(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")
    client.post(ENTER_URL)

    assert client.get(UNLOCKS_URL).status_code == 403


def test_the_recap_locks_the_next_rounds_storage_it_announced(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, _ = _investing(session_path, harness, "alice")
    client.patch(LEVERS_URL.format(round=2), json=_levers(trading_format="full_season", storage="all"))
    while client.get(SESSION_URL).json()["checkpoint"]["kind"] != "recap":
        _advance(client)

    response = client.patch(LEVERS_URL.format(round=2), json=_levers(trading_format="full_season", storage="batteries"))

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_ROUND_LOCKED"
    assert _round_formats(client)[1]["storage"] == "all"
    assert [unlock["facility"] for unlock in client.get(UNLOCKS_URL).json()["unlocks"]] == [
        "hydrogen_storage",
        "pumped_hydro",
    ]


# --- events (#1012) -------------------------------------------------------------------------

EVENTS_URL = "/api/v1/workshop/events"
PLANNED_EVENTS_URL = "/api/v1/workshop/plans/{round}/events"


def _keeping_the_lights_on(session_path: Path, harness: SessionHarness) -> tuple[FastAPI, TestClient, int, int]:
    """An app in Round 1's first Trading period, in which alice owns enough coal and gas burners to meet demand.

    Returns the app, a client left signed in as the facilitator, and the facilitator's and alice's account ids.
    """
    app, client, facilitator, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    for facility in ["coal_burner"] * 3 + ["gas_burner"] * 2:
        client.post(SELECTION_URL, json={"facility": facility})
    authenticate(client, facilitator)
    _advance(client)
    assert client.get(SESSION_URL).json()["checkpoint"] == _checkpoint("trading_period", 1, "spring")
    return app, client, facilitator, alice


def test_the_facilitator_lists_the_events_without_their_headlines(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    body = client.get(EVENTS_URL).json()

    flood = next(event for event in body["events"] if event["id"] == "climate.flood")
    assert flood == {
        "id": "climate.flood",
        "name": "Flood",
        "category": "climate",
        "boundary_type": "trading_period",
        "direction": "negative",
        "effect_kind": "revenue_tax",
        "severities": ["moderate", "major", "catastrophic"],
        "seasons": ["spring", "autumn", "winter"],
        "suggested_severity": "moderate",
        "fuel_chosen": False,
        "summaries": {
            "moderate": "8% of every player's sales lost this season",
            "major": "18% of every player's sales lost this season",
            "catastrophic": "35% of every player's sales lost this season",
        },
    }
    assert "substation" not in json.dumps(body)
    assert (body["fired"], body["emissions"]) == ([], 0.0)


def test_players_never_see_or_pick_events(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")
    client.post(ENTER_URL)

    assert client.get(EVENTS_URL).status_code == 403
    flood = {"event": "climate.flood", "severity": "major", "season": "summer"}
    assert client.get(PLANS_URL).status_code == 403
    assert client.put(PLANNED_EVENTS_URL.format(round=2), json=flood).status_code == 403
    assert client.delete(f"{PLANNED_EVENTS_URL.format(round=2)}/climate.flood?season=summer").status_code == 403


@pytest.mark.parametrize(
    "pick",
    [
        {"event": "climate.nope", "severity": "major", "season": "summer"},
        {"event": "climate.flood", "severity": "minor", "season": "summer"},
        {"event": "geo.conflict_resolution", "severity": "base", "season": "summer"},
        {"event": "climate.flood", "severity": "major", "fuel": "gas", "season": "summer"},
        {"event": "climate.flood", "severity": "major"},
        {"event": "demand.recession", "severity": "base", "season": "summer"},
    ],
)
def test_a_pick_the_catalog_does_not_allow_is_rejected(session_path: Path, pick: dict) -> None:
    client = _client(session_path)
    _facilitator(client)

    response = client.put(PLANNED_EVENTS_URL.format(round=2), json=pick)
    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_INVALID_PICK"
    assert client.get(PLANS_URL).json()["rounds"][1]["events"] == []


def test_the_facilitator_plans_and_drops_an_event(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)
    shock = {"event": "geo.conflict_resolution", "severity": "base", "fuel": "coal", "season": "summer"}

    planned = client.put(PLANNED_EVENTS_URL.format(round=2), json=shock)
    assert planned.status_code == 200
    assert planned.json()["rounds"][1]["events"] == [
        {
            **shock,
            "name": "Diplomatic resolution ends a regional conflict",
            "summary": "Coal costs 30% less in summer, then eases back",
            "status": "planned",
        }
    ]

    # Without a season, it names the Round-wide event, which is not planned.
    assert client.delete(f"{PLANNED_EVENTS_URL.format(round=2)}/geo.conflict_resolution").status_code == 200
    dropped = client.delete(f"{PLANNED_EVENTS_URL.format(round=2)}/geo.conflict_resolution?season=summer")
    assert dropped.status_code == 200
    assert dropped.json()["rounds"][1]["events"] == []


def test_round_one_holds_no_events(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    response = client.put(PLANNED_EVENTS_URL.format(round=1), json={"event": "demand.recession", "severity": "base"})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_EVENTS_IN_ROUND_ONE"


def test_a_climate_event_fires_at_the_season_it_is_planned_for(session_path: Path, harness: SessionHarness) -> None:
    _, client, facilitator, alice = _keeping_the_lights_on(session_path, harness)

    client.put(
        PLANNED_EVENTS_URL.format(round=2),
        json={"event": "climate.wildfire", "severity": "moderate", "season": "summer"},
    )
    # Changed before the Round locks: only the last plan fires.
    client.put(
        PLANNED_EVENTS_URL.format(round=2), json={"event": "climate.wildfire", "severity": "major", "season": "summer"}
    )
    while client.get(SESSION_URL).json()["checkpoint"] != _checkpoint("trading_period", 2, "summer"):
        _advance(client)
    assert client.get(EVENTS_URL).json()["fired"] == [
        {
            "event": "climate.wildfire",
            "name": "Wildfire season",
            "severity": "major",
            "fuel": None,
            "round": 2,
            "season": "summer",
        }
    ]
    assert client.get(PLANS_URL).json()["rounds"][1]["events"][0]["status"] == "fired"
    _advance(client)  # summer settles

    authenticate(client, alice)
    spring, summer = client.get(BALANCE_SHEET_URL.format(round=2)).json()["seasons"][:2]
    assert spring["sheet"]["revenue_tax"] == 0.0
    assert summer["sheet"]["sale_revenue"] > 0
    assert summer["sheet"]["revenue_tax_rate"] == pytest.approx(0.18)
    assert summer["sheet"]["revenue_tax"] == pytest.approx(0.18 * summer["sheet"]["sale_revenue"])


def test_a_facility_price_shock_shows_in_the_catalog_for_its_round(session_path: Path, harness: SessionHarness) -> None:
    _, client, facilitator, alice = _keeping_the_lights_on(session_path, harness)
    client.put(PLANNED_EVENTS_URL.format(round=2), json={"event": "geo.wind_supply_war", "severity": "base"})
    while client.get(SESSION_URL).json()["checkpoint"]["kind"] != "investment":
        _advance(client)

    authenticate(client, alice)
    wind = next(facility for facility in client.get(FACILITIES_URL).json() if facility["id"] == "onshore_wind_turbine")
    assert wind["price"] == pytest.approx(wind["base_price"] * 1.25)


# --- the Recap (#1013) ----------------------------------------------------------------------


def test_everyone_reads_the_recap_once_it_opens_and_not_before(session_path: Path, harness: SessionHarness) -> None:
    _, client, facilitator, alice = _keeping_the_lights_on(session_path, harness)
    client.put(PLANNED_EVENTS_URL.format(round=2), json={"event": "geo.wind_supply_war", "severity": "base"})

    authenticate(client, alice)
    early = client.get(RECAP_URL.format(round=1))
    assert early.status_code == 400
    assert early.json()["game_exception_type"] == "WORKSHOP_RECAP_NOT_OPEN"

    authenticate(client, facilitator)
    while client.get(SESSION_URL).json()["checkpoint"] != _checkpoint("recap", 1):
        _advance(client)
    facilitator_view = client.get(RECAP_URL.format(round=1))
    authenticate(client, alice)
    player_view = client.get(RECAP_URL.format(round=1))

    assert player_view.status_code == 200
    assert player_view.json() == facilitator_view.json()
    recap = player_view.json()
    assert recap["round"] == 1
    assert recap["figures"]["energy_sold"] > 0
    assert [story["effect"] for story in recap["year_ahead"]["stories"]] == ["Wind turbines cost 25% more in Round 2"]


def test_a_recap_of_a_round_the_session_does_not_have_is_not_found(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    response = client.get(RECAP_URL.format(round=9))
    assert response.status_code == 404
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_SUCH_ROUND"


# --- the scoreboard (#1017, #1250) ---------------------------------------------------------

SCOREBOARD_URL = "/api/v1/workshop/scoreboard"


def test_everyone_reads_the_scoreboard_all_game(session_path: Path) -> None:
    client = _client(session_path)
    alice = _player(client, "alice")
    client.post(ENTER_URL)
    bob = _player(client, "bob")
    client.post(ENTER_URL)

    # Before any Round is completed, nobody has scored anything yet.
    early = client.get(SCOREBOARD_URL)
    assert early.status_code == 200
    assert early.json()["completed_rounds"] == 0
    assert early.json()["final"] is False
    assert [row["score"] for row in early.json()["scores"]] == [0.0, 0.0]

    facilitator = _facilitator(client)
    while client.get(SESSION_URL).json()["checkpoint"] != _checkpoint("finished"):
        assert _advance(client).status_code == 200
    session: WorkshopSession = client.app.state.workshop_session  # type: ignore[attr-defined]
    # Cash plays no part in the score, so the richer player still ranks below the one who invested less.
    for account_id, money, investment in ((alice, 900_000.0, 400_000.0), (bob, 100_000.0, 100_000.0)):
        SessionHarness.set_cash(session, account_id, money)
        purchase = Purchase(facility=FacilityId.GAS_BURNER, round=1, price=investment)
        SessionHarness.set_purchases(session, account_id, [purchase])
    facilitator_view = client.get(SCOREBOARD_URL)
    authenticate(client, alice)
    player_view = client.get(SCOREBOARD_URL)

    assert player_view.status_code == 200
    assert player_view.json() == facilitator_view.json()
    assert player_view.json()["final"] is True
    board = player_view.json()["scores"]
    assert [(row["name"], row["investments"]) for row in board] == [("bob", 100_000.0), ("alice", 400_000.0)]
    assert all(
        row["score"]
        == pytest.approx(row["operating_profit"] - row["investments"] - row["carbon_tax"] + row["residual_value"])
        for row in board
    )


BONUS_MULTIPLIERS_URL = "/api/v1/workshop/scoreboard/bonus-multipliers"


def test_the_facilitator_sets_a_teams_bonus_multiplier_and_everyone_sees_it(session_path: Path) -> None:
    _with_teams(session_path)
    client = _client(session_path)
    romanel = _player(client, "romanel")
    client.post(ENTER_URL)
    _facilitator(client)

    response = client.put(BONUS_MULTIPLIERS_URL, json={"multipliers": {"Romande Energie": 1.5}})

    assert response.status_code == 200
    authenticate(client, romanel)
    teams = {team["name"]: team["bonus_multiplier"] for team in client.get(SCOREBOARD_URL).json()["teams"]}
    assert teams == {"Axpo": 1.0, "Romande Energie": 1.5}
    # The multiplier is saved with the session, so it survives a restart.
    assert _client(session_path).app.state.workshop_session.state.bonus_multipliers == {"Romande Energie": 1.5}  # type: ignore[attr-defined]


def test_only_the_facilitator_sets_bonus_multipliers(session_path: Path) -> None:
    _with_teams(session_path)
    client = _client(session_path)
    _player(client, "romanel")
    client.post(ENTER_URL)

    assert client.put(BONUS_MULTIPLIERS_URL, json={"multipliers": {"Axpo": 2.0}}).status_code == 403


@pytest.mark.parametrize("multiplier", [0, -1, 2.5])
def test_a_bonus_multiplier_must_be_above_0_and_at_most_2(session_path: Path, multiplier: float) -> None:
    _with_teams(session_path)
    client = _client(session_path)
    _facilitator(client)

    assert client.put(BONUS_MULTIPLIERS_URL, json={"multipliers": {"Axpo": multiplier}}).status_code == 422


def test_a_bonus_multiplier_for_a_team_the_run_does_not_have_is_refused(session_path: Path) -> None:
    _with_teams(session_path)
    client = _client(session_path)
    _facilitator(client)

    response = client.put(BONUS_MULTIPLIERS_URL, json={"multipliers": {"Axpo": 2.0, "Nobody": 2.0}})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_SUCH_TEAM"
    assert client.get(SCOREBOARD_URL).json()["teams"][0]["bonus_multiplier"] == 1.0


# --- feedback on the game -------------------------------------------------------------------


def _finish(client: TestClient) -> None:
    """Advance the session as the facilitator until it is finished."""
    _facilitator(client)
    while client.get(SESSION_URL).json()["checkpoint"] != _checkpoint("finished"):
        assert _advance(client).status_code == 200


def test_a_player_cannot_send_feedback_before_the_session_is_finished(session_path: Path) -> None:
    client = _client(session_path)
    _player(client, "alice")
    client.post(ENTER_URL)

    response = client.put(FEEDBACK_URL, json={"fun": 4, "teaching": 5})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_FEEDBACK_NOT_OPEN"
    assert client.get(FEEDBACK_URL).json() is None


def test_a_player_sends_feedback_once_the_session_is_finished_and_can_replace_it(session_path: Path) -> None:
    client = _client(session_path)
    alice = _player(client, "alice")
    client.post(ENTER_URL)
    _finish(client)
    authenticate(client, alice)

    first = client.put(FEEDBACK_URL, json={"fun": 4, "teaching": 5, "comment": "  Loved the auctions  "})
    assert first.status_code == 200
    assert first.json() == {"fun": 4, "teaching": 5, "comment": "Loved the auctions"}
    second = client.put(FEEDBACK_URL, json={"fun": 3, "teaching": 2, "comment": "   "})
    assert second.json() == {"fun": 3, "teaching": 2, "comment": None}
    assert client.get(FEEDBACK_URL).json() == second.json()

    # The responses are kept in their own database, one row per seat, naming the Run and its session.
    session_id = client.app.state.workshop_session.session_id  # type: ignore[attr-defined]
    database = session_path.with_name("workshop_feedback.sqlite3")
    with sqlite3.connect(database) as connection:
        rows = connection.execute(
            "SELECT session_id, seat_id, run_slug, name, fun, teaching, comment FROM feedback"
        ).fetchall()
    assert rows == [(session_id, alice, SLUG, "alice", 3, 2, None)]


def test_a_new_sessions_first_seat_keeps_the_feedback_of_the_last_ones(session_path: Path) -> None:
    client = _client(session_path)
    alice = _player(client, "alice")
    client.post(ENTER_URL)
    _finish(client)
    authenticate(client, alice)
    client.put(FEEDBACK_URL, json={"fun": 4, "teaching": 5})
    # The Run starts over: its session is deleted and a new one begins, whose first seat is seat 1 again.
    restarted = TestClient(create_workshop_app(load_instance_config(), session_path=session_path, rm_instance=True))
    bob = _player(restarted, "bob")
    assert bob == alice
    restarted.post(ENTER_URL)
    _finish(restarted)
    authenticate(restarted, bob)

    assert restarted.get(FEEDBACK_URL).json() is None
    restarted.put(FEEDBACK_URL, json={"fun": 2, "teaching": 1})

    with sqlite3.connect(session_path.with_name("workshop_feedback.sqlite3")) as connection:
        names = connection.execute("SELECT name FROM feedback ORDER BY submitted_at, name").fetchall()
    assert sorted(names) == [("alice",), ("bob",)]


@pytest.mark.parametrize("body", [{"fun": 0, "teaching": 3}, {"fun": 3, "teaching": 6}, {"fun": 3}])
def test_feedback_needs_both_ratings_between_one_and_five(session_path: Path, body: dict) -> None:
    client = _client(session_path)
    alice = _player(client, "alice")
    client.post(ENTER_URL)
    _finish(client)
    authenticate(client, alice)

    assert client.put(FEEDBACK_URL, json=body).status_code == 422


def test_a_facilitator_sends_no_feedback(session_path: Path) -> None:
    client = _client(session_path)
    _finish(client)

    assert client.get(FEEDBACK_URL).status_code == 403
    assert client.put(FEEDBACK_URL, json={"fun": 5, "teaching": 5}).status_code == 403


# --- the carbon tax vote (#1014) ------------------------------------------------------------

VOTE_URL = "/api/v1/workshop/vote"
BALLOT_URL = "/api/v1/workshop/vote/ballot"


def test_players_vote_and_everyone_learns_only_the_result(session_path: Path, harness: SessionHarness) -> None:
    _, client, facilitator, [alice, bob, carol] = _investing(
        session_path, harness, "alice", "bob", "carol", levers=LeverChanges(carbon_tax_vote=True)
    )

    responses = []
    for player, ballot in ((alice, "yes"), (bob, "yes"), (carol, "no")):
        authenticate(client, player)
        responses.append(client.put(BALLOT_URL, json={"ballot": ballot}))
    assert [response.status_code for response in responses] == [200] * 3
    vote = responses[-1].json()
    assert vote == {"round": 1, "held": True, "tax_rate": CARBON_TAX_RATE, "ballot": "no", "passed": None}
    authenticate(client, facilitator)
    assert client.get(VOTE_URL).json()["ballot"] is None
    assert client.get(SESSION_URL).json()["carbon_tax_since"] is None

    _advance(client)

    authenticate(client, alice)
    assert client.get(SESSION_URL).json()["carbon_tax_since"] == 1
    vote = client.get(VOTE_URL).json()
    assert vote["passed"] is True
    assert vote["ballot"] is None
    # Nothing in any answer tells how anyone voted, or how many did.
    assert set(vote) == {"round", "held", "tax_rate", "ballot", "passed"}


def test_a_ballot_is_refused_in_a_round_that_holds_no_vote(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)

    response = client.put(BALLOT_URL, json={"ballot": "yes"})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_VOTE"
    assert client.get(VOTE_URL).json()["held"] is False


def test_a_ballot_is_refused_once_the_investment_phase_closes(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, [alice] = _investing(session_path, harness, "alice", levers=LeverChanges(carbon_tax_vote=True))
    harness.clock.tick(hours=1)
    authenticate(client, alice)

    response = client.put(BALLOT_URL, json={"ballot": "yes"})

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_INVESTMENT_CLOSED"


def test_only_a_player_casts_a_ballot(session_path: Path, harness: SessionHarness) -> None:
    _, client, _, _ = _investing(session_path, harness, "alice", levers=LeverChanges(carbon_tax_vote=True))

    assert client.put(BALLOT_URL, json={"ballot": "yes"}).status_code == 403


def test_the_facilitator_cannot_propose_a_vote_for_round_one(session_path: Path) -> None:
    client = _client(session_path)
    _facilitator(client)

    response = client.patch(LEVERS_URL.format(round=1), json=_levers(carbon_tax_vote=True))

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_NO_VOTE_IN_ROUND_ONE"


def test_a_passed_carbon_tax_cannot_be_proposed_again(session_path: Path, harness: SessionHarness) -> None:
    _, client, facilitator, [alice] = _investing(
        session_path, harness, "alice", levers=LeverChanges(carbon_tax_vote=True)
    )
    authenticate(client, alice)
    client.put(BALLOT_URL, json={"ballot": "yes"})
    authenticate(client, facilitator)
    _advance(client)

    response = client.patch(LEVERS_URL.format(round=2), json=_levers(carbon_tax_vote=True))

    assert response.status_code == 400
    assert response.json()["game_exception_type"] == "WORKSHOP_CARBON_TAX_PASSED"


# --- the control room (#1289) ---------------------------------------------------------------

CONTROL_ROOM_URL = "/api/v1/workshop/control-room"


def test_everyone_in_the_run_reads_the_control_room_and_it_names_no_player(
    session_path: Path, harness: SessionHarness
) -> None:
    client, facilitator, alice = _trading(session_path, harness)
    client.put(f"{PRICES_URL}/gas_burner/sell", json={"price": 80.0})

    for account in (alice, facilitator):
        authenticate(client, account)
        response = client.get(CONTROL_ROOM_URL)

        assert response.status_code == 200
        [prices] = response.json()["room_prices"]
        assert prices["live"] is True
        assert prices["boxes"]["gas"]["median"] == 80.0
        assert "alice" not in response.text


def test_reading_the_control_room_needs_entry(session_path: Path) -> None:
    assert _client(session_path).get(CONTROL_ROOM_URL).status_code == 401


def test_changing_a_selection_tells_every_open_page_to_reread_the_control_room(
    session_path: Path, harness: SessionHarness
) -> None:
    _, client, facilitator, [alice] = _investing(session_path, harness, "alice")
    invalidate = ["invalidate", {"queries": [["workshop", "session", "control-room"]]}]

    with client:
        facilitator_sid, _ = socket.connect(client)
        authenticate(client, alice)

        assert client.post(SELECTION_URL, json={"facility": "coal_burner"}).status_code == 200
        assert socket.poll(client, facilitator_sid) == [invalidate]


def test_the_control_room_counts_selected_facilities_in_the_rounds_capacity(
    session_path: Path, harness: SessionHarness
) -> None:
    _, client, _, [alice] = _investing(session_path, harness, "alice")
    authenticate(client, alice)
    before = client.get(CONTROL_ROOM_URL).json()["capacity"]

    client.post(SELECTION_URL, json={"facility": "coal_burner"})

    after = client.get(CONTROL_ROOM_URL).json()["capacity"]
    coal = CATALOG[FacilityId.COAL_BURNER].base_power_generation
    assert after["room"]["controllable"] == pytest.approx(before["room"]["controllable"] + coal)
