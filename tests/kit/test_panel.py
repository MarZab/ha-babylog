"""Tests of the panel kit, from ha-integration-kit.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

import dataclasses
import importlib
from pathlib import Path
from typing import Any

from homeassistant.components import frontend
from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
import pytest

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


async def test_panel_without_its_module_is_refused(hass: HomeAssistant, files: Path) -> None:
    kit = _panel_module()
    panel = kit.Panel(domain="kit_test", element="none", title="Kit", icon="mdi:star", files=files)
    with pytest.raises(kit.FrontendMissing):
        await kit.async_serve_frontend(hass, panel)
