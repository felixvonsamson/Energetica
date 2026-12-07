"""Utility functions for player assets."""

import math
from typing import cast

from energetica.freeplay import technology_effects
from energetica.freeplay.database.active_facility import ActiveFacility
from energetica.freeplay.database.player import Player
from energetica.freeplay.enums import (
    ClimateEventType,
    ControllableFacilityType,
    ExtractionFacilityType,
    PowerFacilityType,
    StorageFacilityType,
    power_facility_types,
)
from energetica.freeplay.game_error import FreeplayErrorCode
from energetica.freeplay.globals import engine
from energetica.freeplay.schemas.notifications import EmergencyFacilityCreatedPayload, FacilityDestroyedPayload
from energetica.freeplay.utils.projects import invalidate_data_on_project_update
from energetica.kernel.game_error import GameError


def upgrade_facility(facility: ActiveFacility) -> None:
    """Upgrade a facility and tell the player's clients to refetch."""
    _apply_upgrade(facility)
    _invalidate_facilities_and_money(facility.player)


def _apply_upgrade(facility: ActiveFacility) -> None:
    """Upgrade a facility without notifying the player's clients."""
    upgrade_cost = facility.upgrade_cost
    if upgrade_cost is None:
        raise GameError(FreeplayErrorCode.FACILITY_NOT_UPGRADABLE)
    if facility.player.money < upgrade_cost:
        raise GameError(FreeplayErrorCode.NOT_ENOUGH_MONEY)
    if facility.decommissioning:
        raise GameError(FreeplayErrorCode.FACILITY_IS_DECOMMISSIONING)
    facility.player.money -= upgrade_cost
    new_multipliers = technology_effects.current_multipliers(facility.player, facility.facility_type)
    new_multipliers.pop("next_available_location", None)
    new_multipliers.pop("hydro_price_multiplier", None)
    new_multipliers.pop("wind_speed_multiplier", None)
    facility.multipliers.update(new_multipliers)
    facility.player.capacities.update(facility.player, facility.facility_type)
    engine.log(f"{facility.player.username} upgraded the facility {facility.facility_type}.")


def _invalidate_facilities_and_money(player: Player) -> None:
    """Tell the player's clients to refetch the data that upgrading or dismantling changes."""
    player.invalidate_queries(
        ["facilities"],
        ["players", "me", "money"],
    )


def upgrade_all_facilities(
    player: Player,
    facility_type: PowerFacilityType | StorageFacilityType | ExtractionFacilityType,
) -> None:
    """Upgrade all facilities of a certain type."""
    facilities = list(
        ActiveFacility.filter(
            lambda facility: (
                facility.player == player
                and facility.facility_type == facility_type
                and facility.upgrade_cost is not None
                and not facility.decommissioning
            ),
        ),
    )
    if player.money < sum(map(lambda facility: cast(float, facility.upgrade_cost), facilities)):
        raise GameError(FreeplayErrorCode.NOT_ENOUGH_MONEY)
    for facility in facilities:
        _apply_upgrade(facility)
    engine.log(f"All facilities of type {facility_type} upgraded for {player.username}.")
    # Invalidate once for the whole batch. Invalidating per facility makes the client refetch once per facility.
    _invalidate_facilities_and_money(player)


def remove_facility(facility: ActiveFacility) -> None:
    """
    Remove a facility.

    This function is called either when a facility is dismantled or destroyed by a natural disasters.
    """
    _apply_removal(facility)
    invalidate_data_on_project_update(facility.player, facility.facility_type)


def _apply_removal(facility: ActiveFacility) -> None:
    """Remove a facility without notifying the player's clients."""
    player = facility.player
    facility.delete()

    save_powerless_player(player)

    player.capacities.update(player, facility.facility_type)
    engine.config.update_config_for_user(player)


def destroy_facility(player: Player, facility: ActiveFacility, event_key: str) -> None:
    """Destroyed a facility, by a climate event."""
    cleanup_cost = 0.1 * facility.total_cost
    player.money -= cleanup_cost
    if facility.facility_type in StorageFacilityType:
        # The player looses the stored energy in that facility. Assume energy is stored uniformly across storage
        # facilities of that type.
        n = ActiveFacility.count_when(facility_type=facility.facility_type)
        stored = player.rolling_history.get_last_data("storage", facility.facility_type)
        player.rolling_history._data["storage"][facility.facility_type][-1] = stored * (n - 1) / n
    remove_facility(facility)
    player.notify(
        FacilityDestroyedPayload(
            facility_type=facility.facility_type,
            event_key=ClimateEventType(event_key),
            cleanup_cost=float(cleanup_cost),
        )
    )
    engine.log(f"{player.username} : {facility.facility_type} destroyed by {event_key}.")


def dismantle_facility(facility: ActiveFacility) -> None:
    """Dismantle a facility at the player's request, even if it puts them in debt, so that they can never get stuck."""
    decommission_facility(facility)
    _invalidate_facilities_and_money(facility.player)


def decommission_facility(facility: ActiveFacility) -> None:
    """
    Dismantle a facility at the end of its lifespan.

    Unlike `dismantle_facility`, this does not tell the clients to refetch the facilities and money. They already
    refetch them on every tick, and many facilities can reach their end of life in the same tick.
    """
    if _apply_dismantle(facility):
        invalidate_data_on_project_update(facility.player, facility.facility_type)


def _apply_dismantle(facility: ActiveFacility) -> bool:
    """
    Dismantle a facility without notifying the player's clients.

    Returns whether the facility was removed. Storage facilities are only marked for dismantling, so they stay.
    """
    dismantle_cost = facility.dismantle_cost
    player = facility.player
    player.money -= dismantle_cost

    if isinstance(facility.facility_type, StorageFacilityType):
        facility.end_of_life = 0  # This sets facility.decommissioning to True
        player.capacities.update(player, facility.facility_type)
        engine.log(f"{player.username} marked the storage facility {facility.facility_type} for dismantlement.")
        return False
    _apply_removal(facility)
    engine.log(f"{player.username} dismantled the facility {facility.facility_type}.")
    return True


def dismantle_all_facilities(
    player: Player,
    facility_type: PowerFacilityType | StorageFacilityType | ExtractionFacilityType,
) -> None:
    """Dismantle all facilities of a certain type."""
    facilities = list(
        ActiveFacility.filter(
            lambda facility: (
                facility.player == player and facility.facility_type == facility_type and not facility.decommissioning
            ),
        ),
    )
    removed_any = False
    for facility in facilities:
        removed_any |= _apply_dismantle(facility)
    # Invalidate once for the whole batch. Invalidating per facility makes the client refetch once per facility.
    if removed_any:
        invalidate_data_on_project_update(player, facility_type)
    _invalidate_facilities_and_money(player)


def save_powerless_player(player: Player) -> None:
    """
    Save players who do not have any means of producing power.

    If the player has no generation capacity, a new steam engine is created for the player in order to avoid soft-lock.
    """
    active_power_facilities = list(
        ActiveFacility.filter(lambda af: af.player == player and af.facility_type in power_facility_types),
    )
    if not active_power_facilities:
        eol = engine.total_t + math.ceil(
            engine.const_config["assets"][ControllableFacilityType.STEAM_ENGINE]["lifespan"]
            / engine.in_game_seconds_per_tick,
        )
        ActiveFacility(
            facility_type=ControllableFacilityType.STEAM_ENGINE,
            position=(
                player.tile.coordinates[0] + 0.5 * player.tile.coordinates[1],
                player.tile.coordinates[1] * 0.5 * 3**0.5,
            ),
            end_of_life=eol,
            player=player,
            multipliers=technology_effects.current_multipliers(
                player,
                ControllableFacilityType.STEAM_ENGINE,
            ),
        )
        player.notify(
            EmergencyFacilityCreatedPayload(
                facility_type=ControllableFacilityType.STEAM_ENGINE,
            )
        )
        engine.log(f"Emergency power steam engine created for {player.username}.")
