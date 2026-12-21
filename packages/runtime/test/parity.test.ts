// Parity with the pilot: the TypeScript planner and registry reproduce the digests recorded from the pilot's
// demo/plan.js and demo/registry.js (see parity.mjs). A failure here is a behaviour change, not a style change.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkRegistry, menuEntries } from '@hwseg/models';
import { planRun, viewStatsOrNull } from '../src/index.js';
import { planDigests, registryDigests, type Digests } from './parity.mjs';

const golden = JSON.parse(fs.readFileSync(new URL('./golden/parity.json', import.meta.url), 'utf8')) as {
  plan: Digests;
  registry: Digests;
  viewStats: Record<string, { values: number[]; stats: { center: number; scale: number } | null }>;
};

describe('parity with the pilot modules', () => {
  it('planRun gives the recorded results on every case', async () => {
    const now = await planDigests(planRun as (input: never) => unknown);
    expect(now.cases).toBe(golden.plan.cases);
    expect(now.digests).toEqual(golden.plan.digests);
  }, 60_000);
  it('registry validation and menus give the recorded results', () => {
    const now = registryDigests({ checkRegistry, menuEntries } as Parameters<typeof registryDigests>[0]);
    expect(now).toEqual(golden.registry);
  });
});

describe('view normalization parity with Python (#157)', () => {
  it('viewStats gives the p01 / p99 of hwseg.synth.generator.view_stats on the recorded inputs', () => {
    const cases = Object.entries(golden.viewStats);
    expect(cases.length).toBeGreaterThanOrEqual(5);
    for (const [name, c] of cases) {
      const s = viewStatsOrNull(Float32Array.from(c.values));
      if (c.stats === null) {
        expect(s, name).toBeNull();
        continue;
      }
      expect(Math.abs(s!.center - c.stats.center), name).toBeLessThanOrEqual(1.5e-4);
      expect(Math.abs(s!.scale - c.stats.scale), name).toBeLessThanOrEqual(1.5e-4);
    }
  });
});
