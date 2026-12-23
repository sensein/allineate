/**
 * Joining the strips of a slab (issue #295): where each strip is shown, and which of two strips is shown where they overlap.
 *
 * Places. The archive states where every strip lies. For many slabs it leaves out that the stage moves a little sideways and in
 * depth from strip to strip, or states it wrongly. `demo/joins.json` holds what was measured at each seam: `add`, the voxels
 * (level 0; z, y, x) to add to the lower strip's stated place, relative to the upper one.
 *
 * There are three places for a voxel of a strip, all in level-0 voxels (z, y, x) of the slab, from the slab's origin:
 *  - stated: as the archive puts it (what the page showed before, and still shows with the corrections off);
 *  - true:   stated + the steps of all seams above it. Later strips lie up to 0.6 mm from where they are stated;
 *  - page:   what the page shows with the corrections on. The middle half of every strip stays at its stated place, and the
 *            correction is spread over the quarter on each side. At a seam both strips then show the same tissue at the same
 *            place, and nothing moves by more than half a step. In return the slab as a whole keeps the small slant (about 0.4
 *            degrees) of the stated places. Leaving the middle alone also keeps reads as they were: a moved row can need the
 *            next chunk of the archive as well.
 * `voxelAt`, `pageOf`, `trueOf` and `statedOf` convert between them. No value is interpolated: whole voxels are moved, row by row.
 *
 * Which strip: rows above the cut show the upper strip, rows below it the lower one; `BLEND_UM` around the cut they are mixed.
 *
 * Brightness: the same tissue can be brighter in one of the two strips. Both are brought to the mean of the two at the cut, and
 * the change fades out over `FADE_UM`. The table holds the difference for the stored values and for even illumination.
 */

/** rows (um) on both sides of a cut over which one strip passes into the other */
export const BLEND_UM = 30;
/** part of the way from the middle of one strip to the middle of the next over which the correction is spread, around the seam */
export const SPREAD = 0.5;
/** distance (um) from a cut over which the change of brightness fades out */
export const FADE_UM = 800;

export type Vec3 = [number, number, number];

/**
 * One seam of `joins.json`: strip numbers of the upper and the lower strip, `add` (z, y, x), the cut as a row of the upper
 * strip, how the place is known (1 measured here, 2 the usual step of this image, which is constant there, 0 not known: as stated),
 * and the log of the brightness of the lower strip against the upper one at the cut, for stored values and for even illumination.
 */
export type SeamRow = [number, number, number, number, number, number, 0 | 1 | 2, number, number];

/** A strip as the page has it: its number, stated place in the slab and size, both in level-0 voxels (z, y, x). */
export interface JoinStrip {
  id: string;
  chunk: number;
  at: Vec3;
  shape: Vec3;
}

interface Seam {
  add: Vec3;
  /** row of the slab where the lower strip takes over */
  cut: number;
  how: number;
  /** log brightness, lower against upper strip: stored values, even illumination */
  light: [number, number];
}

const at = (a: ArrayLike<number>, i: number): number => a[i]!;

export class StripJoin {
  readonly strips: readonly JoinStrip[];
  /** seams[i]: between strips i and i + 1 */
  readonly seams: readonly Seam[];
  /** middle row of each strip, in the slab */
  private readonly mid: number[];
  /** what the true place of a strip adds to its stated one */
  private readonly sum: Vec3[];
  /** half width of the blend in rows */
  private readonly half: number;
  private readonly fade: number;

  /** `strips` from top to bottom; `rows`: the seams of this image, in any order. A seam without a row is left as stated. */
  constructor(strips: readonly JoinStrip[], rows: readonly SeamRow[], voxelY_um: number) {
    this.strips = strips;
    this.half = BLEND_UM / voxelY_um;
    this.fade = FADE_UM / voxelY_um;
    this.mid = strips.map((s) => s.at[1] + s.shape[1] / 2);
    this.sum = [[0, 0, 0]];
    const seams: Seam[] = [];
    for (let i = 0; i + 1 < strips.length; i++) {
      const a = strips[i]!;
      const b = strips[i + 1]!;
      const r = rows.find((q) => q[0] === a.chunk && q[1] === b.chunk);
      const add: Vec3 = r ? [r[2], r[3], r[4]] : [0, 0, 0];
      // without a row: the middle of the overlap
      const row = r ? r[5] : (b.at[1] - a.at[1] + a.shape[1]) / 2;
      const y = a.at[1] + row;
      // the upper strip's rows below its middle are moved up by their share of the step
      const t = this.part((y - at(this.mid, i)) / (at(this.mid, i + 1) - at(this.mid, i)));
      seams.push({ add, cut: y - add[1] * t, how: r ? r[6] : 0, light: r ? [r[7], r[8]] : [0, 0] });
      const s = this.sum[i]!;
      this.sum.push([s[0] + add[0], s[1] + add[1], s[2] + add[2]]);
    }
    this.seams = seams;
  }

  /** share of a step (0 to 1) done at a place between the middles of two strips (0 to 1) */
  private part(t: number): number {
    return Math.min(1, Math.max(0, (t - 0.5) / SPREAD + 0.5));
  }

  /** What the page adds to the stated place of strip `i` at row `y` of the slab (not rounded). */
  private moved(i: number, y: number): Vec3 {
    const m = at(this.mid, i);
    const up = y < m;
    const s = this.seams[up ? i - 1 : i];
    if (!s) return [0, 0, 0];
    const gap = up ? m - at(this.mid, i - 1) : at(this.mid, i + 1) - m;
    // 0 in the middle half of the strip, 1/2 halfway to the neighbor above, -1/2 halfway to the one below
    const t = this.part(Math.abs(m - y) / gap) * (up ? 1 : -1);
    return [s.add[0] * t, s.add[1] * t, s.add[2] * t];
  }

  /**
   * Whole voxels of level `l` between the slab and strip `i` at row `y` of that level: strip voxel = slab voxel - shift. Every
   * level rounds the same place, so levels differ by at most half a voxel of the coarser one.
   */
  shift(i: number, l: number, y: number): Vec3 {
    const f = 2 ** l;
    const d = this.moved(i, (y + 0.5) * f);
    const a = this.strips[i]!.at;
    return [Math.round((a[0] + d[0]) / f), Math.round((a[1] + d[1]) / f), Math.round((a[2] + d[2]) / f)];
  }

  /** The share (0 to 1) of strip `i` in the picture at row `y` of level `l`; the shares of all strips sum to 1. */
  share(i: number, l: number, y: number): number {
    const row = (y + 0.5) * 2 ** l;
    const up = (s: Seam | undefined, none: number): number => {
      if (!s) return none;
      const t = Math.min(1, Math.max(0, (row - s.cut) / (2 * this.half) + 0.5));
      return t * t * (3 - 2 * t);
    };
    return Math.min(up(this.seams[i - 1], 1), 1 - up(this.seams[i], 0));
  }

  /** What the counts of strip `i` are multiplied with at row `y` of level `l`, so that its brightness meets its neighbors' at the cuts. */
  gain(i: number, l: number, y: number, even: boolean): number {
    const row = (y + 0.5) * 2 ** l;
    const part = (s: Seam | undefined): number =>
      s ? (s.light[even ? 1 : 0] / 2) * Math.max(0, 1 - Math.abs(row - s.cut) / this.fade) : 0;
    return Math.exp(part(this.seams[i]) - part(this.seams[i - 1]));
  }

  /** The strip shown at row `y` of level `l`: the one with the larger share. */
  stripAt(l: number, y: number): number {
    let best = 0;
    for (let i = 1; i < this.strips.length; i++) if (this.share(i, l, y) > this.share(best, l, y)) best = i;
    return best;
  }

  /** A level-0 voxel of the page (z, y, x) -> the strip on screen there and the voxel of that strip as stored (may lie outside it). */
  voxelAt(page: Vec3): { strip: number; id: string; chunk: number; voxel: Vec3 } {
    const strip = this.stripAt(0, page[1]);
    const s = this.shift(strip, 0, page[1]);
    const { id, chunk } = this.strips[strip]!;
    return { strip, id, chunk, voxel: [page[0] - s[0], page[1] - s[1], page[2] - s[2]] };
  }

  /** A stored voxel of strip `i` -> its place on the page. The nearest row, where a row is left out or shown twice. */
  pageOf(i: number, voxel: Vec3): Vec3 {
    const a = this.strips[i]!.at;
    // near the answer the shift changes by at most one row, so a few looks around the first guess find it
    let y = Math.round(voxel[1] + a[1]);
    for (let k = 0; k < 4; k++) y = voxel[1] + this.shift(i, 0, y)[1];
    let best = y;
    let off = Infinity;
    for (const q of [y, y - 1, y + 1, y - 2, y + 2]) {
      const d = Math.abs(q - this.shift(i, 0, q)[1] - voxel[1]);
      if (d < off) [best, off] = [q, d];
    }
    const s = this.shift(i, 0, best);
    return [voxel[0] + s[0], best, voxel[2] + s[2]];
  }

  /** A stored voxel of strip `i` -> where the archive states it. */
  statedOf(i: number, voxel: Vec3): Vec3 {
    const a = this.strips[i]!.at;
    return [voxel[0] + a[0], voxel[1] + a[1], voxel[2] + a[2]];
  }

  /** A stored voxel of strip `i` -> its true place in the slab, as measured (the first strip stays where it is stated). */
  trueOf(i: number, voxel: Vec3): Vec3 {
    const p = this.statedOf(i, voxel);
    const s = this.sum[i]!;
    return [p[0] + s[0], p[1] + s[1], p[2] + s[2]];
  }

  /** Seams whose place is not known: the strips are joined where the archive states them. As pairs of strip numbers. */
  get unknown(): [number, number][] {
    return this.seams.flatMap((s, i): [number, number][] => (s.how ? [] : [[this.strips[i]!.chunk, this.strips[i + 1]!.chunk]]));
  }
  /** The largest move of anything on the page against its stated place, in level-0 voxels per axis. */
  get largest(): Vec3 {
    return [0, 1, 2].map((a) => Math.max(0, ...this.seams.map((s) => Math.abs(at(s.add, a)) / 2))) as Vec3;
  }
}

/** `demo/joins.json`: the seams of every image, by `sub/session/sample/stain`. */
export interface JoinTable {
  v: 1;
  joins: Record<string, SeamRow[]>;
}

/** The part of the page's list of strips (assets.json) that names an image */
export interface JoinAsset {
  zarr: string;
  sub: string;
  session: string;
  sample: string;
  stain: string;
  chunk: number;
}

/** What a slab (demo/zarr.js) tells of its strips */
export interface SlabStrips {
  ids: readonly string[];
  members: readonly { levels: readonly { tr: readonly number[]; sp: readonly number[]; shape: readonly number[] }[] }[];
}

/** The join of a slab, or null when the table holds nothing for its image: then the page shows the strips as before. */
export function joinOf(slab: SlabStrips, table: JoinTable, assets: readonly JoinAsset[]): StripJoin | null {
  if (table.v !== 1) throw new Error(`joins.json: unknown version ${String(table.v)}`);
  const rows = slab.ids.map((id) => assets.find((a) => a.zarr === id));
  const first = rows[0];
  if (!first || rows.some((r) => !r) || slab.members.length < 2) return null;
  const seams = table.joins[[first.sub, first.session, first.sample, first.stain].join('/')];
  if (!seams) return null;
  const org = [0, 1, 2].map((a) => Math.min(...slab.members.map((m) => at(m.levels[0]!.tr, a))));
  const sp = slab.members[0]!.levels[0]!.sp;
  const strips = slab.members.map((m, i): JoinStrip => {
    const L = m.levels[0]!;
    return {
      id: slab.ids[i]!,
      chunk: rows[i]!.chunk,
      at: [0, 1, 2].map((a) => (at(L.tr, a) - at(org, a)) / at(sp, a)) as Vec3,
      shape: [...L.shape] as Vec3,
    };
  });
  // strips that do not overlap their neighbor by a usual amount have no cut to speak of: such a slab stays as it was
  for (let i = 0; i + 1 < strips.length; i++) {
    const step = strips[i + 1]!.at[1] - strips[i]!.at[1];
    if (step <= strips[i]!.shape[1] / 2 || strips[i + 1]!.shape[1] <= strips[i]!.shape[1] / 2) return null;
  }
  return new StripJoin(strips, seams, at(sp, 1));
}

/** Reads `joins.json` once; a failed read is tried again at the next request. */
export class Joins {
  private table: Promise<JoinTable> | null = null;
  constructor(
    private readonly base: string,
    private readonly assets: () => Promise<readonly JoinAsset[]>,
  ) {}
  private read(): Promise<JoinTable> {
    this.table ??= fetch(new URL('joins.json', this.base), { signal: AbortSignal.timeout(15e3) }).then((r) => {
      if (!r.ok) throw new Error(`joins.json: HTTP ${r.status}`);
      return r.json() as Promise<JoinTable>;
    });
    this.table.catch(() => (this.table = null));
    return this.table;
  }
  async of(slab: SlabStrips): Promise<StripJoin | null> {
    return joinOf(slab, await this.read(), await this.assets());
  }
}
