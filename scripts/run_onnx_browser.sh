#!/bin/bash
# Browser parity and benchmarks of the 'onnx' backend (issue #15) on a Slurm node, never on a login node:
#   sbatch -p <gpu partition> --gres=gpu:l40s:1 -t 60 -c 8 --mem 32G scripts/run_onnx_browser.sh hw OUT_DIR       # hardware WebGPU
#   sbatch -p <cpu partition> -t 60 -c 8 --mem 32G scripts/run_onnx_browser.sh swiftshader OUT_DIR                # CPU node: WASM
# Needs GOLDEN (the output of scripts/snapshots/onnx_parity_golden.py of sensein/anyzoom); WEIGHTS (a directory with the registry's unet3d.onnx and
# unet3d.fp16.onnx from Hugging Face) answers the weight downloads locally when set (scripts/weights_route.mjs);
# npm ci in this checkout (Playwright, ONNX Runtime Web) and PLAYWRIGHT_BROWSERS_PATH. Writes OUT_DIR/onnx_parity_<mode>.json
# and OUT_DIR/onnx_bench_<mode>*.json (docs/dev/ONNX-BROWSER.md). With SITE (an assembled site: bash scripts/assemble_pages.sh
# <dir>) it also runs tests/browser/onnx_csp_test.mjs: unet3d_tissue in the page's runtime worker under the site's policy.
set -uo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# sbatch runs a copy of this script from its spool directory: then the checkout is the directory it was submitted from
[ -f "$ROOT/scripts/bench_onnx.mjs" ] || ROOT=${SLURM_SUBMIT_DIR:-$ROOT}
cd "$ROOT"
MODE=${1:?hw or swiftshader}; OUT=${2:?output directory}; mkdir -p "$OUT"
: "${GOLDEN:?set GOLDEN}"
# nvidia-smi prints "No devices were found" on stdout on a node without a GPU: keep the name only when it succeeds
GPU_NAME=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null) && GPU_NAME=$(head -1 <<<"$GPU_NAME") || GPU_NAME=""; export GPU_NAME
echo "gpu ${GPU_NAME:-none}"
rc=0
if [ "$MODE" = hw ]; then EPS=auto,wasm; else EPS=auto; fi
GPU=$MODE EPS=$EPS OUT="$OUT/onnx_parity_$MODE.json" node tests/browser/onnx_parity_test.mjs || rc=1
if [ "$MODE" = hw ]; then node scripts/bench_onnx.mjs hw "$OUT/onnx_bench_hw.json" --eps auto,wasm --tiles 3 || rc=1
else node scripts/bench_onnx.mjs swiftshader "$OUT/onnx_bench_swiftshader.json" --eps auto,webgpu --tiles 1 || rc=1; fi
node scripts/bench_onnx.mjs "$MODE" "$OUT/onnx_bench_${MODE}_wasm4.json" --eps wasm --tiles 2 --isolate || rc=1
if [ -n "${SITE:-}" ]; then
  GPU=$MODE EPS=auto SHOT_DIR="$OUT" node tests/browser/onnx_csp_test.mjs || rc=1   # the backend's choice of provider, on the PyTorch references
else echo "onnx_csp: skipped (set SITE to an assembled site)"; fi
exit $rc
