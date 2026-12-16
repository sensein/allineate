// Coverage gate (issue #6): does a model run cover the whole field of view? Plans every run with the hook's own planner
// (demo/plan.js) on the reference strips' real pyramid geometry, for every zoom x position in registry.gates.coverage.
// No GPU and no network: the device limits come from the registry (measured on the reference GPU by scripts/model_gates/gpu_time.mjs).
//   node scripts/model_gates/coverage.mjs [--write]   -> prints a summary; --write updates docs/models/gates/coverage.json
// Pass rule: every view inside the model's declared zoom band is accepted, and every view the hook accepts (in band or not) runs all
// of its tiles over the padded field of view (otherwise the app would show a partial result: "the N tiles nearest the centre were run").
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { planRun } = await import(path.join(ROOT, 'demo/plan.js'));
const { parseProgram } = await import(path.join(ROOT, 'demo/engine.js'));
const { parseHier, isHier } = await import(path.join(ROOT, 'demo/hier.js'));
const { REF } = await import(path.join(ROOT, 'demo/nd/nd-seg.js'));

export function coverage(reg, strips, opts = {}) {
  const G = reg.gates.coverage, limits = opts.limits || G.limits, idx = JSON.parse(fs.readFileSync(path.join(ROOT, 'demo/models/index.json'), 'utf8'));
  const load = (k) => { const t = fs.readFileSync(path.join(ROOT, 'demo/models', idx[k].file), 'utf8'); return isHier(t) ? parseHier(t) : parseProgram(t); };
  const out = {};
  for (const m of reg.models) {
    if (m.role !== 'menu' || !m.gate_report) continue;
    const st = m.input.stains[0], strip = strips.find((s) => s.stain === (st === 'CD31' ? 'LEC' : st)) || strips[0], levels = strip.levels, L0 = levels[0];
    const M = REF[m.id] || null, prog = !M && m.backend !== 'composite' ? load(m.id) : null, progs = m.backend === 'composite' ? m.components.filter((c) => c !== 'exposure').map(load) : null;
    const band = m.zoom_um_per_px || [0, Infinity], views = [];
    for (const p of G.zooms_um_per_px) for (const [fx, fy] of G.positions) {
      const [W, H] = G.panel_px, cx = fx * L0.shape[2], cy = fy * L0.shape[1], ex = (p * W) / L0.sp[2], ey = (p * H) / L0.sp[1];
      const view = { gx: [cx - ex / 2, cx + ex / 2], gy: [cy - ey / 2, cy + ey / 2] };
      const r = planRun({ key: m.id, prog, progs, M, levels, view, lz: L0.shape[0] / 2, fovW: W, limits, nz: G.depth_planes ?? 9, diamUm: st === 'NN' ? 16 : 10 });
      const inBand = p >= band[0] && p <= band[1], pass = (inBand ? r.accepted : true) && (!r.accepted || r.covers);
      views.push({ p, pos: [fx, fy], inBand, accepted: r.accepted, covers: !!r.covers, level: r.level ?? null, tiles: r.tiles ?? 0, used: r.used ?? 0, pass, ...(r.reason ? { reason: r.reason } : {}) });
    }
    const fails = views.filter((v) => !v.pass);
    out[m.id] = { strip: `${strip.stain} ${strip.sample} strip ${strip.chunk}`, band, pass: fails.length === 0, views: views.length, failing: fails.length,
      worst: fails.length ? fails.reduce((a, b) => (b.used / Math.max(b.tiles, 1) < a.used / Math.max(a.tiles, 1) ? b : a)) : null,
      covered_zooms: [...new Set(views.filter((v) => v.accepted && v.covers).map((v) => v.p))], refused_zooms: [...new Set(views.filter((v) => !v.accepted).map((v) => v.p))], detail: views };
  }
  return { limits, panel_px: G.panel_px, models: out };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'demo/models/registry.json'), 'utf8'));
  const strips = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/models/gates/reference_strips.json'), 'utf8')).strips;
  const res = coverage(reg, strips);
  // informational (not a gate): the same plans on a device that grants only the WebGPU default limits (128 MiB storage binding)
  const low = coverage(reg, strips, { limits: { source: 'WebGPU default limits (informational)', maxStorageBufferBindingSize: 134217728, maxBufferSize: 268435456 } });
  res.low_limits = { limits: low.limits, models: Object.fromEntries(Object.entries(low.models).map(([k, v]) => [k, { pass: v.pass, failing: v.failing, views: v.views, worst: v.worst }])) };
  for (const [k, v] of Object.entries(res.models)) console.log(`${v.pass ? 'PASS' : 'FAIL'} ${k.padEnd(16)} ${v.views - v.failing}/${v.views} views ok; covered zooms ${v.covered_zooms.join(',')}; refused ${v.refused_zooms.join(',')}${v.worst ? `; worst: ${v.worst.p} um/px, ${v.worst.used}/${v.worst.tiles} tiles run` : ''}`);
  if (process.argv.includes('--write')) { fs.writeFileSync(path.join(ROOT, 'docs/models/gates/coverage.json'), JSON.stringify(res, null, 1) + '\n'); console.log('wrote docs/models/gates/coverage.json'); }
}
