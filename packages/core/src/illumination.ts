/**
 * Even illumination of a stitched slab in the page (issue #236): the fields that src/allineate/illumination.py estimated, applied
 * to a strip's counts when they are read. `corrected = m * raw + b * (1 - m)`, with
 *   m = exp(-(a_strip + p(row) + q(row) * (2 f - 1) + d(f) - reference))
 * and f the depth between the slab's two faces. One small JSON per acquisition (datasets/000108/illumination/, written by
 * scripts/illumination_fields.py); docs/models/ILLUMINATION.md describes the model and what it can remove by mistake.
 *
 * A field belongs to a strip by its zarr id, and holds for the place it was estimated at: `mismatch` compares the page's strips
 * with it, and the page applies nothing when they differ.
 */

type Vec3 = [number, number, number];

/**
 * What the page knows of a strip: its zarr id and its levels (packages/app/site/zarr.js); null: a level that was not read, since only
 * where the strip lies was asked.
 */
export interface StripGeometry {
  id: string;
  levels: readonly ({ sp: readonly number[]; tr: readonly number[]; shape: readonly number[] } | null)[];
  /** the zarrs that stood in its place before, oldest first, as its file says; `filled`: with empty parts now where camera images were missing (issue #242) */
  was?: readonly string[];
  filled?: boolean;
}

interface PackedStrip {
  zarr: string;
  chunk: number;
  origin_um: Vec3;
  voxel_um: Vec3;
}
interface PackedLayer {
  strips: PackedStrip[];
  positions: string;
  error?: string;
  warnings?: string[];
  width_um: number;
  background: number;
  log_reference: number;
  clamp: [number, number];
  strip_log: number[];
  rows: number[];
  /** per strip: what its own rows add to `rows`, in 1/10000, over the width of a strip. Not in every file */
  strip_rows?: number[][];
  rows_depth: number[];
  depth: number[];
  faces: { step_um: number; unit_um: number; shape: [number, number]; top: number[]; thickness: number[] };
}
/** A file of datasets/000108/illumination/. A slab imaged in two layers has two fields; every strip is in one of them. */
export interface PackedFields {
  version: number;
  layers: PackedLayer[];
  /** strips of the acquisition that hold no image data at any level, so that no correction was fitted to them */
  empty?: { zarr: string; chunk: number }[];
}

/** Steps of the gain tables per interval of the depth curve; even, so that the curve's bends lie on table entries. */
const STEPS = 64;

/** The rows of a strip at one level: p, q and, once a row is needed, its gain at every table depth f = k / (STEPS * depths). */
interface Rows {
  p: Float64Array;
  q: Float64Array;
  gain: (Float32Array | undefined)[];
}
interface Layer {
  d: PackedLayer;
  origin: Vec3;
  top: Float64Array;
  thickness: Float64Array;
  /** exp(-d(f)) at the table depths */
  byDepth: Float64Array;
  rows: Map<string, Rows>;
  /** by strip and height of a row */
  own: Map<string, Float64Array>;
}

const at = (a: ArrayLike<number>, i: number): number => a[i] as number;

/** np.interp over samples at (k + 0.5) * h */
function interp(x: number, v: ArrayLike<number>, h: number): number {
  const t = Math.min(v.length - 1, Math.max(0, x / h - 0.5));
  const i = Math.min(v.length - 2, Math.floor(t));
  return v.length === 1 ? at(v, 0) : at(v, i) + (t - i) * (at(v, i + 1) - at(v, i));
}

/** a face from its second difference over y, then x */
function face(v: readonly number[], { shape: [ny, nx], unit_um }: PackedLayer['faces']): Float64Array {
  if (v.length !== ny * nx) throw new Error('illumination field: a face has the wrong size');
  const g = Float64Array.from(v);
  for (let y = 0; y < ny; y++)
    for (let x = 0; x < nx; x++) {
      if (x) g[y * nx + x]! += at(g, y * nx + x - 1);
    }
  for (let y = 1; y < ny; y++) for (let x = 0; x < nx; x++) g[y * nx + x]! += at(g, (y - 1) * nx + x);
  return g.map((u) => u * unit_um);
}

/** exp(-d(f)) at f = k / (STEPS * depths) */
function expDepth(depth: readonly number[]): Float64Array {
  const n = depth.length * STEPS;
  return Float64Array.from({ length: n + 1 }, (_, k) => Math.exp(-interp(k / n, depth, 1 / depth.length)));
}

export class EvenField {
  private readonly where = new Map<string, { layer: Layer; i: number }>();
  /** strips without image data at any level: they need no correction and have none */
  private readonly empty: Set<string>;
  /** warnings of the estimate, for the page */
  readonly warnings: string[] = [];

  constructor(doc: PackedFields) {
    if (doc.version !== 1) throw new Error(`illumination field: unknown version ${doc.version}`);
    this.empty = new Set((doc.empty ?? []).map((s) => s.zarr));
    for (const d of doc.layers) {
      const org = [0, 1, 2].map((a) => Math.min(...d.strips.map((s) => at(s.origin_um, a)))) as Vec3;
      const empty = new Float64Array(0);
      const layer: Layer = {
        d,
        origin: org,
        top: d.error ? empty : face(d.faces.top, d.faces),
        thickness: d.error ? empty : face(d.faces.thickness, d.faces),
        byDepth: d.error ? empty : expDepth(d.depth),
        rows: new Map(),
        own: new Map(),
      };
      d.strips.forEach((s, i) => this.where.set(s.zarr, { layer, i }));
      this.warnings.push(...(d.warnings ?? []));
    }
  }

  /**
   * Images are stored anew under other ids (issue #242). The voxels stay the same, so what was measured on the file before holds, when the new
   * file names it. Not for a file with room for missing camera images: its places along x are others. `mismatch` says so.
   */
  follow(strips: readonly StripGeometry[]): void {
    for (const { id, was, filled } of strips) {
      if (this.knows(id)) continue;
      const old = [...(was ?? [])].reverse().find((q) => this.empty.has(q) || this.where.has(q)); // the latest that was measured
      if (old === undefined) continue;
      if (this.empty.has(old)) this.empty.add(id);
      else if (!filled) this.where.set(id, this.where.get(old)!);
    }
  }

  /** whether the correction holds values for a strip */
  knows(id: string): boolean {
    return this.empty.has(id) || (this.where.has(id) && !this.where.get(id)!.layer.d.error);
  }

  /** Why the page's slab cannot take this correction (strips the field does not know, or places that differ), or null. */
  mismatch(strips: readonly StripGeometry[]): string | null {
    let ref: { page: readonly number[]; field: Vec3 } | null = null;
    for (const s of strips) {
      if (this.empty.has(s.id)) continue;
      const w = this.where.get(s.id);
      const before = this.where.get((s.was ?? []).find((q) => this.where.has(q)) ?? '');
      if (!w && before) {
        const n = before.layer.d.strips[before.i]!.chunk;
        return `strip ${n} has a new file, with room for camera images that are missing, and the correction was made from the file before`;
      }
      if (!w) return 'the app shows a strip that the correction leaves out (imaged twice, or not complete in the archive)';
      if (w.layer.d.error) return w.layer.d.error;
      const p = w.layer.d.strips[w.i]!;
      for (const [l, L] of s.levels.entries())
        if (L?.sp.some((v, a) => Math.abs(v / (at(p.voxel_um, a) * 2 ** l) - 1) > 1e-3))
          return `the archive states a wrong voxel size for strip ${p.chunk}`;
      const tr = s.levels[0]!.tr;
      ref ??= { page: tr, field: p.origin_um };
      const r = ref;
      if (tr.some((v, a) => Math.abs(v - at(r.page, a) - (at(p.origin_um, a) - at(r.field, a))) > 1))
        return `the archive states a wrong place for some strips (${w.layer.d.positions})`;
    }
    return null;
  }

  /**
   * The two faces of the slab under a point of the page's slab: z (um from the slab's origin) of the first and the second face,
   * at y and x (um from the same origin). Null outside every strip.
   */
  facesAt(strips: readonly StripGeometry[], y_um: number, x_um: number): [number, number] | null {
    const org = [0, 1, 2].map((a) => Math.min(...strips.map((s) => at(s.levels[0]!.tr, a)))) as Vec3;
    for (const s of strips) {
      const w = this.where.get(s.id);
      const { tr, sp, shape } = s.levels[0]!;
      const y = y_um + org[1] - at(tr, 1);
      const x = x_um + org[2] - at(tr, 2);
      if (!w || w.layer.d.error || y < 0 || x < 0 || y >= at(shape, 1) * at(sp, 1) || x >= at(shape, 2) * at(sp, 2)) continue;
      const { step_um, shape: grid } = w.layer.d.faces;
      const o = w.layer.d.strips[w.i]!.origin_um.map((v, a) => v - at(w.layer.origin, a)) as Vec3;
      const near = (v: number, n: number) => Math.max(0, Math.min(n - 1, Math.round(v / step_um)));
      const k = near(y + o[1], grid[0]) * grid[1] + near(x + o[2], grid[1]);
      const top = at(w.layer.top, k) - o[0] + at(tr, 0) - org[0];
      return [top, top + at(w.layer.thickness, k)];
    }
    return null;
  }

  /** The two faces wherever the slab has tissue, on the grid of the field: z in um as the archive states it. For the slab of a strip; of any, without one. */
  spans(id?: string): [number, number][] {
    const layer = id === undefined ? [...this.where.values()].find((w) => !w.layer.d.error)?.layer : this.where.get(id)?.layer;
    if (!layer || layer.d.error) return [];
    const o = at(layer.origin, 0);
    return Array.from(layer.top, (top, i): [number, number] => [o + top, o + top + at(layer.thickness, i)]).filter(([a, b]) => b > a);
  }

  /** a profile over the width of a strip at every row of a level with rows of `h` um (fine rows are averaged where the level is coarser) */
  private atRows(v: readonly number[], width: number, h: number): Float64Array {
    let fine: ArrayLike<number> = v;
    let hf = width / v.length;
    const k = Math.round(h / hf);
    if (k > 1 && v.length % k === 0) {
      fine = Float64Array.from({ length: v.length / k }, (_, i) => v.slice(i * k, (i + 1) * k).reduce((a, b) => a + b, 0) / k);
      hf *= k;
    }
    const n = Math.ceil(width / h) + 1; // one spare row: levels round their size up
    return Float64Array.from({ length: n }, (_, y) => interp((y + 0.5) * h, fine, hf));
  }

  /** p and q at every row of a strip at a level with rows of `h` um */
  private rowsAt(layer: Layer, h: number): Rows {
    const key = h.toFixed(4);
    let r = layer.rows.get(key);
    if (!r) {
      const { rows, rows_depth, width_um } = layer.d;
      const n = Math.ceil(width_um / h) + 1;
      const hq = width_um / rows_depth.length;
      const q = Float64Array.from({ length: n }, (_, y) => interp((y + 0.5) * h, rows_depth, hq));
      layer.rows.set(key, (r = { p: this.atRows(rows, width_um, h), q, gain: [] }));
    }
    return r;
  }

  /** what the rows of strip `i` add to p, or null for a field without them */
  private ownRows(layer: Layer, i: number, h: number): Float64Array | null {
    const all = layer.d.strip_rows;
    if (!all) return null;
    const key = `${i}/${h.toFixed(4)}`;
    let r = layer.own.get(key);
    if (!r) {
      const v = all[i]!;
      layer.own.set(
        key,
        (r = this.atRows(
          v.map((q) => q * 1e-4),
          layer.d.width_um,
          h,
        )),
      );
    }
    return r;
  }

  /**
   * exp(-(p + q (2 f - 1) + d(f))) of one row at the table depths: every voxel of the row, in any strip, uses it. The part of
   * the row is linear in f in the exponent, so it is a running product.
   */
  private gainOf(layer: Layer, rows: Rows, y: number): Float32Array {
    let gain = rows.gain[y];
    if (!gain) {
      const { byDepth } = layer;
      const q = at(rows.q, y);
      const step = Math.exp((-2 * q) / (byDepth.length - 1));
      let g = Math.exp(q - at(rows.p, y));
      gain = new Float32Array(byDepth.length);
      for (let k = 0; k < gain.length; k++, g *= step) gain[k] = g * byDepth[k]!;
      rows.gain[y] = gain;
    }
    return gain;
  }

  /** log(corrected counts + 1) of a box, as Zarr.crop gives it for the stored counts; see `corrected` */
  correct(id: string, sp: readonly number[], box: readonly number[], raw: Uint16Array): Float32Array {
    const out = this.corrected(id, sp, box, raw);
    for (let v = 0; v < out.length; v++) out[v] = Math.log(out[v]! + 1);
    return out;
  }

  /**
   * Corrected counts of a box of strip `id`, not rounded. `sp`: the level's voxel
   * size (um); `box`: [z0, z1, y0, y1, x0, x1] in the strip's voxels; `raw`: its counts. 0 (no data) stays 0; every other
   * voxel stays at 1 count or more (Python's `correct` keeps 0.5, which rounds to 1), so that it never reads as no data.
   */
  corrected(id: string, sp: readonly number[], box: readonly number[], raw: Uint16Array): Float32Array {
    if (this.empty.has(id)) return Float32Array.from(raw);
    const w = this.where.get(id);
    if (!w || w.layer.d.error) throw new Error(`no illumination field for strip ${id}`);
    const { layer, i } = w;
    const d = layer.d;
    const [z0, z1, y0, y1, x0, x1] = box as [number, number, number, number, number, number];
    const [sz, sy, sx] = sp as Vec3;
    const nz = z1 - z0;
    const ny = y1 - y0;
    const nx = x1 - x0;
    const o = d.strips[i]!.origin_um.map((v, a) => v - at(layer.origin, a)) as Vec3;
    const rows = this.rowsAt(layer, sy);
    const own = this.ownRows(layer, i, sy);
    const b = d.background;
    const step = d.faces.step_um;
    const [gy, gx] = d.faces.shape;
    // the faces under every column: relative depth f = z * inv + f0, z counted in voxels of the box
    const f0 = new Float64Array(ny * nx);
    const inv = new Float64Array(ny * nx);
    const grid = (v: number, n: number): [number, number] => {
      const t = Math.min(n - 1, Math.max(0, v / step));
      const k = Math.max(0, Math.min(n - 2, Math.floor(t)));
      return [k, t - k];
    };
    const gxs = Array.from({ length: nx }, (_, x) => grid((x0 + x + 0.5) * sx + o[2], gx));
    for (let y = 0; y < ny; y++) {
      const [r, t] = grid((y0 + y + 0.5) * sy + o[1], gy);
      for (let x = 0; x < nx; x++) {
        const [c, u] = gxs[x]!;
        const k = r * gx + c;
        const kx = gx > 1 ? 1 : 0;
        const ky = gy > 1 ? gx : 0;
        const mix = (g: Float64Array) =>
          (1 - t) * ((1 - u) * at(g, k) + u * at(g, k + kx)) + t * ((1 - u) * at(g, k + ky) + u * at(g, k + ky + kx));
        const s = 1 / Math.max(mix(layer.thickness), 1);
        inv[y * nx + x] = sz * s;
        f0[y * nx + x] = ((z0 + 0.5) * sz + o[0] - mix(layer.top)) * s;
      }
    }
    const [lo, hi] = d.clamp;
    const n = d.depth.length * STEPS;
    const strip = Math.exp(d.log_reference - at(d.strip_log, i));
    const out = new Float32Array(nz * ny * nx);
    for (let y = 0; y < ny; y++) {
      const gain = this.gainOf(layer, rows, y0 + y);
      const scale = own ? strip * Math.exp(-at(own, y0 + y)) : strip;
      for (let z = 0; z < nz; z++) {
        let v = (z * ny + y) * nx;
        for (let c = y * nx, end = c + nx; c < end; c++, v++) {
          const r = raw[v]!;
          if (r === 0) continue;
          const f = z * inv[c]! + f0[c]!;
          const t = (f < lo ? lo : f > hi ? hi : f) * n;
          const k = t | 0;
          const g = gain[k]!;
          const even = b + (r - b) * scale * (g + (t - k) * (gain[k + 1]! - g));
          out[v] = even < 1 ? 1 : even;
        }
      }
    }
    return out;
  }
}

/** One row of the list of strips (packages/app/src/dandi-files.ts). */
interface AssetRow {
  zarr: string;
  sub: string;
  session: string;
  sample: string;
  stain: string;
}

/** Whether a slab can be shown with even illumination: its field, or the reason why not. */
export type EvenAnswer = { field: EvenField; reason: null } | { field: null; reason: string; /** worth asking again */ retry?: boolean };

/**
 * The z (um) that lies between the faces at the most places, in the worst of these slabs, and the share of its places there. The
 * middle of such planes where many do equally well. A slab is bent and tilted, so no plane need be inside everywhere.
 */
export function commonPlane(slabs: readonly (readonly [number, number][])[], step = 20): { z: number; share: number } | null {
  if (!slabs.length || slabs.some((s) => !s.length)) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of slabs)
    for (const [a, b] of s) {
      lo = Math.min(lo, a);
      hi = Math.max(hi, b);
    }
  let share = 0;
  let best: number[] = [];
  for (let z = lo + step / 2; z < hi; z += step) {
    const n = Math.min(...slabs.map((s) => s.reduce((k, [a, b]) => k + (z > a && z < b ? 1 : 0), 0) / s.length));
    if (n > share) [share, best] = [n, []];
    if (n && n === share) best.push(z);
  }
  return best.length ? { z: best[best.length >> 1]!, share } : null;
}
/** a common plane that is outside the tissue at more places than this leaves for some stain is not used */
const COMMON_SHARE = 0.25;

/**
 * The fields of this site (`base`: the site root). Files are fetched when a slab first asks for them, and kept. A read that still
 * fails after its retries is an answer with `retry`: it says nothing about the slab, so the page must not show the stored values
 * as the corrected ones, and asks again.
 */
export class EvenFields {
  private index: Promise<Record<string, 1 | string>> | null = null;
  private readonly files = new Map<string, Promise<EvenField>>();
  constructor(
    private readonly base: string,
    private readonly assets: () => Promise<readonly AssetRow[]>,
  ) {}
  /** ms before each new try of a failed read */
  static retryDelays = [300, 1000, 3000];
  /** ms before a read that does not answer counts as failed */
  static timeout = 15000;
  private async json(path: string): Promise<unknown> {
    for (const wait of [...EvenFields.retryDelays, null]) {
      try {
        const r = await fetch(new URL('illumination/' + path, this.base), { signal: AbortSignal.timeout(EvenFields.timeout) });
        if (!r.ok) throw new Error(`illumination/${path}: HTTP ${r.status}`);
        return await r.json();
      } catch (e) {
        if (wait === null) throw e;
        await new Promise((res) => setTimeout(res, wait));
      }
    }
    return null; // not reached
  }
  /** The field of the acquisition a strip belongs to, or why it has none. Throws when a file cannot be read. */
  private async read(id: string | undefined): Promise<EvenField | string> {
    const row = (await this.assets()).find((a) => a.zarr === id);
    if (!row) return 'this slab is not in the list of the app';
    const key = [row.sub, row.session, row.sample, row.stain];
    this.index ??= this.json('index.json').then((j) => (j as { acquisitions: Record<string, 1 | string> }).acquisitions);
    this.index.catch(() => (this.index = null));
    const known = (await this.index)[key.join('/')];
    if (known !== 1) return known ?? 'no correction was computed for it';
    const name = key.join('_') + '.json';
    let f = this.files.get(name);
    if (!f) {
      f = this.json(name).then((j) => new EvenField(j as PackedFields));
      this.files.set(name, f);
      f.catch(() => this.files.delete(name));
    }
    return f;
  }
  /** `spare`: strips that the slab leaves out as stated, and can show at corrected places */
  async of(strips: readonly StripGeometry[], spare: readonly StripGeometry[] = []): Promise<EvenAnswer> {
    const no = (reason: string): EvenAnswer => ({ field: null, reason });
    try {
      const field = await this.read(strips[0]?.id);
      if (typeof field === 'string') return no(field);
      field.follow([...strips, ...spare]);
      const bad = field.mismatch(strips);
      return bad ? no(bad) : { field, reason: null };
    } catch (e) {
      return { ...no(`the correction could not be read (${(e as Error).message})`), retry: true } as EvenAnswer;
    }
  }
  /**
   * Where a slab opens: um from its origin, inside the tissue. The same place for all stains of an acquisition (`others`: a strip of
   * each other stain), so that they can be compared one after the other; its own best plane when they have none in common. Null
   * without a correction.
   */
  async openingDepth(strips: readonly StripGeometry[], others: readonly string[] = []): Promise<number | null> {
    const own = await this.of(strips);
    if (!own.field) return null;
    const mine = own.field.spans(strips[0]!.id);
    const rest = await Promise.all(
      others.map(async (id) => {
        const f = await this.read(id).catch(() => '');
        if (typeof f === 'string') return [];
        const s = f.spans(id);
        return s.length ? s : f.spans(); // the field leaves this strip out
      }),
    );
    const all = commonPlane([mine, ...rest.filter((s) => s.length)]);
    const use = all && all.share >= COMMON_SHARE ? all : commonPlane([mine]);
    return use && use.z - Math.min(...strips.map((s) => at(s.levels[0]!.tr, 0)));
  }
  /** Fetch the files of the slab with this strip into the browser's cache, before its viewer asks for them. */
  prefetch(id: string): void {
    this.read(id).catch(() => {}); // the viewer reports a failure
  }
}

// ------------------------------------------------------------------------------------------------ what is on screen (#273)

/** One image on screen: what its source asks for (`even`, `seams`) and whether its slab has a correction (`ok`, else `reason`). */
export interface ShownImage {
  stain: string;
  even: boolean;
  seams: boolean;
  ok: boolean;
  /** the correction could not be read: an even image then does not load */
  retry?: boolean;
  /** the image itself could not be opened: nothing is shown */
  failed?: boolean;
}
export type ShownValues = 'even' | 'stored' | 'seams';

/** What an image shows; null while its correction cannot be read. */
export const shownValues = (s: ShownImage): ShownValues | null =>
  s.failed ? null : s.seams ? 'seams' : !s.even ? 'stored' : s.ok ? 'even' : s.retry ? null : 'stored';

/** What the images on screen show, for the record of a label or a decision: `mixed` when they differ, null when it is not known. */
export function imageRecord(shown: readonly ShownImage[]): ShownValues | 'mixed' | null {
  const all = new Set(shown.map(shownValues));
  return all.size === 0 || all.has(null) ? null : all.size > 1 ? 'mixed' : [...all][0]!;
}

/** The short state next to the switch. */
export function evenState(slabs: readonly ShownImage[]): { state: 'even' | 'some' | 'stored' | 'none' | 'wait'; text: string } {
  if (!slabs.length) return { state: 'none', text: 'whole slabs only' };
  const v = slabs.map(shownValues);
  if (slabs.some((s) => s.failed)) return { state: 'wait', text: 'not loaded' };
  const even = slabs.filter((_, i) => v[i] === 'even').map((s) => s.stain);
  if (v.includes(null)) return { state: 'wait', text: 'not read yet' };
  if (v.includes('seams')) return { state: 'stored', text: 'seams only' };
  if (even.length === slabs.length) return { state: 'even', text: 'even' };
  if (even.length) return { state: 'some', text: `even: ${even.join(', ')}` };
  return slabs.some((s) => s.ok || s.retry) ? { state: 'stored', text: 'stored' } : { state: 'none', text: 'no correction' };
}
