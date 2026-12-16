#!/bin/bash
# Content gates on a Slurm CPU node (streams crops from DANDI; never on the login node):
#   sbatch -p mit_preemptable --requeue -t 120 -c 16 --mem 64G scripts/model_gates/run_content.sh docs/models/gates/content.json [--models a,b]
set -euo pipefail
G=${G:-/orcd/scratch/bcs/002/satra/hwseg-tmp}
ROOT=${SLURM_SUBMIT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}
cd "$ROOT"
export OMP_NUM_THREADS=${SLURM_CPUS_PER_TASK:-8} PYTHONPATH=$ROOT/src
"$G/venv/bin/python" scripts/model_gates/content.py "$@"
