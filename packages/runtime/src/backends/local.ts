// The backends that run in this JavaScript context: the runtime's worker (worker.ts), or the page when no worker can be used.
// Browser-only (WebGPU, fetch, the zarr reader); the pure logic they use is unit-tested in node.
import { Slab, Zarr } from '@legacy/zarr.js';
import { Joins, type JoinAsset } from '@allineate/core';
import type { Backend } from '../backend.js';
import { ByteLru } from '../cache.js';
import type { JobSource } from '../job.js';
import { chooseProviders, readCapped } from '../onnx.js';
import { OnnxBackend, type CropVolume, type OrtLike } from './onnx.js';
import { loadOrt, ortBase } from './ort.js';
import { RawVolume } from '../raw.js';
import { SyntheticVolume } from '../synthetic.js';

/** what is used of packages/app/site/dandi-files.js, which is built beside this module */
interface SiteFiles {
  siteFiles(site: string, ask: boolean): { load(): Promise<{ rows(): JoinAsset[] }> };
}

/** What the context can run, reported by init(). */
export interface DeviceInfo {
  where: 'worker' | 'page';
  gpu: boolean;
  adapter: { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean; f16?: boolean } | null;
  error?: string;
}

/** Volumes by source (zarr strip or stitched slab), opened once (a few kept). */
/** the strips of the page (packages/app/src/dandi-files.ts); in a worker they are read here, from the copy that the browser keeps */
const siteRows = (site: string) => async (): Promise<readonly JoinAsset[]> => {
  const m = (await import(new URL('dandi-files.js', site).href)) as SiteFiles;
  return (await m.siteFiles(site, false).load()).rows();
};

export class Volumes {
  private readonly m = new ByteLru<Promise<CropVolume>>(6, 6);
  private readonly joins: Joins;
  private readonly rows: () => Promise<readonly JoinAsset[]>;
  constructor(
    private readonly base: string,
    rows?: () => Promise<readonly JoinAsset[]>,
  ) {
    const site = new URL('../', base).href; // `base` is the folder of the models
    this.rows = rows ?? siteRows(site);
    this.joins = new Joins(site, () => this.rows());
  }
  open(src: JobSource | null): Promise<CropVolume> {
    if (!src || (!src.ids.length && !src.synthetic && !src.raw)) return Promise.reject(new Error('the job names no image source'));
    if (src.synthetic) return Promise.resolve(new SyntheticVolume(src.synthetic));
    const key = src.raw
      ? 'raw:' + src.raw.url
      : src.ids.join('+') + (src.virtual ? 'v' : '') + (src.seams ? 's' : '') + (src.joined ? 'j' : '');
    if (src.raw) {
      let r = this.m.get(key);
      if (!r) this.m.set(key, (r = Promise.resolve(new RawVolume(src.raw, this.base) as CropVolume)), 1);
      return r;
    }
    let p = this.m.get(key);
    if (!p) {
      p = (async () => {
        if (src.virtual || src.ids.length > 1) {
          const s = new Slab(src.ids);
          await s.init();
          if (src.virtual && src.seams) await s.setSeams(true);
          // as the page opens it (ng-hook.js, getSlab): the grid of the stated places is that of the corrected ones, too, and boxes count from its start
          // The page can know strips that this list does not: the API gave them for a changed slab. Without them there is no join, and results would lie wrong
          if (src.virtual && src.joined) {
            const listed = new Set((await this.rows()).map((a) => a.zarr));
            if (src.ids.some((id) => !listed.has(id)))
              throw new Error(
                "strips of this slab were replaced on DANDI too lately to run a model on it; reload the page and try again once DANDI's list of files is newer",
              );
          }
          const join = src.virtual
            ? await this.joins.of(s).catch((e: Error) => {
                if (!src.joined && !s.members.some((m) => m.filled)) return null;
                throw new Error(`the corrected places of the strips could not be read (${e.message}); reload the page`);
              })
            : null;
          return join ? (src.joined ? s.joined(join, true) : s.widen(join)) : s;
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

interface Adapter {
  info?: Record<string, unknown>;
  isFallbackAdapter?: boolean;
  features?: { has(f: string): boolean };
  requestDevice(): Promise<{ destroy(): void }>;
}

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

/** The backends of one context, sharing the volume readers. */
export class LocalBackends {
  readonly volumes: Volumes;
  private info: Promise<DeviceInfo> | null = null;
  private readonly backends = new Map<string, Backend>();

  private ortP: Promise<OrtLike> | null = null;

  constructor(
    readonly modelsBase: string,
    readonly where: 'worker' | 'page',
    readonly onnx: OnnxOptions = {},
  ) {
    this.volumes = new Volumes(modelsBase);
  }

  /** whether a WebGPU device can be had here, asked once (ONNX Runtime makes its own); the networks can run without one */
  init(): Promise<DeviceInfo> {
    return (this.info ??= (async (): Promise<DeviceInfo> => {
      const gpu = (globalThis.navigator as { gpu?: { requestAdapter(): Promise<Adapter | null> } } | undefined)?.gpu;
      if (!gpu) return { where: this.where, gpu: false, adapter: null, error: 'WebGPU not available' };
      try {
        const ad = await gpu.requestAdapter();
        if (!ad) throw new Error('no WebGPU adapter');
        (await ad.requestDevice()).destroy();
        const i = ad.info ?? {};
        return {
          where: this.where,
          gpu: true,
          adapter: {
            vendor: String(i.vendor ?? ''),
            architecture: String(i.architecture ?? ''),
            description: String(i.description ?? ''),
            isFallbackAdapter: !!(i.isFallbackAdapter ?? ad.isFallbackAdapter),
            f16: !!ad.features?.has('shader-f16'),
          },
        };
      } catch (e) {
        return { where: this.where, gpu: false, adapter: null, error: String((e as Error).message ?? e) };
      }
    })());
  }

  backend(id: string): Backend {
    let b = this.backends.get(id);
    if (!b) {
      if (id !== 'onnx') throw new Error(`no backend '${id}' in this context`);
      b = this.onnxBackend();
      this.backends.set(id, b);
    }
    return b;
  }

  /** exported networks: ONNX Runtime Web (one per context, integrity-checked), weights by URL with a sha256 check */
  private onnxBackend(): Backend {
    const siteBase = new URL('../', this.modelsBase).href;
    const o = this.onnx;
    return new OnnxBackend({
      open: (src) => this.volumes.open(src),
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
}
