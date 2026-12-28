#!/bin/bash
# Real-GPU recipe: headless Chromium with hardware WebGPU (Dawn over Vulkan) on a GPU node, through the group's allocation
# guard, timing the whole page as a visitor uses it. From the repo root:
#   sbatch scripts/slurm/gpu_bench.sbatch                (an RTX PRO 6000; another type: sbatch -p mit_normal_gpu --gres=gpu:h100:1 ...)
# Environment (sbatch passes yours on): HWSEG_ALLOC_GUARD, the allocation guard (default ~/.orcd-jobs/orcd_alloc_guard.py, see
#   train/README.md); node 22 on PATH and this checkout's npm packages with Playwright's Chromium (PLAYWRIGHT_BROWSERS_PATH);
#   NG_DIST, a Neuroglancer build to reuse; E2E_LOG_DIR as in e2e.sbatch. Results go to $E2E_LOG_DIR/gpu-bench-<job>/ and a
#   summary to $E2E_LOG_DIR/gpu-bench-<job>.log, never inside the checkout.
# What is measured (docs/dev/E2E.md): e2e/smoke.json, demo/test/smoke_test.mjs with WEBGPU=hw on the assembled site: wall seconds of the
#   blob demo (Pyodide) and of the tiny network on a small view (streaming from DANDI included), and the adapter the page got (a check
#   fails if it is not a hardware adapter).
#SBATCH -J allineate-gpu-bench
#SBATCH -p mit_preemptable
#SBATCH --gres=gpu:rtx_pro_6000:1
#SBATCH -c 8
#SBATCH --mem=32G
#SBATCH -t 00:45:00
#SBATCH -o /tmp/%x-%j.out
set -uo pipefail
umask 027
REPO=${E2E_REPO:-${SLURM_SUBMIT_DIR:-$PWD}}
[ -x "$REPO/scripts/e2e.sh" ] || { echo "run sbatch from the repo root (or set E2E_REPO): no scripts/e2e.sh in $REPO" >&2; exit 2; }
LOG_DIR=${E2E_LOG_DIR:-${HWSEG_WORK:+$HWSEG_WORK/logs}}; LOG_DIR=${LOG_DIR:-$HOME/allineate-logs}
JOB=${SLURM_JOB_ID:-$$} OUT="$LOG_DIR/gpu-bench-${SLURM_JOB_ID:-$$}"
mkdir -p "$OUT" || exit 2
exec > >(tee -a "$LOG_DIR/gpu-bench-$JOB.log") 2>&1

# Allocation guard before any GPU work: never run on GPUs outside this job's allocation (never bypass it; if it refuses on a
# node, resubmit with another GPU type or --exclude that node).
GUARD=${HWSEG_ALLOC_GUARD:-$HOME/.orcd-jobs/orcd_alloc_guard.py}
[ -f "$GUARD" ] || { echo "allocation guard not found at $GUARD (set HWSEG_ALLOC_GUARD)"; exit 1; }
python3 "$GUARD" || { echo "the allocation guard refused this node: nothing was run"; exit 1; }

cd "$REPO" || exit 2
echo "gpu bench job $JOB, $(date -Is), repo $(git log -1 --format=%h 2>/dev/null)"
nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader
rc=0
echo "== the page with hardware WebGPU (smoke test, WEBGPU=hw)"
WEBGPU=hw bash scripts/e2e.sh --only smoke --out "$OUT/e2e" >"$OUT/smoke.log" 2>&1 || { echo "smoke (WEBGPU=hw) failed"; rc=1; }

echo "== summary"
node --input-type=module - "$OUT" <<'JS'
import fs from 'fs'; import path from 'path';
const out = process.argv[2], read = (f) => { try { return fs.readFileSync(path.join(out, f), 'utf8'); } catch { return null; } };
const sm = JSON.parse(read('e2e/smoke.json') || 'null');
if (sm) {
  console.log(`smoke (WEBGPU=hw): ${sm.checks.filter((c) => c.ok).length}/${sm.checks.length} checks, ${sm.total_s} s; adapter ${JSON.stringify(sm.adapter)}`);
  for (const c of sm.checks.filter((x) => x.s !== undefined || !x.ok)) {
    console.log(`  ${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.s === undefined ? '' : ` (${c.s} s)`}`);
  }
} else console.log('smoke.json missing (see smoke.log)');
JS
echo "gpu bench job $JOB exit $rc; results in $OUT"
exit $rc
