"""Diagnostics on the kit's helpers (_kit/diagnostics.py): the entry with the pairing webhook
redacted, its devices and entities, and what the integration knows about itself (the database's
size and schema version, how many babies, the last sync). Nothing of the family's own: no
records, no baby names (a device is named after its baby; so are its entity ids), and of each
entity's state only whether it is available (the states and their times are the log)."""

from __future__ import annotations

from typing import Any

from homeassistant.components.diagnostics import REDACTED
from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceEntry
from homeassistant.util import slugify

from . import BabyLogConfigEntry
from ._kit.diagnostics import device_diagnostics, entry_diagnostics
from ._kit.sqlite import database_info
from .pairing import CONF_WEBHOOK_ID
from .store import BabyLogStore

# On top of the kit's REDACT: the pairing webhook (whoever has it can write to the log; also in
# the kit's SECRETS) and the names a user or the app gave a baby's device and entities.
TO_REDACT = {CONF_WEBHOOK_ID, "name", "name_by_user", "friendly_name", "aliases"}


def _store(entry: BabyLogConfigEntry) -> BabyLogStore | None:
    return getattr(entry, "runtime_data", None)


async def _data(entry: BabyLogConfigEntry) -> dict[str, Any]:
    if (store := _store(entry)) is None:
        return {"loaded": False}
    return {
        "loaded": True,
        "database": await store.access.run(database_info, store.db.path),
        "babies": len(store.babies),
        "last_sync": store.last_sync.isoformat() if store.last_sync else None,
    }


def _names(entry: BabyLogConfigEntry) -> list[str]:
    """The babies' names and their slugs (as in entity ids), longest first."""
    store = _store(entry)
    found = {
        form
        for name in (store.babies.values() if store else ())
        for form in (name, slugify(name))
        if form
    }
    return sorted(found, key=len, reverse=True)


def _without_names(data: Any, names: list[str]) -> Any:
    if isinstance(data, str):
        lower = data.lower()
        for name in names:
            start = lower.find(name.lower())
            while start != -1:
                data = data[:start] + REDACTED + data[start + len(name) :]
                lower = data.lower()
                start = lower.find(name.lower(), start + len(REDACTED))
        return data
    if isinstance(data, dict):
        return {key: _without_names(value, names) for key, value in data.items()}
    if isinstance(data, list):
        return [_without_names(item, names) for item in data]
    return data


def _availability(entities: list[dict[str, Any]]) -> None:
    """Each entity's state reduced to unavailable, unknown or redacted (a value)."""
    for item in entities:
        if (state := item.get("state")) is not None:
            value = state.get("state")
            item["state"] = {
                "state": value if value in (STATE_UNAVAILABLE, STATE_UNKNOWN) else REDACTED
            }


def _personal_removed(entry: BabyLogConfigEntry, result: dict[str, Any]) -> dict[str, Any]:
    _availability(result.get("entities", []))
    for device in result.get("devices", []):
        _availability(device.get("entities", []))
    return _without_names(result, _names(entry))  # type: ignore[no-any-return]


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: BabyLogConfigEntry
) -> dict[str, Any]:
    result = entry_diagnostics(hass, entry, to_redact=TO_REDACT, data=await _data(entry))
    return _personal_removed(entry, result)


async def async_get_device_diagnostics(
    hass: HomeAssistant, entry: BabyLogConfigEntry, device: DeviceEntry
) -> dict[str, Any]:
    result = device_diagnostics(hass, entry, device, to_redact=TO_REDACT)
    return _personal_removed(entry, result)
