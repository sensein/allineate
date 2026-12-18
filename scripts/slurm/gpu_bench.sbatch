#!/bin/bash
# Real-GPU recipe: headless Chromium with hardware WebGPU (Dawn over Vulkan) on a GPU node, through the group's allocation
# guard, timing what the page and the CI tests already run. From the repo root:
#   sbatch scripts/slurm/gpu_bench.sbatch                (an RTX PRO 6000; another type: sbatch -p mit_normal_gpu --gres=gpu:h100:1 ...)
# Environment (sbatch passes yours on): HWSEG_ALLOC_GUARD, the allocation guard (default ~/.orcd-jobs/orcd_alloc_guard.py, see
#   train/README.md); node 22 on PATH and this checkout's npm packages with Playwright's Chromium (PLAYWRIGHT_BROWSERS_PATH);
#   NG_DIST, a Neuroglancer build to reuse; E2E_LOG_DIR as in e2e.sbatch. Results go to $E2E_LOG_DIR/gpu-bench-<job>/ and a
#   summary to $E2E_LOG_DIR/gpu-bench-<job>.log, never inside the checkout. What is measured (docs/dev/E2E.md):
#   1. gpu_time.json  scripts/model_gates/gpu_time.mjs hw: GPU compute + readback per view of each menu model with a gate report,
#      at every zoom of its band (synthetic data, 1600 x 900 px panel, 9 planes). Not streaming, exposure or labeling.
#   2. hier_gputest.log  demo/test/hier_gputest.mjs hw: the hierarchical programs on the GPU against the Python golden (pass/fail)
#      and the milliseconds of each program on its golden crop.
#   3. e2e/smoke.json  demo/test/smoke_test.mjs with WEBGPU=hw on the assembled site: the whole page as a visitor uses it; wall
#      seconds of the blob demo (Pyodide) and of the stable hier_regions model on the default view (streaming from DANDI
#      included), and the adapter the page got (a check fails if it is not a hardware adapter).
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
echo "== 1. per-view compute time of the gated models (scripts/model_gates/gpu_time.mjs hw)"
PW_DIR="$REPO" timeout 1200 node scripts/model_gates/gpu_time.mjs hw "$OUT/gpu_time.json" >"$OUT/gpu_time.log" 2>&1 || { echo "gpu_time failed"; rc=1; }
echo "== 2. hierarchical programs on the GPU vs the Python golden (demo/test/hier_gputest.mjs hw)"
DEMO_ROOT="$REPO/demo" timeout 600 node demo/test/hier_gputest.mjs hw >"$OUT/hier_gputest.log" 2>&1 || { echo "hier_gputest failed"; rc=1; }
echo "== 3. the page with hardware WebGPU (smoke test, WEBGPU=hw)"
WEBGPU=hw bash scripts/e2e.sh --only smoke --out "$OUT/e2e" >"$OUT/smoke.log" 2>&1 || { echo "smoke (WEBGPU=hw) failed"; rc=1; }

echo "== summary"
node --input-type=module - "$OUT" <<'JS'
import fs from 'fs'; import path from 'path';
const out = process.argv[2], read = (f) => { try { return fs.readFileSync(path.join(out, f), 'utf8'); } catch { return null; } };
const gt = JSON.parse(read('gpu_time.json') || 'null');
if (gt) {
  const a = gt.adapter || {};
  console.log(`adapter (gpu_time): ${a.vendor} ${a.architecture} ${a.description} fallback=${a.isFallbackAdapter}`);
  for (const [m, rows] of Object.entries(gt.models || {})) {
    const ok = rows.filter((r) => r.view_s !== undefined), worst = ok.reduce((w, r) => (r.view_s > w.view_s ? r : w), { view_s: -1 });
    const err = rows.filter((r) => r.error).length, refused = rows.filter((r) => !r.accepted).length;
    console.log(`  ${m.padEnd(18)} ${ok.length} zooms timed, slowest view ${worst.view_s} s at ${worst.p} um/px` +
      `${refused ? `, ${refused} refused` : ''}${err ? `, ${err} errors` : ''}`);
  }
} else console.log('gpu_time.json missing');
const hg = read('hier_gputest.log'), hj = hg && hg.slice(hg.indexOf('{'));
try {
  const r = JSON.parse(hj), ms = Object.entries(r).filter(([k]) => k.endsWith('.ms')).map(([k, v]) => `${k.slice(0, -3)} ${v} ms`);
  console.log(`hier_gputest: ${r.summary && r.summary.pass ? 'PASS' : 'FAIL'}; ${ms.join(', ')}`);
} catch { console.log('hier_gputest: no result (see hier_gputest.log)'); }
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
