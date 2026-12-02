"""Photo entries: upload (HTTP, pairing webhook), files by date, download, kept out of app sync."""

from __future__ import annotations

import base64
from datetime import UTC, datetime
import io
from pathlib import Path

from aiohttp import FormData
from homeassistant.core import HomeAssistant
from PIL import Image
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.babylog.pairing import CONF_WEBHOOK_ID

from .conftest import BABY, record


def jpeg(taken: str | None = None, size: tuple[int, int] = (1200, 800)) -> bytes:
    image = Image.new("RGB", size, (200, 150, 90))
    exif = Image.Exif()
    if taken:
        exif.get_ifd(0x8769)[36867] = taken  # DateTimeOriginal
    out = io.BytesIO()
    image.save(out, "JPEG", exif=exif.tobytes())
    return out.getvalue()


@pytest.fixture
async def baby(hass: HomeAssistant, entry: MockConfigEntry) -> MockConfigEntry:
    await hass.config.async_set_time_zone("Europe/Ljubljana")
    await entry.runtime_data.async_upsert([record("A")], [{"id": BABY, "name": "Ana"}])
    return entry


async def test_upload_by_exif_date_and_download(
    hass: HomeAssistant, baby, hass_client, db_path: Path
) -> None:
    client = await hass_client()
    form = FormData()
    form.add_field("file", jpeg("2026:11:03 23:30:00"), filename="a.jpg", content_type="image/jpeg")
    form.add_field("caption", "First bath")
    resp = await client.post("/api/babylog/photo", data=form)
    assert resp.status == 200, await resp.text()
    entry = await resp.json()
    # EXIF time is the camera's local time (Home Assistant's zone): 23:30 local is 22:30 UTC.
    assert entry["at"] == "2026-11-03T22:30:00+00:00"
    assert entry["date"] == "2026-11-03"
    assert entry["kind"] == "photo"
    assert entry["text"] == "First bath"
    assert entry["id"].isupper()
    assert entry["photo"] == {
        "content_type": "image/jpeg",
        "size": entry["photo"]["size"],
        "width": 1200,
        "height": 800,
        "thumb": True,
    }

    folder = db_path.parent / "2026" / "11" / "03"
    assert sorted(p.name for p in folder.iterdir()) == sorted(
        [f"{entry['id']}.jpg", f"{entry['id']}.thumb.jpg"]
    )

    full = await client.get(f"/api/babylog/photo/{entry['id']}")
    assert full.status == 200
    assert full.content_type == "image/jpeg"
    assert Image.open(io.BytesIO(await full.read())).size == (1200, 800)
    thumb = await client.get(f"/api/babylog/photo/{entry['id']}?size=thumb")
    assert max(Image.open(io.BytesIO(await thumb.read())).size) == 480
    assert (await client.get("/api/babylog/photo/NOPE")).status == 404


async def test_raw_upload_with_time_retry_and_errors(
    hass: HomeAssistant, baby, hass_client
) -> None:
    client = await hass_client()
    url = f"/api/babylog/photo?at=2026-11-05T08:15&caption=Hi&id=P1&baby_id={BABY}"
    resp = await client.post(url, data=jpeg(), headers={"Content-Type": "image/jpeg"})
    entry = await resp.json()
    assert entry["at"] == "2026-11-05T07:15:00+00:00"
    assert entry["id"] == "P1"
    again = await (
        await client.post(url, data=jpeg((300, 300)), headers={"Content-Type": "image/jpeg"})
    ).json()
    assert again["id"] == "P1"
    assert again["photo"]["width"] == 1200

    bad = await client.post(
        "/api/babylog/photo", data=b"not an image", headers={"Content-Type": "image/jpeg"}
    )
    assert bad.status == 400
    assert "not an image" in (await bad.json())["message"]
    clash = await client.post(
        "/api/babylog/photo?id=A", data=jpeg(), headers={"Content-Type": "image/jpeg"}
    )
    assert clash.status == 400


async def test_photos_only_for_clients_that_ask(
    hass: HomeAssistant, baby, hass_client, hass_ws_client
) -> None:
    client = await hass_client()
    await client.post(
        "/api/babylog/photo?id=P2", data=jpeg(), headers={"Content-Type": "image/jpeg"}
    )
    store = baby.runtime_data
    assert [r["id"] for r in (await store.async_list())["records"]] == ["A"]
    assert {r["id"] for r in (await store.async_list(include_photos=True))["records"]} == {
        "A",
        "P2",
    }

    ws = await hass_ws_client(hass)
    await ws.send_json({"id": 1, "type": "babylog/entries", "kinds": ["photo"]})
    reply = await ws.receive_json()
    (photo,) = reply["result"]["entries"]
    assert photo["id"] == "P2"
    assert photo["photo"]["thumb"] is True
    await ws.send_json({"id": 2, "type": "babylog/entry/add", "kind": "photo"})
    assert not (await ws.receive_json())["success"]  # photos need an upload
    await ws.send_json(
        {"id": 3, "type": "babylog/entry/update", "entry_id": "P2", "text": "Caption"}
    )
    assert (await ws.receive_json())["result"]["text"] == "Caption"
    await ws.send_json({"id": 4, "type": "babylog/entry/delete", "entry_id": "P2"})
    assert (await ws.receive_json())["success"]
    # A deleted photo is gone from the API; its file stays (nothing is deleted).
    assert (await client.get("/api/babylog/photo/P2")).status == 404
    assert list(store.db.path.parent.rglob("P2.jpg"))


async def test_pairing_webhook_upload_and_download(
    hass: HomeAssistant, baby, hass_client_no_auth
) -> None:
    client = await hass_client_no_auth()
    url = f"/api/webhook/{baby.data[CONF_WEBHOOK_ID]}"
    data = jpeg("2026:11:06 07:00:00")
    resp = await client.post(
        url,
        json={
            "action": "photo_upload",
            "id": "W1",
            "content_type": "image/jpeg",
            "data": base64.b64encode(data).decode(),
            "caption": "From the phone",
        },
    )
    assert resp.status == 200, await resp.text()
    assert (await resp.json())["at"] == datetime(2026, 11, 6, 6, 0, tzinfo=UTC).isoformat()
    back = await client.post(url, json={"action": "photo", "id": "W1"})
    assert back.status == 200
    assert await back.read() == data
    listed = await (await client.post(url, json={"action": "list", "include_photos": True})).json()
    assert "W1" in {r["id"] for r in listed["records"]}
    assert (
        await client.post(
            url, json={"action": "photo_upload", "content_type": "image/jpeg", "data": "%%%"}
        )
    ).status == 400


async def test_default_time_when_no_exif(hass: HomeAssistant, baby, hass_client) -> None:
    client = await hass_client()
    url = "/api/babylog/photo?default_at=2026-11-02T12:00"
    plain = await (
        await client.post(url, data=jpeg(), headers={"Content-Type": "image/jpeg"})
    ).json()
    assert plain["at"] == "2026-11-02T11:00:00+00:00"  # no EXIF: the day the panel shows
    dated = await (
        await client.post(
            url, data=jpeg("2026:10:30 09:00:00"), headers={"Content-Type": "image/jpeg"}
        )
    ).json()
    assert dated["date"] == "2026-10-30"  # the camera's time wins
