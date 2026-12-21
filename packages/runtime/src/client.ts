// The page side of the runtime worker: requests over postMessage, cancellation, and a stuck-worker guard. On cancel the worker
// is told to stop; the request's promise stays open so that a tile that finishes anyway still reaches the tile cache (the
// runner itself rejects at once, runner.ts). If the worker is still busy with a cancelled request after its grace time (a
// read, labelling on the CPU, a reference model's session), it is terminated and a fresh one takes over the requests that
// were not cancelled, so a cancel never leaves the next run waiting for long. Work already on the GPU cannot be interrupted:
// the worker reports it, a cancelled request stops before it, and the worker is never terminated while it runs (that does
// not stop it, and stalls the browser's GPU process instead; issue #141). A fresh worker loses the WebGPU device, the compiled
// programs and any ONNX session, so the grace time depends on the backend (DEFAULT_GRACE_MS), and a cancelled 'prepare'
// (weights, sessions, programs) never replaces the worker. Every worker, the first and each replacement, must start within
// its start budget, or it is given up and the requests waiting on it fail. Replies are checked (protocol.ts): a bad one fails
// its request instead of hanging it.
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
  /** the worker reported that the request's GPU work is running (it cannot be interrupted) */
  gpu?: boolean;
  /** when that GPU work (one step of it) started (ms) */
  gpuSince?: number;
  /** the pending restart check of a cancelled request (its grace time, or the GPU ceiling) */
  timer?: ReturnType<typeof setTimeout>;
}

export interface WorkerClientStats {
  requests: number;
  cancelled: number;
  /** workers terminated because a cancelled request kept them busy past the grace time */
  terminated: number;
  /** workers started */
  started: number;
  /** of those terminated, workers terminated while GPU work was running (only after gpuCeilingMs: a hung device) */
  terminatedDuringGpu: number;
  /**
   * GPU work the worker reported (each start counts once), and the longest stretch of it (ms). Work submitted in steps (hier
   * programs, issue #163) reports the device idle between steps, where a cancelled request stops: a cancel then waits for
   * at most about the longest step, not the whole tile.
   */
  gpuSteps: number;
  gpuStepMaxMs: number;
}

/** How long a worker may take to start (load, then answer its 'init' with the device report) before it is given up (ms). */
export const DEFAULT_START_TIMEOUT_MS = 60000;

/**
 * How long a cancelled request may wait on running GPU work before the worker is terminated anyway (ms): 10 min. GPU work
 * normally ends (seconds on a real GPU; the longest tile measured on SwiftShader, a 33-plane hier_vessels slab, ran over
 * 3.5 min), and terminating during it stalls the GPU process (#141), so the ceiling is only for work that never ends (a lost
 * device, a mapAsync that never settles): the worker can then still be replaced. Counted in stats.terminatedDuringGpu.
 */
export const DEFAULT_GPU_CEILING_MS = 600000;

export class WorkerClient {
  private w: WorkerLike | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private initValue: Promise<unknown> | null = null;
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  readonly stats: WorkerClientStats = {
    requests: 0,
    cancelled: 0,
    terminated: 0,
    started: 0,
    terminatedDuringGpu: 0,
    gpuSteps: 0,
    gpuStepMaxMs: 0,
  };

  constructor(
    private readonly spawn: () => WorkerLike,
    readonly graceMs: GraceMs = DEFAULT_GRACE_MS,
    readonly startTimeoutMs: number = DEFAULT_START_TIMEOUT_MS,
    readonly gpuCeilingMs: number = DEFAULT_GPU_CEILING_MS,
  ) {}

  /** the grace time of a request (ms), or null: never replace the worker for it */
  graceFor(body: RequestBody): number | null {
    if (body.type === 'prepare') return null;
    const g = this.graceMs;
    if (typeof g === 'number') return g;
    const key = body.type === 'tile' ? (body.job.backend ?? '') : body.type;
    return g[key] ?? g['default'] ?? 1500;
  }

  /**
   * The worker, started if there is none. Every worker (the first and each replacement) is asked for its device report first,
   * and must answer within startTimeoutMs: a worker that does not (its WebGPU device never comes, its module never loads) is
   * terminated and every request waiting on it fails, so a run never waits on a worker that will not start.
   */
  private worker(): WorkerLike {
    if (this.w) return this.w;
    const w = this.spawn();
    this.stats.started++;
    const replacement = this.stats.started > 1;
    // only the current worker is heard: a late reply or error of a terminated one (whose request ids its replacement reuses)
    // must not settle, mark or fail the replacement's requests
    w.onmessage = (ev) => {
      if (this.w === w) this.onReply(ev.data as unknown);
    };
    w.onerror = (ev) => {
      if (this.w === w) this.fail(new Error(`runtime worker failed: ${ev.message ?? 'error'}`));
    };
    this.w = w;
    const ms = this.startTimeoutMs;
    clearTimeout(this.startTimer);
    const timer = (this.startTimer = setTimeout(() => {
      if (this.w !== w) return;
      this.fail(
        new Error(
          `the runtime worker did not start within ${ms / 1000} s` +
            (replacement ? ' (it replaced a worker kept busy by a cancelled request)' : ''),
        ),
      );
    }, ms));
    const started = this.ask(w);
    started.then(
      () => clearTimeout(timer),
      () => clearTimeout(timer),
    );
    return w;
  }

  /** ask worker `w` for its device report: the start of the worker, kept as initValue */
  private ask(w: WorkerLike): Promise<unknown> {
    const id = this.nextId++;
    this.stats.requests++;
    const p = new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { body: { type: 'init' }, resolve, reject });
      w.postMessage({ type: 'init', id });
    });
    this.initValue = p;
    p.catch(() => {
      if (this.initValue === p) this.initValue = null;
    });
    return p;
  }

  /** the worker's device report (asked again of each new worker) */
  init(): Promise<unknown> {
    if (!this.w) this.worker();
    return (this.initValue ??= this.ask(this.w!));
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
    this.w?.postMessage({ id: this.nextId++, type: 'cancel', target: id, reason });
    this.armRestart(id, p);
  }

  /**
   * Replace the worker if cancelled request `id` still keeps it busy after its grace time, unless GPU work of the worker is
   * running: work already on the device cannot be interrupted, and terminating its worker does not stop it but stalls the
   * browser's GPU process (with a software adapter, for many minutes; issue #141), so the client waits for it to end and
   * gives the cancelled requests their grace time again from there. GPU work still running gpuCeilingMs later is taken
   * for hung, and the worker is replaced anyway. One check per request at a time (re-arming replaces it).
   */
  private armRestart(id: number, p: Pending): void {
    const grace = this.graceFor(p.body);
    if (grace === null) return;
    const w = this.w;
    const live = (): boolean => this.pending.get(id) === p && this.w === w;
    clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      p.timer = undefined;
      if (!live()) return;
      if (!this.gpuBusy) return this.restart();
      p.timer = setTimeout(() => {
        p.timer = undefined;
        if (live() && this.gpuBusy) this.restart();
      }, this.gpuCeilingMs);
    }, grace);
  }

  /** the worker reported GPU work running for some request */
  private get gpuBusy(): boolean {
    return [...this.pending.values()].some((q) => q.gpu);
  }

  /** the restart checks of the pending requests (they are being dropped) */
  private clearTimers(): void {
    for (const p of this.pending.values()) clearTimeout(p.timer);
  }

  /** terminate a worker kept busy by a cancelled request; a fresh one takes over the requests that were not cancelled */
  private restart(): void {
    if (!this.w) return;
    this.stats.terminated++;
    if (this.gpuBusy) this.stats.terminatedDuringGpu++;
    this.clearTimers();
    clearTimeout(this.startTimer);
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
      p.gpu = false;
      p.gpuSince = undefined;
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
        clearTimeout(p.timer);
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
    if (m.type === 'gpu') {
      const t = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (m.on && !p.gpu) {
        this.stats.gpuSteps++;
        p.gpuSince = t;
      } else if (!m.on && p.gpuSince !== undefined) {
        this.stats.gpuStepMaxMs = Math.max(this.stats.gpuStepMaxMs, Math.round(t - p.gpuSince));
        p.gpuSince = undefined;
      }
      p.gpu = m.on;
      if (!m.on) for (const [id, q] of this.pending) if (q.cancelled !== undefined) this.armRestart(id, q);
      return;
    }
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.type === 'ok') p.resolve(m.value);
    else p.reject(m.cancelled ? new CancelledError(p.cancelled ?? m.message) : new Error(m.message));
  }

  private fail(e: Error): void {
    this.clearTimers();
    clearTimeout(this.startTimer);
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
