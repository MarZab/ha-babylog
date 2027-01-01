"""The files' move from <config>/babylog/ to <config>/.storage/babylog/ (moving.py)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
import sqlite3

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.babylog.const import DB_FILE, DOMAIN


@pytest.fixture
async def before(hass: HomeAssistant, entry: MockConfigEntry) -> MockConfigEntry:
    """An entry as the release before left it, not set up: version 1, the files in the old place."""
    assert await hass.config_entries.async_unload(entry.entry_id)
    (_new(hass) / "beside").mkdir()
    (_new(hass) / "beside" / "photo.jpg").write_bytes(b"jpeg")
    with closing(sqlite3.connect(_new(hass) / DB_FILE)) as conn, conn:
        conn.executescript("CREATE TABLE marker (x); INSERT INTO marker VALUES (1);")
    _new(hass).rename(_old(hass))
    hass.config_entries.async_update_entry(entry, version=1)
    return entry


def _old(hass: HomeAssistant) -> Path:
    return Path(hass.config.path("babylog"))


def _new(hass: HomeAssistant) -> Path:
    return Path(hass.config.path(".storage", "babylog"))


def _files(folder: Path) -> dict[str, bytes]:
    return {str(p.relative_to(folder)): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


def _contents(folder: Path) -> dict[str, object]:
    """As _files, with what is in the database: opening it changes a counter in the file."""
    with closing(sqlite3.connect(folder / DB_FILE)) as conn:
        return {**_files(folder), DB_FILE: list(conn.iterdump())}


async def test_a_new_install_has_its_files_in_storage(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    assert (_new(hass) / DB_FILE).is_file()
    assert not _old(hass).exists()
    assert entry.version == 2


async def test_the_first_start_moves_the_whole_folder(
    hass: HomeAssistant, before: MockConfigEntry
) -> None:
    files = _contents(_old(hass))
    assert await hass.config_entries.async_setup(before.entry_id)
    assert not _old(hass).exists()
    assert _contents(_new(hass)) == files
    assert before.version == 2  # an older release refuses it

    assert await hass.config_entries.async_reload(before.entry_id)  # moved already
    assert _contents(_new(hass)) == files


async def test_an_integration_added_again_finds_the_files_in_the_old_place(
    hass: HomeAssistant, before: MockConfigEntry
) -> None:
    files = _contents(_old(hass))
    await hass.config_entries.async_remove(before.entry_id)
    again = MockConfigEntry(domain=DOMAIN, title="Again", version=2)
    again.add_to_hass(hass)
    assert await hass.config_entries.async_setup(again.entry_id)
    assert not _old(hass).exists()
    assert _contents(_new(hass)) == files


async def test_files_in_both_places_stop_the_setup_and_stay(
    hass: HomeAssistant, before: MockConfigEntry
) -> None:
    _new(hass).mkdir()
    (_new(hass) / DB_FILE).write_bytes(b"another")
    files = _files(_old(hass))
    assert not await hass.config_entries.async_setup(before.entry_id)
    assert before.state is ConfigEntryState.SETUP_ERROR
    assert before.error_reason_translation_key == "files_in_two_places"
    assert _files(_old(hass)) == files
    assert _files(_new(hass)) == {DB_FILE: b"another"}
    assert before.version == 1  # the older release still works


async def test_a_failed_move_stops_the_setup_until_it_works(
    hass: HomeAssistant, before: MockConfigEntry, monkeypatch: pytest.MonkeyPatch
) -> None:
    files, contents = _files(_old(hass)), _contents(_old(hass))

    def refuse(self: Path, target: Path) -> Path:
        raise PermissionError(13, "Permission denied")

    with monkeypatch.context() as patched:
        patched.setattr(Path, "rename", refuse)
        assert not await hass.config_entries.async_setup(before.entry_id)
    assert before.state is ConfigEntryState.SETUP_ERROR
    assert before.error_reason_translation_key == "files_not_moved"
    assert "Permission denied" in (before.reason or "")
    assert _files(_old(hass)) == files
    assert not _new(hass).exists()
    assert before.version == 1

    assert await hass.config_entries.async_reload(before.entry_id)
    assert _contents(_new(hass)) == contents


@pytest.mark.parametrize("problem", ["unreadable", "link", "no database"])
async def test_an_old_folder_it_cannot_judge_stops_the_setup(
    hass: HomeAssistant,
    before: MockConfigEntry,
    monkeypatch: pytest.MonkeyPatch,
    problem: str,
) -> None:
    """Never taken for a missing one: that would start with an empty database."""
    old = _old(hass)
    if problem == "unreadable":
        iterdir = Path.iterdir

        def refuse(self: Path) -> Iterator[Path]:
            if self == old:
                raise PermissionError(13, "Permission denied")
            return iterdir(self)

        monkeypatch.setattr(Path, "iterdir", refuse)
    elif problem == "link":
        old.rename(old.with_name("elsewhere"))
        old.symlink_to("elsewhere")
    else:
        (old / DB_FILE).rename(old / f"{DB_FILE}.bak")
    assert not await hass.config_entries.async_setup(before.entry_id)
    assert before.state is ConfigEntryState.SETUP_ERROR
    assert before.error_reason_translation_key == "files_not_moved"
    assert not _new(hass).exists()
    assert before.version == 1


async def test_a_folder_of_the_users_own_with_that_name_is_left_alone(
    hass: HomeAssistant, config_entry: MockConfigEntry
) -> None:
    _old(hass).mkdir()
    (_old(hass) / "package.yaml").write_text("mine")
    assert await hass.config_entries.async_setup(config_entry.entry_id)
    assert _files(_old(hass)) == {"package.yaml": b"mine"}
    assert (_new(hass) / DB_FILE).is_file()
