"""
The Workshop entry gate: who is calling, a facilitator or someone in a seat (ADR-0012).

A Workshop Run has two ways in. The facilitator keeps a lobby account, and the lobby service resolves their session
cookie and their facilitator grant as in every Run (ADR-0009). Players take a seat instead: the Run resolves the seat
cookie itself, from its own session, and the lobby service never hears about seats.

When a browser holds both, the facilitator's session wins. A lobby session without a facilitator grant is ignored,
so someone with an ordinary account enters through a seat like anyone else. The Run's public or private access
policy no longer applies to players: a seat is entered only with its code.

The same gate admits a Socket.IO connection (:func:`admit_socket`), so a socket is admitted exactly when the Run's
pages would be (#1142).
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from http.cookies import SimpleCookie
from typing import Annotated, Any, Literal

from fastapi import Depends, HTTPException, Request, status
from socketio.exceptions import ConnectionRefusedError

from energetica.identity.account import Account
from energetica.identity.lobby_service_client import LobbyServiceUnavailable
from energetica.identity.web import Standing, get_standing, resolve_token
from energetica.kernel.game_error import SharedErrorCode
from energetica.kernel.session_cookie import SESSION_COOKIE_NAME
from energetica.workshop.seats import SEAT_COOKIE_NAME, Seat
from energetica.workshop.session import WorkshopSession

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Entrant:
    """Who a request or a socket comes from: the facilitator, with their account, or a player, with their seat."""

    role: Literal["facilitator", "player"]
    account: Account | None = None
    """The facilitator's account. None for a player."""
    seat: Seat | None = None
    """The player's seat. None for the facilitator."""

    @property
    def seat_id(self) -> int | None:
        return None if self.seat is None else self.seat.seat_id


def _entrant(
    lobby_standing: Callable[[], Standing | None], seat_token: str | None, session: WorkshopSession
) -> Entrant:
    """
    The entrant behind a lobby session, which ``lobby_standing`` resolves, and a seat cookie.

    Raises a 401 if neither lets them in. The facilitator's session wins over a seat. If the lobby service cannot
    answer, someone with a valid seat cookie still enters as its player: the Run resolves seats itself, so an outage
    of the lobby must not keep players out.
    """
    seat = session.seat_by_token(seat_token) if seat_token else None
    try:
        standing = lobby_standing()
    except LobbyServiceUnavailable:
        if seat is None:
            raise
        logger.warning(
            "The lobby service is unavailable, so a seat cookie was trusted without checking for a facilitator"
        )
        standing = None
    if standing is not None and standing.role == "facilitator":
        return Entrant(role="facilitator", account=standing.account)
    if seat is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, SharedErrorCode.NOT_AUTHENTICATED)
    return Entrant(role="player", seat=seat)


def get_workshop_session(request: Request) -> WorkshopSession:
    """The Run's session, which :func:`~energetica.workshop.app.create_workshop_app` opens."""
    return request.app.state.workshop_session


def get_entrant(request: Request, session: Annotated[WorkshopSession, Depends(get_workshop_session)]) -> Entrant:
    """
    The entry gate for a request: the facilitator, or the player whose seat cookie it carries.

    Without either, or with a seat cookie no seat holds any more, it answers **401**. A request with no lobby cookie
    needs no call to the lobby service.
    """
    has_lobby_cookie = bool(request.cookies.get(SESSION_COOKIE_NAME))
    return _entrant(
        lambda: get_standing(request) if has_lobby_cookie else None, request.cookies.get(SEAT_COOKIE_NAME), session
    )


def admit_socket(environ: dict[str, Any], session: WorkshopSession) -> Entrant:
    """
    The entry gate for a Socket.IO connection, given the ``environ`` its ``connect`` handler receives.

    A refusal raises Socket.IO's ``ConnectionRefusedError``, whose message is the error type the HTTP gate would have
    answered with.
    """
    cookie = SimpleCookie(environ.get("HTTP_COOKIE", ""))
    lobby = cookie.get(SESSION_COOKIE_NAME)
    seat = cookie.get(SEAT_COOKIE_NAME)
    try:
        return _entrant(
            lambda: resolve_token(lobby.value) if lobby is not None else None,
            None if seat is None else seat.value,
            session,
        )
    except HTTPException as exc:
        raise ConnectionRefusedError(str(exc.detail)) from exc
