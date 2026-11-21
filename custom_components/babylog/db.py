"""The baby log database: `/config/babylog/babylog.db` (SQLite).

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

Schema 2 added `photos`, schema 3 `baby_settings`; opening an older database
adds them.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
import sqlite3
import threading
from typing import Any

SCHEMA_VERSION = 3
EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
MICROSECOND = timedelta(microseconds=1)

# Record fields in column order (shared by `records` and `history`).
FIELDS = (
    "id",
    "baby_id",
    "kind",
    "started_at",
    "ended_at",
    "wet",
    "pooped",
    "left_breast",
    "right_breast",
    "amount_ml",
    "amount_confirmed",
    "comment",
    "modified_at",
    "deleted_at",
)
TIME_FIELDS = frozenset({"started_at", "ended_at", "modified_at", "deleted_at"})
BOOL_FIELDS = frozenset({"wet", "pooped", "left_breast", "right_breast", "amount_confirmed"})

_COLUMNS = """
    id TEXT NOT NULL,
    baby_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    wet INTEGER NOT NULL,
    pooped INTEGER NOT NULL,
    left_breast INTEGER NOT NULL,
    right_breast INTEGER NOT NULL,
    amount_ml INTEGER,
    amount_confirmed INTEGER NOT NULL,
    comment TEXT,
    modified_at INTEGER NOT NULL,
    deleted_at INTEGER
"""

SCHEMA = f"""
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS babies (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS records ({_COLUMNS}, PRIMARY KEY (id));
CREATE INDEX IF NOT EXISTS records_baby_started ON records (baby_id, started_at);
CREATE INDEX IF NOT EXISTS records_baby_ended ON records (baby_id, ended_at);
CREATE INDEX IF NOT EXISTS records_modified ON records (modified_at);
CREATE INDEX IF NOT EXISTS records_baby_modified ON records (baby_id, modified_at);
CREATE TABLE IF NOT EXISTS history (seq INTEGER PRIMARY KEY, {_COLUMNS});
CREATE INDEX IF NOT EXISTS history_id ON history (id, modified_at);
CREATE TABLE IF NOT EXISTS baby_settings (
    baby_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (baby_id, key)
);
CREATE TABLE IF NOT EXISTS photos (
    record_id TEXT PRIMARY KEY,
    file TEXT NOT NULL,
    thumb TEXT,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER
);
"""

_COLS = ", ".join(FIELDS)
_MARKS = ", ".join("?" for _ in FIELDS)


class DatabaseError(Exception):
    """The database can't be used (newer schema, unreadable file)."""


def to_us(value: datetime | None) -> int | None:
    if value is None:
        return None
    return (value - EPOCH) // MICROSECOND


def from_us(value: int | None) -> datetime | None:
    if value is None:
        return None
    return EPOCH + value * MICROSECOND


def to_row(data: dict[str, Any]) -> tuple[Any, ...]:
    """A record dict (aware datetimes) as a row."""
    out = []
    for name in FIELDS:
        value = data.get(name)
        if name in TIME_FIELDS:
            value = to_us(value)
        elif name in BOOL_FIELDS:
            value = int(bool(value))
        out.append(value)
    return tuple(out)


def from_row(row: sqlite3.Row | tuple[Any, ...]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for name, value in zip(FIELDS, row, strict=True):
        if name in TIME_FIELDS:
            value = from_us(value)
        elif name in BOOL_FIELDS:
            value = bool(value)
        out[name] = value
    return out


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._conn: sqlite3.Connection | None = None

    def open(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        try:
            conn.execute("PRAGMA journal_mode=DELETE")
            conn.execute("PRAGMA synchronous=FULL")
            conn.execute("PRAGMA foreign_keys=ON")
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version > SCHEMA_VERSION:
                raise DatabaseError(
                    f"{self.path} has schema {version}, this version knows {SCHEMA_VERSION}"
                )
            conn.executescript(f"BEGIN; {SCHEMA} PRAGMA user_version={SCHEMA_VERSION}; COMMIT;")
        except sqlite3.DatabaseError as err:
            conn.close()
            raise DatabaseError(f"{self.path}: {err}") from err
        except DatabaseError:
            conn.close()
            raise
        self._conn = conn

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
            return dict(conn.execute("SELECT id, name FROM babies ORDER BY rowid"))

    def baby_settings(self) -> dict[str, dict[str, Any]]:
        with self._cursor() as conn:
            out: dict[str, dict[str, Any]] = {}
            for baby_id, key, value in conn.execute("SELECT baby_id, key, value FROM baby_settings"):
                out.setdefault(baby_id, {})[key] = json.loads(value)
            return out

    def meta(self, key: str) -> str | None:
        with self._cursor() as conn:
            row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
            return row[0] if row else None

    def record(self, record_id: str) -> dict[str, Any] | None:
        with self._cursor() as conn:
            return Transaction(conn).record(record_id)

    def select(
        self, where: str = "1", params: Iterable[Any] = (), order: str = "started_at", limit: int | None = None
    ) -> list[dict[str, Any]]:
        """Current versions matching a WHERE clause over `records`."""
        sql = f"SELECT {_COLS} FROM records WHERE {where} ORDER BY {order}"
        if limit is not None:
            sql += f" LIMIT {int(limit)}"
        with self._cursor() as conn:
            return [from_row(row) for row in conn.execute(sql, tuple(params))]

    def first(self, where: str, params: Iterable[Any], order: str) -> dict[str, Any] | None:
        with self._cursor() as conn:
            row = conn.execute(
                f"SELECT {_COLS} FROM records WHERE {where} ORDER BY {order} LIMIT 1", tuple(params)
            ).fetchone()
            return from_row(row) if row else None

    def count(self, where: str = "1", params: Iterable[Any] = ()) -> int:
        with self._cursor() as conn:
            return conn.execute(f"SELECT COUNT(*) FROM records WHERE {where}", tuple(params)).fetchone()[0]

    def photo(self, record_id: str) -> dict[str, Any] | None:
        with self._cursor() as conn:
            return self._photo(conn, record_id)

    @staticmethod
    def _photo(conn: sqlite3.Connection, record_id: str) -> dict[str, Any] | None:
        row = conn.execute(
            "SELECT record_id, file, thumb, content_type, size, width, height FROM photos WHERE record_id = ?", (record_id,)
        ).fetchone()
        if row is None:
            return None
        return dict(zip(("record_id", "file", "thumb", "content_type", "size", "width", "height"), row, strict=True))

    def history(self, ids: Iterable[str]) -> dict[str, list[dict[str, Any]]]:
        """Older versions per record id, oldest first."""
        ids = list(ids)
        out: dict[str, list[dict[str, Any]]] = {}
        with self._cursor() as conn:
            for start in range(0, len(ids), 500):
                chunk = ids[start : start + 500]
                marks = ", ".join("?" for _ in chunk)
                rows = conn.execute(
                    f"SELECT {_COLS} FROM history WHERE id IN ({marks}) ORDER BY modified_at, seq", chunk
                )
                for row in rows:
                    out.setdefault(row[0], []).append(from_row(row))
        return out


class Transaction:
    """Statements inside `Database.transaction()`."""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    def record(self, record_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(f"SELECT {_COLS} FROM records WHERE id = ?", (record_id,)).fetchone()
        return from_row(row) if row else None

    def select(self, where: str, params: Iterable[Any] = ()) -> list[dict[str, Any]]:
        rows = self._conn.execute(f"SELECT {_COLS} FROM records WHERE {where}", tuple(params))
        return [from_row(row) for row in rows]

    def put(self, data: dict[str, Any]) -> None:
        """Insert or replace the current version."""
        self._conn.execute(f"INSERT OR REPLACE INTO records ({_COLS}) VALUES ({_MARKS})", to_row(data))

    def archive(self, data: dict[str, Any]) -> bool:
        """Keep a version in history, skipping exact duplicates (retries).
        Returns True when it was added."""
        row = to_row(data)
        same = " AND ".join(f"{name} IS ?" for name in FIELDS)
        if self._conn.execute(f"SELECT 1 FROM history WHERE {same} LIMIT 1", row).fetchone():
            return False
        self._conn.execute(f"INSERT INTO history ({_COLS}) VALUES ({_MARKS})", row)
        return True

    def photo(self, record_id: str) -> dict[str, Any] | None:
        return Database._photo(self._conn, record_id)

    def put_photo(self, photo: dict[str, Any]) -> None:
        self._conn.execute(
            "INSERT OR REPLACE INTO photos (record_id, file, thumb, content_type, size, width, height)"
            " VALUES (:record_id, :file, :thumb, :content_type, :size, :width, :height)",
            photo,
        )

    def set_baby(self, baby_id: str, name: str) -> None:
        self._conn.execute(
            "INSERT INTO babies (id, name) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name",
            (baby_id, name),
        )

    def set_baby_setting(self, baby_id: str, key: str, value: Any) -> None:
        self._conn.execute(
            "INSERT INTO baby_settings (baby_id, key, value) VALUES (?, ?, ?)"
            " ON CONFLICT (baby_id, key) DO UPDATE SET value = excluded.value",
            (baby_id, key, json.dumps(value)),
        )

    def set_meta(self, key: str, value: str | None) -> None:
        self._conn.execute(
            "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
