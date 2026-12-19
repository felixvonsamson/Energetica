"""
Seats: how participants enter a Workshop Run without an account (ADR-0012, #1579).

A seat is a place in one Run, shared by however many people sit at it. The Run owns its seats: the session stores them
and they go with it. Each seat has an id the session gives it, counting from 1 and never reused, a name shown on the
scoreboard, an optional team, a **seat code** and a **seat token**.

The seat code is what people type or scan to enter the seat, such as ``K7QF-2MXP``. It is stored readable, so that the
facilitator can look it up and print it. Entering with the code sets a cookie holding the seat token. The cookie is
host-only, so it never reaches another Run, and lasts for the workshop. Every device in a seat holds the same token,
so replacing the token signs them all out.

Codes are not rate-limited. What protects one is its length: :data:`CODE_LENGTH` characters from an alphabet of
:data:`CODE_ALPHABET`'s 31 is about 40 bits, so guessing at 1,000 codes a second for a 4-hour workshop against 50 seats
has under a 0.1% chance of finding one, and finding one opens a single seat in a single game.
"""

from __future__ import annotations

import secrets

from fastapi import Request, Response
from pydantic import BaseModel, ConfigDict, Field

# Capital letters and digits, without those easily misread off a printed slip: 0, O, 1, I and L.
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 8
# Where the code is split for reading, as in K7QF-2MXP.
_CODE_GROUP = 4

# The longest name a seat can have, so it fits on the scoreboard and a printed slip.
SEAT_NAME_MAX_LENGTH = 40

SEAT_COOKIE_NAME = "energetica_seat"
# Long enough for any workshop, including one spread over a few days. The seat goes with its Run in any case.
SEAT_COOKIE_MAX_AGE = 14 * 24 * 60 * 60


class Seat(BaseModel):
    """A place in a Workshop Run that participants enter with its code."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    seat_id: int = Field(ge=1, description="The seat's id in its Run, counting from 1 and never reused")
    name: str = Field(description="The name the scoreboard shows, unique in the Run ignoring case")
    team: str | None = Field(description="The seat's team, or None in a Run without teams")
    code: str = Field(description="The code that enters the seat, such as K7QF-2MXP")
    token: str = Field(description="What the seat cookie of every device in the seat holds")


def new_code() -> str:
    """A random seat code, such as ``K7QF-2MXP``."""
    return _grouped("".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH)))


def normalize_code(typed: str) -> str | None:
    """
    The seat code ``typed`` stands for, or None if it cannot be one.

    People type codes in lower case, without the dash, or with spaces, so all of those are accepted.
    """
    characters = "".join(character for character in typed.upper() if character not in " -")
    if len(characters) != CODE_LENGTH or any(character not in CODE_ALPHABET for character in characters):
        return None
    return _grouped(characters)


def _grouped(characters: str) -> str:
    """A code's characters split for reading, as in ``K7QF-2MXP``."""
    return f"{characters[:_CODE_GROUP]}-{characters[_CODE_GROUP:]}"


def new_token() -> str:
    """A random seat token."""
    return secrets.token_urlsafe(32)


def name_key(name: str) -> str:
    """What two seat names are compared by, so that names differing only in case are the same name."""
    return name.strip().casefold()


def set_seat_cookie(response: Response, token: str, request: Request) -> None:
    """
    Set the seat cookie to ``token`` on ``response``, for this Run's hostname only.

    No ``domain`` is set, so the browser sends it back only to the exact host that set it. ``Secure`` is set when the
    reverse proxy reports HTTPS, as for the session cookie.
    """
    response.set_cookie(
        key=SEAT_COOKIE_NAME,
        value=token,
        httponly=True,
        secure=request.headers.get("X-Forwarded-Proto") == "https",
        samesite="lax",
        max_age=SEAT_COOKIE_MAX_AGE,
    )
