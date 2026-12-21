# Contrast, gamma and dynamic range: what the display exposes, and contrast-aware level sets (issue #180)

Follow-up to the level-set prototype ([LEVELSETS.md](LEVELSETS.md), #156). Those YO figures rendered every view
through one fixed log window, which compresses the tissue into the top grays. These are digital images, so the
window, gamma, brightness and contrast each show different structures, and which ones depends on the zoom level. This
note sweeps the viewer's own display controls with Playwright, records what each setting shows per stain and level,
feeds level sets with contrast-aware inputs, recommends viewer defaults, gives machine-readable ranges for training
augmentation ([contrast_ranges.json](contrast_ranges.json)), re-answers the YO question with unsaturated figures
and records an annotator's call on it, and checks which level-set contours come from the virtual stitching of
strips. Apart from that one call, nothing here has a ground truth: agreement across settings is consistency, not
accuracy. Structure names in this note describe what the image looks like ("appears as"), not an identification.

Code: `src/hwseg/levelsets/contrast.py` (transfer function, windows, gamma, local contrast, CLAHE, multi-level Otsu,
multi-structure level sets, stability, ranges), `src/hwseg/levelsets/contrast_figs.py` (figures),
`scripts/contrast_sweep.mjs` (the Playwright sweep), tests in `tests/test_levelsets_contrast.py`. CLAHE needs
scikit-image, the `contrast` extra (`pip install -e '.[contrast]'`); without it the CLAHE channel is skipped with a
warning.

## Summary

- **The default window is too wide for most of these views.** The app's shader maps `log(I + 1)` from `lo` = 4 to
  `hi` = 9 (gamma 1). In the MITU01 slab 156 views (YO, NN, LEC), the 99.5th percentile of the log counts is 6.2-7.8,
  so tissue never gets brighter than mid-gray. In SChmi53, the YO slab reaches 9, so the same default looks right
  there, while the SChmi53 NN and LEC slabs stay at 5.8-6.2. No fixed default suits them all. A per-view window does
  (next point).
- **Per-view percentile windows plus gamma show more internal structure.** These are: the view's `p1`-`p99.5` with
  gamma 2-3 at levels 5-6, the tissue window `p50`-`p99.9` with gamma 1-2, or Neuroglancer's linear auto range
  (`1-99%`, `5-95%`). Under them, bands parallel to the surface appear inside the gyri, along with thin bright
  streaks, what appear as sulcal fundi, and segments that appear as vessels. At levels 3-4 they also show speckle
  clusters that appear as nuclei (YO), vessel-like segments (LEC, NN) and light-sheet stripes (NN).
- **Low gamma and low windows show the dim end.** These are gamma <= 0.65, or the window `p0.5`-`p60`. They saturate
  the tissue and show the tissue edge, dim tissue outside the main section, background tile and strip steps, and
  dark streaks inside dim regions (NN).
- **Gamma and window changes leave the in-tissue boundaries in place, as they should.** Gamma and a percentile window
  are monotone transforms of the log counts, so Otsu boundaries are expected to stay put; the check is that the
  level-set flow does not undo this. Across gamma 0.45-2.2 and the `p5`-`p95` window, each in-tissue boundary stays
  within one voxel of the reference boundary of the same index in all 14 swept views (median mean distance 0.03-0.31
  voxel, median 95th percentile 0.11-0.87 voxel). Local contrast and CLAHE are not monotone; they move the boundaries
  by about a voxel (median 0.2-0.9, 95th percentile 0.7-3.9) and add boundaries of their own. Under the `p0.5`-`p60`
  window, the nearest boundary to the reference's second boundary moves more than one voxel in 11 of 14 views.
- **YO A/B: an annotator's call.** In views a and b, A is deeper in the cortex and B is at the tissue boundary. Both
  are cortex. The measurements agree: at levels 3-4 the measured tissue edge is 0.15-0.35 mm before B along the
  #156 line, and in the level-6 box B sits on or just past the edge ramp. So the bank rule's "white matter" at B is
  an edge artifact of the in-tissue intensity classes; for YO here they do not separate gray from white matter.
  The dim outer zone just inside the boundary is cortex; whether it is cell-sparse layer I is a hypothesis only
  (below).
- **Virtual stitching leaves no measurable mark on the in-tissue contours.** On the unequalized stitch (the viewer's
  default) and on the equalized stitch (the bank), the in-tissue contours of views a-c lie near a strip edge and
  parallel to it no more often than chance (3-11% vs 3-11%), and the two stitches give nearly the same contours.
  The artificial contours are elsewhere: off the reference tissue boundary, tracing rectangular background blocks
  (77-83% of the tissue contour under local contrast in views a-c, 47-69% under `lower` in views a and b).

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

At level 4, the 1-99% high end differs by about 15x between the two YO subjects (9414 vs 658 counts). This is why
a fixed window cannot serve both.

## What each setting shows

Read from the captures and the exact bank renderings below. The columns are bank levels: 5-6 have 82-232 um voxels,
3-4 have 20-58 um voxels. Each entry says what the image looks like; none was checked against histology.

| setting | levels 5-6 | levels 3-4 |
|---|---|---|
| app default (log 4-9, gamma 1) | MITU01: tissue outline only, tissue at or below mid-gray; SChmi53 YO: tissue edge, bands across the tissue | MITU01: dim, flat; SChmi53 YO: bands across the tissue, a bright rim along the surface |
| log `p1-99.5` or `p5-95`, gamma 1 | tissue edge, sulci, gyral outline; internal bands faint (tissue gray IQR 0.14) | speckle that appears as nuclei (YO); segments that appear as vessels (LEC); boundaries between denser- and sparser-looking texture |
| log `p1-99.5`, gamma 2.15-3; `upper`, gamma 1-3; NG auto 1-99% or 5-95% (linear) | bands parallel to the surface inside the gyri (YO, NN), a thin bright line under the surface, bright streaks in the gyral cores (YO), what appear as sulcal fundi, bright segments that appear as vessels (NN, LEC), strip seams | speckle clusters and streaks (YO); vessel-like segments (LEC, NN); horizontal light-sheet stripes (NN); bands across the tissue with a dark stripe midway (SChmi53 YO L4) |
| gamma 0.3-0.65 on `p1-99.5`; `lower` (p0.5-p60) at any gamma | tissue saturates; tissue edge; dim tissue outside the main section (YO a, b); background tile and strip steps (rectangular blocks); dark streaks inside the dim region (NN `0031-white_matter-0-L5`) | edges of sparser-looking regions (LEC L3); the edge of dim tissue |
| NG auto Min-Max | close to the 1-99% range at L5-6 | set by a few bright voxels: image mostly black (NN L4, LEC L3) |
| brightness -0.2..0.2, contrast 0.5 / 2 | brightness shifts the window: +0.2 saturates the gyral cores, -0.2 hides the dim region; contrast 2 = a window half as wide (cores saturate), 0.5 = a flat image | the same |
| local z-score (sigma 300 um, 1 mm) | flattens strip-to-strip and slow illumination differences, so bands show everywhere at once; at 300 um, background tile seams and noise show too | at 100 um (zoom figure): speckle texture dominates; edges and sulcal walls clear |
| CLAHE (2 mm tiles, clip 0.01) | strongest local gradient (1.8x the reference); bands and streaks everywhere; tile-scale halos at the tissue edge | speckle and vessel-like segments at high contrast; tile-scale brightness changes |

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
curvature term). Each boundary of an input is compared with the reference boundary of the same index:

- the mean symmetric distance between the two zero sets and its 95th percentile over the boundary voxels of both
  (in voxels of the view's level: the largest in-plane voxel size, 28-232 um);
- Dice of the regions inside them;
- separately, the distance from each reference boundary to the nearest boundary of the input, which shows whether a
  boundary moved or was replaced.

Medians over the 14 views (interquartile range in parentheses); "views within 1 voxel" counts views whose
same-index mean distance is at most one voxel:

| input | tissue boundary: mean; p95 (voxels) | in-tissue 1: mean; p95 | in-tissue 2: mean; p95 | views within 1 voxel (in-tissue 1 / 2) | nearest boundary to in-tissue 2 moves > 1 voxel | tissue clipped white | tissue gray IQR | gradient vs reference |
|---|---|---|---|---|---|---|---|---|
| `p1-99.5`, gamma 0.45 | 0.57 (0.28-0.88); 1.13 | 0.06 (0.04-0.17); 0.26 | 0.18 (0.11-0.29); 0.52 | 14 / 14 | 0 | 0.01 | 0.07 | 0.54 |
| `p1-99.5`, gamma 1 (reference) | 0; 0 | 0; 0 | 0; 0 | 14 / 14 | 0 | 0.01 | 0.14 | 1.00 |
| `p1-99.5`, gamma 2.2 | 0.40 (0.26-1.26); 0.87 | 0.17 (0.12-0.35); 0.53 | 0.31 (0.23-0.42); 0.87 | 14 / 14 | 0 | 0.01 | 0.22 | 1.58 |
| `p5-95`, gamma 1 | 0.01 (0.00-0.06); 0.02 | 0.03 (0.01-0.09); 0.11 | 0.21 (0.09-0.40); 0.56 | 14 / 14 | 0 | 0.10 | 0.21 | 1.11 |
| `upper` (p50-p99.9), gamma 1 | 0.39 (0.22-2.94); 0.85 | 0.01 (0.01-0.75); 0.08 | 0.03 (0.01-0.47); 0.10 | 12 / 12 of 12 | 0 | 0.00 | 0.25 | 1.55 |
| `lower` (p0.5-p60), gamma 1 | 0.42 (0.13-1.88); 0.92 | 0.43 (0.22-0.85); 0.77 | 1.69 (1.40-2.10); 4.05 | 11 / 3 | 11 | 0.82 | 0.00 | 0.50 |
| local z-score, 300 um | 2.73 (1.32-3.89); 15.9 | 0.80 (0.31-1.02); 3.88 | 0.85 (0.57-1.05); 2.76 | 10 / 10 | 4 | 0.00 | 0.09 | 0.97 |
| local z-score, 1 mm | 1.43 (0.52-2.15); 11.1 | 0.32 (0.09-0.61); 0.99 | 0.68 (0.40-0.96); 2.37 | 13 / 11 | 2 | 0.00 | 0.10 | 0.76 |
| CLAHE, 2 mm tiles | 1.21 (0.57-2.21); 5.61 | 0.22 (0.14-0.94); 0.70 | 0.62 (0.58-0.92); 2.39 | 11 / 11 | 3 | 0.01 | 0.19 | 1.82 |

The p95 column gives the median over views of the 95th percentile. Under `upper`, 2 of the 14 views have a different
number of in-tissue boundaries from the reference, so no same-index distance exists for them. The last three
columns describe the rendering, over the bank's tissue mask: the share clipped to white, the interquartile range of
the gray levels, and the mean in-plane gradient of the gray level per mm relative to the reference. What the table
shows:

- **Gamma and windows move boundaries less than a voxel, as expected.** They are monotone transforms, so they can
  only move the Otsu thresholds, and the level sets follow. This confirms that the flow is stable; it is not evidence
  that the boundaries are tissue boundaries.
- **The tissue window `upper` keeps the in-tissue boundaries (0.01-0.03 voxel) but moves the tissue boundary**,
  since everything below the view's median goes black.
- **Saturating windows lose structure.** `lower` clips 82% of the tissue to white. Its second in-tissue boundary
  is more than a voxel from the reference's (same index) in 11 of 14 views, and there the nearest boundary of any
  index also moves more than a voxel.
- **Local normalization finds boundaries of its own.** Local contrast and CLAHE add boundaries at their kernel and
  tile scales (95th percentiles of 3-16 voxels on the tissue boundary, where they trace background blocks) and
  shift the in-tissue ones by about a voxel. They show more at once, but their level sets depend on the scale.

These are consistency numbers. No input is "right".

## Recommended viewer defaults

Measured: the gamma of largest tissue spread (interquartile range of the gray levels over the bank's tissue mask),
searched on 11 gammas from 0.3 to 3 (the swept range, inside the viewer's 0.2-3 slider). This table is generated
from [contrast_ranges.json](contrast_ranges.json) (`contrast.ranges_table`); medians over 14 held-out views per entry:

| stain / level | voxel (um) | views | gamma range, `p1-99.5` | best gamma, `p1-99.5` | views at grid edge | best gamma, `upper` | views at grid edge |
|---|---|---|---|---|---|---|---|
| LEC/L3 | 27.5 | 14 | 1-3 | 2.383 | 43% | 0.599 | 21% |
| LEC/L4 | 55 | 14 | 1-3 | 3 (grid edge) | 64% | 0.754 | 36% |
| LEC/L5 | 110 | 14 | 1-3 | 3 (grid edge) | 86% | 0.754 | 21% |
| LEC/L6 | 220.1 | 14 | 1-3 | 3 (grid edge) | 93% | 1.0715 | 21% |
| NN/L3 | 27.5 | 14 | 1-3 | 3 (grid edge) | 57% | 1 | 29% |
| NN/L4 | 55 | 14 | 1-3 | 3 (grid edge) | 71% | 1.349 | 57% |
| NN/L5 | 110 | 14 | 1-3 | 3 (grid edge) | 93% | 1.504 | 57% |
| NN/L6 | 220.1 | 14 | 1-3 | 3 (grid edge) | 100% | 3 (grid edge) | 57% |
| YO/L3 | 28.3 | 14 | 1-3 | 3 (grid edge) | 93% | 0.3 (grid edge) | 64% |
| YO/L4 | 56.6 | 14 | 1-3 | 3 (grid edge) | 100% | 0.974 | 43% |
| YO/L5 | 113.3 | 14 | 1-3 | 3 (grid edge) | 93% | 1.893 | 7% |
| YO/L6 | 226.6 | 14 | 1-3 | 3 (grid edge) | 93% | 2.138 | 7% |

On the view-wide window `p1-p99.5`, the tissue spread keeps growing up to the viewer's limit in most views: the
optimum is at or beyond gamma 3, so "3" means "as high as the slider goes", not a measured peak. On the tissue window
`upper`, the optimum lies inside the grid for most views at levels 5-6 (YO 1.9-2.1, NN 1.5-3, LEC 0.75-1.1).

Hand-picked (not computed; read from the captures, with the measured values above as a guide). Spread is not the
only goal: at levels 3-4 a high gamma darkens everything between the brightest voxels.

| stain | levels 5-6 (overview) | levels 3-4 (zoomed in) |
|---|---|---|
| YO | window = the view's p1-p99.5 (voxels with data), gamma 2 | p1-p99.5, gamma 1.5 (speckle sets the high percentiles; above 2 the tissue between it goes dark) |
| NN | p1-p99.5, gamma 2 | p1-p99.5, gamma 1.2 |
| LEC | p1-p99.5, gamma 1.5 | p1-p99.5, gamma 1 (vessel-like segments set the high end) |

The window must exclude voxels without data: zeros from missing chunks pull Neuroglancer's own low percentile to 0.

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

- `voxel_um`: the level's voxel size (median over the views of the largest in-plane voxel size), which converts the
  voxel scales below to micrometers: about 28 um at level 3, 55-57 um at level 4, 110-113 um at level 5 and 220-227
  um at level 6 (each level doubles it).
- `window_percentiles`:
  - `reference`: the reference window (p1, p99.5); `windows`: the named windows and their percentiles;
  - `tested`: the window channels tested for stability (`<window>/g<gamma>`: `p1-99.5` at gamma 0.45, 1 and 2.2;
    `p5-95`, `upper` and `lower` at gamma 1);
  - `stable`: the tested channels whose in-tissue boundaries stayed within one voxel of the reference boundary of the
    same index in every swept view of that stain and level, and `stability_views`: how many views that is (0-2; NN
    level 3 has none, so `stable` is null); `stable_all_views`: the same over all 14 swept views.
- `gamma` (measured):
  - `grid`: the searched range, 0.3-3;
  - `range`: the gammas whose tissue spread is at least gamma 1's on the view-wide window `p1-p99.5`;
  - `best`: the gamma of largest tissue spread on that window, with `best_at_grid_edge` (the median best is a grid
    end, so the optimum may lie outside the grid) and `best_at_grid_edge_share` (the share of views where it is);
  - `range_upper_window`, `best_upper_window` and their flags: the same on the tissue window `p50-p99.9`;
  - `per_view`: the per-view values.
- `window_log_counts_median`: the median `p1-p99.5` window in log counts.
- **Priors (`"prior": true`, not measured):** `brightness` [-0.1, 0.1], `contrast` [0.7, 1.5],
  `local_contrast.sigma_voxels` [2, 8] and `clahe.tile_voxels` [8, 32] with `clip_limit` [0.005, 0.02]. They are
  hand-picked from the swept captures (brightness -0.2..0.2 and contrast 0.5 / 2 were swept; local contrast and
  CLAHE at one or two scales), and the micrometer equivalents at the level are given (`sigma_um`, `tile_um`; for
  example sigma 2-8 voxels is 57-227 um at YO level 3 and 453-1813 um at YO level 6).

Stable windows carry little weight: one or two views per entry. `lower` is listed as stable for NN/L6 and YO/L3
because in the single swept view of each its in-tissue boundaries stayed within a voxel; in 11 of the 14 views the
nearest boundary to the reference's second boundary moved more than a voxel (table above). Treat `lower` as a
setting that saturates the tissue, not as a safe augmentation.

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

What the figures show (measurements):

1. **Where B is.** The tissue edge is the midpoint between the tissue and background log counts. At levels 3 and 4
   along the A-to-B line, the edge is 0.15-0.29 mm before B in view a and 0.32-0.35 mm before B in view b. In both,
   B lies in the background just outside the tissue (log 2.3-3.0). In the level-6 box, B sits on the edge ramp in
   view a (log 4.07, between tissue at about 6 and background at 2.8) and just outside it in view b (2.40). In view c
   (level 5), the tissue continues about 0.7 mm past B along a sulcal wall. There, B (log 5.5) lies in a zone dimmer
   than A (6.2): a dip to 5.4-5.6 about 1 mm before B, then 5.7-5.8 beyond it (level 4).
2. **How large the differences are.** Inside the tissue, the line varies by only 0.2-0.5 log units (counts 18-39%
   lower than the core). The tissue-to-background step is 2.5-3.5 log units (a 12-33x ratio in counts). At level 4:
   - view b: 6.05 at A, 5.6-5.95 through the core, 5.5-5.6 over the last 1.5 mm before the edge;
   - view a: 6.0-6.2 in the core, 5.6 over the last 0.6 mm.

   The bank rule's gray/white threshold falls inside this small range. One fixed log window compresses that range
   into a few top gray levels, which is the saturated look of the #156 figures.
3. **Partial volume at level 6.** With 164 x 232 um voxels, the edge ramp spans one or two voxels. Near the edge, the
   mean of planes 6-10 is lower than plane 8, because the surface is oblique to the planes. So at level 6, a rim of
   intermediate values follows the whole surface whatever the tissue is.
4. **Multi-structure level sets.** In-tissue boundary 1 hugs the surface, a median 30-76 um inside the tissue
   boundary: the edge rim. Boundary 2 runs parallel to the surface, a median 250-430 um deep (interquartile range
   about 100-520 um), along every gyrus of views a-c. In these three views, each in-tissue boundary stays within 0.3
   voxel (mean; 95th percentile at most 0.82 voxel) of the reference boundary of the same index across gamma
   0.45-2.2 and the `p5-95` and tissue windows (per view: a 0.12 / 0.24, b 0.12 / 0.23, c 0.16 / 0.29 voxel at
   most, boundaries 1 / 2). As above, that stability is expected from monotone transforms. A contour parallel to the
   surface at a fixed depth is also what any intensity ramp from the surface would produce (edge falloff, partial
   volume, light attenuation into the tissue), so by itself it is not evidence of a tissue boundary.
5. **Unsaturated renderings.** Under Neuroglancer's linear auto 1-99%, or the tissue window at gamma 2.15, the
   gyral core (A) shows fine bright lines and streaks. A smoother, slightly dimmer zone follows the surface, and thin
   bright lines run parallel to the surface (views a and b at levels 5-6). The SChmi53 YO view at level 4 shows bands
   across the tissue with a dark stripe midway (viewer captures above).

### An annotator's call

An annotator looked at these figures. In views a and b, **A is deeper in the cortex and B is at the tissue boundary**
(the pial surface or edge). **Both are cortex.** What follows from that:

- The dimness at B fits edge effects (partial volume at the boundary, point 3) plus the dim outer zone (points 2
  and 4). It is not a separate tissue class.
- The bank rule's "white matter" call at B is an edge artifact of the in-tissue intensity classes. For YO at these
  levels, the in-tissue Otsu classes do not separate gray from white matter, and the white-matter level set of
  [LEVELSETS.md](LEVELSETS.md#yo-band-what-to-look-at) wraps the edge rim, not the gray/white junction.
- For level sets, the in-tissue boundary next to the edge (boundary 1, 30-76 um in) should be treated as a boundary
  artifact, not a structure. The seam check below separates such edge-parallel contours from seam-parallel ones.
- A hypothesis only: the dim band just inside the boundary (to boundary 2, about 0.25-0.45 mm) could be the
  cell-sparse layer I, which in human cortex is about 0.2-0.3 mm thick. An intensity ramp from the edge would give
  the same contour (point 4), so the figures cannot tell the two apart.

Open questions for an annotator:

1. Is the dim band just inside the boundary layer I, or only the edge ramp?
2. Are the thin bright lines parallel to the surface (best seen with linear auto range or gamma 2-3) a boundary to
   label, such as a layer boundary?
3. Where, if anywhere in these boxes, is the gray/white junction, and which display setting shows it best?

## Contours from virtual stitching

The slab is a virtual stitch: strips stacked along y, placed by their OME-Zarr translations, overlaps cross-faded.
The bank (and `data.StreamedSlab(equalize=True)`) also removes a smooth intensity difference inside each overlap; the
viewer's stitched-slab mode does not by default (its seam correction box is off). Strip and tile steps show under low
gamma and local contrast, so they could create level-set boundaries that are not in the tissue. `contrast-seams`
reads each YO box (views a-c) from both stitches at the box's level, renders it four ways (`p1-99.5` at gamma 1 and
0.3, `lower`, local z-score at 300 um), runs the same level sets (tissue boundary, two in-tissue boundaries) and draws
the strip edges (the first and last row of every strip, from the stitch geometry). Per contour (all 16 planes):

- **seam-parallel**: within 2 voxels of a strip edge, with the contour normal within 20 degrees of the y axis;
  **chance**: the share expected if position and orientation were unrelated (share near a strip edge x share with a
  y-axis normal);
- **edge-parallel**: within 2 voxels of the setting's own tissue boundary, normals within 20 degrees;
- **off reference** (tissue boundary only): farther than 2 voxels from the tissue boundary of `p1-99.5` at gamma 1.

| view | setting | tissue: seam-parallel (chance); off reference | in-tissue 1: seam (chance); edge-parallel | in-tissue 2: seam (chance); edge-parallel |
|---|---|---|---|---|
| a `0032-sulci-0-L6` | `p1-99.5`, gamma 1 | 11% (9%); 0% | 11% (10%); 77% | 8% (8%); 42% |
| | `p1-99.5`, gamma 0.3 | 11% (10%); 0% | 11% (10%); 61% | 8% (8%); 39% |
| | `lower` | 24% (18%); 47% | 9% (11%); 33% | 9% (11%); 33% |
| | local z-score, 300 um | 18% (17%); 77% | 11% (11%); 75% | 8% (8%); 40% |
| b `0032-cortex-0-L6` | `p1-99.5`, gamma 1 | 9% (9%); 0% | 10% (9%); 79% | 8% (7%); 47% |
| | `p1-99.5`, gamma 0.3 | 9% (9%); 0% | 9% (9%); 65% | 8% (7%); 46% |
| | `lower` | 19% (18%); 69% | 10% (9%); 31% | 10% (9%); 31% |
| | local z-score, 300 um | 10% (10%); 81% | 10% (9%); 81% | 8% (7%); 41% |
| c `0032-cortex-0-L5` | `p1-99.5`, gamma 1 | 4% (4%); 0% | 4% (5%); 71% | 4% (4%); 17% |
| | `p1-99.5`, gamma 0.3 | 4% (5%); 10% | 5% (5%); 51% | 3% (4%); 13% |
| | `lower` | 5% (5%); 5% | 4% (5%); 60% | 5% (5%); 50% |
| | local z-score, 300 um | 3% (4%); 83% | 3% (3%); 62% | 4% (4%); 30% |

Values are for the unequalized stitch; the equalized stitch differs by at most 1-2 points in every cell (both are in
the figures). What this shows:

- **Strip edges leave no measurable mark on these contours.** Every seam-parallel share is within a few points of
  chance, on both stitches. For YO the overlap correction changes almost nothing (consistent with the app's note
  that it is neutral on YO).
- **The artificial contours are background blocks.** Under local contrast, and under `lower` in views a and b, most
  of the tissue contour lies off the reference tissue boundary, tracing rectangular blocks of different background
  level (columns as well as rows). Their edges do not follow the strip edges, so they are not explained by the strip
  geometry; tile positions inside a strip are not in the OME-Zarr metadata, so they cannot be drawn.
- **In-tissue boundary 1 is mostly edge-parallel** (51-81% within 2 voxels of the tissue boundary, except under
  `lower`), which fits the edge-artifact reading above. Boundary 2 is less so (13-50%).

Figures (rows: unequalized stitch, as the viewer draws it, and equalized stitch, as in the bank; orange dashes: strip
edges; red: tissue boundary; cyan and yellow: in-tissue boundaries 1 and 2; plane 8):

![seams, YO view a](figures/contrast/yo-seams-a-0032-sulci-0-L6.png)

![seams, YO view b](figures/contrast/yo-seams-b-0032-cortex-0-L6.png)

![seams, YO view c](figures/contrast/yo-seams-c-0032-cortex-0-L5.png)

## Limits

- **No truth, apart from one call.** Every agreement above is between display settings of the same data. The
  structure names are what the images look like; none was checked against histology. The only annotation is the
  annotator's call on A and B in YO views a and b.
- **14 views, two subjects per stain.** The ranges file uses 14 held-out views per stain and level for gamma. The
  window stability comes from the 14 swept views only: 0-2 views per stain and level (`stability_views`; NN level 3
  has none).
- **Gamma grid.** Gamma is searched from 0.3 to 3, the viewer's reach. Where the best gamma is a grid end
  (`*_at_grid_edge`), the true optimum may lie outside it.
- **Strip equalization.** The bank and the zoom figures use the bank's strip equalization. The viewer captures do
  not, so strip-to-strip brightness steps show in the captures (most at low gamma).
- **The A and B points** are the #156 arrow tips on the level-6 and level-5 boxes. At finer levels, B in views a and
  b falls at or just outside the tissue edge, which matches the annotator's "B is at the tissue boundary".
- **Seam check.** Three YO views only; strip edges are drawn, tile edges inside a strip are not (not in the
  metadata).
- **Software rendering.** The captures come from SwiftShader; GPU rendering may differ in the last gray level. The
  settings are exact.

## Reproduce

```bash
# on ORCD; HWSEG_WORK holds the bank; install with the contrast extra (pip install -e '.[contrast]', scikit-image for
# CLAHE); node 22 + Playwright Chromium (docs/dev/E2E.md)
export PYTHONPATH=$PWD/src M=$HWSEG_WORK/<bank manifest.csv.gz> B=$HWSEG_WORK/<bank dir> OUT=$HWSEG_WORK/contrast-run
python -m hwseg.levelsets contrast-views --manifest $M --bank $B --out $OUT/views.json
bash scripts/assemble_pages.sh $OUT/site                                    # needs the Neuroglancer build (NG_DIST)
SITE=$OUT/site VIEWS=$OUT/views.json OUT=$OUT/sweep node scripts/contrast_sweep.mjs   # a compute node; streams DANDI
python -m hwseg.levelsets contrast --manifest $M --bank $B --out $OUT/stability
python -m hwseg.levelsets contrast-ranges --manifest $M --bank $B --stability $OUT/stability/contrast_stability.json \
  --out docs/models/contrast_ranges.json
python -m hwseg.levelsets contrast-figures --manifest $M --bank $B --stability-dir $OUT/stability --sweep $OUT/sweep \
  --out $OUT/figures                                                        # the YO zoom figures stream DANDI
python -m hwseg.levelsets contrast-seams --manifest $M --out $OUT/seams      # streams DANDI
pytest tests/test_levelsets_contrast.py
```

The sweep takes about 5 minutes per view on 8 CPU cores, 14 views in three parallel jobs. Each `contrast` view takes
about 30 s.
