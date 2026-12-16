#!/bin/bash
# Time-budget gate on a Slurm node (never on the login node). Hardware WebGPU on a GPU node:
#   sbatch -p ou_bcs_high --gres=gpu:1 -t 15 -c 8 --mem 32G scripts/model_gates/run_gpu_time.sh hw docs/models/gates/gpu_time.json
# Software WebGPU (SwiftShader) on a CPU node:
#   sbatch -p mit_quicktest -t 15 -c 8 --mem 32G scripts/model_gates/run_gpu_time.sh swiftshader docs/models/gates/gpu_time_swiftshader.json
# Needs Playwright + Chromium in $PW_DIR (default: $G/pw with browsers in $PW_DIR/browsers).
set -euo pipefail
G=${HWSEG_SCRATCH:-$HOME/hwseg-scratch}   # scratch dir holding venv/ (and pw/ with Playwright); set HWSEG_SCRATCH
export PW_DIR=${PW_DIR:-$G/pw}
export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-$PW_DIR/browsers}
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
[ -n "${SLURM_SUBMIT_DIR:-}" ] && ROOT=$SLURM_SUBMIT_DIR
cd "$ROOT"
nvidia-smi -L 2>/dev/null || true
node scripts/model_gates/gpu_time.mjs "${1:-hw}" "${2:-}"
