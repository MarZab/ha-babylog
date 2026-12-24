"""Tests of the frontend's files (served versioned, kept across updates), from
ha-integration-kit.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

import asyncio
import importlib
import os
from pathlib import Path
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockConfigEntry

from .plugin import component_domain


def _frontend_module():  # type: ignore[no-untyped-def]
    return importlib.import_module(f"custom_components.{component_domain()}._kit.frontend")


async def test_a_module_or_the_folder_must_be_there(hass: HomeAssistant, tmp_path: Path) -> None:
    kit = _frontend_module()
    assert await async_setup_component(hass, "http", {})
    built = kit.Frontend(domain="kit_test", files=tmp_path / "frontend")
    with pytest.raises(kit.FrontendMissing):
        await kit.async_serve_frontend(hass, built)  # no folder
    (tmp_path / "frontend").mkdir()
    with pytest.raises(kit.FrontendMissing):
        await kit.async_serve_frontend(hass, built, "kit-test-cards.js")
    (tmp_path / "frontend" / "kit-test-cards.js").write_text("export {}")
    version = await kit.async_serve_frontend(hass, built, "kit-test-cards.js")
    assert kit.module_url(built, version, "kit-test-cards.js") == (
        f"/kit_test_static/{version}/kit-test-cards.js"
    )
    with pytest.raises(ValueError, match="name the file"):
        kit.module_url(built, version)  # no main module: name it


def test_frontend_version_follows_names_and_contents(tmp_path: Path) -> None:
    kit = _frontend_module()
    (tmp_path / "a.js").write_text("1")
    first = kit.frontend_version(tmp_path)
    (tmp_path / "a.js").write_text("2")
    second = kit.frontend_version(tmp_path)
    (tmp_path / "a.js").rename(tmp_path / "b.js")
    assert len({first, second, kit.frontend_version(tmp_path)}) == 3


async def test_each_version_is_served_from_a_copy_kept_after_an_update(
    hass: HomeAssistant, hass_client_no_auth: Any, tmp_path: Path
) -> None:
    """HACS replaces the integration's folder while Home Assistant runs: a page opened before
    still finds its version's lazy chunks, served from the copy in .cache/."""
    kit = _frontend_module()
    assert await async_setup_component(hass, "http", {})
    files = tmp_path / "frontend"
    (files / "chunks").mkdir(parents=True)
    (files / "kit-test-panel.js").write_text("export {}")
    (files / "chunks" / "lazy-1.js").write_text("export const one = 1")
    built = kit.Frontend(domain="kit_test", files=files)
    version = await kit.async_serve_frontend(hass, built, "kit-test-panel.js")
    copy = kit.copies_folder(hass, built) / version
    assert copy.is_relative_to(Path(hass.config.config_dir) / ".cache")
    assert (copy / "chunks" / "lazy-1.js").is_file()

    # the update: other files in the integration's folder, Home Assistant not restarted yet
    (files / "chunks" / "lazy-1.js").unlink()
    (files / "chunks" / "lazy-2.js").write_text("export const two = 2")
    client = await hass_client_no_auth()
    old = await client.get(f"/kit_test_static/{version}/chunks/lazy-1.js")
    assert old.status == 200
    assert await old.text() == "export const one = 1"


async def test_a_delete_while_the_files_are_set_up_leaves_them(
    hass: HomeAssistant, hass_client_no_auth: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Deleted and added again at once: the served copy stays, or the panel would not load until
    Home Assistant restarts (a version is set up once per run)."""
    kit = _frontend_module()
    remove = importlib.import_module(f"custom_components.{component_domain()}._kit.remove")
    hass.config.config_dir = str(tmp_path / "config")
    assert await async_setup_component(hass, "http", {})
    files = tmp_path / "frontend"
    files.mkdir()
    (files / "kit-test-panel.js").write_text("export {}")
    built = kit.Frontend(domain="kit_test", files=files)
    register = hass.http.async_register_static_paths
    deletes: list[asyncio.Task[None]] = []

    async def deleted_meanwhile(paths: Any) -> None:
        entry = MockConfigEntry(domain="kit_test")
        deletes.append(hass.async_create_task(remove.async_remove_data(hass, entry)))
        await asyncio.wait(deletes, timeout=0.5)
        await register(paths)

    monkeypatch.setattr(hass.http, "async_register_static_paths", deleted_meanwhile)
    version = await kit.async_serve_frontend(hass, built, "kit-test-panel.js")
    await asyncio.gather(*deletes)
    client = await hass_client_no_auth()
    served = await client.get(f"/kit_test_static/{version}/kit-test-panel.js")
    assert served.status == 200


async def test_a_delete_of_another_integration_does_not_hold_up_this_one(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    kit = _frontend_module()
    remove = importlib.import_module(f"custom_components.{component_domain()}._kit.remove")
    hass.config.config_dir = str(tmp_path / "config")
    assert await async_setup_component(hass, "http", {})
    (tmp_path / "frontend").mkdir()
    (tmp_path / "frontend" / "kit-test-panel.js").write_text("export {}")
    built = kit.Frontend(domain="kit_test", files=tmp_path / "frontend")
    async with remove.cache_lock(hass, "other"), asyncio.timeout(5):
        await kit.async_serve_frontend(hass, built, "kit-test-panel.js")


def test_the_last_versions_are_kept_and_older_ones_removed(tmp_path: Path) -> None:
    kit = _frontend_module()
    source, copies = tmp_path / "frontend", tmp_path / "copies"
    source.mkdir()
    (copies / "notes").mkdir(parents=True)  # not a version: left alone
    (copies / ".0123456789ab.partial").mkdir()  # a copy cut short: removed
    versions = []
    for n in range(5):
        (source / "panel.js").write_text(str(n))
        versions.append(kit.frontend_version(source))
        kept = kit.keep_copy(source, copies, versions[-1], keep=3)
        os.utime(copies / versions[-1], (n, n))  # each one newer than the one before
    assert list(kept) == versions[:1:-1]  # newest first
    assert sorted(p.name for p in copies.iterdir()) == sorted([*versions[2:], "notes"])
    assert (copies / versions[-1] / "panel.js").read_text() == "4"

    # an older version served again (a downgrade) is kept as the newest; its copy is reused
    (source / "panel.js").write_text("2")
    kept = kit.keep_copy(source, copies, versions[2], keep=3)
    assert next(iter(kept)) == versions[2]
    assert set(kept) == set(versions[2:])


async def test_without_a_copy_the_integration_folder_is_served(
    hass: HomeAssistant, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    kit = _frontend_module()
    assert await async_setup_component(hass, "http", {})
    files = tmp_path / "frontend"
    files.mkdir()
    (files / "kit-test-panel.js").write_text("export {}")
    built = kit.Frontend(domain="kit_test", files=files)

    def refused(*args: Any, **kwargs: Any) -> None:
        raise PermissionError("read-only")

    monkeypatch.setattr(kit, "keep_copy", refused)
    version = await kit.async_serve_frontend(hass, built, "kit-test-panel.js")
    assert version == kit.frontend_version(files)
