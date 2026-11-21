"""Photo entries: an image file next to the database.

A photo is a record of kind `photo` (its caption is the record's comment) plus
a row in the `photos` table naming its file: `<YYYY>/<MM>/<DD>/<id>.<ext>`
under the database's folder (/config/babylog/), by the photo's local date,
and a JPEG thumbnail `<id>.thumb.jpg` next to it. Home Assistant backups
include the folder; files are written under the store's write lock, so a
backup never catches one half-written. Files are never deleted (a deleted
photo entry keeps its file).

Image handling is plain synchronous code (Pillow, which Home Assistant ships);
call it in the executor.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import io
from typing import Any

# Fits Home Assistant's 16 MB request limit also as base64 (the pairing webhook).
MAX_BYTES = 10 * 1024 * 1024
THUMB_PX = 480
TYPES = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/heic": "heic",
    "image/heif": "heif",
}
# Pillow format -> content type, to check what was really sent.
FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp", "GIF": "image/gif"}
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
    thumb: bytes | None


def inspect(data: bytes, content_type: str | None) -> Inspected:
    """Check an upload and read what Pillow can: size, EXIF time, a thumbnail.
    HEIC (which Pillow can't open) is stored as sent, without a thumbnail."""
    if not data:
        raise PhotoError("The file is empty.")
    if len(data) > MAX_BYTES:
        raise PhotoError(f"The photo is larger than {MAX_BYTES // (1024 * 1024)} MB.")
    content_type = (content_type or "").split(";")[0].strip().lower()
    try:
        from PIL import Image, ImageOps  # noqa: PLC0415 - only needed here

        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception:  # noqa: BLE001 - anything Pillow can't read
        if content_type in ("image/heic", "image/heif"):
            return Inspected(content_type, TYPES[content_type], None, None, None, None)
        raise PhotoError("That is not an image (JPEG, PNG, WebP, GIF or HEIC).") from None
    actual = FORMATS.get(image.format or "")
    if actual is None:
        raise PhotoError(f"Unsupported image format: {image.format}.")
    exif = image.getexif()
    raw = exif.get_ifd(EXIF_IFD).get(DATETIME_ORIGINAL) or exif.get(DATETIME)
    taken = None
    if isinstance(raw, str):
        try:
            taken = datetime.strptime(raw.strip()[:19], "%Y:%m:%d %H:%M:%S")
        except ValueError:
            taken = None
    upright = ImageOps.exif_transpose(image)
    width, height = upright.size
    thumb = upright.convert("RGB")
    thumb.thumbnail((THUMB_PX, THUMB_PX))
    out = io.BytesIO()
    thumb.save(out, "JPEG", quality=82, optimize=True)
    return Inspected(actual, TYPES[actual], width, height, taken, out.getvalue())


def photo_out(photo: dict[str, Any] | None) -> dict[str, Any] | None:
    """What clients see of a photo row."""
    if photo is None:
        return None
    return {
        "content_type": photo["content_type"],
        "size": photo["size"],
        "width": photo["width"],
        "height": photo["height"],
        "thumb": bool(photo["thumb"]),
    }
