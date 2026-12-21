# Audit trail of the issue #209 stage 1 zoom-aware labels

Every parameter or design change made while building the labels (`levelsets/density.py`, `levelsets/zoomlabels.py`,
`levelsets/zoomlabels_eval.py`, `phantom.density_phantom`), in order, with the data it was judged on. Nothing below
was decided on the held-out phantoms (crown seeds 100-119, fundus seeds 200-209), the myelin reference or the bank
stacks other than the exploration views named below; those were run once with the final settings. Job logs stay in
the run directory on ORCD (not committed).

Data names: **T** = the tuning phantoms `density_phantom(seed, "crown")`, seeds 0-3 (figures `tune1`-`tune8` in
the run directory); **E** = exploration of the density channel on bank stacks 0031 (NN) and 0032 (YO) of slab 156
at levels 1 and 2 (no labels scored); **U** = unit tests.

| # | change | why | tuning data |
|---|---|---|---|
| 1 | density source: a scale-normalized LoG blob detector (diameters 8/12/17/24 um, threshold median + 3 robust SD per scale over the tissue interior, 3x3x3 peak over scale and plane) | the 3D detector `synth_det3d` is validated only at in-plane spacing <= 5.25 um; bank level 1 is 7.25 x 5.13 um | E |
| 2 | density read at level 1, every 4th plane, over the coarse view's box | at level 2 every diameter is clamped to the minimum sigma, so cell size carries no information; level 1 keeps 8 vs 12 um | E |
| 3 | blobs and area within 25 um of the tissue edge excluded | the LoG fired on the tissue edge and made a spurious superficial band | T |
| 4 | densities normalized by interior area with binned Gaussian smoothing (bins <= smooth/4) | full-resolution smoothing of 64 x 2048 x 2048 was too slow | E (timing only) |
| 5 | white-matter naming on log large-cell density: inner phase lower by >= 0.5 pooled robust SD; intensity sign kept as a reported check | the intensity sign flips with stain and background (#209 plan); 0.5 SD is the #202 effect floor, not tuned | T (first run), E |
| 6 | white-matter phase: 4-phase vector Chan-Vese inside the tissue, the phase with the lowest median large-cell density | a 2-phase split put a sparse superficial band together with the white matter | T (seed 1) |
| 7 | depth profile: 40 bins of normalized depth, per-bin log density, large fraction, mean log diameter, each standardized by its bin-to-bin noise; DP segmentation with BIC, min 3 bins | BIC on raw columns split transition bins and noise-only features | T |
| 8 | cut kept only if a feature changes by >= its floor (log density 0.15, large fraction 0.075, mean log diameter 0.05) and >= 4 standard errors | BIC alone over-segmented (K 5-6 against 3-4) | T, U |
| 9 | phantom generator: white-matter large-cell density = smallest band's / 5; neighbouring bands differ by >= 0.3 log large density or >= 4 um diameter | some draws made a gray-matter band as sparse as white matter, which no density method can separate (generator change on the tuning set; listed as an assumption in the limits) | T |
| 10 | fine context: pial surface refined on the fine grid within one coarse voxel, white-matter surface within 1.5 coarse voxels at the midpoint of the white / gray large-density medians; depth only where the distance to the box face or no-data exceeds both surface distances | a one-coarse-voxel white-matter error smeared the deepest band; depth near the box face measured to the wrong surface | T (seeds 1, 2) |
| 11 | islands < 0.5 mm^2 of either class flipped per plane; coarse density smoothing 150 -> 250 um | speckled white-matter phase | T (seed 3) |
| 12 | the "true surfaces" depth-band baseline gets the same reliable-depth mask as the new method | without it the baseline found K = 4 on seed 1 from depth measured to the box face (baseline fairness, not the method) | T (seed 1) |
| 13 | availability: gray / white matter only when white matter is named; depth bands only at pixels <= 20 um (geometric mean of the in-plane sides), when named and K >= 2; ignore: no data, outside the context, the edge band and undecided tissue (region head), one voxel of the source grid around each boundary at finer zooms | the #209 plan: mask what a zoom cannot show instead of calling it background | U |

| 14 | white-matter candidate grown from the lowest phase into connected deep tissue below the midpoint of its median and the rest's | on 0031 the lowest of the four phases held only part of the low-density region (the second-lowest phase, median log large density 2.6 against 1.2 and 4.1-4.6, was left as gray matter) | E (0031), T: coarse BA seed 3 0.75 -> 0.78, seed 0 0.968 -> 0.963; depth bands seed 0 0.97 -> 0.84 (K 4 for 3) |
| 15 | tried: profile restricted to > 50 um from the white-matter surface (the density smoothing); **reverted** | it fixed seed 0 (K 3, 0.97) but broke seed 1, whose deepest band is 10% of the thickness (0.89 -> 0.46) | T |
| 16 | density channel, gray / white and depth bands from the cell / nuclear stains YO and NN only (`CELL_STAINS`); LEC gets tissue labels only; the #202 LEC intensity rule is kept but documented as resting on lower vessel density (comments in `regions.py` and `demo/py/levelsets_lite.py`, no rule change) | correction from the PI: LEC (lectin) is a vasculature stain, so its puncta are vessels, not cells; the 7 LEC stacks were re-run | domain knowledge (not a data-driven change); no phantom or YO / NN number changed |

Tuning-set state after #15 (T, the settings used for every held-out run): coarse balanced accuracy 0.96 / 0.97 /
0.97 / 0.78 (seeds 0-3; #202 default 0.96 / 0.66 / 0.97 / 0.59); depth bands 0.84 / 0.89 / 0.86 / 0.26 with K
found 4/3, 3/3, 4/4, 4/6. Seed 3 stays a failure (a 1.4%-thick band, and white matter whose large-cell density is
close to the deepest band's); no further change was made for it.
