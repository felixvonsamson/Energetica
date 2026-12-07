"""Schemas for API for app services."""

from __future__ import annotations

from typing import TYPE_CHECKING, get_args

from pydantic import BaseModel, ConfigDict, create_model

from energetica.freeplay.schemas.notifications import PushCategory


class VapidPublicKey(BaseModel):
    public_key: str


class Subscription(BaseModel):
    endpoint: str
    keys: SubscriptionKeys


class SubscriptionKeys(BaseModel):
    p256dh: str
    auth: str


# One boolean field per PushCategory, generated from the literal so adding a category needs no
# edit here. Fields (not a dict) so the generated TypeScript names every category.
PUSH_CATEGORIES: tuple[PushCategory, ...] = get_args(PushCategory)

if TYPE_CHECKING:
    # Static view for the type checker: the real models are generated below.
    class PushPreferencesOut(BaseModel): ...

    class PushPreferencesIn(BaseModel): ...

else:
    PushPreferencesOut = create_model(
        "PushPreferencesOut",
        __doc__="Whether push notifications are enabled, per category. Applies to all the player's devices.",
        **{category: (bool, ...) for category in PUSH_CATEGORIES},
    )
    PushPreferencesIn = create_model(
        "PushPreferencesIn",
        __doc__="Push categories to turn on or off. Categories left out (or null) are unchanged.",
        __config__=ConfigDict(extra="forbid"),
        **{category: (bool | None, None) for category in PUSH_CATEGORIES},
    )


def push_preferences_out(disabled: set[PushCategory]) -> PushPreferencesOut:
    """Build the full preferences map from the set of disabled categories."""
    return PushPreferencesOut(**{category: category not in disabled for category in PUSH_CATEGORIES})
