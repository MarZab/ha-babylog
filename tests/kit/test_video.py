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

from datetime import UTC, datetime
import importlib
import io
from pathlib import Path
import shutil
import struct
import subprocess
from types import ModuleType

from PIL import Image  # Home Assistant depends on Pillow, so it is always in a component's tests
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


# ---------------------------------------------------------------- ffmpeg: poster, transcode, motion


def _ffmpeg() -> str:
    binary = shutil.which("ffmpeg")
    if binary is None:
        pytest.skip("ffmpeg is not installed")
    return binary


def _clip(path: Path, *, size: str = "320x240", seconds: int = 1, rate: int = 15) -> Path:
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


def test_transcode_tier_is_faststart_h264_mp4(tmp_path: Path) -> None:
    """transcode_tier() at a shared preset produces a faststart H.264/MP4 (moov before mdat),
    bounded to the preset's long edge (never upscaled), with even dimensions, and caches it."""
    video, variants = _video(), _variants()
    cache = variants.VariantCache(tmp_path / "cache", 1 << 22)
    src = _clip(tmp_path / "clip.mp4", size="1920x1080", seconds=1, rate=10)
    tier = "preview"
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
    assert max(info.width, info.height) == video.TIERS[tier].long_edge  # bounded to the preset
    assert info.width % 2 == 0  # yuv420p needs even dimensions
    assert info.height % 2 == 0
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
    """TIERS is the shared preview/full preset menu; transcode_tier with a name not in it is a
    video_invalid_tier, never an arbitrary transcode."""
    video, variants = _video(), _variants()
    assert set(video.TIERS) == {"preview", "full"}
    assert video.TIERS["preview"].long_edge == 480
    assert video.TIERS["full"].long_edge == 1080
    cache = variants.VariantCache(tmp_path / "cache", 1 << 20)
    src = _clip(tmp_path / "clip.mp4")
    with pytest.raises(video.VideoError) as err:
        video.transcode_tier(cache, src, _ffmpeg(), "720p")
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
    window = [(a["start"], a["duration"], a["max_frames"]) for a in asked]
    assert window == [(0.5, 0.5, 4), (0.0, 30.0, 300), (0.0, None, 300)]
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

    monkeypatch.setattr(video, "VIDEO_VERSION", "video2")  # the video producer bumps its version
    after = video.poster(cache, src, _ffmpeg(), 64, 64)
    assert after.key != before.key  # the video variant moved to a new key (the old one ages out)
    assert after.hit is False
    # the imaging variant's key is unchanged and still a hit: untouched by the video bump
    again = cache.get(src, 10, 10, "cover", lambda: b"\xff\xd8image", version="1")
    assert (again.key, again.hit) == (image.key, True)
