# Zoom-aware labels: tissue, gray / white matter, depth bands (issue #209, stage 1)

Training labels for the existing 3-D U-Net at every zoom of the snapshot bank (levels 0-6, about 3-200 um per
pixel), built on the #202 level-set pipeline ([LEVELSET-PIPELINE.md](LEVELSET-PIPELINE.md)). White matter and the
depth structure of the cortex stay named classes. The #202 rule that named white matter by a per-stain intensity
sign is demoted to a reported check; the decision is made on **cell density**, which differs between cortex and
white matter whatever the stain makes bright. This stage makes and validates the labels; it trains nothing. A
general multiscale model is out of scope (#206).

Code: `src/hwseg/levelsets/density.py` (blob detector, density maps, profile segmentation), `zoomlabels.py`
(coarse labels, fine context, depth bands, per-view labels and masks, provenance), `zoomlabels_eval.py` (phantom,
myelin and bank-stack runs, figures, report), `phantom.density_phantom`; CLI `python -m hwseg.levelsets
zoom-phantom | zoom-views | zoom-myelin | zoom-report`; tests in `tests/test_levelsets_zoomlabels.py`. NumPy and
SciPy only.

**What is verified, and how.** Accuracy is measured on synthetic density phantoms with known labels, on held-out
seeds *and* a held-out geometry family. On real data there is no human gray/white or layer annotation (see
Limits); the white-matter call is compared with same-sample myelin (MBP) and axon (SMI312) stains, whose split is
itself a program rule (`source="program"`), so those numbers are consistency, not accuracy. Everything on bank
stacks is consistency.

## Summary

- **Coarse gray / white matter on phantoms (known truth): good.** On held-out seeds of the training geometry
  (crown, 20 phantoms) balanced accuracy is **0.975 +- 0.013** (per-class F1: gray 0.954, white 0.961; white
  matter named 20/20), against 0.824 +- 0.125 for the #202 default (intensity split, intensity-sign naming; named
  14/20), 0.755 for the old rule and 0.664 for the trivial all-gray call. On the held-out geometry family (fundus,
  10 phantoms) it is **0.966 +- 0.020** (F1 white 0.953) against 0.878 (#202 default), 0.730 (old) and 0.662
  (trivial). It holds for both stain kinds (held-out crown: nuclear 0.981, neuronal 0.969; #202 default 0.835 and
  0.814). The ablations show that both halves matter: the density split named by the intensity sign reaches 0.866
  (named 13/20), the intensity split named by density 0.875.
- **Depth bands on phantoms: not good enough.** Held-out crown 0.541 +- 0.305 balanced accuracy (fundus 0.463 +-
  0.257), barely above equal-thickness bands with the same number of bands (0.519; 0.419) and well above the
  intensity profile (0.352; 0.439) and the trivial band (0.220; 0.210). The same change-point method on the **true**
  surfaces reaches 0.774 (boundary error 29 um against 158 um), so the loss is in the surfaces (mostly the
  white-matter surface on the fine grid), not in the profile segmentation. The number of bands is off by 1.15 on
  average.
- **White matter against same-sample myelin / axon stains (program truth, two samples): mixed to negative.** On
  mEhm 112O6R8 the new call agrees weakly (MCC 0.108 [0.064, 0.153] with MBP, 0.214 [0.146, 0.281] with SMI312;
  plane-bootstrap 95% intervals), better than the #202 default (0.049, -0.082). On mEhm ADO6R8 it disagrees (MCC
  -0.266 with MBP, -0.045 with SMI); the #202 default names nothing there. The two references agree with each other
  only moderately (MCC 0.375 and 0.126), so neither sample settles accuracy.
- **Bank stacks (no truth).** The cell-density channel is made from the cell / nuclear stains YO and NN only.
  LEC (lectin) marks vessels, so its puncta are not cells: the 7 LEC stacks get tissue / background labels only, with
  gray / white and depth bands marked unavailable. White matter is named in **14 of 14** YO / NN stacks, including
  all 9 tagged "cortex". Because the candidate is the lowest of four phases, the density test is biased toward
  naming, and there is no phantom without white matter to measure its false-positive rate. The intensity sign agrees
  with the density call in 6 of 14. YO and NN labelled at the same boxes agree on gray / white at level 5 with MCC
  0.73 and 0.52 (consistency, same pipeline). The A/B call (one annotator) passes in all three views.
- **Trainability.** Tissue / background labels and the masks are ready. The gray / white labels are accurate on
  phantoms but not validated on real tissue, and on one of two myelin samples they disagree with the reference; the
  depth bands are no better than equal-thickness bands. Recommended use: train the tissue head on these labels; keep
  gray / white and depth bands masked (or as a low-weight auxiliary head) until a no-white-matter phantom set, a
  naming test that does not select the minimum, and some human gray / white annotation exist.


## Design

### 1. Cell-density channel (`density.py`; YO and NN only)

Only the cell / nuclear stains YO and NN (`zoomlabels.CELL_STAINS`) get a density channel. LEC (lectin) is a
vasculature stain: its bright puncta are vessels, so it gets the #202 tissue level set and tissue / background labels
only, and gray / white and depth bands are unavailable for LEC views. A vessel-density cue for LEC (fewer vessels in
white matter) is not built or validated here.

Bright blobs are found plane by plane with a scale-normalized Laplacian of Gaussian at diameters 8, 12, 17 and
24 um (threshold: median + 3 robust SD of each scale's response over the tissue interior; a blob is a 3 x 3 x 3
maximum over scale and position; 25 um next to the tissue edge excluded). It runs on **bank level 1** (7.25 x 5.13
um in plane) over the whole box of the level-5 view, every 4th plane. Level 2 is too coarse: every diameter falls
under the minimum sigma there, so cell size carries no information. The 3-D detector `synth_det3d`
([SYNTH-DETECT.md](SYNTH-DETECT.md)) is validated only at in-plane spacing up to 5.25 um, so it is not used.

The blobs become maps per mm^2 of tissue interior: all cells, large cells (diameter >= 12 um), the large fraction
and the mean log diameter, smoothed at 250 um on the coarse grid and 50 um on the fine grid. The same blobs give
the channel at both zooms: block means on the coarse grid, where nuclei are not resolved, and the fine maps where
they are.

### 2. Coarse labels (`zoomlabels.coarse_labels`, about 20-160 um per pixel; made at level 5)

1. #202 normalization, features and tissue level set with the 300 um edge band.
2. Feature stack: 150 um-smoothed intensity, log cell density, log large-cell density (Gauss-rank).
3. White-matter candidate (`wm_phase`): four-phase vector Chan-Vese inside the tissue below the band; the phase with
   the lowest median large-cell density, grown into connected deep tissue below the midpoint of its median and the
   rest's, islands < 0.5 mm^2 removed. Two phases are not enough: a cell-sparse superficial band and white matter
   both have few large cells.
4. **Naming test** (`split_test`; replaced after the #209 review). The detected cells are split at random into two
   halves (`density.split_detections`, seed 209). Steps 1-3 are run on half A's density maps to choose a candidate;
   the test is made on half B, whose noise is independent of that choice under a Poisson cell process. White matter
   is named only if all four hold:
   - B's median log large-cell density in the candidate is lower than in the rest of the deep tissue by >= 0.5
     pooled robust SD (the #202 effect floor);
   - and lower by >= log 2, i.e. at most half the density (an assumed floor: white matter holds few neurons);
   - the candidate lies deeper than the rest (median distance to the tissue edge);
   - the candidate holds at least half of the deepest decile of the deep tissue (white matter has no denser tissue
     beneath it; a sparse lamina has).

   The labels themselves come from steps 1-3 on all cells. If the test fails, no white matter is named and gray /
   white is **unavailable** for every view of the stack (masked in the loss, not background). **Even when it
   passes, gray / white and depth bands are unavailable by default** (`NAMING_VALIDATED = False`): the test names
   a deep, sparse lamina as white matter on laminar phantoms without white matter (Results), and it is not
   validated on real tissue. The call and its labels are kept in the arrays for inspection. The previous rule
   (the lowest of four phases tested on the same voxels) is kept in the record as `same_cells` and is circular: it
   named white matter on every phantom without white matter.
5. **Intensity check** (`intensity_check`): the #202 per-stain sign (YO/NN: white matter dimmer; MBP/SMI312:
   brighter) evaluated on the same two phases and reported with whether it agrees. It decides nothing and is not
   reported for LEC.

### 3. Fine context and depth bands (`fine_context`, about 1-20 um per pixel)

1. The coarse pial and white-matter surfaces are upsampled to the level-1 grid and refined there: the pial surface
   within one coarse voxel by the per-plane tissue rule, the white-matter surface within 1.5 coarse voxels at the
   midpoint of the fine large-cell density medians of white and gray matter.
2. Normalized depth = pial distance / (pial + white-matter distance), in plane, where both distances are shorter than
   the distance to a box face or missing data (`reliable_depth`).
3. Profile along depth (40 bins): log cell density, large fraction, mean log diameter, each standardized by its
   bin-to-bin noise. Dynamic-programming segmentation with BIC (`density.segment_profile`, at most 8 segments, at
   least 3 bins each), then a cut is kept only if some feature changes by at least its floor (log density 0.15,
   large fraction 0.075, mean log diameter 0.05) and by 4 standard errors (`merge_segments`).
4. Bands are numbered 1..K from the pial surface. They are **depth bands, not layers I-VI**: no layer names, and K
   is whatever the profile supports.

### 4. Per-view labels and masks (`view_labels`)

Each bank view of a zoom stack (same centre, levels 0-6) is labelled from its stack's context:

| output | values |
|---|---|
| `region` | 0 background, 1 tissue not decided (edge band, or no white matter named), 2 gray matter, 3 white matter |
| `depth` | 0 none, 1..K depth band |
| `ignore_tissue` | no data, outside the context (level 6 views are larger than the level-5 context), and at zooms finer than the grid a surface was made on, one voxel of that grid around the surface |
| `ignore_region` | `ignore_tissue` + edge band + undecided tissue + one voxel around the white-matter surface |
| `ignore_depth` | everything except decided gray matter with a band; one fine voxel around each band boundary |
| `available` | per class: background and tissue always; gray and white matter only where the naming test passed **and** `NAMING_VALIDATED` is set (it is not); depth bands only at pixels <= 20 um (geometric mean of the in-plane sides), where white matter is named and K >= 2 |

A class that a zoom cannot show is masked in the loss (`available`), never counted as background.

### 5. Provenance

Each stack record, the phantom record (`zoom_phantom.json`) and each myelin record carry the pipeline version
(zoomlabels-2), every setting (`params_record`), the git commit with a whole-repository dirty flag, the Python, NumPy
and SciPy versions, and their inputs: for stacks the bank version and view ids, for stacks and myelin the DANDI zarr
ids of every strip read and their checksums from the archive (`zarr_checksums`), for phantoms the generator version.
All records in this document were made from a clean checkout of one commit (RUNSHA).

## Results

### Phantoms (synthetic truth: accuracy)

`phantom.density_phantom`: a cortex of 3-6 depth bands whose small- and large-cell densities and large-cell
diameter differ (Dirichlet thicknesses, random densities), white matter with five times fewer large cells than the
sparsest band, a random gray/white background offset (so the intensity sign flips from seed to seed), edge falloff,
a bias plane, noise and a missing corner. Cells are rendered on a level-1 grid (7.25 x 5.13 um, 4 planes of 82 um)
and block-averaged to the level-5 grid. Nuclear (YO-like) and neuronal (NN-like: small cells faint) stain kinds
alternate. Sets: tuning (crown seeds 0-3, used for every decision in the ledger), held-out crown (seeds 100-119) and
held-out geometry family "fundus" (seeds 200-209: a sulcus fundus with white matter outside the gray-matter ring).
Mean +- SD over phantoms.

**Coarse gray / white matter (level 5)**

| set | method | BA | MCC | F1 gray | F1 white | WM named |
|---|---|---|---|---|---|---|
| held-out crown (20) | trivial: all tissue gray | 0.664 +- 0.002 | 0.613 +- 0.084 | 0.646 | 0.000 | 0/20 |
| | old (#172/#187) | 0.755 +- 0.205 | 0.653 +- 0.289 | 0.661 | 0.612 | 20/20 |
| | #202 default (intensity split, intensity sign) | 0.824 +- 0.125 | 0.784 +- 0.144 | 0.764 | 0.593 | 14/20 |
| | #202 split, density naming | 0.875 +- 0.088 | 0.833 +- 0.102 | 0.778 | 0.791 | 19/20 |
| | density split, intensity sign | 0.866 +- 0.153 | 0.850 +- 0.166 | 0.867 | 0.627 | 13/20 |
| | **new (density split, density naming)** | **0.975 +- 0.013** | **0.960 +- 0.022** | 0.954 | 0.961 | 20/20 |
| held-out fundus (10) | trivial: all tissue gray | 0.662 +- 0.004 | 0.381 +- 0.054 | 0.561 | 0.000 | 0/10 |
| | old (#172/#187) | 0.730 +- 0.212 | 0.405 +- 0.480 | 0.575 | 0.614 | 10/10 |
| | #202 default | 0.878 +- 0.121 | 0.759 +- 0.201 | 0.806 | 0.730 | 8/10 |
| | #202 split, density naming | 0.939 +- 0.043 | 0.860 +- 0.084 | 0.884 | 0.921 | 10/10 |
| | density split, intensity sign | 0.848 +- 0.160 | 0.709 +- 0.293 | 0.772 | 0.578 | 6/10 |
| | **new** | **0.966 +- 0.020** | **0.911 +- 0.071** | 0.924 | 0.953 | 10/10 |
| tuning crown (4) | new | 0.922 +- 0.093 | 0.884 +- 0.131 | 0.844 | 0.899 | 4/4 |

Per stain kind (held-out crown / fundus, new vs #202 default): nuclear 0.981 / 0.958 vs 0.835 / 0.840; neuronal
0.969 / 0.973 vs 0.814 / 0.915. The upsampled fine-grid gray / white labels score the same as the coarse ones
(0.975, 0.962). The mean white-matter boundary distance is 163 +- 102 um on crown (2 level-5 voxels) and about
750 um on fundus for every method, where the white matter reaches the box faces and the missing corner; read the
per-class F1 there.

**Depth bands (level-1 grid, inside true gray matter)**

| set | method | BA | MCC | boundary error (um) | abs(K error) |
|---|---|---|---|---|---|
| held-out crown (20) | trivial: majority band | 0.220 +- 0.050 | 0.000 | – | 3.75 |
| | intensity change points (same surfaces) | 0.352 +- 0.136 | 0.192 | 426 +- 353 | 1.35 |
| | equal thickness, same K as new | 0.519 +- 0.211 | 0.363 | 226 +- 132 | 1.15 |
| | **new (density change points)** | **0.541 +- 0.305** | **0.430** | 158 +- 164 | 1.15 |
| | density change points, true surfaces | 0.774 +- 0.325 | 0.734 | 29 +- 32 | 0.30 |
| | equal thickness, true K (oracle) | 0.729 +- 0.172 | 0.627 | 144 +- 75 | 0 |
| held-out fundus (10) | trivial: majority band | 0.210 +- 0.037 | 0.000 | – | 3.90 |
| | intensity change points | 0.439 +- 0.193 | 0.263 | 414 +- 333 | 1.30 |
| | equal thickness, same K as new | 0.419 +- 0.199 | 0.232 | 173 +- 94 | 1.20 |
| | **new** | **0.463 +- 0.257** | **0.308** | 141 +- 126 | 1.20 |
| | density change points, true surfaces | 0.774 +- 0.312 | 0.737 | 35 +- 32 | 0.50 |
| | equal thickness, true K (oracle) | 0.630 +- 0.179 | 0.500 | 128 +- 42 | 0 |

Per stain kind (held-out crown / fundus): nuclear 0.620 / 0.581, neuronal 0.462 / 0.345. The gap between "new" and
"true surfaces" is the cost of the estimated surfaces: a white-matter surface off by one or two coarse voxels shifts
the normalized depth of every voxel in the column.

![held-out phantoms: image, large-cell density, truth, #202 default, new labels, true and found depth bands, depth profile](figures/levelsets/zoom-phantom.png)

### White matter vs same-sample myelin and axon stains (program truth: consistency)

Two samples have a nuclear stain and myelin / axon stains in the same session and frame (subject mEhm; level 5,
middle 16 planes of the common extent). Each reference is normalized with the YO valid and tissue masks and split by
Otsu of its 150 um-smoothed intensity inside the tissue outside the edge band (bright = white matter), as in #202.
Intervals: 95% cluster bootstrap (1000 resamples) over whole planes and over 1 mm in-plane blocks.

| sample | reference (WM prevalence) | call | BA | MCC [planes] | MCC [1 mm blocks] | F1 white |
|---|---|---|---|---|---|---|
| 112O6R8 | MBP (0.86) | new | 0.577 | 0.108 [0.064, 0.153] | [0.077, 0.142] | 0.574 |
| | | #202 default | 0.534 | 0.049 [0.009, 0.092] | [0.003, 0.092] | 0.726 |
| | | old | 0.596 | 0.146 [0.135, 0.156] | [0.113, 0.177] | 0.469 |
| | SMI312 (0.66) | new | 0.610 | 0.214 [0.146, 0.281] | [0.176, 0.253] | 0.590 |
| | | #202 default | 0.458 | -0.082 [-0.128, -0.034] | [-0.122, -0.044] | 0.602 |
| | | old | 0.297 | -0.428 [-0.455, -0.404] | [-0.469, -0.383] | 0.203 |
| ADO6R8 | MBP (0.75) | new | 0.351 | -0.266 [-0.278, -0.252] | [-0.292, -0.242] | 0.401 |
| | | #202 default (not named) | 0.500 | 0.000 | | 0.000 |
| | | old | 0.446 | -0.130 [-0.173, -0.085] | [-0.157, -0.103] | 0.206 |
| | SMI (0.68) | new | 0.477 | -0.045 [-0.069, -0.013] | [-0.072, -0.019] | 0.462 |
| | | #202 default (not named) | 0.500 | 0.000 | | 0.000 |
| | | old | 0.364 | -0.356 [-0.388, -0.319] | [-0.379, -0.331] | 0.102 |

Trivial calls (all gray, all white) have BA 0.5 and MCC 0 everywhere. The references agree with each other at MCC
0.375 (112O6R8) and 0.126 (ADO6R8). On 112O6R8 the new call is the only one positive against both references, but
weaker than the #202 feature-stack inner phase reported in LEVELSET-PIPELINE.md (0.36 / 0.43, unnamed there). On
ADO6R8 the large-cell density map has no clear deep low-density region and the candidate falls in superficial
patches that MBP calls cortex.

![112O6R8: new white matter (cyan) on YO, large-cell density, MBP and SMI312 splits (magenta)](figures/levelsets/zoom-myelin-112O6R8.png)
![ADO6R8: same panels](figures/levelsets/zoom-myelin-ADO6R8.png)

### Bank zoom stacks (no truth: consistency)

21 stacks (`zoomlabels_eval.select_stacks`): the four #202 stacks of slab 156, each stain's held-out-subject
cortex and white-matter stacks and held-out-slab cortex stack, two train cortex stacks per stain from other
acquisitions, and NN / LEC labelled at the YO boxes of slab 156. The 14 YO / NN stacks get gray / white and depth
bands; the 7 LEC stacks get tissue labels only, so their "region trainable" fraction is low (undecided tissue is
ignored by the region head; the tissue head trains on it). Each stack is labelled at levels 0-6 (16 x 128 x 128
per view). "Region trainable" is the fraction of voxels not in `ignore_region`; level 6 views are about 12%
inside the level-5 context.

| stack | stain | split | call | density effect (SD) | intensity check: inner brighter / rule names WM / agrees | K bands | profile fraction of GM | region trainable L0..L6 | depth available at |
|---|---|---|---|---|---|---|---|---|---|
| 0005-cortex-0 | LEC | train | not named | – | True / False / True | 0 | – | 0.00 0.00 0.00 0.06 0.27 0.43 0.06 | – |
| 0008-cortex-0 | LEC | train | not named | – | True / False / True | 0 | – | 0.46 0.48 0.28 0.16 0.18 0.42 0.06 | – |
| 0012-cortex-0 | NN | train | white_matter | -1.39 | True / False / False | 4 | 0.17 | 1.00 1.00 1.00 1.00 0.99 0.98 0.11 | L0,L1,L2 |
| 0013-cortex-1 | NN | train | white_matter | -2.42 | False / False / False | 2 | 0.46 | 1.00 1.00 1.00 0.98 0.96 0.95 0.12 | L0,L1,L2 |
| 0024-cortex-0 | YO | train | white_matter | -9.53 | False / True / True | 3 | 0.12 | 1.00 0.92 0.87 0.96 0.98 0.99 0.13 | L0,L1,L2 |
| 0025-cortex-0 | YO | train | white_matter | -1.82 | False / False / False | 2 | 0.41 | 0.99 0.99 0.98 0.96 0.94 0.93 0.12 | L0,L1,L2 |
| 0030-cortex-0 | LEC | heldout_slab | not named | – | False / True / False | 0 | – | 0.00 0.00 0.00 0.00 0.07 0.38 0.04 | – |
| 0030-white_matter-0 | LEC | heldout_slab | not named | – | True / False / True | 0 | – | 1.00 1.00 1.00 0.86 0.71 0.79 0.10 | – |
| 0031-cortex-0 | NN | heldout_slab | white_matter | -1.42 | True / False / False | 3 | 0.43 | 1.00 1.00 1.00 0.99 0.99 0.97 0.12 | L0,L1,L2 |
| 0031-white_matter-0 | NN | heldout_slab | white_matter | -3.36 | False / True / True | 2 | 0.60 | 0.99 0.99 0.96 0.96 0.97 0.97 0.12 | L0,L1,L2 |
| 0032-cortex-0-LEC | LEC | heldout_slab | not named | – | True / False / True | 0 | – | 0.00 0.00 0.00 0.00 0.18 0.53 0.06 | – |
| 0032-cortex-0-NN | NN | heldout_slab | white_matter | -3.92 | False / True / True | 2 | 0.49 | 1.00 1.00 1.00 0.96 0.94 0.97 0.12 | L0,L1,L2 |
| 0032-cortex-0 | YO | heldout_slab | white_matter | -1.82 | False / True / True | 3 | 0.46 | 1.00 1.00 1.00 0.97 0.94 0.97 0.12 | L0,L1,L2 |
| 0032-sulci-0-NN | NN | heldout_slab | white_matter | -2.51 | False / True / True | 4 | 0.57 | 0.76 0.70 0.79 0.85 0.88 0.92 0.11 | L0,L1,L2 |
| 0032-sulci-0 | YO | heldout_slab | white_matter | -1.82 | True / False / False | 4 | 0.56 | 0.79 0.71 0.79 0.83 0.87 0.91 0.11 | L0,L1,L2 |
| 0033-cortex-0 | LEC | heldout_subject | not named | – | True / False / True | 0 | – | 0.00 0.00 0.00 0.03 0.09 0.41 0.05 | – |
| 0033-white_matter-0 | LEC | heldout_subject | not named | – | True / False / True | 0 | – | 0.99 1.00 0.91 0.46 0.25 0.42 0.05 | – |
| 0034-cortex-0 | NN | heldout_subject | white_matter | -3.11 | False / False / False | 5 | 0.47 | 1.00 1.00 1.00 0.99 0.94 0.94 0.11 | L0,L1,L2 |
| 0034-white_matter-0 | NN | heldout_subject | white_matter | -2.45 | True / False / False | 4 | 0.64 | 0.96 0.99 0.86 0.91 0.91 0.85 0.10 | L0,L1,L2 |
| 0035-cortex-0 | YO | heldout_subject | white_matter | -2.07 | False / True / True | 3 | 0.71 | 0.99 0.96 0.91 0.88 0.77 0.64 0.08 | L0,L1,L2 |
| 0035-white_matter-0 | YO | heldout_subject | white_matter | -1.90 | False / False / False | 3 | 0.56 | 1.00 0.97 0.98 0.94 0.89 0.86 0.11 | L0,L1,L2 |

**Cross-stain consistency** (same acquisition, same boxes; MCC undefined where one side has no white matter; LEC has no gray / white labels)
| stack | level | voxels | MCC | WM fraction (native / other) |
|---|---|---|---|---|
| 0032-cortex-0-LEC | L2 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-LEC | L5 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-NN | L2 | 262144 | – | 0.00 / 0.00 |
| 0032-cortex-0-NN | L5 | 107463 | 0.730 | 0.25 / 0.16 |
| 0032-sulci-0-NN | L2 | 71867 | – | 0.00 / 0.00 |
| 0032-sulci-0-NN | L5 | 130840 | 0.522 | 0.12 / 0.07 |

**A/B check** (one annotator: A deeper in the cortex and B at the tissue boundary are both cortex; plane 8)
| view | A region (ignored) | B region (ignored) | passes |
|---|---|---|---|
| 0032-sulci-0-L6 (a) | gray_matter (False) | background (True) | True |
| 0032-cortex-0-L6 (b) | gray_matter (False) | background (False) | True |
| 0032-cortex-0-L5 (c) | gray_matter (False) | gray_matter (False) | True |

The A/B passes say only that neither point is labelled white matter; B is labelled background in view b (the tissue
boundary falls on it).

![0031 (NN): coarse labels, density maps, depth profile and the level 2 / 1 / 0 views with region and depth-band labels](figures/levelsets/zoom-0031-white_matter-0.png)
![0032 sulci (YO)](figures/levelsets/zoom-0032-sulci-0.png)

### Full generated tables

The complete output of `zoom-report` (every method and set, by stain kind) follows.

<details><summary>zoom-report output</summary>

### Phantoms (synthetic truth: accuracy)

**coarse GM/WM**

| set | method | n | BA | macro-F1 | MCC | F1 GM | F1 WM | WM boundary (um) | WM named |
|---|---|---|---|---|---|---|---|---|---|
| tuning (crown) | trivial: all tissue gray matter | 4 | 0.646 ± 0.036 | 0.507 ± 0.048 | 0.553 ± 0.065 | 0.537 ± 0.121 | 0.000 ± 0.000 | – | 0/4 |
| tuning (crown) | old (#172/#187) | 4 | 0.658 ± 0.201 | 0.644 ± 0.219 | 0.518 ± 0.302 | 0.489 ± 0.283 | 0.466 ± 0.423 | 1179 ± 901 | 4/4 |
| tuning (crown) | #202 default (intensity split, intensity-sign naming) | 4 | 0.798 ± 0.199 | 0.729 ± 0.272 | 0.734 ± 0.254 | 0.726 ± 0.266 | 0.477 ± 0.551 | 178 ± 64 | 2/4 |
| tuning (crown) | #202 split, density naming | 4 | 0.921 ± 0.056 | 0.913 ± 0.057 | 0.885 ± 0.074 | 0.840 ± 0.113 | 0.916 ± 0.050 | 457 ± 324 | 4/4 |
| tuning (crown) | density split, intensity-sign naming | 4 | 0.798 ± 0.199 | 0.729 ± 0.272 | 0.733 ± 0.254 | 0.726 ± 0.266 | 0.477 ± 0.551 | 170 ± 62 | 2/4 |
| tuning (crown) | new (density split, density naming) | 4 | 0.922 ± 0.093 | 0.909 ± 0.110 | 0.884 ± 0.131 | 0.844 ± 0.192 | 0.899 ± 0.114 | 388 ± 446 | 4/4 |
| held-out crown | trivial: all tissue gray matter | 20 | 0.664 ± 0.002 | 0.547 ± 0.042 | 0.613 ± 0.084 | 0.646 ± 0.124 | 0.000 ± 0.000 | – | 0/20 |
| held-out crown | old (#172/#187) | 20 | 0.755 ± 0.205 | 0.749 ± 0.206 | 0.653 ± 0.289 | 0.661 ± 0.257 | 0.612 ± 0.378 | 883 ± 452 | 20/20 |
| held-out crown | #202 default (intensity split, intensity-sign naming) | 20 | 0.824 ± 0.125 | 0.784 ± 0.167 | 0.784 ± 0.144 | 0.764 ± 0.152 | 0.593 ± 0.411 | 748 ± 534 | 14/20 |
| held-out crown | #202 split, density naming | 20 | 0.875 ± 0.088 | 0.856 ± 0.109 | 0.833 ± 0.102 | 0.778 ± 0.154 | 0.791 ± 0.228 | 799 ± 533 | 19/20 |
| held-out crown | density split, intensity-sign naming | 20 | 0.866 ± 0.153 | 0.830 ± 0.199 | 0.850 ± 0.166 | 0.867 ± 0.141 | 0.627 ± 0.472 | 163 ± 118 | 13/20 |
| held-out crown | new (density split, density naming) | 20 | 0.975 ± 0.013 | 0.971 ± 0.017 | 0.960 ± 0.022 | 0.954 ± 0.032 | 0.961 ± 0.023 | 163 ± 102 | 20/20 |
| held-out family (fundus) | trivial: all tissue gray matter | 10 | 0.662 ± 0.004 | 0.516 ± 0.026 | 0.381 ± 0.054 | 0.561 ± 0.077 | 0.000 ± 0.000 | – | 0/10 |
| held-out family (fundus) | old (#172/#187) | 10 | 0.730 ± 0.212 | 0.681 ± 0.223 | 0.405 ± 0.480 | 0.575 ± 0.322 | 0.614 ± 0.363 | 1193 ± 278 | 10/10 |
| held-out family (fundus) | #202 default (intensity split, intensity-sign naming) | 10 | 0.878 ± 0.121 | 0.841 ± 0.182 | 0.759 ± 0.201 | 0.806 ± 0.162 | 0.730 ± 0.388 | 744 ± 164 | 8/10 |
| held-out family (fundus) | #202 split, density naming | 10 | 0.939 ± 0.043 | 0.930 ± 0.041 | 0.860 ± 0.084 | 0.884 ± 0.072 | 0.921 ± 0.052 | 737 ± 146 | 10/10 |
| held-out family (fundus) | density split, intensity-sign naming | 10 | 0.848 ± 0.160 | 0.779 ± 0.242 | 0.709 ± 0.293 | 0.772 ± 0.229 | 0.578 ± 0.498 | 751 ± 115 | 6/10 |
| held-out family (fundus) | new (density split, density naming) | 10 | 0.966 ± 0.020 | 0.955 ± 0.033 | 0.911 ± 0.071 | 0.924 ± 0.065 | 0.953 ± 0.037 | 753 ± 216 | 10/10 |

**coarse GM/WM** by stain kind

| set | stain | method | n | BA | macro-F1 | MCC | F1 GM | F1 WM | WM boundary (um) | WM named |
|---|---|---|---|---|---|---|---|---|---|---|
| tuning (crown) | nuclear | trivial: all tissue gray matter | 2 | 0.664 ± 0.000 | 0.518 ± 0.004 | 0.588 ± 0.017 | 0.555 ± 0.013 | 0.000 ± 0.000 | – | 0/2 |
| tuning (crown) | nuclear | old (#172/#187) | 2 | 0.827 ± 0.046 | 0.830 ± 0.053 | 0.775 ± 0.094 | 0.690 ± 0.079 | 0.822 ± 0.075 | 729 ± 361 | 2/2 |
| tuning (crown) | nuclear | #202 default (intensity split, intensity-sign naming) | 2 | 0.968 ± 0.006 | 0.962 ± 0.006 | 0.949 ± 0.013 | 0.932 ± 0.009 | 0.955 ± 0.010 | 178 ± 64 | 2/2 |
| tuning (crown) | nuclear | #202 split, density naming | 2 | 0.968 ± 0.006 | 0.962 ± 0.006 | 0.949 ± 0.013 | 0.932 ± 0.009 | 0.955 ± 0.010 | 178 ± 64 | 2/2 |
| tuning (crown) | nuclear | density split, intensity-sign naming | 2 | 0.968 ± 0.007 | 0.961 ± 0.008 | 0.949 ± 0.015 | 0.932 ± 0.012 | 0.954 ± 0.013 | 170 ± 62 | 2/2 |
| tuning (crown) | nuclear | new (density split, density naming) | 2 | 0.968 ± 0.007 | 0.961 ± 0.008 | 0.949 ± 0.015 | 0.932 ± 0.012 | 0.954 ± 0.013 | 170 ± 62 | 2/2 |
| tuning (crown) | neuronal | trivial: all tissue gray matter | 2 | 0.628 ± 0.050 | 0.497 ± 0.080 | 0.518 ± 0.086 | 0.520 ± 0.206 | 0.000 ± 0.000 | – | 0/2 |
| tuning (crown) | neuronal | old (#172/#187) | 2 | 0.490 ± 0.073 | 0.457 ± 0.036 | 0.261 ± 0.024 | 0.289 ± 0.270 | 0.109 ± 0.155 | 1629 ± 1222 | 2/2 |
| tuning (crown) | neuronal | #202 default (intensity split, intensity-sign naming) | 2 | 0.628 ± 0.050 | 0.497 ± 0.080 | 0.518 ± 0.086 | 0.520 ± 0.206 | 0.000 ± 0.000 | – | 0/2 |
| tuning (crown) | neuronal | #202 split, density naming | 2 | 0.873 ± 0.015 | 0.865 ± 0.021 | 0.821 ± 0.005 | 0.748 ± 0.066 | 0.877 ± 0.037 | 736 ± 17 | 2/2 |
| tuning (crown) | neuronal | density split, intensity-sign naming | 2 | 0.628 ± 0.050 | 0.497 ± 0.080 | 0.518 ± 0.086 | 0.520 ± 0.206 | 0.000 ± 0.000 | – | 0/2 |
| tuning (crown) | neuronal | new (density split, density naming) | 2 | 0.877 ± 0.131 | 0.857 ± 0.159 | 0.819 ± 0.187 | 0.756 ± 0.283 | 0.843 ± 0.162 | 606 ± 634 | 2/2 |
| held-out crown | nuclear | trivial: all tissue gray matter | 10 | 0.665 ± 0.002 | 0.539 ± 0.045 | 0.602 ± 0.075 | 0.620 ± 0.133 | 0.000 ± 0.000 | – | 0/10 |
| held-out crown | nuclear | old (#172/#187) | 10 | 0.763 ± 0.205 | 0.757 ± 0.211 | 0.658 ± 0.312 | 0.663 ± 0.276 | 0.636 ± 0.381 | 874 ± 517 | 10/10 |
| held-out crown | nuclear | #202 default (intensity split, intensity-sign naming) | 10 | 0.835 ± 0.116 | 0.796 ± 0.157 | 0.781 ± 0.139 | 0.733 ± 0.160 | 0.658 ± 0.369 | 842 ± 605 | 8/10 |
| held-out crown | nuclear | #202 split, density naming | 10 | 0.875 ± 0.074 | 0.854 ± 0.095 | 0.819 ± 0.103 | 0.746 ± 0.152 | 0.818 ± 0.135 | 869 ± 562 | 10/10 |
| held-out crown | nuclear | density split, intensity-sign naming | 10 | 0.886 ± 0.153 | 0.853 ± 0.198 | 0.866 ± 0.165 | 0.880 ± 0.136 | 0.681 ± 0.470 | 134 ± 118 | 7/10 |
| held-out crown | nuclear | new (density split, density naming) | 10 | 0.981 ± 0.009 | 0.976 ± 0.014 | 0.966 ± 0.020 | 0.959 ± 0.031 | 0.972 ± 0.012 | 135 ± 105 | 10/10 |
| held-out crown | neuronal | trivial: all tissue gray matter | 10 | 0.664 ± 0.003 | 0.556 ± 0.039 | 0.625 ± 0.094 | 0.671 ± 0.115 | 0.000 ± 0.000 | – | 0/10 |
| held-out crown | neuronal | old (#172/#187) | 10 | 0.746 ± 0.215 | 0.741 ± 0.212 | 0.649 ± 0.281 | 0.659 ± 0.252 | 0.588 ± 0.394 | 892 ± 404 | 10/10 |
| held-out crown | neuronal | #202 default (intensity split, intensity-sign naming) | 10 | 0.814 ± 0.140 | 0.773 ± 0.185 | 0.786 ± 0.157 | 0.794 ± 0.145 | 0.528 ± 0.459 | 623 ± 444 | 6/10 |
| held-out crown | neuronal | #202 split, density naming | 10 | 0.876 ± 0.105 | 0.857 ± 0.126 | 0.847 ± 0.105 | 0.811 ± 0.157 | 0.765 ± 0.300 | 722 ± 519 | 9/10 |
| held-out crown | neuronal | density split, intensity-sign naming | 10 | 0.847 ± 0.158 | 0.807 ± 0.207 | 0.835 ± 0.174 | 0.853 ± 0.152 | 0.572 ± 0.493 | 197 ± 120 | 6/10 |
| held-out crown | neuronal | new (density split, density naming) | 10 | 0.969 ± 0.014 | 0.966 ± 0.018 | 0.953 ± 0.023 | 0.950 ± 0.035 | 0.951 ± 0.026 | 191 ± 96 | 10/10 |
| held-out family (fundus) | nuclear | trivial: all tissue gray matter | 5 | 0.662 ± 0.003 | 0.506 ± 0.032 | 0.380 ± 0.053 | 0.532 ± 0.094 | 0.000 ± 0.000 | – | 0/5 |
| held-out family (fundus) | nuclear | old (#172/#187) | 5 | 0.664 ± 0.230 | 0.616 ± 0.241 | 0.263 ± 0.524 | 0.460 ± 0.357 | 0.533 ± 0.375 | 1120 ± 174 | 5/5 |
| held-out family (fundus) | nuclear | #202 default (intensity split, intensity-sign naming) | 5 | 0.840 ± 0.164 | 0.771 ± 0.244 | 0.702 ± 0.272 | 0.759 ± 0.215 | 0.566 ± 0.518 | 704 ± 119 | 3/5 |
| held-out family (fundus) | nuclear | #202 split, density naming | 5 | 0.962 ± 0.017 | 0.950 ± 0.023 | 0.905 ± 0.039 | 0.916 ± 0.042 | 0.948 ± 0.027 | 706 ± 89 | 5/5 |
| held-out family (fundus) | nuclear | density split, intensity-sign naming | 5 | 0.783 ± 0.164 | 0.679 ± 0.252 | 0.587 ± 0.300 | 0.670 ± 0.238 | 0.380 ± 0.521 | 646 ± 29 | 2/5 |
| held-out family (fundus) | nuclear | new (density split, density naming) | 5 | 0.958 ± 0.024 | 0.942 ± 0.042 | 0.886 ± 0.090 | 0.898 ± 0.082 | 0.940 ± 0.046 | 708 ± 303 | 5/5 |
| held-out family (fundus) | neuronal | trivial: all tissue gray matter | 5 | 0.661 ± 0.006 | 0.525 ± 0.016 | 0.381 ± 0.062 | 0.590 ± 0.048 | 0.000 ± 0.000 | – | 0/5 |
| held-out family (fundus) | neuronal | old (#172/#187) | 5 | 0.795 ± 0.193 | 0.746 ± 0.207 | 0.548 ± 0.439 | 0.690 ± 0.270 | 0.696 ± 0.372 | 1265 ± 361 | 5/5 |
| held-out family (fundus) | neuronal | #202 default (intensity split, intensity-sign naming) | 5 | 0.915 ± 0.049 | 0.910 ± 0.048 | 0.815 ± 0.097 | 0.852 ± 0.085 | 0.893 ± 0.058 | 768 ± 195 | 5/5 |
| held-out family (fundus) | neuronal | #202 split, density naming | 5 | 0.915 ± 0.049 | 0.910 ± 0.048 | 0.815 ± 0.097 | 0.852 ± 0.085 | 0.893 ± 0.058 | 768 ± 195 | 5/5 |
| held-out family (fundus) | neuronal | density split, intensity-sign naming | 5 | 0.913 ± 0.140 | 0.879 ± 0.207 | 0.831 ± 0.256 | 0.875 ± 0.187 | 0.776 ± 0.434 | 804 ± 104 | 4/5 |
| held-out family (fundus) | neuronal | new (density split, density naming) | 5 | 0.973 ± 0.012 | 0.968 ± 0.018 | 0.937 ± 0.040 | 0.951 ± 0.034 | 0.966 ± 0.022 | 798 ± 91 | 5/5 |

**fine GM/WM (upsampled)**

| set | method | n | BA | macro-F1 | MCC | F1 GM | F1 WM | WM boundary (um) | WM named |
|---|---|---|---|---|---|---|---|---|---|
| tuning (crown) | new (density split, density naming) | 4 | 0.927 ± 0.084 | 0.912 ± 0.104 | 0.888 ± 0.123 | 0.851 ± 0.179 | 0.898 ± 0.114 | – | 0/4 |
| held-out crown | new (density split, density naming) | 20 | 0.975 ± 0.013 | 0.970 ± 0.016 | 0.958 ± 0.021 | 0.953 ± 0.031 | 0.961 ± 0.022 | – | 0/20 |
| held-out family (fundus) | new (density split, density naming) | 10 | 0.962 ± 0.020 | 0.954 ± 0.033 | 0.911 ± 0.071 | 0.925 ± 0.065 | 0.954 ± 0.037 | – | 0/10 |

**fine GM/WM (upsampled)** by stain kind

| set | stain | method | n | BA | macro-F1 | MCC | F1 GM | F1 WM | WM boundary (um) | WM named |
|---|---|---|---|---|---|---|---|---|---|---|
| tuning (crown) | nuclear | new (density split, density naming) | 2 | 0.969 ± 0.008 | 0.961 ± 0.009 | 0.948 ± 0.015 | 0.932 ± 0.013 | 0.954 ± 0.013 | – | 0/2 |
| tuning (crown) | neuronal | new (density split, density naming) | 2 | 0.886 ± 0.119 | 0.863 ± 0.151 | 0.828 ± 0.176 | 0.770 ± 0.265 | 0.842 ± 0.162 | – | 0/2 |
| held-out crown | nuclear | new (density split, density naming) | 10 | 0.981 ± 0.009 | 0.975 ± 0.014 | 0.964 ± 0.020 | 0.957 ± 0.031 | 0.971 ± 0.012 | – | 0/10 |
| held-out crown | neuronal | new (density split, density naming) | 10 | 0.968 ± 0.013 | 0.965 ± 0.017 | 0.953 ± 0.022 | 0.950 ± 0.033 | 0.950 ± 0.025 | – | 0/10 |
| held-out family (fundus) | nuclear | new (density split, density naming) | 5 | 0.955 ± 0.025 | 0.941 ± 0.042 | 0.885 ± 0.090 | 0.899 ± 0.081 | 0.940 ± 0.046 | – | 0/5 |
| held-out family (fundus) | neuronal | new (density split, density naming) | 5 | 0.969 ± 0.012 | 0.967 ± 0.016 | 0.937 ± 0.038 | 0.952 ± 0.032 | 0.967 ± 0.022 | – | 0/5 |

**depth bands**

| set | method | n | BA | macro-F1 | MCC | boundary error (um) | abs(K error) |
|---|---|---|---|---|---|---|---|
| tuning (crown) | new (density change points) | 4 | 0.713 ± 0.301 | 0.715 ± 0.344 | 0.692 ± 0.309 | 50 ± 49 | 0.75 ± 0.96 |
| tuning (crown) | equal thickness, same K as new | 4 | 0.543 ± 0.243 | 0.514 ± 0.216 | 0.422 ± 0.225 | 218 ± 210 | 0.75 ± 0.96 |
| tuning (crown) | intensity change points | 4 | 0.272 ± 0.155 | 0.248 ± 0.122 | 0.139 ± 0.153 | 456 ± 273 | 1.25 ± 1.26 |
| tuning (crown) | density change points, true surfaces | 4 | 0.745 ± 0.282 | 0.687 ± 0.350 | 0.641 ± 0.451 | 179 ± 336 | 0.25 ± 0.50 |
| tuning (crown) | equal thickness, true K (oracle) | 4 | 0.714 ± 0.213 | 0.675 ± 0.201 | 0.612 ± 0.209 | 213 ± 213 | 0.00 ± 0.00 |
| tuning (crown) | trivial: majority band | 4 | 0.271 ± 0.080 | 0.154 ± 0.059 | 0.000 ± 0.000 | – | 3.00 ± 1.41 |
| held-out crown | new (density change points) | 20 | 0.541 ± 0.305 | 0.505 ± 0.341 | 0.430 ± 0.357 | 158 ± 164 | 1.15 ± 1.14 |
| held-out crown | equal thickness, same K as new | 20 | 0.519 ± 0.211 | 0.458 ± 0.230 | 0.363 ± 0.244 | 226 ± 132 | 1.15 ± 1.14 |
| held-out crown | intensity change points | 20 | 0.352 ± 0.136 | 0.273 ± 0.136 | 0.192 ± 0.215 | 426 ± 353 | 1.35 ± 1.09 |
| held-out crown | density change points, true surfaces | 20 | 0.774 ± 0.325 | 0.759 ± 0.342 | 0.734 ± 0.379 | 29 ± 32 | 0.30 ± 0.47 |
| held-out crown | equal thickness, true K (oracle) | 20 | 0.729 ± 0.172 | 0.676 ± 0.172 | 0.627 ± 0.192 | 144 ± 75 | 0.00 ± 0.00 |
| held-out crown | trivial: majority band | 20 | 0.220 ± 0.050 | 0.123 ± 0.054 | 0.000 ± 0.000 | – | 3.75 ± 0.97 |
| held-out family (fundus) | new (density change points) | 10 | 0.463 ± 0.257 | 0.411 ± 0.299 | 0.308 ± 0.367 | 141 ± 126 | 1.20 ± 1.03 |
| held-out family (fundus) | equal thickness, same K as new | 10 | 0.419 ± 0.199 | 0.351 ± 0.231 | 0.232 ± 0.283 | 173 ± 94 | 1.20 ± 1.03 |
| held-out family (fundus) | intensity change points | 10 | 0.439 ± 0.193 | 0.354 ± 0.197 | 0.263 ± 0.196 | 414 ± 333 | 1.30 ± 1.16 |
| held-out family (fundus) | density change points, true surfaces | 10 | 0.774 ± 0.312 | 0.746 ± 0.346 | 0.737 ± 0.400 | 35 ± 32 | 0.50 ± 0.85 |
| held-out family (fundus) | equal thickness, true K (oracle) | 10 | 0.630 ± 0.179 | 0.560 ± 0.192 | 0.500 ± 0.213 | 128 ± 42 | 0.00 ± 0.00 |
| held-out family (fundus) | trivial: majority band | 10 | 0.210 ± 0.037 | 0.118 ± 0.034 | 0.000 ± 0.000 | – | 3.90 ± 0.88 |

**depth bands** by stain kind

| set | stain | method | n | BA | macro-F1 | MCC | boundary error (um) | abs(K error) |
|---|---|---|---|---|---|---|---|---|
| tuning (crown) | nuclear | new (density change points) | 2 | 0.849 ± 0.016 | 0.877 ± 0.012 | 0.821 ± 0.042 | 16 ± 2 | 0.50 ± 0.71 |
| tuning (crown) | nuclear | equal thickness, same K as new | 2 | 0.578 ± 0.299 | 0.592 ± 0.216 | 0.448 ± 0.361 | 115 ± 8 | 0.50 ± 0.71 |
| tuning (crown) | nuclear | intensity change points | 2 | 0.401 ± 0.005 | 0.349 ± 0.060 | 0.233 ± 0.156 | 454 ± 352 | 0.50 ± 0.71 |
| tuning (crown) | nuclear | density change points, true surfaces | 2 | 0.985 ± 0.003 | 0.981 ± 0.010 | 0.979 ± 0.005 | 11 ± 3 | 0.00 ± 0.00 |
| tuning (crown) | nuclear | equal thickness, true K (oracle) | 2 | 0.863 ± 0.053 | 0.827 ± 0.097 | 0.784 ± 0.088 | 115 ± 8 | 0.00 ± 0.00 |
| tuning (crown) | nuclear | trivial: majority band | 2 | 0.292 ± 0.059 | 0.165 ± 0.026 | 0.000 ± 0.000 | – | 2.50 ± 0.71 |
| tuning (crown) | neuronal | new (density change points) | 2 | 0.577 ± 0.445 | 0.552 ± 0.500 | 0.562 ± 0.467 | 85 ± 49 | 1.00 ± 1.41 |
| tuning (crown) | neuronal | equal thickness, same K as new | 2 | 0.508 ± 0.288 | 0.436 ± 0.263 | 0.396 ± 0.137 | 320 ± 300 | 1.00 ± 1.41 |
| tuning (crown) | neuronal | intensity change points | 2 | 0.144 ± 0.076 | 0.146 ± 0.006 | 0.044 ± 0.103 | 458 ± 317 | 2.00 ± 1.41 |
| tuning (crown) | neuronal | density change points, true surfaces | 2 | 0.505 ± 0.090 | 0.392 ± 0.142 | 0.303 ± 0.393 | 347 ± 475 | 0.50 ± 0.71 |
| tuning (crown) | neuronal | equal thickness, true K (oracle) | 2 | 0.564 ± 0.208 | 0.523 ± 0.139 | 0.439 ± 0.072 | 311 ± 313 | 0.00 ± 0.00 |
| tuning (crown) | neuronal | trivial: majority band | 2 | 0.250 ± 0.118 | 0.143 ± 0.096 | 0.000 ± 0.000 | – | 3.50 ± 2.12 |
| held-out crown | nuclear | new (density change points) | 10 | 0.620 ± 0.309 | 0.600 ± 0.346 | 0.536 ± 0.350 | 75 ± 55 | 0.70 ± 0.67 |
| held-out crown | nuclear | equal thickness, same K as new | 10 | 0.598 ± 0.190 | 0.559 ± 0.218 | 0.473 ± 0.239 | 146 ± 75 | 0.70 ± 0.67 |
| held-out crown | nuclear | intensity change points | 10 | 0.314 ± 0.126 | 0.237 ± 0.103 | 0.171 ± 0.157 | 550 ± 432 | 1.50 ± 1.18 |
| held-out crown | nuclear | density change points, true surfaces | 10 | 0.759 ± 0.340 | 0.742 ± 0.362 | 0.725 ± 0.392 | 36 ± 43 | 0.30 ± 0.48 |
| held-out crown | nuclear | equal thickness, true K (oracle) | 10 | 0.750 ± 0.186 | 0.704 ± 0.187 | 0.662 ± 0.205 | 120 ± 38 | 0.00 ± 0.00 |
| held-out crown | nuclear | trivial: majority band | 10 | 0.213 ± 0.052 | 0.113 ± 0.044 | 0.000 ± 0.000 | – | 3.90 ± 0.99 |
| held-out crown | neuronal | new (density change points) | 10 | 0.462 ± 0.295 | 0.410 ± 0.324 | 0.325 ± 0.349 | 241 ± 195 | 1.60 ± 1.35 |
| held-out crown | neuronal | equal thickness, same K as new | 10 | 0.439 ± 0.210 | 0.357 ± 0.204 | 0.254 ± 0.205 | 305 ± 131 | 1.60 ± 1.35 |
| held-out crown | neuronal | intensity change points | 10 | 0.390 ± 0.142 | 0.308 ± 0.161 | 0.212 ± 0.269 | 289 ± 171 | 1.20 ± 1.03 |
| held-out crown | neuronal | density change points, true surfaces | 10 | 0.789 ± 0.326 | 0.775 ± 0.340 | 0.743 ± 0.386 | 21 ± 13 | 0.30 ± 0.48 |
| held-out crown | neuronal | equal thickness, true K (oracle) | 10 | 0.708 ± 0.165 | 0.647 ± 0.161 | 0.592 ± 0.181 | 169 ± 96 | 0.00 ± 0.00 |
| held-out crown | neuronal | trivial: majority band | 10 | 0.227 ± 0.050 | 0.133 ± 0.063 | 0.000 ± 0.000 | – | 3.60 ± 0.97 |
| held-out family (fundus) | nuclear | new (density change points) | 5 | 0.581 ± 0.258 | 0.564 ± 0.281 | 0.490 ± 0.301 | 118 ± 143 | 0.60 ± 0.89 |
| held-out family (fundus) | nuclear | equal thickness, same K as new | 5 | 0.553 ± 0.156 | 0.507 ± 0.172 | 0.408 ± 0.214 | 145 ± 110 | 0.60 ± 0.89 |
| held-out family (fundus) | nuclear | intensity change points | 5 | 0.494 ± 0.250 | 0.419 ± 0.251 | 0.349 ± 0.235 | 401 ± 285 | 1.20 ± 1.30 |
| held-out family (fundus) | nuclear | density change points, true surfaces | 5 | 0.812 ± 0.347 | 0.807 ± 0.363 | 0.779 ± 0.424 | 18 ± 8 | 0.20 ± 0.45 |
| held-out family (fundus) | nuclear | equal thickness, true K (oracle) | 5 | 0.726 ± 0.160 | 0.677 ± 0.183 | 0.629 ± 0.199 | 106 ± 33 | 0.00 ± 0.00 |
| held-out family (fundus) | nuclear | trivial: majority band | 5 | 0.223 ± 0.038 | 0.125 ± 0.044 | 0.000 ± 0.000 | – | 3.60 ± 0.89 |
| held-out family (fundus) | neuronal | new (density change points) | 5 | 0.345 ± 0.216 | 0.257 ± 0.252 | 0.127 ± 0.361 | 164 ± 117 | 1.80 ± 0.84 |
| held-out family (fundus) | neuronal | equal thickness, same K as new | 5 | 0.284 ± 0.141 | 0.196 ± 0.174 | 0.056 ± 0.238 | 200 ± 78 | 1.80 ± 0.84 |
| held-out family (fundus) | neuronal | intensity change points | 5 | 0.384 ± 0.118 | 0.290 ± 0.119 | 0.177 ± 0.113 | 427 ± 410 | 1.40 ± 1.14 |
| held-out family (fundus) | neuronal | density change points, true surfaces | 5 | 0.735 ± 0.309 | 0.685 ± 0.358 | 0.695 ± 0.420 | 52 ± 39 | 0.80 ± 1.10 |
| held-out family (fundus) | neuronal | equal thickness, true K (oracle) | 5 | 0.534 ± 0.153 | 0.443 ± 0.124 | 0.371 ± 0.142 | 150 ± 41 | 0.00 ± 0.00 |
| held-out family (fundus) | neuronal | trivial: majority band | 5 | 0.197 ± 0.034 | 0.110 ± 0.022 | 0.000 ± 0.000 | – | 4.20 ± 0.84 |

### White matter vs same-sample myelin / axon stains (program truth: consistency)
| sample | reference | WM prevalence | call | BA | macro-F1 | MCC | MCC 95% CI (planes) | MCC 95% CI (1 mm blocks) | F1 WM |
|---|---|---|---|---|---|---|---|---|---|
| 112O6R8 | MBP | 0.864 | new (density split, density naming) | 0.577 | 0.423 | 0.108 | [0.064, 0.153] | [0.077, 0.142] | 0.574 |
| 112O6R8 | MBP | 0.864 | #202 default (intensity split, intensity-sign naming) | 0.534 | 0.480 | 0.049 | [0.009, 0.092] | [0.003, 0.092] | 0.726 |
| 112O6R8 | MBP | 0.864 | #202 split, density naming | 0.500 | 0.120 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | MBP | 0.864 | density split, intensity-sign naming | 0.500 | 0.120 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | MBP | 0.864 | old (#172/#187) | 0.596 | 0.376 | 0.146 | [0.135, 0.156] | [0.113, 0.177] | 0.469 |
| 112O6R8 | MBP | 0.864 | trivial: all gray matter | 0.500 | 0.120 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | MBP | 0.864 | trivial: all white matter | 0.500 | 0.463 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.927 |
| 112O6R8 | SMI312 | 0.655 | new (density split, density naming) | 0.610 | 0.567 | 0.214 | [0.146, 0.281] | [0.176, 0.253] | 0.590 |
| 112O6R8 | SMI312 | 0.655 | #202 default (intensity split, intensity-sign naming) | 0.458 | 0.458 | -0.082 | [-0.128, -0.034] | [-0.122, -0.044] | 0.602 |
| 112O6R8 | SMI312 | 0.655 | #202 split, density naming | 0.500 | 0.256 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | SMI312 | 0.655 | density split, intensity-sign naming | 0.500 | 0.256 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | SMI312 | 0.655 | old (#172/#187) | 0.297 | 0.247 | -0.428 | [-0.455, -0.404] | [-0.469, -0.383] | 0.203 |
| 112O6R8 | SMI312 | 0.655 | trivial: all gray matter | 0.500 | 0.256 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | SMI312 | 0.655 | trivial: all white matter | 0.500 | 0.396 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.792 |

112O6R8: MBP vs SMI312 agreement BA 0.760, MCC 0.375 (107322 voxels).

| ADO6R8 | MBP | 0.754 | new (density split, density naming) | 0.351 | 0.314 | -0.266 | [-0.278, -0.252] | [-0.292, -0.242] | 0.401 |
| ADO6R8 | MBP | 0.754 | #202 default (intensity split, intensity-sign naming) | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | #202 split, density naming | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | density split, intensity-sign naming | 0.351 | 0.314 | -0.266 | [-0.278, -0.252] | [-0.292, -0.242] | 0.401 |
| ADO6R8 | MBP | 0.754 | old (#172/#187) | 0.446 | 0.276 | -0.130 | [-0.173, -0.085] | [-0.157, -0.103] | 0.206 |
| ADO6R8 | MBP | 0.754 | trivial: all gray matter | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | trivial: all white matter | 0.500 | 0.430 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.860 |
| ADO6R8 | SMI | 0.677 | new (density split, density naming) | 0.477 | 0.433 | -0.045 | [-0.069, -0.013] | [-0.072, -0.019] | 0.462 |
| ADO6R8 | SMI | 0.677 | #202 default (intensity split, intensity-sign naming) | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | #202 split, density naming | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | density split, intensity-sign naming | 0.477 | 0.433 | -0.045 | [-0.069, -0.013] | [-0.072, -0.019] | 0.462 |
| ADO6R8 | SMI | 0.677 | old (#172/#187) | 0.364 | 0.234 | -0.356 | [-0.388, -0.319] | [-0.379, -0.331] | 0.102 |
| ADO6R8 | SMI | 0.677 | trivial: all gray matter | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | trivial: all white matter | 0.500 | 0.404 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.808 |

ADO6R8: MBP vs SMI agreement BA 0.568, MCC 0.126 (297954 voxels).


### Bank zoom stacks (no truth: consistency)
| stack | stain | split | call | density effect (SD) | intensity check: inner brighter / rule names WM / agrees | K bands | profile fraction of GM | region trainable L0..L6 | depth available at |
|---|---|---|---|---|---|---|---|---|---|
| 0005-cortex-0 | LEC | train | not named | – | True / False / True | 0 | – | 0.00 0.00 0.00 0.06 0.27 0.43 0.06 | – |
| 0008-cortex-0 | LEC | train | not named | – | True / False / True | 0 | – | 0.46 0.48 0.28 0.16 0.18 0.42 0.06 | – |
| 0012-cortex-0 | NN | train | white_matter | -1.39 | True / False / False | 4 | 0.17 | 1.00 1.00 1.00 1.00 0.99 0.98 0.11 | L0,L1,L2 |
| 0013-cortex-1 | NN | train | white_matter | -2.42 | False / False / False | 2 | 0.46 | 1.00 1.00 1.00 0.98 0.96 0.95 0.12 | L0,L1,L2 |
| 0024-cortex-0 | YO | train | white_matter | -9.53 | False / True / True | 3 | 0.12 | 1.00 0.92 0.87 0.96 0.98 0.99 0.13 | L0,L1,L2 |
| 0025-cortex-0 | YO | train | white_matter | -1.82 | False / False / False | 2 | 0.41 | 0.99 0.99 0.98 0.96 0.94 0.93 0.12 | L0,L1,L2 |
| 0030-cortex-0 | LEC | heldout_slab | not named | – | False / True / False | 0 | – | 0.00 0.00 0.00 0.00 0.07 0.38 0.04 | – |
| 0030-white_matter-0 | LEC | heldout_slab | not named | – | True / False / True | 0 | – | 1.00 1.00 1.00 0.86 0.71 0.79 0.10 | – |
| 0031-cortex-0 | NN | heldout_slab | white_matter | -1.42 | True / False / False | 3 | 0.43 | 1.00 1.00 1.00 0.99 0.99 0.97 0.12 | L0,L1,L2 |
| 0031-white_matter-0 | NN | heldout_slab | white_matter | -3.36 | False / True / True | 2 | 0.60 | 0.99 0.99 0.96 0.96 0.97 0.97 0.12 | L0,L1,L2 |
| 0032-cortex-0-LEC | LEC | heldout_slab | not named | – | True / False / True | 0 | – | 0.00 0.00 0.00 0.00 0.18 0.53 0.06 | – |
| 0032-cortex-0-NN | NN | heldout_slab | white_matter | -3.92 | False / True / True | 2 | 0.49 | 1.00 1.00 1.00 0.96 0.94 0.97 0.12 | L0,L1,L2 |
| 0032-cortex-0 | YO | heldout_slab | white_matter | -1.82 | False / True / True | 3 | 0.46 | 1.00 1.00 1.00 0.97 0.94 0.97 0.12 | L0,L1,L2 |
| 0032-sulci-0-NN | NN | heldout_slab | white_matter | -2.51 | False / True / True | 4 | 0.57 | 0.76 0.70 0.79 0.85 0.88 0.92 0.11 | L0,L1,L2 |
| 0032-sulci-0 | YO | heldout_slab | white_matter | -1.82 | True / False / False | 4 | 0.56 | 0.79 0.71 0.79 0.83 0.87 0.91 0.11 | L0,L1,L2 |
| 0033-cortex-0 | LEC | heldout_subject | not named | – | True / False / True | 0 | – | 0.00 0.00 0.00 0.03 0.09 0.41 0.05 | – |
| 0033-white_matter-0 | LEC | heldout_subject | not named | – | True / False / True | 0 | – | 0.99 1.00 0.91 0.46 0.25 0.42 0.05 | – |
| 0034-cortex-0 | NN | heldout_subject | white_matter | -3.11 | False / False / False | 5 | 0.47 | 1.00 1.00 1.00 0.99 0.94 0.94 0.11 | L0,L1,L2 |
| 0034-white_matter-0 | NN | heldout_subject | white_matter | -2.45 | True / False / False | 4 | 0.64 | 0.96 0.99 0.86 0.91 0.91 0.85 0.10 | L0,L1,L2 |
| 0035-cortex-0 | YO | heldout_subject | white_matter | -2.07 | False / True / True | 3 | 0.71 | 0.99 0.96 0.91 0.88 0.77 0.64 0.08 | L0,L1,L2 |
| 0035-white_matter-0 | YO | heldout_subject | white_matter | -1.90 | False / False / False | 3 | 0.56 | 1.00 0.97 0.98 0.94 0.89 0.86 0.11 | L0,L1,L2 |

### Cross-stain consistency (same acquisition, same boxes)
| stack | level | voxels | MCC | WM fraction (native / other) |
|---|---|---|---|---|
| 0032-cortex-0-LEC | L2 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-LEC | L5 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-NN | L2 | 262144 | – | 0.00 / 0.00 |
| 0032-cortex-0-NN | L5 | 107463 | 0.730 | 0.25 / 0.16 |
| 0032-sulci-0-NN | L2 | 71867 | – | 0.00 / 0.00 |
| 0032-sulci-0-NN | L5 | 130840 | 0.522 | 0.12 / 0.07 |

### A/B check (one annotator: A and B are both cortex)
| view | A region (ignored) | B region (ignored) | passes |
|---|---|---|---|
| 0032-sulci-0-L6 (a) | gray_matter (False) | background (True) | True |
| 0032-cortex-0-L6 (b) | gray_matter (False) | background (False) | True |
| 0032-cortex-0-L5 (c) | gray_matter (False) | gray_matter (False) | True |

</details>


## Limits

- **No human gray / white or layer annotation exists.** The only human truth on real data is one annotator's A/B
  call on three YO views of one slab; `docs/labels/SCHEMA.md` reserves classes for cortex, white matter and layers
  1-6, but no such annotations are stored. All real-data numbers here are consistency.
- **The myelin reference is a program rule** (an Otsu split of MBP / SMI312), the two references disagree with each
  other, and there are two samples of one subject, 16 planes each. The intervals describe those planes only.
- **The naming test is calibrated on phantoms only.** Its independence argument holds for a Poisson cell process;
  real cells cluster (columns, blood vessels), which correlates the two halves and makes the test liberal. The
  log-2 density floor is an assumption, and on the phantoms it is close to circular with the generator (white
  matter has five times fewer large cells than the sparsest band). Its false-positive rate on real tissue is unknown.
- **Generator / detector circularity.** The phantom cells are Gaussian blobs, the shape the LoG detector is built
  for, and the generator's large cells (>= 13 um) sit just above the detector's large-cell cut (`LARGE_UM` 12 um):
  on real nuclei (irregular, touching, out of focus) detection and the large / small split will be worse. At level 1
  (7.25 x 5.13 um) an 8-12 um cell spans one to two pixels, near the sampling limit; the size channel is coarse.
- **Tissue labels are the #202 tissue level set.** #202 measured it on its artifact phantoms only; it is not
  separately validated here, and not on real tissue beyond figures and the A/B call.
- **LEC has no gray / white or depth labels.** The #202 intensity rule still lists LEC as "white matter dimmer"
  on the premise that white matter has fewer vessels; that premise is unvalidated and the rule is only reported.
  Earlier runs of this branch treated LEC puncta as cells; those results were discarded.
- **Phantom assumptions.** White matter has five times fewer large cells than the sparsest band (ledger #9),
  neighbouring bands differ in density or size, and cells are blurred points. Real tissue may break all three; the
  phantoms show the method works when the assumption holds, not that it holds.
- **Depth bands are not layers** and are only as good as the surfaces: on phantoms they are barely better than
  equal-thickness bands. One profile per view, so bands that change along the cortex (areal boundaries, folds) are
  averaged; K varies between views (KRANGE on the YO / NN bank stacks) and band numbers are not comparable across
  views.
- **The edge band (300 um) is a blind zone** for gray / white, as in #202, and the density profile excludes the
  first 25 um.
- **Density is read at level 1, every 4th plane.** Level-0 views get labels from the level-1 context (refined
  surfaces, one fine voxel of tolerance), not from their own resolution; tile seams leave horizontal stripes in
  the density maps (visible in YO 0032) that are not corrected.
- **Level 6 views** (about 195 um per pixel, just above the 160 um coarse range) are only about 12% inside the level-5
  context; the rest is ignored.
- **Tuning-set failure:** crown seed 3 (a 1.4%-thick band) stays the weakest case (its naming test passes only
  just, log drop 0.74 against 0.69); the held-out spread of the depth bands (+- 0.3) shows similar failures there.
- **Held-out exceptions** are listed in the ledger: fundus seed 200 was seen in smoke tests (results are given with
  and without it), the myelin check first ran on intermediate code, and the A/B view (0032) and stacks 0030 / 0031
  were exploration views.
- **Runtime:** about 15 minutes and up to 96 GB per stack (blob detection on 16 level-1 planes of 2048 x 2048 and
  the fine context), so labelling the whole bank needs a job array.


## Audit trail

Every parameter and design change, with the data it was judged on, and the exceptions to the held-out rule, is in
[runs/zoom-labels/LEDGER.md](runs/zoom-labels/LEDGER.md).

## Reproduce

```bash
# on ORCD, in sbatch (about 15 min and up to 96 GB per stack); M = bank manifest.csv.gz, B = bank directory
python -m hwseg.levelsets zoom-phantom --out $OUT/phantom    # 34 + 68 no-white-matter phantoms (--sets to split)
python -m hwseg.levelsets zoom-myelin --out $OUT/myelin                      # streams YO / MBP / SMI312 from DANDI
python -m hwseg.levelsets zoom-views --manifest $M --bank $B --out $OUT/views --index $I --of 6   # select_stacks
python -m hwseg.levelsets zoom-report --phantom $OUT/phantom/zoom_phantom.json --myelin $OUT/myelin \
    --views $OUT/views
pytest tests/test_levelsets_zoomlabels.py
```
