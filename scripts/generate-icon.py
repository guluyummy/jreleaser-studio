#!/usr/bin/env python3
"""Generate a 1024x1024 placeholder PNG for JReleaser Studio using only stdlib."""
import struct, zlib, math, os, sys

SIZE = 1024
OUT = sys.argv[1] if len(sys.argv) > 1 else "app-icon.png"

def lerp(a, b, t):
    return a + (b - a) * t

def bg_pixel(x, y):
    # Diagonal gradient: deep indigo -> teal, plus subtle vignette
    t = (x + y) / (2 * SIZE)
    r = int(lerp(30, 13, t))
    g = int(lerp(27, 148, t))
    b = int(lerp(75, 136, t))
    # soft radial highlight top-left
    d = math.sqrt((x - SIZE*0.25)**2 + (y - SIZE*0.25)**2) / SIZE
    h = max(0.0, 1.0 - d * 1.8) * 28
    return (int(min(255, r + h)), int(min(255, g + h)), int(min(255, b + h)))

def rounded_rect(x, y, x0, y0, x1, y1, r):
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r

def in_box_3d(cx, cy, s, d=26):
    # Simple isometric cube: top face + left/right faces, drawn via polygons tested by barycentric-ish
    # Use 2D projections manually below per-pixel with point-in-polygon
    pass

def point_in_poly(x, y, poly):
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if ((y1 > y) != (y2 > y)) and (x < (x2 - x1) * (y - y1) / (y2 - y1 + 1e-9) + x1):
            inside = not inside
    return inside

cx, cy = SIZE / 2, SIZE / 2
s = SIZE * 0.21  # half-width of cube top
h = SIZE * 0.055  # vertical squash for iso
depth = SIZE * 0.24

# Isometric cube vertices centered
top = [(cx, cy - h - depth*0.52), (cx + s, cy - h - depth*0.26), (cx, cy - h), (cx - s, cy - h - depth*0.26)]
left = [(cx - s, cy - h - depth*0.26), (cx, cy - h), (cx, cy - h + depth), (cx - s, cy - h - depth*0.26 + depth)]
right = [(cx, cy - h), (cx + s, cy - h - depth*0.26), (cx + s, cy - h - depth*0.26 + depth), (cx, cy - h + depth)]

raw = bytearray()
for y in range(SIZE):
    raw.append(0)  # filter none
    for x in range(SIZE):
        r, g, b = bg_pixel(x, y)
        # cube shading
        if point_in_poly(x, y, top):
            r, g, b = 125, 211, 252
        elif point_in_poly(x, y, left):
            r, g, b = 45, 212, 191
        elif point_in_poly(x, y, right):
            r, g, b = 20, 184, 166
        # white "J" vertical bar? Draw simple JS monogram: white rounded bar + hook
        # Bar centered slightly left, hook at bottom
        if rounded_rect(x, y, cx - 28, cy - SIZE*0.17, cx + 28, cy + SIZE*0.11, 22):
            r, g, b = 255, 255, 255
        elif rounded_rect(x, y, cx - 118, cy + SIZE*0.03, cx - 30, cy + SIZE*0.13, 22):
            r, g, b = 255, 255, 255
        elif rounded_rect(x, y, cx - 118, cy - SIZE*0.03, cx - 62, cy + SIZE*0.08, 20):
            # cut inner corner impression by blending bg-ish (keep simple: leave)
            pass
        raw.extend((r, g, b, 255))

def chunk(typ, data):
    c = struct.pack(">I", len(data)) + typ + data
    c += struct.pack(">I", zlib.crc32(typ + data) & 0xffffffff)
    return c

png = b"\x89PNG\r\n\x1a\n"
png += chunk(b"IHDR", struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0))
png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
png += chunk(b"IEND", b"")
os.makedirs(os.path.dirname(os.path.abspath(OUT)), exist_ok=True)
with open(OUT, "wb") as f:
    f.write(png)
print(f"wrote {OUT} {len(png)} bytes {SIZE}x{SIZE}")
