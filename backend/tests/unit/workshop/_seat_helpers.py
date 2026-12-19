"""Helpers for tests that need players in a Workshop session: each player sits in a seat (ADR-0012)."""

from __future__ import annotations

from energetica.workshop.player import WorkshopPlayer
from energetica.workshop.seats import Seat, new_code, new_token
from energetica.workshop.session import WorkshopSession


def enter(session: WorkshopSession, name: str, *, team: str | None = None) -> WorkshopPlayer:
    """Enter the seat named ``name``, creating it the first time, and return its player.

    Seats get ids in the order they are created, from 1. In a Run with teams, a seat created without a ``team`` goes on
    the team whose config lists ``name``.
    """
    seat = next((seat for seat in session.seats() if seat.name == name), None)
    if seat is None:
        if team is None and session.teams is not None:
            team = next(team.name for team in session.teams if name in team.members)
        seat = session.create_seat(name, team=team)
    return session.join(seat.seat_id)


def seat(seat_id: int, name: str, *, team: str | None = None) -> Seat:
    """A seat on its own, for a test that joins a network directly without a session."""
    return Seat(seat_id=seat_id, name=name, team=team, code=new_code(), token=new_token())
