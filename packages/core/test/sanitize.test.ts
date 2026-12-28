// sanitizeState / checkRunParams / classifySource (security review #26, F4, issue #69): accepted and refused states, rule by rule.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHANNEL_SHADER as APP_CHANNEL_SHADER } from '../../app/src/channels.js';
import {
  CHANNEL_SHADER,
  LINE_SHADER,
  TRACE_OUTLINE_SHADER,
  NG_SHADER,
  RENDER_LIMITS,
  RUN_LIMITS,
  STATE_LIMITS,
  checkRunParams,
  colorShader,
  fileShader,
  grayShader,
  classifySource,
  encodeParams,
  isLocalNetworkHost,
  presetShader,
  parseNgHash,
  checkSlabId,
  registryMap,
  runSource,
  sanitizePeerState,
  sanitizeState,
  type LayerSpec,
  type LevelGeometry,
  type RunModelEntry,
  type SanitizeContext,
} from '../src/index.js';

const A = '0b4c1d8a-1111-4222-8333-944455556666';
const B = '1c5d2e9b-aaaa-4bbb-8ccc-dddeeeefff00';
const OTHER = '2d6e3fac-bbbb-4ccc-9ddd-eeeffff00011'; // a well-formed zarr id this site does not list
const SITE = 'https://sensein.github.io/allineate/';
const ctx: SanitizeContext = {
  origin: 'link',
  site: SITE,
  zarrIds: new Set([A, B]),
  stains: new Set(['YO', 'NN']),
  models: new Set(['hier_cells', 'hier_vessels', 'hier_regions', 'cells', 'cells_x2', 'fable_blobs_v2']),
  refKinds: new Set(['nd_cellpose', 'nd_stardist']),
};
const slabSrc = { ids: [A, B], virtual: true, seams: false };
const stripSrc = { ids: [A], virtual: false, seams: false };
/** run parameters as the page makes them (ng-hook.js detect / detectRegionsHier / runPython, trace-ui.js refreshLayers) */
const P = {
  cells: {
    kind: 'cells',
    family: 'hier_cells',
    model: 'hier_cells',
    level: 1,
    box: [10, 200, 20, 300],
    zA: 4,
    zB: 13,
    zA2: 2,
    zB2: 15,
    src: slabSrc,
  },
  vessels: {
    kind: 'vessels',
    family: 'cells',
    model: 'cells_x2',
    level: 0,
    box: [0, 64, 0, 64],
    zA: 0,
    zB: 1,
    zA2: 0,
    zB2: 1,
    rec: { lo: 4.1, hi: 9, gamma: 1.2 },
    src: slabSrc,
  },
  regions: { kind: 'regions', level: 5, zl: 3, box: [0, 100, 0, 120], rec: { lo: 4, hi: 9, gamma: 1 }, src: stripSrc },
  hregions: { kind: 'hregions', level: 4, zl: 10, box: [5, 90, 7, 400], src: slabSrc },
  ref: {
    kind: 'nd_cellpose',
    model: 'nd_cellpose',
    level: 0,
    box: [0, 192, 0, 192],
    zA: 3,
    zB: 4,
    zA2: 3,
    zB2: 4,
    diamUm: 10,
    norm: { lo: 1.2, hi: 7.9 },
    rec: null,
    src: stripSrc,
  },
  py: {
    kind: 'py',
    name: 'blobs',
    code: 'import numpy as np\n',
    view: { level: 2, box: [0, 50, 0, 60], zA: 0, zB: 3, zl: 1, src: slabSrc, umPerPx: 5.1 },
  },
  trace: { kind: 'trace', task: 'regions', doc: 'k3j9x0ab', level: 3, src: slabSrc },
};
const segUrl = (p: unknown, host = SITE, stamp = '') => `precomputed://${new URL('virtual/seg/' + encodeParams(p), host).href}${stamp}`;
const slabUrl = `precomputed://${SITE}virtual/slab/${A}+${B}`;
const zarr = (id: string) => `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${id}/`;
const image = (source: unknown = slabUrl, extra: Record<string, unknown> = {}): LayerSpec =>
  ({ type: 'image', name: 'slab', source, shader: NG_SHADER, shaderControls: { lo: 4, hi: 9 }, ...extra }) as LayerSpec;
const seg = (name: string, p: unknown, extra: Record<string, unknown> = {}): LayerSpec =>
  ({ type: 'segmentation', name, source: segUrl(p), ...extra }) as LayerSpec;
const ann = (n: number, extra: Record<string, unknown> = {}): LayerSpec =>
  ({
    type: 'annotation',
    name: 'points',
    source: { url: 'local://annotations' },
    annotations: Array.from({ length: n }, (_, i) => ({ type: 'point', id: 'p' + i, point: [i, 0, 0] })),
    ...extra,
  }) as LayerSpec;
const state = (...layers: unknown[]) => ({
  dimensions: { x: [2.56e-6, 'm'], y: [3.6e-6, 'm'], z: [2.56e-6, 'm'] },
  position: [10, 20, 30],
  layout: 'xy',
  layers,
});
const names = (r: { state: { layers?: LayerSpec[] } }) => (r.state.layers ?? []).map((l) => l.name);
/** a pyramid: level l has shape (z, y, x) = (256, 4096, 8192) / 2^l */
const pyramid: LevelGeometry[] = Array.from({ length: 6 }, (_, l) => ({
  sp: [2.56 * 2 ** l, 3.6 * 2 ** l, 2.56 * 2 ** l],
  shape: [256 >> l, 4096 >> l, 8192 >> l],
}));

describe('sanitizeState: what loads as is', () => {
  it('accepts the states the app makes: slab, strip, every run kind, local annotations, preset shaders', () => {
    const s = state(
      image(),
      image(zarr(A), { name: 'strip' }),
      ...Object.entries(P).map(([k, p]) => seg(k, p)),
      ann(3, { shader: LINE_SHADER }),
      {
        type: 'annotation',
        name: 'trace outlines',
        source: { url: 'local://annotations', transform: { outputDimensions: {} } },
        annotations: [
          {
            type: 'polyline',
            id: 'trace-1',
            points: [
              [1, 2, 3],
              [4, 5, 3],
              [1, 5, 3],
              [1, 2, 3],
            ],
            description: '{"trace":1}',
          },
        ],
      },
    );
    const r = sanitizeState(s, ctx);
    expect(r.refused).toEqual([]);
    expect(r.ask).toEqual([]);
    expect(names(r)).toEqual(['slab', 'strip', ...Object.keys(P), 'points', 'trace outlines']);
    expect(r.runs.map((x) => x.kind)).toEqual(['cells', 'vessels', 'regions', 'hregions', 'nd_cellpose', 'py', 'trace']);
    expect(r.state.layers![0]).toEqual(image());
    expect(r.state.position).toEqual([10, 20, 30]);
  });

  it('accepts the even-illumination slab (#236) like the stored one, in each URL form', () => {
    for (const url of [`${slabUrl}~j`, `precomputed://${SITE}virtual/${'ab'.repeat(16)}/slab/${A}+${B}~j`]) {
      const r = sanitizeState(state(image(url)), ctx);
      expect(r.refused, url).toEqual([]);
      expect(r.ask, url).toEqual([]);
      expect(r.state.layers![0]!.source, url).toBe(url);
    }
    expect(classifySource(`${slabUrl}~j`, ctx)).toMatchObject({ kind: 'slab', ids: [A, B], seams: false, even: true });
    expect(sanitizeState(state(image(`precomputed://${SITE}virtual/slab/${A}+${OTHER}~j`)), ctx).refused).toHaveLength(1);
  });

  // #220: result layers are named `allineate ...`; links and project files made before it name them `hwseg ...`. The checks read
  // sources, run parameters and shaders, never the name, so both load alike.
  it('checks result layers named allineate ... and, from older links, hwseg ... alike', () => {
    const at = (prefix: string) =>
      sanitizeState(
        state(
          image(),
          seg(`${prefix} detections`, P.cells),
          seg(`${prefix} regions (hierarchical): depth bands / white matter`, P.hregions),
          seg(`${prefix} python: blobs`, P.py),
        ),
        ctx,
      );
    const now = at('allineate'),
      old = at('hwseg');
    for (const r of [now, old]) {
      expect(r.refused).toEqual([]);
      expect(r.ask).toEqual([]);
      expect(r.runs.map((x) => x.kind)).toEqual(['cells', 'hregions', 'py']);
    }
    expect(names(now)).toEqual([
      'slab',
      'allineate detections',
      'allineate regions (hierarchical): depth bands / white matter',
      'allineate python: blobs',
    ]);
    expect(names(old)).toEqual([
      'slab',
      'hwseg detections',
      'hwseg regions (hierarchical): depth bands / white matter',
      'hwseg python: blobs',
    ]);
    const sources = (r: typeof now) => (r.state.layers ?? []).map((l) => l.source);
    expect(sources(old)).toEqual(sources(now));
    // and the budget counts them alike: a link's runs are the same whatever the layers are called
    expect(old.runs.map((x) => x.id)).toEqual(now.runs.map((x) => x.id));
  });

  it('accepts a stamped segmentation URL and a source object with a transform', () => {
    const l = {
      type: 'segmentation',
      name: 's',
      source: { url: segUrl(P.hregions, SITE, '.lq3x9k'), transform: { matrix: [[1, 0, 0, 0.5]] } },
    };
    const r = sanitizeState(state(image(), l), ctx);
    expect(r.refused).toEqual([]);
    expect((r.state.layers![1]!.source as { url: string }).url).toBe(segUrl(P.hregions, SITE, '.lq3x9k'));
  });

  it('points virtual volumes on another host (or the pilot one directory up) at this site', () => {
    const r = sanitizeState(
      state(
        image(`precomputed://https://elsewhere.example/a/b/virtual/slab/${A}+${B}~s`),
        seg('s', P.hregions, { source: segUrl(P.hregions, 'https://sensein.github.io/') }),
      ),
      ctx,
    );
    expect(r.refused).toEqual([]);
    expect(r.ask).toEqual([]);
    expect(r.state.layers![0]!.source).toBe(`precomputed://${SITE}virtual/slab/${A}+${B}~s`);
    expect(r.state.layers![1]!.source).toBe(segUrl(P.hregions));
    expect(r.notes.filter((n) => /pointed at this site/.test(n.reason))).toHaveLength(2);
  });

  it('keeps a page token in a virtual volume URL (issue #73) and checks the volume behind it the same way', () => {
    const tok = '0123456789abcdef0123456789abcdef';
    const r = sanitizeState(
      state(
        image(`precomputed://https://elsewhere.example/virtual/${tok}/slab/${A}+${B}`),
        seg('s', P.hregions, { source: segUrl(P.hregions).replace('/virtual/', `/virtual/${tok}/`) }),
      ),
      ctx,
    );
    expect(r.refused).toEqual([]);
    expect(r.ask).toEqual([]);
    expect(r.state.layers![0]!.source).toBe(`precomputed://${SITE}virtual/${tok}/slab/${A}+${B}`);
    expect(r.state.layers![1]!.source).toBe(segUrl(P.hregions).replace('/virtual/', `/virtual/${tok}/`));
    expect(r.runs.map((x) => x.kind)).toEqual(['hregions']);
    const refusedAt = (url: string, type = 'image') =>
      sanitizeState(state({ type, name: 'x', source: url }), ctx)
        .refused.map((f) => f.reason)
        .join(' | ');
    expect(refusedAt(`precomputed://${SITE}virtual/${tok}/slab/${A}+${OTHER}`)).toMatch(/not DANDI zarrs this site lists/);
    expect(refusedAt(`precomputed://${SITE}virtual/${tok}/slab/../../x`)).toMatch(/\. or \.\. segments/);
    const level40 = segUrl({ ...P.hregions, level: 40 }).replace('/virtual/', `/virtual/${tok}/`);
    expect(refusedAt(level40, 'segmentation')).toMatch(/run parameters refused: level/);
  });

  it('drops the viewer memory and download limits, and unknown source keys', () => {
    const r = sanitizeState(
      { ...state(image({ url: slabUrl, evil: 1 })), gpuMemoryLimit: 1e12, systemMemoryLimit: 1e12, concurrentDownloads: 1e4 },
      ctx,
    );
    expect(r.state).not.toHaveProperty('gpuMemoryLimit');
    expect(r.state).not.toHaveProperty('systemMemoryLimit');
    expect(r.state).not.toHaveProperty('concurrentDownloads');
    expect(r.state.layers![0]!.source).toEqual({ url: slabUrl });
    expect(r.notes.map((n) => n.reason)).toEqual(
      expect.arrayContaining([expect.stringMatching(/gpuMemoryLimit ignored/), expect.stringMatching(/source key evil ignored/)]),
    );
  });

  it('does not change the input', () => {
    const s = state(image(), { type: 'image', name: 'x', source: 'precomputed://https://foreign.example/v' });
    const before = JSON.stringify(s);
    sanitizeState(s, ctx);
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe('sanitizeState: sources on other hosts need consent', () => {
  const foreign = { type: 'image', name: 'foreign', source: 'precomputed://https://foreign.example/vol' };
  it('a foreign host is asked for and left out until allowed', () => {
    const r = sanitizeState(state(image(), foreign, { ...foreign, name: 'f2', source: 'zarr2://https://other.example:8443/x.zarr' }), ctx);
    expect(names(r)).toEqual(['slab']);
    expect(r.hosts).toEqual(['foreign.example', 'other.example:8443']);
    expect(r.ask.map((a) => [a.layer, a.what])).toEqual([
      ['foreign', 'host'],
      ['f2', 'host'],
    ]);
    expect(r.refused).toEqual([]);
    const ok = sanitizeState(state(image(), foreign), { ...ctx, consent: { hosts: new Set(['foreign.example']) } });
    expect(names(ok)).toEqual(['slab', 'foreign']);
    expect(ok.state.layers![1]!.source).toBe(foreign.source);
  });
  it('consent for one host does not allow another', () => {
    const r = sanitizeState(
      state({ ...foreign, source: ['precomputed://https://foreign.example/a', 'precomputed://https://third.example/b'] }),
      { ...ctx, consent: { hosts: new Set(['foreign.example']) } },
    );
    expect(names(r)).toEqual([]);
    expect(r.hosts).toEqual(['foreign.example', 'third.example']);
  });
  it('a DANDI zarr this site does not list is asked for, a listed one is not', () => {
    expect(sanitizeState(state(image(zarr(A))), ctx).ask).toEqual([]);
    const r = sanitizeState(state(image(zarr(OTHER))), ctx);
    expect(r.ask).toEqual([
      expect.objectContaining({ host: 'dandiarchive.s3.amazonaws.com', detail: expect.stringMatching(/not a DANDI zarr this site lists/) }),
    ]);
    expect(names(r)).toEqual([]);
  });
});

describe('sanitizeState: consent for single parts, by key (issue #119)', () => {
  const custom = 'void main() { emitRGB(vec3(1.0, 0.0, 0.0)); }';
  const foreign = { type: 'image', name: 'foreign', source: 'precomputed://https://foreign.example/vol', shader: custom };
  const allow = (st: unknown, keys: string[]) => sanitizeState(st, { ...ctx, consent: { items: new Set(keys) } });
  it('a layer on another host is asked about with its shader at once, each with its full text', () => {
    const r = sanitizeState(state(image(), foreign), ctx);
    expect(names(r)).toEqual(['slab']);
    expect(r.ask.map((a) => [a.layer, a.what, a.host ?? a.where, a.text])).toEqual([
      ['foreign', 'host', 'foreign.example', foreign.source],
      ['foreign', 'shader', 'shader', custom],
    ]);
  });
  it('the data without the shader loads with the default shader; the shader without the data loads nothing', () => {
    const [host, shader] = sanitizeState(state(foreign), ctx).ask.map((a) => a.key);
    expect(allow(state(foreign), [host!]).state.layers).toEqual([{ type: 'image', name: 'foreign', source: foreign.source }]);
    expect(names(allow(state(foreign), [shader!]))).toEqual([]);
    expect(allow(state(foreign), [host!, shader!]).state.layers).toEqual([foreign]);
  });
  it('one layer allowed allows no other: not the same host, not the same shader, not the same name', () => {
    const st = state(foreign, { ...foreign, name: 'second' }, foreign);
    const { ask } = sanitizeState(st, ctx);
    expect(new Set(ask.map((a) => a.key)).size).toBe(6);
    expect(
      names(
        allow(
          st,
          ask.slice(0, 2).map((a) => a.key),
        ),
      ),
    ).toEqual(['foreign']);
  });
  it('another address or another shader needs consent of its own', () => {
    const keys = sanitizeState(state(foreign), ctx).ask.map((a) => a.key);
    expect(names(allow(state({ ...foreign, source: foreign.source + '2' }), keys))).toEqual([]);
    expect(allow(state({ ...foreign, shader: custom + ' ' }), keys).state.layers![0]).not.toHaveProperty('shader');
  });
  it('a layer that is refused for another reason is not asked about', () => {
    const r = sanitizeState(
      state(
        { ...foreign, source: [foreign.source, 'python://volume'] },
        { type: 'annotation', name: 'notes', source: 'precomputed://https://foreign.example/a', annotations: 'x' },
      ),
      ctx,
    );
    expect(r.refused.map((f) => f.layer)).toEqual(['foreign', 'notes']);
    expect(r.ask).toEqual([]);
  });
  it('a layer that waits does not use up the annotations a view may hold', () => {
    const points = Array.from({ length: 3 }, (_, i) => ({ type: 'point', id: `p${i}`, point: [0, 0, 0] }));
    const waits = { type: 'annotation', name: 'waits', source: 'precomputed://https://foreign.example/a', annotations: points };
    const st = state(waits, { type: 'annotation', name: 'mine', source: 'local://annotations', annotations: points });
    const r = sanitizeState(st, { ...ctx, limits: { annotations: 4 } });
    expect([names(r), r.refused]).toEqual([['mine'], []]);
  });
});

describe('sanitizeState: refused sources', () => {
  const refusedFor = (url: unknown, type = 'image') => {
    const r = sanitizeState(state({ type, name: 'x', source: url }), ctx);
    expect(names(r)).toEqual([]);
    expect(r.ask).toEqual([]);
    expect(r.refused).toHaveLength(1);
    return r.refused[0]!.reason;
  };
  it.each([
    ['precomputed://middleauth+https://foreign.example/data', /login-flow scheme middleauth\+https/],
    ['graphene://middleauth+https://foreign.example/seg', /login-flow/],
    ['precomputed://gs+ngauth+https://foreign.example/x', /login-flow/],
    ['brainmaps://project:dataset:volume', /login-flow/],
    ['boss://https://api.boss.example/c/e/ch', /login-flow/],
    ['dvid://https://dvid.example/uuid/data', /login-flow/],
    ['python://volume/x', /python:\/\//],
    ['precomputed://gs://bucket/volume', /not allowed/],
    ['zarr://s3://bucket/volume', /not allowed/],
    ['precomputed://file:///etc/passwd', /not allowed/],
    ['mesh://https://foreign.example/x', /data source mesh/],
    ['precomputed://zarr://https://foreign.example/x', /data source/],
    ['javascript:alert(1)', /not a URL/],
    ['data:text/plain,hello', /not a URL/],
    ['local://other', /local:\/\/ is not allowed/],
    ['precomputed://https://foreign.example/a|zarr2:', /pipes/],
    ['precomputed://https://user:secret@foreign.example/a', /credentials/],
    [42, /no source URL/],
  ])('%s', (url, why) => {
    expect(refusedFor(url)).toMatch(why);
  });
  it.each([
    `precomputed://${SITE}virtual/slab/../../x`,
    `precomputed://${SITE}virtual/slab/%2e%2e/x`,
    `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${A}/../../other/`,
    `precomputed://https://foreign.example/./v`,
  ])('a path with dot segments: %s', (url) => {
    expect(refusedFor(url)).toMatch(/\. or \.\. segments/);
  });
  it('a slab id that is not made of listed zarr ids', () => {
    expect(refusedFor(`precomputed://${SITE}virtual/slab/${A}+${OTHER}`)).toMatch(/not DANDI zarrs this site lists/);
    expect(refusedFor(`precomputed://${SITE}virtual/slab/not-a-uuid`)).toMatch(/not DANDI zarrs/);
  });
  it.each([
    '127.0.0.1',
    'localhost',
    '192.168.1.20',
    '10.1.2.3',
    '172.20.0.1',
    '169.254.169.254',
    '[::1]',
    'printer.local',
    'intranet',
    '0x7f.1',
  ])('a local-network address: %s', (h) => {
    expect(refusedFor(`precomputed://http://${h}/v`)).toMatch(/local-network/);
  });
  it('local-network sources are asked for (not refused) when the site itself is local (development)', () => {
    const r = sanitizeState(state({ type: 'image', name: 'x', source: 'precomputed://http://127.0.0.1:9000/v' }), {
      ...ctx,
      site: 'http://127.0.0.1:8000/',
    });
    expect(r.hosts).toEqual(['127.0.0.1:9000']);
  });
  it('sources in the wrong kind of layer', () => {
    expect(refusedFor('local://annotations', 'image')).toMatch(/a local source in an image layer/);
    expect(refusedFor(segUrl(P.hregions), 'image')).toMatch(/a segmentation source in an image layer/);
    expect(refusedFor(slabUrl, 'segmentation')).toMatch(/a slab source in a segmentation layer/);
    expect(refusedFor(zarr(A), 'annotation')).toMatch(/a zarr source/);
  });
  it('one refused source refuses the layer', () => {
    const r = sanitizeState(
      state({ type: 'image', name: 'x', source: [zarr(A), 'precomputed://middleauth+https://foreign.example/d'] }),
      ctx,
    );
    expect(names(r)).toEqual([]);
    expect(r.refused[0]!.reason).toMatch(/login-flow/);
  });
});

describe('sanitizeState: malformed or out-of-range run parameters', () => {
  const refusedRun = (p: unknown, c: SanitizeContext = ctx, url = segUrl(p)) => {
    const r = sanitizeState(state(image(), { type: 'segmentation', name: 's', source: url }), c);
    expect(names(r)).toEqual(['slab']);
    return r.refused.map((f) => f.reason).join(' | ');
  };
  it('not base64 JSON, or no kind', () => {
    expect(refusedRun(null, ctx, `precomputed://${SITE}virtual/seg/a`)).toMatch(/malformed segmentation run parameters/);
    expect(refusedRun(null, ctx, `precomputed://${SITE}virtual/seg/${Buffer.from('not json').toString('base64url')}`)).toMatch(/malformed/);
    expect(refusedRun({ level: 1 })).toMatch(/an object with a kind required/);
    expect(refusedRun(null, ctx, `precomputed://${SITE}virtual/seg/${encodeParams(P.hregions)}.BAD!`)).toMatch(/stamp/);
    expect(refusedRun(null, ctx, `precomputed://${SITE}virtual/seg/${encodeParams(P.hregions)}.ab1.2.3`)).toMatch(/stamp/);
    expect(refusedRun(null, ctx, `precomputed://${SITE}virtual/seg/${encodeParams(P.hregions)}.ab1.`)).toMatch(/stamp/);
  });
  it('unknown kinds and models', () => {
    expect(refusedRun({ ...P.hregions, kind: 'mystery' })).toMatch(/neither a built-in kind nor a reference model/);
    expect(refusedRun({ ...P.cells, model: 'no_such_model' })).toMatch(/model: "no_such_model" is not a known model/);
    expect(refusedRun({ ...P.cells, family: 'nope' })).toMatch(/family/);
    expect(refusedRun({ ...P.ref, model: 'hier_cells' })).toMatch(/model: must equal kind/);
  });
  it('levels, boxes and z ranges', () => {
    expect(refusedRun({ ...P.hregions, level: RUN_LIMITS.levels })).toMatch(/level: an integer from 0 to 15/);
    expect(refusedRun({ ...P.hregions, level: -1 })).toMatch(/level/);
    expect(refusedRun({ ...P.hregions, level: 1.5 })).toMatch(/level/);
    expect(refusedRun({ ...P.hregions, box: [10, 5, 0, 10] })).toMatch(/empty or negative box/);
    expect(refusedRun({ ...P.hregions, box: [-4, 5, 0, 10] })).toMatch(/empty or negative box/);
    expect(refusedRun({ ...P.hregions, box: [0, 10, 0] })).toMatch(/\[y0, y1, x0, x1\]/);
    expect(refusedRun({ ...P.hregions, box: [0, 1e5, 0, 1e5] })).toMatch(/more than 67108864 pixels/);
    expect(refusedRun({ ...P.cells, zA: 9, zB: 9 })).toMatch(/empty z range/);
    expect(refusedRun({ ...P.cells, zA2: 5 })).toMatch(/margins must enclose/);
    expect(refusedRun({ ...P.cells, zA2: 0, zA: 0, zB: 400, zB2: 400 })).toMatch(/more than 256 planes/);
    expect(refusedRun({ ...P.regions, rec: { lo: 'x', hi: 9, gamma: 1 } })).toMatch(/rec\.lo/);
    expect(refusedRun({ ...P.ref, diamUm: 0 })).toMatch(/diamUm/);
    expect(refusedRun({ ...P.ref, norm: [1, 2] })).toMatch(/norm/);
  });
  it('with the volume known: levels, boxes and planes must lie inside it', () => {
    const known: SanitizeContext = { ...ctx, levelsOf: (s) => (s.ids.join('+') === `${A}+${B}` ? pyramid : null) };
    expect(sanitizeState(state(seg('h', P.hregions)), known).refused).toEqual([]);
    expect(refusedRun({ ...P.hregions, level: 6 }, known)).toMatch(/level: an integer from 0 to 5/);
    expect(refusedRun({ ...P.hregions, box: [0, 10, 900000, 900010] }, known)).toMatch(
      /outside the volume \(256 x 512 voxels at this level\)/,
    );
    expect(refusedRun({ ...P.hregions, zl: 16 }, known)).toMatch(/plane 16 is outside the volume \(16 planes\)/);
    expect(refusedRun({ ...P.cells, zB2: 200 }, known)).toMatch(/zB2: an integer from 0 to 128/);
    // another source: not known here, checked by the page when it opens the volume
    expect(sanitizeState(state(seg('h', { ...P.regions, box: [0, 10, 900000, 900010] })), known).refused).toEqual([]);
  });
  it('image sources outside assets.json (any kind, including a traced layer)', () => {
    expect(refusedRun({ ...P.trace, src: { ids: [OTHER], virtual: false, seams: false } })).toMatch(
      /src\.ids: .* is not a DANDI zarr this site lists/,
    );
    expect(refusedRun({ ...P.trace, src: { ids: ['../../x'], virtual: false, seams: false } })).toMatch(/is not a zarr id/);
    expect(refusedRun({ ...P.py, view: { ...P.py.view, src: { ids: [OTHER], virtual: true, seams: false } } })).toMatch(/view\.src\.ids/);
    expect(refusedRun({ ...P.hregions, src: { ids: [A], virtual: 'yes', seams: false } })).toMatch(/src\.virtual/);
    expect(refusedRun({ ...P.hregions, src: { ids: [A], virtual: true, seams: false, url: 'https://x' } })).toMatch(/src\.url: unexpected/);
  });
  it('the stain of a Python run: only one this site lists, since the code reads it (review of PR #87)', () => {
    const py = (stain: unknown) => ({ ...P.py, view: { ...P.py.view, stain } });
    expect(checkRunParams(py('NN'), ctx)).toEqual([]);
    expect(checkRunParams(P.py, ctx)).toEqual([]); // older views carry none
    for (const s of ["js.eval('1')", 'nn', '', 7, null, ['NN'], true])
      expect(checkRunParams(py(s), ctx).join(), String(s)).toMatch(/view\.stain/);
    expect(refusedRun(py('__import__("js")'))).toMatch(/view\.stain: .* is not a stain this site lists/);
    const bare: { stains?: ReadonlySet<string> } & Omit<typeof ctx, 'stains'> = { ...ctx };
    delete bare.stains;
    expect(checkRunParams(py('NN'), bare).join()).toMatch(/view\.stain/); // a page without its list accepts none
  });
  it('traced layers: the name of a label set (of one person in a merged file, #453) and a short document id', () => {
    for (const task of ['regions', 'regions__alice', 'tissue__candidate', 'x'.repeat(64)])
      expect(checkRunParams({ ...P.trace, task }, ctx), task).toEqual([]);
    for (const task of ['', 'x'.repeat(65), 'regions alice', 'regions/alice', '<b>', 'regions\n', 7, null, ['regions']])
      expect(refusedRun({ ...P.trace, task }), String(task)).toMatch(/task: the name of a label set/);
    expect(refusedRun({ ...P.trace, doc: 'x'.repeat(40) })).toMatch(/doc: a short id/);
    expect(refusedRun({ ...P.trace, doc: '<b>' })).toMatch(/doc/);
    expect(refusedRun({ ...P.trace, loaded: 2 })).toMatch(/loaded/);
  });
  it('Python: code and name size; never from a peer', () => {
    expect(refusedRun({ ...P.py, code: 'x'.repeat(RUN_LIMITS.codeChars + 1) })).toMatch(/code: at most 65536/);
    expect(refusedRun({ ...P.py, name: 'n'.repeat(101) })).toMatch(/name: 1 to 100/);
    expect(refusedRun({ ...P.py, view: undefined })).toMatch(/view: required/);
    expect(refusedRun(P.py, { ...ctx, origin: 'peer' })).toMatch(/never run from a peer/);
    const r = sanitizePeerState(state(seg('p', P.py), seg('h', P.hregions)), ctx);
    expect(names(r)).toEqual(['h']);
  });
  it('unexpected keys: small scalars are kept (other versions), objects and lists refused', () => {
    expect(sanitizeState(state(seg('h', { ...P.hregions, note: 'v2' })), ctx).refused).toEqual([]);
    expect(refusedRun({ ...P.hregions, extra: { a: 1 } })).toMatch(/extra: unexpected object/);
    expect(refusedRun({ ...P.hregions, extra: [1] })).toMatch(/extra: unexpected list/);
  });
  it('an oversized id', () => {
    const big = `precomputed://${SITE}virtual/seg/${'A'.repeat(RUN_LIMITS.idChars + 1)}`;
    expect(refusedRun(null, ctx, big)).toMatch(/segmentation id of/);
  });
});

describe('sanitizeState: shaders', () => {
  it("the tracing module's outline shader is the app's own: a link with traced outlines loads them without asking (#69, #145, #149)", () => {
    const ui = fs.readFileSync(new URL('../../../demo/trace-ui.js', import.meta.url), 'utf8');
    const written = /const LINE_SHADER = `([^`]*)`;/.exec(ui)?.[1];
    expect(written).toBe(TRACE_OUTLINE_SHADER);
    const r = sanitizeState(state(image(), ann(3, { name: 'trace outlines', shader: written })), ctx);
    expect(r.ask).toEqual([]);
    expect(r.state.layers![1]!.shader).toBe(written);
  });
  const custom = 'void main() { emitRGB(vec3(1.0, 0.0, 0.0)); }';
  it('the presets load with numeric controls only', () => {
    expect(presetShader('image', NG_SHADER.replace(/\n/g, '\n   '))).not.toBeNull();
    expect(presetShader('annotation', LINE_SHADER)).not.toBeNull();
    expect(presetShader('annotation', TRACE_OUTLINE_SHADER)).not.toBeNull();
    const before = TRACE_OUTLINE_SHADER.replace(/dot\(uSubspaceMatrix\[a\], uSubspaceMatrix\[a\]\) > 0\.0 && /, '');
    expect(before).not.toBe(TRACE_OUTLINE_SHADER);
    expect(presetShader('annotation', before)).not.toBeNull(); // links from before #280
    expect(presetShader('image', TRACE_OUTLINE_SHADER)).toBeNull();
    expect(presetShader('image', LINE_SHADER)).toBeNull();
    const r = sanitizeState(state(image(slabUrl, { shaderControls: { lo: 4, hi: 'x', gamma: { range: [0, 1] }, 'bad key': 1 } })), ctx);
    expect(r.ask).toEqual([]);
    expect(r.state.layers![0]!.shaderControls).toEqual({ lo: 4 });
  });
  it("the channel shader of a multi-channel view is the app's own, with its color and checkbox controls (#18)", () => {
    expect(CHANNEL_SHADER).toBe(APP_CHANNEL_SHADER);
    expect(presetShader('image', CHANNEL_SHADER)).not.toBeNull();
    expect(presetShader('annotation', CHANNEL_SHADER)).toBeNull();
    const controls = { color: '#ff0000', fire: false, lo: 4.5, gamma: 0.7, w: { range: [0, 1] }, f: 'text', g: 'red' };
    const r = sanitizeState(state(image(slabUrl, { shader: CHANNEL_SHADER, shaderControls: controls })), ctx);
    expect(r.ask).toEqual([]);
    expect(r.state.layers![0]!.shader).toBe(CHANNEL_SHADER);
    expect(r.state.layers![0]!.shaderControls).toEqual({ color: '#ff0000', fire: false, lo: 4.5, gamma: 0.7 });
    const plain = sanitizeState(state(image(slabUrl, { shaderControls: controls })), ctx);
    expect(plain.state.layers![0]!.shaderControls).toEqual({ lo: 4.5, gamma: 0.7 });
  });
  it("the app's own shader is loaded as the app writes it: joined lines, which a comment would switch off, are not kept", () => {
    const shaders = [
      NG_SHADER,
      CHANNEL_SHADER,
      colorShader(false),
      colorShader(true),
      fileShader(2, false),
      grayShader(1),
      grayShader(1, true),
    ];
    for (const own of shaders) {
      for (const text of [own.replace(/\n/g, ' '), own.replace(/\n/g, '\n\n  '), own]) {
        const r = sanitizeState(state(image(slabUrl, { shader: text })), ctx);
        expect(r.ask).toEqual([]);
        expect(r.state.layers![0]!.shader).toBe(own);
      }
    }
  });
  it('an unknown shader is asked for and dropped without consent (the layer loads with the default shader)', () => {
    const r = sanitizeState(state(image(slabUrl, { shader: custom })), ctx);
    expect(r.ask).toEqual([
      {
        layer: 'slab',
        what: 'shader',
        where: 'shader',
        text: custom,
        key: expect.any(String),
        detail: expect.stringMatching(/custom shader \(\d+ characters\)/),
      },
    ]);
    expect(names(r)).toEqual(['slab']);
    expect(r.state.layers![0]).not.toHaveProperty('shader');
    expect(r.state.layers![0]).not.toHaveProperty('shaderControls');
    const ok = sanitizeState(state(image(slabUrl, { shader: custom, shaderControls: { c: '#ff0000', w: { range: [0, 9] }, f: 'text' } })), {
      ...ctx,
      consent: { shaders: true },
    });
    expect(ok.state.layers![0]!.shader).toBe(custom);
    expect(ok.state.layers![0]!.shaderControls).toEqual({ c: '#ff0000', w: { range: [0, 9] } });
  });
  it('skeleton shaders and shaders on segmentation layers count as custom; oversized shaders are refused', () => {
    const r = sanitizeState(state(seg('s', P.hregions, { skeletonRendering: { shader: custom } })), ctx);
    expect(r.ask.map((a) => a.detail)).toEqual([expect.stringMatching(/custom skeleton shader/)]);
    expect(r.state.layers![0]).not.toHaveProperty('skeletonRendering');
    const big = sanitizeState(state(image(slabUrl, { shader: 'x'.repeat(STATE_LIMITS.shaderChars + 1) })), {
      ...ctx,
      consent: { shaders: true },
    });
    expect(big.refused[0]!.reason).toMatch(/shader dropped \(16385 characters/);
    expect(big.state.layers![0]).not.toHaveProperty('shader');
    // the length comes first, for a shader of the app too
    const wide = (n: number) => sanitizeState(state(image(slabUrl, { shader: NG_SHADER + ' '.repeat(n - NG_SHADER.length) })), ctx);
    expect(wide(STATE_LIMITS.shaderChars)).toMatchObject({ refused: [], ask: [], state: { layers: [{ shader: NG_SHADER }] } });
    expect(wide(STATE_LIMITS.shaderChars + 1).refused[0]!.reason).toMatch(/shader dropped \(16385 characters/);
  });
});

describe('sanitizeState: Neuroglancer keys only, render settings within limits', () => {
  const golden = JSON.parse(fs.readFileSync(new URL('./golden/ng-state.json', import.meta.url), 'utf8')) as unknown;
  const fixture = JSON.parse(fs.readFileSync(new URL('../../../tests/fixtures/project/ng-state.json', import.meta.url), 'utf8')) as unknown;
  it('the states the app and Neuroglancer write keep every key (no notes beyond pointing volumes at this site)', () => {
    const g = golden as Record<string, unknown>;
    for (const st of [
      g.strip,
      g.slabNative,
      g.slabVirtual,
      fixture,
      state(image(), ...Object.entries(P).map(([k, p]) => seg(k, p)), ann(2)),
    ]) {
      const ids = JSON.stringify(st).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
      const r = sanitizeState(st, { ...ctx, zarrIds: new Set([...ctx.zarrIds, ...ids]) });
      expect(r.refused).toEqual([]);
      expect(r.notes.filter((n) => !/pointed at this site/.test(n.reason))).toEqual([]);
      expect(names(r)).toEqual(((st as { layers: { name: string }[] }).layers ?? []).map((l) => l.name));
    }
  });
  it('unknown top-level keys are dropped, and so is selectedStateServer (where "share" would upload the state)', () => {
    const r = sanitizeState({ ...state(image()), selectedStateServer: 'https://evil.example/', __proto__x: 1, crossSectionScale: 2 }, ctx);
    expect(r.state).not.toHaveProperty('selectedStateServer');
    expect(r.state).not.toHaveProperty('__proto__x');
    expect(r.state.crossSectionScale).toBe(2);
    expect(r.notes.map((n) => n.reason)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^selectedStateServer ignored/), expect.stringMatching(/^__proto__x ignored/)]),
    );
  });
  it('unknown layer keys are dropped with a note; the layer loads', () => {
    const r = sanitizeState(state(image(slabUrl, { evil: { a: 1 }, voxelEditing: true, brushRadius: 1e6 })), ctx);
    expect(names(r)).toEqual(['slab']);
    for (const k of ['evil', 'voxelEditing', 'brushRadius']) expect(r.state.layers![0]).not.toHaveProperty(k);
    expect(r.notes).toContainEqual({ layer: 'slab', reason: 'evil, voxelEditing, brushRadius ignored (not image layer settings)' });
  });
  it('the legacy mesh, skeletons and transform keys (more data sources the source rules would not see) are dropped', () => {
    const l = seg('s', P.hregions, {
      mesh: 'precomputed://http://localhost:8080/mesh',
      skeletons: 'precomputed://https://foreign.example/sk',
      transform: [[1, 0, 0, 0]],
    });
    const r = sanitizeState(state(l), ctx);
    expect(r.refused).toEqual([]);
    expect(r.ask).toEqual([]);
    expect(Object.keys(r.state.layers![0]!).sort()).toEqual(['name', 'source', 'type']);
  });
  it('render settings are kept within RENDER_LIMITS; values that are not numbers are dropped', () => {
    const r = sanitizeState(
      state(
        image(slabUrl, { volumeRendering: 'on', volumeRenderingDepthSamples: 1e9, crossSectionRenderScale: 1e-6 }),
        seg('s', P.hregions, { meshRenderScale: 'x', crossSectionRenderScale: 2 }),
        ann(1, { crossSectionAnnotationSpacing: 1e-9, projectionAnnotationSpacing: 3 }),
      ),
      ctx,
    );
    const [im, sg, an] = r.state.layers!;
    expect(im).toMatchObject({ volumeRendering: 'on', volumeRenderingDepthSamples: RENDER_LIMITS.volumeRenderingDepthSamples[1] });
    expect(im!.crossSectionRenderScale).toBe(RENDER_LIMITS.crossSectionRenderScale[0]);
    expect(sg).not.toHaveProperty('meshRenderScale');
    expect(sg!.crossSectionRenderScale).toBe(2);
    expect(an).toMatchObject({ crossSectionAnnotationSpacing: 0.25, projectionAnnotationSpacing: 3 });
    expect(r.notes.map((n) => n.reason)).toEqual(
      expect.arrayContaining(['volumeRenderingDepthSamples 1000000000 kept within 1 to 2048', 'meshRenderScale ignored (not a number)']),
    );
  });
  it('segment-color and legacy skeleton shaders on segmentation layers count as custom shaders', () => {
    const custom = 'vec3 segmentColor(vec3 c, bool h) { return vec3(1.0); }';
    const r = sanitizeState(state(seg('s', P.hregions, { segmentColorShader: custom, skeletonShader: 'void main() {}' })), ctx);
    expect(r.ask.map((a) => a.detail)).toEqual([
      expect.stringMatching(/custom skeleton shader/),
      expect.stringMatching(/custom segment color shader/),
    ]);
    expect(r.state.layers![0]).not.toHaveProperty('segmentColorShader');
    expect(r.state.layers![0]).not.toHaveProperty('skeletonShader');
    const ok = sanitizeState(state(seg('s', P.hregions, { segmentColorShader: custom })), { ...ctx, consent: { shaders: true } });
    expect(ok.state.layers![0]!.segmentColorShader).toBe(custom);
  });
});

describe('parseNgHash: what a changed URL hash asks Neuroglancer to restore', () => {
  const st = { layers: [{ type: 'image', name: 'x', source: 'precomputed://https://foreign.example/v' }] };
  it('a state, a merged state, the empty state', () => {
    expect(parseNgHash('#!' + encodeURIComponent(JSON.stringify(st)))).toEqual({ kind: 'state', state: st, merge: false });
    expect(parseNgHash('#!' + JSON.stringify(st))).toEqual({ kind: 'state', state: st, merge: false });
    expect(parseNgHash('#!+' + encodeURIComponent('{"position":[1,2,3]}'))).toEqual({
      kind: 'state',
      state: { position: [1, 2, 3] },
      merge: true,
    });
    for (const h of ['', '#', '#!']) expect(parseNgHash(h)).toEqual({ kind: 'state', state: {}, merge: false });
  });
  it("Neuroglancer's URL-safe form: single quotes, _ or & as the comma, percent-encoded or not (issue #120)", () => {
    const text = "{'layers':[{'type':'image'_'name':'x'&'source':'precomputed://https://foreign.example/v'}]}";
    for (const t of [text, encodeURIComponent(text), encodeURI(text)])
      expect(parseNgHash('#!' + t)).toEqual({ kind: 'state', state: st, merge: false });
    expect(parseNgHash("#!+{'position':[1_2_3]}")).toEqual({ kind: 'state', state: { position: [1, 2, 3] }, merge: true });
  });
  it('a state in the URL-safe form gets the same checks as JSON', () => {
    const p = parseNgHash(
      "#!{'layers':[{'type':'image'_'name':'x'_'source':'python://volume'}_{'type':'image'_'name':'y'_'source':'zarr://https://foreign.example/v'}]}",
    );
    const r = sanitizeState((p as { state: unknown }).state, ctx);
    expect([names(r), r.refused.map((f) => f.layer), r.ask.map((a) => a.layer)]).toEqual([[], ['x'], ['y']]);
  });
  it('a state stored at a URL is named, not fetched', () => {
    expect(parseNgHash('#!https://foreign.example/state.json')).toEqual({ kind: 'url', url: 'https://foreign.example/state.json' });
    expect(parseNgHash('#!gs://bucket/state.json')).toMatchObject({ kind: 'url' });
    expect(parseNgHash('#!HTTPS://foreign.example/s.json')).toMatchObject({ kind: 'url' });
  });
  it('anything else is refused', () => {
    expect(parseNgHash('#s=x')).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/not a Neuroglancer state/) });
    for (const bad of ['{"a":1', "{'a':1", "{'a':'b}", '{a:1}', "{'a':True}", "{'a':(1,2)}", '["a\\\'"]', "{'a':'b'}x", '_', 'state'])
      expect(parseNgHash('#!' + bad), bad).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/neither JSON nor/) });
    expect(parseNgHash('#!%E0%A4%A')).toMatchObject({ kind: 'refused' });
    expect(parseNgHash('#![1,2]')).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/an object/) });
  });
});

describe('sanitizeState: caps and layer rules', () => {
  it('an oversized annotation list is refused; the total over all layers is capped', () => {
    const r = sanitizeState(state(image(), ann(STATE_LIMITS.annotationsPerLayer + 1)), ctx);
    expect(names(r)).toEqual(['slab']);
    expect(r.refused[0]!.reason).toMatch(/50001 annotations \(limit 50000 per layer\)/);
    const t = sanitizeState(state(ann(3, { name: 'a' }), ann(3, { name: 'b' })), { ...ctx, limits: { annotations: 5 } });
    expect(names(t)).toEqual(['a']);
    expect(t.refused[0]).toEqual({ layer: 'b', reason: 'over the limit of 5 annotations in a view' });
  });
  it('malformed annotations are left out, the rest of the layer loads', () => {
    const l = ann(2);
    (l.annotations as unknown[]).push(
      { type: 'script', id: 'x' },
      { type: 'point', point: ['a'] },
      { type: 'polyline', points: Array.from({ length: 10002 }, () => [0, 0, 0]) },
      'text',
    );
    const r = sanitizeState(state(l), ctx);
    expect((r.state.layers![0]!.annotations as unknown[]).length).toBe(2);
    expect(r.notes).toContainEqual({ layer: 'points', reason: '4 malformed annotations left out' });
  });
  it('layer types other than image, segmentation and annotation are refused', () => {
    for (const type of ['mesh', 'skeleton', 'single_mesh', 'new', undefined]) {
      const r = sanitizeState(state({ type, name: 'm', source: zarr(A) }), ctx);
      expect(names(r)).toEqual([]);
      expect(r.refused[0]!.reason).toMatch(/layer type .* is not allowed/);
    }
  });
  it('layer names, counts, segment lists and the state size', () => {
    expect(sanitizeState(state({ ...image(), name: '' }), ctx).refused[0]!.reason).toMatch(/layer name/);
    expect(sanitizeState(state({ ...image(), name: 'a\u0000b' }), ctx).refused[0]!.reason).toMatch(/layer name/);
    expect(sanitizeState(state('layer'), ctx).refused[0]!.reason).toMatch(/not an object/);
    const many = sanitizeState(state(...Array.from({ length: 5 }, (_, i) => ({ ...image(), name: 'l' + i }))), {
      ...ctx,
      limits: { layers: 3 },
    });
    expect(names(many)).toEqual(['l0', 'l1', 'l2']);
    expect(many.refused[0]!.reason).toMatch(/2 layers over the limit of 3/);
    const segs = sanitizeState(state(seg('s', P.hregions, { segments: Array.from({ length: 11 }, (_, i) => String(i)) })), {
      ...ctx,
      limits: { segments: 10 },
    });
    expect(names(segs)).toEqual([]);
    const huge = sanitizeState(state(image()), { ...ctx, limits: { stateChars: 100 } });
    expect(huge.refused[0]!.reason).toMatch(/characters \(limit 100\)/);
    expect(names(huge)).toEqual([]);
    expect(sanitizeState('x', ctx).refused[0]!.reason).toMatch(/not a Neuroglancer state/);
    expect(sanitizeState({ layers: 'x' }, ctx).refused[0]!.reason).toMatch(/layers is not a list/);
    expect(sanitizeState(state(image({ url: slabUrl, transform: 'x' })), ctx).refused[0]!.reason).toMatch(/malformed source transform/);
    expect(sanitizeState(state({ ...image(), source: Array.from({ length: 17 }, () => zarr(A)) }), ctx).refused[0]!.reason).toMatch(
      /17 sources/,
    );
  });
  it('annotations on a non-annotation layer are dropped', () => {
    const r = sanitizeState(state(image(slabUrl, { annotations: [{ type: 'point', point: [0] }] })), ctx);
    expect(r.state.layers![0]).not.toHaveProperty('annotations');
  });
});

describe('checkRunParams, classifySource and helpers', () => {
  it('every kind the page makes passes, with and without the volume', () => {
    for (const p of Object.values(P)) {
      expect(checkRunParams(p, ctx)).toEqual([]);
      expect(checkRunParams(p, ctx, pyramid)).toEqual([]);
    }
  });
  it('run parameters as every earlier version of the page wrote them still pass (older links are not refused, no 422)', () => {
    // Since links first carried runs (commit fc0ee7b, "Shareable views"), each kind has written the keys checkRunParams requires:
    // cells / vessels with zA2 / zB2 (rec optional since 504d109), regions with zl and rec, reference models (2a3532b), Python
    // (afefa63) with view.zl, hregions (504d109), traced labels (c9dcdfb); boxes and planes were always whole numbers. Model ids are
    // checked against this site's real lists, which still hold every id those versions could write.
    const demo = (f: string) => JSON.parse(fs.readFileSync(new URL(`../../../demo/models/${f}`, import.meta.url), 'utf8')) as unknown;
    const entries = (demo('registry.json') as { models: RunModelEntry[] }).models;
    const reg = entries.map((m) => m.id);
    const site: SanitizeContext = {
      ...ctx,
      models: new Set([...Object.keys(demo('index.json') as object), ...reg]),
      refKinds: new Set(reg.filter((id) => id.startsWith('nd_'))),
      registry: registryMap(entries), // their families' backends and tasks are checked too (#133)
    };
    const rec = { lo: 4.1234, hi: 9.0001, gamma: 1.2 };
    const old = [
      { kind: 'regions', level: 5, zl: 3, box: [0, 100, 0, 120], rec, src: stripSrc }, // fc0ee7b
      {
        kind: 'cells',
        family: 'cells',
        model: 'cells_x2',
        level: 1,
        box: [10, 200, 20, 300],
        zA: 4,
        zB: 13,
        zA2: 0,
        zB2: 17,
        rec,
        src: slabSrc,
      },
      {
        kind: 'vessels',
        family: 'vessels_26dir',
        model: 'vessels_26dir_x4',
        level: 2,
        box: [0, 64, 0, 64],
        zA: 0,
        zB: 1,
        zA2: 0,
        zB2: 1,
        rec,
        src: stripSrc,
      },
      {
        kind: 'vessels',
        family: 'fable_vessels',
        model: 'fable_vessels',
        level: 0,
        box: [0, 64, 0, 64],
        zA: 2,
        zB: 11,
        zA2: 0,
        zB2: 15,
        rec,
        src: slabSrc,
      },
      {
        kind: 'nd_cellpose',
        model: 'nd_cellpose',
        level: 0,
        box: [0, 192, 0, 192],
        zA: 3,
        zB: 4,
        zA2: 3,
        zB2: 4,
        diamUm: 10,
        norm: null,
        rec: null,
        src: stripSrc,
      }, // 2a3532b
      {
        kind: 'nd_vesselboost',
        model: 'nd_vesselboost',
        level: 1,
        box: [0, 96, 0, 96],
        zA: 0,
        zB: 9,
        zA2: 0,
        zB2: 13,
        diamUm: 8,
        norm: { lo: 1, hi: 8 },
        rec,
        src: slabSrc,
      },
      {
        kind: 'py',
        name: 'blobs',
        code: 'print(1)\n',
        view: { level: 2, box: [0, 50, 0, 60], zA: 0, zB: 3, zl: 1, src: slabSrc, umPerPx: 5.1 },
      }, // afefa63
      { kind: 'hregions', level: 4, zl: 10, box: [5, 90, 7, 400], src: slabSrc }, // 504d109
      {
        kind: 'cells',
        family: 'hier_cells',
        model: 'hier_cells',
        level: 1,
        box: [10, 200, 20, 300],
        zA: 4,
        zB: 13,
        zA2: 2,
        zB2: 15,
        src: slabSrc,
      },
      { kind: 'trace', task: 'regions', doc: 'k3j9x0ab', level: 3, src: slabSrc }, // c9dcdfb
      { kind: 'trace', task: 'layers', doc: '7f2', level: 2, src: stripSrc, loaded: 1 },
    ];
    for (const p of old) {
      expect(checkRunParams(p, site), JSON.stringify(p)).toEqual([]);
      expect(checkRunParams(p, site, pyramid), JSON.stringify(p)).toEqual([]);
    }
  });
  it('runSource reads view.src for Python runs', () => {
    expect(runSource(P.py)).toBe(slabSrc);
    expect(runSource(P.trace)).toBe(slabSrc);
    expect(runSource(null)).toBeUndefined();
  });
  it('checkSlabId', () => {
    expect(checkSlabId(`${A}+${B}~s`, ctx.zarrIds)).toEqual({ ids: [A, B], seams: true, even: false });
    expect(checkSlabId(`${A}+${B}~j`, ctx.zarrIds)).toEqual({ ids: [A, B], seams: false, even: true, joined: true }); // even illumination (#236)
    expect(checkSlabId(A)).toEqual({ ids: [A], seams: false, even: false });
    expect(checkSlabId(`${A}~x`)).toBeNull();
    expect(checkSlabId(`${A}~s~j`)).toBeNull();
    expect(checkSlabId(`${A}+${B}~p`, ctx.zarrIds)).toEqual({ ids: [A, B], seams: false, even: false, joined: true });
    for (const bad of [`${A}~p~j`, `${A}~q`]) expect(checkSlabId(bad)).toBeNull();
    expect(checkSlabId(`${A}+${OTHER}`, ctx.zarrIds)).toBeNull();
    expect(checkSlabId('../x')).toBeNull();
    expect(checkSlabId(`${A}+`)).toBeNull();
    expect(checkSlabId(Array.from({ length: 65 }, () => A).join('+'))).toBeNull();
  });
  it('isLocalNetworkHost', () => {
    for (const h of [
      'localhost',
      'a.localhost',
      '127.0.0.2',
      '::1',
      '[::1]',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
      '100.64.0.1',
      '0.0.0.0',
      'nas',
    ])
      expect(isLocalNetworkHost(h), h).toBe(true);
    for (const h of ['sensein.github.io', 'dandiarchive.s3.amazonaws.com', '8.8.8.8', '172.32.0.1', '2001:db8::1'])
      expect(isLocalNetworkHost(h), h).toBe(false);
  });
  it('isLocalNetworkHost: trailing dots and IPv6 forms that carry a local IPv4 address (review of #88)', () => {
    for (const h of [
      'localhost.',
      'foo.localhost.',
      'nas.',
      '127.0.0.1.',
      '[::127.0.0.1]', // IPv4-compatible, as written
      '[::7f00:1]', // ... and as URL() writes it
      '::10.1.2.3',
      '[::ffff:7f00:1]',
      '[64:ff9b::7f00:1]', // NAT64, well-known prefix
      '64:ff9b::192.168.0.1',
      '64:ff9b:1::5', // NAT64, local-use prefix
      '2002:7f00:1::1', // 6to4 of 127.0.0.1
      '2002:c0a8:101::', // 6to4 of 192.168.1.1
      'fec0::1',
      'ff02::1',
      '198.18.0.1',
      '192.0.0.8',
      '224.0.0.1',
      '255.255.255.255',
      '1:2:3', // not an address
    ])
      expect(isLocalNetworkHost(h), h).toBe(true);
    for (const h of ['example.com.', '64:ff9b::808:808', '2002:808:808::1', '2600:1f18::1', '198.20.0.1'])
      expect(isLocalNetworkHost(h), h).toBe(false);
  });
  it('isLocalNetworkHost: a very long address is read in a moment', () => {
    const dots = '.'.repeat(200_000);
    const t0 = performance.now();
    expect(isLocalNetworkHost(`a${dots}b.example`)).toBe(false);
    expect(isLocalNetworkHost(`data.example${dots}`)).toBe(false);
    expect(isLocalNetworkHost(`localhost${dots}`)).toBe(true);
    expect(isLocalNetworkHost(dots)).toBe(true);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
  it('the loopback forms of the review are refused as sources (URL() writes them as checked here)', () => {
    for (const u of [
      'precomputed://http://localhost./v',
      'precomputed://https://foo.localhost./v',
      'zarr://http://[::127.0.0.1]/v',
      'n5://https://[64:ff9b::7f00:1]:8443/v',
      'precomputed://http://[::ffff:127.0.0.1]/v',
      'precomputed://http://[2002:7f00:1::1]/v',
    ])
      expect(classifySource(u, ctx), u).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/local-network address/) });
  });
  it('classifySource names what it found', () => {
    expect(classifySource('local://annotations', ctx)).toEqual({ kind: 'local', url: 'local://annotations' });
    expect(classifySource(zarr(A), ctx)).toEqual({ kind: 'zarr', id: A, url: zarr(A) });
    expect(classifySource(`https://dandiarchive.s3.amazonaws.com/zarr/${A}/`, ctx)).toMatchObject({ kind: 'zarr' });
    expect(classifySource(slabUrl, ctx)).toEqual({ kind: 'slab', ids: [A, B], seams: false, even: false, url: slabUrl });
    expect(classifySource(segUrl(P.trace, SITE, '.ab12'), ctx)).toMatchObject({ kind: 'seg', stamp: 'ab12', params: P.trace });
    // the regions list's hide revision after the trace's own (#149): a link made after hiding and showing a shape still loads
    expect(classifySource(segUrl(P.trace, SITE, '.ab121.2'), ctx)).toMatchObject({ kind: 'seg', stamp: 'ab121.2', params: P.trace });
    expect(classifySource('n5://https://data.example/v', ctx)).toEqual({
      kind: 'host',
      host: 'data.example',
      url: 'n5://https://data.example/v',
    });
    expect(classifySource(`zarr://https://foreign.example/virtual/slab/${A}`, ctx)).toMatchObject({
      kind: 'host',
      host: 'foreign.example',
    });
  });
});
