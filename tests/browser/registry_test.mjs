// Model registry, and menu generation (issue #6), as built, in node (no browser, no GPU, no network):
//   node tests/browser/registry_test.mjs
import fs from 'fs'; import path from 'path'; import assert from 'assert/strict'; import { fileURLToPath } from 'url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = await import(path.join(ROOT, 'packages/app/site/registry.js'));
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const reg = read('packages/app/site/models/registry.json'), schema = read('packages/app/site/models/registry.schema.json');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('registry is valid', () => assert.deepEqual(R.checkRegistry(reg, schema), []));
t('validator rejects bad entries', () => {
  const bad = (mut) => { const r = structuredClone(reg); mut(r); return R.checkRegistry(r, schema); };
  assert.ok(bad((r) => { r.models[0].status = 'beta'; }).some((e) => /not in/.test(e)));
  assert.ok(bad((r) => { delete r.models[0].licence; }).some((e) => /missing licence/.test(e)));
  assert.ok(bad((r) => { r.models[0].extra = 1; }).some((e) => /unexpected property extra/.test(e)));
  assert.ok(bad((r) => { r.models[0].files = [{ path: 'x', sha256: 'nothex' }]; }).some((e) => /does not match/.test(e)));
  assert.ok(bad((r) => { r.models.push(structuredClone(r.models[0])); }).some((e) => /duplicate id/.test(e)));
  assert.ok(bad((r) => { const f = r.models[0].files[0]; delete f.url; f.path = ''; }).some((e) => /exactly one of path/.test(e)));
  assert.deepEqual(R.validate({ type: 'integer', enum: [1] }, 1.0), []);
  assert.ok(bad((r) => { const m = r.models.find((x) => x.id === 'unet3d_tissue'); m.status = 'stable'; delete m.gate_report; }).some((e) => /stable models need/.test(e)));
});
t('menu lists only stable models (none yet); experimental behind the toggle; retired never', () => {
  const base = R.menuEntries(reg), withExp = R.menuEntries(reg, { experimental: true });
  const byId = Object.fromEntries(reg.models.map((m) => [m.id, m]));
  assert.deepEqual(base, []);                                   // no model is stable: the default menu is empty (the page adds "none")
  assert.deepEqual(withExp.map((e) => e.key), ['unet3d_tissue', 'synth_det2d']);   // the two other models for nuclei are no longer offered (#668)
  const promoted = structuredClone(reg); promoted.models.find((m) => m.id === 'unet3d_tissue').status = 'stable';   // a stable model is listed by default
  assert.deepEqual(R.menuEntries(promoted).map((e) => e.key), ['unet3d_tissue']);
  assert.ok(withExp.every((e) => byId[e.key].status !== 'retired'));
  assert.deepEqual(withExp.filter((e) => e.status === 'stable').map((e) => e.key), base.map((e) => e.key));
  assert.ok(withExp.filter((e) => e.status === 'experimental').every((e) => /\[experimental\]/.test(e.label)));
  for (const m of reg.models.filter((x) => x.status === 'retired')) assert.ok(!withExp.some((e) => e.key === m.id), m.id);
});
console.log(`${n} registry tests passed`);
