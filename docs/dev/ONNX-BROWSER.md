# Exported networks in the browser (issue #15)

Networks exported to ONNX run in the page through the segmentation runtime like any other model: registry entry ->
planner -> runtime worker -> tiles -> labels. The backend is `onnx` (`packages/runtime/src/backends/onnx.ts`); it runs
ONNX Runtime Web with the WebGPU execution provider, and WASM as the fallback. The first networks are the two heads of the
issue #12 3-D U-Net (`unet3d_tissue`, `unet3d_nuclei`), run `unet3d-inlog` (the model card's run), registered as
**experimental** drafts: they were trained only on rule-made weak labels, so their outputs agree with rule-made labels,
not with human truth, and are meant to be corrected in Annotate mode; their gates have not been run. The weights are on
Hugging Face (`sensein/allineate`, CC-BY-4.0), pinned by commit.

## How a run works

1. **Plan** (`geometry.ts` `planOnnx`): the level is the coarsest whose voxel spans at most `px_per_voxel` screen pixels
   (2 for tissue, 1 for nuclei), not coarser than the entry's `input.spacing_um`; the slab is the displayed planes plus `z_context`
   planes on each side (4 by default: 9 + 8 = 17 planes); tiles are the entry's `onnx.tile` (96-voxel cores with 16-voxel
   halos, so 128 x 128 reads). Views wider than the entry's zoom band are refused ("zoom in first").
2. **Weights** (`backends/onnx.ts`): the registry lists one file per precision by commit-pinned `url`, with its size and
   sha256. The worker fetches it (below), checks size and sha256 (Web Crypto) and creates one ONNX Runtime
   session per model and precision. A file that does not match is refused; a missing one says where it was looked for.
   The download reads at most the registry's size (1 GiB for a file listed without one: `MAX_WEIGHT_BYTES`): a larger
   Content-Length is refused before reading, and a body that streams past it is cut off, so a `?weights=` link cannot make
   the tab download without end. A run that is cancelled stops waiting at once, and the download itself stops when no run
   waits for it any more. The `onnx` block is checked again in the worker (`checkSpec`): whole tile sizes with
   core + 2 halo <= 1024, bounded multiples and z context, and decode channels that index `outputs`.
3. **Normalization**: `(log(I + 1) - center) / scale` with the source's acquisition reference, a port of
   `hwseg.train.targets.acquisition_stats` (Otsu threshold on the 100 um-smoothed coarse level, median and half the 16-84%
   range of the tissue above it, scale at least 0.1), computed once per source on level 5 (or the coarsest level, or a
   finer one when level 5 has more than 16 M voxels). A run can carry its own `norm` instead (the parity test does).
4. **Tiles**: each tile reads its 128 x 128 box on the whole slab, pads it at the high end by repeating edges to the
   network's multiples (4, 16, 16), runs the network and crops the float outputs back. Tiles go to the page as floats.
5. **Blending and decoding** (`tiler.ts` `FeatherAssembler`, `runner.ts`): overlapping tiles are averaged with the tiler's
   feather weights (linear ramps over twice the halo, none at the box edges) in tile-index order with float32
   accumulators, whatever order tiles arrive in, so results are deterministic. Each core is decoded once all tiles that
   overlap it have arrived: tissue = `tissue_prob > 0.5`; nuclei = the instance decoder below, per core (an object that
   crosses a core boundary gets two ids, as in the reference).
6. **Show** (`demo/ng-hook.js`): a class mask layer (`allineate tissue segmentation (unet3d_tissue)`) or an instance layer plus
   the hidden detections layer; the status line names the execution provider, the precision and the time.

### The instance decoder matches hwseg exactly

`hwseg.train.targets.decode_instances` floods with `scipy.ndimage.watershed_ift`, which is not a plain watershed on the
cost image: its arcs weigh the absolute difference of the costs of two neighbors (not the cost itself), its queue takes
object markers before background markers and is last-in-first-out for objects, and its neighbors are flat offsets
(+-1, +-width, +-plane) that wrap across rows and planes. The background is a marker of its own, so foreground voxels it
reaches first end up unlabelled. `onnx.ts` `watershedIft` reproduces all of this (a first port as a plain priority-flood
watershed gave the same id on 97.0-99.98% of voxels and found 462 instead of 434 objects on the YO level 0 patch). On the PyTorch outputs
of the four parity patches, the browser decoder now gives hwseg's instances voxel for voxel and id for id; the unit test
compares it with scipy on 60 random cases (`scripts/make_watershed_cases.py`). These properties of the reference decoder
look unintended (worth a look in issue #12); the port follows the reference.

## Weights: where they come from

The entries list the `unet3d-inlog` files on Hugging Face by URL pinned to a Hub commit (never a branch), with their size
and sha256:

| file | bytes | sha256 |
| ---- | ----: | ------ |
| `https://huggingface.co/sensein/allineate/resolve/13fc406c7c03fd7ae858fa3cbc3f21db0a8b701f/unet3d-inlog/unet3d.onnx` | 22322684 | `3f585d4a...` |
| `https://huggingface.co/sensein/allineate/resolve/13fc406c7c03fd7ae858fa3cbc3f21db0a8b701f/unet3d-inlog/unet3d.fp16.onnx` | 11249288 | `7b626931...` |

The files were regenerated on 2026-12-20 (commit `97c49d6`, seed 12; provenance in the model card's Files section and the
Hub README), so they differ from the run's original exports. The Hub also holds the `unet3d-a100pre` files (first
recipe), which are not in the registry. The download is redirected to a `*.hf.co` CDN host; the policies of the
Neuroglancer page and of its worker scripts allow `connect-src https://huggingface.co https://*.hf.co` for that (#71).
The license is CC-BY-4.0, with attribution to DANDI:000108.

Entries whose files are listed by `name` instead (none today) are fetched from a configurable location: by default
`models/weights/<name>` on the site, or `?weights=<base URL>` (or `globalThis.__hwOnnx = { weightsBase }` before the hook
loads) and `RuntimeOptions.onnx.weightsBase` for code using `SegRuntime`. A pinned `url` ignores that setting, so a link
cannot point these entries at another host. Wherever a file comes from, it is checked against the registry's size and
sha256 before ONNX Runtime sees it. Other options: `?precision=fp16` (half the download), `?ortep=webgpu|wasm` (force a
provider).

The tests and benchmarks below take `WEIGHTS=<dir>` (optional): a directory holding the same two files, which then
answers the Hub downloads inside the browser (`scripts/weights_route.mjs`, a Playwright route that also covers the runtime
worker). The size and sha256 checks run as for a download. This keeps runs on cluster nodes off the network and works
where headless Chromium cannot reach the Hub.

### Which run: inlog (maintainers' decision)

The maintainers chose `unet3d-inlog`, the run the #12 model card documents (second recipe, `unet_baseline.yaml`).
Its input is `(log(I+1) - m) / s` with the acquisition's tissue median `m` and robust scale `s` (the card's Input
section), which is what the browser computes (step 3 above). The first recipe (`unet3d-a100pre`, on which this page's
first parity checks and benchmarks ran) takes the same input; its recipe differs only in the units of the intensity
augmentation during training. The PyTorch references and the parity results below are from the regenerated inlog files.

## ONNX Runtime Web: vendored and checked

The site serves two builds of `onnxruntime-web`, each pinned file by size and SHA-256 in `demo/vendor/runtime.js` and
each under its own versioned directory: 1.29.0 (`ORT`) for the reference models (`demo/nd/nd-seg.js`) and 1.31.1
(`ORT_ONNX`) for the exported networks here, whose 3-D `ConvTranspose` 1.29.0 cannot run on WebGPU (below). The exported
networks load two files from `vendor/onnxruntime-web/1.31.1/`: `ort.webgpu.bundle.min.mjs` (122 KB, the WebAssembly glue
built in) and `ort-wasm-simd-threaded.asyncify.wasm` (28.7 MB), with the license text (`LICENSE`, committed as
`demo/vendor/LICENSE-onnxruntime-web-1.31.1`) and a `README.txt` of the digests next to them. One packaging step puts
both builds in the site: `scripts/assemble_pages.sh` runs `scripts/vendor_runtime.mjs`, which downloads every pinned file
(or reuses `VENDOR_CACHE`), refuses any that does not match, and writes nothing unless all passed; it reads no
`node_modules`, so the Pages build job needs no root `npm ci` for it. `node scripts/vendor_runtime.mjs --check <site>`
checks an assembled site or an unpacked Pages artifact: every pinned file of every runtime present with its pinned size
and digest, and each runtime's `LICENSE` and `README.txt`. The npm package `onnxruntime-web` 1.31.1 stays a dependency
in `package-lock.json` for the Node tests and the benchmark and parity harnesses; a unit test checks that its two files
are the pinned ones.

In the browser (`packages/runtime/src/backends/ort.ts`) the worker fetches both files from the site, checks them against
the same pins, then imports the module from its own same-origin URL and hands ONNX Runtime the checked WebAssembly bytes
(`env.wasm.wasmBinary`); the imported module must report version 1.31.1, and a base URL of another origin is refused.
An import from a `blob:` URL of the checked bytes, as before, is not allowed by the site's policy: the pages and the
worker scripts the service worker serves have `script-src 'self' 'wasm-unsafe-eval'` (#71, #94), and `worker-src blob:`
governs creating workers, not module imports inside one. The same-origin import keeps that policy narrow; the module is
then checked as the site's other same-origin scripts are (the check before the import catches a stale or mismatched
deploy; whoever could change the file on the site could change the worker that checks it). WASM threads need cross-origin
isolation (COOP/COEP headers), which GitHub Pages cannot send: on the deployed site WASM runs on one thread.
`demo/test/onnx_csp_test.mjs` runs `unet3d_tissue` with its real weights in the Neuroglancer page's runtime worker, for
each execution provider on a visit and on a reload under the service worker (whose worker scripts carry the worker policy),
fails on any policy violation in the page or a worker, checks that ONNX Runtime came from `vendor/onnxruntime-web/1.31.1/`
and that the weights are the registry's, and compares the output on a fixed patch with a stored reference. CI runs it
(issue #109, see [In CI](#in-ci-a-network-with-real-weights-under-the-policy) below); by hand it also compares with the
PyTorch references (`SITE=<assembled site> scripts/run_onnx_browser.sh`).

Moving both consumers to one version would drop 26 MB from the site, but needs the reference models checked on 1.31.1 (or
the U-Net graph rewritten for 1.29.0, as #13 did) and their parity references again: a maintainer decision.

## Execution providers and precision

- **WebGPU first, WASM if the session cannot be created on it.** On a software WebGPU adapter (SwiftShader, llvmpipe,
  lavapipe, or one the browser marks as a fallback) the backend goes straight to WASM: SwiftShader runs this network about
  140 x slower than WASM (below; 24 x with the first export). Without WebGPU, WASM.
- **The tile cache records what ran.** A tile's key includes the weights' sha256, the execution provider and the precision
  it ran with (#111): the backend reports them with each prepared job and each tile (`variant`), so a tile made on WASM is
  never reused for a WebGPU run (they agree within the parity limits below, up to 1.3e-3 apart, which can flip a rare
  voxel at a threshold), nor an fp16 tile for fp32. After a WebGPU failure at run time the job's later tiles are looked up
  under WASM, and the status line and `window.__hwNg.last.variant` name the provider and precision that ran.
- **WebGPU work holds the worker.** While a tile's `session.run` is on WebGPU the backend reports it (`ctx.gpu`), so a
  cancel never terminates the worker mid-dispatch (#141, as for the WGSL engines); WASM tiles can be replaced as before.
- **fp16** weights (11 MB instead of 22 MB; fp32 inputs and outputs) need the adapter's `shader-f16` feature on WebGPU.
  The L40S under headless Chromium 131 (Vulkan) does not offer it, and ONNX Runtime refuses the session ("Program
  Transpose requires f16 but the device does not support it"). On such an adapter the backend loads the fp32 weights on
  WebGPU (13 x faster than fp16 on WASM) and says so in the job info (`precision`, `requested`, `precisionNote`). On WASM,
  fp16 and fp32 take the same time.
- **int8: not provided.** Dynamic quantization (`onnxruntime.quantization.quantize_dynamic`, 6.2 MB) turns the 20
  convolutions into `ConvInteger`, which the WebGPU provider does not have; on the CPU (ONNX Runtime 1.32, one thread, the
  four parity patches) it was 4.5 x slower than fp32 (1.6-1.7 s vs 0.35-0.44 s per 16 x 128 x 128 tile) and less accurate
  (max |difference| from PyTorch up to 0.29, agreement of the 0.5 thresholds down to 0.9926). Static (QDQ) quantization would need
  calibration data and a WebGPU check; fp16 is the smaller download for now.

## The exported graph on WebGPU (ONNX Runtime Web versions)

#12's `unet3d.onnx` upsamples with 3-D `ConvTranspose` (kernel and stride 1 x 2 x 2). ONNX Runtime Web 1.29.0 rejects it
on WebGPU at run time ("Only Conv2d or Conv1d are supported"); #13 found this and rewrote the upsampling exactly as a
1 x 1 x 1 convolution plus a 3-D pixel shuffle. With 1.31.1, the version pinned here, the original graph needs no rewrite.
`scripts/onnx_webgpu_placement.mjs` (ONNX Runtime's verbose node placement, then timing) on a 16 x 128 x 128 input:

| graph | nodes | placement (L40S and SwiftShader) | ms per run, L40S (median of 9) | max abs diff from `unet3d.onnx` |
| ----- | ----: | -------------------------------- | -----------------------------: | ------------------------------: |
| `unet3d.onnx` (#12) | 121 | all on WebGpuExecutionProvider | 86.6 | |
| #13's rewrite (`c2real_16x128x128.onnx`) | 129 | all on WebGpuExecutionProvider | 86.4 | 1.4e-6 (2.2e-6 on SwiftShader) |

So the runtime could use #12's first export as is; the rewrite would matter only for an older ONNX Runtime Web, and
would have to keep the dynamic input shape (`batch x 1 x 4k x 16k x 16k`) that the tiler relies on (#13's converted
graphs have fixed shapes). Slurm jobs 33373742 (L40S) and 33373743 (SwiftShader), 2026-12-17, on the first export.

The files the registry now lists (`unet3d-inlog`, regenerated 2026-12-20) were exported in the rewritten form by #12's
exporter itself (`hwseg.train.export.webgpu_graph`: 1 x 1 x 1 convolution plus 3-D pixel shuffle, no `ConvTranspose`),
with the dynamic input shape. On the L40S (Slurm job 33849806) ONNX Runtime Web 1.31.1 puts every convolution,
normalization, activation and transpose of the fp32 file on WebGPU (137 nodes) and 37 small shape computations (the
pixel shuffle's target shapes: Add, Div, Mul, Squeeze, Concat, Reshape on index tensors) on the CPU, as it does by design;
the median run takes 87.2 ms on 16 x 128 x 128, as for the first export. The same graph is much slower on SwiftShader
than the first export (253 s instead of 39 s per entry tile, below), which matters only for forced WebGPU on a software
adapter, a path the backend does not take. Whether ONNX Runtime Web 1.29.0 (the reference models' version) runs this
graph on WebGPU, which would allow one runtime version, was not checked.

### Firefox (wgpu) on macOS: WGSL array aliases

ONNX Runtime Web's WebGPU shaders name each tensor's index type with an alias (`alias x_indices_t = ...;`); for rank > 4
(every 5-D tensor of the 3-D U-Net, and the rank-8 transpose of the pixel shuffle) that type is `array<u32, N>`, and a
shader passes one alias where another is expected (Concat: `set_output_by_indices(input_0_indices, ...)`). That is one
type in WGSL, and Chromium (Dawn/Tint) accepts it. Firefox's WebGPU is wgpu: its translator naga keeps the alias names and
its Metal backend wraps each named array in a struct of its own, so pipeline creation fails on macOS with "no matching
function for call to 'set_output_by_indices' ... no known conversion from 'input_0_indices_t' to 'output_indices_t'"
(gfx-rs/wgpu#10580, closed as part of the type refactor gfx-rs/wgpu#7501; not fixed in wgpu 31.0.1). 2-D networks are not
affected (rank <= 4 uses `vecN<u32>`). The `1.33.0-dev.20261112` build of onnxruntime-web emits the same aliases.

`demo/webgpu-compat.js` works around it: on Firefox only, it wraps `GPUDevice.prototype.createShaderModule` and replaces
each `alias NAME = array<...>;` by its type before the shader reaches the browser (the WGSL means the same). The ONNX
loaders (`packages/runtime/src/backends/ort.ts`, `demo/nd/nd-seg.js`) install it before ONNX Runtime loads. On Firefox the
log says so: the "on webgpu" line, then after the first run "WebGPU (Firefox WGSL compat: N of M shaders rewritten)",
also when that run fails. Checked
offline (2026-12-20): the WGSL that 1.31.1 generates for `unet3d.onnx` in Chromium with subgroups hidden (as on Firefox),
translated to Metal by naga-cli 31.0.1, gives 9 of 20 shaders with distinct wrapper structs for one array type, and the
Concat shader's calls at Metal lines 200 and 212 are exactly the ones Firefox reports; after the rewrite no shader has them.
Chromium's outputs with and without the rewrite are identical. Not checked: Firefox itself on a Mac (no Metal here).

## Parity with PyTorch (Chromium)

`demo/test/onnx_parity_test.mjs` runs the network through the runtime in headless Chromium on fixed patches and compares
with PyTorch (`scripts/onnx_parity_golden.py`, run `unet3d-inlog` as regenerated on 2026-12-20, checkpoint 3000, torch
2.15 on the CPU). Patches: the first held-out-subject snapshot-bank view of YO level 0, NN level 1, LEC level 2 and YO
level 4 (16 x 128 x 128 each, normalized with their acquisition's reference). Runs: the whole patch in one tile (`patch`);
40-voxel cores with 12-voxel halos on planes 1-14 (16 tiles, edge padding in z, y and x, feather blending; `tiled`), run
twice; the registry entries (`unet3d_tissue`, `unet3d_nuclei`); and the decoder alone on PyTorch's outputs. 2026-12-20,
ONNX Runtime Web 1.31.1, Chromium 131.0.6778.33, the registry's Hugging Face files answered from local copies
(`WEIGHTS`). Files: `bench/onnx_parity_l40s.json` (Slurm job 33848678) and `bench/onnx_parity_swiftshader.json`
(33848676); each names the weights it ran (`weights`).

| provider (where) | weights | max abs diff, all outputs and runs | agreement at 0.5 (probabilities) | tissue mask | nuclei (1508 objects) | two runs |
| ---------------- | ------- | ---------------------------------: | -------------------------------: | ----------: | --------------------- | -------- |
| WebGPU (L40S) | fp32 (also when fp16 is asked for: no `shader-f16`) | 5.8e-6 | 1 | 1 | 1508; all matched (IoU >= 0.5); same ids on all voxels | identical |
| WASM (Xeon 8562Y+ and Xeon 8462Y+ nodes) | fp32 | 1.3e-3 | >= 0.99993 | >= 0.99998 | 1508; >= 99.8% matched; >= 99.99% of voxels same id | identical |
| WASM | fp16 | 3.0e-3 | >= 0.99990 | >= 0.99994 | 1508; >= 99.6% matched; >= 99.57% of voxels same id | identical |
| decoder alone (PyTorch outputs) | | | | | identical to hwseg (493, 659, 287, 69) | |

The test's pass limits are fp32: max |difference| <= 2e-3, agreement >= 0.9999, at least 99% of objects matched and counts
within 2%; fp16: 1e-2, 0.9995, 98%, 3%. All checks pass, but fp32 on WASM has little margin: 1.3e-3 of 2e-3, and
agreement 0.99993 against 0.9999 (on the YO level 4 patch, whose tissue boundary crosses the patch). The first export
(`unet3d-a100pre`, 2026-12-17) gave 1.4e-5 (WebGPU), 1.1e-3 (WASM fp32) and 3.1e-3 (WASM fp16). The same tightness shows
in ONNX Runtime on the CPU: the export's own parity check of these files reached 8.3e-3 at 32 x 256 x 256 against its
1e-2 tolerance (model card, Files).

WebGPU forced on SwiftShader, which passed with the first export (8.1e-6 on the YO level 4 patch), no longer completes:
with the regenerated graph the first whole-patch run failed after 14 minutes with ONNX Runtime's "Failed to download data
from buffer" (Slurm job 33849525). The benchmark's smaller entry tiles did run there, at 253 s each (below). The backend
never takes this path: on a software adapter it runs WASM.

**Not run in CI.** CI runs neither this test nor `runtime_test.mjs` with `PARTS=onnx`. The weights are now hosted, but
this test needs the PyTorch references (44 MB from `scripts/onnx_parity_golden.py` and the run's checkpoint, neither
hosted), and headless Chromium may not be able to download from the Hub: on ORCD nodes its `fetch` of the pinned URL gets
HTTP 405 while `curl` gets the file (2026-12-20), so these runs answer the downloads from local copies. The test is
listed as manual in `demo/test/slurm-only.txt`. What CI runs for this backend is
`packages/runtime/test/onnx.test.ts`, a tiny synthetic network (one convolution and a sigmoid) on ONNX Runtime's node
build, compared with the same network computed in the test, which checks the runtime's plumbing (weights check,
normalization, padding, blending, decoding, fp16); and `onnx_csp_test.mjs` on the real weights against a small stored
reference (below), which checks the browser path, not agreement with PyTorch. So the agreement in the table above holds
for the run it records and is checked again only when someone reruns the test by hand (commands below). The WASM provider differs from PyTorch more than WebGPU does (ONNX Runtime's CPU kernels in Python differ by about
1e-4 on the same patches); either is far below what changes most labels. The WASM results were the same on both Intel
nodes, to the last digit of every statistic.

The viewer path is covered by `demo/test/runtime_test.mjs` with `PARTS=onnx` (the registry's Hugging Face files, or
`WEIGHTS`): both entries run from the hook on the DANDI 000108 YO strip and cover the view (tissue at 4 um/px: level 2,
15 tiles; nuclei at 1 um/px: level 0, 15 tiles, 1624 nuclei with the regenerated files). 2026-12-20, data streamed from
DANDI included: 19 s and 14 s on the L40S (WebGPU; Slurm job 33851604), 37-49 s and 32-36 s on a CPU node (WASM, one
thread; jobs 33850659 and 33851602). With WebGPU, streaming dominates: on the first export, eleven runs on L40S nodes
took 8-87 s (tissue) and 7-37 s (nuclei), following DANDI's response times, while the network's own time for 15 tiles
is about 2 s (below).

## In CI: a network with real weights under the policy

Issue #109. ONNX Runtime Web's glue contains `new Function`, so the check that matters is a real network under the final
policy, in CI. `demo/test/onnx_csp_test.mjs` runs there (e2e shard 2) on a reference small enough to commit,
`demo/test/onnx_csp/` (150 KB): a 4 x 64 x 64 crop of the YO level 4 parity patch (one tile, about two thirds tissue, a
tissue boundary across it) and `tissue_prob` of the registry's fp32 `unet3d.onnx` on it from ONNX Runtime 1.32.0 on the
CPU (`scripts/onnx_csp_golden.py`, from the parity references' input and the Hub's file; `tests/test_onnx_csp_golden.py`
fails when the registry's weights change, until it is made again). It runs on WASM (`?ortep=wasm`) and on WebGPU
(`?ortep=webgpu`) over SwiftShader, the software adapter of CI's runners: each a visit and a reload in one profile, the
first of them the profile's first visit. A tile this small runs on software WebGPU in seconds (the entries' tiles take
minutes there, above). Per visit it fails on any Content Security Policy violation in the page or its workers, and checks
that the worker script came from the service worker with exactly the worker policy, that ONNX Runtime Web came from
`vendor/onnxruntime-web/1.31.1/` only, that the weights are the registry's (and the reference's), and that the output
matches: max |difference| of `tissue_prob` within the parity test's fp32 limit (2e-3), and the tissue mask the runtime
decodes equal to the reference's on every voxel whose reference probability is farther than that limit from 0.5 (14 of
16384 are nearer; those may flip within the limit). The labels of both visits on one provider must be identical.

The weights are not downloaded on every run: the e2e shards restore `unet3d.onnx` from the Actions cache under the key
`onnx-weights-<SHA-256>` (the registry's pin, so new weights get a new key), check it by size and SHA-256
(`scripts/fetch_weights.mjs`, which downloads it from the pinned URL on a miss or a mismatch and refuses a download that
does not match), and save it after a miss. The browser's Hub requests are then answered from that file
(`scripts/weights_route.mjs`), and the page checks the weights once more. Without `WEIGHTS`, the test downloads the file
itself into `build/weights-cache` with Node; `WEIGHTS=hub` lets the browser download it.

On a CPU node (AMD EPYC 9474F, SwiftShader, 2026-12-21): max |difference| 4.3e-5 on WASM and 4.1e-6 on WebGPU, every voxel
of the mask equal, about 20 s for the four visits (Slurm jobs 33906528, 33906584, 33906608). CI's first run (2026-12-21, run
50752367466) gave the same differences in 23 s; one shard missed the cache and saved the weights, and the others restored
them. Negative controls, run on that node and not committed (Slurm jobs 33906849, 33908284): a reference value moved by
0.0025, one label flipped far from the threshold, a `new Function` in the runtime worker and an inline script in the page
each fail the test, and so does a site without `LICENSE-cpython` (also `vendor_runtime --check`) or `LICENSE-clipper-lib`
for `vendor_test`.

## Benchmarks

`scripts/bench_onnx.mjs`: the entries' tile (96-voxel core, 16-voxel halos, 17 planes padded to 20, so a 20 x 128 x 128
input and 96 x 96 x 9 output voxels), run through the runtime as the page runs it, on the runtime's synthetic data (the
network's cost does not depend on the content); a tile's time is reading + normalization + the network + readback +
transfer. Median of 9 tiles (3 x 3) after a one-tile warm-up (4 tiles with threads, 1 on SwiftShader). Files: `bench/onnx_bench_*.json`.
Like the parity results, each names the weights (`weights`) and the hardware it ran on (`hardware`: GPU, WebGPU adapter,
CPU type and the CPUs the job could use; `scripts/bench_record.mjs`), never the host. 2026-12-20, the regenerated
`unet3d-inlog` files, Slurm jobs 33848678 (L40S node) and 33848676 (CPU node).

| where | provider | weights | ms / tile | tiles / s | session (fetch + create, ms) |
| ----- | -------- | ------- | --------: | --------: | ---------------------------: |
| NVIDIA L40S, Chromium 131 Vulkan | WebGPU | fp32 | 117 | 8.6 | 450 + 565 |
| same | WebGPU | fp16 requested (fp32 loaded: no `shader-f16`) | 116 | 8.6 | 354 + 72 |
| same node, CPU (Xeon Platinum 8562Y+) | WASM, 1 thread | fp32 / fp16 | 1530 / 1566 | 0.65 / 0.64 | 462 + 410 / 189 + 113 |
| same | WASM, 4 threads (cross-origin isolated) | fp32 / fp16 | 473 / 508 | 2.1 / 2.0 | 474 + 464 / 212 + 123 |
| CPU node (Xeon Platinum 8462Y+) | WASM, 1 thread (SwiftShader adapter: auto) | fp32 / fp16 | 1785 / 1821 | 0.56 / 0.55 | 571 + 574 / 219 + 190 |
| same | WASM, 4 threads | fp32 / fp16 | 668 / 655 | 1.5 / 1.5 | 522 + 591 / 314 + 208 |
| same | WebGPU on SwiftShader (forced) | fp32 | 253450 | 0.004 | 515 + 690 |

The first export (`unet3d-a100pre`, with `ConvTranspose`, 2026-12-17) measured the same on the L40S (117 ms) and on WASM
(1.5-1.6 s per tile on one thread); forced WebGPU on SwiftShader took 38.6 s per tile, against 253 s for the regenerated
graph (see [the exported graph](#the-exported-graph-on-webgpu-onnx-runtime-web-versions)).

A view (about 15 tiles at the zoom levels above) therefore takes about 2 s of network time on the L40S and 25 s on one
WASM thread. The first run of a session adds fetching and checking the weights and creating the session (0.3-1.1 s here,
with the weights answered locally; from the Hub, the download of 22 MB or 11 MB adds to that).

## Minimum hardware

- **Works without a GPU** (WASM): ONNX Runtime's WASM build needs WebAssembly SIMD, which current Chrome, Edge, Firefox and
  Safari have; only Chromium 131 was tested. Measured: 1.5-1.8 s per tile on one thread of a 2023 server core, so about
  25 s for a view; a laptop core will be slower (not measured). Download: 28.7 MB of ONNX Runtime WASM plus 22 MB (fp32) or 11 MB (fp16) of weights, once per
  session (the browser cache keeps them).
- **Interactive** (WebGPU): a browser with WebGPU (Chrome / Edge 113+) on a hardware adapter. Measured on an L40S only:
  8.6 tiles/s. A tile's largest feature map is about 42 MB (width 16, 32 channels after the top skip connection,
  20 x 128 x 128 float32), so memory should not exclude integrated GPUs, but whether their WebGPU limits suffice for
  ONNX Runtime's kernels, and how fast they are, has not been tested. fp16 on WebGPU needs `shader-f16`.
- Software WebGPU (SwiftShader, as in CI) is not a target for this network: the backend uses WASM there.

## Running the tests and benchmarks (Slurm)

Needs the PyTorch references, `npm ci` (Playwright, ONNX Runtime Web) and Playwright's Chromium. The weights are the
registry's Hugging Face files; `WEIGHTS` (optional) points at local copies of them:

```bash
# PyTorch references (CPU, a few minutes; a checkout with hwseg.train from issue #12 on PYTHONPATH). RUN_DIR holds the
# run's config.yaml and checkpoints/, and onnx/unet3d.onnx.json for the files' hashes (the Hub's, for the hosted files)
PYTHONPATH=<issue-12 checkout>/src python scripts/onnx_parity_golden.py <RUN_DIR of unet3d-inlog> <golden dir>
export GOLDEN=<golden dir> WEIGHTS=<dir with the Hub's unet3d.onnx and unet3d.fp16.onnx> PLAYWRIGHT_BROWSERS_PATH=<browsers>
# parity (WebGPU + WASM) and benchmarks on an L40S; the same on a CPU node (SwiftShader adapter -> WASM); with SITE
# (an assembled site) also onnx_csp_test.mjs on the PyTorch references (EPS=auto)
sbatch -p <gpu partition> --gres=gpu:l40s:1 -t 60 -c 8 --mem 32G scripts/run_onnx_browser.sh hw <out dir>
sbatch -p <cpu partition> -t 60 -c 8 --mem 32G scripts/run_onnx_browser.sh swiftshader <out dir>
# node placement on WebGPU and the time per run of one or more graphs (fp32: the fp16 graph needs shader-f16)
sbatch -p <gpu partition> --gres=gpu:l40s:1 -t 20 --wrap "node scripts/onnx_webgpu_placement.mjs hw $WEIGHTS/unet3d.onnx"
# the viewer path through the hook, on an assembled site
SITE=<site> PARTS=onnx GPU=hw node demo/test/runtime_test.mjs
# CI's real-weights run under the policy (the committed reference; WASM and software WebGPU), and its reference again
SITE=<site> WEIGHTS=<dir> node demo/test/onnx_csp_test.mjs
python scripts/onnx_csp_golden.py <golden dir> <dir>/unet3d.onnx demo/test/onnx_csp
```

The numbers on this page come from the Slurm jobs named with them, which ran these commands. Options are in the scripts'
headers (`EPS`, `PRECISIONS`, `PATCHES`, `ISOLATE`; `--eps`, `--precisions`, `--tiles`, `--isolate`). The unit tests
(`packages/runtime/test/onnx.test.ts`) run a tiny committed network (`scripts/make_tiny_onnx.py`) on ONNX Runtime's node
build in CI.

## Not done / open

- The PyTorch parity test is not in CI: it needs the PyTorch references (not hosted) and a way for headless Chromium to
  get the weights (on ORCD the Hub answers its `fetch` with HTTP 405); it is rerun by hand only.
- The fp32 WASM parity is close to its limits (1.3e-3 of 2e-3; agreement 0.99993 against 0.9999); a rerun on other
  hardware could cross them without any change to the code.
- Gates: the entries stay experimental drafts until the acceptance gates run on them; labels are weak (see the #12 card).
- One ONNX Runtime Web version: the regenerated export has no `ConvTranspose`, so 1.29.0 might run it on WebGPU; not
  checked (two versions are accepted for now).
- Lower-end and integrated GPUs, laptops and other browsers are not measured; fp16 on WebGPU with `shader-f16` is not
  measured (no such adapter here).
- The decoders run on the page's main thread after each core is final; their time per core was not measured separately.
