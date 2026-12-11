# JReleaser Studio — Liquid Glass icon (Vitro)

Source document: `JReleaserStudio.icon/` (Icon Composer `.icon`, edited by JSON
and rendered with the installed Vitro CLI; no GUI step was needed).

## Layers

- Root fill (background): vertical linear gradient
  `#232329` (top, srgb 0.137/0.137/0.169) → `#09090D` (bottom), dark
  appearance `system-dark`, mono solid 0.08 gray. The system applies the
  rounded-square mask and rim.
- Group `Foreground` (glass is on by default):
  - layer `bird` ← `Assets/bird.svg`: the original white bird/J silhouette
    traced from the previous `app-icon.png` (marching squares + Douglas–Peucker
    tol 0.7; IoU 0.982 vs. the original mask, recall 99.7%). Full-canvas
    1024×1024, single filled path, no strokes.
  - fill: default/dark automatic (artwork white; dark re-graded to
    srgb 0.93 gray), mono pure white (subject is the lightest element).
- Materials (group): specular `outside`, translucency 35%, blur-material 0.35,
  refraction (depth 0.25, strength 0.65), neutral shadow 60%, individual
  lighting. `features: [specular-location, refractivity]`.

Note: a separate flat backdrop group was tried first and removed — the root
fill already supplies the dark glass bed, and a second group only added
flattening and mono risk. One glass group keeps small sizes (16/32px) legible.

## Commands used (Vitro 0.2 (2), `.build/Vitro.app/Contents/Resources/vitro`)

```sh
vitro doctor
vitro check JReleaserStudio.icon
vitro render JReleaserStudio.icon --appearance all --overview -o renders/v4-all
vitro verify JReleaserStudio.icon -o renders/verify-v4   # actool + ictool compare
```

`vitro verify` result: default 0.30 / dark 0.29 levels mean, mono 0.00;
0.0% pixels over 8 levels in every appearance. The render's alpha mask is
pixel-identical to the previous `app-icon.png` (max alpha diff 0), so the
export meets the `scripts/process-app-icon.py` requirements (1024×1024 RGBA,
transparent rounded corners, no white border/shadow) without re-running it;
saved as 8-bit RGBA PNG.

## Delivery

`app-icon.png` replaced by the Vitro default render, then
`npx tauri icon app-icon.png` regenerated `src-tauri/icons/` (51 files:
png/icns/ico + android/ios/appx sets). `src-tauri/tauri.conf.json` unchanged.

Previews: `final/preview-sheet.png` (old vs new, 16/32/64px, wing crop),
`renders/v4-all/` (six appearances), `renders/verify-v4/` (ictool comparison).
Not committed.
