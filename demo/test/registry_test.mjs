// Model registry, menu generation and coverage gate (issue #6), in node (no browser, no GPU, no network):
//   node demo/test/registry_test.mjs
import fs from 'fs'; import path from 'path'; import assert from 'assert/strict'; import { fileURLToPath } from 'url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = await import(path.join(ROOT, 'demo/registry.js')), P = await import(path.join(ROOT, 'demo/plan.js'));
const { coverage } = await import(path.join(ROOT, 'scripts/model_gates/coverage.mjs'));
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const reg = read('demo/models/registry.json'), schema = read('demo/models/registry.schema.json');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('registry is valid', () => assert.deepEqual(R.checkRegistry(reg, schema), []));
t('validator rejects bad entries', () => {
  const bad = (mut) => { const r = structuredClone(reg); mut(r); return R.checkRegistry(r, schema); };
  assert.ok(bad((r) => { r.models[0].status = 'beta'; }).some((e) => /not in/.test(e)));
  assert.ok(bad((r) => { delete r.models[0].licence; }).some((e) => /missing licence/.test(e)));
  assert.ok(bad((r) => { r.models[0].extra = 1; }).some((e) => /unexpected property extra/.test(e)));
  assert.ok(bad((r) => { r.models[0].files = [{ path: 'x', sha256: 'nothex' }]; }).some((e) => /does not match/.test(e)));
  assert.ok(bad((r) => { r.models.push(structuredClone(r.models[0])); }).some((e) => /duplicate id/.test(e)));
  assert.ok(bad((r) => { r.models.find((m) => m.files.length && m.files[0].path).files[0].path = ''; }).some((e) => /exactly one of path/.test(e)));
  assert.deepEqual(R.validate({ type: 'integer', enum: [1] }, 1.0), []);
  assert.ok(bad((r) => { const m = r.models.find((x) => x.id === 'hier_regions'); m.status = 'stable'; delete m.gate_report; }).some((e) => /stable models need/.test(e)));
});
t('menu lists only stable models (none yet); experimental behind the toggle; retired never', () => {
  const base = R.menuEntries(reg), withExp = R.menuEntries(reg, { experimental: true });
  const byId = Object.fromEntries(reg.models.map((m) => [m.id, m]));
  assert.deepEqual(base, []);                                   // no model is stable: the default menu is empty (the page adds "none")
  assert.ok(['unet3d_tissue', 'unet3d_nuclei', 'synth_det3d', 'synth_det2d'].every((k) => withExp.some((e) => e.key === k)));
  const promoted = structuredClone(reg); promoted.models.find((m) => m.id === 'unet3d_tissue').status = 'stable';   // a stable model is listed by default
  assert.deepEqual(R.menuEntries(promoted).map((e) => e.key), ['unet3d_tissue']);
  assert.ok(withExp.every((e) => byId[e.key].status !== 'retired'));
  assert.deepEqual(withExp.filter((e) => e.status === 'stable').map((e) => e.key), base.map((e) => e.key));
  assert.ok(withExp.filter((e) => e.status === 'experimental').every((e) => /\[experimental\]/.test(e.label)));
  for (const m of reg.models.filter((x) => x.status === 'retired')) assert.ok(!withExp.some((e) => e.key === m.id), m.id);
});
t('pilot builder variants, the contour-only regions entry and the programs with hand-written weights (#177) are retired', () => {
  for (const id of ['cells', 'vessels_26dir', 'regions', 'cells_x2', 'tissue', 'layers', 'fable_blobs_v2', 'fable_vessels_v2', 'hier_cells', 'hier_vessels', 'hier_regions']) assert.equal(reg.models.find((m) => m.id === id).status, 'retired', id);
});
t('every programmed model in the registry has its weights in models/index.json', () => {
  const idx = read('demo/models/index.json');
  for (const m of reg.models) for (const f of m.files) if (f.path) assert.ok(Object.values(idx).some((v) => 'models/' + v.file === f.path), f.path);
});
t('tilePlan covers the box exactly once and caps at maxT', () => {
  const { tiles, use } = P.tilePlan([0, 1000, 0, 700], 100, 50);
  assert.equal(tiles.length, 70); assert.equal(use.length, 50);
  const area = tiles.reduce((a, q) => a + (q[1] - q[0]) * (q[3] - q[2]), 0); assert.equal(area, 1000 * 700);
});
t('planRun refuses non-hierarchical runs when zoomed out and plans a full run when zoomed in', () => {
  const strips = read('docs/models/gates/reference_strips.json').strips, levels = strips[0].levels, L0 = levels[0];
  const prog = { hier: false, d: 20, layers: [] }, limits = reg.gates.coverage.limits, cx = L0.shape[2] / 2, cy = L0.shape[1] / 2;
  const view = (p) => ({ gx: [cx - p * 800 / L0.sp[2], cx + p * 800 / L0.sp[2]], gy: [cy - p * 450 / L0.sp[1], cy + p * 450 / L0.sp[1]] });
  assert.equal(P.planRun({ key: 'fable_blobs_v2', prog, levels, view: view(40), fovW: 1600, limits }).accepted, false);
  const r = P.planRun({ key: 'fable_blobs_v2', prog, levels, view: view(1), fovW: 1600, limits });
  assert.ok(r.accepted && r.covers && r.used === r.tiles && r.level === 0);
});
t('coverage gate is reproducible: re-planning gives the committed pass/fail', () => {
  const committed = read('docs/models/gates/coverage.json'), strips = read('docs/models/gates/reference_strips.json').strips;
  const now = coverage(reg, strips, { limits: committed.limits });
  for (const [k, v] of Object.entries(committed.models)) assert.equal(now.models[k].pass, v.pass, k);
});
t('a model that fails coverage is not listed', () => {
  const cov = read('docs/models/gates/coverage.json').models;
  for (const [k, v] of Object.entries(cov)) if (!v.pass) assert.equal(reg.models.find((m) => m.id === k).status, 'retired', k);
});
console.log(`${n} registry tests passed`);
