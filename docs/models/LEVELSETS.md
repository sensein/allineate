# Level sets and laminar depth for tissue and layers (issue #156)

> The programs that made these numbers (the benchmark, its figures, and its command line) left with the snapshot bank and are no longer in this repository. They are in its
> [history up to commit `0897a222`](https://github.com/sensein/allineate/tree/0897a222972931e7e2b89e2909b82ee2ffa35f4a/src/allineate/levelsets), and the commands below work there.
> The level sets themselves are in `src/allineate/levelsets/`.

> The pictures this page speaks of are no longer in the repository (#646, December 2026).

Part of the modeling plan (#160), evaluated on the use-case benchmark (#155, [USE-CASES.md](https://github.com/sensein/anyzoom/blob/main/docs/checks-use-cases.md)). A proof
of concept: tissue and white-matter probabilities become level sets (pial and white-matter boundaries), and the
gray matter between them gets a cortical depth (equidistant and equivolume) and discrete layers. The method is scored
for accuracy on curved-cortex phantoms with known equivolume layers, and for consistency against the current heads
on the #155 held-out views at bank levels 3-6. LAYNII and CBS Tools (the Java code behind nighres) were built from
source and run on the same inputs. Code: `src/allineate/levelsets/` (CLI `python -m allineate.levelsets`), build and run
scripts in `pipelines/levelsets/`, tests in `tests/test_levelsets.py`.

## Tools: inputs and fit to 000108

All of them come from MRI. None of them reads intensities in the layering step: they take boundaries (level sets or a
rim label map) and return depth. The parts that do read intensities (MGDM, CRUISE's tissue classification) are
built around MRI contrasts and atlases and do not transfer to light-sheet stains.

| tool | what it needs | what it gives | assumptions that matter for 000108 | build here |
|---|---|---|---|---|
| **LAYNII** `LN2_LAYERS` (Huber et al., NeuroImage 2021; BSD-3-Clause) | a *rim* NIfTI: 1 = outer boundary (CSF side of the pial surface), 2 = inner boundary (white-matter side), 3 = gray matter; voxel sizes from the header | equidistant and equivolume metric (0-1) and layers; optional curvature, thickness, columns | distances run inside the gray matter from the two rims, so the gray matter must be bounded by both. A box cut through the cortex leaves gray matter open at the box faces, and the result there is undefined. Tuned for MRI voxels in mm (0.2-0.8 mm); with micrometer header values its equivolume result moved on the phantoms (0.056 to 0.095 mean error), so the adapter writes voxel sizes in units of the smallest voxel. `LN2_RIMIFY` makes a rim from a segmentation. | `make LN2_LAYERS LN2_RIMIFY` (C++; the whole tool build, JDK download included, took 14 s) |
| **nighres** (Huntenburg, Steele and Bazin, GigaScience 2018; Apache-2.0) | NIfTI volumes; `probability_to_levelset` (a probability map), `volumetric_layering` (inner and outer level sets), `cruise_cortex_extraction` (white-matter, gray-matter and CSF probabilities plus an initial white-matter mask), `profile_sampling`, MGDM (MP2RAGE or T1/T2 contrasts and an atlas) | level sets, continuous depth, layers, layer surfaces, intensity profiles along depth | Python over Java through JCC; voxel-based distances that assume isotropic voxels; MGDM's priors are MRI atlases; topology correction uses lookup tables in the package | the JCC wrapper was not built: JCC is not on GitHub (Apache's source tree or a PyPI source package only), and the rule here is to clone sources. Instead the CBS Tools classes that `volumetric_layering` calls were compiled with `javac` (a Temurin 17 JDK fetched for the build) and called through a 50-line Java driver (`pipelines/levelsets/cbstools/LayeringDriver.java`) that passes the same arrays and parameters nighres passes |
| **CBS Tools** (`cbstools-public`; Bazin et al.; CC BY-SA 4.0 with extra permissions, see below) | as nighres (the same Java classes: `LaminarVolumetricLayering`, `SurfaceProbabilityToLevelset`, CRUISE, MGDM) | as nighres | volume-preserving layering of Waehnert et al. (NeuroImage 2014), evolving layer surfaces with a curvature model; isotropic voxels assumed | compiled from source with `javac` (seconds); only the layering class is used here |
| **cerebellar-cortex** (Priovoulos, Bazin et al., PNAS 2026) | per-dataset scripts over nighres: denoising, MNI coregistration, fuzzy c-means tissue classes, recursive ridge diffusion (thin folia and sulci), competing probability diffusion, topology correction, CRUISE, level set to mesh; post-mortem variants with `stack_intensity_regularisation` for sectioned data | cerebellar surfaces at ultra-high resolution | MRI and post-mortem MRI or blockface contrasts; the ridge filter and the probability diffusion are generic and would apply to light-sheet probability maps | read, not run: the bank has no cerebellum stratum, and its scripts need the full nighres Python layer |

**000108 voxel sizes and stains.** At bank levels 3-6 the held-out views have in-plane voxels of 18-164 um (z) by
26-232 um (y), fields of view of 2.4-21 mm (x) by 3.3-30 mm (y), and 16 planes, so 0.3-2.6 mm along z. A human
cortex is about 2-4 mm thick, so a view at level 3-4 holds part of a cortical column and a view at level 5-6 holds
whole columns in-plane but only 16 planes across them. The y voxel is 1.41 times the x and z voxels at every level,
so the grid is anisotropic: LAYNII uses the header's voxel sizes, CBS Tools does not. Stains matter only through the
probabilities: tissue against background is stain-agnostic (the U-Net tissue head), but the gray/white split used
here (the bank rule: dimmer than the Otsu split of the 300 um-smoothed intensity = white matter) holds for nuclear and
neuronal stains (YO, NN) and plausibly for lectin (LEC, vessel density), and is inverted for myelin and axon stains
(MBP, SMI312), where white matter is brighter. Gray/white numbers below use YO, NN and LEC only.

**Licences, as checked in each repository at the pinned commit.** LAYNII: BSD-3-Clause (`LICENSE`; GitHub reports
BSD-3-Clause). nighres: Apache-2.0 (`LICENSE`; GitHub reports Apache-2.0). CBS Tools (`cbstools-public`): its
`LICENSE.md` says the software is copyright 2016 Max Planck Institute for Human Cognitive and Brain Sciences and
licensed under CC BY-SA 4.0, with added permission to use, copy, distribute and modify it provided copyright notices
are kept and modifications are attributed; GitHub reports no recognized licence (NOASSERTION). It is not Apache-2.0
(that is nighres, which wraps it). Its `lib/` holds Apache Commons Math 3 (Apache-2.0) and a Jama build (its licence was not checked here). Nothing from these
projects is committed here: they are cloned and built by `pipelines/levelsets/build_tools.sh`, and the Java driver
in this repository is original code that calls the CBS Tools class at run time (its header names the project,
commit and licence).

**Pinned builds** (`build_tools.sh` checks out these commits and fails if it cannot): LAYNII
`aaef98b9510a8d574a26f9368e2b4a50ddd05928`, cbstools-public `dd77c75cb89c7c49b0598e6b3099d7214b568e37`, nighres
`4ab885623863a8a92b1ab250b5b0605721c445e4` (only its file list of CBS Tools sources is used); read only:
cerebellar-cortex `e7c408b00a3b7f2838a00d853215e9204eb30a4a`. JDK: Eclipse Temurin 17.0.21.1+2 (Linux x64), SHA-256
`0b0ac5eab6db6abaec68c9913bcddb31321e5da411c45073d520d9c125e6f7b4`, verified before unpacking.

## Method (`allineate.levelsets`)

Volumes are (z, y, x) with voxel sizes in micrometers. A level set is a signed distance in micrometers, negative
inside: `phi_pial` inside the tissue, `phi_wm` inside the white matter. Depth is 0 at the pial boundary and 1 at the
white-matter boundary, and is defined only in the gray matter and only when both boundaries are in the volume.

1. **Probability to level set** (`core.probability_to_levelset`): every pair of axis neighbours that straddles
   p = 0.5 contributes the linearly interpolated crossing point; each voxel gets its distance to the nearest point
   (k-d tree). On the phantoms the boundary error is 0.07-0.10 voxel (0.4 voxel with a binary distance transform).
2. **Evolution** (`core.evolve`): 20 explicit steps of `phi_t = -(2p - 1)|grad phi| + 0.2 kappa |grad phi|`
   (region force plus mean-curvature smoothing), re-initialized every 5 steps. Missing voxels of masked cases start
   from the probability interpolated from the observed voxels on both sides (normalized Gaussian interpolation) and
   carry p = 0.5, so only curvature moves the boundary there (gap fill).
3. **White matter** (`depth.wm_probability`): the bank's gray/white rule made soft (a logistic of a quarter of the
   robust half-range), times P(tissue); level set as in 1-2, then **nested** inside the tissue
   (`phi_wm >= phi_pial`, CRUISE's constraint).
4. **Depth.** Equidistant: `d_pial / (d_pial + d_wm)` with Euclidean distances. Equivolume (`core.depth_equivolume`):
   a parallel-surface model of the column. With the pial surface's principal curvatures at the column's foot, the
   area element at distance t inward is `1 - 2 H t + K t^2`, so the volume from the surface to depth t is
   `t - H t^2 + K t^3 / 3`, and the equivolume depth is that volume over the column's (Bok's principle, as in
   Waehnert et al. 2014, here in closed form per voxel rather than by evolving layer surfaces). The same is computed
   from the white-matter side and the two are blended by proximity. Curvatures come from each voxel's own isosurface
   (implicit-surface formulas of Goldman 2005 on the level set smoothed by a Gaussian of 2 smallest voxels, extended
   past the box by odd reflection), transported along the normal to the boundary (`k0 = k / (1 - k phi)`) and
   smoothed in the gray matter (2 smallest voxels). Both Gaussian widths are isotropic in micrometers: on the 000108
   grid, whose y voxel is 1.41 times the others, the y width in voxels is 1/1.41 of the x and z widths. The model is exact for concentric spheres and cylinders: on exact signed distances its mean
   error is below 0.001 (`test_equivolume_exact_on_analytic_distances`), so the errors below come from the level
   sets and the box, not the formula. Guards are counted, not silent: a side whose column volume is not clearly
   positive falls back to its equidistant fraction, a non-finite blend to `t / T`, and values outside [0, 1] are
   clipped; the counts are in the records (`equivolume_guards`). Every guard and clip count was zero on every phantom
   and on all #155 bank views and variants.
5. **Layers**: 6 equal depth bins. LAYNII gets a rim made from the two level sets (`tools.rim_from_levelsets`); CBS
   Tools gets the two level sets in voxel units. Their depths are flipped to the same convention.

Everything is deterministic: no random numbers outside the seeded phantoms, and a test checks bit-identical reruns.
The depth parameters (2-voxel curvature smoothing, both stages) were chosen on noise-free phantoms of seed 0 from
three settings; the numbers below are noisy phantoms of seed 1.

## Results

Records: `phantom_accuracy.json`, `levelsets_bench.json` and `cost.json` from ORCD CPU runs (16 cores; the bank
part took one hour), not committed (several MB of per-view records); tables made with
`python -m allineate.levelsets report`.

### Phantoms (accuracy, known truth)

Seven phantoms (`allineate.levelsets.phantom.standard_set`, partial-volume probabilities with Gaussian noise of 0.05):
spheres and cylinders as a gyral crown (white matter inside) and a sulcal fundus (sulcal CSF inside), a tilted flat
slab, all 48 x 64 x 64 isotropic, and two bank-like thin slabs (16 x 128 x 128, y voxel 1.41 x the others, in-plane
curvature). Scored on gray-matter voxels whose true column has both ends inside the box (98-100 % of the gray
matter are covered by every method). Mean absolute depth error against the true equivolume depth (95th percentile):

| phantom | equidistant | equivolume (here) | LAYNII equivol | CBS Tools volume-preserving |
|---|---|---|---|---|
| sphere, crown | 0.117 (0.176) | **0.027** (0.115) | 0.077 (0.183) | 0.061 (0.110) |
| sphere, fundus | 0.148 (0.222) | **0.032** (0.140) | 0.076 (0.176) | 0.065 (0.112) |
| cylinder, crown | 0.061 (0.092) | **0.014** (0.079) | 0.061 (0.191) | 0.044 (0.150) |
| cylinder, fundus | 0.080 (0.119) | **0.016** (0.098) | 0.060 (0.183) | 0.042 (0.139) |
| flat slab (equivolume = equidistant) | **0.001** (0.003) | 0.009 (0.034) | 0.007 (0.015) | 0.016 (0.044) |
| thin slab, cylinder crown (anisotropic) | 0.061 (0.091) | **0.015** (0.050) | 0.061 (0.143) | 0.089 (0.340) |
| thin slab, cylinder fundus (anisotropic) | 0.080 (0.119) | **0.016** (0.054) | 0.061 (0.140) | 0.101 (0.337) |

Six equivolume layers, balanced accuracy / MCC against the true layers (voxels; every layer has thousands of
positives, so nothing is withheld; chance balanced accuracy 0.17):

| phantom | equidistant | equivolume (here) | LAYNII equivol | CBS Tools |
|---|---|---|---|---|
| sphere, crown | 0.33 / 0.19 | **0.85 / 0.82** | 0.59 / 0.52 | 0.66 / 0.60 |
| sphere, fundus | 0.25 / 0.10 | **0.82 / 0.78** | 0.60 / 0.52 | 0.64 / 0.57 |
| cylinder, crown | 0.65 / 0.58 | **0.92 / 0.91** | 0.69 / 0.63 | 0.80 / 0.76 |
| cylinder, fundus | 0.54 / 0.45 | **0.91 / 0.89** | 0.68 / 0.62 | 0.81 / 0.77 |
| flat slab | **0.99 / 0.99** | 0.95 / 0.94 | 0.97 / 0.96 | 0.90 / 0.88 |
| thin slab, crown | 0.63 / 0.56 | **0.91 / 0.89** | 0.66 / 0.59 | 0.60 / 0.54 |
| thin slab, fundus | 0.54 / 0.45 | **0.91 / 0.89** | 0.66 / 0.60 | 0.53 / 0.45 |

What this says, and what it does not:

- **These phantoms are the cases the closed-form model is built for.** Concentric spheres and cylinders are
  parallel-surface geometries with constant thickness, where the model is exact (error below 0.001 on exact
  distances). The 0.014-0.032 error therefore measures only how well curvature and level sets are estimated from
  noisy voxel probabilities inside the box. It says nothing about real cortex, where thickness varies along the
  ribbon, the two surfaces are not parallel, and folds are not spheres or cylinders; there the model's own error adds
  to this. Errors are on in-box valid voxels only (gray matter whose true column has both ends inside the box).
- Within that scope: equidistant depth puts layer boundaries in the wrong place on curved shells (errors of
  0.06-0.15 of the thickness; layer balanced accuracy 0.25-0.65), as expected from Bok's principle, and every
  equivolume method corrects part of it; the closed-form model corrects most of it here (0.014-0.032), including on
  the anisotropic thin slab, where CBS Tools does worse than equidistant.
- **The comparison is weighted toward the home method.** LAYNII and CBS Tools receive this method's level sets (as
  a rim, or as level sets in voxel units) rather than their own front ends, on phantoms whose geometry matches this
  method's model exactly, and CBS Tools assumes isotropic voxels, which the thin slabs violate.
- The flat slab costs the curvature methods a little (0.009-0.016 against 0.001): curvature noise near the box faces.
  The errors of the closed-form model are largest where columns meet the box faces (95th percentiles of 0.06-0.14);
  more than 8 voxels from the faces the mean falls by 30-50 % (0.005-0.019 on the isotropic phantoms) and the 95th
  percentile to 0.013-0.10.
- LAYNII and CBS Tools are run with their defaults. Their scores are what they give on these inputs, not their best: LAYNII's `-iter_smooth 1000` and
  `-no_smooth` did not help (0.062-0.103 on two of the phantoms), and neither tool was tuned further.

### #155 benchmark, levels 3-6 (consistency, not accuracy)

Run on every held-out view of every case at levels 3-6 (83-84 views per split and variant; `vol3d_gaps` splits its
views between the chunk and planes variants), with the regenerated U-Net baseline (`unet3d-inlog`, step 3000, the
model of the #155 first run) on CPU. The level set starts from the U-Net's tissue probability on the case input, so
the question is what the level-set step adds to the head, not whether it beats it. Each cell is held-out subject /
held-out slab, Dice with a 95 % interval over acquisitions (each split has one donor); "rule" is the tissue rule on
kept voxels, "whole view" the U-Net's prediction on the whole 3-D view, "U-Net case" the U-Net's prediction on the
case input that the level set started from. In-fill columns score the missing voxels of masked cases.

| case | variant | level set vs rule | U-Net case vs rule | level set vs whole view | U-Net case vs whole view | level set vs U-Net case | in-fill: level set vs rule | in-fill: U-Net vs rule |
|---|---|---|---|---|---|---|---|---|
| `vol3d` | full | 0.88 [0.82, 0.93] / 0.94 [0.92, 0.96] | 0.87 [0.81, 0.93] / 0.94 [0.92, 0.96] | 0.99 / 1.00 | 1.00 / 1.00 | 0.99 / 1.00 | - | - |
| `vol3d_gaps`, masked | chunk | 0.78 [0.71, 0.85] / 0.82 [0.75, 0.89] | 0.78 [0.71, 0.85] / 0.82 [0.75, 0.89] | 0.81 / 0.83 | 0.81 / 0.83 | 0.99 / 0.99 | 0.51 [0.41, 0.58] / withheld (n = 28) | 0.47 [0.40, 0.52] / withheld (n = 28) |
| `vol3d_gaps`, masked | planes | 0.74 [0.69, 0.81] / 0.71 [0.61, 0.77] | 0.74 [0.69, 0.81] / 0.71 [0.63, 0.77] | 0.71 / 0.72 | 0.71 / 0.73 | 0.97 / 0.97 | withheld (n = 29) / 0.30 [0.26, 0.33] | withheld (n = 29) / 0.80 [0.75, 0.83] |
| `stack2d_gaps`, compact | s2 | 0.83 [0.77, 0.88] / 0.90 [0.88, 0.92] | 0.83 [0.77, 0.88] / 0.90 [0.88, 0.92] | 0.92 / 0.93 | 0.91 / 0.93 | 0.99 / 1.00 | - | - |
| `stack2d_gaps`, compact | s4 | 0.78 [0.75, 0.81] / 0.80 [0.74, 0.82] | 0.78 [0.75, 0.81] / 0.80 [0.74, 0.82] | 0.84 / 0.81 | 0.83 / 0.81 | 0.99 / 0.99 | - | - |
| `stack2d_gaps`, compact | s8 | 0.76 [0.73, 0.80] / 0.77 [0.75, 0.78] | 0.76 [0.72, 0.80] / 0.77 [0.75, 0.78] | 0.81 / 0.77 | 0.81 / 0.77 | 0.99 / 0.99 | - | - |
| `plane2d`, compact | mid | 0.83 [0.80, 0.88] / 0.91 [0.87, 0.96] | 0.83 [0.80, 0.87] / 0.91 [0.87, 0.96] | 0.88 / 0.93 | 0.88 / 0.93 | 0.99 / 0.99 | - | - |

Intervals of the whole-view and U-Net-case columns are within 0.01-0.08 of the estimate and are in the record. The
two `vol3d_gaps` views with real missing chunks at these levels are too few to score (withheld).

Gray/white and depth on `vol3d` (cortex and white-matter strata of the YO, NN and LEC stains for the centre calls,
12 views per stratum and split, so all summary scores are withheld under the 30-positive rule; counts are given):

| split | both boundaries in the view, by level 3 / 4 / 5 / 6 | gray matter with a depth, by level | centre of cortex views called gray / white / outside | centre of white-matter views called gray / white / outside | median depth difference from the equivolume map: equidistant, CBS Tools, LAYNII |
|---|---|---|---|---|---|
| held-out subject | 12 / 18 / 19 / 21 of 20-21 | 0.65 / 0.86 / 0.90 / 1.00 | 8 / 4 / 0 | 2 / 5 / 5 | 0.04-0.07, 0.09-0.11, 0.26-0.52 |
| held-out slab | 14 / 16 / 20 / 21 of 21 | 0.67 / 0.76 / 0.95 / 1.00 | 8 / 4 / 0 | 2 / 7 / 3 | 0.04-0.06, 0.08-0.14, 0.17-0.50 |

Agreement on those 24 views per split (subject / slab): the U-Net `cls` head with the bank stratum 17 / 16, the
level-set centre call with the bank stratum 13 / 15, the level-set call with `cls` 6 / 11. All three are rule- or
model-made; none is truth.

What this suggests (consistency, not accuracy):

- **The level set reproduces the tissue head.** Level set and U-Net agree on 97-100 % of the tissue (Dice 0.97-1.00)
  in every case, and their agreement with the rule is the same to two decimals. The evolution smooths the boundary
  and removes specks; it does not move it. As a tissue segmenter the level-set step adds regularity, not accuracy,
  and whatever the head gets wrong (zero-filled gaps, dim tissue) stays wrong.
- **Gap in-fill is limited by the probabilities next to the gap.** On missing chunk-like boxes the level set fills
  slightly better than the U-Net's own output at the missing voxels (0.51 against 0.47, held-out subject). On missing
  planes it fills much worse (0.30 against 0.80, held-out slab): the U-Net's probabilities on the planes next to a
  zero-filled plane are themselves degraded (#155 found the same), and interpolating them gives little tissue, while
  the U-Net predicts tissue on the zero planes themselves. A gap-aware probability model (#155's recommendation: a
  validity channel or masked training) has to come first; the level set then interpolates its output.
- **White matter is where it breaks.** 3-5 of 12 white-matter-stratum views have their centre outside the tissue
  level set: the tissue head leaves dim white matter out of "tissue", so the pial level set runs along the
  gray/white border there. The gray/white rule then always finds a second class inside what remains. Depth maps are
  only as good as these two boundaries.
- **Field of view.** At level 3 a third of the views lack one of the two boundaries and only 65 % of their gray
  matter gets a depth; at level 6 every view has both. LAYNII returns a value for every gray-matter voxel even when
  a boundary is missing or the gray matter is open at the box faces, and differs most from the other methods at
  levels 3-4 (median 0.43-0.52) and least at level 6 (0.17-0.26). CBS Tools stays within about 0.1 of the
  equivolume map here, and equidistant within 0.04-0.07, much less than on the curved phantoms, because at these
  scales and in these boxes most columns are only gently curved.

### Figures: depth maps on bank views

Middle plane of three held-out views at level 6, with the pial (red) and white-matter (cyan) zero levels and the
equivolume depth from the three methods (0 dark at the pial surface, 1 yellow at the white matter; white = no depth).

The pial level set follows the tissue edge, including sulcal walls. The white-matter level set does not follow the
bright bands inside the gyri of the YO view, which look like white matter (nuclear stains show dense rows of glial
nuclei there); the bank rule calls the brighter side gray matter. An annotator has since looked at three of these
views (below): the points A (deep) and B (at the boundary) are both cortex, so the rule's inner boundary here is an
edge artifact, and the depth maps in these views are measured from it rather than from the gray/white junction.

### YO band: what to look at

The figures in this section use one fixed log window, which saturates the YO tissue. Unsaturated renderings, finer
levels and the measurements along the A-to-B line are in [CONTRAST.md](CONTRAST.md#the-yo-question-re-answered-with-unsaturated-figures)
(#180). The box links below are centered on the sampled point, which is not the box center for views b and c; the
links saved by the #180 sweep are centered on the box.

**An annotator's call (#180).** In views a and b, A is deeper in the cortex and B is at the tissue boundary (the
pial surface or edge). Both are cortex. So the dimness at B fits edge effects (partial volume at the boundary) plus
a dim outer zone; it is not a separate tissue class. The bank rule's "white matter" at B is an edge artifact of the
in-tissue intensity classes: for YO at these levels, the in-tissue Otsu classes do not separate gray from white
matter, and the in-tissue boundary next to the edge should be treated as a boundary artifact. The depth maps in
these views run from the surface to that artifact, not to the gray/white junction. Details in
[CONTRAST.md](CONTRAST.md#an-annotators-call).

The bank rule calls the brighter part of the tissue gray matter (bright = orange, dim = blue in the right panels).
In these YO views at levels 5-6 that puts the whole bright core of each gyrus, with its thin brighter streaks
(**A**), in gray matter, and a thin dimmer strip just under the tissue surface (**B**) in white matter. The
white-matter level set (cyan) therefore wraps the dim strip under the surface, not the bright core, and the depth
maps run from the surface to that strip. The question put to the annotator was: is A white matter and B gray matter
(rule inverted for YO here), or is the rule right? The answer (above): neither; both are cortex. All three views are subject MITU01, sample (slab) 156, stain YO,
session 20210707h22m03s23, held-out-slab split; the images show plane 8 of the 16-plane box (an x-y plane at fixed
z), raw intensity on the left.

| view | level (voxel z, y, x in um) | box centre, level voxel (z, y, x) | box centre, um (z, y, x) | box centre, level-0 voxel (z, y, x) | strip at the centre |
|---|---|---|---|---|---|
| a `0032-sulci-0-L6` | 6 (164.1, 232, 164.1) | 13, 87, 300 | 314174, 20242, 49270 | 122533, 5584, 19216 | 4 (`cd21b86f-6600-4d83-9f75-9dae8276e29e`) |
| b `0032-cortex-0-L6` | 6 (164.1, 232, 164.1) | 12, 64, 326 | 314010, 6786, 54029 | 122469, 1872, 21072 | 2 (`023e8267-d0a3-47f5-bcd5-5d2a89860002`) |
| c `0032-cortex-0-L5` | 5 (82.0, 116, 82.0) | 24, 64, 658 | 314010, 6786, 54029 | 122469, 1872, 21072 | 2 (`023e8267-d0a3-47f5-bcd5-5d2a89860002`) |

Micrometers are in the slab's physical frame (the strips' OME-Zarr translations; level-0 voxel 2.564 x 3.625 x
2.564 um). Box voxel indices are in the level's own grid (box strings in the #155 case table). The axes in the
figures are millimeters from the box corner; the views span 21 x 30 mm (level 6) and 10.5 x 15 mm (level 5).

Neuroglancer links for the production site (stitched-slab mode, centred on the box centre, z plane at the centre):

- a: [sulci, level 6](https://sensein.group/allineate/index.html#s=%7B%22v%22%3A1%2C%22ui%22%3A%7B%22stain%22%3A%22YO%22%2C%22sub%22%3A%22MITU01%22%2C%22sample%22%3A%22156%22%2C%22session%22%3A%2220210707h22m03s23%22%2C%22mode%22%3A%22slab%22%2C%22strip%22%3A%22cd21b86f-6600-4d83-9f75-9dae8276e29e%22%2C%22seams%22%3Afalse%7D%2C%22ng%22%3A%7B%22position%22%3A%5B19216.0%2C5584.0%2C848.0%5D%2C%22crossSectionScale%22%3A12%7D%7D)
- b: [cortex, level 6](https://sensein.group/allineate/index.html#s=%7B%22v%22%3A1%2C%22ui%22%3A%7B%22stain%22%3A%22YO%22%2C%22sub%22%3A%22MITU01%22%2C%22sample%22%3A%22156%22%2C%22session%22%3A%2220210707h22m03s23%22%2C%22mode%22%3A%22slab%22%2C%22strip%22%3A%22023e8267-d0a3-47f5-bcd5-5d2a89860002%22%2C%22seams%22%3Afalse%7D%2C%22ng%22%3A%7B%22position%22%3A%5B21072.0%2C1872.0%2C784.0%5D%2C%22crossSectionScale%22%3A12%7D%7D)
- c: [cortex, level 5 zoom](https://sensein.group/allineate/index.html#s=%7B%22v%22%3A1%2C%22ui%22%3A%7B%22stain%22%3A%22YO%22%2C%22sub%22%3A%22MITU01%22%2C%22sample%22%3A%22156%22%2C%22session%22%3A%2220210707h22m03s23%22%2C%22mode%22%3A%22slab%22%2C%22strip%22%3A%22023e8267-d0a3-47f5-bcd5-5d2a89860002%22%2C%22seams%22%3Afalse%7D%2C%22ng%22%3A%7B%22position%22%3A%5B21072.0%2C1872.0%2C784.0%5D%2C%22crossSectionScale%22%3A6%7D%7D)

They were built from the app's link format (`packages/app/site/shell.js` `shareUrl`: `{v: 1, ui, ng}` with only `position` and
`crossSectionScale` in `ng`, merged over the state the app builds) and were not opened in a browser. In slab mode
the position is (x, y, z) in level-0 voxels from the slab corner (smallest strip translation: z 312000 um, y 0, x 0).
If a link opens in the wrong place, switch to strip mode on the strip named above and go to z, y, x = level-0 voxel
above (strip mode uses the global frame).

## Normalized features and region-based level sets (#188)

The level sets above are iso-intensity contours of raw log counts, so the dimming toward the tissue edge became a
"white matter" strip under the surface (the YO band, above). [LEVELSET-PIPELINE.md](LEVELSET-PIPELINE.md) replaces
them with a staged pipeline: normalization (residual seam steps, tile steps found in the data, a class-conditional
bias field, edge-falloff compensation, no-data masking), per-level features in micrometers (multi-scale intensity,
nuclear density, local variance, structure-tensor coherence and orientation), and region-based evolution
(vector-valued Chan-Vese with an edge band kept out of class decisions, nested inside the tissue, white matter named
only by a declared stain rule). On artifact phantoms it removes the edge artifact (gray-matter rim called white
matter: 70-93% old, 0-3% new), but on held-out phantom geometry its overall accuracy gain over the old pipeline is
small and inconsistent, and white matter shallower than its edge band is never found. The annotator's A/B check
passes in YO views a and b (largely by construction) and fails in view c, where its white-matter naming rule gives
a false positive; that rule is unvalidated. Verified only on synthetic phantoms; the real-view results are
consistency, one annotator's call and a one-sample myelin cross-check. A general-purpose multiscale model is
planned separately (#206).

## Browser or ORCD

Timings of the NumPy steps on one bank-sized view (16 x 128 x 128 = 262,144 voxels, one CPU core for the array
code): level set from a probability 0.31 s, one evolution step 0.020 s, re-initialization 0.31 s, equivolume depth
0.41 s, so about 2.3 s for the whole per-view pipeline (20 steps, 4 re-initializations, two level sets, depth).

| option | cost | what it gives | what it misses |
|---|---|---|---|
| level-set evolution in WGSL (WebGPU) | an evolution step is about 60 floating-point operations and 10 neighbour reads per voxel, about 16 MFLOP and 10 MB of reads per view: well under a millisecond on an integrated GPU; re-initialization by jump flooding (7 passes over 128^3-class grids) a few milliseconds; curvature and equivolume depth a few passes more. Under 50 ms per view, plus a few days to port and test the kernels (no shared code with the ONNX path) | interactive: edit a boundary or a probability and see depth update on the current view | the view's box: depth near the box faces depends on where the box was cut (phantom errors double there), and a 16-plane view never holds the cortex's third dimension; probabilities must exist in the browser first (the U-Net ONNX for tissue; the gray/white rule is cheap) |
| level-set evolution in WASM (SIMD, a few threads) | about the NumPy numbers: 0.4 s for 20 steps, 0.1-0.3 s for a linear-time distance transform, so about 1 s per view | as above, without a GPU | as above, and slower |
| precomputed on ORCD, served as volumes | the pipeline over whole slabs at levels 3-6 (CPU jobs, minutes per slab at these levels); depth stored as uint8 (1 byte a voxel, half of the uint16 image before compression, and smooth, so it compresses well), layers as a uint8 label volume, both as OME-Zarr next to the image pyramid; the viewer already streams volumes, so no new browser code beyond a layer and a colormap | depth that does not depend on the view's box, both boundaries in view, the same answer for everyone, and LAYNII / CBS Tools available for comparison | interactivity: an annotator's correction needs a rerun |

**Recommendation: precompute on ORCD and serve depth and layers as volumes.** The phantom results show the box is the
main error source for a per-view computation, and level sets need whole columns (2-4 mm of cortex) and their
curvature, which a 16-plane view does not hold. Running per slab on ORCD removes that, keeps LAYNII and CBS Tools
usable, and costs the browser nothing new. A small WGSL evolution is worth building later only for interactive
correction (move a pial or white-matter contour on the current plane and re-run 20 steps locally), with the
precomputed level sets as its starting point.

## Limits

- **No truth on 000108.** The benchmark numbers are consistency with rule-made targets and with the U-Net; the only
  accuracy here is on phantoms. BigBrain's manual layer annotations (Wagstyl et al., PLoS Biol 2020; research use
  only, no commercial use without written consent) are the one human layer truth found; they were not downloaded or
  used in this change, and must not be committed if used later.
- **White matter is a rule.** (#188 replaces this rule with a stain rule that can name no white matter, see
  [LEVELSET-PIPELINE.md](LEVELSET-PIPELINE.md).) The gray/white split is the bank's Otsu split of smoothed intensity: it always finds two
  classes, so "both boundaries present" is nearly always true even in a view of pure gray matter, and the white-matter
  level set is only as good as that split. A learned white-matter probability (task heads, #17) would replace it.
- **The box.** Distances are to boundaries inside the volume. Columns that leave through a box face get the wrong
  depth near that face; LAYNII is undefined there.
- **The phantoms are simple** (see the phantom results): concentric shells and a flat slab, where the equivolume model
  is exact; no folding with varying thickness, no light-sheet texture, stripes or gaps. They test curvature and
  level-set estimation, not the model on real cortex and not the probability maps.
- **No topology correction** (nighres `topology_correction`, CRUISE): a level set from noisy probabilities can have
  holes and handles; the curvature term smooths but does not guarantee genus.
- **Cerebellum** is not covered: no bank stratum, and the cerebellar pipeline was only read.
- **The external tools** were run with defaults on inputs made here; they were not tuned, and CBS Tools' isotropic
  assumption is violated by the 000108 grid.

## Reproduce

```bash
# on ORCD, CPU nodes; ALLINEATE_WORK holds the bank, the U-Net run and the venv
EXT=$ALLINEATE_WORK/ext bash pipelines/levelsets/build_tools.sh      # clones LAYNII, cbstools-public, nighres; prints exports
export LAYNII_DIR=... CBSTOOLS_CP=... JAVA=...                     # as printed
PY=$ALLINEATE_WORK/venv-cases/bin/python bash pipelines/levelsets/run.sh   # phantom, cost, bank (levels 3-6), figures
python -m allineate.levelsets report --phantom $OUT/phantom/phantom_accuracy.json --bench $OUT/bank/levelsets_bench.json
pytest tests/test_levelsets.py                                     # LAYNII / CBS Tools tests run when the exports are set
```

## References

- Huber L, Poser BA, Bandettini PA, et al. LayNii: a software suite for layer-fMRI. NeuroImage 237:118091 (2021).
  https://github.com/layerfMRI/LAYNII
- Huntenburg JM, Steele CJ, Bazin P-L. Nighres: processing tools for high-resolution neuroimaging. GigaScience 7(7)
  (2018). https://github.com/nighres/nighres
- Bazin P-L, et al. CBS Tools (cbstools-public). https://github.com/piloubazin/cbstools-public
- Waehnert MD, Dinse J, Weiss M, et al. Anatomically motivated modeling of cortical laminae. NeuroImage 93:210-220
  (2014).
- Han X, Pham DL, Tosun D, Rettmann ME, Xu C, Prince JL. CRUISE: cortical reconstruction using implicit surface
  evolution. NeuroImage 23:997-1012 (2004).
- Bok ST. Der Einfluss der in den Furchen und Windungen auftretenden Krummungen der Grosshirnrinde auf die
  Rindenarchitektur. Z Ges Neurol Psychiatr 121:682-750 (1929).
- Goldman R. Curvature formulas for implicit curves and surfaces. Computer Aided Geometric Design 22:632-658 (2005).
- Priovoulos N, Bazin P-L, et al. Mesoscale imaging of the human cerebellum reveals converging regional
  specialization of its morphology, vasculature, and cytoarchitecture. PNAS 123:e2516608123 (2026).
  https://github.com/piloubazin/cerebellar-cortex
- Wagstyl K, Larocque S, Cucurull G, et al. BigBrain 3D atlas of cortical layers. PLoS Biol 18(4):e3000678 (2020).
