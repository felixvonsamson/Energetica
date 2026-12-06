"""Contains the classes that define the players and networks."""

from __future__ import annotations

import asyncio
import json
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from enum import StrEnum
from functools import cached_property
from typing import TYPE_CHECKING, Any, Iterable
from urllib.parse import urlparse

from pywebpush import WebPushException, webpush

from energetica.freeplay.config.achievements import achievements
from energetica.freeplay.database import DBModel
from energetica.freeplay.database.active_facility import ActiveFacility
from energetica.freeplay.database.engine_data.capacity_data import CapacityData
from energetica.freeplay.database.engine_data.circular_buffer_player import CircularBufferPlayer
from energetica.freeplay.database.engine_data.cumulative_emissions_data import CumulativeEmissionsData
from energetica.freeplay.database.messages import Chat, Notification
from energetica.freeplay.database.network_prices import NetworkPrices
from energetica.freeplay.database.ongoing_project import OngoingProject
from energetica.freeplay.database.ongoing_shipment import OngoingShipment
from energetica.freeplay.enums import (
    ExtractionFacilityType,
    Fuel,
    FunctionalFacilityType,
    PowerFacilityType,
    ProjectStatus,
    ProjectType,
    RenewableFacilityType,
    StorageFacilityType,
    TechnologyType,
    WindFacilityType,
    WorkerType,
)
from energetica.freeplay.globals import engine
from energetica.freeplay.schemas.achievements import AchievementMilestoneOut, AchievementOut, AchievementUnlockOut
from energetica.freeplay.schemas.browser_notifications import Subscription
from energetica.freeplay.schemas.electricity_markets import AskType, BidType
from energetica.freeplay.schemas.notifications import (
    AchievementMilestoneBasePayload,
    AchievementMilestoneEnergyStoragePayload,
    AchievementMilestonePowerConsumptionPayload,
    AchievementUnlockPayload,
    NotificationPayload,
    PersistableNotificationPayload,
    PushCategory,
    PushOnlyPayload,
)
from energetica.freeplay.technology_effects import (
    package_available_technologies,
    package_extraction_facilities,
    package_functional_facilities,
    package_power_facilities,
    package_storage_facilities,
)
from energetica.sim.facility_statuses import ConsumptionStatus, ProductionStatus, RenewableStatus

# Web push delivery is a blocking network round-trip. It must never sit on a request handler or
# game-tick critical path, so the actual webpush() calls are dispatched to this background pool
# (fire-and-forget, best-effort). See issue #763. The per-request timeout below bounds how long a
# single hung push service can occupy a worker (and bounds interpreter shutdown, since the pool is
# joined at exit).
_PUSH_TIMEOUT_SECONDS = 5
_PUSH_EXECUTOR = ThreadPoolExecutor(max_workers=16, thread_name_prefix="webpush")

if TYPE_CHECKING:
    from collections.abc import Iterator

    from energetica.freeplay.database.map.hex_tile import HexTile
    from energetica.freeplay.database.network import Network


@dataclass
# TODO (Felix): add @dataclass(eq=False) on all classes
class Player(DBModel):
    """Class that stores a settled account's game data.

    ``Player`` is now the sole per-instance identity object (there is no separate ``User`` — see
    ADR-0004): it only exists for an account that has actually settled, carrying ``account_id`` as
    the foreign key back to the lobby-owned ``Account``. A facilitator, who never settles, has no
    per-instance object at all; every facilitator/player authority check asks the lobby service
    instead.
    """

    username: str
    account_id: int
    tile: HexTile

    last_connection: datetime | None = None
    created_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))

    # inactive: bool = False  # True if account is inactive
    show_chat_disclaimer: bool = True
    last_opened_chat_id: int = field(default_factory=lambda: engine.general_chat.id)
    muted_chat_ids: set[int] = field(default_factory=lambda: {engine.general_chat_id})

    network: Network | None = None

    # TODO (Felix): Modify the post__init__ of DBModel to store the following objects in engine or in the player
    projects_by_priority: dict[WorkerType, list[OngoingProject]] = field(
        default_factory=lambda: {worker_type: [] for worker_type in WorkerType},
    )

    @property
    def constructions_by_priority(self) -> list[OngoingProject]:
        """Return the constructions by priority."""
        return self.projects_by_priority[WorkerType.CONSTRUCTION]

    @property
    def researches_by_priority(self) -> list[OngoingProject]:
        """Return the researches by priority."""
        return self.projects_by_priority[WorkerType.RESEARCH]

    @property
    def notifications(self) -> list[Notification]:
        """Return the notifications of the player."""
        return list(Notification.filter_by(player=self))

    network_prices: NetworkPrices = field(default_factory=NetworkPrices)
    rolling_history: CircularBufferPlayer = field(default_factory=CircularBufferPlayer)
    capacities: CapacityData = field(default_factory=CapacityData)
    cumul_emissions: CumulativeEmissionsData = field(default_factory=CumulativeEmissionsData)

    # Facility statuses (updated each tick after market resolution)
    renewable_statuses: dict[RenewableFacilityType, RenewableStatus] = field(default_factory=dict)
    production_statuses: dict[AskType, ProductionStatus] = field(default_factory=dict)
    consumption_statuses: dict[BidType, ConsumptionStatus] = field(default_factory=dict)

    achievements: dict[str, int] = field(
        default_factory=lambda: {
            "power_consumption": 0,
            "energy_storage": 0,
            "mineral_extraction": 0,
            "network_import": 0,
            "network_export": 0,
            "technology": 0,
            "trading_export": 0,
            "trading_import": 0,
            "network": 0,
            "laboratory": 0,
            "warehouse": 0,
            "storage_facilities": 0,
        },
    )

    # TODO(mglst): create a custom class for this - some fields are not floats
    progression_metrics: dict[str, float] = field(
        default_factory=lambda: {
            "xp": 0,
            "operating_income": 0,
            "max_power_consumption": 0,
            "max_energy_stored": 0,
            "extracted_resources": 0,
            "bought_resources": 0,
            "sold_resources": 0,
            "total_technologies": 0,
            "total_projects": 0,
            "imported_energy": 0,
            "exported_energy": 0,
            "captured_co2": 0,
            "quiz_answers_total": 0,
        },
    )

    # True while player money is below 50% of their max overdraft (within a network).
    # Reset when they recover or leave the network, so each new dip triggers one warning.
    overdraft_warning_sent: bool = False

    # Browser push notification subscriptions (push subscription objects)
    push_subscriptions: list[Subscription] = field(default_factory=list)
    # Push categories the player turned off. Applies to all their devices. Stored as the disabled
    # set so a newly added category starts enabled with no migration.
    disabled_push_categories: set[PushCategory] = field(default_factory=set)
    # Server-side feed subscriptions: opt-in to specific notification streams.
    # Controls whether the backend generates notifications for these events.
    notification_feed_subscriptions: dict = field(
        default_factory=lambda: {
            "resource_market_bid": False,
            "network_join_leave": False,
        }
    )
    dispatched_tutorials: list[str] = field(default_factory=list)
    socketio_clients: list[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        """Post initialization method for Player."""
        super().__post_init__()
        self.network_prices.init_prices_with_randomness(self)

    def __setstate__(self, state: dict) -> None:
        """Called when unpickling - handle backward compatibility for new fields."""
        # Restore the object's state
        self.__dict__.update(state)

        # Backward compatibility: Initialize new fields for old Player objects loaded from pickle
        if not hasattr(self, "last_connection"):
            self.last_connection = None
        if not hasattr(self, "renewable_statuses"):
            self.renewable_statuses = {}
        if not hasattr(self, "production_statuses"):
            self.production_statuses = {}
        if not hasattr(self, "consumption_statuses"):
            self.consumption_statuses = {}
        if not hasattr(self, "notification_feed_subscriptions"):
            self.notification_feed_subscriptions = {
                "resource_market_bid": False,
                "network_join_leave": False,
            }
        if not hasattr(self, "push_subscriptions"):
            self.push_subscriptions = []
        if not hasattr(self, "disabled_push_categories"):
            self.disabled_push_categories = set()
        if not hasattr(self, "overdraft_warning_sent"):
            self.overdraft_warning_sent = False
        if not hasattr(self, "created_at"):
            self.created_at = datetime.now(timezone.utc) - timedelta(days=365)
        if not hasattr(self, "dispatched_tutorials"):
            self.dispatched_tutorials = []
        self.progression_metrics.setdefault("quiz_answers_total", 0)
        # Migrate old notification_opt_ins field
        if hasattr(self, "notification_opt_ins"):
            del self.__dict__["notification_opt_ins"]
        self.__dict__.pop("notification_preferences", None)

    def __hash__(self) -> int:
        """Return the hash of the player's id."""
        return hash(self.id)

    def get_level(self, functional_facility_or_technology: ProjectType) -> int:
        """Return the technology or functional facility level of the player."""
        if isinstance(functional_facility_or_technology, FunctionalFacilityType):
            return self.functional_facility_lvl[functional_facility_or_technology]
        if isinstance(functional_facility_or_technology, TechnologyType):
            return self.technology_lvl[functional_facility_or_technology]
        assert False, "Wrong requirement name"

    class NetworkGraphView(StrEnum):
        """Enum for the network graph view of the player."""

        BASIC = "basic"
        NORMAL = "normal"
        EXPERT = "expert"

    # misc :
    graph_view: str = NetworkGraphView.BASIC

    # resources :
    money: float = 25000
    resources: dict[Fuel, float] = field(default_factory=lambda: {fuel: 0 for fuel in Fuel})
    resources_on_sale: dict[Fuel, float] = field(default_factory=lambda: {fuel: 0 for fuel in Fuel})

    workers: dict[WorkerType, int] = field(
        default_factory=lambda: {
            WorkerType.CONSTRUCTION: 1,
            WorkerType.RESEARCH: 0,
        },
    )

    functional_facility_lvl: dict[FunctionalFacilityType, int] = field(
        default_factory=lambda: {
            FunctionalFacilityType.INDUSTRY: 1,
            FunctionalFacilityType.LABORATORY: 0,
            FunctionalFacilityType.WAREHOUSE: 0,
            FunctionalFacilityType.CARBON_CAPTURE: 0,
        },
    )

    technology_lvl: dict[TechnologyType, int] = field(
        default_factory=lambda: {tech: 0 for tech in TechnologyType},
    )

    @property
    def config(self) -> dict:
        """Return the player's configuration."""
        return engine.config[self]

    @cached_property
    def power_facilities_data(self) -> list:
        """Cached property that stores the power facilities data of a player."""
        return package_power_facilities(self)

    @cached_property
    def storage_facilities_data(self) -> list:
        """Cached property that stores the storage facilities data of a player."""
        return package_storage_facilities(self)

    @cached_property
    def extraction_facilities_data(self) -> list:
        """Cached property that stores the extraction facilities data of a player."""
        return package_extraction_facilities(self)

    @cached_property
    def functional_facilities_data(self) -> list:
        """Cached property that stores the functional facilities data of a player."""
        return package_functional_facilities(self)

    @cached_property
    def technologies_data(self) -> list:
        """Cached property that stores the technologies data of a player."""
        return package_available_technologies(self)

    @property
    def is_in_network(self) -> bool:
        """Return True if the player is in a network."""
        return self.network is not None

    def change_graph_view(self, view: NetworkGraphView) -> None:
        """Set the network graph view of the player (basic/normal/expert)."""
        self.graph_view = view

    def available_workers(self, worker_type: WorkerType) -> int:
        """Return the number of available workers depending on the project type."""
        occupied_workers = OngoingProject.count_when(player=self, worker_type=worker_type, status=ProjectStatus.ONGOING)
        return self.workers[worker_type] - occupied_workers

    def package_chat_messages(self, chat: Chat) -> list[dict]:
        """Package the last 20 messages of a chat."""
        messages_list = [
            {
                "time": message.timestamp.isoformat(),
                "player_id": message.player.id,
                "text": message.text,
            }
            for message in chat.messages[-20:]
        ]
        return messages_list

    def unread_chat_count(self) -> int:
        """Return the number of unread chats."""
        return Chat.count(
            condition=lambda chat: self in chat.participants and chat.unread_messages_count_for_player(self) > 0,
        )

    def package_chats(self) -> dict:
        """Package chats for the iOS frontend."""
        # TODO: unify the two package_chat methods
        return {
            chat.id: {
                "id": chat.id,
                "name": chat.name,  # can be None
                "participants": [player.id for player in chat.participants],
                "older_messages_exist": len(chat.messages) > 20,
                "messages": [message.package() for message in chat.messages[-20:]],
            }
            for chat in Chat.filter(lambda chat: self in chat.participants)
        }

    def delete_notification(self, notification: Notification) -> None:
        """Delete a notification."""
        if notification.player != self:
            return
        notification.delete()
        # TODO(mglst): see TODO below for `notifications_read`
        self.invalidate_queries(["notifications"])

    def notifications_read(self) -> None:
        """Mark all notifications as read."""
        for notification in self.unread_notifications():
            notification.read = True
        # TODO(mglst): note that this forces _all_ notification data to be sent. We could do this more strategically,
        # and only invalidate notifications that were unread, since they're the only ones for which data has changed.
        # This would require implementing a GET for individual notification IDs, which currently does not exist
        self.invalidate_queries(["notifications"])

    def unread_notifications(self) -> list[Notification]:
        """Return all unread notifications."""
        return list(filter(lambda notification: not notification.read, self.notifications))

    def get_lvls(self) -> dict[FunctionalFacilityType | TechnologyType, int]:
        """Return the levels of functional facilities and technologies of a player."""
        return self.technology_lvl | self.functional_facility_lvl

    def emit(self, event: str, *args: Any) -> None:
        """Emit a socketio event to the player's clients."""
        # Late import: MAIN_EVENT_LOOP is the serving loop, bound in the lifespan after this module
        # is imported. Reading it at call time (not a module-level snapshot) gets the live loop.
        from energetica.freeplay.globals import MAIN_EVENT_LOOP

        for sid in self.socketio_clients:
            asyncio.run_coroutine_threadsafe(engine.socketio.emit(event, *args, to=sid), MAIN_EVENT_LOOP)

    def invalidate_queries(self, *query_keys: list[str | int]) -> None:
        """
        Invalidate React Query caches on the frontend.

        Tells the frontend that specific query caches are stale and should be refetched.
        Query keys must match those defined in frontend/apps/freeplay/src/lib/query-client.ts

        Args:
            query_keys: One or more query keys to invalidate.
                       Each key is a list of strings and/or integers.

        Examples:
            player.invalidate_queries(["chats"])
            player.invalidate_queries(["resource-market", "asks"])
            player.invalidate_queries(["chats"], ["chats", chat_id, "messages"])  # With integer ID
            player.invalidate_queries(["chats"], ["auth", "me"])  # Multiple queries
        """
        self.emit("invalidate", {"queries": list(query_keys)})

    def send_new_data(self, new_values: Any) -> None:
        """Send the new data to the player's clients."""
        construction_updates = self.get_construction_updates()
        shipment_updates = self.get_shipment_updates()
        self.emit(
            "new_values",
            {
                "total_t": engine.total_t,
                "chart_values": new_values,
                "climate_values": engine.current_climate_data.get_last_data(),
                "cumulative_emissions": self.cumul_emissions.get_all(),
                "money": self.money,
                "construction_updates": construction_updates,
                "shipment_updates": shipment_updates,
            },
        )

    def get_construction_updates(self) -> dict:
        """
        Return a dictionary of the constructions for which the progress speed has changed.

        For each of these constructions, the dictionary contains the new speed and the new end_tick.
        """
        player_constructions: Iterator[OngoingProject] = OngoingProject.filter_by(
            player=self,
            status=ProjectStatus.ONGOING,
        )
        construction_speeds: dict = {}
        for construction in player_constructions:
            new_speed = construction.updated_speed()
            if new_speed is not None:
                construction_speeds[construction.id] = {
                    "speed": new_speed,
                    "end_tick": construction.end_tick_or_ticks_passed,
                }
        return construction_speeds

    def get_shipment_updates(self) -> dict:
        """
        Return a dictionary of the shipments for which the progress speed has changed.

        For each of these shipments, the dictionary contains the new speed and the new arrival_tick.
        """
        player_shipments: Iterator[OngoingShipment] = OngoingShipment.filter_by(player=self)
        shipment_speeds: dict = {}
        for shipment in player_shipments:
            new_speed = shipment.updated_speed()
            if new_speed is not None:
                shipment_speeds[shipment.id] = {
                    "speed": new_speed,
                    "arrival_tick": shipment.arrival_tick,
                }
        return shipment_speeds

    def notify_subscription(self, subscription: Subscription, payload: NotificationPayload) -> None:
        """Queue a push notification to a single subscription for background delivery.

        The blocking webpush() round-trip is dispatched to a background thread pool so it never
        delays the caller (request handler or game tick). Delivery is fire-and-forget and
        best-effort. See issue #763.

        During replay/re-simulation (engine.serve_local) there is no live client to receive the
        push, and the stored subscriptions belong to a different VAPID keypair, so every send would
        fail with a credentials mismatch and flood the console. Skip delivery entirely. See #701.
        """
        if engine.serve_local:
            return
        notification_data = {
            "type": payload.type,
            "payload": payload.model_dump(exclude={"type"}),
        }
        parsed = urlparse(subscription.endpoint)
        audience = f"{parsed.scheme}://{parsed.netloc}"
        _PUSH_EXECUTOR.submit(self._deliver_push, subscription, notification_data, audience)

    def _deliver_push(self, subscription: Subscription, notification_data: dict[str, Any], audience: str) -> None:
        """Perform the blocking webpush delivery. Runs in a background thread; best-effort."""
        try:
            webpush(
                subscription_info=subscription.model_dump(),
                data=json.dumps(notification_data),
                vapid_private_key=engine.VAPID_PRIVATE_KEY,
                vapid_claims={"aud": audience, "sub": "mailto:energetica.game@gmail.com"},
                timeout=_PUSH_TIMEOUT_SECONDS,
            )
        except WebPushException as ex:
            if ex.response is not None and ex.response.status_code == 410:
                # Subscription has expired or been revoked — remove it.
                # Thread-safety: this runs on a background worker, while the subscription router
                # (browser_notifications.py) appends/removes on the same list from request threads.
                # All mutations are single, individually-atomic list ops (remove guarded by the
                # except below; the router uses bare append / remove+except), so they are safe
                # under the GIL with no lock. push_subscriptions is part of the pickled Player
                # state, so a per-instance Lock is not an option. If a non-atomic check-then-mutate
                # sequence on this list is ever introduced, it must be synchronised explicitly.
                try:
                    self.push_subscriptions.remove(subscription)
                except ValueError:
                    pass
            else:
                engine.warn(f"Failed to send notification: {repr(ex)}")
        except Exception as ex:  # noqa: BLE001
            # Push delivery is best-effort: any transport/library failure (DNS, TCP, TLS, timeout,
            # library bug, ...) must not surface. notify() runs from inside game logic such as
            # complete_project, where a raise would leave player state half-finished (project
            # deleted, ActiveFacility never created). See issues #753 and #763.
            engine.warn(f"Failed to send notification: {repr(ex)}")

    def notify(self, payload: PersistableNotificationPayload) -> None:
        """
        Create a notification.

        This has three effects:
        1. It creates a new notification object in the database.
        2. It emits a socketio "invalidate" event to the player's active web clients.
        3. It sends the notification using webpush to the player's subscribed browser(s).
        """
        from energetica.freeplay.globals import MAIN_EVENT_LOOP  # serving loop, bound in the lifespan

        payload_dict = payload.model_dump(exclude={"type"})
        Notification(type=payload.type, payload=payload_dict, player=self)
        # Real-time invalidation
        for sid in self.socketio_clients:
            asyncio.run_coroutine_threadsafe(
                engine.socketio.emit("invalidate", {"queries": [["notifications"]]}, to=sid), MAIN_EVENT_LOOP
            )
        self._push(payload)

    def push_only(self, payload: PushOnlyPayload) -> None:
        """Send a browser push notification without creating an inbox entry."""
        self._push(payload)

    def receives_push(self, category: PushCategory | None) -> bool:
        """Whether a push of this category reaches the player: they have a subscription and have not turned it off."""
        return bool(self.push_subscriptions) and category not in self.disabled_push_categories

    def set_push_category_enabled(self, category: PushCategory, enabled: bool) -> None:
        """Turn pushes of one category on or off, on all the player's devices."""
        if enabled:
            self.disabled_push_categories.discard(category)
        else:
            self.disabled_push_categories.add(category)

    def _push(self, payload: NotificationPayload) -> None:
        """Send `payload` to all the player's subscriptions, unless they turned off its category."""
        if not self.receives_push(payload.push_category):
            return
        for subscription in list(self.push_subscriptions):
            self.notify_subscription(subscription, payload)

    def send_worker_info(self) -> None:
        """Send the number of available construction and lab workers to the player's clients."""
        from energetica.freeplay.schemas.players import WorkersOut

        # Use the same schema as the API endpoint to avoid duplication
        data = WorkersOut.from_player(self).model_dump()
        self.emit("worker_info", data)

    def calculate_produced_co2(self) -> float:
        """Calculate the gross CO2 the player produced, in kg.

        The positive categories of the cumulative emissions are the emitting facilities; negative
        categories are sinks (capture). Gross produced sums only the positive ones, so the recap can
        show produced and captured un-netted (ADR-0005) rather than only the collapsed net figure.
        """
        cumulative_emissions = self.cumul_emissions.get_all()
        return sum(value for value in cumulative_emissions.values() if value > 0)

    def calculate_net_emissions(self) -> float:
        """Calculate the net emissions of the player."""
        cumulative_emissions = self.cumul_emissions.get_all()
        net_emissions: float = 0
        for value in cumulative_emissions.values():
            net_emissions += value
        return net_emissions

    def _notify_milestone(self, achievement_key: str, milestone: dict) -> None:
        if achievement_key == "power_consumption":
            payload: NotificationPayload = AchievementMilestonePowerConsumptionPayload(
                achievement_key="power_consumption",
                comparison_key=milestone["comparison_key"],
                threshold=milestone["threshold"],
                xp=milestone["xp"],
            )
        elif achievement_key == "energy_storage":
            payload = AchievementMilestoneEnergyStoragePayload(
                achievement_key="energy_storage",
                comparison_key=milestone["comparison_key"],
                threshold=milestone["threshold"],
                xp=milestone["xp"],
            )
        else:
            payload = AchievementMilestoneBasePayload(
                achievement_key=achievement_key,  # type: ignore[arg-type]
                threshold=milestone["threshold"],
                xp=milestone["xp"],
            )
        self.notify(payload)

    def check_continuous_achievements(self) -> None:
        """Check for player achievements that are linked to values that are updated every tick."""
        for achievement in [
            "power_consumption",
            "energy_storage",
            "mineral_extraction",
            "network_import",
            "network_export",
            "network",
        ]:
            current_lvl = self.achievements[achievement]
            achievement_data = achievements[achievement]
            if current_lvl >= len(achievement_data["milestones"]):
                continue
            milestone = achievement_data["milestones"][current_lvl]
            if self.progression_metrics[achievement_data["metric"]] >= milestone["threshold"]:
                self.achievements[achievement] += 1
                self.progression_metrics["xp"] += milestone["xp"]
                self._notify_milestone(achievement, milestone)
                self.invalidate_queries(["auth", "me"])

    def check_construction_achievements(self, construction_name: str) -> None:
        """Check for player achievements that may be unlocked by a construction."""
        for achievement in ["laboratory", "warehouse", "storage_facilities"]:
            if not self.achievements[achievement] and construction_name in achievements[achievement]["unlocked_with"]:
                self.achievements[achievement] = 1
                self.progression_metrics["xp"] += achievements[achievement]["xp"]
                self.notify(
                    AchievementUnlockPayload(
                        achievement_key=achievement,  # type: ignore[arg-type]
                        xp=achievements[achievement]["xp"],
                    )
                )
                self.invalidate_queries(["auth", "me"])

    def check_technology_achievement(self) -> None:
        """Check for technology achievement."""
        current_lvl = self.achievements["technology"]
        achievement_data = achievements["technology"]
        if current_lvl >= len(achievement_data["milestones"]):
            return
        milestone = achievement_data["milestones"][current_lvl]
        if self.progression_metrics[achievement_data["metric"]] >= milestone["threshold"]:
            self.achievements["technology"] += 1
            self.progression_metrics["xp"] += milestone["xp"]
            self._notify_milestone("technology", milestone)
            self.invalidate_queries(["auth", "me"])

    def check_trading_achievement(self) -> None:
        """Check for trading achievement."""
        for achievement in ["trading_export", "trading_import"]:
            current_lvl = self.achievements[achievement]
            achievement_data = achievements[achievement]
            if current_lvl >= len(achievement_data["milestones"]):
                continue
            milestone = achievement_data["milestones"][current_lvl]
            if self.progression_metrics[achievement_data["metric"]] >= milestone["threshold"]:
                self.achievements[achievement] += 1
                self.progression_metrics["xp"] += milestone["xp"]
                self._notify_milestone(achievement, milestone)

    def package_upcoming_achievements(self) -> list[AchievementOut]:
        """Package the progress information for the upcoming achievements."""
        upcoming_achievements: list[AchievementOut] = []
        for achievement_id, achievement_data in achievements.items():
            requirements_met = all(self.achievements[requirement] for requirement in achievement_data["requirements"])
            if not requirements_met:
                continue
            if achievement_id in ["laboratory", "warehouse", "storage_facilities"]:
                if not self.achievements[achievement_id]:
                    achievement = AchievementUnlockOut(
                        type="unlock",
                        id=achievement_id,
                        reward=achievement_data["xp"],
                        objective=1,
                        status=0,
                    )
                    upcoming_achievements.append(achievement)
            else:
                current_lvl = self.achievements[achievement_id]
                if current_lvl < len(achievement_data["milestones"]):
                    milestone = achievement_data["milestones"][current_lvl]
                    status = self.progression_metrics[achievement_data["metric"]]
                    achievement = AchievementMilestoneOut(
                        type="milestone",
                        id=achievement_id,
                        level=current_lvl + 1,
                        reward=milestone["xp"],
                        objective=milestone["threshold"],
                        status=round(status),
                    )
                    upcoming_achievements.append(achievement)
        return upcoming_achievements

    def __repr__(self) -> str:
        """Return the player's username as a string for debugging."""
        return f"<Player {self.id} '{self.username}'>"

    def package(self) -> dict:
        """Package select attributes of self to a dictionary."""
        return (
            {
                "id": self.id,
                "username": self.username,
            }
            | ({"network_id": self.network.id} if self.network is not None else {})
            | ({"cell_id": self.tile.id})
        )

    # TODO(mglst): this method should be deprecated
    @staticmethod
    def package_all() -> dict[int, dict]:
        """Package data for all players."""
        return {player.id: player.package() for player in Player.all()}

    def package_shipments(self) -> dict[int, dict]:
        """Package the player's ongoing shipments."""
        return {
            shipment.id: {
                k: getattr(shipment, k)
                for k in [
                    "id",
                    "resource",
                    "quantity",
                    "arrival_tick",
                    "duration",
                ]
            }
            for shipment in OngoingShipment.filter_by(player=self)
        }

    def package_construction_queue(self) -> list:
        """Package the player's construction queue (list of construction_ids)."""
        return self.constructions_by_priority

    @property
    def power_facilities(self) -> Iterable[ActiveFacility]:
        return ActiveFacility.filter(
            lambda active_facility: (
                active_facility.player == self and isinstance(active_facility.facility_type, PowerFacilityType)
            ),
        )

    @property
    def storage_facilities(self) -> Iterable[ActiveFacility]:
        return ActiveFacility.filter(
            lambda active_facility: (
                active_facility.player == self and isinstance(active_facility.facility_type, StorageFacilityType)
            ),
        )

    @property
    def extraction_facilities(self) -> Iterable[ActiveFacility]:
        return ActiveFacility.filter(
            lambda active_facility: (
                active_facility.player == self and isinstance(active_facility.facility_type, ExtractionFacilityType)
            ),
        )

    def package_active_facilities(self) -> dict[str, dict[int, dict[str, Any]]]:
        """
        Package the player's active facilities.

        This function is deprecated and superseded by PowerFacilityOut in energetica/freeplay/schemas/facilities.py
        """
        return {
            "power_facilities": self.package_active_power_facilities(),
            "storage_facilities": self.package_active_storage_facilities(),
            "extraction_facilities": self.package_active_extraction_facilities(),
        }

    def package_active_power_facilities(self) -> dict:
        """Package the player's active power facilities."""
        active_power_facilities = [
            active_facility
            for active_facility in ActiveFacility.filter_by(player=self)
            if isinstance(active_facility.facility_type, PowerFacilityType)
        ]
        power_facility_groups: dict[str, list[ActiveFacility]] = defaultdict(list)
        for power_facility in active_power_facilities:
            power_facility_groups[power_facility.facility_type].append(power_facility)
        return {
            "summary": {
                group_name: {
                    "display_name": engine.const_config["assets"][group_name]["name"],
                    "count": len(group),
                    "installed_cap": self.capacities[group_name]["power"],
                    "usage": sum(f.usage * f.max_power_generation for f in group)
                    / sum(f.max_power_generation for f in group),
                    "op_cost_per_tick": self.capacities[group_name]["O&M_cost"],
                    "remaining_lifespan": min(f.remaining_lifespan for f in group if f.remaining_lifespan is not None),
                    "upgrade_cost": sum(f.upgrade_cost for f in group if f.is_upgradable and f.upgrade_cost is not None)
                    if any(f.is_upgradable for f in group)
                    else None,
                    "dismantle_cost": sum(f.dismantle_cost for f in group),
                }
                | (
                    {"cut_out_speed_exceeded": any(f.cut_out_speed_exceeded for f in group)}
                    if isinstance(group_name, WindFacilityType)
                    else {}
                )
                for group_name, group in power_facility_groups.items()
            },
            "detail": {
                power_facility.id: {
                    "facility": power_facility.facility_type,
                    "display_name": power_facility.display_name,
                    "installed_cap": power_facility.max_power_generation,
                    "usage": power_facility.usage,
                    "op_cost_per_tick": power_facility.op_cost_per_tick,
                    "remaining_lifespan": power_facility.remaining_lifespan,
                    "upgrade_cost": power_facility.upgrade_cost,
                    "dismantle_cost": power_facility.dismantle_cost,
                }
                | (
                    {"cut_out_speed_exceeded": power_facility.cut_out_speed_exceeded}
                    if isinstance(power_facility.facility_type, WindFacilityType)
                    else {}
                )
                for power_facility in active_power_facilities
            },
        }

    def package_active_storage_facilities(self) -> dict:
        """Package active storage facilities."""
        capacities = self.capacities
        active_storage_facilities = [
            active_facility
            for active_facility in ActiveFacility.filter_by(player=self)
            if isinstance(active_facility.facility_type, StorageFacilityType)
        ]
        storage_facility_groups: dict[str, list[ActiveFacility]] = defaultdict(list)
        for storage_facility in active_storage_facilities:
            storage_facility_groups[storage_facility.facility_type].append(storage_facility)
        return {
            "summary": {
                group_name: {
                    "display_name": engine.const_config["assets"][group_name]["name"],
                    "count": len(group),
                    "storage_capacity": sum(f.storage_capacity for f in group),
                    "state_of_charge": group[0].state_of_charge,
                    "op_cost_per_tick": capacities[group_name]["O&M_cost"],
                    "efficiency": sum(f.efficiency * f.storage_capacity for f in group)
                    / sum(f.storage_capacity for f in group),
                    "remaining_lifespan": None
                    if all(f.decommissioning for f in group)
                    else min(f.remaining_lifespan for f in group if f.remaining_lifespan is not None),
                    "upgrade_cost": sum(f.upgrade_cost for f in group if f.is_upgradable and f.upgrade_cost is not None)
                    if any(f.is_upgradable for f in group)
                    else None,
                    "dismantle_cost": None
                    if all(f.decommissioning for f in group)
                    else sum(f.dismantle_cost for f in group if not f.decommissioning),
                }
                for group_name, group in storage_facility_groups.items()
            },
            "detail": {
                storage_facility.id: {
                    "facility": storage_facility.facility_type,
                    "display_name": storage_facility.display_name,
                    "storage_capacity": storage_facility.storage_capacity,
                    "state_of_charge": storage_facility.state_of_charge,
                    "op_cost_per_tick": storage_facility.op_cost_per_tick,
                    "efficiency": storage_facility.efficiency,
                    "remaining_lifespan": storage_facility.remaining_lifespan,
                    "upgrade_cost": None if storage_facility.decommissioning else storage_facility.upgrade_cost,
                    "dismantle_cost": None if storage_facility.decommissioning else storage_facility.dismantle_cost,
                }
                for storage_facility in active_storage_facilities
            },
        }

    def package_active_extraction_facilities(self) -> dict:
        """Package active extraction facilities."""
        capacities = self.capacities
        active_extraction_facilities: list[ActiveFacility] = [
            active_facility
            for active_facility in ActiveFacility.filter_by(player=self)
            if isinstance(active_facility.facility_type, ExtractionFacilityType)
        ]
        extraction_facility_groups: dict[str, list[ActiveFacility]] = defaultdict(list)
        for extraction_facility in active_extraction_facilities:
            extraction_facility_groups[extraction_facility.facility_type].append(extraction_facility)
        return {
            "summary": {
                group_name: {
                    "display_name": engine.const_config["assets"][group_name]["name"],
                    "count": len(group),
                    "extraction_rate": sum(f.extraction_rate for f in group),
                    "usage": sum(f.usage * f.extraction_rate for f in group) / sum(f.extraction_rate for f in group),
                    "op_cost_per_tick": capacities[group_name]["O&M_cost"],
                    "max_power_use": sum(f.max_power_use for f in group),
                    "remaining_lifespan": min(f.remaining_lifespan for f in group if f.remaining_lifespan is not None),
                    "upgrade_cost": sum(f.upgrade_cost for f in group if f.is_upgradable and f.upgrade_cost is not None)
                    if any(f.is_upgradable for f in group)
                    else None,
                    "dismantle_cost": sum(f.dismantle_cost for f in group),
                }
                for group_name, group in extraction_facility_groups.items()
            },
            "detail": {
                extraction_facility.id: {
                    "facility": extraction_facility.facility_type,
                    "display_name": extraction_facility.display_name,
                    "extraction_rate": extraction_facility.extraction_rate,
                    "usage": extraction_facility.usage,
                    "op_cost_per_tick": extraction_facility.op_cost_per_tick,
                    "max_power_use": extraction_facility.max_power_use,
                    "remaining_lifespan": extraction_facility.remaining_lifespan,
                    "upgrade_cost": extraction_facility.upgrade_cost,
                    "dismantle_cost": extraction_facility.dismantle_cost,
                }
                for extraction_facility in active_extraction_facilities
            },
        }

    def invalidate_recompute_and_dispatch_data_for_pages(
        self,
        *,
        power_facilities: bool = False,
        storage_facilities: bool = False,
        extraction_facilities: bool = False,
        functional_facilities: bool = False,
        technologies: bool = False,
    ) -> None:
        """Invalidate the facility data for the specified pages and dispatch the new data to the clients."""
        if power_facilities and "power_facilities_data" in self.__dict__:
            del self.power_facilities_data
        if storage_facilities and "storage_facilities_data" in self.__dict__:
            del self.storage_facilities_data
        if extraction_facilities and "extraction_facilities_data" in self.__dict__:
            del self.extraction_facilities_data
        if functional_facilities and "functional_facilities_data" in self.__dict__:
            del self.functional_facilities_data
        if technologies and "technologies_data" in self.__dict__:
            del self.technologies_data
        if self.socketio_clients:
            pages_data: dict = {}
            if power_facilities:
                pages_data |= {"power_facilities": self.power_facilities_data}
            if storage_facilities:
                pages_data |= {"storage_facilities": self.storage_facilities_data}
            if extraction_facilities:
                pages_data |= {"extraction_facilities": self.extraction_facilities_data}
            if functional_facilities:
                pages_data |= {"functional_facilities": self.functional_facilities_data}
            if technologies:
                pages_data |= {"technologies": self.technologies_data}
            self.emit("update_page_data", pages_data)
