/**
 * Joining the strips of a slab (issue #295): where each strip is shown, and which of two strips is shown where they overlap.
 *
 * Places. The archive states where every strip lies. For many slabs it leaves out that the stage moves a little sideways and in
 * depth from strip to strip, or states it wrongly. `packages/app/site/joins.json` holds what was measured, for all stains of an acquisition
 * together: at the seams of each stain, and by finding the same strip of one stain in the others.
 *
 * There are three places for a voxel of a strip:
 *  - stated: as the archive puts it (what the page showed before, and still shows with the corrections off);
 *  - true:   as measured, in um. Later strips lie up to 0.6 mm from where they are stated;
 *  - page:   what the page shows with the corrections on. Page and true place differ by one function of y, `warp`, that all
 *            stains of an acquisition share: so tissue that lies together in two stains does so on the page, and at a seam both
 *            strips show the same tissue. The middle of every strip of one stain stays at its stated place, unless that is plainly
 *            wrong. The correction is spread over the quarter of a strip on each side of a seam, or evenly where rows have to be
 *            left out or shown twice for it. In return the slab keeps the small slant (about 0.4 degrees) of the stated places.
 * `voxelAt`, `pageOf`, `trueOf` and `statedOf` convert between them (in Python: allineate.places). No value is interpolated: whole
 * voxels are moved, row by row.
 *
 * A file can carry its corrected place itself (issue #242). Then that place is used, and nothing is added to it.
 *
 * Where nothing could be measured, a strip follows the one above it by the stated step (`unknown`). A strip that the table does not
 * know stays as stated, below the others (`left`).
 *
 * Which strip: rows above the cut show the upper strip, rows below it the lower one; `BLEND_UM` around the cut they are mixed.
 *
 * Brightness: the same tissue can be brighter in one of the two strips. Both are brought to the mean of the two at the cut, and
 * the change fades out over `FADE_UM`. The table holds the difference for the stored values and for even illumination.
 * Mixing and brightness are for the eye. Models and Python read the sharper strip's own values (Slab.joined, `own`).
 */

/** rows (um) on both sides of a cut over which one strip passes into the other */
export const BLEND_UM = 30;
/** part of the way from the middle of one strip to the middle of the next over which the correction is spread, around the seam */
export const SPREAD = 0.5;
/** from this change of size along y on, the correction is spread evenly: more rows in one place would show */
export const EVEN_FROM = 0.01;
/** distance (um) from a cut over which the change of brightness fades out */
export const FADE_UM = 800;

export type Vec3 = [number, number, number];

/** A knot of the warp: page y (um), then what to add to a page place to get the true one (um; z, y, x) */
export type KnotRow = [number, number, number, number];
/** A strip: its number, the true place of its first voxel (um; z, y, x), and its voxel height (um) where that is not the stain's */
export type StripRow = [number, number, number, number, number?];
/**
 * A seam: numbers of the upper and the lower strip, the cut as a row of the upper one, how it is known (1 measured in this stain
 * or through another one, 2 the usual step, 0 not known: the stated step), and the log of the brightness of the lower
 * strip against the upper one at the cut, for stored values and for even illumination.
 */
export type SeamRow = [number, number, number, 0 | 1 | 2, number, number];

/** One stain of an acquisition in `joins.json` */
export interface StainRow {
  /** height of a voxel along y (um) with which this stain lies on the others. The page keeps the stated one for its scale. */
  h: number;
  /** the image is turned a little against the other stains: its strips then do not meet exactly */
  turned?: true;
  /** strips that hold a copy of another stain, and which one: not shown */
  copies?: [number, string][];
  strips: StripRow[];
  seams: SeamRow[];
  /** upper strips of the seams where the brightness was not measured: too little tissue, or not the same tissue in both strips */
  unlit?: number[];
}

/** One acquisition in `joins.json` */
export interface SlabRow {
  /** the stain whose stated places the page keeps, at the middles of its strips; without it the page has the true places */
  from?: string;
  /** what the whole page is moved down (y, um) against those places */
  down?: number;
  knots: KnotRow[];
  stains: Record<string, StainRow>;
}

/** `packages/app/site/joins.json`: every acquisition, by `sub/session/sample`. */
export interface JoinTable {
  v: 2;
  /** version of the places: shapes and links made at another one may lie beside the tissue */
  places: string;
  slabs: Record<string, SlabRow>;
}

/** A strip as the page has it: its number, stated place (um; z, y, x) and size in level-0 voxels. */
export interface JoinStrip {
  id: string;
  chunk: number;
  um: Vec3;
  shape: Vec3;
  /** the place that its file carries, which is used and not the table's */
  placed?: PlacedByFile;
}
/**
 * The corrected place that a strip's file carries (issue #242): of its first voxel (um; z, y, x), and its voxel height (um). `filled`: the
 * file has room for camera images that were missing, so it starts elsewhere along x than the file that the table was made from.
 */
export interface PlacedByFile {
  at: readonly number[];
  h: number;
  filled: boolean;
}
/** from this difference on (um), the place of a file is another one than the table's: the table is rounded to 0.1 um */
const OTHER_UM = 1;

interface Seam {
  /** row of the slab where the lower strip takes over */
  cut: number;
  how: number;
  /** log brightness, lower against upper strip: stored values, even illumination */
  light: [number, number];
}
interface Placed {
  /** position in `strips` */
  i: number;
  at: Vec3;
  /** voxel height (um) */
  h: number;
}

const at = (a: ArrayLike<number>, i: number): number => a[i]!;
const clip = (t: number): number => Math.min(1, Math.max(0, t));

/** What to add to a page place at the page y `y` (um) to get the true one (um; z, y, x), from the knots of a slab. */
export function slabWarp(K: readonly KnotRow[], y: number): Vec3 {
  let i = 0;
  while (i + 1 < K.length && K[i + 1]![0] <= y) i++;
  const a = K[i]!;
  const b = K[i + 1];
  if (!b || y <= a[0]) return [a[1], a[2], a[3]];
  const t = (y - a[0]) / (b[0] - a[0]);
  const near = clip((t - 0.5) / SPREAD + 0.5);
  const ty = Math.abs(b[2] - a[2]) > EVEN_FROM * (b[0] - a[0]) ? t : near;
  return [a[1] + (b[1] - a[1]) * near, a[2] + (b[2] - a[2]) * ty, a[3] + (b[3] - a[3]) * near];
}

export class StripJoin {
  /** the strips of the slab, in its order */
  readonly strips: readonly JoinStrip[];
  /** strips with a known place, as positions in `strips`, from top to bottom */
  readonly order: readonly number[];
  /** seams[k]: between order[k] and order[k + 1] */
  readonly seams: readonly Seam[];
  /**
   * strips whose files carry another place than the page showed them at before, from the table or, without a row there, as stated; and how far
   * from it the tissue is now, at most (um). Not along x where the file has room for missing images, since it starts elsewhere then
   */
  readonly other: { id: string; chunk: number; um: number }[] = [];
  private readonly org: Vec3;
  /** true places by position in `strips`; null: as stated, below the others */
  private readonly places: (Placed | null)[];
  private readonly half: number;
  private readonly fade: number;

  constructor(
    strips: readonly JoinStrip[],
    private readonly knots: readonly KnotRow[],
    private readonly stain: StainRow,
    /** stated voxel size of level 0 (um; z, y, x) */
    private readonly sp: Vec3,
    /** version of the places */
    readonly version = '',
    /** the slab's first voxel as stated (um; z, y, x), where that is not the first of `strips` */
    org?: Vec3,
  ) {
    this.strips = strips;
    this.half = BLEND_UM / sp[1];
    this.fade = FADE_UM / sp[1];
    this.org = org ?? ([0, 1, 2].map((a) => Math.min(...strips.map((s) => at(s.um, a)))) as Vec3);
    this.places = strips.map((s, i) => {
      const r = stain.strips.find((q) => q[0] === s.chunk);
      // a file with its own correction says where it lies; the table's place, which is the same correction, is not added
      if (s.placed) {
        const { at: own, h, filled } = s.placed;
        // without a row it lay as stated on the page, without the warp: compared at its first, middle, and last row, where it is furthest off
        const rows = r ? [0] : [0, s.shape[1] / 2, s.shape[1]];
        const ways = rows.map((n) => {
          const w = this.warp(this.pageY(at(own, 1) + n * h));
          const had = r ? r.slice(1, 4) : s.um.map((v, a) => v + w[a]! + (a === 1 ? n * (sp[1] - h) : 0));
          return own.map((v, a) => (filled && a === 2 ? 0 : v - had[a]!));
        });
        const off = ways.reduce((a, b) => (Math.hypot(...b) > Math.hypot(...a) ? b : a));
        if (off.some((v) => Math.abs(v) > OTHER_UM)) this.other.push({ id: s.id, chunk: s.chunk, um: Math.hypot(...off) });
        return { i, at: [...own] as Vec3, h };
      }
      return r ? { i, at: [r[1], r[2], r[3]], h: r[4] ?? stain.h } : null;
    });
    const top = this.places.filter((p): p is Placed => !!p).sort((a, b) => a.at[1] - b.at[1]);
    this.order = top.map((p) => p.i);
    this.seams = top.slice(1).map((b, k) => {
      const a = top[k]!;
      const [ca, cb] = [strips[a.i]!, strips[b.i]!];
      const r = stain.seams.find((q) => q[0] === ca.chunk && q[1] === cb.chunk);
      // without a row: the middle of the overlap, or of the gap
      const y = r ? a.at[1] + r[2] * a.h : (a.at[1] + ca.shape[1] * a.h + b.at[1]) / 2;
      return { cut: (this.pageY(y) - this.org[1]) / sp[1], how: r ? r[3] : 0, light: r ? [r[4], r[5]] : [0, 0] };
    });
  }

  /** What to add to a page place at the page y `y` (um) to get the true one (um; z, y, x). The same for all stains. */
  warp(y: number): Vec3 {
    return slabWarp(this.knots, y);
  }
  /** the page y (um) that shows the true y `t` (um) */
  private pageY(t: number): number {
    let y = t - this.warp(t)[1];
    for (let k = 0; k < 30; k++) {
      const d = y + this.warp(y)[1] - t;
      if (Math.abs(d) < 1e-3) break;
      y -= d;
    }
    return y;
  }

  /**
   * Whole voxels of level `l` between the slab and strip `i` at row `y` of that level: strip voxel = slab voxel - shift. Every
   * level rounds the same place, so levels differ by at most half a voxel of the coarser one.
   */
  shift(i: number, l: number, y: number): Vec3 {
    const f = 2 ** l;
    const [sz, sy, sx] = this.sp;
    const p = this.places[i];
    if (!p) return at3((a) => Math.round((at(this.strips[i]!.um, a) - at(this.org, a)) / at(this.sp, a) / f));
    const Y = this.org[1] + (y + 0.5) * f * sy;
    const w = this.warp(Y);
    return [
      Math.round((p.at[0] - w[0] - this.org[0]) / sz / f),
      y - Math.floor((Y + w[1] - p.at[1]) / p.h / f + 1e-6),
      Math.round((p.at[2] - w[2] - this.org[2]) / sx / f),
    ];
  }

  /** The share (0 to 1) of strip `i` in the picture at row `y` of level `l`; the shares of all strips sum to 1. */
  share(i: number, l: number, y: number): number {
    const k = this.order.indexOf(i);
    if (k < 0) return 0;
    const row = (y + 0.5) * 2 ** l;
    const up = (s: Seam | undefined, none: number): number => {
      if (!s) return none;
      const t = clip((row - s.cut) / (2 * this.half) + 0.5);
      return t * t * (3 - 2 * t);
    };
    return Math.min(up(this.seams[k - 1], 1), 1 - up(this.seams[k], 0));
  }

  /** What the counts of strip `i` are multiplied with at row `y` of level `l`, so that its brightness meets its neighbors' at the cuts. */
  gain(i: number, l: number, y: number, even: boolean): number {
    const k = this.order.indexOf(i);
    if (k < 0) return 1;
    const row = (y + 0.5) * 2 ** l;
    const part = (s: Seam | undefined): number =>
      s ? (s.light[even ? 1 : 0] / 2) * Math.max(0, 1 - Math.abs(row - s.cut) / this.fade) : 0;
    return Math.exp(part(this.seams[k]) - part(this.seams[k - 1]));
  }

  /** The first voxel after the strips with a known place, per axis at level 0: corrected places can end after the stated ones. */
  get end(): Vec3 {
    const end: Vec3 = [0, 0, 0];
    for (const i of this.order) {
      const { shape } = this.strips[i]!;
      const p = this.places[i]!;
      const rows = Math.ceil((this.pageY(p.at[1] + shape[1] * p.h) - this.org[1]) / this.sp[1]);
      const at0 = this.shift(i, 0, Math.max(0, rows - shape[1]));
      const at1 = this.shift(i, 0, rows - 1);
      [Math.max(at0[0], at1[0]) + shape[0], rows, Math.max(at0[2], at1[2]) + shape[2]].forEach(
        (v, a) => (end[a as 0 | 1 | 2] = Math.max(end[a]!, v)),
      );
    }
    return end;
  }

  /**
   * From where to where the strips reach at level `l`, per axis, in voxels of the page: all of every strip, also what lies before the
   * first voxel of the page (then it is negative), and rows that another strip covers.
   */
  reach(l: number): { from: Vec3; to: Vec3 } {
    const f = 2 ** l;
    const from: Vec3 = [0, 0, 0];
    const to: Vec3 = [0, 0, 0];
    this.strips.forEach((s, i) => {
      const n = at3((a) => Math.ceil(at(s.shape, a) / f));
      const p = this.places[i];
      const row = (y: number) => (y - this.org[1]) / this.sp[1] / f;
      const y0 = p ? Math.floor(row(this.pageY(p.at[1]))) : this.shift(i, l, 0)[1];
      const y1 = p ? Math.ceil(row(this.pageY(p.at[1] + s.shape[1] * p.h))) : y0 + n[1];
      // sideways and in depth the warp is flat or runs one way between two knots, so its ends are at the knots
      const knots = p ? this.knots.flatMap((k) => [Math.floor(row(k[0])) - 1, Math.floor(row(k[0])), Math.floor(row(k[0])) + 1]) : [];
      for (const y of [y0, y1 - 1, ...knots.filter((q) => q > y0 && q < y1 - 1)]) {
        const d = this.shift(i, l, y);
        for (const a of [0, 2] as const) {
          from[a] = Math.min(from[a], d[a]);
          to[a] = Math.max(to[a], d[a] + n[a]);
        }
      }
      from[1] = Math.min(from[1], y0);
      to[1] = Math.max(to[1], y1);
    });
    return { from, to };
  }

  /** The strip shown at row `y` of level `l`: the one with the larger share. */
  stripAt(l: number, y: number): number {
    let best = this.order[0]!;
    for (const i of this.order) if (this.share(i, l, y) > this.share(best, l, y)) best = i;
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
    const p = this.places[i];
    if (!p) return at3((a) => at(voxel, a) + this.shift(i, 0, 0)[a]!);
    const y = Math.floor((this.pageY(p.at[1] + (voxel[1] + 0.5) * p.h) - this.org[1]) / this.sp[1] + 1e-6);
    const s = this.shift(i, 0, y);
    return [voxel[0] + s[0], y, voxel[2] + s[2]];
  }

  /** A stored voxel of strip `i` -> where the archive states it: voxel of the slab. */
  statedOf(i: number, voxel: Vec3): Vec3 {
    return at3((a) => at(voxel, a) + (at(this.strips[i]!.um, a) - at(this.org, a)) / at(this.sp, a));
  }

  /** The center of a stored voxel of strip `i` -> its true place as measured (um; z, y, x); null if that is not known. */
  trueOf(i: number, voxel: Vec3): Vec3 | null {
    const p = this.places[i];
    const size = [this.sp[0], p?.h ?? 0, this.sp[2]];
    return p ? at3((a) => at(p.at, a) + (at(voxel, a) + 0.5) * at(size, a)) : null;
  }

  /** Seams that could not be measured, as pairs of strip numbers. */
  get unknown(): [number, number][] {
    const n = (i: number) => this.strips[i]!.chunk;
    const gap = (a: number, b: number) => this.copies.some(([c]) => c > Math.min(a, b) && c < Math.max(a, b));
    return this.seams
      .map((s, k): [number, number, number] => [s.how, n(this.order[k]!), n(this.order[k + 1]!)])
      .filter(([how, a, b]) => !how && !gap(a, b))
      .map(([, a, b]) => [a, b]);
  }
  /** Strips that hold a copy of another stain, and which one. They are not shown. */
  get copies(): readonly [number, string][] {
    return this.stain.copies ?? [];
  }
  /** Numbers of the strips whose place is not known: shown as stated, only where no other strip has data. */
  get left(): number[] {
    return this.strips.filter((_, i) => !this.places[i]).map((s) => s.chunk);
  }
  /** what the page says of a stain beside its places */
  get turned(): boolean {
    return !!this.stain.turned;
  }
  /** voxel height (um) as stated, and as used for the places */
  get height(): [number, number] {
    return [this.sp[1], this.stain.h];
  }
  /** The largest move of anything on screen against its stated place (um; z, y, x). Strips in `far` are not counted. */
  get largest(): Vec3 {
    return this.moves().most;
  }
  /** Numbers of the strips that the archive states more than half a strip from their place along y: at another strip's place. */
  get far(): number[] {
    return this.moves().far;
  }
  private moves(): { most: Vec3; far: number[] } {
    const most: Vec3 = [0, 0, 0];
    const far: number[] = [];
    for (const i of this.order) {
      const { um, shape } = this.strips[i]!;
      const k = this.order.indexOf(i);
      const rows = [this.seams[k - 1]?.cut ?? 0, this.seams[k]?.cut ?? Infinity];
      for (let v = 0; v <= shape[1]; v += 16) {
        const p = this.pageOf(i, [0, v, 0]);
        if (p[1] < rows[0]! || p[1] > rows[1]!) continue;
        const d = [0, 1, 2].map((a) => Math.abs(at(this.org, a) + at(p, a) * at(this.sp, a) - at(um, a) - (a === 1 ? v * this.sp[1] : 0)));
        if (d[1]! > (shape[1] * this.sp[1]) / 2) {
          far.push(this.strips[i]!.chunk);
          break;
        }
        d.forEach((q, a) => (most[a as 0 | 1 | 2] = Math.max(at(most, a), q)));
      }
    }
    return { most, far };
  }
  /** The largest change of size along y, as a share: where it is above 0, rows are left out or shown twice. */
  get stretch(): number {
    let most = Math.abs(this.sp[1] / this.stain.h - 1);
    this.knots.slice(0, -1).forEach((a, k) => {
      const b = this.knots[k + 1]!;
      const s = (b[2] - a[2]) / (b[0] - a[0]);
      most = Math.max(most, Math.abs((1 + (Math.abs(s) > EVEN_FROM ? s : s / SPREAD)) * (this.sp[1] / this.stain.h) - 1));
    });
    return most;
  }
}
const at3 = (f: (a: 0 | 1 | 2) => number): Vec3 => [f(0), f(1), f(2)];

/** The part of the page's list of strips (packages/app/src/dandi-files.ts) that names an image */
export interface JoinAsset {
  zarr: string;
  sub: string;
  session: string;
  sample: string;
  stain: string;
  chunk: number;
}

/** What a slab (packages/app/site/zarr.js) tells of its strips */
export interface SlabStrips {
  ids: readonly string[];
  members: readonly StripLevels[];
  /** strips that the slab leaves out because they lie over another one as stated: shown when the table knows their place */
  dropped?: readonly string[];
  spare?: readonly StripLevels[];
}
interface StripLevels {
  placed?: PlacedByFile;
  levels: readonly { tr: readonly number[]; sp: readonly number[]; shape: readonly number[] }[];
}

const isNumbers = (r: unknown, n: number): r is number[] =>
  Array.isArray(r) && r.length === n && r.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e7);

/** The table of `joins.json`, or an error that says what is wrong with it. An entry is checked when it is used. */
export function checkJoins(t: unknown): JoinTable {
  const o = (t && typeof t === 'object' ? t : {}) as Partial<JoinTable>;
  if (o.v !== 2) throw new Error(`joins.json: version ${String(o.v)}, this page reads version 2`);
  if (typeof o.places !== 'string' || !o.places) throw new Error('joins.json: no version of the places');
  if (!o.slabs || typeof o.slabs !== 'object') throw new Error('joins.json: no slabs');
  return o as JoinTable;
}

/** What is wrong with the entry of a stain, or null */
function faultOf(knots: unknown, s: StainRow): string | null {
  if (!Array.isArray(knots) || !knots.length || !knots.every((k) => isNumbers(k, 4))) return 'knots';
  if (knots.some((k: number[], i) => i && k[0]! <= (knots as number[][])[i - 1]![0]!)) return 'order of the knots';
  if (!(s.h > 1 && s.h < 10)) return 'voxel height';
  if (!Array.isArray(s.strips) || !s.strips.every((r) => isNumbers(r, 4) || (isNumbers(r, 5) && r[4]! > 1 && r[4]! < 10))) return 'strips';
  if (new Set(s.strips.map((r) => r[0])).size < s.strips.length) return 'a strip twice';
  if (!(s.copies ?? []).every((r) => Array.isArray(r) && isNumbers([r[0]], 1) && /^\w{1,20}$/.test(r[1]))) return 'copies';
  if (!Array.isArray(s.seams) || !s.seams.every((r) => isNumbers(r, 6) && Math.abs(r[4]) < 3 && Math.abs(r[5]) < 3)) return 'seams';
  return null;
}

/** The join of a slab, or null when the table holds nothing for its image: then the page shows the strips as stated. */
export function joinOf(slab: SlabStrips, table: JoinTable, assets: readonly JoinAsset[]): StripJoin | null {
  const asset = (id: string) => assets.find((a) => a.zarr === id);
  const first = asset(slab.ids[0]!);
  if (!first || slab.ids.some((id) => !asset(id))) return null;
  const key = [first.sub, first.session, first.sample].join('/');
  const entry = table.slabs[key];
  const stain = entry?.stains?.[first.stain];
  if (!entry || !stain) return null;
  const fault = faultOf(entry.knots, stain);
  if (fault) throw new Error(`joins.json: ${key} ${first.stain}: ${fault}`);
  const strip = (id: string, m: StripLevels): JoinStrip => {
    const L = m.levels[0]!;
    return {
      id,
      chunk: asset(id)?.chunk ?? NaN,
      um: [...L.tr] as Vec3,
      shape: [...L.shape] as Vec3,
      ...(m.placed && { placed: m.placed }),
    };
  };
  const known = (s: JoinStrip) => !!s.placed || stain.strips.some((r) => r[0] === s.chunk);
  const all = slab.members.map((m, i) => strip(slab.ids[i]!, m));
  const org = at3((a) => Math.min(...all.map((s) => at(s.um, a))));
  const own = (s: JoinStrip) => !stain.copies?.some(([c]) => c === s.chunk);
  const shown = all.filter(own);
  const back = (slab.spare ?? [])
    .map((m, i) => strip(slab.dropped![i]!, m))
    .filter((s) => known(s) && own(s) && !shown.some((q) => q.chunk === s.chunk));
  const strips = [...shown, ...back];
  if (strips.filter(known).length < 2) return null;
  return new StripJoin(strips, entry.knots, stain, [...slab.members[0]!.levels[0]!.sp] as Vec3, table.places, org);
}

/** Strips of a slab that hold a copy of another stain, and which one; also where all do, and there is nothing to join. */
export function copiesIn(slab: SlabStrips, table: JoinTable, assets: readonly JoinAsset[]): readonly [number, string][] {
  const a = assets.find((q) => q.zarr === slab.ids[0]);
  return (a && table.slabs[[a.sub, a.session, a.sample].join('/')]?.stains?.[a.stain]?.copies) ?? [];
}

/** Reads `joins.json` once. A failed read is tried once more, then it stays failed: places must not change while a page is open. */
export class Joins {
  private table: Promise<JoinTable> | null = null;
  constructor(
    private readonly base: string,
    private readonly assets: () => Promise<readonly JoinAsset[]>,
  ) {}
  private read(): Promise<JoinTable> {
    const get = async (): Promise<JoinTable> => {
      const r = await fetch(new URL('joins.json', this.base), { signal: AbortSignal.timeout(15e3) });
      if (!r.ok) throw new Error(`joins.json: HTTP ${r.status}`);
      return checkJoins(await r.json());
    };
    this.table ??= get().catch(get);
    return this.table;
  }
  /** Rejects when the table can't be used. */
  async of(slab: SlabStrips): Promise<StripJoin | null> {
    return joinOf(slab, await this.read(), await this.assets());
  }
  async copies(slab: SlabStrips): Promise<readonly [number, string][]> {
    return copiesIn(slab, await this.read(), await this.assets());
  }
}
