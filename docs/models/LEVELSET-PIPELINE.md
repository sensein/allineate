# A level-set pipeline: normalization, features, region-based evolution (issue #188)

Follow-up to [LEVELSETS.md](LEVELSETS.md) (#156) and [CONTRAST.md](CONTRAST.md) (#180, #187). The earlier level
sets were iso-intensity contours of raw log counts. The gray/white probability was a logistic around an Otsu split
of smoothed raw intensity, and the evolution moved it only a little. So acquisition artifacts became boundaries:
the dimming toward the tissue edge, rectangular background blocks, and slow illumination changes. The #187 seam
check found that the strip seams themselves leave no measurable mark, but in-tissue boundary 1 ran 51-81% parallel
to the tissue edge. An annotator's call on YO views a-c (MITU01 slab 156) says that A (deeper in the cortex) and B
(at the tissue boundary) are both cortex, so the old rule's "white matter" at B is an edge artifact.

This pipeline separates three stages, each visible and testable:

1. **Normalization** removes acquisition artifacts in the log domain before any class decision.
2. **Features** per level, at physical scales in micrometers.
3. **Evolution**: region-based level sets (vector-valued multiphase Chan-Vese with curvature regularization, an
   optional geodesic active contour), initialized from the tissue mask, with a band next to the tissue edge kept out
   of class decisions, and white matter named only by a declared stain rule.

Code: `src/hwseg/levelsets/normalize.py`, `features.py`, `regions.py`, `pipeline.py` (stages, old-pipeline
comparison, validation) and `pipeline_figs.py` (bank-view runs, figures, the MBP/SMI312 cross-check); phantoms
with artifacts in `phantom.py` (`artifact_phantom`); tests in `tests/test_levelsets_pipeline.py`. NumPy and SciPy
only; nothing here needs scikit-image.

**What is verified, and how.** Accuracy is measured only on synthetic phantoms with known labels. On real data
there is one annotator's call (A/B, three views of one slab) and a cross-check of the white-matter call against
myelin and axon stains of a *different* slab. That cross-check measures agreement with another contrast, not
accuracy. Everything else on real views (contour shares, figures) is consistency.

## Summary

- **Phantoms (known truth, synthetic).** The edge artifact (gray-matter rim called white matter) drops from 70-93%
  (old, fixed geometry) and 38% +- 32% (old, held-out geometry) to 0-3% (new). On held-out geometry with all
  artifacts, balanced accuracy is 0.84 +- 0.08 (old) against 0.88 +- 0.10 (new, intensity only; better in 7 of 10
  paired seeds) and 0.90 +- 0.12 (feature stack): a small, inconsistent gain. Normalization adds nothing measurable
  on held-out geometry. White matter shallower than the 300 um band is never found. On clean phantoms the old
  pipeline is best (0.99).
- **Bank views (consistency).** Normalization roughly halves the share of the in-tissue split that runs parallel to
  the tissue edge (from 44-55% to 27-34%). After evolution it is 0% at level 5 (by construction of the edge band)
  and 28-42% at level 6. Seam-parallel shares stay at chance at every stage.
- **A/B check (one annotator's call).** Views a and b pass and view c fails, with both new variants; the old
  pipeline passes b only. The passes are largely enforced by the band and the naming rule, so they are evidence
  against the old rule, not for the new pipeline. View c is a false positive of the white-matter naming rule.
- **White-matter naming is unvalidated and partly circular.** It names white matter in YO view c and in the
  cross-check slab where the annotator or the myelin stain disagree.
- **Myelin cross-check (one other sample, 16 planes, not ground truth).** The default's white-matter call is at
  chance against MBP and SMI312 (MCC 0.05 and -0.08); the feature-stack in-tissue split agrees best (MCC 0.36 and
  0.43) but is not named. The old rule scores +0.15 and -0.43.

## Stage 1: normalization (`normalize.normalize`)

All steps work on `l = log(I + 1)` (the bank's values), where a gain is an additive offset. Voxels without data
(zeros of missing chunks, NaN) are left out of every estimate and are NaN in every output. `normalize` returns
every intermediate (`after_steps`, `bias`, `after_bias`, `edge_corr`, `after_edge`, `z`) and a record.

1. **Tissue mask.** Otsu of the 1-voxel-smoothed log counts, then a local threshold halfway between the
   Gaussian-weighted background and tissue levels (1.5 mm, 3 passes), so a slow change of the background level does
   not move the boundary.
2. **Strip seams.** The bank's views are already seam-equalized (`data.StreamedSlab(equalize=True)`). What is left
   is estimated as a step at each seam row from the stitch geometry, with a robust second-difference estimator.
   Only voxels whose tissue/background class is the same on both sides enter, so a tissue edge is never taken for a
   step. A step is removed only when it exceeds 4 standard errors and 0.03 log.
3. **Tile and block steps found in the data.** Tile positions are not in the OME-Zarr metadata, so straight steps
   along y and x are detected over part or all of a line (`detect_steps`: runs of at least 24 positions where the
   second difference and the first difference agree in sign, with the same class-on-both-sides rule). The steps of
   both axes are integrated into one in-plane offset field by sparse least squares (`integrate_steps`). A block
   found by its edges becomes a block, and a missed edge cannot leak a full-strength strip to the box face.
4. **Slow bias field.** A low-order polynomial in physical coordinates (a plane in y, x plus a linear term in z),
   fitted inside the tissue by iteratively reweighted least squares. The fit is class-conditional (Wells et al.
   1996; FSL FAST): it alternates a two-class split with a fit of the residual after the class means. A plain fit
   took the layout of gray and white matter for a bias (on a test phantom it fitted a y slope of 0.58 against a true
   0.15). Outliers beyond 2.5 robust SD are down-weighted, so vessels do not pull the field.
5. **Edge falloff.** The median log count against in-plane distance to the tissue edge, relative to a plateau
   1.5-3 mm in. Box faces and no-data voxels do not count as edge. The extent of the falloff is measured (where the
   deficit has dropped to 0.05 log or a fifth of its value at the edge), and the deficit is added back within it.
6. **Robust z-score** inside the tissue (median, 1.4826 MAD).

**The edge correction removes any intensity change that depends only on distance to the edge**, real or not. A
cell-sparse layer I within the measured extent is flattened together with partial volume and attenuation. On the
real views the measured extent was 0.5-1.2 mm (table below), which is wider than layer I. So the correction also
removes part of any real superficial-to-deep gradient. In a view whose deep tissue is white matter, the plateau is
white matter, and the correction is biased.

## Stage 2: features (`features.features`)

Every scale is in micrometers and is converted to voxels per axis from the view's spacing, so a setting means the
same tissue scale at every bank level. A feature finer than half a voxel or coarser than a third of the view is not
computed at that level, and the record says so.

| feature | definition | levels |
|---|---|---|
| `intensity`, `intensity_s50/150/400` | normalized intensity and its Gaussian smoothing (multi-scale stack) | all (50 um only where it is at least half a voxel) |
| `density` | local maxima of the scale-normalized LoG (8 um blobs) above 2 robust SD, per mm^2, smoothed at 150 um | largest in-plane voxel <= 60 um (bank levels 2-4) |
| `variance` | local standard deviation, Gaussian of 100 um (at least two voxels) | all |
| `coherence`, `orient_c`, `orient_s` | in-plane structure tensor (smoothed at 150 um): coherence ((l1 - l2) / (l1 + l2))^2 and doubled-angle orientation weighted by coherence | all |

The pipeline computes features with the edge band (stage 3) excluded and filled in from deeper tissue, so the
texture of the rim does not enter the region statistics. Each feature in a stack is replaced by its normal
scores inside the tissue, so a heavy-tailed feature cannot dominate. **The default stack is the 150 um intensity
alone** (`features.DEFAULT_STACK`); the full stack (`features.FEATURE_STACK`: intensity, variance, coherence and,
where computed, density) is a reported variant. The default was the full stack until the review of PR #202; it was
changed because the intensity-only variant was more accurate on the phantoms (results below). All features are
still computed and drawn, so the full stack can be chosen with `stack_names`.

## Stage 3: evolution (`regions.pial_wm`)

- **Tissue level set:** two-phase Chan-Vese on the normalized intensity over voxels with data, initialized from the
  tissue mask. No-data voxels have weight 0 (curvature only).
- **Edge band:** tissue within `band_um` of the tissue boundary (300 um, and at least 1.5 voxels) has weight 0 in
  the in-tissue decision, and the in-tissue level set is floored so it never enters the band or the background
  (CRUISE-style nesting, `core.nest`). There are two band masks of the same width: the one excluded from the
  features is measured from the normalization's tissue mask (features must exist before the evolution), and the
  one used in the evolution and in the records is measured from the evolved tissue level set. They differ where
  the tissue level set moved the boundary.
- **In-tissue level set:** vector-valued Chan-Vese (Vese and Chan 2002) on the feature stack, initialized as an
  inward copy of the tissue boundary (1.5 mm deep, or half the deepest tissue), with curvature regularization and
  a Gaussian region term (`(F - c)^2 / s^2 + log s^2`, Zhu and Yuille 1996). The plain squared-distance term moved
  the boundary toward the phase with the larger spread. The curvature weight `mu` (0.3) acts on the level set in
  units of the smallest voxel spacing, so it is not a fixed length in micrometers: the same `mu` smooths more
  micrometers at a coarser level.
- **Optional geodesic active contour** (`method="gac"`, Caselles et al. 1997) on the Di Zenzo gradient of the
  feature stack, starting from the Chan-Vese result.
- **Naming.** The inner phase is called white matter only when a declared stain rule holds on the 150 um-smoothed
  intensity: for YO, NN and LEC the inner phase must be dimmer by at least 0.5 robust SD; for MBP and SMI312 it
  must be brighter. Otherwise no white-matter surface is returned (`phi_wm = +inf`), and the inner phase is reported
  as an unnamed tissue class. **The rule is unvalidated.** It is partly circular: it tests the intensity channel that
  drove the split, so a split on intensity tends to pass an intensity test. The threshold (0.5) was set before any
  real-view result and was not changed after the A/B or cross-check results, but no held-out data with white-matter
  truth exists to validate it. View c is a false positive of the rule (below).

`regions.chan_vese` handles up to 2^n phases with n level sets; the pipeline uses two phases inside the tissue.

## Results

### Phantoms (accuracy, known truth)

`phantom.artifact_phantom`: a 16 x 128 x 128 curved cortex at level-5 spacing (82 x 116 x 82 um) with white matter,
gray matter and background. The texture is part of the phantom: bright blob speckle, denser in gray matter than in
white matter, and radial streaks in white matter, under a 0.7-voxel partial-volume blur and Gaussian noise. The
artifacts are strip seams, a bias plane, edge falloff (`-drop exp(-d / falloff)`), a tile block and missing data,
added one at a time and all together. Phantom sets (`pipeline.phantom_sets`):

- **fixed** -- the geometry the parameters were set on (seed 0: WM 2800 um below the pial surface, falloff 250 um,
  fixed seams and block), seeds 1-3. Only the noise and texture change, so this is "same phantom, new noise", not a
  held-out test.
- **held-out geometry** -- `phantom.draw_geometry` per seed, from a generator separate from the noise: WM depth
  0.8-3.5 mm, falloff length 100-1000 um (log-uniform) and drop 0.5-1.0 log, seam rows and steps, tile block position,
  size and sign, bias plane and curvature all drawn. Seeds 1-10, run once with the final settings.
- **shallow WM** -- held-out geometry with white matter 150-450 um below the pial surface, at or inside the 300 um
  edge band, seeds 1-6. Here the band must cost accuracy.
- **falloff sweep** -- the fixed geometry with only the falloff length changed (100, 500, 1000 um), seeds 1-3.

**Old vs new is asymmetric.** The new pipeline's settings were chosen on the fixed phantom (seed 0) and the old
pipeline's were not, and the fixed phantom encodes the design: a 250 um falloff against a 300 um band, and white
matter 2800 um deep. The held-out geometry and shallow-WM sets are the fairer comparison. Per-class recall and F1
are over voxels with data (`evaluate.protocol.classification`, source `synthetic`); "GM/WM" scores are the mean of
the gray- and white-matter recalls (balanced accuracy) and F1s (macro-F1), without the easy background class. "GM
rim called WM" is the share of true gray matter within 500 um of the pial surface labeled white matter. "WM
boundary" is the mean symmetric distance between the white-matter level set and the true boundary. Values are mean
+- SD over seeds; missing values are left out and counted ("WM found"), and phantoms whose summary scores the
protocol withheld would be counted in "n" (none were). The default is "new, intensity only".

| phantoms | variant | n | balanced accuracy | MCC | GM/WM balanced accuracy | GM/WM macro-F1 | recall bg / GM / WM | GM rim called WM | WM boundary (um) | WM found |
|---|---|---|---|---|---|---|---|---|---|---|
| fixed: clean | old (#172/#187) | 3 | 0.99 +- 0.00 | 0.99 +- 0.00 | 0.99 +- 0.00 | 0.99 +- 0.00 | 1.00 / 0.98 / 0.99 | 0% +- 0% | 132 +- 1 | 3 of 3 |
| fixed: clean | new, no normalization | 3 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.96 / 0.97 | 0% +- 0% | 213 +- 9 | 3 of 3 |
| fixed: clean | new, intensity only | 3 | 0.98 +- 0.00 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.96 / 0.97 | 0% +- 0% | 204 +- 17 | 3 of 3 |
| fixed: clean | new, feature stack | 3 | 0.95 +- 0.00 | 0.95 +- 0.00 | 0.93 +- 0.00 | 0.94 +- 0.00 | 1.00 / 0.86 / 1.00 | 0% +- 0% | 531 +- 7 | 3 of 3 |
| fixed: clean | new, feature stack + GAC | 3 | 0.94 +- 0.00 | 0.94 +- 0.00 | 0.91 +- 0.00 | 0.93 +- 0.00 | 1.00 / 0.82 / 1.00 | 0% +- 0% | 637 +- 19 | 3 of 3 |
| fixed: seams | old (#172/#187) | 3 | 0.97 +- 0.00 | 0.95 +- 0.00 | 0.95 +- 0.00 | 0.95 +- 0.00 | 1.00 / 0.94 / 0.96 | 0% +- 0% | 312 +- 2 | 3 of 3 |
| fixed: seams | new, no normalization | 3 | 0.96 +- 0.00 | 0.95 +- 0.00 | 0.95 +- 0.00 | 0.95 +- 0.00 | 0.99 / 0.94 / 0.96 | 0% +- 0% | 419 +- 18 | 3 of 3 |
| fixed: seams | new, intensity only | 3 | 0.98 +- 0.00 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.96 / 0.97 | 0% +- 0% | 207 +- 15 | 3 of 3 |
| fixed: seams | new, feature stack | 3 | 0.95 +- 0.00 | 0.95 +- 0.00 | 0.93 +- 0.00 | 0.94 +- 0.00 | 1.00 / 0.86 / 1.00 | 0% +- 0% | 533 +- 4 | 3 of 3 |
| fixed: seams | new, feature stack + GAC | 3 | 0.94 +- 0.00 | 0.94 +- 0.00 | 0.91 +- 0.01 | 0.93 +- 0.00 | 1.00 / 0.82 / 1.00 | 0% +- 0% | 640 +- 24 | 3 of 3 |
| fixed: bias | old (#172/#187) | 3 | 0.95 +- 0.00 | 0.94 +- 0.00 | 0.93 +- 0.00 | 0.93 +- 0.00 | 1.00 / 0.91 / 0.95 | 3% +- 1% | 441 +- 13 | 3 of 3 |
| fixed: bias | new, no normalization | 3 | 0.96 +- 0.00 | 0.94 +- 0.00 | 0.94 +- 0.00 | 0.94 +- 0.00 | 1.00 / 0.91 / 0.96 | 0% +- 0% | 489 +- 12 | 3 of 3 |
| fixed: bias | new, intensity only | 3 | 0.98 +- 0.00 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.96 / 0.97 | 0% +- 0% | 202 +- 14 | 3 of 3 |
| fixed: bias | new, feature stack | 3 | 0.95 +- 0.00 | 0.95 +- 0.00 | 0.93 +- 0.00 | 0.94 +- 0.00 | 1.00 / 0.86 / 1.00 | 0% +- 0% | 532 +- 8 | 3 of 3 |
| fixed: bias | new, feature stack + GAC | 3 | 0.94 +- 0.00 | 0.94 +- 0.00 | 0.91 +- 0.00 | 0.93 +- 0.00 | 1.00 / 0.82 / 1.00 | 0% +- 0% | 640 +- 18 | 3 of 3 |
| fixed: edge | old (#172/#187) | 3 | 0.95 +- 0.00 | 0.95 +- 0.00 | 0.93 +- 0.00 | 0.94 +- 0.00 | 1.00 / 0.87 / 0.99 | 70% +- 0% | 796 +- 2 | 3 of 3 |
| fixed: edge | new, no normalization | 3 | 0.98 +- 0.00 | 0.97 +- 0.00 | 0.97 +- 0.00 | 0.97 +- 0.00 | 1.00 / 0.95 / 0.98 | 0% +- 0% | 155 +- 5 | 3 of 3 |
| fixed: edge | new, intensity only | 3 | 0.98 +- 0.00 | 0.97 +- 0.00 | 0.97 +- 0.00 | 0.97 +- 0.00 | 1.00 / 0.95 / 0.98 | 0% +- 0% | 164 +- 15 | 3 of 3 |
| fixed: edge | new, feature stack | 3 | 0.96 +- 0.00 | 0.96 +- 0.00 | 0.94 +- 0.00 | 0.95 +- 0.00 | 1.00 / 0.88 / 1.00 | 0% +- 0% | 490 +- 17 | 3 of 3 |
| fixed: edge | new, feature stack + GAC | 3 | 0.95 +- 0.01 | 0.94 +- 0.00 | 0.92 +- 0.01 | 0.93 +- 0.01 | 1.00 / 0.84 / 1.00 | 0% +- 0% | 597 +- 41 | 3 of 3 |
| fixed: tiles | old (#172/#187) | 3 | 0.99 +- 0.00 | 0.99 +- 0.00 | 0.99 +- 0.00 | 0.99 +- 0.00 | 1.00 / 0.98 / 1.00 | 0% +- 0% | 117 +- 1 | 3 of 3 |
| fixed: tiles | new, no normalization | 3 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.96 / 0.97 | 0% +- 0% | 230 +- 12 | 3 of 3 |
| fixed: tiles | new, intensity only | 3 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.96 / 0.97 | 0% +- 0% | 216 +- 12 | 3 of 3 |
| fixed: tiles | new, feature stack | 3 | 0.96 +- 0.01 | 0.95 +- 0.01 | 0.93 +- 0.01 | 0.95 +- 0.01 | 1.00 / 0.87 / 1.00 | 0% +- 0% | 532 +- 37 | 3 of 3 |
| fixed: tiles | new, feature stack + GAC | 3 | 0.94 +- 0.01 | 0.94 +- 0.01 | 0.91 +- 0.01 | 0.93 +- 0.01 | 1.00 / 0.83 / 1.00 | 0% +- 0% | 629 +- 62 | 3 of 3 |
| fixed: nodata | old (#172/#187) | 3 | 0.96 +- 0.00 | 0.93 +- 0.00 | 0.93 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.99 / 0.88 | 0% +- 0% | 921 +- 3 | 3 of 3 |
| fixed: nodata | new, no normalization | 3 | 0.98 +- 0.00 | 0.96 +- 0.00 | 0.97 +- 0.00 | 0.96 +- 0.00 | 1.00 / 1.00 / 0.93 | 0% +- 0% | 948 +- 5 | 3 of 3 |
| fixed: nodata | new, intensity only | 3 | 0.98 +- 0.00 | 0.96 +- 0.00 | 0.97 +- 0.00 | 0.96 +- 0.00 | 1.00 / 1.00 / 0.93 | 0% +- 0% | 949 +- 7 | 3 of 3 |
| fixed: nodata | new, feature stack | 3 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.01 | 0.96 +- 0.00 | 1.00 / 0.93 / 0.98 | 0% +- 0% | 927 +- 45 | 3 of 3 |
| fixed: nodata | new, feature stack + GAC | 3 | 0.95 +- 0.00 | 0.94 +- 0.01 | 0.93 +- 0.01 | 0.93 +- 0.01 | 1.00 / 0.91 / 0.95 | 0% +- 0% | 1013 +- 82 | 3 of 3 |
| fixed: all | old (#172/#187) | 3 | 0.91 +- 0.00 | 0.85 +- 0.00 | 0.86 +- 0.00 | 0.88 +- 0.00 | 1.00 / 0.91 / 0.81 | 21% +- 0% | 1104 +- 1 | 3 of 3 |
| fixed: all | new, no normalization | 3 | 0.95 +- 0.00 | 0.92 +- 0.00 | 0.93 +- 0.00 | 0.92 +- 0.00 | 0.98 / 0.95 / 0.92 | 0% +- 0% | 1029 +- 4 | 3 of 3 |
| fixed: all | new, intensity only | 3 | 0.98 +- 0.00 | 0.96 +- 0.00 | 0.97 +- 0.00 | 0.96 +- 0.00 | 1.00 / 1.00 / 0.94 | 0% +- 0% | 942 +- 5 | 3 of 3 |
| fixed: all | new, feature stack | 3 | 0.96 +- 0.00 | 0.93 +- 0.00 | 0.94 +- 0.00 | 0.93 +- 0.00 | 1.00 / 1.00 / 0.89 | 0% +- 0% | 1022 +- 5 | 3 of 3 |
| fixed: all | new, feature stack + GAC | 3 | 0.95 +- 0.00 | 0.91 +- 0.00 | 0.92 +- 0.00 | 0.91 +- 0.00 | 1.00 / 1.00 / 0.85 | 0% +- 0% | 1172 +- 3 | 3 of 3 |
| held-out geometry: clean | old (#172/#187) | 10 | 0.99 +- 0.00 | 0.99 +- 0.01 | 0.99 +- 0.00 | 0.98 +- 0.01 | 1.00 / 0.99 / 0.99 | 0% +- 0% | 235 +- 126 | 10 of 10 |
| held-out geometry: clean | new, no normalization | 10 | 0.97 +- 0.04 | 0.95 +- 0.05 | 0.96 +- 0.05 | 0.93 +- 0.07 | 1.00 / 0.95 / 0.96 | 1% +- 3% | 344 +- 230 | 10 of 10 |
| held-out geometry: clean | new, intensity only | 10 | 0.97 +- 0.04 | 0.95 +- 0.05 | 0.96 +- 0.05 | 0.93 +- 0.07 | 1.00 / 0.95 / 0.96 | 1% +- 2% | 337 +- 222 | 10 of 10 |
| held-out geometry: clean | new, feature stack | 10 | 0.97 +- 0.03 | 0.94 +- 0.05 | 0.95 +- 0.05 | 0.92 +- 0.07 | 1.00 / 0.94 / 0.96 | 0% +- 0% | 419 +- 283 | 10 of 10 |
| held-out geometry: clean | new, feature stack + GAC | 10 | 0.97 +- 0.03 | 0.94 +- 0.04 | 0.95 +- 0.05 | 0.92 +- 0.06 | 1.00 / 0.94 / 0.96 | 0% +- 0% | 439 +- 224 | 10 of 10 |
| held-out geometry: all | old (#172/#187) | 10 | 0.84 +- 0.08 | 0.75 +- 0.10 | 0.76 +- 0.11 | 0.73 +- 0.14 | 1.00 / 0.80 / 0.71 | 38% +- 32% | 1360 +- 407 | 10 of 10 |
| held-out geometry: all | new, no normalization | 10 | 0.89 +- 0.05 | 0.80 +- 0.08 | 0.83 +- 0.08 | 0.75 +- 0.11 | 1.00 / 0.92 / 0.74 | 3% +- 3% | 1328 +- 430 | 10 of 10 |
| held-out geometry: all | new, intensity only | 10 | 0.88 +- 0.10 | 0.79 +- 0.14 | 0.82 +- 0.15 | 0.72 +- 0.21 | 1.00 / 0.92 / 0.71 | 3% +- 5% | 1272 +- 364 | 9 of 10 |
| held-out geometry: all | new, feature stack | 10 | 0.90 +- 0.12 | 0.84 +- 0.16 | 0.84 +- 0.19 | 0.75 +- 0.28 | 1.00 / 0.95 / 0.74 | 1% +- 1% | 1253 +- 335 | 8 of 10 |
| held-out geometry: all | new, feature stack + GAC | 10 | 0.89 +- 0.12 | 0.83 +- 0.16 | 0.84 +- 0.18 | 0.75 +- 0.28 | 1.00 / 0.96 / 0.73 | 0% +- 0% | 1352 +- 437 | 8 of 10 |
| shallow WM: all | old (#172/#187) | 6 | 0.64 +- 0.11 | 0.58 +- 0.08 | 0.46 +- 0.17 | 0.38 +- 0.07 | 1.00 / 0.39 / 0.54 | 54% +- 28% | 2422 +- 711 | 6 of 6 |
| shallow WM: all | new, no normalization | 6 | 0.76 +- 0.11 | 0.58 +- 0.09 | 0.63 +- 0.17 | 0.25 +- 0.23 | 1.00 / 0.96 / 0.31 | 1% +- 3% | 2734 +- 474 | 3 of 6 |
| shallow WM: all | new, intensity only | 6 | 0.67 +- 0.00 | 0.50 +- 0.00 | 0.50 +- 0.00 | 0.03 +- 0.01 | 1.00 / 1.00 / 0.00 | 0% +- 0% | - | 0 of 6 |
| shallow WM: all | new, feature stack | 6 | 0.67 +- 0.00 | 0.50 +- 0.00 | 0.50 +- 0.00 | 0.03 +- 0.01 | 1.00 / 1.00 / 0.00 | 0% +- 0% | - | 0 of 6 |
| shallow WM: all | new, feature stack + GAC | 6 | 0.67 +- 0.00 | 0.50 +- 0.00 | 0.50 +- 0.00 | 0.03 +- 0.01 | 1.00 / 1.00 / 0.00 | 0% +- 0% | - | 0 of 6 |
| falloff 100 um: edge | old (#172/#187) | 3 | 0.98 +- 0.00 | 0.98 +- 0.00 | 0.97 +- 0.00 | 0.98 +- 0.00 | 1.00 / 0.96 / 0.99 | 16% +- 1% | 597 +- 12 | 3 of 3 |
| falloff 100 um: edge | new, no normalization | 3 | 0.97 +- 0.00 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.95 / 0.97 | 0% +- 0% | 197 +- 5 | 3 of 3 |
| falloff 100 um: edge | new, intensity only | 3 | 0.98 +- 0.00 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.97 +- 0.00 | 1.00 / 0.95 / 0.98 | 0% +- 0% | 180 +- 11 | 3 of 3 |
| falloff 100 um: edge | new, feature stack | 3 | 0.95 +- 0.00 | 0.95 +- 0.00 | 0.93 +- 0.00 | 0.94 +- 0.00 | 1.00 / 0.86 / 1.00 | 0% +- 0% | 523 +- 2 | 3 of 3 |
| falloff 100 um: edge | new, feature stack + GAC | 3 | 0.94 +- 0.00 | 0.94 +- 0.00 | 0.91 +- 0.01 | 0.93 +- 0.00 | 1.00 / 0.82 / 1.00 | 0% +- 0% | 630 +- 24 | 3 of 3 |
| falloff 500 um: edge | old (#172/#187) | 3 | 0.93 +- 0.00 | 0.91 +- 0.00 | 0.89 +- 0.00 | 0.91 +- 0.00 | 1.00 / 0.81 / 0.98 | 93% +- 0% | 778 +- 5 | 3 of 3 |
| falloff 500 um: edge | new, no normalization | 3 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.95 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.94 / 0.96 | 0% +- 0% | 277 +- 22 | 3 of 3 |
| falloff 500 um: edge | new, intensity only | 3 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.95 / 0.97 | 0% +- 0% | 250 +- 30 | 3 of 3 |
| falloff 500 um: edge | new, feature stack | 3 | 0.93 +- 0.04 | 0.93 +- 0.04 | 0.90 +- 0.05 | 0.92 +- 0.05 | 1.00 / 0.81 / 0.99 | 0% +- 0% | 795 +- 266 | 3 of 3 |
| falloff 500 um: edge | new, feature stack + GAC | 3 | 0.93 +- 0.02 | 0.92 +- 0.03 | 0.89 +- 0.03 | 0.91 +- 0.03 | 1.00 / 0.79 / 0.99 | 0% +- 0% | 828 +- 284 | 3 of 3 |
| falloff 1000 um: edge | old (#172/#187) | 3 | 0.89 +- 0.00 | 0.88 +- 0.00 | 0.84 +- 0.00 | 0.86 +- 0.00 | 1.00 / 0.71 / 0.97 | 93% +- 0% | 751 +- 2 | 3 of 3 |
| falloff 1000 um: edge | new, no normalization | 3 | 0.97 +- 0.00 | 0.95 +- 0.00 | 0.95 +- 0.00 | 0.95 +- 0.00 | 1.00 / 0.94 / 0.96 | 0% +- 0% | 261 +- 5 | 3 of 3 |
| falloff 1000 um: edge | new, intensity only | 3 | 0.97 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 0.96 +- 0.00 | 1.00 / 0.95 / 0.96 | 0% +- 0% | 243 +- 18 | 3 of 3 |
| falloff 1000 um: edge | new, feature stack | 3 | 0.96 +- 0.00 | 0.96 +- 0.01 | 0.94 +- 0.01 | 0.95 +- 0.01 | 1.00 / 0.90 / 0.99 | 0% +- 0% | 647 +- 79 | 3 of 3 |
| falloff 1000 um: edge | new, feature stack + GAC | 3 | 0.96 +- 0.00 | 0.95 +- 0.00 | 0.93 +- 0.00 | 0.94 +- 0.00 | 1.00 / 0.88 / 0.99 | 0% +- 0% | 555 +- 42 | 3 of 3 |

Paired per seed (held-out geometry, all artifacts, n = 10): new (intensity only) minus old, balanced accuracy +0.04
+- 0.11, better in 7 of 10; feature stack minus intensity only +0.02 +- 0.07, better in 5 of 10; intensity only
minus no normalization -0.01 +- 0.09, better in 5 of 10.

- **The edge artifact is gone, and that holds on held-out geometry.** The old pipeline labels 70% of the gray-matter
  rim white matter with the fixed falloff, 93% with a 500 or 1000 um falloff, and 38% +- 32% on held-out geometry;
  the new variants 0-3%. The edge band and nesting do this; it is there with or without normalization.
- **On held-out geometry the overall gain is small and not consistent.** With all artifacts, balanced accuracy is
  0.84 +- 0.08 (old), 0.88 +- 0.10 (intensity only), 0.90 +- 0.12 (feature stack); the SDs overlap and the paired
  differences are within one SD. GM/WM macro-F1 is 0.72-0.75 for every variant. The feature stack missed white
  matter entirely in 2 of 10 phantoms, intensity only in 1 of 10 (the naming rule returned none). Large residual
  errors come from the tile block when it falls inside the tissue (a dark or bright rectangle after correction,
  figure row 2).
- **Normalization adds no measurable accuracy on held-out geometry** (paired difference -0.01 +- 0.09, 5 of 10);
  on the fixed phantom it helps (0.98 against 0.95 with all artifacts), which is the phantom it was tuned on.
- **Shallow white matter is lost by every new variant.** With white matter 150-450 um deep, inside or at the band,
  all new variants find no white matter in any of the 6 phantoms (white-matter recall 0, GM/WM balanced accuracy
  0.50). The old pipeline finds some (recall 0.54) but calls 54% of the rim white matter. This is the cost of the
  band: the design cannot see white matter closer to the surface than the band.
- **On clean phantoms the old pipeline is the most accurate** (0.99 on fixed and held-out geometry, against 0.97-0.98).
- **Intensity only against the feature stack.** On the fixed phantom intensity only wins every row (the feature
  stack moves the boundary about 0.3 mm into gray matter). On held-out geometry the two are indistinguishable. The
  phantom texture (blobs at about one voxel, streaks of 0.12 log) is weak against the noise at these spacings, and
  the variance and coherence windows (at least two voxels, about 230-330 um) blur the boundary; which of these
  explains the fixed-phantom gap was not tested. Per the review, the default is intensity only; on the one real
  cross-check (below) the feature stack agrees better with myelin.
- **The geodesic active contour does not help** in any set.
- **Missing data** inflates the boundary distances of all variants (900-1000 um): the no-data plane and corner add
  boundary that the truth does not have.

![artifact phantoms, seed 1: fixed, held-out and shallow-WM geometry; log counts, normalized, truth, old, new (intensity only), new (feature stack)](figures/levelsets/pipeline-phantom.png)

### Bank views: stages, edge and seam shares

YO views a-c of LEVELSETS.md (MITU01 slab 156; a and b at level 6, c at level 5 at the same center as b) plus one NN
view (level 5) and one LEC view (level 6) from the #180 sweep set. Each figure shows plane 8: raw, normalized,
one feature (variance), coherence, the evolved level sets, and the measured edge-falloff profile. Strip seams from
the stitch geometry are orange dashes; the tissue edge is red; the in-tissue boundary is cyan. The table gives, per
stage, the share of the in-tissue contour that is edge-parallel (within 2 voxels of the tissue boundary, normal
within 20 degrees of the boundary's), seam-parallel (within 2 voxels of a seam row, normal within 20 degrees of
the y axis; chance in parentheses) and block-parallel (axis-aligned straight runs). Stage "raw" is the old
pipeline's white-matter level set; "normalized" is the in-tissue Otsu split of the normalized intensity; "features"
is two-class k-means on the feature stack; "evolved" is the new in-tissue level set.

| view | stage | in-tissue contour edge-parallel | seam-parallel (chance) | block-parallel |
|---|---|---|---|---|
| 0032-sulci-0-L6 | raw | 55% | 9% (10%) | 4% |
| 0032-sulci-0-L6 | normalized | 27% | 10% (11%) | 3% |
| 0032-sulci-0-L6 | features | 30% | 11% (11%) | 3% |
| 0032-sulci-0-L6 | evolved | 28% | 9% (9%) | 2% |
| 0032-cortex-0-L6 | raw | 55% | 9% (9%) | 3% |
| 0032-cortex-0-L6 | normalized | 32% | 9% (9%) | 5% |
| 0032-cortex-0-L6 | features | 35% | 9% (9%) | 5% |
| 0032-cortex-0-L6 | evolved | 42% | 7% (7%) | 1% |
| 0032-cortex-0-L5 | raw | 50% | 3% (4%) | 6% |
| 0032-cortex-0-L5 | normalized | 27% | 5% (6%) | 10% |
| 0032-cortex-0-L5 | features | 27% | 5% (6%) | 10% |
| 0032-cortex-0-L5 | evolved | 0% | 5% (6%) | 3% |
| 0031-white_matter-0-L5 | raw | 44% | 6% (6%) | 7% |
| 0031-white_matter-0-L5 | normalized | 28% | 8% (8%) | 13% |
| 0031-white_matter-0-L5 | features | 28% | 7% (7%) | 15% |
| 0031-white_matter-0-L5 | evolved | 0% | 5% (5%) | 3% |
| 0030-white_matter-0-L6 | raw | 51% | 7% (9%) | 5% |
| 0030-white_matter-0-L6 | normalized | 34% | 9% (10%) | 4% |
| 0030-white_matter-0-L6 | features | 36% | 10% (11%) | 5% |
| 0030-white_matter-0-L6 | evolved | 33% | 11% (11%) | 2% |

The feature-stack variant (the default before the review), evolved stage only:

| view | feature-stack variant: evolved edge-parallel | white matter named | naming effect |
|---|---|---|---|
| 0032-sulci-0-L6 | 38% | no | 0.02 |
| 0032-cortex-0-L6 | 41% | no | 0.42 |
| 0032-cortex-0-L5 | 0% | white_matter | -0.85 |
| 0031-white_matter-0-L5 | 0% | white_matter | -0.90 |
| 0030-white_matter-0-L6 | 27% | no | 0.53 |

- **Normalization roughly halves the edge-parallel share** of the in-tissue split (from 44-55% to 27-34%) in every
  view. Evolution brings it to 0% at level 5 and to 28-42% at level 6 (27-41% with the feature stack). At level 5
  that is by construction: the 300 um band is 3.7 voxels wide, so no in-tissue contour can be within 2 voxels of
  the edge. At level 6 the band is 1.5 voxels and the share is a real measurement; it stays well above zero.
- **Seams leave no mark at any stage**: the seam-parallel share stays at chance, as #187 found for the raw
  contours. Residual seam steps of 0.02-0.17 log were measured at the seam rows; those above 0.03 log and 4 standard errors
  were removed.
- **Block-parallel shares are low (1-13%) at every stage.** A data-found step of -1.18 log at x = 114 in view b and
  steps of -0.55 and +0.27 log at y = 3 and y = 5 in views c and NN were removed; whether they are tile edges is
  unverified.
- The measured edge falloff extends 0.49-1.2 mm into the tissue, with a deficit of 0.74-1.06 log in the first bin.

![view a](figures/levelsets/pipeline-0032-sulci-0-L6.png)

![view b](figures/levelsets/pipeline-0032-cortex-0-L6.png)

![view c](figures/levelsets/pipeline-0032-cortex-0-L5.png)

![NN view](figures/levelsets/pipeline-0031-white_matter-0-L5.png)

![LEC view](figures/levelsets/pipeline-0030-white_matter-0-L6.png)

### The A/B check (one annotator's call)

A and B are both cortex; there should be no class boundary at B other than the tissue edge. A view passes when
neither A nor B is labeled white matter, A is tissue, and B is more than 2 voxels from any in-tissue class boundary
(plane 8). The old pipeline is scored with the same test on its white-matter level set.

**What this check can and cannot show.** For the new pipeline, "no class boundary at B" is largely enforced by
construction: the in-tissue level set is floored out of the 300 um edge band, so whenever B is within the band of
the tissue edge no in-tissue boundary can come near it. And "A is not white matter" holds for any pipeline that
names no white matter. So a pass here is **evidence against the old rule** (which put a boundary and "white matter"
at B), **not evidence for the new pipeline**.

| view | white matter named | naming effect (inner - outer, robust SD) | A: new / old | B: new / old | B in band | A/B check: new / feature stack / old |
|---|---|---|---|---|---|---|
| 0032-sulci-0-L6 | no | 0.12 | tissue (inner phase, not named) / cortex | outside / outside | False | pass / pass / fail |
| 0032-cortex-0-L6 | no | 1.12 | cortex / cortex | outside / outside | False | pass / pass / pass |
| 0032-cortex-0-L5 | white_matter | -1.92 | cortex / cortex | cortex / cortex | False | fail / fail / fail |
| 0031-white_matter-0-L5 | white_matter | -1.65 | - | - | - | - |
| 0030-white_matter-0-L6 | white_matter | -1.10 | - | - | - | - |

- **Views a and b pass with both new variants**; view a fails with the old pipeline (its white-matter boundary is
  181 um from B, less than a voxel). In both views B is outside the evolved tissue boundary, so the pass follows
  from the band and floor, as described above. No white matter is named in either view.
- **View c is a false positive of the naming rule, and fails the check with every pipeline.** At level 5, B lies
  next to a thin dark notch (it appears as a sulcus or a vessel) that the tissue mask fills, so B is about 300 um
  inside the tissue, just outside the band. A dim region below B forms the inner phase, its boundary passes within
  2 voxels of B, and the rule names it white matter (effect -1.92 with the intensity-only default, -0.85 with the
  feature stack). At level 6, at the same place, the same rule names nothing. The annotator calls this tissue
  cortex. A sensitivity run with a 600 um band moved the boundary away from B and passed, but only by excluding
  more tissue from any decision; it was not adopted, and nothing was tuned on these points (see the audit trail).
- **The naming effects grew with the intensity-only default** (view b +1.12, LEC -1.10, view c -1.92; with the
  feature stack +0.42, +0.53, -0.85). That is the circularity of the rule: when the split is made on intensity
  alone, the two phases differ in intensity by construction, so the rule passes more easily. With the default, the
  LEC view is now named white matter, and with the feature stack it is not. The rule is unvalidated.

### White-matter cross-check against myelin and axon stains (not ground truth)

Slab 156 has only YO, NN and LEC, so there is no same-slab myelin stain. The cross-check uses one other sample
and one session: subject mEhm, sample 112O6R8, session 20220923h14m06s10, which has YO, MBP (myelin) and SMI312
(axons) in the same session and frame (level 5, 78 x 111 x 78 um; the middle 16 planes of the extent all three
stains cover, 64 x 345 voxels in plane). Each reference stain is normalized with the **YO valid and tissue masks**
(not its own), and its 150 um-smoothed intensity is split by Otsu inside the YO tissue: bright = white matter. That
reference is itself a rule, so the numbers are agreement with another contrast (source `program`), not accuracy.
Voxels in the edge band are left out. The reference calls 86% (MBP) and 66% (SMI312) of these voxels white matter,
so the two references disagree with each other by a wide margin, and an all-white-matter call has balanced accuracy
0.5 and MCC 0. Intervals are 95% cluster-bootstrap intervals (1000 resamples) over whole planes (16 clusters) and
over 1 mm in-plane blocks per plane (1204 clusters); voxels are never resampled singly. With 16 planes of one
sample, these intervals describe this sample only.

| reference | call | balanced accuracy [95% CI planes; 1 mm blocks] | MCC [95% CI planes; 1 mm blocks] | cortex recall / precision | white matter recall / precision |
|---|---|---|---|---|---|
| MBP | new | 0.53 [0.51-0.57; 0.50-0.57] | 0.05 [0.01-0.09; 0.00-0.09] | 0.45 / 0.16 | 0.62 / 0.88 |
| MBP | new inner phase (named or not) | 0.53 [0.51-0.57; 0.50-0.57] | 0.05 [0.01-0.09; 0.00-0.09] | 0.45 / 0.16 | 0.62 / 0.88 |
| MBP | new inner phase, feature stack | 0.75 [0.73-0.78; 0.73-0.77] | 0.36 [0.31-0.41; 0.33-0.39] | 0.78 / 0.30 | 0.72 / 0.95 |
| MBP | old | 0.60 [0.58-0.61; 0.57-0.62] | 0.15 [0.13-0.16; 0.11-0.18] | 0.88 / 0.17 | 0.31 / 0.94 |
| SMI312 | new | 0.46 [0.44-0.48; 0.44-0.48] | -0.08 [-0.13--0.03; -0.12--0.04] | 0.33 / 0.30 | 0.58 / 0.62 |
| SMI312 | new inner phase (named or not) | 0.46 [0.44-0.48; 0.44-0.48] | -0.08 [-0.13--0.03; -0.12--0.04] | 0.33 / 0.30 | 0.58 / 0.62 |
| SMI312 | new inner phase, feature stack | 0.72 [0.63-0.80; 0.70-0.74] | 0.43 [0.27-0.57; 0.39-0.47] | 0.63 / 0.62 | 0.80 / 0.81 |
| SMI312 | old | 0.30 [0.28-0.31; 0.28-0.32] | -0.43 [-0.46--0.40; -0.47--0.38] | 0.45 / 0.22 | 0.15 / 0.33 |

- **The intensity-only default names white matter here (effect -1.71) and that call is at chance** against both
  references (MCC 0.05 against MBP, -0.08 against SMI312). Another false positive of the naming rule.
- **The feature-stack inner phase agrees best with both references** (MCC 0.36 [0.31-0.41] against MBP, 0.43
  [0.27-0.57] against SMI312, plane intervals), but it is not dimmer in YO (effect -0.06), so the rule does not
  name it.
- **The old rule is inconsistent across references**: MCC +0.15 against MBP and -0.43 against SMI312. With the
  references normalized on their own tissue masks (the first version of this check), the old rule scored -0.32 and
  -0.15; the numbers depend on how the reference is built, which is a further reason to read them as a cross-check.
- This cross-check is the one place on real data where the feature stack does better than intensity only, which is
  the opposite of the phantoms. One sample and 16 planes cannot settle which default is right.

![cross-check: YO with the new in-tissue boundary (cyan) and the old white-matter boundary (yellow), MBP and SMI312 with their bright split (magenta)](figures/levelsets/pipeline-mbp-crosscheck.png)

## Limits

- **No truth on real data.** The phantoms measure accuracy on synthetic images only. The A/B check is one
  annotator's call on three views of one slab. The MBP/SMI312 check uses a different slab (mEhm 112O6R8), because
  slab 156 has only YO, NN and LEC; its reference is itself an Otsu split of the myelin/axon stain. It is a
  cross-check, not ground truth.
- **The phantom texture is weak.** The phantoms have blob speckle (denser in gray matter) and radial white-matter
  streaks, but at level-5 spacing they are about a voxel and close to the noise, so the phantoms say little about
  whether texture features help on real tissue. The phantom geometry is a cylinder crown; real folding is not
  modeled.
- **The edge correction flattens a possible layer I** and part of any real superficial-to-deep gradient (stage 1).
- **The edge band is a blind zone.** Nothing inside it gets a class, and white matter shallower than the band is
  never found (shallow-WM phantoms). At level 5 the band is 3.7 voxels wide, so an in-tissue contour cannot be
  within 2 voxels of the tissue edge there; the level-5 edge-parallel shares and part of the A/B result are low or
  passing by construction.
- **Tile detection** needs straight steps at least 24 positions long, and it finds only steps that differ from the
  local level by 6 standard errors and 0.05 log. On the phantoms a residual of 0.1-0.3 log remains inside the block
  when all artifacts are combined. In real views the record lists each step found. Not every step found is a tile:
  a step at x = 114 in view b (-1.18 log) is unverified.
- **White-matter naming is an unvalidated, partly circular rule** (it tests the channel that drove the split). It
  is not stable across levels (view c is named at level 5, not at level 6) or across stacks (the LEC view and the
  cross-check slab are named with intensity only, not with the feature stack), and it produced false positives in
  view c and on the cross-check slab. It was not tuned on the A/B points or the cross-check. The bias field is
  unverified on real views.
- **Old vs new is asymmetric**: the new settings were chosen on the fixed phantom, the old pipeline's were not.
- **Default stack.** Intensity only is the default because it was not worse on any phantom set; the feature stack
  agrees better with myelin on the one cross-check slab. The choice is open.
- **The bank views are 16 planes.** The z extent is too short for the cortex's third dimension, as in LEVELSETS.md.

## In the browser (issue #208)

The Python panel's demo "Tissue, inner region and depth from level sets" (`demo/py/demos/06_levelsets.py`) runs this
pipeline on any view, with no exported model. Pyodide has NumPy and SciPy but not this package, so the site ships a
compact port, `demo/py/levelsets_lite.py`, which `demo/ng-hook.js` writes into Pyodide's file system the first time
code imports it. The port has the same math as `normalize`, `features`, `regions` and `pipeline.run_view`, except: no
strip-seam rows (the panel does not know the stitch geometry; data-found tile steps are still removed), no geodesic
active contour, Otsu and ranks accumulated in float64 (Pyodide's NumPy is 32-bit), and a matrix form of the long
Gaussians on small grids (equal up to rounding). `tests/test_levelsets_lite.py` runs both on an artifact phantom with
either feature choice, with a dimmer-rule stain (YO) and brighter-rule stains (MBP, SMI312) on float32 input as the
panel reads it: normalized intensity, tissue mask, feature stack and level sets agree (labels on at least 99.9% of the
voxels, the same naming call), and the downsampled run is checked against the phantom's truth.

**What the missing seam rows cost.** The package with and without the seam rows, on the fixed artifact phantom
(16 x 128 x 128, seeds 1-5, package defaults; a seed changes noise and texture only), against truth: with strip seams
alone, balanced accuracy 0.975-0.977 with the rows against 0.973-0.974 without (difference +0.001 +- 0.001, GM/WM
balanced accuracy +0.002 +- 0.001), labels agreeing on 99.1-99.3% of the voxels with data; with all artifacts,
+0.001 +- 0.003 (GM/WM +0.002 +- 0.005), agreement 97.9-99.0%. Data-found step detection and the bias field take most
of the seam steps. This is one geometry with fixed seam steps (0.15-0.25 log), not held-out geometry.

**Stain.** The hook gives Python the stain of the image it reads (`View.stain`, looked up in the site's asset list by
the image's zarr ids, so it does not depend on layer names) and keeps it in a Python layer's saved view, so a layer
regenerated from a link uses the same stain. A stain in neither rule list (for example GFAP) has no naming rule: the
inner region stays unnamed, in the port and in the package (`regions.name_classes`).

The demo reads 3 planes, block-averages the view to at most 384 voxels per in-plane axis (voxels with data only), runs
with the package's iteration limits (60 and 300, both stop early) and writes two segmentation layers: 1 edge band (no
class decision), 2 outer tissue, 3 inner phase; and depth bands from the tissue edge, one per edge-band width (300 um,
or 1.5 voxels of the working grid when that is wider), so band 1 is the edge band. The two layers come from one run:
results are cached per view and settings, so regenerating them one at a time from a link runs the pipeline once. Above
a downsampling factor of 1, labels are per block: blocks with data in at least half their voxels are labeled (and
`ng.segmentation` writes 0 again on their no-data voxels), blocks with less are left out. `FEATURES` at the top of the
demo chooses `"intensity"` (the default above) or `"stack"`. The inner phase is called white matter only when the
stain rule fires, and the demo then prints that the name is unvalidated; it always prints the limits above. In the
end-to-end test (`demo/test/py_demos_test.mjs`, YO, NN and LEC at 150, 8 and 1.2 um per screen pixel) the pipeline
itself takes about 2-9 s in Pyodide (5-17 s per run, with reading the view). Views under 3 mm across get a note: the
scales here (300 um band, 1.5 mm initial depth) were set for views of several mm.

## Next

- Zoom-aware training labels built on this pipeline, with white matter named by cell density instead of the
  intensity sign, depth bands and per-zoom masks: [ZOOM-LABELS.md](ZOOM-LABELS.md) (issue #209, stage 1).
- A general-purpose multiscale model is being planned separately (issue #206). This pipeline may be revisited based
  on that plan's findings; no further extensions are planned here until then.

## Audit trail

Every parameter and design change, with the data it was judged on, is in
[runs/levelset-pipeline/LEDGER.md](runs/levelset-pipeline/LEDGER.md) (a copy sits in the ORCD run directory next to
the job logs). The held-out geometry phantoms were added after the review and run once with the final settings.

## Reproduce

```bash
# on ORCD, in sbatch; M = bank manifest.csv.gz, B = bank directory
python -m hwseg.levelsets pipeline-phantom --out $OUT/phantom              # old vs new, all phantom sets (about 40 min)
python -m hwseg.levelsets pipeline-views --manifest $M --bank $B --out $OUT/views   # YO a-c, NN, LEC; seams streamed
python -m hwseg.levelsets pipeline-crosscheck --out $OUT/crosscheck       # streams YO / MBP / SMI312 from DANDI
python -m hwseg.levelsets pipeline-report --phantom $OUT/phantom/pipeline_phantom.json \
    --views $OUT/views/pipeline_views.json --crosscheck $OUT/crosscheck/mbp_crosscheck.json
pytest tests/test_levelsets_pipeline.py
```

## References

- Chan TF, Vese LA. Active contours without edges. IEEE Trans Image Process 10:266-277 (2001).
- Vese LA, Chan TF. A multiphase level set framework for image segmentation using the Mumford and Shah model. Int J
  Comput Vis 50:271-293 (2002).
- Chan TF, Sandberg BY, Vese LA. Active contours without edges for vector-valued images. J Vis Commun Image
  Represent 11:130-141 (2000).
- Caselles V, Kimmel R, Sapiro G. Geodesic active contours. Int J Comput Vis 22:61-79 (1997).
- Zhu SC, Yuille A. Region competition. IEEE Trans Pattern Anal Mach Intell 18:884-900 (1996).
- Wells WM, Grimson WEL, Kikinis R, Jolesz FA. Adaptive segmentation of MRI data. IEEE Trans Med Imaging 15:429-442
  (1996).
- Zhang Y, Brady M, Smith S. Segmentation of brain MR images through a hidden Markov random field model and the
  expectation-maximization algorithm (FSL FAST). IEEE Trans Med Imaging 20:45-57 (2001).
- Di Zenzo S. A note on the gradient of a multi-image. Comput Vis Graph Image Process 33:116-125 (1986).
- Han X, Pham DL, Tosun D, et al. CRUISE: cortical reconstruction using implicit surface evolution. NeuroImage
  23:997-1012 (2004).
