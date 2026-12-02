"""Shared fixtures: a Home Assistant with a temporary config folder."""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.babylog.const import DOMAIN
from custom_components.babylog.store import BabyLogStore

BABY = "0A0A0A0A-0000-4000-8000-00000000000A"

pytest_plugins = ["tests.kit.plugin"]


@pytest.fixture
def hass_config_dir(hass_tmp_config_dir: str) -> str:
    """Every test gets its own /config, so its babylog.db starts empty."""
    return hass_tmp_config_dir


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations: None) -> None:
    """Allow Home Assistant to load custom_components/babylog."""


@pytest.fixture
def db_path(hass: HomeAssistant) -> Path:
    return Path(hass.config.path("babylog", "babylog.db"))


@pytest.fixture
async def store(hass: HomeAssistant, db_path: Path) -> AsyncIterator[BabyLogStore]:
    """A store on its own, without the integration."""
    store = BabyLogStore(hass, db_path)
    await store.async_open()
    yield store
    await store.async_close()


@pytest.fixture
async def entry(hass: HomeAssistant) -> MockConfigEntry:
    """The integration, set up."""
    entry = MockConfigEntry(domain=DOMAIN, title="Junior Baby Log")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def ago(**kwargs: float) -> datetime:
    return dt_util.utcnow().replace(microsecond=0) - timedelta(**kwargs)


def record(
    rid: str, kind: str = "diaper", started: datetime | None = None, **fields: Any
) -> dict[str, Any]:
    """A record as the app sends it."""
    started = started or ago(hours=1)
    return {
        "id": rid,
        "baby_id": fields.pop("baby_id", BABY),
        "kind": kind,
        "started_at": started,
        "modified_at": fields.pop("modified_at", started),
        **fields,
    }


T0 = datetime(2026, 11, 1, 12, 0, tzinfo=UTC)
