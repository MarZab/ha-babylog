"""The baby log database: `/config/.storage/babylog/babylog.db` (SQLite).

Plain synchronous code; the store runs every call in the executor. One
connection behind a lock, so calls from different executor threads take turns.

Times are integer microseconds since the epoch (UTC), so they sort and compare
in SQL. The rollback journal (not WAL) keeps the database in the one file: with
no transaction open the file is complete, which is all a backup needs (see
backup.py).

Tables:
- `babies`   id -> display name
- `records`  the current version of every entry (soft-deleted ones included)
- `history`  every superseded or stale version, never removed
- `photos`   the image file of each photo record (paths relative to the
             database's folder: YYYY/MM/DD/<id>.<ext>, and a JPEG thumbnail)
- `baby_settings` per-baby panel settings (JSON values), e.g. breastfeeding
- `meta`     schema version, last sync

Schema 2 added `photos`, schema 3 `baby_settings`, schema 5 the video columns on
`photos`; opening an older database adds them, after a copy of the file as it was
(`_kit/sqlite.py`).
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from pathlib import Path
import sqlite3
import threading
from typing import Any

from ._kit.rows import (
    ALL,
    Q,
    Table,
    flag,
    from_us,
    integer,
    json,
    one_of,
    real,
    schema,
    text,
    time,
    to_us,
    upgrades,
)
from ._kit.sqlite import open_database

__all__ = ["Q", "from_us", "to_us"]

# 4: thumbnails render on demand (pictures.py) instead of an eager <id>.thumb.jpg, so new photo
# rows leave the `thumb` column NULL. The column and shape are unchanged; the bump marks that a
# database written here is newer, so an older release refuses it rather than misread the photos.
# 5 (additive): a photo entry may carry a video — a Live Photo / clip. `video` is the video file's
# relative path (NULL for a plain photo); for a video-only entry `file` is the video itself and
# `content_type` a video/* type. `video_content_type` and `duration` describe it. The columns are
# added to `photos` (ALTER TABLE ADD COLUMN on an older database); an older release refuses a v5
# database rather than misread a video entry as an image.
SCHEMA_VERSION = 5

# Record fields (shared by `records` and `history`).
RECORD_COLUMNS = (
    text("id", "TEXT NOT NULL"),
    text("baby_id", "TEXT NOT NULL"),
    text("kind", "TEXT NOT NULL"),
    time("started_at", "INTEGER NOT NULL"),
    time("ended_at"),
    flag("wet"),
    flag("pooped"),
    flag("left_breast"),
    flag("right_breast"),
    integer("amount_ml"),
    flag("amount_confirmed"),
    text("comment"),
    time("modified_at", "INTEGER NOT NULL"),
    time("deleted_at"),
)
META = Table("meta", (text("key", "TEXT PRIMARY KEY"), text("value")))
BABIES = Table("babies", (text("id", "TEXT PRIMARY KEY"), text("name", "TEXT NOT NULL")))
RECORDS = Table(
    "records",
    RECORD_COLUMNS,
    "PRIMARY KEY (id)",
    {
        "records_baby_started": "baby_id, started_at",
        "records_baby_ended": "baby_id, ended_at",
        "records_modified": "modified_at",
        "records_baby_modified": "baby_id, modified_at",
    },
)
HISTORY_TABLE = Table(
    "history",
    (integer("seq", "INTEGER PRIMARY KEY"), *RECORD_COLUMNS),
    indexes={"history_id": "id, modified_at"},
)
HISTORY = HISTORY_TABLE.without("seq")
BABY_SETTINGS = Table(
    "baby_settings",
    (
        text("baby_id", "TEXT NOT NULL"),
        text("key", "TEXT NOT NULL"),
        json("value", "TEXT NOT NULL"),
    ),
    "PRIMARY KEY (baby_id, key)",
    since=3,
)
PHOTOS = Table(
    "photos",
    (
        text("record_id", "TEXT PRIMARY KEY"),
        text("file", "TEXT NOT NULL"),
        text("thumb"),
        text("content_type", "TEXT NOT NULL"),
        integer("size", "INTEGER NOT NULL"),
        integer("width"),
        integer("height"),
        text("video").added(5),  # the video file's relative path (NULL for a plain photo)
        text("video_content_type").added(5),  # video/quicktime or video/mp4
        real("duration").added(5),  # the video's length in seconds
    ),
    since=2,
)
TABLES = (META, BABIES, RECORDS, HISTORY_TABLE, BABY_SETTINGS, PHOTOS)
FIELDS = RECORDS.fields


class DatabaseError(Exception):
    """The database can't be used (newer schema, unreadable file)."""


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._conn: sqlite3.Connection | None = None

    def open(self) -> None:
        try:
            self._conn = open_database(
                self.path,
                SCHEMA_VERSION,
                schema(*TABLES),
                upgrades(*TABLES),
                pragmas=["foreign_keys=ON"],
            )
        except sqlite3.DatabaseError as err:
            raise DatabaseError(f"{self.path}: {err}") from err

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    @contextmanager
    def _cursor(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            if self._conn is None:
                raise DatabaseError("database is closed")
            yield self._conn

    @contextmanager
    def transaction(self) -> Iterator[Transaction]:
        """One atomic write: committed when the block ends, rolled back on error."""
        with self._cursor() as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                yield Transaction(conn)
            except BaseException:
                conn.execute("ROLLBACK")
                raise
            conn.execute("COMMIT")

    # MARK: reads

    def babies(self) -> dict[str, str]:
        with self._cursor() as conn:
            return {r["id"]: r["name"] for r in BABIES.select(conn, order="rowid")}

    def baby_settings(self) -> dict[str, dict[str, Any]]:
        with self._cursor() as conn:
            out: dict[str, dict[str, Any]] = {}
            for r in BABY_SETTINGS.select(conn):
                out.setdefault(r["baby_id"], {})[r["key"]] = r["value"]
            return out

    def meta(self, key: str) -> str | None:
        with self._cursor() as conn:
            rows = META.select(conn, Q("key = ?", key))
            return rows[0]["value"] if rows else None

    def record(self, record_id: str) -> dict[str, Any] | None:
        with self._cursor() as conn:
            return Transaction(conn).record(record_id)

    def select(
        self, where: Q | None = None, order: str = "started_at", limit: int | None = None
    ) -> list[dict[str, Any]]:
        """Current versions matching `where` over `records`."""
        with self._cursor() as conn:
            return RECORDS.select(conn, where, order, limit)

    def first(self, where: Q, order: str) -> dict[str, Any] | None:
        rows = self.select(where, order, limit=1)
        return rows[0] if rows else None

    def count(self, where: Q = ALL) -> int:
        with self._cursor() as conn:
            return RECORDS.count(conn, where)

    def photo(self, record_id: str) -> dict[str, Any] | None:
        with self._cursor() as conn:
            return Transaction(conn).photo(record_id)

    def history(self, ids: Iterable[str]) -> dict[str, list[dict[str, Any]]]:
        """Older versions per record id, oldest first."""
        ids = list(ids)
        out: dict[str, list[dict[str, Any]]] = {}
        with self._cursor() as conn:
            for start in range(0, len(ids), 500):
                where = one_of("id", ids[start : start + 500])
                for row in HISTORY.select(conn, where, "modified_at, seq"):
                    out.setdefault(row["id"], []).append(row)
        return out


class Transaction:
    """Statements inside `Database.transaction()`."""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    def record(self, record_id: str) -> dict[str, Any] | None:
        rows = RECORDS.select(self._conn, Q("id = ?", record_id))
        return rows[0] if rows else None

    def select(self, where: Q) -> list[dict[str, Any]]:
        return RECORDS.select(self._conn, where)

    def put(self, data: dict[str, Any]) -> None:
        """Insert or replace the current version."""
        self._conn.execute(RECORDS.insert("INSERT OR REPLACE"), RECORDS.row(data))

    def archive(self, data: dict[str, Any]) -> bool:
        """Keep a version in history, skipping exact duplicates (retries).
        Returns True when it was added."""
        row = HISTORY.row(data)
        same = " AND ".join(f"{name} IS ?" for name in HISTORY.fields)
        if self._conn.execute(f"SELECT 1 FROM history WHERE {same} LIMIT 1", row).fetchone():
            return False
        self._conn.execute(HISTORY.insert(), row)
        return True

    def photo(self, record_id: str) -> dict[str, Any] | None:
        rows = PHOTOS.select(self._conn, Q("record_id = ?", record_id))
        return rows[0] if rows else None

    def put_photo(self, photo: dict[str, Any]) -> None:
        self._conn.execute(PHOTOS.insert("INSERT OR REPLACE"), PHOTOS.row(photo))

    def set_baby(self, baby_id: str, name: str) -> None:
        self._conn.execute(BABIES.upsert("id"), BABIES.row({"id": baby_id, "name": name}))

    def set_baby_setting(self, baby_id: str, key: str, value: Any) -> None:
        row = BABY_SETTINGS.row({"baby_id": baby_id, "key": key, "value": value})
        self._conn.execute(BABY_SETTINGS.upsert("baby_id", "key"), row)

    def set_meta(self, key: str, value: str | None) -> None:
        self._conn.execute(META.upsert("key"), META.row({"key": key, "value": value}))
