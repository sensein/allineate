// Service-worker side of virtual volumes: route each request to the page that owns the volume (not to whichever
// Neuroglancer tab comes first), and turn every failure into an error response. The worker globals are injected
// (RouterEnv), so the routing runs in node tests with fake clients.
//
// Owners are remembered per volume id with its stamp (a new stamp, after a regeneration or a new paint revision, is
// claimed again), unless they were picked on a weak claim (can compute). A page that is blocked (shows a link's Python
// layer it may not run yet) is picked only when no other page can serve the volume, and is never remembered. Each request
// carries the claim its page was picked on: a remembered page whose claim has dropped since answers 421 and the pages are
// asked again. Pages running a hook from before the claim protocol never answer claims: after `legacyAfterMs` without an
// owner, such a silent hook page gets the request as before (it answers the same message).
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
  /** pause between claim rounds while no page claims the volume */
  retryMs: number;
  /** give up when no page claimed the volume for this long ... */
  waitForOwnerMs: number;
  /** ... or for this long while some hook page did not answer (still loading, or busy) */
  waitForBusyMs: number;
  /** longest a page may take to answer one request (segmentations are computed on the first request) */
  serveTimeoutMs: number;
  /**
   * when no page claimed the volume for this long but some hook page did not answer the claim, send the request to such a
   * silent page (a tab still running a hook from before the claim protocol, until it is reloaded; or a busy one, which
   * answers when it is free, or answers 421 when it does not have the volume). 0: never.
   */
  legacyAfterMs: number;
  /** windows that host virtual volumes: the Neuroglancer pages (ng/index.html) */
  isHookPage(url: string): boolean;
}

export const DEFAULT_ROUTER_OPTIONS: RouterOptions = {
  claimTimeoutMs: 1000,
  retryMs: 250,
  waitForOwnerMs: 30_000,
  waitForBusyMs: 120_000,
  serveTimeoutMs: 1_800_000,
  legacyAfterMs: 5_000,
  isHookPage: (url) => /\/ng\//.test(url),
};

/** A remembered owner: the page, and the claim it was picked on (none: picked without a claim, the legacy fallback). */
interface Owner {
  id: string;
  rank?: ClaimRank;
}

const short = (id: string) => (id.length > 24 ? id.slice(0, 12) + '...' + id.slice(-8) : id);

export interface Router {
  route(req: VolumeRequest, requesterId?: string | null): Promise<VolumeReply>;
  /** the page currently answering for a volume id (with its stamp; for tests and diagnostics) */
  ownerOf(req: Pick<VolumeRequest, 'which' | 'id'>): string | undefined;
}

export function createRouter(env: RouterEnv, options: Partial<RouterOptions> = {}): Router {
  const o = { ...DEFAULT_ROUTER_OPTIONS, ...options };
  const owners = new Lru<string, Owner>(1024); // `<kind>:<volume id with stamp>` -> page (and the claim it was picked on)
  const ownerKey = (req: Pick<VolumeRequest, 'which' | 'id'>) => `${req.which}:${req.id}`;
  const infos = new Lru<string, PrecomputedInfo>(64); // volume id (with stamp) -> info, to check chunk sizes
  const hosts = new Set<string>(); // client ids that have answered a claim

  async function claimRound(req: VolumeRequest, requesterId: string | null | undefined) {
    const clients = (await env.windows()).filter((c) => hosts.has(c.id) || o.isHookPage(c.url));
    const msg: ClaimRequest = { kind: 'hw-claim', v: PROTOCOL_VERSION, which: req.which, id: req.id };
    const silent: ClientLike[] = [];
    const cands = await Promise.all(
      clients.map(async (c, order): Promise<Candidate | null> => {
        try {
          const r = await env.ask(c, msg, o.claimTimeoutMs);
          if (!isClaimReply(r)) return null;
          hosts.add(c.id);
          return { clientId: c.id, rank: r.rank, visible: !!r.visible, focused: !!r.focused, order, blocked: !!r.blocked };
        } catch {
          silent.push(c);
          return null;
        }
      }),
    );
    return {
      owner: pickOwner(
        cands.filter((c): c is Candidate => !!c),
        requesterId,
      ),
      silent,
      clients,
    };
  }

  /** a silent hook page for the legacy fallback: the requester, then a focused one, then a visible one, then list order */
  function pickSilent(silent: readonly ClientLike[], requesterId: string | null | undefined): ClientLike | null {
    const score = (c: ClientLike) => (c.id === requesterId ? 4 : 0) + (c.focused ? 2 : 0) + (c.visibilityState === 'visible' ? 1 : 0);
    let best: ClientLike | null = null;
    for (const c of silent) if (!best || score(c) > score(best)) best = c;
    return best;
  }

  async function findOwner(
    req: VolumeRequest,
    requesterId: string | null | undefined,
  ): Promise<{ client: ClientLike; rank?: ClaimRank } | null> {
    const key = ownerKey(req);
    const cached = owners.get(key);
    if (cached) {
      const c = await env.get(cached.id);
      if (c) return { client: c, rank: cached.rank };
      owners.delete(key);
    }
    const t0 = env.now();
    for (;;) {
      const { owner, silent, clients } = await claimRound(req, requesterId);
      if (owner) {
        // asked again next time: a blocked page (it may be approved elsewhere), and a weak claim (any page can stitch a slab;
        // another revision of painted labels), which a page that holds the volume, shows it, or is still starting may beat
        if (!owner.blocked && owner.rank > CLAIM.canCompute) owners.set(key, { id: owner.clientId, rank: owner.rank });
        const c = clients.find((x) => x.id === owner.clientId) ?? (await env.get(owner.clientId));
        return c ? { client: c, rank: owner.rank } : null;
      }
      const waited = env.now() - t0;
      const legacy = o.legacyAfterMs > 0 && waited >= o.legacyAfterMs ? pickSilent(silent, requesterId) : null;
      if (legacy) {
        owners.set(key, { id: legacy.id });
        return { client: legacy };
      }
      if (waited >= (silent.length ? o.waitForBusyMs : o.waitForOwnerMs)) return null;
      await env.sleep(o.retryMs);
    }
  }

  /** Tell the hook pages (except the one that produced the error and has shown it already) that a request failed. */
  async function notify(req: VolumeRequest, r: VolumeReply, exceptId: string | null = null) {
    const message = new TextDecoder().decode(r.body);
    const note: VolumeErrorNotice = {
      kind: 'hw-volume-error',
      v: PROTOCOL_VERSION,
      which: req.which,
      id: req.id,
      path: req.path,
      status: r.status,
      message,
    };
    for (const c of await env.windows().catch(() => [] as ClientLike[]))
      if (c.id !== exceptId && (hosts.has(c.id) || o.isHookPage(c.url))) {
        try {
          c.postMessage(note);
        } catch {
          /* a closing page */
        }
      }
  }

  function expected(req: VolumeRequest): number | null {
    const info = infos.get(req.which + ':' + req.id);
    const ch = info && parseChunkPath(req.path);
    if (!info || !ch) return null;
    const s = info.scales.find((x) => x.key === ch.scale);
    const box = s && clipToScale(ch.box, s);
    return box ? expectedBytes(box, info) : null;
  }

  async function route(req: VolumeRequest, requesterId?: string | null): Promise<VolumeReply> {
    const key = ownerKey(req);
    for (let attempt = 0; attempt < 2; attempt++) {
      const found = await findOwner(req, requesterId);
      if (!found) {
        const r = errorReply(
          503,
          `no open page can serve ${req.which} volume ${short(req.id)}: open or reload the Neuroglancer page that shows it ` +
            '(segmentations are regenerated from their parameters by a page that has the layer)',
        );
        await notify(req, r);
        return r;
      }
      const owner = found.client;
      const msg: ServeRequest = { kind: 'virtual', v: PROTOCOL_VERSION, which: req.which, ids: req.id, path: req.path };
      if (found.rank !== undefined) msg.rank = found.rank; // the page answers 421 if its claim dropped since
      let raw: unknown;
      try {
        raw = await env.ask(owner, msg, o.serveTimeoutMs);
      } catch (e) {
        owners.delete(key);
        const r = errorReply(
          504,
          `virtual volume ${req.which}/${req.path}: the page did not answer (${String((e as Error)?.message ?? e)})`,
        );
        await notify(req, r);
        return r;
      }
      const r = checkReply(raw, req, expected(req));
      if (r.status === 421) {
        owners.delete(key); // the page no longer has it: ask again once
        continue;
      }
      if (r.status === 403) owners.delete(key);
      // the owner has shown the error (or asked for approval) itself; the other pages that show the volume do too (a 403
      // makes each of them ask its person for approval: one tab's approval then serves them all)
      if (r.status >= 400) await notify(req, r, owner.id);
      if (req.path === 'info' && r.status === 200) {
        try {
          infos.set(req.which + ':' + req.id, JSON.parse(new TextDecoder().decode(r.body)) as PrecomputedInfo);
        } catch {
          return errorReply(502, `virtual volume ${req.which}: info is not valid JSON`);
        }
      }
      return r;
    }
    return errorReply(503, `virtual volume ${req.which} ${short(req.id)}: no page holds it any more`);
  }

  return { route, ownerOf: (req) => owners.get(ownerKey(req))?.id };
}
