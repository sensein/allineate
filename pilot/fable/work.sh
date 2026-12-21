# Sourced by the pilot's run_*.sh and sb.sh (run those from the repository root); not a script on its own.
# The pilot kept its crop banks and outputs in a scratch directory, now read from HWSEG_WORK (see pilot/README.md):
#   $HWSEG_WORK/fable/bank.{npz,json}, $HWSEG_WORK/fable/slabbank.{npz,json} (inputs), $HWSEG_WORK/fable/out/<tag>/ (outputs).
: "${HWSEG_WORK:?set HWSEG_WORK to your scratch directory (the pilot scripts read and write \$HWSEG_WORK/fable)}"
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
export PYTHONPATH=$ROOT/src${PYTHONPATH:+:$PYTHONPATH}
R=${HWSEG_VENV:-$HWSEG_WORK/venv}/bin/python   # runs a pilot script; any venv with numpy, scipy, torch and matplotlib
F=$HWSEG_WORK/fable
