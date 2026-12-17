#!/bin/bash
# Slab context maps for the issue #17 region heads, on ORCD (see scripts/slab_context.py):
#   HWSEG_WORK=/your/scratch/hwseg-work bash scripts/slab_context.sh [OUT]
# A Slurm array streams each snapshot-bank acquisition's slab at about 40 um from DANDI (restart safe: finished
# acquisitions are skipped), then one job writes index.json, SHA256SUMS and the contact sheet.
# Env: HWSEG_WORK (required), BANK (default $HWSEG_WORK/snapshot-bank/v1), VENV, PARTITIONS, MEM.
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
: "${HWSEG_WORK:?set HWSEG_WORK to a scratch directory you own}"
BANK=${BANK:-$HWSEG_WORK/snapshot-bank/v1}
OUT=${1:-$HWSEG_WORK/slab-context/v1}
VENV=${VENV:-$HWSEG_WORK/venv}
PARTITIONS=${PARTITIONS:-mit_preemptable,mit_normal}
PY="$VENV/bin/python"
mkdir -p "$OUT/logs"
N=$(PYTHONPATH="$REPO/src" "$PY" -c "import json,sys; print(len(json.load(open(sys.argv[1]))['tasks']))" "$BANK/plan.json")
AID=$(sbatch --parsable -J slabctx -p "$PARTITIONS" --requeue -t 01:00:00 -c 4 --mem=${MEM:-32G} --array=0-$((N - 1)) \
  -o "$OUT/logs/fetch-%A_%a.out" --chdir "$REPO" \
  --wrap "umask 027; export PYTHONPATH=$REPO/src OMP_NUM_THREADS=4; $PY $REPO/scripts/slab_context.py fetch --bank $BANK --out $OUT --task \$SLURM_ARRAY_TASK_ID")
echo "fetch array: $AID ($N acquisitions)"
JID=$(sbatch --parsable -J slabctx-idx -p mit_quicktest -t 00:15:00 -c 2 --mem=8G --dependency=afterany:$AID \
  -o "$OUT/logs/index-%j.out" --chdir "$REPO" \
  --wrap "umask 027; export PYTHONPATH=$REPO/src; $PY $REPO/scripts/slab_context.py index --out $OUT && $PY $REPO/scripts/slab_context.py sheet --out $OUT")
echo "index: $JID (after $AID)"
