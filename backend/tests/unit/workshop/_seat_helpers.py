"""Helpers for tests that need players in a Workshop session: each player sits in a seat (ADR-0012)."""

from __future__ import annotations

from energetica.workshop.seats import Seat, new_code, new_token

# For the test files not on the session harness yet (#1613). Those that are use its `enter` method.
from ...workshop_harness import enter as enter


def seat(seat_id: int, name: str, *, team: str | None = None) -> Seat:
    """A seat on its own, for a test that joins a network directly without a session."""
    return Seat(seat_id=seat_id, name=name, team=team, code=new_code(), token=new_token())
