"""The panel's websocket commands, on a regular week (tests/test_predict.py) at its last afternoon."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from .conftest import BABY, record
from .test_predict import DAY0, NOW, days


@pytest.fixture
async def ws(hass: HomeAssistant, entry: MockConfigEntry, hass_ws_client, freezer):
    await hass.config.async_set_time_zone("UTC")
    client = await hass_ws_client(hass)  # logs in with a token issued now, before the clock moves
    freezer.move_to(NOW)
    await entry.runtime_data.async_upsert(
        [
            record(r.id, r.kind, started=r.started_at, ended_at=r.ended_at, left_breast=r.left_breast,
                   right_breast=r.right_breast, amount_ml=r.amount_ml, wet=r.wet, pooped=r.pooped)
            for r in days()
        ],
        [{"id": BABY, "name": "Ana"}],
    )
    n = 0

    async def call(type_: str, **data: Any) -> dict[str, Any]:
        nonlocal n
        n += 1
        await client.send_json({"id": n, "type": type_, **data})
        reply = await client.receive_json()
        assert reply["success"], reply
        return reply["result"]

    async def fail(type_: str, **data: Any) -> dict[str, Any]:
        nonlocal n
        n += 1
        await client.send_json({"id": n, "type": type_, **data})
        reply = await client.receive_json()
        assert not reply["success"]
        return reply["error"]

    call.fail = fail
    return call


async def test_babies(ws) -> None:
    assert await ws("babylog/babies") == {"babies": [{"id": BABY, "name": "Ana", "first_day": "2026-10-31"}]}


async def test_today_has_predictions_from_midnight(ws) -> None:
    day = await ws("babylog/day")
    assert day["date"] == "2026-11-07" and day["today"] and day["first_day"] == "2026-10-31"
    # 01:00, 06, 09, 12, 15 and the 15:25 bottle top-up (stats count each session)
    assert day["summary"]["feeds"] == 6 and day["summary"]["milk_ml"] == 60
    assert day["day"]["wet"] == 0 and len(day["day"]["segments"]) >= 5
    assert day["prediction"]["feed"] and day["prediction"]["sleep"]
    assert day["forecast"]["start"].startswith("2026-11-07T00:00:00")
    assert day["forecast"]["past"]  # logged since midnight, inline


async def test_other_days_have_no_predictions(ws) -> None:
    day = await ws("babylog/day", date="2026-11-03")
    assert not day["today"] and day["prediction"] is None and day["forecast"] is None
    assert day["summary"]["feeds"] == 7


async def test_days_pages_back_to_the_first_day(ws) -> None:
    seen, before = [], None
    while True:
        page = await ws("babylog/days", limit=3, **({"before": before} if before else {}))
        seen += [d["date"] for d in page["days"]]
        assert all("segments" in d and "milk_ml" in d for d in page["days"])
        if not (before := page["next"]):
            break
    assert seen == [(DAY0 + timedelta(days=6 - i)).date().isoformat() for i in range(8)]  # 11-07 .. 10-31


async def test_journal_calendar_and_comment_writes(hass: HomeAssistant, ws, entry: MockConfigEntry) -> None:
    added = [await ws("babylog/comment/add", text=f"note {i}", at=(DAY0 + timedelta(days=i % 3, hours=10)).isoformat())
             for i in range(5)]
    assert all(a["id"].isupper() for a in added)
    assert (await ws.fail("babylog/comment/add", text="   "))["code"] == "invalid_format"

    # Paging with ties (two entries at the same time per day) returns each entry once.
    seen, before = [], None
    while True:
        page = await ws("babylog/journal", limit=2, **({"before": before} if before else {}))
        seen += [e["id"] for e in page["entries"]]
        if not (before := page["next"]):
            break
    assert sorted(seen) == sorted(a["id"] for a in added) and len(seen) == 5

    cal = await ws("babylog/calendar", months=1)
    assert cal["months"][0]["month"] == "2026-11"
    assert cal["months"][0]["journal_days"] == ["2026-11-01", "2026-11-02", "2026-11-03"]
    assert cal["next"] == "2026-11"  # October (first day 10-31) is next
    older = await ws("babylog/calendar", before=cal["next"])
    assert [m["month"] for m in older["months"]] == ["2026-10"] and older["next"] is None

    day = await ws("babylog/day", date="2026-11-01")
    assert sorted(e["text"] for e in day["journal"]) == ["note 0", "note 3"]  # same time: either order

    target = added[0]["id"]
    edited = await ws("babylog/comment/update", entry_id=target, text="edited", at=(DAY0 + timedelta(hours=11)).isoformat())
    assert edited["text"] == "edited" and edited["at"].startswith("2026-11-01T11:00")
    await ws("babylog/comment/delete", entry_id=target, baby_id=BABY)  # the panel sends baby_id with every call
    assert (await ws.fail("babylog/comment/update", entry_id=target, text="x"))["code"] == "not_found"
    not_comment = days()[0].id
    assert (await ws.fail("babylog/comment/delete", entry_id=not_comment))["code"] == "not_found"

    listed = {r["id"]: r for r in (await entry.runtime_data.async_list(include_history=True))["records"]}
    assert listed[target]["deleted_at"] and [v["comment"] for v in listed[target]["history"]] == ["note 0", "edited"]
    assert [e["text"] for e in (await ws("babylog/day", date="2026-11-01"))["journal"]] == ["note 3"]


async def test_statistics_per_week_and_month(ws) -> None:
    weeks = await ws("babylog/statistics", period="week")
    # 10-31 is in the week of 10-26; 11-02 starts the next.
    assert [b["start"] for b in weeks["buckets"]] == ["2026-10-26", "2026-11-02"]
    assert weeks["next"] is None
    first, second = weeks["buckets"]
    assert first["partial"] and first["logged_days"] == 2  # 10-31 and 11-01
    assert second["partial"] and second["logged_days"] == 6  # up to today, 11-07
    daily = await ws("babylog/statistics", period="day", count=8)
    assert [b["start"] for b in daily["buckets"]][-1] == "2026-11-07"
    assert sum(b["feeds"] for b in daily["buckets"] if b["start"] >= "2026-11-02") == second["feeds"]
    months = await ws("babylog/statistics", period="month")
    assert [b["start"] for b in months["buckets"]] == ["2026-10-01", "2026-11-01"]


async def test_times_without_a_zone_are_local(hass: HomeAssistant, ws) -> None:
    await hass.config.async_set_time_zone("Europe/Ljubljana")
    added = await ws("babylog/comment/add", text="local", at="2026-11-03T14:00")
    assert added["at"] == "2026-11-03T13:00:00+00:00" and added["date"] == "2026-11-03"
    moved = await ws("babylog/comment/update", entry_id=added["id"], at="2026-11-03T23:30")
    assert moved["at"] == "2026-11-03T22:30:00+00:00"


async def test_overlapping_entries_count_once(ws, entry: MockConfigEntry) -> None:
    """A sleep logged twice (overlapping) adds its time once to the day's totals."""
    day = (await ws("babylog/day", date="2026-11-03"))["day"]
    start = DAY0 + timedelta(days=2, hours=13, minutes=30)  # inside the 13:00-14:30 nap
    await entry.runtime_data.async_upsert([record("dup", "sleep", started=start, ended_at=start + timedelta(hours=2))])
    again = (await ws("babylog/day", date="2026-11-03"))["day"]
    assert again["sleep_min"] == day["sleep_min"] + 60  # only 14:30-15:30 is new
    assert again["sleeps"] == day["sleeps"] + 1
