# Pilot archive

The pilot, "handwired-brain-transformer", is what this repository was before the refactor
([`docs/refactor/PLAN.md`](../docs/refactor/PLAN.md)). It built 3-D transformers whose weights were **written by hand**
(weight-space programming, no training), a Neuroglancer shell, service-worker virtual volumes, the Pyodide bridge and the
Neurodesk reference models. Its own description is kept in [`PILOT-README.md`](PILOT-README.md), the README as it stood at
the archive.

This directory holds the material that only the pilot used. It is not run by the site, CI or the gates, but it is kept so
the hand-written-weights track can be picked up again. Pilot code that the current site, the tests or new work still
use was **not** moved. That includes the engines, the hierarchical models `hier_vessels` / `hier_regions` (stable in the
menu), the golden tests and the deployed `demo/` tree. The inventory below says what went where and why.

## What the pilot taught us

From the refactor plan:

| Finding | Consequence for the plan |
|---|---|
| Hand-set transformer programs are interesting but only roughly right (cells under-detected when dense, cortex/white matter and layers fragile, scale not consistent across zoom). | Train models on ORCD. Keep hand-written weights as an experimental track for later. |
| Contrast and scale were handled outside the model (exposure program, display window, level routing, `_xN` variants). | The model (or a fixed, tested front end) must absorb contrast and scale; one model must work at any zoom. |
| Many menu entries did not work across a whole view (tile limits, wrong zoom range, software-GPU timeouts). | A model enters the menu only after automated gates pass (coverage of the full view, empty-view behaviour, scale and contrast consistency). |
| The hook is one long file of dense one-liners; state handling relied on Neuroglancer internals (mouse state, layer list). | Typed modules, a small viewer-core API, tests and CI. |
| No ground truth exists; agreement between models is not validation. | Collect annotations in the viewer itself and use them for validation and training. |
| Python on the page ran for us but the demo did nothing at whole-slab zoom (3 um smoothing, `0 blobs at level 5`) and a first-time user got no useful feedback. | Scale-aware demos that work on any image, clear errors, a live-site end-to-end check. |

Measured results worth keeping (details and sources in [`PILOT-README.md`](PILOT-README.md) and the linked files):

- **Attention can be programmed exactly.** Softmax over keys of a quadratic form in position is a normalized Gaussian
  kernel, so a head is a Gaussian smoother whose query and key are linear maps of the embedding. `tests/test_wiring.py`
  checks this against an explicit kernel to 1e-9. The Python, JS-CPU and WebGPU engines agree on golden volumes:
  `demo/test/golden.json` for the flat programs (soft channels within about 3e-4, hard outputs identical) and
  `demo/test/golden_hier.json` for the hierarchical ones.
- **Fixed-size filters break across zoom.** With fixed sigmas, the cell and vessel programs respond exactly zero at
  pyramid level 3 and coarser, and give speckle at levels 1-2 (`pilot/scripts/zoom_sensitivity.py`). That led to scale
  families (`_x2` to `_x8`) and level routing, then to the hierarchical programs, which take the voxel size as an input.
- **A threshold floor is needed.** Thresholds relative to the view's own spread are stable once objects are visible. Without
  an absolute floor, the detectors hallucinate structure in flat views.
- **Rank normalization gives exact intensity invariance.** The hierarchical front end ranks raw `log(I+1)` within the view,
  so its output does not change under any increasing intensity map (IoU 1.00 under quantized gain, gamma and contrast
  changes). Flat, dark and saturated views produce nothing. `hier_vessels` and `hier_regions` pass every gate.
  `hier_cells` fails the level gate: cell density changes with the voxel size ([`docs/models/STATUS.md`](../docs/models/STATUS.md)).
- **The hand-written flat programs fail the gates.** `fable_blobs_v2` and `fable_vessels_v2` fail the empty-view gate, and
  blobs v2 also fails the level gate. Their cortex / white-matter maps are geometric (a fixed distance from the pia), and
  they are not scale-invariant: white matter is 36-41% of the view at level 5, 12-16% at level 4 and 0% at level 3
  (`pilot/scripts/regions_levels.py`). The `layers` program hallucinated layers on real slabs and was retired.
- **Reference models are not validation.** Cellpose, StarDist, cellfinder and VesselBoost ran in the page, but they fail the
  coverage gate under the hook's tile cap (36 tiles at 6 um per pixel). Their label-free agreement with our programs is in
  [`neurodesk/COMPARE.md`](neurodesk/COMPARE.md): it measures consistency, not correctness.
- **GPU limits decide coverage.** With WebGPU's default 128 MiB storage buffers, the cell and vessel programs cannot cover a
  full view. Only the region models pass coverage there.
- **The seams between strips are still unexplained.** The banding is visible in YO and NN. A local correction inside the
  strip overlaps improves LEC (1.59 to 1.35, where 1.0 is invisible), is neutral on NN and slightly worse on YO
  (`pilot/scripts/seam_metric.py`). The cause has not been found.
- **No labels, so no accuracy.** DANDI 000108 has no ground-truth labels. No number above is an accuracy number.

## Inventory

Every tracked file was checked for references before anything moved: imports, scripts, tests, the CI workflow, the build
and assemble scripts, registry entries and doc links. Each file was then classified. **Live** means the deployed site, CI,
the gates or new work uses it, or it regenerates a committed artifact. **Pilot-only** means only pilot experiments use it.
**Dead** means it can no longer run, or its output is meaningless.

| Material | Class | Where | Why |
|---|---|---|---|
| `weights/fable/`: generators `make_*.py`, `fable_common.py`, `fable_check.py`, `tl_look.py`, `NOTES*.md`, `run_*.sh`, `sb.sh`, montages in `figs*/`, `reference_builder_cells.json`, the eight `fable_*.json` sources | pilot-only | `pilot/fable/` | Authoring of the hand-written weights. The shipped copies are `demo/models/fable_*.json` (byte-identical, sha256-pinned in the registry), so `scripts/export_models.py` and `scripts/make_golden.py` now read those instead. |
| Hierarchical experiments: `hier_diag.py`, `hier_eval.py`, `hier_maps.py`, `hier_scalars.py`, `hier_make_bank.py`, `hier_sb.sh` | pilot-only | `pilot/scripts/` | Used to tune and inspect the hierarchical programs. The content gates (`scripts/model_gates/`) replace `hier_eval.py` for the menu. |
| Flat-program calibration and sweeps: `calib_adaptive.py`, `calib_vessels.py`, `sweep_vessels.py`, `sweep_vessels2.py`, `fit_exposure.py`, `tune_cells_real.py`, `eval_tissue_layers.py` | pilot-only | `pilot/scripts/` | How the builder programs' constants were chosen. |
| Pilot evaluations: `fable_eval.py`, `zoom_sensitivity.py`, `summarize_sensitivity.py`, `regions_levels.py`, `compare_regions.py`, `seam_metric.py`, `make_crop_bank.py` | pilot-only | `pilot/scripts/` | The evidence behind the findings above. They read the pilot's crop banks. |
| Neurodesk comparison: `docs/neurodesk/`, `scripts/nd_compare.py`, `demo/test/nd_compare.mjs` | pilot-only | `pilot/neurodesk/`, `pilot/scripts/` | A label-free comparison of the pilot programs with the reference models, which are now retired. The page's link points to the new place. |
| The old README | pilot-only | `pilot/PILOT-README.md` | Replaced by the new top-level README. |
| `demo/test/ng_link_test.mjs` | dead | deleted | Drives `/viewer.html`, the stand-alone viewer that was removed earlier. |
| `scripts/stream_smoke.py`, `scripts/stream_smoke2.py`, `scripts/debug_layers.py` | dead | deleted | They feed raw `log(I+1)` to builder programs that now take the display image, so their output is meaningless. `fable_eval.py` and the content gates superseded them. |
| `scripts/debug_tissue.py` | dead | deleted | A one-off debug printout on one pilot crop. |
| A duplicated block in `scripts/make_golden.py` | dead | deleted | The hand-written-weights golden loop ran twice, and the first result was always overwritten. |
| `demo/`: site modules, `models/*.json` (including retired models), `nd/`, `py/`, golden files and browser tests | live | stays | This is the deployed tree. Retired model files still load when an old shared link names them. `golden*.json` with `gputest.mjs`, `hier_cpu_test.mjs`, `hier_gputest.mjs` and `hier_seg_test.mjs` guard the engines. |
| `src/hwseg/`: all modules | live | stays | The flat engine and the builder programs (`wiring`, `program`, `model`, `programs`, `exposure`, `phantom`) run the exposure component and the experimental hand-written models. The gates, the golden scripts and the Pyodide copy in `demo/py/hwseg/` also use them. The `hier*` modules generate and run the stable models. `data`, `snapshot`, `labels`, `zoomstats`, `registry` and `train/` are new work. |
| `scripts/`: `assemble_pages.sh`, `build_neuroglancer.sh`, `deploy_pages.sh`, `sync_browser_py.sh`, `build.mjs`, `build_asset_index.py`, `export_models.py`, `make_golden.py`, `make_golden_hier.py`, `hier_look.py`, `make_slab_bank.py`, `make_parity_golden.mjs`, `model_gates/`, `snapshot_bank.*`, `zoom_survey.py` | live | stays | Build, deploy, model export, golden outputs, gates and new data work. `make_golden_hier.py` imports `hier_look.py`. The goldens are cut from the slab bank that `make_slab_bank.py` writes. |
| `docs/hierarchical/` (`SPEC.md`, `LOG.md`, `figs/`) | live | stays | The design record of the stable hierarchical models. Their code and model cards cite it. |
| `tests/`, `packages/`, `types/`, `train/`, `bank-manifests/`, `docs/{dev,labels,models,refactor,survey}`, `.github/` | live | stays | Current structure and new work. |

## How to resume the hand-written-weights track

The engines and the golden tests stayed live, so only the authoring tools need to come back into use.

1. **Data.** The pilot's crop banks were `$HWSEG_WORK/fable/bank` (`pilot/scripts/make_crop_bank.py`),
   `$HWSEG_WORK/fable/slabbank` (`scripts/make_slab_bank.py`) and `$HWSEG_WORK/hier/hbank` (`pilot/scripts/hier_make_bank.py`),
   with `HWSEG_WORK` set to the pilot author's scratch directory. The pilot scripts read their banks and write their
   outputs under `$HWSEG_WORK`: set it to your own scratch directory (they stop with a message when it is not set). The
   banks are not in the repository. On 2026-12-16 they could not be read from another account, and scratch may be
   purged. Rebuild them with those scripts, or better, evaluate on snapshot bank v1
   ([`bank-manifests/v1/README.md`](../bank-manifests/v1/README.md)), which has stratified views and held-out splits.
2. **Flat programs** (format `Program`, engine `src/hwseg/model.py` / `demo/engine.js`). Start from a generator in
   `pilot/fable/` (shared helpers in `fable_common.py`). Look at results on real windows with `pilot/fable/fable_check.py`
   and `pilot/scripts/fable_eval.py`. The iteration logs in `pilot/fable/NOTES*.md` show how the earlier rounds went.
3. **Hierarchical programs** (format `hier1`, engine `src/hwseg/hier_model.py` / `demo/hier.js`). Edit
   `src/hwseg/hier_programs.py` or `hier_regions.py`. The design is in [`docs/hierarchical/SPEC.md`](../docs/hierarchical/SPEC.md)
   and the iterations in [`docs/hierarchical/LOG.md`](../docs/hierarchical/LOG.md). Inspect with `scripts/hier_look.py` and
   `pilot/scripts/hier_{diag,maps,scalars,eval}.py`. Run these from the repository root: they find `hier_look.py` in
   `scripts/`.
4. **Publish.** For a flat program, put the weight file in `demo/models/` and add its name and `kind` to the hand-written
   table in `scripts/export_models.py` (the viewer routes by kind, see `demo/route.js`). For a hierarchical program, add its
   generator to `scripts/export_models.py` and `scripts/make_golden_hier.py`. Then run `scripts/export_models.py` to rebuild
   `demo/models/index.json`, and add a registry entry with `status: experimental` and the file's sha256 to
   `demo/models/registry.json`.
5. **Prove the engines agree.** Add the model to `scripts/make_golden.py` or `scripts/make_golden_hier.py` and regenerate the
   golden file. Then run `node demo/test/hier_cpu_test.mjs` (CI runs it) and the WebGPU checks `demo/test/gputest.mjs` /
   `hier_gputest.mjs` (Playwright, SwiftShader).
6. **Gate it.** Run the coverage, content and time gates in `scripts/model_gates/` (Slurm; see the header of each script),
   then `scripts/model_gates/report.py`, which decides the status and rewrites the card and `docs/models/STATUS.md`. A model
   is listed as stable only if every gate passes; otherwise it is experimental and shows only behind "show experimental
   models".

The plan also names one pilot idea to reuse in trained models: the rank-normalization front end, as a fixed input
transform that is exactly invariant to monotone intensity changes (plan, model strategy, candidate 3).
