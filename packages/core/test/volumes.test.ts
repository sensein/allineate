import { describe, expect, it } from 'vitest';
import {
  CACHE_POLICY,
  Lru,
  PAGE_TOKEN,
  RESPONSE_HEADERS,
  assembleLabels,
  checkReply,
  chunkReply,
  clipToScale,
  countsFromLog,
  decodeParams,
  encodeParams,
  errorReply,
  expectedBytes,
  hashWithPageToken,
  jsonReply,
  newPageToken,
  parseChunkPath,
  parseSlabId,
  parseVirtualPath,
  scopedPath,
  replyText,
  segInfo,
  slabInfo,
  slabVolumeId,
  sourceUrlsHave,
  splitSegId,
  volumeIdOf,
  volumeKey,
  volumeSourceUrl,
  volumeUrl,
  virtualRequestOf,
  withPageToken,
  type LabelBlock,
  type VolumeRequest,
} from '../src/index.js';

// The pilot's id encoding (ng-hook.js before the move): links made with it must keep resolving to the same volume.
const pilotB64e = (o: unknown) =>
  btoa(unescape(encodeURIComponent(JSON.stringify(o))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** The pilot's serveSeg chunk loop, as the reference for assembleLabels. */
function pilotAssemble(blocks: LabelBlock[], [x0, x1, y0, y1, z0, z1]: number[], vo: number[]) {
  const W = x1! - x0!;
  const H = y1! - y0!;
  const out = new Uint32Array(W * H * (z1! - z0!));
  for (const b of blocks) {
    const gx0 = Math.max(x0!, b.x0 + vo[0]!);
    const gx1 = Math.min(x1!, b.x1 + vo[0]!);
    const gy0 = Math.max(y0!, b.y0 + vo[1]!);
    const gy1 = Math.min(y1!, b.y1 + vo[1]!);
    const gz0 = Math.max(z0!, b.z0 + vo[2]!);
    const gz1 = Math.min(z1!, b.z1 + vo[2]!);
    if (gx0 >= gx1 || gy0 >= gy1 || gz0 >= gz1) continue;
    const bw = b.x1 - b.x0;
    const bh = b.y1 - b.y0;
    for (let z = gz0; z < gz1; z++)
      for (let y = gy0; y < gy1; y++) {
        let o = ((z - z0!) * H + (y - y0!)) * W + (gx0 - x0!);
        let q = ((z - vo[2]! - b.z0) * bh + (y - vo[1]! - b.y0)) * bw + (gx0 - vo[0]! - b.x0);
        for (let x = gx0; x < gx1; x++) out[o++] = b.lab[q++]!;
      }
  }
  return out;
}

/** deterministic pseudo-random numbers */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

const T = '0123456789abcdef'.repeat(2);

describe('volume URLs and ids', () => {
  it('parses virtual-volume request paths (percent-decoded), and nothing else', () => {
    expect(parseVirtualPath('/allineate/virtual/seg/eyJ.k1/0/0-64_0-64_0-16')).toEqual({
      which: 'seg',
      id: 'eyJ.k1',
      path: '0/0-64_0-64_0-16',
      token: null,
    });
    expect(parseVirtualPath('/virtual/slab/a%2Bb~s/info')).toEqual({ which: 'slab', id: 'a+b~s', path: 'info', token: null });
    expect(parseVirtualPath(`/virtual/${T}/seg/eyJ.k1/info`)).toEqual({ which: 'seg', id: 'eyJ.k1', path: 'info', token: T });
    expect(parseVirtualPath('/virtual/other/x/info')).toBeNull();
    expect(parseVirtualPath('/ng/index.html')).toBeNull();
    expect(parseVirtualPath('/virtual/seg/%E0%A4%A/info')).toBeNull();
  });
  it('keeps a worker to its own site: not other paths of the origin, nor a sandbox or a preview nested under it', () => {
    const prod = 'https://sensein.group/allineate/',
      pr = 'https://sensein.group/allineate/pr-7/';
    expect(scopedPath('https://sensein.group/allineate/virtual/slab/a/info', prod)).toBe('virtual/slab/a/info');
    expect(scopedPath('https://sensein.group/allineate/ng/index.html?embedded', prod)).toBe('ng/index.html');
    expect(scopedPath('https://sensein.group/allineate/', prod)).toBe('');
    // the preview's pages and volumes belong to the preview's worker, never to the production one
    expect(scopedPath('https://sensein.group/allineate/pr-7/virtual/slab/a/info', prod)).toBeNull();
    expect(scopedPath('https://sensein.group/allineate/pr-7/ng/index.html', prod)).toBeNull();
    expect(scopedPath('https://sensein.group/allineate/pr-7/virtual/slab/a/info', pr)).toBe('virtual/slab/a/info');
    expect(scopedPath('https://sensein.group/allineate/pr-7/ng/index.html', pr)).toBe('ng/index.html');
    // and production pages are outside the preview's scope
    expect(scopedPath('https://sensein.group/allineate/ng/index.html', pr)).toBeNull();
    expect(scopedPath('https://sensein.group/allineate/pr-70/ng/', pr)).toBeNull();
    // the sandbox (#377) likewise
    const sandbox = 'https://sensein.group/allineate/staging/';
    expect(scopedPath(`${sandbox}virtual/slab/a/info`, prod)).toBeNull();
    expect(scopedPath(`${sandbox}ng/index.html`, prod)).toBeNull();
    expect(scopedPath(`${sandbox}ng/index.html`, sandbox)).toBe('ng/index.html');
    expect(scopedPath('https://sensein.group/allineate/ng/index.html', sandbox)).toBeNull();
    expect(scopedPath('https://sensein.group/allineate/staging2/x', prod)).toBe('staging2/x');
    // also at an oddly encoded address (nested-site.test.ts), of the page or of the scripts next to it
    for (const odd of ['%70r-7/ng/index.html', 'x%2F..%2Fpr-7/', 'pr-7/..%2Fstart.js', '%FF/..%2Fstaging/'])
      expect(scopedPath(`https://sensein.group/allineate/${odd}`, prod), odd).toBeNull();
    expect(scopedPath('https://sensein.group/allineate/%70r-7/ng/', 'https://sensein.group/allineate/%70r-7/')).toBe('ng/');
    expect(scopedPath('https://sensein.group/allineate/ng%2Findex.html', prod)).toBe('ng%2Findex.html');
    // only staging/ and pr-<digits>/ are nested sites; other origins, other sites of the origin and bad URLs are not ours
    expect(scopedPath('https://sensein.group/allineate/pr-notes/x', prod)).toBe('pr-notes/x');
    expect(scopedPath('https://sensein.group/other/ng/index.html', prod)).toBeNull();
    expect(scopedPath('https://dandiarchive.s3.amazonaws.com/allineate/x', prod)).toBeNull();
    expect(scopedPath('not a url', prod)).toBeNull();
  });
  it('one builder for layers added at runtime: the page token goes in, and the core parser reads both URL forms back', () => {
    // the review of #93: a channel added after startup (#52) built `virtual/slab/...` without the token, and #52's own regex
    // did not read the tokenized form. Every runtime layer now takes its URL from volumeSourceUrl with its page's token.
    const site = 'https://sensein.github.io/allineate/';
    const [z1, z2] = ['0b4c1d8a-1111-4222-8333-944455556666', '1c5d2e9b-aaaa-4bbb-8ccc-dddeeeefff00'];
    const id = slabVolumeId([z1, z2], true);
    expect(id).toBe(`${z1}+${z2}~s`);
    expect(slabVolumeId([z1])).toBe(z1);
    const withTok = volumeSourceUrl('slab', id, site, T);
    const without = volumeSourceUrl('slab', id, site);
    expect(withTok).toBe(`precomputed://${site}virtual/${T}/slab/${id}`);
    expect(without).toBe(`precomputed://${site}virtual/slab/${id}`);
    expect(volumeUrl('slab', id, site, T)).toBe(withTok.replace('precomputed://', ''));
    for (const [u, token] of [
      [withTok, T],
      [without, null],
    ] as const) {
      const v = volumeIdOf(u);
      expect(v).toEqual({ which: 'slab', id, token });
      expect(parseSlabId(v!.id)).toEqual({ ids: [z1, z2], seams: true, even: false });
      expect(parseVirtualPath(new URL(u.replace('precomputed://', '') + '/0/0-64_0-64_0-16').pathname)).toMatchObject({
        which: 'slab',
        id,
        token,
      });
    }
    // the token never leaks into the id, and withPageToken turns the plain form into the builder's tokenized form
    expect(JSON.parse(withPageToken(JSON.stringify({ source: without }), site, T)).source).toBe(withTok);
    expect(parseSlabId(`${z1}+${z2}`)).toEqual({ ids: [z1, z2], seams: false, even: false });
    for (const bad of ['', 'same', `${z1}+`, `${z1}~x`, `${z1}.k2`, `${T}/slab/${z1}`]) expect(parseSlabId(bad)).toBeNull();
  });
  it('routes by volume: a segmentation id with any stamp is the same volume', () => {
    expect(volumeKey('seg', 'ABC.k1')).toBe(volumeKey('seg', 'ABC'));
    expect(volumeKey('slab', 'a+b')).not.toBe(volumeKey('slab', 'a+b~s'));
    expect(splitSegId('ABC.k1')).toEqual({ id: 'ABC', stamp: 'k1' });
    expect(splitSegId('ABC')).toEqual({ id: 'ABC', stamp: null });
  });
  it('source URLs live under the site root, sw.js scope (not one directory up)', () => {
    expect(volumeSourceUrl('seg', 'ABC', 'https://sensein.github.io/allineate/')).toBe(
      'precomputed://https://sensein.github.io/allineate/virtual/seg/ABC',
    );
    expect(volumeSourceUrl('seg', 'ABC', 'https://sensein.github.io/allineate/', T)).toBe(
      `precomputed://https://sensein.github.io/allineate/virtual/${T}/seg/ABC`,
    );
    expect(volumeIdOf('precomputed://https://h/allineate/virtual/seg/ABC.k2')).toEqual({ which: 'seg', id: 'ABC.k2', token: null });
    expect(volumeIdOf(`precomputed://https://h/virtual/${T}/slab/a+b~s`)).toEqual({ which: 'slab', id: 'a+b~s', token: T });
    expect(volumeIdOf('zarr://https://dandiarchive.s3.amazonaws.com/zarr/x/')).toBeNull();
    const urls = [`precomputed://https://h/virtual/${T}/seg/ABC.k2`, 'precomputed://https://h/virtual/slab/a+b~s'];
    expect(sourceUrlsHave(urls, 'seg', 'ABC')).toBe(true);
    expect(sourceUrlsHave(urls, 'seg', 'ABC.k9')).toBe(true);
    expect(sourceUrlsHave(urls, 'slab', 'a+b~s')).toBe(true);
    expect(sourceUrlsHave(urls, 'slab', 'a+b')).toBe(false);
    expect(sourceUrlsHave(urls, 'seg', 'ABD')).toBe(false);
  });
  it('page tokens: 32 hex digits from 16 random bytes', () => {
    expect(newPageToken(() => Uint8Array.from({ length: 16 }, (_, i) => i * 17))).toBe('00112233445566778899aabbccddeeff');
    const t = newPageToken();
    expect(PAGE_TOKEN.test(t)).toBe(true);
    expect(newPageToken()).not.toBe(t);
  });
  it('the service worker answers only URLs of its own origin, directly under its scope (issue #73)', () => {
    const scope = 'https://sensein.github.io/allineate/';
    const ok = `https://sensein.github.io/allineate/virtual/${T}/seg/eyJ.k1/0/0-64_0-64_0-16`;
    expect(virtualRequestOf(ok, scope)).toEqual({ which: 'seg', id: 'eyJ.k1', path: '0/0-64_0-64_0-16', token: T });
    expect(virtualRequestOf('https://sensein.github.io/allineate/virtual/slab/a+b/info', scope)).toEqual({
      which: 'slab',
      id: 'a+b',
      path: 'info',
      token: null, // parsed, then refused by the router (no page token)
    });
    for (const bad of [
      `https://other.example/allineate/virtual/${T}/seg/eyJ/info`, // another site
      `http://sensein.github.io/allineate/virtual/${T}/seg/eyJ/info`, // another scheme: another origin
      `https://sensein.github.io:8443/allineate/virtual/${T}/seg/eyJ/info`, // another port
      `https://sensein.github.io/virtual/${T}/seg/eyJ/info`, // above the scope (the pilot's URLs one directory up)
      `https://sensein.github.io/other-site/virtual/${T}/seg/eyJ/info`, // another site of the same origin
      `https://sensein.github.io/allineate/ng/virtual/${T}/seg/eyJ/info`, // not directly under the scope
      `https://sensein.github.io/allineate/data/x/virtual/seg/eyJ/info`,
      'https://sensein.github.io/allineate/index.html',
      'not a url',
    ])
      expect(virtualRequestOf(bad, scope)).toBeNull();
    expect(virtualRequestOf(ok, 'https://sensein.github.io/allineate')).toBeNull(); // a scope is a directory
  });
  it("a pull request preview's volumes go to the preview's worker, never to the production one (#73 with #142)", () => {
    const prod = 'https://sensein.group/allineate/',
      pr = 'https://sensein.group/allineate/pr-7/';
    const inPr = `https://sensein.group/allineate/pr-7/virtual/${T}/slab/a/info`;
    expect(virtualRequestOf(inPr, prod)).toBeNull();
    expect(virtualRequestOf(inPr, pr)).toEqual({ which: 'slab', id: 'a', path: 'info', token: T });
    expect(virtualRequestOf(`https://sensein.group/allineate/virtual/${T}/slab/a/info`, pr)).toBeNull();
    expect(virtualRequestOf(`https://sensein.group/allineate/virtual/${T}/slab/a/info`, prod)).toMatchObject({ token: T });
  });
  it("links are pointed at this site and this page's token, whatever host and token they name", () => {
    const site = 'http://127.0.0.1:8000/';
    const U = 'b'.repeat(32);
    const state = JSON.stringify({
      layers: [
        { source: `precomputed://https://sensein.github.io/allineate/virtual/slab/a+b~s` }, // before tokens, another host
        { source: { url: `precomputed://http://localhost:9/x/virtual/${U}/seg/eyJ.k1`, transform: {} } }, // another tab's token
        { source: 'precomputed://https://other.example/data' }, // not a virtual volume: untouched
        { source: 'zarr://https://dandiarchive.s3.amazonaws.com/zarr/x/' },
      ],
      note: 'virtual/seg/ in plain text stays',
    });
    const out = JSON.parse(withPageToken(state, site, T)) as { layers: { source: string | { url: string } }[]; note: string };
    expect(out.layers.map((l) => (typeof l.source === 'string' ? l.source : l.source.url))).toEqual([
      `precomputed://http://127.0.0.1:8000/virtual/${T}/slab/a+b~s`,
      `precomputed://http://127.0.0.1:8000/virtual/${T}/seg/eyJ.k1`,
      'precomputed://https://other.example/data',
      'zarr://https://dandiarchive.s3.amazonaws.com/zarr/x/',
    ]);
    expect(out.note).toBe('virtual/seg/ in plain text stays');
    expect(withPageToken(withPageToken(state, site, T), site, T)).toBe(withPageToken(state, site, T));
    // the URL hash of a Neuroglancer page: raw or percent-encoded JSON; anything else is left alone
    const hashOf = (h: string) => JSON.stringify(JSON.parse(decodeURIComponent(h.slice(2))));
    expect(hashOf(hashWithPageToken('#!' + encodeURIComponent(state), site, T))).toBe(withPageToken(state, site, T));
    expect(hashWithPageToken('#!' + encodeURIComponent(state), site, T)).toMatch(/^#!%7B/);
    expect(hashWithPageToken('#!' + state, site, T)).toBe('#!' + withPageToken(state, site, T));
    for (const h of ['', '#', '#!{"layers":[]}', '#s=abc', '#!%E0%A4%A']) expect(hashWithPageToken(h, site, T)).toBe(h);
    // Neuroglancer's URL-safe form (issue #120): each source is changed by itself
    const safe = (s: string) => `#!{'layers':[{'source':'precomputed://https://other.example/data'}_{'source':'precomputed://${s}virtual/`;
    expect(hashWithPageToken(`${safe('https://old.example/')}slab/a'}]}`, site, T)).toBe(`${safe(site)}${T}/slab/a'}]}`);
  });
  it('responses the worker makes up are never sniffed or cached', () => {
    expect(RESPONSE_HEADERS).toEqual({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  });
  it('encodes run parameters exactly as the pilot did (links keep working), including non-ASCII text', () => {
    const P = { kind: 'py', name: 'blobs µm ✓', code: 'print("Grüße")\n' + 'x'.repeat(70000), view: { level: 2, box: [1, 2, 3, 4] } };
    const id = encodeParams(P);
    expect(id).toBe(pilotB64e(P));
    expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeParams(id)).toEqual(P);
  });
  it('rejects ids that are not encoded parameters', () => {
    expect(() => decodeParams('not an id!')).toThrow();
    expect(() => decodeParams('_w')).toThrow(); // valid base64url, invalid UTF-8
    expect(() => decodeParams(encodeParams('x').slice(0, -2))).toThrow();
  });
});

describe('precomputed info and chunks', () => {
  const levels = [
    { sp: [3.625, 2.56, 2.56], shape: [60, 3000, 50000] },
    { sp: [7.25, 5.12, 5.12], shape: [30, 1500, 25000] },
  ];
  it('slab info: one scale per level, x y z order, nm, uint16', () => {
    const i = slabInfo(levels);
    expect(i).toMatchObject({ type: 'image', data_type: 'uint16', num_channels: 1 });
    expect(i.scales[1]).toEqual({
      key: '1',
      size: [25000, 1500, 30],
      resolution: [5120, 5120, 7250],
      chunk_sizes: [[128, 128, 32]],
      encoding: 'raw',
      voxel_offset: [0, 0, 0],
    });
  });
  it('segmentation info: one uint32 scale at the voxel offset of the run level', () => {
    const i = segInfo({ size: [100, 80, 9], res: [5120, 5120, 7250], vo: [-3, 40, 7] });
    expect(i).toMatchObject({ type: 'segmentation', data_type: 'uint32' });
    expect(i.scales[0]).toMatchObject({ key: '0', size: [100, 80, 9], voxel_offset: [-3, 40, 7], chunk_sizes: [[64, 64, 16]] });
  });
  it('parses chunk paths, negative coordinates included; rejects empty boxes and junk', () => {
    expect(parseChunkPath('0/-64-0_128-192_0-16')).toEqual({ scale: '0', box: [-64, 0, 128, 192, 0, 16] });
    expect(parseChunkPath('3/0-128_0-128_0-32')!.scale).toBe('3');
    expect(parseChunkPath('0/10-10_0-1_0-1')).toBeNull();
    expect(parseChunkPath('info')).toBeNull();
    expect(parseChunkPath('0/0-64_0-64')).toBeNull();
  });
  it('clips to the scale and sizes raw chunks', () => {
    const s = segInfo({ size: [100, 80, 9], res: [1, 1, 1], vo: [-3, 40, 7] }).scales[0]!;
    expect(clipToScale([-64, 0, 64, 128, 0, 16], s)).toEqual([-3, 0, 64, 120, 7, 16]);
    expect(clipToScale([97, 161, 0, 64, 0, 16], s)).toBeNull();
    expect(expectedBytes([0, 64, 0, 64, 0, 16], segInfo({ size: [1, 1, 1], res: [1, 1, 1], vo: [0, 0, 0] }))).toBe(64 * 64 * 16 * 4);
    expect(expectedBytes([0, 128, 0, 128, 0, 32], slabInfo(levels))).toBe(128 * 128 * 32 * 2);
  });
  it('assembles labels from blocks exactly like the pilot (random blocks, offsets, partial overlaps)', () => {
    const r = rng(7);
    const int = (a: number, b: number) => a + Math.floor(r() * (b - a));
    for (let trial = 0; trial < 40; trial++) {
      const blocks: LabelBlock[] = [];
      for (let k = 0; k < 3; k++) {
        const x0 = int(0, 50);
        const y0 = int(0, 50);
        const z0 = int(0, 6);
        const b = { x0, x1: x0 + int(1, 40), y0, y1: y0 + int(1, 40), z0, z1: z0 + int(1, 5) };
        const lab = Uint32Array.from({ length: (b.x1 - b.x0) * (b.y1 - b.y0) * (b.z1 - b.z0) }, () => int(0, 1000));
        blocks.push({ ...b, lab });
      }
      const vo = [int(-20, 20), int(-20, 20), int(-3, 3)];
      const x0 = int(-30, 60);
      const y0 = int(-30, 60);
      const z0 = int(-4, 8);
      const box: [number, number, number, number, number, number] = [x0, x0 + int(1, 64), y0, y0 + int(1, 64), z0, z0 + int(1, 16)];
      expect(assembleLabels(blocks, box, vo)).toEqual(pilotAssemble(blocks, box, vo));
    }
  });
  it('log(I+1) back to clamped uint16 counts', () => {
    expect(Array.from(countsFromLog([0, Math.log(101), Math.log(70000), -1]))).toEqual([0, 100, 65535, 0]);
  });
});

describe('replies never turn text into data', () => {
  const chunk: VolumeRequest = { which: 'seg', id: 'X', path: '0/0-2_0-2_0-1' };
  const info: VolumeRequest = { which: 'seg', id: 'X', path: 'info' };
  it('error replies are never 2xx and carry the message as text', () => {
    const e = errorReply(200, 'boom');
    expect(e.status).toBe(500);
    expect(e.type).toMatch(/^text\/plain/);
    expect(replyText(errorReply(403, 'needs approval'))).toBe('needs approval');
  });
  it('a correct chunk passes; a short, text or JSON chunk becomes a 502', () => {
    const ok = chunkReply(new Uint32Array(4));
    expect(checkReply(ok, chunk, 16)).toEqual(ok);
    expect(checkReply(chunkReply(new Uint32Array(3)), chunk, 16).status).toBe(502);
    const text = { status: 200, type: 'text/plain', body: new TextEncoder().encode('Error: oops!!!!!').buffer };
    const r = checkReply(text, chunk, 16);
    expect(r.status).toBe(502);
    expect(replyText(r)).toMatch(/not binary/);
    expect(checkReply(jsonReply({ a: 1 }), chunk).status).toBe(502);
  });
  it('malformed replies (no object, no body) become 502; error replies keep their status as text', () => {
    expect(checkReply(null, chunk).status).toBe(502);
    expect(checkReply({ status: 200, type: 'application/octet-stream', body: 'abc' }, chunk).status).toBe(502);
    const e = checkReply({ status: 404, type: 'application/octet-stream', body: new ArrayBuffer(3) }, chunk);
    expect(e.status).toBe(404);
    expect(e.type).toMatch(/^text\/plain/);
  });
  it('info must be JSON', () => {
    expect(checkReply(jsonReply({ a: 1 }), info).status).toBe(200);
    expect(checkReply(chunkReply(new Uint8Array(4)), info).status).toBe(502);
  });
  it('chunk replies copy a view into a larger buffer', () => {
    const big = new Uint32Array(10);
    big[3] = 7;
    const r = chunkReply(big.subarray(3, 5));
    expect(r.body.byteLength).toBe(8);
    expect(new Uint32Array(r.body)[0]).toBe(7);
  });
});

describe('cache policy', () => {
  it('no-store responses, bounded result caches', () => {
    expect(CACHE_POLICY.headers['cache-control']).toBe('no-store');
    expect(CACHE_POLICY.MAX_SEG_RESULTS).toBe(5);
  });
  it('LRU drops the least recently used entry', () => {
    const c = new Lru<string, number>(2);
    c.set('a', 1).set('b', 2);
    expect(c.get('a')).toBe(1); // a is now the most recent
    c.set('c', 3);
    expect(c.keys()).toEqual(['a', 'c']);
    expect(c.has('b')).toBe(false);
    expect(c.size).toBe(2);
  });
  it('LRU never drops pinned keys (it grows instead) and never the entry just set', () => {
    const pin = new Set(['a', 'b']);
    const c = new Lru<string, number>(2, () => pin);
    c.set('a', 1).set('b', 2).set('c', 3);
    expect(c.keys()).toEqual(['a', 'b', 'c']);
    c.set('d', 4); // c is not pinned: it goes, d stays although only pinned keys are older
    expect(c.keys()).toEqual(['a', 'b', 'd']);
    pin.clear();
    c.set('e', 5);
    expect(c.keys()).toEqual(['d', 'e']);
  });
});
