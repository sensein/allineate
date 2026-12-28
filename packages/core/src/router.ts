// Service-worker side of virtual volumes: route each request to the page that opened the volume, and turn every failure
// into an error response. The worker globals are injected (RouterEnv), so the routing runs in node tests with fake clients.
//
// Every volume URL names the token of the page that serves it (`virtual/<token>/<kind>/<id>/...`, issue #73). Each
// Neuroglancer page of this site (a window under `<scope>ng/`) tells the worker its own token: it registers it when it
// starts (hw-register; the worker binds the token to the sending window, `event.source.id`), or answers hw-who when the
// worker, restarted and without bindings, asks the site's Neuroglancer pages. A token stays bound to the first window that
// registered it while that window is open, and claims and requests for it go to that window only: a token is never sent
// to another window, and no other window's answer counts. A request without a token is refused. The page also says how
// well it can serve the volume: one that cannot (rank 0) fails the request at once. Owners are remembered per token,
// volume id and stamp (a new stamp is claimed again), unless they were picked on a weak claim or are blocked (a link's
// Python layer waiting for approval). Each request carries the claim its page was picked on: a page whose claim has
// dropped since answers 421 and is asked again.
import {
  CLAIM,
  PROTOCOL_VERSION,
  SERVE_TIMEOUT_MS,
  isClaimReply,
  pickOwner,
  type Candidate,
  type ClaimRank,
  type ClaimRequest,
  type RegisterMessage,
  type ServeRequest,
  type VolumeErrorNotice,
  type WhoReply,
  type WhoRequest,
} from './protocol.js';
import {
  PAGE_TOKEN,
  checkReply,
  clipToScale,
  errorReply,
  expectedBytes,
  Lru,
  parseChunkPath,
  type PrecomputedInfo,
  type VolumeReply,
  type VolumeRequest,
} from './volumes.js';

/** The parts of a service worker `Client` the router uses (`focused` and `visibilityState`: window clients). */
export interface ClientLike {
  id: string;
  url: string;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  focused?: boolean;
  visibilityState?: string;
}

/** Worker globals, injected. `ask` posts a message with a reply port and resolves with the reply (rejects on timeout). */
export interface RouterEnv {
  /** window clients of this origin, including uncontrolled ones */
  windows(): Promise<ClientLike[]>;
  get(id: string): Promise<ClientLike | undefined>;
  /** `signal`: nobody waits for the reply any more, which the client is told (hw-cancel); it rejects at once, as when the client is gone */
  ask(client: ClientLike, msg: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface RouterOptions {
  /** how long one claim round waits for the pages' answers */
  claimTimeoutMs: number;
  /** pause between claim rounds while no page claims the token */
  retryMs: number;
  /** give up when no page claimed the token for this long (its page was closed or reloaded) ... */
  waitForOwnerMs: number;
  /** ... or for this long while some Neuroglancer page did not answer (still loading, or busy) */
  waitForBusyMs: number;
  /**
   * longest a page may take to answer one request (segmentations are computed on the first request; Chrome stops a
   * service worker's fetch handling after 5 minutes anyway, and Neuroglancer asks again)
   */
  serveTimeoutMs: number;
  /** requests in flight at most; more answer 503 at once */
  maxPending: number;
  /**
   * the worker's scope (the site root). Only windows under `<scope>ng/` (this site's Neuroglancer pages) may bind a page
   * token or are asked for theirs; '' binds none.
   */
  scope: string;
}

export const DEFAULT_ROUTER_OPTIONS: RouterOptions = {
  claimTimeoutMs: 1000,
  retryMs: 250,
  waitForOwnerMs: 10_000,
  waitForBusyMs: 60_000,
  serveTimeoutMs: SERVE_TIMEOUT_MS,
  maxPending: 512,
  scope: '',
};

/** A remembered owner: the page, and the claim it was picked on. */
interface Owner {
  id: string;
  rank: ClaimRank;
}

const short = (id: string) => (id.length > 24 ? id.slice(0, 12) + '...' + id.slice(-8) : id);

export interface Router {
  /** `signal`: the request was given up (Neuroglancer's view moved on). `asker`: the id of the client the request came from */
  route(req: VolumeRequest, signal?: AbortSignal, asker?: string): Promise<VolumeReply>;
  /**
   * A message a window posted to the worker (`event.source`, `event.data`): binds the page token of a hw-register message
   * to that window. False when refused (not a Neuroglancer page of this site, a bad token, or a token another open window has).
   */
  register(source: unknown, data: unknown): Promise<boolean>;
  /** the window a page token is bound to (for tests and diagnostics) */
  windowOf(token: string): string | undefined;
  /** the page currently answering for a volume id (with its token and stamp; for tests and diagnostics) */
  ownerOf(req: Pick<VolumeRequest, 'which' | 'id' | 'token'>): string | undefined;
  /** requests that are here now, of `maxPending` at most (for tests and diagnostics) */
  pending(): number;
}

export function createRouter(env: RouterEnv, options: Partial<RouterOptions> = {}): Router {
  const o = { ...DEFAULT_ROUTER_OPTIONS, ...options };
  const owners = new Lru<string, Owner>(1024); // `<token>:<kind>:<volume id with stamp>` -> page (and the claim it was picked on)
  const ownerKey = (req: Pick<VolumeRequest, 'which' | 'id' | 'token'>) => `${req.token ?? ''}:${req.which}:${req.id}`;
  const infos = new Lru<string, PrecomputedInfo>(64); // token, volume id (with stamp) -> info, to check chunk sizes
  const windowOf = new Map<string, string>(); // page token -> the window (client id) it is bound to
  const tokenOf = new Map<string, string>(); // window -> its token (one per window: a page has one token)
  const isHookPage = (url: string) => !!o.scope && url.startsWith(o.scope + 'ng/');
  let pending = 0;

  function unbind(clientId: string) {
    const t = tokenOf.get(clientId);
    if (t !== undefined && windowOf.get(t) === clientId) windowOf.delete(t);
    tokenOf.delete(clientId);
  }
  /** Bind `token` to window `c`: a Neuroglancer page of this site, and no other open window holds the token. */
  async function bind(c: Pick<ClientLike, 'id' | 'url'>, token: unknown): Promise<boolean> {
    if (typeof token !== 'string' || !PAGE_TOKEN.test(token) || !isHookPage(c.url)) return false;
    const cur = windowOf.get(token);
    if (cur === c.id) return true;
    if (cur !== undefined) {
      if (await env.get(cur)) return false; // first come, first served, while that window is open
      unbind(cur);
    }
    unbind(c.id);
    windowOf.set(token, c.id);
    tokenOf.set(c.id, token);
    return true;
  }
  async function register(source: unknown, data: unknown): Promise<boolean> {
    const c = source as Partial<ClientLike> | null | undefined;
    const m = data as Partial<RegisterMessage> | null | undefined;
    if (!c || typeof c.id !== 'string' || typeof c.url !== 'string' || !m || m.kind !== 'hw-register') return false;
    return bind({ id: c.id, url: c.url }, m.token);
  }
  /** the open window a token is bound to (a closed one is forgotten) */
  async function boundWindow(token: string): Promise<ClientLike | undefined> {
    const id = windowOf.get(token);
    if (id === undefined) return undefined;
    const c = await env.get(id);
    if (!c) unbind(id);
    return c;
  }
  /** Ask the Neuroglancer pages without a bound token for theirs (no token is sent). Returns how many did not answer. */
  async function whoRound(): Promise<number> {
    const open = (await env.windows()).filter((c) => isHookPage(c.url));
    const ids = new Set(open.map((c) => c.id));
    for (const id of [...tokenOf.keys()]) if (!ids.has(id)) unbind(id);
    const msg: WhoRequest = { kind: 'hw-who', v: PROTOCOL_VERSION };
    let silent = 0;
    await Promise.all(
      open
        .filter((c) => !tokenOf.has(c.id))
        .map(async (c) => {
          try {
            const r = (await env.ask(c, msg, o.claimTimeoutMs)) as Partial<WhoReply> | null;
            if (r?.kind === 'hw-who-reply') await bind(c, r.token);
          } catch {
            silent++;
          }
        }),
    );
    return silent;
  }

  /** one claim round: the window the URL's token is bound to (asked for its token first if none is), if it answers */
  async function claimRound(req: VolumeRequest & { token: string }) {
    let silent = 0;
    let c = await boundWindow(req.token);
    if (!c) {
      silent = await whoRound();
      c = await boundWindow(req.token);
    }
    if (!c) return { owner: null, cannot: false, silent, client: undefined };
    const msg: ClaimRequest = { kind: 'hw-claim', v: PROTOCOL_VERSION, which: req.which, id: req.id, token: req.token };
    let mine: Candidate | null = null;
    try {
      const r = await env.ask(c, msg, o.claimTimeoutMs);
      if (isClaimReply(r) && r.mine === true)
        mine = { clientId: c.id, rank: r.rank, visible: !!r.visible, focused: !!r.focused, order: 0, blocked: !!r.blocked };
    } catch {
      silent++;
    }
    return { owner: mine && pickOwner([mine]), cannot: !!mine && mine.rank <= 0, silent, client: c };
  }

  const givenUp = () => errorReply(499, 'nobody waits for this chunk any more');
  type Found = { client: ClientLike; rank: ClaimRank } | { error: VolumeReply };
  async function findOwner(req: VolumeRequest & { token: string }, signal?: AbortSignal): Promise<Found> {
    const key = ownerKey(req);
    const cached = owners.get(key);
    if (cached) {
      const c = windowOf.get(req.token) === cached.id ? await env.get(cached.id) : undefined;
      if (c) return { client: c, rank: cached.rank };
      owners.delete(key);
    }
    const t0 = env.now();
    for (;;) {
      if (signal?.aborted) return { error: givenUp() };
      const { owner, cannot, silent, client } = await claimRound(req);
      if (owner && client) {
        // asked again next time: a blocked page (approved, it gets a new stamp), and a weak claim (painted labels of another
        // revision), which the same page may hold or show by the next request
        if (!owner.blocked && owner.rank > CLAIM.canCompute) owners.set(key, { id: owner.clientId, rank: owner.rank });
        return { client, rank: owner.rank };
      }
      if (cannot)
        return { error: errorReply(404, `the page that opened ${req.which} volume ${short(req.id)} cannot serve it (not in its layers)`) };
      const waited = env.now() - t0;
      if (waited >= (silent ? o.waitForBusyMs : o.waitForOwnerMs))
        return {
          error: errorReply(
            503,
            `no open page can serve ${req.which} volume ${short(req.id)}: the page that opened it was closed or reloaded ` +
              '(open the link again, or reload the Neuroglancer page that shows it)',
          ),
        };
      await env.sleep(o.retryMs);
    }
  }

  /** Tell the page that owns the volume that a request failed before it reached it (it did not answer in time). */
  function notify(req: VolumeRequest, r: VolumeReply, client: ClientLike) {
    const note: VolumeErrorNotice = {
      kind: 'hw-volume-error',
      v: PROTOCOL_VERSION,
      which: req.which,
      id: req.id,
      path: req.path,
      status: r.status,
      message: new TextDecoder().decode(r.body),
      token: req.token ?? null,
    };
    try {
      client.postMessage(note);
    } catch {
      /* a closing page */
    }
  }

  function expected(req: VolumeRequest): number | null {
    const info = infos.get(ownerKey(req));
    const ch = info && parseChunkPath(req.path);
    if (!info || !ch) return null;
    const s = info.scales.find((x) => x.key === ch.scale);
    const box = s && clipToScale(ch.box, s);
    return box ? expectedBytes(box, info) : null;
  }

  /**
   * Whether the page is closed and who asked ends with it. Neuroglancer asks from a worker thread, which ends after its page:
   * 13 to 57 ms measured, and longer when the browser stalls while it closes the page.
   */
  async function goneTogether(page: string | undefined, asker: string): Promise<boolean> {
    if (page && (await env.get(page))) return false;
    // 51 s in all
    for (let ms = 100; ms < 30_000; ms *= 2) {
      if (!(await env.get(asker))) return true;
      await env.sleep(ms);
    }
    return !(await env.get(asker));
  }

  async function routeOnce(req: VolumeRequest & { token: string }, signal?: AbortSignal): Promise<VolumeReply> {
    const key = ownerKey(req);
    for (let attempt = 0; attempt < 2; attempt++) {
      const found = await findOwner(req, signal);
      if ('error' in found) return found.error;
      if (signal?.aborted) return givenUp();
      const owner = found.client;
      const msg: ServeRequest = {
        kind: 'virtual',
        v: PROTOCOL_VERSION,
        which: req.which,
        ids: req.id,
        path: req.path,
        token: req.token,
        rank: found.rank, // the page answers 421 if its claim dropped since
      };
      let raw: unknown;
      try {
        raw = await env.ask(owner, msg, o.serveTimeoutMs, signal);
      } catch (e) {
        if (signal?.aborted) return givenUp(); // the page is well
        owners.delete(key);
        const r = errorReply(
          504,
          `virtual volume ${req.which}/${req.path}: the page did not answer (${String((e as Error)?.message ?? e)})`,
        );
        notify(req, r, owner);
        return r;
      }
      const r = checkReply(raw, req, expected(req));
      if (r.status === 421) {
        owners.delete(key); // the page no longer has it: ask again once
        continue;
      }
      if (r.status === 403) owners.delete(key); // waiting for approval: once approved the layer gets a new stamp anyway
      if (req.path === 'info' && r.status === 200) {
        try {
          infos.set(key, JSON.parse(new TextDecoder().decode(r.body)) as PrecomputedInfo);
        } catch {
          return errorReply(502, `virtual volume ${req.which}: info is not valid JSON`);
        }
      }
      return r;
    }
    return errorReply(503, `virtual volume ${req.which} ${short(req.id)}: its page no longer has it`);
  }

  async function route(req: VolumeRequest, signal?: AbortSignal, asker?: string): Promise<VolumeReply> {
    const token = req.token;
    if (!token || !PAGE_TOKEN.test(token))
      return errorReply(
        400,
        `virtual volume ${req.which} ${short(req.id)}: the URL names no page (virtual/<page token>/${req.which}/...); ` +
          'reload the page, which points links at itself',
      );
    if (pending >= o.maxPending) return errorReply(503, `too many virtual volume requests at once (${o.maxPending}); try again`);
    pending++;
    let r: VolumeReply;
    try {
      r = await routeOnce({ ...req, token }, signal);
    } finally {
      pending--;
    }
    // another sample replaced the page while its chunks waited: nobody waits for them any more
    return r.status === 504 && asker && (await goneTogether(windowOf.get(token), asker)) ? givenUp() : r;
  }

  return {
    route,
    register,
    windowOf: (token) => windowOf.get(token),
    ownerOf: (req) => owners.get(ownerKey(req))?.id,
    pending: () => pending,
  };
}
