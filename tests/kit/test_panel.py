"""Tests of the panel kit, from ha-integration-kit.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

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


async def test_panel_is_served_versioned_and_registered_once(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    kit = _panel_module()
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "frontend", {})
    (tmp_path / "kit-test-panel.js").write_text("export {}")
    panel = kit.Panel(
        domain="kit_test", element="kit-test-panel", title="Kit", icon="mdi:star", files=tmp_path
    )

    version = await kit.async_serve_frontend(hass, panel)
    assert version == kit.frontend_version(tmp_path)
    assert await kit.async_serve_frontend(hass, panel) == version  # served once per run

    await kit.async_register_panel(hass, panel, version)
    await kit.async_register_panel(hass, panel, version)  # a reload: still there, no error
    registered = hass.data[frontend.DATA_PANELS]["kit_test"]
    assert registered.config["_panel_custom"]["module_url"] == (
        f"/kit_test_static/{version}/kit-test-panel.js"
    )
    assert registered.config["version"] == version

    kit.async_remove_panel(hass, panel)
    assert "kit_test" not in hass.data[frontend.DATA_PANELS]


@pytest.mark.parametrize("unversioned", [False, True])
async def test_panel_files_served_also_unversioned_when_asked(
    hass: HomeAssistant, hass_client_no_auth: Any, tmp_path: Path, unversioned: bool
) -> None:
    kit = _panel_module()
    assert await async_setup_component(hass, "http", {})
    (tmp_path / "kit-test-panel.js").write_text("export {}")
    panel = kit.Panel(
        domain="kit_test",
        element="kit-test-panel",
        title="Kit",
        icon="mdi:star",
        files=tmp_path,
        unversioned=unversioned,
    )
    version = await kit.async_serve_frontend(hass, panel)
    client = await hass_client_no_auth()
    assert (await client.get(f"/kit_test_static/{version}/kit-test-panel.js")).status == 200
    plain = await client.get("/kit_test_static/kit-test-panel.js")
    assert plain.status == (200 if unversioned else 404)


async def test_panel_without_its_module_is_refused(hass: HomeAssistant, tmp_path: Path) -> None:
    kit = _panel_module()
    panel = kit.Panel(
        domain="kit_test", element="none", title="Kit", icon="mdi:star", files=tmp_path
    )
    with pytest.raises(kit.FrontendMissing):
        await kit.async_serve_frontend(hass, panel)


def test_frontend_version_follows_names_and_contents(tmp_path: Path) -> None:
    kit = _panel_module()
    (tmp_path / "a.js").write_text("1")
    first = kit.frontend_version(tmp_path)
    (tmp_path / "a.js").write_text("2")
    second = kit.frontend_version(tmp_path)
    (tmp_path / "a.js").rename(tmp_path / "b.js")
    assert len({first, second, kit.frontend_version(tmp_path)}) == 3
