// The run schema shared by the writers of run parameters and checkRunParams (issue #133, review of #88): the run of an exported network
// (#58: `kind: 'onnx'`, model, precision, tile) passes, through a copied link as through the validator; malformed variants are refused;
// the weights wait for consent.
// packages/runtime/test/fixtures/run-params/onnx.json is a run exactly as the writer produces it (the runtime's run-params.test.ts
// pins the writer to it), retired.json one of a model that this page no longer has; see the README there.
// fixtures/registry-onnx.json holds two registry entries of exported networks.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  RUN_SCHEMA_VERSION,
  RunBudget,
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
const run = (name: string) => read(`../../runtime/test/fixtures/run-params/${name}.json`) as Run;
const O = run('onnx');
const RETIRED = run('retired');
const ONNX_ENTRIES = (read('fixtures/registry-onnx.json') as { models: RunModelEntry[] }).models;
const SITE_REG = (read('../../../packages/app/site/models/registry.json') as { models: RunModelEntry[] }).models;
/** the site's registry, with the two entries of the fixture in place of its own */
const REGISTRY = registryMap([...SITE_REG, ...ONNX_ENTRIES]);
const ZARR = O.src.ids[0]!;
const SITE = 'https://sensein.github.io/allineate/';
/** the context the page builds (state-guard.js, ng-hook.js): zarr ids, registry */
const ctx: SanitizeContext = {
  origin: 'link',
  site: SITE,
  zarrIds: new Set([ZARR]),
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

describe('run parameters as their writers produce them', () => {
  it('the run of a network has its model, its precision, and its tile', () => {
    expect(O).toMatchObject({ kind: 'onnx', model: expect.any(String), precision: 'fp16', tile: expect.any(Object) });
  });
  it('passes the validator, with and without the volume', () => {
    expect(checkRunParams(O, ctx)).toEqual([]);
    expect(checkRunParams(O, ctx, pyramid)).toEqual([]);
  });
  it('is refused, with the reason, when the page has no registry entry for its model', () => {
    const bare: RunContext = { origin: 'link', zarrIds: ctx.zarrIds };
    expect(checkRunParams(O, bare)).toEqual([
      'model: "unet3d_tissue" is not an exported network (backend onnx) in this site\'s model registry',
    ]);
  });
  it('the run of a model that this page no longer has is refused with one reason, as is one with a tile', () => {
    for (const p of [RETIRED, { ...RETIRED, tile: { core: 337, halo: 32, align: 'lattice' } }])
      expect(checkRunParams(p, ctx)).toEqual(['this page does not have the model that made it ("vessels")']);
  });
  it('survives a copied link: same parameters, same volume id, same tile geometry', () => {
    // the app link: index.html#s=<encoded {v, ui, ng}> (shell.js shareUrl), parsed back the way the page reads it
    const link =
      `${SITE}index.html#s=` +
      encodeURIComponent(
        JSON.stringify({ v: 1, ui: {}, ng: state(image, { type: 'segmentation', name: 'run', source: segUrl(O) } as LayerSpec) }),
      );
    const ng = (JSON.parse(decodeURIComponent(new URL(link).hash.slice(3))) as { ng: unknown }).ng;
    const r = sanitizeState(ng, { ...ctx, levelsOf: () => pyramid });
    expect([r.refused, r.ask]).toEqual([[], []]);
    expect(r.runs).toEqual([{ layer: 'run', id: encodeParams(O), kind: 'onnx' }]);
    expect(JSON.stringify(paramsOf(r.state.layers![1]!))).toBe(JSON.stringify(O)); // key order too: the volume id (the cache key) is unchanged
  });
  it('passes with a page token in its URLs (virtual/<token>/..., #93), which is kept', () => {
    const tok = 'abcdef0123456789abcdef0123456789';
    const slab = `precomputed://${SITE}virtual/${tok}/slab/${ZARR}`;
    const seg = `precomputed://${SITE}virtual/${tok}/seg/${encodeParams(O)}`;
    const r = sanitizeState(
      state({ type: 'image', name: 'slab', source: slab } as LayerSpec, { type: 'segmentation', name: 'run', source: seg } as LayerSpec),
      { ...ctx, levelsOf: () => pyramid },
    );
    expect([r.refused, r.ask]).toEqual([[], []]);
    expect(r.state.layers!.map((l) => l.source)).toEqual([slab, seg]);
    expect(r.runs).toEqual([{ layer: 'run', id: encodeParams(O), kind: 'onnx' }]);
  });
});

describe('malformed variants are refused', () => {
  const refused = (p: unknown, levels: LevelGeometry[] | null = null) => checkRunParams(p, ctx, levels).join(' | ');
  it.each([
    ['tile as a list', { ...O, tile: [96, 16, 'box'] }, /tile: \{core, halo, align\} required/],
    ['tile with a nested object', { ...O, tile: { core: { n: 96 }, halo: 16, align: 'box' } }, /tile\.core/],
    ['tile core not whole', { ...O, tile: { core: 95.5, halo: 16, align: 'box' } }, /tile\.core/],
    ['another alignment', { ...O, tile: { core: 96, halo: 16, align: 'diagonal' } }, /tile\.align: one of box, lattice/],
    ['an unknown nested key', { ...O, extra: { a: 1 } }, /extra: unexpected object/],
    ['ONNX: an unknown model', { ...O, model: 'no_such_net' }, /not an exported network \(backend onnx\)/],
    ['ONNX: a model that is gone', { ...O, model: 'hier_vessels' }, /not an exported network/],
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
      { ...O, v: RUN_SCHEMA_VERSION + 1 },
      /made by a newer version of allineate \(run schema v3; this page reads up to v2\)/,
    ],
    ['run schema v1 with a tile', { ...O, v: 1 }, /tile: not in run schema v1/],
    ['run schema v1 with an ONNX run', { ...O, v: 1 }, /kind onnx: not in run schema v1/],
    ['a version that is not a number', { ...O, v: '2' }, /v: a run schema version/],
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
  it('a stored version that this page reads passes', () => {
    expect(checkRunParams({ ...O, v: 2 }, ctx)).toEqual([]);
    expect(checkRunParams({ kind: 'trace', task: 'regions', doc: 'a1', level: 0, src: O.src, v: 1 }, ctx)).toEqual([]);
  });
});

describe('ONNX weight downloads go through the consent budget', () => {
  it('runWeights names the weights of a run: the model at its precision, with the size from the registry', () => {
    const w = runWeights(O, ctx)!;
    const precision = (O.precision as string | undefined) ?? 'fp32';
    const file = REGISTRY.get(O.model as string)!.files!.find((f) => (f.precision ?? 'fp32') === precision)!;
    expect(w).toEqual({
      key: `onnx:${O.model as string}:${precision}`,
      model: O.model,
      precision,
      bytes: file.bytes,
      fallbackBytes: 22331065, // fp16 on a device without fp16 support: the runtime takes the fp32 file (effectivePrecision, #58)
    });
    // no precision stored: the runtime regenerates with fp32 (params.precision ?? 'fp32', #58), whatever the page's ?precision=
    expect(runWeights({ ...O, precision: undefined }, ctx)).toEqual({
      key: `onnx:${O.model as string}:fp32`,
      model: O.model,
      precision: 'fp32',
      bytes: 22331065,
    });
    expect(runWeights(RETIRED, ctx)).toBeNull();
  });
  it("names where the file comes from, as the runtime fetches it: models/weights/ on the site, or the page's ?weights= base", () => {
    const site = { siteBase: 'https://example.org/allineate/ng/', weightsBase: 'https://example.org/allineate/ng/models/weights/' };
    expect(runWeights(O, { ...ctx, ...site })!.from).toBe('https://example.org/allineate/ng/models/weights/unet3d.fp16.onnx');
    expect(runWeights(O, { ...ctx, ...site, weightsBase: 'https://weights.example/w/' })!.from).toBe(
      'https://weights.example/w/unet3d.fp16.onnx',
    );
    expect(weightsUrl({ path: 'models/x.onnx' }, site)).toBe('https://example.org/allineate/ng/models/x.onnx');
    expect(weightsUrl({ url: 'https://hf.example/x.onnx', name: 'x.onnx' }, site)).toBe('https://hf.example/x.onnx');
    expect(weightsUrl({ name: 'x.onnx' }, {})).toBeUndefined();
    expect(weightsUrl({ url: 'not a url' }, site)).toBeUndefined();
  });
  it('a link that would download them waits for the person, within the automatic budget too, with the model and the size named', () => {
    const b = new RunBudget();
    const w = runWeights(O, ctx)!;
    const req = { kind: 'onnx', download: 'weights' as const, weights: w };
    expect(b.take('onnx-layer', req)).toBe('weights');
    expect(b.used).toBe(0);
    expect(runWaitText('weights', req)).toBe(
      `it downloads the fp16 weights of the exported network unet3d_tissue (11.3 MB, from this site's weights location; 22.3 MB of fp32 ` +
        'weights instead on a device without fp16 support) before it runs',
    );
    const at = runWeights(O, {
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
