#!/usr/bin/env python3
"""Generates extension icons (16, 32, 48, 96 px) using only the Python stdlib."""

import os
import struct
import zlib

VIEW = 96.0
SUPERSAMPLE = 4

TOP_COLOR = (10, 132, 255)
BOTTOM_COLOR = (0, 96, 223)
ARROW_COLOR = (255, 255, 255)

# Rounded square background: x0, y0, x1, y1 in the 96x96 viewBox.
BG = (4.0, 4.0, 92.0, 92.0)
RADIUS = 20.0

# Two opposite arrows (swap symbol), all coordinates in the 96x96 viewBox.
ARROWS = [
    [(22, 34), (56, 34), (56, 24), (80, 38), (56, 52), (56, 42), (22, 42)],
    [(74, 56), (40, 56), (40, 46), (16, 60), (40, 74), (40, 64), (74, 64)],
]


def in_rounded_rect(x, y):
    x0, y0, x1, y1 = BG
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + RADIUS), x1 - RADIUS)
    cy = min(max(y, y0 + RADIUS), y1 - RADIUS)
    return (x - cx) ** 2 + (y - cy) ** 2 <= RADIUS * RADIUS


def in_poly(x, y, pts):
    inside = False
    j = len(pts) - 1
    for i in range(len(pts)):
        xi, yi = pts[i]
        xj, yj = pts[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def in_arrow(x, y):
    return any(in_poly(x, y, poly) for poly in ARROWS)


def sample(sx, sy, size):
    vx = (sx + 0.5) / (size * SUPERSAMPLE) * VIEW
    vy = (sy + 0.5) / (size * SUPERSAMPLE) * VIEW
    if not in_rounded_rect(vx, vy):
        return (0.0, 0.0, 0.0, 0.0)
    if in_arrow(vx, vy):
        r, g, b = ARROW_COLOR
    else:
        t = max(0.0, min(1.0, (vy - BG[1]) / (BG[3] - BG[1])))
        r = TOP_COLOR[0] + (BOTTOM_COLOR[0] - TOP_COLOR[0]) * t
        g = TOP_COLOR[1] + (BOTTOM_COLOR[1] - TOP_COLOR[1]) * t
        b = TOP_COLOR[2] + (BOTTOM_COLOR[2] - TOP_COLOR[2]) * t
    return (r, g, b, 1.0)


def render(size):
    rows = []
    for py in range(size):
        row = bytearray()
        for px in range(size):
            pr = pg = pb = pa = 0.0
            for sy in range(SUPERSAMPLE):
                for sx in range(SUPERSAMPLE):
                    r, g, b, a = sample(px * SUPERSAMPLE + sx, py * SUPERSAMPLE + sy, size)
                    pr += r * a
                    pg += g * a
                    pb += b * a
                    pa += a
            count = SUPERSAMPLE * SUPERSAMPLE
            alpha = pa / count
            if pa > 0:
                r, g, b = round(pr / pa), round(pg / pa), round(pb / pa)
            else:
                r = g = b = 0
            row += bytes((r, g, b, round(alpha * 255)))
        rows.append(bytes(row))
    return rows


def write_png(path, size, rows):
    def chunk(tag, data):
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw = b"".join(b"\x00" + row for row in rows)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as handle:
        handle.write(png)


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out_dir = os.path.join(root, "icons")
    os.makedirs(out_dir, exist_ok=True)
    for size in (16, 32, 48, 96):
        path = os.path.join(out_dir, f"icon-{size}.png")
        write_png(path, size, render(size))
        print(f"generated {path}")


if __name__ == "__main__":
    main()
