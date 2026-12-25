"""Tests of the video feature (_kit/video.py), from ha-integration-kit.

The metadata fixtures are synthetic ISO-BMFF / QuickTime box trees built here (no committed
binaries); the Live Photo one mirrors Apple's timed-metadata layout (a `mebx` sample description
whose `keys` table declares `com.apple.quicktime.still-image-time`, and a metadata sample carrying
that key). The ffmpeg tests (poster, transcode tiers, motion) make tiny clips with ffmpeg on the
fly (lavfi testsrc) and are skipped when ffmpeg is not installed; they inject the binary path, as
the integration injects Home Assistant's ffmpeg integration binary.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
import importlib
import io
from pathlib import Path
import shutil
import struct
import subprocess
from types import ModuleType
from typing import Any

# Home Assistant depends on Pillow, so it is always in a component's tests
from PIL import Image, ImageStat
import pytest

from .plugin import component_domain

_EPOCH = datetime(1904, 1, 1, tzinfo=UTC)
_STILL_KEY = "com.apple.quicktime.still-image-time"


def _video() -> ModuleType:
    return importlib.import_module(f"custom_components.{component_domain()}._kit.video")


def _variants() -> ModuleType:
    return importlib.import_module(f"custom_components.{component_domain()}._kit.variants")


# ---------------------------------------------------------------- box builders


def _box(btype: bytes, payload: bytes) -> bytes:
    return struct.pack(">I", 8 + len(payload)) + btype + payload


def _full(btype: bytes, body: bytes) -> bytes:
    return _box(btype, b"\x00\x00\x00\x00" + body)  # 1-byte version + 3-byte flags, all zero


def _ftyp(brand: bytes) -> bytes:
    return _box(b"ftyp", brand + b"\x00\x00\x00\x00" + brand)


def _mvhd(timescale: int, duration: int, creation: int) -> bytes:
    return _full(b"mvhd", struct.pack(">IIII", creation, 0, timescale, duration))


def _matrix(degrees: int, w: int, h: int) -> bytes:
    """The 3x3 display matrix for a quarter-turn (a,b,c,d in 16.16, translation in 16.16, w=1.0)."""
    unit = 0x10000
    a, b, c, d, x, y = {
        0: (unit, 0, 0, unit, 0, 0),
        90: (0, unit, -unit, 0, h, 0),
        180: (-unit, 0, 0, -unit, w, h),
        270: (0, -unit, unit, 0, 0, w),
    }[degrees]
    return struct.pack(">9i", a, b, 0, c, d, 0, x << 16, y << 16, 0x40000000)


def _tkhd(width: int, height: int, rotation: int = 0) -> bytes:
    # 40 bytes of header fields, the 36-byte matrix, then the 16.16 width/height (84 bytes total)
    wh = struct.pack(">II", width << 16, height << 16)
    return _box(b"tkhd", b"\x00" * 40 + _matrix(rotation, width, height) + wh)


def _hdlr(handler: bytes) -> bytes:
    return _box(b"hdlr", b"\x00" * 8 + handler + b"\x00" * 12)


def _mdhd(timescale: int, duration: int) -> bytes:
    return _full(b"mdhd", struct.pack(">IIII", 0, 0, timescale, duration))


def _stsd(entry: bytes) -> bytes:
    return _full(b"stsd", struct.pack(">I", 1) + entry)


def _video_stbl(codec: bytes) -> bytes:
    return _box(b"stbl", _stsd(_box(codec, b"\x00" * 8)))


def _video_trak(width: int, height: int, codec: bytes, rotation: int = 0) -> bytes:
    minf = _box(b"minf", _video_stbl(codec))
    mdia = _box(b"mdia", _mdhd(600, 1200) + _hdlr(b"vide") + minf)
    return _box(b"trak", _tkhd(width, height, rotation) + mdia)


def _keys(entries: dict[int, str]) -> bytes:
    """A mebx key table: each local key id -> its mdta key value."""
    boxes = b""
    for key_id, value in entries.items():
        keyd = _box(b"keyd", b"mdta" + value.encode())
        boxes += _box(struct.pack(">I", key_id), keyd)
    return _box(b"keys", boxes)


def _mebx(entries: dict[int, str]) -> bytes:
    return _box(b"mebx", b"\x00" * 8 + _keys(entries))  # 6 reserved + 2 data_reference_index


def _stts(pairs: list[tuple[int, int]]) -> bytes:
    body = struct.pack(">I", len(pairs)) + b"".join(struct.pack(">II", c, d) for c, d in pairs)
    return _full(b"stts", body)


def _stsz(sizes: list[int]) -> bytes:
    body = struct.pack(">II", 0, len(sizes)) + b"".join(struct.pack(">I", s) for s in sizes)
    return _full(b"stsz", body)


def _stsc(runs: list[tuple[int, int, int]]) -> bytes:
    body = struct.pack(">I", len(runs)) + b"".join(struct.pack(">III", *r) for r in runs)
    return _full(b"stsc", body)


def _stco(offsets: list[int]) -> bytes:
    body = struct.pack(">I", len(offsets)) + b"".join(struct.pack(">I", o) for o in offsets)
    return _full(b"stco", body)


def _elst(entries: list[tuple[int, int]]) -> bytes:
    """An edit list of v0 (segment_duration, media_time) entries at rate 1.0; media_time -1 marks an
    empty (dwell) edit."""
    body = struct.pack(">I", len(entries))
    for dur, media_time in entries:
        body += struct.pack(">Iihh", dur, media_time, 1, 0)  # rate 1.0 (int 1, frac 0)
    return _box(b"edts", _full(b"elst", body))


def _item(key_id: int, value: bytes) -> bytes:
    """A metadata sample item: size, key id, value (still-image-time's value is a 0xFF sentinel)."""
    return struct.pack(">II", 8 + len(value), key_id) + value


def _meta_trak(keys: dict[int, str], tables: bytes, timescale: int, edts: bytes = b"") -> bytes:
    stbl = _box(b"stbl", _stsd(_mebx(keys)) + tables)
    mdia = _box(b"mdia", _mdhd(timescale, 1200) + _hdlr(b"meta") + _box(b"minf", stbl))
    return _box(b"trak", _tkhd(0, 0) + edts + mdia)


def _write(path: Path, data: bytes) -> Path:
    path.write_bytes(data)
    return path


# ---------------------------------------------------------------- inspect


@pytest.mark.parametrize(
    ("brand", "codec", "width", "height", "content_type"),
    [
        (b"qt  ", b"avc1", 1920, 1080, "video/quicktime"),  # H.264 .mov
        (b"mp42", b"hvc1", 3840, 2160, "video/mp4"),  # HEVC .mp4
    ],
)
def test_inspect_reads_metadata(
    tmp_path: Path, brand: bytes, codec: bytes, width: int, height: int, content_type: str
) -> None:
    video = _video()
    creation = int((datetime(2024, 6, 15, 12, 0, tzinfo=UTC) - _EPOCH).total_seconds())
    moov = _box(b"moov", _mvhd(600, 1200, creation) + _video_trak(width, height, codec))
    src = _write(tmp_path / "clip.mov", _ftyp(brand) + moov)
    info = video.inspect(src)
    assert info.content_type == content_type
    assert info.brand == brand.decode()
    assert info.codec == codec.decode()
    assert (info.width, info.height) == (width, height)
    assert info.duration == pytest.approx(2.0)  # 1200 / 600
    assert info.created == datetime(2024, 6, 15, 12, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("degrees", "ew", "eh"),
    [(0, 1920, 1080), (90, 1080, 1920), (180, 1920, 1080), (270, 1080, 1920)],
)
def test_inspect_reads_rotation_and_swaps_the_display_shape(
    tmp_path: Path, degrees: int, ew: int, eh: int
) -> None:
    """The track-header matrix gives the rotation; a 90/270 turn swaps the reported shape."""
    video = _video()
    moov = _box(b"moov", _mvhd(600, 1200, 0) + _video_trak(1920, 1080, b"avc1", rotation=degrees))
    src = _write(tmp_path / "rot.mov", _ftyp(b"qt  ") + moov)
    info = video.inspect(src)
    assert info.rotation == degrees
    assert (info.width, info.height) == (ew, eh)


def test_inspect_refuses_a_non_video(tmp_path: Path) -> None:
    video = _video()
    src = _write(tmp_path / "notvideo.mov", b"this is not a video file at all")
    with pytest.raises(video.VideoError) as err:
        video.inspect(src)
    assert err.value.key == "video_unreadable"
    assert err.value.placeholders["name"] == "notvideo.mov"


def test_a_missing_source_and_a_bad_rate_are_video_errors(tmp_path: Path) -> None:
    """Every error of the deriving functions is a VideoError with a key (before ffmpeg runs: no
    ffmpeg needed here), not the cache's ImageError or a ValueError."""
    video = _video()
    cache = _variants().VariantCache(tmp_path / "cache", 1 << 20)
    gone = tmp_path / "gone.mov"
    calls = [
        lambda: video.poster(cache, gone, "ffmpeg", 96, 96),
        lambda: video.transcode(cache, gone, "ffmpeg", long_edge=480, crf=30),
        lambda: video.motion(cache, gone, "ffmpeg", width=96, height=96, count=3),
    ]
    for call in calls:
        with pytest.raises(video.VideoError) as err:
            call()
        assert err.value.key == "video_unreadable"
        assert err.value.placeholders["name"] == "gone.mov"
    src = _write(tmp_path / "clip.mov", b"x")
    with pytest.raises(video.VideoError) as err:
        video.transcode(cache, src, "ffmpeg", long_edge=480, crf=30, maxrate="1M")
    assert err.value.key == "video_transcode_failed"
    assert "1M" in err.value.placeholders["error"]


def test_inspect_refuses_oversize(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    video = _video()
    monkeypatch.setattr(video, "MAX_BYTES", 8)
    src = _write(tmp_path / "big.mov", _ftyp(b"qt  ") + b"padding past the tiny limit")
    with pytest.raises(video.VideoError) as err:
        video.inspect(src)
    assert err.value.key == "video_too_large"
    assert "limit" in err.value.placeholders


# ---------------------------------------------------------------- still_image_time


def _live_photo(tmp_path: Path, keys: dict[int, str], still_key_id: int | None) -> Path:
    """A .mov with a video track and a metadata track; its two samples are a dummy item and (when
    still_key_id is given) the still-image-time item, so the hero frame falls on sample index 1."""
    ftyp = _ftyp(b"qt  ")
    dummy = _item(99, b"\x00")
    still = _item(still_key_id, b"\xff") if still_key_id is not None else _item(98, b"\x00")
    mdat_payload = dummy + still
    mdat = _box(b"mdat", mdat_payload)
    chunk_offset = len(ftyp) + 8  # mdat header is 8 bytes; samples begin right after it
    tables = (
        _stts([(1, 300), (1, 300)])  # sample 0 at t=0, sample 1 at t=300 media units
        + _stsz([len(dummy), len(still)])
        + _stsc([(1, 2, 1)])  # both samples in chunk 1
        + _stco([chunk_offset])
    )
    meta = _meta_trak(keys, tables, timescale=600)
    moov = _box(b"moov", _mvhd(600, 1200, 0) + _video_trak(640, 480, b"avc1") + meta)
    return _write(tmp_path / "live.mov", ftyp + mdat + moov)


def _live_photo_elst(tmp_path: Path, dwell: int) -> Path:
    """The real iPhone layout: one metadata sample at media time 0, positioned on the movie timeline
    by a leading empty (dwell) edit of ``dwell`` movie units, then a 1-unit play edit."""
    ftyp = _ftyp(b"qt  ")
    still = _item(1, b"\xff")
    mdat = _box(b"mdat", still)
    chunk_offset = len(ftyp) + 8
    tables = _stts([(1, 1)]) + _stsz([len(still)]) + _stsc([(1, 1, 1)]) + _stco([chunk_offset])
    edts = _elst([(dwell, -1), (1, 0)])  # empty dwell, then the one sample plays
    meta = _meta_trak({1: _STILL_KEY}, tables, timescale=600, edts=edts)
    moov = _box(b"moov", _mvhd(600, 1200, 0) + _video_trak(640, 480, b"avc1") + meta)
    return _write(tmp_path / "live_elst.mov", ftyp + mdat + moov)


def test_still_image_time_reads_the_hero_frame(tmp_path: Path) -> None:
    video = _video()
    src = _live_photo(tmp_path, {1: _STILL_KEY}, still_key_id=1)
    assert video.still_image_time(src) == pytest.approx(0.5)  # 300 / 600


def test_still_image_time_reads_the_hero_frame_from_the_edit_list(tmp_path: Path) -> None:
    """A real iPhone Live Photo positions its single metadata sample with a leading empty (dwell)
    edit on the movie timeline, not a multi-sample stts run; the dwell is the hero time."""
    video = _video()
    src = _live_photo_elst(tmp_path, dwell=340)
    assert video.still_image_time(src) == pytest.approx(340 / 600)  # the dwell, on timescale 600


def test_still_image_time_is_none_for_a_plain_clip(tmp_path: Path) -> None:
    """A clip with no metadata track (only video) has no hero frame."""
    video = _video()
    moov = _box(b"moov", _mvhd(600, 1200, 0) + _video_trak(640, 480, b"avc1"))
    src = _write(tmp_path / "plain.mov", _ftyp(b"qt  ") + moov)
    assert video.still_image_time(src) is None


def test_still_image_time_is_none_for_an_unfamiliar_layout(tmp_path: Path) -> None:
    """A metadata track whose keys do not declare still-image-time is not guessed at."""
    video = _video()
    src = _live_photo(tmp_path, {1: "com.apple.quicktime.location.ISO6709"}, still_key_id=None)
    assert video.still_image_time(src) is None


_HUGE = 0xFFFFFFF0  # a count no table here holds


def _count(count: int, rest: bytes = b"") -> bytes:
    return struct.pack(">I", count) + rest


@pytest.mark.parametrize(
    ("table", "payload"),
    [
        (b"stts", _count(_HUGE, struct.pack(">II", 2, 300))),
        (b"stsz", struct.pack(">II", 0, _HUGE) + struct.pack(">II", 9, 9)),
        (b"stsz", struct.pack(">II", 9, _HUGE)),  # one size for all: no table to run out of
        (b"stsz", struct.pack(">II", 1 << 31, 2)),  # samples larger than the file
        (b"stsc", _count(_HUGE, struct.pack(">III", 1, 2, 1))),
        (b"stsc", _count(2, struct.pack(">IIIIII", 1, 2, 1, 1, 2, 1))),  # chunks not ascending
        (b"stco", _count(_HUGE, struct.pack(">I", 28))),
        (b"stco", _count(1, struct.pack(">I", _HUGE))),  # samples past the end of the file
        (b"co64", _count(_HUGE, struct.pack(">Q", 28))),
        (b"co64", _count(1, struct.pack(">Q", 2**64 - 1))),
        (b"elst", _count(_HUGE, struct.pack(">Iihh", 1200, 0, 1, 0))),
    ],
)
def test_a_table_that_does_not_fit_is_unreadable(
    tmp_path: Path, table: bytes, payload: bytes
) -> None:
    """A count or a size in a sample table that its box (or the file) cannot hold: no hero frame,
    without allocating for it, and the rest of the metadata still reads."""
    video = _video()
    ftyp, still = _ftyp(b"qt  "), _item(1, b"\xff")
    boxes = {
        b"stts": _stts([(2, 300)]),
        b"stsz": _stsz([len(still), len(still)]),
        b"stsc": _stsc([(1, 2, 1)]),
        b"stco": _stco([len(ftyp) + 8]),
    }
    edts = b""
    if table == b"elst":
        edts = _box(b"edts", _full(b"elst", payload))
    elif table == b"co64":
        boxes[b"stco"] = _full(b"co64", payload)
    else:
        boxes[table] = _full(table, payload)
    meta = _meta_trak({1: _STILL_KEY}, b"".join(boxes.values()), timescale=600, edts=edts)
    moov = _box(b"moov", _mvhd(600, 1200, 0) + _video_trak(640, 480, b"avc1") + meta)
    src = _write(tmp_path / "bad.mov", ftyp + _box(b"mdat", still + still) + moov)
    assert video.still_image_time(src) is None
    assert video.inspect(src).duration == pytest.approx(2.0)


@pytest.mark.parametrize(
    ("limits", "found"),
    [
        ({}, True),
        ({"_MAX_SAMPLES": 6, "_MAX_SAMPLE_BYTES": 54}, True),
        ({"_MAX_SAMPLES": 5}, False),
        ({"_MAX_SAMPLE_BYTES": 53}, False),
    ],
)
def test_the_tracks_share_one_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, limits: dict[str, int], found: bool
) -> None:
    """Many small tracks can name the same samples: the samples and bytes read are bounded for the
    file, not for each track. Here two tracks of three 9-byte samples; the second has the hero."""
    video = _video()
    for name, value in limits.items():
        monkeypatch.setattr(video, name, value)
    ftyp, dummy, still = _ftyp(b"qt  "), _item(99, b"\x00"), _item(1, b"\xff")
    start = len(ftyp) + 8
    traks = b"".join(
        _meta_trak(
            {1: _STILL_KEY},
            _stts([(3, 300)])
            + _full(b"stsz", struct.pack(">II", 9, 3))
            + _stsc([(1, 3, 1)])
            + _stco([offset]),
            timescale=600,
        )
        for offset in (start, start + 27)
    )
    mdat = _box(b"mdat", dummy * 5 + still)
    moov = _box(b"moov", _mvhd(600, 1200, 0) + _video_trak(640, 480, b"avc1") + traks)
    src = _write(tmp_path / "tracks.mov", ftyp + mdat + moov)
    assert video.still_image_time(src) == (pytest.approx(1.0) if found else None)


@pytest.mark.parametrize("version", [0, 1])
@pytest.mark.parametrize("media", ["mdhd", "stts", None])
def test_inspect_when_the_movie_header_does_not_say_the_duration(
    tmp_path: Path, version: int, media: str | None
) -> None:
    """A duration of all ones means unknown: the length is the video track's own, from its header
    or else its sample times, and 0 when none of them says."""

    def header(name: bytes, timescale: int, duration: int | None) -> bytes:
        fields = ">QQIQ" if version else ">IIII"
        unknown = 2 ** (64 if version else 32) - 1
        values = struct.pack(fields, 0, 0, timescale, unknown if duration is None else duration)
        return _box(name, bytes((version, 0, 0, 0)) + values)

    times = _stts([(4, 300)] if media == "stts" else [])
    stbl = _box(b"stbl", _stsd(_box(b"avc1", b"\x00" * 8)) + times)
    mdhd = header(b"mdhd", 600, 1200 if media == "mdhd" else None)
    mdia = _box(b"mdia", mdhd + _hdlr(b"vide") + _box(b"minf", stbl))
    moov = _box(b"moov", header(b"mvhd", 600, None) + _box(b"trak", _tkhd(640, 480) + mdia))
    src = _write(tmp_path / "unknown.mp4", _ftyp(b"mp42") + moov)
    assert _video().inspect(src).duration == pytest.approx(2.0 if media else 0.0)


def test_inspect_when_no_header_says_the_duration_and_the_samples_are_corrupt(
    tmp_path: Path,
) -> None:
    """Unknown, not unreadable: a table of a million times in a box that holds none."""
    unknown = 0xFFFFFFFF
    minf = _box(b"minf", _box(b"stbl", _stsd(_box(b"avc1", b"")) + _full(b"stts", _count(1000000))))
    mdia = _box(b"mdia", _mdhd(600, unknown) + _hdlr(b"vide") + minf)
    trak = _box(b"trak", _tkhd(64, 48) + mdia)
    moov = _box(b"moov", _mvhd(600, unknown, 0) + trak)
    info = _video().inspect(_write(tmp_path / "clip.mp4", _ftyp(b"mp42") + moov))
    assert (info.width, info.height, info.duration) == (64, 48, 0)


def test_the_search_for_the_moov_ends(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    video = _video()
    monkeypatch.setattr(video, "_MAX_BOXES", 10)
    moov = _box(b"moov", _mvhd(600, 600, 0) + _video_trak(64, 48, b"avc1"))
    near = _write(tmp_path / "near.mp4", _ftyp(b"mp42") + _box(b"free", b"") * 8 + moov)
    far = _write(tmp_path / "far.mp4", _ftyp(b"mp42") + _box(b"free", b"") * 9 + moov)
    assert video.inspect(near).duration == 1
    with pytest.raises(video.VideoError):
        video.inspect(far)


def test_a_run_of_equal_samples_is_read(tmp_path: Path) -> None:
    """One size for every sample (stsz without a table), over chunks of different lengths, with
    64-bit chunk offsets: the hero frame is the fourth sample, the first of the last chunk."""
    video = _video()
    ftyp, dummy, still = _ftyp(b"qt  "), _item(99, b"\x00"), _item(1, b"\xff")
    start, size = len(ftyp) + 8, len(still)
    offsets = [start, start + size, start + 3 * size]
    tables = (
        _stts([(4, 150)])
        + _full(b"stsz", struct.pack(">II", size, 4))
        + _stsc([(1, 1, 1), (2, 2, 1), (3, 1, 1)])
        + _full(b"co64", _count(3, struct.pack(">3Q", *offsets)))
    )
    meta = _meta_trak({1: _STILL_KEY}, tables, timescale=600)
    moov = _box(b"moov", _mvhd(600, 1200, 0) + _video_trak(640, 480, b"avc1") + meta)
    src = _write(tmp_path / "equal.mov", ftyp + _box(b"mdat", dummy * 3 + still) + moov)
    assert video.still_image_time(src) == pytest.approx(450 / 600)


# ---------------------------------------------------------------- ffmpeg: poster, transcode, motion


def _ffmpeg() -> str:
    binary = shutil.which("ffmpeg")
    if binary is None:
        pytest.skip("ffmpeg is not installed")
    return binary


def _clip(path: Path, *, size: str = "320x240", seconds: int = 1, rate: int | str = 15) -> Path:
    """A tiny real H.264/MP4 test clip (ffmpeg's lavfi testsrc), so the ffmpeg outputs run on a
    genuine decode without any committed binary."""
    subprocess.run(
        [
            _ffmpeg(), "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", f"testsrc=duration={seconds}:size={size}:rate={rate}",
            "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", str(path),
        ],
        check=True,
    )  # fmt: skip
    return path


def _is_baseline_jpeg(data: bytes) -> bool:
    """Whether ``data`` is a baseline JPEG (SOF0), not a progressive one (SOF2): small displays
    such as ESPHome decode only baseline."""
    if data[:2] != b"\xff\xd8":
        return False
    i, sof = 2, None
    while i + 1 < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        i += 2
        if marker == 0xDA:  # start of scan: headers are done
            break
        if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7 or marker == 0xFF:
            continue
        if i + 2 > len(data):
            break
        length = int.from_bytes(data[i : i + 2], "big")
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):  # a start-of-frame marker
            sof = marker
        i += length
    return sof == 0xC0


def _atom_order(data: bytes) -> list[bytes]:
    """The top-level atom types of an MP4, in file order (to check faststart: moov before mdat)."""
    out: list[bytes] = []
    i, n = 0, len(data)
    while i + 8 <= n:
        size = int.from_bytes(data[i : i + 4], "big")
        out.append(data[i + 4 : i + 8])
        if size == 1:
            size = int.from_bytes(data[i + 8 : i + 16], "big")
        elif size == 0:
            break
        if size < 8:
            break
        i += size
    return out


def _jpeg_size(data: bytes) -> tuple[int, int]:
    with Image.open(io.BytesIO(data)) as im:
        assert im.format == "JPEG"
        return im.size


def test_poster_returns_a_baseline_jpeg_at_the_requested_size(tmp_path: Path) -> None:
    """poster() renders a still at the requested size, a baseline JPEG, and caches it: a second
    call for the same key is a hit without a fresh transcode."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    first = video.poster(cache, src, _ffmpeg(), 96, 96)
    assert first.hit is False
    assert _is_baseline_jpeg(first.data)
    assert _jpeg_size(first.data) == (96, 96)
    second = video.poster(cache, src, _ffmpeg(), 96, 96)
    assert (second.hit, second.key, second.data) == (True, first.key, first.data)


@pytest.mark.parametrize("size", [(101, 75), (100, 75), (101, 76), (1, 1)])
def test_stills_have_exactly_the_size_asked_for(tmp_path: Path, size: tuple[int, int]) -> None:
    """Odd sizes too: ffmpeg rounds a crop of a 4:2:0 video down to even numbers by default."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    poster = video.poster(cache, src, _ffmpeg(), *size)
    assert _is_baseline_jpeg(poster.data)
    assert _jpeg_size(poster.data) == size


def test_motion_frames_have_exactly_the_size_asked_for(tmp_path: Path) -> None:
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    run = video.motion(cache, src, _ffmpeg(), width=101, height=75, count=2)
    assert {_jpeg_size(run.frame(i)) for i in range(run.count)} == {(101, 75)}


def test_poster_contain_keeps_the_shape_the_video_is_shown_in(tmp_path: Path) -> None:
    """Fitted inside the size, scaled up too, as render() does with a picture; a clip stored
    lying down and shown upright comes out upright."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")  # 320 x 240
    upright = tmp_path / "upright.mp4"
    subprocess.run(
        [
            _ffmpeg(), "-hide_banner", "-loglevel", "error", "-y",
            "-display_rotation", "90", "-i", str(src), "-c", "copy", str(upright),
        ],
        check=True,
    )  # fmt: skip

    def size(source: Path, *box: int) -> tuple[int, int]:
        return _jpeg_size(video.poster(cache, source, _ffmpeg(), *box, fit="contain").data)

    assert size(src, 100, 100) == (100, 75)
    assert size(src, 640, 640) == (640, 480)
    assert size(upright, 100, 100) == (75, 100)
    cover = video.poster(cache, src, _ffmpeg(), 100, 100)
    assert _jpeg_size(cover.data) == (100, 100)  # an entry of its own
    with pytest.raises(video.VideoError) as err:
        video.poster(cache, src, _ffmpeg(), 100, 100, fit="stretch")
    assert err.value.key == "video_invalid_fit"
    assert err.value.placeholders == {"fit": "stretch", "allowed": "cover, contain"}


def test_stills_of_pixels_that_are_not_square(tmp_path: Path) -> None:
    """A widescreen DVD stores 720 x 576 and is shown at 16:9: contain has that shape, and cover
    cuts from it."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = tmp_path / "wide.mp4"
    subprocess.run(
        [
            _ffmpeg(), "-hide_banner", "-loglevel", "error", "-y",
            # the outer quarters of the width black, the middle half white
            "-f", "lavfi", "-i", "color=black:size=720x576:rate=5:duration=1",
            "-vf", "drawbox=x=180:w=360:h=576:color=white:t=fill,setsar=64/45",
            "-pix_fmt", "yuv420p", str(src),
        ],
        check=True,
    )  # fmt: skip
    assert (video.inspect(src).width, video.inspect(src).height) == (1024, 576)
    whole = video.poster(cache, src, _ffmpeg(), 1280, 1280, "contain")
    assert _jpeg_size(whole.data) == (1280, 720)
    # a square is 576 of the 1024 shown: 32 of black on each side of the 512 of white
    square = video.poster(cache, src, _ffmpeg(), 576, 576)
    assert _jpeg_size(square.data) == (576, 576)
    row = Image.open(io.BytesIO(square.data)).convert("L").crop((0, 288, 576, 289))
    assert abs(sum(v > 128 for v in row.tobytes()) - 512) <= 4


def test_a_missing_or_unusable_ffmpeg_is_a_video_error(tmp_path: Path) -> None:
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _write(tmp_path / "clip.mp4", b"x")
    for binary in (tmp_path / "none" / "ffmpeg", _write(tmp_path / "ffmpeg", b"not a program")):
        with pytest.raises(video.VideoError) as err:
            video.poster(cache, src, str(binary), 100, 100, at=0)
        assert err.value.key == "video_transcode_failed"
        assert err.value.placeholders["error"].startswith("ffmpeg: ")
        assert str(tmp_path) not in str(err.value.placeholders)


def test_errors_name_the_file_not_its_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Users see the errors: where the files are on the host is not for them."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    (tmp_path / "my clips").mkdir()
    src = _write(tmp_path / "my clips" / "clip.mov", b"not a video")

    def error(call: Callable[[], object]) -> str:
        with pytest.raises(video.VideoError) as err:
            call()
        assert err.value.placeholders["name"] == "clip.mov"
        text: str = err.value.placeholders["error"]
        assert text
        assert str(tmp_path) not in text
        return text

    ffmpeg = _ffmpeg()
    assert "clip.mov" in error(lambda: video.poster(cache, src, ffmpeg, 64, 64, at=0))
    error(lambda: video.transcode_tier(cache, src, ffmpeg, "720p"))
    error(lambda: video.motion(cache, src, ffmpeg, width=64, height=64, count=2))
    error(lambda: video.inspect(tmp_path / "my clips" / "gone" / "clip.mov"))

    def refused(*_: object, **__: object) -> None:
        raise PermissionError(13, "Permission denied", str(src))

    monkeypatch.setattr(Path, "open", refused)
    assert "Permission denied" in error(lambda: video.inspect(src))


def test_poster_defaults_to_the_hero_frame_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """at defaults to still_image_time() when the clip has one: the poster is the one taken with
    an explicit at=<hero time> (same key, a cache hit), not the one at the clip midpoint."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    monkeypatch.setattr(video, "still_image_time", lambda _p: 0.25)
    hero = video.poster(cache, src, _ffmpeg(), 64, 64)
    at_hero = video.poster(cache, src, _ffmpeg(), 64, 64, at=0.25)
    assert (at_hero.key, at_hero.hit) == (hero.key, True)  # the time is in the cache key
    midpoint = video.poster(cache, src, _ffmpeg(), 64, 64, at=0.5)
    assert midpoint.key != hero.key
    assert _jpeg_size(hero.data) == (64, 64)


def test_ignore_editlist_is_a_distinct_full_range_variant(tmp_path: Path) -> None:
    """The editor's full-range poster/motion (``ignore_editlist``, grabbing on the media timeline so
    a trimmed clip's whole range is reachable) are kept apart in the cache from the edit-list-
    honouring grid variants, so the two views of one clip never collide."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _clip(tmp_path / "clip.mp4")
    honour = video.poster(cache, src, _ffmpeg(), 64, 64, at=0.25)
    ignore = video.poster(cache, src, _ffmpeg(), 64, 64, at=0.25, ignore_editlist=True)
    assert honour.key != ignore.key  # the flag is folded into the cache key
    assert _is_baseline_jpeg(ignore.data)
    assert _jpeg_size(ignore.data) == (64, 64)
    m = video.motion(cache, src, _ffmpeg(), width=48, height=48, count=3, ignore_editlist=True)
    assert m.count == 3
    assert _is_baseline_jpeg(m.frame(0))


def test_poster_time_is_the_start_when_the_duration_cannot_be_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No at, no hero frame and a file whose duration cannot be read: the still is taken at 0."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _write(tmp_path / "clip.mov", b"not a readable video")
    times: list[float] = []

    def still(ffmpeg: str, source: Path, at: float, *args: object, **kwargs: object) -> bytes:
        times.append(at)
        return b"\xff\xd8\xff\xd9"

    monkeypatch.setattr(video, "_still_jpeg", still)
    video.poster(cache, src, "ffmpeg", 64, 64, store=False)
    assert times == [0.0]


def test_ffmpeg_failing_is_a_transcode_failed_error(tmp_path: Path) -> None:
    """ffmpeg exiting non-zero is video_transcode_failed naming the file and quoting its stderr,
    never a raw CalledProcessError."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _write(tmp_path / "clip.mov", b"x")
    failing = tmp_path / "ffmpeg"
    failing.write_text("#!/bin/sh\necho 'broken input' >&2\nexit 1\n")
    failing.chmod(0o755)
    with pytest.raises(video.VideoError) as err:
        video.poster(cache, src, str(failing), 64, 64, at=0)
    assert err.value.key == "video_transcode_failed"
    assert err.value.placeholders == {"name": "clip.mov", "error": "broken input"}


def test_ffmpeg_timing_out_is_a_transcode_failed_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """ffmpeg running past its timeout is video_transcode_failed, never a raw TimeoutExpired."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _write(tmp_path / "clip.mov", b"x")

    def too_slow(args: list[str], **kwargs: object) -> None:
        raise subprocess.TimeoutExpired(args, kwargs["timeout"])  # type: ignore[arg-type]

    monkeypatch.setattr(video.subprocess, "run", too_slow)
    with pytest.raises(video.VideoError) as err:
        video.poster(cache, src, "ffmpeg", 64, 64, at=0)
    assert err.value.key == "video_transcode_failed"
    assert err.value.placeholders == {"name": "clip.mov", "error": "ffmpeg timed out"}


def test_poster_invalid_size_is_a_video_error(tmp_path: Path) -> None:
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    with pytest.raises(video.VideoError) as err:
        video.poster(cache, src, _ffmpeg(), 0, 64)
    assert err.value.key == "video_invalid_size"


@pytest.mark.parametrize(
    ("size", "tier", "shown"),
    [("1920x1080", "720p", (1280, 720)), ("1080x1920", "540p", (540, 960))],
)
def test_transcode_tier_is_faststart_h264_mp4(
    tmp_path: Path, size: str, tier: str, shown: tuple[int, int]
) -> None:
    """transcode_tier() at a preset produces a faststart H.264/MP4 (moov before mdat),
    bounded to the preset's long edge (never upscaled), with even dimensions, and caches it."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _clip(tmp_path / "clip.mp4", size=size, seconds=1, rate=10)
    out = video.transcode_tier(cache, src, _ffmpeg(), tier)
    assert out.hit is False
    order = _atom_order(out.data)
    assert b"moov" in order
    assert b"mdat" in order
    assert order.index(b"moov") < order.index(b"mdat")  # faststart
    mp4 = tmp_path / "out.mp4"
    mp4.write_bytes(out.data)
    info = video.inspect(mp4)
    assert info.content_type == "video/mp4"
    assert info.codec == "avc1"  # H.264
    assert (info.width, info.height) == shown  # the standard size, portrait too
    assert video.transcode_tier(cache, src, _ffmpeg(), tier).hit is True  # cached


def test_transcode_is_parameterized_and_keyed_by_its_settings(tmp_path: Path) -> None:
    """transcode() takes a free long edge and CRF (not a fixed menu); the size, quality and bitrate
    cap are all in the key, so different settings never collide and each is cached on its own."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _clip(tmp_path / "clip.mp4", size="1280x720", seconds=1, rate=10)
    small = video.transcode(cache, src, _ffmpeg(), long_edge=320, crf=28)
    assert small.hit is False
    mp4 = tmp_path / "small.mp4"
    mp4.write_bytes(small.data)
    info = video.inspect(mp4)
    assert max(info.width, info.height) == 320  # scaled to the requested long edge
    assert video.transcode(cache, src, _ffmpeg(), long_edge=320, crf=28).hit is True  # cached
    # a different long edge, CRF or cap is a different key (no collision)
    assert video.transcode(cache, src, _ffmpeg(), long_edge=480, crf=28).key != small.key
    assert video.transcode(cache, src, _ffmpeg(), long_edge=320, crf=23).key != small.key
    capped = video.transcode(cache, src, _ffmpeg(), long_edge=320, crf=28, maxrate="500k")
    assert capped.key != small.key


def test_transcode_does_not_scale_up(tmp_path: Path) -> None:
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    for size, edge, shown in (
        ("320x240", 1080, (320, 240)),
        ("240x320", 200, (150, 200)),
    ):
        src = _clip(tmp_path / f"{size}.mp4", size=size)
        out = video.transcode(cache, src, _ffmpeg(), long_edge=edge, crf=30)
        info = video.inspect(_write(tmp_path / f"{size}-{edge}.mp4", out.data))
        assert (info.width, info.height) == shown


def test_transcode_clamps_long_edge_and_crf_to_cost_guards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """long_edge and crf are clamped to generic cost guards, so an out-of-range number lands on the
    same cache key as the clamped value — a guard on the key space, not a free dimension."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    monkeypatch.setattr(video, "_mp4", lambda *a, **k: b"\xff\xd8\xff\xd9")  # key only, no encode
    huge = video.transcode(cache, src, _ffmpeg(), long_edge=10_000, crf=200, store=False)
    at_max = video.transcode(
        cache, src, _ffmpeg(), long_edge=video._MAX_EDGE, crf=video._MAX_CRF, store=False
    )
    assert huge.key == at_max.key
    tiny = video.transcode(cache, src, _ffmpeg(), long_edge=1, crf=-5, store=False)
    at_min = video.transcode(
        cache, src, _ffmpeg(), long_edge=video._MIN_EDGE, crf=video._MIN_CRF, store=False
    )
    assert tiny.key == at_min.key


def test_transcode_tier_presets_and_unknown_tier(tmp_path: Path) -> None:
    """TIERS are the standard sizes; transcode_tier with a name not in it is a video_invalid_tier,
    never an arbitrary transcode."""
    video, variants = _video(), _variants()
    assert {name: t.long_edge for name, t in video.TIERS.items()} == {
        "540p": 960,
        "720p": 1280,
        "1080p": 1920,
    }
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    with pytest.raises(video.VideoError) as err:
        video.transcode_tier(cache, src, _ffmpeg(), "full")
    assert err.value.key == "video_invalid_tier"


def test_motion_fps_mode_is_a_real_time_loop(tmp_path: Path) -> None:
    """motion(fps=...) samples at that rate over the window: baseline-JPEG frames at the requested
    size, each addressable, cached as one unit; the effective fps is what was asked, and a 1 s clip
    at 8 fps gives 8 frames."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _clip(tmp_path / "clip.mp4", size="320x240", seconds=1, rate=15)
    m = video.motion(cache, src, _ffmpeg(), width=120, height=120, fps=8)
    assert (m.width, m.height) == (120, 120)
    assert m.fps == 8
    assert m.count == 8  # fps x duration: 8 x 1 s
    for index in range(m.count):
        frame = m.frame(index)
        assert frame == m.frames[index]  # addressable one at a time
        assert _is_baseline_jpeg(frame)
        assert _jpeg_size(frame) == (120, 120)  # the caller's size, not a fixed widget size
    assert video.motion(cache, src, _ffmpeg(), width=120, height=120, fps=8).hit is True


def test_motion_count_mode_is_an_evenly_spaced_filmstrip(tmp_path: Path) -> None:
    """motion(count=N) returns exactly N frames spaced across the clip, at the requested size,
    cached as one unit; a different count is a fresh (distinct-key) sequence."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _clip(tmp_path / "clip.mp4", size="320x240", seconds=2, rate=12)
    m = video.motion(cache, src, _ffmpeg(), width=96, height=64, count=5)
    assert m.count == 5  # exactly the requested number of frames
    assert (m.width, m.height) == (96, 64)
    assert all(_jpeg_size(f) == (96, 64) and _is_baseline_jpeg(f) for f in m.frames)
    assert video.motion(cache, src, _ffmpeg(), width=96, height=64, count=5).hit is True  # cached
    other = video.motion(cache, src, _ffmpeg(), width=96, height=64, count=6)
    assert (other.count, other.hit) == (6, False)  # a different count: a different key


def _brightening_clip(
    path: Path, seconds: int, *, sound: int = 0, gop: int = 10, only: str = "1"
) -> Path:
    """A clip that brightens evenly from black to white, so a frame's brightness is its time. It
    has 5 frames a second, of which ``only`` (an ffmpeg expression) keeps some, and a keyframe every
    ``gop`` frames. With ``sound``, a silent audio track that many seconds long."""
    audio = ["-f", "lavfi", "-t", str(sound), "-i", "anullsrc=r=8000:cl=mono"] if sound else []
    source = f"color=black:size=64x48:rate=5:duration={seconds},format=gray"
    source += f",geq=lum=255*T/{seconds},select='{only}'"
    subprocess.run(
        [
            _ffmpeg(), "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", source, *audio, "-fps_mode", "vfr", "-g", str(gop),
            "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", str(path),
        ],
        check=True,
    )  # fmt: skip
    return path


def _remux(src: Path, target: Path, *options: str, seek: float = 0) -> Path:
    """The clip's streams as they are, in another file."""
    args = [_ffmpeg(), "-loglevel", "error", "-ss", str(seek), "-i", str(src), "-c", "copy"]
    subprocess.run([*args, *options, str(target)], check=True)
    return target


def _times(motion: Any, seconds: int) -> list[float]:
    """When each frame of a run from a ``_brightening_clip`` was taken, by its brightness."""
    times = []
    for frame in motion.frames:
        with Image.open(io.BytesIO(frame)) as im:
            times.append(ImageStat.Stat(im.convert("L")).mean[0] / 255 * seconds)
    return times


@pytest.mark.parametrize("count", [8, 50])  # a frame every 10 s, and every 1.6 s
@pytest.mark.parametrize("duration", [None, 80])
def test_motion_count_mode_spans_a_long_clip(
    tmp_path: Path, count: int, duration: float | None
) -> None:
    """A filmstrip covers the whole of a clip longer than 30 s, evenly: each frame is from the
    middle of its part of the clip."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _brightening_clip(tmp_path / "long.mp4", 80)
    m = video.motion(cache, src, _ffmpeg(), width=64, height=48, count=count, duration=duration)
    assert m.count == count
    assert m.fps == pytest.approx(count / 80, rel=0.01)
    step = 80 / count
    assert _times(m, 80) == pytest.approx([(i + 0.5) * step for i in range(count)], abs=1)
    assert all(_jpeg_size(f) == (64, 48) and _is_baseline_jpeg(f) for f in m.frames)


def test_motion_count_mode_takes_a_window_of_a_long_clip(tmp_path: Path) -> None:
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _brightening_clip(tmp_path / "long.mp4", 80)
    m = video.motion(cache, src, _ffmpeg(), width=64, height=48, count=4, start=20, duration=40)
    assert _times(m, 80) == pytest.approx([25, 35, 45, 55], abs=1)


def test_motion_count_mode_ends_with_the_picture(tmp_path: Path) -> None:
    """Sound that goes on after the last frame: the frames there are, not an error."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _brightening_clip(tmp_path / "sound.mp4", 40, sound=80)
    m = video.motion(cache, src, _ffmpeg(), width=64, height=48, count=8)
    assert _times(m, 40) == pytest.approx([5, 15, 25, 35], abs=1)


@pytest.mark.parametrize(("gop", "media_start"), [(75, 15), (1000, 0)])
def test_motion_count_mode_of_a_long_trimmed_clip(
    tmp_path: Path, gop: int, media_start: int
) -> None:
    """A clip whose edit list hides its start (from the keyframe before the cut at 25 s): the
    filmstrip covers what is shown, and with ignore_editlist the whole of it."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    whole = _brightening_clip(tmp_path / "whole.mp4", 80, gop=gop)
    src = _remux(whole, tmp_path / "trimmed.mp4", seek=25)
    assert video.inspect(src).duration == pytest.approx(55, abs=1)
    for hidden, first in ((False, 25), (True, media_start)):
        m = video.motion(
            cache, src, _ffmpeg(), width=64, height=48, count=5, ignore_editlist=hidden
        )
        step = (80 - first) / 5
        assert _times(m, 80) == pytest.approx([first + (i + 0.5) * step for i in range(5)], abs=1)


@pytest.mark.parametrize(
    ("kind", "duration", "times"),
    [
        ("mkv", 160, [10, 30, 50, 70]),
        ("fragmented", 160, [10, 30, 50, 70]),
        ("all ones", None, [5, 15, 25, 35, 45, 55, 65, 75]),
        ("all ones", 160, [10, 30, 50, 70]),
        ("mkv", 10_000, [0]),  # a window so long that the first of the 8 is past the end
    ],
)
def test_motion_count_mode_of_a_clip_that_does_not_say_its_length(
    tmp_path: Path, kind: str, duration: float | None, times: list[float]
) -> None:
    """The picture ends before the window, and the file does not say so (or not where the kit reads
    it): the frames up to there."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _brightening_clip(tmp_path / "clip.mp4", 80)
    if kind == "mkv":
        src = _remux(src, tmp_path / "clip.mkv")
    elif kind == "fragmented":
        src = _remux(src, tmp_path / "f.mp4", "-movflags", "frag_keyframe+empty_moov")
    else:
        data = bytearray(src.read_bytes())
        for box, at in ((b"mvhd", 20), (b"tkhd", 24), (b"mdhd", 20)):  # from the box's type
            i = data.index(box)
            data[i + at : i + at + 4] = b"\xff" * 4
        src.write_bytes(data)
    m = video.motion(cache, src, _ffmpeg(), width=64, height=48, count=8, duration=duration)
    assert _times(m, 80) == pytest.approx(times, abs=1)


@pytest.mark.parametrize("count", [16, 48])  # each frame sought, and one run
def test_motion_count_mode_shows_the_frame_on_show(tmp_path: Path, count: int) -> None:
    """A picture held from 20 to 60 s (a variable frame rate): the held frame, not the next one."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _brightening_clip(tmp_path / "held.mp4", 80, only="lte(t,20)+gte(t,60)")
    m = video.motion(cache, src, _ffmpeg(), width=64, height=48, count=count)
    middles = [(i + 0.5) * 80 / count for i in range(count)]
    assert _times(m, 80) == pytest.approx([20 if 20 < t < 60 else t for t in middles], abs=1)


@pytest.mark.parametrize(("gop", "runs"), [(10, 8), (1000, 1)])
def test_motion_count_mode_decodes_once_when_keyframes_are_far_apart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, gop: int, runs: int
) -> None:
    """A seek decodes from the keyframe before it: with one keyframe in the clip, 8 seeks would
    decode it four times over."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _brightening_clip(tmp_path / "clip.mp4", 80, gop=gop)
    run, calls = video._run, 0

    def counted(*args: Any, **kwargs: Any) -> bytes:
        nonlocal calls
        calls += 1
        data: bytes = run(*args, **kwargs)
        return data

    monkeypatch.setattr(video, "_run", counted)
    m = video.motion(cache, src, _ffmpeg(), width=64, height=48, count=8)
    assert _times(m, 80) == pytest.approx([5, 15, 25, 35, 45, 55, 65, 75], abs=1)
    assert calls == runs


@pytest.mark.parametrize(
    ("error", "frames"),
    [("Nothing was written, because a stream received no packets.", 1), ("Input/output error", 0)],
)
def test_motion_count_mode_hides_no_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, error: str, frames: int
) -> None:
    """ffmpeg finding no frame at the second time is the end of the picture; failing otherwise is
    an error, also with a frame there already."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _write(tmp_path / "clip.mov", b"x")
    calls = 0

    def second_fails(args: list[str], *, name: str, timeout: float) -> bytes:
        nonlocal calls
        calls += 1
        if calls == 1:
            return b"\xff\xd8\xff\xd9"
        raise video.VideoError("video_transcode_failed", name=name, error=error)

    monkeypatch.setattr(video, "_run", second_fails)
    if frames:
        m = video.motion(cache, src, "ffmpeg", width=64, height=64, count=8, duration=80)
        assert m.count == frames
    else:
        with pytest.raises(video.VideoError) as err:
            video.motion(cache, src, "ffmpeg", width=64, height=64, count=8, duration=80)
        assert err.value.placeholders["error"] == error


def test_motion_count_mode_reads_a_long_last_frame(tmp_path: Path) -> None:
    """A last frame shown for longer than the frames are apart (a slide show, a screen recording)
    is in the filmstrip for as long as it is shown."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _clip(tmp_path / "slides.mp4", size="64x48", seconds=80, rate="1/20")
    m = video.motion(cache, src, _ffmpeg(), width=64, height=48, count=16)
    assert m.count == 16


def test_motion_count_mode_of_a_long_clip_has_one_time_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A frame each its own ffmpeg run: together they stay within the one timeout of a run."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _write(tmp_path / "clip.mov", b"x")
    now = 0.0
    limits: list[float] = []

    def slow(args: list[str], *, name: str, timeout: float) -> bytes:
        nonlocal now
        limits.append(timeout)
        if timeout < 250:
            raise video.VideoError("video_transcode_failed", name=name, error="ffmpeg timed out")
        now += 250
        return b"\xff\xd8\xff\xd9"

    monkeypatch.setattr(video, "_run", slow)
    monkeypatch.setattr(video.time, "monotonic", lambda: now)
    with pytest.raises(video.VideoError) as err:
        video.motion(cache, src, "ffmpeg", width=64, height=64, count=8, duration=80)
    assert err.value.key == "video_transcode_failed"
    assert limits == [600, 350, 100]


def test_motion_requires_exactly_one_of_fps_or_count(tmp_path: Path) -> None:
    """Giving both fps and count, or neither, is a video_invalid_motion (a caller error)."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    for kwargs in ({}, {"fps": 8, "count": 5}):
        with pytest.raises(video.VideoError) as err:
            video.motion(cache, src, _ffmpeg(), width=64, height=64, **kwargs)  # type: ignore[arg-type]
        assert err.value.key == "video_invalid_motion"


def test_motion_refuses_a_rate_or_window_that_is_not_positive(tmp_path: Path) -> None:
    """fps and duration must be positive (after the clamp): zero or less is video_invalid_motion,
    before ffmpeg runs or the source is read."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = tmp_path / "clip.mov"
    for kwargs in (
        {"fps": 0},
        {"fps": -2},
        {"fps": 8, "duration": 0},
        {"count": 3, "duration": -1},
    ):
        with pytest.raises(video.VideoError) as err:
            video.motion(cache, src, "ffmpeg", width=64, height=64, **kwargs)  # type: ignore[arg-type]
        assert err.value.key == "video_invalid_motion"


def test_motion_samples_its_window_and_at_most_300_frames(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """start/duration are the window ffmpeg is given, and the frames asked for follow from fps x
    duration, capped at _MOTION_MAX_FRAMES (300) however long the window or high the rate."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _write(tmp_path / "clip.mov", b"x")
    asked: list[dict[str, object]] = []

    def frames(*args: object, **kwargs: object) -> list[bytes]:
        asked.append(kwargs)
        return [b"\xff\xd8\xff\xd9"]

    monkeypatch.setattr(video, "_motion_frames", frames)
    video.motion(cache, src, "ffmpeg", width=64, height=64, fps=8, start=0.5, duration=0.5)
    video.motion(cache, src, "ffmpeg", width=64, height=64, fps=30, duration=30)
    video.motion(cache, src, "ffmpeg", width=64, height=64, fps=30)
    video.motion(cache, src, "ffmpeg", width=64, height=64, fps=1, duration=80)
    window = [(a["start"], a["duration"], a["max_frames"]) for a in asked]
    assert window == [
        (0.5, 0.5, 4),
        (0.0, 30.0, 300),
        (0.0, None, 300),
        (0.0, 30.0, 30),  # a loop's window is at most 30 s
    ]
    assert video._MOTION_MAX_FRAMES == 300


def test_motion_clamps_size_and_rate_to_cost_guards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """width/height and fps are clamped to generic ceilings, so an out-of-range number is capped to
    the guard value (a cost guard, not free geometry)."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    monkeypatch.setattr(video, "_motion_frames", lambda *a, **k: [b"\xff\xd8\xff\xd9"])
    m = video.motion(cache, src, _ffmpeg(), width=9999, height=9999, fps=999, store=False)
    assert (m.width, m.height) == (video._MOTION_MAX_SIDE, video._MOTION_MAX_SIDE)
    assert m.fps == video._MOTION_MAX_FPS


def test_video_version_ages_out_only_video_variants(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bumping VIDEO_VERSION gives video outputs a new key (the old ones age out of the LRU) while
    an imaging-style variant in the same cache (version "1") keeps its key and stays a hit."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _clip(tmp_path / "clip.mp4")
    # an imaging-style producer's entry in the same cache (its own version, as imaging.VERSION is)
    image = cache.get(src, 10, 10, "cover", lambda: b"\xff\xd8image", version="1")
    assert image.hit is False
    before = video.poster(cache, src, _ffmpeg(), 64, 64)  # a video variant at VIDEO_VERSION

    monkeypatch.setattr(video, "VIDEO_VERSION", "next")  # the video producer bumps its version
    after = video.poster(cache, src, _ffmpeg(), 64, 64)
    assert after.key != before.key  # the video variant moved to a new key (the old one ages out)
    assert after.hit is False
    # the imaging variant's key is unchanged and still a hit: untouched by the video bump
    again = cache.get(src, 10, 10, "cover", lambda: b"\xff\xd8image", version="1")
    assert (again.key, again.hit) == (image.key, True)
