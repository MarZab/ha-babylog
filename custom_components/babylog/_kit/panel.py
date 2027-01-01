"""A sidebar panel: its registration; its files are served by frontend.py (async_serve_frontend:
under a version, from a copy kept across updates).

A panel stays registered across a reload of its config entry: taking it away and back makes an
open panel's page look it up in between and fail. When the integration is disabled (each of its
entries is), the panel goes by itself. Remove it (async_remove_panel) when the entry is removed or
the panel is turned off.

    PANEL = Panel(domain=DOMAIN, element="my-panel", title="Mine", icon="mdi:star")

    async def async_setup_entry(hass, entry):
        version = await async_serve_frontend(hass, PANEL)
        await async_register_panel(hass, PANEL, version)
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from homeassistant.components import frontend, panel_custom
from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    ConfigEntry,
    ConfigEntryChange,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util.hass_dict import HassKey

# The frontend's files, here too as before (a panel is a Frontend)
from .frontend import (
    KEEP_VERSIONS as KEEP_VERSIONS,
    Frontend,
    FrontendMissing as FrontendMissing,
    async_add_extra_module as async_add_extra_module,
    async_serve_frontend as async_serve_frontend,
    copies_folder as copies_folder,
    frontend_version as frontend_version,
    keep_copy as keep_copy,
    module_url as module_url,
)

_WATCHED: HassKey[set[str]] = HassKey(f"{__name__}.watched")


@dataclass(frozen=True, kw_only=True)
class Panel(Frontend):
    element: str
    """The custom element's tag; its module is <files>/<element>.js."""
    title: str
    icon: str
    url_path: str = ""
    """The panel's URL path; default the domain."""
    require_admin: bool = False
    config: dict[str, Any] = field(default_factory=dict)

    @property
    def path(self) -> str:
        return self.url_path or self.domain

    def main_module(self) -> str:
        return f"{self.element}.js"


async def async_register_panel(hass: HomeAssistant, panel: Panel, version: str) -> None:
    """Show the panel in the sidebar; nothing to do when it is there already (a reload). Called
    again with another `require_admin`, it shows it to admins only, or to everyone, from then on
    (Home Assistant's sidebar follows at once). Disabling the integration removes it, and the next
    setup shows it again."""
    _async_watch_disabled(hass, panel)
    if _disabled(hass, panel.domain):  # while the entry was still being set up
        return
    if (existing := hass.data.get(frontend.DATA_PANELS, {}).get(panel.path)) is not None:
        if existing.require_admin == panel.require_admin:
            return
        frontend.async_remove_panel(hass, panel.path)
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=panel.path,
        webcomponent_name=panel.element,
        sidebar_title=panel.title,
        sidebar_icon=panel.icon,
        module_url=module_url(panel, version),
        require_admin=panel.require_admin,
        config={"version": version, **panel.config},
    )


def _disabled(hass: HomeAssistant, domain: str) -> bool:
    # an ignored discovery is an entry too, never disabled
    entries = hass.config_entries.async_entries(domain, include_ignore=False)
    return bool(entries) and all(entry.disabled_by for entry in entries)


@callback
def _async_watch_disabled(hass: HomeAssistant, panel: Panel) -> None:
    """Remove the panel when the integration is disabled. Not from the entry's unload, which Home
    Assistant does not call when the entry's last setup failed."""
    watched = hass.data.setdefault(_WATCHED, set())
    if panel.path in watched:
        return
    watched.add(panel.path)

    @callback
    def changed(change: ConfigEntryChange, entry: ConfigEntry) -> None:
        if entry.domain == panel.domain and _disabled(hass, panel.domain):
            async_remove_panel(hass, panel)

    async_dispatcher_connect(hass, SIGNAL_CONFIG_ENTRY_CHANGED, changed)


@callback
def async_remove_panel(hass: HomeAssistant, panel: Panel) -> None:
    frontend.async_remove_panel(hass, panel.path, warn_if_unknown=False)
