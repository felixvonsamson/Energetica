"""The feedback database (ADR-0012): one ``feedback`` table keyed by session and seat, migrated from the one before
seats.
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import pytest

from energetica.workshop.feedback import (
    BEFORE_SEATS,
    FEEDBACK_SCHEMA_VERSION,
    FeedbackSchemaTooNewError,
    FeedbackStore,
    WorkshopFeedback,
)

SUBMITTED = datetime(2026, 3, 1, 12, tzinfo=timezone.utc)

# The table as it was before seats, keyed by account.
_ACCOUNTS_SCHEMA = """
CREATE TABLE feedback (
    account_id INTEGER PRIMARY KEY,
    run_slug TEXT,
    username TEXT NOT NULL,
    team TEXT,
    fun INTEGER NOT NULL CHECK (fun BETWEEN 1 AND 5),
    teaching INTEGER NOT NULL CHECK (teaching BETWEEN 1 AND 5),
    comment TEXT,
    submitted_at TEXT NOT NULL
)
"""


@pytest.fixture
def path(tmp_path: Path) -> Path:
    return tmp_path / "workshop_feedback.sqlite3"


def _tables(path: Path) -> list[str]:
    with sqlite3.connect(path) as connection:
        return [row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]


def _version(path: Path) -> int:
    with sqlite3.connect(path) as connection:
        return connection.execute("PRAGMA user_version").fetchone()[0]


def test_a_new_database_has_one_feedback_table_at_the_current_version(path: Path) -> None:
    store = FeedbackStore(path, run_slug="zurich", session_id="s1")

    store.save(
        seat_id=1, name="Alpine Power", team=None, feedback=WorkshopFeedback(fun=4, teaching=5), submitted_at=SUBMITTED
    )

    assert _tables(path) == ["feedback"]
    assert _version(path) == FEEDBACK_SCHEMA_VERSION
    assert store.get(1) == WorkshopFeedback(fun=4, teaching=5)


def test_each_session_keeps_its_own_seat_one(path: Path) -> None:
    first = FeedbackStore(path, run_slug="zurich", session_id="s1")
    second = FeedbackStore(path, run_slug="zurich", session_id="s2")
    first.save(
        seat_id=1, name="Alpine", team=None, feedback=WorkshopFeedback(fun=4, teaching=5), submitted_at=SUBMITTED
    )

    second.save(
        seat_id=1, name="Lakeside", team=None, feedback=WorkshopFeedback(fun=2, teaching=1), submitted_at=SUBMITTED
    )

    assert first.get(1) == WorkshopFeedback(fun=4, teaching=5)
    assert second.get(1) == WorkshopFeedback(fun=2, teaching=1)


def test_feedback_sent_by_account_is_migrated_into_the_one_table(path: Path) -> None:
    with sqlite3.connect(path) as connection:
        connection.execute(_ACCOUNTS_SCHEMA)
        connection.execute(
            "INSERT INTO feedback VALUES (7, 'zurich', 'alice', 'Axpo', 4, 5, 'Loved it', '2026-01-01T12:00:00+00:00')"
        )
    store = FeedbackStore(path, run_slug="zurich", session_id="s1")

    assert store.get(1) is None

    assert _tables(path) == ["feedback"]
    assert _version(path) == FEEDBACK_SCHEMA_VERSION
    with sqlite3.connect(path) as connection:
        rows = connection.execute(
            "SELECT session_id, seat_id, run_slug, name, team, fun, teaching, comment, submitted_at FROM feedback"
        ).fetchall()
    # The account's id is kept where the seat id goes, under a session id no real session has.
    assert rows == [(BEFORE_SEATS, 7, "zurich", "alice", "Axpo", 4, 5, "Loved it", "2026-01-01T12:00:00+00:00")]


def test_a_database_newer_than_the_code_is_refused(path: Path) -> None:
    with sqlite3.connect(path) as connection:
        connection.execute(f"PRAGMA user_version = {FEEDBACK_SCHEMA_VERSION + 1}")

    with pytest.raises(FeedbackSchemaTooNewError):
        FeedbackStore(path, run_slug="zurich", session_id="s1").get(1)
