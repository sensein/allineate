/**
 * Even illumination of a stitched slab in the page (issue #236): the fields that src/hwseg/illumination.py estimated, applied
 * to a strip's counts when they are read. `corrected = m * raw + b * (1 - m)`, with
 *   m = exp(-(a_strip + p(row) + q(row) * (2 f - 1) + d(f) - reference))
 * and f the depth between the slab's two faces. One small JSON per acquisition (demo/illumination/, written by
 * scripts/illumination_fields.py); docs/models/ILLUMINATION.md describes the model and what it can remove by mistake.
 *
 * A field belongs to a strip by its zarr id, and holds for the place it was estimated at: `mismatch` compares the page's strips
 * with it, and the page applies nothing when they differ.
 */

type Vec3 = [number, number, number];

/** What the page knows of a strip: its zarr id and its levels (demo/zarr.js). */
export interface StripGeometry {
  id: string;
  levels: readonly { sp: readonly number[]; tr: readonly number[]; shape: readonly number[] }[];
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
  rows_depth: number[];
  depth: number[];
  faces: { step_um: number; unit_um: number; shape: [number, number]; top: number[]; thickness: number[] };
}
/** A file of demo/illumination/. A slab imaged in two layers has two fields; every strip is in one of them. */
export interface PackedFields {
  version: number;
  layers: PackedLayer[];
}

interface Layer {
  d: PackedLayer;
  origin: Vec3;
  top: Float64Array;
  thickness: Float64Array;
  rows: Map<string, { p: Float64Array; q: Float64Array }>;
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

export class EvenField {
  private readonly where = new Map<string, { layer: Layer; i: number }>();
  /** warnings of the estimate, for the page */
  readonly warnings: string[] = [];

  constructor(doc: PackedFields) {
    if (doc.version !== 1) throw new Error(`illumination field: unknown version ${doc.version}`);
    for (const d of doc.layers) {
      const org = [0, 1, 2].map((a) => Math.min(...d.strips.map((s) => at(s.origin_um, a)))) as Vec3;
      const empty = new Float64Array(0);
      const layer: Layer = {
        d,
        origin: org,
        top: d.error ? empty : face(d.faces.top, d.faces),
        thickness: d.error ? empty : face(d.faces.thickness, d.faces),
        rows: new Map(),
      };
      d.strips.forEach((s, i) => this.where.set(s.zarr, { layer, i }));
      this.warnings.push(...(d.warnings ?? []));
    }
  }

  /** Why the page's slab cannot take this correction (strips the field does not know, or places that differ), or null. */
  mismatch(strips: readonly StripGeometry[]): string | null {
    let ref: { page: readonly number[]; field: Vec3 } | null = null;
    for (const s of strips) {
      const w = this.where.get(s.id);
      if (!w) return 'the app shows a strip that the correction leaves out (imaged twice, or without data)';
      if (w.layer.d.error) return w.layer.d.error;
      const p = w.layer.d.strips[w.i]!;
      for (const [l, L] of s.levels.entries())
        if (L.sp.some((v, a) => Math.abs(v / (at(p.voxel_um, a) * 2 ** l) - 1) > 1e-3))
          return `the archive states a wrong voxel size for strip ${p.chunk}, and the app shows it as stated`;
      const tr = s.levels[0]!.tr;
      ref ??= { page: tr, field: p.origin_um };
      const r = ref;
      if (tr.some((v, a) => Math.abs(v - at(r.page, a) - (at(p.origin_um, a) - at(r.field, a))) > 1))
        return `the archive states a wrong place for some strips (${w.layer.d.positions}), and the app shows them as stated`;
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

  /** p and q at every row of a strip at a level with rows of `h` um (fine rows are averaged where the level is coarser) */
  private rowsAt(layer: Layer, h: number) {
    const key = h.toFixed(4);
    let r = layer.rows.get(key);
    if (!r) {
      const { rows, rows_depth, width_um } = layer.d;
      let fine: ArrayLike<number> = rows;
      let hf = width_um / rows.length;
      const k = Math.round(h / hf);
      if (k > 1 && rows.length % k === 0) {
        fine = Float64Array.from({ length: rows.length / k }, (_, i) => rows.slice(i * k, (i + 1) * k).reduce((a, b) => a + b, 0) / k);
        hf *= k;
      }
      const n = Math.ceil(width_um / h) + 1; // one spare row: levels round their size up
      const row = (v: ArrayLike<number>, hv: number) => Float64Array.from({ length: n }, (_, y) => interp((y + 0.5) * h, v, hv));
      layer.rows.set(key, (r = { p: row(fine, hf), q: row(rows_depth, width_um / rows_depth.length) }));
    }
    return r;
  }

  /**
   * log(corrected counts + 1) of a box of strip `id` (as Zarr.crop gives it for the stored counts). `sp`: the level's voxel
   * size (um); `box`: [z0, z1, y0, y1, x0, x1] in the strip's voxels; `raw`: its counts. 0 (no data) stays 0; every other
   * voxel stays at 1 count or more (Python's `correct` keeps 0.5, which rounds to 1), so that it never reads as no data.
   */
  correct(id: string, sp: readonly number[], box: readonly number[], raw: Uint16Array): Float32Array {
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
    const { p, q } = this.rowsAt(layer, sy);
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
    // d(f) as a line per depth interval: d = d0[k] + f * d1[k]
    const nd = d.depth.length;
    const d0 = new Float64Array(nd + 1);
    const d1 = new Float64Array(nd + 1);
    for (let k = 0; k <= nd; k++) {
      const a = at(d.depth, Math.max(0, k - 1));
      const e = at(d.depth, Math.min(nd - 1, k));
      d1[k] = (e - a) * nd;
      d0[k] = a - (e - a) * (k - 0.5);
    }
    const [lo, hi] = d.clamp;
    const base = at(d.strip_log, i) - d.log_reference;
    const out = new Float32Array(nz * ny * nx);
    let v = 0;
    for (let z = 0; z < nz; z++)
      for (let y = 0; y < ny; y++) {
        const qy = q[y0 + y]!;
        const c0 = base + p[y0 + y]! - qy;
        for (let c = y * nx, end = c + nx; c < end; c++, v++) {
          const r = raw[v]!;
          if (r === 0) continue;
          let f = z * inv[c]! + f0[c]!;
          f = f < lo ? lo : f > hi ? hi : f;
          const k = (f * nd + 0.5) | 0;
          const even = b + (r - b) * Math.exp(-(c0 + d0[k]! + f * (2 * qy + d1[k]!)));
          out[v] = Math.log(even < 1 ? 2 : even + 1);
        }
      }
    return out;
  }
}

/** One row of demo/assets.json. */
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
  async of(strips: readonly StripGeometry[]): Promise<EvenAnswer> {
    const no = (reason: string): EvenAnswer => ({ field: null, reason });
    try {
      const row = (await this.assets()).find((a) => a.zarr === strips[0]?.id);
      if (!row) return no('this slab is not in the list of the app');
      const key = [row.sub, row.session, row.sample, row.stain];
      this.index ??= this.json('index.json').then((j) => (j as { acquisitions: Record<string, 1 | string> }).acquisitions);
      this.index.catch(() => (this.index = null));
      const known = (await this.index)[key.join('/')];
      if (known !== 1) return no(known ?? 'no correction was computed for it');
      const name = key.join('_') + '.json';
      let f = this.files.get(name);
      if (!f) {
        f = this.json(name).then((j) => new EvenField(j as PackedFields));
        this.files.set(name, f);
        f.catch(() => this.files.delete(name));
      }
      const field = await f;
      const bad = field.mismatch(strips);
      return bad ? no(bad) : { field, reason: null };
    } catch (e) {
      return { ...no(`the correction could not be read (${(e as Error).message})`), retry: true } as EvenAnswer;
    }
  }
}
