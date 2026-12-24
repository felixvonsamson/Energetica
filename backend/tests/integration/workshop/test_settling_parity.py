"""The session harness settles as the Workshop app does (#1612): one scenario, played once with the harness's "settle
now" and once with the app's own loop settling in the background, reaches the same session.
"""

from __future__ import annotations

import json
import shutil
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from energetica.workshop import app as workshop_app
from energetica.workshop.app import create_workshop_app
from energetica.workshop.facilities import FacilityId, Fuel
from energetica.workshop.round_plan import LeverChanges
from energetica.workshop.session import Investment, TradingPeriod, WorkshopSession

from ..._workshop_harness import WORKSHOP_CONFIG, Clock, SessionHarness


def _play(session: WorkshopSession, clock: Clock, settle: Callable[[WorkshopSession], object]) -> list[dict]:
    """Play from Round 1's Investment phase to its summer, calling ``settle`` each time a phase closes, and return what
    the session had saved after each. One phase closes because its time runs out, the others because the facilitator
    advances.
    """
    saved = []

    def settle_and_record() -> None:
        settle(session)
        saved.append(json.loads(session.path.read_text()))

    session.select(1, FacilityId.LITHIUM_ION_BATTERIES)
    session.advance()  # closes the Investment phase
    settle_and_record()  # buys the selections
    session.advance()
    session.set_price(1, FacilityId.GAS_BURNER, "sell", 90.0)
    session.set_fuel_order(2, Fuel.GAS, 1_000_000.0)
    clock.tick(hours=1)  # spring's window runs out
    settle_and_record()
    session.advance()
    session.advance()  # closes summer's window
    settle_and_record()
    return saved


def _wait_for_the_app(session: WorkshopSession) -> None:
    """Wait until the app's loop has done what the closed phase was waiting for."""

    def waiting() -> bool:
        if isinstance(session.checkpoint, TradingPeriod):
            return session.settled_period != session.checkpoint or session.settlement is not None
        return any(player.selection for player in SessionHarness.players(session))

    deadline = time.monotonic() + 30
    while waiting():
        assert time.monotonic() < deadline, "the app's loop did not settle the phase"
        time.sleep(0.01)
    # The loop holds the session's lock until it has saved, so once this returns the file is up to date.
    session.unlock_progress()


def test_settle_now_and_the_apps_loop_reach_the_same_session(
    harness: SessionHarness, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workshop_app, "PHASE_CHECK_INTERVAL_SECONDS", 0.01)
    # Not a configured Run, so that the app publishes nothing when it starts.
    monkeypatch.delenv("ENERGETICA_INSTANCE_SLUG", raising=False)
    # Both play from the same saved session, since a new one draws its own weather and seat codes.
    session = harness.open()
    session.set_levers(1, LeverChanges(fuel_procurement="manual"))
    for name in ("alice", "bob"):
        harness.enter(session, name, cash=1_000_000_000.0)
    harness.advance_to(session, Investment(round=1))
    harness.keep_the_lights_on(session)
    for seat_id in (1, 2):
        session.select(seat_id, FacilityId.GAS_BURNER)
    app_path = tmp_path / "app" / "workshop_session.json"
    app_path.parent.mkdir()
    shutil.copy(harness.path, app_path)
    app_clock = Clock()
    app = create_workshop_app(WORKSHOP_CONFIG, session_path=app_path, clock=app_clock)

    with_the_harness = _play(session, harness.clock, harness.settle_now)
    with TestClient(app):
        with_the_app = _play(app.state.workshop_session, app_clock, _wait_for_the_app)

    assert with_the_harness == with_the_app
    # The scenario really did buy the selections, then settle two Trading periods.
    bought, spring, summer = with_the_app
    assert all(player["owned_facilities"] and not player["selection"] for player in bought["players"])
    assert [period["season"] for period in summer["recorded_periods"]] == ["spring", "summer"]
    assert spring["players"] != bought["players"]
