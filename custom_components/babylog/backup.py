"""Home Assistant backup platform: keep the database file consistent while a
backup copies it.

Every write is one transaction under the store's `write_lock`, in rollback
journal mode, so with the lock held and no transaction open the whole database
is in `babylog.db` (no journal or WAL file to copy along). `async_pre_backup`
waits for a running write to finish and takes the lock; writes that arrive
during the backup wait until `async_post_backup` releases it.

(The app's backup file format is in app_backup.py.)
"""

from __future__ import annotations

import logging

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant

from .const import DOMAIN
from .store import BabyLogStore

_LOGGER = logging.getLogger(__name__)


def _stores(hass: HomeAssistant) -> list[BabyLogStore]:
    return [
        entry.runtime_data
        for entry in hass.config_entries.async_entries(DOMAIN)
        if entry.state is ConfigEntryState.LOADED
    ]


async def async_pre_backup(hass: HomeAssistant) -> None:
    for store in _stores(hass):
        _LOGGER.debug("Backup starting: holding writes to %s", store.db.path)
        await store.async_hold_writes()


async def async_post_backup(hass: HomeAssistant) -> None:
    for store in _stores(hass):
        if store.release_writes():
            _LOGGER.debug("Backup finished: writes to %s resume", store.db.path)
