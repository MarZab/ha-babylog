"""Tests of the picture pipeline (_kit/imaging.py), from ha-integration-kit.

Do not edit: `mise run kit:update` replaces this folder.
"""

from __future__ import annotations

import importlib
import io
from pathlib import Path
from types import ModuleType

from PIL import Image
import pytest

from .plugin import component_domain


def _imaging() -> ModuleType:
    return importlib.import_module(f"custom_components.{component_domain()}._kit.imaging")


def _jpeg(path: Path, width: int, height: int, *, orientation: int | None = None) -> Path:
    im = Image.new("RGB", (width, height), (120, 60, 30))
    file = path / f"{width}x{height}-{orientation or 0}.jpg"
    if orientation is not None:
        exif = im.getexif()
        exif[0x0112] = orientation
        im.save(file, "JPEG", exif=exif)
    else:
        im.save(file, "JPEG")
    return file


@pytest.mark.parametrize(
    ("fit", "expected"),
    [("cover", (100, 100)), ("contain", (100, 50))],
)
def test_render_fit(tmp_path: Path, fit: str, expected: tuple[int, int]) -> None:
    """cover is exactly the box; contain fits inside keeping the 2:1 aspect."""
    imaging = _imaging()
    src = _jpeg(tmp_path, 200, 100)
    out = Image.open(io.BytesIO(imaging.render(src, 100, 100, fit)))
    assert out.format == "JPEG"
    assert out.size == expected


def test_render_applies_orientation(tmp_path: Path) -> None:
    """EXIF orientation 6 shows a 200x100 file as 100x200; contain into 1000 keeps that."""
    imaging = _imaging()
    src = _jpeg(tmp_path, 200, 100, orientation=6)
    out = Image.open(io.BytesIO(imaging.render(src, 1000, 1000, "contain")))
    assert out.size == (500, 1000)


def test_render_refuses_too_many_pixels(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    imaging = _imaging()
    src = _jpeg(tmp_path, 300, 300)
    monkeypatch.setattr(imaging, "MAX_PIXELS", 100)
    with pytest.raises(imaging.ImageError) as err:
        imaging.render(src, 50, 50)
    assert err.value.key == "picture_too_large"


def test_render_refuses_unreadable(tmp_path: Path) -> None:
    imaging = _imaging()
    bad = tmp_path / "broken.jpg"
    bad.write_bytes(b"this is not an image")
    with pytest.raises(imaging.ImageError) as err:
        imaging.render(bad, 10, 10)
    assert err.value.key == "picture_unreadable"
    assert err.value.placeholders.get("name") == "broken.jpg"


def test_render_refuses_a_decompression_bomb(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Pillow's own bomb guard (not an OSError) raised while reading a non-JPEG's metadata must
    still come out as ImageError, not leak."""
    imaging = _imaging()
    src = tmp_path / "big.png"
    Image.new("RGB", (1500, 1500)).save(src, "PNG")
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 1000)
    with pytest.raises(imaging.ImageError) as err:
        imaging.render(src, 100, 100)
    assert err.value.key == "picture_unreadable"


def test_render_rejects_bad_fit_and_size(tmp_path: Path) -> None:
    imaging = _imaging()
    src = _jpeg(tmp_path, 10, 10)
    with pytest.raises(imaging.ImageError) as fit:
        imaging.render(src, 10, 10, "squash")  # type: ignore[arg-type]  # testing the guard
    assert fit.value.key == "picture_invalid_fit"
    assert fit.value.placeholders == {"fit": "squash", "allowed": "cover, contain"}
    with pytest.raises(imaging.ImageError) as size:
        imaging.render(src, 0, 10)
    assert size.value.key == "picture_invalid_size"


def test_parse_crop_reads_adobe_xmp() -> None:
    imaging = _imaging()
    xmp = (
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF '
        'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
        f'<rdf:Description rdf:about="" xmlns:crs="{imaging.CRS_NS}" '
        'crs:HasCrop="True" crs:CropLeft="0.1" crs:CropTop="0.2" '
        'crs:CropRight="0.8" crs:CropBottom="0.9"/></rdf:RDF></x:xmpmeta>'
    )
    assert imaging.parse_crop(xmp) == (0.1, 0.2, 0.8, 0.9)
    assert imaging.parse_crop("<x:xmpmeta>no crop here</x:xmpmeta>") is None


def test_render_variant_renders_through_the_cache_in_one_call(tmp_path: Path) -> None:
    """render_variant() computes the key (folding imaging's VERSION) and renders for you; use_crop
    is part of the key. The cache itself is tested in test_variants.py."""
    imaging = _imaging()
    cache = imaging.VariantCache(tmp_path / "cache", 1 << 20)
    src = _jpeg(tmp_path, 200, 100)
    first = imaging.render_variant(cache, src, 50, 50, "cover", use_crop=True)
    assert first.hit is False
    assert Image.open(io.BytesIO(first.data)).size == (50, 50)
    # the same call hits
    assert imaging.render_variant(cache, src, 50, 50, "cover", use_crop=True).hit is True
    # use_crop is folded into the key, so the (default) uncropped render is a separate variant
    assert imaging.render_variant(cache, src, 50, 50, "cover").hit is False
    assert imaging.render_variant(cache, src, 50, 50, "cover", use_crop=False).hit is True
    # progressive is folded into the key too, and it changes the encoded bytes
    assert imaging.render_variant(cache, src, 50, 50, "cover", progressive=True).hit is False
    assert imaging.render(src, 50, 50) != imaging.render(src, 50, 50, progressive=True)
    # the key folds imaging's VERSION, so it matches a direct key() with that version
    assert first.key == cache.key(src, 50, 50, "cover", version=imaging.VERSION)
