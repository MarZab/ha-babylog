"""The integration: setup, sensors, services, unload and removal."""

from __future__ import annotations

import logging
from pathlib import Path

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.babylog.const import DOMAIN
from custom_components.babylog.db import SCHEMA_VERSION

from .conftest import BABY, ago, record


async def test_sync_creates_sensors(
    hass: HomeAssistant, entry: MockConfigEntry, db_path: Path
) -> None:
    assert entry.state is ConfigEntryState.LOADED
    assert db_path.exists()

    response = await hass.services.async_call(
        DOMAIN,
        "upsert",
        {
            "babies": [{"id": BABY, "name": "Ana"}],
            "records": [
                record("F", "feeding", started=ago(minutes=20), left_breast=True),
                record("D", started=ago(hours=2), pooped=True),
            ],
        },
        blocking=True,
        return_response=True,
    )
    assert response == {"accepted": ["F", "D"], "stale": []}
    await hass.async_block_till_done()

    assert hass.states.get("sensor.ana_feeding").state == "left"
    assert hass.states.get("sensor.ana_diaper").state == "poopy"
    assert hass.states.get("binary_sensor.ana_sleeping").state == "off"

    listed = await hass.services.async_call(DOMAIN, "list", {}, blocking=True, return_response=True)
    assert listed["count"] == 2

    stats = await hass.services.async_call(
        DOMAIN, "stats", {"days": 7}, blocking=True, return_response=True
    )
    assert stats["baby"] == {"id": BABY, "name": "Ana"}
    assert sum(d["diapers"] for d in stats["days"]) == 1
    assert {"prediction", "forecast", "accuracy"} <= stats.keys()


async def test_records_survive_reload_and_removal(
    hass: HomeAssistant, entry: MockConfigEntry, db_path: Path
) -> None:
    await entry.runtime_data.async_upsert([record("A")], [{"id": BABY, "name": "Ana"}])
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.runtime_data.babies == {BABY: "Ana"}

    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    assert db_path.exists()

    again = MockConfigEntry(domain=DOMAIN, title="Junior Baby Log")
    again.add_to_hass(hass)
    assert await hass.config_entries.async_setup(again.entry_id)
    await hass.async_block_till_done()
    assert (await again.runtime_data.async_list())["count"] == 1


async def test_deleting_removes_caches_keeps_records(
    hass: HomeAssistant, entry: MockConfigEntry, db_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    await entry.runtime_data.async_upsert([record("A")], [{"id": BABY, "name": "Ana"}])
    photo = db_path.parent / "2026" / "12" / "05" / "P.jpg"
    photo.parent.mkdir(parents=True)
    photo.write_bytes(b"jpeg")
    cache = Path(hass.config.path(".cache", DOMAIN))
    (cache / "frontend" / "old").mkdir(parents=True, exist_ok=True)
    with caplog.at_level(logging.INFO, "custom_components.babylog._kit.remove"):
        assert await hass.config_entries.async_remove(entry.entry_id)
        await hass.async_block_till_done()

    assert not (cache / "frontend" / "old").exists()
    assert db_path.exists()
    assert photo.read_bytes() == b"jpeg"
    assert str(db_path) in caplog.text
    assert hass.data.get("frontend_panels", {}).get("junior") is None


async def test_unusable_database_fails_setup(hass: HomeAssistant, db_path: Path) -> None:
    import sqlite3

    db_path.parent.mkdir(parents=True)
    conn = sqlite3.connect(db_path)
    conn.execute(f"PRAGMA user_version={SCHEMA_VERSION + 1}")
    conn.close()

    entry = MockConfigEntry(domain=DOMAIN, title="Junior Baby Log")
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert entry.error_reason_translation_key == "database"  # shown translated, with the error


async def test_next_event_sensor(hass: HomeAssistant, entry: MockConfigEntry, freezer) -> None:
    """One timestamp sensor: the next predicted event, everything else as attributes."""
    from .test_predict import NOW, days

    await hass.config.async_set_time_zone("UTC")
    freezer.move_to(NOW)
    records = [
        record(
            r.id,
            r.kind,
            started=r.started_at,
            ended_at=r.ended_at,
            left_breast=r.left_breast,
            right_breast=r.right_breast,
            amount_ml=r.amount_ml,
        )
        for r in days()
    ]
    await entry.runtime_data.async_upsert(records, [{"id": BABY, "name": "Ana"}])
    await hass.async_block_till_done()

    state = hass.states.get("sensor.ana_next_event")
    attrs = state.attributes
    assert attrs["device_class"] == "timestamp"
    first = min(
        (attrs["next_feed_at"], "feed"), (attrs["next_sleep_change_at"], attrs["sleep_kind"])
    )
    assert state.state == first[0]
    assert attrs["event"] == first[1]
    assert attrs["last_feed_at"] == "2026-11-07T15:00:00+00:00"
    assert attrs["last_feed_type"] == "mixed"
    assert attrs["last_feed_amount_ml"] == 60
    assert attrs["last_nap_at"] == "2026-11-07T14:30:00+00:00"
    assert attrs["last_nap_minutes"] == 90
    assert attrs["last_night_at"] == "2026-11-07T06:00:00+00:00"
    assert attrs["last_night_wakings"] == 1
