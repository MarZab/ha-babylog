"""Tests of the shared variant cache (_kit/variants.py), from ha-integration-kit.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

import importlib
import os
from pathlib import Path
import threading
from types import ModuleType

import pytest

from .plugin import component_domain


def _variants() -> ModuleType:
    return importlib.import_module(f"custom_components.{component_domain()}._kit.variants")


def _file(path: Path, data: bytes = b"variant") -> Path:
    """A plain file to key on: the cache keys on the source's stat, never decodes it."""
    path.write_bytes(data)
    return path


def test_cache_key_changes_with_every_part(tmp_path: Path) -> None:
    key = _variants().VariantCache.key
    src = _file(tmp_path / "a.jpg")
    base = key(src, 10, 10, "cover")
    variants = {
        key(src, 11, 10, "cover"),
        key(src, 10, 11, "cover"),
        key(src, 10, 10, "contain"),
        key(src, 10, 10, "cover", "nocrop"),
    }
    assert key(src, 10, 10, "cover") == base  # same inputs, same key
    os.utime(src, ns=(1, 1))
    variants.add(key(src, 10, 10, "cover"))  # a new mtime is a new key
    src.write_bytes(b"longer variant")
    os.utime(src, ns=(1, 1))
    variants.add(key(src, 10, 10, "cover"))  # a new size is a new key
    assert base not in variants
    assert len(variants) == 6


def test_cache_key_isolates_producers_by_version(tmp_path: Path) -> None:
    """Each producer folds its own version, so a version bump for one (an image-render change)
    ages out only its variants and leaves another producer's (video's) keys untouched."""
    key = _variants().VariantCache.key
    src = _file(tmp_path / "a.jpg")
    image_v1 = key(src, 10, 10, "cover", version="1")
    image_v2 = key(src, 10, 10, "cover", version="2")  # imaging bumped its VERSION
    video = key(src, 10, 10, "cover", version="video1")
    assert len({image_v1, image_v2, video}) == 3  # a bump and another producer are new keys
    assert key(src, 10, 10, "cover") == image_v1  # the default version is imaging's original "1"


def test_cache_makes_once_then_reads(tmp_path: Path) -> None:
    cache = _variants().VariantCache(tmp_path / "cache", 1 << 20)
    src = _file(tmp_path / "a.jpg")
    made: list[int] = []

    def make() -> bytes:
        made.append(1)
        return b"jpeg"

    first = cache.get(src, 10, 10, "cover", make)
    assert (first.data, first.hit, made) == (b"jpeg", False, [1])
    second = cache.get(src, 10, 10, "cover", make)
    assert (second.data, second.key, second.hit, made) == (b"jpeg", first.key, True, [1])
    assert cache.usage() == (1, 4)


@pytest.mark.parametrize(
    ("limit", "store"),
    [(0, True), (1 << 20, False)],  # the cache off, or a one-off variant such as a display trial
)
def test_cache_stores_nothing_when_off_or_one_off(tmp_path: Path, limit: int, store: bool) -> None:
    cache = _variants().VariantCache(tmp_path / "cache", limit)
    src = _file(tmp_path / "a.jpg")
    for _ in range(2):
        variant = cache.get(src, 10, 10, "cover", lambda: b"jpeg", store=store)
        assert (variant.data, variant.hit) == (b"jpeg", False)
    assert not cache.directory.exists()


def test_a_stored_variant_has_a_file(tmp_path: Path) -> None:
    """For a response with Range: the file's path, whether made now or read."""
    cache = _variants().VariantCache(tmp_path / "c", 1 << 20)
    src = _file(tmp_path / "a.jpg")
    for hit in (False, True):
        variant = cache.get(src, 1, 1, "mp4", lambda: b"bytes")
        assert (variant.hit, variant.path.read_bytes()) == (hit, b"bytes")


def test_a_variant_that_is_not_stored_has_no_file(tmp_path: Path) -> None:
    variants = _variants()
    src = _file(tmp_path / "a.jpg")
    off = variants.VariantCache(tmp_path / "off", 0).get(src, 1, 1, "mp4", lambda: b"bytes")
    one_off = variants.VariantCache(tmp_path / "c", 1 << 20).get(
        src, 1, 1, "mp4", lambda: b"bytes", store=False
    )
    assert (off.path, off.data) == (None, b"bytes")
    assert (one_off.path, one_off.data) == (None, b"bytes")


def test_a_variant_evicted_since_still_has_its_bytes(tmp_path: Path) -> None:
    """The cache can remove a file before the caller opens it: the bytes are what is left."""
    cache = _variants().VariantCache(tmp_path / "c", 8)
    first = cache.get(_file(tmp_path / "a.jpg"), 1, 1, "mp4", lambda: b"bytes 1")
    assert first.path.is_file()
    cache.get(_file(tmp_path / "b.jpg"), 1, 1, "mp4", lambda: b"bytes 2")
    assert not first.path.exists()
    assert first.data == b"bytes 1"


def test_cache_make_failure_leaves_nothing(tmp_path: Path) -> None:
    cache = _variants().VariantCache(tmp_path / "cache", 25)
    src = _file(tmp_path / "a.jpg")

    def fail() -> bytes:
        raise ValueError("broken")

    with pytest.raises(ValueError, match="broken"):
        cache.get(src, 10, 10, "cover", fail)
    assert cache.usage() == (0, 0)


def test_cache_evicts_least_recently_used_but_keeps_the_new_one(tmp_path: Path) -> None:
    cache = _variants().VariantCache(tmp_path / "cache", 25)
    names = []
    for i, size in enumerate((10, 10, 10)):
        src = _file(tmp_path / f"{i}.jpg", b"x")
        name = cache.get(src, 1, 1, "cover", lambda size=size: b"v" * size).key + ".jpg"
        os.utime(cache.directory / name, (i, i))
        names.append(name)
    assert not (cache.directory / names[0]).exists()  # the oldest went when the third arrived
    assert cache.usage() == (2, 20)
    cache.limit_bytes = 0
    assert cache.evict(keep=names[2]) == 1
    assert [p.name for p in cache.directory.iterdir()] == [names[2]]


def test_cache_clear_removes_only_its_own_files(tmp_path: Path) -> None:
    cache = _variants().VariantCache(tmp_path / "cache", 25)
    src = _file(tmp_path / "a.jpg")
    cache.get(src, 1, 1, "cover", lambda: b"v")
    (cache.directory / ".leftover.tmp").write_bytes(b"")
    (cache.directory / "notes.txt").write_text("keep")
    assert cache.clear() == 2
    assert [p.name for p in cache.directory.iterdir()] == ["notes.txt"]


def test_cache_get_on_a_missing_source_is_image_error(tmp_path: Path) -> None:
    """key()/get() stat the source first, so a missing one is picture_unreadable (as a render is),
    not a raw OSError — even when the cache is off."""
    variants = _variants()
    cache = variants.VariantCache(tmp_path / "cache", 0)
    with pytest.raises(variants.ImageError) as err:
        cache.get(tmp_path / "gone.jpg", 10, 10, "cover", lambda: b"x")
    assert err.value.key == "picture_unreadable"


def test_cache_single_flight_makes_a_key_once(tmp_path: Path) -> None:
    """A burst of concurrent misses for one key makes it once; the rest read the stored result."""
    cache = _variants().VariantCache(tmp_path / "cache", 1 << 20)
    src = _file(tmp_path / "a.jpg")
    made: list[int] = []
    in_make = threading.Event()
    release = threading.Event()

    def make() -> bytes:
        made.append(1)
        in_make.set()
        assert release.wait(5)  # hold the one maker so the others pile onto its key lock
        return b"jpeg"

    hits: list[bool] = []
    datas: list[bytes] = []

    def worker() -> None:
        variant = cache.get(src, 10, 10, "cover", make)
        hits.append(variant.hit)
        datas.append(variant.data)

    workers = [threading.Thread(target=worker) for _ in range(8)]
    for w in workers:
        w.start()
    assert in_make.wait(5)  # one worker is inside make(); the rest are waiting on its key lock
    release.set()
    for w in workers:
        w.join(5)
    assert made == [1]  # made exactly once
    assert hits.count(False) == 1  # one miss, seven hits
    assert all(data == b"jpeg" for data in datas)
