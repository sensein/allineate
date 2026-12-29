#!/bin/bash
# The end-to-end suite (scripts/e2e.sh: every tests/browser/*_test.mjs, software WebGPU as in CI) on a CPU node. From the repo root:
#   sbatch scripts/slurm/e2e.sbatch [scripts/e2e.sh options, e.g. --only smoke,trace or --live https://sensein.github.io/allineate/]
# Environment (sbatch passes yours on): node 22 on PATH and the npm packages installed for this checkout (docs/dev/E2E.md);
#   PLAYWRIGHT_BROWSERS_PATH if the browsers live outside the default cache; NG_DIST, a Neuroglancer build to reuse (else
#   build/ng-dist, built from the pinned commit if missing); E2E_LOG_DIR, where logs and results go (default $ALLINEATE_WORK/logs,
#   else ~/allineate-logs): the run writes $E2E_LOG_DIR/e2e-<job>.log and $E2E_LOG_DIR/e2e-<job>/ (per-test logs, screenshots).
# Slurm's own output file is on the node's /tmp and only matters if the job dies before its first line; nothing is written
# inside the checkout. Override the resources on the command line (sbatch -p mit_quicktest -t 15 ... for --only smoke).
#SBATCH -J allineate-e2e
#SBATCH -p mit_normal
#SBATCH -c 8
#SBATCH --mem=32G
#SBATCH -t 02:00:00
#SBATCH -o /tmp/%x-%j.out
set -uo pipefail
umask 027                                         # logs and screenshots readable by the group, not by everyone
REPO=${E2E_REPO:-${SLURM_SUBMIT_DIR:-$PWD}}
[ -x "$REPO/scripts/e2e.sh" ] || { echo "run sbatch from the repo root (or set E2E_REPO): no scripts/e2e.sh in $REPO" >&2; exit 2; }
LOG_DIR=${E2E_LOG_DIR:-${ALLINEATE_WORK:+$ALLINEATE_WORK/logs}}; LOG_DIR=${LOG_DIR:-$HOME/allineate-logs}
mkdir -p "$LOG_DIR" || exit 2
JOB=${SLURM_JOB_ID:-$$}
exec > >(tee -a "$LOG_DIR/e2e-$JOB.log") 2>&1
echo "e2e job $JOB on $(nproc) CPUs, $(date -Is); repo $(git -C "$REPO" log -1 --format=%h 2>/dev/null)"
OUT=(); case " $* " in *" --out "*) ;; *) OUT=(--out "$LOG_DIR/e2e-$JOB") ;; esac
bash "$REPO/scripts/e2e.sh" "${OUT[@]}" "$@"
rc=$?
echo "e2e job $JOB exit $rc"
exit $rc
