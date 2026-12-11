"""What the predictor says happened last (feed, nap, night), on a few regular days."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from custom_components.babylog.predict import as_of, forecast, predict
from custom_components.babylog.record import Record

DAY0 = datetime(2026, 11, 1, tzinfo=UTC)
NOW = DAY0 + timedelta(days=6, hours=16)  # 16:00 on the 7th day


def rec(n: int, kind: str, start: datetime, end: datetime | None, **fields) -> Record:
    return Record(
        id=f"R{n}",
        baby_id="b",
        kind=kind,
        started_at=start,
        ended_at=end,
        modified_at=start,
        **fields,
    )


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
        for hour in (6, 9, 12, 15, 18):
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

    assert (p.last_nap.start, p.last_nap.end) == (
        today + timedelta(hours=13),
        today + timedelta(hours=14, minutes=30),
    )

    assert p.last_night.wake == today + timedelta(hours=6)
    assert p.last_night.bed == today - timedelta(hours=4, minutes=30)
    assert len(p.last_night.gaps) == 1

    assert p.feed
    assert p.sleep
    assert not p.asleep


def test_night_stretches_are_not_naps() -> None:
    """At 02:00 the baby is back asleep after the night feed: the last nap is still yesterday's."""
    now = DAY0 + timedelta(days=6, hours=2)
    p = predict(days(now), now, UTC)
    assert p.asleep
    assert p.sleep_kind in ("night", "morning")
    assert p.last_nap.end == DAY0 + timedelta(days=5, hours=14, minutes=30)
    # Tonight isn't over yet: the last night is the one that ended yesterday morning.
    assert p.last_night.wake == DAY0 + timedelta(days=5, hours=6)


# MARK: sleeping through

BEDTIMES = [
    (18, 5),
    (19, 20),
    (19, 30),
    (19, 40),
    (19, 25),
    (18, 10),
    (19, 35),
]  # by night, cycling
LAST = 16  # the night being predicted starts on DAY0 + 16 (down at 19:30)


def sleep_through(
    until: datetime,
    wakings: set[int] = frozenset(),
    false_starts: set[int] = frozenset(),
    bedtime: tuple[int, int] | None = None,
) -> list[Record]:
    """Naps 09:00-10:00 and 13:00-14:30, feeds at 06, 09, 12, 15, 18; every
    night down at BEDTIMES and asleep until 06:00, except: on `wakings` nights
    up 6h30 after going down for 30 min (fed); on `false_starts` nights down
    an hour early for 40 min first. `bedtime` overrides the last night's."""
    out: list[Record] = []
    for d in range(LAST + 1):
        day = DAY0 + timedelta(days=d)
        h = lambda hours, minutes=0, base=day: base + timedelta(hours=hours, minutes=minutes)  # noqa: E731
        out += [rec(len(out), "sleep", h(9), h(10)), rec(len(out) + 1, "sleep", h(13), h(14, 30))]
        for hour in (6, 9, 12, 15, 18):
            out.append(rec(len(out), "feeding", h(hour), h(hour, 20), right_breast=True))
        down = bed(d, bedtime if d == LAST else None)
        morning = h(24 + 6)
        if d in false_starts:
            out.append(
                rec(len(out), "sleep", down - timedelta(hours=1), down - timedelta(minutes=20))
            )
        if d in wakings:
            up = down + timedelta(hours=6, minutes=30)
            out += [
                rec(len(out), "sleep", down, up),
                rec(
                    len(out) + 1,
                    "feeding",
                    up + timedelta(minutes=5),
                    up + timedelta(minutes=20),
                    left_breast=True,
                ),
                rec(len(out) + 2, "sleep", up + timedelta(minutes=30), morning),
            ]
        else:
            out.append(rec(len(out), "sleep", down, morning))
    return as_of(out, until)


def bed(night: int, bedtime: tuple[int, int] | None = None) -> datetime:
    hours, minutes = bedtime or BEDTIMES[night % len(BEDTIMES)]
    return DAY0 + timedelta(days=night, hours=hours, minutes=minutes)


def last_bed(bedtime: tuple[int, int] | None = None) -> datetime:
    return bed(LAST, bedtime)


def test_sleeping_through_predicts_the_morning() -> None:
    """Two wakings and a false start in two weeks: the morning wake, with the waking chance."""
    now = last_bed() + timedelta(minutes=1)
    p = predict(sleep_through(now, wakings={5, 11}, false_starts={8}), now, UTC)
    assert p.asleep
    assert p.sleep_kind == "morning"
    assert p.sleep.contains(DAY0 + timedelta(days=LAST + 1, hours=6))
    assert p.sleep.latest - p.sleep.earliest <= timedelta(hours=1)
    assert p.night_waking_chance < 0.5
    assert "woke in the night in" in p.sleep.basis
    assert p.feed.basis.startswith("on waking")
    assert p.sleep_attrs()["night_waking_chance"] == round(p.night_waking_chance, 2)


def test_false_start_sets_bedtime_but_is_not_a_stretch() -> None:
    now = last_bed() + timedelta(minutes=1)
    p = predict(sleep_through(now, false_starts={LAST - 2}), now, UTC)
    down = bed(LAST - 2)
    night = next(n for n in p.pattern.nights if n.bed.date() == down.date())
    assert night.bed == down - timedelta(hours=1)
    assert night.false_starts == 1
    assert night.settled == [night.stretches[1]]
    assert night.wakings == []  # waking from the false start isn't a night waking


def test_back_down_after_a_false_start_is_the_first_stretch() -> None:
    """Down again after tonight's false start: still the whole night ahead."""
    now = last_bed() + timedelta(minutes=1)
    p = predict(sleep_through(now, wakings={15, 14, 13, 12, 11}, false_starts={LAST}), now, UTC)
    assert p.sleep_kind == "night"
    assert p.sleep.contains(last_bed() + timedelta(hours=6, minutes=30))
    assert "first night stretch" in p.sleep.basis


def test_waking_most_nights_predicts_the_waking() -> None:
    wakings = set(range(LAST)) - {4, 10}
    now = last_bed() + timedelta(minutes=1)
    p = predict(sleep_through(now, wakings=wakings), now, UTC)
    assert p.sleep_kind == "night"
    assert p.night_waking_chance > 0.5
    assert p.sleep.contains(last_bed() + timedelta(hours=6, minutes=30))
    assert p.sleep.latest < DAY0 + timedelta(days=LAST + 1, hours=5)  # not stretched to the morning
    # Back asleep after the waking: no more wakings that late, so the morning.
    now = last_bed() + timedelta(hours=7, minutes=1)
    p = predict(sleep_through(now, wakings=wakings | {LAST}), now, UTC)
    assert p.asleep
    assert p.sleep_kind == "morning"
    assert p.night_waking_chance == 0


def test_early_bedtime_is_the_night_not_a_nap() -> None:
    bedtime = (18, 15)  # earlier than most, but within the usual range
    now = last_bed(bedtime) + timedelta(minutes=1)
    p = predict(sleep_through(now, bedtime=bedtime), now, UTC)
    assert p.asleep
    assert p.sleep_kind == "morning"


# MARK: night feeds without a recorded waking


def night_bottle_history(until: datetime) -> list[Record]:
    """16 nights of ONE continuous sleep 19:30 -> 06:30 (the waking is never
    logged), with bottles at 23:00 and 03:00 overlapping it; day feeds and naps
    as usual. Tonight: asleep since 19:30, the 23:00 bottle already taken."""
    out: list[Record] = []
    for d in range(17):
        day = DAY0 + timedelta(days=d)
        h = lambda hr, mi=0, base=day: base + timedelta(hours=hr, minutes=mi)  # noqa: E731
        out += [rec(len(out), "sleep", h(9), h(10)), rec(len(out), "sleep", h(13), h(14, 30))]
        for hour in (6, 9, 12, 15, 18):
            out.append(rec(len(out), "feeding", h(hour), h(hour, 20), right_breast=True))
        if d == 16:
            out.append(rec(len(out), "sleep", h(19, 30), None))  # tonight, still going
            out.append(rec(len(out), "bottle", h(23), h(23, 15), amount_ml=120))
        else:
            out.append(rec(len(out), "sleep", h(19, 30), h(24 + 6, 30)))
            out += [
                rec(len(out), "bottle", h(23), h(23, 15), amount_ml=120),
                rec(len(out), "bottle", h(24 + 3), h(24 + 3, 15), amount_ml=120),
            ]
    return as_of(out, until)


def test_night_bottle_predicted_without_a_recorded_waking() -> None:
    """Asleep at 01:30 after the 23:00 bottle: the next feed is the ~03:00 bottle
    from the recorded night interval, not pinned to the 06:30 morning wake."""
    now = DAY0 + timedelta(days=17, hours=1, minutes=30)
    recs = night_bottle_history(now)
    p = predict(recs, now, UTC)
    assert p.asleep
    assert p.feed is not None
    assert "night feed interval" in p.feed.basis  # from the bottles, not "on waking"
    # a night feed (well before the 06:30 morning), bracketing the real ~03:00 bottle
    assert (
        DAY0 + timedelta(days=17, hours=1)
        <= p.feed.likely
        <= DAY0 + timedelta(days=17, hours=4, minutes=30)
    )
    assert p.feed.contains(DAY0 + timedelta(days=17, hours=3))
    # and the forecast surfaces it (a feed estimate before the morning wake).
    fc = forecast(recs, now, UTC)
    morning = next((e for e in fc["events"] if e["type"] == "wake"), None)
    feeds_before = [
        e
        for e in fc["events"]
        if e["type"] == "feed"
        and (
            morning is None
            or datetime.fromisoformat(e["likely"]) < datetime.fromisoformat(morning["likely"])
        )
    ]
    assert feeds_before, "forecast shows no night feed before morning"


def test_first_night_bottle_predicted_after_bedtime() -> None:
    """At 20:00, asleep since 19:30 with no night bottle yet: predict the first one
    (~23:00) from the usual bedtime-to-first-feed gap, not the 06:30 morning wake."""
    now = DAY0 + timedelta(days=16, hours=20)
    p = predict(night_bottle_history(now), now, UTC)
    assert p.asleep
    assert p.feed is not None
    assert "first night feed after bedtime" in p.feed.basis
    assert p.feed.contains(DAY0 + timedelta(days=16, hours=23))  # the real first bottle
    assert p.feed.likely < DAY0 + timedelta(days=17, hours=5)  # well before morning


def test_morning_wake_shifts_with_bedtime() -> None:
    """The morning estimate follows tonight's bedtime, not a fixed clock time."""
    early_now = last_bed((18, 30)) + timedelta(minutes=1)
    late_now = last_bed((21, 0)) + timedelta(minutes=1)
    early = predict(sleep_through(early_now, bedtime=(18, 30)), early_now, UTC)
    late = predict(sleep_through(late_now, bedtime=(21, 0)), late_now, UTC)
    assert early.sleep_kind == late.sleep_kind == "morning"
    assert "bedtime + usual night length" in late.sleep.basis
    assert late.sleep.likely > early.sleep.likely  # later night -> later morning
