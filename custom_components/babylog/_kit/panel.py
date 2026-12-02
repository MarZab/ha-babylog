"""A sidebar panel: its files served under a version, and its registration.

The files are served below a version (a hash of their contents), so a browser never keeps an old
panel after an update, and a panel's relative imports stay within one version. With
`unversioned=True` they are also served without it, uncached (/<domain>_static/<file>), for a URL
that has to stay the same across updates (a dashboard card's module, a link from elsewhere).

A panel stays registered across a reload of its config entry: taking it away and back makes an
open panel's page look it up in between and fail. Remove it (async_remove_panel) when the entry is
removed or the panel is turned off.

    PANEL = Panel(domain=DOMAIN, element="my-panel", title="Mine", icon="mdi:star")

    async def async_setup_entry(hass, entry):
        version = await async_serve_frontend(hass, PANEL)
        await async_register_panel(hass, PANEL, version)
"""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
from pathlib import Path
from typing import Any

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError


class FrontendMissing(HomeAssistantError):
    """The panel's files are not there (a frontend that was not built); translated with
    `exceptions.frontend_missing` in the integration's en.json (a kit test asks for it)."""

    def __init__(self, domain: str, module: str) -> None:
        super().__init__(
            translation_domain=domain,
            translation_key="frontend_missing",
            translation_placeholders={"module": module},
        )


@dataclass(frozen=True, kw_only=True)
class Panel:
    domain: str
    element: str
    """The custom element's tag; its module is <files>/<element>.js."""
    title: str
    icon: str
    files: Path | None = None
    """The folder served; default custom_components/<domain>/frontend."""
    url_path: str = ""
    """The panel's URL path; default the domain."""
    require_admin: bool = False
    config: dict[str, Any] = field(default_factory=dict)
    unversioned: bool = False
    """Also serve the files at static_url itself, without caching."""

    @property
    def folder(self) -> Path:
        return self.files or Path(__file__).parent.parent / "frontend"

    @property
    def path(self) -> str:
        return self.url_path or self.domain

    @property
    def static_url(self) -> str:
        return f"/{self.domain}_static"


def frontend_version(folder: Path) -> str:
    """A hash of every file below `folder` (names and contents)."""
    h = hashlib.sha256()
    for path in sorted(folder.rglob("*")):
        if path.is_file():
            h.update(path.relative_to(folder).as_posix().encode() + b"\0" + path.read_bytes())
    return h.hexdigest()[:12]


def _served(hass: HomeAssistant) -> dict[str, str]:
    """Versions served in this run, by domain: static paths cannot be registered twice."""
    data: dict[str, str] = hass.data.setdefault("_kit_frontend_served", {})
    return data


async def async_serve_frontend(hass: HomeAssistant, panel: Panel) -> str:
    """Serve the panel's files (once per run); returns the version in their URL.

    Raises FrontendMissing when the panel's module is not there.
    """
    served = _served(hass)
    if version := served.get(panel.domain):
        return version
    module = panel.folder / f"{panel.element}.js"
    if not await hass.async_add_executor_job(module.is_file):
        raise FrontendMissing(panel.domain, str(module))
    version = await hass.async_add_executor_job(frontend_version, panel.folder)
    paths = [
        StaticPathConfig(f"{panel.static_url}/{version}", str(panel.folder), cache_headers=True)
    ]
    if panel.unversioned:
        paths.append(StaticPathConfig(panel.static_url, str(panel.folder), cache_headers=False))
    await hass.http.async_register_static_paths(paths)
    served[panel.domain] = version
    return version


def module_url(panel: Panel, version: str, file: str | None = None) -> str:
    """The URL of one of the panel's files (default its element's module)."""
    return f"{panel.static_url}/{version}/{file or panel.element + '.js'}"


async def async_register_panel(hass: HomeAssistant, panel: Panel, version: str) -> None:
    """Show the panel in the sidebar; nothing to do when it is there already (a reload)."""
    if frontend.async_panel_exists(hass, panel.path):
        return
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


@callback
def async_remove_panel(hass: HomeAssistant, panel: Panel) -> None:
    frontend.async_remove_panel(hass, panel.path, warn_if_unknown=False)


@callback
def async_add_extra_module(hass: HomeAssistant, panel: Panel, version: str, file: str) -> None:
    """Load one of the panel's modules on every frontend page (frontend.add_extra_js_url)."""
    frontend.add_extra_js_url(hass, module_url(panel, version, file))
