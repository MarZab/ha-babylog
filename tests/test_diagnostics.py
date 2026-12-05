"""Diagnostics and system health: what a bug report gets, and nothing secret."""

from __future__ import annotations

import json
import re

from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry, get_system_health_info
from pytest_homeassistant.components.diagnostics import (
    get_diagnostics_for_config_entry,
    get_diagnostics_for_device,
)

from custom_components.babylog.const import DOMAIN
from custom_components.babylog.entity import device_identifier

from .conftest import BABY, record


async def test_diagnostics(hass: HomeAssistant, hass_client, entry: MockConfigEntry) -> None:
    diagnostics = await get_diagnostics_for_config_entry(hass, hass_client, entry)
    assert diagnostics["entry"]["entry_id"] == entry.entry_id
    data = diagnostics["data"]
    assert data["loaded"] is True
    assert data["database"]["schema_version"] > 0
    assert data["database"]["bytes"] > 0
    assert data["babies"] == 0
    assert "webhook_id" in entry.data  # made at setup, and secret
    assert diagnostics["entry"]["data"]["webhook_id"] == "**REDACTED**"
    assert entry.data["webhook_id"] not in json.dumps(diagnostics)


async def test_diagnostics_hold_no_names_and_no_log(
    hass: HomeAssistant, hass_client, entry: MockConfigEntry
) -> None:
    """A baby's name is its device's name and in its entity ids; the states are the log."""
    await entry.runtime_data.async_upsert(
        [record("A", "feed", amount_ml=120, note="Grandma's visit")],
        [{"id": BABY, "name": "Ana Novak"}],
    )
    await hass.async_block_till_done()
    [device] = dr.async_entries_for_config_entry(dr.async_get(hass), entry.entry_id)
    assert device.identifiers == {device_identifier(entry, BABY)}

    full = await get_diagnostics_for_config_entry(hass, hass_client, entry)
    one = await get_diagnostics_for_device(hass, hass_client, entry, device)
    assert full["data"]["babies"] == 1
    assert full["data"]["last_sync"]
    assert full["devices"][0]["entities"]
    for download in (full, one):
        text = json.dumps(download).lower()
        assert "ana" not in text.replace("**redacted**", "")
        assert "novak" not in text
        assert "grandma" not in text
        # the amount as a value, not digits inside a timestamp or an id
        assert not re.search(r"\b120\b", text)
        for item in download.get("entities", []) + [
            e for d in download.get("devices", [download]) for e in d["entities"]
        ]:
            if item["state"] is not None:
                assert set(item["state"]) == {"state"}


async def test_system_health(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    assert await async_setup_component(hass, "system_health", {})
    await hass.async_block_till_done()
    info = await get_system_health_info(hass, DOMAIN)
    assert info["version"]
    assert info["database_schema"] > 0
    assert info["database_size"].endswith("KiB")
