"""Websocket commands for the Junior panel (any logged-in Home Assistant user).

Reads (each queries only the range it returns, in the executor):
- `babylog/babies`            the babies, with the day their log starts
- `babylog/day`               one day: totals (% of usual over 14 days), the
                              logged timeline, the journal; on today also the
                              predictions and the forecast from midnight to
                              now + 16 h
- `babylog/days`              a page of days, newest first (Rhythm)
- `babylog/calendar`          a page of months with the days that have a
                              journal entry, newest first
- `babylog/journal`           a page of journal entries, newest first
- `babylog/statistics`        totals per day, week or month, oldest first

Writes (journal entries are the `comment` records the app syncs; through the
store, so every change is a new version and the old one stays in history;
`at` without a zone is Home Assistant's local time):
- `babylog/comment/add`, `babylog/comment/update`, `babylog/comment/delete`

Pages take a cursor from the previous answer (`next`) and return `next: null`
at the start of the log.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, tzinfo
from typing import Any
import uuid

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from .const import KIND_COMMENT
from .predict import FORECAST_HOURS, forecast, predict
from .record import Record, as_utc
from .services import get_store, resolve_baby
from .stats import compute_stats, stats_range
from .store import PREDICT_DAYS, BabyLogStore

MAX_TEXT = 4000
TOTAL_KEYS = (
    "milk_ml",
    "bottles",
    "feeds",
    "breast_feeds",
    "feed_min",
    "sleep_min",
    "night_sleep_min",
    "day_sleep_min",
    "longest_sleep_min",
    "sleeps",
    "diapers",
    "wet",
    "poopy",
)


@callback
def async_register(hass: HomeAssistant) -> None:
    for command in (
        ws_babies,
        ws_day,
        ws_days,
        ws_calendar,
        ws_journal,
        ws_statistics,
        ws_comment_add,
        ws_comment_update,
        ws_comment_delete,
    ):
        websocket_api.async_register_command(hass, command)


# MARK: helpers


def _tz() -> tzinfo:
    return dt_util.get_default_time_zone()


def _day_start(day: date, tz: tzinfo) -> datetime:
    return datetime.combine(day, time.min, tz)


def _first_day(store: BabyLogStore, baby_id: str, tz: tzinfo) -> date | None:
    first = store.first_entry(baby_id)
    return first.started_at.astimezone(tz).date() if first else None


def _journal_entry(r: Record, tz: tzinfo) -> dict[str, Any]:
    return {
        "id": r.id,
        "at": r.started_at.isoformat(),
        "date": r.started_at.astimezone(tz).date().isoformat(),
        "text": r.comment or "",
    }


def _days(store: BabyLogStore, baby_id: str, start: date, count: int, now: datetime, tz: tzinfo) -> dict[str, Any]:
    """compute_stats for [start, start + count) with the timeline split per day."""
    stats = compute_stats(
        store.between(baby_id, *stats_range(start, count, tz)), store.babies, baby_id, start, count, now, tz
    )
    days = [{**d, "segments": [], "events": []} for d in stats["days"]]
    for seg in stats["segments"]:
        days[seg["day"]]["segments"].append(seg)
    for ev in stats["events"]:
        days[ev["day"]]["events"].append(ev)
    return {"stats": stats, "days": days}


def _baby(connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> tuple[BabyLogStore, str] | None:
    try:
        store = get_store(connection.hass)
        baby_id = resolve_baby(store, msg.get("baby_id"))
    except ServiceValidationError as err:
        connection.send_error(msg["id"], "not_found", str(err))
        return None
    if baby_id not in store.babies:
        connection.send_error(msg["id"], "not_found", f"Unknown baby_id: {baby_id}")
        return None
    return store, baby_id


async def _run(hass: HomeAssistant, func: Any, *args: Any) -> Any:
    return await hass.async_add_executor_job(func, *args)


# MARK: reads


@websocket_api.websocket_command({vol.Required("type"): "babylog/babies"})
@websocket_api.async_response
async def ws_babies(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    try:
        store = get_store(hass)
    except ServiceValidationError as err:
        connection.send_error(msg["id"], "not_loaded", str(err))
        return

    def read() -> list[dict[str, Any]]:
        tz = _tz()
        out = []
        for baby_id, name in store.babies.items():
            first = _first_day(store, baby_id, tz)
            out.append({"id": baby_id, "name": name, "first_day": first.isoformat() if first else None})
        return out

    connection.send_result(msg["id"], {"babies": await _run(hass, read)})


@websocket_api.websocket_command(
    {vol.Required("type"): "babylog/day", vol.Optional("baby_id"): cv.string, vol.Optional("date"): cv.date}
)
@websocket_api.async_response
async def ws_day(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    if (found := _baby(connection, msg)) is None:
        return
    store, baby_id = found

    def read() -> dict[str, Any]:
        tz = _tz()
        now = dt_util.utcnow()
        today = now.astimezone(tz).date()
        day = msg.get("date") or today
        page = _days(store, baby_id, day, 1, now, tz)
        start = _day_start(day, tz)
        out: dict[str, Any] = {
            "baby": {"id": baby_id, "name": store.babies.get(baby_id)},
            "date": day.isoformat(),
            "today": day == today,
            "first_day": (f.isoformat() if (f := _first_day(store, baby_id, tz)) else None),
            "summary": page["stats"]["summary"],
            "day": page["days"][0],
            "night": page["stats"]["night"],
            "journal": [
                _journal_entry(r, tz)
                for r in reversed(store.comments(baby_id, before=_day_start(day + timedelta(days=1), tz), since=start))
            ],
            "now": now.isoformat(),
            "prediction": None,
            "forecast": None,
        }
        if day == today:
            recent = store.window(baby_id, now - timedelta(days=PREDICT_DAYS))
            out["prediction"] = predict(recent, now, tz).as_dict()
            since_midnight = (now - start).total_seconds() / 3600
            out["forecast"] = forecast(recent, now, tz, hours=FORECAST_HOURS, past_hours=since_midnight)
        return out

    connection.send_result(msg["id"], await _run(hass, read))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "babylog/days",
        vol.Optional("baby_id"): cv.string,
        vol.Optional("before"): cv.date,
        vol.Optional("limit", default=14): vol.All(vol.Coerce(int), vol.Range(min=1, max=62)),
    }
)
@websocket_api.async_response
async def ws_days(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Days before `before` (default: up to today), newest first."""
    if (found := _baby(connection, msg)) is None:
        return
    store, baby_id = found

    def read() -> dict[str, Any]:
        tz = _tz()
        now = dt_util.utcnow()
        end = msg.get("before") or now.astimezone(tz).date() + timedelta(days=1)
        first = _first_day(store, baby_id, tz)
        if first is None or end <= first:
            return {"days": [], "next": None, "first_day": first and first.isoformat()}
        start = max(end - timedelta(days=msg["limit"]), first)
        page = _days(store, baby_id, start, (end - start).days, now, tz)
        return {
            "days": list(reversed(page["days"])),
            "next": start.isoformat() if start > first else None,
            "first_day": first.isoformat(),
            "night": page["stats"]["night"],
        }

    connection.send_result(msg["id"], await _run(hass, read))


def _month(value: str) -> date:
    try:
        return datetime.strptime(value, "%Y-%m").date()
    except ValueError as err:
        raise vol.Invalid("expected YYYY-MM") from err


def _add_months(d: date, n: int) -> date:
    m = d.year * 12 + d.month - 1 + n
    return date(m // 12, m % 12 + 1, 1)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "babylog/calendar",
        vol.Optional("baby_id"): cv.string,
        vol.Optional("before"): _month,
        vol.Optional("months", default=6): vol.All(vol.Coerce(int), vol.Range(min=1, max=24)),
    }
)
@websocket_api.async_response
async def ws_calendar(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Months before `before` (YYYY-MM, default: up to this month), newest first."""
    if (found := _baby(connection, msg)) is None:
        return
    store, baby_id = found

    def read() -> dict[str, Any]:
        tz = _tz()
        today = dt_util.now().date()
        first = _first_day(store, baby_id, tz)
        end = msg.get("before") or _add_months(today.replace(day=1), 1)
        first_month = (first or today).replace(day=1)
        start = max(_add_months(end, -msg["months"]), first_month)
        if end <= start:
            return {"months": [], "next": None, "first_day": first and first.isoformat(), "today": today.isoformat()}
        journal: dict[str, set[str]] = {}
        for r in store.comments(baby_id, before=_day_start(end, tz), since=_day_start(start, tz)):
            local = r.started_at.astimezone(tz).date()
            journal.setdefault(local.strftime("%Y-%m"), set()).add(local.isoformat())
        months = []
        month = _add_months(end, -1)
        while month >= start:
            key = month.strftime("%Y-%m")
            months.append({"month": key, "journal_days": sorted(journal.get(key, ()))})
            month = _add_months(month, -1)
        return {
            "months": months,
            "next": start.strftime("%Y-%m") if start > first_month else None,
            "first_day": first and first.isoformat(),
            "today": today.isoformat(),
        }

    connection.send_result(msg["id"], await _run(hass, read))


def _cursor(value: str) -> tuple[datetime, str]:
    at, _, record_id = value.partition("|")
    try:
        return as_utc(at), record_id
    except ValueError as err:
        raise vol.Invalid("expected a cursor from a previous answer") from err


@websocket_api.websocket_command(
    {
        vol.Required("type"): "babylog/journal",
        vol.Optional("baby_id"): cv.string,
        vol.Optional("before"): _cursor,
        vol.Optional("limit", default=30): vol.All(vol.Coerce(int), vol.Range(min=1, max=100)),
    }
)
@websocket_api.async_response
async def ws_journal(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Journal entries, newest first; `before` is the `next` of the previous page."""
    if (found := _baby(connection, msg)) is None:
        return
    store, baby_id = found

    def read() -> dict[str, Any]:
        tz = _tz()
        limit = msg["limit"]
        if cursor := msg.get("before"):
            entries = store.comments(baby_id, before_cursor=cursor, limit=limit + 1)
        else:
            entries = store.comments(baby_id, limit=limit + 1)
        more = len(entries) > limit
        entries = entries[:limit]
        last = entries[-1] if entries else None
        return {
            "entries": [_journal_entry(r, tz) for r in entries],
            "next": f"{last.started_at.isoformat()}|{last.id}" if more and last else None,
        }

    connection.send_result(msg["id"], await _run(hass, read))


PERIOD_COUNT = {"day": 31, "week": 26, "month": 12}


def _period_start(d: date, period: str) -> date:
    if period == "week":
        return d - timedelta(days=d.weekday())
    if period == "month":
        return d.replace(day=1)
    return d


def _period_next(d: date, period: str) -> date:
    if period == "week":
        return d + timedelta(days=7)
    if period == "month":
        return _add_months(d, 1)
    return d + timedelta(days=1)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "babylog/statistics",
        vol.Optional("baby_id"): cv.string,
        vol.Optional("period", default="day"): vol.In(list(PERIOD_COUNT)),
        vol.Optional("before"): cv.date,
        vol.Optional("count"): vol.All(vol.Coerce(int), vol.Range(min=1, max=120)),
    }
)
@websocket_api.async_response
async def ws_statistics(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Totals per day, week (Monday first) or month, oldest first, for the
    `count` periods before `before` (a period start; default: up to the
    current one). A period is `partial` when it has days before the log
    starts or after today."""
    if (found := _baby(connection, msg)) is None:
        return
    store, baby_id = found

    def read() -> dict[str, Any]:
        tz = _tz()
        now = dt_util.utcnow()
        today = now.astimezone(tz).date()
        period = msg["period"]
        count = msg.get("count") or PERIOD_COUNT[period]
        first = _first_day(store, baby_id, tz)
        end = msg.get("before") or _period_next(_period_start(today, period), period)
        if first is None:
            return {"period": period, "buckets": [], "next": None, "first_day": None}
        first_period = _period_start(first, period)
        starts = []
        cur = _period_start(end - timedelta(days=1), period)
        while cur >= first_period and len(starts) < count:
            starts.append(cur)
            cur = _period_start(cur - timedelta(days=1), period)
        if not starts:
            return {"period": period, "buckets": [], "next": None, "first_day": first.isoformat()}
        starts.reverse()
        span_start = starts[0]
        days = (end - span_start).days
        stats = compute_stats(
            store.between(baby_id, *stats_range(span_start, days, tz)), store.babies, baby_id, span_start, days, now, tz
        )
        by_date = {d["date"]: d for d in stats["days"]}
        buckets = []
        for s in starts:
            e = min(_period_next(s, period), end)
            members = [by_date[(s + timedelta(days=i)).isoformat()] for i in range((e - s).days)]
            logged = [d for d in members if first <= date.fromisoformat(d["date"]) <= today]
            buckets.append(
                {
                    "start": s.isoformat(),
                    "end": e.isoformat(),
                    "days": len(members),
                    "logged_days": len(logged),
                    "partial": len(logged) < len(members),
                    **{k: round(sum(d[k] for d in logged)) for k in TOTAL_KEYS if k != "longest_sleep_min"},
                    "longest_sleep_min": max((d["longest_sleep_min"] for d in logged), default=0),
                }
            )
        return {
            "period": period,
            "buckets": buckets,
            "next": starts[0].isoformat() if starts[0] > first_period else None,
            "first_day": first.isoformat(),
        }

    connection.send_result(msg["id"], await _run(hass, read))


# MARK: journal writes


def _at(value: datetime) -> datetime:
    """A time from the panel; without a zone it is Home Assistant's local time
    (what a time input gives)."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=_tz())
    return as_utc(value)


def _text(value: Any) -> str:
    text = cv.string(value).strip()
    if not text:
        raise vol.Invalid("the entry is empty")
    if len(text) > MAX_TEXT:
        raise vol.Invalid(f"at most {MAX_TEXT} characters")
    return text


@websocket_api.websocket_command(
    {
        vol.Required("type"): "babylog/comment/add",
        vol.Optional("baby_id"): cv.string,
        vol.Optional("at"): cv.datetime,
        vol.Required("text"): _text,
    }
)
@websocket_api.async_response
async def ws_comment_add(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    if (found := _baby(connection, msg)) is None:
        return
    store, baby_id = found
    now = dt_util.utcnow()
    record = {
        # Swift's `UUID().uuidString` is upper-case; match it.
        "id": str(uuid.uuid4()).upper(),
        "baby_id": baby_id,
        "kind": KIND_COMMENT,
        "started_at": _at(msg["at"]) if msg.get("at") else now,
        "modified_at": now,
        "comment": msg["text"],
    }
    await store.async_upsert([record])
    connection.send_result(msg["id"], _journal_entry(Record.from_dict(record), _tz()))


async def _edit(connection: websocket_api.ActiveConnection, msg: dict[str, Any], **changes: Any) -> None:
    try:
        store = get_store(connection.hass)
        raw = await connection.hass.async_add_executor_job(store.db.record, msg["entry_id"])
        if raw is None or raw["kind"] != KIND_COMMENT:
            raise KeyError(msg["entry_id"])
        if changes:
            updated = await store.async_edit(msg["entry_id"], **changes)
            connection.send_result(msg["id"], _journal_entry(updated, _tz()))
        else:
            result = await store.async_delete([msg["entry_id"]])
            connection.send_result(msg["id"], result)
    except ServiceValidationError as err:
        connection.send_error(msg["id"], "not_loaded", str(err))
    except KeyError:
        connection.send_error(msg["id"], "not_found", f"No journal entry {msg['entry_id']}")


@websocket_api.websocket_command(
    {
        vol.Required("type"): "babylog/comment/update",
        vol.Optional("baby_id"): cv.string,  # accepted (the panel sends it with every call); the id decides
        vol.Required("entry_id"): cv.string,
        vol.Optional("at"): cv.datetime,
        vol.Optional("text"): _text,
    }
)
@websocket_api.async_response
async def ws_comment_update(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    changes: dict[str, Any] = {}
    if "text" in msg:
        changes["comment"] = msg["text"]
    if "at" in msg:
        changes["started_at"] = _at(msg["at"])
    if not changes:
        connection.send_error(msg["id"], "invalid_format", "nothing to change (text, at)")
        return
    await _edit(connection, msg, **changes)


@websocket_api.websocket_command(
    {vol.Required("type"): "babylog/comment/delete", vol.Optional("baby_id"): cv.string, vol.Required("entry_id"): cv.string}
)
@websocket_api.async_response
async def ws_comment_delete(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    await _edit(connection, msg)
