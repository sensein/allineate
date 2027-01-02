// The files of the datasets by their paths, from DANDI's manifest (../src/dandi-files.ts). The archive, the API, and the browser's store
// are fakes; no network.
import { describe, expect, it, vi } from 'vitest';
import {
  Files,
  ITEMS_MOST,
  MANIFEST_MOST,
  parseManifest,
  pathRe,
  stripsOf,
  tiledDatasets,
  type Kept,
  type Store,
} from '../src/dandi-files.js';

const SITE = 'https://site.test/app/';
const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEMPLATE = 'sub-{sub}/ses-{session}/micr/*_sample-{sample}_stain-{stain}_run-*_chunk-{chunk}_*';
const dataset = (dandiset: string, template = TEMPLATE, files = '*.ome.zarr') => ({
  id: dandiset,
  listing: { dandiset, version: 'draft', files, sides: '*_SPIM.json' },
  features: { tiles: { path: template } },
});
const strip = (chunk: number, sample = '90', stain = 'YO') =>
  `sub-A/ses-1/micr/sub-A_ses-1_sample-${sample}_stain-${stain}_run-1_chunk-${chunk}_SPIM.ome.zarr`;
const zarr = (path: string, n: number) => ({
  path,
  encodingFormat: 'application/x-zarr',
  contentSize: 7,
  contentUrl: [`https://api.dandiarchive.org/api/assets/${uuid(n)}/download/`, `https://dandiarchive.s3.amazonaws.com/zarr/${uuid(n)}/`],
});
const side = (path: string, n: number) => ({
  path,
  encodingFormat: 'application/json',
  contentSize: 3,
  contentUrl: [`https://dandiarchive.s3.amazonaws.com/blobs/000/000/${uuid(n)}`],
});

const WRITTEN = 'Tue, 01 Dec 2026 10:00:05 GMT';
interface World {
  /** the manifest of each dandiset; a number: that status; a text: that body */
  manifests: Record<string, unknown>;
  /** draft_version.modified of each; null: the API does not answer */
  modified: string | null;
  etag: string;
  /** what the API lists for a pattern */
  api: unknown[] | null;
  lists: unknown[];
  asked: string[];
}
function world(o: Partial<World> = {}) {
  const w: World = {
    manifests: { '000001': [zarr(strip(1), 1), zarr(strip(2), 2), side(strip(1).replace('.ome.zarr', '.json'), 9)] },
    modified: '2026-12-01T10:00:00.5Z',
    etag: '"a"',
    api: null,
    lists: [dataset('000001')],
    asked: [],
    ...o,
  };
  const get: typeof fetch = async (input, init) => {
    const url = String(input);
    w.asked.push(url.replace(/\?.*/, '?'));
    if (url === `${SITE}collections/index.json`) return Response.json({ datasets: w.lists });
    const manifest = /\/dandisets\/(\d{6})\/draft\/assets\.jsonld$/.exec(url);
    if (manifest) {
      const m = w.manifests[manifest[1]!];
      if (m === undefined) throw new TypeError('network');
      if (typeof m === 'number') return new Response('', { status: m });
      if (new Headers(init?.headers).get('if-none-match') === w.etag) return new Response(null, { status: 304 });
      return new Response(typeof m === 'string' ? m : JSON.stringify(m), { headers: { etag: w.etag, 'last-modified': WRITTEN } });
    }
    if (/\/api\/dandisets\/\d{6}\/$/.test(url)) {
      if (w.modified === null) return new Response('', { status: 503 });
      return Response.json({ draft_version: { modified: w.modified } });
    }
    if (w.api === null) return new Response('', { status: 503 });
    return Response.json({ results: w.api, next: null });
  };
  return { w, get };
}
const memory = (): Store & { kept: Map<string, Kept> } => {
  const kept = new Map<string, Kept>();
  return { kept, get: async (k) => kept.get(k) ?? null, put: async (k, v) => void kept.set(k, v) };
};
const files = (get: typeof fetch, store?: Store, ask = true) => new Files(SITE, { ask, fetch: get, store });

describe('a path of a strip', () => {
  it('has the parts of its name, and only those of the dataset file', () => {
    expect(pathRe(TEMPLATE).exec(strip(3))!.groups).toEqual({ sub: 'A', session: '1', sample: '90', stain: 'YO', chunk: '3' });
    expect(pathRe(TEMPLATE).test(strip(3).replace('micr/', 'micr/x/'))).toBe(false);
    expect(pathRe('{sub}/{session}/{sub}-{sample}.{stain}.{chunk}').test('A/1/B-2.s.3')).toBe(false);
    expect(() => pathRe('{sub}/{sample}')).toThrow('lacks');
    expect(() => pathRe('{sub}/{nothing}')).toThrow('unknown part');
  });
  it('a dataset without strips, or with an odd number, is not one of them', () => {
    const odd = { ...dataset('000002'), listing: { ...dataset('000002').listing, dandiset: '../x' } };
    expect(tiledDatasets({ datasets: [{ id: 'x' }, odd, dataset('000001')] }).map((d) => d.dandiset)).toEqual(['000001']);
    expect(() => tiledDatasets({})).toThrow();
  });
});

describe('the manifest is data from outside', () => {
  const at = tiledDatasets({ datasets: [dataset('000001')] })[0]!;
  it('takes only the id from an address, and leaves out items of another form', () => {
    const bad = [
      null,
      'x',
      { ...zarr(strip(1), 1), path: 5 },
      { ...zarr(strip(1), 1), path: 'a\nb' },
      { ...zarr(strip(1), 1), path: 'a'.repeat(1001) },
      { ...zarr(strip(1), 1), contentUrl: 'https://dandiarchive.s3.amazonaws.com/zarr/x/' },
      { ...zarr(strip(1), 1), contentUrl: ['https://evil.test/zarr/../../x', 'javascript:alert(1)', 5] },
    ];
    expect(parseManifest(bad, at)).toEqual([]);
    const moved = { ...zarr(strip(1), 1), contentUrl: [`https://evil.test/zarr/${uuid(4)}/`], contentSize: -1 };
    expect(parseManifest([moved], at)).toEqual([[strip(1), uuid(4), 0, 1]]);
  });
  it('has a limit of items', () => {
    expect(() => parseManifest(new Array(ITEMS_MOST + 1), at)).toThrow('more than');
    expect(() => parseManifest({}, at)).toThrow('not a list');
  });
  it('has a limit of bytes', async () => {
    const { get } = world({ manifests: { '000001': ' '.repeat(MANIFEST_MOST + 1) } });
    await expect(files(get).load()).rejects.toThrow('larger than');
  });
  it('keeps strips at their main path, and those kept in sourcedata apart', () => {
    const entries = parseManifest(
      [
        zarr(strip(1), 1),
        zarr(`sourcedata/ome-zarr-0.4/${strip(1)}`, 2),
        zarr(`derivatives/x/${strip(2)}`, 3),
        zarr('sub-A/other.ome.zarr', 4),
        side(strip(3), 5),
      ],
      at,
    );
    const { strips, former } = stripsOf(entries, at);
    expect([strips.map((s) => s.zarr), former.map((s) => s.zarr)]).toEqual([[uuid(1)], [uuid(2)]]);
  });
});

describe('the list of a page', () => {
  it('a manifest written since the last change is used, and nothing is asked twice', async () => {
    const { w, get } = world();
    const f = await files(get).load();
    await f.load();
    await f.piece('A', '90');
    expect(f.strips.map((s) => [s.chunk, s.zarr])).toEqual([
      [1, uuid(1)],
      [2, uuid(2)],
    ]);
    expect([f.stale, f.note, [...f.stains]]).toEqual([false, '', ['YO']]);
    expect(f.files('000001').map((x) => [x.zarr ?? x.blob, x.size])).toContainEqual([uuid(9), 3]);
    expect(w.asked.length).toBe(3); // the list of datasets, the manifest, and when it changed
  });
  it('an older manifest: the API is asked for the slab that is opened, once, and the replaced strip stays allowed', async () => {
    const api = [
      { path: strip(1), zarr: uuid(1) },
      { path: strip(2), zarr: uuid(7) },
      { path: `sourcedata/x/${strip(2)}`, zarr: uuid(2) },
      { path: strip(3), zarr: 'not an id' },
    ];
    const { w, get } = world({ modified: '2026-12-02T00:00:00Z', api });
    const f = await files(get).load();
    const { strips, zarrs } = f;
    expect(f.stale).toBe(true);
    await f.piece('A', '90');
    await f.piece('A', '90');
    expect(strips.map((s) => s.zarr)).toEqual([uuid(1), uuid(7)]);
    expect([zarrs.has(uuid(2)), zarrs.has(uuid(7)), f.find(uuid(2))?.chunk]).toEqual([true, true, 2]);
    expect(w.asked.filter((u) => u.endsWith('/assets/?')).length).toBe(1);
  });
  it('an older manifest and no list from the API: the manifest stays, and the page says so', async () => {
    const { get } = world({ modified: '2026-12-02T00:00:00Z' });
    const f = await files(get).load();
    await f.piece('A', '90');
    expect(f.strips.length).toBe(2);
    expect(f.note).toContain('could not be asked');
    expect(f.over).toContain('could not be asked');
  });
  it('the API says nothing: the manifest is used, and how old it is', async () => {
    const { get } = world({ modified: null });
    const f = await files(get).load();
    expect([f.strips.length, f.stale]).toEqual([2, false]);
    expect(f.note).toContain('2026-12-01 10:00 UTC');
    expect(f.over).toBe(''); // no note over the image, where it would cover the buttons of a drawing
  });
  it('the viewer page does not ask the API', async () => {
    const { w, get } = world();
    const f = await files(get, undefined, false).load();
    expect([f.note, w.asked.some((u) => u.includes('api.'))]).toEqual(['', false]);
  });
  it('a manifest that cannot be read is said plainly, and may be tried again', async () => {
    for (const bad of [403, '{', undefined]) {
      const { w, get } = world({ manifests: { '000001': bad } });
      const f = files(get, memory());
      await expect(f.load()).rejects.toThrow('dandiset 000001 could not be read');
      w.manifests['000001'] = [zarr(strip(1), 1)];
      expect((await f.load()).strips.length).toBe(1);
    }
  });
  it('a manifest that never comes ends in a message, not in a wait without end', async () => {
    vi.useFakeTimers();
    try {
      const { get } = world();
      const stalls: typeof fetch = (input, init) =>
        String(input).endsWith('assets.jsonld')
          ? new Promise((_, no) => init?.signal?.addEventListener('abort', () => no(init.signal!.reason)))
          : get(input, init);
      const read = expect(files(stalls, memory()).load()).rejects.toThrow('dandiset 000001 could not be read');
      await vi.advanceTimersByTimeAsync(61_000);
      await read;
    } finally {
      vi.useRealTimers();
    }
  });

  it('the copy that the browser keeps is used while the manifest has not changed', async () => {
    const store = memory();
    const { w, get } = world();
    await files(get, store).load();
    w.manifests['000001'] = [zarr(strip(5), 5)]; // the same ETag: the store's copy is used
    expect((await files(get, store).load()).strips.map((s) => s.chunk)).toEqual([1, 2]);
    w.etag = '"b"';
    expect((await files(get, store).load()).strips.map((s) => s.chunk)).toEqual([5]);
    expect(store.kept.get('000001/draft')!.etag).toBe('"b"');
    delete w.manifests['000001']; // the storage does not answer
    const f = await files(get, store).load();
    expect([f.strips.map((s) => s.chunk), f.note.includes('could not be read')]).toEqual([[5], true]);
  });
  it('a copy that the browser keeps is checked as a manifest is, and dropped when it does not fit', async () => {
    const written = Date.parse(WRITTEN);
    for (const [v, id] of [
      [2, 'not-an-id'],
      [1, uuid(7)],
    ] as const) {
      const store = memory();
      await store.put('000001/draft', { v, etag: '"a"', written, entries: [[strip(1), id, 1, 1]] } as unknown as Kept);
      const { get } = world();
      expect((await files(get, store).load()).strips.map((s) => s.zarr)).toEqual([uuid(1), uuid(2)]);
    }
  });

  it('a browser that keeps nothing still has the list', async () => {
    const fail = async (): Promise<never> => {
      throw new Error('no store');
    };
    const { get } = world();
    expect((await files(get, { get: fail, put: fail }).load()).strips.length).toBe(2);
  });
  it('a second dataset with another path pattern works through its dataset file alone', async () => {
    const other = dataset('000002', '{sub}/{session}/tiles/{stain}-{sample}.tile{chunk}.zarr', '*.zarr');
    const { get } = world({
      lists: [dataset('000001'), other],
      manifests: { '000001': [zarr(strip(1), 1)], '000002': [zarr('Z9/day2/tiles/DAPI-s7.tile4.zarr', 8), zarr(strip(2), 6)] },
    });
    const f = await files(get).load();
    expect(f.stripsOfDataset('000002')).toEqual([{ zarr: uuid(8), sub: 'Z9', session: 'day2', sample: 's7', stain: 'DAPI', chunk: 4 }]);
    expect(f.strips.length).toBe(2);
    expect([await f.has('000002'), await f.has('000003')]).toEqual([true, false]);
  });
});
