"""The panel's websocket commands, on a regular week (tests/test_predict.py) at its last
afternoon."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant.common import MockConfigEntry

from .conftest import BABY, record
from .test_predict import DAY0, NOW, days


@pytest.fixture
async def ws(hass: HomeAssistant, entry: MockConfigEntry, hass_ws_client, freezer):
    await hass.config.async_set_time_zone("UTC")
    client = await hass_ws_client(hass)  # logs in with a token issued now, before the clock moves
    freezer.move_to(NOW)
    await entry.runtime_data.async_upsert(
        [
            record(
                r.id,
                r.kind,
                started=r.started_at,
                ended_at=r.ended_at,
                left_breast=r.left_breast,
                right_breast=r.right_breast,
                amount_ml=r.amount_ml,
                wet=r.wet,
                pooped=r.pooped,
            )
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
    assert await ws("babylog/babies") == {
        "babies": [
            {
                "id": BABY,
                "name": "Ana",
                "first_day": "2026-10-31",
                "settings": {"breastfeeding": True, "large_text": True},
            }
        ]
    }


async def test_today_has_predictions_from_midnight(ws) -> None:
    day = await ws("babylog/day")
    assert day["date"] == "2026-11-07"
    assert day["today"]
    assert day["first_day"] == "2026-10-31"
    # 01:00, 06, 09, 12, 15 and the 15:25 bottle top-up (stats count each session)
    assert day["summary"]["feeds"] == 6
    assert day["summary"]["milk_ml"] == 60
    assert day["day"]["wet"] == 0
    assert len(day["day"]["segments"]) >= 5
    assert day["prediction"]["feed"]
    assert day["prediction"]["sleep"]
    # Every entry started today, newest first, with its kind.
    assert day["entries"]
    assert all(e["date"] == "2026-11-07" for e in day["entries"])
    assert [e["at"] for e in day["entries"]] == sorted(
        (e["at"] for e in day["entries"]), reverse=True
    )
    assert {"sleep", "feeding", "bottle"} <= {e["kind"] for e in day["entries"]}
    assert day["forecast"]["start"].startswith("2026-11-07T00:00:00")
    assert day["forecast"]["past"]  # logged since midnight, inline


async def test_just_after_midnight_the_last_entries_are_yesterdays(ws, freezer) -> None:
    for kind, at, fields in (
        ("diaper", "10", {"wet": True}),
        ("bottle", "20", {"end": "2026-11-07T23:30:00+00:00", "amount_ml": 90}),
        ("sleep", "40", {}),  # still running
    ):
        await ws("babylog/entry/add", kind=kind, at=f"2026-11-07T23:{at}:00+00:00", **fields)
    freezer.move_to("2026-11-08T00:05:00+00:00")
    day = await ws("babylog/day", date="2026-11-08")
    assert day["today"]
    assert day["entries"] == []
    assert [(e["kind"], e["at"][11:16], e["end"] and e["end"][11:16]) for e in day["last"]] == [
        ("bottle", "23:20", "23:30"),
        ("sleep", "23:40", None),
        ("diaper", "23:10", None),
    ]


async def test_other_days_have_no_predictions(ws) -> None:
    day = await ws("babylog/day", date="2026-11-03")
    assert not day["today"]
    assert day["prediction"] is None
    assert day["forecast"] is None
    assert day["last"] == []
    assert day["summary"]["feeds"] == 7


async def test_days_pages_back_to_the_first_day(ws) -> None:
    seen, before = [], None
    while True:
        page = await ws("babylog/days", limit=3, **({"before": before} if before else {}))
        seen += [d["date"] for d in page["days"]]
        assert all("segments" in d and "milk_ml" in d for d in page["days"])
        if not (before := page["next"]):
            break
    assert seen == [
        (DAY0 + timedelta(days=6 - i)).date().isoformat() for i in range(8)
    ]  # 11-07 .. 10-31


async def test_journal_and_comment_writes(hass: HomeAssistant, ws, entry: MockConfigEntry) -> None:
    added = [
        await ws(
            "babylog/comment/add",
            text=f"note {i}",
            at=(DAY0 + timedelta(days=i % 3, hours=10)).isoformat(),
        )
        for i in range(5)
    ]
    assert all(a["id"].isupper() for a in added)
    assert (await ws.fail("babylog/comment/add", text="   "))["code"] == "invalid_format"

    # Paging with ties (two entries at the same time per day) returns each entry once.
    seen, before = [], None
    while True:
        page = await ws("babylog/journal", limit=2, **({"before": before} if before else {}))
        seen += [e["id"] for e in page["entries"]]
        if not (before := page["next"]):
            break
    assert sorted(seen) == sorted(a["id"] for a in added)
    assert len(seen) == 5

    day = await ws("babylog/day", date="2026-11-01")
    assert sorted(e["text"] for e in day["journal"]) == [
        "note 0",
        "note 3",
    ]  # same time: either order

    target = added[0]["id"]
    edited = await ws(
        "babylog/comment/update",
        entry_id=target,
        text="edited",
        at=(DAY0 + timedelta(hours=11)).isoformat(),
    )
    assert edited["text"] == "edited"
    assert edited["at"].startswith("2026-11-01T11:00")
    await ws(
        "babylog/comment/delete", entry_id=target, baby_id=BABY
    )  # the panel sends baby_id with every call
    assert (await ws.fail("babylog/comment/update", entry_id=target, text="x"))[
        "code"
    ] == "not_found"
    not_comment = days()[0].id
    assert (await ws.fail("babylog/comment/delete", entry_id=not_comment))["code"] == "not_found"

    listed = {
        r["id"]: r for r in (await entry.runtime_data.async_list(include_history=True))["records"]
    }
    assert listed[target]["deleted_at"]
    assert [v["comment"] for v in listed[target]["history"]] == [
        "note 0",
        "edited",
    ]
    assert [e["text"] for e in (await ws("babylog/day", date="2026-11-01"))["journal"]] == [
        "note 3"
    ]


async def test_statistics_per_week_and_month(ws) -> None:
    weeks = await ws("babylog/statistics", period="week")
    # 10-31 is in the week of 10-26; 11-02 starts the next.
    assert [b["start"] for b in weeks["buckets"]] == ["2026-10-26", "2026-11-02"]
    assert weeks["next"] is None
    first, second = weeks["buckets"]
    assert first["partial"]
    assert first["logged_days"] == 2
    assert second["partial"]
    assert second["logged_days"] == 6
    daily = await ws("babylog/statistics", period="day", count=8)
    assert [b["start"] for b in daily["buckets"]][-1] == "2026-11-07"
    assert (
        sum(b["feeds"] for b in daily["buckets"] if b["start"] >= "2026-11-02") == second["feeds"]
    )
    months = await ws("babylog/statistics", period="month")
    assert [b["start"] for b in months["buckets"]] == ["2026-10-01", "2026-11-01"]


async def test_times_without_a_zone_are_local(hass: HomeAssistant, ws) -> None:
    await hass.config.async_set_time_zone("Europe/Ljubljana")
    added = await ws("babylog/comment/add", text="local", at="2026-11-03T14:00")
    assert added["at"] == "2026-11-03T13:00:00+00:00"
    assert added["date"] == "2026-11-03"
    moved = await ws("babylog/comment/update", entry_id=added["id"], at="2026-11-03T23:30")
    assert moved["at"] == "2026-11-03T22:30:00+00:00"


async def test_overlapping_entries_count_once(ws, entry: MockConfigEntry) -> None:
    """A sleep logged twice (overlapping) adds its time once to the day's totals."""
    day = (await ws("babylog/day", date="2026-11-03"))["day"]
    start = DAY0 + timedelta(days=2, hours=13, minutes=30)  # inside the 13:00-14:30 nap
    await entry.runtime_data.async_upsert(
        [record("dup", "sleep", started=start, ended_at=start + timedelta(hours=2))]
    )
    again = (await ws("babylog/day", date="2026-11-03"))["day"]
    assert again["sleep_min"] == day["sleep_min"] + 60  # only 14:30-15:30 is new
    assert again["sleeps"] == day["sleeps"] + 1


async def test_entries_of_every_kind(ws, entry: MockConfigEntry) -> None:
    """The Journal tab: every entry newest first, paged; add, edit and delete any kind."""
    page = await ws("babylog/entries", limit=5)
    assert len(page["entries"]) == 5
    assert page["next"]
    kinds = {e["kind"] for e in page["entries"]}
    assert kinds <= {"sleep", "feeding", "bottle", "diaper", "comment"}
    assert all(page["entries"][i]["at"] >= page["entries"][i + 1]["at"] for i in range(4))
    only = await ws("babylog/entries", kinds=["bottle"], limit=3)
    assert {e["kind"] for e in only["entries"]} == {"bottle"}
    assert only["entries"][0]["amount_ml"] == 60

    seen, before = 0, None
    while True:
        p = await ws("babylog/entries", limit=40, **({"before": before} if before else {}))
        seen += len(p["entries"])
        if not (before := p["next"]):
            break
    assert seen == (await entry.runtime_data.async_list())["count"]

    bottle = await ws(
        "babylog/entry/add",
        kind="bottle",
        at="2026-11-07T15:50",
        end="2026-11-07T16:00",
        amount_ml=90,
    )
    assert bottle["amount_ml"] == 90
    assert bottle["end"].startswith("2026-11-07T16:00")
    diaper = await ws("babylog/entry/add", kind="diaper", wet=True, pooped=True)
    assert diaper["wet"]
    assert diaper["pooped"]
    assert diaper["end"] is None

    assert (
        await ws.fail(
            "babylog/entry/add", kind="sleep", at="2026-11-07T10:00", end="2026-11-07T09:00"
        )
    )["message"] == "The end is before the start."
    assert (await ws.fail("babylog/entry/add", kind="diaper", end="2026-11-07T09:00"))[
        "code"
    ] == "invalid_format"
    assert (await ws.fail("babylog/entry/add", kind="comment", text=" "))[
        "message"
    ] == "The note is empty."

    edited = await ws(
        "babylog/entry/update", entry_id=bottle["id"], amount_ml=120, text="refused the end"
    )
    assert edited["amount_ml"] == 120
    assert edited["text"] == "refused the end"
    assert edited["end"] == bottle["end"]
    assert (await ws.fail("babylog/entry/update", entry_id=bottle["id"], end="2026-11-07T15:00"))[
        "code"
    ] == "invalid_format"
    running = await ws("babylog/entry/update", entry_id=bottle["id"], end=None)
    assert running["end"] is None  # a session without an end is running

    await ws("babylog/entry/delete", entry_id=diaper["id"], baby_id=BABY)
    assert (await ws.fail("babylog/entry/update", entry_id=diaper["id"], wet=False))[
        "code"
    ] == "not_found"
    assert (await ws.fail("babylog/entry/delete", entry_id="nope"))["code"] == "not_found"
    history = {
        r["id"]: r for r in (await entry.runtime_data.async_list(include_history=True))["records"]
    }
    assert [v["amount_ml"] for v in history[bottle["id"]]["history"]] == [90, 120]


async def test_baby_settings(hass: HomeAssistant, ws, entry: MockConfigEntry, db_path) -> None:
    settings = {"breastfeeding": False, "large_text": False}
    await ws("babylog/baby/settings", breastfeeding=False)
    assert (await ws("babylog/baby/settings", large_text=False))["settings"] == settings
    assert (await ws("babylog/babies"))["babies"][0]["settings"] == settings
    # Kept in the database across a reload.
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.runtime_data.baby_settings(BABY) == settings
    assert (await ws.fail("babylog/baby/settings", baby_id="nobody", breastfeeding=True))[
        "code"
    ] == "not_found"
