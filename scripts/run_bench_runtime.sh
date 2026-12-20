#!/bin/bash
# Runtime benchmarks (scripts/bench_runtime.mjs) on a Slurm node, never on a login node. Hardware WebGPU on a GPU node:
#   sbatch -p mit_normal_gpu --gres=gpu:1 -t 30 -c 8 --mem 32G scripts/run_bench_runtime.sh hw docs/dev/bench/runtime_hw.json
# Software WebGPU (SwiftShader, as in CI) on a CPU node:
#   sbatch -p mit_normal -t 60 -c 8 --mem 32G scripts/run_bench_runtime.sh swiftshader docs/dev/bench/runtime_swiftshader.json
# Needs Playwright + Chromium: PW_DIR (a directory with node_modules/playwright; default: this checkout) and
# PLAYWRIGHT_BROWSERS_PATH. Extra arguments go to the benchmark (--core N, --tiles K, --cases a,b, --ref).
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# sbatch runs a copy of this script from its spool directory: then the checkout is the directory it was submitted from
[ -f "$ROOT/scripts/bench_runtime.mjs" ] || ROOT=${SLURM_SUBMIT_DIR:-$ROOT}
cd "$ROOT"
export PW_DIR=${PW_DIR:-$ROOT}
GPU_NAME=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1 || true)
export GPU_NAME
# hardware, not the host: results are committed (scripts/bench_record.mjs)
echo "partition ${SLURM_JOB_PARTITION:-?} gpu ${GPU_NAME:-none} cpu $(lscpu 2>/dev/null | sed -n 's/^Model name: *//p' | head -1)"
node scripts/bench_runtime.mjs "$@"
