#!/usr/bin/env python3
"""
Generate the BENIGN TuxTriage test images that stand in for hash-set hits.

Each image is a colored pattern with a big readable label ("KNOWN 01", "DECOY 03"...),
so an examiner can tell in the gallery exactly which test file they're looking at.

  known/  -> listed in the simulated Project VIC set (and the plain custom list)
  decoy/  -> NOT in the VIC set (false-positive checks); two are on the custom watchlist

Pure standard library. The generated files are committed to the repo, so their hashes
never change. Re-running this script may produce different bytes on a different zlib
version, so don't regenerate unless you also rebuild the hash sets (build_hashsets.py).
"""
import pathlib
import struct
import zlib

W, H = 320, 240
HERE = pathlib.Path(__file__).resolve().parent

# 5x7 bitmap font, just the characters we need
FONT = {
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "C": ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
    "D": ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "G": ["01111", "10000", "10000", "10011", "10001", "10001", "01111"],
    "I": ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
    "K": ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
    "X": ["10001", "01010", "00100", "00100", "00100", "01010", "10001"],
    "Y": ["10001", "01010", "00100", "00100", "00100", "00100", "00100"],
    "0": ["01110", "10011", "10101", "10101", "10101", "11001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
    " ": ["00000"] * 7,
}


def render(label: str, sub: str, seed: int) -> list:
    """Return rows of (r, g, b) tuples."""
    base = ((seed * 67) % 200 + 30, (seed * 131) % 200 + 30, (seed * 197) % 200 + 30)
    px = []
    for y in range(H):
        row = []
        for x in range(W):
            stripe = 40 if ((x + y + seed * 7) // 16) % 2 else 0
            row.append((
                min(255, base[0] + stripe),
                min(255, base[1] + (y * 60) // H),
                min(255, base[2] + (x * 60) // W),
            ))
        px.append(row)

    def draw(text, scale, top):
        width = len(text) * 6 * scale
        left = (W - width) // 2
        # dark box behind the text
        for y in range(top - scale, top + 8 * scale):
            for x in range(max(0, left - scale), min(W, left + width + scale)):
                px[y][x] = (20, 20, 20)
        for i, ch in enumerate(text):
            glyph = FONT[ch]
            for gy, line in enumerate(glyph):
                for gx, bit in enumerate(line):
                    if bit == "1":
                        for dy in range(scale):
                            for dx in range(scale):
                                px[top + gy * scale + dy][left + (i * 6 + gx) * scale + dx] = (255, 255, 255)

    draw(label, 5, 60)
    draw(sub, 3, 160)
    return px


def write_png(path: pathlib.Path, px) -> None:
    raw = b"".join(b"\x00" + bytes(c for p in row for c in p) for row in px)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0)
    text = b"Comment\x00BENIGN TEST IMAGE - TuxTriage corpus"
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"tEXt", text)
                     + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def write_bmp(path: pathlib.Path, px) -> None:
    row_pad = (4 - (W * 3) % 4) % 4
    data = b"".join(bytes(c for p in row for c in (p[2], p[1], p[0])) + b"\x00" * row_pad
                    for row in reversed(px))
    header = struct.pack("<2sIHHI", b"BM", 54 + len(data), 0, 0, 54)
    info = struct.pack("<IiiHHIIiiII", 40, W, H, 1, 24, 0, len(data), 2835, 2835, 0, 0)
    path.write_bytes(header + info + data)


def main() -> None:
    known = HERE / "known"
    decoy = HERE / "decoy"
    known.mkdir(exist_ok=True)
    decoy.mkdir(exist_ok=True)
    for n in range(1, 17):
        px = render(f"KNOWN {n:02d}", "TUXTRIAGE TEST", n)
        if n >= 15:  # a couple of BMPs for format variety
            write_bmp(known / f"known_{n:02d}.bmp", px)
        else:
            write_png(known / f"known_{n:02d}.png", px)
    for n in range(1, 9):
        write_png(decoy / f"decoy_{n:02d}.png", render(f"DECOY {n:02d}", "TUXTRIAGE TEST", 100 + n))
    print("Generated 16 known + 8 decoy images in", HERE)


if __name__ == "__main__":
    main()
