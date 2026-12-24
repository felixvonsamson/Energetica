"""The session state (#1614): the one value a session holds everything it saves in, and the file it is saved to."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from ...workshop_harness import SessionHarness, workshop_config

# A session file written by the code from before the session state existed (commit 37d61d84), and never to be
# regenerated: it stands for the workshops in progress when a new version is deployed. The session is in Round 3's
# Investment phase, with a selection made, a ballot cast and the phase extended. Behind it are two full-season Rounds
# with manual fuel, a loan, a vote, a blackout, events, unlocks and an added Round. One of its three seats was never
# entered.
SAVED_V2 = Path(__file__).parent / "data" / "session_state_v2.json"
TEAMS = [{"name": "Axpo", "members": ["alice", "dave"]}, {"name": "Romande", "members": ["bob", "carol"]}]


def test_a_version_2_file_opens_and_saves_back_to_the_same_content(harness: SessionHarness) -> None:
    shutil.copy(SAVED_V2, harness.path)
    before = json.loads(SAVED_V2.read_text(encoding="utf-8"))
    session = harness.open(workshop_config(TEAMS))

    # A change and its reverse, so that the session has written the file itself.
    session.set_bonus_multipliers({"Axpo": 2.0})
    assert json.loads(harness.path.read_text(encoding="utf-8")) != before
    session.set_bonus_multipliers({"Axpo": 1.25})

    assert json.loads(harness.path.read_text(encoding="utf-8")) == before
