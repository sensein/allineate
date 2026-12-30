// Page side of virtual volumes: answers the service worker's claims ("can you serve volume X?") and requests, from the
// volume providers this page has. Every failure becomes an error reply (and a message for the UI), never bytes. A page
// with a token (issue #73) tells its own worker that token (and no other worker), claims and serves only the volume URLs
// that carry it, and listens only to its own worker.
// The service worker container is injected, so this runs in node tests with a fake.
import { timeLimit } from './answer.js';
import {
  CLAIM,
  PROTOCOL_VERSION,
  SERVE_TIMEOUT_MS,
  isClaimRank,
  type ClaimRank,
  type ClaimReply,
  type RegisterMessage,
  type VolumeErrorNotice,
  type WhoReply,
} from './protocol.js';
import {
  checkReply,
  chunkReply,
  clipToScale,
  countsFromLog,
  errorReply,
  expectedBytes,
  jsonReply,
  KINDS,
  Lru,
  parseChunkPath,
  slabInfo,
  sourceUrlsHave,
  type Box3,
  type LevelGeometry,
  type PrecomputedInfo,
  type ScaleInfo,
  type VolumeKind,
  type VolumeReply,
  type VolumeRequest,
} from './volumes.js';
import { parseZarrPath, wholeChunk, zarrArray, zarrAttrs, zarrChunkBox, zarrChunkBytes } from './zarrface.js';

/** Files of a Zarr that Neuroglancer asks for and our volumes do not have. */
const ZARR_PROBE = /(^|\/)(zarr\.json|\.zgroup|\.zattrs|\.zarray|\.zmetadata)$/;

/** At most one UI notice per this many ms for chunks that failed to read after their retries (an outage fails them all). */
const TRANSIENT_NOTE_MS = 10_000;
/**
 * The longest a request may take, from its start: then it is answered with 503, and Neuroglancer asks again. Whatever holds it up, the page
 * answers before the service worker gives up on it (SERVE_TIMEOUT_MS). A model run goes on, and the next request gets its result.
 */
export const ANSWER_MS = 240_000;
/**
 * How long the work for a request goes on after that. Neuroglancer asks again within 10 s and joins the reads that still run (zarr.js), so on a
 * slow connection what has come is not lost, and the new request has a time limit of its own. A part that nobody asks for again ends then.
 */
export const LINGER_MS = 15_000;
/** requests that the service worker gave up on make one message: those of this many ms, and the next message after a minute at the earliest */
const UNANSWERED_MS = 2000;
const UNANSWERED_PAUSE_MS = 60_000;

/** An error with the HTTP status the reply should carry (404 unknown volume, 403 needs approval, 421 not here, ...). */
export class VolumeError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** not a failure: nothing is counted or said */
    readonly quiet = false,
  ) {
    super(message);
    this.name = 'VolumeError';
  }
}

/** One virtual volume: its precomputed `info`, and raw chunks (box clipped to the scale, x fastest). */
export interface VolumeProvider {
  info(): Promise<PrecomputedInfo>;
  /** `signal` fires when nobody waits for the chunk any more */
  chunk(scale: ScaleInfo, box: Box3, info: PrecomputedInfo, signal?: AbortSignal): Promise<ArrayBufferView>;
}

/** A page's claim on a volume: its rank, and whether it is blocked (shows the volume, may not compute it yet). */
export interface VolumeClaim {
  rank: ClaimRank;
  blocked?: boolean;
}

/** What a page can serve. */
export interface HostBackend {
  /** the provider of a volume, or null when this page cannot serve it (-> 404) */
  provider(which: VolumeKind, id: string): VolumeProvider | null;
  /** how well this page can serve a volume (see ClaimRank; a VolumeClaim also says whether the page is blocked) */
  claim(which: VolumeKind, id: string): ClaimRank | VolumeClaim;
}

export interface HostOptions {
  /** show a message in the UI (status line, shell banner) */
  onError?: (message: string) => void;
  /** an image could not be read: true when the device has no more memory, and the page frees some. Then it is asked again (503), without a message each */
  short?: (e: unknown) => boolean;
  /** whether the page was hidden at any time since `since` (Date.now()). A browser may stop a hidden page: what waited then has not failed */
  wasHidden?: (since: number) => boolean;
  /** whether this page shows the volume: only then a request that the service worker gave up on is worth a message */
  shows?: (which: VolumeKind, id: string) => boolean;
  /** page visibility and focus, used by the worker to break ties between pages */
  visible?: () => boolean;
  focused?: () => boolean;
  /**
   * resolves once the page has finished starting: requests wait for it before any provider runs (a controlled page gets
   * requests from the moment Neuroglancer restores a shared link, long before the rest of the page exists)
   */
  ready?: Promise<unknown>;
  /** how long a request waits for `ready` before it answers 503 (default 120 s; less than ANSWER_MS, or nobody learns the reason) */
  readyTimeoutMs?: number;
  /** this page's token (virtual/<token>/...): claims and requests for any other token are not this page's (issue #73) */
  token?: string;
  /** the script URL of this site's service worker: messages from any other source are ignored */
  workerUrl?: string;
}

/** Requests served and errors, per volume (`<kind>:<id>`): for tests and diagnostics. */
export interface HostStats {
  requests: number;
  errors: number;
  lastError?: string;
}

/** The parts of `navigator.serviceWorker` the host uses. */
export interface WorkerContainerLike {
  addEventListener(type: 'message', cb: (ev: WorkerMessage) => void): void;
  removeEventListener(type: 'message', cb: (ev: WorkerMessage) => void): void;
  startMessages?(): void;
  /** the registration of this page's scope, once it has an active worker: the page registers its token with it */
  ready?: Promise<{ active?: { scriptURL?: string; postMessage(msg: unknown): void } | null }>;
}
export interface PortLike {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  /** the worker's word that nobody waits for the reply any more (hw-cancel) */
  onmessage?: ((ev: MessageEvent) => void) | null;
}
export interface WorkerMessage {
  data: unknown;
  ports: readonly PortLike[];
  /** the sender (a ServiceWorker: its scriptURL is checked against `HostOptions.workerUrl`) */
  source?: unknown;
}

export class VolumeHost {
  readonly stats = new Map<string, HostStats>();
  private readonly infos = new Lru<string, Promise<PrecomputedInfo>>(64);

  constructor(
    readonly backend: HostBackend,
    readonly options: HostOptions = {},
  ) {}

  private lastTransientNote = -Infinity;
  private stat(req: VolumeRequest): HostStats {
    const k = `${req.which}:${req.id}`;
    let s = this.stats.get(k);
    if (!s) this.stats.set(k, (s = { requests: 0, errors: 0 }));
    return s;
  }

  /** Whether a volume URL's token is this page's (a page without a token of its own takes any). */
  isMine(token: string | null | undefined): boolean {
    return this.options.token === undefined || token === this.options.token;
  }

  claimReply(which: VolumeKind, id: string, token?: string | null): ClaimReply {
    const visible = this.options.visible?.() ?? true;
    const focused = this.options.focused?.() ?? false;
    if (!this.isMine(token)) return { kind: 'hw-claim-reply', v: PROTOCOL_VERSION, rank: CLAIM.none, visible, focused, mine: false };
    let c: VolumeClaim;
    try {
      const r = this.backend.claim(which, id);
      c = typeof r === 'number' ? { rank: r } : r;
    } catch {
      c = { rank: CLAIM.none };
    }
    return {
      kind: 'hw-claim-reply',
      v: PROTOCOL_VERSION,
      rank: c.rank,
      visible,
      focused,
      ...(c.blocked ? { blocked: true } : {}),
      ...(this.options.token !== undefined ? { mine: true } : {}),
    };
  }

  /** Forget cached `info` (all, or one volume id prefix), e.g. after the segmentation results were dropped. */
  forgetInfo(which?: VolumeKind, idPrefix?: string): void {
    for (const k of this.infos.keys()) if (!which || k.startsWith(`${which}:${idPrefix ?? ''}`)) this.infos.delete(k);
  }

  private info(req: VolumeRequest, p: VolumeProvider): Promise<PrecomputedInfo> {
    const k = `${req.which}:${req.id}`;
    let i = this.infos.get(k);
    if (!i) {
      i = p.info();
      this.infos.set(k, i);
      i.catch(() => this.infos.delete(k)); // a failed info is asked again next time
    }
    return i;
  }

  /** wait for the page to finish starting; a request that waits longer than `readyTimeoutMs` answers 503 */
  private async started(): Promise<void> {
    const ready = this.options.ready;
    if (!ready) return;
    const ms = this.options.readyTimeoutMs ?? 120_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new VolumeError(503, `this page did not finish starting within ${Math.round(ms / 1000)} s`)), ms);
    });
    const failed = (e: unknown): never => {
      throw new VolumeError(503, `this page failed to start: ${String((e as Error)?.message ?? e)}`);
    };
    try {
      await Promise.race([ready.then(() => undefined, failed), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Answer one request. Never throws; errors become non-2xx replies and are reported through onError. `minRank`: the claim
   * this page made when the worker picked it; when its claim is lower now, it answers 421 (not here any more).
   */
  async serve(req: VolumeRequest, minRank?: ClaimRank, signal?: AbortSignal): Promise<VolumeReply> {
    const limit = timeLimit(signal, ANSWER_MS);
    const work = timeLimit(signal, ANSWER_MS + LINGER_MS);
    const late = new Promise<VolumeReply>((answer) =>
      limit.signal.addEventListener('abort', () => signal?.aborted || answer(errorReply(503, 'not ready in time: ask again'))),
    );
    try {
      return await Promise.race([late, this.answer(req, minRank, work.signal, limit.signal, signal).finally(work.done)]);
    } finally {
      limit.done();
    }
  }
  /** `signal` ends the work. `late`: the request has its answer, so what becomes of the work is not said; `gone`: nobody waits for it */
  private async answer(
    req: VolumeRequest,
    minRank: ClaimRank | undefined,
    signal: AbortSignal,
    late: AbortSignal,
    gone?: AbortSignal,
  ): Promise<VolumeReply> {
    const st = this.stat(req);
    const since = Date.now();
    st.requests++;
    let r: VolumeReply;
    let expected: number | null = null;
    let transient = false;
    try {
      if (!this.isMine(req.token)) throw new VolumeError(421, `${req.which} volume ${req.id.slice(0, 40)} belongs to another page`);
      await this.started();
      if (minRank !== undefined && this.claimReply(req.which, req.id, req.token).rank < minRank)
        throw new VolumeError(421, `this page no longer has ${req.which} volume ${req.id.slice(0, 40)}`);
      const p = this.backend.provider(req.which, req.id);
      if (!p) throw new VolumeError(404, `this page has no ${req.which} volume ${req.id.slice(0, 40)}`);
      const info = await this.info(req, p);
      const z = req.which === 'slab' ? null : parseZarrPath(req.path, info.num_channels);
      if (req.path === 'info') r = jsonReply(info);
      else if (z?.kind === 'attrs') r = jsonReply(zarrAttrs(info));
      else if (z) {
        const scale = info.scales.find((s) => s.key === z.scale);
        if (!scale) throw new VolumeError(404, `no scale ${z.scale} in this volume`);
        if (z.kind === 'array') r = jsonReply(zarrArray(info, scale));
        else {
          const box = zarrChunkBox(scale, z.at);
          if (!box) throw new VolumeError(404, `chunk ${req.path} is outside the volume`);
          expected = zarrChunkBytes(info, scale);
          r = chunkReply(wholeChunk(info, scale, box, await p.chunk(scale, box, info, signal)));
        }
      } else if (req.which !== 'slab' && ZARR_PROBE.test(req.path)) {
        return errorReply(404, `no ${req.path}`); // Neuroglancer looks for it and goes on without
      } else {
        const ch = parseChunkPath(req.path);
        if (!ch) throw new VolumeError(404, `not a chunk of a precomputed volume: ${req.path}`);
        const scale = info.scales.find((s) => s.key === ch.scale);
        if (!scale) throw new VolumeError(404, `no scale ${ch.scale} in this volume`);
        const box = clipToScale(ch.box, scale);
        if (!box) throw new VolumeError(404, `chunk ${req.path} is outside the volume`);
        expected = expectedBytes(box, info);
        r = chunkReply(await p.chunk(scale, box, info, signal));
      }
      r = checkReply(r, req, expected);
    } catch (e) {
      if (gone?.aborted) return errorReply(499, 'nobody waits for this chunk any more'); // not a failure
      if (late.aborted) return errorReply(503, 'not ready in time: ask again'); // nor is this
      if (e instanceof VolumeError && e.quiet) return errorReply(e.status, e.message);
      if (req.which !== 'seg' && this.options.short?.(e)) return errorReply(503, 'this device has no more memory'); // a model is not run again and again
      // a read that failed after its retries (zarr.js marks it `transient`) is 503, which Neuroglancer retries; never an empty volume
      transient = (e as { transient?: boolean } | null)?.transient === true;
      const status = e instanceof VolumeError ? e.status : transient ? 503 : 500;
      r = errorReply(status, String((e as Error)?.message ?? e).slice(0, 2000));
    }
    if (r.status >= 400) {
      st.errors++;
      st.lastError = new TextDecoder().decode(r.body);
      // 421 is re-claimed by the worker; 403 waits for the person's approval, which the volume's provider asks for once
      // an outage fails every chunk: tell the UI once per interval, not once per chunk
      const quiet = transient && (Date.now() - this.lastTransientNote < TRANSIENT_NOTE_MS || !!this.options.wasHidden?.(since));
      if (transient && !quiet) this.lastTransientNote = Date.now();
      if (r.status !== 421 && r.status !== 403 && !quiet)
        this.options.onError?.(`virtual volume request failed: ${st.lastError.slice(0, 300)}`);
    }
    return r;
  }

  private unanswered = 0;
  private nextUnanswered = -Infinity;
  /**
   * The service worker gave up on a request (504). A page that stood still while it was hidden has not failed, and many requests make one
   * message (#442). The service worker does not say when it asked: at most SERVE_TIMEOUT_MS ago.
   */
  private gaveUp(n: VolumeErrorNotice): void {
    const now = Date.now();
    if (this.options.wasHidden?.(now - SERVE_TIMEOUT_MS) || !this.options.shows?.(n.which, n.id)) return;
    if (this.unanswered++) return; // the message for the first one will count it
    const wait = Math.max(UNANSWERED_MS, this.nextUnanswered - now);
    this.nextUnanswered = now + wait + UNANSWERED_PAUSE_MS;
    setTimeout(() => {
      const many = this.unanswered === 1 ? 'one part' : `${this.unanswered} parts`;
      this.unanswered = 0;
      this.options.onError?.(`${many} of the view got no answer in time; the viewer asks again`);
    }, wait);
  }

  /**
   * Answer the service worker's messages on `container` (navigator.serviceWorker). Returns a function that stops it. With
   * `HostOptions.workerUrl`, messages from any other sender (another service worker of the origin) are ignored. With a
   * token, the page registers it with its worker (only one whose script is `workerUrl`) and tells it again when the worker
   * asks (hw-who: a restarted worker has forgotten it).
   */
  listen(container: WorkerContainerLike, onNotice?: (n: VolumeErrorNotice) => void): () => void {
    const handler = async (ev: WorkerMessage) => {
      if (
        this.options.workerUrl !== undefined &&
        (ev.source as { scriptURL?: unknown } | null | undefined)?.scriptURL !== this.options.workerUrl
      )
        return;
      const m = ev.data as {
        kind?: string;
        which?: VolumeKind;
        id?: string;
        ids?: string;
        path?: string;
        rank?: unknown;
        token?: unknown;
      } | null;
      if (!m || typeof m !== 'object') return;
      const port = ev.ports[0];
      const token = typeof m.token === 'string' ? m.token : null;
      const own = this.options.token;
      if (m.kind === 'hw-who' && port && own !== undefined)
        port.postMessage({ kind: 'hw-who-reply', v: PROTOCOL_VERSION, token: own } satisfies WhoReply);
      else if (m.kind === 'hw-claim' && port && m.which && typeof m.id === 'string')
        port.postMessage(this.claimReply(m.which, m.id, token));
      else if (m.kind === 'virtual' && port && m.which && typeof m.ids === 'string' && typeof m.path === 'string') {
        const gone = new AbortController();
        port.onmessage = (q) => {
          if ((q.data as { kind?: unknown } | null)?.kind === 'hw-cancel') gone.abort();
        };
        const send = (r: VolumeReply) => {
          port.onmessage = null;
          port.postMessage(r, [r.body]);
        };
        const rank = isClaimRank(m.rank) ? m.rank : undefined;
        try {
          send(await this.serve({ which: m.which, id: m.ids, path: m.path, token }, rank, gone.signal));
        } catch (e) {
          // sending it may need memory that the device does not have; without any answer the worker waits for minutes (#442)
          this.options.short?.(e);
          send(errorReply(503, 'the answer could not be sent'));
        }
      } else if (m.kind === 'hw-volume-error' && (token === null || this.isMine(token))) {
        const n = m as VolumeErrorNotice;
        if (n.status === 504 && this.options.shows) this.gaveUp(n);
        else onNotice?.(n);
      }
    };
    container.addEventListener('message', handler);
    container.startMessages?.(); // deliver messages queued before this listener existed
    const token = this.options.token;
    if (token !== undefined)
      container.ready
        ?.then((reg) => {
          const w = reg.active;
          if (w && (this.options.workerUrl === undefined || w.scriptURL === this.options.workerUrl))
            w.postMessage({ kind: 'hw-register', v: PROTOCOL_VERSION, token } satisfies RegisterMessage);
        })
        .catch(() => {});
    return () => container.removeEventListener('message', handler);
  }
}

/** Claim of this page for a volume: holds it > it is in the layer list (`urls`) > it can compute this kind from scratch. */
export function claimRank(which: VolumeKind, id: string, o: { holds: boolean; urls: readonly string[]; canCompute: boolean }): ClaimRank {
  if (o.holds) return CLAIM.holds;
  if (sourceUrlsHave(o.urls, which, id)) return CLAIM.inLayers;
  return o.canCompute ? CLAIM.canCompute : CLAIM.none;
}

/** The parts of a stitched slab (zarr.js Slab) the slab volume needs: level geometry and log(I+1) crops. */
export interface SlabLike {
  levels: readonly LevelGeometry[];
  crop(
    l: number,
    z0: number,
    z1: number,
    y0: number,
    y1: number,
    x0: number,
    x1: number,
    valid?: Uint8Array,
    signal?: AbortSignal,
  ): Promise<ArrayLike<number>>;
  /** the box as 16-bit counts, when the slab can give them without the detour through the logarithm */
  counts?(l: number, z0: number, z1: number, y0: number, y1: number, x0: number, x1: number, signal?: AbortSignal): Promise<Uint16Array>;
}

/** The virtual stitched-slab volume: uint16 counts of the slab, (z, y, x) C order = x fastest. */
export function slabProvider(open: () => Promise<SlabLike>): VolumeProvider {
  return {
    info: async () => slabInfo((await open()).levels),
    async chunk(scale, box, _info, signal) {
      const z = await open();
      const [x0, x1, y0, y1, z0, z1] = box;
      const l = Number(scale.key);
      const [dz = 0, dy = 0, dx = 0] = z.levels[l]?.start ?? []; // the slab counts from the start of its grid
      const b = [z0 - dz, z1 - dz, y0 - dy, y1 - dy, x0 - dx, x1 - dx] as const;
      return z.counts ? z.counts(l, ...b, signal) : countsFromLog(await z.crop(l, ...b, undefined, signal));
    },
  };
}

/** What registerVolumeWorker reads of a ServiceWorkerRegistration. */
interface WorkerStateLike {
  state: string;
  addEventListener(type: 'statechange', listener: () => void): void;
}
interface RegistrationLike {
  active?: unknown;
  installing?: WorkerStateLike | null;
  waiting?: WorkerStateLike | null;
}
/**
 * Settles once this registration has an active worker (rejects if its new worker fails to install). Not `container.ready`:
 * that promise settles once, for the registration that matched the page when it was first read. The volume host reads it
 * at start (to tell the worker this page's token, #73), so a preview page still controlled by the production worker would
 * get the production registration, and reload before its own worker could take it (#142).
 */
function activated(reg: unknown): Promise<void> {
  const r = (reg ?? {}) as RegistrationLike;
  const w = r.installing ?? r.waiting;
  if (r.active || !w) return Promise.resolve();
  return new Promise((res, rej) => {
    const check = () => {
      if (w.state === 'activated') res();
      else if (w.state === 'redundant') rej(new Error('the service worker did not install'));
    };
    w.addEventListener('statechange', check);
    check();
  });
}

const VIRTUAL_VOLUME = new RegExp(`virtual(/|%2F)([0-9a-f]{32}(/|%2F))?(${KINDS})`, 'i'); // the state in the hash may be URI-encoded
/**
 * The address to reload a page at so that it asks for its virtual volumes again: where it is now, or, when Neuroglancer has
 * just written the hash without the layers (it does while it starts), where it was opened. Null: neither has a virtual volume.
 */
export const reloadAddress = (now: string, opened = ''): string | null => [now, opened].find((u) => VIRTUAL_VOLUME.test(u)) ?? null;

/** Register the service worker. A page opened directly from a link is not controlled by this site's worker on its first
 * load, so its virtual volume requests went to the network and failed: reload once in that case (`shouldReload` decides,
 * e.g. from the URL), as soon as the worker it registered is active. What counts is control at load time: the worker
 * claims the page on activation, but the failed requests stay failed. */
export async function registerVolumeWorker(
  container: { register(url: string): Promise<unknown>; controller: { scriptURL: string } | null },
  swUrl: string,
  o: { shouldReload: () => boolean; reload: () => void },
): Promise<boolean> {
  // controlled by this site's worker: a pull request preview (pr-<n>/) first opened in a browser that has the production
  // worker is controlled by that one, which leaves the preview's requests alone (scopedPath), so it counts as not controlled
  const controlledAtLoad = container.controller?.scriptURL === swUrl;
  try {
    await activated(await container.register(swUrl));
    if (!controlledAtLoad && o.shouldReload()) o.reload();
    return true;
  } catch {
    return false;
  }
}
