"""Unit tests for Workshop Run setup (#992 §11, #993, #1061): joining the Run and the
Workshop-specific player-identity object, in place of the persistent world's player-initiated
``join_network`` and tile-pick settle flow (``initialize_player``).
"""

from __future__ import annotations

import threading
import time
from typing import Any

import pytest

from energetica.identity.instance_config import InstanceConfig
from energetica.workshop import session as session_module
from energetica.workshop.player import WORKSHOP_STARTING_BUDGET, WorkshopPlayer
from energetica.workshop.session import WorkshopSession
from energetica.workshop.setup import NotAWorkshopRunError, workshop_run

from ..._workshop_harness import SessionHarness

# The persistent world's per-network cap (`energetica.freeplay.constants`). Restated rather than
# imported: this module tests Workshop, which may not import from the persistent world.
PERSISTENT_NETWORK_MEMBER_LIMIT = 15

FREEPLAY_CONFIG = InstanceConfig.model_validate(
    {
        "name": "Persistent",
        "advertised": True,
        "starts_at": "2026-03-01T00:00:00Z",
        "access": {"policy": "public"},
        "run": {"mode": "freeplay"},
    }
)


@pytest.fixture
def session(harness: SessionHarness) -> WorkshopSession:
    return harness.open()


def _join(session: WorkshopSession, name: str) -> WorkshopPlayer:
    """Join the Run in the seat named ``name``, created the first time."""
    return session.join(SessionHarness.seat(session, name).seat_id)


# --- the Run mode tag gates Workshop-specific behaviour --------------------------------------


def test_opening_rejects_a_freeplay_run() -> None:
    with pytest.raises(NotAWorkshopRunError):
        workshop_run(FREEPLAY_CONFIG)


def test_opening_a_workshop_run_gives_a_session_without_players(session: WorkshopSession) -> None:
    assert session.players() == []


# --- joining --------------------------------------------------------------------------------


def test_players_are_listed_in_the_order_they_join(session: WorkshopSession) -> None:
    alice = _join(session, "alice")
    bob = _join(session, "bob")

    assert session.players() == [alice, bob]


def test_joining_twice_with_the_same_account_returns_the_existing_player(session: WorkshopSession) -> None:
    """A retried join must not hand one account a second Run identity or a second place in
    it (review of #1048).
    """
    first = _join(session, "alice")
    second = _join(session, "alice")

    assert second is first
    assert session.players() == [first]


def test_concurrent_joins_with_the_same_account_return_one_player(
    session: WorkshopSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two requests for the same account racing to join must both get the one player that is in the
    Run. A slow player constructor widens the window between the lookup and the insert, so the
    race shows up reliably whenever those two steps are not done as one.
    """

    def slow_player(**fields: Any) -> WorkshopPlayer:
        time.sleep(0.05)
        return WorkshopPlayer(**fields)

    SessionHarness.seat(session, "alice")
    monkeypatch.setattr(session_module, "WorkshopPlayer", slow_player)
    players: list[WorkshopPlayer] = []
    lock = threading.Lock()

    def join() -> None:
        player = _join(session, "alice")
        with lock:
            players.append(player)

    threads = [threading.Thread(target=join) for _ in range(5)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert len(players) == 5
    assert all(player is players[0] for player in players)
    assert session.players() == [players[0]]


def test_joining_does_not_count_against_the_persistent_network_member_limit(session: WorkshopSession) -> None:
    """The persistent world's `join_network` caps membership per network. This is a separate,
    system-driven assignment path that the cap does not apply to (#990).
    """
    count = PERSISTENT_NETWORK_MEMBER_LIMIT + 5
    players = [_join(session, f"player{i}") for i in range(1, count + 1)]

    assert len(players) == count
    assert len(session.players()) == count


# --- player-identity object, not `Player` ---------------------------------------------------


def test_workshop_player_carries_its_seat_and_starting_budget(session: WorkshopSession) -> None:
    for i in range(1, 7):
        SessionHarness.seat(session, f"player{i}")
    player = _join(session, "carol")

    assert isinstance(player, WorkshopPlayer)
    assert player.seat_id == 7
    assert player.name == "carol"
    assert player.money == WORKSHOP_STARTING_BUDGET
    assert player.owned_facilities == []


def test_workshop_player_has_none_of_the_persistent_world_only_state(session: WorkshopSession) -> None:
    """The persistent-world-only pieces are dropped, not adapted (#992 §11): no tile (Workshop has
    no map), no `projects_by_priority`, no `achievements`.
    """
    player = _join(session, "alice")

    assert not hasattr(player, "tile")
    assert not hasattr(player, "projects_by_priority")
    assert not hasattr(player, "achievements")


def test_player_repr_is_short(session: WorkshopSession) -> None:
    player = _join(session, "alice")

    assert repr(player) == "<WorkshopPlayer 1 'alice'>"
