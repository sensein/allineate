// Objects over the borders of the tiles. A tile core that is decoded on its own cuts a nucleus on its border into two to four objects. So the
// foreground that reaches a border waits until all cores are there. The rule: foreground voxels (probability above `fg_thr`) that share a face,
// also over a border, are one region, and each region is decoded once and whole (decodeInstances). Seeds divide a region into objects, and no
// seed counts outside its region, so there are as many objects as in a run without tiles: a nucleus on a border is one object, and two nuclei
// that touch there are two exactly when they would be two inside a tile. What can differ is which voxels of a rim are left out, and which of two
// touching objects gets a voxel between them: the watershed takes equal voxels in an order that depends on all that it is given (watershedIft),
// and the distance output of the background just over a border is taken as 0. Pure.
import type { LabelBlock } from '@allineate/core';
import type { Detection } from './backend.js';
import { decodeInstances, label3, type OnnxDecodeInstances } from './onnx.js';

/** the part of a region in one core: its box with one voxel around it, inside the core, in level voxels [z0, z1, y0, y1, x0, x1) */
interface Piece {
  block: LabelBlock;
  box: number[];
  /** 0 outside the region */
  prob: Float32Array;
  dist: Float32Array;
}
const sizeOf = (b: readonly number[]): [number, number, number] => [b[1]! - b[0]!, b[3]! - b[2]!, b[5]! - b[4]!];
/** f(place in a box of size `s` at `b`, the same place in the box `o`), for each voxel of `b` */
function each(b: readonly number[], o: readonly number[], f: (i: number, j: number) => void): void {
  const [nz, ny, nx] = sizeOf(b);
  const [, oy, ox] = sizeOf(o);
  let i = 0;
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++) {
      const row = ((z + b[0]! - o[0]!) * oy + y + b[2]! - o[2]!) * ox + b[4]! - o[4]!;
      for (let x = 0; x < nx; x++) f(i++, row + x);
    }
}
const boxOf = (b: LabelBlock): number[] => [b.z0, b.z1, b.y0, b.y1, b.x0, b.x1];

export class CoreDecoder {
  /** `sides`: for the voxels on the sides y0, y1 - 1, x0, and x1 - 1 of the core, each (planes, length), the piece there, from 1 on */
  private readonly cores: { block: LabelBlock; sides: Uint32Array[] }[] = [];
  private readonly pieces: Piece[] = [];
  private readonly objs: Detection[] = [];

  constructor(private readonly o: OnnxDecodeInstances & { sp?: readonly number[] }) {}

  private decode(prob: Float32Array, dist: Float32Array, box: readonly number[]): Uint32Array {
    const d = decodeInstances(prob, dist, sizeOf(box), this.o.sp ?? [1, 1, 1], this.o);
    const base = this.objs.length;
    if (base) for (let i = 0; i < d.lab.length; i++) if (d.lab[i]) d.lab[i]! += base;
    for (const c of d.objs) this.objs.push({ ...c, z: c.z + box[0]!, y: c.y + box[2]!, x: c.x + box[4]! });
    return d.lab;
  }

  /** a finished core; `data`: its channels (z, y, x) */
  add(at: Omit<LabelBlock, 'lab'>, data: readonly Float32Array[]): void {
    const prob = Float32Array.from(data[this.o.prob ?? 0]!);
    const dist = data[this.o.dist ?? 1]!;
    const box = boxOf(at as LabelBlock);
    const [nz, h, w] = sizeOf(box);
    const thr = Math.fround(this.o.fg_thr ?? 0.5);
    const region = label3(
      Uint8Array.from(prob, (v) => +(v > thr)),
      [nz, h, w],
    ).lab;
    const place = (z: number, y: number, x: number) => (z * h + y) * w + x;
    const along = (n: number, f: (z: number, k: number) => number) =>
      Uint32Array.from({ length: nz * n }, (_, i) => region[f(Math.floor(i / n), i % n)]!);
    const sides = [
      along(w, (z, x) => place(z, 0, x)),
      along(w, (z, x) => place(z, h - 1, x)),
      along(h, (z, y) => place(z, y, 0)),
      along(h, (z, y) => place(z, y, w - 1)),
    ];
    const boxes = new Map<number, number[]>();
    for (const s of sides) for (const r of s) if (r && !boxes.has(r)) boxes.set(r, [nz, 0, h, 0, w, 0]);
    if (boxes.size)
      for (let i = 0; i < region.length; i++) {
        const b = region[i] ? boxes.get(region[i]!) : undefined;
        if (!b) continue;
        const v = [Math.floor(i / w / h), Math.floor(i / w) % h, i % w];
        for (let a = 0; a < 3; a++) {
          b[2 * a] = Math.min(b[2 * a]!, v[a]!);
          b[2 * a + 1] = Math.max(b[2 * a + 1]!, v[a]! + 1);
        }
      }
    const block: LabelBlock = { ...at, lab: new Uint32Array(0) };
    const number = new Map<number, number>();
    for (const [r, b] of boxes) {
      const own = b.map((v, i) => (i % 2 ? Math.min([nz, h, w][i >> 1]!, v + 1) : Math.max(0, v - 1)) + box[i - (i % 2)]!);
      const n = sizeOf(own).reduce((q, v) => q * v, 1);
      const p: Piece = { block, box: own, prob: new Float32Array(n), dist: new Float32Array(n) };
      each(own, box, (i, j) => {
        p.dist[i] = dist[j]!;
        if (region[j] !== r) return;
        p.prob[i] = prob[j]!;
        prob[j] = 0;
      });
      number.set(r, this.pieces.push(p));
    }
    for (const s of sides) for (let i = 0; i < s.length; i++) if (s[i]) s[i] = number.get(s[i]!)!;
    block.lab = this.decode(prob, dist, box);
    this.cores.push({ block, sides });
  }

  /** once all cores are in: their labels, and the objects, numbered 1, 2, … */
  done(): { blocks: LabelBlock[]; objs: Detection[] } {
    const { pieces, cores } = this;
    const up = Uint32Array.from({ length: pieces.length + 1 }, (_, i) => i);
    const root = (i: number): number => {
      while (up[i] !== i) i = up[i] = up[up[i]!]!;
      return i;
    };
    /** the pieces on both sides of a border: `n` places along it on each plane, from ka and kb on */
    const meet = (a: Uint32Array, b: Uint32Array, la: number, lb: number, ka: number, kb: number, n: number): void => {
      for (let z = 0; z * la < a.length; z++)
        for (let k = 0; k < n; k++) {
          const [p, q] = [a[z * la + ka + k]!, b[z * lb + kb + k]!];
          if (p && q) up[Math.max(root(p), root(q))] = Math.min(root(p), root(q));
        }
    };
    for (const { block: a, sides: s } of cores)
      for (const { block: b, sides: t } of cores) {
        const [y, x] = [Math.max(a.y0, b.y0), Math.max(a.x0, b.x0)];
        if (a.y1 === b.y0) meet(s[1]!, t[0]!, a.x1 - a.x0, b.x1 - b.x0, x - a.x0, x - b.x0, Math.min(a.x1, b.x1) - x);
        if (a.x1 === b.x0) meet(s[3]!, t[2]!, a.y1 - a.y0, b.y1 - b.y0, y - a.y0, y - b.y0, Math.min(a.y1, b.y1) - y);
      }
    const regions = new Map<number, Piece[]>();
    pieces.forEach((p, i) => regions.set(root(i + 1), [...(regions.get(root(i + 1)) ?? []), p]));
    for (const list of regions.values()) {
      const box = [0, 1, 2, 3, 4, 5].map((i) =>
        list.reduce((v, p) => (i % 2 ? Math.max(v, p.box[i]!) : Math.min(v, p.box[i]!)), i % 2 ? 0 : Infinity),
      );
      // one voxel around it also where it ends on a border: background, when there is a core on the other side
      for (const { block: c } of cores) {
        if (c.x0 >= box[5]! || c.x1 <= box[4]!) continue;
        if (c.y0 === box[3]) box[3]!++;
        if (c.y1 === box[2]) box[2]!--;
      }
      for (const { block: c } of cores) {
        if (c.y0 >= box[3]! || c.y1 <= box[2]!) continue;
        if (c.x0 === box[5]) box[5]!++;
        if (c.x1 === box[4]) box[4]!--;
      }
      const n = sizeOf(box).reduce((q, v) => q * v, 1);
      const [prob, dist] = [new Float32Array(n), new Float32Array(n)];
      for (const p of list)
        each(p.box, box, (i, j) => {
          dist[j] = p.dist[i]!;
          if (p.prob[i]) prob[j] = p.prob[i]!;
        });
      const lab = this.decode(prob, dist, box);
      for (const p of list) {
        const at = new Uint32Array(p.prob.length);
        each(p.box, box, (i, j) => (at[i] = p.prob[i] ? lab[j]! : 0));
        each(p.box, boxOf(p.block), (i, j) => {
          if (at[i]) p.block.lab[j] = at[i]!;
        });
      }
    }
    return { blocks: cores.map((c) => c.block), objs: this.objs };
  }
}
