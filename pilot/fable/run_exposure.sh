#!/bin/bash
set -eo pipefail
R=/orcd/scratch/bcs/002/satra/hwseg-tmp/run_py.sh
FABLE_OVR="$1" $R pilot/fable/make_exposure.py pilot/fable/fable_exposure.json
$R pilot/fable/fable_check.py exposure pilot/fable/fable_exposure.json --levels 0,1,2,3,4,5
