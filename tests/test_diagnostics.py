"""Diagnostics and system health: what a bug report gets, and nothing secret."""

from __future__ import annotations

from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry, get_system_health_info
from pytest_homeassistant.components.diagnostics import get_diagnostics_for_config_entry

from custom_components.babylog.const import DOMAIN


async def test_diagnostics(hass: HomeAssistant, hass_client, entry: MockConfigEntry) -> None:
    diagnostics = await get_diagnostics_for_config_entry(hass, hass_client, entry)
    assert diagnostics["entry"]["entry_id"] == entry.entry_id
    assert diagnostics["database"]["schema_version"] > 0
    assert diagnostics["database"]["bytes"] > 0
    assert "webhook_id" in entry.data  # made at setup, and secret
    assert diagnostics["entry"]["data"]["webhook_id"] == "**REDACTED**"


async def test_system_health(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    assert await async_setup_component(hass, "system_health", {})
    await hass.async_block_till_done()
    info = await get_system_health_info(hass, DOMAIN)
    assert info["version"]
    assert info["database_schema"] > 0
    assert info["database_size"].endswith("KiB")
