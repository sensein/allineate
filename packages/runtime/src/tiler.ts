// Tiling of a run's voxel box (pure): cores that abut and cover the box exactly once, each read with an in-plane halo
// (overlap) clamped to the pyramid level, ordered centre first; blending of overlapping tile outputs; coverage checks.
//
// Two ways to combine tiles:
// - 'crop' (labels, instances): each output voxel comes from the tile whose core holds it. The halo is context only. This is
//   what the pilot did for every model, and what label outputs need (ids cannot be averaged).
// - 'feather' (probabilities, logits): overlapping reads are averaged with weights that ramp linearly across the overlap, so
//   seams vanish. For backends whose output is continuous (ONNX networks, issue #19 / C5).
import type { Box } from './plan.js';

export interface Tile {
  /** row-major index in the tile grid */
  index: number;
  row: number;
  col: number;
  /** the voxels this tile owns: cores abut and cover the box exactly once ([y0, y1, x0, x1], level voxels, half-open) */
  core: Box;
  /** core + halo, clamped to the level bounds: the region the backend reads and runs on */
  read: Box;
  /** distance of the core centre from the priority centre (smaller runs first) */
  priority: number;
}

export interface TilingOptions {
  /** core side (voxels at the run level) */
  core: number;
  /** in-plane overlap each tile reads around its core (default 0) */
  halo?: number;
  /** level shape (y, x): read boxes are clamped to it (default: unbounded) */
  bounds?: readonly [number, number];
  /** priority centre (y, x) (default: the box centre, as the pilot) */
  center?: readonly [number, number];
  /**
   * 'box' (default): the grid starts at the box corner, edge tiles are clipped to the box (the pilot's tiling, plan.ts tilePlan).
   * 'lattice': the grid sits at multiples of `core` in level coordinates and tiles are not clipped to the box, so a pan
   * repeats the same tiles (cache hits); the result may extend past the box by less than one core.
   */
  align?: 'box' | 'lattice';
}

const clamp = (v: number, a: number, b: number): number => Math.min(Math.max(v, a), b);

/** Cut a box into tiles, centre first. With align 'box' the cores (in order) are exactly plan.ts `tilePlan(box, core, Infinity).tiles`. */
export function planTiles(box: Box, o: TilingOptions): Tile[] {
  const [y0, y1, x0, x1] = box;
  const core = Math.floor(o.core);
  if (!(core >= 1)) throw new RangeError(`tile core must be >= 1 (got ${o.core})`);
  if (!(y1 > y0 && x1 > x0)) return [];
  const halo = Math.max(0, Math.floor(o.halo ?? 0));
  const [ny, nx] = o.bounds ?? [Infinity, Infinity];
  const cy = o.center ? o.center[0] : (y0 + y1) >> 1;
  const cx = o.center ? o.center[1] : (x0 + x1) >> 1;
  const lattice = o.align === 'lattice';
  const sy = lattice ? Math.floor(y0 / core) * core : y0;
  const sx = lattice ? Math.floor(x0 / core) * core : x0;
  const tiles: Tile[] = [];
  let row = 0;
  for (let ty = sy; ty < y1; ty += core, row++) {
    let col = 0;
    for (let tx = sx; tx < x1; tx += core, col++) {
      const c: Box = lattice
        ? [ty, Math.min(ty + core, ny), tx, Math.min(tx + core, nx)]
        : [ty, Math.min(ty + core, y1), tx, Math.min(tx + core, x1)];
      if (c[1] <= c[0] || c[3] <= c[2]) continue;
      const read: Box = [clamp(c[0] - halo, 0, ny), clamp(c[1] + halo, 0, ny), clamp(c[2] - halo, 0, nx), clamp(c[3] + halo, 0, nx)];
      const priority = Math.hypot((c[0] + c[1]) / 2 - cy, (c[2] + c[3]) / 2 - cx);
      tiles.push({ index: tiles.length, row, col, core: c, read, priority });
    }
  }
  return tiles.sort((p, q) => p.priority - q.priority);
}

/** Voxels of a box. */
export const boxArea = (b: Box): number => Math.max(0, b[1] - b[0]) * Math.max(0, b[3] - b[2]);

/** Intersection of two boxes (empty boxes have y1 <= y0 or x1 <= x0). */
export const intersect = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.min(a[3], b[3])];

/** The core of a tile's output: `data` covers the read box with `nz` planes (z, y, x); returns the core's voxels (z, y, x). */
export function cropToCore<T extends Uint8Array | Uint16Array | Uint32Array | Float32Array>(data: T, read: Box, core: Box, nz: number): T {
  const rh = read[1] - read[0];
  const rw = read[3] - read[2];
  if (data.length !== nz * rh * rw) throw new RangeError(`tile output has ${data.length} values, expected ${nz} x ${rh} x ${rw}`);
  const ch = core[1] - core[0];
  const cw = core[3] - core[2];
  const oy = core[0] - read[0];
  const ox = core[2] - read[2];
  if (oy < 0 || ox < 0 || oy + ch > rh || ox + cw > rw) throw new RangeError('tile core is not inside its read box');
  const out = new (data.constructor as new (n: number) => T)(nz * ch * cw);
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ch; y++) {
      const s = (z * rh + oy + y) * rw + ox;
      out.set(data.subarray(s, s + cw), (z * ch + y) * cw);
    }
  }
  return out;
}

/**
 * Per-voxel blending weight of a tile's read box: 1 inside, ramping linearly towards a read edge that lies inside the run
 * box (where a neighbour overlaps), so that two overlapping tiles sum to one across their overlap. Edges at the box or level
 * boundary are not ramped. Always > 0, so every voxel of a core gets a positive total weight.
 */
export function featherWeights(tile: Tile, box: Box, halo: number): { wy: Float32Array; wx: Float32Array } {
  const ramp = (n: number, rampLo: boolean, rampHi: boolean) => {
    const w = new Float32Array(n);
    const span = 2 * Math.max(1, halo);
    for (let i = 0; i < n; i++) {
      const a = rampLo ? Math.min(1, (i + 0.5) / span) : 1;
      const b = rampHi ? Math.min(1, (n - i - 0.5) / span) : 1;
      w[i] = Math.min(a, b);
    }
    return w;
  };
  const [ry0, ry1, rx0, rx1] = tile.read;
  const [cy0, cy1, cx0, cx1] = tile.core;
  return {
    wy: ramp(ry1 - ry0, halo > 0 && cy0 > box[0], halo > 0 && cy1 < box[1]),
    wx: ramp(rx1 - rx0, halo > 0 && cx0 > box[2], halo > 0 && cx1 < box[3]),
  };
}

/**
 * Accumulates float tile outputs over a run box. mode 'crop': each voxel from the tile whose core holds it; 'feather':
 * weighted average of every tile that read it (featherWeights). `result()` returns one (z, y, x) array per channel over the box.
 */
export class Blender {
  readonly h: number;
  readonly w: number;
  private readonly acc: Float32Array[];
  private readonly wsum: Float32Array | null;

  constructor(
    readonly box: Box,
    readonly nz: number,
    readonly channels: number,
    readonly mode: 'crop' | 'feather',
    readonly halo = 0,
  ) {
    this.h = box[1] - box[0];
    this.w = box[3] - box[2];
    const n = nz * this.h * this.w;
    this.acc = Array.from({ length: channels }, () => new Float32Array(n));
    this.wsum = mode === 'feather' ? new Float32Array(n) : null;
  }

  /** bytes this blender holds (for memory guards) */
  static bytes(box: Box, nz: number, channels: number, mode: 'crop' | 'feather'): number {
    return 4 * nz * boxArea(box) * (channels + (mode === 'feather' ? 1 : 0));
  }

  /** add one tile: `data[c]` covers the tile's read box (nz planes, z y x) */
  add(tile: Tile, data: readonly Float32Array[]): void {
    if (data.length !== this.channels) throw new RangeError(`expected ${this.channels} channels, got ${data.length}`);
    const { nz, h, w, box } = this;
    const [ry0, ry1, rx0, rx1] = tile.read;
    const rh = ry1 - ry0;
    const rw = rx1 - rx0;
    for (const d of data)
      if (d.length !== nz * rh * rw) throw new RangeError(`tile channel has ${d.length} values, expected ${nz * rh * rw}`);
    if (this.mode === 'crop') {
      const c = intersect(tile.core, box);
      for (let ch = 0; ch < this.channels; ch++) {
        const src = data[ch]!;
        const dst = this.acc[ch]!;
        for (let z = 0; z < nz; z++) {
          for (let y = c[0]; y < c[1]; y++) {
            const s = (z * rh + y - ry0) * rw + c[2] - rx0;
            dst.set(src.subarray(s, s + c[3] - c[2]), (z * h + y - box[0]) * w + c[2] - box[2]);
          }
        }
      }
      return;
    }
    const { wy, wx } = featherWeights(tile, box, this.halo);
    const r = intersect(tile.read, box);
    const ws = this.wsum!;
    for (let z = 0; z < nz; z++) {
      for (let y = r[0]; y < r[1]; y++) {
        const fy = wy[y - ry0]!;
        for (let x = r[2]; x < r[3]; x++) {
          const wgt = fy * wx[x - rx0]!;
          const s = (z * rh + y - ry0) * rw + x - rx0;
          const o = (z * h + y - box[0]) * w + x - box[2];
          ws[o]! += wgt;
          for (let ch = 0; ch < this.channels; ch++) this.acc[ch]![o]! += wgt * data[ch]![s]!;
        }
      }
    }
  }

  result(): Float32Array[] {
    if (!this.wsum) return this.acc;
    const ws = this.wsum;
    for (const a of this.acc) for (let i = 0; i < a.length; i++) a[i] = ws[i]! > 0 ? a[i]! / ws[i]! : 0;
    return this.acc;
  }
}

export interface CoverageReport {
  /** every voxel of the box is in exactly one block */
  complete: boolean;
  /** grid blocks (block x block voxels) over the box, and how many are covered exactly once */
  blocks: number;
  coveredBlocks: number;
  /** voxels of the box in no block / in more than one block */
  uncovered: number;
  overlapped: number;
  /** the grid blocks that are not covered exactly once (at most 20) */
  bad: Box[];
}

/**
 * Check that boxes (tile cores, or the blocks of a result) cover `box` exactly once, on a grid of `block` x `block` voxel
 * blocks. Rasterizes a count per voxel (one byte per voxel of the box).
 */
export function coverage(parts: readonly Box[], box: Box, block = 64): CoverageReport {
  const h = Math.max(0, box[1] - box[0]);
  const w = Math.max(0, box[3] - box[2]);
  const cnt = new Uint8Array(h * w);
  for (const p of parts) {
    const c = intersect(p, box);
    for (let y = c[0]; y < c[1]; y++) {
      const row = (y - box[0]) * w;
      for (let x = c[2]; x < c[3]; x++) {
        const i = row + x - box[2];
        if (cnt[i]! < 255) cnt[i]!++;
      }
    }
  }
  let uncovered = 0;
  let overlapped = 0;
  let blocks = 0;
  let coveredBlocks = 0;
  const bad: Box[] = [];
  for (let by = 0; by < h; by += block) {
    for (let bx = 0; bx < w; bx += block) {
      blocks++;
      let ok = true;
      for (let y = by; y < Math.min(by + block, h); y++) {
        for (let x = bx; x < Math.min(bx + block, w); x++) {
          const c = cnt[y * w + x]!;
          if (c === 0) {
            uncovered++;
            ok = false;
          } else if (c > 1) {
            overlapped++;
            ok = false;
          }
        }
      }
      if (ok) coveredBlocks++;
      else if (bad.length < 20) bad.push([box[0] + by, box[0] + Math.min(by + block, h), box[2] + bx, box[2] + Math.min(bx + block, w)]);
    }
  }
  return { complete: uncovered === 0 && overlapped === 0, blocks, coveredBlocks, uncovered, overlapped, bad };
}
