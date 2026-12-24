// Backends that run in this JavaScript context: the runtime's worker (worker.ts), or the page when no worker can be used.
// They wrap the pilot's engines (demo/engine.js, demo/hier.js through demo/seg.js; demo/nd/nd-seg.js) without changing what
// they compute: a tile is the pilot's tile (same crop, same program, same labelling), only the orchestration moved to the
// runner. Browser-only (WebGPU, fetch, the zarr reader); the pure logic they use is unit-tested in node.
import { GPUEngine, parseProgram, type Program } from '@legacy/engine.js';
import { isHier, parseHier, type HierProgram } from '@legacy/hier.js';
import { components3 } from '@legacy/instances.js';
import { REF, ndInfo, ndJobStart, refTile } from '@legacy/nd/nd-seg.js';
import { FAMILIES } from '@legacy/route.js';
import { adjustLogVol, labelVolume, recommendExposure, segRegion, segVolume, type VolumeLike } from '@legacy/seg.js';
import { Slab, Zarr } from '@legacy/zarr.js';
import { Joins, type JoinAsset } from '@hwseg/core';
import type { Backend, BackendCapabilities, Detection, PreparedJob, TileContext, TileOutput } from '../backend.js';
import { ByteLru } from '../cache.js';
import { throwIfCancelled } from '../cancel.js';
import { ONNX_BACKENDS, PROGRAM_BACKENDS, REF_BACKENDS, tilingFor } from '../geometry.js';
import type { JobDescription, JobSource } from '../job.js';
import { chooseProviders, readCapped } from '../onnx.js';
import { OnnxBackend, type CropVolume, type OrtLike } from './onnx.js';
import { loadOrt, ortBase } from './ort.js';
import { RawVolume } from '../raw.js';
import { SyntheticVolume } from '../synthetic.js';
import type { Box, DeviceLimits } from '../plan.js';
import { cropToCore, type Tile } from '../tiler.js';

/** What the context can run, reported by init(). */
export interface DeviceInfo {
  where: 'worker' | 'page';
  gpu: boolean;
  limits: DeviceLimits | null;
  adapter: { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean; f16?: boolean } | null;
  error?: string;
}

/**
 * Run one call of the legacy segmentation code (segVolume, segRegion, recommendExposure) around its GPU work: a cancelled
 * request stops when its crop has been read, before any work reaches the device (submitted GPU work cannot be interrupted,
 * and terminating the worker then stalls the browser's GPU process: issue #141), and ctx.gpu is told while the work runs on
 * `engine` (never when there is none). Work submitted in steps (hier programs: `between`, issue #163) reports the device
 * idle between two steps and stops there when the request was cancelled, so a cancel waits for one step, not the whole slab.
 */
export async function onDevice<T>(
  ctx: TileContext,
  engine: GPUEngine | null,
  call: (onStage: (stage: 'fetch' | 'run') => void, between: () => void) => Promise<T>,
): Promise<T> {
  let on = false;
  try {
    return await call(
      (stage) => {
        if (stage !== 'run') return;
        throwIfCancelled(ctx.signal);
        // only work on a real device holds the worker: a call that runs on the CPU (no engine) may be replaced as before
        if (engine && !on) ctx.gpu?.((on = true));
      },
      () => {
        // the step before has run and the next is not submitted: the worker may be replaced here, and a cancel stops the call
        if (on) ctx.gpu?.((on = false));
        throwIfCancelled(ctx.signal);
        if (engine) ctx.gpu?.((on = true));
      },
    );
  } finally {
    if (on) ctx.gpu?.(false);
  }
}

interface Rec {
  lo: number;
  hi: number;
  gamma: number;
}

/** Volumes by source (zarr strip or stitched slab), opened once (a few kept). */
class Volumes {
  private readonly m = new ByteLru<Promise<VolumeLike>>(6, 6);
  private readonly joins: Joins;
  constructor(private readonly base: string) {
    let assets: Promise<JoinAsset[]> | null = null;
    const site = new URL('../', base).href; // `base` is the folder of the models
    this.joins = new Joins(site, () => {
      assets ??= fetch(new URL('assets.json', site)).then((r) => {
        if (!r.ok) throw new Error(`assets.json: HTTP ${r.status}`);
        return r.json() as Promise<JoinAsset[]>;
      });
      assets.catch(() => (assets = null));
      return assets;
    });
  }
  open(src: JobSource | null): Promise<VolumeLike> {
    if (!src || (!src.ids.length && !src.synthetic && !src.raw)) return Promise.reject(new Error('the job names no image source'));
    if (src.synthetic) return Promise.resolve(new SyntheticVolume(src.synthetic));
    const key = src.raw
      ? 'raw:' + src.raw.url
      : src.ids.join('+') + (src.virtual ? 'v' : '') + (src.seams ? 's' : '') + (src.joined ? 'j' : '');
    if (src.raw) {
      let r = this.m.get(key);
      if (!r) this.m.set(key, (r = Promise.resolve(new RawVolume(src.raw, this.base) as unknown as VolumeLike)), 1);
      return r;
    }
    let p = this.m.get(key);
    if (!p) {
      p = (async () => {
        if (src.virtual || src.ids.length > 1) {
          const s = new Slab(src.ids);
          await s.init();
          if (src.virtual && src.seams) await s.setSeams(true);
          const join =
            src.virtual && src.joined
              ? await this.joins.of(s).catch((e: Error) => {
                  throw new Error(`the corrected places of the strips could not be read (${e.message}); reload the page`);
                })
              : null;
          return join ? s.joined(join, true) : s;
        }
        const z = new Zarr(src.ids[0]!);
        await z.init();
        return z;
      })();
      this.m.set(key, p, 1);
      p.catch(() => this.m.delete(key));
    }
    return p;
  }
}

/** Programs by model key (demo/models/index.json), fetched and parsed once. */
class Programs {
  private index: Promise<Record<string, { file: string }>> | null = null;
  private readonly progs = new Map<string, Promise<Program | HierProgram>>();
  constructor(private readonly base: string) {}
  get(key: string): Promise<Program | HierProgram> {
    let p = this.progs.get(key);
    if (!p) {
      p = (async () => {
        this.index ??= fetch(new URL('index.json', this.base)).then((r) => {
          if (!r.ok) throw new Error(`model index: HTTP ${r.status}`);
          return r.json() as Promise<Record<string, { file: string }>>;
        });
        const e = (await this.index)[key];
        if (!e) throw new Error(`model '${key}' is not in models/index.json`);
        const r = await fetch(new URL(e.file, this.base));
        if (!r.ok) throw new Error(`model '${key}': HTTP ${r.status}`);
        const t = await r.text();
        return isHier(t) ? parseHier(t) : parseProgram(t);
      })();
      this.progs.set(key, p);
      p.catch(() => this.progs.delete(key));
    }
    return p;
  }
}

const caps = (id: string, gpu: boolean, viewIndependent: boolean): BackendCapabilities => ({
  id,
  gpu,
  worker: true,
  blend: 'crop',
  viewIndependent,
});

/** objects of a tile whose centre lies in its core and in the job's slab, in level coordinates */
function keepObjects(objs: readonly Detection[], tile: Tile, job: JobDescription): Detection[] {
  const [Y0, , X0] = tile.read;
  const [cy0, cy1, cx0, cx1] = tile.core;
  const out: Detection[] = [];
  for (const c of objs) {
    const y = Y0 + c.y;
    const x = X0 + c.x;
    const z = job.z.zA2 + c.z;
    if (y >= cy0 && y < cy1 && x >= cx0 && x < cx1 && z >= job.z.zA - 0.5 && z < job.z.zB - 0.5) out.push({ ...c, y, x, z });
  }
  return out;
}

const u32 = (a: Uint8Array | Uint32Array): Uint32Array => (a instanceof Uint32Array ? a : Uint32Array.from(a));

/** Where exported networks get ONNX Runtime and their weights, and how they run (RuntimeOptions.onnx; the worker's URL parameters). */
export interface OnnxOptions {
  /** base URL of registry files given by `name` (default: models/weights/ on the site); files with a `url` (the U-Net's, on Hugging Face) ignore it. */
  weightsBase?: string;
  /** base URL of the two ONNX Runtime Web files (default: the site's vendored copy); they are sha256-checked wherever they come from */
  ortBase?: string;
  /** force an execution provider ('webgpu' or 'wasm'); default: WebGPU, WASM as fallback and on software adapters */
  ep?: string | null;
  /** WASM threads (default: up to 4 if cross-origin isolated, else 1) */
  threads?: number;
}

/** The backends of one context, sharing one WebGPU device, the volume readers and the parsed programs. */
export class LocalBackends {
  engine: GPUEngine | null = null;
  readonly volumes: Volumes;
  readonly programs: Programs;
  private info: Promise<DeviceInfo> | null = null;
  private readonly backends = new Map<string, Backend>();

  private ortP: Promise<OrtLike> | null = null;

  constructor(
    readonly modelsBase: string,
    readonly where: 'worker' | 'page',
    readonly onnx: OnnxOptions = {},
  ) {
    this.programs = new Programs(modelsBase);
    this.volumes = new Volumes(modelsBase);
  }

  /** create the WebGPU device (once); the reference models run without one */
  init(): Promise<DeviceInfo> {
    return (this.info ??= (async (): Promise<DeviceInfo> => {
      const gpu = (globalThis.navigator as { gpu?: { requestAdapter(): Promise<unknown> } } | undefined)?.gpu;
      if (!gpu) return { where: this.where, gpu: false, limits: null, adapter: null, error: 'WebGPU not available' };
      try {
        this.engine = await GPUEngine.create();
        const ad = (await gpu.requestAdapter()) as {
          info?: Record<string, unknown>;
          isFallbackAdapter?: boolean;
          features?: { has(f: string): boolean };
        } | null;
        const i = ad?.info ?? {};
        return {
          where: this.where,
          gpu: true,
          limits: { ...this.engine.limits },
          adapter: {
            vendor: String(i.vendor ?? ''),
            architecture: String(i.architecture ?? ''),
            description: String(i.description ?? ''),
            isFallbackAdapter: !!(i.isFallbackAdapter ?? ad?.isFallbackAdapter),
            f16: !!ad?.features?.has('shader-f16'),
          },
        };
      } catch (e) {
        return { where: this.where, gpu: false, limits: null, adapter: null, error: String((e as Error).message ?? e) };
      }
    })());
  }

  private needEngine(): GPUEngine {
    if (!this.engine) throw new Error('no WebGPU: segmentation unavailable');
    return this.engine;
  }

  /** the exposure window of a field of view (the `exposure` program over a mosaic of patches), rounded as links store it */
  async exposure(src: JobSource, level: number, zl: number, box: Box, ctx: TileContext = {}): Promise<Rec> {
    await this.init();
    const vol = await this.volumes.open(src);
    const prog = (await this.programs.get('exposure')) as Program;
    const engine = this.needEngine();
    const r = await onDevice(ctx, engine, (onStage) => recommendExposure(vol, engine, prog, level, zl, ...box, { onStage }));
    return { lo: +r.lo.toFixed(4), hi: +r.hi.toFixed(4), gamma: +r.gamma.toFixed(4) };
  }

  backend(id: string): Backend {
    let b = this.backends.get(id);
    if (!b) {
      if (PROGRAM_BACKENDS.has(id) || id === 'composite') b = this.programBackend(id);
      else if (REF_BACKENDS.has(id)) b = this.refBackend(id);
      else if (ONNX_BACKENDS.has(id)) b = this.onnxBackend();
      else throw new Error(`no backend '${id}' in this context`);
      this.backends.set(id, b);
    }
    return b;
  }

  private programBackend(id: string): Backend {
    const capsOf = (): BackendCapabilities => caps(id, true, id === 'webgpu-hier');
    return {
      id,
      prepare: async (job: JobDescription, ctx: TileContext = {}): Promise<PreparedJob> => {
        await this.init();
        const engine = this.needEngine();
        const vol = await this.volumes.open(job.src);
        throwIfCancelled(ctx.signal);
        const prog = job.onePass ? null : await this.programs.get(job.model);
        const c = capsOf();
        const t = tilingFor(job, {
          backend: id,
          levels: vol.levels,
          prog,
          limits: engine.limits,
          viewIndependent: c.viewIndependent,
          fresh: !!job.fresh,
        });
        return {
          key: job.key,
          core: t.core,
          halo: t.halo,
          align: t.align,
          bounds: t.bounds,
          caps: c,
          info: { ...(t.tokens ? { tokens: t.tokens } : {}), ...(t.replaced ? { replaced: t.replaced } : {}) },
        };
      },
      runTile: async (prep, job, tile, ctx = {}): Promise<TileOutput> => {
        await this.init();
        const engine = this.needEngine();
        const vol = await this.volumes.open(job.src);
        const P = job.params;
        const rec = P.rec as Rec | undefined;
        const adjust = rec ? (v: Float32Array) => adjustLogVol(v, rec.lo, rec.hi, { b: 0, c: 1, g: rec.gamma }) : null;
        throwIfCancelled(ctx.signal);
        if (job.onePass) return this.regionsTile(job, tile, vol, engine, adjust, ctx);
        const prog = await this.programs.get(job.model);
        const [Y0, Y1, X0, X1] = tile.read;
        const { zA2, zB2 } = job.z;
        const t0 = performance.now();
        const r = await onDevice(ctx, engine, (onStage, between) =>
          segVolume(vol, engine, prog, job.level, zA2, zB2, Y0, Y1, X0, X1, adjust, { halo: false, onStage, between }),
        );
        const t1 = performance.now();
        // where the time goes: reading + the program on the GPU + readback, then labelling on the CPU (for the benchmarks)
        const info = () => ({ ms: { model: Math.round(t1 - t0), labels: Math.round(performance.now() - t1) } });
        if (job.output === 'classes' || job.kind === 'vessels') {
          const fam = FAMILIES[String(P.family ?? job.model)];
          if (!fam) throw new Error(`no model family for ${job.model}`);
          const lab = cropToCore(u32(labelVolume(fam.kind, r)), tile.read, tile.core, r.nz);
          return { lab, z0: zA2, z1: zA2 + r.nz, n: 0, info: info() };
        }
        const t3 = components3(r.out.seg!, r.dims, r.ox, r.oy, r.w, r.h, r.nz, 0);
        return {
          lab: cropToCore(t3.lab, tile.read, tile.core, r.nz),
          z0: zA2,
          z1: zA2 + r.nz,
          n: t3.n,
          objs: keepObjects(t3.objs as unknown as Detection[], tile, job),
          info: info(),
        };
      },
    };
  }

  /** exported networks: ONNX Runtime Web (one per context, integrity-checked), weights by URL with a sha256 check */
  private onnxBackend(): Backend {
    const siteBase = new URL('../', this.modelsBase).href;
    const o = this.onnx;
    return new OnnxBackend({
      open: (src) => this.volumes.open(src) as Promise<CropVolume>,
      ort: () => {
        if (!this.ortP) {
          const p = loadOrt({ base: o.ortBase ?? ortBase(siteBase), ...(o.threads ? { threads: o.threads } : {}) });
          this.ortP = p;
          p.catch(() => {
            if (this.ortP === p) this.ortP = null;
          });
        }
        return this.ortP;
      },
      fetchBytes: async (url, { signal, maxBytes }) => {
        const r = await fetch(url, signal ? { signal } : {});
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return readCapped(r, maxBytes);
      },
      providers: async () => {
        const d = await this.init();
        return {
          ...chooseProviders({ force: o.ep ?? null, gpu: d.gpu, adapter: d.adapter }),
          ...(d.adapter ? { f16: !!d.adapter.f16 } : {}),
        };
      },
      siteBase,
      weightsBase: o.weightsBase ?? new URL('weights/', this.modelsBase).href,
    });
  }

  /** one-pass region maps: hierarchical regions (labels 1-6 depth bands, 7 white matter, 8 tissue) or the composite model */
  private async regionsTile(
    job: JobDescription,
    tile: Tile,
    vol: VolumeLike,
    engine: GPUEngine,
    adjust: ((v: Float32Array) => Float32Array) | null,
    ctx: TileContext,
  ): Promise<TileOutput> {
    const [y0, y1, x0, x1] = tile.core;
    const zl = job.z.zA;
    if (job.backend !== 'composite') {
      const prog = await this.programs.get(job.model);
      const r = await onDevice(ctx, engine, (onStage, between) =>
        segRegion(vol, engine, prog, job.level, zl, y0, y1, x0, x1, null, { halo: false, onStage, between }),
      );
      const { w, h } = r;
      const lab = new Uint32Array(w * h);
      const names = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'WM'];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (r.oy + y) * r.dims[2]! + r.ox + x;
          let k = 0;
          for (let n = 0; n < names.length; n++) {
            if (r.out[names[n]!]![i]! > 0.5) {
              k = n + 1;
              break;
            }
          }
          if (!k && r.out.tissue![i]! > 0.5) k = 8;
          lab[y * w + x] = k;
        }
      }
      return { lab, z0: zl, z1: zl + 1, n: 0 };
    }
    // composite regions: tissue program + cortex / white-matter program; 1 = gray matter, 2 = white matter
    const [kt, kc] = job.components ?? ['fable_tissue', 'fable_cortex_wm'];
    const [pT, pC] = [await this.programs.get(kt!), await this.programs.get(kc!)];
    const rT = await onDevice(ctx, engine, (onStage) =>
      segRegion(vol, engine, pT, job.level, zl, y0, y1, x0, x1, adjust, { halo: false, onStage }),
    );
    const rC = await onDevice(ctx, engine, (onStage) =>
      segRegion(vol, engine, pC, job.level, zl, y0, y1, x0, x1, adjust, { halo: false, onStage }),
    );
    const { w, h } = rT;
    const tis = new Uint8Array(w * h);
    const wm = new Uint8Array(w * h);
    const lab = new Uint32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const q = y * w + x;
        tis[q] = rT.out.tissue![(rT.oy + y) * rT.dims[2]! + rT.ox + x]! > 0.5 ? 1 : 0;
        wm[q] = rC.out.wm![(rC.oy + y) * rC.dims[2]! + rC.ox + x]! > 0.5 ? 1 : 0;
        lab[q] = tis[q] ? (wm[q] ? 2 : 1) : 0;
      }
    }
    return { lab, z0: zl, z1: zl + 1, n: 0, extra: { tis, wm } };
  }

  private refBackend(id: string): Backend {
    return {
      id,
      prepare: async (job: JobDescription): Promise<PreparedJob> => {
        await this.init();
        const vol = await this.volumes.open(job.src);
        const M = REF[job.kind];
        if (!M) throw new Error(`unknown reference model ${job.kind}`);
        ndJobStart(job.kind);
        const t = tilingFor(job, { backend: id, levels: vol.levels, M, viewIndependent: false, fresh: !!job.fresh });
        // the provider is known once the model's session exists (an earlier job); each tile reports the one it ran on
        const { ep } = ndInfo(job.kind);
        return {
          key: job.key,
          core: t.core,
          halo: t.halo,
          align: t.align,
          bounds: t.bounds,
          caps: caps(id, false, false),
          ...(ep ? { variant: { ep } } : {}),
        };
      },
      runTile: async (prep, job, tile, ctx = {}): Promise<TileOutput> => {
        const vol = await this.volumes.open(job.src);
        const P = job.params;
        const M = REF[job.kind]!;
        const ves = M.kind === 'vessels';
        const [Y0, Y1, X0, X1] = tile.read;
        const { zA2, zB2 } = job.z;
        const Z = zB2 - zA2;
        const H = Y1 - Y0;
        const W = X1 - X0;
        const data = await vol.crop(job.level, zA2, zB2, Y0, Y1, X0, X1, undefined, ctx.signal);
        throwIfCancelled(ctx.signal);
        const say = ctx.say ?? (() => {});
        const r = await refTile(job.kind, data, [Z, H, W], vol.levels[job.level]!.sp, {
          diamUm: P.diamUm as number,
          norm: (P.norm as Rec | null) ?? null,
          idBase: 0,
          say,
          onPlane: (k, n) => say(`${job.kind}: plane ${k}/${n}`),
        });
        const full = ves ? r.cls! : r.lab!;
        const objs = ves ? [] : keepObjects((r.objs ?? []) as unknown as Detection[], tile, job);
        const info = ndInfo(job.kind) as unknown as Record<string, unknown>;
        const variant = typeof info.ep === 'string' ? { variant: { ep: info.ep } } : {};
        return { lab: cropToCore(u32(full), tile.read, tile.core, Z), z0: zA2, z1: zB2, n: ves ? 0 : (r.n ?? 0), objs, info, ...variant };
      },
    };
  }
}
