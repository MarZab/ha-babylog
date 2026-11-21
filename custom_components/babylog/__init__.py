"""Junior baby log: records synced from the iOS app, plus latest-state sensors.

The records live in /config/babylog/babylog.db (store.py, db.py), which Home
Assistant backups include (backup.py keeps the file consistent while they copy
it). Removing the integration leaves the database in place; adding it again
picks the records up.
"""

from __future__ import annotations

from hashlib import sha1
from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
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

from .const import BINARY_SENSOR_KEYS, DOMAIN, PANEL_URL_PATH, SENSOR_KEYS, STATIC_URL
from .entity import device_identifier
from .pairing import async_setup_pairing
from .services import async_register_services
from . import websocket_api
from .db import DatabaseError
from .store import BabyLogStore
from .views import BabyLogBackupView, BabyLogPhotoUploadView, BabyLogPhotoView

PLATFORMS = [Platform.BINARY_SENSOR, Platform.SENSOR]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

type BabyLogConfigEntry = ConfigEntry[BabyLogStore]


FRONTEND_DIR = Path(__file__).parent / "frontend"


def _frontend_digest() -> str:
    """Hash of every frontend file: the panel and its modules (tabs, common)
    are served under it, so a new version never mixes with cached old ones."""
    digest = sha1()
    for path in sorted(FRONTEND_DIR.rglob("*.js")):
        digest.update(path.relative_to(FRONTEND_DIR).as_posix().encode())
        digest.update(path.read_bytes())
    return digest.hexdigest()[:10]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    async_register_services(hass)
    websocket_api.async_register(hass)
    hass.http.register_view(BabyLogBackupView())
    hass.http.register_view(BabyLogPhotoUploadView())
    hass.http.register_view(BabyLogPhotoView())
    digest = await hass.async_add_executor_job(_frontend_digest)
    hass.data[f"{DOMAIN}_frontend"] = f"{STATIC_URL}/{digest}"
    await hass.http.async_register_static_paths(
        [
            # Versioned: safe to cache; relative imports stay in the same version.
            StaticPathConfig(f"{STATIC_URL}/{digest}", str(FRONTEND_DIR), cache_headers=True),
            StaticPathConfig(STATIC_URL, str(FRONTEND_DIR), cache_headers=False),
        ]
    )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: BabyLogConfigEntry) -> bool:
    store = BabyLogStore(hass)
    try:
        await store.async_open()
    except DatabaseError as err:
        raise ConfigEntryError(f"Can't open the baby log database: {err}") from err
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

    panel_url = f"{hass.data[f'{DOMAIN}_frontend']}/junior-panel.js"
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name="junior-panel",
        module_url=panel_url,
        sidebar_title="Junior",
        sidebar_icon="mdi:baby-face-outline",
        require_admin=False,
    )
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


async def async_unload_entry(hass: HomeAssistant, entry: BabyLogConfigEntry) -> bool:
    frontend.async_remove_panel(hass, PANEL_URL_PATH)
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
