// Exported networks in the runtime (issue #15), the pure parts: the registry's `onnx` block, the input normalization of the
// U-Net (per acquisition, from a coarse level of the source), padding a tile to the network's multiples, decoding blended
// probabilities into labels, the choice of ONNX Runtime execution provider and the sha256 check of fetched files. No DOM and
// no GPU: unit-tested in node. The backend that uses them is backends/onnx.ts; ONNX Runtime itself is loaded by backends/ort.ts.
import type { Detection } from './backend.js';

/** Blended probabilities -> class labels: label 1 where channel `channel` exceeds `threshold`. */
export interface OnnxDecodeThreshold {
  kind: 'threshold';
  channel?: number;
  threshold?: number;
}
/** Blended foreground probability + normalized distance -> instances (allineate.evaluate.targets.decode_instances, ported). */
export interface OnnxDecodeInstances {
  kind: 'instances';
  prob?: number;
  dist?: number;
  fg_thr?: number;
  seed_thr?: number;
  min_volume_um3?: number;
}
export type OnnxDecode = OnnxDecodeThreshold | OnnxDecodeInstances;

/** The `onnx` block of a registry entry: how the runtime feeds an exported network and reads its outputs. */
export interface OnnxSpec {
  /** input name (default 'x'): a (1, 1, z, y, x) float32 tensor */
  input?: string;
  /** outputs the job keeps, in channel order; each is (1, 1, z, y, x) over the input */
  outputs: string[];
  /** every spatial input dimension must be a multiple of these (z, y, x): tiles are edge-padded up to them */
  multiple: [number, number, number];
  decode: OnnxDecode;
  /** in-plane tile core and halo (voxels at the run level); overlapping halos are feather-blended */
  tile: { core: number; halo: number };
  /** planes of context read on each side of the job's slab (default 4) */
  z_context?: number;
  /**
   * 'acquisition': (log(I+1) - center) / scale, from the source's coarse level (acquisitionStats); 'view': (log(I+1) - p01) /
   * max(p99 - p01, 0.5) over each tile's own input (viewStats, the synthetic-data detectors of issue #157); 'none':
   * log(I+1) as is
   */
  norm: 'acquisition' | 'view' | 'none';
  /** screen pixels per voxel of the level the planner picks for a view (default 2; larger = coarser level, fewer tiles) */
  px_per_voxel?: number;
}

/** A model file as the registry lists it: committed (`path`), hosted (`url`) or fetched from the configurable weights location (`name`). */
export interface OnnxFile {
  path?: string;
  url?: string;
  name?: string;
  bytes?: number;
  sha256: string;
  precision?: string;
}

/** The input normalization of a source: (log(I+1) - center) / scale. */
export interface NormStats {
  center: number;
  scale: number;
  /** Otsu threshold of the smoothed log intensity (tissue / background) */
  threshold?: number;
  /** pyramid level the numbers come from */
  level?: number;
}

/** Largest in-plane tile read (core + 2 halo, voxels) an onnx block may ask for: 8x the U-Net's 128, far below any memory guard. */
export const MAX_ONNX_READ = 1024;

const isInt = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The registry's onnx block, checked enough that a malformed entry fails with a message instead of NaN tiles, a huge read or
 * an output that does not exist: whole, bounded tile sizes, multiples and context, and decode channels that index `outputs`.
 * The worker checks it again on every job it receives (the registry schema checks it on the page).
 */
export function checkSpec(v: unknown, what = 'onnx'): OnnxSpec {
  const s = v as Partial<OnnxSpec> | null;
  if (!s || typeof s !== 'object') throw new RangeError(`${what}: the registry entry has no onnx block`);
  if (!Array.isArray(s.outputs) || !s.outputs.length || !s.outputs.every((o) => typeof o === 'string' && o)) {
    throw new RangeError(`${what}: onnx.outputs must be a non-empty list of output names`);
  }
  if (!Array.isArray(s.multiple) || s.multiple.length !== 3 || !s.multiple.every((m) => isInt(m, 1, 256))) {
    throw new RangeError(`${what}: onnx.multiple must be three integers from 1 to 256`);
  }
  const t = s.tile;
  if (!t || !isInt(t.core, 1, MAX_ONNX_READ) || !isInt(t.halo, 0, MAX_ONNX_READ) || t.core + 2 * t.halo > MAX_ONNX_READ) {
    throw new RangeError(`${what}: onnx.tile needs whole core >= 1 and halo >= 0 with core + 2 halo <= ${MAX_ONNX_READ}`);
  }
  if (s.z_context !== undefined && !isInt(s.z_context, 0, 64))
    throw new RangeError(`${what}: onnx.z_context must be an integer from 0 to 64`);
  if (s.px_per_voxel !== undefined && !(isNum(s.px_per_voxel) && s.px_per_voxel >= 1)) {
    throw new RangeError(`${what}: onnx.px_per_voxel must be a number >= 1`);
  }
  if (s.norm !== 'acquisition' && s.norm !== 'view' && s.norm !== 'none') {
    throw new RangeError(`${what}: onnx.norm must be 'acquisition', 'view' or 'none'`);
  }
  const d = s.decode;
  const n = s.outputs.length;
  const channel = (k: string, c: unknown) => {
    if (!isInt(c, 0, n - 1)) throw new RangeError(`${what}: onnx.decode.${k} must index onnx.outputs (0-${n - 1}), not ${String(c)}`);
  };
  const number = (k: string, x: unknown) => {
    if (x !== undefined && !isNum(x)) throw new RangeError(`${what}: onnx.decode.${k} must be a finite number`);
  };
  if (d?.kind === 'threshold') {
    channel('channel', d.channel ?? 0);
    number('threshold', d.threshold);
  } else if (d?.kind === 'instances') {
    channel('prob', d.prob ?? 0);
    channel('dist', d.dist ?? 1);
    if ((d.prob ?? 0) === (d.dist ?? 1)) throw new RangeError(`${what}: onnx.decode.prob and dist must be different outputs`);
    number('fg_thr', d.fg_thr);
    number('seed_thr', d.seed_thr);
    number('min_volume_um3', d.min_volume_um3);
    if ((d.min_volume_um3 ?? 0) < 0) throw new RangeError(`${what}: onnx.decode.min_volume_um3 must be >= 0`);
  } else {
    throw new RangeError(`${what}: onnx.decode.kind must be 'threshold' or 'instances'`);
  }
  return s as OnnxSpec;
}

/** Largest weights file fetched when the registry entry gives no size (with a size, that size is the limit). */
export const MAX_WEIGHT_BYTES = 1 << 30;

/** The parts of a fetch Response that readCapped uses. */
export interface ResponseLike {
  headers: { get(name: string): string | null };
  body: ReadableStream<Uint8Array> | null;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * The body of a response, refused as soon as it is known to exceed `max` bytes: a larger Content-Length is refused before any
 * byte is read, and a body that streams past `max` is cancelled there. So a weights location (a `?weights=` link can name any
 * host) cannot make the tab download without end. The sha256 check still decides whether the bytes are used.
 */
export async function readCapped(r: ResponseLike, max: number): Promise<Uint8Array> {
  const tooLarge = (n: number | string) => new RangeError(`larger than ${max} bytes (${n}): refused`);
  const declared = Number(r.headers.get('content-length') ?? NaN);
  if (declared > max) {
    await r.body?.cancel().catch(() => {});
    throw tooLarge(`Content-Length ${declared}`);
  }
  if (!r.body) {
    const u = new Uint8Array(await r.arrayBuffer());
    if (u.byteLength > max) throw tooLarge(u.byteLength);
    return u;
  }
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge(`at least ${n}`);
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

/** The file of a precision ('fp32' also matches a file without a precision). */
export function pickFile(files: readonly OnnxFile[] | undefined, precision = 'fp32'): OnnxFile {
  const f = (files ?? []).find((x) => (x.precision ?? 'fp32') === precision);
  if (!f) throw new RangeError(`no ${precision} weights in the registry entry`);
  return f;
}

/**
 * Where a registry file is fetched from: `url` as is, `path` against the site (registry paths are 'models/...'), `name` against
 * the weights location (weights that are neither committed nor hosted at a fixed URL: the site or the person configures it).
 */
export function fileUrl(f: OnnxFile, o: { siteBase: string; weightsBase: string }): string {
  if (f.url) return f.url;
  if (f.path) return new URL(f.path, o.siteBase).href;
  if (f.name) return new URL(f.name, o.weightsBase).href;
  throw new RangeError('a model file needs a path, a url or a name');
}

// ---- normalization: allineate.evaluate.targets.acquisition_stats on one coarse level of the source

/** scipy.ndimage's Gaussian kernel: radius int(truncate * sigma + 0.5), normalized. */
export function gaussianKernel(sigma: number, truncate = 4): Float64Array {
  const r = Math.trunc(truncate * sigma + 0.5);
  const k = new Float64Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp((-0.5 * i * i) / (sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i]! /= s;
  return k;
}

/** Separable Gaussian filter of a (z, y, x) volume, scipy mode 'nearest' (edge values repeat); one float32 pass per axis. */
export function gaussianFilter3(
  v: Float32Array,
  dims: readonly [number, number, number],
  sigma: readonly [number, number, number],
): Float32Array {
  let cur = Float32Array.from(v);
  const stride = [dims[1] * dims[2], dims[2], 1];
  for (let ax = 0; ax < 3; ax++) {
    const n = dims[ax]!;
    if (n < 1 || !(sigma[ax]! > 0)) continue;
    const k = gaussianKernel(sigma[ax]!);
    const r = (k.length - 1) >> 1;
    const st = stride[ax]!;
    const out = new Float32Array(cur.length);
    const line = new Float64Array(n);
    const [o1, o2] = [0, 1, 2].filter((a) => a !== ax) as [number, number];
    for (let a = 0; a < dims[o1]!; a++) {
      for (let b = 0; b < dims[o2]!; b++) {
        const base = a * stride[o1]! + b * stride[o2]!;
        for (let i = 0; i < n; i++) line[i] = cur[base + i * st]!;
        for (let i = 0; i < n; i++) {
          let acc = 0;
          for (let j = -r; j <= r; j++) acc += k[j + r]! * line[Math.min(n - 1, Math.max(0, i + j))]!;
          out[base + i * st] = acc;
        }
      }
    }
    cur = out;
  }
  return cur;
}

/** Otsu threshold over a 256-bin histogram (allineate.snapshot.otsu): the center of the bin that maximizes the between-class variance. */
export function otsu(x: ArrayLike<number>, bins = 256): number {
  const n = x.length;
  if (!n) return 0;
  let lo = Infinity;
  let hi = -Infinity;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i]!;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
    sum += v;
  }
  if (!(hi > lo)) return sum / n;
  const h = new Float64Array(bins);
  const w = (hi - lo) / bins;
  for (let i = 0; i < n; i++) h[Math.min(bins - 1, Math.floor((x[i]! - lo) / w))]!++;
  let w0 = 0;
  let s0 = 0;
  let total = 0;
  for (let b = 0; b < bins; b++) total += h[b]! * (lo + (b + 0.5) * w);
  let best = -1;
  let arg = 0;
  for (let b = 0; b < bins; b++) {
    const c = lo + (b + 0.5) * w;
    w0 += h[b]!;
    s0 += h[b]! * c;
    const w1 = n - w0;
    const m0 = s0 / Math.max(w0, 1);
    const m1 = (total - s0) / Math.max(w1, 1);
    const v = w0 * w1 * (m0 - m1) ** 2;
    if (v > best) {
      best = v;
      arg = b;
    }
  }
  return lo + (arg + 0.5) * w;
}

/** numpy-style linear percentiles of a sorted array. */
export function percentilesSorted(a: ArrayLike<number>, ps: readonly number[]): number[] {
  const n = a.length;
  return ps.map((p) => {
    if (!n) return NaN;
    const t = (p / 100) * (n - 1);
    const b = Math.floor(t);
    const c = Math.min(b + 1, n - 1);
    return a[b]! + (a[c]! - a[b]!) * (t - b);
  });
}

const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

/** Smoothing of the intensity reference (allineate.evaluate.targets.STATS_SIGMA_UM): the bank labels at ~100 um voxels. */
export const STATS_SIGMA_UM = 100;

/**
 * The U-Net's per-acquisition intensity reference from one coarse level (log(I+1), z y x): Otsu threshold of the volume
 * smoothed at 100 um (voxels with data only), then center = median and scale = half the 16-84 percentile range (floor 0.1) of
 * the smoothed voxels above it. Training computed the same from the acquisition's bank views at levels >= 5.
 */
export function acquisitionStats(
  v: Float32Array,
  dims: readonly [number, number, number],
  sp: readonly number[],
  level?: number,
): NormStats {
  const sigma = [0, 1, 2].map((a) => Math.max(STATS_SIGMA_UM / sp[a]!, 0.5)) as [number, number, number];
  const s = gaussianFilter3(v, dims, sigma);
  let m = 0;
  for (let i = 0; i < v.length; i++) if (v[i]! > 0) m++;
  if (m < 16) throw new RangeError('the source has no data at its coarse level: no intensity reference');
  const vals = new Float32Array(m);
  for (let i = 0, k = 0; i < v.length; i++) if (v[i]! > 0) vals[k++] = s[i]!;
  const t = otsu(vals);
  let tis = vals.filter((x) => x > t);
  if (tis.length < 8) tis = vals;
  tis.sort();
  const [p16, p50, p84] = percentilesSorted(tis, [16, 50, 84]) as [number, number, number];
  return {
    center: round4(p50),
    scale: round4(Math.max((p84 - p16) / 2, 0.1)),
    threshold: round4(t),
    ...(level === undefined ? {} : { level }),
  };
}

/** Floor of the view normalization's scale (allineate.evaluate.normalize): a flat view is not stretched into noise. */
export const VIEW_MIN_SCALE = 0.5;

/**
 * The view normalization of allineate.evaluate.normalize ('view'): center = p01 and scale = max(p99 - p01, 0.5) of the log
 * intensity of the voxels with data (0 is "no data"). Training took p01 / p99 over each 16 x 128 x 128 view; the browser takes
 * them over each tile's own input (its read box over the slab: 128 x 128 in-plane at the registry tiling), so a tile's output
 * depends only on what it reads (tiles are cached and reused across views) and the region matches training's.
 * allineate.evaluate.normalize.view_stats is the Python counterpart (parity golden).
 */
export function viewStats(v: Float32Array, level?: number): NormStats {
  const s = viewStatsOrNull(v, level);
  if (!s) throw new RangeError('the view has no data: no intensity reference');
  return s;
}

/** viewStats, or null when fewer than 16 voxels hold data (a tile outside the tissue / acquisition). */
export function viewStatsOrNull(v: Float32Array, level?: number): NormStats | null {
  let m = 0;
  for (let i = 0; i < v.length; i++) if (v[i]! > 0) m++;
  if (m < 16) return null;
  const vals = new Float32Array(m);
  for (let i = 0, k = 0; i < v.length; i++) if (v[i]! > 0) vals[k++] = v[i]!;
  vals.sort();
  const [p01, p99] = percentilesSorted(vals, [1, 99]) as [number, number];
  return { center: round4(p01), scale: round4(Math.max(p99 - p01, VIEW_MIN_SCALE)), ...(level === undefined ? {} : { level }) };
}

/** The level acquisitionStats reads: 5 (the training reference), or the coarsest; coarser while it holds more than maxVoxels. */
export function statsLevel(levels: readonly { shape: readonly number[] }[], maxVoxels = 16e6): number {
  const top = levels.length - 1;
  let l = Math.min(5, top);
  const vox = (k: number) => levels[k]!.shape.reduce((a, b) => a * b, 1);
  while (l < top && vox(l) > maxVoxels) l++;
  return l;
}

/** (log(I+1) - center) / scale, into a new array. */
export function normalizeInput(v: Float32Array, n: NormStats | null): Float32Array {
  if (!n) return Float32Array.from(v);
  const out = new Float32Array(v.length);
  const inv = 1 / n.scale;
  for (let i = 0; i < v.length; i++) out[i] = (v[i]! - n.center) * inv;
  return out;
}

// ---- tile shapes

/** A tile's input shape: each axis rounded up to a multiple of the network's (and at least one multiple). */
export function paddedShape(dims: readonly number[], multiple: readonly number[]): [number, number, number] {
  return [0, 1, 2].map((a) => Math.max(multiple[a]!, Math.ceil(dims[a]! / multiple[a]!) * multiple[a]!)) as [number, number, number];
}

/** Pad a (z, y, x) array at the high end of each axis by repeating its last plane / row / column. */
export function padEdge(v: Float32Array, dims: readonly number[], to: readonly number[]): Float32Array {
  const [Z, H, W] = dims as [number, number, number];
  const [Zp, Hp, Wp] = to as [number, number, number];
  if (Z === Zp && H === Hp && W === Wp) return v;
  const out = new Float32Array(Zp * Hp * Wp);
  for (let z = 0; z < Zp; z++) {
    const sz = Math.min(z, Z - 1);
    for (let y = 0; y < Hp; y++) {
      const s = (sz * H + Math.min(y, H - 1)) * W;
      const o = (z * Hp + y) * Wp;
      out.set(v.subarray(s, s + W), o);
      if (Wp > W) out.fill(v[s + W - 1]!, o + W, o + Wp);
    }
  }
  return out;
}

/** The low corner (`dims`) of a (z, y, x) array of shape `from`. */
export function cropLow(v: Float32Array, from: readonly number[], dims: readonly number[]): Float32Array {
  const [, Hf, Wf] = from as [number, number, number];
  const [Z, H, W] = dims as [number, number, number];
  if (v.length !== from[0]! * Hf * Wf) throw new RangeError(`output has ${v.length} values, expected ${from.join(' x ')}`);
  if (Hf === H && Wf === W && from[0] === Z) return v;
  const out = new Float32Array(Z * H * W);
  for (let z = 0; z < Z; z++) for (let y = 0; y < H; y++) out.set(v.subarray((z * Hf + y) * Wf, (z * Hf + y) * Wf + W), (z * H + y) * W);
  return out;
}

// ---- decoding blended outputs into labels

/** Class labels: 1 where prob > threshold. */
export function decodeThreshold(prob: Float32Array, threshold = 0.5): Uint32Array {
  const lab = new Uint32Array(prob.length);
  for (let i = 0; i < prob.length; i++) lab[i] = prob[i]! > threshold ? 1 : 0;
  return lab;
}

/** 6-connected components of a (z, y, x) mask, numbered in raster order of their first voxel (scipy.ndimage.label). */
export function label3(mask: Uint8Array, dims: readonly number[]): { lab: Int32Array; n: number } {
  const [Z, H, W] = dims as [number, number, number];
  const lab = new Int32Array(mask.length);
  const stack = new Int32Array(mask.length);
  let n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || lab[i]) continue;
    n++;
    let sp = 0;
    stack[sp++] = i;
    lab[i] = n;
    while (sp) {
      const p = stack[--sp]!;
      const x = p % W;
      const y = ((p - x) / W) % H;
      const z = (p - x - y * W) / (W * H);
      const nb = [
        x > 0 ? p - 1 : -1,
        x < W - 1 ? p + 1 : -1,
        y > 0 ? p - W : -1,
        y < H - 1 ? p + W : -1,
        z > 0 ? p - W * H : -1,
        z < Z - 1 ? p + W * H : -1,
      ];
      for (const q of nb) {
        if (q >= 0 && mask[q] && !lab[q]) {
          lab[q] = n;
          stack[sp++] = q;
        }
      }
    }
  }
  return { lab, n };
}

/** numpy's round (half to even) of a float32 value, as allineate's decoder rounds its costs */
const roundHalfEven = (v: number): number => {
  const f = Math.floor(v);
  const d = v - f;
  return d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f;
};

/**
 * scipy.ndimage.watershed_ift (scipy 1.17, default structure) reproduced exactly, quirks included, so that the browser's
 * instances match allineate's decoder voxel for voxel. Image foresting transform: markers (> 0 objects, < 0 background) start
 * at cost 0 in bin 0 (objects in front, in reverse raster order; background behind, in raster order); voxels are taken from
 * the front of the lowest non-empty cost bin, and each neighbor not yet taken whose cost would drop gets the voxel's label
 * at cost max(voxel cost, |input(neighbor) - input(voxel)|) (an arc weight on the input's differences, not its values),
 * then goes to the front of its bin (objects) or the back (background). Quirks kept: neighbors are flat offsets
 * (+-1, +-width, +-plane) checked only against the array's ends, so they wrap across rows and planes; a voxel that is
 * alone in its bin is not unlinked when its cost drops, and a bin emptied by taking voxels keeps its tail pointer.
 */
export function watershedIft(input: Uint16Array, markers: Int32Array, dims: readonly number[]): Int32Array {
  const [, H, W] = dims as [number, number, number];
  const N = input.length;
  const HW = H * W;
  let maxval = 0;
  for (let i = 0; i < N; i++) if (input[i]! > maxval) maxval = input[i]!;
  const cost = new Int32Array(N);
  const next = new Int32Array(N).fill(-1);
  const prev = new Int32Array(N).fill(-1);
  const done = new Uint8Array(N);
  const first = new Int32Array(maxval + 1).fill(-1);
  const last = new Int32Array(maxval + 1).fill(-1);
  const out = Int32Array.from(markers);
  for (let j = 0; j < N; j++) {
    const l = markers[j]!;
    if (l === 0) {
      cost[j] = maxval + 1;
      continue;
    }
    if (first[0] === -1) first[0] = last[0] = j;
    else if (l > 0) {
      next[j] = first[0]!;
      prev[first[0]!] = j;
      first[0] = j;
    } else {
      prev[j] = last[0]!;
      next[last[0]!] = j;
      last[0] = j;
    }
  }
  const offs = [-HW, -W, -1, 1, W, HW];
  for (let b = 0; b <= maxval; b++) {
    while (first[b] !== -1) {
      const v = first[b]!;
      first[b] = next[v]!;
      if (first[b] !== -1) prev[first[b]!] = -1;
      prev[v] = next[v] = -1;
      done[v] = 1;
      for (const o of offs) {
        const p = v + o;
        if (p < 0 || p >= N || done[p]) continue;
        const w = Math.abs(input[p]! - input[v]!);
        const pc = cost[p]!;
        const m = Math.max(cost[v]!, w);
        if (m >= pc) continue;
        cost[p] = m;
        out[p] = out[v]!;
        if (next[p] !== -1 || prev[p] !== -1) {
          const a = prev[p]!;
          const n = next[p]!;
          if (first[pc] === p) first[pc] = n;
          if (last[pc] === p) last[pc] = a;
          if (a !== -1) next[a] = n;
          if (n !== -1) prev[n] = a;
        }
        if (out[p]! < 0) {
          prev[p] = last[m]!;
          next[p] = -1;
          if (last[m] !== -1) next[last[m]!] = p;
          last[m] = p;
          if (first[m] === -1) first[m] = p;
        } else {
          next[p] = first[m]!;
          prev[p] = -1;
          if (first[m] !== -1) prev[first[m]!] = p;
          first[m] = p;
          if (last[m] === -1) last[m] = p;
        }
      }
    }
  }
  return out;
}

/**
 * Instances from the nuclei head, a port of allineate.evaluate.targets.decode_instances: foreground = prob > fg_thr; seeds =
 * 6-connected cores where dist > seed_thr, plus the distance maximum of each foreground component without a core; then
 * scipy's watershed_ift (watershedIft, exact) on cost = round((1 - clip(dist)) * 65000) with the background as a marker
 * of its own, which floods too: foreground voxels it wins end up unlabelled, as in the reference; objects under
 * min_volume_um3 are dropped and the rest renumbered 1..n in seed order. Costs and thresholds are computed in float32 with
 * numpy's rounding, as allineate does. `objs`: center and half-extent (voxels) of each object, in the array's coordinates.
 */
export function decodeInstances(
  prob: Float32Array,
  dist: Float32Array,
  dims: readonly number[],
  sp: readonly number[],
  o: Omit<OnnxDecodeInstances, 'kind'> = {},
): { lab: Uint32Array; n: number; objs: Detection[] } {
  const fgThr = Math.fround(o.fg_thr ?? 0.5);
  const seedThr = Math.fround(o.seed_thr ?? 0.6);
  const minVol = o.min_volume_um3 ?? 50;
  const N = prob.length;
  const [, H, W] = dims as [number, number, number];
  const fg = new Uint8Array(N);
  const core = new Uint8Array(N);
  let any = false;
  for (let i = 0; i < N; i++) {
    if (prob[i]! > fgThr) {
      fg[i] = 1;
      any = true;
      if (dist[i]! > seedThr) core[i] = 1;
    }
  }
  if (!any) return { lab: new Uint32Array(N), n: 0, objs: [] };
  const seeds = label3(core, dims);
  const comp = label3(fg, dims);
  const mk = seeds.lab;
  let n = seeds.n;
  const has = new Uint8Array(comp.n + 1);
  for (let i = 0; i < N; i++) if (mk[i]) has[comp.lab[i]!] = 1;
  const best = new Int32Array(comp.n + 1).fill(-1);
  for (let i = 0; i < N; i++) {
    const c = comp.lab[i]!;
    if (c && !has[c] && (best[c] === -1 || dist[i]! > dist[best[c]!]!)) best[c] = i;
  }
  for (let c = 1; c <= comp.n; c++) if (!has[c]) mk[best[c]!] = ++n;
  // costs and markers exactly as allineate computes them (float32 arithmetic, numpy rounding), background marked -1
  const cost = new Uint16Array(N);
  for (let i = 0; i < N; i++) cost[i] = roundHalfEven(Math.fround(Math.fround(1 - Math.min(1, Math.max(0, dist[i]!))) * 65000));
  for (let i = 0; i < N; i++) if (!fg[i]) mk[i] = -1;
  const ws = watershedIft(cost, mk, dims);
  for (let i = 0; i < N; i++) mk[i] = fg[i] && ws[i]! > 0 ? ws[i]! : 0;
  const count = new Float64Array(n + 1);
  for (let i = 0; i < N; i++) count[mk[i]!]!++;
  const vox = sp[0]! * sp[1]! * sp[2]!;
  const id = new Uint32Array(n + 1);
  let m = 0;
  for (let k = 1; k <= n; k++) if (count[k]! * vox >= minVol) id[k] = ++m;
  const lab = new Uint32Array(N);
  const acc = Array.from({ length: m + 1 }, () => ({
    n: 0,
    sx: 0,
    sy: 0,
    sz: 0,
    x0: Infinity,
    x1: -1,
    y0: Infinity,
    y1: -1,
    z0: Infinity,
    z1: -1,
  }));
  for (let i = 0; i < N; i++) {
    const k = id[mk[i]!]!;
    if (!k) continue;
    lab[i] = k;
    const x = i % W;
    const y = ((i - x) / W) % H;
    const z = (i - x - y * W) / (W * H);
    const a = acc[k]!;
    a.n++;
    a.sx += x;
    a.sy += y;
    a.sz += z;
    a.x0 = Math.min(a.x0, x);
    a.x1 = Math.max(a.x1, x);
    a.y0 = Math.min(a.y0, y);
    a.y1 = Math.max(a.y1, y);
    a.z0 = Math.min(a.z0, z);
    a.z1 = Math.max(a.z1, z);
  }
  const objs: Detection[] = acc.slice(1).map((a) => ({
    x: a.sx / a.n,
    y: a.sy / a.n,
    z: a.sz / a.n,
    rx: (a.x1 - a.x0 + 1) / 2,
    ry: (a.y1 - a.y0 + 1) / 2,
    rz: (a.z1 - a.z0 + 1) / 2,
    voxels: a.n,
  }));
  return { lab, n: m, objs };
}

/** Labels of blended channels over a core (z, y, x), as the job's decode block says. */
export function decodeChannels(
  d: OnnxDecode & { sp?: readonly number[] },
  ch: readonly Float32Array[],
  dims: readonly number[],
): { lab: Uint32Array; n: number; objs: Detection[] } {
  if (d.kind === 'threshold') return { lab: decodeThreshold(ch[d.channel ?? 0]!, d.threshold ?? 0.5), n: 0, objs: [] };
  return decodeInstances(ch[d.prob ?? 0]!, ch[d.dist ?? 1]!, dims, d.sp ?? [1, 1, 1], d);
}

// ---- execution provider and integrity

export interface AdapterLike {
  vendor?: string;
  architecture?: string;
  description?: string;
  device?: string;
  isFallbackAdapter?: boolean;
  /** the adapter offers WebGPU's 'shader-f16' feature (fp16 graphs on the WebGPU provider need it) */
  f16?: boolean;
}

/** A software WebGPU adapter (SwiftShader, llvmpipe, lavapipe, or one the browser marks as a fallback). */
export const isSoftwareAdapter = (a: AdapterLike | null | undefined): boolean =>
  !!a &&
  (!!a.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|software/i.test(`${a.vendor} ${a.architecture} ${a.description} ${a.device}`));

/**
 * ONNX Runtime execution providers to try, in order: WebGPU first and WASM if the session cannot be created on it; WASM only
 * without WebGPU or on a software adapter (where WebGPU emulation on the CPU is far slower than WASM kernels). `force` ('webgpu'
 * or 'wasm') overrides the choice.
 */
export function chooseProviders(o: { force?: string | null; gpu: boolean; adapter?: AdapterLike | null }): {
  order: string[];
  reason: string;
} {
  if (o.force === 'webgpu' || o.force === 'wasm') return { order: [o.force], reason: `forced ${o.force}` };
  if (!o.gpu) return { order: ['wasm'], reason: 'no WebGPU' };
  if (isSoftwareAdapter(o.adapter)) return { order: ['wasm'], reason: 'software WebGPU adapter: WASM' };
  return { order: ['webgpu', 'wasm'], reason: 'WebGPU, WASM if the session cannot be created on it' };
}

/**
 * The weights to load for a requested precision. fp16 graphs on the WebGPU provider need the adapter's 'shader-f16' feature;
 * on an adapter without it (`f16` false) the fp32 weights run on WebGPU, which is far faster than fp16 on WASM, if the
 * registry lists them. Otherwise the requested precision.
 */
export function effectivePrecision(
  requested: string,
  files: readonly OnnxFile[] | undefined,
  firstEp: string | undefined,
  f16: boolean | undefined,
): { precision: string; note?: string } {
  if (requested === 'fp16' && firstEp === 'webgpu' && f16 === false && (files ?? []).some((f) => (f.precision ?? 'fp32') === 'fp32'))
    return { precision: 'fp32', note: "fp16 needs WebGPU 'shader-f16', which this adapter lacks: fp32 weights on WebGPU" };
  return { precision: requested };
}

/** Lowercase hex sha256 (Web Crypto: browsers, workers and node). */
export async function sha256Hex(buf: ArrayBuffer | Uint8Array): Promise<string> {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const d = await globalThis.crypto.subtle.digest('SHA-256', u as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The bytes, if their size and sha256 are what the registry (or the pin) says; throws otherwise. */
export async function checkBytes(
  buf: ArrayBuffer | Uint8Array,
  want: { sha256: string; bytes?: number },
  what: string,
): Promise<Uint8Array> {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (want.bytes !== undefined && u.byteLength !== want.bytes)
    throw new Error(`${what}: expected ${want.bytes} bytes, got ${u.byteLength}`);
  const h = await sha256Hex(u);
  if (h !== want.sha256) throw new Error(`${what}: sha256 mismatch (got ${h.slice(0, 12)}..., expected ${want.sha256.slice(0, 12)}...)`);
  return u;
}
