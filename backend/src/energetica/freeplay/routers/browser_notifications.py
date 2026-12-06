"""routes for browser notifications."""

from typing import Annotated

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel

from energetica.freeplay.database.player import Player
from energetica.freeplay.globals import engine
from energetica.freeplay.schemas.browser_notifications import (
    PUSH_CATEGORIES,
    PushPreferencesIn,
    PushPreferencesOut,
    Subscription,
    VapidPublicKey,
    push_preferences_out,
)
from energetica.freeplay.schemas.notifications import PushNotificationTestPayload
from energetica.freeplay.utils.auth import get_settled_player


class TestPushBody(BaseModel):
    endpoint: str | None = None


router = APIRouter(prefix="/push-subscriptions", tags=["Browser Notifications"])


def _invalidate_push_state(player: Player) -> None:
    """Refresh what depends on whether the player receives pushes, on all their connected clients."""
    player.invalidate_queries(["push-subscriptions", "preferences"], ["chats"])


@router.get("/vapid-public-key")
def get_vapid_key() -> VapidPublicKey:
    """Return VAPID public key."""
    return VapidPublicKey(public_key=engine.VAPID_PUBLIC_KEY)


@router.post(":subscribe", status_code=status.HTTP_204_NO_CONTENT)
def subscribe(
    subscription: Subscription,
    current_user: Player = Depends(get_settled_player),
) -> None:
    """Create a new subscription."""
    current_user.push_subscriptions.append(subscription)
    _invalidate_push_state(current_user)


@router.post(":unsubscribe", status_code=status.HTTP_204_NO_CONTENT)
def unsubscribe(
    subscription: Subscription,
    current_user: Player = Depends(get_settled_player),
) -> None:
    """Remove a subscription."""
    try:
        current_user.push_subscriptions.remove(subscription)
    except ValueError:
        pass
    _invalidate_push_state(current_user)


@router.post(":test", status_code=status.HTTP_204_NO_CONTENT)
def test_push_notification(
    player: Annotated[Player, Depends(get_settled_player)],
    body: TestPushBody = TestPushBody(),
) -> None:
    """Send a test push notification to the given endpoint's subscription, or to all of them if none is given."""
    payload = PushNotificationTestPayload()
    if body.endpoint is not None:
        subscriptions = [s for s in player.push_subscriptions if s.endpoint == body.endpoint]
        for subscription in subscriptions:
            player.notify_subscription(subscription, payload)
    else:
        player.push_only(payload)


@router.get("/preferences")
def get_push_preferences(player: Annotated[Player, Depends(get_settled_player)]) -> PushPreferencesOut:
    """Return which push categories are enabled for the current player, on all their devices."""
    return push_preferences_out(player.disabled_push_categories)


@router.patch("/preferences")
def patch_push_preferences(
    player: Annotated[Player, Depends(get_settled_player)],
    body: PushPreferencesIn,
) -> PushPreferencesOut:
    """Turn push categories on or off. Categories left out are unchanged. Returns the full preferences."""
    for category in PUSH_CATEGORIES:
        enabled: bool | None = getattr(body, category)
        if enabled is True:
            player.disabled_push_categories.discard(category)
        elif enabled is False:
            player.disabled_push_categories.add(category)
    _invalidate_push_state(player)
    return push_preferences_out(player.disabled_push_categories)
