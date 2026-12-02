"""Draw the Junior Baby Log brand icon: a baby bottle, half full of milk.

Usage: brand_icon.py <brand folder>  (writes icon.png at 256 px and icon@2x.png at 512 px)
Needs Pillow, e.g. `uv run --with pillow python3 tools/scripts/brand_icon.py custom_components/babylog/brand`.
"""

from __future__ import annotations

from pathlib import Path
import sys

from PIL import Image, ImageDraw

TEAT = (255, 204, 128)
TEAT_DARK = (255, 167, 38)
COLLAR = (236, 64, 122)
COLLAR_DARK = (194, 24, 91)
GLASS = (225, 245, 254)
OUTLINE = (79, 195, 247)
MILK = (255, 253, 245)
MILK_EDGE = (255, 236, 179)
TICK = (2, 136, 209)
SCALE = 4  # draw large, then downsample for smooth edges


def draw(size: int) -> Image.Image:
    s = size * SCALE
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    u = s / 32

    def box(x0: float, y0: float, x1: float, y1: float) -> tuple[float, float, float, float]:
        return (x0 * u, y0 * u, x1 * u, y1 * u)

    # the teat: a rounded tip on a wider base
    d.rounded_rectangle(box(13.6, 1.5, 18.4, 6.5), radius=2.4 * u, fill=TEAT)
    d.polygon([(12 * u, 8 * u), (14 * u, 5 * u), (18 * u, 5 * u), (20 * u, 8 * u)], fill=TEAT)
    d.polygon(
        [(12 * u, 8 * u), (13 * u, 6.5 * u), (19 * u, 6.5 * u), (20 * u, 8 * u)], fill=TEAT_DARK
    )
    # the collar
    d.rounded_rectangle(box(9.5, 7.5, 22.5, 11.5), radius=1.2 * u, fill=COLLAR)
    d.rectangle(box(9.5, 10.3, 22.5, 11.5), fill=COLLAR_DARK)
    # the bottle: an outline, the empty top and the milk
    d.rounded_rectangle(box(9, 11, 23, 30.5), radius=3.2 * u, fill=OUTLINE)
    d.rounded_rectangle(box(10.2, 11.2, 21.8, 29.3), radius=2.4 * u, fill=GLASS)
    d.rounded_rectangle(box(10.2, 18, 21.8, 29.3), radius=2.4 * u, fill=MILK)
    d.rectangle(box(10.2, 18, 21.8, 20), fill=MILK)
    d.rectangle(box(10.2, 18, 21.8, 18.8), fill=MILK_EDGE)
    # measuring ticks, a long one every other
    for i, y in enumerate((14, 17, 20, 23, 26)):
        d.rounded_rectangle(
            box(11.6, y, 15.2 if i % 2 == 0 else 13.6, y + 0.8), radius=0.4 * u, fill=TICK
        )
    return im.resize((size, size), Image.Resampling.LANCZOS)


def main(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    draw(256).save(folder / "icon.png", optimize=True)
    draw(512).save(folder / "icon@2x.png", optimize=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
