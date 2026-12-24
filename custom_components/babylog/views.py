"""HTTP views (the kit's `http` feature: `_kit/http.py`), for what WebSocket cannot carry.

/api/babylog/backup
  GET  ?baby_id=…[&include_deleted=1][&all_versions=1] -> app backup file as a download
       (all_versions: deleted entries too, and every entry's older versions)
  POST ?baby_id=…&mode=merge|replace, body = app backup file (admin only)
/api/babylog/photo            POST a photo or video (BabyLogPhotoUploadView)
/api/babylog/photo/<id>       GET a photo or video poster/clip [?size=thumb|full|video]
                              (BabyLogPhotoView)
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from aiohttp import hdrs, web
from homeassistant.components.http import KEY_HASS
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util import dt as dt_util
import probatio

from . import photos, pictures, videos
from ._kit.http import HttpError, View, cached, file_response, handler
from ._kit.variants import ImageError
from ._kit.video import VideoError, ffmpeg_binary
from .const import DOMAIN
from .services import async_export, async_import, get_store, resolve_baby

# A photo behind an id never changes, and a rendered variant is a pure function of it.
_IMMUTABLE = "private, max-age=31536000, immutable"

# The views read the few query parameters they document and ignore the rest (ALLOW_EXTRA), as
# before; @handler strips a signed URL's signature. Where a parameter is a small fixed set, the
# schema checks it (a bad value is a 400) and defaults it, so the handler need not.
ANY_QUERY = probatio.Schema({}, extra=probatio.ALLOW_EXTRA)
_BACKUP_POST = probatio.Schema(
    {
        probatio.Optional("mode", default="merge"): probatio.In(["merge", "replace"]),
        probatio.Optional("baby_id"): str,
    },
    extra=probatio.ALLOW_EXTRA,
)
_PHOTO_GET = probatio.Schema(
    {probatio.Optional("size"): probatio.In(["thumb", "full", "video"])}, extra=probatio.ALLOW_EXTRA
)


class BabyLogBackupView(View):
    url = "/api/babylog/backup"
    name = "api:babylog:backup"

    @handler(ANY_QUERY)
    async def get(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
        hass = request.app[KEY_HASS]
        backup = await async_export(
            hass,
            get_store(hass),
            data.get("baby_id"),
            data.get("include_deleted") in ("1", "true"),
            data.get("all_versions") in ("1", "true"),
        )
        filename = f"junior-backup-{dt_util.now().strftime('%Y-%m-%d')}.json"
        return web.Response(
            text=json.dumps(backup, indent=2, sort_keys=True),
            content_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    @handler(_BACKUP_POST, admin=True)
    async def post(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
        hass = request.app[KEY_HASS]
        try:
            body = await request.json()
        except ValueError:
            raise HttpError(400, "Body must be JSON") from None
        result = await async_import(get_store(hass), body, data.get("baby_id"), data["mode"])
        return self.json(result)


class BabyLogPhotoUploadView(View):
    """POST /api/babylog/photo: a new photo entry.

    Either multipart form data (`file`, and optional `baby_id`, `at`, `caption`,
    `id`, `default_at`) or the raw image as the body with those as query
    parameters. Times without a zone are Home Assistant's local time; without
    `at` the photo's EXIF time, else `default_at`, else now. Returns the entry (as
    babylog/entries does)."""

    url = "/api/babylog/photo"
    name = "api:babylog:photo:upload"

    @handler(ANY_QUERY)
    async def post(self, request: web.Request, data: dict[str, Any]) -> web.StreamResponse:
        hass = request.app[KEY_HASS]
        fields: dict[str, Any] = dict(data)
        body, content_type = b"", request.content_type
        if request.content_type.startswith("multipart/"):
            reader = await request.multipart()
            while (part := await reader.next()) is not None:
                if part.name == "file":
                    content_type = part.headers.get("Content-Type", "")
                    body = await part.read(decode=False)
                    is_video = videos.looks_like_video(body, content_type)
                    limit = videos.MAX_BYTES if is_video else photos.MAX_BYTES
                    if len(body) > limit:
                        mb = limit // (1024 * 1024)
                        raise HttpError(413, f"The file is larger than {mb} MB.")
                elif part.name:
                    fields[part.name] = await part.text()
        else:
            body = await request.read()
        return await upload(hass, body, content_type, fields, self.json, self.json_message)


async def upload(
    hass: HomeAssistant, data: bytes, content_type: str, fields: dict[str, Any], ok: Any, fail: Any
) -> web.Response:
    """Shared by the HTTP view and the pairing webhook. Returns a response through `ok`/`fail`
    (the view's self.json/self.json_message, or the webhook's json_response/error)."""
    try:
        store = get_store(hass)
        baby_id = resolve_baby(store, fields.get("baby_id"))
        times = {}
        for key in ("at", "default_at"):
            if fields.get(key):
                parsed = dt_util.parse_datetime(str(fields[key]))
                if parsed is None:
                    return fail(f"{key}: not a date and time", 400)
                times[key] = (
                    parsed
                    if parsed.tzinfo
                    else parsed.replace(tzinfo=dt_util.get_default_time_zone())
                )
        modified = (
            dt_util.parse_datetime(str(fields["modified_at"]))
            if fields.get("modified_at")
            else None
        )
        record, photo = await store.async_add_photo(
            baby_id,
            data,
            content_type,
            times.get("at"),
            fields.get("caption"),
            fields.get("id") or None,
            modified,
            times.get("default_at"),
        )
    except ServiceValidationError as err:
        return fail(str(err), 400)
    except (photos.PhotoError, videos.VideoError) as err:
        return fail(str(err), 400)
    tz = dt_util.get_default_time_zone()
    return ok(
        {
            "id": record.id,
            "baby_id": record.baby_id,
            "kind": record.kind,
            "at": record.started_at.isoformat(),
            "date": record.started_at.astimezone(tz).date().isoformat(),
            "text": record.comment or "",
            "modified_at": record.modified_at.isoformat(),
            "photo": photos.photo_out(photo),
        }
    )


class BabyLogPhotoView(View):
    """GET /api/babylog/photo/<id>[?size=thumb]: the image (or its JPEG
    thumbnail). The panel uses a signed path (auth/sign_path) for <img>."""

    url = "/api/babylog/photo/{record_id}"
    name = "api:babylog:photo"

    @handler(_PHOTO_GET)
    async def get(
        self, request: web.Request, data: dict[str, Any], record_id: str
    ) -> web.StreamResponse:
        return await download(request, record_id, data.get("size"))


async def download(request: web.Request, record_id: str, size: str | None) -> web.StreamResponse:
    """The entry's media. A video entry (a Live Photo / clip) serves `?size=thumb` -> its poster,
    `?size=full` -> a companion still if there is one else the poster, `?size=video` -> the cached
    H.264/MP4 transcode with Range (`file_response`). A plain photo serves the stored file for an
    already-displayable format, else a rendered variant (a thumbnail, or a JPEG of a HEIC browsers
    cannot show), with the kit's `cached` headers. Shared with the pairing webhook, so it returns
    its error responses (it is not always behind @handler)."""
    hass = request.app[KEY_HASS]
    try:
        store = get_store(hass)
    except ServiceValidationError as err:
        return web.json_response({"message": str(err)}, status=503)
    found = await hass.async_add_executor_job(store.photo, record_id)
    if found is None:
        return web.json_response({"message": "No such photo"}, status=404)
    _, photo, base = found
    cache_dir = Path(hass.config.path(".cache", DOMAIN, "pictures"))
    source = videos.video_source(photo, base)
    if source is not None:
        return await _download_video(request, hass, record_id, photo, base, cache_dir, size)
    if size == "video":
        return web.json_response({"message": "This entry is not a video"}, status=404)
    return await _download_image(
        request, hass, record_id, base / photo["file"], photo["content_type"], size, cache_dir
    )


async def _download_image(
    request: web.Request,
    hass: HomeAssistant,
    record_id: str,
    path: Path,
    content_type: str,
    size: str | None,
    cache_dir: Path,
) -> web.StreamResponse:
    """A stored image, or a rendered variant of it (pictures.py)."""
    if not await hass.async_add_executor_job(path.is_file):
        return web.json_response({"message": "The photo's file is missing"}, status=404)
    try:
        body = await hass.async_add_executor_job(
            pictures.variant, cache_dir, path, content_type, size
        )
    except ImageError:
        return web.json_response({"message": "The photo could not be rendered"}, status=415)
    if body is None:  # an already-displayable full image: serve the stored file as it is
        return file_response(
            path,
            download=False,
            headers={hdrs.CONTENT_TYPE: content_type, hdrs.CACHE_CONTROL: _IMMUTABLE},
        )
    headers = cached(request, f"{record_id}:{size or 'full'}", max_age=31536000)
    return web.Response(body=body, content_type="image/jpeg", headers=headers)


async def _download_video(
    request: web.Request,
    hass: HomeAssistant,
    record_id: str,
    photo: dict[str, Any],
    base: Path,
    cache_dir: Path,
    size: str | None,
) -> web.StreamResponse:
    """A video entry: the H.264/MP4 transcode (`?size=video`, with Range) or a poster JPEG."""
    source = videos.video_source(photo, base)
    assert source is not None  # only called when the entry has a video
    video_path, _content_type = source
    if not await hass.async_add_executor_job(video_path.is_file):
        return web.json_response({"message": "The video's file is missing"}, status=404)
    ffmpeg = ffmpeg_binary(hass)
    if size == "video":
        try:
            target, body = await hass.async_add_executor_job(
                videos.transcode, cache_dir, video_path, ffmpeg
            )
        except ImageError, VideoError:
            return web.json_response({"message": "The video could not be transcoded"}, status=415)
        if target and await hass.async_add_executor_job(target.is_file):
            return file_response(
                target,
                download=False,
                headers={hdrs.CONTENT_TYPE: "video/mp4", hdrs.CACHE_CONTROL: _IMMUTABLE},
            )
        return web.Response(
            body=body, content_type="video/mp4", headers={hdrs.CACHE_CONTROL: _IMMUTABLE}
        )
    still = videos.still_source(photo, base)
    if size != "thumb" and still is not None:  # the full view keeps a companion still
        return await _download_image(
            request, hass, record_id, still, photo["content_type"], size, cache_dir
        )
    try:
        body = await hass.async_add_executor_job(videos.poster, cache_dir, video_path, ffmpeg, size)
    except ImageError, VideoError:
        return web.json_response({"message": "The poster could not be rendered"}, status=415)
    headers = cached(request, f"{record_id}:{size or 'full'}", max_age=31536000)
    return web.Response(body=body, content_type="image/jpeg", headers=headers)
