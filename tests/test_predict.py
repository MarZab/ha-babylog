"""What the predictor says happened last (feed, nap, night), on a few regular days."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from custom_components.babylog.predict import as_of, predict
from custom_components.babylog.record import Record

DAY0 = datetime(2026, 11, 1, tzinfo=UTC)
NOW = DAY0 + timedelta(days=6, hours=16)  # 16:00 on the 7th day


def rec(n: int, kind: str, start: datetime, end: datetime | None, **fields) -> Record:
    return Record(id=f"R{n}", baby_id="b", kind=kind, started_at=start, ended_at=end, modified_at=start, **fields)


def days(until: datetime = NOW) -> list[Record]:
    """Bed 19:30, up 01:00-01:20 to feed, morning wake 06:00; naps 09:00-10:00 and
    13:00-14:30; feeds at 06, 09, 12, 15, 18 (the 15:00 one topped up with a bottle)."""
    out: list[Record] = []
    for d in range(7):
        day = DAY0 + timedelta(days=d)
        h = lambda hours, minutes=0, base=day: base + timedelta(hours=hours, minutes=minutes)  # noqa: E731
        out += [
            rec(len(out), "sleep", h(-4, -30), h(1)),
            rec(len(out) + 1, "feeding", h(1), h(1, 15), left_breast=True),
            rec(len(out) + 2, "sleep", h(1, 20), h(6)),
            rec(len(out) + 3, "sleep", h(9, 10), h(10)),
            rec(len(out) + 4, "sleep", h(13), h(14, 30)),
        ]
        for i, hour in enumerate((6, 9, 12, 15, 18)):
            out.append(rec(len(out), "feeding", h(hour), h(hour, 20), right_breast=True))
            if hour == 15:
                out.append(rec(len(out), "bottle", h(hour, 25), h(hour, 35), amount_ml=60))
    return as_of(out, until)


def test_last_feed_nap_and_night() -> None:
    p = predict(days(), NOW, UTC)
    today = DAY0 + timedelta(days=6)

    # The 15:00 feed and its 15:25 top-up are one feed.
    assert p.last_feed.start == today + timedelta(hours=15)
    assert p.last_feed.end == today + timedelta(hours=15, minutes=35)
    assert {r.kind for r in p.last_feed.records} == {"feeding", "bottle"}

    assert (p.last_nap.start, p.last_nap.end) == (today + timedelta(hours=13), today + timedelta(hours=14, minutes=30))

    assert p.last_night.wake == today + timedelta(hours=6)
    assert p.last_night.bed == today - timedelta(hours=4, minutes=30)
    assert len(p.last_night.gaps) == 1

    assert p.feed and p.sleep and not p.asleep


def test_night_stretches_are_not_naps() -> None:
    """At 02:00 the baby is back asleep after the night feed: the last nap is still yesterday's."""
    now = DAY0 + timedelta(days=6, hours=2)
    p = predict(days(now), now, UTC)
    assert p.asleep and p.sleep_kind in ("night", "morning")
    assert p.last_nap.end == DAY0 + timedelta(days=5, hours=14, minutes=30)
    # Tonight isn't over yet: the last night is the one that ended yesterday morning.
    assert p.last_night.wake == DAY0 + timedelta(days=5, hours=6)
