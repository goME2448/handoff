#!/usr/bin/env python3
"""Draws the Handoff toolbar icon (two arrows passing each other on a blue tile)
at the four sizes Chrome asks for. Re-run after changing the design:
    python3 scripts/make-icons.py
Each size is drawn 8x larger and shrunk, which is what gives clean edges at 16px."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).parent.parent / "extension" / "icons"
TILE = (29, 78, 216, 255)  # blue
INK = (255, 255, 255, 255)


def draw(size: int) -> Image.Image:
    ss = 8
    s = size * ss / 128  # design units are a 128 grid
    img = Image.new("RGBA", (size * ss, size * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, 128 * s - 1, 128 * s - 1], radius=28 * s, fill=TILE)
    # Small sizes get heavier strokes so the arrows survive the shrink.
    w = (16 if size <= 16 else 13) * s
    head = 18 * s

    def arrow(y, x_from, x_to):
        sign = 1 if x_to > x_from else -1
        shaft_end = x_to * s - sign * head * 0.9
        d.line([(x_from * s, y * s), (shaft_end, y * s)], fill=INK, width=round(w))
        tip = x_to * s
        d.polygon([(tip, y * s), (tip - sign * head * 1.6, y * s - head), (tip - sign * head * 1.6, y * s + head)], fill=INK)

    arrow(45, 26, 102)  # to the other machine
    arrow(83, 102, 26)  # and back
    return img.resize((size, size), Image.LANCZOS)


OUT.mkdir(exist_ok=True)
for n in (16, 32, 48, 128):
    draw(n).save(OUT / f"icon{n}.png")
print(f"wrote {OUT}/icon{{16,32,48,128}}.png")
