"""Prepare pictures at a requested size, and keep the prepared ones in an on-disk cache.

``render()`` applies the picture's crop when asked (``use_crop``, read from its metadata — off by
default, since a stored crop is an editor convention, not something every consumer wants), then its
EXIF orientation, then cover or contain to the requested size, and encodes a baseline JPEG;
``prepare()`` returns the fitted RGB image for a caller that encodes it itself (a display palette,
another format, or a progressive JPEG).
``render_variant()`` is the common case in one call: it renders through the shared ``VariantCache``
(``_kit/variants.py``, brought by imaging or video), computing the key and folding this module's
``VERSION`` so an imaging-render change ages out only imaging's variants. Bump ``VERSION`` when
``render()`` output changes.

This module does not import Home Assistant, and it does not import ``pillow_heif``. An integration
that wants HEIC adds ``pillow-heif`` to its manifest and calls
``pillow_heif.register_heif_opener()`` once at setup; after that Pillow, and so ``render()``, opens
HEIC too. Without it a HEIC file is an ``ImageError("picture_unreadable")`` like any other format
Pillow cannot read.

Only the read side of a picture's metadata is here (orientation and crop, to render faithfully).
Writing metadata (lossless rotate and crop) is an editor an integration builds on top of this, with
``jpeg_segments()``, ``is_exif()``, ``is_xmp()``, ``STANDALONE_MARKERS`` and ``crs_prefix()``.

Failures are ``ImageError(key, **placeholders)`` — a translation key, not a message, for the
integration to map and translate: ``picture_unreadable`` (name, error), ``picture_too_large``
(name, megapixels, limit), ``picture_invalid_fit`` (fit, allowed), ``picture_invalid_size``
(width, height). Two edges worth knowing: a JPEG is decoded reduced before the ``MAX_PIXELS``
check, so an oversized JPEG that scales down renders rather than being refused (only the pixels
actually decoded are bounded); ``contain`` scales a source up to the box, it does not only shrink;
and a crop's straightening angle (XMP ``crs:CropAngle``) is not applied.
"""

from __future__ import annotations

import io
import math
from pathlib import Path
import re
import struct
from typing import Final, Literal

from PIL import Image, ImageOps

from .variants import ImageError, Variant, VariantCache, picture_unreadable

ORIENTATION_TAG: Final = 0x0112
EXIF_HEADER: Final = b"Exif\x00\x00"
XMP_HEADER: Final = b"http://ns.adobe.com/xap/1.0/\x00"
# MPO is JPEG with further images appended (iPhone gain maps, depth maps): read as JPEG
JPEG_FORMATS: Final = ("JPEG", "MPO")
CRS_NS: Final = "http://ns.adobe.com/camera-raw-settings/1.0/"
CROP_FIELDS: Final = ("CropLeft", "CropTop", "CropRight", "CropBottom")
JPEG_QUALITY: Final = 85
# Decoding is refused above this many pixels (after JPEG's reduced decoding): a small file can
# claim a huge picture, and decoding one at full size takes gigabytes of memory.
MAX_PIXELS: Final = 50_000_000
# A JPEG's metadata is read from the start of the file only, and XMP larger than this is ignored:
# neither ever needs more, and both bound the work a crafted file can cause.
HEAD_BYTES: Final = 1 << 20
MAX_XMP: Final = 256 * 1024

type Box = tuple[float, float, float, float]
type Fit = Literal["cover", "contain"]
FITS: Final = ("cover", "contain")

# Pillow transpose per EXIF orientation (stored -> shown)
_TRANSPOSE: Final = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}
_INVERSE: Final = {1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 8, 7: 7, 8: 6}
# JPEG markers without a length and a payload: TEM and RSTn
STANDALONE_MARKERS: Final = frozenset({0x01, *range(0xD0, 0xD8)})


# ---------------------------------------------------------------- orientation arithmetic


def shown_point(orientation: int, x: float, y: float) -> tuple[float, float]:
    """Where a point of the stored image (fractions) appears in the shown, oriented image."""
    return {
        1: (x, y),
        2: (1 - x, y),
        3: (1 - x, 1 - y),
        4: (x, 1 - y),
        5: (y, x),
        6: (1 - y, x),
        7: (1 - y, 1 - x),
        8: (y, 1 - x),
    }[orientation]


def stored_point(orientation: int, x: float, y: float) -> tuple[float, float]:
    return shown_point(_INVERSE[orientation], x, y)


def transpose(im: Image.Image, orientation: int) -> Image.Image:
    method = _TRANSPOSE.get(orientation)
    return im.transpose(method) if method is not None else im


def rotated(orientation: int, degrees: int) -> int:
    """The orientation that shows the picture turned ``degrees`` clockwise past ``orientation``."""
    if degrees % 90:
        raise ImageError("rotate_by_90")
    probe = Image.new("L", (2, 3))
    probe.putdata([0, 1, 2, 3, 4, 5])
    want = transpose(probe, orientation).rotate(-(degrees % 360), expand=True)
    for candidate in range(1, 9):
        im = transpose(probe, candidate)
        if im.size == want.size and im.tobytes() == want.tobytes():
            return candidate
    raise AssertionError("every turn of a valid orientation is an orientation")  # pragma: no cover


def valid_orientation(value: object) -> int:
    """An EXIF orientation as read from a file, or 1 (as stored) when it is not one."""
    return value if isinstance(value, int) and 1 <= value <= 8 else 1


def get_orientation(path: Path) -> int:
    with Image.open(path) as im:
        return valid_orientation(im.getexif().get(ORIENTATION_TAG, 1))


# ---------------------------------------------------------------- JPEG segments (read)


def jpeg_segments(data: bytes) -> tuple[list[tuple[int, bytes]], int]:
    """The segments before the image data, as (marker, payload), and where the rest starts.
    ``ImageError`` ``not_jpeg`` or ``damaged_jpeg`` for a file that has none to read."""
    if data[:2] != b"\xff\xd8":
        raise ImageError("not_jpeg")
    segs: list[tuple[int, bytes]] = []
    i = 2
    while i < len(data):
        if data[i] != 0xFF:
            raise ImageError("damaged_jpeg")
        while i < len(data) and data[i] == 0xFF:  # fill bytes
            i += 1
        if i >= len(data):
            break
        marker = data[i]
        i += 1
        if marker in (0xDA, 0xD9):  # start of scan or end of image: the rest stays as it is
            return segs, i - 2
        if marker in STANDALONE_MARKERS:
            segs.append((marker, b""))
            continue
        if i + 2 > len(data):
            break
        (length,) = struct.unpack(">H", data[i : i + 2])
        segs.append((marker, data[i + 2 : i + length]))
        i += length
    raise ImageError("damaged_jpeg")


def is_exif(seg: tuple[int, bytes]) -> bool:
    return seg[0] == 0xE1 and seg[1].startswith(EXIF_HEADER)


def is_xmp(seg: tuple[int, bytes]) -> bool:
    return seg[0] == 0xE1 and seg[1].startswith(XMP_HEADER)


# ---------------------------------------------------------------- XMP crop (read)


def crs_prefix(xmp: str) -> str | None:
    """The namespace prefix the XMP packet declares for the crop's fields (``CRS_NS``), usually
    ``crs``; None when it declares none."""
    m = re.search(r'xmlns:([\w.-]+)\s*=\s*["\']' + re.escape(CRS_NS) + "[\"']", xmp)
    return m.group(1) if m else None


def parse_crop(xmp: str | bytes | None) -> Box | None:
    """(left, top, right, bottom) in fractions of the stored image, or None without a crop."""
    if not xmp:
        return None
    if len(xmp) > MAX_XMP:
        return None
    if isinstance(xmp, bytes):
        xmp = xmp.decode("utf-8", "replace")
    prefix = crs_prefix(xmp)
    if not prefix:
        return None
    p = re.escape(prefix)
    text = xmp

    def field(name: str) -> str | None:
        # The value is stripped here, not in the pattern: lazy and greedy whitespace around it
        # backtracks for hours on a long run of spaces.
        m = re.search(rf'{p}:{name}\s*=\s*["\']([^"\']*)["\']', text) or re.search(
            rf"<{p}:{name}>([^<]*)</{p}:{name}>", text
        )
        return m.group(1).strip() if m else None

    if (field("HasCrop") or "").lower() != "true":
        return None
    try:
        left, top, right, bottom = (float(field(n) or "nan") for n in CROP_FIELDS)
    except ValueError:
        return None
    if any(math.isnan(v) for v in (left, top, right, bottom)):  # before clamping: max(0, nan) is 0
        return None
    box = (max(0.0, left), max(0.0, top), min(1.0, right), min(1.0, bottom))
    if box[2] <= box[0] or box[3] <= box[1]:
        return None
    return box


def read_xmp(path: Path) -> str | None:
    with path.open("rb") as f:
        data = f.read(HEAD_BYTES)
    if data[:2] != b"\xff\xd8":
        with Image.open(path) as im:
            raw = im.info.get("xmp")
        if isinstance(raw, bytes):
            return raw.decode("utf-8", "replace")
        return raw if isinstance(raw, str) else None
    try:
        segs, _ = jpeg_segments(data)
    except ImageError:  # metadata longer than the head: no crop is read
        return None
    for seg in segs:
        if is_xmp(seg):
            return seg[1][len(XMP_HEADER) :].decode("utf-8", "replace")
    return None


def get_crop(path: Path) -> Box | None:
    return parse_crop(read_xmp(path))


# ---------------------------------------------------------------- preparing


def _check_pixels(im: Image.Image, path: Path) -> None:
    if im.width * im.height > MAX_PIXELS:
        raise ImageError(
            "picture_too_large",
            name=path.name,
            megapixels=round(im.width * im.height / 1e6),
            limit=MAX_PIXELS // 10**6,
        )


def prepare(
    path: Path, width: int, height: int, fit: Fit = "cover", *, use_crop: bool = False
) -> Image.Image:
    """The picture as an RGB Pillow image: crop (if asked), orientation, then cover or contain.

    cover is exactly width x height, scaled to cover with the overhang cut evenly; contain is scaled
    to fit inside, aspect kept. use_crop=True reads a stored crop (Adobe Camera Raw XMP) and applies
    it; it is off by default, as a stored crop is an editor convention rather than something every
    consumer wants. The caller encodes it; render() encodes a baseline JPEG.
    """
    if fit not in FITS:
        raise ImageError("picture_invalid_fit", fit=str(fit), allowed=", ".join(FITS))
    if width <= 0 or height <= 0:
        raise ImageError("picture_invalid_size", width=width, height=height)
    crop: Box | None = None
    if use_crop:
        try:
            crop = get_crop(path)
        except Exception:  # crop is best-effort: an unreadable/oversized/odd file renders uncropped
            crop = None
    try:
        im = Image.open(path)
    except Exception as err:  # Pillow raises several kinds for unreadable files
        raise picture_unreadable(path, err) from err
    try:
        return _prepare(im, path, crop, width, height, fit)
    except ImageError:
        raise
    except Exception as err:  # decoding happens here, and Pillow raises several kinds
        raise picture_unreadable(path, err) from err


def _prepare(
    im: Image.Image, path: Path, crop: Box | None, width: int, height: int, fit: Fit
) -> Image.Image:
    with im:
        if im.format not in JPEG_FORMATS:  # JPEG is checked after reduced decoding
            _check_pixels(im, path)
        orientation = valid_orientation(im.getexif().get(ORIENTATION_TAG, 1))
        sw, sh = im.size
        left, top, right, bottom = crop or (0.0, 0.0, 1.0, 1.0)
        cw, ch = (right - left) * sw, (bottom - top) * sh
        dw, dh = (ch, cw) if orientation >= 5 else (cw, ch)
        scale = (max if fit == "cover" else min)(width / dw, height / dh)
        if im.format in JPEG_FORMATS and scale < 1:  # decode at a reduced size where that is enough
            im.draft("RGB", (math.ceil(sw * scale), math.ceil(sh * scale)))
        _check_pixels(im, path)
        out_im = im if im.mode in ("RGB", "L") else im.convert("RGB")
        if crop:
            w, h = out_im.size
            box = (round(left * w), round(top * h), round(right * w), round(bottom * h))
            out_im = out_im.crop(box)
        out_im = transpose(out_im, orientation)
        if fit == "cover":
            out_im = ImageOps.fit(out_im, (width, height), method=Image.Resampling.LANCZOS)
        else:
            out_im = ImageOps.contain(out_im, (width, height), method=Image.Resampling.LANCZOS)
        if out_im.mode != "RGB":
            out_im = out_im.convert("RGB")
        return out_im


def render(
    path: Path,
    width: int,
    height: int,
    fit: Fit = "cover",
    *,
    use_crop: bool = False,
    progressive: bool = False,
) -> bytes:
    """The picture prepared at a size (prepare()) as a JPEG. Baseline by default — the widely
    decodable default (some small displays, such as ESPHome's, decode only baseline);
    progressive=True encodes a progressive JPEG instead. For a palette or another format, encode
    prepare()'s image yourself."""
    im = prepare(path, width, height, fit, use_crop=use_crop)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=JPEG_QUALITY, progressive=progressive)
    return out.getvalue()


# ---------------------------------------------------------------- through the variant cache

# The imaging producer's version, folded into the cache key (variants.VERSION's default is this
# same value). Bump it when render() output changes: old imaging variants age out and browsers
# fetch the new picture at a new key, while another producer's (e.g. video's) variants stay.
VERSION: Final = "1"


def render_variant(
    cache: VariantCache,
    source: Path,
    width: int,
    height: int,
    fit: Fit = "cover",
    *,
    use_crop: bool = False,
    progressive: bool = False,
    extra: str = "",
    store: bool = True,
) -> Variant:
    """A rendered JPEG through the shared cache, in one call: the common case. It computes the key
    (folding this module's VERSION) and renders with render() for you, so (source, size, fit) are
    not repeated in a make callable.

    use_crop and progressive (both off by default, like render()) are part of the key, so a file's
    cropped and uncropped, baseline and progressive renders never collide. Pass extra to vary the
    key when one size can look different (a palette, a mode). Use cache.get() instead when the
    variant is not render()'s output (a different format or palette).
    """
    markers = []
    if not use_crop:
        markers.append("nocrop")
    if progressive:
        markers.append("prog")
    if extra:
        markers.append(extra)
    return cache.get(
        source,
        width,
        height,
        fit,
        lambda: render(source, width, height, fit, use_crop=use_crop, progressive=progressive),
        "|".join(markers),
        store=store,
        version=VERSION,
    )
