# Contrast, gamma and dynamic range: what the display exposes, and contrast-aware level sets (issue #180)

Follow-up to the level-set prototype ([LEVELSETS.md](LEVELSETS.md), #156). Those YO figures rendered every view
through one fixed log window, which compresses the tissue into the top grays. These are digital images, so the
window, gamma, brightness and contrast each show different structures, and which ones depends on the zoom level. This
note sweeps the viewer's own display controls with Playwright, records what each setting shows per stain and level,
feeds level sets with contrast-aware inputs, recommends viewer defaults, gives machine-readable ranges for training
augmentation ([contrast_ranges.json](contrast_ranges.json)), and re-answers the YO question with unsaturated
figures. Nothing here has a ground truth: agreement across settings is consistency, not accuracy, and the anatomy
is for an annotator to call.

Code: `src/hwseg/levelsets/contrast.py` (transfer function, windows, gamma, local contrast, CLAHE, multi-level Otsu,
multi-structure level sets, stability, ranges), `src/hwseg/levelsets/contrast_figs.py` (figures),
`scripts/contrast_sweep.mjs` (the Playwright sweep), tests in `tests/test_levelsets_contrast.py`.

## Summary

- **The default window is too wide for most of these views.** The app's shader maps `log(I + 1)` from `lo` = 4 to
  `hi` = 9 (gamma 1). In the MITU01 slab 156 views (YO, NN, LEC), the 99.5th percentile of the log counts is 6.2-7.8,
  so tissue never gets brighter than mid-gray. In SChmi53, the YO slab reaches 9, so the same default looks right
  there, while the SChmi53 NN and LEC slabs stay at 5.8-6.2. No fixed default suits them all. A per-view window does
  (next point).
- **Per-view percentile windows plus gamma show the internal structure.** These are: the view's `p1`-`p99.5` with
  gamma 2-3 at levels 5-6, the tissue window `p50`-`p99.9` with gamma 1-2, or Neuroglancer's linear auto range
  (`1-99%`, `5-95%`). They show bands parallel to the surface inside the gyri, thin bright streaks, sulcal fundi and
  vessels. At levels 3-4 they also show nuclei clusters (YO), vessels (LEC, NN) and light-sheet stripes (NN).
- **Low gamma and low windows show the dim end.** These are gamma <= 0.65, or the window `p0.5`-`p60`. They saturate
  the tissue and show the tissue edge, dim tissue outside the main section, background tile and strip steps, and
  dark streaks inside dim regions (NN).
- **Level-set boundaries are stable under global settings and shift under local ones.** The in-tissue class
  boundaries stay within one voxel of the reference (median 0.0-0.3 voxel) across gamma 0.45-2.2 and the
  `p5`-`p95` and tissue windows, in 12-14 of the 14 swept views. Local contrast and CLAHE move them by about a voxel (median
  0.2-0.9) and add boundaries of their own (their tile and kernel scale). The `p0.5`-`p60` window erases the second
  boundary in 11 of 14 views.
- **YO A/B.** At levels 3-4 along the #156 A-to-B line, B lies 0.15-0.35 mm outside the tissue edge in views a and
  b. In view c, B lies inside the tissue, in a dimmer zone along a sulcal wall. In the level-6 box, the "dim strip"
  is mostly the edge ramp (one or two voxels of partial volume), plus a dimming of 0.2-0.4 log units (20-35% in
  counts) over the outer 0.3-1.5 mm. A stable level-set boundary runs parallel to the surface, a median 250-430 um
  deep. Unsaturated renderings show a smoother, slightly dimmer outer zone and a brighter core with fine bands and
  streaks. Figures and numbers are below; what they are is an annotator's call.

## The display transfer function

The app's image layer (`packages/core/src/ng-state.ts`, `NG_SHADER`) has five shader controls. On a uint16 count `I`:

```
l = log(I + 1)
u = clamp((l - lo) / (hi - lo))                         lo, hi: window in log counts (defaults 4, 9; sliders 0-12)
u = clamp((u - 0.5) * contrast + 0.5 + brightness)      contrast 0.2-4 (default 1), brightness -0.5..0.5 (default 0)
gray = u ** gamma                                       gamma 0.2-3 (default 1)
```

`contrast.display` computes exactly this. The bank stores `l` (strips stitched and equalized,
`data.StreamedSlab`), so a setting found in the viewer applies to a bank view unchanged. The only difference is the
strip equalization: the viewer's stitched-slab mode does not equalize strips (the seam correction box is off by
default). Gamma below 1 brightens the dim end; gamma above 1 spreads the bright end. When the model runs, the app's
`exposure` program sets `lo`, `hi` and `gamma` for the field of view. Until then the static defaults apply.

Neuroglancer's own dynamic-range control is the `invlerp` shader control. Its layer panel has **Min-Max**, **1-99%**
and **5-95%** buttons, computed from the data drawn on screen. The app's shader has no `invlerp` control, so these
buttons do not appear for the app's layer. The sweep swaps in an `invlerp` shader
(`emitGrayscale(pow(normalized(), gamma))`, linear in counts), clicks each button, and reads the range back. Linear
scaling of counts is convex in `l`, about a log window with gamma 3-4. Two quirks:

- In slabs with empty margins, the low end comes out as 0 counts, because missing chunks read as zeros.
- **Min-Max** is set by a few bright voxels at levels 3-4, which leaves the image dark (NN 0031 L4, LEC 0030 L3).

## The sweep

`scripts/contrast_sweep.mjs` opens the locally assembled site (`scripts/assemble_pages.sh` of this branch). The page
is the app in stitched-slab mode, as a shared link opens it, streaming the real DANDI zarr data. It runs in headless
Chromium with software WebGL (as in the e2e suite) on an ORCD compute node. The view is centered on each bank box at
2 screen pixels per voxel of the box's level, so Neuroglancer draws about one level finer than the box. Per view:

1. The page loads. A capture counts as settled when no image request is in flight and two panel captures 2.5 s apart
   are identical. Neuroglancer's own readiness flag comes too early with software rendering.
2. Neuroglancer auto range: the `invlerp` shader with **Min-Max**, **1-99%** and **5-95%**, one capture each.
3. The app's shader at its defaults, then 6 windows x 7 gammas. The windows are Neuroglancer's 1-99% range in log
   units (`auto1-99`) and the view's percentiles `p1-99.5`, `p5-95`, `p0.5-99.9`, `upper` (p50-p99.9) and `lower`
   (p0.5-p60), computed over the bank view's voxels with data. The gammas are 0.3, 0.44, 0.65, 1, 1.47, 2.15 and 3.
4. Brightness -0.2, -0.1, 0.1, 0.2 and contrast 0.5 and 2, on `p1-99.5` at gamma 1.

Each capture is the data panel (device scale factor 1). One line per capture in `settings.jsonl` records the exact
controls. Each view's link is saved, so any capture can be reopened in the app. That makes 14 views and 728
captures (not committed; reproduce below). The views are held-out #155 cases (`contrast.SWEEP_VIEWS`):

| stain | subject, slab | views (bank level) |
|---|---|---|
| YO | MITU01 156 | `0032-sulci-0-L6` (a), `0032-cortex-0-L6` (b), `0032-cortex-0-L5` (c), `0032-cortex-0-L4`, `0032-cortex-0-L3` |
| YO | SChmi53 5 | `0035-cortex-0-L4` |
| NN | MITU01 156 / SChmi53 24 | `0031-cortex-0-L4`, `0031-white_matter-0-L5`, `0031-cortex-0-L6`, `0034-cortex-0-L5` |
| LEC | MITU01 156 / SChmi53 19 | `0030-cortex-0-L3`, `0030-vessels-0-L4`, `0030-white_matter-0-L6`, `0033-cortex-0-L5` |

Neuroglancer's auto ranges, in counts. Each value is (low, high) for **1-99%** at the swept zoom:

| view | 1-99% | 5-95% | Min-Max |
|---|---|---|---|
| YO `0032-cortex-0-L6` / `-L5` / `-L4` | 0-411 / 0-474 / 0-658 | 0-342 / 0-405 / 0-489 | 0-509 / 0-648 / 0-1011 |
| YO `0035-cortex-0-L4` (SChmi53) | 0-9414 | 0-6609 | 0-14562 |
| NN `0031-cortex-0-L4` / `0031-white_matter-0-L5` | 97-681 / 10-766 | 343-617 / 12-666 | 39-9514 / 5-1143 |
| LEC `0030-cortex-0-L3` / `0030-vessels-0-L4` | 123-2480 / 51-2289 | 207-1611 / 77-1755 | 47-11658 / 25-6233 |

The counts differ by about 15x between the two YO subjects at the same level. This is why a fixed window cannot
serve both.

## What each setting shows

Read from the captures and the exact bank renderings below. The columns are bank levels: 5-6 have 82-232 um voxels,
3-4 have 20-58 um voxels.

| setting | levels 5-6 | levels 3-4 |
|---|---|---|
| app default (log 4-9, gamma 1) | MITU01: tissue outline only, tissue at or below mid-gray; SChmi53 YO: tissue edge, cortical bands | MITU01: dim, flat; SChmi53 YO: bands across the cortex, pial rim |
| log `p1-99.5` or `p5-95`, gamma 1 | tissue edge, sulci, gyral outline; internal bands faint (tissue gray IQR 0.14) | nuclei speckle (YO), vessels (LEC), region boundaries between cell-dense and cell-sparse tissue |
| log `p1-99.5`, gamma 2.15-3; `upper`, gamma 1-3; NG auto 1-99% or 5-95% (linear) | bands parallel to the surface inside the gyri (YO, NN), a thin bright line under the surface, bright streaks in the gyral cores (YO), sulcal fundi, vessels as bright segments (NN, LEC), strip seams | nuclei clusters and streaks (YO); vessels (LEC, NN); horizontal light-sheet stripes (NN); laminar bands with a dark mid-cortical stripe (SChmi53 YO L4) |
| gamma 0.3-0.65 on `p1-99.5`; `lower` (p0.5-p60) at any gamma | tissue saturates; tissue edge; dim tissue outside the main section (YO a, b); background tile and strip steps (rectangular blocks); dark streaks inside the dim region (NN `0031-white_matter-0-L5`) | boundaries of cell-sparse regions (LEC L3); the edge of dim tissue |
| NG auto Min-Max | close to the 1-99% range at L5-6 | set by a few bright voxels: image mostly black (NN L4, LEC L3) |
| brightness -0.2..0.2, contrast 0.5 / 2 | brightness shifts the window: +0.2 saturates the gyral cores, -0.2 hides the dim region; contrast 2 = a window half as wide (cores saturate), 0.5 = a flat image | the same |
| local z-score (sigma 300 um, 1 mm) | flattens strip-to-strip and slow illumination differences, so bands show everywhere at once; at 300 um, background tile seams and noise show too | at 100 um (zoom figure): nuclei texture dominates; edges and sulcal walls clear |
| CLAHE (2 mm tiles, clip 0.01) | strongest local gradient (1.8x the reference); bands and streaks everywhere; tile-scale halos at the tissue edge | nuclei and vessels at high contrast; tile-scale brightness changes |

Exact renderings of bank views (rows: windows; columns: gamma 0.3-3; bottom row: the app default, NG auto 1-99%,
`p5-95`, local z-scores, CLAHE):

![grid, YO level 6](figures/contrast/grid-0032-cortex-0-L6.png)

![grid, YO level 3](figures/contrast/grid-0032-cortex-0-L3.png)

![grid, NN level 5](figures/contrast/grid-0031-white_matter-0-L5.png)

![grid, LEC level 4](figures/contrast/grid-0030-vessels-0-L4.png)

Viewer captures (stitched slab; the crosshair marks the box center). The tiles are: app default, NG auto 1-99%,
`p1-99.5` at gamma 1, 0.44 and 2.15, `upper` at gamma 1 and 2.15, and `lower` at gamma 1:

![viewer, YO sulci level 6](figures/contrast/viewer-0032-sulci-0-L6.png)

![viewer, YO level 4, SChmi53](figures/contrast/viewer-0035-cortex-0-L4.png)

![viewer, NN level 4](figures/contrast/viewer-0031-cortex-0-L4.png)

![viewer, LEC level 3](figures/contrast/viewer-0030-cortex-0-L3.png)

## Contrast-aware level sets

`contrast.channels` turns one view into nine inputs, each in [0, 1]:

- the reference window `p1-99.5` at gamma 0.45, 1 and 2.2;
- `p5-95`, `upper` and `lower` at gamma 1;
- local z-scores at sigma 300 um and 1 mm;
- CLAHE (2 mm tiles, clip 0.01) on the reference window.

`contrast.stability` runs `structure_levelsets` on each input and compares the results with the reference
(`p1-99.5`, gamma 1). Each input gets several boundaries:

- the tissue boundary: two-class Otsu over the voxels with data;
- two in-tissue boundaries: three-class multi-level Otsu inside the bank's tissue mask.

Each boundary starts from a soft membership and is refined by the region-driven flow of `core.evolve` (20 steps,
curvature term). The comparison has two measures:

- the distance from each reference boundary to the nearest boundary of the other input (the mean symmetric distance
  between zero sets, in voxels of the view's level);
- Dice and the boundary distance per index.

Medians over the 14 views (interquartile range in parentheses):

| input | tissue boundary (voxels) | in-tissue 1 | in-tissue 2 | views within 1 voxel (1 / 2) | tissue clipped white | tissue gray IQR | gradient vs reference |
|---|---|---|---|---|---|---|---|
| `p1-99.5`, gamma 0.45 | 0.44 (0.19-0.80) | 0.06 (0.04-0.17) | 0.18 (0.11-0.29) | 14 / 14 | 0.01 | 0.07 | 0.54 |
| `p1-99.5`, gamma 1 (reference) | 0 | 0 | 0 | 14 / 14 | 0.01 | 0.14 | 1.00 |
| `p1-99.5`, gamma 2.2 | 0.40 (0.26-1.26) | 0.14 (0.08-0.25) | 0.31 (0.23-0.42) | 14 / 14 | 0.01 | 0.22 | 1.58 |
| `p5-95`, gamma 1 | 0.01 (0.00-0.06) | 0.03 (0.01-0.09) | 0.21 (0.09-0.40) | 14 / 14 | 0.10 | 0.21 | 1.11 |
| `upper` (p50-p99.9), gamma 1 | 0.38 (0.22-2.68) | 0.01 (0.01-0.75) | 0.03 (0.01-0.15) | 12 / 14 | 0.00 | 0.25 | 1.55 |
| `lower` (p0.5-p60), gamma 1 | 0.24 (0.13-0.41) | 0.24 (0.08-0.40) | 1.70 (1.41-2.34) | 12 / 3 | 0.82 | 0.00 | 0.50 |
| local z-score, 300 um | 0.96 (0.55-1.51) | 0.77 (0.31-0.93) | 0.85 (0.57-1.04) | 11 / 10 | 0.00 | 0.09 | 0.97 |
| local z-score, 1 mm | 0.55 (0.33-1.00) | 0.32 (0.09-0.61) | 0.59 (0.40-0.79) | 13 / 12 | 0.00 | 0.10 | 0.76 |
| CLAHE, 2 mm tiles | 0.53 (0.22-1.53) | 0.22 (0.14-0.89) | 0.62 (0.46-0.92) | 11 / 11 | 0.01 | 0.19 | 1.83 |

The last three columns describe the rendering, over the bank's tissue mask: the share clipped to white, the
interquartile range of the gray levels, and the mean in-plane gradient of the gray level per mm relative to the
reference. What the table shows:

- **Gamma moves boundaries less than a voxel.** It is monotonic, so it only moves the Otsu thresholds.
- **The tissue window `upper` brings out the in-tissue boundaries (0.01-0.03 voxel from the reference) but moves the
  tissue boundary**, since everything below the view's median goes black.
- **Saturating windows erase structure.** `lower` clips 82% of the tissue to white, and its second in-tissue boundary
  goes away.
- **Local normalization finds boundaries of its own.** Local contrast and CLAHE add boundaries at their kernel and
  tile scales and shift the global ones by about a voxel. They show more at once, but their level sets depend on the
  scale chosen.

These are consistency numbers. No input is "right"; the stable boundaries are the ones that do not depend on the
display.

## Recommended viewer defaults

| stain | levels 5-6 (overview) | levels 3-4 (zoomed in) |
|---|---|---|
| YO | window = the view's p1-p99.5 (voxels with data), gamma 2 (tissue spread is largest at 2-4 on this window; at 1.8-2 on the tissue window) | p1-p99.5, gamma 1.5 (nuclei set the high percentiles; above 2 the tissue between nuclei goes dark) |
| NN | p1-p99.5, gamma 2 (largest spread on the tissue window at 1.6-3) | p1-p99.5, gamma 1.2 |
| LEC | p1-p99.5, gamma 1.5 | p1-p99.5, gamma 1 (vessels set the high end; tissue-window optimum 0.5-0.8) |

The table is read from the per-stain, per-level `gamma` entries of [contrast_ranges.json](contrast_ranges.json)
(medians over 14 held-out views per entry) and from the captures. The window must exclude voxels without data:
zeros from missing chunks pull Neuroglancer's own low percentile to 0.

**No change to the app's static defaults in this branch.** The shader's `lo` and `hi` are fixed uicontrol
defaults and cannot follow the data. A narrower fixed window (for example 3-7) would suit MITU01 but saturate
SChmi53 YO, whose 99.5th percentile is near 9. The change that helps everywhere is a data-dependent start. The app
already computes one: its `exposure` program sets `lo`, `hi` and `gamma` per field of view when a model runs.

**Recommendation for the modes UI: surface a dynamic-range control.** It would be an **Auto** button that sets
`lo` and `hi` to the in-view p1-p99.5 of voxels with data, together with a prominent gamma slider and a
log/linear toggle. Neuroglancer's own **1-99%** button is not available with the app's shader, and it counts
missing data as zeros. Making the control prominent matters because the useful gamma differs by stain, by level
and by subject, and because a gamma change alone takes the same view from "saturated" to "banded" (figures above).
This belongs in the modes UI work, not in this branch.

## Ranges for training augmentation

[contrast_ranges.json](contrast_ranges.json) has one entry per stain and bank level (YO, NN, LEC at levels 3-6,
14 held-out views each), written by `python -m hwseg.levelsets contrast-ranges`. Each entry gives:

- `window_percentiles`: the reference window; the windows whose in-tissue boundaries stayed within one voxel of the
  reference in every swept view of that stain and level (`stable`), and over all views (`stable_all_views`), as low
  and high percentile ranges.
- `gamma`:
  - `range`: the gammas whose tissue spread is at least gamma 1's on the view-wide window `p1-p99.5`;
  - `best`: the gamma of largest tissue spread on that window;
  - `range_upper_window` and `best_upper_window`: the same on the tissue window `p50-p99.9`;
  - `per_view`: the per-view values.
- `window_log_counts_median`: the median `p1-p99.5` window in log counts.
- `brightness` [-0.1, 0.1] and `contrast` [0.7, 1.5]. Brightness +-0.1 kept the tissue unclipped in the sweep and
  +-0.2 did not. The contrast range lies between the swept values that flattened the image (0.5) and clipped it (2).
- `local_contrast.sigma_voxels` and `clahe.tile_voxels` / `clip_limit`, in voxels of the level, so they carry over to
  any zoom.

The transfer function is in the file's `note`. The same function, `contrast.display`, renders a bank view, so an
augmentation can sample `(window, gamma, brightness, contrast)` from these ranges and apply them to the log counts
directly. Training code is not changed here (the training issue covers it).

## The YO question, re-answered with unsaturated figures

The #156 question was about two regions. **A** is the bright core of each gyrus, with thin brighter streaks; the
bank rule calls it gray matter. **B** is a thin dimmer strip just under the tissue surface; the rule calls it white
matter. The three views are those of LEVELSETS.md: subject MITU01, slab 156, YO, session 20210707h22m03s23, plane 8
of each 16-plane box. A and B are the points the #156 arrows point at (`contrast_figs.YO_AB`).

**In the viewer (stitched slab, swept captures cropped to the box).** The four captures are:

- the old-style log window `p1-99.5` at gamma 1;
- Neuroglancer's linear auto 1-99%;
- the tissue window at gamma 2.15;
- the dim-end window `lower`.

![viewer, YO view a](figures/contrast/yo-viewer-a-0032-sulci-0-L6.png)

![viewer, YO view b](figures/contrast/yo-viewer-b-0032-cortex-0-L6.png)

![viewer, YO view c](figures/contrast/yo-viewer-c-0032-cortex-0-L5.png)

**On the bank box.** Each figure has the same view rendered four ways, the in-tissue level sets of three inputs,
and the log-count profile along the line from A through B to the outside (dotted lines: the in-tissue class
thresholds):

![bank, YO view a](figures/contrast/yo-ab-a-0032-sulci-0-L6.png)

![bank, YO view b](figures/contrast/yo-ab-b-0032-cortex-0-L6.png)

![bank, YO view c](figures/contrast/yo-ab-c-0032-cortex-0-L5.png)

**At finer levels.** Each figure shows the same plane at levels 3 and 4, read from the slab (strips stitched and
equalized as in the bank). The marks are A (magenta) and B (cyan). The profile runs along A to B:

![zoom, YO view a](figures/contrast/yo-zoom-a-0032-sulci-0-L6.png)

![zoom, YO view b](figures/contrast/yo-zoom-b-0032-cortex-0-L6.png)

![zoom, YO view c](figures/contrast/yo-zoom-c-0032-cortex-0-L5.png)

What the figures show (measurements, not anatomy):

1. **Where B is.** The tissue edge is the midpoint between the tissue and background log counts. At levels 3 and 4
   along the A-to-B line, the edge is 0.15-0.29 mm before B in view a and 0.32-0.35 mm before B in view b. In both,
   B lies in the background just outside the tissue (log 2.3-3.0). In the level-6 box, B sits on the edge ramp in
   view a (log 4.07, between tissue at about 6 and background at 2.8) and just outside it in view b (2.40). In view c
   (level 5), the tissue continues about 0.7 mm past B along a sulcal wall. There, B (log 5.5) lies in a zone dimmer
   than A (6.2): a dip to 5.4-5.6 about 1 mm before B, then 5.7-5.8 beyond it (level 4).
2. **How large the differences are.** Inside the tissue, the line varies by only 0.2-0.5 log units (20-40% in
   counts). The tissue-to-background step is 2.5-3.5 log units (15-30x). At level 4:
   - view b: 6.05 at A, 5.6-5.95 through the core, 5.5-5.6 over the last 1.5 mm before the edge;
   - view a: 6.0-6.2 in the core, 5.6 over the last 0.6 mm.

   The bank rule's gray/white threshold falls inside this small range. One fixed log window compresses that range
   into a few top gray levels, which is the saturated look of the #156 figures.
3. **Partial volume at level 6.** With 164 x 232 um voxels, the edge ramp spans one or two voxels. Near the edge, the
   mean of planes 6-10 is lower than plane 8, because the surface is oblique to the planes. So at level 6, a rim of
   intermediate values follows the whole surface whatever the tissue is.
4. **Multi-structure level sets.** In-tissue boundary 1 hugs the surface, a median 30-76 um inside the tissue
   boundary: the edge rim. Boundary 2 runs parallel to the surface, a median 250-430 um deep (interquartile range
   about 100-520 um), along every gyrus of views a-c. It separates a smoother outer zone from the brighter core. Both
   boundaries stay within 0.3 voxel of the reference across gamma 0.45-2.2 and the `p5-95` and tissue windows
   (medians over the 14 swept views; table above).
5. **Unsaturated renderings.** Under Neuroglancer's linear auto 1-99%, or the tissue window at gamma 2.15, the
   gyral core (A) shows fine bright lines and streaks. A smoother, slightly dimmer zone follows the surface, and thin
   bright lines run parallel to the surface (views a and b at levels 5-6). The SChmi53 YO view at level 4 shows bands
   across the cortex with a dark mid-cortical stripe (viewer captures above).

Questions for an annotator, with these figures:

1. Is the smoother, dimmer outer zone (from the surface to in-tissue boundary 2, about 0.25-0.45 mm, or to the
   first bright line parallel to the surface) the cortex, and the brighter core with streaks white matter? That would
   invert the bank rule for YO. Or is it the other way round?
2. Is B in view c, the dimmer zone along the sulcal wall, the same tissue as the outer zone in views a and b?
3. Are the thin bright lines parallel to the surface (best seen with linear auto range or gamma 2-3) a boundary to
   label, such as the gray/white junction or a layer?

## Limits

- **No truth.** Every agreement above is between display settings of the same data. The structure names in the
  table are what the images look like; none of them was checked against histology or an annotator.
- **14 views, two subjects per stain.** The ranges file uses 14 held-out views per stain and level for gamma. The
  window stability comes from the 14 swept views only (the NN level-3 entry has none and falls back to all views).
- **Strip equalization.** The bank and the zoom figures use the bank's strip equalization. The viewer captures do
  not, so strip-to-strip brightness steps show in the captures (most at low gamma).
- **The A and B points** are the #156 arrow tips on the level-6 and level-5 boxes. At finer levels, B in views a and
  b falls just outside the tissue, so "B" is better read as "the outer edge band" than as one point.
- **Software rendering.** The captures come from SwiftShader; GPU rendering may differ in the last gray level. The
  settings are exact.

## Reproduce

```bash
# on ORCD; HWSEG_WORK holds the bank and the venv (scikit-image for CLAHE); node 22 + Playwright Chromium (docs/dev/E2E.md)
export PYTHONPATH=$PWD/src M=$HWSEG_WORK/<bank manifest.csv.gz> B=$HWSEG_WORK/<bank dir> OUT=$HWSEG_WORK/contrast-run
python -m hwseg.levelsets contrast-views --manifest $M --bank $B --out $OUT/views.json
bash scripts/assemble_pages.sh $OUT/site                                    # needs the Neuroglancer build (NG_DIST)
SITE=$OUT/site VIEWS=$OUT/views.json OUT=$OUT/sweep node scripts/contrast_sweep.mjs   # a compute node; streams DANDI
python -m hwseg.levelsets contrast --manifest $M --bank $B --out $OUT/stability
python -m hwseg.levelsets contrast-ranges --manifest $M --bank $B --stability $OUT/stability/contrast_stability.json \
  --out docs/models/contrast_ranges.json
python -m hwseg.levelsets contrast-figures --manifest $M --bank $B --stability-dir $OUT/stability --sweep $OUT/sweep \
  --out $OUT/figures                                                        # the YO zoom figures stream DANDI
pytest tests/test_levelsets_contrast.py
```

The sweep takes about 5 minutes per view on 8 CPU cores, 14 views in three parallel jobs. Each `contrast` view takes
about 30 s.
