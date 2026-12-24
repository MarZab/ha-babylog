"""The integration's built frontend (custom_components/<domain>/frontend): served under a version,
for the panel (panel.py) and the dashboard cards (cards.py).

The files are served below a version (a hash of their contents), so a browser never keeps an old
build after an update, and a module's relative imports stay within one version. With
`unversioned=True` they are also served without it, uncached (/<domain>_static/<file>), for a URL
that has to stay the same across updates (a link from elsewhere).

Each version is served from a copy outside the integration's folder (`.cache/<domain>/frontend/
<version>/` in Home Assistant's configuration folder, which backups leave out): HACS replaces the
integration's folder while Home Assistant keeps running, and a page opened before the update
still loads the lazy parts (chunks/) of its own version. The copies of the last KEEP_VERSIONS
versions are kept and served too (a page open across a restart); older copies are removed. When
the copy cannot be made, the integration's folder is served itself.

    FRONTEND = Frontend(domain=DOMAIN)          # a Panel is one too
    version = await async_serve_frontend(hass, FRONTEND, module="my-cards.js")
    url = module_url(FRONTEND, version, "my-cards.js")
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import logging
import os
from pathlib import Path
import re
import shutil

from homeassistant.components import frontend
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError

from .remove import cache_lock, in_use

_LOGGER = logging.getLogger(__name__)

KEEP_VERSIONS = 3
"""Copies kept per integration: the version served and the ones before it."""

_VERSION = re.compile(r"[0-9a-f]{12}")


class FrontendMissing(HomeAssistantError):
    """The frontend's files are not there (a frontend that was not built); translated with
    `exceptions.frontend_missing` in the integration's en.json (a kit test asks for it)."""

    def __init__(self, domain: str, module: str) -> None:
        super().__init__(
            translation_domain=domain,
            translation_key="frontend_missing",
            translation_placeholders={"module": module},
        )


@dataclass(frozen=True, kw_only=True)
class Frontend:
    domain: str
    files: Path | None = None
    """The folder served; default custom_components/<domain>/frontend."""
    unversioned: bool = False
    """Also serve the files at static_url itself, without caching."""

    @property
    def folder(self) -> Path:
        return self.files or Path(__file__).parent.parent / "frontend"

    @property
    def static_url(self) -> str:
        return f"/{self.domain}_static"

    def main_module(self) -> str | None:
        """The module that must be there (a panel's element); None: any."""
        return None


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


def copies_folder(hass: HomeAssistant, files: Frontend) -> Path:
    """Where the frontend's versions are kept: .cache/<domain>/frontend/ in the configuration
    folder (Home Assistant's backups leave .cache/ out)."""
    return Path(hass.config.path(".cache", files.domain, "frontend"))


def keep_copy(
    source: Path, copies: Path, version: str, keep: int = KEEP_VERSIONS
) -> dict[str, Path]:
    """Copy `source` to copies/<version> (once: a copy is made under another name and renamed,
    so it is whole or not there), mark it the newest, and remove all but the `keep` newest
    versions. Returns the versions kept, newest first, and their folders. Only folders named like
    a version are touched; the rest of `copies` is left alone. Runs in the executor."""
    copies.mkdir(parents=True, exist_ok=True)
    target = copies / version
    if not target.is_dir():
        partial = copies / f".{version}.partial"
        shutil.rmtree(partial, ignore_errors=True)
        shutil.copytree(source, partial)
        try:
            partial.rename(target)
        except OSError:
            if not target.is_dir():  # not another process that was faster
                raise
            shutil.rmtree(partial, ignore_errors=True)
    os.utime(target)  # the newest: kept longest
    found = [p for p in copies.iterdir() if p.is_dir() and _VERSION.fullmatch(p.name)]
    found.sort(key=lambda p: (p.name == version, p.stat().st_mtime), reverse=True)
    left = [p for p in copies.glob(".*.partial") if p.is_dir()]  # a copy cut short
    for old in found[keep:] + left:
        shutil.rmtree(old, ignore_errors=True)
    return {p.name: p for p in found[:keep]}


def _prepare(hass: HomeAssistant, files: Frontend) -> tuple[str, dict[str, Path]]:
    """The version of the frontend's files and the folders to serve, newest first (executor)."""
    version = frontend_version(files.folder)
    try:
        return version, keep_copy(files.folder, copies_folder(hass, files), version)
    except OSError as err:
        _LOGGER.warning(
            "Serving %s from %s itself: no copy in %s (%s); open pages may miss files after an "
            "update",
            files.domain,
            files.folder,
            copies_folder(hass, files),
            err,
        )
        return version, {version: files.folder}


async def async_serve_frontend(
    hass: HomeAssistant, files: Frontend, module: str | None = None
) -> str:
    """Serve the frontend's files (once per run), and the kept copies of its last versions;
    returns the version in their URL.

    Raises FrontendMissing when `module` (default: the frontend's main module, a panel's
    element) is not there, or without one when the folder is not.
    """
    module = module or files.main_module()
    needed = files.folder / module if module else files.folder
    if not await hass.async_add_executor_job(needed.is_file if module else needed.is_dir):
        raise FrontendMissing(files.domain, str(needed))
    # not while a delete removes the copies, nor twice at once
    async with cache_lock(hass, files.domain):
        served = _served(hass)
        if known := served.get(files.domain):
            return known
        version, folders = await hass.async_add_executor_job(_prepare, hass, files)
        paths = [
            StaticPathConfig(f"{files.static_url}/{name}", str(folder), cache_headers=True)
            for name, folder in folders.items()
        ]
        if files.unversioned:
            paths.append(
                StaticPathConfig(files.static_url, str(folders[version]), cache_headers=False)
            )
        await hass.http.async_register_static_paths(paths)
        for folder in folders.values():
            in_use(hass, folder)  # served until Home Assistant stops, even after a delete
        served[files.domain] = version
        return version


def module_url(files: Frontend, version: str, file: str | None = None) -> str:
    """The URL of one of the frontend's files (default its main module)."""
    name = file or files.main_module()
    if not name:
        raise ValueError(f"{files.domain}: name the file")
    return f"{files.static_url}/{version}/{name}"


@callback
def async_add_extra_module(hass: HomeAssistant, files: Frontend, version: str, file: str) -> None:
    """Load one of the frontend's modules on every frontend page (frontend.add_extra_js_url)."""
    frontend.add_extra_js_url(hass, module_url(files, version, file))
