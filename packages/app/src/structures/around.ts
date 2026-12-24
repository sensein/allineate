// Which blocks of the image are there around a structure, for each level that Neuroglancer asks for. Its own counts are for the whole
// view, and the part of the view beside the structure can take as long to load again. Read from the viewer as it draws: the walk over the
// blocks in view is Neuroglancer's (`SliceView.forEachVisibleChunk`, pinned commit), so nothing here decides what is in view.

/** a part of the space on screen, in voxels, along the three axes on display; infinite where any place counts */
export interface Box3 {
  min: readonly number[];
  max: readonly number[];
}
interface Layout {
  size: ArrayLike<number>;
  /** from the grid of the blocks, times their size, to the voxels on display; 4 x 4, column by column */
  transform: ArrayLike<number>;
  /** axes along which the blocks end; along the others one block is everywhere */
  finiteRank: number;
}
interface Level {
  chunkLayout: Layout;
  chunkDisplayDimensionIndices: readonly number[];
  /** while the walk goes: the block it is at */
  curPositionInChunks: ArrayLike<number>;
  effectiveVoxelSize: ArrayLike<number>;
  source: { chunks: { get(key: string): { state: number } | undefined } };
}
export interface SliceViewLike {
  visibleLayers: { get(layer: unknown): { visibleSources: Level[] } | undefined };
  projectionParameters: { value: { invViewMatrix: ArrayLike<number> } };
  forEachVisibleChunk(level: Level, layout: Layout, f: (key: string) => void): void;
}
/** Neuroglancer's ChunkState.GPU_MEMORY: the block is on the screen */
const DRAWN = 0;
const WIDE = 1e9;

/** as Neuroglancer's getNormalizedChunkLayout: along an axis without an end one block covers the view */
function filled(l: Layout, view: ArrayLike<number>): Layout {
  if (l.finiteRank >= 3) return l;
  const t = Array.from(l.transform);
  for (let d = l.finiteRank; d < 3; d++) {
    t[12 + d] = view[12 + d]! - WIDE / 2;
    t[5 * d] = WIDE;
  }
  return { size: l.size, transform: t, finiteRank: l.finiteRank };
}
/** whether the block at `at` of the grid has a part in the box */
function touches(l: Layout, at: readonly number[], box: Box3): boolean {
  for (let o = 0; o < 3; o++) {
    let [lo, hi] = [l.transform[12 + o]!, l.transform[12 + o]!];
    for (let i = 0; i < 3; i++) {
      const step = l.transform[4 * i + o]! * l.size[i]!;
      const [p, q] = [at[i]! * step, (at[i]! + 1) * step];
      lo += Math.min(p, q);
      hi += Math.max(p, q);
    }
    if (hi <= box.min[o]! || lo >= box.max[o]!) return false;
  }
  return true;
}
const middle = (v: ArrayLike<number>) => [v[0]!, v[1]!, v[2]!].sort((a, b) => a - b)[1]!;

/**
 * For each level of a layer, by its voxel size as Neuroglancer's counts name it: how many blocks in the box and in view are there, and how
 * many are missing. Empty when the box is not in view.
 */
export function blocksAround(views: Iterable<SliceViewLike>, layer: unknown, box: Box3): Map<number, { here: number; missing: number }> {
  const out = new Map<number, { here: number; missing: number }>();
  for (const v of views)
    for (const level of v.visibleLayers.get(layer)?.visibleSources ?? []) {
      const l = filled(level.chunkLayout, v.projectionParameters.value.invViewMatrix);
      v.forEachVisibleChunk(level, l, (key) => {
        const at = level.chunkDisplayDimensionIndices.map((d) => (d < 0 ? 0 : (level.curPositionInChunks[d] ?? 0)));
        while (at.length < 3) at.push(0);
        if (!touches(l, at, box)) return;
        const size = middle(level.effectiveVoxelSize);
        const n = out.get(size) ?? { here: 0, missing: 0 };
        if (level.source.chunks.get(key)?.state === DRAWN) n.here++;
        else n.missing++;
        out.set(size, n);
      });
    }
  return out;
}
