#!/usr/bin/env python3
"""
Generates the InstaFlow PWA icons (PNG) without any third-party dependency.

- icon-192.png / icon-512.png      : rounded brand tile
- icon-maskable-512.png            : full-bleed tile with safe-zone padding
- apple-touch-icon.png (180)       : square tile, no transparency

Run:  python3 scripts/generate-icons.py
"""
import math
import os
import struct
import zlib

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "icons")


def rounded_rect_contains(x, y, left, top, right, bottom, radius):
    if x < left or x > right or y < top or y > bottom:
        return False
    cx = min(max(x, left + radius), right - radius)
    cy = min(max(y, top + radius), bottom - radius)
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2


def blend(dst, src, alpha):
    inv = 1.0 - alpha
    return tuple(int(dst[i] * inv + src[i] * alpha) for i in range(3))


def gradient(t):
    # #635BFF -> #8B5CF6 diagonal
    t = max(0.0, min(1.0, t))
    start = (0x63, 0x5B, 0xFF)
    end = (0x8B, 0x5F, 0xF6)
    return tuple(int(start[i] + (end[i] - start[i]) * t) for i in range(3))


def render(size, maskable=False, opaque=False):
    samples = 3
    px = [[(0, 0, 0, 0)] * size for _ in range(size)]

    content_scale = 0.76 if maskable else 1.0
    tile_radius = 0.0 if (maskable or opaque) else size * 0.23
    inset = (size - size * content_scale) / 2
    outer = (inset, inset, size - inset, size - inset)
    stroke = size * 0.048 * content_scale
    body = (
        outer[0] + 0.16 * size * content_scale,
        outer[1] + 0.16 * size * content_scale,
        outer[2] - 0.16 * size * content_scale,
        outer[3] - 0.16 * size * content_scale,
    )
    body_radius = size * 0.13 * content_scale
    center = (size / 2.0, size / 2.0)
    lens_radius = size * 0.105 * content_scale
    dot_center = (body[2] - 0.10 * size * content_scale, body[1] + 0.10 * size * content_scale)
    dot_radius = size * 0.028 * content_scale

    for y in range(size):
        for x in range(size):
            acc_color = [0.0, 0.0, 0.0]
            acc_alpha = 0.0
            for sy in range(samples):
                for sx in range(samples):
                    fx = x + (sx + 0.5) / samples
                    fy = y + (sy + 0.5) / samples
                    covered = 0.0
                    color = (0, 0, 0)

                    inside_tile = True
                    if tile_radius > 0:
                        inside_tile = rounded_rect_contains(
                            fx, fy, 0.5, 0.5, size - 0.5, size - 0.5, tile_radius
                        )
                    if not inside_tile:
                        continue

                    # tile background
                    color = gradient((fx + fy) / (2.0 * size))
                    covered = 1.0

                    # camera body ring
                    outer_hit = rounded_rect_contains(
                        fx, fy, body[0], body[1], body[2], body[3], body_radius
                    )
                    inner_hit = rounded_rect_contains(
                        fx,
                        fy,
                        body[0] + stroke,
                        body[1] + stroke,
                        body[2] - stroke,
                        body[3] - stroke,
                        max(body_radius - stroke, 0),
                    )
                    if outer_hit and not inner_hit:
                        color = (255, 255, 255)

                    # lens ring
                    dist = math.hypot(fx - center[0], fy - center[1])
                    if (lens_radius - stroke * 0.85) <= dist <= (lens_radius + stroke * 0.15):
                        color = (255, 255, 255)

                    # flash dot
                    if math.hypot(fx - dot_center[0], fy - dot_center[1]) <= dot_radius:
                        color = (255, 255, 255)

                    acc_color[0] += color[0]
                    acc_color[1] += color[1]
                    acc_color[2] += color[2]
                    acc_alpha += covered

            total = samples * samples
            if acc_alpha <= 0:
                continue
            alpha = acc_alpha / total
            rgb = tuple(int(acc_color[i] / acc_alpha) for i in range(3))
            px[y][x] = (rgb[0], rgb[1], rgb[2], int(round(255 * alpha)))

    if opaque:
        for y in range(size):
            for x in range(size):
                r, g, b, a = px[y][x]
                if a < 255:
                    base = gradient((x + y) / (2.0 * size))
                    px[y][x] = (base[0], base[1], base[2], 255)
    return px


def write_png(path, pixels):
    size = len(pixels)
    raw = bytearray()
    for row in pixels:
        raw.append(0)
        for r, g, b, a in row:
            raw.extend((r, g, b, a))

    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as handle:
        handle.write(png)
    print(f"wrote {path} ({size}x{size})")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    write_png(os.path.join(OUT_DIR, "icon-192.png"), render(192))
    write_png(os.path.join(OUT_DIR, "icon-512.png"), render(512))
    write_png(os.path.join(OUT_DIR, "icon-maskable-512.png"), render(512, maskable=True))
    write_png(os.path.join(OUT_DIR, "apple-touch-icon.png"), render(180, opaque=True))


if __name__ == "__main__":
    main()
