"""
Players' feedback on a Workshop Run: how fun it was, how well it taught the electricity market, and a comment.

Once the session is :class:`~energetica.workshop.session.Finished` and the final scores are up, each player can rate
the game. Each player has one response. Sending it again replaces it.

The responses live in their own SQLite database beside the session file, in a single ``feedback`` table, rather than
in the session. That keeps them apart from the game state, so they survive the Run starting over, and they are easy
to extract: ``scripts/download-instance.sh`` backs them up with the rest of ``instance/``, and

    sqlite3 -header -csv instance/workshop_feedback.sqlite3 "SELECT * FROM feedback"

prints them as CSV. Each row names its Run and its session, so the tables of several Runs can be put together.

A response is keyed by its session's id and its seat's id (ADR-0012). Seat ids start again from 1 in each session, so
the session's id keeps a new session's seat 1 from replacing the feedback of an earlier session's.

The table's version is SQLite's ``PRAGMA user_version``, as for the lobby's database. Version 0 is the table from
before seats, keyed by account. Opening the database migrates it to the current version in one transaction: each
response sent by account keeps its data, under the session id :data:`BEFORE_SEATS`, with the account's id where the
seat id goes. A database stamped newer than this code is refused.
"""

from __future__ import annotations

import sqlite3
from contextlib import closing
from datetime import datetime
from pathlib import Path

from pydantic import BaseModel, Field

from energetica.workshop.game_error import WorkshopError, WorkshopErrorCode

# Relative to the instance directory that systemd pins as the working directory, beside the session file.
FEEDBACK_PATH = Path("instance/workshop_feedback.sqlite3")

# The longest comment a player can send, in characters.
COMMENT_MAX_LENGTH = 4000

#: The current version of the database's schema, kept in ``PRAGMA user_version``.
FEEDBACK_SCHEMA_VERSION = 1

#: The session id of the responses sent before seats, by account. No real session has it: those are random hex.
BEFORE_SEATS = "before-seats"

_CREATE_FEEDBACK = """
CREATE TABLE feedback (
    session_id TEXT NOT NULL,
    seat_id INTEGER NOT NULL,
    run_slug TEXT,
    name TEXT NOT NULL,
    team TEXT,
    fun INTEGER NOT NULL CHECK (fun BETWEEN 1 AND 5),
    teaching INTEGER NOT NULL CHECK (teaching BETWEEN 1 AND 5),
    comment TEXT,
    submitted_at TEXT NOT NULL,
    PRIMARY KEY (session_id, seat_id)
)
"""


class FeedbackSchemaTooNewError(RuntimeError):
    """Raised when the feedback database is stamped with a version newer than this code knows."""


def _upgrade(connection: sqlite3.Connection, path: Path) -> None:
    """Bring the database up to :data:`FEEDBACK_SCHEMA_VERSION` in one transaction, creating its table if absent."""
    connection.execute("BEGIN IMMEDIATE")
    try:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version > FEEDBACK_SCHEMA_VERSION:
            raise FeedbackSchemaTooNewError(
                f"{path} is at version {version}, but this code only knows up to {FEEDBACK_SCHEMA_VERSION}"
            )
        if version < FEEDBACK_SCHEMA_VERSION:
            has_table = connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feedback'"
            ).fetchone()
            if has_table is None:
                connection.execute(_CREATE_FEEDBACK)
            else:
                _migrate_from_accounts(connection)
            connection.execute(f"PRAGMA user_version = {FEEDBACK_SCHEMA_VERSION}")
    except BaseException:
        connection.execute("ROLLBACK")
        raise
    connection.execute("COMMIT")


def _migrate_from_accounts(connection: sqlite3.Connection) -> None:
    """Rebuild the table from before seats, keyed by account, as the current one, keeping every response."""
    connection.execute("ALTER TABLE feedback RENAME TO feedback_by_account")
    connection.execute(_CREATE_FEEDBACK)
    connection.execute(
        "INSERT INTO feedback (session_id, seat_id, run_slug, name, team, fun, teaching, comment, submitted_at) "
        "SELECT ?, account_id, run_slug, username, team, fun, teaching, comment, submitted_at FROM feedback_by_account",
        (BEFORE_SEATS,),
    )
    connection.execute("DROP TABLE feedback_by_account")


class FeedbackNotOpenError(WorkshopError):
    """Raised when sending feedback before the session is finished."""

    code = WorkshopErrorCode.WORKSHOP_FEEDBACK_NOT_OPEN


class WorkshopFeedback(BaseModel):
    """One player's feedback on the game."""

    fun: int = Field(ge=1, le=5, description="How fun the game was, from 1 to 5 stars")
    teaching: int = Field(
        ge=1, le=5, description="How well the game taught how the electricity market works, from 1 to 5 stars"
    )
    comment: str | None = Field(
        default=None, max_length=COMMENT_MAX_LENGTH, description="Anything else the player wants to say, if anything"
    )


class FeedbackStore:
    """The SQLite database at :attr:`path` that holds every player's feedback. Created on the first write."""

    def __init__(self, path: Path, *, run_slug: str | None, session_id: str) -> None:
        self.path = path
        self.run_slug = run_slug
        self.session_id = session_id
        self._upgraded = False

    def _connect(self) -> sqlite3.Connection:
        """A connection to the database, migrated to the current version. Migrated once per store."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self._upgraded:
            # isolation_level=None turns off the sqlite3 module's own transactions, so the upgrade's are the only ones.
            with closing(sqlite3.connect(self.path, isolation_level=None)) as connection:
                _upgrade(connection, self.path)
            self._upgraded = True
        return sqlite3.connect(self.path)

    def save(
        self, *, seat_id: int, name: str, team: str | None, feedback: WorkshopFeedback, submitted_at: datetime
    ) -> None:
        """Save ``feedback`` as the player's response, in place of any they sent before."""
        comment = (feedback.comment or "").strip() or None
        with closing(self._connect()) as connection, connection:
            connection.execute(
                "INSERT OR REPLACE INTO feedback "
                "(session_id, seat_id, run_slug, name, team, fun, teaching, comment, submitted_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    self.session_id,
                    seat_id,
                    self.run_slug,
                    name,
                    team,
                    feedback.fun,
                    feedback.teaching,
                    comment,
                    submitted_at.isoformat(),
                ),
            )

    def get(self, seat_id: int) -> WorkshopFeedback | None:
        """The seat's response in this session, or ``None`` if it has not sent one."""
        if not self.path.exists():
            return None
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT fun, teaching, comment FROM feedback WHERE session_id = ? AND seat_id = ?",
                (self.session_id, seat_id),
            ).fetchone()
        if row is None:
            return None
        return WorkshopFeedback(fun=row[0], teaching=row[1], comment=row[2])
