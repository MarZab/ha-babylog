"""Fixtures from ha-integration-kit, loaded by tests/conftest.py.

Do not edit: `mise run kit:update` replaces this folder. Add fixtures in tests/conftest.py.

- custom integrations are enabled in every test with `hass` (pytest-homeassistant does that);
- `domain`: the integration's domain (DOMAIN from mise, or the only one in custom_components);
- `config_entry`: a MockConfigEntry of the domain, added to hass but not set up, with
  `entry_data`, `entry_options` and `entry_subentries` (override them);
- `setup_entry`: that entry, set up (fails the test when setup fails).

Subentries: override `entry_subentries` with ConfigSubentryData, e.g.

    @pytest.fixture
    def entry_subentries() -> list[ConfigSubentryData]:
        return [subentry("inbox", "Family", {"address": "family@example.com"})]

each gets a subentry_id (config_entry.subentries); `subentry(...)` builds one.
"""

from __future__ import annotations

import importlib
import json
import os
from pathlib import Path
from typing import Any

from homeassistant.config_entries import ConfigEntryState, ConfigSubentryData
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant.common import MockConfigEntry

ROOT = Path(__file__).resolve().parents[2]


def component_domain() -> str:
    if domain := os.environ.get("DOMAIN"):
        return domain
    found = sorted(ROOT.glob("custom_components/*/manifest.json"))
    if len(found) != 1:
        raise RuntimeError("set DOMAIN (run the tests through mise)")
    return str(json.loads(found[0].read_text())["domain"])


# Import the integration now, from this repository: otherwise Home Assistant's test fixtures can
# import `custom_components` first from another folder, and the integration is not found (seen
# when only tests/kit runs).
importlib.import_module(f"custom_components.{component_domain()}")


@pytest.fixture
def domain() -> str:
    return component_domain()


@pytest.fixture
def entry_data() -> dict[str, Any]:
    """The config entry's data; override in tests/conftest.py or a test module."""
    return {}


@pytest.fixture
def entry_options() -> dict[str, Any]:
    """The config entry's options; override in tests/conftest.py or a test module."""
    return {}


def subentry(
    subentry_type: str, title: str, data: dict[str, Any] | None = None, unique_id: str | None = None
) -> ConfigSubentryData:
    """A subentry for `entry_subentries`."""
    return ConfigSubentryData(
        subentry_type=subentry_type, title=title, data=data or {}, unique_id=unique_id
    )


@pytest.fixture
def entry_subentries() -> list[ConfigSubentryData]:
    """The config entry's subentries; override in tests/conftest.py or a test module."""
    return []


@pytest.fixture
def config_entry(
    hass: HomeAssistant,
    domain: str,
    entry_data: dict[str, Any],
    entry_options: dict[str, Any],
    entry_subentries: list[ConfigSubentryData],
) -> MockConfigEntry:
    entry = MockConfigEntry(
        domain=domain,
        title=domain,
        data=entry_data,
        options=entry_options,
        subentries_data=entry_subentries,
    )
    entry.add_to_hass(hass)
    return entry


@pytest.fixture
async def setup_entry(hass: HomeAssistant, config_entry: MockConfigEntry) -> MockConfigEntry:
    assert await hass.config_entries.async_setup(config_entry.entry_id)
    await hass.async_block_till_done()
    assert config_entry.state is ConfigEntryState.LOADED
    return config_entry
