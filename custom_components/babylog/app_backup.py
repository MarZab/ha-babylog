"""Conversion to/from the iOS app's backup file (`BackupFile` in LogEntry.swift).

The app decodes with `JSONDecoder.dateDecodingStrategy = .iso8601`, which
rejects fractional seconds, so dates are written as `YYYY-MM-DDTHH:MM:SSZ`.
Keys the app doesn't know yet (`babyId`, `modifiedAt`, `syncedAt`,
`deletedAt`, `baby`, `history`)
are ignored by older app versions.

`history` (only with `include_history`) lists an entry's older versions in
the same entry format, oldest first; `babylog.import` keeps them as the
record's history, so a file with history moves the whole log.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
import uuid

from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util
import voluptuous as vol

from .const import ALL_KINDS
from .record import Record, as_utc

BACKUP_VERSION = 1


def _ios_date(value: datetime) -> str:
    return dt_util.as_utc(value).strftime("%Y-%m-%dT%H:%M:%SZ")


def _optional(validator: Any) -> Any:
    return vol.Any(None, validator)


BACKUP_ENTRY_SCHEMA = vol.Schema(
    {
        vol.Optional("id"): _optional(cv.string),
        vol.Required("startedAt"): cv.datetime,
        vol.Optional("endedAt"): _optional(cv.datetime),
        vol.Required("kindRaw"): vol.In(ALL_KINDS),
        vol.Optional("wet", default=False): cv.boolean,
        vol.Optional("pooped", default=False): cv.boolean,
        vol.Optional("leftBoob", default=False): cv.boolean,
        vol.Optional("rightBoob", default=False): cv.boolean,
        vol.Optional("amountMl"): _optional(vol.All(vol.Coerce(int), vol.Range(min=0))),
        vol.Optional("amountConfirmed", default=False): cv.boolean,
        vol.Optional("comment"): _optional(cv.string),
        vol.Optional("modifiedAt"): _optional(cv.datetime),
        vol.Optional("deletedAt"): _optional(cv.datetime),
    },
    extra=vol.ALLOW_EXTRA,
)

BACKUP_ENTRY_WITH_HISTORY_SCHEMA = BACKUP_ENTRY_SCHEMA.extend(
    {vol.Optional("history", default=list): [BACKUP_ENTRY_SCHEMA]}
)

BACKUP_FILE_SCHEMA = vol.Schema(
    {
        vol.Required("version"): vol.Coerce(int),
        vol.Optional("exportedAt"): _optional(cv.datetime),
        vol.Optional("baby"): _optional(
            vol.Schema(
                {vol.Required("id"): cv.string, vol.Optional("name"): cv.string},
                extra=vol.ALLOW_EXTRA,
            )
        ),
        vol.Required("entries"): [BACKUP_ENTRY_WITH_HISTORY_SCHEMA],
    },
    extra=vol.ALLOW_EXTRA,
)


def _entry(r: Record) -> dict[str, Any]:
    modified = _ios_date(r.modified_at)
    return {
        "id": r.id,
        "babyId": r.baby_id,
        "startedAt": _ios_date(r.started_at),
        "endedAt": _ios_date(r.ended_at) if r.ended_at else None,
        "kindRaw": r.kind,
        "wet": r.wet,
        "pooped": r.pooped,
        "leftBoob": r.left_breast,
        "rightBoob": r.right_breast,
        "amountMl": r.amount_ml,
        "amountConfirmed": r.amount_confirmed,
        "comment": r.comment,
        "modifiedAt": modified,
        "syncedAt": modified,
        **({"deletedAt": _ios_date(r.deleted_at)} if r.deleted_at else {}),
    }


def export_backup(
    records: list[Record],
    baby_id: str,
    name: str | None,
    include_deleted: bool = False,
    history: dict[str, list[Record]] | None = None,
) -> dict[str, Any]:
    """One baby's current records as an app-importable backup file.

    Soft-deleted entries are left out unless `include_deleted` is set; an app
    that doesn't know `deletedAt` would import them as live, so only use that
    for archiving or for an app version that understands it. `syncedAt` equals
    `modifiedAt` because these entries are exactly what HA holds, so importing
    this file on the phone doesn't trigger a re-upload.

    `history` (record id -> older versions, oldest first) adds each entry's
    older versions under `history`; without it only current versions."""
    records = sorted(
        (r for r in records if include_deleted or not r.is_deleted), key=lambda r: r.started_at
    )
    entries = []
    for r in records:
        entry = _entry(r)
        if history is not None:
            entry["history"] = [_entry(v) for v in history.get(r.id, [])]
        entries.append(entry)
    return {
        "version": BACKUP_VERSION,
        "exportedAt": _ios_date(dt_util.utcnow()),
        "baby": {"id": baby_id, "name": name},
        "entries": entries,
    }


def parse_backup(data: Any) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Validate an app backup file and convert its entries to record dicts
    (without `baby_id`). Returns (validated file, records).

    Entries without `modifiedAt` (backups from before sync existed) take the
    file's `exportedAt`, i.e. "this is how it looked at export time". An
    entry's older versions (`history`) become `history`: record dicts with the
    entry's id."""
    backup = BACKUP_FILE_SCHEMA(data)
    fallback = as_utc(backup.get("exportedAt") or dt_util.utcnow())

    def record(entry: dict[str, Any], record_id: str) -> dict[str, Any]:
        return {
            "id": record_id,
            "kind": entry["kindRaw"],
            "started_at": entry["startedAt"],
            "ended_at": entry.get("endedAt"),
            "wet": entry["wet"],
            "pooped": entry["pooped"],
            "left_breast": entry["leftBoob"],
            "right_breast": entry["rightBoob"],
            "amount_ml": entry.get("amountMl"),
            "amount_confirmed": entry["amountConfirmed"],
            "comment": entry.get("comment"),
            "modified_at": entry.get("modifiedAt") or fallback,
            "deleted_at": entry.get("deletedAt"),
        }

    records = []
    for entry in backup["entries"]:
        # Swift's `UUID().uuidString` is upper-case; match it for new ids.
        record_id = entry.get("id") or str(uuid.uuid4()).upper()
        records.append(
            {
                **record(entry, record_id),
                "history": [record(v, record_id) for v in entry.get("history", [])],
            }
        )
    return backup, records
