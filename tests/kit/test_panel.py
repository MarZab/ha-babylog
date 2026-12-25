"""Tests of the panel kit, from ha-integration-kit.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

import dataclasses
import importlib
from pathlib import Path
from typing import Any
from unittest.mock import patch

from homeassistant.components import frontend
from homeassistant.config_entries import (
    HANDLERS,
    SOURCE_IGNORE,
    ConfigEntryDisabler,
    ConfigEntryState,
    ConfigFlow,
)
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_integration,
    mock_platform,
)

from .plugin import component_domain


def _panel_module():  # type: ignore[no-untyped-def]
    return importlib.import_module(f"custom_components.{component_domain()}._kit.panel")


@pytest.fixture
def files(tmp_path: Path) -> Path:
    """The panel's files: a folder of their own (tmp_path is Home Assistant's config folder)."""
    folder = tmp_path / "panel"
    folder.mkdir()
    return folder


async def test_panel_is_served_versioned_and_registered_once(
    hass: HomeAssistant, files: Path
) -> None:
    kit = _panel_module()
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "frontend", {})
    (files / "kit-test-panel.js").write_text("export {}")
    panel = kit.Panel(
        domain="kit_test", element="kit-test-panel", title="Kit", icon="mdi:star", files=files
    )

    version = await kit.async_serve_frontend(hass, panel)
    assert version == kit.frontend_version(files)
    assert await kit.async_serve_frontend(hass, panel) == version  # served once per run

    await kit.async_register_panel(hass, panel, version)
    await kit.async_register_panel(hass, panel, version)  # a reload: still there, no error
    registered = hass.data[frontend.DATA_PANELS]["kit_test"]
    assert registered.config["_panel_custom"]["module_url"] == (
        f"/kit_test_static/{version}/kit-test-panel.js"
    )
    assert registered.config["version"] == version
    assert registered.require_admin is False

    # registered again for admins only (and back): the sidebar follows
    await kit.async_register_panel(hass, dataclasses.replace(panel, require_admin=True), version)
    assert hass.data[frontend.DATA_PANELS]["kit_test"].require_admin is True
    await kit.async_register_panel(hass, panel, version)
    assert hass.data[frontend.DATA_PANELS]["kit_test"].require_admin is False

    kit.async_remove_panel(hass, panel)
    assert "kit_test" not in hass.data[frontend.DATA_PANELS]


@pytest.mark.parametrize("failing", [False, True])
@patch.dict(HANDLERS, {"kit_test": ConfigFlow})
async def test_a_disabled_integration_has_no_panel(
    hass: HomeAssistant, files: Path, failing: bool
) -> None:
    kit = _panel_module()
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "frontend", {})
    (files / "kit-test-panel.js").write_text("export {}")
    panel = kit.Panel(
        domain="kit_test", element="kit-test-panel", title="Kit", icon="mdi:star", files=files
    )
    fails = False

    async def setup(hass: HomeAssistant, entry: Any) -> bool:
        if fails:
            raise ConfigEntryNotReady
        await kit.async_register_panel(hass, panel, await kit.async_serve_frontend(hass, panel))
        return True

    async def unload(hass: HomeAssistant, entry: Any) -> bool:
        return True

    module = MockModule("kit_test", async_setup_entry=setup, async_unload_entry=unload)
    mock_integration(hass, module, built_in=False)
    mock_platform(hass, "kit_test.config_flow", built_in=False)
    entry = MockConfigEntry(domain="kit_test")
    entry.add_to_hass(hass)
    other = MockConfigEntry(domain="kit_test")
    other.add_to_hass(hass)
    MockConfigEntry(domain="kit_test", source=SOURCE_IGNORE).add_to_hass(hass)  # a discovery
    entries = hass.config_entries
    assert await entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    panels = hass.data[frontend.DATA_PANELS]
    shown = panels["kit_test"]

    fails = failing
    await entries.async_reload(entry.entry_id)
    assert entry.state is (ConfigEntryState.SETUP_RETRY if failing else ConfigEntryState.LOADED)
    assert panels["kit_test"] is shown  # a reload keeps it

    await entries.async_set_disabled_by(other.entry_id, ConfigEntryDisabler.USER)
    assert panels["kit_test"] is shown  # another entry still uses it
    await entries.async_set_disabled_by(entry.entry_id, ConfigEntryDisabler.USER)
    assert "kit_test" not in panels
    await kit.async_register_panel(hass, panel, "late")  # a setup that was still running
    assert "kit_test" not in panels

    fails = False
    await entries.async_set_disabled_by(entry.entry_id, None)
    assert "kit_test" in panels
    await entries.async_remove(entry.entry_id)  # what is left is disabled
    assert "kit_test" not in panels


@pytest.mark.parametrize("unversioned", [False, True])
async def test_panel_files_served_also_unversioned_when_asked(
    hass: HomeAssistant, hass_client_no_auth: Any, files: Path, unversioned: bool
) -> None:
    kit = _panel_module()
    assert await async_setup_component(hass, "http", {})
    (files / "kit-test-panel.js").write_text("export {}")
    panel = kit.Panel(
        domain="kit_test",
        element="kit-test-panel",
        title="Kit",
        icon="mdi:star",
        files=files,
        unversioned=unversioned,
    )
    version = await kit.async_serve_frontend(hass, panel)
    client = await hass_client_no_auth()
    assert (await client.get(f"/kit_test_static/{version}/kit-test-panel.js")).status == 200
    plain = await client.get("/kit_test_static/kit-test-panel.js")
    assert plain.status == (200 if unversioned else 404)
