"""The baby log store: the sync and import rules over the database (db.py).

Home Assistant is the system of record for synced entries: each record is
keyed by the app's stable UUID and keeps its real `started_at` / `ended_at`,
which is what makes backfilling old entries possible. Every record belongs to
a baby (`baby_id`); each baby gets its own device and sensors.

Nothing is ever removed. A delete is a new version with `deleted_at` set, and
every superseded or out-of-date version is kept in the record's history.
Conflicts resolve last-write-wins on `modified_at`.

Every read goes to the database and asks for only the window it needs. Only
the babies (id -> name) and, per baby, a small `BabyState` derived from the
records (latest entries, today's totals, the prediction) are kept in memory;
the state is recomputed after every change and at local midnight, and the
entities read it.

Database calls run in the executor (`access`). Writes take its write lock, which a backup
holds while Home Assistant copies the database file (see backup.py).
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterable
from dataclasses import dataclass, replace
from datetime import datetime, time, timedelta
import logging
from pathlib import Path
from typing import Any
import uuid

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.util import dt as dt_util

from . import photos, videos
from ._kit.database import DatabaseAccess
from ._kit.rows import Q, all_of, eq, one_of
from .const import (
    DB_FILE,
    DB_FOLDER,
    DEFAULT_BABY_NAME,
    KIND_BOTTLE,
    KIND_COMMENT,
    KIND_DIAPER,
    KIND_FEEDING,
    KIND_PHOTO,
    KIND_SLEEP,
    SESSION_KINDS,
)
from .db import FIELDS, Database, Transaction
from .predict import HISTORY_DAYS, Prediction, predict
from .record import Record, as_utc
from .totals import BASELINE_DAYS, today_totals

__all__ = ["BabyLogStore", "BabyState", "Record", "as_utc"]

_LOGGER = logging.getLogger(__name__)

FEED_KINDS = (KIND_FEEDING, KIND_BOTTLE)
# Per-baby panel settings and their defaults.
BABY_SETTINGS: dict[str, Any] = {"breastfeeding": True, "large_text": True}
# What the prediction looks back on (predict.py drops anything older).
PREDICT_DAYS = HISTORY_DAYS

_LIVE = eq(deleted_at=None)
_SESSIONS = one_of("kind", SESSION_KINDS)


def _live(baby_id: str) -> Q:
    return eq(baby_id=baby_id, deleted_at=None)


def _row(record: Record) -> dict[str, Any]:
    return {name: getattr(record, name) for name in FIELDS}


def _write_file(path: Path, data: bytes) -> None:
    """Write a whole file or nothing (a temporary file, then renamed)."""
    part = path.with_name(path.name + ".part")
    part.write_bytes(data)
    part.replace(path)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


@dataclass(frozen=True, slots=True)
class BabyState:
    """What the entities show for one baby, derived from its records."""

    active: Record | None
    last_feed: Record | None
    last_sleep: Record | None
    last_diaper: Record | None
    last_poop: Record | None
    totals: dict[str, dict[str, Any]]
    prediction: Prediction


class BabyLogStore:
    def __init__(self, hass: HomeAssistant, path: Path | None = None) -> None:
        self.hass = hass
        self.db = Database(path or Path(hass.config.path(DB_FOLDER, DB_FILE)))
        # Executor calls; writes one at a time, held by a backup while HA copies the database file;
        # closing waits for running calls (template kit, _kit/database.py).
        self.access = DatabaseAccess(hass, name=self.db.path.name, path=str(self.db.path))
        # baby id -> display name (the babies table)
        self.babies: dict[str, str] = {}
        # baby id -> panel settings (see BABY_SETTINGS)
        self.settings: dict[str, dict[str, Any]] = {}
        self.last_sync: datetime | None = None
        self._states: dict[str, BabyState] = {}
        self._refresh_lock = asyncio.Lock()
        self._listeners: list[CALLBACK_TYPE] = []
        self._baby_listeners: list[Callable[[str], None]] = []

    async def _run(self, func: Callable[..., Any], *args: Any) -> Any:
        return await self.access.run(func, *args)

    async def async_open(self) -> None:
        await self._run(self.db.open)
        self.babies = await self._run(self.db.babies)
        self.settings = await self._run(self.db.baby_settings)
        if last_sync := await self._run(self.db.meta, "last_sync"):
            self.last_sync = as_utc(last_sync)
        await self.async_refresh()

    async def async_close(self) -> None:
        await self.access.close(self.db.close)

    # MARK: baby settings

    def baby_settings(self, baby_id: str) -> dict[str, Any]:
        """A baby's panel settings, defaults filled in."""
        return {**BABY_SETTINGS, **self.settings.get(baby_id, {})}

    async def async_set_baby_settings(
        self, baby_id: str, changes: dict[str, Any]
    ) -> dict[str, Any]:
        """Store panel settings (not log data: no sync stamp, no entity refresh)."""
        if baby_id not in self.babies:
            raise KeyError(baby_id)
        unknown = set(changes) - set(BABY_SETTINGS)
        if unknown:
            raise ValueError(f"unknown settings: {', '.join(sorted(unknown))}")

        def run() -> None:
            with self.db.transaction() as tx:
                for key, value in changes.items():
                    tx.set_baby_setting(baby_id, key, value)

        async with self.access.writing():
            await self._run(run)
        self.settings[baby_id] = {**self.settings.get(baby_id, {}), **changes}
        return self.baby_settings(baby_id)

    # MARK: listeners

    @callback
    def async_add_listener(self, listener: CALLBACK_TYPE) -> CALLBACK_TYPE:
        self._listeners.append(listener)
        return lambda: self._listeners.remove(listener)

    @callback
    def async_add_baby_listener(self, listener: Callable[[str], None]) -> CALLBACK_TYPE:
        """Called with the baby id when a baby is added or renamed."""
        self._baby_listeners.append(listener)
        return lambda: self._baby_listeners.remove(listener)

    def state(self, baby_id: str) -> BabyState | None:
        return self._states.get(baby_id)

    async def async_refresh(self, *_: Any) -> None:
        """Recompute every baby's state and tell the entities. Runs after every
        change, and at local midnight so "today" totals reset."""
        async with self._refresh_lock:
            try:
                self._states = await self._run(self._compute_states, list(self.babies))
            except Exception:
                # The records are saved either way; keep the last state.
                _LOGGER.exception("Couldn't recompute the baby log state")
                return
        for listener in list(self._listeners):
            listener()

    def _compute_states(self, baby_ids: list[str]) -> dict[str, BabyState]:
        now = dt_util.utcnow()
        tz = dt_util.get_default_time_zone()
        return {baby_id: self._compute_state(baby_id, now, tz) for baby_id in baby_ids}

    def _compute_state(self, baby_id: str, now: datetime, tz: Any) -> BabyState:
        today = now.astimezone(tz).date()
        day_start = datetime.combine(today, time.min, tz)
        return BabyState(
            active=self.active_session(baby_id),
            last_feed=self.latest(baby_id, FEED_KINDS, ended=True),
            last_sleep=self.latest(baby_id, [KIND_SLEEP], ended=True),
            last_diaper=self.latest(baby_id, [KIND_DIAPER]),
            last_poop=self.latest(baby_id, [KIND_DIAPER], pooped=True),
            totals=today_totals(
                self.between(
                    baby_id,
                    day_start - timedelta(days=BASELINE_DAYS),
                    day_start + timedelta(days=1),
                ),
                today,
                tz,
            ),
            prediction=predict(self.window(baby_id, now - timedelta(days=PREDICT_DAYS)), now, tz),
        )

    async def _changed(self, new_babies: Iterable[str]) -> None:
        await self.async_refresh()
        for baby_id in new_babies:
            for listener in list(self._baby_listeners):
                listener(baby_id)

    # MARK: writes

    def _write(self, tx: Transaction, record: Record, babies: dict[str, str]) -> str:
        """Last-write-wins on `modified_at`. Returns "accepted", "unchanged"
        (identical to the current version, e.g. a retry) or "stale" (older
        than the current version; kept in history only)."""
        raw = tx.record(record.id)
        current = Record.from_dict(raw) if raw else None
        if current is not None:
            if record == current:
                return "unchanged"
            if record.modified_at < current.modified_at:
                tx.archive(_row(record))
                return "stale"
            tx.archive(_row(current))
        if record.baby_id not in babies:
            babies[record.baby_id] = DEFAULT_BABY_NAME
            tx.set_baby(record.baby_id, DEFAULT_BABY_NAME)
        tx.put(_row(record))
        return "accepted"

    @staticmethod
    def _set_baby(tx: Transaction, babies: dict[str, str], baby_id: str, name: str | None) -> bool:
        current = babies.get(baby_id)
        if current is not None and (name is None or name == current):
            return False
        babies[baby_id] = name or current or DEFAULT_BABY_NAME
        tx.set_baby(baby_id, babies[baby_id])
        return True

    async def _async_write(
        self, func: Callable[[Transaction, dict[str, str]], tuple[bool, Any]]
    ) -> Any:
        """Run `func(tx, babies)` in one transaction. It returns (changed,
        result); a change stamps `last_sync` and refreshes the entities."""
        async with self.access.writing():

            def run() -> tuple[bool, Any, dict[str, str], datetime]:
                babies = dict(self.babies)
                now = dt_util.utcnow()
                with self.db.transaction() as tx:
                    changed, result = func(tx, babies)
                    if changed:
                        tx.set_meta("last_sync", now.isoformat())
                return changed, result, babies, now

            changed, result, babies, now = await self._run(run)
        if changed:
            touched = [b for b, name in babies.items() if self.babies.get(b) != name]
            self.babies = babies
            self.last_sync = now
            await self._changed(touched)
        return result

    async def async_upsert(
        self, incoming: Iterable[dict[str, Any]], babies: Iterable[dict[str, Any]] = ()
    ) -> dict[str, list[str]]:
        """Write versions sent by a client. Retries of the current version are
        reported as accepted so the client can mark them synced."""
        records = [Record.from_dict(raw) for raw in incoming]
        baby_names = [(b["id"], b.get("name")) for b in babies]

        def run(tx: Transaction, known: dict[str, str]) -> tuple[bool, dict[str, list[str]]]:
            changed = False
            for baby_id, name in baby_names:
                changed |= self._set_baby(tx, known, baby_id, name)
            accepted: list[str] = []
            stale: list[str] = []
            for record in records:
                outcome = self._write(tx, record, known)
                (stale if outcome == "stale" else accepted).append(record.id)
                changed |= outcome != "unchanged"
            return changed, {"accepted": accepted, "stale": stale}

        return await self._async_write(run)

    async def async_delete(
        self, ids: Iterable[str], deleted_at: datetime | None = None
    ) -> dict[str, list[str]]:
        """Soft delete: a new version with `deleted_at` (and `modified_at`) set
        to `deleted_at`, defaulting to now. Already-deleted and unknown ids are
        reported but not an error, so the client can always mark them synced."""
        when = as_utc(deleted_at) if deleted_at else dt_util.utcnow()
        ids = list(ids)

        def run(tx: Transaction, babies: dict[str, str]) -> tuple[bool, dict[str, list[str]]]:
            out: dict[str, list[str]] = {
                "deleted": [],
                "already_deleted": [],
                "missing": [],
                "stale": [],
            }
            for record_id in ids:
                raw = tx.record(record_id)
                if raw is None:
                    out["missing"].append(record_id)
                    continue
                current = Record.from_dict(raw)
                if current.is_deleted:
                    out["already_deleted"].append(record_id)
                elif (
                    self._write(tx, replace(current, deleted_at=when, modified_at=when), babies)
                    == "stale"
                ):
                    out["stale"].append(record_id)
                else:
                    out["deleted"].append(record_id)
            return bool(out["deleted"] or out["stale"]), out

        return await self._async_write(run)

    async def async_import(
        self,
        baby_id: str,
        records: list[dict[str, Any]],
        replace_all: bool,
        name: str | None = None,
    ) -> dict[str, int]:
        """Bulk import for one baby, same semantics as the iOS backup import.

        merge:   ids HA doesn't know yet are added; everything else is skipped.
        replace: the file is authoritative. Entries whose content differs from
                 HA's current version (including soft-deleted ones) get a new
                 version stamped now; the baby's live records that aren't in
                 the file are soft-deleted. Nothing is removed.
        Soft-deleted entries in the file (`deleted_at`) arrive soft-deleted.
        Older versions given with an entry (`history`) are kept in its history
        (exact copies of versions HA already has are skipped)."""
        incoming = [Record.from_dict({**raw, "baby_id": baby_id}) for raw in records]
        versions = [
            Record.from_dict({**v, "id": record.id, "baby_id": baby_id})
            for raw, record in zip(records, incoming, strict=True)
            for v in raw.get("history", [])
        ]

        def run(tx: Transaction, babies: dict[str, str]) -> tuple[bool, dict[str, int]]:
            now = dt_util.utcnow()
            counts = dict.fromkeys(
                ("imported", "updated", "unchanged", "skipped", "deleted", "versions"), 0
            )
            self._set_baby(tx, babies, baby_id, name)
            for version in versions:
                counts["versions"] += tx.archive(_row(version))
            for record in incoming:
                raw = tx.record(record.id)
                current = Record.from_dict(raw) if raw else None
                if current is None:
                    self._write(tx, record, babies)
                    counts["imported"] += 1
                elif not replace_all:
                    counts["skipped"] += 1
                elif current.same_content(record):
                    counts["unchanged"] += 1
                else:
                    self._write(
                        tx, replace(record, modified_at=max(now, current.modified_at)), babies
                    )
                    counts["updated"] += 1
            if replace_all:
                in_file = {r.id for r in incoming}
                for raw in tx.select(_live(baby_id)):
                    current = Record.from_dict(raw)
                    if current.id not in in_file:
                        self._write(tx, replace(current, deleted_at=now, modified_at=now), babies)
                        counts["deleted"] += 1
            return True, counts

        return await self._async_write(run)

    async def async_add_photo(
        self,
        baby_id: str,
        data: bytes,
        content_type: str | None,
        at: datetime | None = None,
        caption: str | None = None,
        record_id: str | None = None,
        modified_at: datetime | None = None,
        default_at: datetime | None = None,
    ) -> tuple[Record, dict[str, Any]]:
        """A photo or video entry with its file (photos.py, videos.py). A video / Live Photo (a
        .mov or .mp4) is detected and stored as the record's file, dated by its creation time;
        otherwise it is an image, dated by its EXIF time. `at` wins when given, else the file's own
        time, else `default_at`, else now. Sending the same `record_id` again (a retry) returns the
        stored entry. Raises photos.PhotoError / videos.VideoError for a bad file."""
        tz = dt_util.get_default_time_zone()
        now = dt_util.utcnow()
        is_video = videos.looks_like_video(data, content_type)
        if is_video:
            vinfo = await self._run(videos.inspect, data, content_type)
            ext, ct, width, height, duration = (
                vinfo.ext,
                vinfo.content_type,
                vinfo.width,
                vinfo.height,
                vinfo.duration,
            )
            taken = vinfo.taken  # the container creation time, already aware UTC
        else:
            info = await self._run(photos.inspect, data, content_type)
            ext, ct, width, height, duration = (
                info.ext,
                info.content_type,
                info.width,
                info.height,
                None,
            )
            taken = info.taken.replace(tzinfo=tz) if info.taken else None  # EXIF: camera-local time
        if at is None:
            at = taken or default_at or now
        at = as_utc(at)
        record_id = record_id or str(uuid.uuid4()).upper()
        local = at.astimezone(tz)
        folder = Path(f"{local:%Y}") / f"{local:%m}" / f"{local:%d}"
        record = Record(
            id=record_id,
            baby_id=baby_id,
            kind=KIND_PHOTO,
            started_at=at,
            modified_at=as_utc(modified_at) if modified_at else now,
            comment=(caption or "").strip() or None,
        )

        def run(
            tx: Transaction, babies: dict[str, str]
        ) -> tuple[bool, tuple[Record, dict[str, Any]]]:
            if (raw := tx.record(record_id)) is not None:
                existing = tx.photo(record_id)
                if raw["kind"] != KIND_PHOTO or existing is None:
                    raise photos.PhotoError(f"{record_id} is already an entry that isn't a photo")
                return False, (Record.from_dict(raw), existing)
            base = self.db.path.parent
            (base / folder).mkdir(parents=True, exist_ok=True)
            file = (folder / f"{record_id}.{ext}").as_posix()
            photo = {
                "record_id": record_id,
                "file": file,
                "thumb": None,  # thumbnails render on demand now (pictures.py); the column stays
                "content_type": ct,
                "size": len(data),
                "width": width,
                "height": height,
                # Video columns (schema 5): the stored file is itself the video, so `video` points
                # at it; None for a plain photo. A companion still would keep `file` as the still.
                "video": file if is_video else None,
                "video_content_type": ct if is_video else None,
                "duration": duration,
            }
            _write_file(base / photo["file"], data)
            self._write(tx, record, babies)
            tx.put_photo(photo)
            return True, (record, photo)

        return await self._async_write(run)

    def photo(self, record_id: str) -> tuple[Record, dict[str, Any], Path] | None:
        """A live photo entry, its row and the folder its paths are relative to."""
        raw = self.db.record(record_id)
        if raw is None or raw["kind"] != KIND_PHOTO or raw["deleted_at"] is not None:
            return None
        row = self.db.photo(record_id)
        return (Record.from_dict(raw), row, self.db.path.parent) if row else None

    async def async_edit(self, record_id: str, **changes: Any) -> Record:
        """A new version of a record with `changes` (e.g. comment, started_at),
        stamped now; the old one goes to history. Raises KeyError for an unknown
        or deleted record."""

        def run(tx: Transaction, babies: dict[str, str]) -> tuple[bool, Record]:
            raw = tx.record(record_id)
            if raw is None or raw["deleted_at"] is not None:
                raise KeyError(record_id)
            current = Record.from_dict(raw)
            updated = replace(
                current, **changes, modified_at=max(dt_util.utcnow(), current.modified_at)
            )
            if updated.same_content(current):
                return False, current
            self._write(tx, updated, babies)
            return True, updated

        return await self._async_write(run)

    # MARK: queries (synchronous: call them in the executor)

    def _records(
        self, where: Q, order: str = "started_at", limit: int | None = None
    ) -> list[Record]:
        return [Record.from_dict(raw) for raw in self.db.select(where, order, limit)]

    def history(self, ids: Iterable[str]) -> dict[str, list[Record]]:
        """Older versions per record id, oldest first."""
        return {rid: [Record.from_dict(v) for v in vs] for rid, vs in self.db.history(ids).items()}

    def for_baby(self, baby_id: str, include_deleted: bool = False) -> list[Record]:
        """All of a baby's records, oldest first (exports)."""
        return self._records(eq(baby_id=baby_id) if include_deleted else _live(baby_id))

    def window(self, baby_id: str, since: datetime) -> list[Record]:
        """Live records started at or after `since`, plus active sessions
        started earlier, oldest first."""
        running = eq(ended_at=None) & _SESSIONS
        return self._records(_live(baby_id) & (Q("started_at >= ?", since) | running))

    def between(self, baby_id: str, start: datetime, end: datetime) -> list[Record]:
        """Live records overlapping [start, end): point events started in it,
        sessions started before `end` that ended at or after `start` or are
        still running. Oldest first."""
        running = eq(ended_at=None) & _SESSIONS
        overlaps = Q("started_at >= ? OR ended_at >= ?", start, start) | running
        return self._records(_live(baby_id) & Q("started_at < ?", end) & overlaps)

    def latest(
        self,
        baby_id: str,
        kinds: Iterable[str],
        ended: bool | None = None,
        pooped: bool | None = None,
    ) -> Record | None:
        """The newest live record of these kinds (by start)."""
        where = _live(baby_id) & one_of("kind", kinds)
        if ended is not None:
            where &= Q("ended_at IS NOT NULL") if ended else eq(ended_at=None)
        if pooped is not None:
            where &= eq(pooped=pooped)
        raw = self.db.first(where, "started_at DESC")
        return Record.from_dict(raw) if raw else None

    def first_entry(self, baby_id: str) -> Record | None:
        """The baby's oldest live record (where history starts)."""
        raw = self.db.first(_live(baby_id), "started_at")
        return Record.from_dict(raw) if raw else None

    def comments(
        self,
        baby_id: str,
        before: datetime | None = None,
        since: datetime | None = None,
        limit: int | None = None,
        before_cursor: tuple[datetime, str] | None = None,
    ) -> list[Record]:
        """Live journal entries (comments) started in [since, before), newest first."""
        return self.entries(baby_id, [KIND_COMMENT], before, since, limit, before_cursor)

    def entries(
        self,
        baby_id: str,
        kinds: Iterable[str] | None = None,
        before: datetime | None = None,
        since: datetime | None = None,
        limit: int | None = None,
        before_cursor: tuple[datetime, str] | None = None,
    ) -> list[Record]:
        """Live records (of `kinds`, default all) started in [since, before),
        newest first (ties by id). `before_cursor` (time, id of the last entry
        of a page) continues after that entry."""
        where = _live(baby_id)
        if kinds is not None:
            where &= one_of("kind", kinds)
        if before_cursor is not None:
            at, record_id = before_cursor
            where &= Q("started_at < ? OR (started_at = ? AND id > ?)", at, at, record_id)
        if before is not None:
            where &= Q("started_at < ?", before)
        if since is not None:
            where &= Q("started_at >= ?", since)
        return self._records(where, "started_at DESC, id", limit)

    def active_session(self, baby_id: str) -> Record | None:
        return self.latest(baby_id, SESSION_KINDS, ended=False)

    def count(self, baby_id: str | None = None) -> int:
        if baby_id is None:
            return self.db.count(_LIVE)
        return self.db.count(_live(baby_id))

    async def async_list(
        self,
        since: datetime | None = None,
        summary: bool = False,
        baby_id: str | None = None,
        include_history: bool = False,
        include_photos: bool = False,
    ) -> dict[str, Any]:
        """Current versions (soft-deleted ones included, with `deleted_at`)
        modified after `since`, or all when None. `summary` returns only id,
        modified_at and deleted_at, which is enough for a client to diff
        against its own store."""

        def run() -> dict[str, Any]:
            where: list[Q] = []
            if not include_photos:
                # Photo entries only for clients that know them (the app before photos would choke).
                where.append(Q("kind != ?", KIND_PHOTO))
            if baby_id is not None:
                where.append(eq(baby_id=baby_id))
            if since is not None:
                where.append(Q("modified_at > ?", as_utc(since)))
            records = self._records(all_of(*where))
            history = self.db.history(r.id for r in records) if include_history else {}

            def render(r: Record) -> dict[str, Any]:
                if summary:
                    out = {
                        "id": r.id,
                        "modified_at": r.modified_at.isoformat(),
                        "deleted_at": _iso(r.deleted_at),
                    }
                else:
                    out = r.as_dict()
                if include_history:
                    out["history"] = [Record.from_dict(v).as_dict() for v in history.get(r.id, [])]
                return out

            return {
                "babies": [{"id": i, "name": n} for i, n in self.babies.items()],
                "records": [render(r) for r in records],
                "count": self.count(baby_id),
            }

        return await self._run(run)
