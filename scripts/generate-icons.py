#!/usr/bin/env python3
"""Generate Hashmi amber-H app icons (assets are not committed as binaries)."""
import os
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(__file__), "..", "assets")
os.makedirs(OUT, exist_ok=True)
AMBER_TOP, AMBER_BOT, DARK = (255, 194, 31), (255, 122, 0), (23, 17, 6)


def font(size):
    for p in ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
              "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"):
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def icon(size, transparent_pad=0):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = transparent_pad
    # vertical amber gradient inside rounded square
    for y in range(pad, size - pad):
        t = (y - pad) / max(1, size - 2 * pad)
        c = tuple(int(AMBER_TOP[i] + (AMBER_BOT[i] - AMBER_TOP[i]) * t) for i in range(3))
        d.line([(pad, y), (size - pad, y)], fill=c + (255,))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [pad, pad, size - pad, size - pad], radius=int(size * 0.22), fill=255)
    img.putalpha(mask)
    d = ImageDraw.Draw(img)
    f = font(int(size * 0.58))
    d.text((size / 2, size / 2), "H", font=f, fill=DARK + (255,), anchor="mm")
    return img


icon(1024).save(os.path.join(OUT, "icon.png"))
icon(1024, transparent_pad=170).save(os.path.join(OUT, "adaptive-icon.png"))
icon(1024).save(os.path.join(OUT, "splash-icon.png"))
icon(196).save(os.path.join(OUT, "favicon.png"))
print("icons generated in", OUT)
