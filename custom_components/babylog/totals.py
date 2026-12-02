"""Today's milk and sleep, and how they compare with a typical day last week.

`*_pct` is today so far as a percentage of the average full day over the
previous 14 days (only days with any entries count, so a gap in logging doesn't
drag the average down). Recomputed on every change and at midnight.

The functions take a baby's live records covering the days they look at
(`BabyLogStore.between`).
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import date, datetime, time, timedelta, tzinfo
from typing import Any

from .const import KIND_BOTTLE, KIND_FEEDING, KIND_SLEEP
from .record import Record

BASELINE_DAYS = 14


def milk_between(records: Iterable[Record], start: datetime, end: datetime) -> int:
    return sum(
        r.amount_ml or 0 for r in records if r.kind == KIND_BOTTLE and start <= r.started_at < end
    )


def sleep_between(records: Iterable[Record], start: datetime, end: datetime) -> float:
    """Finished sleep inside [start, end), overlapping entries counted once."""
    spans = sorted(
        (max(r.started_at, start), min(r.ended_at, end))
        for r in records
        if r.kind == KIND_SLEEP
        and r.ended_at is not None
        and r.ended_at > start
        and r.started_at < end
    )
    total, reach = timedelta(), start
    for a, b in spans:
        a = max(a, reach)
        if b > a:
            total += b - a
            reach = b
    return total.total_seconds() / 60


def pct(today: float, baseline: list[float]) -> int | None:
    if not baseline or (avg := sum(baseline) / len(baseline)) <= 0:
        return None
    return round(100 * today / avg)


def baseline_days(
    records: list[Record], before: date, tz: tzinfo
) -> list[tuple[datetime, datetime]]:
    """The (up to) BASELINE_DAYS local days before `before` that have any entries."""
    days = []
    for back in range(1, BASELINE_DAYS + 1):
        d0 = datetime.combine(before - timedelta(days=back), time.min, tz)
        d1 = d0 + timedelta(days=1)
        if any(d0 <= r.started_at < d1 for r in records):
            days.append((d0, d1))
    return days


def today_totals(records: list[Record], today: date, tz: tzinfo) -> dict[str, dict[str, Any]]:
    """{"feeding": {...attrs}, "sleeping": {...attrs}} from records covering
    the BASELINE_DAYS days before `today` and `today`."""
    start = datetime.combine(today, time.min, tz)
    end = start + timedelta(days=1)
    past_days = baseline_days(records, today, tz)

    milk_today = milk_between(records, start, end)
    sleep_today = sleep_between(records, start, end)
    feeds_today = sum(
        1 for r in records if r.kind in (KIND_FEEDING, KIND_BOTTLE) and start <= r.started_at < end
    )
    return {
        "feeding": {
            "milk_today_ml": milk_today,
            "milk_today_pct": pct(milk_today, [milk_between(records, a, b) for a, b in past_days]),
            "feeds_today": feeds_today,
        },
        "sleeping": {
            "sleep_today_min": round(sleep_today),
            "sleep_today_pct": pct(
                sleep_today, [sleep_between(records, a, b) for a, b in past_days]
            ),
        },
    }
