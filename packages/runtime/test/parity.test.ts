// Parity with the pilot: the TypeScript planner and registry reproduce the digests recorded from the pilot's
// demo/plan.js and demo/registry.js (see parity.mjs). A failure here is a behaviour change, not a style change.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkRegistry, menuEntries } from '@hwseg/models';
import { planRun } from '../src/index.js';
import { planDigests, registryDigests, type Digests } from './parity.mjs';

const golden = JSON.parse(fs.readFileSync(new URL('./golden/parity.json', import.meta.url), 'utf8')) as {
  plan: Digests;
  registry: Digests;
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
