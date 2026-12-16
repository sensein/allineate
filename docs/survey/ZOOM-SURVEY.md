# Zoom and content survey of the snapshot bank (issue #9)

This survey asks how image statistics in DANDI 000108 change with zoom level and with tissue content, and what that
means for a scale-adaptive model (#13). It uses snapshot bank v1 (#8): 3234 views (16 x 128 x 128 voxels of log(I+1)),
with zoom stacks at levels 0-6, 15 stains and 7 heuristic tissue types.

- Code: `src/hwseg/zoomstats.py` (per-view statistics and cluster bootstrap) and `scripts/zoom_survey.py` (the `stats`
  and `summarize` steps). Tests are in `tests/test_zoomstats.py`.
- Outputs: `per_view.csv.gz` and `summary.json` (all tables, with CIs) are under `$HWSEG_WORK/issue9/out/` on ORCD. The
  figures are in `docs/survey/figs/`.

## How to read the numbers

- **Model-facing numbers come from the train split only** (2940 views, 30 acquisitions; checked with
  `assert_train_only`). The held-out subject (donor SChmi53) and the held-out slab (MITU01 slab 156) are reported on
  their own, never pooled with train.
- **Uncertainty.** Each estimate is the median over views. Its 95 % CI comes from resampling whole acquisitions, not
  views (`cluster_bootstrap`). For YO, NN and LEC that is 6 train acquisitions per stain. Donors would be the more
  honest unit, but there are too few of them: NN and LEC train data come from one donor (MITU01), YO from two (MITU01
  and mEhm). The CIs therefore cover variation between acquisitions, not between people.
- **Minor stains** (12 stains, one acquisition each) are pooled into a single "minor" group of 12 acquisitions. No
  per-stain conclusion is drawn for them.
- **Labels are heuristics.** The tissue types are Otsu, distance and top-hat rules on a ~100 um grid. Every "tissue"
  result describes those rules, not anatomy, and the probe below can only show agreement with them, which is not
  validation.
- **Units.** Intensities are in log(I+1) units, as stored in the bank. A difference of 1.0 is a factor of e in linear
  intensity. Noise is in the same units, so it is roughly the relative noise of the linear signal.
- **Level is not a fixed voxel size.** Level 0 is 2.3-2.6 um in z and x and 3.2-3.6 um in y, except for the 15x subject
  (U01hm15x, one YO acquisition in train plus minor stains), which starts at 0.34 um. The figures put voxel size in um on
  the x axis, and "4x" and "15x" below refer to these two native resolutions.

### Statistics

All are computed per view in `zoomstats.view_stats`.

| quantity | definition |
|---|---|
| intensity | coverage, quantiles of log intensity, dynamic range (p99 - p1), RMS contrast, Michelson contrast (linear p1/p99), peak excess (p99.9 - p50) |
| noise | Immerkaer Laplacian estimator per z plane (median over planes); SNR = signal std / noise |
| feature size | noise-corrected autocorrelation length (1/e) along z, y and x, in voxels and in um; anisotropy as ratios of the lengths in um |
| blob scale | argmax over sigma = 1-16 voxels of the scale-normalised in-plane LoG energy. For Gaussian blobs of std b it peaks at sqrt(2) b, and it is flat for a scale-free 1/f^2 texture |
| spectrum | slope of the radially averaged in-plane power spectrum between 0.05 and 0.35 cycles per voxel |
| object density | bright LoG maxima above 5x the noise-only response, at a cell scale (r = 5 um; only where that is at least 0.7 voxel) and at a fixed 2-voxel scale |

The window is 128 voxels in-plane and 16 in z. Lengths near half the window (about 16 voxels in-plane, 8 in z) and blob
scales of 16 voxels are therefore censored: the structure is at least that large. This affects most views at levels 3
and above.

## Findings

### 1. There are two regimes, with a break at a voxel size of about 10-20 um

![feature size vs voxel size](figs/fig1_scale.png)

*Cortex and white-matter views, train split. Bands are 95 % acquisition-bootstrap CIs. Dashed line: the single
15x YO acquisition (no CI).*

- **Cell-texture regime (4x levels 0-2, 2.4-10 um).** Feature sizes are roughly fixed in physical units. In YO cortex
  the x autocorrelation length is 10.7, 11.9 and 16.1 um at levels 0, 1 and 2. Its size in voxels therefore shrinks
  (4.6, 2.5, 1.8 voxels) until it reaches the voxel floor, and the LoG blob scale goes from 2.8 to 1 voxel. The 15x
  acquisition shows the same fixed size more clearly: about 13-30 um from 1.4 to 22 um voxels, so 10 voxels at level 2
  and 1.4 voxels at level 6.
- **Tissue-architecture regime (4x levels 3-6, 20-164 um).** The views are dominated by structure as large as the
  window: cortical bands, grey/white boundaries and the tissue edge. The autocorrelation length jumps to about 14-17
  voxels, which is window-limited, and the LoG energy peaks at the largest scale tested. The spectral slope steepens to
  about -3 to -3.6 at levels 5-6 (for example, NN cortex -1.4 at level 0 and -3.6 at level 5).
- **Pooled log-log slope** of feature size in um against voxel size, over cortex and white matter:
  - autocorrelation length x: 1.35 [1.20, 1.51] for YO, 1.47 [1.29, 1.67] for NN, 1.43 [1.32, 1.56] for LEC, and
    1.15 [1.07, 1.24] for the minor stains;
  - blob scale: 1.43-1.51.

  A slope of 0 would mean a fixed physical size and a slope of 1 a fixed size in voxels. A slope above 1 is neither: it
  is the jump from one regime to the other, not one power law. Per tissue (main stains, 4x), the slope is lowest for
  vessels (1.15-1.35) and highest for empty views (1.9), whose coarse windows take in the tissue edge.
- **Level index is not voxel size, and voxel size is not appearance.** At matched voxel size, the 15x acquisition (YO,
  levels 3-6) and the 4x YO acquisitions (levels 0-3) differ:
  - median log intensity is 3.1 for 15x against 6.4 for 4x;
  - at about 2.6 um, SNR is 9.3 against 4.0 and the autocorrelation length is 6.8 against 4.4 voxels;
  - at about 20 um, the blob scale is 26 um against 372 um.

  This comparison mixes optics (a pooled 15x level against native 4x optics), specimen, region and exposure, and the
  15x side is a single acquisition. It shows that neither the level index nor the voxel size alone predicts what a view
  looks like.
- **Anisotropy.** y voxels are 1.4x larger than x voxels. The y/x ratio of autocorrelation lengths in um is about 1.1-1.4
  inside tissue, so y is somewhat under-resolved in voxel terms. The z/x ratio (0.15-0.85) is not reliable, because z
  has only 16 planes and its autocorrelation length is censored at levels 2 and above.

### 2. Intensity, contrast and noise shift with zoom differently in each tissue

![intensity and noise vs voxel size](figs/fig2_intensity_noise.png)

*YO, NN and LEC, 4x acquisitions, train split; median per level and tissue (CIs in `summary.json`).*

- **Median intensity is nearly constant across levels 0-4** within a tissue. For example, NN cortex stays at 6.2-6.3 from
  level 0 to level 4. It falls only at levels 5-6, where 21 mm windows mix tissue with background. Tissue sets the level
  (main stains: cortex about 6.2-7.0, white matter about 4.8-6.1, empty about 1.6-2.3).
- **Dynamic range and contrast grow with zoom-out.** p99 - p1 is 0.7-1.3 log units at level 0 and about 5 at level 6:
  coarse windows hold several tissue types, while fine windows hold one tissue plus cell texture.
- **Noise falls and SNR rises by one to two orders of magnitude.** Noise in tissue drops from 0.06-0.3 at level 0 to
  about 0.02 at levels 3 and above, and SNR rises from about 1-3 to 50-100. Noise falls more slowly than white noise would
  under 2x2x2 mean pooling (about 2.8x per level) and levels off at about 0.02. That points to correlated noise or
  striping, and to texture leaking into the estimator.
- **Mean pooling loses peaks.** Within a zoom stack, the peak excess (p99.9 - p50) drops by 0.12 [0.06, 0.16] log units
  at level 1 and 0.10 [0.02, 0.18] at level 2, and the dynamic range is 0.77 [0.69, 0.90] of its level-0 value at level
  1. Cell-scale peaks are averaged away once cells become sub-voxel. From level 4 on, both rise again as the window takes
  in boundaries. The cell-scale detector cannot run at 4x levels 2 and above, because a 5 um radius is under 0.7 voxel
  there.

### 3. Acquisition, not level, is the main nuisance in intensity

![per-acquisition intensity](figs/fig3_acq_intensity.png)

*Median log intensity of cortex and white-matter views per acquisition, train split. Colours: YO blue, NN orange, LEC
green, minor stains grey.*

- Variance shares of view median intensity (views with coverage above 0.5, train split):
  - main stains (18 acquisitions): tissue 0.43, acquisition 0.21, level 0.03-0.04, residual 0.33;
  - all stains (30 acquisitions): tissue 0.38, acquisition 0.26-0.27, level 0.02.

  The shares are about the same whichever factor goes in first.
- Within one stain, cortex medians span about 2-3 log units across acquisitions (a factor of 7-20 in linear intensity).
- **Held-out donor** (SChmi53; one view per stratum, so read this qualitatively):
  - NN and LEC median intensity is 0.7-1.5 log units lower than train, often outside the train acquisition CI, and SNR at
    level 0 is about half of train;
  - YO is higher: cortex at level 0 is 8.7 against 6.9 [4.7, 7.4].

  The held-out slab (same donor as train) mostly falls inside the train CIs. A new donor shifts intensity by more than
  the spread between train acquisitions, so normalization and intensity augmentation have to cover at least that.

### 4. Probe on view-level features: normalization and scale conditioning

This is a cheap check, not a model. A softmax probe predicts the 7 heuristic tissue types from view-level features:

- **raw**: absolute intensity quantiles and coverage;
- **acq**: quantiles minus the acquisition's median view intensity (per-slab normalization), plus scale-free texture
  (LoG energy profile, autocorrelation lengths in voxels, spectral slope, SNR);
- **view**: quantile shape only (per-view standardization, close to rank normalization), plus the same texture features.

Each set is also run with log2 voxel size added (+vox). It uses leave-one-acquisition-out CV on train. Balanced accuracy
has a 95 % CI over acquisitions, and chance is 0.14.

![probe](figs/fig4_probe.png)

| train levels -> test levels | raw | raw+vox | acq | acq+vox | view | view+vox |
|---|---|---|---|---|---|---|
| all -> all | 0.29 [0.27, 0.32] | 0.31 [0.28, 0.34] | **0.40 [0.38, 0.42]** | **0.40 [0.38, 0.42]** | 0.27 [0.25, 0.29] | 0.28 [0.26, 0.30] |
| coarse (4-6) -> fine (0-2) | 0.29 [0.25, 0.32] | 0.28 [0.25, 0.31] | **0.33 [0.31, 0.36]** | **0.33 [0.31, 0.35]** | 0.16 [0.14, 0.18] | 0.17 [0.14, 0.19] |
| fine (0-2) -> coarse (4-6) | 0.22 [0.20, 0.23] | 0.21 [0.19, 0.23] | 0.22 [0.19, 0.24] | 0.21 [0.19, 0.23] | 0.16 [0.14, 0.17] | 0.16 [0.15, 0.18] |

Held out, trained on all train views. These are point estimates on 147 views and 3 acquisitions each, with no CI:

| set | raw | raw+vox | acq | acq+vox | view | view+vox |
|---|---|---|---|---|---|---|
| held-out subject | 0.27 | 0.22 | 0.37 | 0.47 | 0.31 | 0.29 |
| held-out slab | 0.35 | 0.36 | 0.44 | 0.44 | 0.23 | 0.20 |

- **Per-acquisition normalization beats both raw and per-view normalization** in CV (0.40 against 0.29 and 0.27) and on
  both held-out sets. Per-view standardization throws away the absolute-intensity cue that separates tissue types. That
  cue is partly circular, because the heuristic labels are themselves intensity thresholds, but the variance shares in
  section 3 make the same point without labels.
- **Cross-scale transfer is poor, and asymmetric.** Fine-to-coarse transfer is near 0.22 for every feature set. This
  matches section 1: windows at 2-10 um hold cell texture, not the tissue-scale context the labels are defined on.
  Training on all levels is clearly better than either direction of transfer.
- **A voxel-size input adds nothing measurable** to these view-level features in CV (every +vox CI overlaps its
  counterpart). The one gain (held-out subject, acq 0.37 to 0.47) is a single number. The case for scale conditioning
  rests on the statistics in sections 1 and 2, not on this probe. #13 should test it as an ablation, not assume it.
- Absolute accuracy is low because these are 25 summary numbers per view. The probe ranks input transforms, and is not
  an estimate of what a U-Net can do.

## Recommendation for #13 (scale-adaptive model)

| design choice | recommendation | evidence | alternatives (and when to prefer them) |
|---|---|---|---|
| **Input normalization** | Robust per-acquisition (per-slab) normalization of log intensity: subtract the slab's median tissue intensity and divide by a robust slab-level scale (for example p95 - p5 of tissue voxels), computed once per slab at a coarse level. Do not standardize per view. | Acquisition explains 21-27 % of view intensity variance, level 2-4 %; per-acquisition normalization gives the best probe (0.40 against 0.29 raw and 0.27 per-view); the held-out donor shifts intensity by 0.7-1.5 log units. | Rank normalization (the pilot front end) as a second input channel or an ablation: it is exactly invariant to monotone maps, but on its own it discards tissue-level intensity (probe 0.16-0.28). Prefer it if label-free tasks (cells and vessels within one tissue) dominate. |
| **Intensity augmentation** | In the log domain: additive shift of at least ±1.5, multiplicative scale 0.7-1.4, gamma, and noise with sigma 0.02-0.3 tied to level (fine levels noisier). | Held-out donor shift (about 1.5 log units); noise falls from 0.06-0.3 to about 0.02 across levels. | An estimated per-view noise level as a conditioning input, if augmentation alone does not close the gap between fine and coarse levels. |
| **Scale conditioning** | Give per-axis log2 voxel size (z, y, x) to every stage through FiLM, which costs very little. Train with random level choice across 0-6 and both native resolutions (4x and 15x). | The regime break at 10-20 um, so one network sees two kinds of image; y is 1.4x coarser than x; the level index differs from um between 4x and 15x; matched-um views still differ. | No conditioning (a pure C2 baseline with level randomization) is the control. The probe saw no gain from a voxel-size feature, so the #13 report must include the ablation with conditioning off. |
| **Multi-level input** | Feed the target level L plus the same centre at L+2 (4x coarser, upsampled and cropped), especially when L is 0-2. | Fine windows (at most 10 um) contain only cell texture: autocorrelation length 2-5 voxels, LoG scale 1-3 voxels. Tissue-scale structure lives at 20 um and above; fine-to-coarse probe transfer is 0.22 against 0.33 coarse-to-fine. | A hierarchical 3-D transformer with spatially reduced attention can reach the same context from one large crop. It is the second candidate, and should be preferred if browser memory allows a larger crop than two levels. |
| **Receptive field** | Cell and vessel heads: about 30-50 um physically (3-5 voxels at level 0, so 3^3 kernels and 2-3 stages). Tissue and layer heads: at least about 1 mm physically, which means at least the full 128-voxel window at level 3 or a level-L+2 context; at level 0 that is about 400 voxels, more than any crop, so it must come from the coarse input. | Cell features are 10-25 um; tissue structure is window-limited (autocorrelation length about 15 voxels, equal to the window) from 20 um voxels on; the spectral slope reaches -3 to -3.6 at levels 5-6. | Dilated convolutions or a global pooling token in place of the second level. |
| **z handling** | Isotropic z/x voxels with anisotropic y: use per-axis voxel sizes, not one scale number. Keep at least 16 z planes. Measure z structure on a deeper bank before choosing z kernels. | aniso_yx 1.1-1.4; the z autocorrelation length is censored at 8 voxels from level 2 on. | Anisotropic first kernels (1x3x3) if a deeper bank shows z structure is much smaller than x. |
| **Pyramid for small objects** | Restrict cell and blob tasks to voxel sizes of 5 um or less (4x levels 0-1, 15x levels 0-3), and predict density rather than instances at coarser levels. | Mean pooling loses 0.1 log units of peak excess and 23 % of dynamic range by level 1; a 5 um radius is under 0.7 voxel from 4x level 2 on. | A max-pooled (or p99-pooled) pyramid channel would keep peaks at coarse levels. It needs a pyramid rebuild, so it is only worth it if coarse cell density turns out to be needed. |

**Candidates.** Train candidate 2 (scale-conditioned multi-resolution input, FiLM on voxel size, levels L and L+2) as
the primary #13 model. Train the hierarchical transformer second, with the same normalization and conditioning so the
comparison isolates the architecture. Keep C2 (3-D U-Net with domain randomization) as the control, using the
augmentation ranges above. Do not use per-view rank normalization as the default input; keep it only as an ablation.

## Limitations and what is not done

- **Too few donors and acquisitions.** There are 6 train acquisitions per main stain from 1-2 donors, the minor stains
  have one acquisition each, and the 15x comparison rests on one YO acquisition. The CIs cover variation between
  acquisitions only.
- **Heuristic labels.** All tissue strata and the probe target are rule-based. Agreement between the probe and the rules
  is consistency, not validation; real validation needs viewer annotations (D3/D4).
- **Window-limited statistics.** Sizes at levels 3 and above, and z sizes at levels 2 and above, are censored by the
  128x128x16 window.
- **Simple noise estimator.** Immerkaer's estimator overestimates noise in textured tissue; no read-noise or Poisson
  model was fitted.
- **Experiments in the issue plan that were not run:**
  - small U-Nets per level;
  - a blob-presence probe;
  - inference cost in the browser;
  - strip-banding statistics (the seam tissue type is included in all tables, but there is no dedicated banding
    metric).

  These belong to #13 and C5/C6.
- **Deliverable path.** Issue #9 names `docs/models/ARCHITECTURE_SURVEY.md`; this write-up is at
  `docs/survey/ZOOM-SURVEY.md`, as the task brief requested.

## Reproduce

```bash
python scripts/zoom_survey.py stats --bank $HWSEG_WORK/snapshot-bank/v1 --out $HWSEG_WORK/issue9/out --workers 16
python scripts/zoom_survey.py summarize --out $HWSEG_WORK/issue9/out --figs docs/survey/figs
```

The `stats` step takes about one minute on 16 cores and the `summarize` step about one minute; we ran both as Slurm jobs.
Both steps are deterministic: the bootstrap seeds are fixed.
