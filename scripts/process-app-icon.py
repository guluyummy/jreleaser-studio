#!/usr/bin/env python3
"""Process the uploaded app-icon artwork into a clean 1024x1024 RGBA source icon.

Source: 1600x1600 JPEG (white background, centered black rounded square with a
white bird/J mark, plus a soft drop shadow). Output: app-icon.png, 1024x1024
RGBA, tight square around the black rounded square only -- no white margin,
no shadow residue, transparent corners outside the rounded corners.

Run with the system Python (it ships Pillow + numpy on this machine):
    /usr/bin/python3 scripts/process-app-icon.py [source.jpg] [app-icon.png]
(The default `python3` on PATH here has no PIL; do not pip-install for this.)

Method
------
1. Measure: threshold luminance < 80 to find the dark square's bounding box
   (the shadow is >= ~204 luminance, far above the threshold, so the shadow
   never enters the measurement; the square is ~957x970 px, centered at
   ~(799.5, 799.5) in the 1600x1600 source).
2. Fit each corner arc with an algebraic circle fit over the lum<80 boundary
   points near that corner (fitted centers/radii are printed when run).
3. Alpha is *geometric*, not luminance-derived (luminance-derived alpha would
   wrongly make the white bird transparent): alpha = coverage of the fitted
   rounded rectangle, eroded by 1.2 px, supersampled 4x4. Inside the square
   alpha is 255 everywhere; outside the eroded edge alpha is exactly 0, which
   drops the white background and the shadow completely. The 1.2 px erosion
   also discards the JPEG anti-aliasing fringe pixels on the square's edge.
4. Crop the tight centered square (side = max fitted width/height), attach
   the geometric alpha, premultiply, resize to 1024x1024 (LANCZOS),
   unpremultiply, and save as RGBA PNG. RGB inside the square (black fill and
   white bird) is the source artwork untouched apart from this one resize.
"""

import math
import sys

import numpy as np
from PIL import Image

SIZE = 1024
ERODE = 1.2          # px inset of the alpha mask inside the fitted edge
SUPERSAMPLE = 4      # alpha coverage supersampling factor
CORNER_WINDOW = 230  # px of boundary points used per corner fit
DARK = 80            # luminance threshold for "is the black square"


def circle_fit(pts):
    """Algebraic (Kasa) circle fit. pts: list of (x, y). Returns (cx, cy, r)."""
    pts = np.asarray(pts, dtype=np.float64)
    x, y = pts[:, 0], pts[:, 1]
    A = np.column_stack([2 * x, 2 * y, np.ones_like(x)])
    b = x * x + y * y
    sol, *_ = np.linalg.lstsq(A, b, rcond=None)
    cx, cy, c = sol
    r = math.sqrt(max(0.0, c + cx * cx + cy * cy))
    err = np.abs(np.hypot(x - cx, y - cy) - r)
    return cx, cy, r, float(err.mean()), float(err.max())


def main():
    default_src = "/Users/qianyian/Library/Application Support/alma/attachments/ec2c4f15b5815a4b/photo-1.jpg"
    src = sys.argv[1] if len(sys.argv) > 1 else default_src
    out = sys.argv[2] if len(sys.argv) > 2 else "app-icon.png"

    im = Image.open(src).convert("RGB")
    W, H = im.size
    arr = np.asarray(im).astype(np.float64)
    lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    dark = lum < DARK

    ys, xs = np.nonzero(dark)
    left0, right0 = int(xs.min()), int(xs.max())   # pixel indices, inclusive
    top0, bottom0 = int(ys.min()), int(ys.max())
    print(f"source {W}x{H}; lum<{DARK} bbox x[{left0},{right0}] y[{top0},{bottom0}] "
          f"({right0-left0+1}x{bottom0-top0+1})")

    def first_dark_row(y, x0, x1):
        row = dark[y, x0:x1]
        idx = np.nonzero(row)[0]
        return x0 + int(idx[0]) if idx.size else None

    def last_dark_row(y, x0, x1):
        row = dark[y, x0:x1]
        idx = np.nonzero(row)[0]
        return x0 + int(idx[-1]) if idx.size else None

    def first_dark_col(x, y0, y1):
        col = dark[y0:y1, x]
        idx = np.nonzero(col)[0]
        return y0 + int(idx[0]) if idx.size else None

    def last_dark_col(x, y0, y1):
        col = dark[y0:y1, x]
        idx = np.nonzero(col)[0]
        return y0 + int(idx[-1]) if idx.size else None

    X1, Y1 = left0 + 400, top0 + 400
    X0, Y0 = right0 - 400, bottom0 - 400
    win = CORNER_WINDOW
    corners = {}
    pts = [(first_dark_row(y, left0, X1), y) for y in range(top0, top0 + win)]
    pts += [(x, first_dark_col(x, top0, Y1)) for x in range(left0, left0 + win)]
    corners["TL"] = circle_fit([p for p in pts if p[0] is not None])
    pts = [(last_dark_row(y, X0, right0 + 1), y) for y in range(top0, top0 + win)]
    pts += [(x, first_dark_col(x, top0, Y1)) for x in range(right0 - win + 1, right0 + 1)]
    corners["TR"] = circle_fit([p for p in pts if p[0] is not None])
    pts = [(first_dark_row(y, left0, X1), y) for y in range(bottom0 - win + 1, bottom0 + 1)]
    pts += [(x, last_dark_col(x, Y0, bottom0 + 1)) for x in range(left0, left0 + win)]
    corners["BL"] = circle_fit([p for p in pts if p[0] is not None])
    pts = [(last_dark_row(y, X0, right0 + 1), y) for y in range(bottom0 - win + 1, bottom0 + 1)]
    pts += [(x, last_dark_col(x, Y0, bottom0 + 1)) for x in range(right0 - win + 1, right0 + 1)]
    corners["BR"] = circle_fit([p for p in pts if p[0] is not None])

    for name, (cx, cy, r, mean_err, max_err) in corners.items():
        print(f"{name}: center=({cx:.1f},{cy:.1f}) R={r:.1f} "
              f"mean_err={mean_err:.2f}px max_err={max_err:.1f}px")
        assert 150.0 < r < 300.0, f"implausible corner radius for {name}"

    # Fitted outer extents of the square (source pixel-edge coordinates).
    L = min(corners["TL"][0] - corners["TL"][2], corners["BL"][0] - corners["BL"][2])
    Rr = max(corners["TR"][0] + corners["TR"][2], corners["BR"][0] + corners["BR"][2])
    T = min(corners["TL"][1] - corners["TL"][2], corners["TR"][1] - corners["TR"][2])
    B = max(corners["BL"][1] + corners["BL"][2], corners["BR"][1] + corners["BR"][2])
    print(f"fitted extents: width={Rr-L:.1f} height={B-T:.1f} "
          f"center=({(L+Rr)/2:.1f},{(T+B)/2:.1f})")

    # Tight centered square crop covering the whole fitted square.
    side = int(math.ceil(max(Rr - L, B - T)))
    ox = int(round((L + Rr) / 2 - side / 2))
    oy = int(round((T + B) / 2 - side / 2))
    print(f"crop: origin=({ox},{oy}) side={side}")

    # Geometric alpha coverage of the eroded fitted rounded rectangle,
    # supersampled. Coordinates are source pixel-edge coordinates: the crop
    # pixel (i, j) spans [ox+i, ox+i+1) x [oy+j, oy+j+1).
    e = ERODE
    cov = np.zeros((side, side), dtype=np.float64)
    offs = (np.arange(SUPERSAMPLE) + 0.5) / SUPERSAMPLE
    for sy in offs:
        Y = oy + np.arange(side)[:, None] + sy          # (side, 1)
        for sx in offs:
            X = ox + np.arange(side)[None, :] + sx      # (1, side)
            inside = (X >= L + e) & (X <= Rr - e) & (Y >= T + e) & (Y <= B - e)
            for name, (cx, cy, r, _, _) in corners.items():
                if name == "TL":
                    zone = (X < cx) & (Y < cy)
                elif name == "TR":
                    zone = (X >= cx) & (Y < cy)
                elif name == "BL":
                    zone = (X < cx) & (Y >= cy)
                else:
                    zone = (X >= cx) & (Y >= cy)
                if zone.any():
                    circ = (X - cx) ** 2 + (Y - cy) ** 2 <= (r - e) ** 2
                    inside = np.where(zone, circ, inside)
            cov += inside
    cov /= SUPERSAMPLE * SUPERSAMPLE

    crop = arr[oy:oy + side, ox:ox + side]               # float RGB
    alpha = cov * 255.0
    premul = crop * (alpha[:, :, None] / 255.0)

    premul_img = Image.fromarray(np.clip(np.round(premul), 0, 255).astype(np.uint8), "RGB")
    alpha_img = Image.fromarray(np.clip(np.round(alpha), 0, 255).astype(np.uint8), "L")
    premul_r = premul_img.resize((SIZE, SIZE), Image.LANCZOS)
    alpha_r = alpha_img.resize((SIZE, SIZE), Image.LANCZOS)

    a = np.asarray(alpha_r).astype(np.float64)
    p = np.asarray(premul_r).astype(np.float64)
    rgb = np.zeros_like(p)
    nz = a > 0
    rgb[nz] = np.clip(p[nz] * 255.0 / a[nz][:, None], 0, 255)
    rgba = np.dstack([np.round(rgb), np.round(a)]).astype(np.uint8)
    rgba[a == 0] = (0, 0, 0, 0)
    Image.fromarray(rgba, "RGBA").save(out, "PNG")

    # Self-checks.
    res = Image.open(out)
    ra = np.asarray(res)[:, :, 3]
    print(f"wrote {out}: mode={res.mode} size={res.size}")
    print(f"corner alpha TL/TR/BL/BR = {ra[0,0]}/{ra[0,-1]}/{ra[-1,0]}/{ra[-1,-1]} (must be 0)")
    print(f"center alpha = {ra[SIZE//2, SIZE//2]} (must be 255); "
          f"transparent px = {(ra == 0).mean() * 100:.1f}%, opaque px = {(ra == 255).mean() * 100:.1f}%")
    assert res.size == (SIZE, SIZE) and res.mode == "RGBA"
    assert ra[0, 0] == ra[0, -1] == ra[-1, 0] == ra[-1, -1] == 0
    assert ra[SIZE // 2, SIZE // 2] == 255


if __name__ == "__main__":
    main()
