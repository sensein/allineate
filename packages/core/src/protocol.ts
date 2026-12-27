// Messages between the service worker (sw.js) and the pages that host virtual volumes (the Neuroglancer page with
// ng-hook.js), and the rule that picks the page that answers a request. Pure. Every volume URL names the page token of the
// page that serves it (issue #73). A page tells the worker its own token (hw-register, or hw-who-reply when the worker asks);
// the worker binds the token to that window and sends claims and requests for it to that window only, so a token never
// travels to another window.
import type { VolumeKind } from './volumes.js';

export const PROTOCOL_VERSION = 1;

/**
 * How well a page can answer requests for a volume:
 * 3 it holds the result (or is computing it), 2 the volume is in its layer list (it can regenerate it from the parameters
 * in the id), 1 it can compute this kind of volume from scratch (any hook page can stitch a slab; painted labels: another
 * revision of a document this page paints), 0 it cannot.
 */
export type ClaimRank = 0 | 1 | 2 | 3;
export const CLAIM = { none: 0, canCompute: 1, inLayers: 2, holds: 3 } as const satisfies Record<string, ClaimRank>;

/** page -> worker (postMessage to the active worker): this page's token. The worker binds it to the sending window. */
export interface RegisterMessage {
  kind: 'hw-register';
  v: number;
  token: string;
}
/**
 * worker -> Neuroglancer page: which token is yours? (answered on the transferred port with a WhoReply). Carries no token.
 * The worker asks when a request names a token it has no window for: a restarted worker has forgotten every binding.
 */
export interface WhoRequest {
  kind: 'hw-who';
  v: number;
}
export interface WhoReply {
  kind: 'hw-who-reply';
  v: number;
  token: string;
}

/** worker -> page: can you serve this volume? (answered on the transferred port) */
export interface ClaimRequest {
  kind: 'hw-claim';
  v: number;
  which: VolumeKind;
  id: string;
  /** the page token of the volume URL */
  token: string;
}
/** page -> worker */
export interface ClaimReply {
  kind: 'hw-claim-reply';
  v: number;
  rank: ClaimRank;
  visible: boolean;
  focused: boolean;
  /**
   * the page shows the volume but may not compute it yet (a link's Python code waiting for the person's approval): it is
   * picked only when no other page can serve the volume, and then answers 403 and asks for approval
   */
  blocked?: boolean;
  /** the token is this page's own: the volume is this page's to serve (rank 0 then means it cannot, and the request fails at once) */
  mine?: boolean;
}
/** how long the worker waits for a page's answer to one request (router.ts, serveTimeoutMs). The page answers sooner (host.ts, ANSWER_MS) */
export const SERVE_TIMEOUT_MS = 290_000;
/** worker -> page: serve this request (answered on the transferred port with a VolumeReply). `ids` is the volume id. */
export interface ServeRequest {
  kind: 'virtual';
  v: number;
  which: VolumeKind;
  ids: string;
  path: string;
  /** the page token of the volume URL: a page answers 421 for any token but its own */
  token: string;
  /**
   * the claim the page made when it was picked (absent: picked without a claim, e.g. a page running an older hook). A page
   * whose claim is lower now (it dropped the result, the layer is gone, it painted on) answers 421 and the worker asks the
   * pages again, so a remembered owner never answers for a volume it no longer has.
   */
  rank?: ClaimRank;
}
/** worker -> pages: a request failed before reaching a page (nobody owns the volume, or its page stopped answering). */
export interface VolumeErrorNotice {
  kind: 'hw-volume-error';
  v: number;
  which: VolumeKind;
  id: string;
  path: string;
  status: number;
  message: string;
  /** the page token of the volume URL: a page ignores notices about other pages' volumes */
  token?: string | null;
}

export const isClaimRank = (x: unknown): x is ClaimRank => x === 0 || x === 1 || x === 2 || x === 3;

export function isClaimReply(x: unknown): x is ClaimReply {
  const r = x as Partial<ClaimReply> | null;
  return !!r && r.kind === 'hw-claim-reply' && isClaimRank(r.rank);
}

/** A page that answered a claim. `order` is its position in the worker's client list (stable tie-break). */
export interface Candidate {
  clientId: string;
  rank: ClaimRank;
  visible: boolean;
  focused: boolean;
  order: number;
  blocked?: boolean;
}

/**
 * The page that should answer: a page that may compute the volume before one that is blocked (waiting for approval), then
 * the best claim (holds > in its layer list > can compute); among equal claims the page that made the request (when it is
 * a window: a direct fetch), then a visible one, then a focused one, then list order. Pages that cannot serve the volume
 * (rank 0) are never picked.
 */
export function pickOwner(cands: readonly Candidate[], requesterId?: string | null): Candidate | null {
  let best: Candidate | null = null;
  const score = (c: Candidate) => [
    c.blocked ? 0 : 1,
    c.rank,
    c.clientId === requesterId ? 1 : 0,
    c.visible ? 1 : 0,
    c.focused ? 1 : 0,
    -c.order,
  ];
  for (const c of cands) {
    if (c.rank <= 0) continue;
    if (!best) {
      best = c;
      continue;
    }
    const a = score(c);
    const b = score(best);
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      if (a[i]! > b[i]!) best = c;
      break;
    }
  }
  return best;
}
