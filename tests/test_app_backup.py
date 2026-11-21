"""Moving a baby to another installation: export with include_deleted, import with merge."""

from __future__ import annotations

from pathlib import Path

from homeassistant.core import HomeAssistant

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
        assert result == {"baby_id": BABY, "imported": 3, "updated": 0, "unchanged": 0, "skipped": 0, "deleted": 0}
        assert target.babies == {BABY: "Ana"}

        by_id = {r["id"]: r for r in (await target.async_list())["records"]}
        assert by_id["C"]["deleted_at"] == T0.replace(hour=14).isoformat()
        assert by_id["C"]["comment"] == "hi"
        assert by_id["A"]["deleted_at"] is None and by_id["A"]["wet"] is True
        assert by_id["B"]["ended_at"] == T0.replace(hour=13).isoformat()
        assert (await target.async_list())["count"] == 2

        # Importing the same file again changes nothing.
        again = await async_import(target, backup, None, "merge")
        assert again["skipped"] == 3 and again["imported"] == 0
    finally:
        await target.async_close()


async def test_replace_import_soft_deletes_what_is_missing(hass: HomeAssistant, store: BabyLogStore) -> None:
    await store.async_upsert([record("A", started=T0, modified_at=T0), record("B", started=T0, modified_at=T0)])
    backup = await async_export(hass, store, BABY)
    backup["entries"] = [e for e in backup["entries"] if e["id"] == "A"]
    backup["entries"][0]["wet"] = True

    result = await async_import(store, backup, None, "replace")
    assert (result["updated"], result["deleted"]) == (1, 1)
    listed = {r["id"]: r for r in (await store.async_list(include_history=True))["records"]}
    assert listed["A"]["wet"] is True and len(listed["A"]["history"]) == 1
    assert listed["B"]["deleted_at"] is not None
