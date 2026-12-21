// Rejection counters per peer (design 4.2, S12, T4, T10): every message or op that is refused is counted under the peer
// that sent it and the reason, so the roster can flag a peer and tests can assert what was refused.

import type { SchemaReason } from './schema.js';

/** Why a message or an op was refused. */
export type Reason =
  | SchemaReason
  /** over its token bucket, or muted after going over */
  | 'rate'
  /** blocked locally after repeated floods */
  | 'blocked'
  /** a sync answer to no open request of ours */
  | 'unsolicited'
  /** the op's key does not own the log it claims (an op for someone else's log) */
  | 'bad-key'
  /** the signature does not verify */
  | 'bad-sig'
  /** an op already held (same log, seq and signed bytes) */
  | 'replay'
  /** a validly signed op that contradicts one already held: same seq with other bytes, or a prev that does not match */
  | 'fork'
  /** an op for a log frozen after a fork */
  | 'frozen'
  /** an op for a log dropped here (LogStore.drop) */
  | 'dropped'
  /** a log-sync message from a peer that is not admitted to the room (in the lobby) */
  | 'not-admitted'
  /** an op on the ops channel from a peer that is not the log's author (relays go through sync) */
  | 'wrong-sender'
  /** over a cap: ops, live objects or bytes per log; bytes or logs per author; bytes or logs per room */
  | 'over-cap'
  /** too many ops waiting for a gap to fill */
  | 'gap-overflow';

export class Counters {
  private readonly byPeer = new Map<string, Map<Reason, number>>();

  add(peer: string, reason: Reason, n = 1): void {
    let m = this.byPeer.get(peer);
    if (!m) {
      m = new Map();
      this.byPeer.set(peer, m);
    }
    m.set(reason, (m.get(reason) ?? 0) + n);
  }

  /** Counts for one peer. */
  of(peer: string): Partial<Record<Reason, number>> {
    return Object.fromEntries(this.byPeer.get(peer) ?? []);
  }

  /** Total over all peers, for one reason or for all. */
  total(reason?: Reason): number {
    let n = 0;
    for (const m of this.byPeer.values()) for (const [r, c] of m) if (reason === undefined || r === reason) n += c;
    return n;
  }

  /** Totals by reason over all peers. */
  byReason(): Partial<Record<Reason, number>> {
    const out: Partial<Record<Reason, number>> = {};
    for (const m of this.byPeer.values()) for (const [r, c] of m) out[r] = (out[r] ?? 0) + c;
    return out;
  }

  peers(): string[] {
    return [...this.byPeer.keys()];
  }
}
