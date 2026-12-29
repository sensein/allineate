// Producer side of the shared run schema (issue #133; the reader is the shared-state validator of #88). These are the run
// parameters an exported network (unet3d_tissue, backend 'onnx', issue #15) writes, built the way the hook builds them: planJob
// on the view, then the tiling the backend chose for a new run (tileOf). They are pinned, values and key order (the order is part
// of the segmentation volume id), to test/fixtures/run-params/onnx.json, which the validator's tests read too: a change to the
// writer breaks this test.
// After a deliberate change, rewrite the file with WRITE_RUN_PARAM_FIXTURES=1 (then prettier) and say so in the pull request.
import fs from 'node:fs';
import { imageSource, SegmentationStore, type LayerSpec } from '@allineate/core';
import { describe, expect, it } from 'vitest';
import {
  boxAt,
  planJob,
  resolveJob,
  tileOf,
  tilingFor,
  zSlab,
  type Level,
  type OnnxSpec,
  type RegistryLike,
  type SegParams,
} from '../src/index.js';

const read = <T>(p: string): T => JSON.parse(fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8')) as T;
const reg = read<RegistryLike>('packages/app/site/models/registry.json');
const strip = read<{ strips: { zarr: string; levels: Level[] }[] }>('docs/models/gates/reference_strips.json').strips[0]!;
const levels = strip.levels;
const L0 = levels[0]!;
/** the image layer of a one-strip view, as the page writes it; the hook reads its source with the core's imageSource */
const layers: LayerSpec[] = [{ type: 'image', name: 'image', source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${strip.zarr}/` }];
/** a 1600 x 900 px view, 4 um per screen pixel, at the strip center (the hook's default depth: 9 planes) */
const ex = (4 * 800) / L0.sp[2]!;
const ey = (4 * 450) / L0.sp[1]!;
const view = { gx: [L0.shape[2]! / 2 - ex, L0.shape[2]! / 2 + ex], gy: [L0.shape[1]! / 2 - ey, L0.shape[1]! / 2 + ey] };
const fixture = (name: string) => new URL(`./fixtures/run-params/${name}.json`, import.meta.url);
/** the parameters as a volume id encodes them (JSON, key order kept); the files are the same JSON, formatted */
const text = (P: SegParams) => JSON.stringify(P);
const stored = (name: string) => text(JSON.parse(fs.readFileSync(fixture(name), 'utf8')) as SegParams);

/**
 * An exported network (unet3d_tissue, backend 'onnx'): what the hook stores for a new run with ?precision=fp16 (planJob puts
 * the precision in the parameters), then the tiling the ONNX backend chose (backends/onnx.ts prepare: the entry's fixed tile).
 */
const unet = reg.models.find((m) => m.id === 'unet3d_tissue')!;
function onnxRun(precision?: string): SegParams {
  const input = { levels, view, lz: 101.7, fovW: 1600, nz: 9, src: imageSource(layers), ...(precision ? { precision } : {}) };
  const { params } = planJob(unet, input);
  if (!params) throw new Error('the view was refused');
  const P = { ...params };
  const job = resolveJob(P, reg, { fresh: true });
  const tile = tileOf(tilingFor(job, { levels, onnx: job.onnx as OnnxSpec }));
  if (tile) P.tile = tile;
  return P;
}

describe('run parameters of an exported network (onnx.json, shared with the shared-state validator, #133)', () => {
  it('onnx.json is exactly what the writer produces', () => {
    const P = onnxRun('fp16');
    if (process.env.WRITE_RUN_PARAM_FIXTURES) fs.writeFileSync(fixture('onnx'), JSON.stringify(P, null, 2) + '\n');
    expect(text(P)).toBe(stored('onnx'));
  });
  it("kind 'onnx', the registry model, the precision when one was asked for, and the entry's tile geometry", () => {
    expect(unet.backend).toBe('onnx');
    const P = onnxRun('fp16');
    expect(Object.keys(P)).toEqual(['kind', 'model', 'level', 'box', 'zA', 'zB', 'zA2', 'zB2', 'src', 'precision', 'tile']);
    expect(P).toMatchObject({
      kind: 'onnx',
      model: 'unet3d_tissue',
      precision: 'fp16',
      tile: { ...(unet.onnx as OnnxSpec).tile, align: 'lattice' },
    });
    expect(Object.keys(onnxRun())).not.toContain('precision'); // fp32 is the default and is not stored
    expect(() => onnxRun('int8')).toThrow(/no int8 weights/);
  });
  it('a copied link regenerates on the stored tiles and with the stored precision', () => {
    const P = onnxRun('fp16');
    const back = SegmentationStore.paramsOf(SegmentationStore.idOf(P));
    expect(text(back)).toBe(text(P));
    const job = resolveJob(back, reg);
    expect(job.backend).toBe('onnx');
    expect(job.params.precision).toBe('fp16');
    expect(tileOf(tilingFor(job, { levels, onnx: job.onnx as OnnxSpec }))).toEqual(P.tile);
  });
  it('a link without a tiling regenerates on box-aligned tiles; one that asks for a larger tile gets the tile of the entry', () => {
    const spec = { levels, onnx: unet.onnx as OnnxSpec };
    const P = onnxRun();
    const bare = resolveJob({ ...P, tile: undefined }, reg);
    expect(tileOf(tilingFor(bare, spec))).toEqual({ ...spec.onnx.tile, align: 'box' });
    const huge = { core: 5000, halo: 16, align: 'box' };
    const t = tilingFor(resolveJob({ ...P, tile: huge }, reg), spec);
    expect(t).toMatchObject({ ...spec.onnx.tile, replaced: huge });
  });
  it('one-pass runs store no tiling', () => {
    expect(tileOf({ core: null, halo: 0, align: 'box' })).toBeNull();
  });
});

describe('geometry helpers', () => {
  it('boxAt clamps to the level shape', () => {
    const lv = [{ sp: [1, 1, 1], shape: [4, 100, 80] }];
    expect(boxAt(lv, 0, [-10, 200], [10, 20], [0, 0, 0])).toEqual([10, 20, 0, 80]);
  });
  it('zSlab centers the slab and honors the planes of context', () => {
    const L = { sp: [5, 1, 1], shape: [40, 10, 10] };
    expect(zSlab(L, 20, 1, 9)).toEqual({ zl: 20, zA: 16, zB: 25, zA2: 14, zB2: 27 });
    expect(zSlab(L, 20, 1, 1, 4)).toMatchObject({ zA: 20, zB: 21, zA2: 16, zB2: 25 });
  });
});
