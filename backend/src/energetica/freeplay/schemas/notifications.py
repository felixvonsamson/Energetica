"""Notification-related Pydantic models for request and response validation."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, Literal, Union

from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from energetica.freeplay.enums import (
    ClimateEventType,
    FacilityType,
    Fuel,
    ProjectType,
    TechnologyType,
)

if TYPE_CHECKING:
    from energetica.freeplay.database.messages import Notification

# ---------------------------------------------------------------------------
# Payload variants — one per notification type.
#
# Rules:
#  - `type: Literal["..."]` must be the first field (Pydantic uses it as the
#    discriminator key to select the correct variant at validation time).
#  - After adding a class here you MUST also add it to NotificationPayload
#    below — defining the class alone has no effect.
#  - The type string must match the corresponding entry in NotificationType
#    (energetica/database/messages.py). Pydantic validates this at runtime;
#    the type checker does not cross-check across the two files.
#  - Every class declares `push_category` (see NotificationPayloadBase).
# ---------------------------------------------------------------------------

# Categories the in-game inbox filters by. Every persistable payload belongs to one.
InboxCategory = Literal["projects", "market", "events", "achievements", "tutorials"]

# Categories a player can turn push notifications on or off for: the inbox categories plus
# push-only ones. Preferences are per player and applied on the server, before a push is sent.
PushCategory = Literal[InboxCategory, "chat", "quiz"]


class NotificationPayloadBase(BaseModel):
    """
    Base for every notification payload.

    Each subclass must set `push_category`: the category whose preference decides whether the
    payload is pushed. `None` marks a system push that is always delivered and that players cannot
    turn off. Leaving it out raises at class definition, so a new payload cannot be added without
    deciding its category.

    Inbox payloads declare it as `ClassVar[InboxCategory]` and push-only ones as
    `ClassVar[PushCategory | None]`. The base declares no type for it, because the type checker
    treats class variables as invariant and would reject the narrower inbox type.
    """

    @classmethod
    def __pydantic_init_subclass__(cls, **kwargs: Any) -> None:
        """Reject subclasses that do not declare a push category."""
        super().__pydantic_init_subclass__(**kwargs)
        if not hasattr(cls, "push_category"):
            raise TypeError(f"{cls.__name__} must declare `push_category` (a PushCategory, or None)")


class ConstructionFinishedPayload(NotificationPayloadBase):
    type: Literal["construction_finished"] = "construction_finished"
    push_category: ClassVar[InboxCategory] = "projects"
    project_type: ProjectType
    level: int | None = None  # None for non-levelable facilities


class TechnologyResearchedPayload(NotificationPayloadBase):
    type: Literal["technology_researched"] = "technology_researched"
    push_category: ClassVar[InboxCategory] = "projects"
    technology_type: TechnologyType
    new_level: int


class FacilityDecommissionedPayload(NotificationPayloadBase):
    type: Literal["facility_decommissioned"] = "facility_decommissioned"
    push_category: ClassVar[InboxCategory] = "projects"
    facility_type: FacilityType
    dismantle_cost: float


class FacilityDestroyedPayload(NotificationPayloadBase):
    type: Literal["facility_destroyed"] = "facility_destroyed"
    push_category: ClassVar[InboxCategory] = "events"
    facility_type: FacilityType
    event_key: ClimateEventType
    cleanup_cost: float


class EmergencyFacilityCreatedPayload(NotificationPayloadBase):
    type: Literal["emergency_facility_created"] = "emergency_facility_created"
    push_category: ClassVar[InboxCategory] = "projects"
    facility_type: FacilityType


class ClimateEventPayload(NotificationPayloadBase):
    type: Literal["climate_event"] = "climate_event"
    push_category: ClassVar[InboxCategory] = "events"
    event_key: ClimateEventType
    duration_days: int
    cost_per_hour: float


class ResourceSoldPayload(NotificationPayloadBase):
    type: Literal["resource_sold"] = "resource_sold"
    push_category: ClassVar[InboxCategory] = "market"
    buyer_username: str
    resource: Fuel
    quantity_kg: float
    total_price: float


class ShipmentArrivedPayload(NotificationPayloadBase):
    type: Literal["shipment_arrived"] = "shipment_arrived"
    push_category: ClassVar[InboxCategory] = "market"
    resource: str
    quantity_kg: float
    stored_kg: float
    warehouse_full: bool


class NetworkExpelledPayload(NotificationPayloadBase):
    type: Literal["network_expelled"] = "network_expelled"
    push_category: ClassVar[InboxCategory] = "market"
    network_name: str


class NetworkOverdraftWarningPayload(NotificationPayloadBase):
    type: Literal["network_overdraft_warning"] = "network_overdraft_warning"
    push_category: ClassVar[InboxCategory] = "market"
    network_name: str
    overdraft_pct: float  # current money as a percentage of max overdraft (e.g. 0.6 = 60%)


class AchievementUnlockPayload(NotificationPayloadBase):
    """One-shot achievement unlocked by constructing a specific facility."""

    type: Literal["achievement_unlock"] = "achievement_unlock"
    push_category: ClassVar[InboxCategory] = "achievements"
    achievement_key: Literal["laboratory", "warehouse", "storage_facilities"]
    xp: int


class TutorialPushNotificationsPayload(NotificationPayloadBase):
    """Tutorial notification encouraging the player to enable browser push notifications."""

    type: Literal["tutorial_push_notifications"] = "tutorial_push_notifications"
    push_category: ClassVar[InboxCategory] = "tutorials"


class TutorialDailyQuizPayload(NotificationPayloadBase):
    """Tutorial notification informing the player that a daily quiz exists."""

    type: Literal["tutorial_daily_quiz"] = "tutorial_daily_quiz"
    push_category: ClassVar[InboxCategory] = "tutorials"


class TutorialQuizPushNotificationsPayload(NotificationPayloadBase):
    """Tutorial notification encouraging the player to enable push notifications for the quiz."""

    type: Literal["tutorial_quiz_push_notifications"] = "tutorial_quiz_push_notifications"
    push_category: ClassVar[InboxCategory] = "tutorials"


class ChatMessagePayload(NotificationPayloadBase):
    type: Literal["chat_message"] = "chat_message"
    push_category: ClassVar[PushCategory | None] = "chat"
    sender_username: str
    message: str
    chat_id: int


class PushNotificationTestPayload(NotificationPayloadBase):
    """Dummy notification used exclusively for end-to-end push notification testing."""

    type: Literal["push_notification_test"] = "push_notification_test"
    push_category: ClassVar[PushCategory | None] = None


class QuizReminderPayload(NotificationPayloadBase):
    """Push-only reminder that a new daily quiz is available."""

    type: Literal["quiz_reminder"] = "quiz_reminder"
    push_category: ClassVar[PushCategory | None] = "quiz"


# ---------------------------------------------------------------------------
# Achievement milestone payload — discriminated union on achievement_key.
# All variants share type: Literal["achievement_milestone"].
# ---------------------------------------------------------------------------


class AchievementMilestonePowerConsumptionPayload(NotificationPayloadBase):
    type: Literal["achievement_milestone"] = "achievement_milestone"
    push_category: ClassVar[InboxCategory] = "achievements"
    achievement_key: Literal["power_consumption"]
    comparison_key: Literal[
        "village-in-europe",
        "city-of-basel",
        "switzerland",
        "japan",
        "world-population",
    ]
    threshold: float
    xp: int


class AchievementMilestoneEnergyStoragePayload(NotificationPayloadBase):
    type: Literal["achievement_milestone"] = "achievement_milestone"
    push_category: ClassVar[InboxCategory] = "achievements"
    achievement_key: Literal["energy_storage"]
    comparison_key: Literal[
        "zurich-for-a-day",
        "switzerland-for-a-day",
        "switzerland-for-a-month",
    ]
    threshold: float
    xp: int


class AchievementMilestoneBasePayload(NotificationPayloadBase):
    """Milestone achievement without a real-world comparison."""

    type: Literal["achievement_milestone"] = "achievement_milestone"
    push_category: ClassVar[InboxCategory] = "achievements"
    achievement_key: Literal[
        "mineral_extraction",
        "network_import",
        "network_export",
        "network",
        "technology",
        "trading_export",
        "trading_import",
    ]
    threshold: float
    xp: int


AchievementMilestonePayload = Annotated[
    Union[
        AchievementMilestonePowerConsumptionPayload,
        AchievementMilestoneEnergyStoragePayload,
        AchievementMilestoneBasePayload,
    ],
    Field(discriminator="achievement_key"),
]


# ---------------------------------------------------------------------------
# Discriminated union — register every payload variant here.
# Adding a new *Payload class above without adding it to this union means
# it will never be reachable; no error will be raised.
# ---------------------------------------------------------------------------

# Payloads that create a persistent Notification record (the in-game inbox).
PersistableNotificationPayload = Union[
    ConstructionFinishedPayload,
    TechnologyResearchedPayload,
    FacilityDecommissionedPayload,
    FacilityDestroyedPayload,
    EmergencyFacilityCreatedPayload,
    ClimateEventPayload,
    ResourceSoldPayload,
    ShipmentArrivedPayload,
    NetworkExpelledPayload,
    NetworkOverdraftWarningPayload,
    AchievementMilestonePowerConsumptionPayload,
    AchievementMilestoneEnergyStoragePayload,
    AchievementMilestoneBasePayload,
    AchievementUnlockPayload,
    TutorialPushNotificationsPayload,
    TutorialDailyQuizPayload,
    TutorialQuizPushNotificationsPayload,
]

# Payloads that only trigger a browser push — no inbox entry.
PushOnlyPayload = Union[
    ChatMessagePayload,
    PushNotificationTestPayload,
    QuizReminderPayload,
]

# Full union — used by the service worker / push text generation.
NotificationPayload = Union[PersistableNotificationPayload, PushOnlyPayload]

_payload_adapter = TypeAdapter(NotificationPayload)
_persistable_payload_adapter = TypeAdapter(PersistableNotificationPayload)


# ---------------------------------------------------------------------------
# Response schemas
# ---------------------------------------------------------------------------


class NotificationOut(BaseModel):
    id: int
    time: datetime
    read: bool
    flagged: bool
    archived: bool
    category: InboxCategory
    payload: PersistableNotificationPayload

    @classmethod
    def from_notification(cls, n: Notification) -> NotificationOut | None:
        """Convert a DB Notification to its API representation.

        Returns None (and silently skips the notification) if the stored
        payload does not match its declared type — which can happen when a
        notification was created by an older code version before a payload
        schema change. The GET /notifications endpoint filters out Nones so
        one malformed notification does not block the rest.
        """
        try:
            payload = _persistable_payload_adapter.validate_python({**n.payload, "type": n.type})
        except ValidationError:
            return None
        return cls(
            id=n.id,
            time=n.time,
            read=n.read,
            flagged=n.flagged,
            archived=n.archived,
            category=payload.push_category,
            payload=payload,
        )


class NotificationListOut(BaseModel):
    notifications: list[NotificationOut]


# ---------------------------------------------------------------------------
# Patch schema
# ---------------------------------------------------------------------------


class NotificationPatchIn(BaseModel):
    read: bool | None = None
    flagged: bool | None = None
    archived: bool | None = None


# ---------------------------------------------------------------------------
# Subscription preferences
# ---------------------------------------------------------------------------


class NotificationFeedSubscriptionsOut(BaseModel):
    resource_market_bid: bool
    network_join_leave: bool


class NotificationFeedSubscriptionsIn(BaseModel):
    resource_market_bid: bool | None = None
    network_join_leave: bool | None = None
