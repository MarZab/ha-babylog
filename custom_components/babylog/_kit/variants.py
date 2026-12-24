"""An on-disk cache of derived byte variants, keyed by a source file and a size, producer-agnostic.

``VariantCache`` keeps whatever bytes a caller's ``make()`` produces — a rendered JPEG from the
``imaging`` feature, a poster or motion frame from the ``video`` feature — as one file per
(source, size, fit[, extra]), named by a hash of the source's real path, size and mtime, aged out
least-recently-used within a byte budget, removing only files named like its own. It imports
neither Home Assistant nor any producer; callers pass ``make``, and the result is cached under a
key the cache computes.

Each producer folds its OWN ``version`` into the key (``key()``/``get()`` take ``version=``), so a
change to how one producer renders (its ``VERSION`` bumped) ages out only that producer's variants
and leaves the others' untouched, even in one shared cache. The default ``version`` is the
imaging feature's original value, so an imaging-only component's keys are unchanged.

A source that cannot be stat'd (missing or unreadable) is an ``ImageError("picture_unreadable")``
even when the cache is off, so a caller sees the same translated error as a failed render rather
than a raw ``OSError``. ``ImageError`` lives here because it is the cache's error too; the imaging
feature raises it from its renderer, and the video feature has its own ``VideoError``.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
import contextlib
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import re
import tempfile
import threading
from typing import Final

# The imaging feature's original key version; the default so an imaging-only component's keys are
# byte-for-byte what they were before the cache moved out of imaging.py. A producer passes its own.
VERSION: Final = "1"
_NAME: Final = re.compile(r"\A[0-9a-f]{64}\.jpg\Z")
_TMP: Final = re.compile(r"\A\.[^/]*\.tmp\Z")


class ImageError(Exception):
    """A source that cannot be read or prepared; ``key`` names a translation the integration has
    (the integration's runtime maps it to a translated Home Assistant error)."""

    def __init__(self, key: str, **placeholders: object) -> None:
        super().__init__(key)
        self.key = key
        self.placeholders = {k: str(v) for k, v in placeholders.items()}


def picture_unreadable(path: Path, err: Exception) -> ImageError:
    """The error for a picture that cannot be read, to raise from ``err``. Pillow's and the
    OS's messages name the full path; users see only the file's name."""
    return ImageError(
        "picture_unreadable", name=path.name, error=str(err).replace(str(path), path.name)
    )


def is_variant_name(name: str) -> bool:
    return bool(_NAME.match(name))


@dataclass(frozen=True)
class Variant:
    data: bytes
    key: str  # identifies this prepared variant, e.g. for an ETag
    hit: bool
    # Its file in the cache, for a response with Range; None when it is not stored (a limit of 0,
    # store=False). The cache may evict it at any time: when it is gone, there is ``data``.
    path: Path | None = None


@dataclass
class _Making:
    lock: threading.Lock
    waiters: int = 0


class VariantCache:
    """Prepared byte variants on disk: derived data only, safe to clear. One file per (source path,
    source size, source mtime, width, height, fit[, extra], version). A limit of 0 turns it off.

    Size ``limit_bytes`` above the working set: a budget smaller than the variants in play makes
    every store evict one another makes next, so a repeating scan is all misses."""

    def __init__(self, directory: Path, limit_bytes: int) -> None:
        self.directory = Path(directory)
        self.limit_bytes = limit_bytes
        self._lock = threading.Lock()
        self._making: dict[str, _Making] = {}  # one maker per key in flight (single-flight)

    @staticmethod
    def key(
        source: Path, width: int, height: int, fit: str, extra: str = "", *, version: str = VERSION
    ) -> str:
        """The key a variant has. ``version`` is the producer's own (bump it when that producer's
        output changes), folded first so one producer's bump never collides with another's."""
        try:
            st = os.stat(source)
        except OSError as err:  # a missing/unreadable source is picture_unreadable, as render gives
            raise picture_unreadable(Path(source), err) from err
        text = f"{version}|{os.path.realpath(source)}|{st.st_size}|{st.st_mtime_ns}"
        text += f"|{width}x{height}|{fit}"
        if extra:
            text += "|" + extra
        return hashlib.sha256(text.encode()).hexdigest()

    @property
    def enabled(self) -> bool:
        return self.limit_bytes > 0

    def get(
        self,
        source: Path,
        width: int,
        height: int,
        fit: str,
        make: Callable[[], bytes],
        extra: str = "",
        *,
        store: bool = True,
        version: str = VERSION,
    ) -> Variant:
        """The prepared variant, from the cache or made by ``make`` now (stored when the cache is
        on). A missing source is an ``ImageError``, as with a render.

        store=False makes it now and keeps it out of the cache: for one-off variants (trying display
        options) that would only push useful ones out. ``version`` is the producer's own.
        """
        key = self.key(source, width, height, fit, extra, version=version)
        if not self.enabled or not store:
            return Variant(make(), key, hit=False)
        target = self.directory / f"{key}.jpg"
        cached = self._read(target)
        if cached is not None:
            return Variant(cached, key, hit=True, path=target)
        # single-flight: a burst for one variant makes it once, not N times
        with self._maker(key):
            cached = self._read(target)  # another thread may have made it while we waited
            if cached is not None:
                return Variant(cached, key, hit=True, path=target)
            data = make()
            self._store(target, data)
            return Variant(data, key, hit=False, path=target)

    def _read(self, target: Path) -> bytes | None:
        """The variant's bytes, touched for recently-used order; None when it is not there."""
        try:
            data = target.read_bytes()
        except FileNotFoundError:
            return None
        os.utime(target)
        return data

    def _store(self, target: Path, data: bytes) -> None:
        """Write a variant atomically (temp then os.replace), then trim to the budget."""
        self.directory.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".", suffix=".tmp", dir=self.directory)
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            os.replace(tmp, target)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise
        self.evict(keep=target.name)

    @contextlib.contextmanager
    def _maker(self, key: str) -> Iterator[None]:
        """Hold the one lock for this key, so concurrent misses make it once and the rest wait."""
        with self._lock:
            making = self._making.get(key)
            if making is None:
                making = self._making[key] = _Making(threading.Lock())
            making.waiters += 1
        with making.lock:
            try:
                yield
            finally:
                with self._lock:
                    making.waiters -= 1
                    if making.waiters == 0:
                        self._making.pop(key, None)

    def _files(self) -> list[tuple[float, int, str]]:
        try:
            names = os.listdir(self.directory)
        except FileNotFoundError:
            return []
        out: list[tuple[float, int, str]] = []
        for n in names:
            if is_variant_name(n):
                try:
                    st = os.stat(self.directory / n)
                except FileNotFoundError:
                    continue
                out.append((st.st_mtime, st.st_size, n))
        return out

    def usage(self) -> tuple[int, int]:
        """(number of variants, bytes)."""
        files = self._files()
        return len(files), sum(f[1] for f in files)

    def evict(self, keep: str | None = None) -> int:
        """Remove least recently used variants until within the limit; returns how many went."""
        with self._lock:
            files = sorted(self._files())
            total = sum(f[1] for f in files)
            removed = 0
            for _, size, name in files:
                if total <= self.limit_bytes:
                    break
                if name == keep:
                    continue
                with contextlib.suppress(FileNotFoundError):
                    os.unlink(self.directory / name)
                total -= size
                removed += 1
            return removed

    def clear(self) -> int:
        """Remove every variant and leftover temporary file; nothing else in the folder."""
        removed = 0
        with self._lock:
            try:
                names = os.listdir(self.directory)
            except FileNotFoundError:
                return 0
            for n in names:
                if is_variant_name(n) or _TMP.match(n):
                    try:
                        os.unlink(self.directory / n)
                    except FileNotFoundError:
                        continue
                    removed += 1
        return removed
