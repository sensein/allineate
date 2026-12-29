#!/usr/bin/env bash
# Run the level-set prototype (issue #156): phantom accuracy, the #155 benchmark at levels 3-6 (consistency), the
# browser-cost timing and the figures. Needs ALLINEATE_WORK (bank, U-Net run, venv) and, optionally, the tools of
# build_tools.sh (LAYNII_DIR, CBSTOOLS_CP, JAVA). Run on a compute node (CPU is enough).
#   OUT (default $ALLINEATE_WORK/levelsets-run), RUN_DIR (default $ALLINEATE_WORK/runs/unet3d-inlog), PY (python to use)
set -euo pipefail
: "${ALLINEATE_WORK:?set ALLINEATE_WORK}"
OUT=${OUT:-$ALLINEATE_WORK/levelsets-run}
RUN_DIR=${RUN_DIR:-$ALLINEATE_WORK/runs/unet3d-inlog}
PY=${PY:-python}
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
export PYTHONPATH="$REPO/src${PYTHONPATH:+:$PYTHONPATH}"
KEEP=${KEEP:-}
$PY -m allineate.levelsets phantom --out "$OUT/phantom"
$PY -m allineate.levelsets cost --out "$OUT/cost"
# SHA256SUMS: optional checksum file for the bank shards (default: the one in the run's config.yaml)
$PY -m allineate.levelsets bank --out "$OUT/bank" --run "$RUN_DIR" ${MAX_VIEWS:+--max-views $MAX_VIEWS} \
  ${CASES:+--cases $CASES} ${SHA256SUMS:+data.sha256sums=$SHA256SUMS} ${KEEP:+--keep $KEEP}
$PY -m allineate.levelsets figures --out "$OUT/figures" --bench "$OUT/bank"
