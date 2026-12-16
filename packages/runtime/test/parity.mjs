// Behaviour parity of the run planner and the model registry, as digests over a fixed grid of inputs.
// The committed golden (test/golden/parity.json) was made from the pilot's demo/plan.js and demo/registry.js before they
// moved to TypeScript (issue #2); test/parity.test.ts re-runs the grid on the TypeScript sources and compares.
// Regenerate (only for an intended behaviour change, and say so in the PR):
//   node scripts/make_parity_golden.mjs [--plan demo/plan.js] [--registry demo/registry.js]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

/** JSON with sorted keys, so the digest does not depend on property order */
const canon = (v) =>
  Array.isArray(v)
    ? `[${v.map(canon).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
          .join(',')}}`
      : JSON.stringify(v === undefined ? null : v);
const digest = (xs) => crypto.createHash('sha256').update(canon(xs)).digest('hex');

export const ZOOMS = [0.3, 0.5, 1, 2, 4, 6, 8, 12, 16, 20, 32, 64, 128, 160, 400];
export const POSITIONS = [
  [0.5, 0.5],
  [0.1, 0.9],
  [0.95, 0.05],
];
export const DEPTHS = [1, 9];

/** planRun over every model x strip x device limits x zoom x position x depth; one digest per (strip, limits, model) */
export async function planDigests(planRun) {
  const { parseProgram } = await import(path.join(ROOT, 'demo/engine.js'));
  const { parseHier, isHier } = await import(path.join(ROOT, 'demo/hier.js'));
  const { REF } = await import(path.join(ROOT, 'demo/nd/nd-seg.js'));
  const reg = read('demo/models/registry.json');
  const idx = read('demo/models/index.json');
  const load = (k) => {
    const t = fs.readFileSync(path.join(ROOT, 'demo/models', idx[k].file), 'utf8');
    return isHier(t) ? parseHier(t) : parseProgram(t);
  };
  const strips = read('docs/models/gates/reference_strips.json').strips;
  const limitsList = [reg.gates.coverage.limits, { maxStorageBufferBindingSize: 134217728, maxBufferSize: 268435456 }];
  const keys = Object.keys(idx).filter((k) => !/exposure/.test(k));
  const cases = [
    ...keys.map((k) => ({ key: k, prog: load(k) })),
    ...Object.keys(REF).map((k) => ({ key: k, M: REF[k] })),
    { key: 'hier_regions', progs: keys.filter((k) => /hier_regions/.test(k)).map(load) },
    { key: 'regions', progs: ['fable_tissue', 'fable_cortex_wm'].filter((k) => idx[k]).map(load) },
  ].filter((c) => !c.progs || c.progs.length);
  const out = {};
  let n = 0;
  strips.forEach((strip, si) =>
    limitsList.forEach((limits, li) => {
      const levels = strip.levels;
      const L0 = levels[0];
      for (const c of cases) {
        const rs = [];
        for (const p of ZOOMS)
          for (const [fx, fy] of POSITIONS)
            for (const nz of DEPTHS) {
              const cx = fx * L0.shape[2];
              const cy = fy * L0.shape[1];
              const ex = (p * 1600) / L0.sp[2];
              const ey = (p * 900) / L0.sp[1];
              const view = { gx: [cx - ex / 2, cx + ex / 2], gy: [cy - ey / 2, cy + ey / 2] };
              const a = { ...c, levels, view, lz: L0.shape[0] / 2, fovW: 1600, limits, nz, diamUm: 12, off: [0, 3, 5] };
              let r;
              try {
                r = planRun(a);
              } catch {
                r = 'throw';
              }
              rs.push(r);
              n++;
            }
        out[`${si}|${li}|${c.key}`] = digest(rs);
      }
    }),
  );
  return { cases: n, digests: out };
}

/** registry: validation of the committed registry and of mutated copies, and both menus */
export function registryDigests({ checkRegistry, menuEntries }) {
  const reg = read('demo/models/registry.json');
  const schema = read('demo/models/registry.schema.json');
  const mutations = [
    (m) => void (m.status = 'x'),
    (m) => void delete m.licence,
    (m) => void (m.files = [{}]),
    (m) => void (m.zoom_um_per_px = [3, 1]),
    (m) => void (m.components = ['nope']),
    (m) => void delete m.menu,
  ];
  const checks = [checkRegistry(reg, schema)];
  reg.models.forEach((_, i) =>
    mutations.forEach((mut) => {
      const r = structuredClone(reg);
      mut(r.models[i]);
      checks.push(checkRegistry(r, schema), checkRegistry(r));
    }),
  );
  return {
    cases: checks.length,
    digests: {
      check: digest(checks),
      menu: digest(menuEntries(reg)),
      menuExperimental: digest(menuEntries(reg, { experimental: true })),
    },
  };
}
