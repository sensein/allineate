// Which blocks count when the review waits for the picture around a structure (structures/around.ts).
import { describe, expect, it } from 'vitest';
import { blocksAround, type SliceViewLike } from '../src/structures/around.js';

type Level = Parameters<SliceViewLike['forEachVisibleChunk']>[0];
type Layout = Parameters<SliceViewLike['forEachVisibleChunk']>[1];
const LAYER = {};
/** blocks of 10 x 10 voxels of a level, `factor` voxels of the image each, on a view of 100 x 100; `there`: the ones that are loaded */
function level(factor: number, there: (x: number, y: number) => boolean, o: { flipY?: boolean; flat?: boolean } = {}): Level {
  const f = factor;
  return {
    chunkLayout: {
      size: [10, 10, o.flat ? 1 : 4],
      // prettier-ignore
      transform: [f, 0, 0, 0,  0, o.flipY ? -f : f, 0, 0,  0, 0, 1, 0,  0, o.flipY ? 100 : 0, 0, 1],
      finiteRank: o.flat ? 2 : 3,
    },
    chunkDisplayDimensionIndices: o.flat ? [1, 0, -1] : [2, 1, 0],
    curPositionInChunks: [0, 0, 0],
    effectiveVoxelSize: [f, f, 1],
    source: {
      chunks: {
        get: (key) => {
          const g = key.split(',').map(Number);
          const [x, y] = o.flat ? [g[1]!, g[0]!] : [g[2]!, g[1]!];
          return there(x, y) ? { state: 0 } : x > 5 ? { state: 1 } : undefined;
        },
      },
    },
  };
}
function view(...levels: Level[]): SliceViewLike {
  return {
    visibleLayers: { get: (l) => (l === LAYER ? { visibleSources: levels } : undefined) },
    projectionParameters: { value: { invViewMatrix: Array.from({ length: 16 }, () => 0) } },
    forEachVisibleChunk(l: Level, layout: Layout, f) {
      const n = 100 / (layout.size[0]! * layout.transform[0]!);
      const flat = l.chunkDisplayDimensionIndices[2] === -1;
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          l.curPositionInChunks = flat ? [y, x, 0] : [0, y, x];
          f(Array.from(l.curPositionInChunks).join());
        }
    },
  };
}
const box = (x0: number, x1: number, y0: number, y1: number) => ({ min: [x0, y0, -Infinity], max: [x1, y1, Infinity] });

describe('blocks around a structure', () => {
  it('counts only those that the box touches, for each level', () => {
    const v = view(
      level(1, (x, y) => x < 4 && y < 4),
      level(5, (x) => x === 0),
    );
    expect([...blocksAround([v], LAYER, box(12, 38, 5, 40))]).toEqual([
      [1, { here: 12, missing: 0 }],
      [5, { here: 1, missing: 0 }],
    ]);
    expect(blocksAround([v], LAYER, box(12, 41, 5, 40)).get(1)).toEqual({ here: 12, missing: 4 });
  });
  it('a block that is loaded but not on the screen yet is missing', () => {
    expect(blocksAround([view(level(1, () => false))], LAYER, box(70, 80, 0, 10)).get(1)).toEqual({ here: 0, missing: 1 });
  });
  it('an axis that runs the other way', () => {
    const v = view(level(1, (_, y) => y === 9, { flipY: true }));
    expect(blocksAround([v], LAYER, box(0, 10, 0, 10)).get(1)).toEqual({ here: 1, missing: 0 });
  });
  it('a flat image, whose blocks have no depth', () => {
    const v = view(level(1, (x, y) => x === 2 && y === 3, { flat: true }));
    expect(blocksAround([v], LAYER, box(20, 30, 30, 40)).get(1)).toEqual({ here: 1, missing: 0 });
  });
  it('nothing when the structure is not in view, or the layer is not drawn', () => {
    const v = view(level(1, () => true));
    expect(blocksAround([v], LAYER, box(200, 210, 0, 10)).size).toBe(0);
    expect(blocksAround([v], {}, box(0, 10, 0, 10)).size).toBe(0);
  });
});
