// Service-worker side of virtual volumes: route each request to the page that opened the volume, and turn every failure
// into an error response. The worker globals are injected (RouterEnv), so the routing runs in node tests with fake clients.
//
// Every volume URL names the token of the page that serves it (`virtual/<token>/<kind>/<id>/...`, issue #73): the worker
// asks the Neuroglancer pages which one has that token, and sends the request only there, never to another tab (a
// request without a token is refused). The page also says how well it can serve the volume: one that cannot (rank 0)
// fails the request at once. Owners are remembered per token, volume id and stamp (a new stamp is claimed again), unless
// they were picked on a weak claim or are blocked (a link's Python layer waiting for approval). Each request carries the
// claim its page was picked on: a page whose claim has dropped since answers 421 and is asked again.
import {
  CLAIM,
  PROTOCOL_VERSION,
  isClaimReply,
  pickOwner,
  type Candidate,
  type ClaimRank,
  type ClaimRequest,
  type ServeRequest,
  type VolumeErrorNotice,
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
  ask(client: ClientLike, msg: unknown, timeoutMs: number): Promise<unknown>;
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
  /** windows that host virtual volumes: the Neuroglancer pages (ng/index.html) */
  isHookPage(url: string): boolean;
}

export const DEFAULT_ROUTER_OPTIONS: RouterOptions = {
  claimTimeoutMs: 1000,
  retryMs: 250,
  waitForOwnerMs: 10_000,
  waitForBusyMs: 60_000,
  serveTimeoutMs: 290_000,
  maxPending: 512,
  isHookPage: (url) => /\/ng\//.test(url),
};

/** A remembered owner: the page, and the claim it was picked on. */
interface Owner {
  id: string;
  rank: ClaimRank;
}

const short = (id: string) => (id.length > 24 ? id.slice(0, 12) + '...' + id.slice(-8) : id);

export interface Router {
  route(req: VolumeRequest): Promise<VolumeReply>;
  /** the page currently answering for a volume id (with its token and stamp; for tests and diagnostics) */
  ownerOf(req: Pick<VolumeRequest, 'which' | 'id' | 'token'>): string | undefined;
}

export function createRouter(env: RouterEnv, options: Partial<RouterOptions> = {}): Router {
  const o = { ...DEFAULT_ROUTER_OPTIONS, ...options };
  const owners = new Lru<string, Owner>(1024); // `<token>:<kind>:<volume id with stamp>` -> page (and the claim it was picked on)
  const ownerKey = (req: Pick<VolumeRequest, 'which' | 'id' | 'token'>) => `${req.token ?? ''}:${req.which}:${req.id}`;
  const infos = new Lru<string, PrecomputedInfo>(64); // token, volume id (with stamp) -> info, to check chunk sizes
  const hosts = new Set<string>(); // client ids that have answered a claim
  let pending = 0;

  /** one claim round: the pages whose token the URL names (normally one), and the hook pages that did not answer */
  async function claimRound(req: VolumeRequest & { token: string }) {
    const clients = (await env.windows()).filter((c) => hosts.has(c.id) || o.isHookPage(c.url));
    const msg: ClaimRequest = { kind: 'hw-claim', v: PROTOCOL_VERSION, which: req.which, id: req.id, token: req.token };
    let silent = 0;
    const cands = await Promise.all(
      clients.map(async (c, order): Promise<Candidate | null> => {
        try {
          const r = await env.ask(c, msg, o.claimTimeoutMs);
          if (!isClaimReply(r)) return null;
          hosts.add(c.id);
          if (r.mine !== true) return null; // another page's token
          return { clientId: c.id, rank: r.rank, visible: !!r.visible, focused: !!r.focused, order, blocked: !!r.blocked };
        } catch {
          silent++;
          return null;
        }
      }),
    );
    const mine = cands.filter((c): c is Candidate => !!c);
    return { owner: pickOwner(mine), cannot: mine.length > 0 && mine.every((c) => c.rank <= 0), silent, clients };
  }

  type Found = { client: ClientLike; rank: ClaimRank } | { error: VolumeReply };
  async function findOwner(req: VolumeRequest & { token: string }): Promise<Found> {
    const key = ownerKey(req);
    const cached = owners.get(key);
    if (cached) {
      const c = await env.get(cached.id);
      if (c) return { client: c, rank: cached.rank };
      owners.delete(key);
    }
    const t0 = env.now();
    for (;;) {
      const { owner, cannot, silent, clients } = await claimRound(req);
      if (owner) {
        // asked again next time: a blocked page (approved, it gets a new stamp), and a weak claim (painted labels of another
        // revision), which the same page may hold or show by the next request
        if (!owner.blocked && owner.rank > CLAIM.canCompute) owners.set(key, { id: owner.clientId, rank: owner.rank });
        const c = clients.find((x) => x.id === owner.clientId) ?? (await env.get(owner.clientId));
        if (c) return { client: c, rank: owner.rank };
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

  async function routeOnce(req: VolumeRequest & { token: string }): Promise<VolumeReply> {
    const key = ownerKey(req);
    for (let attempt = 0; attempt < 2; attempt++) {
      const found = await findOwner(req);
      if ('error' in found) return found.error;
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
        raw = await env.ask(owner, msg, o.serveTimeoutMs);
      } catch (e) {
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

  async function route(req: VolumeRequest): Promise<VolumeReply> {
    const token = req.token;
    if (!token || !PAGE_TOKEN.test(token))
      return errorReply(
        400,
        `virtual volume ${req.which} ${short(req.id)}: the URL names no page (virtual/<page token>/${req.which}/...); ` +
          'reload the page, which points links at itself',
      );
    if (pending >= o.maxPending) return errorReply(503, `too many virtual volume requests at once (${o.maxPending}); try again`);
    pending++;
    try {
      return await routeOnce({ ...req, token });
    } finally {
      pending--;
    }
  }

  return { route, ownerOf: (req) => owners.get(ownerKey(req))?.id };
}
