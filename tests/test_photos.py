"""Photo entries: upload (HTTP, pairing webhook), files by date, download, kept out of app sync."""

from __future__ import annotations

import base64
from datetime import UTC, datetime
import io
from pathlib import Path
import shutil
import subprocess
import tempfile

from aiohttp import FormData
from homeassistant.core import HomeAssistant
from PIL import Image
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.babylog import photos, videos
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


def heic(size: tuple[int, int] = (4000, 3000)) -> bytes:
    import pillow_heif

    pillow_heif.register_heif_opener()
    out = io.BytesIO()
    Image.new("RGB", size, (120, 60, 30)).save(out, format="HEIF")
    return out.getvalue()


def mpo(taken: str | None = None, size: tuple[int, int] = (1200, 800)) -> bytes:
    # A multi-picture JPEG, as iPhones save some photos: a full-size primary frame plus a second
    # (here a smaller one, standing in for a gain map).
    exif = Image.Exif()
    if taken:
        exif.get_ifd(0x8769)[36867] = taken
    primary = Image.new("RGB", size, (200, 150, 90))
    second = Image.new("RGB", (size[0] // 2, size[1] // 2), (10, 20, 30))
    out = io.BytesIO()
    primary.save(out, format="MPO", save_all=True, append_images=[second], exif=exif.tobytes())
    return out.getvalue()


def mov(
    creation: str = "2026-06-15T12:00:00Z", size: str = "320x240", seconds: int = 1, rate: int = 12
) -> bytes:
    """A tiny real H.264/MOV clip (ffmpeg's lavfi testsrc), with a set container creation time, so
    the video path runs on a genuine decode. Skips when ffmpeg is not installed, as the kit's own
    video tests do."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        pytest.skip("ffmpeg is not installed")
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "clip.mov"
        subprocess.run(
            [
                ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", f"testsrc=duration={seconds}:size={size}:rate={rate}",
                "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast",
                "-metadata", f"creation_time={creation}", str(out),
            ],
            check=True,
        )  # fmt: skip
        return out.read_bytes()


def _is_baseline_jpeg(data: bytes) -> bool:
    """A baseline JPEG (SOF0), what small displays decode; the poster is one."""
    return data[:2] == b"\xff\xd8" and b"\xff\xc0" in data[:4096]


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

    # Only the original is stored; the thumbnail renders on demand (pictures.py).
    folder = db_path.parent / "2026" / "11" / "03"
    assert sorted(p.name for p in folder.iterdir()) == [f"{entry['id']}.jpg"]

    full = await client.get(f"/api/babylog/photo/{entry['id']}")
    assert full.status == 200
    assert full.content_type == "image/jpeg"
    assert Image.open(io.BytesIO(await full.read())).size == (1200, 800)
    thumb = await client.get(f"/api/babylog/photo/{entry['id']}?size=thumb")
    assert max(Image.open(io.BytesIO(await thumb.read())).size) == 480
    assert (await client.get("/api/babylog/photo/NOPE")).status == 404


async def test_heic_upload_renders_on_demand(
    hass: HomeAssistant, baby, hass_client, db_path: Path
) -> None:
    # An iPhone HEIC: Pillow (with pillow-heif) reads its size, and the full view, which browsers
    # cannot show, renders down to a JPEG. The original HEIC is what is stored.
    client = await hass_client()
    resp = await client.post(
        f"/api/babylog/photo?baby_id={BABY}",
        data=heic((4000, 3000)),
        headers={"Content-Type": "image/heic"},
    )
    assert resp.status == 200, await resp.text()
    entry = await resp.json()
    assert entry["photo"]["content_type"] == "image/heic"
    assert (entry["photo"]["width"], entry["photo"]["height"]) == (4000, 3000)
    assert entry["photo"]["thumb"] is True
    assert [p.name for p in (db_path.parent).rglob("*.heic")] == [f"{entry['id']}.heic"]

    full = await client.get(f"/api/babylog/photo/{entry['id']}")
    assert full.content_type == "image/jpeg"  # rendered: browsers can't show HEIC
    assert max(Image.open(io.BytesIO(await full.read())).size) == 2048
    thumb = await client.get(f"/api/babylog/photo/{entry['id']}?size=thumb")
    assert max(Image.open(io.BytesIO(await thumb.read())).size) == 480


async def test_mpo_upload_is_treated_as_jpeg(
    hass: HomeAssistant, baby, hass_client, db_path: Path
) -> None:
    # An iPhone MPO: stored as sent (a .jpg), its EXIF time honoured. Its primary frame is a
    # complete JPEG, so the full view is served as the stored file and browsers show it.
    client = await hass_client()
    resp = await client.post(
        f"/api/babylog/photo?baby_id={BABY}",
        data=mpo("2026:11:03 23:30:00"),
        headers={"Content-Type": "image/jpeg"},
    )
    assert resp.status == 200, await resp.text()
    entry = await resp.json()
    assert entry["at"] == "2026-11-03T22:30:00+00:00"  # EXIF local time -> UTC
    assert entry["photo"]["content_type"] == "image/jpeg"
    assert (entry["photo"]["width"], entry["photo"]["height"]) == (1200, 800)
    assert [p.name for p in (db_path.parent).rglob("*.jpg")] == [f"{entry['id']}.jpg"]

    full = await client.get(f"/api/babylog/photo/{entry['id']}")
    assert full.content_type == "image/jpeg"  # served as stored; the primary frame shows
    assert Image.open(io.BytesIO(await full.read())).size == (1200, 800)
    thumb = await client.get(f"/api/babylog/photo/{entry['id']}?size=thumb")
    assert max(Image.open(io.BytesIO(await thumb.read())).size) == 480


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


async def test_schema_3_photos_upgrade_and_still_read(hass: HomeAssistant, db_path: Path) -> None:
    """A schema-3 database (photos carried the old eager <id>.thumb.jpg path, and had no video
    columns) upgrades to the current schema; the photo still reads, its original and thumb column
    are intact. The thumbnail renders on demand now, so the stored path is kept but no longer
    relied on."""
    import sqlite3

    from custom_components.babylog.db import SCHEMA_VERSION
    from custom_components.babylog.store import BabyLogStore

    await hass.config.async_set_time_zone("Europe/Ljubljana")
    store = BabyLogStore(hass, db_path)
    await store.async_open()
    await store.async_upsert([record("A")], [{"id": BABY, "name": "Ana"}])
    _, photo = await store.async_add_photo(
        BABY, jpeg("2026:11:03 10:00:00"), "image/jpeg", record_id="P"
    )
    await store.async_close()

    # Make it look as schema 3 wrote it: an eager thumb on disk, its path in the column, version 3.
    base = db_path.parent
    thumb = Path(photo["file"]).with_name("P.thumb.jpg")
    (base / thumb).write_bytes(jpeg())
    conn = sqlite3.connect(db_path)
    conn.execute("UPDATE photos SET thumb = ? WHERE record_id = 'P'", (thumb.as_posix(),))
    for column in ("video", "video_content_type", "duration"):  # schema 3 had no video columns
        conn.execute(f"ALTER TABLE photos DROP COLUMN {column}")
    conn.execute("PRAGMA user_version = 3")
    conn.commit()
    conn.close()

    reopened = BabyLogStore(hass, db_path)
    await reopened.async_open()
    try:
        listed = await reopened.async_list(include_photos=True)
        assert "P" in {r["id"] for r in listed["records"]}
        got = reopened.photo("P")
        assert got is not None
        assert got[1]["thumb"] == thumb.as_posix()  # the column survived the upgrade
        assert got[1]["video"] is None  # the new video columns were added, empty for an old photo
    finally:
        await reopened.async_close()
    conn = sqlite3.connect(db_path)
    try:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION  # now schema 5
    finally:
        conn.close()


async def test_video_upload_poster_and_playback(
    hass: HomeAssistant, baby, hass_client, db_path: Path
) -> None:
    # A Live Photo / clip (.mov): one photo entry whose stored file is the video, dated by the
    # container's creation time; the poster/thumbnail and the browser transcode derive on demand.
    client = await hass_client()
    resp = await client.post(
        f"/api/babylog/photo?baby_id={BABY}",
        data=mov(),
        headers={"Content-Type": "video/quicktime"},
    )
    assert resp.status == 200, await resp.text()
    entry = await resp.json()
    assert entry["kind"] == "photo"
    assert entry["at"] == "2026-06-15T12:00:00+00:00"  # the mov creation time dates it
    assert entry["date"] == "2026-06-15"
    assert entry["photo"]["content_type"] == "video/quicktime"
    assert entry["photo"]["video"] is True
    assert entry["photo"]["duration"] == pytest.approx(1.0, abs=0.4)
    assert (entry["photo"]["width"], entry["photo"]["height"]) == (320, 240)

    # The original is kept under /config/babylog/<date>; nothing derived is written next to it.
    stored = list(db_path.parent.rglob("*.mov"))
    assert [p.name for p in stored] == [f"{entry['id']}.mov"]

    thumb = await client.get(f"/api/babylog/photo/{entry['id']}?size=thumb")
    assert thumb.status == 200
    assert thumb.content_type == "image/jpeg"
    poster = await thumb.read()
    assert _is_baseline_jpeg(poster)
    assert Image.open(io.BytesIO(poster)).size == (480, 360)  # the video's own shape, uncropped

    full = await client.get(f"/api/babylog/photo/{entry['id']}?size=full")
    assert full.status == 200
    assert full.content_type == "image/jpeg"  # no companion still: the poster at the full size
    assert Image.open(io.BytesIO(await full.read())).size == (1920, 1440)

    clip = await client.get(f"/api/babylog/photo/{entry['id']}?size=video")
    assert clip.status == 200, await clip.text()
    assert clip.content_type == "video/mp4"
    assert (await clip.read())[4:8] == b"ftyp"  # a real MP4 container (the transcode)
    ranged = await client.get(
        f"/api/babylog/photo/{entry['id']}?size=video", headers={"Range": "bytes=0-9"}
    )
    assert ranged.status == 206  # served with Range (file_response)


async def test_pairing_webhook_video_upload_and_playback(
    hass: HomeAssistant, baby, hass_client_no_auth
) -> None:
    client = await hass_client_no_auth()
    url = f"/api/webhook/{baby.data[CONF_WEBHOOK_ID]}"
    resp = await client.post(
        url,
        json={
            "action": "photo_upload",
            "id": "V1",
            "content_type": "video/quicktime",
            "data": base64.b64encode(mov("2026-07-01T09:00:00Z")).decode(),
            "caption": "First steps",
        },
    )
    assert resp.status == 200, await resp.text()
    entry = await resp.json()
    assert entry["id"] == "V1"
    assert entry["photo"]["video"] is True
    assert entry["at"] == datetime(2026, 7, 1, 9, 0, tzinfo=UTC).isoformat()

    # A client that does not ask for photos never sees the video entry; include_photos does.
    plain = await (await client.post(url, json={"action": "list", "include_photos": False})).json()
    assert "V1" not in {r["id"] for r in plain["records"]}
    listed = await (await client.post(url, json={"action": "list", "include_photos": True})).json()
    assert "V1" in {r["id"] for r in listed["records"]}

    clip = await client.post(url, json={"action": "photo", "id": "V1", "size": "video"})
    assert clip.status == 200, await clip.text()
    assert clip.content_type == "video/mp4"
    poster = await client.post(url, json={"action": "photo", "id": "V1", "size": "thumb"})
    assert poster.content_type == "image/jpeg"


async def test_schema_4_video_columns_upgrade(hass: HomeAssistant, db_path: Path) -> None:
    """A schema-4 database (photos without the video columns) opens unchanged and upgrades to 5,
    after a copy of the file as it was; the old photo still reads and the new video columns are
    added empty, so an older photo surfaces no video fields to clients."""
    import sqlite3

    from custom_components.babylog.db import SCHEMA_VERSION
    from custom_components.babylog.photos import photo_out
    from custom_components.babylog.store import BabyLogStore

    await hass.config.async_set_time_zone("Europe/Ljubljana")
    store = BabyLogStore(hass, db_path)
    await store.async_open()
    await store.async_upsert([record("A")], [{"id": BABY, "name": "Ana"}])
    await store.async_add_photo(BABY, jpeg("2026:11:03 10:00:00"), "image/jpeg", record_id="P")
    await store.async_close()

    # Make it look as schema 4 wrote it: no video columns, version 4.
    conn = sqlite3.connect(db_path)
    for column in ("video", "video_content_type", "duration"):
        conn.execute(f"ALTER TABLE photos DROP COLUMN {column}")
    conn.execute("PRAGMA user_version = 4")
    conn.commit()
    conn.close()

    reopened = BabyLogStore(hass, db_path)
    await reopened.async_open()
    try:
        listed = await reopened.async_list(include_photos=True)
        assert "P" in {r["id"] for r in listed["records"]}
        got = reopened.photo("P")
        assert got is not None
        assert got[1]["video"] is None
        assert got[1]["duration"] is None
        assert "video" not in (photo_out(got[1]) or {})  # older data: no video fields surfaced
    finally:
        await reopened.async_close()
    conn = sqlite3.connect(db_path)
    try:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION  # upgraded to 5
    finally:
        conn.close()
    (copy,) = db_path.parent.glob("babylog.schema4.*.db")  # the pre-upgrade copy is kept
    assert copy.is_file()


async def test_video_over_size_limit_rejected(
    hass: HomeAssistant, baby, hass_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Videos get their own ceiling (200 MB), distinct from photos.MAX_BYTES (10 MB), with a
    # video-specific message. Shrink the limit so the test needs only a small over-limit body.
    assert videos.MAX_BYTES == 200 * 1024 * 1024
    monkeypatch.setattr(videos, "MAX_BYTES", 1024 * 1024)
    client = await hass_client()
    resp = await client.post(  # the raw-body path (what the panel and the webhook use)
        f"/api/babylog/photo?baby_id={BABY}",
        data=b"\x00" * (videos.MAX_BYTES + 1),
        headers={"Content-Type": "video/mp4"},
    )
    assert resp.status == 400, await resp.text()
    assert "larger than 1 MB" in (await resp.json())["message"]


async def test_multipart_upload_over_size_limit_messages(
    hass: HomeAssistant, baby, hass_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The multipart view caps each part by kind: a video at videos.MAX_BYTES, anything else at
    # photos.MAX_BYTES, each with a 413 naming the limit it hit (no longer "the photo is too
    # large" for a video).
    monkeypatch.setattr(videos, "MAX_BYTES", 2 * 1024 * 1024)
    monkeypatch.setattr(photos, "MAX_BYTES", 1024 * 1024)
    client = await hass_client()

    video_form = FormData()
    video_form.add_field(
        "file", b"\x00" * (videos.MAX_BYTES + 1), content_type="video/mp4", filename="clip.mp4"
    )
    resp = await client.post(f"/api/babylog/photo?baby_id={BABY}", data=video_form)
    assert resp.status == 413, await resp.text()
    assert "larger than 2 MB" in await resp.text()  # the video limit, not the photo one

    photo_form = FormData()
    photo_form.add_field(
        "file", b"\x89PNG" + b"\x00" * photos.MAX_BYTES, content_type="image/png", filename="x.png"
    )
    resp = await client.post(f"/api/babylog/photo?baby_id={BABY}", data=photo_form)
    assert resp.status == 413, await resp.text()
    assert "larger than 1 MB" in await resp.text()
