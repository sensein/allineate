# Segmentation runtime benchmarks (issue #4)

Tiles per second of each backend, run through the segmentation runtime exactly as the page runs a job: the runtime's module
Web Worker, the runner (guards, cache off) and the backend's own tiling, in headless Chromium 131 driven by Playwright.

- Script: [`scripts/bench_runtime.mjs`](../../scripts/bench_runtime.mjs); on a Slurm node:
  [`scripts/run_bench_runtime.sh`](../../scripts/run_bench_runtime.sh) (never on a login node).
- Raw results: [`docs/dev/bench/`](bench/) (one JSON file per run: device, limits, options, every tile's time, and the
  hardware: GPU, WebGPU adapter, CPU model and cores, Slurm partition; never the host).
- A tile's time is reading the chunks (from memory: see below) + the model on the GPU + readback + labelling (3-D connected
  components for cells, in the worker, on the CPU) + transfer of the labels to the page. The program backends also report
  the model part (`model`: read, GPU and readback) and the labelling part (`labels`).
- Data: `synthetic` is the runtime's deterministic synthetic pyramid (no network, the same on every run); `real` is the
  DANDI 000108 YO strip used by the acceptance gates (`docs/models/gates/reference_strips.json`), centred: a warm-up run of
  the same job streams its chunks first, so the timed run does not measure the network. Synthetic runs warm up on one tile
  (program upload, pipeline compilation, weights).
- Tiled models run 2 x 2 tiles (`--tiles 2`) of the core the backend picks on the device, at level 1, on 9 output planes (13 planes
  read with the z halo); SwiftShader runs use 1 tile of a 128-voxel core (192 x 192 read). One-pass models (`hier_regions`,
  the `regions` composite) run one pass over a fixed box. `nd_cellfinder` runs 5 planes (21 read with its z context) on its
  192-voxel core.
- Main-thread stall: the longest gap of a 10 ms timer on the page while the job runs, minus 10 ms.

```bash
# hardware WebGPU on a GPU node
sbatch -p mit_normal_gpu --gres=gpu:l40s:1 -t 30 -c 8 --mem 32G scripts/run_bench_runtime.sh hw docs/dev/bench/runtime_l40s_synthetic.json --ref
sbatch -p mit_normal_gpu --gres=gpu:l40s:1 -t 30 -c 8 --mem 32G scripts/run_bench_runtime.sh hw docs/dev/bench/runtime_l40s_real.json --data real
# software WebGPU (SwiftShader, as in CI) on a CPU node
sbatch -p mit_normal -t 120 -c 8 --mem 32G scripts/run_bench_runtime.sh swiftshader docs/dev/bench/runtime_swiftshader_synthetic.json --tiles 1
```

Both need Playwright and its Chromium (`PW_DIR`, a directory with `node_modules/playwright`, and `PLAYWRIGHT_BROWSERS_PATH`).

## Real GPU: NVIDIA L40S

2026-12-16, an ORCD GPU node (`mit_normal_gpu`; host CPU Intel Xeon Platinum 8562Y+, 8 CPUs requested), headless
Chromium 131.0.6778.33 (Playwright) with `--enable-unsafe-webgpu --enable-features=Vulkan,UnsafeWebGPU --use-angle=vulkan
--disable-vulkan-surface --ignore-gpu-blocklist --headless=new`.
WebGPU in the runtime's module worker: adapter `nvidia` / `lovelace` (not a fallback adapter), `maxStorageBufferBindingSize`
4294967292, `maxBufferSize` 4294967296. Hardware WebGPU works in the worker with these flags; no fallback was needed.
Files: `bench/runtime_l40s_real.json`, `bench/runtime_l40s_synthetic.json`.

| model | backend | tile read (y, x, z planes) | ms / tile, real | ms / tile, synthetic | tiles / s, real | model / labelling ms, real | main-thread stall |
| ----- | ------- | --------------------- | --------------: | -------------------: | --------------: | -------------------------: | ----------------: |
| hier_vessels | webgpu-hier | 401 x 401 x 13 | 3960 | 3962 | 0.25 | 3862 / 35 | 0 ms |
| hier_cells | webgpu-hier | 414 x 414 x 13 | 3917 | 3733 | 0.26 | 3672 / 186 | 4 ms |
| fable_blobs_v2 | webgpu-program | 512 x 512 x 13 | 2938 | 5112 | 0.34 | 497 / 2614 | 12 ms |
| fable_vessels_v2 | webgpu-program | 512 x 512 x 13 | 484 | 383 | 2.06 | 434 / 50 | 0 ms |
| hier_regions (one pass, level 3) | webgpu-hier | 256 x 800 x 1 | 972 | 1020 | 1.03 | | 0 ms |
| regions (composite, one pass, level 5) | composite | 64 x 204 x 1 | 29 | 25 | 34.7 | | 0 ms |
| nd_cellfinder | classical-js | 224 x 224 x 21 | 272 | 321 | 3.67 | | 1 ms |
| nd_stardist | onnxruntime-web | | not measured | not measured | | | |

The hierarchical tiles are 401 and 414 voxels wide because program tiles are sized for buffers of at most 1 GiB (the memory
guard in `geometry.ts`). Sized for the L40S's 4 GiB bindings (512 x 512 x 13, synthetic data, before the guard),
a tile took 5471 ms (`hier_vessels`) and 4931 ms (`hier_cells`): per voxel of tile core, the guarded tiles cost 28% and 24%
more (the 32-voxel overlap is a larger share of a smaller tile). Without the guard the pilot runs out of memory on this GPU:
`hier_vessels` on 9 planes at 3 um/px stops with "Array buffer allocation failed" in the hook this branch starts from
(Slurm job 33334250), and continuous mode on 25 planes failed the same way in the runtime before the guard (job 33331455).

## Software WebGPU: SwiftShader (as in CI)

2026-12-16, an ORCD CPU node (`mit_normal`; AMD EPYC 9474F, 8 CPUs requested), same Chromium; adapter `google` /
`swiftshader` (a fallback
adapter), 1 GiB buffer limits. One tile of a 128-voxel core (192 x 192 read). Files: `bench/runtime_swiftshader_real.json`,
`bench/runtime_swiftshader_synthetic.json`.

| model | backend | tile read (y, x, z planes) | ms / tile, real | ms / tile, synthetic | model / labelling ms, real | main-thread stall |
| ----- | ------- | --------------------- | --------------: | -------------------: | -------------------------: | ----------------: |
| hier_vessels | webgpu-hier | 192 x 192 x 13 | 132392 | 129492 | 132379 / 13 | 1 ms |
| hier_cells | webgpu-hier | 192 x 192 x 13 | 121116 | 123896 | 121091 / 25 | 1 ms |
| fable_blobs_v2 | webgpu-program | 192 x 192 x 13 | 6357 | 6434 | 6292 / 64 | 0 ms |
| fable_vessels_v2 | webgpu-program | 192 x 192 x 13 | 20434 | 20015 | 20426 / 8 | 7 ms |
| hier_regions (one pass, level 3) | webgpu-hier | 256 x 800 x 1 | 512927 | 509911 | | 4 ms |
| regions (composite, one pass, level 5) | composite | 64 x 204 x 1 | 9300 | 8639 | | 0 ms |
| nd_cellfinder | classical-js | 160 x 160 x 21 | 162 | 166 | | 0 ms |

SwiftShader times vary by about a factor of 2 between runs: an earlier run on another node with the same CPU (AMD EPYC
9474F, 8 CPUs requested, `mit_quicktest`, synthetic data) took 68 s (`hier_vessels`), 64 s (`hier_cells`), 4.0 s
(`fable_blobs_v2`), 9.7 s (`fable_vessels_v2`), 282 s (`hier_regions`) and 5.0 s (composite) for the same tiles. The cause
was not investigated; the nodes are shared with other jobs.

## GPU steps of a program tile (#163)

A program tile goes to the GPU in steps, so that a cancel does not have to wait for the whole tile. Each wait and each cut dispatch
costs time on a fast GPU, so a tile predicted to take less than 250 ms goes out whole. `scripts/bench_steps.mjs` compares this
checkout with other code: the two take turns in one page on one device. `--values` also compares every channel of every `fable_*`
program bit for bit.

```bash
git archive origin/main demo | tar -x -C <dir>
PW_DIR=<dir with node_modules/playwright> node scripts/bench_steps.mjs hw <dir>/demo out.json --runs 15 --values   # on a GPU node
```

2026-12-24, NVIDIA L40S, 15 runs each, against main without steps (3c13fcee). ms, median (quartiles). "Free after a cancel" is the
time from a cancel at a random moment of the tile until the device is free: median, longest.

| program, tile (z x y x x) | main | with steps | first tile of a program: main, with steps | free after a cancel |
| ------------------------- | ---: | ---------: | ----------------------------------------: | ------------------: |
| fable_blobs_v2, 5 x 562 x 562 | 38.4 (38.3-38.5) | 38.5 (38.4-38.5) | 38.6, 39.9 | 22.6, 37.2 |
| fable_vessels_v2, 5 x 400 x 400 | 35.2 (35.1-35.3) | 35.2 (35.1-35.3) | 35.3, 36.6 | 18.1, 34.0 |
| fable_blobs_v2, 21 x 226 x 226 | 25.5 (25.3-25.6) | 25.5 (25.5-25.6) | 25.5, 25.4 | 13.4, 24.9 |
| fable_vessels_v2, 21 x 512 x 512 | 227.9 (227.4-228.5) | 229.3 (227.9-230.1) | 229.8, 230.6 | 116.3, 222.3 |
| fable_tissue, 1 x 1024 x 1024 | 97.6 (96.8-97.8) | 97.6 (97.3-97.8) | 96.3, 104.3 | 49.8, 95.2 |
| fable_layers, 1 x 256 x 256 | 62.5 (62.3-63.4) | 62.5 (62.3-62.9) | 62.9, 71.1 | 31.3, 60.6 |

## What the numbers say

- **Hierarchical models are bound by the model part** (97-99% of a tile): about 4 s per 401 x 401 x 13 tile on the L40S,
  0.25 tiles/s. In the browser test a full view of `hier_vessels` on 9 planes took 15 s at 1.2 um/px (6 tiles) and 26 s at
  4 um/px (12 tiles) on the L40S, streaming from DANDI included (job 33333044).
- **Cell models are bound by labelling**: `fable_blobs_v2` spends 0.4-0.5 s in the model and 2.6-4.7 s in 3-D connected
  components, on the CPU in the worker (more on the synthetic data, which has more objects). Connected components on the
  GPU is the next speed-up for cells; the vessel model (a mask, cheap to label) runs at 2-2.6 tiles/s.
- **Against the GPU timing gate** (`docs/models/gates/gpu_time.json`, an H100, the GPU work alone, measured on the page):
  `fable_blobs_v2` 0.11 s per 21 x 512 x 512 tile and `hier_vessels` 2.1 s per 29 x 512 x 512 tile there, against model
  parts of 0.4-0.5 s and about 3.9 s here for smaller tiles. The model part here also counts reading the tile, the engines'
  CPU-side buffers and readback, and the GPUs differ, so the numbers are not directly comparable; the gap has not been
  profiled yet (the hierarchical engine's CPU-side stage-0 arrays are the first suspect).
- **SwiftShader is about 100 times slower** than the L40S for the GPU work (`hier_vessels`: 145 times per voxel read;
  `fable_blobs_v2`'s model part: 90 times). CI therefore runs the browser test on 1 plane at coarse zoom; it takes about
  5 minutes on an ORCD CPU node (job 33337050).
- **The page stays responsive**: the longest main-thread stall while a job ran in the worker was 12 ms on the L40S and
  16 ms on SwiftShader, over all runs.
- **Cancel**: in the browser test a pan ends the running job 1-2 ms after the pan, on SwiftShader and on the L40S (jobs
  33337050, 33336026); a worker still busy with a GPU tile 1.5 s after a cancel is terminated and replaced.

## Not measured

- `nd_stardist` (onnxruntime-web, `--ref`): fetching its weights from Hugging Face answered HTTP 405 on the compute nodes, so
  the benchmark reports it as not measured. The browser test runs the other reference model, `nd_cellfinder`, through the
  runtime (6 tiles; 4-6 s for a view in most runs, up to 19 s when streaming from DANDI was slow).
