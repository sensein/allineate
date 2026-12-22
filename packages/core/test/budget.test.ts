// RunBudget (security review #26, L2, issue #69): which runs of a link start without a click.
import { describe, expect, it } from 'vitest';
import { RUN_BUDGET, RunBudget, runWaitText } from '../src/index.js';

const seg = { kind: 'hregions' };

describe('RunBudget', () => {
  it('starts the first few runs of a link on their own and asks for the rest', () => {
    const b = new RunBudget();
    expect(RUN_BUDGET.autoRuns).toBe(3);
    expect(['a', 'b', 'c'].map((id) => b.take(id, seg))).toEqual([null, null, null]);
    expect(b.used).toBe(3);
    expect(b.take('d', seg)).toBe('budget');
    expect(b.used).toBe(3); // a waiting run is not counted
    expect(b.take('a', seg)).toBeNull(); // the same volume again (another chunk, a new stamp) is not a new run
    expect(b.used).toBe(3);
  });
  it('check has no side effect (claims ask it on every routing decision)', () => {
    const b = new RunBudget({ autoRuns: 1 });
    for (let i = 0; i < 5; i++) expect(b.check('x' + i, seg)).toBeNull();
    expect(b.used).toBe(0);
    b.take('x0', seg);
    expect(b.check('x1', seg)).toBe('budget');
  });
  it('approved runs (computed here, or allowed by the person) always start and are not counted', () => {
    const b = new RunBudget({ autoRuns: 0 });
    expect(b.check('own', seg)).toBe('budget');
    b.approve('own', 'mine');
    expect(b.isApproved('own')).toBe(true);
    expect(b.take('own', seg)).toBeNull();
    expect(b.take('mine', { kind: 'nd_cellpose', download: 'weights' })).toBeNull();
    expect(b.used).toBe(0);
  });
  it('never downloads model weights without asking, even within the budget', () => {
    const b = new RunBudget();
    expect(b.take('ref', { kind: 'nd_cellpose', download: 'weights' })).toBe('weights');
    expect(b.used).toBe(0);
  });
  it('traced outlines: a few redraw on their own (Python loads), many wait', () => {
    const b = new RunBudget();
    expect(b.check('t', { kind: 'trace', download: 'pyodide', outlines: 20, voxels: 8e6 })).toBeNull();
    expect(b.check('t', { kind: 'trace', download: 'pyodide', outlines: 21, voxels: 1 })).toBe('outlines');
    expect(b.check('t', { kind: 'trace', download: 'pyodide', outlines: 2, voxels: 8e6 + 1 })).toBe('outlines');
    b.take('a', seg);
    b.take('b', seg);
    b.take('c', seg);
    expect(b.check('t', { kind: 'trace', outlines: 1, voxels: 10 })).toBe('budget'); // a traced layer is a layer too
  });
  it('says why in a sentence', () => {
    expect(runWaitText('weights', { kind: 'nd_cellpose' })).toMatch(/downloads reference-model weights/);
    expect(runWaitText('outlines', { kind: 'trace', outlines: 25, voxels: 2.5e6 })).toMatch(
      /redraws 25 traced outlines \(2\.5M voxels\).*loads Python/,
    );
    expect(runWaitText('budget', seg)).toMatch(/at most 3 layers/);
  });
});
