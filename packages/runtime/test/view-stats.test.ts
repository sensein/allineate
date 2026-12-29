// The view normalization of the browser gives what Python gives (golden/view-stats.json, written by allineate.evaluate.normalize.view_stats_golden).
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { viewStatsOrNull } from '../src/index.js';

const golden = JSON.parse(fs.readFileSync(new URL('./golden/view-stats.json', import.meta.url), 'utf8')) as {
  viewStats: Record<string, { values: number[]; stats: { center: number; scale: number } | null }>;
};

describe('view normalization parity with Python (#157)', () => {
  it('viewStats gives the p01 / p99 of allineate.evaluate.normalize.view_stats on the recorded inputs', () => {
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
