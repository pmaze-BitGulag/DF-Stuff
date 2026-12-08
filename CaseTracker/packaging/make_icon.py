"""Generates assets/app.ico (and app.png) — run once; the outputs are committed. Needs Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

S = 1024
OUT = Path(__file__).resolve().parent.parent / "assets"


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def make():
    c1, c2 = (107, 140, 255), (143, 107, 255)
    grad = Image.new("RGB", (S, S))
    px = grad.load()
    for y in range(S):
        for x in range(S):
            px[x, y] = lerp(c1, c2, (x + y) / (2 * S))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((40, 40, S - 40, S - 40), radius=220, fill=255)
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    W = (255, 255, 255, 255)
    # phone
    d.rounded_rectangle((250, 190, 590, 780), radius=60, outline=W, width=48)
    d.line((370, 690, 470, 690), fill=W, width=44)
    # magnifier
    cx, cy, r = 620, 520, 170
    d.ellipse((cx - r - 30, cy - r - 30, cx + r + 30, cy + r + 30), fill=lerp(c1, c2, 0.6) + (255,))
    d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=W, width=50)
    d.line((cx + 120, cy + 120, cx + 270, cy + 270), fill=W, width=74)
    d.ellipse((cx + 270 - 37, cy + 270 - 37, cx + 270 + 37, cy + 270 + 37), fill=W)
    OUT.mkdir(exist_ok=True)
    img.save(OUT / "app.png")
    img.save(OUT / "app.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


if __name__ == "__main__":
    make()
