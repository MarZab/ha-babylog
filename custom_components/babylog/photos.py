"""Photo entries: an image file next to the database.

A photo is a record of kind `photo` (its caption is the record's comment) plus
a row in the `photos` table naming its file: `<YYYY>/<MM>/<DD>/<id>.<ext>`
under the database's folder (/config/.storage/babylog/), by the photo's local date.
Home Assistant backups include the folder; files are written under the store's
write lock, so a backup never catches one half-written. Files are never deleted
(a deleted photo entry keeps its file). Thumbnails and a HEIC's full view are
rendered on demand (pictures.py), not stored.

Image handling is plain synchronous code (Pillow, with pillow-heif for HEIC);
call it in the executor.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import io
from typing import Any

import pillow_heif

pillow_heif.register_heif_opener()

# Fits Home Assistant's 16 MB request limit also as base64 (the pairing webhook).
MAX_BYTES = 10 * 1024 * 1024
TYPES = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/heic": "heic",
    "image/heif": "heif",
}
# Pillow format -> content type, to check what was really sent (HEIF is pillow-heif's, HEIC/HEIF).
# MPO is a multi-picture JPEG (iPhones save some photos as one): its primary frame is a complete
# JPEG, which Pillow and every browser render, so we treat it as a JPEG and store it as sent.
FORMATS = {
    "JPEG": "image/jpeg",
    "MPO": "image/jpeg",
    "PNG": "image/png",
    "WEBP": "image/webp",
    "GIF": "image/gif",
    "HEIF": "image/heic",
}
EXIF_IFD = 0x8769
DATETIME_ORIGINAL = 36867
DATETIME = 306


class PhotoError(ValueError):
    """Not an image this integration stores."""


@dataclass
class Inspected:
    content_type: str
    ext: str
    width: int | None
    height: int | None
    taken: datetime | None  # EXIF time (naive: the camera's local time)


def inspect(data: bytes, content_type: str | None) -> Inspected:
    """Check an upload and read what Pillow can: format, size and EXIF time.
    HEIC opens through pillow-heif like any other format; the thumbnail and the
    full view are rendered on demand later (pictures.py)."""
    if not data:
        raise PhotoError("The file is empty.")
    if len(data) > MAX_BYTES:
        raise PhotoError(f"The photo is larger than {MAX_BYTES // (1024 * 1024)} MB.")
    sent = (content_type or "").split(";")[0].strip().lower()
    try:
        from PIL import Image, ImageOps

        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception:
        raise PhotoError("That is not an image (JPEG, PNG, WebP, GIF or HEIC).") from None
    actual = FORMATS.get(image.format or "")
    if actual is None:
        raise PhotoError(f"Unsupported image format: {image.format}.")
    if actual == "image/heic" and sent == "image/heif":
        actual = "image/heif"  # keep the HEIF container's name the sender used
    exif = image.getexif()
    raw = exif.get_ifd(EXIF_IFD).get(DATETIME_ORIGINAL) or exif.get(DATETIME)
    taken = None
    if isinstance(raw, str):
        try:
            taken = datetime.strptime(raw.strip()[:19], "%Y:%m:%d %H:%M:%S")
        except ValueError:
            taken = None
    width, height = ImageOps.exif_transpose(image).size
    return Inspected(actual, TYPES[actual], width, height, taken)


def photo_out(photo: dict[str, Any] | None) -> dict[str, Any] | None:
    """What clients see of a photo row. A thumbnail is always available (rendered on demand). A
    video entry (a Live Photo / clip) adds `video: True` and its `duration`, so the panel shows a
    LIVE badge and plays it (?size=video); older rows have no video fields, so `video` is absent."""
    if photo is None:
        return None
    out = {
        "content_type": photo["content_type"],
        "size": photo["size"],
        "width": photo["width"],
        "height": photo["height"],
        "thumb": True,
    }
    if photo.get("video"):
        out["video"] = True
        if photo.get("duration") is not None:
            out["duration"] = photo["duration"]
    return out
