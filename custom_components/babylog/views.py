"""HTTP views (Bearer token auth, or a signed path).

/api/babylog/backup
  GET  ?baby_id=…[&include_deleted=1][&all_versions=1] -> app backup file as a download
       (all_versions: deleted entries too, and every entry's older versions)
  POST ?baby_id=…&mode=merge|replace, body = app backup file
/api/babylog/photo            POST a photo (BabyLogPhotoUploadView)
/api/babylog/photo/<id>       GET a photo [?size=thumb] (BabyLogPhotoView)
"""

from __future__ import annotations

from http import HTTPStatus
import json
from typing import Any

from aiohttp import web
from homeassistant.components.http import KEY_HASS, HomeAssistantView
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util import dt as dt_util

from . import photos
from .services import async_export, async_import, get_store, resolve_baby


class BabyLogBackupView(HomeAssistantView):
    url = "/api/babylog/backup"
    name = "api:babylog:backup"
    requires_auth = True

    async def get(self, request: web.Request) -> web.Response:
        hass = request.app[KEY_HASS]
        try:
            backup = await async_export(
                hass,
                get_store(hass),
                request.query.get("baby_id"),
                request.query.get("include_deleted") in ("1", "true"),
                request.query.get("all_versions") in ("1", "true"),
            )
        except ServiceValidationError as err:
            return self.json_message(str(err), HTTPStatus.BAD_REQUEST)
        filename = f"junior-backup-{dt_util.now().strftime('%Y-%m-%d')}.json"
        return web.Response(
            text=json.dumps(backup, indent=2, sort_keys=True),
            content_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    async def post(self, request: web.Request) -> web.Response:
        hass = request.app[KEY_HASS]
        if not request["hass_user"].is_admin:
            return self.json_message("Admin required", HTTPStatus.FORBIDDEN)
        mode = request.query.get("mode", "merge")
        if mode not in ("merge", "replace"):
            return self.json_message("mode must be merge or replace", HTTPStatus.BAD_REQUEST)
        try:
            data = await request.json()
        except ValueError:
            return self.json_message("Body must be JSON", HTTPStatus.BAD_REQUEST)
        try:
            result = await async_import(get_store(hass), data, request.query.get("baby_id"), mode)
        except ServiceValidationError as err:
            return self.json_message(str(err), HTTPStatus.BAD_REQUEST)
        return self.json(result)


class BabyLogPhotoUploadView(HomeAssistantView):
    """POST /api/babylog/photo: a new photo entry.

    Either multipart form data (`file`, and optional `baby_id`, `at`, `caption`,
    `id`, `default_at`) or the raw image as the body with those as query
    parameters. Times without a zone are Home Assistant's local time; without
    `at` the photo's EXIF time, else `default_at`, else now. Returns the entry (as
    babylog/entries does)."""

    url = "/api/babylog/photo"
    name = "api:babylog:photo:upload"
    requires_auth = True

    async def post(self, request: web.Request) -> web.Response:
        hass = request.app[KEY_HASS]
        fields: dict[str, str] = dict(request.query)
        data, content_type = b"", request.content_type
        if request.content_type.startswith("multipart/"):
            reader = await request.multipart()
            while (part := await reader.next()) is not None:
                if part.name == "file":
                    content_type = part.headers.get("Content-Type", "")
                    data = await part.read(decode=False)
                    if len(data) > photos.MAX_BYTES:
                        return self.json_message(
                            "The photo is too large.", HTTPStatus.REQUEST_ENTITY_TOO_LARGE
                        )
                elif part.name:
                    fields[part.name] = await part.text()
        else:
            data = await request.read()
        return await upload(hass, data, content_type, fields, self.json, self.json_message)


async def upload(
    hass: HomeAssistant, data: bytes, content_type: str, fields: dict[str, Any], ok: Any, fail: Any
) -> web.Response:
    """Shared by the HTTP view and the pairing webhook."""
    try:
        store = get_store(hass)
        baby_id = resolve_baby(store, fields.get("baby_id"))
        times = {}
        for key in ("at", "default_at"):
            if fields.get(key):
                parsed = dt_util.parse_datetime(str(fields[key]))
                if parsed is None:
                    return fail(f"{key}: not a date and time", HTTPStatus.BAD_REQUEST)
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
        return fail(str(err), HTTPStatus.BAD_REQUEST)
    except photos.PhotoError as err:
        return fail(str(err), HTTPStatus.BAD_REQUEST)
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


class BabyLogPhotoView(HomeAssistantView):
    """GET /api/babylog/photo/<id>[?size=thumb]: the image (or its JPEG
    thumbnail). The panel uses a signed path (auth/sign_path) for <img>."""

    url = "/api/babylog/photo/{record_id}"
    name = "api:babylog:photo"
    requires_auth = True

    async def get(self, request: web.Request, record_id: str) -> web.StreamResponse:
        return await download(request.app[KEY_HASS], record_id, request.query.get("size"))


async def download(hass: HomeAssistant, record_id: str, size: str | None) -> web.StreamResponse:
    try:
        store = get_store(hass)
    except ServiceValidationError as err:
        return web.json_response({"message": str(err)}, status=HTTPStatus.SERVICE_UNAVAILABLE)
    found = await hass.async_add_executor_job(store.photo, record_id)
    if found is None:
        return web.json_response({"message": "No such photo"}, status=HTTPStatus.NOT_FOUND)
    _, photo, base = found
    thumb = size == "thumb" and photo["thumb"]
    path = base / (photo["thumb"] if thumb else photo["file"])
    if not await hass.async_add_executor_job(path.is_file):
        return web.json_response(
            {"message": "The photo's file is missing"}, status=HTTPStatus.NOT_FOUND
        )
    return web.FileResponse(
        path,
        headers={
            "Content-Type": "image/jpeg" if thumb else photo["content_type"],
            # The file behind an id never changes.
            "Cache-Control": "private, max-age=31536000, immutable",
        },
    )
