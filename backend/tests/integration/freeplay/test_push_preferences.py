"""Push category preferences are per-player and applied on the server (issue #739).

The server decides whether a push is sent at all. The service worker shows every push it receives,
because a push that arrives and shows nothing violates `userVisibleOnly` and browsers may penalise it.
"""

from typing import ClassVar, get_args

import pytest
from pydantic import BaseModel

from energetica.freeplay.app import create_app
from energetica.freeplay.database.map.hex_tile import HexTile
from energetica.freeplay.database.messages import Notification
from energetica.freeplay.database.player import Player
from energetica.freeplay.enums import ControllableFacilityType
from energetica.freeplay.globals import engine
from energetica.freeplay.routers import browser_notifications as push_router
from energetica.freeplay.routers.chats import get_chat_list
from energetica.freeplay.schemas.browser_notifications import (
    PushPreferencesIn,
    Subscription,
    SubscriptionKeys,
)
from energetica.freeplay.schemas.notifications import (
    ChatMessagePayload,
    ConstructionFinishedPayload,
    NotificationPayload,
    NotificationPayloadBase,
    PushCategory,
    PushNotificationTestPayload,
    QuizReminderPayload,
)
from energetica.freeplay.utils.map_helpers import confirm_location
from energetica.identity.account import Account


@pytest.fixture
def player(monkeypatch: pytest.MonkeyPatch) -> Player:
    create_app(rm_instance=True, skip_adding_handlers=True, env="dev")
    engine.serve_local = False
    player = confirm_location(Account(account_id=1, username="username"), HexTile.getitem(1))
    player.push_subscriptions.append(
        Subscription(endpoint="https://push.example.com/sub/abc", keys=SubscriptionKeys(p256dh="p", auth="a"))
    )
    return player


@pytest.fixture
def sent(player: Player, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Record the type of every push handed to a subscription, without delivering it."""
    sent_types: list[str] = []
    monkeypatch.setattr(
        Player, "notify_subscription", lambda _self, _subscription, payload: sent_types.append(payload.type)
    )
    return sent_types


def test_push_only_skips_a_disabled_category(player: Player, sent: list[str]) -> None:
    player.disabled_push_categories.add("chat")

    player.push_only(ChatMessagePayload(sender_username="alice", message="hi", chat_id=1))
    player.push_only(QuizReminderPayload())

    assert sent == ["quiz_reminder"]


def test_notify_creates_the_inbox_entry_but_no_push_for_a_disabled_category(player: Player, sent: list[str]) -> None:
    player.disabled_push_categories.add("projects")

    player.notify(ConstructionFinishedPayload(project_type=ControllableFacilityType.STEAM_ENGINE))

    assert sent == []
    assert [n.type for n in Notification.filter_by(player=player)] == ["construction_finished"]


def test_the_test_push_is_delivered_even_with_every_category_disabled(player: Player, sent: list[str]) -> None:
    player.disabled_push_categories.update(get_args(PushCategory))

    push_router.test_push_notification(player)

    assert sent == ["push_notification_test"]


def test_every_payload_declares_a_push_category() -> None:
    def variants(union: object) -> list[type[BaseModel]]:
        out: list[type[BaseModel]] = []
        for arg in get_args(union):
            out.extend(variants(arg) if get_args(arg) else [arg])
        return out

    for payload_class in variants(NotificationPayload):
        category = getattr(payload_class, "push_category")
        if payload_class is PushNotificationTestPayload:
            assert category is None
        else:
            assert category in get_args(PushCategory), payload_class


def test_a_payload_class_without_a_push_category_fails_at_definition() -> None:
    with pytest.raises(TypeError, match="push_category"):

        class _Forgotten(NotificationPayloadBase):
            pass

    class _Declared(NotificationPayloadBase):
        push_category: ClassVar[PushCategory | None] = "events"

    assert _Declared().push_category == "events"


def test_preferences_default_to_all_enabled(player: Player) -> None:
    prefs = push_router.get_push_preferences(player)

    assert prefs.model_dump() == {category: True for category in get_args(PushCategory)}


def test_patching_preferences_changes_only_the_given_categories(player: Player) -> None:
    push_router.patch_push_preferences(player, PushPreferencesIn.model_validate({"quiz": False}))
    prefs = push_router.patch_push_preferences(player, PushPreferencesIn.model_validate({"chat": False, "quiz": None}))

    assert player.disabled_push_categories == {"chat", "quiz"}
    assert prefs.model_dump() == {category: category not in {"chat", "quiz"} for category in get_args(PushCategory)}

    push_router.patch_push_preferences(player, PushPreferencesIn.model_validate({"chat": True}))
    assert player.disabled_push_categories == {"quiz"}


def test_preferences_reject_unknown_categories() -> None:
    with pytest.raises(ValueError):
        PushPreferencesIn.model_validate({"not_a_category": False})


def test_changing_preferences_invalidates_the_preferences_and_chat_list_on_every_client(
    player: Player, monkeypatch: pytest.MonkeyPatch
) -> None:
    invalidated: list[tuple[list[str | int], ...]] = []
    monkeypatch.setattr(Player, "invalidate_queries", lambda _self, *keys: invalidated.append(keys))

    push_router.patch_push_preferences(player, PushPreferencesIn.model_validate({"chat": False}))
    push_router.unsubscribe(player.push_subscriptions[0], player)

    expected = (["push-subscriptions", "preferences"], ["chats"])
    assert invalidated == [expected, expected]


def test_chat_list_reports_whether_chat_pushes_reach_the_player(player: Player) -> None:
    assert get_chat_list(player).receives_chat_push_notifications is True

    player.disabled_push_categories.add("chat")
    assert get_chat_list(player).receives_chat_push_notifications is False

    player.disabled_push_categories.clear()
    player.push_subscriptions.clear()
    assert get_chat_list(player).receives_chat_push_notifications is False


def test_an_old_save_without_preferences_loads_with_every_category_enabled(player: Player) -> None:
    state = dict(player.__dict__)
    del state["disabled_push_categories"]

    loaded = Player.__new__(Player)
    loaded.__setstate__(state)

    assert loaded.disabled_push_categories == set()
