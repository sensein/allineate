# Zoom-aware labels: tissue, gray / white matter, depth bands (issue #209, stage 1)

> The programs that made these numbers (the runs, the figures, and their command line) left with the snapshot bank and are no longer in this repository. They are in its
> [history up to commit `0897a222`](https://github.com/sensein/allineate/tree/0897a222972931e7e2b89e2909b82ee2ffa35f4a/src/allineate/levelsets), and the commands below work there.
> The level sets themselves are in `src/allineate/levelsets/`.

> The pictures this page speaks of are no longer in the repository (#646, December 2026).

Training labels for the existing 3-D U-Net at every zoom of the snapshot bank (levels 0-6, about 3-200 um per
pixel), built on the #202 level-set pipeline ([LEVELSET-PIPELINE.md](LEVELSET-PIPELINE.md)). White matter and the
depth structure of the cortex stay named classes. The #202 rule that named white matter by a per-stain intensity
sign is demoted to a reported check; the decision is made on **cell density**, which differs between cortex and
white matter whatever the stain makes bright. This stage makes and validates the labels; it trains nothing. A
general multiscale model is out of scope (#206).

Code: `src/allineate/levelsets/density.py` (blob detector, density maps, profile segmentation), `zoomlabels.py`
(coarse labels, fine context, depth bands, per-view labels and masks, provenance), `zoomlabels_eval.py` (phantom,
myelin and bank-stack runs, figures, report), `phantom.density_phantom`; CLI `python -m allineate.levelsets
zoom-phantom | zoom-views | zoom-myelin | zoom-report`; tests in `tests/test_levelsets_zoomlabels.py`. NumPy and
SciPy only.

**What is verified, and how.** Accuracy is measured on synthetic density phantoms with known labels, on held-out
seeds *and* a held-out geometry family. On real data there is no human gray/white or layer annotation (see
Limits); the white-matter call is compared with same-sample myelin (MBP) and axon (SMI312) stains, whose split is
itself a program rule (`source="program"`), so those numbers are consistency, not accuracy. Everything on bank
stacks is consistency.

## Summary

All numbers below come from one clean checkout of commit 60d698c (`git_dirty` false in every record).

- **The naming test now has power and no false positives on homogeneous tissue, but it fails on laminar tissue.**
  The old rule picked the lowest of four phases and tested it on the same voxels. It named white matter on every
  review phantom without any. The new split-sample test (choose on half the cells, test on the other half, plus
  three depth and size rules) gives:
  - power: tuning 4/4, held-out crown 20/20, held-out fundus 9/10 (8/9 without seed 200);
  - false positives without white matter, homogeneous cortex: 0/4 tuning, 0/20 crown, 0/10 fundus;
  - false positives without white matter, laminar cortex: 0/4 tuning, **6/20 crown and 5/10 fundus held out**. A
    deep lamina that is much sparser than the bands above it passes every density rule.

  So **gray / white is unavailable by default** (`NAMING_VALIDATED = False`). Even where the test passes, the region
  head ignores all tissue and depth bands are masked. The calls and labels stay in the arrays for inspection.
- **When white matter is present, the segmentation is accurate on phantoms.**
  - Held-out crown: 3-class balanced accuracy 0.975 ± 0.013 and gray-vs-white balanced accuracy inside true tissue
    0.963 ± 0.020.
  - Baselines on held-out crown (gray-vs-white): #202 default 0.737, old rule 0.633, trivial all-gray 0.497.
  - Held-out fundus: 0.940 (gray-vs-white 0.914; 0.911 without seed 200), against 0.820 for the #202 default.
  - By stain, held-out crown gray-vs-white: nuclear 0.972, neuronal 0.954.
- **Depth bands are not good enough.**
  - Held-out crown: 0.541 ± 0.305, against 0.519 for equal-thickness bands with the same K and 0.220 for the trivial
    band.
  - Held-out fundus: 0.381, against 0.383 for equal-thickness bands.
  - Both the surfaces and the segmentation fail. With true surfaces the change-point method reaches 0.774, but
    equal-thickness bands at the true K reach 0.729 on crown, so the profile segmentation adds little even with
    perfect surfaces.
- **White matter against same-sample myelin / axon stains (program truth: consistency).** The naming test fails on
  both samples (112O6R8: log drop 0.22, deepest fraction 0.41; ADO6R8: log drop 0.29, deepest fraction 0.08; the
  floors are 0.69 and 0.5), so no white matter is named and the new call scores MCC 0 against MBP and SMI312, the
  same as the trivial all-gray call. These level-5 boxes are mostly white matter by the references (prevalence
  0.65-0.86), so there is little cortex to compare against. No method does well here: the best is the old rule
  against MBP on 112O6R8 (MCC 0.146), and the references agree with each other only at MCC 0.375 and 0.126.
- **Bank stacks (no truth): the naming test passes on 3 of 14 YO / NN stacks (2 of the 9 tagged cortex); the old same-cell rule named all of them. The 7 LEC stacks get tissue labels only. With `NAMING_VALIDATED` false, no stack has trainable gray / white or depth labels.**
- **A/B check (one annotator, exploration view 0032), now requiring both points to be gray matter: 0 of 3 views
  pass.** The naming test fails on 0032, so no view has gray matter; A is undecided tissue in all three, and B (at
  the tissue boundary) is background in two and undecided tissue in one. No view labels either point white matter.
- **Trainability:**
  - Tissue / background labels and the masks can be trained on, with the caveat that the tissue boundary is the
    #202 level set, validated only on #202's phantoms.
  - Gray / white is not trainable: it is unavailable by default, and the test cannot tell a sparse deep lamina from
    white matter.
  - Depth bands are not trainable.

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
All records in this document were made from a clean checkout of one commit (60d698c).

## Results

### Phantoms (synthetic truth: accuracy)

`phantom.density_phantom` builds a cortex of 3-6 depth bands that differ in small- and large-cell density and in
large-cell diameter (Dirichlet thicknesses, random densities). White matter has five times fewer large cells than the
sparsest band, and a random gray / white background offset flips the intensity sign from seed to seed. The phantoms
also have edge falloff, a bias plane, noise and a missing corner. Cells are rendered on a level-1 grid and
block-averaged to level 5. Nuclear (YO-like) and neuronal (NN-like) stain kinds alternate.

Sets:
- tuning: crown seeds 0-3;
- held-out crown: seeds 100-119;
- held-out geometry family "fundus": seeds 200-209;
- **no-white-matter variants** of every seed:
  - "homogeneous": one band over all tissue;
  - "laminar": the seed's bands, but a cortex thicker than the box, so no white matter.

Only the crown 0-3 no-white-matter phantoms were used for decisions (ledger #17-#18); ledger #20 used held-out results
to remove labels. Mean ± SD over phantoms.

**Naming: white matter named / phantoms** (power where white matter is present, false positives where it is not)

| set | new (density split, density naming) | #202 default (intensity split, intensity-sign naming) | #202 split, density naming | density split, intensity-sign naming | old (#172/#187) |
|---|---|---|---|---|---|
| tuning (crown) (power (WM present)) | 4/4 | 2/4 | 4/4 | 2/4 | 4/4 |
| held-out crown (power (WM present)) | 20/20 | 14/20 | 19/20 | 13/20 | 20/20 |
| held-out family (fundus) (power (WM present)) | 9/10 | 8/10 | 10/10 | 6/10 | 10/10 |
| held-out family (fundus), seed 200 excluded (power (WM present)) | 8/9 | 8/9 | 9/9 | 6/9 | 9/9 |
| no-WM homogeneous, tuning (crown) (false positives (no WM)) | 0/4 | 1/4 | 0/4 | 2/4 | 4/4 |
| no-WM homogeneous, held-out crown (false positives (no WM)) | 0/20 | 7/20 | 3/20 | 12/20 | 20/20 |
| no-WM homogeneous, held-out family (fundus) (false positives (no WM)) | 0/10 | 1/10 | 0/10 | 6/10 | 10/10 |
| no-WM laminar, tuning (crown) (false positives (no WM)) | 0/4 | 2/4 | 3/4 | 3/4 | 4/4 |
| no-WM laminar, held-out crown (false positives (no WM)) | 6/20 | 10/20 | 10/20 | 14/20 | 20/20 |
| no-WM laminar, held-out family (fundus) (false positives (no WM)) | 5/10 | 5/10 | 4/10 | 8/10 | 10/10 |

**Coarse gray / white segmentation where white matter is present (level 5)**

| set | method | BA (3 classes) | GM-vs-WM BA in true tissue | MCC | F1 GM | F1 WM | WM named |
|---|---|---|---|---|---|---|---|
| held-out crown | **new (density split, density naming)** | 0.975 ± 0.013 | 0.963 ± 0.020 | 0.960 ± 0.022 | 0.954 | 0.961 | 20/20 |
| held-out crown | #202 default (intensity split, intensity-sign naming) | 0.824 ± 0.125 | 0.737 ± 0.188 | 0.784 ± 0.144 | 0.764 | 0.593 | 14/20 |
| held-out crown | #202 split, density naming | 0.875 ± 0.088 | 0.813 ± 0.132 | 0.833 ± 0.102 | 0.778 | 0.791 | 19/20 |
| held-out crown | density split, intensity-sign naming | 0.866 ± 0.153 | 0.800 ± 0.230 | 0.850 ± 0.166 | 0.867 | 0.627 | 13/20 |
| held-out crown | old (#172/#187) | 0.755 ± 0.205 | 0.633 ± 0.307 | 0.653 ± 0.289 | 0.661 | 0.612 | 20/20 |
| held-out crown | trivial: all tissue gray matter | 0.664 ± 0.002 | 0.497 ± 0.004 | 0.613 ± 0.084 | 0.646 | 0.000 | 0/20 |
| held-out family (fundus) | **new (density split, density naming)** | 0.940 ± 0.097 | 0.914 ± 0.147 | 0.868 ± 0.203 | 0.892 | 0.867 | 9/10 |
| held-out family (fundus) | #202 default (intensity split, intensity-sign naming) | 0.878 ± 0.121 | 0.820 ± 0.183 | 0.759 ± 0.201 | 0.806 | 0.730 | 8/10 |
| held-out family (fundus) | #202 split, density naming | 0.939 ± 0.043 | 0.911 ± 0.063 | 0.860 ± 0.084 | 0.884 | 0.921 | 10/10 |
| held-out family (fundus) | density split, intensity-sign naming | 0.848 ± 0.160 | 0.775 ± 0.242 | 0.709 ± 0.293 | 0.772 | 0.578 | 6/10 |
| held-out family (fundus) | old (#172/#187) | 0.730 ± 0.212 | 0.596 ± 0.319 | 0.405 ± 0.480 | 0.575 | 0.614 | 10/10 |
| held-out family (fundus) | trivial: all tissue gray matter | 0.662 ± 0.004 | 0.496 ± 0.003 | 0.381 ± 0.054 | 0.561 | 0.000 | 0/10 |
| held-out family (fundus), seed 200 excluded | **new (density split, density naming)** | 0.938 ± 0.103 | 0.911 ± 0.156 | 0.863 ± 0.215 | 0.891 | 0.857 | 8/9 |
| held-out family (fundus), seed 200 excluded | #202 default (intensity split, intensity-sign naming) | 0.902 ± 0.099 | 0.857 ± 0.150 | 0.795 ± 0.176 | 0.841 | 0.811 | 8/9 |
| held-out family (fundus), seed 200 excluded | #202 split, density naming | 0.936 ± 0.044 | 0.908 ± 0.066 | 0.854 ± 0.087 | 0.882 | 0.917 | 9/9 |
| held-out family (fundus), seed 200 excluded | density split, intensity-sign naming | 0.869 ± 0.154 | 0.807 ± 0.234 | 0.740 ± 0.293 | 0.804 | 0.643 | 6/9 |
| held-out family (fundus), seed 200 excluded | old (#172/#187) | 0.750 ± 0.214 | 0.626 ± 0.322 | 0.437 ± 0.498 | 0.614 | 0.636 | 9/9 |
| held-out family (fundus), seed 200 excluded | trivial: all tissue gray matter | 0.662 ± 0.004 | 0.497 ± 0.003 | 0.375 ± 0.054 | 0.569 | 0.000 | 0/9 |

The full tables (all sets, by stain kind) are at the end. The mean white-matter boundary distance is about 160 um on
crown and about 700 um on fundus for every method; on fundus the white matter reaches the box faces and the missing
corner, so read the F1 there.

**Depth bands (level-1 grid, inside true gray matter)**

| set | method | BA | MCC | boundary error (um) | abs(K error) |
|---|---|---|---|---|---|
| held-out crown | trivial: majority band | 0.220 ± 0.050 | 0.000 ± 0.000 | – | 3.75 ± 0.97 |
| held-out crown | intensity change points | 0.352 ± 0.136 | 0.192 ± 0.215 | 426 ± 353 | 1.35 ± 1.09 |
| held-out crown | equal thickness, same K as new | 0.519 ± 0.211 | 0.363 ± 0.244 | 226 ± 132 | 1.15 ± 1.14 |
| held-out crown | **new (density change points)** | 0.541 ± 0.305 | 0.430 ± 0.357 | 158 ± 164 | 1.15 ± 1.14 |
| held-out crown | density change points, true surfaces | 0.774 ± 0.325 | 0.734 ± 0.379 | 29 ± 32 | 0.30 ± 0.47 |
| held-out crown | equal thickness, true K (oracle) | 0.729 ± 0.172 | 0.627 ± 0.192 | 144 ± 75 | 0.00 ± 0.00 |
| held-out family (fundus) | trivial: majority band | 0.210 ± 0.037 | 0.000 ± 0.000 | – | 3.90 ± 0.88 |
| held-out family (fundus) | intensity change points | 0.355 ± 0.181 | 0.201 ± 0.167 | 443 ± 340 | 1.60 ± 1.43 |
| held-out family (fundus) | equal thickness, same K as new | 0.383 ± 0.240 | 0.221 ± 0.290 | 182 ± 95 | 1.40 ± 1.35 |
| held-out family (fundus) | **new (density change points)** | 0.381 ± 0.262 | 0.235 ± 0.345 | 151 ± 129 | 1.40 ± 1.35 |
| held-out family (fundus) | density change points, true surfaces | 0.774 ± 0.312 | 0.737 ± 0.400 | 35 ± 32 | 0.50 ± 0.85 |
| held-out family (fundus) | equal thickness, true K (oracle) | 0.630 ± 0.179 | 0.500 ± 0.213 | 128 ± 42 | 0.00 ± 0.00 |
| held-out family (fundus), seed 200 excluded | trivial: majority band | 0.206 ± 0.036 | 0.000 ± 0.000 | – | 4.00 ± 0.87 |
| held-out family (fundus), seed 200 excluded | intensity change points | 0.358 ± 0.192 | 0.197 ± 0.177 | 410 ± 348 | 1.56 ± 1.51 |
| held-out family (fundus), seed 200 excluded | equal thickness, same K as new | 0.340 ± 0.210 | 0.170 ± 0.257 | 193 ± 95 | 1.56 ± 1.33 |
| held-out family (fundus), seed 200 excluded | **new (density change points)** | 0.368 ± 0.274 | 0.214 ± 0.359 | 161 ± 134 | 1.56 ± 1.33 |
| held-out family (fundus), seed 200 excluded | density change points, true surfaces | 0.750 ± 0.322 | 0.709 ± 0.414 | 38 ± 32 | 0.56 ± 0.88 |
| held-out family (fundus), seed 200 excluded | equal thickness, true K (oracle) | 0.604 ± 0.170 | 0.468 ± 0.198 | 132 ± 42 | 0.00 ± 0.00 |

### White matter vs same-sample myelin and axon stains (program truth: consistency)

Two samples have a nuclear stain and myelin / axon stains in the same session and frame (subject mEhm; level 5,
middle 16 planes of the common extent). Each reference is normalized with the YO valid and tissue masks and split by
Otsu of its 150 um-smoothed intensity inside the tissue, outside the edge band (bright = white matter), as in #202.
"new" is the segmentation on all cells; whether the naming test passed is listed above. Intervals: 95% cluster
bootstrap (1000 resamples) over whole planes and over 1 mm in-plane blocks.

| sample | reference | WM prevalence | call | BA | macro-F1 | MCC | MCC 95% CI (planes) | MCC 95% CI (1 mm blocks) | F1 WM |
|---|---|---|---|---|---|---|---|---|---|
| 112O6R8 | MBP | 0.864 | new (density split, density naming) | 0.500 | 0.120 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | MBP | 0.864 | #202 default (intensity split, intensity-sign naming) | 0.534 | 0.480 | 0.049 | [0.009, 0.092] | [0.003, 0.092] | 0.726 |
| 112O6R8 | MBP | 0.864 | old (#172/#187) | 0.596 | 0.376 | 0.146 | [0.135, 0.156] | [0.113, 0.177] | 0.469 |
| 112O6R8 | MBP | 0.864 | trivial: all gray matter | 0.500 | 0.120 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | MBP | 0.864 | trivial: all white matter | 0.500 | 0.463 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.927 |
| 112O6R8 | SMI312 | 0.655 | new (density split, density naming) | 0.500 | 0.256 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | SMI312 | 0.655 | #202 default (intensity split, intensity-sign naming) | 0.458 | 0.458 | -0.082 | [-0.128, -0.034] | [-0.122, -0.044] | 0.602 |
| 112O6R8 | SMI312 | 0.655 | old (#172/#187) | 0.297 | 0.247 | -0.428 | [-0.455, -0.404] | [-0.469, -0.383] | 0.203 |
| 112O6R8 | SMI312 | 0.655 | trivial: all gray matter | 0.500 | 0.256 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | SMI312 | 0.655 | trivial: all white matter | 0.500 | 0.396 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.792 |
| ADO6R8 | MBP | 0.754 | new (density split, density naming) | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | #202 default (intensity split, intensity-sign naming) | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | old (#172/#187) | 0.446 | 0.276 | -0.130 | [-0.173, -0.085] | [-0.157, -0.103] | 0.206 |
| ADO6R8 | MBP | 0.754 | trivial: all gray matter | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | trivial: all white matter | 0.500 | 0.430 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.860 |
| ADO6R8 | SMI | 0.677 | new (density split, density naming) | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | #202 default (intensity split, intensity-sign naming) | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | old (#172/#187) | 0.364 | 0.234 | -0.356 | [-0.388, -0.319] | [-0.379, -0.331] | 0.102 |
| ADO6R8 | SMI | 0.677 | trivial: all gray matter | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | trivial: all white matter | 0.500 | 0.404 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.808 |

112O6R8: MBP vs SMI312 agreement BA 0.760, MCC 0.375 (107322 voxels).
ADO6R8: MBP vs SMI agreement BA 0.568, MCC 0.126 (297954 voxels).

### Bank zoom stacks (no truth: consistency)

21 stacks come from `zoomlabels_eval.select_stacks`:
- the four #202 stacks of slab 156;
- for each stain, the held-out-subject cortex and white-matter stacks and the held-out-slab cortex stack;
- two train cortex stacks per stain from other acquisitions;
- NN and LEC labelled at the YO boxes of slab 156.

Each stack is labelled at levels 0-6 (16 x 128 x 128 per view). "Test effect", "log drop", "depth ratio" and
"deepest fraction" are the four parts of the naming test. "Same-cell effect" is the old, circular statistic. "Region
trainable" is the fraction of voxels not in `ignore_region`. It is low everywhere because gray / white is
unavailable: only background is a region target. Level 6 views are about 12% inside the context.

| stack | stain | split | naming test (passed) | test effect (SD) | log drop | depth ratio | deepest fraction | same-cell effect (old, circular) | intensity check agrees | K bands | region trainable L0..L6 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 0005-cortex-0 | LEC | train | not run | – | – | – | – | – | – | 0 | 0.00 0.00 0.00 0.06 0.27 0.43 0.06 |
| 0008-cortex-0 | LEC | train | not run | – | – | – | – | – | – | 0 | 0.46 0.48 0.28 0.16 0.18 0.42 0.06 |
| 0012-cortex-0 | NN | train | failed | -1.34 | 1.25 | 2.05 | 0.45 | -1.39 | True | None | 0.56 0.56 0.56 0.57 0.63 0.72 0.08 |
| 0013-cortex-1 | NN | train | passed | -2.57 | 1.24 | 2.27 | 0.50 | -2.42 | False | 2 | 0.00 0.00 0.00 0.03 0.22 0.55 0.07 |
| 0024-cortex-0 | YO | train | failed | -4.94 | 1.98 | 0.71 | 0.00 | -9.53 | False | None | 0.00 0.00 0.06 0.26 0.35 0.39 0.05 |
| 0025-cortex-0 | YO | train | failed | -1.72 | 0.57 | 1.47 | 0.20 | -1.82 | True | None | 0.00 0.00 0.00 0.00 0.01 0.34 0.05 |
| 0030-cortex-0 | LEC | heldout_slab | not run | – | – | – | – | – | – | 0 | 0.00 0.00 0.00 0.00 0.07 0.38 0.04 |
| 0030-white_matter-0 | LEC | heldout_slab | not run | – | – | – | – | – | – | 0 | 1.00 1.00 1.00 0.86 0.71 0.79 0.10 |
| 0031-cortex-0 | NN | heldout_slab | failed | -1.19 | 1.15 | 1.95 | 0.45 | -1.42 | True | None | 0.00 0.00 0.00 0.00 0.02 0.27 0.03 |
| 0031-white_matter-0 | NN | heldout_slab | passed | -3.26 | 2.34 | 2.42 | 0.92 | -3.36 | True | 2 | 0.00 0.00 0.04 0.20 0.32 0.56 0.07 |
| 0032-cortex-0-LEC | LEC | heldout_slab | not run | – | – | – | – | – | – | 0 | 0.00 0.00 0.00 0.00 0.18 0.53 0.06 |
| 0032-cortex-0-NN | NN | heldout_slab | failed | -3.76 | 1.98 | 1.98 | 0.24 | -3.92 | False | None | 0.00 0.00 0.00 0.05 0.34 0.56 0.07 |
| 0032-cortex-0 | YO | heldout_slab | failed | -1.81 | 1.81 | 2.17 | 0.43 | -1.82 | False | None | 0.00 0.00 0.00 0.04 0.33 0.54 0.07 |
| 0032-sulci-0-NN | NN | heldout_slab | failed | -2.43 | 1.26 | 1.85 | 0.24 | -2.51 | False | None | 0.73 0.60 0.50 0.35 0.18 0.42 0.05 |
| 0032-sulci-0 | YO | heldout_slab | failed | -1.77 | 0.96 | 2.12 | 0.42 | -1.82 | True | None | 0.77 0.63 0.51 0.33 0.17 0.38 0.04 |
| 0033-cortex-0 | LEC | heldout_subject | not run | – | – | – | – | – | – | 0 | 0.00 0.00 0.00 0.03 0.09 0.41 0.05 |
| 0033-white_matter-0 | LEC | heldout_subject | not run | – | – | – | – | – | – | 0 | 0.99 1.00 0.91 0.46 0.25 0.42 0.05 |
| 0034-cortex-0 | NN | heldout_subject | failed | -2.89 | 2.04 | 1.60 | 0.42 | -3.11 | True | None | 0.00 0.00 0.00 0.00 0.15 0.56 0.06 |
| 0034-white_matter-0 | NN | heldout_subject | failed | -2.48 | 1.63 | 2.00 | 0.48 | -2.45 | True | None | 0.96 0.98 0.74 0.62 0.53 0.48 0.06 |
| 0035-cortex-0 | YO | heldout_subject | passed | -1.94 | 0.77 | 2.05 | 0.72 | -2.07 | True | 3 | 0.00 0.00 0.04 0.36 0.42 0.40 0.05 |
| 0035-white_matter-0 | YO | heldout_subject | failed | -1.70 | 0.84 | 1.79 | 0.31 | -1.90 | True | None | 0.00 0.00 0.00 0.05 0.30 0.51 0.07 |

**Cross-stain consistency** (same acquisition, same boxes; from the unavailable labels; MCC undefined where one side has no white matter)
| stack | level | voxels | MCC | WM fraction (native / other) |
|---|---|---|---|---|
| 0032-cortex-0-LEC | L2 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-LEC | L5 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-NN | L2 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-NN | L5 | 0 | – | 0.00 / 0.00 |
| 0032-sulci-0-NN | L2 | 0 | – | 0.00 / 0.00 |
| 0032-sulci-0-NN | L5 | 0 | – | 0.00 / 0.00 |

**A/B check** (one annotator: A deeper in the cortex and B at the tissue boundary are both cortex; plane 8; exploration view)
| view | A region (ignored) | B region (ignored) | both gray matter (pass) | neither white |
|---|---|---|---|---|
| 0032-sulci-0-L6 (a) | tissue (True) | background (True) | False | True |
| 0032-cortex-0-L6 (b) | tissue (True) | background (False) | False | True |
| 0032-cortex-0-L5 (c) | tissue (True) | tissue (True) | False | True |

### Full generated tables

<details><summary>zoom-report output</summary>

### Phantoms (synthetic truth: accuracy)

**coarse GM/WM**

| set | method | n | BA (3 classes) | GM-vs-WM BA in true tissue | MCC | F1 GM | F1 WM | WM fraction of tissue | WM boundary (um) | WM named |
|---|---|---|---|---|---|---|---|---|---|---|
| tuning (crown) | trivial: all tissue gray matter | 4 | 0.646 ± 0.036 | 0.469 ± 0.054 | 0.553 ± 0.065 | 0.537 ± 0.121 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/4 |
| tuning (crown) | old (#172/#187) | 4 | 0.658 ± 0.201 | 0.488 ± 0.302 | 0.518 ± 0.302 | 0.489 ± 0.283 | 0.466 ± 0.423 | 0.45 ± 0.23 | 1179 ± 901 | 4/4 |
| tuning (crown) | #202 default (intensity split, intensity-sign naming) | 4 | 0.798 ± 0.199 | 0.697 ± 0.298 | 0.734 ± 0.254 | 0.726 ± 0.266 | 0.477 ± 0.551 | 0.28 ± 0.33 | 178 ± 64 | 2/4 |
| tuning (crown) | #202 split, density naming | 4 | 0.921 ± 0.056 | 0.881 ± 0.084 | 0.885 ± 0.074 | 0.840 ± 0.113 | 0.916 ± 0.050 | 0.59 ± 0.04 | 457 ± 324 | 4/4 |
| tuning (crown) | density split, intensity-sign naming | 4 | 0.798 ± 0.199 | 0.697 ± 0.298 | 0.733 ± 0.254 | 0.726 ± 0.266 | 0.477 ± 0.551 | 0.28 ± 0.32 | 170 ± 62 | 2/4 |
| tuning (crown) | new (density split, density naming) | 4 | 0.922 ± 0.093 | 0.884 ± 0.139 | 0.884 ± 0.131 | 0.844 ± 0.192 | 0.899 ± 0.114 | 0.50 ± 0.08 | 388 ± 446 | 4/4 |
| held-out crown | trivial: all tissue gray matter | 20 | 0.664 ± 0.002 | 0.497 ± 0.004 | 0.613 ± 0.084 | 0.646 ± 0.124 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/20 |
| held-out crown | old (#172/#187) | 20 | 0.755 ± 0.205 | 0.633 ± 0.307 | 0.653 ± 0.289 | 0.661 ± 0.257 | 0.612 ± 0.378 | 0.51 ± 0.13 | 883 ± 452 | 20/20 |
| held-out crown | #202 default (intensity split, intensity-sign naming) | 20 | 0.824 ± 0.125 | 0.737 ± 0.188 | 0.784 ± 0.144 | 0.764 ± 0.152 | 0.593 ± 0.411 | 0.45 ± 0.30 | 748 ± 534 | 14/20 |
| held-out crown | #202 split, density naming | 20 | 0.875 ± 0.088 | 0.813 ± 0.132 | 0.833 ± 0.102 | 0.778 ± 0.154 | 0.791 ± 0.228 | 0.62 ± 0.16 | 799 ± 533 | 19/20 |
| held-out crown | density split, intensity-sign naming | 20 | 0.866 ± 0.153 | 0.800 ± 0.230 | 0.850 ± 0.166 | 0.867 ± 0.141 | 0.627 ± 0.472 | 0.34 ± 0.27 | 163 ± 118 | 13/20 |
| held-out crown | new (density split, density naming) | 20 | 0.975 ± 0.013 | 0.963 ± 0.020 | 0.960 ± 0.022 | 0.954 ± 0.032 | 0.961 ± 0.023 | 0.49 ± 0.12 | 163 ± 102 | 20/20 |
| held-out family (fundus) | trivial: all tissue gray matter | 10 | 0.662 ± 0.004 | 0.496 ± 0.003 | 0.381 ± 0.054 | 0.561 ± 0.077 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/10 |
| held-out family (fundus) | old (#172/#187) | 10 | 0.730 ± 0.212 | 0.596 ± 0.319 | 0.405 ± 0.480 | 0.575 ± 0.322 | 0.614 ± 0.363 | 0.48 ± 0.14 | 1193 ± 278 | 10/10 |
| held-out family (fundus) | #202 default (intensity split, intensity-sign naming) | 10 | 0.878 ± 0.121 | 0.820 ± 0.183 | 0.759 ± 0.201 | 0.806 ± 0.162 | 0.730 ± 0.388 | 0.46 ± 0.25 | 744 ± 164 | 8/10 |
| held-out family (fundus) | #202 split, density naming | 10 | 0.939 ± 0.043 | 0.911 ± 0.063 | 0.860 ± 0.084 | 0.884 ± 0.072 | 0.921 ± 0.052 | 0.58 ± 0.06 | 737 ± 146 | 10/10 |
| held-out family (fundus) | density split, intensity-sign naming | 10 | 0.848 ± 0.160 | 0.775 ± 0.242 | 0.709 ± 0.293 | 0.772 ± 0.229 | 0.578 ± 0.498 | 0.33 ± 0.28 | 751 ± 115 | 6/10 |
| held-out family (fundus) | new (density split, density naming) | 10 | 0.940 ± 0.097 | 0.914 ± 0.147 | 0.868 ± 0.203 | 0.892 ± 0.162 | 0.867 ± 0.305 | 0.50 ± 0.18 | 704 ± 161 | 9/10 |
| no-WM homogeneous, tuning (crown) | trivial: all tissue gray matter | 4 | 0.999 ± 0.001 | 0.998 ± 0.002 | 0.997 ± 0.003 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/4 |
| no-WM homogeneous, tuning (crown) | old (#172/#187) | 4 | 0.799 ± 0.071 | 0.599 ± 0.141 | 0.665 ± 0.100 | 0.743 ± 0.104 | – | 0.37 ± 0.14 | – | 4/4 |
| no-WM homogeneous, tuning (crown) | #202 default (intensity split, intensity-sign naming) | 4 | 0.927 ± 0.144 | 0.854 ± 0.287 | 0.896 ± 0.200 | 0.898 ± 0.202 | – | 0.14 ± 0.29 | – | 1/4 |
| no-WM homogeneous, tuning (crown) | #202 split, density naming | 4 | 0.999 ± 0.001 | 0.998 ± 0.002 | 0.997 ± 0.003 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/4 |
| no-WM homogeneous, tuning (crown) | density split, intensity-sign naming | 4 | 0.917 ± 0.095 | 0.834 ± 0.191 | 0.841 ± 0.183 | 0.900 ± 0.115 | – | 0.16 ± 0.19 | – | 2/4 |
| no-WM homogeneous, tuning (crown) | new (density split, density naming) | 4 | 0.999 ± 0.001 | 0.998 ± 0.002 | 0.997 ± 0.003 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/4 |
| no-WM homogeneous, held-out crown | trivial: all tissue gray matter | 20 | 0.998 ± 0.001 | 0.997 ± 0.002 | 0.996 ± 0.002 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/20 |
| no-WM homogeneous, held-out crown | old (#172/#187) | 20 | 0.798 ± 0.051 | 0.596 ± 0.103 | 0.653 ± 0.069 | 0.742 ± 0.073 | – | 0.38 ± 0.10 | – | 20/20 |
| no-WM homogeneous, held-out crown | #202 default (intensity split, intensity-sign naming) | 20 | 0.886 ± 0.159 | 0.773 ± 0.319 | 0.847 ± 0.208 | 0.830 ± 0.243 | – | 0.22 ± 0.32 | – | 7/20 |
| no-WM homogeneous, held-out crown | #202 split, density naming | 20 | 0.948 ± 0.126 | 0.895 ± 0.251 | 0.934 ± 0.153 | 0.920 ± 0.195 | – | 0.10 ± 0.25 | – | 3/20 |
| no-WM homogeneous, held-out crown | density split, intensity-sign naming | 20 | 0.891 ± 0.104 | 0.782 ± 0.209 | 0.811 ± 0.166 | 0.862 ± 0.140 | – | 0.21 ± 0.21 | – | 12/20 |
| no-WM homogeneous, held-out crown | new (density split, density naming) | 20 | 0.998 ± 0.001 | 0.997 ± 0.002 | 0.996 ± 0.002 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/20 |
| no-WM homogeneous, held-out family (fundus) | trivial: all tissue gray matter | 10 | 0.998 ± 0.001 | 0.998 ± 0.001 | 0.989 ± 0.004 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM homogeneous, held-out family (fundus) | old (#172/#187) | 10 | 0.769 ± 0.062 | 0.538 ± 0.123 | 0.417 ± 0.091 | 0.692 ± 0.104 | – | 0.43 ± 0.12 | – | 10/10 |
| no-WM homogeneous, held-out family (fundus) | #202 default (intensity split, intensity-sign naming) | 10 | 0.971 ± 0.087 | 0.943 ± 0.175 | 0.931 ± 0.186 | 0.961 ± 0.121 | – | 0.06 ± 0.17 | – | 1/10 |
| no-WM homogeneous, held-out family (fundus) | #202 split, density naming | 10 | 0.998 ± 0.001 | 0.998 ± 0.001 | 0.989 ± 0.004 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM homogeneous, held-out family (fundus) | density split, intensity-sign naming | 10 | 0.897 ± 0.092 | 0.795 ± 0.185 | 0.674 ± 0.288 | 0.875 ± 0.116 | – | 0.20 ± 0.18 | – | 6/10 |
| no-WM homogeneous, held-out family (fundus) | new (density split, density naming) | 10 | 0.998 ± 0.001 | 0.998 ± 0.001 | 0.989 ± 0.004 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM laminar, tuning (crown) | trivial: all tissue gray matter | 4 | 0.999 ± 0.001 | 0.999 ± 0.001 | 0.998 ± 0.001 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/4 |
| no-WM laminar, tuning (crown) | old (#172/#187) | 4 | 0.781 ± 0.020 | 0.562 ± 0.039 | 0.639 ± 0.025 | 0.719 ± 0.033 | – | 0.41 ± 0.04 | – | 4/4 |
| no-WM laminar, tuning (crown) | #202 default (intensity split, intensity-sign naming) | 4 | 0.826 ± 0.205 | 0.653 ± 0.410 | 0.786 ± 0.247 | 0.728 ± 0.332 | – | 0.35 ± 0.41 | – | 2/4 |
| no-WM laminar, tuning (crown) | #202 split, density naming | 4 | 0.722 ± 0.195 | 0.443 ± 0.389 | 0.667 ± 0.227 | 0.548 ± 0.333 | – | 0.56 ± 0.39 | – | 3/4 |
| no-WM laminar, tuning (crown) | density split, intensity-sign naming | 4 | 0.846 ± 0.102 | 0.692 ± 0.203 | 0.746 ± 0.169 | 0.807 ± 0.128 | – | 0.31 ± 0.20 | – | 3/4 |
| no-WM laminar, tuning (crown) | new (density split, density naming) | 4 | 0.999 ± 0.001 | 0.999 ± 0.001 | 0.998 ± 0.001 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/4 |
| no-WM laminar, held-out crown | trivial: all tissue gray matter | 20 | 0.999 ± 0.001 | 0.999 ± 0.001 | 0.997 ± 0.002 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/20 |
| no-WM laminar, held-out crown | old (#172/#187) | 20 | 0.730 ± 0.074 | 0.461 ± 0.149 | 0.595 ± 0.069 | 0.619 ± 0.132 | – | 0.51 ± 0.15 | – | 20/20 |
| no-WM laminar, held-out crown | #202 default (intensity split, intensity-sign naming) | 20 | 0.845 ± 0.162 | 0.690 ± 0.323 | 0.784 ± 0.221 | 0.773 ± 0.243 | – | 0.31 ± 0.32 | – | 10/20 |
| no-WM laminar, held-out crown | #202 split, density naming | 20 | 0.840 ± 0.169 | 0.680 ± 0.337 | 0.778 ± 0.228 | 0.760 ± 0.265 | – | 0.32 ± 0.34 | – | 10/20 |
| no-WM laminar, held-out crown | density split, intensity-sign naming | 20 | 0.869 ± 0.092 | 0.739 ± 0.183 | 0.774 ± 0.156 | 0.838 ± 0.116 | – | 0.26 ± 0.18 | – | 14/20 |
| no-WM laminar, held-out crown | new (density split, density naming) | 20 | 0.942 ± 0.090 | 0.885 ± 0.180 | 0.899 ± 0.156 | 0.929 ± 0.113 | – | 0.11 ± 0.18 | – | 6/20 |
| no-WM laminar, held-out family (fundus) | trivial: all tissue gray matter | 10 | 0.998 ± 0.002 | 0.998 ± 0.002 | 0.992 ± 0.004 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM laminar, held-out family (fundus) | old (#172/#187) | 10 | 0.740 ± 0.056 | 0.481 ± 0.111 | 0.397 ± 0.088 | 0.643 ± 0.095 | – | 0.48 ± 0.11 | – | 10/10 |
| no-WM laminar, held-out family (fundus) | #202 default (intensity split, intensity-sign naming) | 10 | 0.857 ± 0.156 | 0.718 ± 0.309 | 0.677 ± 0.331 | 0.798 ± 0.235 | – | 0.28 ± 0.31 | – | 5/10 |
| no-WM laminar, held-out family (fundus) | #202 split, density naming | 10 | 0.898 ± 0.131 | 0.798 ± 0.258 | 0.745 ± 0.317 | 0.865 ± 0.173 | – | 0.20 ± 0.26 | – | 4/10 |
| no-WM laminar, held-out family (fundus) | density split, intensity-sign naming | 10 | 0.819 ± 0.106 | 0.641 ± 0.209 | 0.548 ± 0.248 | 0.765 ± 0.144 | – | 0.36 ± 0.21 | – | 8/10 |
| no-WM laminar, held-out family (fundus) | new (density split, density naming) | 10 | 0.868 ± 0.140 | 0.738 ± 0.277 | 0.678 ± 0.331 | 0.822 ± 0.191 | – | 0.26 ± 0.28 | – | 5/10 |
| held-out family (fundus), seed 200 excluded | trivial: all tissue gray matter | 9 | 0.662 ± 0.004 | 0.497 ± 0.003 | 0.375 ± 0.054 | 0.569 ± 0.077 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/9 |
| held-out family (fundus), seed 200 excluded | old (#172/#187) | 9 | 0.750 ± 0.214 | 0.626 ± 0.322 | 0.437 ± 0.498 | 0.614 ± 0.316 | 0.636 ± 0.378 | 0.49 ± 0.15 | 1188 ± 294 | 9/9 |
| held-out family (fundus), seed 200 excluded | #202 default (intensity split, intensity-sign naming) | 9 | 0.902 ± 0.099 | 0.857 ± 0.150 | 0.795 ± 0.176 | 0.841 ± 0.125 | 0.811 ± 0.308 | 0.51 ± 0.20 | 744 ± 164 | 8/9 |
| held-out family (fundus), seed 200 excluded | #202 split, density naming | 9 | 0.936 ± 0.044 | 0.908 ± 0.066 | 0.854 ± 0.087 | 0.882 ± 0.076 | 0.917 ± 0.054 | 0.57 ± 0.06 | 744 ± 153 | 9/9 |
| held-out family (fundus), seed 200 excluded | density split, intensity-sign naming | 9 | 0.869 ± 0.154 | 0.807 ± 0.234 | 0.740 ± 0.293 | 0.804 ± 0.219 | 0.643 ± 0.482 | 0.36 ± 0.27 | 751 ± 115 | 6/9 |
| held-out family (fundus), seed 200 excluded | new (density split, density naming) | 9 | 0.938 ± 0.103 | 0.911 ± 0.156 | 0.863 ± 0.215 | 0.891 ± 0.172 | 0.857 ± 0.322 | 0.49 ± 0.19 | 705 ± 172 | 8/9 |

**coarse GM/WM** by stain kind

| set | stain | method | n | BA (3 classes) | GM-vs-WM BA in true tissue | MCC | F1 GM | F1 WM | WM fraction of tissue | WM boundary (um) | WM named |
|---|---|---|---|---|---|---|---|---|---|---|---|
| tuning (crown) | nuclear | trivial: all tissue gray matter | 2 | 0.664 ± 0.000 | 0.497 ± 0.000 | 0.588 ± 0.017 | 0.555 ± 0.013 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/2 |
| tuning (crown) | nuclear | old (#172/#187) | 2 | 0.827 ± 0.046 | 0.742 ± 0.069 | 0.775 ± 0.094 | 0.690 ± 0.079 | 0.822 ± 0.075 | 0.63 ± 0.06 | 729 ± 361 | 2/2 |
| tuning (crown) | nuclear | #202 default (intensity split, intensity-sign naming) | 2 | 0.968 ± 0.006 | 0.953 ± 0.009 | 0.949 ± 0.013 | 0.932 ± 0.009 | 0.955 ± 0.010 | 0.56 ± 0.02 | 178 ± 64 | 2/2 |
| tuning (crown) | nuclear | #202 split, density naming | 2 | 0.968 ± 0.006 | 0.953 ± 0.009 | 0.949 ± 0.013 | 0.932 ± 0.009 | 0.955 ± 0.010 | 0.56 ± 0.02 | 178 ± 64 | 2/2 |
| tuning (crown) | nuclear | density split, intensity-sign naming | 2 | 0.968 ± 0.007 | 0.953 ± 0.011 | 0.949 ± 0.015 | 0.932 ± 0.012 | 0.954 ± 0.013 | 0.56 ± 0.03 | 170 ± 62 | 2/2 |
| tuning (crown) | nuclear | new (density split, density naming) | 2 | 0.968 ± 0.007 | 0.953 ± 0.011 | 0.949 ± 0.015 | 0.932 ± 0.012 | 0.954 ± 0.013 | 0.56 ± 0.03 | 170 ± 62 | 2/2 |
| tuning (crown) | neuronal | trivial: all tissue gray matter | 2 | 0.628 ± 0.050 | 0.442 ± 0.075 | 0.518 ± 0.086 | 0.520 ± 0.206 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/2 |
| tuning (crown) | neuronal | old (#172/#187) | 2 | 0.490 ± 0.073 | 0.235 ± 0.108 | 0.261 ± 0.024 | 0.289 ± 0.270 | 0.109 ± 0.155 | 0.26 ± 0.13 | 1629 ± 1222 | 2/2 |
| tuning (crown) | neuronal | #202 default (intensity split, intensity-sign naming) | 2 | 0.628 ± 0.050 | 0.442 ± 0.075 | 0.518 ± 0.086 | 0.520 ± 0.206 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/2 |
| tuning (crown) | neuronal | #202 split, density naming | 2 | 0.873 ± 0.015 | 0.810 ± 0.022 | 0.821 ± 0.005 | 0.748 ± 0.066 | 0.877 ± 0.037 | 0.62 ± 0.04 | 736 ± 17 | 2/2 |
| tuning (crown) | neuronal | density split, intensity-sign naming | 2 | 0.628 ± 0.050 | 0.442 ± 0.075 | 0.518 ± 0.086 | 0.520 ± 0.206 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/2 |
| tuning (crown) | neuronal | new (density split, density naming) | 2 | 0.877 ± 0.131 | 0.815 ± 0.197 | 0.819 ± 0.187 | 0.756 ± 0.283 | 0.843 ± 0.162 | 0.43 ± 0.04 | 606 ± 634 | 2/2 |
| held-out crown | nuclear | trivial: all tissue gray matter | 10 | 0.665 ± 0.002 | 0.497 ± 0.002 | 0.602 ± 0.075 | 0.620 ± 0.133 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/10 |
| held-out crown | nuclear | old (#172/#187) | 10 | 0.763 ± 0.205 | 0.645 ± 0.308 | 0.658 ± 0.312 | 0.663 ± 0.276 | 0.636 ± 0.381 | 0.52 ± 0.16 | 874 ± 517 | 10/10 |
| held-out crown | nuclear | #202 default (intensity split, intensity-sign naming) | 10 | 0.835 ± 0.116 | 0.752 ± 0.173 | 0.781 ± 0.139 | 0.733 ± 0.160 | 0.658 ± 0.369 | 0.53 ± 0.29 | 842 ± 605 | 8/10 |
| held-out crown | nuclear | #202 split, density naming | 10 | 0.875 ± 0.074 | 0.812 ± 0.111 | 0.819 ± 0.103 | 0.746 ± 0.152 | 0.818 ± 0.135 | 0.67 ± 0.06 | 869 ± 562 | 10/10 |
| held-out crown | nuclear | density split, intensity-sign naming | 10 | 0.886 ± 0.153 | 0.829 ± 0.230 | 0.866 ± 0.165 | 0.880 ± 0.136 | 0.681 ± 0.470 | 0.39 ± 0.28 | 134 ± 118 | 7/10 |
| held-out crown | nuclear | new (density split, density naming) | 10 | 0.981 ± 0.009 | 0.972 ± 0.014 | 0.966 ± 0.020 | 0.959 ± 0.031 | 0.972 ± 0.012 | 0.52 ± 0.12 | 135 ± 105 | 10/10 |
| held-out crown | neuronal | trivial: all tissue gray matter | 10 | 0.664 ± 0.003 | 0.497 ± 0.004 | 0.625 ± 0.094 | 0.671 ± 0.115 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/10 |
| held-out crown | neuronal | old (#172/#187) | 10 | 0.746 ± 0.215 | 0.620 ± 0.322 | 0.649 ± 0.281 | 0.659 ± 0.252 | 0.588 ± 0.394 | 0.50 ± 0.11 | 892 ± 404 | 10/10 |
| held-out crown | neuronal | #202 default (intensity split, intensity-sign naming) | 10 | 0.814 ± 0.140 | 0.722 ± 0.210 | 0.786 ± 0.157 | 0.794 ± 0.145 | 0.528 ± 0.459 | 0.36 ± 0.31 | 623 ± 444 | 6/10 |
| held-out crown | neuronal | #202 split, density naming | 10 | 0.876 ± 0.105 | 0.814 ± 0.157 | 0.847 ± 0.105 | 0.811 ± 0.157 | 0.765 ± 0.300 | 0.57 ± 0.21 | 722 ± 519 | 9/10 |
| held-out crown | neuronal | density split, intensity-sign naming | 10 | 0.847 ± 0.158 | 0.771 ± 0.238 | 0.835 ± 0.174 | 0.853 ± 0.152 | 0.572 ± 0.493 | 0.29 ± 0.26 | 197 ± 120 | 6/10 |
| held-out crown | neuronal | new (density split, density naming) | 10 | 0.969 ± 0.014 | 0.954 ± 0.022 | 0.953 ± 0.023 | 0.950 ± 0.035 | 0.951 ± 0.026 | 0.45 ± 0.12 | 191 ± 96 | 10/10 |
| held-out family (fundus) | nuclear | trivial: all tissue gray matter | 5 | 0.662 ± 0.003 | 0.495 ± 0.004 | 0.380 ± 0.053 | 0.532 ± 0.094 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/5 |
| held-out family (fundus) | nuclear | old (#172/#187) | 5 | 0.664 ± 0.230 | 0.497 ± 0.346 | 0.263 ± 0.524 | 0.460 ± 0.357 | 0.533 ± 0.375 | 0.47 ± 0.13 | 1120 ± 174 | 5/5 |
| held-out family (fundus) | nuclear | #202 default (intensity split, intensity-sign naming) | 5 | 0.840 ± 0.164 | 0.763 ± 0.248 | 0.702 ± 0.272 | 0.759 ± 0.215 | 0.566 ± 0.518 | 0.36 ± 0.34 | 704 ± 119 | 3/5 |
| held-out family (fundus) | nuclear | #202 split, density naming | 5 | 0.962 ± 0.017 | 0.945 ± 0.024 | 0.905 ± 0.039 | 0.916 ± 0.042 | 0.948 ± 0.027 | 0.60 ± 0.06 | 706 ± 89 | 5/5 |
| held-out family (fundus) | nuclear | density split, intensity-sign naming | 5 | 0.783 ± 0.164 | 0.676 ± 0.250 | 0.587 ± 0.300 | 0.670 ± 0.238 | 0.380 ± 0.521 | 0.23 ± 0.31 | 646 ± 29 | 2/5 |
| held-out family (fundus) | nuclear | new (density split, density naming) | 5 | 0.908 ± 0.136 | 0.863 ± 0.205 | 0.799 ± 0.282 | 0.833 ± 0.222 | 0.768 ± 0.429 | 0.47 ± 0.26 | 587 ± 158 | 4/5 |
| held-out family (fundus) | neuronal | trivial: all tissue gray matter | 5 | 0.661 ± 0.006 | 0.497 ± 0.003 | 0.381 ± 0.062 | 0.590 ± 0.048 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/5 |
| held-out family (fundus) | neuronal | old (#172/#187) | 5 | 0.795 ± 0.193 | 0.695 ± 0.291 | 0.548 ± 0.439 | 0.690 ± 0.270 | 0.696 ± 0.372 | 0.50 ± 0.16 | 1265 ± 361 | 5/5 |
| held-out family (fundus) | neuronal | #202 default (intensity split, intensity-sign naming) | 5 | 0.915 ± 0.049 | 0.878 ± 0.075 | 0.815 ± 0.097 | 0.852 ± 0.085 | 0.893 ± 0.058 | 0.56 ± 0.05 | 768 ± 195 | 5/5 |
| held-out family (fundus) | neuronal | #202 split, density naming | 5 | 0.915 ± 0.049 | 0.878 ± 0.075 | 0.815 ± 0.097 | 0.852 ± 0.085 | 0.893 ± 0.058 | 0.56 ± 0.05 | 768 ± 195 | 5/5 |
| held-out family (fundus) | neuronal | density split, intensity-sign naming | 5 | 0.913 ± 0.140 | 0.874 ± 0.213 | 0.831 ± 0.256 | 0.875 ± 0.187 | 0.776 ± 0.434 | 0.43 ± 0.24 | 804 ± 104 | 4/5 |
| held-out family (fundus) | neuronal | new (density split, density naming) | 5 | 0.973 ± 0.012 | 0.965 ± 0.021 | 0.937 ± 0.040 | 0.951 ± 0.034 | 0.966 ± 0.022 | 0.54 ± 0.03 | 798 ± 91 | 5/5 |
| no-WM homogeneous, tuning (crown) | nuclear | trivial: all tissue gray matter | 2 | 0.999 ± 0.000 | 0.998 ± 0.000 | 0.998 ± 0.000 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM homogeneous, tuning (crown) | nuclear | old (#172/#187) | 2 | 0.829 ± 0.100 | 0.659 ± 0.198 | 0.716 ± 0.139 | 0.786 ± 0.145 | – | 0.31 ± 0.20 | – | 2/2 |
| no-WM homogeneous, tuning (crown) | nuclear | #202 default (intensity split, intensity-sign naming) | 2 | 0.999 ± 0.000 | 0.998 ± 0.000 | 0.998 ± 0.000 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM homogeneous, tuning (crown) | nuclear | #202 split, density naming | 2 | 0.999 ± 0.000 | 0.998 ± 0.000 | 0.998 ± 0.000 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM homogeneous, tuning (crown) | nuclear | density split, intensity-sign naming | 2 | 0.916 ± 0.117 | 0.832 ± 0.234 | 0.849 ± 0.210 | 0.900 ± 0.141 | – | 0.17 ± 0.23 | – | 1/2 |
| no-WM homogeneous, tuning (crown) | nuclear | new (density split, density naming) | 2 | 0.999 ± 0.000 | 0.998 ± 0.000 | 0.998 ± 0.000 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM homogeneous, tuning (crown) | neuronal | trivial: all tissue gray matter | 2 | 0.999 ± 0.001 | 0.998 ± 0.003 | 0.995 ± 0.005 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM homogeneous, tuning (crown) | neuronal | old (#172/#187) | 2 | 0.769 ± 0.038 | 0.539 ± 0.075 | 0.614 ± 0.002 | 0.699 ± 0.063 | – | 0.44 ± 0.07 | – | 2/2 |
| no-WM homogeneous, tuning (crown) | neuronal | #202 default (intensity split, intensity-sign naming) | 2 | 0.854 ± 0.203 | 0.709 ± 0.405 | 0.794 ± 0.280 | 0.796 ± 0.286 | – | 0.29 ± 0.41 | – | 1/2 |
| no-WM homogeneous, tuning (crown) | neuronal | #202 split, density naming | 2 | 0.999 ± 0.001 | 0.998 ± 0.003 | 0.995 ± 0.005 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM homogeneous, tuning (crown) | neuronal | density split, intensity-sign naming | 2 | 0.917 ± 0.116 | 0.835 ± 0.234 | 0.832 ± 0.236 | 0.901 ± 0.140 | – | 0.16 ± 0.23 | – | 1/2 |
| no-WM homogeneous, tuning (crown) | neuronal | new (density split, density naming) | 2 | 0.999 ± 0.001 | 0.998 ± 0.003 | 0.995 ± 0.005 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM homogeneous, held-out crown | nuclear | trivial: all tissue gray matter | 10 | 0.998 ± 0.001 | 0.997 ± 0.002 | 0.995 ± 0.002 | 0.998 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM homogeneous, held-out crown | nuclear | old (#172/#187) | 10 | 0.793 ± 0.054 | 0.585 ± 0.108 | 0.647 ± 0.071 | 0.734 ± 0.075 | – | 0.39 ± 0.11 | – | 10/10 |
| no-WM homogeneous, held-out crown | nuclear | #202 default (intensity split, intensity-sign naming) | 10 | 0.931 ± 0.144 | 0.862 ± 0.287 | 0.904 ± 0.191 | 0.895 ± 0.223 | – | 0.14 ± 0.29 | – | 2/10 |
| no-WM homogeneous, held-out crown | nuclear | #202 split, density naming | 10 | 0.998 ± 0.001 | 0.997 ± 0.002 | 0.995 ± 0.002 | 0.998 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM homogeneous, held-out crown | nuclear | density split, intensity-sign naming | 10 | 0.936 ± 0.116 | 0.873 ± 0.233 | 0.898 ± 0.177 | 0.914 ± 0.163 | – | 0.12 ± 0.23 | – | 3/10 |
| no-WM homogeneous, held-out crown | nuclear | new (density split, density naming) | 10 | 0.998 ± 0.001 | 0.997 ± 0.002 | 0.995 ± 0.002 | 0.998 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM homogeneous, held-out crown | neuronal | trivial: all tissue gray matter | 10 | 0.999 ± 0.001 | 0.998 ± 0.002 | 0.997 ± 0.002 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM homogeneous, held-out crown | neuronal | old (#172/#187) | 10 | 0.803 ± 0.051 | 0.606 ± 0.102 | 0.659 ± 0.070 | 0.751 ± 0.075 | – | 0.37 ± 0.10 | – | 10/10 |
| no-WM homogeneous, held-out crown | neuronal | #202 default (intensity split, intensity-sign naming) | 10 | 0.841 ± 0.169 | 0.683 ± 0.338 | 0.790 ± 0.219 | 0.766 ± 0.256 | – | 0.31 ± 0.34 | – | 5/10 |
| no-WM homogeneous, held-out crown | neuronal | #202 split, density naming | 10 | 0.897 ± 0.166 | 0.794 ± 0.332 | 0.872 ± 0.202 | 0.842 ± 0.258 | – | 0.20 ± 0.33 | – | 3/10 |
| no-WM homogeneous, held-out crown | neuronal | density split, intensity-sign naming | 10 | 0.846 ± 0.070 | 0.692 ± 0.141 | 0.725 ± 0.103 | 0.811 ± 0.094 | – | 0.31 ± 0.14 | – | 9/10 |
| no-WM homogeneous, held-out crown | neuronal | new (density split, density naming) | 10 | 0.999 ± 0.001 | 0.998 ± 0.002 | 0.997 ± 0.002 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM homogeneous, held-out family (fundus) | nuclear | trivial: all tissue gray matter | 5 | 0.999 ± 0.000 | 0.997 ± 0.001 | 0.987 ± 0.004 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM homogeneous, held-out family (fundus) | nuclear | old (#172/#187) | 5 | 0.771 ± 0.043 | 0.543 ± 0.085 | 0.413 ± 0.054 | 0.700 ± 0.071 | – | 0.42 ± 0.08 | – | 5/5 |
| no-WM homogeneous, held-out family (fundus) | nuclear | #202 default (intensity split, intensity-sign naming) | 5 | 0.943 ± 0.124 | 0.887 ± 0.247 | 0.870 ± 0.262 | 0.922 ± 0.171 | – | 0.11 ± 0.25 | – | 1/5 |
| no-WM homogeneous, held-out family (fundus) | nuclear | #202 split, density naming | 5 | 0.999 ± 0.000 | 0.997 ± 0.001 | 0.987 ± 0.004 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM homogeneous, held-out family (fundus) | nuclear | density split, intensity-sign naming | 5 | 0.893 ± 0.098 | 0.786 ± 0.196 | 0.660 ± 0.308 | 0.869 ± 0.120 | – | 0.21 ± 0.20 | – | 3/5 |
| no-WM homogeneous, held-out family (fundus) | nuclear | new (density split, density naming) | 5 | 0.999 ± 0.000 | 0.997 ± 0.001 | 0.987 ± 0.004 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM homogeneous, held-out family (fundus) | neuronal | trivial: all tissue gray matter | 5 | 0.998 ± 0.001 | 0.998 ± 0.002 | 0.992 ± 0.004 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM homogeneous, held-out family (fundus) | neuronal | old (#172/#187) | 5 | 0.767 ± 0.082 | 0.534 ± 0.163 | 0.421 ± 0.125 | 0.684 ± 0.138 | – | 0.43 ± 0.17 | – | 5/5 |
| no-WM homogeneous, held-out family (fundus) | neuronal | #202 default (intensity split, intensity-sign naming) | 5 | 0.998 ± 0.001 | 0.998 ± 0.002 | 0.992 ± 0.004 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM homogeneous, held-out family (fundus) | neuronal | #202 split, density naming | 5 | 0.998 ± 0.001 | 0.998 ± 0.002 | 0.992 ± 0.004 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM homogeneous, held-out family (fundus) | neuronal | density split, intensity-sign naming | 5 | 0.902 ± 0.098 | 0.805 ± 0.196 | 0.687 ± 0.302 | 0.881 ± 0.125 | – | 0.19 ± 0.20 | – | 3/5 |
| no-WM homogeneous, held-out family (fundus) | neuronal | new (density split, density naming) | 5 | 0.998 ± 0.001 | 0.998 ± 0.002 | 0.992 ± 0.004 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM laminar, tuning (crown) | nuclear | trivial: all tissue gray matter | 2 | 0.999 ± 0.000 | 0.998 ± 0.001 | 0.997 ± 0.001 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM laminar, tuning (crown) | nuclear | old (#172/#187) | 2 | 0.785 ± 0.010 | 0.572 ± 0.022 | 0.660 ± 0.015 | 0.728 ± 0.018 | – | 0.40 ± 0.02 | – | 2/2 |
| no-WM laminar, tuning (crown) | nuclear | #202 default (intensity split, intensity-sign naming) | 2 | 0.855 ± 0.203 | 0.711 ± 0.405 | 0.809 ± 0.265 | 0.797 ± 0.285 | – | 0.29 ± 0.41 | – | 1/2 |
| no-WM laminar, tuning (crown) | nuclear | #202 split, density naming | 2 | 0.646 ± 0.093 | 0.292 ± 0.187 | 0.569 ± 0.074 | 0.436 ± 0.226 | – | 0.71 ± 0.19 | – | 2/2 |
| no-WM laminar, tuning (crown) | nuclear | density split, intensity-sign naming | 2 | 0.899 ± 0.141 | 0.797 ± 0.283 | 0.847 ± 0.211 | 0.873 ± 0.177 | – | 0.20 ± 0.28 | – | 1/2 |
| no-WM laminar, tuning (crown) | nuclear | new (density split, density naming) | 2 | 0.999 ± 0.000 | 0.998 ± 0.001 | 0.997 ± 0.001 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM laminar, tuning (crown) | neuronal | trivial: all tissue gray matter | 2 | 0.999 ± 0.001 | 0.999 ± 0.001 | 0.999 ± 0.001 | 1.000 ± 0.000 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM laminar, tuning (crown) | neuronal | old (#172/#187) | 2 | 0.776 ± 0.032 | 0.553 ± 0.062 | 0.619 ± 0.002 | 0.711 ± 0.052 | – | 0.42 ± 0.06 | – | 2/2 |
| no-WM laminar, tuning (crown) | neuronal | #202 default (intensity split, intensity-sign naming) | 2 | 0.797 ± 0.286 | 0.595 ± 0.572 | 0.764 ± 0.333 | 0.660 ± 0.481 | – | 0.40 ± 0.57 | – | 1/2 |
| no-WM laminar, tuning (crown) | neuronal | #202 split, density naming | 2 | 0.797 ± 0.286 | 0.595 ± 0.572 | 0.764 ± 0.333 | 0.660 ± 0.481 | – | 0.40 ± 0.57 | – | 1/2 |
| no-WM laminar, tuning (crown) | neuronal | density split, intensity-sign naming | 2 | 0.794 ± 0.003 | 0.587 ± 0.005 | 0.645 ± 0.028 | 0.740 ± 0.004 | – | 0.41 ± 0.00 | – | 2/2 |
| no-WM laminar, tuning (crown) | neuronal | new (density split, density naming) | 2 | 0.999 ± 0.001 | 0.999 ± 0.001 | 0.999 ± 0.001 | 1.000 ± 0.000 | – | 0.00 ± 0.00 | – | 0/2 |
| no-WM laminar, held-out crown | nuclear | trivial: all tissue gray matter | 10 | 0.999 ± 0.000 | 0.999 ± 0.001 | 0.998 ± 0.001 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM laminar, held-out crown | nuclear | old (#172/#187) | 10 | 0.741 ± 0.089 | 0.483 ± 0.177 | 0.606 ± 0.081 | 0.636 ± 0.152 | – | 0.49 ± 0.18 | – | 10/10 |
| no-WM laminar, held-out crown | nuclear | #202 default (intensity split, intensity-sign naming) | 10 | 0.853 ± 0.157 | 0.707 ± 0.315 | 0.790 ± 0.220 | 0.790 ± 0.232 | – | 0.29 ± 0.32 | – | 5/10 |
| no-WM laminar, held-out crown | nuclear | #202 split, density naming | 10 | 0.890 ± 0.143 | 0.780 ± 0.285 | 0.836 ± 0.209 | 0.847 ± 0.200 | – | 0.22 ± 0.29 | – | 4/10 |
| no-WM laminar, held-out crown | nuclear | density split, intensity-sign naming | 10 | 0.878 ± 0.107 | 0.756 ± 0.214 | 0.797 ± 0.175 | 0.846 ± 0.137 | – | 0.24 ± 0.21 | – | 6/10 |
| no-WM laminar, held-out crown | nuclear | new (density split, density naming) | 10 | 0.938 ± 0.101 | 0.875 ± 0.202 | 0.896 ± 0.165 | 0.921 ± 0.130 | – | 0.12 ± 0.20 | – | 3/10 |
| no-WM laminar, held-out crown | neuronal | trivial: all tissue gray matter | 10 | 0.998 ± 0.001 | 0.999 ± 0.002 | 0.997 ± 0.002 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/10 |
| no-WM laminar, held-out crown | neuronal | old (#172/#187) | 10 | 0.719 ± 0.060 | 0.439 ± 0.119 | 0.583 ± 0.057 | 0.602 ± 0.114 | – | 0.54 ± 0.12 | – | 10/10 |
| no-WM laminar, held-out crown | neuronal | #202 default (intensity split, intensity-sign naming) | 10 | 0.836 ± 0.174 | 0.674 ± 0.348 | 0.778 ± 0.234 | 0.755 ± 0.266 | – | 0.32 ± 0.35 | – | 5/10 |
| no-WM laminar, held-out crown | neuronal | #202 split, density naming | 10 | 0.790 ± 0.185 | 0.581 ± 0.370 | 0.720 ± 0.241 | 0.672 ± 0.302 | – | 0.42 ± 0.37 | – | 6/10 |
| no-WM laminar, held-out crown | neuronal | density split, intensity-sign naming | 10 | 0.860 ± 0.078 | 0.721 ± 0.156 | 0.751 ± 0.139 | 0.830 ± 0.098 | – | 0.28 ± 0.16 | – | 8/10 |
| no-WM laminar, held-out crown | neuronal | new (density split, density naming) | 10 | 0.947 ± 0.083 | 0.896 ± 0.166 | 0.902 ± 0.156 | 0.937 ± 0.101 | – | 0.10 ± 0.17 | – | 3/10 |
| no-WM laminar, held-out family (fundus) | nuclear | trivial: all tissue gray matter | 5 | 0.999 ± 0.000 | 0.998 ± 0.001 | 0.989 ± 0.004 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM laminar, held-out family (fundus) | nuclear | old (#172/#187) | 5 | 0.733 ± 0.048 | 0.466 ± 0.097 | 0.392 ± 0.058 | 0.631 ± 0.088 | – | 0.50 ± 0.10 | – | 5/5 |
| no-WM laminar, held-out family (fundus) | nuclear | #202 default (intensity split, intensity-sign naming) | 5 | 0.918 ± 0.180 | 0.837 ± 0.360 | 0.855 ± 0.304 | 0.864 ± 0.302 | – | 0.16 ± 0.36 | – | 1/5 |
| no-WM laminar, held-out family (fundus) | nuclear | #202 split, density naming | 5 | 0.999 ± 0.000 | 0.998 ± 0.001 | 0.989 ± 0.004 | 0.999 ± 0.000 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM laminar, held-out family (fundus) | nuclear | density split, intensity-sign naming | 5 | 0.867 ± 0.122 | 0.734 ± 0.244 | 0.662 ± 0.299 | 0.829 ± 0.158 | – | 0.26 ± 0.24 | – | 3/5 |
| no-WM laminar, held-out family (fundus) | nuclear | new (density split, density naming) | 5 | 0.940 ± 0.131 | 0.881 ± 0.261 | 0.855 ± 0.304 | 0.916 ± 0.185 | – | 0.12 ± 0.26 | – | 1/5 |
| no-WM laminar, held-out family (fundus) | neuronal | trivial: all tissue gray matter | 5 | 0.997 ± 0.002 | 0.999 ± 0.002 | 0.994 ± 0.004 | 0.999 ± 0.001 | – | 0.00 ± 0.00 | – | 0/5 |
| no-WM laminar, held-out family (fundus) | neuronal | old (#172/#187) | 5 | 0.747 ± 0.067 | 0.496 ± 0.134 | 0.403 ± 0.119 | 0.655 ± 0.111 | – | 0.47 ± 0.14 | – | 5/5 |
| no-WM laminar, held-out family (fundus) | neuronal | #202 default (intensity split, intensity-sign naming) | 5 | 0.796 ± 0.113 | 0.598 ± 0.223 | 0.500 ± 0.275 | 0.732 ± 0.150 | – | 0.40 ± 0.22 | – | 4/5 |
| no-WM laminar, held-out family (fundus) | neuronal | #202 split, density naming | 5 | 0.796 ± 0.113 | 0.598 ± 0.223 | 0.500 ± 0.275 | 0.732 ± 0.150 | – | 0.40 ± 0.22 | – | 4/5 |
| no-WM laminar, held-out family (fundus) | neuronal | density split, intensity-sign naming | 5 | 0.771 ± 0.067 | 0.548 ± 0.132 | 0.434 ± 0.129 | 0.701 ± 0.106 | – | 0.45 ± 0.13 | – | 5/5 |
| no-WM laminar, held-out family (fundus) | neuronal | new (density split, density naming) | 5 | 0.795 ± 0.117 | 0.595 ± 0.231 | 0.500 ± 0.275 | 0.727 ± 0.160 | – | 0.40 ± 0.23 | – | 4/5 |
| held-out family (fundus), seed 200 excluded | neuronal | trivial: all tissue gray matter | 5 | 0.661 ± 0.006 | 0.497 ± 0.003 | 0.381 ± 0.062 | 0.590 ± 0.048 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/5 |
| held-out family (fundus), seed 200 excluded | neuronal | old (#172/#187) | 5 | 0.795 ± 0.193 | 0.695 ± 0.291 | 0.548 ± 0.439 | 0.690 ± 0.270 | 0.696 ± 0.372 | 0.50 ± 0.16 | 1265 ± 361 | 5/5 |
| held-out family (fundus), seed 200 excluded | neuronal | #202 default (intensity split, intensity-sign naming) | 5 | 0.915 ± 0.049 | 0.878 ± 0.075 | 0.815 ± 0.097 | 0.852 ± 0.085 | 0.893 ± 0.058 | 0.56 ± 0.05 | 768 ± 195 | 5/5 |
| held-out family (fundus), seed 200 excluded | neuronal | #202 split, density naming | 5 | 0.915 ± 0.049 | 0.878 ± 0.075 | 0.815 ± 0.097 | 0.852 ± 0.085 | 0.893 ± 0.058 | 0.56 ± 0.05 | 768 ± 195 | 5/5 |
| held-out family (fundus), seed 200 excluded | neuronal | density split, intensity-sign naming | 5 | 0.913 ± 0.140 | 0.874 ± 0.213 | 0.831 ± 0.256 | 0.875 ± 0.187 | 0.776 ± 0.434 | 0.43 ± 0.24 | 804 ± 104 | 4/5 |
| held-out family (fundus), seed 200 excluded | neuronal | new (density split, density naming) | 5 | 0.973 ± 0.012 | 0.965 ± 0.021 | 0.937 ± 0.040 | 0.951 ± 0.034 | 0.966 ± 0.022 | 0.54 ± 0.03 | 798 ± 91 | 5/5 |
| held-out family (fundus), seed 200 excluded | nuclear | trivial: all tissue gray matter | 4 | 0.663 ± 0.002 | 0.497 ± 0.003 | 0.367 ± 0.051 | 0.543 ± 0.105 | 0.000 ± 0.000 | 0.00 ± 0.00 | – | 0/4 |
| held-out family (fundus), seed 200 excluded | nuclear | old (#172/#187) | 4 | 0.694 ± 0.255 | 0.541 ± 0.382 | 0.299 ± 0.598 | 0.519 ± 0.384 | 0.561 ± 0.427 | 0.47 ± 0.15 | 1092 ± 187 | 4/4 |
| held-out family (fundus), seed 200 excluded | nuclear | #202 default (intensity split, intensity-sign naming) | 4 | 0.886 ± 0.149 | 0.831 ± 0.225 | 0.770 ± 0.262 | 0.827 ± 0.178 | 0.708 ± 0.473 | 0.45 ± 0.31 | 704 ± 119 | 3/4 |
| held-out family (fundus), seed 200 excluded | nuclear | #202 split, density naming | 4 | 0.962 ± 0.020 | 0.945 ± 0.028 | 0.904 ± 0.045 | 0.918 ± 0.049 | 0.947 ± 0.031 | 0.59 ± 0.07 | 715 ± 100 | 4/4 |
| held-out family (fundus), seed 200 excluded | nuclear | density split, intensity-sign naming | 4 | 0.814 ± 0.172 | 0.723 ± 0.262 | 0.626 ± 0.332 | 0.714 ± 0.249 | 0.475 ± 0.549 | 0.28 ± 0.33 | 646 ± 29 | 2/4 |
| held-out family (fundus), seed 200 excluded | nuclear | new (density split, density naming) | 4 | 0.894 ± 0.153 | 0.844 ± 0.231 | 0.771 ± 0.318 | 0.815 ± 0.252 | 0.721 ± 0.481 | 0.43 ± 0.29 | 549 ± 169 | 3/4 |

**fine GM/WM (upsampled)**

| set | method | n | BA (3 classes) | GM-vs-WM BA in true tissue | MCC | F1 GM | F1 WM | WM fraction of tissue | WM boundary (um) | WM named |
|---|---|---|---|---|---|---|---|---|---|---|
| tuning (crown) | new (density split, density naming) | 4 | 0.927 ± 0.084 | – | 0.888 ± 0.123 | 0.851 ± 0.179 | 0.898 ± 0.114 | – | – | – |
| held-out crown | new (density split, density naming) | 20 | 0.975 ± 0.013 | – | 0.958 ± 0.021 | 0.953 ± 0.031 | 0.961 ± 0.022 | – | – | – |
| held-out family (fundus) | new (density split, density naming) | 10 | 0.936 ± 0.098 | – | 0.868 ± 0.203 | 0.893 ± 0.162 | 0.867 ± 0.305 | – | – | – |
| held-out family (fundus), seed 200 excluded | new (density split, density naming) | 9 | 0.934 ± 0.103 | – | 0.864 ± 0.214 | 0.891 ± 0.172 | 0.858 ± 0.322 | – | – | – |

**fine GM/WM (upsampled)** by stain kind

| set | stain | method | n | BA (3 classes) | GM-vs-WM BA in true tissue | MCC | F1 GM | F1 WM | WM fraction of tissue | WM boundary (um) | WM named |
|---|---|---|---|---|---|---|---|---|---|---|---|
| tuning (crown) | nuclear | new (density split, density naming) | 2 | 0.969 ± 0.008 | – | 0.948 ± 0.015 | 0.932 ± 0.013 | 0.954 ± 0.013 | – | – | – |
| tuning (crown) | neuronal | new (density split, density naming) | 2 | 0.886 ± 0.119 | – | 0.828 ± 0.176 | 0.770 ± 0.265 | 0.842 ± 0.162 | – | – | – |
| held-out crown | nuclear | new (density split, density naming) | 10 | 0.981 ± 0.009 | – | 0.964 ± 0.020 | 0.957 ± 0.031 | 0.971 ± 0.012 | – | – | – |
| held-out crown | neuronal | new (density split, density naming) | 10 | 0.968 ± 0.013 | – | 0.953 ± 0.022 | 0.950 ± 0.033 | 0.950 ± 0.025 | – | – | – |
| held-out family (fundus) | nuclear | new (density split, density naming) | 5 | 0.904 ± 0.137 | – | 0.799 ± 0.281 | 0.834 ± 0.222 | 0.767 ± 0.429 | – | – | – |
| held-out family (fundus) | neuronal | new (density split, density naming) | 5 | 0.969 ± 0.012 | – | 0.937 ± 0.038 | 0.952 ± 0.032 | 0.967 ± 0.022 | – | – | – |
| held-out family (fundus), seed 200 excluded | neuronal | new (density split, density naming) | 5 | 0.969 ± 0.012 | – | 0.937 ± 0.038 | 0.952 ± 0.032 | 0.967 ± 0.022 | – | – | – |
| held-out family (fundus), seed 200 excluded | nuclear | new (density split, density naming) | 4 | 0.890 ± 0.154 | – | 0.771 ± 0.316 | 0.815 ± 0.252 | 0.721 ± 0.481 | – | – | – |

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
| held-out family (fundus) | new (density change points) | 10 | 0.381 ± 0.262 | 0.326 ± 0.282 | 0.235 ± 0.345 | 151 ± 129 | 1.40 ± 1.35 |
| held-out family (fundus) | equal thickness, same K as new | 10 | 0.383 ± 0.240 | 0.322 ± 0.256 | 0.221 ± 0.290 | 182 ± 95 | 1.40 ± 1.35 |
| held-out family (fundus) | intensity change points | 10 | 0.355 ± 0.181 | 0.281 ± 0.176 | 0.201 ± 0.167 | 443 ± 340 | 1.60 ± 1.43 |
| held-out family (fundus) | density change points, true surfaces | 10 | 0.774 ± 0.312 | 0.746 ± 0.346 | 0.737 ± 0.400 | 35 ± 32 | 0.50 ± 0.85 |
| held-out family (fundus) | equal thickness, true K (oracle) | 10 | 0.630 ± 0.179 | 0.560 ± 0.192 | 0.500 ± 0.213 | 128 ± 42 | 0.00 ± 0.00 |
| held-out family (fundus) | trivial: majority band | 10 | 0.210 ± 0.037 | 0.118 ± 0.034 | 0.000 ± 0.000 | – | 3.90 ± 0.88 |
| held-out family (fundus), seed 200 excluded | new (density change points) | 9 | 0.368 ± 0.274 | 0.312 ± 0.295 | 0.214 ± 0.359 | 161 ± 134 | 1.56 ± 1.33 |
| held-out family (fundus), seed 200 excluded | equal thickness, same K as new | 9 | 0.340 ± 0.210 | 0.276 ± 0.224 | 0.170 ± 0.257 | 193 ± 95 | 1.56 ± 1.33 |
| held-out family (fundus), seed 200 excluded | intensity change points | 9 | 0.358 ± 0.192 | 0.288 ± 0.186 | 0.197 ± 0.177 | 410 ± 348 | 1.56 ± 1.51 |
| held-out family (fundus), seed 200 excluded | density change points, true surfaces | 9 | 0.750 ± 0.322 | 0.719 ± 0.356 | 0.709 ± 0.414 | 38 ± 32 | 0.56 ± 0.88 |
| held-out family (fundus), seed 200 excluded | equal thickness, true K (oracle) | 9 | 0.604 ± 0.170 | 0.531 ± 0.179 | 0.468 ± 0.198 | 132 ± 42 | 0.00 ± 0.00 |
| held-out family (fundus), seed 200 excluded | trivial: majority band | 9 | 0.206 ± 0.036 | 0.116 ± 0.036 | 0.000 ± 0.000 | – | 4.00 ± 0.87 |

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
| held-out family (fundus) | nuclear | new (density change points) | 5 | 0.418 ± 0.323 | 0.396 ± 0.322 | 0.342 ± 0.329 | 135 ± 159 | 1.00 ± 1.73 |
| held-out family (fundus) | nuclear | equal thickness, same K as new | 5 | 0.481 ± 0.292 | 0.448 ± 0.279 | 0.386 ± 0.255 | 159 ± 122 | 1.00 ± 1.73 |
| held-out family (fundus) | nuclear | intensity change points | 5 | 0.326 ± 0.241 | 0.272 ± 0.235 | 0.226 ± 0.221 | 462 ± 288 | 1.80 ± 1.79 |
| held-out family (fundus) | nuclear | density change points, true surfaces | 5 | 0.812 ± 0.347 | 0.807 ± 0.363 | 0.779 ± 0.424 | 18 ± 8 | 0.20 ± 0.45 |
| held-out family (fundus) | nuclear | equal thickness, true K (oracle) | 5 | 0.726 ± 0.160 | 0.677 ± 0.183 | 0.629 ± 0.199 | 106 ± 33 | 0.00 ± 0.00 |
| held-out family (fundus) | nuclear | trivial: majority band | 5 | 0.223 ± 0.038 | 0.125 ± 0.044 | 0.000 ± 0.000 | – | 3.60 ± 0.89 |
| held-out family (fundus) | neuronal | new (density change points) | 5 | 0.345 ± 0.216 | 0.257 ± 0.252 | 0.127 ± 0.361 | 164 ± 117 | 1.80 ± 0.84 |
| held-out family (fundus) | neuronal | equal thickness, same K as new | 5 | 0.284 ± 0.141 | 0.196 ± 0.174 | 0.056 ± 0.238 | 200 ± 78 | 1.80 ± 0.84 |
| held-out family (fundus) | neuronal | intensity change points | 5 | 0.384 ± 0.118 | 0.290 ± 0.119 | 0.177 ± 0.113 | 427 ± 410 | 1.40 ± 1.14 |
| held-out family (fundus) | neuronal | density change points, true surfaces | 5 | 0.735 ± 0.309 | 0.685 ± 0.358 | 0.695 ± 0.420 | 52 ± 39 | 0.80 ± 1.10 |
| held-out family (fundus) | neuronal | equal thickness, true K (oracle) | 5 | 0.534 ± 0.153 | 0.443 ± 0.124 | 0.371 ± 0.142 | 150 ± 41 | 0.00 ± 0.00 |
| held-out family (fundus) | neuronal | trivial: majority band | 5 | 0.197 ± 0.034 | 0.110 ± 0.022 | 0.000 ± 0.000 | – | 4.20 ± 0.84 |
| held-out family (fundus), seed 200 excluded | neuronal | new (density change points) | 5 | 0.345 ± 0.216 | 0.257 ± 0.252 | 0.127 ± 0.361 | 164 ± 117 | 1.80 ± 0.84 |
| held-out family (fundus), seed 200 excluded | neuronal | equal thickness, same K as new | 5 | 0.284 ± 0.141 | 0.196 ± 0.174 | 0.056 ± 0.238 | 200 ± 78 | 1.80 ± 0.84 |
| held-out family (fundus), seed 200 excluded | neuronal | intensity change points | 5 | 0.384 ± 0.118 | 0.290 ± 0.119 | 0.177 ± 0.113 | 427 ± 410 | 1.40 ± 1.14 |
| held-out family (fundus), seed 200 excluded | neuronal | density change points, true surfaces | 5 | 0.735 ± 0.309 | 0.685 ± 0.358 | 0.695 ± 0.420 | 52 ± 39 | 0.80 ± 1.10 |
| held-out family (fundus), seed 200 excluded | neuronal | equal thickness, true K (oracle) | 5 | 0.534 ± 0.153 | 0.443 ± 0.124 | 0.371 ± 0.142 | 150 ± 41 | 0.00 ± 0.00 |
| held-out family (fundus), seed 200 excluded | neuronal | trivial: majority band | 5 | 0.197 ± 0.034 | 0.110 ± 0.022 | 0.000 ± 0.000 | – | 4.20 ± 0.84 |
| held-out family (fundus), seed 200 excluded | nuclear | new (density change points) | 4 | 0.398 ± 0.369 | 0.379 ± 0.370 | 0.323 ± 0.377 | 156 ± 188 | 1.25 ± 1.89 |
| held-out family (fundus), seed 200 excluded | nuclear | equal thickness, same K as new | 4 | 0.409 ± 0.282 | 0.376 ± 0.263 | 0.313 ± 0.227 | 182 ± 139 | 1.25 ± 1.89 |
| held-out family (fundus), seed 200 excluded | nuclear | intensity change points | 4 | 0.326 ± 0.278 | 0.285 ± 0.270 | 0.223 ± 0.255 | 380 ± 291 | 1.75 ± 2.06 |
| held-out family (fundus), seed 200 excluded | nuclear | density change points, true surfaces | 4 | 0.768 ± 0.384 | 0.762 ± 0.403 | 0.727 ± 0.472 | 21 ± 5 | 0.25 ± 0.50 |
| held-out family (fundus), seed 200 excluded | nuclear | equal thickness, true K (oracle) | 4 | 0.692 ± 0.163 | 0.641 ± 0.190 | 0.589 ± 0.205 | 109 ± 36 | 0.00 ± 0.00 |
| held-out family (fundus), seed 200 excluded | nuclear | trivial: majority band | 4 | 0.217 ± 0.041 | 0.124 ± 0.051 | 0.000 ± 0.000 | – | 3.75 ± 0.96 |

### White matter vs same-sample myelin / axon stains (program truth: consistency)
| sample | reference | WM prevalence | call | BA | macro-F1 | MCC | MCC 95% CI (planes) | MCC 95% CI (1 mm blocks) | F1 WM |
|---|---|---|---|---|---|---|---|---|---|
| 112O6R8 | MBP | 0.864 | new (density split, density naming) | 0.500 | 0.120 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | MBP | 0.864 | #202 default (intensity split, intensity-sign naming) | 0.534 | 0.480 | 0.049 | [0.009, 0.092] | [0.003, 0.092] | 0.726 |
| 112O6R8 | MBP | 0.864 | #202 split, density naming | 0.500 | 0.120 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | MBP | 0.864 | density split, intensity-sign naming | 0.500 | 0.120 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | MBP | 0.864 | old (#172/#187) | 0.596 | 0.376 | 0.146 | [0.135, 0.156] | [0.113, 0.177] | 0.469 |
| 112O6R8 | MBP | 0.864 | trivial: all gray matter | 0.500 | 0.120 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | MBP | 0.864 | trivial: all white matter | 0.500 | 0.463 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.927 |
| 112O6R8 | SMI312 | 0.655 | new (density split, density naming) | 0.500 | 0.256 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | SMI312 | 0.655 | #202 default (intensity split, intensity-sign naming) | 0.458 | 0.458 | -0.082 | [-0.128, -0.034] | [-0.122, -0.044] | 0.602 |
| 112O6R8 | SMI312 | 0.655 | #202 split, density naming | 0.500 | 0.256 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | SMI312 | 0.655 | density split, intensity-sign naming | 0.500 | 0.256 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | SMI312 | 0.655 | old (#172/#187) | 0.297 | 0.247 | -0.428 | [-0.455, -0.404] | [-0.469, -0.383] | 0.203 |
| 112O6R8 | SMI312 | 0.655 | trivial: all gray matter | 0.500 | 0.256 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| 112O6R8 | SMI312 | 0.655 | trivial: all white matter | 0.500 | 0.396 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.792 |

112O6R8: MBP vs SMI312 agreement BA 0.760, MCC 0.375 (107322 voxels).

| ADO6R8 | MBP | 0.754 | new (density split, density naming) | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | #202 default (intensity split, intensity-sign naming) | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | #202 split, density naming | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | density split, intensity-sign naming | 0.351 | 0.314 | -0.266 | [-0.278, -0.252] | [-0.292, -0.242] | 0.401 |
| ADO6R8 | MBP | 0.754 | old (#172/#187) | 0.446 | 0.276 | -0.130 | [-0.173, -0.085] | [-0.157, -0.103] | 0.206 |
| ADO6R8 | MBP | 0.754 | trivial: all gray matter | 0.500 | 0.197 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | MBP | 0.754 | trivial: all white matter | 0.500 | 0.430 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.860 |
| ADO6R8 | SMI | 0.677 | new (density split, density naming) | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | #202 default (intensity split, intensity-sign naming) | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | #202 split, density naming | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | density split, intensity-sign naming | 0.477 | 0.433 | -0.045 | [-0.069, -0.013] | [-0.072, -0.019] | 0.462 |
| ADO6R8 | SMI | 0.677 | old (#172/#187) | 0.364 | 0.234 | -0.356 | [-0.388, -0.319] | [-0.379, -0.331] | 0.102 |
| ADO6R8 | SMI | 0.677 | trivial: all gray matter | 0.500 | 0.244 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.000 |
| ADO6R8 | SMI | 0.677 | trivial: all white matter | 0.500 | 0.404 | 0.000 | [0.000, 0.000] | [0.000, 0.000] | 0.808 |

ADO6R8: MBP vs SMI agreement BA 0.568, MCC 0.126 (297954 voxels).


### Bank zoom stacks (no truth: consistency)
| stack | stain | split | naming test (passed) | test effect (SD) | log drop | depth ratio | deepest fraction | same-cell effect (old, circular) | intensity check agrees | K bands | region trainable L0..L6 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 0005-cortex-0 | LEC | train | not run | – | – | – | – | – | – | 0 | 0.00 0.00 0.00 0.06 0.27 0.43 0.06 |
| 0008-cortex-0 | LEC | train | not run | – | – | – | – | – | – | 0 | 0.46 0.48 0.28 0.16 0.18 0.42 0.06 |
| 0012-cortex-0 | NN | train | failed | -1.34 | 1.25 | 2.05 | 0.45 | -1.39 | True | None | 0.56 0.56 0.56 0.57 0.63 0.72 0.08 |
| 0013-cortex-1 | NN | train | passed | -2.57 | 1.24 | 2.27 | 0.50 | -2.42 | False | 2 | 0.00 0.00 0.00 0.03 0.22 0.55 0.07 |
| 0024-cortex-0 | YO | train | failed | -4.94 | 1.98 | 0.71 | 0.00 | -9.53 | False | None | 0.00 0.00 0.06 0.26 0.35 0.39 0.05 |
| 0025-cortex-0 | YO | train | failed | -1.72 | 0.57 | 1.47 | 0.20 | -1.82 | True | None | 0.00 0.00 0.00 0.00 0.01 0.34 0.05 |
| 0030-cortex-0 | LEC | heldout_slab | not run | – | – | – | – | – | – | 0 | 0.00 0.00 0.00 0.00 0.07 0.38 0.04 |
| 0030-white_matter-0 | LEC | heldout_slab | not run | – | – | – | – | – | – | 0 | 1.00 1.00 1.00 0.86 0.71 0.79 0.10 |
| 0031-cortex-0 | NN | heldout_slab | failed | -1.19 | 1.15 | 1.95 | 0.45 | -1.42 | True | None | 0.00 0.00 0.00 0.00 0.02 0.27 0.03 |
| 0031-white_matter-0 | NN | heldout_slab | passed | -3.26 | 2.34 | 2.42 | 0.92 | -3.36 | True | 2 | 0.00 0.00 0.04 0.20 0.32 0.56 0.07 |
| 0032-cortex-0-LEC | LEC | heldout_slab | not run | – | – | – | – | – | – | 0 | 0.00 0.00 0.00 0.00 0.18 0.53 0.06 |
| 0032-cortex-0-NN | NN | heldout_slab | failed | -3.76 | 1.98 | 1.98 | 0.24 | -3.92 | False | None | 0.00 0.00 0.00 0.05 0.34 0.56 0.07 |
| 0032-cortex-0 | YO | heldout_slab | failed | -1.81 | 1.81 | 2.17 | 0.43 | -1.82 | False | None | 0.00 0.00 0.00 0.04 0.33 0.54 0.07 |
| 0032-sulci-0-NN | NN | heldout_slab | failed | -2.43 | 1.26 | 1.85 | 0.24 | -2.51 | False | None | 0.73 0.60 0.50 0.35 0.18 0.42 0.05 |
| 0032-sulci-0 | YO | heldout_slab | failed | -1.77 | 0.96 | 2.12 | 0.42 | -1.82 | True | None | 0.77 0.63 0.51 0.33 0.17 0.38 0.04 |
| 0033-cortex-0 | LEC | heldout_subject | not run | – | – | – | – | – | – | 0 | 0.00 0.00 0.00 0.03 0.09 0.41 0.05 |
| 0033-white_matter-0 | LEC | heldout_subject | not run | – | – | – | – | – | – | 0 | 0.99 1.00 0.91 0.46 0.25 0.42 0.05 |
| 0034-cortex-0 | NN | heldout_subject | failed | -2.89 | 2.04 | 1.60 | 0.42 | -3.11 | True | None | 0.00 0.00 0.00 0.00 0.15 0.56 0.06 |
| 0034-white_matter-0 | NN | heldout_subject | failed | -2.48 | 1.63 | 2.00 | 0.48 | -2.45 | True | None | 0.96 0.98 0.74 0.62 0.53 0.48 0.06 |
| 0035-cortex-0 | YO | heldout_subject | passed | -1.94 | 0.77 | 2.05 | 0.72 | -2.07 | True | 3 | 0.00 0.00 0.04 0.36 0.42 0.40 0.05 |
| 0035-white_matter-0 | YO | heldout_subject | failed | -1.70 | 0.84 | 1.79 | 0.31 | -1.90 | True | None | 0.00 0.00 0.00 0.05 0.30 0.51 0.07 |

### Cross-stain consistency (same acquisition, same boxes)
| stack | level | voxels | MCC | WM fraction (native / other) |
|---|---|---|---|---|
| 0032-cortex-0-LEC | L2 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-LEC | L5 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-NN | L2 | 0 | – | 0.00 / 0.00 |
| 0032-cortex-0-NN | L5 | 0 | – | 0.00 / 0.00 |
| 0032-sulci-0-NN | L2 | 0 | – | 0.00 / 0.00 |
| 0032-sulci-0-NN | L5 | 0 | – | 0.00 / 0.00 |

### A/B check (one annotator: A and B are both cortex)
| view | A region (ignored) | B region (ignored) | both gray matter (pass) | neither white |
|---|---|---|---|---|
| 0032-sulci-0-L6 (a) | tissue (True) | background (True) | False | True |
| 0032-cortex-0-L6 (b) | tissue (True) | background (False) | False | True |
| 0032-cortex-0-L5 (c) | tissue (True) | tissue (True) | False | True |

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
  averaged; K varies between views (2-3 on the YO / NN bank stacks) and band numbers are not comparable across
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
the ledger of the runs, which is kept outside the repository ([runs/README.md](runs/README.md)).

## Reproduce

```bash
# on ORCD, in sbatch (about 15 min and up to 96 GB per stack); M = bank manifest.csv.gz, B = bank directory
python -m allineate.levelsets zoom-phantom --out $OUT/phantom    # 34 + 68 no-white-matter phantoms (--sets to split)
python -m allineate.levelsets zoom-myelin --out $OUT/myelin                      # streams YO / MBP / SMI312 from DANDI
python -m allineate.levelsets zoom-views --manifest $M --bank $B --out $OUT/views --index $I --of 6   # select_stacks
python -m allineate.levelsets zoom-report --phantom $OUT/phantom/zoom_phantom.json --myelin $OUT/myelin \
    --views $OUT/views
pytest tests/test_levelsets_zoomlabels.py
```
