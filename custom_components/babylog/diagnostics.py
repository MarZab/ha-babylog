"""Diagnostics: the entry with the pairing webhook redacted, and the database's size and schema
version. No records: they are the family's own."""

from __future__ import annotations

from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.core import HomeAssistant

from . import BabyLogConfigEntry
from ._kit.sqlite import database_info
from .pairing import CONF_CLOUDHOOK_URL, CONF_WEBHOOK_ID

# The pairing webhook: whoever has it can write to the log.
TO_REDACT = {CONF_WEBHOOK_ID, CONF_CLOUDHOOK_URL}


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: BabyLogConfigEntry
) -> dict[str, Any]:
    store = entry.runtime_data
    return {
        "entry": async_redact_data(entry.as_dict(), TO_REDACT),
        "database": await store.access.run(database_info, store.db.path),
    }
