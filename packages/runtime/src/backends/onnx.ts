// The 'onnx' backend (issue #15): exported networks (the U-Net of issue #12: `python -m hwseg.train.export`) run with ONNX
// Runtime on tiles of a job. Weights are fetched at run time from the registry's location (a hosted URL, a committed path, or
// a `name` under the configurable weights location) and checked against the registry's size and sha256 before a session is
// created. The execution provider is WebGPU with WASM as the fallback (WASM only on software adapters). A tile reads its whole
// read box (core + halo) plus the slab's z context, normalizes it, pads it to the network's multiples, runs the network and
// returns float outputs over the read box: the runner feather-blends overlapping tiles and decodes the blended probabilities.
// Environment-neutral: the host gives it ONNX Runtime, the volume reader and fetch (the worker: backends/local.ts; node tests:
// onnxruntime-web's node build and the synthetic volume).
import { webGpuCompatNote } from '@legacy/webgpu-compat.js';
import type { Backend, BackendCapabilities, PreparedJob, TileContext, TileOutput } from '../backend.js';
import { cancel, isCancelled, raceCancel, throwIfCancelled } from '../cancel.js';
import { tilingFor } from '../geometry.js';
import type { JobDescription, JobSource } from '../job.js';
import {
  acquisitionStats,
  checkBytes,
  checkSpec,
  cropLow,
  effectivePrecision,
  fileUrl,
  MAX_WEIGHT_BYTES,
  normalizeInput,
  padEdge,
  paddedShape,
  pickFile,
  statsLevel,
  type NormStats,
  type OnnxFile,
  type OnnxSpec,
} from '../onnx.js';
import type { Tile } from '../tiler.js';

/** What the backend reads: a pyramid with a crop of log(I+1) (the zarr strips, stitched slabs and synthetic volumes all are). */
export interface CropVolume {
  levels: readonly { sp: readonly number[]; shape: readonly number[] }[];
  crop(l: number, z0: number, z1: number, y0: number, y1: number, x0: number, x1: number): Promise<Float32Array>;
}

/** The parts of onnxruntime-web the backend uses. */
export interface OrtTensorLike {
  readonly data: unknown;
  readonly dims: readonly number[];
  dispose?(): void;
}
export interface OrtSessionLike {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensorLike>>;
  release?(): Promise<void>;
}
export interface OrtLike {
  InferenceSession: { create(model: Uint8Array, options?: Record<string, unknown>): Promise<OrtSessionLike> };
  Tensor: new (type: 'float32', data: Float32Array, dims: readonly number[]) => unknown;
  env: { versions?: Record<string, string> };
}

export interface OnnxHost {
  open(src: JobSource | null): Promise<CropVolume>;
  /** ONNX Runtime (loaded once, integrity-checked: backends/ort.ts) */
  ort(): Promise<OrtLike>;
  /** the bytes at `url`: stop when `signal` aborts, refuse more than `maxBytes` (backends/local.ts uses onnx.ts readCapped) */
  fetchBytes(url: string, o: { signal?: AbortSignal; maxBytes: number }): Promise<ArrayBuffer | Uint8Array>;
  /** execution providers to try, in order, and why (onnx.ts chooseProviders); whether the WebGPU adapter offers 'shader-f16' */
  providers(): Promise<{ order: string[]; reason: string; f16?: boolean }>;
  /** base of registry `path` files (the site: paths are 'models/...') */
  siteBase: string;
  /** base of registry files given by `name`: weights neither committed nor at a fixed URL (configurable: RuntimeOptions.weightsBase) */
  weightsBase: string;
  /** ONNX Runtime session options added to every session (e.g. graphOptimizationLevel) */
  sessionOptions?: Record<string, unknown>;
}

interface Loaded {
  session: OrtSessionLike;
  ep: string;
  url: string;
  sha256: string;
  precision: string;
  /** why the weights loaded differ from the precision asked for (effectivePrecision) */
  note?: string;
  ms: { fetch: number; create: number };
  /** why each provider tried before `ep` failed */
  failed: string[];
  /** the Firefox WGSL rewrite's counts were reported (after the first WebGPU run, demo/webgpu-compat.js) */
  compatSaid?: boolean;
  /** the checked weights, kept while the session is on WebGPU so a run-time fallback to WASM need not fetch them again */
  bytes?: Uint8Array;
}

/**
 * A WebGPU shader or pipeline that the browser cannot compile (onnxruntime-web compiles its kernels lazily, at the first
 * `run`, so these errors appear there and not when the session is created). Seen on Firefox, whose WGSL translator (naga)
 * rejects some of the shaders the WebGPU provider generates: such a browser fails every WebGPU model, not only this one.
 */
export const isShaderCompileError = (e: unknown): boolean =>
  /compute pipeline|shader|ShaderStages|program_source|WGSL|createShaderModule|createComputePipeline/i.test(
    String((e as Error)?.message ?? e),
  );

/**
 * Why WebGPU failed at run time in this context (the worker, or the page that runs the backends itself), when the failure
 * was a shader compile error: every later session in this context starts on WASM. Null while WebGPU has not failed so.
 */
let webgpuBroken: string | null = null;
export const webgpuFailure = (): string | null => webgpuBroken;
/** forget a run-time WebGPU failure (tests) */
export function resetWebgpuFailure(): void {
  webgpuBroken = null;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const CAPS = (ep: string): BackendCapabilities => ({
  id: 'onnx',
  gpu: ep === 'webgpu',
  worker: true,
  blend: 'feather',
  viewIndependent: true,
});

/** onnxruntime-web returns float32 outputs as Float32Array; fp16 graphs exported with fp32 outputs do too. */
function asFloat32(d: unknown, name: string): Float32Array {
  if (d instanceof Float32Array) return d;
  if (ArrayBuffer.isView(d) && !(d instanceof DataView)) return Float32Array.from(d as unknown as ArrayLike<number>);
  throw new Error(`output ${name}: not a numeric tensor`);
}

/** A session being loaded (or loaded): the jobs waiting for it, and the controller that stops its download. */
interface Loading {
  p: Promise<Loaded>;
  ctrl: AbortController;
  waiting: number;
  done: boolean;
}

export class OnnxBackend implements Backend {
  readonly id = 'onnx';
  private readonly sessions = new Map<string, Loading>();
  private readonly norms = new Map<string, Promise<NormStats>>();
  /** models whose WebGPU session failed to run (model -> why): their sessions are created on WASM from then on */
  private readonly gpuFailed = new Map<string, string>();
  private reason = '';

  constructor(private readonly host: OnnxHost) {}

  private spec(job: JobDescription): OnnxSpec {
    return checkSpec(job.onnx, job.model);
  }

  private key(job: JobDescription, precision: string): string {
    return `${job.model}|${precision}|${pickFile(job.files, precision).sha256}`;
  }

  /**
   * The session of a model at a precision (fetched, checked and created once, shared by the jobs that ask for it). A job that
   * is cancelled stops waiting at once; when every job waiting for a download has been cancelled, the download stops too
   * (a later job starts it again). Weights larger than the registry's size (or MAX_WEIGHT_BYTES without one) are refused
   * while they stream.
   */
  session(job: JobDescription, precision: string, ctx: TileContext = {}, reuse?: Loaded): Promise<Loaded> {
    const asked = pickFile(job.files, precision);
    const key = this.key(job, precision);
    let l = this.sessions.get(key);
    if (!l) {
      const ctrl = new AbortController();
      const entry: Loading = { ctrl, waiting: 0, done: false, p: this.load(job, precision, asked, ctrl.signal, ctx, reuse) };
      entry.p.then(
        () => (entry.done = true),
        () => {
          if (this.sessions.get(key) === entry) this.sessions.delete(key);
        },
      );
      this.sessions.set(key, entry);
      l = entry;
    }
    if (l.done) return l.p;
    const entry = l;
    entry.waiting++;
    const waited = raceCancel(entry.p, ctx.signal);
    const leave = () => {
      entry.waiting--;
      if (entry.waiting === 0 && !entry.done && ctx.signal?.aborted) {
        if (this.sessions.get(key) === entry) this.sessions.delete(key);
        cancel(entry.ctrl, 'every run waiting for these weights was cancelled');
      }
    };
    waited.then(leave, leave);
    return waited;
  }

  private async load(
    job: JobDescription,
    precision: string,
    asked: OnnxFile,
    signal: AbortSignal,
    ctx: TileContext,
    reuse?: Loaded,
  ): Promise<Loaded> {
    const say = ctx.say ?? (() => {});
    const t0 = now();
    const chosen = await this.host.providers();
    const { f16 } = chosen;
    let { order, reason } = chosen;
    // WebGPU failed to run (this model, or any model with a shader compile error): WASM, even when WebGPU was forced
    const gpuWhy = webgpuBroken ?? this.gpuFailed.get(job.model);
    if (gpuWhy !== undefined && order.includes('webgpu')) {
      order = order.filter((ep) => ep !== 'webgpu');
      if (!order.length) order = ['wasm'];
      reason = `WebGPU failed to run on this browser (${gpuWhy}): WASM`;
    }
    this.reason = reason;
    const eff = effectivePrecision(precision, job.files, order[0], f16);
    const f = eff.precision === precision ? asked : pickFile(job.files, eff.precision);
    const url = fileUrl(f, this.host);
    const ort = await this.host.ort();
    throwIfCancelled(signal);
    let bytes: Uint8Array;
    if (reuse?.bytes && reuse.sha256 === f.sha256) bytes = reuse.bytes;
    else {
      say(`${job.model}: fetching ${f.bytes ? (f.bytes / 1e6).toFixed(1) + ' MB of ' : ''}${eff.precision} weights...`);
      let buf: ArrayBuffer | Uint8Array;
      try {
        buf = await this.host.fetchBytes(url, { signal, maxBytes: f.bytes ?? MAX_WEIGHT_BYTES });
      } catch (e) {
        if (isCancelled(e) || signal.aborted) {
          throwIfCancelled(signal);
          throw e;
        }
        throw new Error(`${job.model}: weights not available at ${url} (${(e as Error).message ?? e})`, { cause: e });
      }
      bytes = await checkBytes(buf, f, `${job.model} weights (${url})`);
    }
    throwIfCancelled(signal);
    const t1 = now();
    const failed: string[] = [];
    for (const ep of order) {
      try {
        // logSeverityLevel 3 (errors only): ONNX Runtime otherwise warns on the console that a graph's small shape computations
        // run on the CPU, which it does by design (the U-Net's pixel-shuffle reshapes; docs/dev/ONNX-BROWSER.md)
        const opts = { executionProviders: [ep], graphOptimizationLevel: 'all', logSeverityLevel: 3, ...this.host.sessionOptions };
        const session = await ort.InferenceSession.create(bytes, opts);
        const compat = ep === 'webgpu' ? webGpuCompatNote() : '';
        say(`${job.model}: ONNX Runtime ${ort.env.versions?.web ?? ''} on ${ep} (${eff.precision}${compat ? `; ${compat}` : ''})`);
        return {
          session,
          ep,
          url,
          sha256: f.sha256,
          precision: eff.precision,
          ...(eff.note ? { note: eff.note } : {}),
          ms: { fetch: Math.round(t1 - t0), create: Math.round(now() - t1) },
          failed,
          ...(ep === 'webgpu' ? { bytes } : {}),
        };
      } catch (e) {
        failed.push(`${ep}: ${String((e as Error).message ?? e).slice(0, 200)}`);
      }
    }
    throw new Error(`${job.model}: no ONNX Runtime session (${failed.join('; ')})`);
  }

  /** the input normalization of a job: the run parameters' `norm`, or the source's acquisition reference (computed once) */
  private norm(job: JobDescription, vol: CropVolume, spec: OnnxSpec): Promise<NormStats | null> {
    if (spec.norm === 'none') return Promise.resolve(null);
    const given = job.params.norm as NormStats | undefined;
    if (given && Number.isFinite(given.center) && given.scale > 0) return Promise.resolve(given);
    const key = JSON.stringify(job.src ?? null);
    let p = this.norms.get(key);
    if (!p) {
      p = (async () => {
        const l = statsLevel(vol.levels);
        const [nz, ny, nx] = vol.levels[l]!.shape as [number, number, number];
        const v = await vol.crop(l, 0, nz, 0, ny, 0, nx);
        return acquisitionStats(v, [nz, ny, nx], vol.levels[l]!.sp, l);
      })();
      this.norms.set(key, p);
      p.catch(() => this.norms.delete(key));
    }
    return p;
  }

  async prepare(job: JobDescription, ctx: TileContext = {}): Promise<PreparedJob> {
    const spec = this.spec(job);
    const vol = await this.host.open(job.src);
    throwIfCancelled(ctx.signal);
    const precision = String(job.params.precision ?? 'fp32');
    const s = await this.session(job, precision, ctx);
    throwIfCancelled(ctx.signal);
    const norm = await this.norm(job, vol, spec);
    const t = tilingFor(job, { backend: 'onnx', levels: vol.levels, onnx: spec, viewIndependent: true, fresh: !!job.fresh });
    const sp = [...vol.levels[job.level]!.sp];
    return {
      key: job.key,
      core: t.core,
      halo: t.halo,
      align: t.align,
      bounds: t.bounds,
      caps: CAPS(s.ep),
      decode: { ...spec.decode, sp },
      params: { norm, precision },
      info: {
        ep: s.ep,
        epReason: this.reason,
        ...(s.failed.length ? { epFailed: s.failed } : {}),
        precision: s.precision,
        ...(s.precision !== precision ? { requested: precision, precisionNote: s.note } : {}),
        weights: { url: s.url, sha256: s.sha256 },
        load_ms: s.ms,
        norm,
        ...(t.replaced ? { replaced: t.replaced } : {}),
      },
    };
  }

  async runTile(prep: PreparedJob, job: JobDescription, tile: Tile, ctx: TileContext = {}): Promise<TileOutput> {
    const spec = this.spec(job);
    const vol = await this.host.open(job.src);
    const precision = String(prep.params?.precision ?? job.params.precision ?? 'fp32');
    let s = await this.session(job, precision, ctx);
    const ort = await this.host.ort();
    const [Y0, Y1, X0, X1] = tile.read;
    const { zA2, zB2 } = job.z;
    const dims = [zB2 - zA2, Y1 - Y0, X1 - X0] as const;
    const t0 = now();
    const raw = await vol.crop(job.level, zA2, zB2, Y0, Y1, X0, X1);
    throwIfCancelled(ctx.signal);
    const pd = paddedShape(dims, spec.multiple);
    const x = padEdge(normalizeInput(raw, (prep.params?.norm as NormStats | null | undefined) ?? null), dims, pd);
    // a cancelled tile stops here, before its work reaches the device
    throwIfCancelled(ctx.signal);
    const t1 = now();
    // WebGPU work cannot be interrupted once submitted: while it runs the worker must not be terminated (#141, as onDevice in
    // local.ts); WASM runs on the CPU and may be replaced as before
    const feeds = () => ({ [spec.input ?? 'x']: new ort.Tensor('float32', x, [1, 1, ...pd]) });
    let onGpu = s.ep === 'webgpu';
    const gpuS = s;
    if (onGpu) ctx.gpu?.(true);
    const gpuDone = () => {
      if (onGpu) ctx.gpu?.(false);
      // ONNX Runtime compiles its shaders on the first run: report the Firefox rewrite's counts once, after it (a failed run
      // reports them in the fallback's message instead, so a failure on Firefox shows whether the rewrite was active)
      const compat = onGpu && !gpuS.compatSaid ? webGpuCompatNote() : '';
      if (compat) {
        gpuS.compatSaid = true;
        ctx.say?.(`${job.model}: WebGPU (${compat})`);
      }
      onGpu = false;
    };
    let res: Record<string, OrtTensorLike>;
    let fellBack: string | undefined;
    try {
      res = await s.session.run(feeds());
    } catch (e) {
      // a WebGPU session that cannot run (its kernels are compiled at the first run: a browser whose WebGPU rejects them fails
      // here, not when the session was created) is replaced by a WASM one, and the tile runs again once on it. A cancelled
      // run is not a WebGPU failure.
      if (s.ep !== 'webgpu' || isCancelled(e) || ctx.signal?.aborted) throw e;
      gpuS.compatSaid = true;
      gpuDone();
      s = await this.fallBack(job, precision, s, e, ctx);
      fellBack = this.gpuFailed.get(job.model) ?? 'run failed';
      throwIfCancelled(ctx.signal);
      res = await s.session.run(feeds());
    } finally {
      gpuDone();
    }
    const t2 = now();
    let float: Float32Array[];
    try {
      float = spec.outputs.map((name) => {
        const o = res[name];
        if (!o) throw new Error(`${job.model}: the network has no output '${name}' (outputs: ${s.session.outputNames.join(', ')})`);
        return cropLow(asFloat32(o.data, name), pd, dims);
      });
    } finally {
      // the copies are made: free the outputs' buffers (GPU or WASM memory) now rather than at garbage collection
      for (const o of Object.values(res)) o.dispose?.();
    }
    return {
      lab: new Uint32Array(0),
      z0: zA2,
      z1: zB2,
      n: 0,
      float,
      channels: [...spec.outputs],
      info: {
        ep: s.ep,
        precision: s.precision,
        shape: pd,
        ms: { read: Math.round(t1 - t0), model: Math.round(t2 - t1) },
        ...(fellBack ? { epFallback: `webgpu -> ${s.ep}: ${fellBack}` } : {}),
      },
    };
  }

  /**
   * After a WebGPU session failed to run: release it, remember that WebGPU fails for this model (and for every model in this
   * context when a shader would not compile), and give the WASM session that replaces it (shared by the tiles that follow).
   */
  private async fallBack(job: JobDescription, precision: string, failed: Loaded, e: unknown, ctx: TileContext): Promise<Loaded> {
    const key = this.key(job, precision);
    const cur = this.sessions.get(key);
    // another tile already replaced it (a WASM session loaded or loading)
    if (cur && !(cur.done && (await cur.p).session === failed.session)) return this.session(job, precision, ctx);
    const shader = isShaderCompileError(e);
    const why = shader ? 'shader compile' : String((e as Error)?.message ?? e).slice(0, 120);
    this.gpuFailed.set(job.model, why);
    if (shader) webgpuBroken = why;
    if (cur && this.sessions.get(key) === cur) this.sessions.delete(key);
    try {
      await failed.session.release?.();
    } catch {
      // a session whose device is lost may not release cleanly; it is dropped either way
    }
    const compat = webGpuCompatNote();
    ctx.say?.(`${job.model}: WebGPU failed on this browser (${why}${compat ? `; ${compat}` : ''}); running on WASM`);
    const s = await this.session(job, precision, ctx, failed);
    if (s.ep === 'webgpu') throw e as Error;
    return s;
  }

  dispose(): void {
    for (const l of this.sessions.values()) {
      cancel(l.ctrl, 'the backend was disposed');
      l.p.then((s) => s.session.release?.()).catch(() => {});
    }
    this.sessions.clear();
  }
}
