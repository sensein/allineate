// The volume that a model run reads (packages/runtime/src/backends/local.ts): the strips of its slab must be in the list that it reads
import { describe, expect, it, vi } from 'vitest';
import { Volumes } from '../src/backends/local.js';

vi.mock('@legacy/zarr.js', () => ({
  Slab: class {
    members = [];
    constructor(readonly ids: string[]) {}
    async init() {}
    async setSeams() {}
  },
  Zarr: class {},
}));

const row = (zarr: string, chunk: number) => ({ zarr, sub: 'A', session: '1', sample: '90', stain: 'YO', chunk });

describe('a stitched slab of a model run', () => {
  const src = { ids: ['one', 'two'], virtual: true, joined: true };
  const volumes = (rows: ReturnType<typeof row>[]) => {
    vi.stubGlobal('fetch', async () => Response.json({ v: 2, places: 't', slabs: {} }));
    return new Volumes('https://site.test/app/models/', async () => rows);
  };
  it('is refused when the list lacks one of its strips: it would be read without the join', async () => {
    await expect(volumes([row('one', 1)]).open(src)).rejects.toThrow('replaced on DANDI too lately');
  });
  it('is read when the list holds them all', async () => {
    await expect(volumes([row('one', 1), row('two', 2)]).open(src)).resolves.toBeTruthy();
  });
});
