// Producer side of the shared run schema (issue #133; the reader is the shared-state validator of #88). These are the run
// parameters a hier_vessels run and an exported network (unet3d_tissue, backend 'onnx', issue #15) write, built the way the
// hook builds them: planJob on the view, then the tiling the backend chose for a new run (tileOf). They are pinned, values and
// key order (the order is part of the segmentation volume id), to the files in test/fixtures/run-params/, which the
// validator's tests read too: a change to the writer breaks this test.
// After a deliberate change, rewrite the files with WRITE_RUN_PARAM_FIXTURES=1 (then prettier) and say so in the pull request.
import fs from 'node:fs';
import { imageSource, SegmentationStore, type LayerSpec } from '@hwseg/core';
import { parseHier } from '@legacy/hier.js';
import { describe, expect, it } from 'vitest';
import {
  describeJob,
  planJob,
  resolveJob,
  tileOf,
  tilingFor,
  type DeviceLimits,
  type Level,
  type OnnxSpec,
  type RegistryLike,
  type SegParams,
} from '../src/index.js';

const read = <T>(p: string): T => JSON.parse(fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8')) as T;
const reg = read<RegistryLike>('demo/models/registry.json');
const index = read<Record<string, { file: string }>>('demo/models/index.json');
const strip = read<{ strips: { zarr: string; levels: Level[] }[] }>('docs/models/gates/reference_strips.json').strips[0]!;
const levels = strip.levels;
const L0 = levels[0]!;
const prog = parseHier(fs.readFileSync(new URL(`../../../demo/models/${index['hier_vessels']!.file}`, import.meta.url), 'utf8'));
const entry = reg.models.find((m) => m.id === 'hier_vessels')!;
/** SwiftShader's buffer limits: also what every larger device is capped to (TILE_BUFFER_BYTES) */
const limits: DeviceLimits = { maxStorageBufferBindingSize: 2 ** 30, maxBufferSize: 2 ** 30 };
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

/** What the hook stores for a new hier_vessels run before it runs (demo/ng-hook.js detect: planJob, no data-dependent parts). */
function planned(): SegParams {
  const { params } = planJob(entry, { prog, levels, view, lz: 101.7, fovW: 1600, limits, nz: 9, src: imageSource(layers) });
  if (!params) throw new Error('the view was refused');
  return { ...params };
}
/** What the hook stores after the run: the tiling the program backend chose for a new run (backends/local.ts prepare). */
function tiled(): SegParams {
  const P = planned();
  const prep = tilingFor(
    { ...describeJob(P), fresh: true },
    { backend: entry.backend, levels, prog, limits, viewIndependent: true, fresh: true },
  );
  const tile = tileOf(prep);
  if (tile) P.tile = tile;
  return P;
}
const opts = { backend: 'webgpu-hier', levels, prog, limits, viewIndependent: true };

describe('run parameters a hier_vessels run writes (fixtures shared with the shared-state validator, #133)', () => {
  const cases: [string, () => SegParams][] = [
    ['legacy', planned],
    ['tiled', tiled],
  ];
  for (const [name, make] of cases) {
    it(`${name}.json is exactly what the writer produces`, () => {
      const P = make();
      if (process.env.WRITE_RUN_PARAM_FIXTURES) fs.writeFileSync(fixture(name), JSON.stringify(P, null, 2) + '\n');
      expect(text(P)).toBe(stored(name));
    });
  }
  it('the writer runs on the backend the registry names, and its fields are the ones the validator checks', () => {
    expect(entry.backend).toBe('webgpu-hier');
    const P = tiled();
    expect(Object.keys(P)).toEqual(['kind', 'family', 'model', 'level', 'box', 'zA', 'zB', 'zA2', 'zB2', 'src', 'tile']);
    expect(Object.keys(P.tile as object)).toEqual(['core', 'halo', 'align']);
    expect(P.tile).toMatchObject({ halo: 32, align: 'lattice' });
    expect(P.src).toEqual({ ids: [strip.zarr], virtual: false, seams: false });
    expect(Object.keys(planned())).not.toContain('tile');
  });
  it('one-pass runs store no tiling', () => {
    expect(tileOf({ core: null, halo: 0, align: 'box' })).toBeNull();
  });
});

describe('a copied link regenerates on the stored tiles (deterministic replay); an old link without tile is the control', () => {
  it('tiled: the volume id round-trips the tile, and the regeneration uses exactly that tiling', () => {
    const P = tiled();
    const back = SegmentationStore.paramsOf(SegmentationStore.idOf(P));
    expect(text(back)).toBe(text(P));
    const job = describeJob(back);
    expect(job.tile).toEqual(P.tile);
    const t = tilingFor(job, opts);
    expect(tileOf(t)).toEqual(P.tile);
    expect(t.replaced).toBeUndefined();
    // a device with larger buffers regenerates on the same tiles (the memory guard caps every device at 1 GiB)
    const big = { maxStorageBufferBindingSize: 4294967292, maxBufferSize: 4294967296 };
    expect(tileOf(tilingFor(job, { ...opts, limits: big }))).toEqual(P.tile);
  });
  it('legacy: no tile in the link; the regeneration derives the pilot box-aligned tiles, as before the runtime', () => {
    const P = planned();
    const job = describeJob(SegmentationStore.paramsOf(SegmentationStore.idOf(P)));
    expect(job.tile).toBeNull();
    const t = tilingFor(job, opts);
    expect(t.align).toBe('box');
    expect(t.core).toBe((tiled().tile as { core: number }).core);
  });
});

/**
 * An exported network (unet3d_tissue, backend 'onnx'): what the hook stores for a new run with ?precision=fp16 (planJob puts
 * the precision in the parameters), then the tiling the ONNX backend chose (backends/onnx.ts prepare: the entry's fixed tile).
 */
const unet = reg.models.find((m) => m.id === 'unet3d_tissue')!;
function onnxRun(precision?: string): SegParams {
  const input = { levels, view, lz: 101.7, fovW: 1600, limits, nz: 9, src: imageSource(layers), ...(precision ? { precision } : {}) };
  const { params } = planJob(unet, input);
  if (!params) throw new Error('the view was refused');
  const P = { ...params };
  const job = resolveJob(P, reg, { fresh: true });
  const tile = tileOf(tilingFor(job, { backend: 'onnx', levels, onnx: job.onnx as OnnxSpec, viewIndependent: true, fresh: true }));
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
    expect(tileOf(tilingFor(job, { backend: 'onnx', levels, onnx: job.onnx as OnnxSpec, viewIndependent: true }))).toEqual(P.tile);
  });
});
