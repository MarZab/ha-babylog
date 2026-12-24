"""Read video metadata and the Live Photo hero-frame time, from the file's boxes only.

``inspect()`` returns a video's container type, brand, codec, display dimensions, duration and
creation time; ``still_image_time()`` returns the time of a Live Photo's hero frame, or ``None``.
Both parse the ISO base-media / QuickTime box tree (``ftyp``, ``moov`` and the track tables) with
the standard library only: no ffmpeg, no Home Assistant, no third-party dependency.

``poster()``, ``transcode()`` and ``motion()`` derive bytes from the frames — a still JPEG, a
browser H.264/MP4 at a caller-chosen long edge and quality, and a run of baseline-JPEG frames
sampled from the clip (a real-time loop, or an evenly-spaced filmstrip). Each is a generic,
parameterized mechanism (sizes and bitrates come from the caller, clamped only to keep a value in
a range ffmpeg and the cache can bear); ``TIERS`` are shared named presets both consumers reference
through ``transcode_tier()``. They **do** run ffmpeg, so they are given its binary (its path, from
Home Assistant's ffmpeg integration: ``ffmpeg_binary(hass)``, which the ``video`` feature declares
as a manifest dependency) and route every output through the shared on-disk ``VariantCache``
(``_kit/variants.py``): least-recently-used, single-flight (a concurrent burst for one key runs
ffmpeg once), and stamped with ``VIDEO_VERSION`` so bumping it ages out only video variants, never
the imaging feature's in the same cache. These are blocking (they run ffmpeg); a Home Assistant
caller runs them in the executor. Only ``ffmpeg_binary`` touches Home Assistant; the metadata
functions above stay standard-library only.

A Live Photo is a ``.mov`` with a timed-metadata track. The hero frame is **not** named by a
sample's value — that value is a ``0xFF`` sentinel — but by the sample's **position**: the
presentation time, on the metadata track's timeline, of the sample that carries the
``com.apple.quicktime.still-image-time`` key. ``still_image_time()`` finds that key in the metadata
sample description (``mebx`` → ``keys``), finds the sample that carries it (through the sample
tables), and returns that sample's presentation time in seconds. Anything unfamiliar — a plain clip
with no such track, a layout this does not recognise — is ``None``, never a guess.

Failures of ``inspect()`` are ``VideoError(key, **placeholders)`` — a translation key, not a
message, for the integration to map and translate (as the imaging feature's ``ImageError``):
``video_unreadable`` (name, error) for a file that is not a readable video, ``video_too_large``
(name, limit) for one past ``MAX_BYTES``. ``still_image_time()`` does not raise; it is ``None``.
The ffmpeg outputs add ``video_transcode_failed`` (name, error) when ffmpeg fails,
``video_invalid_tier`` (tier, allowed) for a preset name ``transcode_tier`` does not know,
``video_invalid_size`` (width, height) for a poster size that is not positive,
``video_invalid_fit`` (fit, allowed) for a poster's fit that is not one of ``FITS``, and
``video_invalid_motion`` (reason) when ``motion`` is not given exactly one of ``fps``/``count``.
"""

from __future__ import annotations

from collections.abc import Iterator
import contextlib
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import errno
import itertools
import math
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import time
from typing import TYPE_CHECKING, Any, BinaryIO, Final, Literal

from .variants import Variant, VariantCache

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

type Fit = Literal["cover", "contain"]
FITS: Final = ("cover", "contain")

# Refuse a file past this before reading its boxes: metadata is read from the box tree, not the
# payload, but a sanity bound keeps a crafted or truncated file from driving huge reads.
MAX_BYTES: Final = 2 * 1024**3
# ISO-BMFF / QuickTime times are seconds since 1904-01-01 UTC.
_EPOCH: Final = datetime(1904, 1, 1, tzinfo=UTC)
_CONTAINER: Final = frozenset({b"moov", b"trak", b"mdia", b"minf", b"stbl"})
_STILL_IMAGE_KEY: Final = "com.apple.quicktime.still-image-time"
# A moov larger than this is not read into memory (metadata boxes are small; this guards a crafted
# header that claims a huge moov).
_MAX_MOOV: Final = 64 * 1024 * 1024
# At most this many top-level boxes are looked at for the moov: a file can be all empty ones.
_MAX_BOXES: Final = 1_000_000
# still_image_time() reads at most this many samples (over two hours at 120 a second), and this many
# bytes of them, in all the tracks of a file: a table can claim 2^32 equal samples in 12 bytes, and
# any number of tracks can name the same ones.
_MAX_SAMPLES: Final = 1_000_000
_MAX_SAMPLE_BYTES: Final = 64 * 1024 * 1024


class VideoError(Exception):
    """A file that cannot be read as a video; ``key`` names a translation the integration has
    (its runtime maps it to a translated Home Assistant error), like the imaging feature's
    ``ImageError``."""

    def __init__(self, key: str, **placeholders: object) -> None:
        super().__init__(key)
        self.key = key
        self.placeholders = {k: str(v) for k, v in placeholders.items()}


@dataclass(frozen=True)
class VideoInfo:
    content_type: str  # the container's MIME type: video/quicktime or video/mp4
    brand: str  # the ftyp major brand, e.g. "qt  ", "mp42", "isom"
    codec: str | None  # the video sample format, e.g. "avc1" (H.264), "hvc1"/"hev1" (HEVC)
    width: int  # display width in pixels (track-header dimensions, swapped for a 90/270 rotation)
    height: int
    duration: float  # seconds, or 0 when the file does not say
    created: datetime | None  # UTC, or None when the file records no creation time
    rotation: int  # display rotation in degrees: 0, 90, 180 or 270 (from the track-header matrix)


# ---------------------------------------------------------------- box tree


def _iter_boxes(buf: bytes) -> Iterator[tuple[bytes, bytes]]:
    """Yield (type, payload) for each box in ``buf`` (a box's contents, read into memory)."""
    i, n = 0, len(buf)
    while i + 8 <= n:
        size = int.from_bytes(buf[i : i + 4], "big")
        btype = buf[i + 4 : i + 8]
        header = 8
        if size == 1:  # 64-bit size follows the type
            if i + 16 > n:
                return
            size = int.from_bytes(buf[i + 8 : i + 16], "big")
            header = 16
        elif size == 0:  # to the end of this buffer
            size = n - i
        if size < header or i + size > n:
            return
        yield btype, buf[i + header : i + size]
        i += size


def _children(payload: bytes) -> list[tuple[bytes, bytes]]:
    return list(_iter_boxes(payload))


def _first(payload: bytes, want: bytes) -> bytes | None:
    for btype, child in _iter_boxes(payload):
        if btype == want:
            return child
    return None


def _path(payload: bytes, *types: bytes) -> bytes | None:
    """The payload of a nested box, e.g. ``_path(mdia, b"minf", b"stbl", b"stsd")``."""
    cur: bytes | None = payload
    for want in types:
        if cur is None:
            return None
        cur = _first(cur, want)
    return cur


def _top_level(f: BinaryIO, file_size: int) -> Iterator[tuple[bytes, int, int]]:
    """Yield (type, payload_offset, payload_size) for each top-level box, reading headers only."""
    pos = 0
    while pos + 8 <= file_size:
        f.seek(pos)
        head = f.read(8)
        if len(head) < 8:
            return
        size = int.from_bytes(head[:4], "big")
        btype = head[4:8]
        header = 8
        if size == 1:
            ext = f.read(8)
            if len(ext) < 8:
                return
            size = int.from_bytes(ext, "big")
            header = 16
        elif size == 0:
            size = file_size - pos
        if size < header or pos + size > file_size:
            return
        yield btype, pos + header, size - header
        pos += size


def _read_moov(f: BinaryIO, file_size: int) -> tuple[bytes, bytes]:
    """(ftyp payload, moov payload). Raises KeyError when either is missing."""
    ftyp = moov = None
    for btype, offset, size in itertools.islice(_top_level(f, file_size), _MAX_BOXES):
        if ftyp is not None and moov is not None:
            break
        if btype == b"ftyp" and ftyp is None:
            f.seek(offset)
            ftyp = f.read(min(size, 256))
        elif btype == b"moov" and moov is None:
            if size > _MAX_MOOV:
                raise KeyError("moov")
            f.seek(offset)
            moov = f.read(size)
    if ftyp is None or moov is None:
        raise KeyError("ftyp/moov")
    return ftyp, moov


# ---------------------------------------------------------------- headers


def _mvhd(moov: bytes) -> tuple[int, int, int]:
    """(timescale, duration, creation time) from the movie header; a duration of 0 is unknown."""
    payload = _first(moov, b"mvhd")
    if payload is None or len(payload) < 4:
        raise ValueError("mvhd")
    version = payload[0]
    if version == 1:
        creation, _mod, timescale, duration = struct.unpack_from(">QQIQ", payload, 4)
    else:
        creation, _mod, timescale, duration = struct.unpack_from(">IIII", payload, 4)
    return timescale, _known(duration, version), creation


def _known(duration: int, version: int) -> int:
    """A header's duration, or 0 when it is all ones: unknown, by the specification."""
    return 0 if duration == (1 << (64 if version == 1 else 32)) - 1 else duration


def _track_dimensions(trak: bytes) -> tuple[int, int]:
    """Display (width, height) from the track header: the last two 16.16 fixed-point words."""
    tkhd = _first(trak, b"tkhd")
    if tkhd is None or len(tkhd) < 8:
        raise ValueError("tkhd")
    width, height = struct.unpack_from(">II", tkhd, len(tkhd) - 8)
    return width >> 16, height >> 16


def _track_rotation(trak: bytes) -> int:
    """The display rotation in degrees (0/90/180/270) from the track-header matrix, or 0 for a
    matrix that is not a plain quarter-turn (a skew or non-unit scale is not guessed at). The 3x3
    matrix is the 36 bytes just before the final width/height words."""
    tkhd = _first(trak, b"tkhd")
    if tkhd is None or len(tkhd) < 44:
        return 0
    a, b, _u, c, d = struct.unpack_from(">iiiii", tkhd, len(tkhd) - 44)
    unit = 0x10000  # 1.0 in 16.16 fixed point
    if a == unit and b == 0 and c == 0 and d == unit:
        return 0
    if a == 0 and b == unit and c == -unit and d == 0:
        return 90
    if a == -unit and b == 0 and c == 0 and d == -unit:
        return 180
    if a == 0 and b == -unit and c == unit and d == 0:
        return 270
    return 0


def _handler(trak: bytes) -> bytes | None:
    hdlr = _path(trak, b"mdia", b"hdlr")
    return hdlr[8:12] if hdlr is not None and len(hdlr) >= 12 else None


def _media_timescale(trak: bytes) -> int | None:
    mdhd = _path(trak, b"mdia", b"mdhd")
    if mdhd is None or len(mdhd) < 4:
        return None
    if mdhd[0] == 1:
        return int(struct.unpack_from(">I", mdhd, 4 + 16)[0])  # after creation(8) + modification(8)
    return int(struct.unpack_from(">I", mdhd, 4 + 8)[0])  # after creation(4) + modification(4)


def _media_length(trak: bytes) -> float:
    """The length of a track's media in seconds, before its edit list trims it: from its header,
    else from the times of its samples. 0 when neither says."""
    mdhd = _path(trak, b"mdia", b"mdhd")
    timescale = _media_timescale(trak)
    if not mdhd or not timescale:
        return 0.0
    # after the version and flags, two times and the timescale
    fmt, at = (">Q", 24) if mdhd[0] == 1 else (">I", 16)
    length = _known(struct.unpack_from(fmt, mdhd, at)[0], mdhd[0])
    if not length:
        stts = _path(trak, b"mdia", b"minf", b"stbl", b"stts")
        with contextlib.suppress(ValueError, struct.error):  # a table that does not fit its box
            length = sum(count * delta for count, delta in _parse_stts(stts)) if stts else 0
    return length / timescale


def _codec(trak: bytes) -> str | None:
    stsd = _path(trak, b"mdia", b"minf", b"stbl", b"stsd")
    if stsd is None or len(stsd) < 16:
        return None
    return stsd[12:16].decode("latin-1").strip() or None


def _content_type(brand: str) -> str:
    return "video/quicktime" if brand.strip() == "qt" else "video/mp4"


# ---------------------------------------------------------------- inspect


def _why(err: Exception, path: Path) -> str:
    """An error's text for a user: the operating system's messages name the file's full path."""
    if isinstance(err, OSError) and err.strerror:
        return err.strerror
    return str(err).replace(str(path), path.name)


def inspect(path: Path) -> VideoInfo:
    """Read a video's metadata from its boxes. Raises ``VideoError`` for a file that is not a
    readable video (``video_unreadable``) or is larger than ``MAX_BYTES`` (``video_too_large``)."""
    path = Path(path)
    try:
        file_size = os.path.getsize(path)
    except OSError as err:
        raise VideoError("video_unreadable", name=path.name, error=_why(err, path)) from err
    if file_size > MAX_BYTES:
        raise VideoError("video_too_large", name=path.name, limit=MAX_BYTES // 1024**2)
    try:
        with path.open("rb") as f:
            ftyp, moov = _read_moov(f, file_size)
        brand = ftyp[:4].decode("latin-1") if len(ftyp) >= 4 else ""
        timescale, duration, creation = _mvhd(moov)
        video = next(
            (trak for _, trak in _iter_boxes(moov) if _handler(trak) == b"vide"),
            None,
        )
        if video is None:
            raise ValueError("no video track")
        width, height = _track_dimensions(video)
        rotation = _track_rotation(video)
        if rotation in (90, 270):  # the display is turned on its side: report the displayed shape
            width, height = height, width
        codec = _codec(video)
        length = duration / timescale if timescale and duration else _media_length(video)
    except (KeyError, ValueError, struct.error, OSError, UnicodeDecodeError) as err:
        raise VideoError("video_unreadable", name=path.name, error=_why(err, path)) from err
    return VideoInfo(
        content_type=_content_type(brand),
        brand=brand,
        codec=codec,
        width=width,
        height=height,
        duration=length,
        created=_creation_datetime(creation),
        rotation=rotation,
    )


def _creation_datetime(seconds: int) -> datetime | None:
    if not seconds:
        return None
    try:
        return _EPOCH + timedelta(seconds=seconds)
    except OverflowError, OSError:
        return None


# ---------------------------------------------------------------- still-image-time (Live Photo)


def _still_image_key_id(mebx: bytes) -> int | None:
    """The local key id of ``com.apple.quicktime.still-image-time`` in a ``mebx`` sample entry's
    key table, or None when the entry does not declare it."""
    keys = _first(mebx[8:], b"keys")  # mebx: 6 reserved + 2 data_reference_index, then boxes
    if keys is None:
        return None
    for key_id_bytes, key_box in _iter_boxes(keys):
        keyd = _first(key_box, b"keyd")
        if keyd is None or len(keyd) < 4:
            continue
        namespace, value = keyd[:4], keyd[4:]
        if namespace == b"mdta" and value.decode("latin-1", "replace") == _STILL_IMAGE_KEY:
            return int.from_bytes(key_id_bytes, "big")
    return None


def _table(stbl: bytes, want: bytes) -> bytes | None:
    return _first(stbl, want)


@dataclass
class _Budget:
    """What is left to read of a file's metadata samples, for all its tracks together."""

    samples: int
    size: int  # bytes

    def take(self, samples: int, size: int) -> None:
        self.samples -= samples
        self.size -= size
        if self.samples < 0 or self.size < 0:
            raise ValueError("more samples than are read, or than fit the file")


def _entries(payload: bytes, fmt: str, *, count_at: int = 4) -> list[tuple[Any, ...]]:
    """The entries of a table: a 32-bit count, then that many of ``fmt``. ValueError when they do
    not fit the box, before anything is read for them."""
    (count,) = struct.unpack_from(">I", payload, count_at)
    start, size = count_at + 4, struct.calcsize(fmt)
    if count > _MAX_SAMPLES or start + count * size > len(payload):
        raise ValueError(f"a table of {count} entries does not fit its box")
    return list(struct.iter_unpack(fmt, payload[start : start + count * size]))


def _parse_stts(payload: bytes) -> list[tuple[int, int]]:
    return [(count, delta) for count, delta in _entries(payload, ">II")]


def _parse_stsz(payload: bytes, budget: _Budget) -> list[int]:
    """The size of each sample, taken from the ``budget`` (ValueError when they are over it). With
    one size for all of them there is no table, so the box does not bound their number."""
    sample_size, sample_count = struct.unpack_from(">II", payload, 4)
    if sample_size:
        budget.take(sample_count, sample_size * sample_count)
        return [sample_size] * sample_count
    sizes = [size for (size,) in _entries(payload, ">I", count_at=8)]
    budget.take(len(sizes), sum(sizes))
    return sizes


def _parse_stsc(payload: bytes) -> list[tuple[int, int, int]]:
    return [(first, spc, desc) for first, spc, desc in _entries(payload, ">III")]


def _parse_chunk_offsets(stbl: bytes) -> list[int]:
    for box, fmt in ((b"stco", ">I"), (b"co64", ">Q")):
        table = _table(stbl, box)
        if table is not None:
            return [offset for (offset,) in _entries(table, fmt)]
    return []


def _sample_file_offsets(
    sizes: list[int], stsc: list[tuple[int, int, int]], chunks: list[int]
) -> list[int]:
    """The absolute file offset of each sample, from the sample-to-chunk and chunk-offset tables.
    ValueError when the runs of chunks do not start at 1 and ascend."""
    if not sizes or not stsc or not chunks:
        return []
    firsts = [first for first, _spc, _desc in stsc]
    if firsts[0] != 1 or any(a >= b for a, b in itertools.pairwise(firsts)):
        raise ValueError("the runs of chunks are not in order")
    offsets: list[int] = []
    for (first, spc, _desc), following in zip(stsc, [*firsts[1:], len(chunks) + 1], strict=True):
        for pos in chunks[first - 1 : following - 1]:
            for size in sizes[len(offsets) : len(offsets) + spc]:
                offsets.append(pos)
                pos += size
    return offsets


def _sample_has_key(data: bytes, key_id: int) -> bool:
    """Whether a metadata sample's items include ``key_id``. Items are (size, key id, value)."""
    i, n = 0, len(data)
    while i + 8 <= n:
        size = int.from_bytes(data[i : i + 4], "big")
        item_key = int.from_bytes(data[i + 4 : i + 8], "big")
        if item_key == key_id:
            return True
        if size < 8:
            return False
        i += size
    return False


def _sample_decode_time(stts: list[tuple[int, int]], index: int) -> int:
    """The decode (== presentation, for metadata) time of sample ``index``, in media units."""
    time = 0
    sample = 0
    for count, delta in stts:
        if index < sample + count:
            return time + (index - sample) * delta
        time += count * delta
        sample += count
    return time


def _parse_elst(trak: bytes) -> list[tuple[int, int, int, int]]:
    """The edit list as (segment_duration [movie units], media_time [media units], rate_int,
    rate_frac); ``media_time == -1`` marks an empty (dwell) edit. Empty without an edit list."""
    edts = _first(trak, b"edts")
    if edts is None:
        return []
    elst = _first(edts, b"elst")
    if elst is None or len(elst) < 8:
        return []
    fmt = ">Qqhh" if elst[0] == 1 else ">Iihh"
    return [(dur, at, whole, frac) for dur, at, whole, frac in _entries(elst, fmt)]


def _presentation_time(
    elst: list[tuple[int, int, int, int]], media_time: int, media_ts: int, movie_ts: int | None
) -> float | None:
    """Map a sample's media (decode) time through the edit list to its time on the movie timeline,
    in seconds. An empty (dwell) edit that positions a single metadata sample — the real iPhone Live
    Photo layout — is honoured this way. ``None`` when there is no edit list, a non-unity segment
    rate, or the sample falls outside every segment: the caller then uses the plain media time."""
    if not elst or not movie_ts or not media_ts:
        return None
    movie_offset = 0
    for seg_dur, seg_media_time, rate_int, rate_frac in elst:
        if rate_int != 1 or rate_frac != 0:  # a sped-up or reversed segment: do not guess
            return None
        if seg_media_time < 0:  # empty edit: a dwell on the movie timeline, no media consumed
            movie_offset += seg_dur
            continue
        seg_media = round(seg_dur * media_ts / movie_ts)  # the media this segment plays
        if seg_media_time <= media_time < seg_media_time + seg_media:
            within = round((media_time - seg_media_time) * movie_ts / media_ts)
            return (movie_offset + within) / movie_ts
        movie_offset += seg_dur
    return None


def still_image_time(path: Path) -> float | None:
    """The presentation time (seconds) of a Live Photo's hero frame — the time of the metadata
    sample carrying ``com.apple.quicktime.still-image-time`` — or ``None`` for a plain clip or a
    layout this does not recognise. Never guesses, never raises."""
    try:
        path = Path(path)
        file_size = os.path.getsize(path)
        if file_size > MAX_BYTES:
            return None
        with path.open("rb") as f:
            _ftyp, moov = _read_moov(f, file_size)
            try:
                movie_timescale: int | None = _mvhd(moov)[0]
            except ValueError, struct.error:
                movie_timescale = None  # the edit-list mapping needs the movie timescale
            budget = _Budget(_MAX_SAMPLES, min(file_size, _MAX_SAMPLE_BYTES))
            for _, trak in _iter_boxes(moov):
                if _handler(trak) != b"meta":
                    continue
                result = _still_image_time_of_track(f, file_size, trak, movie_timescale, budget)
                if result is not None:
                    return result
    except KeyError, ValueError, struct.error, OSError, UnicodeDecodeError, IndexError:
        return None
    return None


def _still_image_time_of_track(
    f: BinaryIO, file_size: int, trak: bytes, movie_timescale: int | None, budget: _Budget
) -> float | None:
    stbl = _path(trak, b"mdia", b"minf", b"stbl")
    timescale = _media_timescale(trak)
    if stbl is None or not timescale:
        return None
    stsd = _first(stbl, b"stsd")
    if stsd is None:
        return None
    mebx = _first(stsd[8:], b"mebx")  # stsd: version/flags(4) + entry_count(4), then entries
    if mebx is None:
        return None
    key_id = _still_image_key_id(mebx)
    if key_id is None:
        return None
    stts_box = _table(stbl, b"stts")
    stsz_box = _table(stbl, b"stsz")
    stsc_box = _table(stbl, b"stsc")
    if stts_box is None or stsz_box is None or stsc_box is None:
        return None
    stts = _parse_stts(stts_box)
    sizes = _parse_stsz(stsz_box, budget)
    offsets = _sample_file_offsets(sizes, _parse_stsc(stsc_box), _parse_chunk_offsets(stbl))
    if len(offsets) != len(sizes) or not offsets:
        return None
    for index, (offset, size) in enumerate(zip(offsets, sizes, strict=False)):
        if offset + size > file_size:
            return None
        f.seek(offset)
        if _sample_has_key(f.read(size), key_id):
            media_time = _sample_decode_time(stts, index)
            mapped = _presentation_time(_parse_elst(trak), media_time, timescale, movie_timescale)
            return mapped if mapped is not None else media_time / timescale
    return None


# ---------------------------------------------------------------- ffmpeg: poster, transcode, motion

# The video producer's version, folded into every cache key (``version=VIDEO_VERSION``). It is a
# different value from the imaging feature's ``VERSION``, so one cache holds both without collision;
# bump it when a video output changes and old video variants age out (browsers fetch at a new key)
# while imaging's variants in the same cache are untouched.
VIDEO_VERSION: Final = "video2"

# The still/motion JPEG quality (ffmpeg's mjpeg ``-q:v``, 2 best .. 31 worst). mjpeg writes a
# baseline JPEG, which small displays (ESPHome) decode; the imaging feature writes baseline too.
_JPEG_Q: Final = 3

# A still or transcode runs at most this long before it is a ``video_transcode_failed``; a crafted
# or very long input cannot hang a worker forever.
_STILL_TIMEOUT: Final = 120.0
_TRANSCODE_TIMEOUT: Final = 600.0


# Generic cost guards for the ffmpeg outputs. They are NOT policy (a consumer chooses its own
# sizes and bitrates); they only keep a caller's number in a range ffmpeg and the cache can bear,
# so an edge caller cannot blow up a transcode or the cache. Tiers and panel geometry live at the
# edge that knows them.
_MIN_EDGE: Final = 144  # the transcode long edge floor (below this a browser copy is pointless)
_MAX_EDGE: Final = 2160  # ... and its ceiling (4K-ish; each transcode is expensive)
_MIN_CRF: Final = 0  # x264's valid CRF range (0 lossless/huge .. 51 worst/tiny)
_MAX_CRF: Final = 51
_MOTION_MIN_SIDE: Final = 16  # a motion frame's width/height range: a cost guard, not a tile size
_MOTION_MAX_SIDE: Final = 1280  # a full-frame display fits; the edge caller picks the actual size
_MOTION_MAX_FPS: Final = 30.0  # the sampling rate ceiling (a real-time loop)
_MOTION_MIN_COUNT: Final = 1  # the evenly-spaced-frame count range (a filmstrip)
_MOTION_MAX_COUNT: Final = 240
_MOTION_MAX_DURATION: Final = 30.0  # the sampled window's length ceiling (fps mode), seconds
_MOTION_MAX_SPAN: Final = 86400.0  # ... and in count mode, whose frames are bounded anyway
# A filmstrip of a window longer than _MOTION_MAX_DURATION, with its frames at least this many
# seconds apart, seeks to each frame. Decoding everything in between costs more, unless the clip's
# keyframes are far apart (_keyframe_gap): most clips have one every second or two.
_MOTION_SEEK_STEP: Final = 2.0
_MOTION_MAX_FRAMES: Final = 300  # an overall hard cap on frames produced in one run


def _clamp_int(value: int, low: int, high: int) -> int:
    return max(low, min(high, value))


def _clamp_float(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


@dataclass(frozen=True)
class Tier:
    """A named transcode preset — a point on a small shared menu both consumers reference. It is a
    convenience over the parameterized ``transcode``, not a limit on it (any long edge/CRF is
    allowed); each is a full, expensive re-encode, so the menu keeps the key space small."""

    name: str
    long_edge: int  # the long edge is scaled down to at most this (never scaled up)
    crf: int  # libx264 quality (lower is better/larger)
    maxrate: str | None  # a bitrate cap (the low-bitrate preview); None leaves CRF uncapped


# Shared named presets (values, not single-consumer policy: both consumers use the same preview/full
# numbers). ``preview`` is a small, low-bitrate proxy (a scrub/placeholder); ``full`` is a faithful
# browser copy. Both come out faststart H.264/MP4 (``_mp4``). A consumer picks a preset through
# ``transcode_tier``; a one-off size goes straight to ``transcode``.
TIERS: Final[dict[str, Tier]] = {
    "preview": Tier("preview", 480, 30, "700k"),  # ~480p long edge, capped ~0.7 Mbit/s
    "full": Tier("full", 1080, 23, None),  # long edge <= 1080p, CRF 23
}


@dataclass(frozen=True)
class Motion:
    """A run of baseline-JPEG frames sampled from the clip, each addressable on its own
    (``frame(i)``). The caller sizes them and chooses the rate (``fps`` for a real-time loop, or
    ``count`` for an evenly-spaced filmstrip); the integration serves ``frame(i)`` as the baseline
    JPEG it is. The whole sequence is kept as one cache variant, so a concurrent burst runs ffmpeg
    once."""

    frames: list[bytes]
    width: int
    height: int
    fps: float | None  # the effective sampling rate (given in fps mode, derived in count mode)
    hit: bool  # whether the sequence came from the cache (not freshly transcoded)

    @property
    def count(self) -> int:
        return len(self.frames)

    def frame(self, index: int) -> bytes:
        """The baseline JPEG of frame ``index`` (0-based). ``IndexError`` past the last frame."""
        return self.frames[index]


def ffmpeg_binary(hass: HomeAssistant) -> str:
    """The ffmpeg binary Home Assistant's ffmpeg integration is configured with, to pass to
    ``poster``/``transcode``/``motion``. The ``video`` feature declares ``ffmpeg`` in the manifest's
    dependencies, so Home Assistant sets the integration up first and this is ready in
    ``async_setup_entry``. This is the only Home Assistant import in the module (lazy, so the
    metadata half still imports without Home Assistant)."""
    from homeassistant.components.ffmpeg import get_ffmpeg_manager

    return get_ffmpeg_manager(hass).binary


def _run(args: list[str], *, name: str, timeout: float) -> bytes:
    """Run ffmpeg (``args`` after the binary) and return its stdout. Any failure — a missing binary,
    a timeout, or a non-zero exit — is a ``video_transcode_failed`` naming the file and ffmpeg's
    last words (with file names in place of the paths it was given), never a raw subprocess
    error."""
    try:
        done = subprocess.run(args, capture_output=True, timeout=timeout, check=True)
    except OSError as err:  # no such program, or not one that runs
        said = f"{os.path.basename(args[0])}: {err.strerror}"
        raise VideoError("video_transcode_failed", name=name, error=said) from err
    except subprocess.TimeoutExpired as err:
        raise VideoError("video_transcode_failed", name=name, error="ffmpeg timed out") from err
    except subprocess.CalledProcessError as err:
        tail = (err.stderr or b"").decode("utf-8", "replace").strip().splitlines()[-3:]
        said = " ".join(tail)
        for path in (arg for arg in args[1:] if os.path.isabs(arg)):
            said = said.replace(path, os.path.basename(path))
        raise VideoError("video_transcode_failed", name=name, error=said) from err
    return done.stdout


def _base_args(ffmpeg: str) -> list[str]:
    # -nostdin: never read our stdin; -y: overwrite the temp output; quiet but keep errors.
    return [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y"]


def _cover(width: int, height: int) -> str:
    """A crop+scale filter filling exactly width x height (overhang cut): the still/motion fit.
    ``sar`` is the shape of the video's pixels, which are not always square. Cut first, so that no
    shape a file claims makes a picture larger than asked for on the way. ``exact``: ffmpeg
    otherwise rounds the crop of a 4:2:0 video down to even numbers."""
    return (
        f"crop=w='max(1,min(iw,round(ih*{width}/{height}/sar)))'"
        f":h='max(1,min(ih,round(iw*sar*{height}/{width})))':exact=1"
        f",scale={width}:{height},setsar=1"
    )


def _contain(width: int, height: int) -> str:
    """A scale filter fitting the whole picture inside width x height, scaled up too. ``dar`` is
    the shape it is shown in, with pixels that are not square counted in."""
    return (
        f"scale=w='max(1,round(min({width},{height}*dar)))'"
        f":h='max(1,round(min({height},{width}/dar)))',setsar=1"
    )


def _source(source: Path) -> Path:
    """The source, when it is a file that can be read: the cache would answer a missing one
    with imaging's ``picture_unreadable``, and every error of this module is a VideoError."""
    source = Path(source)
    try:
        if not source.is_file():
            raise FileNotFoundError(errno.ENOENT, "no such file")
        source.stat()
    except OSError as err:
        raise VideoError("video_unreadable", name=source.name, error=err.strerror or "") from err
    return source


_MAXRATE: Final = re.compile(r"[1-9]\d*k")


def _poster_time(source: Path, at: float | None) -> float:
    """When to grab the still: ``at`` if given, else the Live Photo hero-frame time, else the clip
    midpoint, else the start. Never past a readable duration."""
    if at is not None:
        return max(0.0, at)
    hero = still_image_time(source)
    if hero is not None:
        return hero
    try:
        return max(0.0, inspect(source).duration / 2)
    except VideoError:
        return 0.0


def _still_jpeg(
    ffmpeg: str,
    source: Path,
    at: float,
    width: int,
    height: int,
    name: str,
    *,
    fit: Fit = "cover",
    ignore_editlist: bool = False,
) -> bytes:
    """One baseline-JPEG still from ``source`` at time ``at``, fitted to width x height. With
    ``ignore_editlist`` the file's edit lists are ignored, so ``at`` is a media time and a trimmed
    clip's frames outside its presented window are still reachable (an editor's scrubber)."""
    args = [
        *_base_args(ffmpeg),
        *(["-ignore_editlist", "1"] if ignore_editlist else []),
        "-ss",
        f"{at:.3f}",
        "-i",
        str(source),
        "-frames:v",
        "1",
        "-vf",
        (_contain if fit == "contain" else _cover)(width, height),
        "-q:v",
        str(_JPEG_Q),
        "-f",
        "mjpeg",  # the mjpeg encoder writes a baseline JPEG
        "pipe:1",
    ]
    data = _run(args, name=name, timeout=_STILL_TIMEOUT)
    if not data:
        raise VideoError("video_transcode_failed", name=name, error="no frame at that time")
    return data


def poster(
    cache: VariantCache,
    source: Path,
    ffmpeg: str,
    width: int,
    height: int,
    fit: Fit = "cover",
    *,
    at: float | None = None,
    store: bool = True,
    ignore_editlist: bool = False,
) -> Variant:
    """A still JPEG from the video through the shared cache: ``cover`` fills exactly ``width`` x
    ``height``, ``contain`` fits the whole picture inside it, in the shape the video is shown in
    and scaled up too, as ``render()`` does with a picture. ``at`` is the time to grab (seconds); it
    defaults to the Live Photo hero-frame time (``still_image_time``) when there is one, else the
    clip midpoint. A concurrent burst for one key runs ffmpeg once (the cache's single-flight).
    ``store=False`` makes a one-off without caching it. ``ignore_editlist`` grabs on the media
    timeline (a trimmed clip's full range), kept distinct in the key. The time and size are in the
    key, so different stills never collide."""
    if width <= 0 or height <= 0:
        raise VideoError("video_invalid_size", width=width, height=height)
    if fit not in FITS:
        raise VideoError("video_invalid_fit", fit=str(fit), allowed=", ".join(FITS))
    source = _source(source)
    when = _poster_time(source, at)
    return cache.get(
        source,
        width,
        height,
        fit,
        lambda: _still_jpeg(
            ffmpeg,
            source,
            when,
            width,
            height,
            source.name,
            fit=fit,
            ignore_editlist=ignore_editlist,
        ),
        extra=f"poster|{round(when * 1000)}ms{'|nedit' if ignore_editlist else ''}",
        store=store,
        version=VIDEO_VERSION,
    )


def _mp4(
    ffmpeg: str, source: Path, long_edge: int, crf: int, maxrate: str | None, name: str
) -> bytes:
    """A faststart H.264/MP4 of ``source`` scaled down to ``long_edge`` at ``crf`` (needs a seekable
    output, so a temp file)."""
    vf = (
        f"scale=w='min({long_edge},iw)':h='min({long_edge},ih)'"
        ":force_original_aspect_ratio=decrease:force_divisible_by=2"
    )
    args = [
        *_base_args(ffmpeg),
        "-i",
        str(source),
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        str(crf),
        "-pix_fmt",
        "yuv420p",  # broad browser/decoder compatibility
    ]
    if maxrate is not None:
        cap = int(maxrate.rstrip("k"))
        args += ["-maxrate", maxrate, "-bufsize", f"{cap * 2}k"]
    args += ["-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "out.mp4"
        _run([*args, str(out)], name=name, timeout=_TRANSCODE_TIMEOUT)
        data = out.read_bytes()
    if not data:
        raise VideoError("video_transcode_failed", name=name, error="empty transcode")
    return data


def transcode(
    cache: VariantCache,
    source: Path,
    ffmpeg: str,
    *,
    long_edge: int,
    crf: int,
    maxrate: str | None = None,
    store: bool = True,
) -> Variant:
    """A browser H.264/MP4 of the video, scaled so its long edge is at most ``long_edge`` (never
    upscaled) at libx264 ``crf``, optionally capped at ``maxrate`` (e.g. ``"700k"``), faststart,
    through the shared cache. ``long_edge`` and ``crf`` are clamped to generic cost guards
    (roughly 144..2160 px and x264's 0..51); the size, quality and cap are all in the key, so
    different settings never collide. A concurrent burst for one key runs ffmpeg once. The cache
    stores the MP4 bytes; the caller sets the ``video/mp4`` content type from the returned
    ``Variant``. Pass a shared preset with ``transcode_tier``."""
    if maxrate is not None and not _MAXRATE.fullmatch(maxrate):
        # kilobits only ("700k"): the buffer size is computed from it
        raise VideoError(
            "video_transcode_failed",
            name=Path(source).name,
            error=f"maxrate {maxrate!r} is not kilobits, such as '700k'",
        )
    source = _source(source)
    long_edge = _clamp_int(int(long_edge), _MIN_EDGE, _MAX_EDGE)
    crf = _clamp_int(int(crf), _MIN_CRF, _MAX_CRF)
    return cache.get(
        source,
        long_edge,
        long_edge,
        "mp4",
        lambda: _mp4(ffmpeg, source, long_edge, crf, maxrate, source.name),
        extra=f"mp4|{long_edge}|crf{crf}|{maxrate or 'nocap'}",
        store=store,
        version=VIDEO_VERSION,
    )


def transcode_tier(
    cache: VariantCache, source: Path, ffmpeg: str, tier: str = "preview", *, store: bool = True
) -> Variant:
    """``transcode`` at a shared named preset (``TIERS``) — ``preview`` (~480p, low bitrate) or
    ``full`` (long edge <= 1080p). A preset name that is not in ``TIERS`` is ``video_invalid_tier``.
    The thin convenience both consumers use; a one-off size goes to ``transcode`` directly."""
    spec = TIERS.get(tier)
    if spec is None:
        raise VideoError("video_invalid_tier", tier=str(tier), allowed=", ".join(TIERS))
    return transcode(
        cache,
        source,
        ffmpeg,
        long_edge=spec.long_edge,
        crf=spec.crf,
        maxrate=spec.maxrate,
        store=store,
    )


def _motion_frames(
    ffmpeg: str,
    source: Path,
    width: int,
    height: int,
    *,
    sample_fps: float | None,
    max_frames: int,
    start: float,
    duration: float | None,
    name: str,
    ignore_editlist: bool = False,
) -> list[bytes]:
    """The baseline-JPEG frames: one ffmpeg run over ``[start, start+duration]`` (``duration`` None
    = to the end), each frame filled to ``width`` x ``height`` and written to a temp folder, then
    read back in order. ``sample_fps`` None takes consecutive decoded frames (count mode without a
    known span). ``ignore_editlist`` samples on the media timeline (a trimmed clip's full range)."""
    filters = [f"fps={sample_fps:.6f}"] if sample_fps is not None else []
    filters.append(_cover(width, height))
    with tempfile.TemporaryDirectory() as tmp:
        pattern = Path(tmp) / "f%05d.jpg"
        args = [*_base_args(ffmpeg)]
        if ignore_editlist:
            args += ["-ignore_editlist", "1"]
        if start > 0:
            args += ["-ss", f"{start:.3f}"]
        args += ["-i", str(source)]
        if duration is not None:
            args += ["-t", f"{duration:.3f}"]
        args += [
            "-vf",
            ",".join(filters),
            "-frames:v",
            str(max_frames),
            "-q:v",
            str(_JPEG_Q),
            "-f",
            "image2",
            str(pattern),
        ]
        _run(args, name=name, timeout=_TRANSCODE_TIMEOUT)
        frames = [p.read_bytes() for p in sorted(Path(tmp).glob("f*.jpg"))]
    if not frames:
        raise VideoError("video_transcode_failed", name=name, error="no motion frames")
    return frames


def _video_trak(source: Path) -> bytes | None:
    """The video track's box, or None when the file has none the kit can read."""
    try:
        with source.open("rb") as f:
            _ftyp, moov = _read_moov(f, os.path.getsize(source))
        return next((trak for _, trak in _iter_boxes(moov) if _handler(trak) == b"vide"), None)
    except KeyError, OSError:
        return None


def _untrimmed_length(source: Path) -> float:
    """The length of the video track without its edit list, in seconds; 0 when unknown."""
    trak = _video_trak(source)
    try:
        return _media_length(trak) if trak else 0.0
    except ValueError, struct.error:
        return 0.0


def _keyframe_gap(source: Path) -> float:
    """The mean time between keyframes, in seconds; 0 when every frame is one, or unknown."""
    trak = _video_trak(source)
    stss = _path(trak, b"mdia", b"minf", b"stbl", b"stss") if trak else None
    if stss is None or len(stss) < 8:
        return 0.0
    (keyframes,) = struct.unpack_from(">I", stss, 4)
    return _untrimmed_length(source) / keyframes if keyframes else 0.0


def _shown_frame(
    ffmpeg: str,
    source: Path,
    at: float,
    width: int,
    height: int,
    name: str,
    *,
    ignore_editlist: bool,
    timeout: float,
) -> bytes:
    """The baseline JPEG of the frame on show at ``at``, which can have started long before (a
    variable frame rate); empty when the picture has ended by then. ``_still_jpeg`` gives the next
    frame that starts instead."""
    args = [
        *_base_args(ffmpeg),
        *(["-ignore_editlist", "1"] if ignore_editlist else []),
        "-noaccurate_seek",  # from the keyframe before, whose times are below 0 then
        "-ss",
        f"{at:.3f}",
        "-i",
        str(source),
        "-frames:v",
        "1",
        "-vf",
        # fps gives the frame on show at 0, to the millisecond. With the format named, ffmpeg opens
        # the encoder also when no frame comes, and ends without an error.
        f"fps=1000:start_time=0,{_cover(width, height)},format=yuvj420p",
        "-q:v",
        str(_JPEG_Q),
        "-f",
        "mjpeg",
        "pipe:1",
    ]
    try:
        return _run(args, name=name, timeout=timeout)
    except VideoError as err:
        if "received no packets" in err.placeholders["error"]:  # no frame, and an error for it
            return b""
        raise


def _spaced_frames(
    ffmpeg: str,
    source: Path,
    width: int,
    height: int,
    *,
    count: int,
    start: float,
    span: float,
    name: str,
    ignore_editlist: bool,
) -> list[bytes]:
    """``count`` baseline-JPEG frames evenly spaced over ``[start, start+span]``, each its own seek:
    the frames ``_motion_frames`` takes (on show in the middle of each part), without decoding what
    is between them. Fewer when the picture ends sooner, and the one at ``start`` when it ends
    before the first of them. All the runs share one transcode's timeout."""
    deadline = time.monotonic() + _TRANSCODE_TIMEOUT

    def shown(at: float) -> bytes:
        return _shown_frame(
            ffmpeg,
            source,
            at,
            width,
            height,
            name,
            ignore_editlist=ignore_editlist,
            timeout=max(0.0, deadline - time.monotonic()),
        )

    times = (start + (index + 0.5) * span / count for index in range(count))
    frames = list(itertools.takewhile(bool, map(shown, times))) or [shown(start)]
    if not frames[0]:
        raise VideoError("video_transcode_failed", name=name, error="no motion frames")
    return frames


def _pack(frames: list[bytes]) -> bytes:
    """Pack the frames into one cache blob: a count, then each frame length-prefixed."""
    out = [struct.pack(">I", len(frames))]
    out += [struct.pack(">I", len(frame)) + frame for frame in frames]
    return b"".join(out)


def _unpack(blob: bytes) -> list[bytes]:
    count = struct.unpack_from(">I", blob, 0)[0]
    frames: list[bytes] = []
    offset = 4
    for _ in range(count):
        size = struct.unpack_from(">I", blob, offset)[0]
        offset += 4
        frames.append(blob[offset : offset + size])
        offset += size
    return frames


def motion(
    cache: VariantCache,
    source: Path,
    ffmpeg: str,
    *,
    width: int,
    height: int,
    fps: float | None = None,
    count: int | None = None,
    start: float = 0.0,
    duration: float | None = None,
    store: bool = True,
    ignore_editlist: bool = False,
) -> Motion:
    """A run of baseline-JPEG frames (``Motion``) sampled from ``source``, at ``width`` x ``height``
    (cover), for a small display. Give **exactly one** of ``fps`` (sample at that rate over
    ``[start, start+duration]`` — a real-time loop) or ``count`` (that many frames evenly spaced
    across the window — a filmstrip); giving both or neither is ``video_invalid_motion``. With
    ``duration`` None the window runs to the end of the clip. Every argument is clamped to generic
    cost guards (width/height 16..1280, fps (0, 30], count 1..240, duration (0, 30]s with ``fps``,
    and an overall cap of ``_MOTION_MAX_FRAMES`` frames) so an edge caller cannot blow up the cache
    or a transcode. With ``count`` the window may be the whole of a long clip: the number of frames
    bounds the result, and frames far apart are each sought (``_spaced_frames``) where the clip's
    keyframes make that cheaper than decoding all of it. There are fewer frames when the picture
    ends before the window does. With ``ignore_editlist`` the window is on the media timeline.

    The whole sequence is one cache variant (keyed on the size, rate, window and ``VIDEO_VERSION``),
    so a concurrent burst runs ffmpeg once (single-flight) and the LRU rules apply to it as a unit;
    the frames stay individually addressable (``Motion.frame(i)``). ``store=False`` makes a one-off
    without caching it."""
    source = Path(source)
    if (fps is None) == (count is None):
        raise VideoError("video_invalid_motion", reason="give exactly one of fps or count")
    width = _clamp_int(int(width), _MOTION_MIN_SIDE, _MOTION_MAX_SIDE)
    height = _clamp_int(int(height), _MOTION_MIN_SIDE, _MOTION_MAX_SIDE)
    start = max(0.0, float(start))
    if duration is not None:
        longest = _MOTION_MAX_DURATION if fps is not None else _MOTION_MAX_SPAN
        duration = _clamp_float(float(duration), 0.0, longest)
        if duration <= 0.0:
            raise VideoError("video_invalid_motion", reason="duration must be positive")

    seek_span: float | None = None  # set: each frame is sought, over this many seconds
    if fps is not None:
        rate = _clamp_float(float(fps), 0.0, _MOTION_MAX_FPS)
        if rate <= 0.0:
            raise VideoError("video_invalid_motion", reason="fps must be positive")
        sample_fps: float | None = rate
        max_frames = _MOTION_MAX_FRAMES
        if duration is not None:
            max_frames = min(_MOTION_MAX_FRAMES, max(1, math.ceil(rate * duration)))
        mode = f"fps{rate:.3f}"
    else:
        assert count is not None  # exactly-one-of guard above
        count = _clamp_int(int(count), _MOTION_MIN_COUNT, _MOTION_MAX_COUNT)
        span = duration
        if span is None:  # a count over the whole clip needs the clip length, to space the frames
            length = _untrimmed_length(source) if ignore_editlist else 0.0
            if not length:
                with contextlib.suppress(VideoError):
                    length = inspect(source).duration
            span = _clamp_float(length - start, 0.0, _MOTION_MAX_SPAN)
        sample_fps = count / span if span > 0 else None  # None: take consecutive frames
        max_frames = min(_MOTION_MAX_FRAMES, count)
        if span > _MOTION_MAX_DURATION and span / count >= _MOTION_SEEK_STEP:
            seek_span = span
        mode = f"count{count}"

    source = _source(source)
    nedit = "|nedit" if ignore_editlist else ""
    extra = (
        f"motion|{width}x{height}|{mode}|start{start:.3f}|"
        f"dur{'full' if duration is None else f'{duration:.3f}'}{nedit}"
    )

    def make() -> bytes:
        if seek_span is not None and _keyframe_gap(source) <= 2 * seek_span / max_frames:
            frames = _spaced_frames(
                ffmpeg,
                source,
                width,
                height,
                count=max_frames,
                start=start,
                span=seek_span,
                name=source.name,
                ignore_editlist=ignore_editlist,
            )
        else:
            frames = _motion_frames(
                ffmpeg,
                source,
                width,
                height,
                sample_fps=sample_fps,
                max_frames=max_frames,
                start=start,
                duration=duration,
                name=source.name,
                ignore_editlist=ignore_editlist,
            )
        return _pack(frames)

    variant = cache.get(
        source,
        width,
        height,
        "motion",
        make,
        extra=extra,
        store=store,
        version=VIDEO_VERSION,
    )
    return Motion(
        frames=_unpack(variant.data),
        width=width,
        height=height,
        fps=sample_fps,
        hit=variant.hit,
    )
