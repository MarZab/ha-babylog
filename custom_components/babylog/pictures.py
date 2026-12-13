"""On-demand rendered photo variants, through the kit's picture pipeline.

Photos are stored as the user sent them (photos.py); nothing derived is written next to the
original. Thumbnails, and the full view of a HEIC (which browsers cannot show), are rendered on
demand with ``_kit.imaging`` and kept in a disposable cache under ``.cache/babylog/`` — cleared
freely, and left out of Home Assistant backups. An already-displayable full image (JPEG, PNG,
WebP, GIF) is served as stored, not rendered.

This integration ships ``pillow-heif`` and registers its opener here, so Pillow, and so the
renderer, open HEIC. This module does not import Home Assistant.
"""

from __future__ import annotations

from pathlib import Path
import threading

import pillow_heif

from ._kit.imaging import render_variant
from ._kit.variants import VariantCache

pillow_heif.register_heif_opener()

CACHE_BUDGET = 256 * 1024 * 1024  # rendered variants age out least-recently-used within this
THUMB_PX = 480
FULL_PX = 2048  # a HEIC full view is rendered down to this long edge
# Browsers show these as stored; only a HEIC needs rendering for its full view.
DISPLAYABLE = frozenset({"image/jpeg", "image/png", "image/webp", "image/gif"})

_caches: dict[str, VariantCache] = {}
_lock = threading.Lock()


def _cache(directory: Path) -> VariantCache:
    """One shared cache per directory, so its lock and eviction order are shared."""
    key = str(directory)
    with _lock:
        cache = _caches.get(key)
        if cache is None:
            cache = VariantCache(directory, CACHE_BUDGET)
            _caches[key] = cache
        return cache


def shared_cache(directory: Path) -> VariantCache:
    """The one VariantCache for this directory. Image variants (here) and video posters /
    transcodes (videos.py) share it, so one LRU budget covers both, as the kit's cache intends."""
    return _cache(directory)


def variant(cache_dir: Path, path: Path, content_type: str, size: str | None) -> bytes | None:
    """The bytes of a rendered JPEG variant, or None to serve the stored file unchanged.

    size="thumb" gives a 480 px thumbnail; otherwise the full view: None for an already-displayable
    format (serve the original) and a JPEG rendered down to 2048 px for a HEIC. Blocking: run it in
    the executor. Raises _kit.variants.ImageError when the stored file cannot be rendered.
    """
    cache = _cache(cache_dir)
    if size == "thumb":
        return render_variant(cache, path, THUMB_PX, THUMB_PX, "contain").data
    if content_type in DISPLAYABLE:
        return None
    return render_variant(cache, path, FULL_PX, FULL_PX, "contain").data
