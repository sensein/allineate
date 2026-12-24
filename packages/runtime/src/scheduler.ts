// Job scheduler (pure): jobs run one at a time by default (one GPU), in lanes.
// - A 'latest' lane (the view: a button press or continuous mode) holds at most one job: submitting a new one cancels the
//   running job of that lane and replaces the queued one, so continuous mode never queues stale jobs.
// - A 'queue' lane (regenerations from a link: one per segmentation layer) runs its jobs in order.
// Lower priority numbers run first across lanes; ties keep submission order. A running job that calls `ctx.pause()` between
// its steps (the runner does before each tile) gives its slot to a waiting job with a lower priority number, and goes on from
// there once that one ends (issue #110: Detect does not wait behind regenerations from a link). While it waits on work that
// needs no slot (`ctx.pauseDuring`: the runner's prepare), it gives the slot to such a job at once, even one submitted meanwhile
// (issue #255). Every job gets an AbortSignal; progress and state changes are reported as events (for the status line, the
// shell banner and the tests).
import { CancelledError, cancel, cancelReason, isCancelled, raceCancel } from './cancel.js';
import { PriorityQueue } from './queue.js';

export type LanePolicy = 'latest' | 'queue';
export type JobState = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled';

export interface JobInfo {
  id: number;
  lane: string;
  label: string;
  state: JobState;
  /** submit / start / end times (ms, performance.now or Date.now) */
  submitted: number;
  started?: number;
  ended?: number;
  /** cancellation reason */
  reason?: string;
  /** times it gave its slot to a job that runs first (JobContext.pause) */
  pauses?: number;
  /** what the job last reported */
  progress?: unknown;
  /** why it failed */
  error?: string;
}

export interface SchedulerEvent {
  type: 'queued' | 'started' | 'paused' | 'resumed' | 'progress' | 'done' | 'failed' | 'cancelled';
  job: JobInfo;
  error?: string;
}

export interface JobContext {
  signal: AbortSignal;
  /** report progress (forwarded as a 'progress' event) */
  progress(p: unknown): void;
  /**
   * call between steps: when a job with a lower priority number waits, give it the slot and resolve once this job runs again
   * (it waits ahead of the jobs of its own priority); at once when none waits. Rejects with CancelledError if cancelled meanwhile.
   */
  pause(): Promise<void>;
  /**
   * wait for `work` that needs no slot (a prepare step: a model to load, metadata to read; issue #255): a job with a lower
   * priority number that waits, or is submitted before the work ends, takes the slot meanwhile. Resolves with the work's value
   * once this job runs again (as after pause); at once when none came. Rejects with CancelledError if cancelled meanwhile.
   */
  pauseDuring<T>(work: Promise<T>): Promise<T>;
}

export interface SubmitOptions {
  lane?: string;
  /** lower runs first (default 0) */
  priority?: number;
  label?: string;
}

export interface JobHandle<T> {
  readonly id: number;
  readonly info: JobInfo;
  readonly promise: Promise<T>;
  cancel(reason?: string): void;
}

export interface SchedulerStats {
  submitted: number;
  started: number;
  done: number;
  failed: number;
  cancelled: number;
  /** cancelled before they started (replaced in a 'latest' lane) */
  dropped: number;
  /** times a running job gave its slot to one that runs first */
  paused: number;
}

interface Entry {
  info: JobInfo;
  priority: number;
  /** submission order (its place among equal priorities, kept when it pauses) */
  seq: number;
  /** a paused job: continues it when it gets a slot again */
  resume?: () => void;
  /** while it waits on work that needs no slot (pauseDuring): pause for a job that runs first, submitted meanwhile */
  yieldSlot?: () => void;
  run: (ctx: JobContext) => Promise<unknown>;
  ctrl: AbortController;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class JobScheduler {
  private readonly queue = new PriorityQueue<Entry>();
  private readonly active = new Set<Entry>();
  private nextId = 1;
  private nextSeq = 0;
  readonly stats: SchedulerStats = { submitted: 0, started: 0, done: 0, failed: 0, cancelled: 0, dropped: 0, paused: 0 };
  /** the last finished jobs (newest last, at most 50) */
  readonly history: JobInfo[] = [];

  constructor(readonly options: { concurrency?: number; lanes?: Record<string, LanePolicy>; onEvent?: (e: SchedulerEvent) => void } = {}) {}

  private policy(lane: string): LanePolicy {
    return this.options.lanes?.[lane] ?? 'queue';
  }

  private emit(type: SchedulerEvent['type'], e: Entry, error?: string): void {
    this.options.onEvent?.({ type, job: { ...e.info }, ...(error ? { error } : {}) });
  }

  submit<T>(run: (ctx: JobContext) => Promise<T>, o: SubmitOptions = {}): JobHandle<T> {
    const lane = o.lane ?? 'default';
    const info: JobInfo = { id: this.nextId++, lane, label: o.label ?? lane, state: 'queued', submitted: now() };
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res as (v: unknown) => void;
      reject = rej;
    });
    // callers often drop the handle of a job that a newer one replaces: its rejection must not count as unhandled
    promise.catch(() => {});
    const e: Entry = { info, priority: o.priority ?? 0, seq: this.nextSeq++, run, ctrl: new AbortController(), resolve, reject };
    this.stats.submitted++;
    if (this.policy(lane) === 'latest') {
      for (const q of this.queue.remove((x) => x.info.lane === lane))
        this.finish(q, 'cancelled', new CancelledError('superseded by a newer run'), q.info.started === undefined);
      for (const a of this.active) if (a.info.lane === lane) cancel(a.ctrl, 'superseded by a newer run');
    }
    this.queue.push(e, e.priority, e.seq);
    this.emit('queued', e);
    for (const a of [...this.active]) a.yieldSlot?.();
    this.pump();
    return { id: info.id, info, promise, cancel: (reason = 'cancelled') => this.cancelEntry(e, reason) };
  }

  /** cancel the running and queued jobs of a lane; returns how many */
  cancelLane(lane: string, reason = 'cancelled'): number {
    let n = 0;
    for (const q of this.queue.remove((x) => x.info.lane === lane)) {
      this.finish(q, 'cancelled', new CancelledError(reason), q.info.started === undefined);
      n++;
    }
    for (const a of this.active) {
      if (a.info.lane === lane && !a.ctrl.signal.aborted) {
        cancel(a.ctrl, reason);
        n++;
      }
    }
    return n;
  }

  cancelAll(reason = 'cancelled'): number {
    const lanes = new Set([...this.active, ...this.queue.toArray()].map((e) => e.info.lane));
    let n = 0;
    for (const l of lanes) n += this.cancelLane(l, reason);
    return n;
  }

  get running(): JobInfo[] {
    return [...this.active].map((e) => ({ ...e.info }));
  }

  get queued(): JobInfo[] {
    return this.queue.toArray().map((e) => ({ ...e.info }));
  }

  /** no job running or queued */
  get idle(): boolean {
    return !this.active.size && !this.queue.size;
  }

  private cancelEntry(e: Entry, reason: string): void {
    if (e.info.state === 'queued' || e.info.state === 'paused') {
      this.queue.remove((x) => x === e);
      this.finish(e, 'cancelled', new CancelledError(reason), e.info.started === undefined);
    } else if (e.info.state === 'running') cancel(e.ctrl, reason);
  }

  /** JobContext.pause: a running job gives its slot to a waiting one with a lower priority number, and waits ahead of its peers */
  private pause(e: Entry): Promise<void> {
    const next = this.queue.peek();
    if (e.info.state !== 'running' || e.ctrl.signal.aborted || !next || next.priority >= e.priority) return Promise.resolve();
    const resumed = new Promise<void>((res) => (e.resume = res));
    this.active.delete(e);
    e.info.state = 'paused';
    e.info.pauses = (e.info.pauses ?? 0) + 1;
    this.stats.paused++;
    this.queue.push(e, e.priority, e.seq);
    this.emit('paused', e);
    this.pump();
    return raceCancel(resumed, e.ctrl.signal);
  }

  /** JobContext.pauseDuring: a job waiting on work that needs no slot pauses for one that runs first, now or once submitted */
  private async pauseDuring<T>(e: Entry, work: Promise<T>): Promise<T> {
    const pause = () => {
      const p = this.pause(e);
      p.catch(() => {}); // a cancel is reported by the work's race below
      return p;
    };
    let turn = pause();
    e.yieldSlot = () => {
      if (e.info.state === 'running') turn = pause();
    };
    try {
      const v = await raceCancel(work, e.ctrl.signal);
      delete e.yieldSlot;
      await turn;
      return v;
    } catch (err) {
      // failed work ends the job at once: one that gave its slot leaves the queue (it holds no slot to free)
      if (e.info.state === 'paused') {
        this.queue.remove((x) => x === e);
        delete e.resume;
      }
      throw err;
    } finally {
      delete e.yieldSlot;
    }
  }

  private finish(e: Entry, state: 'done' | 'failed' | 'cancelled', v: unknown, beforeStart = false): void {
    if (e.info.state === 'done' || e.info.state === 'failed' || e.info.state === 'cancelled') return;
    e.info.state = state;
    e.info.ended = now();
    if (state === 'cancelled') {
      // the reason given to the cancel (not whatever the job threw on noticing it)
      e.info.reason = e.ctrl.signal.aborted ? cancelReason(e.ctrl.signal) : v instanceof CancelledError ? v.reason : 'cancelled';
      if (!e.ctrl.signal.aborted) cancel(e.ctrl, e.info.reason);
      this.stats.cancelled++;
      if (beforeStart) this.stats.dropped++;
      e.reject(new CancelledError(e.info.reason));
    } else if (state === 'failed') {
      this.stats.failed++;
      e.info.error = String((v as Error)?.message ?? v);
      e.reject(v);
    } else {
      this.stats.done++;
      e.resolve(v);
    }
    this.history.push({ ...e.info });
    if (this.history.length > 50) this.history.shift();
    this.emit(state, e, state === 'failed' ? String((v as Error)?.message ?? v) : undefined);
  }

  private pump(): void {
    const max = Math.max(1, this.options.concurrency ?? 1);
    while (this.active.size < max && this.queue.size) {
      const e = this.queue.pop()!;
      this.active.add(e);
      e.info.state = 'running';
      if (e.resume) {
        // a paused job goes on where it stopped (its run is still waiting in ctx.pause)
        const resume = e.resume;
        delete e.resume;
        this.emit('resumed', e);
        resume();
        continue;
      }
      e.info.started = now();
      this.stats.started++;
      this.emit('started', e);
      const ctx: JobContext = {
        signal: e.ctrl.signal,
        progress: (p) => {
          e.info.progress = p;
          this.emit('progress', e);
        },
        pause: () => this.pause(e),
        pauseDuring: (work) => this.pauseDuring(e, work),
      };
      // a cancelled job ends at once, whatever it is waiting for (a fetch, the page's planning): the slot frees and the
      // next job starts; the job's own code stops at its next cancellation check and its outcome is ignored
      let p: Promise<unknown>;
      try {
        p = raceCancel(Promise.resolve(e.run(ctx)), e.ctrl.signal);
      } catch (err) {
        p = Promise.reject(err);
      }
      p.then(
        (v) =>
          e.ctrl.signal.aborted ? this.finish(e, 'cancelled', new CancelledError(cancelReason(e.ctrl.signal))) : this.finish(e, 'done', v),
        (err: unknown) => this.finish(e, isCancelled(err) || e.ctrl.signal.aborted ? 'cancelled' : 'failed', err),
      ).finally(() => {
        this.active.delete(e);
        this.pump();
      });
    }
  }
}
