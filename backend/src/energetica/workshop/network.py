"""The one shared market Network a Workshop Run places all its players into (#992 §11).

Its own class, not the persistent world's ``Network``: nothing about that class (its per-network
chart directory, the free-play create, join and leave flow, the per-network member cap) is reused
for Workshop, and a Workshop Run has exactly one Network for its whole life.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from energetica.workshop.player import WorkshopPlayer

if TYPE_CHECKING:
    from energetica.workshop.facilities import FacilityId, Fuel
    from energetica.workshop.fleet import OwnedFacility, Purchase
    from energetica.workshop.loan import Loan
    from energetica.workshop.prices import LockedPrices, PriceSheet
    from energetica.workshop.seats import Seat
    from energetica.workshop.trading import TradingResult


@dataclass(eq=False)
class WorkshopNetwork:
    """A Workshop Run's single, shared market."""

    # Keyed by seat id, so one seat can never hold two places in the Run.
    members: dict[int, WorkshopPlayer] = field(default_factory=dict, repr=False)

    # Makes the lookup and insert in :meth:`join` one step, so two requests joining the same
    # seat at once still produce one player. The persistent world gets this from ``engine.lock``,
    # which its middleware holds for every request, but that lock belongs to ``freeplay``. This is
    # the same approach ``identity.instance_config`` takes for its read-modify-write.
    _join_lock: threading.Lock = field(default_factory=threading.Lock, init=False, repr=False)

    def players(self) -> list[WorkshopPlayer]:
        """The Run's players, in the order they joined."""
        return list(self.members.values())

    def join(self, seat: Seat) -> WorkshopPlayer:
        """Place ``seat`` into this Network on its team, or return its existing player.

        Unlike the persistent world's ``join_network``, this is automatic and unconditional. It is
        also not subject to the persistent world's per-network member cap, which only gates that one
        join call and not Run membership in general (#990).

        Idempotent per seat: a retried call returns the seat's existing
        :class:`~energetica.workshop.player.WorkshopPlayer` rather than giving it a second one.
        """
        with self._join_lock:
            existing = self.members.get(seat.seat_id)
            if existing is not None:
                return existing
            player = WorkshopPlayer(seat_id=seat.seat_id, name=seat.name, network=self, team=seat.team)
            self.members[seat.seat_id] = player
            return player

    def restore(
        self,
        *,
        seat_id: int,
        name: str,
        team: str | None,
        money: float,
        owned_facilities: list[OwnedFacility],
        purchases: list[Purchase],
        selection: list[FacilityId],
        stored_energy: dict[FacilityId, float],
        prices: PriceSheet,
        locked_prices: list[LockedPrices],
        trading_results: list[TradingResult],
        fuel_stock: dict[Fuel, float],
        fuel_order: dict[Fuel, float],
        loan: Loan | None,
    ) -> WorkshopPlayer:
        """Put back a player saved from an earlier process, when a Run's session is reloaded.

        Not a join: the player was already admitted to the Run, so this only rebuilds its object.
        """
        with self._join_lock:
            player = WorkshopPlayer(
                seat_id=seat_id,
                name=name,
                network=self,
                team=team,
                money=money,
                owned_facilities=owned_facilities,
                purchases=purchases,
                selection=selection,
                stored_energy=stored_energy,
                prices=prices,
                locked_prices=locked_prices,
                trading_results=trading_results,
                fuel_stock=fuel_stock,
                fuel_order=fuel_order,
                loan=loan,
            )
            self.members[seat_id] = player
            return player
