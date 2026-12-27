// OME-Zarr images in the viewer (issue #242): the parts that need no Neuroglancer.
import { describe, expect, it } from 'vitest';
import {
  classifySource,
  imageSource,
  partLoading,
  pixelsIn,
  planeOf,
  namePadding,
  pickValues,
  readsImage,
  sanitizeState,
  spreadChunks,
  valueWindow,
  xPerPixel,
  zarrIdOf,
  zarrIdsOf,
  type Grid,
  type ZarrPart,
} from '../src/index.js';

const Z = 'aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
const Y = 'bbbbbbbb-0000-4000-8000-bbbbbbbbbbbb';
const at = (id: string, more = '') => `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${id}/${more}`;
const part = (zarr: string): ZarrPart => ({ zarr, url: '', names: [], axes: [], shift: [], levels: [] });

describe('which Zarr', () => {
  it('only addresses of the archive', () => {
    expect(zarrIdOf(at(Z, '0/'))).toBe(Z);
    expect(zarrIdOf(at(Z).slice(7))).toBe(Z);
    for (const u of [
      `zarr://https://example.org/zarr/${Z}/`,
      at(Z, '../x/'),
      at('x'),
      `zarr://http://dandiarchive.s3.amazonaws.com/zarr/${Z}/`,
      at(Z, '?a=1'),
    ])
      expect(zarrIdOf(u)).toBeNull();
    expect(zarrIdsOf([{ url: at(Z) }, at(Y)])).toEqual([Z, Y]);
    expect(zarrIdsOf([at(Z), 'zarr://https://example.org/'])).toBeNull();
    expect(readsImage([at(Z), at(Y)], { zarr: [part(Z), part(Y)] })).toBe(true);
    expect(readsImage([at(Y), at(Z)], { zarr: [part(Z), part(Y)] })).toBe(false);
    expect(readsImage(at(Z), null)).toBe(false);
  });
  it('what follows a | in an address does not count', () => {
    expect(zarrIdsOf(`${at(Z)}|zarr2:`)).toEqual([Z]);
    expect(zarrIdsOf([`${at(Z)}|zarr2:|x`, { url: `${at(Y)}|` }])).toEqual([Z, Y]);
    expect(zarrIdsOf(`${at(Z)}|a\nb`)).toBeNull();
    expect(zarrIdsOf(`|${at(Z)}`)).toBeNull();
  });
  it('a very long address is read in a moment', () => {
    const t0 = performance.now();
    expect(zarrIdsOf(`${at(Z)}${'|'.repeat(200_000)}\n`)).toBeNull();
    expect(zarrIdsOf(`${at(Z)}${'|'.repeat(200_000)}`)).toEqual([Z]);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
  it('a shared state may read it only when this page has opened it', () => {
    const ctx = { site: 'https://here/', zarrIds: new Set<string>(), models: new Set<string>(), refKinds: new Set<string>() };
    expect(classifySource(at(Z), ctx).kind).toBe('host');
    const open = { ...ctx, openZarrs: new Set([Z, Y]) };
    expect(classifySource(at(Z), open).kind).toBe('zarr');
    const stack = (n: number, id: string) => ({
      layers: [{ type: 'image', name: 'image', source: Array.from({ length: n }, () => at(id)) }],
    });
    expect(sanitizeState(stack(40, Z), open).state.layers).toHaveLength(1);
    expect(sanitizeState(stack(40, Z), ctx).refused[0]!.reason).toMatch(/40 sources/);
    expect(sanitizeState(stack(600, Z), open).refused[0]!.reason).toMatch(/600 sources/);
  });
  it('labels are tied to the image, not to its files', () => {
    const l = [{ name: 'image', type: 'image', source: at(Z) }];
    expect(imageSource(l, () => 'f1')).toEqual({ ids: ['f1'], virtual: true, seams: false });
    expect(imageSource(l, () => null).ids).toEqual([Z]);
  });
});

it('the dimension that Neuroglancer adds stays the last one', () => {
  const source = {
    url: at(Z),
    transform: { sourceRank: 2, inputDimensions: JSON.parse('{"y":[1,""],"x":[2,""],"2":[3,""]}') as Record<string, unknown> },
  };
  expect(Object.keys(source.transform.inputDimensions)[0]).toBe('2');
  namePadding(source);
  expect(Object.values(source.transform.inputDimensions)).toEqual([
    [1, ''],
    [2, ''],
    [3, ''],
  ]);
  namePadding('zarr://x');
});

it('the zoom counts the smallest side on display', () => {
  const dimensions = { x: [1e-5, 'm'] as [number, string], y: [1e-5, 'm'] as [number, string], z: [2.5e-6, 'm'] as [number, string] };
  expect(xPerPixel({ dimensions, crossSectionScale: 4 })).toBeCloseTo(1);
  expect(xPerPixel({ dimensions, crossSectionScale: 4, displayDimensions: ['x', 'y'] })).toBeCloseTo(4);
});

describe('brightness from a few chunks', () => {
  const g: Grid = { axes: ['x', 'y', 'z', 'c'], size: [100, 60, 50, 2], chunk: [32, 32, 16, 2] };
  it('chunks across the plane in the middle', () => {
    const all = spreadChunks(g, 100);
    expect(all).toHaveLength(8);
    expect(new Set(all.map((p) => p[2]))).toEqual(new Set([1]));
    expect(spreadChunks(g, 3)).toHaveLength(3);
    expect(spreadChunks({ axes: ['x', 'y'], size: [1e6, 1e6], chunk: [16, 16] }, 48)).toHaveLength(48);
  });
  it('values inside the image only, per channel', () => {
    const data = Float32Array.from({ length: 32 * 32 * 16 * 2 }, (_, i) => (i % 32 < 4 ? 1 : 99) + (i >= 32 * 32 * 16 ? 1000 : 0));
    const [a, b] = pickValues(data, [32, 32, 16, 2], [3, 0, 1, 0], g, 2);
    expect(new Set(a)).toEqual(new Set([1])); // the last chunk holds 4 columns of the image
    expect(new Set(b)).toEqual(new Set([1001]));
  });
  it('most values, without the empty part around a sample and without what is not a number', () => {
    const v = Array.from({ length: 1000 }, (_, i) => 100 + i);
    expect(valueWindow(v)).toEqual([102, 1098, 100, 1099]);
    expect(valueWindow([...v, ...Array<number>(500).fill(0), NaN, Infinity])).toEqual([102, 1098, 0, 1099]);
    expect(valueWindow(v, 0.1, 0.5)).toEqual([200, 600, 100, 1099]);
    expect(valueWindow([5, 5, 5])).toEqual([0, 5, 0, 5]);
    expect(valueWindow([0, 0])).toEqual([0, 1, 0, 1]);
    expect(valueWindow([NaN])).toBeNull();
  });
});

describe('a slide, small, from the viewer’s own chunks', () => {
  /** a level of 70 x 65 pixels and 3 channels in chunks of 32 x 32, x fastest */
  const level = (channelsPerChunk: number) => ({
    chunkToMultiscaleTransform: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    chunkSource: {
      spec: { rank: 3, chunkDataSize: [32, 32, channelsPerChunk], upperVoxelBound: [70, 65, 3] },
      fetchChunk: async (at: Float32Array, use: (c: unknown) => unknown) =>
        use({
          chunkDataSize: [32, 32, channelsPerChunk],
          data: Float32Array.from({ length: 1024 * channelsPerChunk }, (_, i) => {
            const [x, y, c] = [at[0]! * 32 + (i % 32), at[1]! * 32 + ((i >> 5) % 32), at[2]! * channelsPerChunk + (i >> 10)];
            return x + 100 * y + 10000 * c;
          }),
        }),
    },
  });
  const layer = (n: number, progress = { numVisibleChunksNeeded: 4, numVisibleChunksAvailable: 0 }) => {
    const full = { ...level(n), chunkToMultiscaleTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
    const volume = { rank: 3, getSources: () => [[full, level(n)]] };
    const source = { loadState: { subsources: [{ subsourceEntry: { subsource: { volume } } }] } };
    return {
      name: 'image',
      layer: { dataSources: [source], renderLayers: [{ multiscaleSource: volume, layerChunkProgressInfo: progress }] },
    } as never;
  };
  // the array is c, y, x: the first dimension of a chunk is the last of the array
  const axes = [['x', 'y', 'c']] as const;
  it.each([1, 3])('every pixel, with %i channels in a chunk', async (n) => {
    const p = await planeOf(layer(n), axes, 0, 3);
    expect(p).toMatchObject({ w: 70, h: 65, channels: 3, factor: 2 });
    expect(p.data.every((v, i) => v === (i % 70) + 100 * (Math.floor(i / 70) % 65) + 10000 * Math.floor(i / 4550))).toBe(true);
  });
  it('the pixels of a part of it, also when the transform has 1e-19 for a zero', async () => {
    const l = layer(1) as {
      layer: { dataSources: { loadState: { subsources: { subsourceEntry: { subsource: { volume: Volume } } }[] } }[] };
    };
    type Volume = { getSources(): { chunkToMultiscaleTransform: number[] }[][] };
    for (const s of l.layer.dataSources[0]!.loadState.subsources[0]!.subsourceEntry.subsource.volume.getSources()[0]!) {
      s.chunkToMultiscaleTransform[1] = -2e-19;
      s.chunkToMultiscaleTransform[4] = 3e-19;
    }
    const p = await pixelsIn(l as never, axes, 0, 3, { x: [30, 40], y: [60, 80] });
    expect(p.n).toBe(50); // the image ends at 65
    expect(Array.from(p.data.slice(0, 11))).toEqual([...Array.from({ length: 10 }, (_, i) => 6030 + i), 6130]);
    expect(p.data[p.n]).toBe(16030);
  });
  it('the pixels of one channel, on the plane of a coarse level that lies at the plane of the finest', async () => {
    // z, y, x and channel as Neuroglancer has them; the coarse level has half as many planes and pixels
    const level = (f: number) => ({
      chunkToMultiscaleTransform: Array.from({ length: 25 }, (_, i) => (i % 6 ? 0 : i < 18 ? f : 1)),
      chunkSource: {
        spec: { rank: 4, chunkDataSize: [512, 512, 4, 1], upperVoxelBound: [1024 / f, 512 / f, 8 / f, 3] },
        fetchChunk: async (at: Float32Array, use: (c: unknown) => unknown) =>
          use({
            chunkDataSize: [512, 512, 4, 1],
            data: Float32Array.from({ length: 512 * 512 * 4 }, (_, i) => at[3]! * 100 + at[2]! * 4 + Math.floor(i / (512 * 512))),
          }),
      },
    });
    const volume = { rank: 4, getSources: () => [[level(1), level(2)]] };
    const l = { name: 'image', layer: { dataSources: [{ loadState: { subsources: [{ subsourceEntry: { subsource: { volume } } }] } }] } };
    const zyx = [['x', 'y', 'z', 'c']] as const;
    const small = await pixelsIn(l as never, zyx, 0, 3, { x: [0, 20], y: [0, 10], z: 6, only: 2 });
    expect([small.n, small.data.length, small.data[0]]).toEqual([200, 200, 206]);
    const large = await pixelsIn(l as never, zyx, 0, 3, { x: [0, 1024], y: [0, 512], z: 6, only: 1 });
    expect([large.n, large.data.length, large.data[0]]).toEqual([512 * 256, 512 * 256, 103]);
  });
  it('is loading while nothing of it is there', () => {
    expect(partLoading(layer(3), 0)).toBe(true);
    expect(partLoading(layer(3, { numVisibleChunksNeeded: 4, numVisibleChunksAvailable: 1 }), 0)).toBe(false);
    expect(partLoading(layer(3, { numVisibleChunksNeeded: 0, numVisibleChunksAvailable: 0 }), 0)).toBe(false);
    expect(partLoading(undefined, 0)).toBe(false);
  });
});
