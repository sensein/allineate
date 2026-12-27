// The page's segmentation runtime: one object that runs any job from its run parameters. It resolves the model in the
// registry, picks the backend (in the runtime worker, or on the page when no worker can run it), runs the job through the
// runner with the shared tile cache and memory guards, and schedules jobs in lanes (scheduler.ts). A fresh run from the
// view and a regeneration from a shared link call the same `run`.
import type { Backend, TileOutput } from './backend.js';
import { LocalBackends, type DeviceInfo, type OnnxOptions } from './backends/local.js';
import { ByteLru } from './cache.js';
import { raceCancel } from './cancel.js';
import { DEFAULT_GRACE_MS, DEFAULT_START_TIMEOUT_MS, WorkerClient, type GraceMs, type WorkerLike } from './client.js';
import { resolveJob, type JobDescription, type JobSource, type RegistryLike, type SegParams } from './job.js';
import type { Box, DeviceLimits } from './plan.js';
import { DEFAULT_LIMITS, runJob, type JobResult, type RunLimits, type RunProgress } from './runner.js';
import { JobScheduler, type SchedulerEvent } from './scheduler.js';

export interface RuntimeOptions {
  registry: RegistryLike;
  /** URL of the worker module (demo/runtime-worker.js); null runs every backend on the page */
  workerUrl: string | URL | null;
  /** directory of the model files (demo/models/) */
  modelsBase: string;
  /** backends that must run on the page (Pyodide reads the view through the page's Python bridge) */
  pageBackends?: Record<string, Backend>;
  limits?: Partial<RunLimits>;
  /** tile cache budget (bytes; default 512 MiB) */
  cacheBytes?: number;
  /**
   * one budget for the tile cache and the results of the runs in progress together (bytes; default 1 GiB, issue #112): a run
   * evicts cached tiles to make room for its result, and is refused only when the other runs leave too little
   */
  memoryBytes?: number;
  /** how long a worker may stay busy with a cancelled tile before it is replaced (ms; per backend: client.ts GraceMs) */
  graceMs?: GraceMs;
  /**
   * how long a worker may take to start (ms; default 60 s): the first one, after which the page runs the backends itself, and
   * each replacement, after which the requests waiting on it fail
   */
  initTimeoutMs?: number;
  /** exported networks: weights location, ONNX Runtime location, execution provider, threads (passed to the worker in its URL) */
  onnx?: OnnxOptions;
  onEvent?: (e: SchedulerEvent) => void;
}

export interface RunJobOptions {
  signal?: AbortSignal;
  onProgress?: (p: RunProgress) => void;
  say?: (text: string) => void;
  /**
   * other values for the settings that the registry entry declares (`run.settings`), checked by the caller (runProblems): they take the
   * place of those in its onnx.decode. They change how the output is read, not the output, so cached tiles stay good. No link carries them
   */
  settings?: Record<string, unknown>;
  /** a new run from the view (the backend may pick a tiling that the link then stores) */
  fresh?: boolean;
  center?: readonly [number, number];
  /** feather backends: return the blended float outputs too (JobResult.float) */
  keepFloat?: boolean;
  /** awaited before each tile (the scheduler's JobContext.pause: a run from the view goes first; issue #110) */
  pause?: () => Promise<void>;
  /** wraps prepare (the scheduler's JobContext.pauseDuring: a run from the view goes first meanwhile; issue #255) */
  pauseDuring?: <T>(work: Promise<T>) => Promise<T>;
}

/** The worker URL with the ONNX options as query parameters (relative locations are made absolute against the page). */
export function withOnnx(workerUrl: string | URL, o: OnnxOptions | undefined): string | URL {
  if (!o) return workerUrl;
  const page = (globalThis as { location?: { href: string } }).location?.href;
  const u = new URL(String(workerUrl), page);
  const abs = (v: string) => new URL(v, page).href;
  if (o.weightsBase) u.searchParams.set('weights', abs(o.weightsBase));
  if (o.ortBase) u.searchParams.set('ortbase', abs(o.ortBase));
  if (o.ep) u.searchParams.set('ortep', o.ep);
  if (o.threads) u.searchParams.set('threads', String(o.threads));
  return u.href;
}

/** A job whose network's output is read with other values. Only a number that the entry has can change: anything else is refused. */
export function withSettings(job: JobDescription, settings: Record<string, unknown> | undefined): JobDescription {
  const names = Object.keys(settings ?? {});
  if (!names.length) return job;
  const decode = job.onnx?.decode as unknown as Record<string, unknown> | undefined;
  for (const n of names)
    if (!decode || !Object.hasOwn(decode, n) || typeof decode[n] !== 'number' || !Number.isFinite(settings![n]))
      throw new RangeError(`${job.model}: the setting ${n} cannot be changed`);
  return { ...job, onnx: { ...job.onnx!, decode: { ...job.onnx!.decode, ...settings } } };
}

/** The tile cache's own budget (bytes). */
export const DEFAULT_CACHE_BYTES = 512 * 2 ** 20;
/** The cache and the results of the runs in progress together (bytes): with a 768 MiB result running, the cache keeps 256 MiB. */
export const DEFAULT_MEMORY_BYTES = 2 ** 30;

export class SegRuntime {
  readonly scheduler: JobScheduler;
  readonly cache: ByteLru<TileOutput>;
  readonly limits: RunLimits;
  client: WorkerClient | null = null;
  local: LocalBackends | null = null;
  device: DeviceInfo | null = null;
  private ready: Promise<DeviceInfo> | null = null;

  constructor(readonly o: RuntimeOptions) {
    this.scheduler = new JobScheduler({
      lanes: { view: 'latest', link: 'queue', shapes: 'queue' },
      ...(o.onEvent ? { onEvent: o.onEvent } : {}),
    });
    this.cache = new ByteLru<TileOutput>(o.cacheBytes ?? DEFAULT_CACHE_BYTES, Infinity, o.memoryBytes ?? DEFAULT_MEMORY_BYTES);
    this.limits = { ...DEFAULT_LIMITS, ...o.limits };
  }

  /** start the worker (or the page backends) and report the device */
  init(): Promise<DeviceInfo> {
    return (this.ready ??= this.start());
  }

  private async start(): Promise<DeviceInfo> {
    const pageGpu = !!(globalThis.navigator as { gpu?: unknown } | undefined)?.gpu;
    if (this.o.workerUrl && typeof Worker !== 'undefined') {
      const url = withOnnx(this.o.workerUrl, this.o.onnx);
      // the same start budget bounds the first worker and every replacement (client.ts): a worker that does not start in time
      // fails what waits on it
      const client = new WorkerClient(
        () => new Worker(url, { type: 'module' }) as unknown as WorkerLike,
        this.o.graceMs ?? DEFAULT_GRACE_MS,
        this.o.initTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
      );
      try {
        const info = (await client.init()) as DeviceInfo;
        if (info.gpu || !pageGpu) {
          this.client = client;
          return (this.device = info);
        }
      } catch {
        /* no worker: run on the page */
      }
      client.dispose();
    }
    this.local = new LocalBackends(this.o.modelsBase, 'page', this.o.onnx ?? {});
    return (this.device = await this.local.init());
  }

  /** the device limits the planner uses (null without WebGPU) */
  deviceLimits(): DeviceLimits | null {
    return this.device?.limits ?? null;
  }

  backend(id: string): Backend {
    const page = this.o.pageBackends?.[id];
    if (page) return page;
    if (this.client) return this.client.backend(id);
    if (this.local) return this.local.backend(id);
    throw new Error('the segmentation runtime has not started');
  }

  /** run parameters -> job description, resolved in the registry */
  resolve(P: SegParams, fresh = false): JobDescription {
    return resolveJob(P, this.o.registry, { fresh });
  }

  /** run a job now (callers that need ordering submit it to the scheduler) */
  async run(P: SegParams, o: RunJobOptions = {}): Promise<JobResult> {
    await this.init();
    const job = withSettings(this.resolve(P, !!o.fresh), o.settings);
    return runJob(job, this.backend(job.backend!), { ...this.limits, cache: this.cache, ...o });
  }

  /** the exposure window of a field of view (in the worker when there is one) */
  async exposure(
    src: JobSource,
    level: number,
    zl: number,
    box: Box,
    signal?: AbortSignal,
  ): Promise<{ lo: number; hi: number; gamma: number }> {
    await this.init();
    if (this.client) return this.client.exposure(src, level, zl, box, signal);
    return raceCancel(this.local!.exposure(src, level, zl, box), signal);
  }

  /** counters for the status panel and the tests */
  stats(): Record<string, unknown> {
    return {
      where: this.device?.where ?? null,
      scheduler: { ...this.scheduler.stats, running: this.scheduler.running, queued: this.scheduler.queued },
      cache: this.cache.stats,
      worker: this.client ? { ...this.client.stats, inFlight: this.client.inFlight } : null,
    };
  }
}
