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

- **Phantoms (known truth, synthetic).** With all artifacts (seams, bias, edge falloff, a tile block, missing data),
  balanced accuracy goes from 0.91 (old) to 0.96 (default feature stack) and 0.98 (intensity feature only). The
  gray-matter rim called white matter (the edge artifact) drops from 70% (edge falloff alone) and 21% (all
  artifacts) to 0%. On clean phantoms the old pipeline is better (0.99 against 0.95), because the default feature
  stack moves the white-matter boundary about 0.4 mm into gray matter on these textureless phantoms; the
  intensity-only variant is 0.98 there.
- **Bank views (consistency).** Normalization roughly halves the share of the in-tissue split that runs parallel to
  the tissue edge (from 44-55% to 27-34%). After evolution it is 0% at level 5 (partly by construction of the edge
  band) and 27-41% at level 6. Seam-parallel shares stay at chance at every stage.
- **A/B check (one annotator's call).** The new pipeline passes in YO views a and b (the old one passes in b only)
  and fails in view c, as the old one does. In view c, B sits next to a thin dark notch that the tissue mask fills,
  and a dim region below it is named white matter at level 5 but not at level 6.
- **Myelin cross-check (a different slab, not ground truth).** The old white-matter call anti-correlates with MBP
  (MCC -0.32). The new in-tissue split agrees with MBP (MCC 0.50) and SMI312 (0.32), but the declared YO rule does
  not name it white matter, so the pipeline reports none there.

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
texture of the rim does not enter the region statistics. The default stack for Chan-Vese is `intensity_s150`,
`variance`, `coherence` and (where computed) `density`, each replaced by its normal scores inside the tissue, so a
heavy-tailed feature cannot dominate.

## Stage 3: evolution (`regions.pial_wm`)

- **Tissue level set:** two-phase Chan-Vese on the normalized intensity over voxels with data, initialized from the
  tissue mask. No-data voxels have weight 0 (curvature only).
- **Edge band:** tissue within `band_um` of the tissue boundary (300 um, and at least 1.5 voxels) has weight 0 in
  the in-tissue decision, and the in-tissue level set is floored so it never enters the band or the background
  (CRUISE-style nesting, `core.nest`).
- **In-tissue level set:** vector-valued Chan-Vese (Vese and Chan 2002) on the feature stack, initialized as an
  inward copy of the tissue boundary (1.5 mm deep, or half the deepest tissue), with curvature regularization and
  a Gaussian region term (`(F - c)^2 / s^2 + log s^2`, Zhu and Yuille 1996). The plain squared-distance term moved
  the boundary toward the phase with the larger spread.
- **Optional geodesic active contour** (`method="gac"`, Caselles et al. 1997) on the Di Zenzo gradient of the
  feature stack, starting from the Chan-Vese result.
- **Naming.** The inner phase is called white matter only when a declared stain rule holds on the 150 um-smoothed
  intensity: for YO, NN and LEC the inner phase must be dimmer by at least 0.5 robust SD; for MBP and SMI312 it
  must be brighter. Otherwise no white-matter surface is returned (`phi_wm = +inf`), and the inner phase is reported
  as an unnamed tissue class.

`regions.chan_vese` handles up to 2^n phases with n level sets; the pipeline uses two phases inside the tissue.

## Results

### Phantoms (accuracy, known truth)

`phantom.artifact_phantom`: a 16 x 128 x 128 curved cortex at level-5 spacing (82 x 116 x 82 um) with a white-matter
disk, a gray-matter ring 2.8 mm thick and background, with the artifacts added one at a time and all together:
strip seams (three steps of 0.15-0.25 log), a bias plane (0.5 and 0.3 log across the view), edge falloff (0.8 log
at the edge, 250 um), a tile block (+0.4 log over part of the background and tissue) and missing data (a corner and
a third of one plane). Parameters were set on seed 0; the table is the mean over seeds 1-3. Per-class recall and F1
are over voxels with data (`evaluate.protocol.classification`, source `synthetic`). "GM rim called WM" is the share
of true gray matter within 500 um of the pial surface labeled white matter: the edge artifact. "WM boundary" is the
mean symmetric distance between the white-matter level set and the true boundary. Variants: the old pipeline
(#172/#187); the new pipeline without normalization (robust z-score of the raw log counts); the new pipeline with
the intensity feature only; the default (Chan-Vese on the feature stack); Chan-Vese followed by a geodesic active
contour.

| artifacts | variant | balanced accuracy | MCC | recall bg / GM / WM | F1 bg / GM / WM | GM rim called WM | WM boundary (um) | WM found (seeds) | in-tissue contour edge-parallel |
|---|---|---|---|---|---|---|---|---|---|
| clean | old (#172/#187) | 0.99 | 0.99 | 1.00 / 0.98 / 0.99 | 1.00 / 0.98 / 0.99 | 0% | 132 | 3 of 3 | 13% |
| clean | new, no normalization | 0.95 | 0.95 | 1.00 / 0.85 / 1.00 | 1.00 / 0.92 / 0.96 | 0% | 537 | 3 of 3 | 0% |
| clean | new, intensity only | 0.98 | 0.97 | 1.00 / 0.96 / 0.97 | 1.00 / 0.95 / 0.97 | 0% | 204 | 3 of 3 | 0% |
| clean | new (Chan-Vese) | 0.95 | 0.95 | 1.00 / 0.86 / 1.00 | 1.00 / 0.92 / 0.96 | 0% | 531 | 3 of 3 | 0% |
| clean | new (Chan-Vese + GAC) | 0.94 | 0.94 | 1.00 / 0.82 / 1.00 | 1.00 / 0.90 / 0.95 | 0% | 637 | 3 of 3 | 0% |
| seams | old (#172/#187) | 0.97 | 0.95 | 1.00 / 0.94 / 0.96 | 0.99 / 0.94 / 0.96 | 0% | 312 | 3 of 3 | 17% |
| seams | new, no normalization | 0.95 | 0.95 | 0.99 / 0.86 / 1.00 | 1.00 / 0.92 / 0.96 | 0% | 598 | 3 of 3 | 0% |
| seams | new, intensity only | 0.98 | 0.97 | 1.00 / 0.96 / 0.97 | 1.00 / 0.95 / 0.97 | 0% | 207 | 3 of 3 | 0% |
| seams | new (Chan-Vese) | 0.95 | 0.95 | 1.00 / 0.86 / 1.00 | 1.00 / 0.92 / 0.96 | 0% | 533 | 3 of 3 | 0% |
| seams | new (Chan-Vese + GAC) | 0.94 | 0.94 | 1.00 / 0.82 / 1.00 | 1.00 / 0.90 / 0.95 | 0% | 640 | 3 of 3 | 0% |
| bias | old (#172/#187) | 0.95 | 0.94 | 1.00 / 0.91 / 0.95 | 0.99 / 0.91 / 0.95 | 3% | 441 | 3 of 3 | 16% |
| bias | new, no normalization | 0.95 | 0.94 | 1.00 / 0.84 / 1.00 | 1.00 / 0.91 / 0.95 | 0% | 726 | 3 of 3 | 0% |
| bias | new, intensity only | 0.98 | 0.97 | 1.00 / 0.96 / 0.97 | 1.00 / 0.95 / 0.97 | 0% | 202 | 3 of 3 | 0% |
| bias | new (Chan-Vese) | 0.95 | 0.95 | 1.00 / 0.86 / 1.00 | 1.00 / 0.92 / 0.96 | 0% | 532 | 3 of 3 | 0% |
| bias | new (Chan-Vese + GAC) | 0.94 | 0.94 | 1.00 / 0.82 / 1.00 | 1.00 / 0.90 / 0.95 | 0% | 640 | 3 of 3 | 0% |
| edge | old (#172/#187) | 0.95 | 0.95 | 1.00 / 0.87 / 0.99 | 0.99 / 0.92 / 0.96 | 70% | 796 | 3 of 3 | 36% |
| edge | new, no normalization | 0.96 | 0.95 | 1.00 / 0.87 / 1.00 | 1.00 / 0.93 / 0.97 | 0% | 488 | 3 of 3 | 0% |
| edge | new, intensity only | 0.98 | 0.97 | 1.00 / 0.95 / 0.98 | 1.00 / 0.96 / 0.98 | 0% | 164 | 3 of 3 | 0% |
| edge | new (Chan-Vese) | 0.96 | 0.96 | 1.00 / 0.88 / 1.00 | 1.00 / 0.94 / 0.97 | 0% | 490 | 3 of 3 | 0% |
| edge | new (Chan-Vese + GAC) | 0.95 | 0.94 | 1.00 / 0.84 / 1.00 | 1.00 / 0.91 / 0.95 | 0% | 597 | 3 of 3 | 0% |
| tiles | old (#172/#187) | 0.99 | 0.99 | 1.00 / 0.98 / 1.00 | 0.99 / 0.99 / 1.00 | 0% | 117 | 3 of 3 | 14% |
| tiles | new, no normalization | 0.97 | 0.97 | 1.00 / 0.91 / 1.00 | 1.00 / 0.95 / 0.97 | 0% | 439 | 3 of 3 | 0% |
| tiles | new, intensity only | 0.97 | 0.96 | 1.00 / 0.96 / 0.97 | 1.00 / 0.95 / 0.97 | 0% | 216 | 3 of 3 | 0% |
| tiles | new (Chan-Vese) | 0.96 | 0.95 | 1.00 / 0.87 / 1.00 | 1.00 / 0.93 / 0.96 | 0% | 532 | 3 of 3 | 0% |
| tiles | new (Chan-Vese + GAC) | 0.94 | 0.94 | 1.00 / 0.83 / 1.00 | 1.00 / 0.91 / 0.95 | 0% | 629 | 3 of 3 | 0% |
| nodata | old (#172/#187) | 0.96 | 0.93 | 1.00 / 0.99 / 0.88 | 0.94 / 0.98 / 0.94 | 0% | 921 | 3 of 3 | 33% |
| nodata | new, no normalization | 0.97 | 0.96 | 1.00 / 0.90 / 1.00 | 1.00 / 0.95 / 0.97 | 0% | 908 | 3 of 3 | 0% |
| nodata | new, intensity only | 0.98 | 0.96 | 1.00 / 1.00 / 0.93 | 1.00 / 0.95 / 0.96 | 0% | 949 | 3 of 3 | 0% |
| nodata | new (Chan-Vese) | 0.97 | 0.96 | 1.00 / 0.93 / 0.98 | 1.00 / 0.95 / 0.97 | 0% | 927 | 3 of 3 | 0% |
| nodata | new (Chan-Vese + GAC) | 0.95 | 0.94 | 1.00 / 0.91 / 0.95 | 1.00 / 0.91 / 0.95 | 0% | 1013 | 3 of 3 | 0% |
| all | old (#172/#187) | 0.91 | 0.85 | 1.00 / 0.91 / 0.81 | 0.94 / 0.88 / 0.87 | 21% | 1104 | 3 of 3 | 39% |
| all | new, no normalization | 0.94 | 0.92 | 0.98 / 0.91 / 0.93 | 0.99 / 0.89 / 0.94 | 0% | 1002 | 3 of 3 | 0% |
| all | new, intensity only | 0.98 | 0.96 | 1.00 / 1.00 / 0.94 | 1.00 / 0.95 / 0.97 | 0% | 942 | 3 of 3 | 0% |
| all | new (Chan-Vese) | 0.96 | 0.93 | 1.00 / 1.00 / 0.89 | 1.00 / 0.92 / 0.94 | 0% | 1022 | 3 of 3 | 0% |
| all | new (Chan-Vese + GAC) | 0.95 | 0.91 | 1.00 / 1.00 / 0.85 | 1.00 / 0.89 / 0.92 | 0% | 1172 | 3 of 3 | 0% |

- **The edge artifact is gone.** With edge falloff, the old pipeline labels 70% of the gray-matter rim as white
  matter (21% with all artifacts); the new pipeline labels none of it, with or without normalization (the edge
  band and nesting alone prevent it).
- **With all artifacts**, balanced accuracy goes from 0.91 (old) to 0.96 (default) and 0.98 (intensity only); MCC
  from 0.85 to 0.93 and 0.96. White-matter recall goes from 0.81 to 0.89 and 0.94.
- **On clean phantoms the old pipeline is more accurate** (0.99 against 0.95 for the default). The default feature
  stack moves the white-matter boundary about 0.4 mm into gray matter (gray-matter recall 0.86; boundary 531 um
  against 132 um). These phantoms have no texture, so variance and coherence add only noise to the region term.
  The intensity-only variant is within 0.01 of the old pipeline on clean phantoms (boundary 204 um) and the most
  accurate under every artifact. The geodesic active contour does not help on these phantoms.
- **Missing data** inflates the boundary distances of all variants (900-1000 um): the no-data plane and corner add
  boundary that the truth does not have.

![artifact phantom, seed 1: log counts, normalized, truth, old, new](figures/levelsets/pipeline-phantom.png)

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
| 0032-sulci-0-L6 | features | 25% | 13% (12%) | 3% |
| 0032-sulci-0-L6 | evolved | 38% | 10% (10%) | 2% |
| 0032-cortex-0-L6 | raw | 55% | 9% (9%) | 3% |
| 0032-cortex-0-L6 | normalized | 32% | 9% (9%) | 5% |
| 0032-cortex-0-L6 | features | 41% | 9% (9%) | 6% |
| 0032-cortex-0-L6 | evolved | 41% | 6% (7%) | 3% |
| 0032-cortex-0-L5 | raw | 50% | 3% (4%) | 6% |
| 0032-cortex-0-L5 | normalized | 27% | 5% (6%) | 10% |
| 0032-cortex-0-L5 | features | 10% | 6% (6%) | 5% |
| 0032-cortex-0-L5 | evolved | 0% | 3% (4%) | 4% |
| 0031-white_matter-0-L5 | raw | 44% | 6% (6%) | 7% |
| 0031-white_matter-0-L5 | normalized | 28% | 8% (8%) | 13% |
| 0031-white_matter-0-L5 | features | 13% | 8% (9%) | 8% |
| 0031-white_matter-0-L5 | evolved | 0% | 8% (7%) | 3% |
| 0030-white_matter-0-L6 | raw | 51% | 7% (9%) | 5% |
| 0030-white_matter-0-L6 | normalized | 34% | 9% (10%) | 4% |
| 0030-white_matter-0-L6 | features | 26% | 14% (14%) | 6% |
| 0030-white_matter-0-L6 | evolved | 27% | 9% (10%) | 1% |

- **Normalization roughly halves the edge-parallel share** of the in-tissue split (from 44-55% to 27-34%) in every
  view. Evolution brings it to 0% at level 5 and to 27-41% at level 6. At level 5 that is partly by construction:
  the 300 um band is 3.7 voxels wide, so no in-tissue contour can be within 2 voxels of the edge. At level 6 the
  band is 1.5 voxels and the share is a real measurement; it remains well above zero in the YO views (38% and 41%).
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

A and B are both cortex; there should be no class boundary at B other than the tissue edge. A point passes when
neither A nor B is labeled white matter, A is tissue, and B is more than 2 voxels from any in-tissue class boundary
(plane 8). The old pipeline is scored with the same test on its white-matter level set.

| view | white matter named | naming effect (inner - outer, robust SD) | A: new / old | B: new / old | B in band | A/B check: new / old |
|---|---|---|---|---|---|---|
| 0032-sulci-0-L6 | no | 0.05 | tissue (inner phase, not named) / cortex | outside / outside | False | pass / fail |
| 0032-cortex-0-L6 | no | 0.35 | cortex / cortex | outside / outside | False | pass / pass |
| 0032-cortex-0-L5 | white_matter | -0.83 | cortex / cortex | cortex / cortex | False | fail / fail |
| 0031-white_matter-0-L5 | white_matter | -0.90 | - | - | - | - |
| 0030-white_matter-0-L6 | no | 0.21 | - | - | - | - |

- **Views a and b pass with the new pipeline.** View a fails with the old one: its white-matter boundary is 181 um
  from B (less than a voxel). No white matter is named in either view (the inner phase is not dimmer than the outer
  one by 0.5 robust SD), so the YO in-tissue split is reported as an unnamed class, not as gray and white matter.
- **View c fails with both pipelines.** At level 5, B lies next to a thin dark notch (it appears as a sulcus or a
  vessel) that the tissue mask fills, so B is 300 um inside the tissue rather than at its edge, just outside the edge
  band. A dim region below B forms the inner phase, and its boundary passes 35 um from B. At level 5 the stain rule
  names that region white matter (effect -0.83); at level 6, at the same place, it does not (+0.35). Neither A nor
  B is called white matter, so the failure is the boundary at B, not the labels. A sensitivity run with a 600 um
  band moves that boundary 335 um from B and passes, but only by excluding more tissue from any decision, so it was
  not adopted.

### White-matter cross-check against myelin and axon stains (not ground truth)

Slab 156 has only YO, NN and LEC, so there is no same-slab myelin stain. The cross-check uses subject mEhm, sample
112O6R8, session 20220923h14m06s10, which has YO, MBP (myelin) and SMI312 (axons) in the same session and frame
(level 5, 78 x 111 x 78 um; the middle 16 planes of the extent all three stains cover, 64 x 345 voxels in plane).
Each reference stain is normalized like YO, and its 150 um-smoothed intensity is split by Otsu inside the YO
tissue: bright = white matter. That reference is itself a rule, so the numbers are agreement with another contrast
(source `program`), not accuracy. Voxels in the edge band are left out. The reference calls 72% (MBP) and 70%
(SMI312) of these voxels white matter, so a call of all white matter would have balanced accuracy 0.5 and MCC 0.

| reference | call | balanced accuracy | MCC | cortex recall / precision | white matter recall / precision |
|---|---|---|---|---|---|
| MBP | new, white matter as named | 0.50 | 0.00 | 1.00 / 0.29 | 0.00 / - |
| MBP | new inner phase (named or not) | 0.77 | 0.50 | 0.73 / 0.59 | 0.80 / 0.88 |
| MBP | old (#172/#187) | 0.34 | -0.32 | 0.48 / 0.19 | 0.19 / 0.48 |
| SMI312 | new, white matter as named | 0.50 | 0.00 | 1.00 / 0.30 | 0.00 / - |
| SMI312 | new inner phase (named or not) | 0.67 | 0.32 | 0.59 / 0.51 | 0.75 / 0.81 |
| SMI312 | old (#172/#187) | 0.42 | -0.15 | 0.61 / 0.26 | 0.24 / 0.59 |

- **The old rule disagrees with myelin** (MCC -0.32 against MBP, -0.15 against SMI312): the region it calls white
  matter (the dimmer YO class) is mostly where the myelin stain is dim.
- **The new in-tissue split agrees with myelin** (MCC 0.50 against MBP, 0.32 against SMI312) when its inner phase is
  read as white matter. But that phase is not dimmer in YO (effect -0.06 robust SD), so the declared YO rule does
  not name it, and the pipeline reports no white matter here. Naming it would mean changing the YO rule after
  seeing this cross-check, on one slab; that was not done.
- The YO rule ("white matter is dimmer") therefore has no support here, which agrees with the annotator's call on
  slab 156. Whether YO white matter is ever separable by intensity at these levels is open.

![cross-check: YO with the new in-tissue boundary (cyan) and the old white-matter boundary (yellow), MBP and SMI312 with their bright split (magenta)](figures/levelsets/pipeline-mbp-crosscheck.png)

## Limits

- **No truth on real data.** The phantoms measure accuracy on synthetic images only. The A/B check is one
  annotator's call on three views of one slab. The MBP/SMI312 check uses a different slab (mEhm 112O6R8), because
  slab 156 has only YO, NN and LEC; its reference is itself an Otsu split of the myelin/axon stain. It is a
  cross-check, not ground truth.
- **The phantoms have no texture.** On them, variance and coherence are noise. The feature stack therefore costs
  accuracy there (the white-matter boundary moves about 0.4 mm into gray matter on clean phantoms), and the phantoms
  cannot show whether texture features help on real tissue.
- **The edge correction flattens a possible layer I** and part of any real superficial-to-deep gradient (stage 1).
- **The edge band is a blind zone.** Nothing inside it gets a class. At level 5 the band is 3.7 voxels wide, so an
  in-tissue contour cannot be within 2 voxels of the tissue edge there. The edge-parallel shares of the evolved
  contour at level 5 are low partly by construction.
- **Tile detection** needs straight steps at least 24 positions long, and it finds only steps that differ from the
  local level by 6 standard errors and 0.05 log. On the phantoms a residual of 0.1-0.3 log remains inside the block
  when all artifacts are combined. In real views the record lists each step found. Not every step found is a tile:
  a step at x = 114 in view b (-1.18 log) is unverified.
- **White-matter naming is a rule**, and it is not stable across levels (view c names white matter at level 5 at
  the same place where level 6 does not). The bias field is unverified on real views.
- **The bank views are 16 planes.** The z extent is too short for the cortex's third dimension, as in LEVELSETS.md.

## Reproduce

```bash
# on ORCD, in sbatch; M = bank manifest.csv.gz, B = bank directory
python -m hwseg.levelsets pipeline-phantom --out $OUT/phantom              # old vs new, seeds 1-3 (about 20 min)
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
