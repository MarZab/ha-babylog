"""System health (Settings > System > Repairs > System information): the version, and the
database's schema version and size."""

from __future__ import annotations

from typing import Any

from homeassistant.components import system_health
from homeassistant.core import HomeAssistant, callback
from homeassistant.loader import async_get_integration

from ._kit.sqlite import database_info
from .const import DOMAIN


@callback
def async_register(hass: HomeAssistant, register: system_health.SystemHealthRegistration) -> None:
    register.async_register_info(system_health_info)


async def system_health_info(hass: HomeAssistant) -> dict[str, Any]:
    info: dict[str, Any] = {"version": str((await async_get_integration(hass, DOMAIN)).version)}
    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        store = entry.runtime_data
        database = await store.access.run(database_info, store.db.path)
        info["database_schema"] = database.get("schema_version")
        info["database_size"] = f"{int(database.get('bytes', 0)) // 1024} KiB"
    return info
