"""Moving a baby to another installation: export with include_deleted, import with merge."""

from __future__ import annotations

from pathlib import Path

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.babylog.const import DOMAIN
from custom_components.babylog.services import async_export, async_import
from custom_components.babylog.store import BabyLogStore

from .conftest import BABY, T0, record


async def test_export_with_deleted_then_import_keeps_soft_deletes(
    hass: HomeAssistant, store: BabyLogStore, tmp_path: Path
) -> None:
    await store.async_upsert(
        [
            record("A", started=T0, modified_at=T0, wet=True),
            record("B", "sleep", started=T0, ended_at=T0.replace(hour=13), modified_at=T0),
            record("C", "comment", started=T0, modified_at=T0, comment="hi"),
        ],
        [{"id": BABY, "name": "Ana"}],
    )
    await store.async_delete(["C"], T0.replace(hour=14))

    backup = await async_export(hass, store, BABY, include_deleted=True)
    assert backup["baby"] == {"id": BABY, "name": "Ana"}
    assert [e["id"] for e in backup["entries"]] == ["A", "B", "C"]
    # Without include_deleted the deleted entry is left out.
    assert [e["id"] for e in (await async_export(hass, store, BABY))["entries"]] == ["A", "B"]

    target = BabyLogStore(hass, tmp_path / "other" / "babylog.db")
    await target.async_open()
    try:
        result = await async_import(target, backup, None, "merge")
        assert result == {
            "baby_id": BABY,
            "imported": 3,
            "updated": 0,
            "unchanged": 0,
            "skipped": 0,
            "deleted": 0,
            "versions": 0,
        }
        assert target.babies == {BABY: "Ana"}

        by_id = {r["id"]: r for r in (await target.async_list())["records"]}
        assert by_id["C"]["deleted_at"] == T0.replace(hour=14).isoformat()
        assert by_id["C"]["comment"] == "hi"
        assert by_id["A"]["deleted_at"] is None
        assert by_id["A"]["wet"] is True
        assert by_id["B"]["ended_at"] == T0.replace(hour=13).isoformat()
        assert (await target.async_list())["count"] == 2

        # Importing the same file again changes nothing.
        again = await async_import(target, backup, None, "merge")
        assert again["skipped"] == 3
        assert again["imported"] == 0
    finally:
        await target.async_close()


async def test_replace_import_soft_deletes_what_is_missing(
    hass: HomeAssistant, store: BabyLogStore
) -> None:
    await store.async_upsert(
        [record("A", started=T0, modified_at=T0), record("B", started=T0, modified_at=T0)]
    )
    backup = await async_export(hass, store, BABY)
    backup["entries"] = [e for e in backup["entries"] if e["id"] == "A"]
    backup["entries"][0]["wet"] = True

    result = await async_import(store, backup, None, "replace")
    assert (result["updated"], result["deleted"]) == (1, 1)
    listed = {r["id"]: r for r in (await store.async_list(include_history=True))["records"]}
    assert listed["A"]["wet"] is True
    assert len(listed["A"]["history"]) == 1
    assert listed["B"]["deleted_at"] is not None


async def test_all_versions_moves_the_whole_log(
    hass: HomeAssistant, store: BabyLogStore, tmp_path: Path
) -> None:
    """Default: live entries, current versions. all_versions: deleted entries and older versions
    too."""
    from datetime import timedelta

    await store.async_upsert(
        [record("A", started=T0, modified_at=T0), record("B", started=T0, modified_at=T0)]
    )
    await store.async_upsert(
        [record("A", started=T0, modified_at=T0 + timedelta(minutes=1), wet=True)]
    )
    await store.async_delete(["B"], T0 + timedelta(minutes=2))

    plain = await async_export(hass, store, BABY)
    assert [e["id"] for e in plain["entries"]] == ["A"]
    assert "history" not in plain["entries"][0]

    full = await async_export(hass, store, BABY, all_versions=True)
    by_id = {e["id"]: e for e in full["entries"]}
    assert by_id.keys() == {"A", "B"}
    assert by_id["B"]["deletedAt"]
    assert [v["wet"] for v in by_id["A"]["history"]] == [False]
    assert [v.get("deletedAt") for v in by_id["B"]["history"]] == [None]

    target = BabyLogStore(hass, tmp_path / "other" / "babylog.db")
    await target.async_open()
    try:
        result = await async_import(target, full, None, "merge")
        assert (result["imported"], result["versions"]) == (2, 2)
        # The moved log exports the same, history included.
        again = await async_export(hass, target, BABY, all_versions=True)
        assert again["entries"] == full["entries"]
        # Importing it again adds nothing.
        assert (await async_import(target, full, None, "merge"))["versions"] == 0
    finally:
        await target.async_close()


async def test_backup_errors_reach_the_app_in_english(
    hass: HomeAssistant, entry: MockConfigEntry, hass_client
) -> None:
    """The app shows the message of a refused request: the translated text, not its key."""
    client = await hass_client()
    response = await client.get("/api/babylog/backup?baby_id=nobody")
    assert response.status == 400
    assert (await response.json())["message"] == "Unknown baby_id: nobody"
    with pytest.raises(ServiceValidationError, match="No babies yet: sync from the app first"):
        await hass.services.async_call(DOMAIN, "stats", {}, blocking=True, return_response=True)
