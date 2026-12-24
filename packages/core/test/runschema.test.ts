// The run schema shared by the writers of run parameters and checkRunParams (issue #133, review of #88): legacy runs, tiled runs
// of the job runtime (#51: `tile: {core, halo, align}`) and exported-network runs (#58: `kind: 'onnx'`, model, precision, tile)
// pass, through a copied link as through the validator; malformed variants are refused; ONNX weights wait for consent.
// packages/runtime/test/fixtures/run-params/*.json are run parameters exactly as the writers produce them (the runtime's
// run-params.test.ts pins the writers to them; see the README there);
// fixtures/registry-onnx.json holds #58's two registry entries for exported networks.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  RUN_SCHEMA_VERSION,
  RunBudget,
  TILE_RULES,
  checkRunParams,
  decodeParams,
  encodeParams,
  registryMap,
  runWaitText,
  runWeights,
  sanitizeState,
  splitSegId,
  volumeIdOf,
  weightsUrl,
  type LayerSpec,
  type LevelGeometry,
  type RunContext,
  type RunModelEntry,
  type SanitizeContext,
} from '../src/index.js';

const read = (rel: string) => JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), 'utf8')) as unknown;
type Run = Record<string, unknown> & { kind: string; src: { ids: string[] } };
/** the writers' fixtures, shared with the runtime's own test (one copy) */
const RUN_PARAMS = '../../runtime/test/fixtures/run-params/';
const RUNS = Object.fromEntries(
  fs
    .readdirSync(new URL(RUN_PARAMS, import.meta.url))
    .filter((f) => f.endsWith('.json'))
    .map((f) => [f.replace(/\.json$/, ''), read(`${RUN_PARAMS}${f}`) as Run]),
) as Record<string, Run>;
const ONNX_ENTRIES = (read('fixtures/registry-onnx.json') as { models: RunModelEntry[] }).models;
const SITE_REG = (read('../../../demo/models/registry.json') as { models: RunModelEntry[] }).models;
const INDEX = read('../../../demo/models/index.json') as Record<string, unknown>;
/** the site's registry with #58's exported networks added, as the combined tree's registry.json will have it */
const REGISTRY = registryMap([...SITE_REG, ...ONNX_ENTRIES]);
const ZARR = RUNS.legacy!.src.ids[0]!;
const SITE = 'https://sensein.github.io/allineate/';
/** the context the page builds (state-guard.js, ng-hook.js): zarr ids, model ids, reference models, registry */
const ctx: SanitizeContext = {
  origin: 'link',
  site: SITE,
  zarrIds: new Set([ZARR]),
  models: new Set([...Object.keys(INDEX), ...REGISTRY.keys()]),
  refKinds: new Set([...REGISTRY.keys()].filter((id) => id.startsWith('nd_'))),
  registry: REGISTRY,
};
/** a pyramid that holds the fixtures' boxes: level l has shape (z, y, x) = (256, 4096, 32768) / 2^l, voxels (2.5, 0.36, 0.36) um * 2^l */
const pyramid: LevelGeometry[] = Array.from({ length: 8 }, (_, l) => ({
  sp: [2.5 * 2 ** l, 0.36 * 2 ** l, 0.36 * 2 ** l],
  shape: [256 >> l, 4096 >> l, 32768 >> l],
}));
const segUrl = (p: unknown) => `precomputed://${SITE}virtual/seg/${encodeParams(p)}`;
const image: LayerSpec = {
  type: 'image',
  name: 'image',
  source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${ZARR}/`,
} as LayerSpec;
const state = (...layers: LayerSpec[]) => ({
  dimensions: { x: [3.6e-7, 'm'], y: [3.6e-7, 'm'], z: [2.5e-6, 'm'] },
  position: [1, 2, 3],
  layers,
});
/** the run parameters of a layer of a sanitized state, as the page reads them back from its source URL */
const paramsOf = (l: LayerSpec): unknown => {
  const u = typeof l.source === 'string' ? l.source : (l.source as { url: string }).url;
  return decodeParams(splitSegId(volumeIdOf(u)!.id).id);
};

describe('the runnable fixture of the review (#88, issue #133)', () => {
  // verbatim from the review, which ran the compiled checkRunParams on c4d8356: the tiled run gave ['tile: unexpected object'] and
  // the ONNX run ['kind "onnx" is neither a built-in kind nor a reference model']
  const id = '12345678-1234-1234-1234-123456789abc';
  const rctx: RunContext = {
    origin: 'link',
    zarrIds: new Set([id]),
    refKinds: new Set(),
    models: new Set(['hier_vessels', 'unet3d_tissue']),
  };
  const box = { level: 0, box: [0, 128, 0, 128], zA: 0, zB: 1, zA2: 0, zB2: 1, src: { ids: [id], virtual: false, seams: false } };
  const v = { ...box, kind: 'vessels', model: 'hier_vessels', family: 'hier_vessels' };
  it('a legacy vessels run passes (the control)', () => {
    expect(checkRunParams(v, rctx)).toEqual([]);
  });
  it("the same run with #51's tile passes", () => {
    expect(checkRunParams({ ...v, tile: { core: 128, halo: 32, align: 'box' } }, rctx)).toEqual([]);
  });
  it("#58's ONNX run passes, checked against its registry entry (which the page passes in with the model ids)", () => {
    expect(checkRunParams({ ...box, kind: 'onnx', model: 'unet3d_tissue' }, { ...rctx, registry: REGISTRY })).toEqual([]);
  });
  it('an ONNX run is refused, with the reason, when the page has no registry entry for its model', () => {
    expect(checkRunParams({ ...box, kind: 'onnx', model: 'unet3d_tissue' }, rctx)).toEqual([
      'model: "unet3d_tissue" is not an exported network (backend onnx) in this site\'s model registry',
    ]);
  });
});

describe('run parameters as the #51 and #58 writers produce them', () => {
  it('the fixtures are the three cases: legacy (no tile), tiled, ONNX (model, precision, tile)', () => {
    expect(Object.keys(RUNS).sort()).toEqual(['legacy', 'onnx', 'tiled']);
    expect(RUNS.legacy!.tile).toBeUndefined();
    expect(RUNS.tiled!.tile).toEqual({ core: expect.any(Number), halo: 32, align: expect.stringMatching(/^(box|lattice)$/) });
    expect(RUNS.onnx).toMatchObject({ kind: 'onnx', model: expect.any(String), tile: expect.any(Object) });
  });
  it.each(Object.keys(RUNS))('%s passes the validator, with and without the volume', (name) => {
    expect(checkRunParams(RUNS[name], ctx)).toEqual([]);
    expect(checkRunParams(RUNS[name], ctx, pyramid)).toEqual([]);
  });
  it.each(Object.keys(RUNS))('%s survives a copied link: same parameters, same volume id, same tile geometry', (name) => {
    const P = RUNS[name]!;
    // the app link: index.html#s=<encoded {v, ui, ng}> (shell.js shareUrl), parsed back the way the page reads it
    const link =
      `${SITE}index.html#s=` +
      encodeURIComponent(
        JSON.stringify({ v: 1, ui: {}, ng: state(image, { type: 'segmentation', name: name, source: segUrl(P) } as LayerSpec) }),
      );
    const ng = (JSON.parse(decodeURIComponent(new URL(link).hash.slice(3))) as { ng: unknown }).ng;
    const r = sanitizeState(ng, { ...ctx, levelsOf: () => pyramid });
    expect([r.refused, r.ask]).toEqual([[], []]);
    expect(r.runs).toEqual([{ layer: name, id: encodeParams(P), kind: P.kind }]);
    const back = paramsOf(r.state.layers![1]!);
    expect(back).toEqual(P);
    expect(JSON.stringify(back)).toBe(JSON.stringify(P)); // key order too: the volume id (the cache key) is unchanged
    if (P.tile) expect((back as Run).tile).toEqual(P.tile);
  });
  it.each(Object.keys(RUNS))('%s passes with a page token in its URLs (virtual/<token>/..., #93), which is kept', (name) => {
    const tok = 'abcdef0123456789abcdef0123456789';
    const P = RUNS[name]!;
    const slab = `precomputed://${SITE}virtual/${tok}/slab/${ZARR}`;
    const seg = `precomputed://${SITE}virtual/${tok}/seg/${encodeParams(P)}`;
    const r = sanitizeState(
      state({ type: 'image', name: 'slab', source: slab } as LayerSpec, { type: 'segmentation', name, source: seg } as LayerSpec),
      {
        ...ctx,
        levelsOf: () => pyramid,
      },
    );
    expect([r.refused, r.ask]).toEqual([[], []]);
    expect(r.state.layers!.map((l) => l.source)).toEqual([slab, seg]);
    expect(r.runs).toEqual([{ layer: name, id: encodeParams(P), kind: P.kind }]);
  });
  it('a project file keeps them too (packages/annotate/test/project.test.ts writes, reads and checks them)', () => {
    expect(fs.existsSync(new URL('../../annotate/test/project.test.ts', import.meta.url))).toBe(true);
  });
});

describe('malformed variants are refused', () => {
  const T = RUNS.tiled!;
  const O = RUNS.onnx!;
  const refused = (p: unknown, levels: LevelGeometry[] | null = null) => checkRunParams(p, ctx, levels).join(' | ');
  it.each([
    ['tile with an extra key', { ...T, tile: { ...(T.tile as object), extra: 1 } }, /tile\.extra: unexpected/],
    ['tile with a nested object', { ...T, tile: { ...(T.tile as object), core: { n: 128 } } }, /tile\.core/],
    ['tile as a list', { ...T, tile: [337, 32, 'box'] }, /tile: \{core, halo, align\} required/],
    [
      'tile core below the planner',
      { ...T, tile: { core: 95, halo: 32, align: 'box' } },
      /tile\.core \(a WGSL program\): an integer from 96 to 448/,
    ],
    ['tile core above the planner', { ...T, tile: { core: 449, halo: 32, align: 'box' } }, /tile\.core/],
    ['tile core not whole', { ...T, tile: { core: 200.5, halo: 32, align: 'box' } }, /tile\.core/],
    ['another halo', { ...T, tile: { core: 200, halo: 16, align: 'box' } }, /tile\.halo \(a WGSL program\): 32 required/],
    ['another alignment', { ...T, tile: { core: 200, halo: 32, align: 'diagonal' } }, /tile\.align: one of box, lattice/],
    [
      'tile on a one-pass kind',
      { kind: 'hregions', level: 1, zl: 50, box: [0, 64, 0, 64], src: T.src, tile: T.tile },
      /tile: unexpected object/,
    ],
    ['an unknown nested key', { ...T, extra: { a: 1 } }, /extra: unexpected object/],
    ['a family that runs on ONNX', { ...T, family: 'unet3d_tissue' }, /family: unet3d_tissue runs on onnx, not on a WGSL program/],
    ['a family of another task', { ...T, kind: 'cells' }, /family: hier_vessels is a vessels model, not cells/],
    ['ONNX: an unknown model', { ...O, model: 'no_such_net' }, /not an exported network \(backend onnx\)/],
    ['ONNX: a model of another backend', { ...O, model: 'hier_vessels' }, /not an exported network/],
    ['ONNX: a precision without weights', { ...O, precision: 'fp8' }, /precision: one of fp32, fp16 required/],
    ['ONNX: a precision that is not text', { ...O, precision: 16 }, /precision/],
    [
      'ONNX: another halo',
      { ...O, tile: { core: 96, halo: 32, align: 'lattice' } },
      /tile\.halo \(the exported network unet3d_\w+\): 16 required/,
    ],
    [
      'ONNX: a core larger than the entry',
      { ...O, tile: { core: 128, halo: 16, align: 'lattice' } },
      /tile\.core \(the exported network unet3d_\w+\): an integer from 96 to 96/,
    ],
    // the planner writes exactly the entry's onnx.tile (tilingFor, #58); a smaller core would only ask for more tiles
    [
      'ONNX: a core smaller than the entry',
      { ...O, tile: { core: 64, halo: 16, align: 'lattice' } },
      /tile\.core .*: an integer from 96 to 96/,
    ],
    ['ONNX: a tile without a core', { ...O, tile: { halo: 16, align: 'lattice' } }, /tile\.core/],
    // fields of other kinds, which the runtime reads when present but no writer stores on an ONNX run, refused whatever their value
    ['ONNX: norm (overrides the input normalization)', { ...O, norm: null }, /norm: unexpected null \(not a field of an ONNX run\)/],
    ['ONNX: norm as center and scale', { ...O, norm: { center: 0, scale: 1 } }, /norm: unexpected object/],
    ['ONNX: a family', { ...O, family: 'unet3d_tissue' }, /family: unexpected string \(not a field of an ONNX run\)/],
    ['ONNX: an exposure window', { ...O, rec: { lo: 0, hi: 1, gamma: 1 } }, /rec: unexpected object/],
    ['ONNX: another scalar', { ...O, stain: 'YO' }, /stain: unexpected string/],
    ['ONNX: a raw file as the source', { ...O, src: { ...(O.src as object), raw: 'volume.f32' } }, /src\.raw: unexpected/],
    ['ONNX: an empty z range', { ...O, zA: 30, zB: 21 }, /zA\.\.zB: an empty z range/],
    ['ONNX: margins inside the slab', { ...O, zA2: 22 }, /zA2\.\.zB2: the margins must enclose zA\.\.zB/],
    ['ONNX: tile with an extra key', { ...O, tile: { core: 96, halo: 16, align: 'lattice', blend: 'max' } }, /tile\.blend: unexpected/],
    ['ONNX: a field of another kind as an object', { ...O, norm: { lo: 0, hi: 1 } }, /norm: unexpected object/],
    ['ONNX: no model', { ...O, model: undefined }, /model: required|not an exported network/],
    [
      'a newer run schema',
      { ...T, v: RUN_SCHEMA_VERSION + 1 },
      /made by a newer version of allineate \(run schema v3; this page reads up to v2\)/,
    ],
    ['run schema v1 with a tile', { ...T, v: 1 }, /tile: not in run schema v1/],
    ['run schema v1 with an ONNX run', { ...O, v: 1 }, /kind onnx: not in run schema v1/],
    ['a version that is not a number', { ...T, v: '2' }, /v: a run schema version/],
    [
      'a vessel reference model with the halo of the others',
      {
        ...T,
        kind: 'nd_vesselboost',
        model: 'nd_vesselboost',
        family: undefined,
        diamUm: 8,
        norm: null,
        rec: null,
        tile: { core: 128, halo: 16, align: 'box' },
      },
      /tile\.halo \(the reference model nd_vesselboost\): 0 required/,
    ],
  ])('%s', (_, p, why) => {
    expect(refused(JSON.parse(JSON.stringify(p)) as unknown)).toMatch(why);
  });
  it('ONNX: a level coarser than the network takes is refused once the volume is known', () => {
    // level 4 has 5.76 um voxels; unet3d_nuclei takes up to 5.25 um
    const nuclei = { ...O, model: 'unet3d_nuclei', level: 4, box: [0, 64, 0, 64], zA: 2, zB: 5, zA2: 0, zB2: 7 };
    expect(refused(nuclei)).toBe('');
    expect(refused(nuclei, pyramid)).toMatch(/level: 4 has 5\.76 um voxels, coarser than the 5\.25 um unet3d_nuclei takes/);
    expect(refused({ ...nuclei, level: 3 }, pyramid)).toBe('');
  });
  it('the tiles of every writer are inside the rules (planner sides 160-512 minus the halo; reference cores 128, 160, 192)', () => {
    const ok = (p: unknown) => checkRunParams(p, ctx);
    for (const core of [96, 128, 337, 448]) expect(ok({ ...T, tile: { core, halo: 32, align: 'box' } })).toEqual([]);
    const ref = { ...T, kind: 'nd_cellpose', model: 'nd_cellpose', family: undefined, diamUm: 10, norm: null, rec: null };
    for (const core of [128, 160, 192])
      expect(ok(JSON.parse(JSON.stringify({ ...ref, tile: { core, halo: 16, align: 'box' } })))).toEqual([]);
    expect(TILE_RULES.program).toEqual({ core: [96, 448], halo: 32 });
  });
  it('a stored version that this page reads passes', () => {
    expect(checkRunParams({ ...T, v: 2 }, ctx)).toEqual([]);
    expect(checkRunParams({ ...RUNS.legacy, v: 1 }, ctx)).toEqual([]);
  });
});

describe('ONNX weight downloads go through the consent budget', () => {
  it('runWeights names the weights of a run: the model at its precision, with the size from the registry', () => {
    const O = RUNS.onnx!;
    const w = runWeights(O, ctx)!;
    const precision = (O.precision as string | undefined) ?? 'fp32';
    const file = REGISTRY.get(O.model as string)!.files!.find((f) => (f.precision ?? 'fp32') === precision)!;
    expect(w).toEqual({
      key: `onnx:${O.model as string}:${precision}`,
      model: O.model,
      what: 'onnx',
      precision,
      bytes: file.bytes,
      fallbackBytes: 22331065, // fp16 on a device without fp16 support: the runtime takes the fp32 file (effectivePrecision, #58)
    });
    // no precision stored: the runtime regenerates with fp32 (params.precision ?? 'fp32', #58), whatever the page's ?precision=
    expect(runWeights({ ...O, precision: undefined }, ctx)).toEqual({
      key: `onnx:${O.model as string}:fp32`,
      model: O.model,
      what: 'onnx',
      precision: 'fp32',
      bytes: 22331065,
    });
    expect(runWeights({ kind: 'nd_cellpose', model: 'nd_cellpose' }, ctx)).toEqual({
      key: 'ref:nd_cellpose',
      model: 'nd_cellpose',
      what: 'reference',
    });
    expect(runWeights(RUNS.tiled, ctx)).toBeNull();
    expect(runWeights(RUNS.legacy, ctx)).toBeNull();
  });
  it("names where the file comes from, as the runtime fetches it: models/weights/ on the site, or the page's ?weights= base", () => {
    const site = { siteBase: 'https://example.org/allineate/ng/', weightsBase: 'https://example.org/allineate/ng/models/weights/' };
    expect(runWeights(RUNS.onnx, { ...ctx, ...site })!.from).toBe('https://example.org/allineate/ng/models/weights/unet3d.fp16.onnx');
    expect(runWeights(RUNS.onnx, { ...ctx, ...site, weightsBase: 'https://weights.example/w/' })!.from).toBe(
      'https://weights.example/w/unet3d.fp16.onnx',
    );
    expect(weightsUrl({ path: 'models/x.onnx' }, site)).toBe('https://example.org/allineate/ng/models/x.onnx');
    expect(weightsUrl({ url: 'https://hf.example/x.onnx', name: 'x.onnx' }, site)).toBe('https://hf.example/x.onnx');
    expect(weightsUrl({ name: 'x.onnx' }, {})).toBeUndefined();
    expect(weightsUrl({ url: 'not a url' }, site)).toBeUndefined();
  });
  it('a link that would download them waits for the person, within the automatic budget too, with the model and the size named', () => {
    const b = new RunBudget();
    const w = runWeights(RUNS.onnx, ctx)!;
    const req = { kind: 'onnx', download: 'weights' as const, weights: w };
    expect(b.take('onnx-layer', req)).toBe('weights');
    expect(b.used).toBe(0);
    expect(runWaitText('weights', req)).toBe(
      `it downloads the fp16 weights of the exported network unet3d_tissue (11.3 MB, from this site's weights location; 22.3 MB of fp32 ` +
        'weights instead on a device without fp16 support) before it runs',
    );
    const at = runWeights(RUNS.onnx, {
      ...ctx,
      siteBase: 'https://example.org/ng/',
      weightsBase: 'https://example.org/ng/models/weights/',
    })!;
    expect(runWaitText('weights', { ...req, weights: { ...at, fallbackBytes: undefined } })).toBe(
      'it downloads the fp16 weights of the exported network unet3d_tissue (11.3 MB, from ' +
        'https://example.org/ng/models/weights/unet3d.fp16.onnx) before it runs',
    );
    b.approve('onnx-layer');
    expect(b.take('onnx-layer', req)).toBeNull();
  });
});
