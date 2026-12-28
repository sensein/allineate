// The parts of the images on screen that a server does not give (issue #445): what counts as missing, and asking again.
import { describe, expect, it, vi } from 'vitest';
import { MissingParts } from '../src/parts.js';
import type { ChunkQueueLike } from '../src/memory.js';

const [DOWNLOADING, QUEUED, FAILED] = [3, 4, 6];
const [VISIBLE, PREFETCH, RECENT] = [0, 1, 2];
const ARCHIVE = 'https://archive.example/zarr/0/';
/** a source of Neuroglancer with parts: [state, priority, number] */
const source = (url: string | null, ...parts: [number, number, number][]) => {
  const s = new Float64Array(8 * 9 + 2);
  for (const [state, tier, n] of parts) s[(state * 3 + tier) * 3] = n;
  return { s, invalidateCache: vi.fn(), ...(url === null ? {} : { spec: {}, parameters: { url } }) };
};
const viewer = (...sources: ReturnType<typeof source>[]) =>
  ({ getStatistics: () => Promise.resolve(new Map(sources.map((q) => [q, q.s]))) }) as unknown as ChunkQueueLike;
const own = (which: string) => `https://site.example/virtual/${'0'.repeat(32)}/${which}/abc/1`;

describe('the missing parts', () => {
  it('are those in view that were given up', async () => {
    const p = new MissingParts(
      viewer(
        source(ARCHIVE, [FAILED, VISIBLE, 2], [FAILED, PREFETCH, 4], [FAILED, RECENT, 8], [QUEUED, VISIBLE, 3]),
        source(own('slab'), [FAILED, VISIBLE, 1], [DOWNLOADING, VISIBLE, 5], [DOWNLOADING, PREFETCH, 9]),
      ),
    );
    await p.look();
    expect([p.failed, p.waiting]).toEqual([3, 8]);
  });
  it('are not the results of a model, which can wait for a yes, nor lists and meshes', async () => {
    const [seg, list] = [source(own('seg'), [FAILED, VISIBLE, 2]), source(null, [FAILED, VISIBLE, 1])];
    const p = new MissingParts(viewer(seg, list));
    await p.look();
    await p.again();
    expect([p.failed, p.waiting]).toEqual([0, 0]);
    expect([seg, list].map((q) => q.invalidateCache.mock.calls.length)).toEqual([0, 0]);
  });
  it('and those that have come, of images that Neuroglancer reads itself', async () => {
    const [mri, slab, run] = [source(ARCHIVE, [DOWNLOADING, VISIBLE, 9]), source(own('slab')), source(own('seg'))];
    const p = new MissingParts(viewer(mri, slab, run));
    const look = async () => (await p.look(), p.came);
    expect(await look()).toBe(0);
    slab.s[(2 * 3 + VISIBLE) * 3] = run.s[(2 * 3 + VISIBLE) * 3] = 5; // the page's own work
    expect(await look()).toBe(0);
    mri.s[(2 * 3 + VISIBLE) * 3] = 3;
    expect([await look(), await look()]).toEqual([1, 1]);
    mri.s[(2 * 3 + VISIBLE) * 3] = 0; // they went on to the graphics card
    mri.s[VISIBLE * 3] = 4;
    expect(await look()).toBe(2);
    mri.s[VISIBLE * 3] = 1; // let go
    expect(await look()).toBe(2);
  });
  it('and those on their way, of images that Neuroglancer reads itself, in view or not', async () => {
    const mri = source(ARCHIVE, [DOWNLOADING, VISIBLE, 2], [DOWNLOADING, PREFETCH, 3], [QUEUED, VISIBLE, 9], [FAILED, VISIBLE, 1]);
    const p = new MissingParts(viewer(mri, source(own('slab'), [DOWNLOADING, VISIBLE, 5]), source(null, [DOWNLOADING, VISIBLE, 1])));
    await p.look();
    expect(p.coming).toBe(5);
    mri.s.fill(0);
    await p.look();
    expect(p.coming).toBe(0);
  });
  it('are asked for again, level by level, and a count from before that does not bring them back', async () => {
    const [bad, good] = [source(ARCHIVE, [FAILED, VISIBLE, 1]), source(ARCHIVE, [DOWNLOADING, VISIBLE, 1])];
    const p = new MissingParts(viewer(bad, good));
    await p.look();
    const before = p.look();
    const again = p.again();
    expect([p.failed, p.waiting]).toEqual([0, 2]);
    await Promise.all([before, again]);
    expect([p.failed, p.waiting]).toEqual([0, 2]);
    expect([bad, good].map((q) => q.invalidateCache.mock.calls.length)).toEqual([1, 0]);
  });
});
