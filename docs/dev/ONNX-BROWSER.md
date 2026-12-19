# Exported networks in the browser (issue #15)

Networks exported to ONNX run in the page through the segmentation runtime like any other model: registry entry ->
planner -> runtime worker -> tiles -> labels. The backend is `onnx` (`packages/runtime/src/backends/onnx.ts`); it runs
ONNX Runtime Web with the WebGPU execution provider, and WASM as the fallback. The first networks are the two heads of the
issue #12 3-D U-Net (`unet3d_tissue`, `unet3d_nuclei`), registered as **experimental**: their gates have not been run,
they were trained on rule-made weak labels, and their weights are not hosted yet.

## How a run works

1. **Plan** (`geometry.ts` `planOnnx`): the level is the coarsest whose voxel spans at most `px_per_voxel` screen pixels
   (2 for tissue, 1 for nuclei), not coarser than the entry's `input.spacing_um`; the slab is the displayed planes plus `z_context`
   planes on each side (4 by default: 9 + 8 = 17 planes); tiles are the entry's `onnx.tile` (96-voxel cores with 16-voxel
   halos, so 128 x 128 reads). Views wider than the entry's zoom band are refused ("zoom in first").
2. **Weights** (`backends/onnx.ts`): the registry lists one file per precision by `name`, with its size and sha256. The
   worker fetches it from the weights location (below), checks size and sha256 (Web Crypto) and creates one ONNX Runtime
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
6. **Show** (`demo/ng-hook.js`): a class mask layer (`hwseg tissue segmentation (unet3d_tissue)`) or an instance layer plus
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

Hosting the weights is a maintainer decision (license: CC-BY-4.0 proposed in the model card, not confirmed). Until then
the location is configurable and nothing is fetched from a third party by default:

- default: `models/weights/<name>` on the site itself (the deployed site has no weights there: the entries then say
  "weights not available at ...");
- page parameter `?weights=<base URL>` (or `globalThis.__hwOnnx = { weightsBase }` before the hook loads), and
  `RuntimeOptions.onnx.weightsBase` for code using `SegRuntime`;
- a base on another origin must allow CORS; the files are checked against the registry's sha256 wherever they come from.

Hosting them means copying `unet3d.onnx` and `unet3d.fp16.onnx` (from the #12 run `unet3d-a100pre`, `onnx/`) to the chosen
location and, if it is not the site, pointing the default `weightsBase` there. Other options: `?precision=fp16` (half the
download), `?ortep=webgpu|wasm` (force a provider).

### Which run: a100pre, not the card's inlog (open decision)

The registry entries list the files of #12's run `unet3d-a100pre` (first recipe, `train/configs/unet_baseline_v1.yaml`;
sha256 `214d2ad8...` fp32, `8476216c...` fp16). The #12 model card (`docs/models/cards/unet3d_baseline.md`) describes
`unet3d-inlog` (second recipe, `unet_baseline.yaml`; `6d5618c8...` fp32, `22868197...` fp16). Why a100pre stays for now:

- **Same input.** Both runs take `(log(I+1) - m) / s` with the acquisition's tissue median `m` and robust scale `s`
  (`hwseg.train.datasets` normalizes every sample with `norm: acquisition` in both recipes, and both exports carry the
  same `hwseg.norm` metadata). The second recipe's "log units" are the units of the intensity augmentation during
  training (`data.intensity_units: log`), not of the input. So the browser normalization above is right for either run;
  it is not why a100pre was chosen.
- **What was tested.** The PyTorch references, the browser parity table and the benchmarks on this page were all run on
  the a100pre files. None has been run on the inlog files.

Switching to inlog means: the inlog files' names, sizes and sha256 in both entries, the references again
(`scripts/onnx_parity_golden.py <runs>/unet3d-inlog ...`), the parity test and the benchmarks again, and this page's
tables. Whether and when to switch is a maintainer decision; both entries say so in their limits.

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
`demo/test/onnx_csp_test.mjs` runs `unet3d_tissue` in the Neuroglancer page's runtime worker on a first visit and on a
reload under the service worker (whose worker scripts carry the worker policy), fails on any policy violation in the page
or a worker, checks that ONNX Runtime came from `vendor/onnxruntime-web/1.31.1/`, and compares the output on a fixed
patch with PyTorch at the parity test's limits. It needs the weights and the references, so it is not in CI
(`demo/test/slurm-only.txt`; `SITE=<assembled site> scripts/run_onnx_browser.sh` runs it).

Moving both consumers to one version would drop 26 MB from the site, but needs the reference models checked on 1.31.1 (or
the U-Net graph rewritten for 1.29.0, as #13 did) and their parity references again: a maintainer decision.

## Execution providers and precision

- **WebGPU first, WASM if the session cannot be created on it.** On a software WebGPU adapter (SwiftShader, llvmpipe,
  lavapipe, or one the browser marks as a fallback) the backend goes straight to WASM: SwiftShader runs this network 24 x
  slower than WASM (below). Without WebGPU, WASM.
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

So the runtime uses #12's export as is (its parity with PyTorch is below); the rewrite would matter only for an older
ONNX Runtime Web, and would have to keep the dynamic input shape (`batch x 1 x 4k x 16k x 16k`) that the tiler relies on
(#13's converted graphs have fixed shapes). Slurm jobs 33373742 (L40S) and 33373743 (SwiftShader), 2026-12-17.

## Parity with PyTorch (Chromium)

`demo/test/onnx_parity_test.mjs` runs the network through the runtime in headless Chromium on fixed patches and compares
with PyTorch (`scripts/onnx_parity_golden.py`, run `unet3d-a100pre` checkpoint 3000, torch 2.16 CPU). Patches: the first
held-out-subject snapshot-bank view of YO level 0, NN level 1, LEC level 2 and YO level 4 (16 x 128 x 128 each, normalized
with their acquisition's reference). Runs: the whole patch in one tile (`patch`); 40-voxel cores with 12-voxel halos on
planes 1-14 (16 tiles, edge padding in z, y and x, feather blending; `tiled`), run twice; the registry entries
(`unet3d_tissue`, `unet3d_nuclei`); and the decoder alone on PyTorch's outputs. 2026-12-17, ONNX Runtime Web 1.31.1,
Chromium 131.0.6778.33. Files: `bench/onnx_parity_l40s.json`, `bench/onnx_parity_swiftshader.json`,
`bench/onnx_parity_swiftshader_webgpu.json`.

| provider (where) | weights | max abs diff, all outputs and runs | agreement at 0.5 (probabilities) | tissue mask | nuclei (1422 objects) | two runs |
| ---------------- | ------- | ---------------------------------: | -------------------------------: | ----------: | --------------------- | -------- |
| WebGPU (L40S) | fp32 | 1.4e-5 | 1 | 1 | 1422; all matched (IoU >= 0.5); same ids on all voxels but one | identical |
| WebGPU (SwiftShader, forced; YO level 4 patch only) | fp32 | 8.1e-6 | 1 | 1 | 55; all matched; same ids | identical |
| WASM (Xeon 8562Y+ and EPYC 9474F nodes) | fp32 | 1.1e-3 | >= 0.99997 | >= 0.99997 | 1422; >= 99.8% matched; >= 99.94% of voxels same id | identical |
| WASM | fp16 | 3.1e-3 | >= 0.99994 | >= 0.99994 | 1422; all matched; >= 99.98% of voxels same id | identical |
| decoder alone (PyTorch outputs) | | | | | identical to hwseg (434, 706, 227, 55) | |

The test's pass limits are fp32: max |difference| <= 2e-3, agreement >= 0.9999, at least 99% of objects matched and counts
within 2%; fp16: 1e-2, 0.9995, 98%, 3%.

**Not run in CI.** CI runs neither this test nor `runtime_test.mjs` with `PARTS=onnx`: both need the weights and the
PyTorch references, and the weights are not hosted. The test is listed as manual in `demo/test/slurm-only.txt`. What CI
does run for this backend is `packages/runtime/test/onnx.test.ts`: a tiny synthetic network (one convolution and a
sigmoid) on ONNX Runtime's node build, compared with the same network computed in the test. That checks the runtime's
plumbing (weights check, normalization, padding, blending, decoding, fp16), not agreement with PyTorch on the real
weights. So the agreement in the table above holds for the run it records and is checked again only when someone reruns
the test by hand (commands below). Running it in CI needs hosted weights (a maintainer decision) and the references (a
few MB, from `scripts/onnx_parity_golden.py`). The WASM provider differs from PyTorch more than WebGPU does (ONNX Runtime's CPU
kernels in Python differ by about 1e-4 on the same patches); either is far below what changes a label. The WASM results
were the same on the Intel and the AMD node, to the last digit of every statistic.

The viewer path is covered by `demo/test/runtime_test.mjs` with `PARTS=onnx` (weights copied into the site's
`models/weights/`): both entries run from the hook on the DANDI 000108 YO strip and cover the view (tissue at 4 um/px:
level 2, 15 tiles; nuclei at 1 um/px: level 0, 15 tiles, about 1480 nuclei): 9 s and 7 s on the L40S (WebGPU), 27 s and
25 s on SwiftShader nodes (WASM, one thread), data streamed from DANDI included. With WebGPU, streaming dominates: eleven
later runs on L40S nodes took 8-87 s (tissue) and 7-37 s (nuclei), following DANDI's response times, while the network's
own time for 15 tiles is about 2 s (below).

## Benchmarks

`scripts/bench_onnx.mjs`: the entries' tile (96-voxel core, 16-voxel halos, 17 planes padded to 20, so a 20 x 128 x 128
input and 96 x 96 x 9 output voxels), run through the runtime as the page runs it, on the runtime's synthetic data (the
network's cost does not depend on the content); a tile's time is reading + normalization + the network + readback +
transfer. Median of 9 tiles (3 x 3) after a one-tile warm-up (4 tiles with threads, 1 on SwiftShader). Files: `bench/onnx_bench_*.json`.
Like the parity results, each names the hardware it ran on (`hardware`: GPU, WebGPU adapter, CPU type and the CPUs the job
could use, Slurm partition; `scripts/bench_record.mjs`), never the host.

| where | provider | weights | ms / tile | tiles / s | session (fetch + create, ms) |
| ----- | -------- | ------- | --------: | --------: | ---------------------------: |
| NVIDIA L40S, Chromium 131 Vulkan | WebGPU | fp32 | 117 | 8.5 | 167 + 599 |
| same | WebGPU | fp16 requested (fp32 loaded: no `shader-f16`) | 119 | 8.4 | 88 + 70 |
| same node, CPU (Xeon Platinum 8562Y+) | WASM, 1 thread | fp32 / fp16 | 1602 / 1603 | 0.62 | 163 + 385 / 47 + 121 |
| same | WASM, 4 threads (cross-origin isolated) | fp32 / fp16 | 485 / 519 | 2.1 / 1.9 | 158 + 451 |
| CPU node (EPYC 9474F) | WASM, 1 thread (SwiftShader adapter: auto) | fp32 / fp16 | 1603 / 1523 | 0.62 / 0.66 | 156 + 425 |
| same | WASM, 4 threads | fp32 / fp16 | 574-803 / 474-585 | 1.2-2.1 | 151 + 473 |
| same | WebGPU on SwiftShader (forced) | fp32 | 38580 | 0.026 | 156 + 564 |

A view (about 15 tiles at the zoom levels above) therefore takes about 2 s of network time on the L40S and 25 s on one
WASM thread. The first run of a session adds fetching and checking the weights and creating the session (0.2-0.8 s here,
with the weights on the same machine; the first WebGPU run took 0.94 s for one tile in all).

## Minimum hardware

- **Works without a GPU** (WASM): ONNX Runtime's WASM build needs WebAssembly SIMD, which current Chrome, Edge, Firefox and
  Safari have; only Chromium 131 was tested. Measured: 1.5-1.6 s per tile on one thread of a 2023 server core, so about
  25 s for a view; a laptop core will be slower (not measured). Download: 28.7 MB of ONNX Runtime WASM plus 22 MB (fp32) or 11 MB (fp16) of weights, once per
  session (the browser cache keeps them).
- **Interactive** (WebGPU): a browser with WebGPU (Chrome / Edge 113+) on a hardware adapter. Measured on an L40S only:
  8.5 tiles/s. A tile's largest feature map is about 42 MB (width 16, 32 channels after the top skip connection,
  20 x 128 x 128 float32), so memory should not exclude integrated GPUs, but whether their WebGPU limits suffice for
  ONNX Runtime's kernels, and how fast they are, has not been tested. fp16 on WebGPU needs `shader-f16`.
- Software WebGPU (SwiftShader, as in CI) is not a target for this network: the backend uses WASM there.

## Running the tests and benchmarks (Slurm)

Needs the PyTorch references, the weights, `npm ci` (Playwright, ONNX Runtime Web) and Playwright's Chromium:

```bash
# PyTorch references (CPU, a minute; a checkout with hwseg.train from issue #12 on PYTHONPATH)
PYTHONPATH=<issue-12 checkout>/src python scripts/onnx_parity_golden.py <runs>/unet3d-a100pre <golden dir>
export GOLDEN=<golden dir> WEIGHTS=<runs>/unet3d-a100pre/onnx PLAYWRIGHT_BROWSERS_PATH=<browsers>
# parity (WebGPU + WASM) and benchmarks on an L40S; the same on a CPU node (SwiftShader adapter -> WASM)
sbatch -p mit_normal_gpu --gres=gpu:l40s:1 -t 60 -c 8 --mem 32G scripts/run_onnx_browser.sh hw <out dir>
sbatch -p mit_normal -t 60 -c 8 --mem 32G scripts/run_onnx_browser.sh swiftshader <out dir>
# node placement on WebGPU (all nodes on WebGpuExecutionProvider?) and the time per run of one or more graphs
sbatch -p mit_normal_gpu --gres=gpu:l40s:1 -t 20 --wrap "node scripts/onnx_webgpu_placement.mjs hw $WEIGHTS/unet3d.onnx"
# the viewer path: an assembled site with the weights under models/weights/
cp $WEIGHTS/unet3d*.onnx <site>/models/weights/ && SITE=<site> PARTS=onnx GPU=hw node demo/test/runtime_test.mjs
```

The numbers on this page come from Slurm jobs 33369697 (L40S), 33369698 and 33369699 (CPU nodes), which ran the same
commands. Options are in the scripts' headers (`EPS`, `PRECISIONS`, `PATCHES`, `ISOLATE`; `--eps`, `--precisions`,
`--tiles`, `--isolate`). The unit tests
(`packages/runtime/test/onnx.test.ts`) run a tiny committed network (`scripts/make_tiny_onnx.py`) on ONNX Runtime's node
build in CI.

## Not done / open

- Hosting the weights (and confirming their license): maintainers.
- Which run the entries ship: `unet3d-a100pre` (tested here) or the card's `unet3d-inlog`: maintainers (see
  [Which run](#which-run-a100pre-not-the-cards-inlog-open-decision)).
- The PyTorch parity test is not in CI (it needs the hosted weights); it is rerun by hand only.
- Gates: the entries stay experimental until the acceptance gates run on them; labels are weak (see the #12 card).
- Lower-end and integrated GPUs, laptops and other browsers are not measured; fp16 on WebGPU with `shader-f16` is not
  measured (no such adapter here).
- The decoders run on the page's main thread after each core is final; their time per core was not measured separately.
