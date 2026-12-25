// A link that is not what a link should be (packages/core/src/shared-view.ts, issue #356): what of it can be read, what the person is
// told, and that a long one is read in a short time. The browser side: demo/test/link_contents_test.mjs.
import { describe, expect, it } from 'vitest';
import {
  deeperThan,
  hashWithPageToken,
  onThisSite,
  parseNgHash,
  problemsText,
  readableView,
  readLinkedView,
  sanitizeState,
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
    const v = { v: 1, ui: { sub: 'MITU01', ch: [{ a: 1 }] }, ng: { layers: [layer], position: [1, 2, 3] } };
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
    expect(readLinkedView(`{"ui":{"ch":${deep(20)}},"ng":{"layout":${deep(VIEW_DEPTH - 1)}}}`).problems).toEqual([]);
  });
  it('counts levels as they are nested', () => {
    expect([0, 1, 2].map((n) => deeperThan([[7]], n))).toEqual([true, true, false]);
    expect([deeperThan(7, 0), deeperThan({}, 0), deeperThan(null, 0)]).toEqual([false, true, false]);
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
