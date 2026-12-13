"""Video / Live Photo entries: a video file next to the database, derived views on demand.

A video entry is a photo record (`kind=photo`, gated behind `include_photos` like any photo)
whose stored file is a video — a Live Photo clip or a plain clip. It is kept exactly as the user
sent it under /config/babylog/ (store.py), next to a day's other photos; nothing derived is
written there. The poster/thumbnail (a baseline JPEG) and the browser H.264/MP4 transcode are
produced on demand through the kit's video feature (`_kit.video`, ffmpeg) and kept in the same
disposable variant cache the image thumbnails use (pictures.py, under `.cache/babylog/`): cleared
freely, left out of Home Assistant backups, never deleted from the original.

The metadata read (`inspect`) is standard-library only (the kit reads the box tree, no ffmpeg);
the poster and transcode run ffmpeg and are blocking — call everything here in the executor. This
module does not import Home Assistant (the ffmpeg binary path is passed in, as the renderer in
pictures.py takes none): `_kit.video.ffmpeg_binary(hass)` is read by the caller in the event loop.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
import tempfile
from typing import Any

from ._kit import video as kv
from .pictures import shared_cache

# video content type -> the extension the stored file gets.
TYPES = {"video/quicktime": "mov", "video/mp4": "mp4"}
# The largest video we store. Videos are far bigger than photos (photos.MAX_BYTES is 10 MB); a
# Live Photo clip or a short baby-log video fits well under this, and the kit's own ceiling is
# 2 GiB, so this is the limit a client actually meets.
MAX_BYTES = 200 * 1024 * 1024
# The long edge of a derived poster: a list thumbnail, and the still-or-poster full view.
POSTER_THUMB = 480
POSTER_FULL = 1920
# ?size=video serves this transcode tier (small, low-bitrate: Live Photos are short and autoplay).
VIDEO_TIER = "preview"
# ISO base-media files (videos AND HEIC/HEIF/AVIF stills) begin with an `ftyp` box; its major
# brand (bytes 8..12) tells them apart. These are still-image brands, never a video.
_IMAGE_FTYP_BRANDS = frozenset(
    {
        b"heic",
        b"heix",
        b"heim",
        b"heis",
        b"hevc",
        b"hevx",
        b"mif1",
        b"msf1",
        b"heif",
        b"avif",
        b"avis",
    }
)


class VideoError(ValueError):
    """Not a video this integration can store (mirrors photos.PhotoError: a 400 to the client)."""


@dataclass
class Inspected:
    content_type: str  # video/quicktime or video/mp4
    ext: str  # mov or mp4
    width: int | None
    height: int | None
    taken: datetime | None  # the container's creation time (aware UTC), to date the entry
    duration: float | None  # seconds


def is_video(content_type: str | None) -> bool:
    """Whether a content type names a video (what a video-entry photo row stores)."""
    return (content_type or "").split(";")[0].strip().lower().startswith("video/")


def looks_like_video(data: bytes, content_type: str | None) -> bool:
    """A cheap check, before committing to the video path, that an upload is a video. A declared
    type is trusted (video/* yes, image/* no — HEIC/HEIF/AVIF are ISO base-media too). Only when
    the type is unknown or missing does the magic decide: an `ftyp` box whose major brand is not a
    still-image brand. A real parse happens in `inspect`."""
    ct = (content_type or "").split(";")[0].strip().lower()
    if ct.startswith("video/"):
        return True
    if ct.startswith("image/"):
        return False
    return len(data) >= 12 and data[4:8] == b"ftyp" and data[8:12].lower() not in _IMAGE_FTYP_BRANDS


def inspect(data: bytes, content_type: str | None) -> Inspected:
    """Read an uploaded video's metadata through the kit (`_kit.video.inspect`, from the box tree,
    no decode). The kit needs a path, so the bytes go to a temporary file. Raises VideoError for a
    file that is not a readable video. Blocking: call in the executor."""
    if not data:
        raise VideoError("The file is empty.")
    if len(data) > MAX_BYTES:
        raise VideoError(f"The video is larger than {MAX_BYTES // (1024 * 1024)} MB.")
    with tempfile.NamedTemporaryFile(suffix=".mov") as tmp:
        tmp.write(data)
        tmp.flush()
        try:
            info = kv.inspect(Path(tmp.name))
        except kv.VideoError as err:
            raise VideoError("That is not a video we can store (MOV or MP4).") from err
    content = info.content_type
    return Inspected(
        content_type=content,
        ext=TYPES.get(content, "mov"),
        width=info.width or None,
        height=info.height or None,
        taken=info.created,
        duration=info.duration or None,
    )


def _fit(path: Path, edge: int) -> tuple[int, int]:
    """A width x height that fits the video's own aspect ratio inside `edge` (never upscaled), so
    the poster (the kit fills exactly width x height, cover) crops nothing. A video whose size the
    kit cannot read falls back to a square."""
    try:
        info = kv.inspect(path)
        width, height = info.width, info.height
    except kv.VideoError:
        width = height = 0
    if width <= 0 or height <= 0:
        return edge, edge
    scale = min(edge / max(width, height), 1.0)
    return max(1, round(width * scale)), max(1, round(height * scale))


def poster(cache_dir: Path, path: Path, ffmpeg: str, size: str | None) -> bytes:
    """A baseline-JPEG poster from the video, at `size="thumb"` (POSTER_THUMB long edge) or the
    full view (POSTER_FULL), aspect kept. The kit defaults the frame to the Live Photo hero-frame
    time, else the clip midpoint. Cached in the shared variant cache. Blocking: call in the
    executor. Raises _kit.video.VideoError / _kit.variants.ImageError."""
    cache = shared_cache(cache_dir)
    edge = POSTER_THUMB if size == "thumb" else POSTER_FULL
    width, height = _fit(path, edge)
    return kv.poster(cache, path, ffmpeg, width, height).data


def transcode(
    cache_dir: Path, path: Path, ffmpeg: str, tier: str = VIDEO_TIER
) -> tuple[Path, bytes]:
    """A browser H.264/MP4 of the video at the shared `tier` preset, stored in the shared cache;
    returns the cached file's path (for `file_response` with Range) and its bytes (a fallback when
    the cache is off or the entry was just evicted). Blocking: call in the executor. Raises the
    kit's errors."""
    cache = shared_cache(cache_dir)
    variant = kv.transcode_tier(cache, path, ffmpeg, tier)
    return cache.directory / f"{variant.key}.jpg", variant.data


def video_source(photo: dict[str, Any], base: Path) -> tuple[Path, str] | None:
    """The video file of a photo row and its content type, or None when the row has no video. A
    video entry stores the video's relative path in `video`; `video_content_type` is its type."""
    rel = photo.get("video")
    if not rel:
        return None
    return base / str(rel), str(photo.get("video_content_type") or "video/mp4")


def still_source(photo: dict[str, Any], base: Path) -> Path | None:
    """The full-resolution still of a photo row, or None when the stored file is itself the video
    (a video-only entry). When the app sends a companion still with a video, it is this file."""
    if is_video(photo["content_type"]):
        return None
    return base / str(photo["file"])


__all__ = [
    "Inspected",
    "VideoError",
    "inspect",
    "is_video",
    "looks_like_video",
    "poster",
    "still_source",
    "transcode",
    "video_source",
]
