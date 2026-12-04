"""The store over SQLite: sync rules, history, persistence, window queries."""

from __future__ import annotations

from dataclasses import fields
from datetime import timedelta
from pathlib import Path

from homeassistant.core import HomeAssistant
import pytest

from custom_components.babylog._kit.rows import upgrade_differences
from custom_components.babylog.db import (
    RECORDS,
    SCHEMA_VERSION,
    TABLES,
    Database,
    DatabaseError,
    Transaction,
)
from custom_components.babylog.record import Record
from custom_components.babylog.store import BabyLogStore

from .conftest import BABY, T0, ago, record


async def test_upsert_last_write_wins_and_keeps_history(store: BabyLogStore) -> None:
    first = record("A", started=T0, modified_at=T0)
    assert await store.async_upsert([first]) == {"accepted": ["A"], "stale": []}
    # A retry of the current version changes nothing but is reported accepted.
    assert await store.async_upsert([first]) == {"accepted": ["A"], "stale": []}

    newer = {**first, "wet": True, "modified_at": T0 + timedelta(minutes=5)}
    older = {**first, "pooped": True, "modified_at": T0 - timedelta(minutes=5)}
    assert await store.async_upsert([newer]) == {"accepted": ["A"], "stale": []}
    assert await store.async_upsert([older]) == {"accepted": [], "stale": ["A"]}
    assert await store.async_upsert([older]) == {"accepted": [], "stale": ["A"]}

    listed = await store.async_list(include_history=True)
    (current,) = listed["records"]
    assert current["wet"] is True
    assert current["pooped"] is False
    # The superseded version and the stale one, oldest first, without duplicates.
    assert [(v["wet"], v["pooped"]) for v in current["history"]] == [(False, True), (False, False)]
    assert listed["babies"] == [{"id": BABY, "name": "Baby"}]
    assert listed["count"] == 1


async def test_delete_is_a_soft_delete(store: BabyLogStore) -> None:
    await store.async_upsert([record("A"), record("B")])
    result = await store.async_delete(["A", "A2"])
    assert result == {"deleted": ["A"], "already_deleted": [], "missing": ["A2"], "stale": []}
    assert (await store.async_delete(["A"]))["already_deleted"] == ["A"]

    listed = await store.async_list(include_history=True)
    by_id = {r["id"]: r for r in listed["records"]}
    assert by_id["A"]["deleted_at"] is not None
    assert by_id["A"]["history"][0]["deleted_at"] is None
    assert listed["count"] == 1
    assert [r.id for r in await store.hass.async_add_executor_job(store.for_baby, BABY)] == ["B"]


async def test_list_since_and_summary(store: BabyLogStore) -> None:
    await store.async_upsert(
        [record("A", modified_at=T0), record("B", modified_at=T0 + timedelta(hours=1))]
    )
    listed = await store.async_list(since=T0, summary=True)
    assert listed["records"] == [
        {"id": "B", "modified_at": (T0 + timedelta(hours=1)).isoformat(), "deleted_at": None}
    ]


async def test_everything_survives_reopening(
    hass: HomeAssistant, store: BabyLogStore, db_path: Path
) -> None:
    await store.async_upsert([record("A", modified_at=T0)], [{"id": BABY, "name": "Ana"}])
    await store.async_upsert([record("A", wet=True, modified_at=T0 + timedelta(minutes=1))])
    await store.async_delete(["A"])
    before = await store.async_list(include_history=True)
    await store.async_close()

    reopened = BabyLogStore(hass, db_path)
    await reopened.async_open()
    try:
        assert reopened.babies == {BABY: "Ana"}
        assert reopened.last_sync == store.last_sync
        assert await reopened.async_list(include_history=True) == before
    finally:
        await reopened.async_close()


async def test_microseconds_round_trip(store: BabyLogStore) -> None:
    started = T0.replace(microsecond=123456)
    await store.async_upsert([record("A", started=started, modified_at=started)])
    (listed,) = (await store.async_list())["records"]
    assert listed["started_at"] == started.isoformat()


async def test_window_between_and_latest(hass: HomeAssistant, store: BabyLogStore) -> None:
    await store.async_upsert(
        [
            record("old-diaper", started=ago(days=30), pooped=True),
            record(
                "old-sleep",
                "sleep",
                started=ago(days=20),
                ended_at=ago(days=20) + timedelta(hours=1),
            ),
            record("running", "sleep", started=ago(days=12)),  # never ended: still active
            record(
                "feed", "feeding", started=ago(hours=3), ended_at=ago(hours=2), left_breast=True
            ),
            record("night", "sleep", started=ago(days=2, hours=1), ended_at=ago(days=1, hours=23)),
            record("wet", started=ago(hours=1), wet=True),
            record("gone", started=ago(minutes=30)),
        ]
    )
    await store.async_delete(["gone"])
    run = hass.async_add_executor_job

    window = await run(store.window, BABY, ago(days=9))
    assert [r.id for r in window] == ["running", "night", "feed", "wet"]

    # Overlapping [2 days ago, 1 day ago): the night started before and ended inside.
    between = await run(store.between, BABY, ago(days=2), ago(days=1))
    assert [r.id for r in between] == ["running", "night"]

    assert (await run(store.active_session, BABY)).id == "running"
    assert (await run(store.latest, BABY, ["diaper"])).id == "wet"
    assert (await run(store.latest, BABY, ["diaper"], None, True)).id == "old-diaper"
    assert (await run(store.latest, BABY, ["sleep"], True)).id == "night"
    assert await run(store.latest, BABY, ["bottle"]) is None
    assert await run(store.count, BABY) == 6


async def test_state_follows_changes(store: BabyLogStore) -> None:
    calls = []
    store.async_add_listener(lambda: calls.append(1))
    await store.async_upsert([record("F", "feeding", started=ago(minutes=10), right_breast=True)])
    state = store.state(BABY)
    assert state is not None
    assert state.active.id == "F"
    assert state.totals["feeding"]["feeds_today"] in (0, 1)  # 0 only just after local midnight
    assert calls == [1]

    await store.async_upsert(
        [
            record(
                "F",
                "feeding",
                started=ago(minutes=10),
                right_breast=True,
                ended_at=ago(minutes=1),
                modified_at=ago(seconds=1),
            )
        ]
    )
    state = store.state(BABY)
    assert state.active is None
    assert state.last_feed.id == "F"


async def test_schema_1_is_upgraded_after_a_copy(hass: HomeAssistant, db_path: Path) -> None:
    """A database from schema 1 (no photos, no baby settings) gets the tables, after a copy of
    the file as it was; its records stay."""
    import sqlite3

    store = BabyLogStore(hass, db_path)
    await store.async_open()
    await store.async_upsert([record("A")])
    await store.async_close()
    conn = sqlite3.connect(db_path)
    conn.executescript("DROP TABLE photos; DROP TABLE baby_settings; PRAGMA user_version=1;")
    conn.close()

    reopened = BabyLogStore(hass, db_path)
    await reopened.async_open()
    try:
        assert (await reopened.async_list())["count"] == 1
    finally:
        await reopened.async_close()
    conn = sqlite3.connect(db_path)
    try:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert {"photos", "baby_settings"} <= tables
    finally:
        conn.close()
    (copy,) = db_path.parent.glob("babylog.schema1.*.db")
    old = sqlite3.connect(copy)
    try:
        assert old.execute("SELECT id FROM records").fetchall() == [("A",)]
    finally:
        old.close()


async def test_newer_schema_is_refused(hass: HomeAssistant, db_path: Path) -> None:
    db = Database(db_path)
    db.open()
    with db.transaction() as tx:
        tx.set_meta("x", "y")
    db._conn.execute(f"PRAGMA user_version={SCHEMA_VERSION + 1}")
    db.close()
    with pytest.raises(DatabaseError, match="schema"):
        await BabyLogStore(hass, db_path).async_open()


async def test_failed_write_changes_nothing(
    store: BabyLogStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    await store.async_upsert([record("A")])
    put = Transaction.put

    def put_then_fail(self: Transaction, data: dict) -> None:
        put(self, data)
        if data["id"] == "C":
            raise RuntimeError("disk full")

    monkeypatch.setattr(Transaction, "put", put_then_fail)
    with pytest.raises(RuntimeError):
        await store.async_upsert([record("B"), record("C")], [{"id": "other", "name": "Other"}])
    assert [r["id"] for r in (await store.async_list())["records"]] == ["A"]
    assert store.babies == {BABY: "Baby"}
    assert await store.hass.async_add_executor_job(store.db.babies) == {BABY: "Baby"}


def test_older_databases_upgrade_to_the_current_schema(tmp_path: Path) -> None:
    assert upgrade_differences(tmp_path, SCHEMA_VERSION, *TABLES) == []


def test_every_record_field_has_a_column() -> None:
    assert sorted(RECORDS.fields) == sorted(f.name for f in fields(Record))
