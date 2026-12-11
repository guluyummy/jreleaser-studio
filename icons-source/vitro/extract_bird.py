"""Trace the white bird from app-icon.png into a filled SVG path (full-canvas).
Method: luminance mask (bird white vs near-black bg) -> marching-squares contour
via skimage.measure.find_contours at 0.5, keep large contours, simplify with
Douglas-Peucker, emit as one SVG path with fill-rule evenodd so holes (eye gap,
wing slits) stay transparent. Coordinates are canvas 1024 space, y down."""
import sys
import numpy as np
from PIL import Image

SRC = "app-icon.png"
OUT = "icons-source/vitro/layers/bird.svg"

im = Image.open(SRC).convert("RGB")
a = np.asarray(im).astype(np.float64)
lum = 0.299 * a[:, :, 0] + 0.587 * a[:, :, 1] + 0.114 * a[:, :, 2]
mask = (lum > 128).astype(np.float64)

from skimage import measure
contours = measure.find_contours(mask, 0.5)
print(f"found {len(contours)} contours")
kept = []
for c in contours:
    # c is (row, col) = (y, x); area via shoelace
    x, y = c[:, 1], c[:, 0]
    area = 0.5 * abs(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))
    if area > 60:
        kept.append((area, c))
kept.sort(key=lambda t: -t[0])
print("kept areas:", [round(a) for a, _ in kept])

def simplify(pts, tol):
    if len(pts) < 3:
        return pts
    keep = np.zeros(len(pts), dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i0, i1 = stack.pop()
        if i1 - i0 < 2:
            continue
        p0, p1 = pts[i0], pts[i1]
        d = p1 - p0
        L = np.hypot(d[0], d[1])
        if L == 0:
            dists = np.hypot(*(pts[i0+1:i1] - p0).T)
        else:
            dists = np.abs(np.cross(d, pts[i0+1:i1] - p0)) / L
        k = int(np.argmax(dists))
        if dists[k] > tol:
            keep[i0 + 1 + k] = True
            stack += [(i0, i0 + 1 + k), (i0 + 1 + k, i1)]
    return pts[keep]

def path_for(c, tol):
    pts = np.column_stack([c[:, 1], c[:, 0]])  # x, y
    # drop duplicate closing point if present
    if np.allclose(pts[0], pts[-1]):
        pts = pts[:-1]
    pts = simplify(pts, tol)
    parts = []
    for i, (x, y) in enumerate(pts):
        parts.append(f"{'M' if i == 0 else 'L'}{x:.1f},{y:.1f}")
    return " ".join(parts) + " Z", len(pts)

for tol in (1.2, 2.0):
    total_pts = 0
    ds = []
    for _, c in kept:
        d, n = path_for(c, tol)
        ds.append(d)
        total_pts += n
    print(f"tol={tol}: points={total_pts} path_chars={sum(len(d) for d in ds)}")
    if tol == 2.0:
        final_ds = ds

svg = ('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" '
       'viewBox="0 0 1024 1024"><path fill-rule="evenodd" fill="#ffffff" d="'
       + " ".join(final_ds) + '"/></svg>\n')
with open(OUT, "w") as f:
    f.write(svg)
print(f"wrote {OUT} ({len(svg)} chars)")
