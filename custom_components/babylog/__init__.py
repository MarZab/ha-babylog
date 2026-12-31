"""Junior baby log: records synced from the iOS app, plus latest-state sensors.

The records live in /config/.storage/babylog/babylog.db (store.py, db.py), which Home
Assistant backups include (backup.py keeps the file consistent while they copy
it). Removing the integration leaves the database in place; adding it again
picks the records up (async_remove_entry).
"""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import ConfigEntryError
from homeassistant.helpers import (
    config_validation as cv,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.event import async_track_time_change
from homeassistant.helpers.typing import ConfigType
from homeassistant.util.hass_dict import HassKey

from . import websocket_api
from ._kit.panel import Panel, async_register_panel, async_remove_panel, async_serve_frontend
from ._kit.remove import async_remove_data
from .const import BINARY_SENSOR_KEYS, DB_FILE, DB_FOLDER, DOMAIN, PANEL_URL_PATH, SENSOR_KEYS
from .db import DatabaseError
from .entity import device_identifier
from .moving import async_move_files
from .pairing import async_setup_pairing
from .services import async_register_services
from .store import BabyLogStore
from .views import BabyLogBackupView, BabyLogPhotoUploadView, BabyLogPhotoView

PLATFORMS = [Platform.BINARY_SENSOR, Platform.SENSOR]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

type BabyLogConfigEntry = ConfigEntry[BabyLogStore]


# The sidebar panel. Its files are served once per run, under a version and (for links that must
# stay the same) at babylog_static itself. It stays registered across a reload of the entry; it
# goes when the entry is disabled or removed.
PANEL = Panel(
    domain=DOMAIN,
    element="junior-panel",
    title="Junior",
    icon="mdi:baby-face-outline",
    url_path=PANEL_URL_PATH,
    unversioned=True,
)
DATA_FRONTEND_VERSION: HassKey[str] = HassKey(f"{DOMAIN}_frontend_version")


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    async_register_services(hass)
    websocket_api.async_register(hass)
    hass.http.register_view(BabyLogBackupView())
    hass.http.register_view(BabyLogPhotoUploadView())
    hass.http.register_view(BabyLogPhotoView())
    hass.data[DATA_FRONTEND_VERSION] = await async_serve_frontend(hass, PANEL)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: BabyLogConfigEntry) -> bool:
    await async_move_files(hass, entry)
    store = BabyLogStore(hass)
    try:
        await store.async_open()
    except DatabaseError as err:
        raise ConfigEntryError(
            translation_domain=DOMAIN,
            translation_key="database",
            translation_placeholders={"error": str(err)},
        ) from err
    entry.runtime_data = store
    entry.async_on_unload(store.async_close)

    # Sensors recompute on record changes; only the "today" totals depend on
    # the clock, and just at local midnight.
    entry.async_on_unload(
        async_track_time_change(hass, store.async_refresh, hour=0, minute=0, second=0)
    )

    @callback
    def rename_device(baby_id: str) -> None:
        registry = dr.async_get(hass)
        if device := registry.async_get_device_by_identifier(
            device_identifier(entry, baby_id), entry.entry_id
        ):
            registry.async_update_device(device.id, name=store.babies[baby_id])

    entry.async_on_unload(store.async_add_baby_listener(rename_device))

    _remove_retired_entities(hass, entry)
    await async_setup_pairing(hass, entry)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    await async_register_panel(hass, PANEL, hass.data[DATA_FRONTEND_VERSION])
    return True


def _remove_retired_entities(hass: HomeAssistant, entry: BabyLogConfigEntry) -> None:
    """Drop entities from earlier versions so they don't linger as unavailable."""
    keys = {"sensor": SENSOR_KEYS, "binary_sensor": BINARY_SENSOR_KEYS}
    wanted = {
        (domain, f"{entry.entry_id}_{baby_id}_{key}")
        for domain, domain_keys in keys.items()
        for key in domain_keys
        for baby_id in entry.runtime_data.babies
    }
    registry = er.async_get(hass)
    for reg in er.async_entries_for_config_entry(registry, entry.entry_id):
        if (reg.domain, reg.unique_id) not in wanted:
            registry.async_remove(reg.entity_id)


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Version 1 kept its files in /config/babylog/: the setup moves them, then raises the
    version (moving.py)."""
    return True


async def async_unload_entry(hass: HomeAssistant, entry: BabyLogConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """The integration deleted: the panel and the frontend's cached copies go; the records (the
    database, its photos next to it) stay, and adding it again uses them. The pairing secret (the
    webhook id) was in the entry and goes with it, so paired phones pair again."""
    async_remove_panel(hass, PANEL)
    await async_remove_data(hass, entry, kept=[hass.config.path(DB_FOLDER, DB_FILE)])
