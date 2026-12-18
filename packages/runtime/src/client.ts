// The page side of the runtime worker: requests over postMessage, cancellation, and a stuck-worker guard. On cancel the worker
// is told to stop; the request's promise stays open so that a tile that finishes anyway still reaches the tile cache (the
// runner itself rejects at once, runner.ts). If the worker is still busy with a cancelled request after its grace time (a GPU
// tile cannot be interrupted), it is terminated and a fresh one takes over the requests that were not cancelled, so a cancel
// never leaves the next run waiting for long. A fresh worker loses the WebGPU device, the compiled programs and any ONNX
// session, so the grace time depends on the backend (DEFAULT_GRACE_MS), and a cancelled 'prepare' (weights, sessions,
// programs) never replaces the worker. Replies are checked (protocol.ts): a bad one fails its request instead of hanging it.
import type { Backend, PreparedJob, TileContext, TileOutput } from './backend.js';
import { CancelledError, cancelReason, raceCancel } from './cancel.js';
import type { JobDescription, JobSource } from './job.js';
import type { Box } from './plan.js';
import { replyProblem, type WorkerReply, type WorkerRequest } from './protocol.js';
import type { Tile } from './tiler.js';

/** The parts of the Worker API the client uses (a fake implements it in the unit tests). */
export interface WorkerLike {
  postMessage(msg: WorkerRequest): void;
  terminate(): void;
  onmessage: ((ev: { data: WorkerReply }) => void) | null;
  onerror: ((ev: { message?: string }) => void) | null;
}

type RequestBody = WorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

/**
 * How long the worker may stay busy with a cancelled request before it is replaced (ms): one number for every request, or
 * a table keyed by the backend of a tile ('webgpu-hier', ...) or by the request type ('exposure'), with 'default' for the
 * rest. A cancelled 'prepare' never replaces the worker.
 */
export type GraceMs = number | Readonly<Record<string, number>>;

/**
 * The WGSL program backends (tiles of seconds; the device and programs are quick to rebuild) are replaced after 1.5 s; the
 * reference and network backends, whose tiles take seconds to minutes and whose sessions cost seconds to rebuild, after 30 s.
 */
export const DEFAULT_GRACE_MS: Readonly<Record<string, number>> = {
  'webgpu-program': 1500,
  'webgpu-hier': 1500,
  exposure: 1500,
  default: 30000,
};
interface Pending {
  body: RequestBody;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  say?: (t: string) => void;
  cancelled?: string;
}

export interface WorkerClientStats {
  requests: number;
  cancelled: number;
  /** workers terminated because a cancelled request kept them busy past the grace time */
  terminated: number;
  /** workers started */
  started: number;
}

export class WorkerClient {
  private w: WorkerLike | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private initValue: Promise<unknown> | null = null;
  readonly stats: WorkerClientStats = { requests: 0, cancelled: 0, terminated: 0, started: 0 };

  constructor(
    private readonly spawn: () => WorkerLike,
    readonly graceMs: GraceMs = DEFAULT_GRACE_MS,
  ) {}

  /** the grace time of a request (ms), or null: never replace the worker for it */
  graceFor(body: RequestBody): number | null {
    if (body.type === 'prepare') return null;
    const g = this.graceMs;
    if (typeof g === 'number') return g;
    const key = body.type === 'tile' ? (body.job.backend ?? '') : body.type;
    return g[key] ?? g['default'] ?? 1500;
  }

  private worker(): WorkerLike {
    if (this.w) return this.w;
    const w = this.spawn();
    this.stats.started++;
    w.onmessage = (ev) => this.onReply(ev.data as unknown);
    w.onerror = (ev) => this.fail(new Error(`runtime worker failed: ${ev.message ?? 'error'}`));
    this.w = w;
    return w;
  }

  /** the worker's device report (asked again after a restart) */
  init(): Promise<unknown> {
    if (!this.initValue) {
      const p = this.request({ type: 'init' });
      this.initValue = p;
      p.catch(() => (this.initValue = null));
    }
    return this.initValue;
  }

  /**
   * Send a request. An abort of `signal` tells the worker to stop; the returned promise still settles with what the worker
   * answers (callers race it against their signal: raceCancel).
   */
  request<T = unknown>(body: RequestBody, o: { signal?: AbortSignal; say?: (t: string) => void } = {}): Promise<T> {
    const { signal } = o;
    if (signal?.aborted) return Promise.reject(new CancelledError(cancelReason(signal)));
    const w = this.worker();
    const id = this.nextId++;
    this.stats.requests++;
    return new Promise<T>((resolve, reject) => {
      // the job's signal outlives its requests (one per tile): the listener goes once the request settles
      const onAbort = (): void => this.cancelRequest(id, (signal && cancelReason(signal)) || 'cancelled');
      const detach = (): void => signal?.removeEventListener('abort', onAbort);
      const p: Pending = {
        body,
        resolve: (v) => {
          detach();
          resolve(v as T);
        },
        reject: (e) => {
          detach();
          reject(e);
        },
        ...(o.say ? { say: o.say } : {}),
      };
      this.pending.set(id, p);
      signal?.addEventListener('abort', onAbort, { once: true });
      w.postMessage({ ...body, id } as WorkerRequest);
    });
  }

  private cancelRequest(id: number, reason: string): void {
    const p = this.pending.get(id);
    if (!p || p.cancelled !== undefined) return;
    p.cancelled = reason;
    this.stats.cancelled++;
    const w = this.w;
    w?.postMessage({ id: this.nextId++, type: 'cancel', target: id, reason });
    const grace = this.graceFor(p.body);
    if (grace === null) return;
    setTimeout(() => {
      if (this.pending.get(id) === p && this.w === w) this.restart();
    }, grace);
  }

  /** terminate a worker kept busy by a cancelled request; a fresh one takes over the requests that were not cancelled */
  private restart(): void {
    if (!this.w) return;
    this.stats.terminated++;
    this.w.terminate();
    this.w = null;
    this.initValue = null;
    const keep: [number, Pending][] = [];
    for (const [id, p] of this.pending) {
      if (p.cancelled !== undefined) p.reject(new CancelledError(p.cancelled));
      else keep.push([id, p]);
    }
    this.pending.clear();
    if (!keep.length) return;
    const w = this.worker();
    for (const [id, p] of keep) {
      this.pending.set(id, p);
      w.postMessage({ ...p.body, id } as WorkerRequest);
    }
  }

  private onReply(raw: unknown): void {
    const problem = replyProblem(raw);
    if (problem) {
      // a reply with an id fails that request; one without an id cannot be matched to a request and is dropped
      const id = (raw as { id?: unknown } | null)?.id;
      const p = typeof id === 'number' ? this.pending.get(id) : undefined;
      if (p && typeof id === 'number') {
        this.pending.delete(id);
        p.reject(new Error(`runtime worker sent a bad reply: ${problem}`));
      }
      return;
    }
    const m = raw as WorkerReply;
    const p = this.pending.get(m.id);
    if (!p) return;
    if (m.type === 'say') {
      if (p.cancelled === undefined) p.say?.(m.text);
      return;
    }
    this.pending.delete(m.id);
    if (m.type === 'ok') p.resolve(m.value);
    else p.reject(m.cancelled ? new CancelledError(p.cancelled ?? m.message) : new Error(m.message));
  }

  private fail(e: Error): void {
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
    this.w?.terminate();
    this.w = null;
    this.initValue = null;
  }

  /** requests the worker has not answered yet (including cancelled ones it is still finishing) */
  get inFlight(): number {
    return this.pending.size;
  }

  /** the kinds of the requests in flight ('prepare', 'tile', ...), oldest first */
  get inFlightOps(): string[] {
    return [...this.pending.values()].map((p) => p.body.type);
  }

  dispose(): void {
    this.fail(new Error('the runtime worker was closed'));
  }

  /** the exposure window of a field of view, computed in the worker */
  exposure(src: JobSource, level: number, zl: number, box: Box, signal?: AbortSignal): Promise<{ lo: number; hi: number; gamma: number }> {
    return raceCancel(this.request({ type: 'exposure', src, level, zl, box }, signal ? { signal } : {}), signal);
  }

  /** a Backend whose prepare / runTile run in the worker */
  backend(id: string): Backend {
    return {
      id,
      prepare: (job: JobDescription, ctx: TileContext = {}) => this.request<PreparedJob>({ type: 'prepare', job }, ctx),
      runTile: (prep: PreparedJob, job: JobDescription, tile: Tile, ctx: TileContext = {}) =>
        this.request<TileOutput>({ type: 'tile', prep, job, tile }, ctx),
    };
  }
}
