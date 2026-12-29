// Many small objects as one annotation (issue #681): the nuclei that a model found, kept as a whole. Each object has a number of its own, as in an
// instance set of the label schema (docs/labels/SCHEMA.md), and all have one provenance record. The voxels are held as runs along x, which
// take far less room than an array: a nucleus is a few runs on each plane. Pure.
import type { Vec3 } from './trace.js';

/** a run is five numbers: z, y and x of its first voxel (of the label grid), how many voxels it has, and the number of its object */
export const RUN = 5;
/** more runs than this are not taken: drawing and saving them would hold the page up */
export const MAX_RUNS = 1_000_000;
/** The chunks that a new set of objects is stored in (z, y, x): few planes, so that a result of a few planes does not take room for 32 */
export const CELL_CHUNKS: Vec3 = [4, 128, 128];
/** room that the objects may take once they are stored and read again: a part of what a label file may take in the page (labelBytes of project.ts) */
export const MAX_CELL_BYTES = 192 * 2 ** 20;

/** one group of objects: an edit of the store holds it in place of voxels (Edit.cells) */
export interface Cells {
  /** `cells-<number of its first object>`: the same before and after saving */
  id: string;
  runs: Uint32Array;
  /** how many objects */
  n: number;
  /** the lowest and the highest number of its objects */
  first: number;
  last: number;
  /** the class of all of them (2: nucleus_soma) */
  cls: number;
  /** of a file: the highest number in its set, the chunks of the set, and the number of the provenance record there */
  top?: number;
  chunks?: Vec3;
  prov_id?: number;
  /** where the strips of the slab lay as they were found (a shape's `params.places`) */
  places?: string;
  /** once saved: the doc_id of that file */
  file?: string;
}
export interface Runs {
  runs: Uint32Array;
  n: number;
}
type Box = readonly [z0: number, z1: number, y0: number, y1: number, x0: number, x1: number];

/** a list of runs that grows */
class Growing {
  list = new Uint32Array(RUN * 1024);
  size = 0;
  add(z: number, y: number, x: number, length: number, id: number): void {
    if (this.size + RUN > this.list.length) {
      const more = new Uint32Array(this.list.length * 2);
      more.set(this.list);
      this.list = more;
    }
    this.list.set([z, y, x, length, id], this.size);
    this.size += RUN;
  }
  get count(): number {
    return this.size / RUN;
  }
  done(): Uint32Array {
    return this.list.slice(0, this.size);
  }
}

/**
 * The runs of a label image over `box`; `plane(z)`: its values on one plane, row by row (0: nothing). The objects are numbered 1, 2, … in the
 * order in which they come. Null: more than `limit` runs.
 */
export function runsOf(plane: (z: number) => ArrayLike<number>, box: Box, limit = MAX_RUNS): Runs | null {
  const [z0, z1, y0, y1, x0, x1] = box;
  const w = x1 - x0;
  const out = new Growing();
  const number = new Map<number, number>();
  for (let z = z0; z < z1; z++) {
    const lab = plane(z);
    for (let y = 0; y < y1 - y0; y++)
      for (let x = 0; x < w;) {
        const v = lab[y * w + x]!;
        const from = x++;
        if (!v) continue;
        while (x < w && lab[y * w + x] === v) x++;
        if (out.count >= limit) return null;
        let id = number.get(v);
        if (!id) number.set(v, (id = number.size + 1));
        out.add(z, y0 + y, x0 + from, x - from, id);
      }
  }
  return { runs: out.done(), n: number.size };
}

/** which voxels are taken, row by row */
class Rows {
  private rows = new Map<string, number[]>();
  add(z: number, y: number, x: number, length: number): void {
    const k = `${z},${y}`;
    const l = this.rows.get(k);
    if (l) l.push(x, x + length);
    else this.rows.set(k, [x, x + length]);
  }
  hits(z: number, y: number, x: number, length: number): boolean {
    const l = this.rows.get(`${z},${y}`);
    if (l) for (let i = 0; i < l.length; i += 2) if (x < l[i + 1]! && l[i]! < x + length) return true;
    return false;
  }
}

/**
 * The same objects on another label grid of the image: `from` and `to` are the voxels of the image that one voxel of each grid takes in (z, y, x),
 * and `shape` is the size of the new grid. A voxel of the new grid belongs to the object at its middle. An object that no middle meets gets the
 * one voxel that its own middle lies in, when that is free; `lost`: how many have none. Null: more than `limit` runs. Numbers stay.
 */
export function fitRuns({ runs, n }: Runs, from: Vec3, to: Vec3, shape: Vec3, limit = MAX_RUNS): (Runs & { lost: number }) | null {
  const at = (i: number, a: 0 | 1 | 2) => Math.min(shape[a], Math.max(0, Math.ceil((i * from[a]) / to[a] - 0.5 - 1e-9)));
  const out = new Growing();
  const seen = new Uint8Array(n + 1);
  const middle = new Float64Array(4 * (n + 1)); // of each object: the sums of z, y and x, and its voxels
  for (let i = 0; i < runs.length; i += RUN) {
    const [z, y, x, length, id] = runs.subarray(i, i + RUN) as unknown as [number, number, number, number, number];
    middle[4 * id]! += (z + 0.5) * length;
    middle[4 * id + 1]! += (y + 0.5) * length;
    middle[4 * id + 2]! += (x + length / 2) * length;
    middle[4 * id + 3]! += length;
    const [xa, xb] = [at(x, 2), at(x + length, 2)];
    if (xa >= xb) continue;
    for (let gz = at(z, 0); gz < at(z + 1, 0); gz++)
      for (let gy = at(y, 1); gy < at(y + 1, 1); gy++) {
        if (out.count >= limit) return null;
        out.add(gz, gy, xa, xb - xa, id);
        seen[id] = 1;
      }
  }
  let lost = 0;
  let rows: Rows | null = null;
  for (let id = 1; id <= n; id++) {
    if (seen[id] || !middle[4 * id + 3]) continue;
    if (!rows) {
      rows = new Rows();
      for (let i = 0; i < out.size; i += RUN) rows.add(out.list[i]!, out.list[i + 1]!, out.list[i + 2]!, out.list[i + 3]!);
    }
    const [z, y, x] = [0, 1, 2].map((a) => {
      const v = Math.floor(((middle[4 * id + a]! / middle[4 * id + 3]!) * from[a]!) / to[a]!);
      return Math.min(shape[a]! - 1, v);
    }) as [number, number, number];
    if (rows.hits(z, y, x, 1) || out.count >= limit) {
      lost++;
      continue;
    }
    rows.add(z, y, x, 1);
    out.add(z, y, x, 1, id);
  }
  return { runs: out.done(), n: n - lost, lost };
}

/** The objects that share no voxel with `others` (runs on the same grid), numbered anew from `first` on; `taken`: how many do, and are left out */
export function freeRuns(runs: Uint32Array, others: readonly Uint32Array[], first = 1): Runs & { taken: number } {
  const rows = new Rows();
  for (const o of others) for (let i = 0; i < o.length; i += RUN) rows.add(o[i]!, o[i + 1]!, o[i + 2]!, o[i + 3]!);
  const taken = new Set<number>();
  if (others.length)
    for (let i = 0; i < runs.length; i += RUN)
      if (!taken.has(runs[i + 4]!) && rows.hits(runs[i]!, runs[i + 1]!, runs[i + 2]!, runs[i + 3]!)) taken.add(runs[i + 4]!);
  const number = new Map<number, number>();
  const out = new Growing();
  for (let i = 0; i < runs.length; i += RUN) {
    const was = runs[i + 4]!;
    if (taken.has(was)) continue;
    let id = number.get(was);
    if (id === undefined) number.set(was, (id = first + number.size));
    out.add(runs[i]!, runs[i + 1]!, runs[i + 2]!, runs[i + 3]!, id);
  }
  return { runs: out.done(), n: number.size, taken: taken.size };
}

/** Write the objects into `out`, the voxels of [x0, x1) x [y0, y1) x [z0, z1), x fastest */
export function paintRuns(
  runs: Uint32Array,
  out: Uint32Array,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
): void {
  const w = x1 - x0;
  for (let i = 0; i < runs.length; i += RUN) {
    const z = runs[i]!;
    const y = runs[i + 1]!;
    if (z < z0 || z >= z1 || y < y0 || y >= y1) continue;
    const from = Math.max(x0, runs[i + 2]!);
    const to = Math.min(x1, runs[i + 2]! + runs[i + 3]!);
    const row = ((z - z0) * (y1 - y0) + (y - y0)) * w - x0;
    if (from < to) out.fill(runs[i + 4]!, row + from, row + to);
  }
}

/** The box around the objects, [z0, z1, y0, y1, x0, x1], or null when there are none */
export function boxOfRuns(runs: Uint32Array): [number, number, number, number, number, number] | null {
  if (!runs.length) return null;
  const b: [number, number, number, number, number, number] = [Infinity, 0, Infinity, 0, Infinity, 0];
  for (let i = 0; i < runs.length; i += RUN) {
    b[0] = Math.min(b[0], runs[i]!);
    b[1] = Math.max(b[1], runs[i]! + 1);
    b[2] = Math.min(b[2], runs[i + 1]!);
    b[3] = Math.max(b[3], runs[i + 1]! + 1);
    b[4] = Math.min(b[4], runs[i + 2]!);
    b[5] = Math.max(b[5], runs[i + 2]! + runs[i + 3]!);
  }
  return b;
}

/** The bytes of the stored chunks that these objects touch: 4 for each voxel of a chunk (label_bytes of allineate.labels) */
export function bytesOfRuns(lists: readonly Uint32Array[], shape: Vec3, chunks: Vec3 = CELL_CHUNKS): number {
  const seen = new Set<string>();
  let bytes = 0;
  for (const runs of lists)
    for (let i = 0; i < runs.length; i += RUN) {
      const cz = Math.floor(runs[i]! / chunks[0]);
      const cy = Math.floor(runs[i + 1]! / chunks[1]);
      const end = Math.floor((runs[i + 2]! + runs[i + 3]! - 1) / chunks[2]);
      for (let cx = Math.floor(runs[i + 2]! / chunks[2]); cx <= end; cx++) {
        const k = `${cz},${cy},${cx}`;
        if (seen.has(k)) continue;
        seen.add(k);
        bytes += 4 * [cz, cy, cx].reduce((v, c, a) => v * Math.min(chunks[a]!, shape[a]! - c * chunks[a]!), 1);
      }
    }
  return bytes;
}

const NAMES: Record<number, string> = { 1: 'Marked as no nuclei', 2: 'Nuclei', 254: 'Not known', 255: 'Left out' };
/** "Nuclei: 1,234" */
export const cellsName = (c: { cls: number; n: number }): string => `${NAMES[c.cls] ?? 'Objects'}: ${c.n.toLocaleString('en-US')}`;
