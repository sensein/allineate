// A link that is not what a link should be (packages/core/src/shared-view.ts, issue #356): what of it can be read, what the person is
// told, and that a long one is read in a short time. The browser side: demo/test/link_restore_test.mjs and
// link_contents_test.mjs.
import { describe, expect, it, vi } from 'vitest';
import { packText } from '../src/pack.js';
import {
  deeperThan,
  hashValue,
  hashWithPageToken,
  onThisSite,
  packedHash,
  packedIn,
  parseNgHash,
  problemsText,
  readableView,
  readLinkedView,
  sanitizeState,
  unpackedHash,
  UNPACK_MS,
  VIEW_BYTES,
  VIEW_DEPTH,
  withPageToken,
  withWholeSlabs,
  type SanitizeContext,
} from '../src/index.js';

const SITE = 'https://site.example/app/';
const TOKEN = 'f'.repeat(32);
const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const ctx = { site: SITE, zarrIds: new Set([A]), models: new Set(), stains: new Set(['YO']) } as unknown as SanitizeContext;
const layer = { type: 'image', name: 'a', source: `precomputed://${SITE}virtual/slab/${A}` };
const deep = (n: number) => '['.repeat(n) + ']'.repeat(n);
const read = (x: unknown) => readLinkedView(JSON.stringify(x));

describe('reading a shared view', () => {
  it('an ordinary view is read as it is', () => {
    const v = { v: 1, ui: { sub: 'MITU01', later: [{ a: 1 }] }, ng: { layers: [layer], position: [1, 2, 3] } };
    expect(read(v)).toEqual({ view: v, problems: [] });
    expect(readableView(v).view!.ng).toBe(v.ng);
    expect(read({ v: 1, ui: v.ui })).toEqual({ view: { v: 1, ui: v.ui }, problems: [] });
    expect(read({ ui: v.ui, ng: null })).toEqual({ view: { ui: v.ui }, problems: [] });
    expect(read({ ui: {}, ng: { layers: null } }).problems).toEqual([]);
    expect(problemsText(read(v), 'link')).toBe('');
  });
  it('text that holds no view: none, and it says so', () => {
    expect(problemsText(readLinkedView('{"v":1,'), 'link')).toBe(
      'The link could not be read: it is not complete, or not a link of this page.',
    );
    for (const x of [null, 7, 'text', [1], true]) expect(read(x)).toEqual({ view: null, problems: ['it does not hold a view'] });
  });
  it('a layer list that is none is left out, and so is an entry that is no layer', () => {
    for (const layers of [7, 'abc', { 0: layer }, true]) {
      const r = read({ ui: {}, ng: { layers, position: [1] } });
      expect(r.view!.ng).toEqual({ layers: [], position: [1] });
      expect(problemsText(r, 'link')).toBe('The link could not be read in full: its list of layers cannot be read.');
    }
    expect(read({ ui: {}, ng: { layers: [null, layer] } })).toEqual({
      view: { ui: {}, ng: { layers: [layer] } },
      problems: ['1 entry of its list of layers is not a layer'],
    });
    expect(read({ ui: {}, ng: { layers: [null, 5, 'x', [layer]] } }).problems).toEqual(['4 entries of its list of layers are not layers']);
  });
  it('parts that are no parts are left out, each named', () => {
    expect(read({ v: 1, ui: 7, ng: 'x' })).toEqual({
      view: { v: 1, ui: {} },
      problems: ['the choices of its view cannot be read', 'the state of its viewer cannot be read'],
    });
    expect(read({ ui: [1], ng: { layers: [layer] } }).view).toEqual({ ui: {}, ng: { layers: [layer] } });
  });
  it('a part nested too deeply is left out, however deep it is', () => {
    for (const n of [VIEW_DEPTH + 1, 20_000, 200_000]) {
      const r = readLinkedView(`{"ui":{"sub":"MITU01"},"ng":{"layers":[],"title":${deep(n)}}}`);
      expect(r.view).toEqual({ ui: { sub: 'MITU01' } });
      expect(r.problems).toEqual(['the state of its viewer is nested too deeply (more than 100 levels)']);
      expect(readLinkedView(`{"ui":{"ch":${deep(n)}}}`)).toEqual({
        view: { ui: {} },
        problems: ['the choices of its view are nested too deeply (more than 100 levels)'],
      });
      expect(parseNgHash(`#!{"layers":[],"title":${deep(n)}}`)).toEqual({
        kind: 'refused',
        reason: 'the state is nested too deeply (more than 100 levels)',
      });
    }
    expect(readLinkedView(`{"ui":{"later":${deep(20)}},"ng":{"layout":${deep(VIEW_DEPTH - 1)}}}`).problems).toEqual([]);
  });
  it('a choice that is one value: text, a number, true or false, or it is left out and named', () => {
    const words = {
      ...{ sub: 'subject', stain: 'stain', sample: 'sample', session: 'acquisition', mode: 'slab or strip', strip: 'strip' },
      ...{ imageId: 'image', name: 'name of the image', local: 'image of this computer', app: 'mode of the page', model: 'model' },
      ...{ exp: 'experimental models', depth: 'depth', diam: 'object diameter', auto: 'run the model again', alpha: 'opacity' },
      ...{ even: 'even illumination', seams: 'seams', places: 'version of the places of the strips', strips: 'places of the strips' },
    };
    const noText = { toString: 1, valueOf: 1 };
    for (const [key, word] of Object.entries(words)) {
      for (const v of ['', 'x', 0, 7, -1e308, true, false]) {
        const r = readableView({ ui: { [key]: v, later: noText } });
        expect(r).toEqual({ view: { ui: { [key]: v, later: noText } }, problems: [] });
      }
      for (const v of [noText, [noText], [null, [noText]], {}, [], ['x']])
        expect(read({ ui: { [key]: v, other: 1 } })).toEqual({
          view: { ui: { other: 1 } },
          problems: [`these choices of its view cannot be read: ${word}`],
        });
      expect(read({ ui: { [key]: null } })).toEqual({ view: { ui: {} }, problems: [] }); // not chosen
    }
    const all = readableView({ ui: Object.fromEntries(Object.keys(words).map((k) => [k, noText])), ng: { layers: [layer] } });
    expect(all.view).toEqual({ ui: {}, ng: { layers: [layer] } });
    expect(problemsText(all, 'link')).toBe(
      `The link could not be read in full: these choices of its view cannot be read: ${Object.values(words).join(', ')}.`,
    );
  });
  it('a choice that holds others: of the form its reader starts from, or it is left out and named', () => {
    const good = {
      views: { views: [{ plane: 2 }], active: 0 },
      ch: { v: 1, channels: [] },
      annotate: { task: 'layers' },
      review: { seed: 1, i: 0 },
      explore: { group: [], order: 'date' },
    };
    expect(read({ ui: good })).toEqual({ view: { ui: good }, problems: [] });
    const words = { views: 'views side by side', ch: 'channels', annotate: 'Annotate', review: 'Review' };
    for (const [key, word] of Object.entries({ ...words, explore: 'list of Explore' })) {
      for (const v of [7, 'x', true, [], [good], ...(key === 'views' || key === 'ch' ? [{}, { [key]: 7 }] : [])])
        expect(read({ ui: { ...good, [key]: v } })).toEqual({
          view: { ui: Object.fromEntries(Object.entries(good).filter(([k]) => k !== key)) },
          problems: [`these choices of its view cannot be read: ${word}`],
        });
      expect(read({ ui: { [key]: null } })).toEqual({ view: { ui: {} }, problems: [] });
    }
    for (const image of [7, {}, { files: 7 }]) expect(read({ ui: { image } })).toEqual({ view: { ui: { image } }, problems: [] }); // its reader refuses it
  });
  it('counts levels as they are nested', () => {
    expect([0, 1, 2].map((n) => deeperThan([[7]], n))).toEqual([true, true, false]);
    expect([deeperThan(7, 0), deeperThan({}, 0), deeperThan(null, 0)]).toEqual([false, true, false]);
  });
});

describe('one value of the # of an address', () => {
  const view = encodeURIComponent(JSON.stringify({ v: 1, ui: { app: 'annotate', note: 'a+b & c=d' } }));
  it('is what URLSearchParams gives for it', () => {
    const hashes = [
      '',
      '#',
      '#s',
      '#s=',
      `#s=${view}`,
      `#id=${A}&s=${view}`,
      '#s=1&s=2',
      '#x=1',
      '#ss=1&s=2',
      '#s=a=b',
      '#s=a+b%20c',
      '#&&s=1&',
      's=1',
    ];
    for (const h of hashes)
      for (const key of ['s', 'id'])
        expect([h, key, hashValue(h, key)]).toEqual([h, key, new URLSearchParams(h.replace(/^#/, '')).get(key)]);
  });
  it('is found at the end of a very long link', () => {
    expect(hashValue('#' + 'x&'.repeat(950_000) + `s=${view}`, 's')).toBe(decodeURIComponent(view));
  });
});

describe('a packed link', () => {
  const text = JSON.stringify({
    v: 1,
    ui: { app: 'annotate', name: 'Säule \u2028 "a" & b=c#d' },
    ng: { layers: Array(40).fill({ type: 'image' }) },
  });
  it('gives back the very text, and is much shorter', async () => {
    const hash = (await packedHash(text))!;
    expect(hash).toMatch(/^#s=[A-Za-z0-9_-]+$/);
    expect(hash.length).toBeLessThan(encodeURIComponent(text).length / 3);
    expect(packedIn(hash)).toBe(hash.slice(3));
    expect(await unpackedHash(hash)).toEqual({ hash: `#s=${encodeURIComponent(text)}` });
    expect(hashValue((await unpackedHash(hash)).hash, 's')).toBe(text);
    expect(await unpackedHash(`#x=1&${hash.slice(1)}&id=${A}`)).toEqual({ hash: `#x=1&s=${encodeURIComponent(text)}&id=${A}` });
  });
  it('a view that is written out, and an address without one, stay as they are', async () => {
    for (const h of ['', '#', '#s=', `#s=${encodeURIComponent(text)}`, `#s=${text}`, `#id=${A}`, '#s=%', '#s=[]']) {
      expect(packedIn(h)).toBeNull();
      expect(await unpackedHash(h)).toEqual({ hash: h });
    }
  });
  it('one that is cut or changed is said, not opened', async () => {
    const hash = (await packedHash(text))!;
    for (const h of [hash.slice(0, -1), hash.slice(0, -9), hash.slice(0, 20), `#s=${'A'.repeat(50)}`, '#s=5', '#s=null', '#s=x']) {
      const read = await unpackedHash(h);
      expect(read).toEqual({ hash: h });
      expect(readLinkedView(hashValue(read.hash, 's')!).view, h).toBeNull();
    }
  });
  it('one that holds more than a link can is not unpacked to its end, and none is made', async () => {
    const large = JSON.stringify({ v: 1, ui: { name: 'x'.repeat(VIEW_BYTES) } });
    expect(await packedHash(large)).toBeNull();
    const word = await packText(large, Infinity, 'deflate');
    expect(word.length).toBeLessThan(4000);
    const read = await unpackedHash(`#s=${word}`);
    expect(read).toEqual({ hash: `#s=${word}`, unread: 'it holds more than a link can (2 MB)' });
    expect(readLinkedView(large)).toEqual({ view: null, problems: [read.unread] }); // the same when it is written out
    const most = JSON.stringify({ v: 1, ui: { name: 'x'.repeat(VIEW_BYTES - 100) } });
    expect(hashValue((await unpackedHash((await packedHash(most))!)).hash, 's')).toBe(most);
  });
  it('counts what the viewer gets: the view as an address, where many signs take three characters', async () => {
    const view = (n: number) =>
      JSON.stringify({ v: 1, ng: { layers: [{ annotations: Array(n).fill({ type: 'point', point: [1, 2, 3] }) }] } });
    const [fits, large] = [view(25_000), view(35_000)];
    expect(encodeURIComponent(fits).length).toBeLessThan(VIEW_BYTES);
    expect(hashValue((await unpackedHash((await packedHash(fits))!)).hash, 's')).toBe(fits);
    expect(readLinkedView(fits).problems).toEqual([]);
    expect(large.length).toBeLessThan(VIEW_BYTES / 1.5);
    const no = 'it holds more than a link can (2 MB)';
    expect(await packedHash(large)).toBeNull();
    expect((await unpackedHash(`#s=${await packText(large, Infinity, 'deflate')}`)).unread).toBe(no);
    expect(readLinkedView(large)).toEqual({ view: null, problems: [no] });
  });
  it('a view that did not come in a link has no such limit (#366)', () => {
    const large = JSON.stringify({ v: 1, ui: { name: 'x'.repeat(VIEW_BYTES) } });
    expect(readLinkedView(large).view).toBeNull();
    expect(readLinkedView(large, Infinity).problems).toEqual([]);
    expect(readLinkedView('{"v":1', Infinity).problems).toHaveLength(1);
  });
  it('a word that is longer than such a view can need is not unpacked at all', async () => {
    const unpack = vi.fn();
    vi.stubGlobal('DecompressionStream', unpack);
    expect((await unpackedHash(`#s=${'A'.repeat(1.4 * VIEW_BYTES + 1)}`)).unread).toBe('it holds more than a link can (2 MB)');
    expect(unpack).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it('a browser that cannot unpack says that it is too old', async () => {
    const hash = (await packedHash(text))!;
    vi.stubGlobal('DecompressionStream', undefined);
    expect(await unpackedHash(hash)).toEqual({ hash, unread: 'this browser is too old. Open it in a newer one' });
    expect(await unpackedHash(`#s=${text}`)).toEqual({ hash: `#s=${text}` }); // written out: read as ever
    vi.unstubAllGlobals();
  });
  it('unpacking that does not end is given up', async () => {
    const hash = (await packedHash(text))!;
    vi.useFakeTimers();
    vi.stubGlobal('DecompressionStream', function () {
      return { readable: new ReadableStream(), writable: new WritableStream() };
    });
    let read: unknown;
    void unpackedHash(hash).then((r) => (read = r));
    await vi.advanceTimersByTimeAsync(UNPACK_MS - 1);
    expect(read).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toEqual({ hash, unread: 'unpacking it took more than 10 seconds. Try again' });
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it('one changed character is found, wherever it is', async () => {
    const word = (await packedHash(text))!.slice(3);
    for (let i = 0; i < word.length; i++) {
      const hash = `#s=${word.slice(0, i)}${word[i] === 'A' ? 'B' : 'A'}${word.slice(i + 1)}`;
      const read = await unpackedHash(hash);
      if (read.hash !== hash)
        expect(hashValue(read.hash, 's'), `character ${i}`).toBe(text); // the last one may hold bits that say nothing
      else expect(readLinkedView(hashValue(hash, 's')!).view, `character ${i}`).toBeNull();
    }
  });
  it('a browser that cannot pack writes the view out', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    expect(await packedHash(text)).toBe(`#s=${encodeURIComponent(text)}`);
    vi.unstubAllGlobals();
  });
});

describe('the virtual volumes in a link', () => {
  it("are found where a string begins; an address inside another site's address stays", () => {
    const text = (source: string) => JSON.stringify({ layers: [{ source }] });
    const own = `precomputed://${SITE}virtual/${TOKEN}/slab/${A}`;
    for (const from of [
      `${SITE}virtual/`,
      'http://localhost:8000/virtual/',
      `${SITE}virtual/${'0'.repeat(32)}/`,
      'https://a.example/pr-7/virtual/',
    ])
      expect(withPageToken(text(`precomputed://${from}slab/${A}`), SITE, TOKEN)).toBe(text(own));
    for (const s of [
      `n5://https://other.example/?u=precomputed://https://x.example/virtual/seg/abc`,
      `n5://https://other.example/?u="precomputed://https://x.example/virtual/seg/abc`,
      `n5://https://other.example/?u='precomputed://https://x.example/virtual/seg/abc`,
    ]) {
      expect(withPageToken(text(s), SITE, TOKEN)).toBe(text(s));
      expect(onThisSite({ layers: [{ source: s }] }, SITE)).toEqual({ layers: [{ source: s }] });
    }
    expect(withPageToken(`precomputed://https://x.example/virtual/slab/${A}`, SITE, TOKEN)).toBe(own); // an address by itself
    expect(withPageToken(`{'layers':[{'source':'zarr://http://x.example/virtual/vol/abc/'}]}`, SITE, TOKEN)).toBe(
      `{'layers':[{'source':'zarr://${SITE}virtual/${TOKEN}/vol/abc/'}]}`,
    );
  });
  it('of a link from another host are at this site, with their token and id', () => {
    const at = (site: string) => ({
      layers: [{ source: { url: `zarr://${site}virtual/${TOKEN}/vol/abc/` } }, { source: `precomputed://${site}virtual/seg/x` }],
    });
    expect(onThisSite(at('http://localhost:8000/demo/'), SITE)).toEqual(at(SITE));
  });
});

describe('a link of 300 KB with many addresses in it', () => {
  const many = (s: string) => s.repeat(Math.ceil(300_000 / s.length));
  const links: Record<string, unknown> = {
    'one long address': { layers: [{ ...layer, source: many('precomputed://https://') }] },
    'short addresses': { layers: [{ ...layer, source: many('zarr://http://') }] },
    'addresses that look like virtual volumes': { layers: [{ ...layer, source: many('precomputed://https://x/virtual/zz/') }] },
    'addresses after a virtual volume': { layers: [{ ...layer, source: layer.source + many('zarr://http://') }] },
    'quoted addresses in a text': { title: many(`"precomputed://https://`), layers: [layer] },
    'addresses in single quotes': { title: many(`'precomputed://https://`), layers: [layer] },
    'many layers': {
      layers: Array.from({ length: 4000 }, (_, i) => ({ ...layer, name: `l${i}`, source: `precomputed://https://x${i}.example/v` })),
    },
    'many strings': { title: Array.from({ length: 12_000 }, () => 'precomputed://https://x') },
  };
  for (const [what, ng] of Object.entries(links))
    it(`is checked in under a second: ${what}`, () => {
      const text = JSON.stringify({ v: 1, ui: {}, ng });
      expect(text.length).toBeGreaterThan(290_000);
      const t0 = performance.now();
      const { view, problems } = readLinkedView(text);
      const state = withWholeSlabs(onThisSite(view!.ng!, SITE), () => null);
      const checked = sanitizeState(state, ctx);
      withPageToken(JSON.stringify(checked.state), SITE, TOKEN);
      hashWithPageToken('#!' + encodeURIComponent(JSON.stringify(state)), SITE, TOKEN); // a page opened directly does this first
      hashWithPageToken('#!' + JSON.stringify(state), SITE, TOKEN);
      expect(performance.now() - t0).toBeLessThan(1000);
      expect(problems).toEqual([]);
    });
});
