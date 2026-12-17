#!/bin/bash
# Multi-GPU (one node, DDP via torchrun) training on ORCD, preemption-safe. Usage (from the repo root):
#   sbatch -o "$HWSEG_WORK/logs/%x-%j.out" train/slurm/train_multi.sbatch configs/smoke.yaml [key.sub=value ...]
# train.batch_size is per GPU; the data stream is split by rank, so a run is reproducible for a fixed GPU count.
# Needs HWSEG_WORK (scratch) and HWSEG_VENV (a venv with CUDA torch and this repo installed); see train/README.md.
# Override the GPU type/count on the command line, e.g. sbatch --gres=gpu:h100:1 ...
#SBATCH -J hwseg-train-ddp
#SBATCH -p mit_preemptable,mit_normal_gpu
#SBATCH --gres=gpu:l40s:2
#SBATCH -c 16
#SBATCH --mem=64G
#SBATCH -t 00:30:00
#SBATCH --requeue
#SBATCH --signal=B:USR1@120
#SBATCH --open-mode=append
#SBATCH -o %x-%j.out

# Allocation guard first: never run on GPUs outside this job's allocation (orcd-remote skill).
GUARD=${HWSEG_ALLOC_GUARD:-$HOME/.orcd-jobs/orcd_alloc_guard.py}
[ -f "$GUARD" ] || { echo "allocation guard not found at $GUARD (set HWSEG_ALLOC_GUARD)" >&2; exit 1; }
python3 "$GUARD" || exit 1

set -uo pipefail
umask 027                                         # run outputs readable by the group, not by everyone
: "${HWSEG_WORK:?set HWSEG_WORK to a scratch directory}" "${HWSEG_VENV:?set HWSEG_VENV to the training venv}"
CFG=${1:?usage: train.sbatch CONFIG.yaml [key=value ...]}; shift
REPO=${HWSEG_REPO:-${SLURM_SUBMIT_DIR:-$PWD}}
[ -f "$CFG" ] || CFG=$REPO/train/$CFG            # accept configs/smoke.yaml relative to train/
export PATH=$HWSEG_VENV/bin:$PATH PYTHONUNBUFFERED=1
# Node-local TMPDIR: DataLoader workers keep sockets in TMPDIR, and on Lustre their cleanup fails (EBUSY).
export TMPDIR=${HWSEG_JOB_TMP:-/tmp}/hwseg-${SLURM_JOB_ID:-$$} XDG_CACHE_HOME=$HWSEG_WORK/cache TORCH_HOME=$HWSEG_WORK/cache/torch
mkdir -p "$TMPDIR"
cd "$REPO"

RUN_DIR=$(python -m hwseg.train "$CFG" "$@" --run-dir) || exit 1
mkdir -p "$RUN_DIR/duct"
echo "job ${SLURM_JOB_ID:-} restart ${SLURM_RESTART_COUNT:-0} on $(hostname) -> $RUN_DIR"

# con-duct forwards only SIGINT, so the pre-timeout / preemption signal is passed on as a STOP file:
# the trainer checkpoints at the next step and exits 3.
# Only the time-limit signal (USR1) requeues: after scancel (TERM) the job must stay cancelled, and after
# `scontrol requeue` (TERM) Slurm requeues it itself.
SIG=
trap 'echo "USR1 (time limit near): asking the trainer to checkpoint"; SIG=USR1; touch "$RUN_DIR/STOP"' USR1
trap 'echo "TERM: asking the trainer to checkpoint"; SIG=TERM; touch "$RUN_DIR/STOP"' TERM
con-duct run -p "$RUN_DIR/duct/{datetime}_${SLURM_JOB_ID:-local}_" --s-i 2 --r-i 30 \
    torchrun --standalone --nnodes=1 --nproc_per_node="${SLURM_GPUS_ON_NODE:-1}" -m hwseg.train "$CFG" "$@" &
PID=$!
while true; do wait $PID; rc=$?; kill -0 $PID 2>/dev/null || break; done
echo "trainer exit $rc"
rm -rf "$TMPDIR"
if [ "$rc" -eq 3 ] && [ "$SIG" != TERM ] && [ -n "${SLURM_JOB_ID:-}" ]; then
    scontrol requeue "$SLURM_JOB_ID" && echo "requeued $SLURM_JOB_ID"
fi
exit $rc
