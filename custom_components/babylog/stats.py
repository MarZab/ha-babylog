"""Statistics for the Junior panel, computed from the stored records (not from
sensors or the recorder), so history reaches back as far as the app has data.

Days are local calendar days. Sessions crossing midnight are split across the
days they cover; an active session runs to "now".
"""

from __future__ import annotations

from bisect import bisect_right
from datetime import date, datetime, time, timedelta, tzinfo
import itertools
from typing import Any

from .const import KIND_BOTTLE, KIND_COMMENT, KIND_DIAPER, KIND_FEEDING, KIND_PHOTO, KIND_SLEEP
from .record import Record
from .totals import BASELINE_DAYS, baseline_days, milk_between, pct, sleep_between

# Sleep inside [NIGHT_START, 24:00) or [00:00, NIGHT_END) counts as night sleep.
NIGHT_START = time(19, 0)
NIGHT_END = time(7, 0)
FEED_KINDS = (KIND_FEEDING, KIND_BOTTLE)
SESSION_KINDS = (KIND_FEEDING, KIND_BOTTLE, KIND_SLEEP)


def _minutes(delta: timedelta) -> float:
    return delta.total_seconds() / 60


def _overlap(a0: datetime, a1: datetime, b0: datetime, b1: datetime) -> timedelta:
    return max(timedelta(), min(a1, b1) - max(a0, b0))


def _merge(spans: list[tuple[datetime, datetime]]) -> list[tuple[datetime, datetime]]:
    """Overlapping or touching spans joined."""
    out: list[tuple[datetime, datetime]] = []
    for a, b in sorted(spans):
        if out and a <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def _feed_type(r: Record) -> str:
    if r.kind == KIND_BOTTLE:
        return "bottle"
    return r.side if r.side in ("left", "right") else "breast"


def stats_range(start: date, days: int, tz: tzinfo) -> tuple[datetime, datetime]:
    """The records `compute_stats` needs: [start - BASELINE_DAYS, start + days)."""
    d0 = datetime.combine(start - timedelta(days=BASELINE_DAYS), time.min, tzinfo=tz)
    return d0, datetime.combine(start + timedelta(days=days), time.min, tzinfo=tz)


def compute_stats(
    records: list[Record],
    babies: dict[str, str],
    baby_id: str,
    start: date,
    days: int,
    now: datetime,
    tz: tzinfo,
) -> dict[str, Any]:
    """`records`: the baby's live records overlapping `stats_range`."""
    all_records = records
    bounds = [
        datetime.combine(start + timedelta(days=i), time.min, tzinfo=tz) for i in range(days + 1)
    ]
    range_start, range_end = bounds[0], bounds[-1]

    def end_of(r: Record) -> datetime:
        if r.kind in SESSION_KINDS:
            return r.ended_at or max(now, r.started_at)
        return r.started_at

    records = sorted(
        (r for r in all_records if r.started_at < range_end and end_of(r) >= range_start),
        key=lambda r: r.started_at,
    )

    out_days: list[dict[str, Any]] = []
    for i in range(days):
        d0, d1 = bounds[i], bounds[i + 1]
        out_days.append(
            {
                "date": (start + timedelta(days=i)).isoformat(),
                "elapsed": d0 <= now,
                "milk_ml": 0,
                "bottles": 0,
                "feeds": 0,
                "breast_feeds": 0,
                "feed_types": {"bottle": 0, "left": 0, "right": 0, "breast": 0},
                "feed_min": 0.0,
                "sleep_min": 0.0,
                "night_sleep_min": 0.0,
                "day_sleep_min": 0.0,
                "longest_sleep_min": 0.0,
                "sleeps": 0,
                "diapers": 0,
                "wet": 0,
                "poopy": 0,
            }
        )

    segments: list[dict[str, Any]] = []
    events: list[dict[str, Any]] = []
    # Per day: the sleep and feed time spans, merged afterwards, so entries
    # that overlap (logged twice, or a top-up during a feed) count once.
    sleep_spans: list[list[tuple[datetime, datetime]]] = [[] for _ in range(days)]
    feed_spans: list[list[tuple[datetime, datetime]]] = [[] for _ in range(days)]

    for r in records:
        r_end = end_of(r)
        # Only the days this record touches (the bounds are sorted).
        first = max(bisect_right(bounds, r.started_at) - 1, 0)
        last = min(bisect_right(bounds, r_end), days)
        for i in range(first, last):
            d0, d1 = bounds[i], bounds[i + 1]
            day = out_days[i]
            started_today = d0 <= r.started_at < d1

            if r.kind in SESSION_KINDS:
                seg_start, seg_end = max(r.started_at, d0), min(r_end, d1)
                if seg_end < seg_start or (seg_end == seg_start and not started_today):
                    continue
                segments.append(
                    {
                        "day": i,
                        "kind": r.kind,
                        "type": _feed_type(r) if r.kind in FEED_KINDS else "sleep",
                        "start": round(_minutes(seg_start - d0), 1),
                        "end": round(_minutes(seg_end - d0), 1),
                        "active": r.ended_at is None,
                        "amount_ml": r.amount_ml if started_today else None,
                    }
                )
                if r.kind == KIND_SLEEP:
                    sleep_spans[i].append((seg_start, seg_end))
                    if started_today:
                        day["sleeps"] += 1
                        day["longest_sleep_min"] = max(
                            day["longest_sleep_min"], _minutes(r_end - r.started_at)
                        )
                else:
                    feed_spans[i].append((seg_start, seg_end))
                    if started_today:
                        day["feeds"] += 1
                        day["feed_types"][_feed_type(r)] += 1
                        if r.kind == KIND_BOTTLE:
                            day["bottles"] += 1
                            day["milk_ml"] += r.amount_ml or 0
                        else:
                            day["breast_feeds"] += 1
            elif started_today:
                event = {"day": i, "kind": r.kind, "minute": round(_minutes(r.started_at - d0), 1)}
                if r.kind == KIND_DIAPER:
                    event.update(wet=r.wet, pooped=r.pooped)
                    day["diapers"] += 1
                    day["wet"] += int(r.wet)
                    day["poopy"] += int(r.pooped)
                elif r.kind in (KIND_COMMENT, KIND_PHOTO):
                    event["comment"] = r.comment
                events.append(event)

    for i, day in enumerate(out_days):
        d0, d1 = bounds[i], bounds[i + 1]
        nights = (
            (d0, datetime.combine(d0.date(), NIGHT_END, tzinfo=tz)),
            (datetime.combine(d0.date(), NIGHT_START, tzinfo=tz), d1),
        )
        sleep = _merge(sleep_spans[i])
        day["sleep_min"] = sum(_minutes(b - a) for a, b in sleep)
        day["night_sleep_min"] = sum(
            _minutes(_overlap(a, b, n0, n1)) for a, b in sleep for n0, n1 in nights
        )
        day["feed_min"] = sum(_minutes(b - a) for a, b in _merge(feed_spans[i]))
        day["day_sleep_min"] = day["sleep_min"] - day["night_sleep_min"]
        for key in (
            "feed_min",
            "sleep_min",
            "night_sleep_min",
            "day_sleep_min",
            "longest_sleep_min",
        ):
            day[key] = round(day[key])

    feed_starts = [
        r.started_at for r in records if r.kind in FEED_KINDS and r.started_at >= range_start
    ]
    gaps = [_minutes(b - a) for a, b in itertools.pairwise(feed_starts)]
    elapsed = [d for d in out_days if d["elapsed"]] or out_days
    n = len(elapsed)

    def total(key: str) -> int:
        return sum(d[key] for d in out_days)

    # Per-day average of the range vs the week before it (for a single day:
    # that day, so far if it's today).
    baseline = baseline_days(all_records, start, tz)
    summary = {
        "milk_pct": pct(
            total("milk_ml") / n, [milk_between(all_records, a, b) for a, b in baseline]
        ),
        "sleep_pct": pct(
            total("sleep_min") / n, [sleep_between(all_records, a, b) for a, b in baseline]
        ),
        "milk_ml": total("milk_ml"),
        "milk_ml_per_day": round(total("milk_ml") / n),
        "bottles": total("bottles"),
        "feeds": total("feeds"),
        "feeds_per_day": round(total("feeds") / n, 1),
        "avg_feed_interval_min": round(sum(gaps) / len(gaps)) if gaps else None,
        "sleep_min_per_day": round(total("sleep_min") / n),
        "night_sleep_min_per_day": round(total("night_sleep_min") / n),
        "longest_sleep_min": max((d["longest_sleep_min"] for d in out_days), default=0),
        "diapers": total("diapers"),
        "diapers_per_day": round(total("diapers") / n, 1),
        "wet": total("wet"),
        "poopy": total("poopy"),
        "feed_types": {
            key: sum(d["feed_types"][key] for d in out_days)
            for key in ("bottle", "left", "right", "breast")
        },
        "night_sleep_min": total("night_sleep_min"),
        "day_sleep_min": total("day_sleep_min"),
    }

    return {
        "baby": {"id": baby_id, "name": babies.get(baby_id)},
        "babies": [{"id": i, "name": name} for i, name in babies.items()],
        "start": start.isoformat(),
        "days": out_days,
        "segments": segments,
        "events": events,
        "summary": summary,
        "night": {"start": NIGHT_START.strftime("%H:%M"), "end": NIGHT_END.strftime("%H:%M")},
        "now": now.isoformat(),
    }
