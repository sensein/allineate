// Write packages/runtime/test/golden/parity.json from a built planner / registry module (default: the ones in demo/).
//   node scripts/make_parity_golden.mjs [--plan path/to/plan.js] [--registry path/to/registry.js]
// Only regenerate for an intended behaviour change; packages/runtime/test/parity.test.ts compares the sources to it.
// The viewStats section (Python-vs-TypeScript view normalization, #157) is written by hwseg.synth.generator.view_stats_golden
// and kept as it is here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planDigests, registryDigests } from '../packages/runtime/test/parity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return path.resolve(i > 0 ? process.argv[i + 1] : path.join(ROOT, dflt));
};
const { planRun } = await import(arg('--plan', 'demo/plan.js'));
const R = await import(arg('--registry', 'demo/registry.js'));
const out = path.join(ROOT, 'packages/runtime/test/golden/parity.json');
const old = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
const golden = { plan: await planDigests(planRun), registry: registryDigests(R), ...(old.viewStats ? { viewStats: old.viewStats } : {}) };
fs.writeFileSync(out, JSON.stringify(golden, null, 2) + '\n');
console.log(`wrote ${path.relative(ROOT, out)}: ${golden.plan.cases} planRun cases, ${golden.registry.cases} registry checks`);
