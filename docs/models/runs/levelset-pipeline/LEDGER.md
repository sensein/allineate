# Audit trail of the issue #188 level-set pipeline

Every parameter or design change made while building the pipeline, in order, with the data it was judged on.
"Tuning data" says which images the change was decided on. Nothing below was decided on the held-out geometry
phantoms (`pipeline.phantom_sets`, added after the review of PR #202), which were run once with the final settings.
Ablation and debug runs were sbatch jobs whose logs stay in the run directory on ORCD (not committed).

Data names: **P0** = `phantom.artifact_phantom(seed=0)` (fixed geometry, all artifacts or one at a time);
**P1-3** = the same geometry, seeds 1-3 (new noise and texture only); **V** = the five bank views of
`pipeline_figs.VIEWS` (YO views a-c, NN, LEC); **AB** = the annotator's A/B points; **X** = the MBP/SMI312
cross-check slab (mEhm 112O6R8); **U** = unit tests on small synthetic arrays.

| # | change | why | tuning data |
|---|---|---|---|
| 1 | tissue mask: Otsu, then a local threshold (1.5 mm, 3 passes) | a slow background change moved a global boundary | P0, V (figures) |
| 2 | seam steps weighted by voxels with the same tissue class on both sides (reach 6 rows) | the step detector fired on the bottom of the tissue arc | P0 |
| 3 | seam step applied only above 4 standard errors and 0.03 log | tiny steps were applied at every seam | P0, V (records) |
| 4 | tile steps: second-difference step map, runs >= 24, both sides required, sign of second and first difference must agree, z >= 6 and >= 0.05 log | one-sided lobes gave a false -0.38 step at the box face | P0, U |
| 5 | tile steps integrated by sparse least squares (`integrate_steps`) instead of cumulative offsets or pairing edges | a missed block edge leaked a full-strength strip; edge pairing failed on unequal runs | P0 (seeds 0-2 in a debug run), U |
| 6 | bias field made class-conditional (2 classes, 8 alternations, IRLS clip 2.5, order 1) | a plain plane fitted y slope 0.58 against a true 0.15 | P0, U |
| 7 | edge-falloff plateau 1.5-3 mm, adaptive extent (deficit <= max(0.05, 0.2 x first bin)) | a fixed 400 um window left 0.27 log of deficit | V (view profiles), P0 |
| 8 | features computed with the edge band excluded and filled in; Gauss-rank stack | rim variance dominated Chan-Vese | P0, V |
| 9 | Chan-Vese: per-voxel step clip of 1 voxel instead of a global normalization | evolution froze | U, P0 |
| 10 | Gaussian region term `(F - c)^2 / s^2 + log s^2` | boundary bias toward the phase with the larger spread | P0 (edge-only), U |
| 11 | edge band 300 um (at least 1.5 voxels), in-tissue level set floored and nested | the rim was called white matter | P0 |
| 12 | white-matter naming on the 150 um-smoothed intensity, effect >= 0.5 robust SD (YO/NN/LEC dimmer, MBP/SMI312 brighter) | unsmoothed z was too noisy; 0.5 chosen before any real-view result | P0, V (first run showed effects, rule not changed after) |
| 13 | nesting distance from `tissue | no-data` | a missing plane pushed the inner surface away (view c) | V (view c), P0 nodata |
| 14 | GAC advection scaled once (was double-scaled); edge-indicator k floor | GAC did not move / divided by ~0 | U |
| 15 | cross-check: common-extent crop, spacing tolerance rtol 1e-3, level 5 | stains were flagged misaligned by a 1e-4 relative spacing difference | X (metadata only) |
| 16 | tests: block test geometry (taller block, farther from the tissue edge) | block shorter than the minimum run length | U |
| 17 | (not adopted) 600 um band | a sensitivity run on view c after it failed AB | V (view c), AB |
| 18 | default stack changed to intensity only (was intensity, variance, coherence, density) | review of PR #202: intensity only won almost every P1-3 row; checked on the held-out geometry phantoms | P1-3, then held-out geometry |
| 19 | cross-check reference normalized with the YO valid and tissue masks; plane and 1 mm block bootstrap intervals | review of PR #202 | none (method change, no tuning) |
| 20 | naming medians over finite voxels with data (no zeros filled in) | review of PR #202 | none |
| 21 | held-out phantom sets (`draw_geometry` ranges, shallow WM 150-450 um, falloff 100/500/1000 um) | review of PR #202; ranges set before the run, run once, nothing changed after | none |
| 22 | (decision) default kept at intensity only after the held-out run: feature stack not better there (5 of 10 paired seeds) | review rule: intensity only unless held-out geometry says otherwise | held-out geometry |

Not tuned on AB or X: the band width, the naming threshold and the stain rule were not changed after seeing the A/B
or cross-check results (item 17 was a sensitivity run and was not adopted).
