"""Phone pairing: a webhook that only speaks babylog sync.

The app talks to `POST <webhook url>` with `{"action": "upsert" | "delete" |
"list", ...}` (same fields as the actions; `list` leaves photo entries out
unless `include_photos`), `{"action": "photo_upload", "content_type", "data"
(base64), "id"?, "baby_id"?, "at"?, "caption"?}` (returns the entry) or
`{"action": "photo", "id", "size"?: "thumb"}` (returns the image), instead of using a long-lived
access token, so a leaked pairing link exposes the baby log, not the house.
With Nabu Casa the link is a cloudhook, reachable from anywhere without
opening HA to the internet.
"""

from __future__ import annotations

import base64
import binascii
import logging
from typing import Any
from urllib.parse import quote

from aiohttp import web
from homeassistant.components import cloud, webhook
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.network import NoURLAvailableError
import voluptuous as vol

from .const import DOMAIN
from .services import DELETE_SCHEMA, LIST_SCHEMA, UPSERT_SCHEMA, get_store
from .views import download, upload

_LOGGER = logging.getLogger(__name__)

CONF_WEBHOOK_ID = "webhook_id"
CONF_CLOUDHOOK_URL = "cloudhook_url"
APP_SCHEME = "junior"


async def async_setup_pairing(hass: HomeAssistant, entry: ConfigEntry) -> None:
    if CONF_WEBHOOK_ID not in entry.data:
        hass.config_entries.async_update_entry(
            entry, data={**entry.data, CONF_WEBHOOK_ID: webhook.async_generate_id()}
        )
    webhook_id = entry.data[CONF_WEBHOOK_ID]
    webhook.async_register(
        hass,
        DOMAIN,
        "Junior Baby Log",
        webhook_id,
        _handle,
        local_only=False,
        allowed_methods=["POST"],
    )
    entry.async_on_unload(lambda: webhook.async_unregister(hass, webhook_id))


def _cloud_available(hass: HomeAssistant) -> bool:
    return "cloud" in hass.config.components and cloud.async_active_subscription(hass)


async def async_pairing_url(hass: HomeAssistant, entry: ConfigEntry) -> str:
    """The URL the phone should use: a cloudhook with Nabu Casa, otherwise
    HA's external (or internal) URL. Raises HomeAssistantError if HA doesn't
    know any URL for itself."""
    if _cloud_available(hass):
        if CONF_CLOUDHOOK_URL not in entry.data:
            url = await cloud.async_create_cloudhook(hass, entry.data[CONF_WEBHOOK_ID])
            hass.config_entries.async_update_entry(
                entry, data={**entry.data, CONF_CLOUDHOOK_URL: url}
            )
        return entry.data[CONF_CLOUDHOOK_URL]
    try:
        return webhook.async_generate_url(hass, entry.data[CONF_WEBHOOK_ID])
    except NoURLAvailableError as err:
        raise HomeAssistantError(translation_domain=DOMAIN, translation_key="no_url") from err


def app_link(url: str) -> str:
    """What the QR code encodes: opens Junior (via the iPhone camera) and pairs."""
    return f"{APP_SCHEME}://pair?url={quote(url, safe='')}"


async def async_reset_pairing(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """New secret: every paired phone stops syncing until paired again."""
    if CONF_CLOUDHOOK_URL in entry.data and "cloud" in hass.config.components:
        try:
            await cloud.async_delete_cloudhook(hass, entry.data[CONF_WEBHOOK_ID])
        except (HomeAssistantError, ValueError) as err:
            _LOGGER.warning("Couldn't delete the old cloudhook: %s", err)
    data = {k: v for k, v in entry.data.items() if k not in (CONF_WEBHOOK_ID, CONF_CLOUDHOOK_URL)}
    data[CONF_WEBHOOK_ID] = webhook.async_generate_id()
    hass.config_entries.async_update_entry(entry, data=data)
    hass.config_entries.async_schedule_reload(entry.entry_id)


ACTIONS = {
    "upsert": (UPSERT_SCHEMA, lambda store, d: store.async_upsert(d["records"], d["babies"])),
    "delete": (DELETE_SCHEMA, lambda store, d: store.async_delete(d["ids"], d.get("deleted_at"))),
    "list": (
        LIST_SCHEMA,
        lambda store, d: store.async_list(
            d.get("since"),
            d["summary"],
            d.get("baby_id"),
            d["include_history"],
            d["include_photos"],
        ),
    ),
}


PHOTO_UPLOAD_SCHEMA = vol.Schema(
    {
        vol.Optional("baby_id"): cv.string,
        vol.Optional("id"): vol.All(cv.string, vol.Length(min=1, max=64)),
        vol.Optional("at"): cv.string,
        vol.Optional("default_at"): cv.string,
        vol.Optional("modified_at"): cv.string,
        vol.Optional("caption"): vol.Any(None, cv.string),
        vol.Required("content_type"): cv.string,
        vol.Required("data"): cv.string,  # base64
    }
)
PHOTO_SCHEMA = vol.Schema(
    {vol.Required("id"): cv.string, vol.Optional("size"): vol.In(["thumb", "full"])}
)


async def _photo_action(
    hass: HomeAssistant, action: str, body: dict[str, Any]
) -> web.StreamResponse:
    """`photo_upload` (the image base64 in the JSON) and `photo` (the image's bytes back)."""
    try:
        if action == "photo":
            data = PHOTO_SCHEMA(body)
            return await download(hass, data["id"], data.get("size"))
        data = PHOTO_UPLOAD_SCHEMA(body)
        image = base64.b64decode(data.pop("data"), validate=True)
    except vol.Invalid as err:
        return _error(str(err))
    except binascii.Error, ValueError:
        return _error("data must be base64")
    return await upload(
        hass,
        image,
        data.pop("content_type"),
        data,
        web.json_response,
        lambda message, status: _error(message, int(status)),
    )


def _error(message: str, status: int = 400) -> web.Response:
    return web.json_response({"error": message}, status=status)


async def _handle(hass: HomeAssistant, webhook_id: str, request: web.Request) -> web.Response:
    try:
        body: Any = await request.json()
    except ValueError:
        return _error("Body must be JSON")
    if isinstance(body, dict) and body.get("action") in ("photo_upload", "photo"):
        return await _photo_action(hass, body.pop("action"), body)
    if not isinstance(body, dict) or body.get("action") not in ACTIONS:
        return _error(f"action must be one of {', '.join([*ACTIONS, 'photo_upload', 'photo'])}")
    schema, run = ACTIONS[body.pop("action")]
    try:
        data = schema(body)
        store = get_store(hass)
    except vol.Invalid as err:
        return _error(str(err))
    except ServiceValidationError as err:
        return _error(str(err), 503)
    return web.json_response(await run(store, data))
