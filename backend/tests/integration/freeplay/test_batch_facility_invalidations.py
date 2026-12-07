"""
Batch facility actions send one set of frontend invalidations, not one per facility.

See https://github.com/felixvonsamson/Energetica/issues/1561
"""

from typing import Any

import pytest

from energetica.freeplay.app import create_app
from energetica.freeplay.database.active_facility import ActiveFacility
from energetica.freeplay.database.map.hex_tile import HexTile
from energetica.freeplay.database.player import Player
from energetica.freeplay.enums import StorageFacilityType, TechnologyType, WindFacilityType
from energetica.freeplay.init_test_players import add_asset
from energetica.freeplay.utils.facilities import (
    dismantle_all_facilities,
    dismantle_facility,
    upgrade_all_facilities,
    upgrade_facility,
)
from energetica.freeplay.utils.map_helpers import confirm_location
from energetica.freeplay.utils.tick_execution import tick
from energetica.identity.account import Account

ONSHORE_WIND = WindFacilityType.ONSHORE_WIND_TURBINE
STORAGE = StorageFacilityType.LITHIUM_ION_BATTERIES


class Recorder:
    """Records the invalidations a player sends to their clients."""

    def __init__(self) -> None:
        self.queries: list[list[str | int]] = []
        self.page_data: list[dict[str, Any]] = []

    def count(self, key: list[str | int]) -> int:
        return self.queries.count(key)


@pytest.fixture
def player() -> Player:
    """A player with three upgradable onshore wind turbines and plenty of money."""
    create_app(rm_instance=True, skip_adding_handlers=True, env="dev")
    player = confirm_location(Account(account_id=1, username="batch"), HexTile.getitem(1))
    add_asset(player, TechnologyType.PHYSICS, 6)
    add_asset(player, TechnologyType.AERODYNAMICS, 1)
    add_asset(player, TechnologyType.MATERIALS, 4)
    add_asset(player, TechnologyType.THERMODYNAMICS, 5)
    add_asset(player, TechnologyType.CHEMISTRY, 3)
    add_asset(player, TechnologyType.CIVIL_ENGINEERING, 1)
    add_asset(player, ONSHORE_WIND, 3)
    # A newer aerodynamics level makes the existing turbines upgradable.
    add_asset(player, TechnologyType.AERODYNAMICS, 1)
    player.money = 1_000_000_000
    tick()
    return player


@pytest.fixture
def recorder(monkeypatch: pytest.MonkeyPatch) -> Recorder:
    recorder = Recorder()
    monkeypatch.setattr(Player, "invalidate_queries", lambda _self, *keys: recorder.queries.extend(keys))
    monkeypatch.setattr(
        Player,
        "invalidate_recompute_and_dispatch_data_for_pages",
        lambda _self, **pages: recorder.page_data.append(pages),
    )
    return recorder


def _wind_turbines(player: Player) -> list[ActiveFacility]:
    return list(ActiveFacility.filter_by(player=player, facility_type=ONSHORE_WIND))


def test_upgrade_all_invalidates_once(player: Player, recorder: Recorder) -> None:
    turbines = _wind_turbines(player)
    assert len(turbines) == 3
    assert all(turbine.is_upgradable for turbine in turbines)

    upgrade_all_facilities(player, ONSHORE_WIND)

    assert not any(turbine.is_upgradable for turbine in turbines)
    assert recorder.count(["facilities"]) == 1
    assert recorder.count(["players", "me", "money"]) == 1


def test_upgrading_one_facility_still_invalidates(player: Player, recorder: Recorder) -> None:
    upgrade_facility(_wind_turbines(player)[0])

    assert recorder.count(["facilities"]) == 1
    assert recorder.count(["players", "me", "money"]) == 1


def test_dismantle_all_invalidates_once(player: Player, recorder: Recorder) -> None:
    dismantle_all_facilities(player, ONSHORE_WIND)

    assert _wind_turbines(player) == []
    assert recorder.count(["facilities"]) == 1
    assert recorder.count(["players", "me", "money"]) == 1
    assert recorder.page_data == [{"power_facilities": True}]


def test_dismantling_one_facility_invalidates(player: Player, recorder: Recorder) -> None:
    dismantle_facility(_wind_turbines(player)[0])

    assert len(_wind_turbines(player)) == 2
    assert recorder.count(["facilities"]) == 1
    assert recorder.count(["players", "me", "money"]) == 1
    assert recorder.page_data == [{"power_facilities": True}]


def test_dismantle_all_storage_invalidates_once(player: Player, recorder: Recorder) -> None:
    """Storage facilities are only marked for dismantling, but the facility list and money still change."""
    add_asset(player, STORAGE, 3)
    recorder.queries.clear()

    dismantle_all_facilities(player, STORAGE)

    storage = list(ActiveFacility.filter_by(player=player, facility_type=STORAGE))
    assert [facility.decommissioning for facility in storage] == [True, True, True]
    assert recorder.count(["facilities"]) == 1
    assert recorder.count(["players", "me", "money"]) == 1


def test_end_of_life_does_not_invalidate_facilities_or_money(player: Player, recorder: Recorder) -> None:
    """
    The client already refetches facilities and money on every tick.

    Invalidating them per facility at end of life would cause the request burst this module guards against.
    """
    for turbine in _wind_turbines(player):
        turbine.end_of_life = -1  # already past, whatever the current tick

    tick()

    assert _wind_turbines(player) == []
    assert recorder.count(["facilities"]) == 0
    assert recorder.count(["players", "me", "money"]) == 0
