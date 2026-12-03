"""Assist tools (Home Assistant's `llm` platform, with the template kit's _kit/llm.py): how each
baby is doing now (feeding, sleep, diapers, today's totals, the predicted next feed and sleep),
for the voice assistant and any conversation agent using the Assist API ("when did she last
eat?", "is he asleep?"). Read-only, from the state the sensors show. Offered only to an assistant
the user exposed one of the baby log's entities to.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.components.llm import LLMTools
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import LLM_API_ASSIST, LLMContext
from homeassistant.util import dt as dt_util
import probatio as pb

from ._kit.llm import exposed, tool
from .const import DOMAIN, KIND_SLEEP
from .sensor import (
    Ctx,
    _diaper_attrs,
    _diaper_type,
    _feeding,
    _feeding_attrs,
    _next_event,
    _next_event_attrs,
)
from .services import get_store
from .store import BabyLogStore, BabyState

PROMPT = (
    "How a baby in the baby log is doing (feeds, sleep, diapers, today's totals, predicted next "
    "feed and sleep) is read with babylog__status; times are local."
)


def _local(value: Any) -> Any:
    """Times as the household's local time (the attributes have them in UTC)."""
    if isinstance(value, dict):
        return {k: _local(v) for k, v in value.items()}
    if isinstance(value, datetime):
        return dt_util.as_local(value).isoformat(timespec="minutes")
    parsed = (
        dt_util.parse_datetime(value)
        if isinstance(value, str) and len(value) >= 20 and value[10:11] == "T"
        else None
    )
    if parsed is not None and parsed.tzinfo:
        return dt_util.as_local(parsed).isoformat(timespec="minutes")
    return value


def _status(store: BabyLogStore, state: BabyState) -> dict[str, Any]:
    ctx = Ctx(store, state)
    active = state.active
    asleep = active if active and active.kind == KIND_SLEEP else None
    last_sleep = state.last_sleep
    event, at = _next_event(ctx)
    return {
        "feeding": {"now": _feeding(ctx), **_feeding_attrs(ctx)},
        "sleep": {
            "asleep": asleep is not None,
            "since": asleep.started_at if asleep else (last_sleep.ended_at if last_sleep else None),
            **state.totals["sleeping"],
        },
        "diaper": {
            "last": _diaper_type(state.last_diaper) if state.last_diaper else None,
            **_diaper_attrs(ctx),
        },
        "next": {"event": event, "at": at, **_next_event_attrs(ctx)},
    }


@tool(
    DOMAIN,
    "status",
    "How the baby is doing now: feeding (now, last feed, today's totals, next feed predicted), "
    "sleep (asleep now, since when, today's totals), the last diaper and poop, and the next "
    "event predicted. Give `baby` (a name) when there are several.",
    {pb.Optional("baby"): str},
)
async def status(
    hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
) -> dict[str, Any]:
    store = get_store(hass)
    asked = (args.get("baby") or "").strip().casefold()
    babies = {
        baby_id: name
        for baby_id, name in store.babies.items()
        if not asked or asked in (name.casefold(), baby_id.casefold())
    }
    if not babies:
        known = ", ".join(sorted(store.babies.values())) or "none yet"
        raise HomeAssistantError(f"No baby named {args.get('baby')} (the babies: {known})")
    out = []
    for baby_id, name in sorted(babies.items(), key=lambda item: item[1]):
        if (state := store.state(baby_id)) is not None:
            out.append({"baby": name, **_local(_status(store, state))})
    return {"now": _local(dt_util.utcnow()), "babies": out}


@callback
def async_get_tools(hass: HomeAssistant, llm_context: LLMContext, api_id: str) -> LLMTools | None:
    if api_id != LLM_API_ASSIST or not hass.config_entries.async_loaded_entries(DOMAIN):
        return None
    if not exposed(hass, DOMAIN, llm_context):
        return None
    return LLMTools(tools=[status], prompt=PROMPT)
