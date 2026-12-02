"""Sensors per baby (plus `binary_sensor.<baby>_sleeping`). The state is what
an automation triggers on; everything else is an attribute.

Same shape throughout: the state says what's happening (or the last event),
`since` says from when.

- feeding        none / bottle / left / right; `since` = this feed's start, or
                 the last feed's end ("3 h since feed")
- diaper         last change: wet / poopy / both; `since` = when (reminders)

- next_event     likely time of the next predicted event (timestamp): the
                 next feed or sleep change, whichever comes first; `event`
                 says which (feed / wake / nap / bedtime / back_to_sleep).
                 Attributes: both predictions as windows, and the last feed
                 (start), nap (wake-up) and night (morning wake, once the
                 night is over) in the predictor's terms (predict.py).

Today's milk (and its % of a typical day last week) is an attribute of
feeding; today's sleep one of sleeping (see totals.py).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import BabyLogConfigEntry
from .const import KIND_BOTTLE, KIND_FEEDING, SENSOR_KEYS
from .entity import BabyLogEntity, async_add_per_baby
from .predict import Band, Episode
from .record import Record
from .store import BabyLogStore, BabyState

FEED_KINDS = (KIND_FEEDING, KIND_BOTTLE)

FEEDING_NONE = "none"
# `breast` covers a breastfeed logged without a single side (both / neither).
FEEDING_STATES = [FEEDING_NONE, "bottle", "left", "right", "breast"]
DIAPER_STATES = ["wet", "poopy", "both"]


@dataclass(frozen=True)
class Ctx:
    store: BabyLogStore
    state: BabyState


@dataclass(frozen=True, kw_only=True)
class BabyLogSensorDescription(SensorEntityDescription):
    value_fn: Callable[[Ctx], Any]
    attrs_fn: Callable[[Ctx], dict[str, Any] | None] = lambda _: None


def _minutes(delta: timedelta | None) -> int | None:
    return None if delta is None else int(delta.total_seconds() // 60)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _active_feed(c: Ctx) -> Record | None:
    active = c.state.active
    return active if active and active.kind in FEED_KINDS else None


def _feed_type(record: Record) -> str:
    if record.kind == KIND_BOTTLE:
        return "bottle"
    return record.side if record.side in ("left", "right") else "breast"


def _feeding(c: Ctx) -> str:
    active = _active_feed(c)
    return _feed_type(active) if active else FEEDING_NONE


def _feeding_attrs(c: Ctx) -> dict[str, Any]:
    active = _active_feed(c)
    last = c.state.last_feed
    since = active.started_at if active else (last.ended_at if last else None)
    return {
        "since": _iso(since),
        "last_feed": _feed_type(last) if last else None,
        "last_feed_started_at": _iso(last.started_at) if last else None,
        "last_feed_minutes": _minutes(last.duration) if last else None,
        "last_amount_ml": last.amount_ml if last else None,
        # Sync health at a glance: when the app last pushed anything.
        "last_sync": _iso(c.store.last_sync),
        **c.state.totals["feeding"],
        **c.state.prediction.feed_attrs(),
    }


def _episode_feed_type(episode: Episode) -> str:
    types = {_feed_type(r) for r in episode.records}
    return types.pop() if len(types) == 1 else "mixed"


def _band(prefix: str, band: Band | None) -> dict[str, Any]:
    return {
        f"{prefix}_at": _iso(band.likely) if band else None,
        f"{prefix}_earliest": _iso(band.earliest) if band else None,
        f"{prefix}_latest": _iso(band.latest) if band else None,
        f"{prefix}_basis": band.basis if band else None,
    }


def _next_event(c: Ctx) -> tuple[str | None, datetime | None]:
    """The next predicted event and its likely time: `feed`, `wake` (while
    asleep) or the kind of sleep coming (nap / bedtime / back_to_sleep)."""
    p = c.state.prediction
    options = []
    if p.sleep:
        options.append(("wake" if p.asleep else p.sleep_kind or "sleep", p.sleep.likely))
    if p.feed:
        options.append(("feed", p.feed.likely))
    return min(options, key=lambda o: o[1], default=(None, None))


def _next_event_attrs(c: Ctx) -> dict[str, Any]:
    p = c.state.prediction
    feed, nap, night = p.last_feed, p.last_nap, p.last_night
    return {
        "event": _next_event(c)[0],
        "asleep": p.asleep,
        "sleep_kind": p.sleep_kind,
        # while asleep at night: how likely a waking before the morning is (recent nights)
        "night_waking_chance": round(p.night_waking_chance, 2)
        if p.night_waking_chance is not None
        else None,
        **_band("next_sleep_change", p.sleep),
        **_band("next_feed", p.feed),
        # when the last feed started (a feed and its top-up are one; may still be running)
        "last_feed_at": _iso(feed.start) if feed else None,
        "last_feed_ended_at": _iso(feed.end) if feed else None,
        "last_feed_minutes": round(feed.minutes) if feed and feed.minutes is not None else None,
        "last_feed_type": _episode_feed_type(feed) if feed else None,
        "last_feed_amount_ml": (
            sum(r.amount_ml or 0 for r in feed.records if r.kind == KIND_BOTTLE) or None
        )
        if feed
        else None,
        # when the baby woke from the last nap
        "last_nap_at": _iso(nap.end) if nap else None,
        "last_nap_started_at": _iso(nap.start) if nap else None,
        "last_nap_minutes": round(nap.minutes) if nap and nap.minutes is not None else None,
        # when the last night ended (morning wake-up), once the night is over
        "last_night_at": _iso(night.wake) if night else None,
        "last_night_bedtime": _iso(night.bed) if night else None,
        "last_night_asleep_minutes": round(sum(night.stretches)) if night else None,
        "last_night_wakings": len(night.gaps) if night else None,
        "last_night_longest_stretch_minutes": round(max(night.stretches)) if night else None,
    }


def _diaper_type(record: Record) -> str:
    if record.wet and record.pooped:
        return "both"
    return "poopy" if record.pooped else "wet"


def _diaper_attrs(c: Ctx) -> dict[str, Any]:
    last = c.state.last_diaper
    poop = c.state.last_poop
    return {
        "since": _iso(last.started_at) if last else None,
        "last_poop": _iso(poop.started_at) if poop else None,
    }


DESCRIPTIONS: tuple[BabyLogSensorDescription, ...] = (
    BabyLogSensorDescription(
        key="feeding",
        translation_key="feeding",
        device_class=SensorDeviceClass.ENUM,
        options=FEEDING_STATES,
        value_fn=_feeding,
        attrs_fn=_feeding_attrs,
    ),
    BabyLogSensorDescription(
        key="diaper",
        translation_key="diaper",
        device_class=SensorDeviceClass.ENUM,
        options=DIAPER_STATES,
        value_fn=lambda c: _diaper_type(d) if (d := c.state.last_diaper) else None,
        attrs_fn=_diaper_attrs,
    ),
    BabyLogSensorDescription(
        key="next_event",
        translation_key="next_event",
        device_class=SensorDeviceClass.TIMESTAMP,
        value_fn=lambda c: _next_event(c)[1],
        attrs_fn=_next_event_attrs,
    ),
)

assert {d.key for d in DESCRIPTIONS} == SENSOR_KEYS


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BabyLogConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    async_add_per_baby(
        entry,
        async_add_entities,
        lambda baby_id: (BabyLogSensor(entry, baby_id, d) for d in DESCRIPTIONS),
    )


class BabyLogSensor(BabyLogEntity, SensorEntity):
    entity_description: BabyLogSensorDescription

    def _recompute(self) -> Any:
        if (state := self._store.state(self._baby_id)) is None:
            self._attr_native_value, self._attr_extra_state_attributes = None, None
            return None
        ctx = Ctx(self._store, state)
        self._attr_native_value = self.entity_description.value_fn(ctx)
        self._attr_extra_state_attributes = self.entity_description.attrs_fn(ctx)
        return (self._attr_native_value, self._attr_extra_state_attributes)
