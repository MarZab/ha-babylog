"""The backup platform holds writes while Home Assistant copies the database."""

from __future__ import annotations

import asyncio
from pathlib import Path
import shutil
import sqlite3

from homeassistant.core import HomeAssistant
from pytest_homeassistant.common import MockConfigEntry

from custom_components.babylog import backup
from custom_components.babylog.store import BabyLogStore

from .conftest import record


async def test_writes_wait_for_the_backup(
    hass: HomeAssistant, entry: MockConfigEntry, db_path: Path, tmp_path: Path
) -> None:
    store: BabyLogStore = entry.runtime_data
    await store.async_upsert([record("A")])

    await backup.async_pre_backup(hass)
    write = hass.async_create_task(store.async_upsert([record("B")]))
    await asyncio.sleep(0.05)
    assert not write.done()

    # What a backup sees: one complete file, no journal next to it.
    assert sorted(p.name for p in db_path.parent.iterdir()) == ["babylog.db"]
    copy = tmp_path / "copy.db"
    await hass.async_add_executor_job(shutil.copy, db_path, copy)

    await backup.async_post_backup(hass)
    assert (await write)["accepted"] == ["B"]

    conn = sqlite3.connect(copy)
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert [row[0] for row in conn.execute("SELECT id FROM records")] == ["A"]
    finally:
        conn.close()


async def test_post_backup_without_pre_is_harmless(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    await backup.async_post_backup(hass)
    await entry.runtime_data.async_upsert([record("A")])


async def test_unload_during_a_backup_does_not_hang(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    await backup.async_pre_backup(hass)
    assert await hass.config_entries.async_unload(entry.entry_id)
    await backup.async_post_backup(hass)


async def test_backup_manager_finds_the_platform(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """HA's backup integration calls the hooks of `babylog.backup`."""
    from homeassistant.components.backup import DATA_MANAGER
    from homeassistant.setup import async_setup_component

    assert await async_setup_component(hass, "backup", {})
    await hass.async_block_till_done()
    assert "babylog" in hass.data[DATA_MANAGER].platforms
