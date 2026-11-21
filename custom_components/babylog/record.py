"""One version of a baby log entry."""

from __future__ import annotations

from dataclasses import dataclass, fields
from datetime import datetime, timedelta
from typing import Any

from homeassistant.util import dt as dt_util

from .const import SESSION_KINDS


@dataclass(slots=True, frozen=True)
class Record:
    """One version of a log entry, mirroring `LogEntry` in the iOS app."""

    id: str
    baby_id: str
    kind: str
    started_at: datetime
    modified_at: datetime
    ended_at: datetime | None = None
    wet: bool = False
    pooped: bool = False
    left_breast: bool = False
    right_breast: bool = False
    amount_ml: int | None = None
    amount_confirmed: bool = False
    comment: str | None = None
    deleted_at: datetime | None = None

    @property
    def is_deleted(self) -> bool:
        return self.deleted_at is not None

    @property
    def is_session(self) -> bool:
        return self.kind in SESSION_KINDS

    @property
    def side(self) -> str | None:
        if self.left_breast and self.right_breast:
            return "both"
        if self.left_breast:
            return "left"
        if self.right_breast:
            return "right"
        return None

    @property
    def duration(self) -> timedelta | None:
        """Length of an ended session; None while active or for point events."""
        if not self.is_session or self.ended_at is None:
            return None
        return self.ended_at - self.started_at

    def same_content(self, other: Record) -> bool:
        """Equal apart from `modified_at` (i.e. writing it would change nothing)."""
        return all(
            getattr(self, f.name) == getattr(other, f.name)
            for f in fields(self)
            if f.name != "modified_at"
        )

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "baby_id": self.baby_id,
            "kind": self.kind,
            "started_at": self.started_at.isoformat(),
            "ended_at": _iso(self.ended_at),
            "wet": self.wet,
            "pooped": self.pooped,
            "left_breast": self.left_breast,
            "right_breast": self.right_breast,
            "amount_ml": self.amount_ml,
            "amount_confirmed": self.amount_confirmed,
            "comment": self.comment,
            "modified_at": self.modified_at.isoformat(),
            "deleted_at": _iso(self.deleted_at),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Record:
        """Build from validated service data or from stored JSON."""
        return cls(
            id=data["id"],
            baby_id=data["baby_id"],
            kind=data["kind"],
            started_at=as_utc(data["started_at"]),
            ended_at=as_utc(data["ended_at"]) if data.get("ended_at") else None,
            wet=bool(data.get("wet", False)),
            pooped=bool(data.get("pooped", False)),
            left_breast=bool(data.get("left_breast", False)),
            right_breast=bool(data.get("right_breast", False)),
            amount_ml=data.get("amount_ml"),
            amount_confirmed=bool(data.get("amount_confirmed", False)),
            comment=data.get("comment"),
            modified_at=as_utc(data["modified_at"]),
            deleted_at=as_utc(data["deleted_at"]) if data.get("deleted_at") else None,
        )


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def as_utc(value: datetime | str) -> datetime:
    """Parse/normalize to an aware UTC datetime. Naive values are taken as UTC."""
    if isinstance(value, str):
        parsed = dt_util.parse_datetime(value)
        if parsed is None:
            raise ValueError(f"Invalid datetime: {value}")
        value = parsed
    if value.tzinfo is None:
        value = value.replace(tzinfo=dt_util.UTC)
    return dt_util.as_utc(value)
