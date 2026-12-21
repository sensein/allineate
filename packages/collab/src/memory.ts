// MemoryTransport: an in-process room for tests, with seeded fault injection (design 4.1, test T5).
//
// A MemoryNetwork holds the room; each join() returns one endpoint (a Transport). Messages travel through simulated time
// (a VirtualClock) and the network's faults:
// - latency: each message takes a uniform delay in `latency`; messages between one pair stay in order (as on a data
//   channel) unless the reorder fault picks them;
// - drop: lost with probability `drop`;
// - duplicate: delivered a second time with probability `duplicate` (the copy takes its own delay);
// - reorder: with probability `reorder`, held back by an extra delay in `reorderDelay`, so later messages overtake it;
// - partition / heal: groups of peers that cannot reach each other. By default the partition is silent (messages are
//   lost, nobody is told, as while a connection times out); with `notify`, peers see each other leave and, on heal, join.
// User state (presence) is not lost by faults, like Trystero's state sync: it reaches every peer that can be reached,
// late joiners get it on arrival, and peers separated by a partition exchange the latest values when it heals.
// Every random choice comes from one seeded generator, in the order messages are sent, so a run is reproducible.

import { createRng, VirtualClock, type Rng } from './clock.js';
import { Handlers, type Unsubscribe } from './events.js';
import type { Channel, Message, PeerInfo, Transport } from './transport.js';

export interface Faults {
  /** probability that a message is lost */
  drop: number;
  /** probability that a message is delivered twice */
  duplicate: number;
  /** probability that a message is held back and overtaken */
  reorder: number;
  /** [min, max] delivery delay in ms */
  latency: [number, number];
  /** [min, max] extra delay of a reordered message, in ms */
  reorderDelay: [number, number];
}

export const NO_FAULTS: Faults = { drop: 0, duplicate: 0, reorder: 0, latency: [1, 1], reorderDelay: [0, 0] };

export interface NetworkStats {
  sent: number;
  delivered: number;
  dropped: number;
  duplicated: number;
  reordered: number;
  /** lost to a partition (at send or at delivery time) */
  partitioned: number;
}

export interface NetworkOptions {
  seed: number;
  clock?: VirtualClock;
  faults?: Partial<Faults>;
}

/** One delivery seen by the network, for tests that check order and timing. */
export interface Delivery {
  at: number;
  from: string;
  to: string;
  channel: Channel;
  data: string;
}

export class MemoryNetwork {
  readonly clock: VirtualClock;
  readonly stats: NetworkStats = { sent: 0, delivered: 0, dropped: 0, duplicated: 0, reordered: 0, partitioned: 0 };
  /** every delivery, in order, when `record` is on */
  readonly log: Delivery[] = [];
  record = false;
  private faults: Faults;
  private readonly rng: Rng;
  private readonly endpoints = new Map<string, MemoryTransport>();
  private readonly groupOf = new Map<string, number>();
  private notifyPartition = false;
  private nextPeer = 1;
  /** per ordered pair: the time the last in-order message is delivered, to keep pairs FIFO */
  private readonly lastAt = new Map<string, number>();

  constructor(opts: NetworkOptions) {
    this.rng = createRng(opts.seed);
    this.clock = opts.clock ?? new VirtualClock();
    this.faults = { ...NO_FAULTS, ...opts.faults };
  }

  setFaults(f: Partial<Faults>): void {
    this.faults = { ...this.faults, ...f };
  }

  get currentFaults(): Readonly<Faults> {
    return this.faults;
  }

  /** Add an endpoint for `userId` (peer ids are p1, p2, ... unless given). */
  join(userId: string, peerId?: string): MemoryTransport {
    const id = peerId ?? `p${this.nextPeer++}`;
    if (this.endpoints.has(id)) throw new Error(`peer id ${id} is taken`);
    const ep = new MemoryTransport(this, { id, userId });
    const others = [...this.endpoints.values()];
    this.endpoints.set(id, ep);
    for (const o of others) {
      if (this.notifyPartition && !this.reachable(o.self.id, id)) continue;
      this.connect(o, ep);
    }
    return ep;
  }

  /** Split the room: peers in different groups cannot reach each other. Peers not listed form one more group. */
  partition(groups: readonly (readonly string[])[], { notify = false } = {}): void {
    if (this.groupOf.size) this.heal();
    groups.forEach((g, i) => g.forEach((p) => this.groupOf.set(p, i + 1)));
    this.notifyPartition = notify;
    if (notify) {
      const eps = [...this.endpoints.values()];
      for (const a of eps) for (const b of eps) if (a !== b && !this.reachable(a.self.id, b.self.id)) this.later(() => a._peerLeft(b.self));
    }
  }

  /** End the partition. Peers re-exchange user state; with `notify`, they also see each other join again. */
  heal(): void {
    const eps = [...this.endpoints.values()];
    const cut: [MemoryTransport, MemoryTransport][] = [];
    for (const a of eps) for (const b of eps) if (a.self.id < b.self.id && !this.reachable(a.self.id, b.self.id)) cut.push([a, b]);
    const notify = this.notifyPartition;
    this.groupOf.clear();
    this.notifyPartition = false;
    for (const [a, b] of cut) {
      if (notify) this.connect(a, b);
      else {
        this.pushState(a, b);
        this.pushState(b, a);
      }
    }
  }

  isPartitioned(): boolean {
    return this.groupOf.size > 0;
  }

  reachable(a: string, b: string): boolean {
    return (this.groupOf.get(a) ?? 0) === (this.groupOf.get(b) ?? 0);
  }

  /** Endpoints currently in the room. */
  members(): MemoryTransport[] {
    return [...this.endpoints.values()];
  }

  private later(fn: () => void, ms = this.faults.latency[0]): void {
    this.clock.schedule(fn, ms);
  }

  private connect(a: MemoryTransport, b: MemoryTransport): void {
    this.later(() => {
      if (!this.live(a) || !this.live(b)) return;
      a._peerJoined(b.self);
      b._peerJoined(a.self);
      this.pushState(a, b);
      this.pushState(b, a);
    });
  }

  private live(ep: MemoryTransport): boolean {
    return this.endpoints.get(ep.self.id) === ep;
  }

  private pushState(from: MemoryTransport, to: MemoryTransport): void {
    const data = from._state;
    if (data === undefined) return;
    this.later(() => {
      if (this.live(from) && this.live(to) && this.reachable(from.self.id, to.self.id)) to._stateFrom(from.self, data);
    });
  }

  /** @internal user state set by `from`: deliver to everyone reachable */
  _setState(from: MemoryTransport): void {
    for (const to of this.endpoints.values()) if (to !== from && to._knows(from.self.id)) this.pushState(from, to);
  }

  /** @internal */
  _leave(ep: MemoryTransport): void {
    if (!this.live(ep)) return;
    this.endpoints.delete(ep.self.id);
    for (const o of this.endpoints.values()) if (o._knows(ep.self.id)) this.later(() => o._peerLeft(ep.self));
  }

  /** @internal a message from `from` to peer `to` */
  _send(from: MemoryTransport, to: string, channel: Channel, data: string): void {
    const dest = this.endpoints.get(to);
    if (!dest || !this.live(from)) return;
    this.stats.sent++;
    if (!this.reachable(from.self.id, to)) {
      this.stats.partitioned++;
      return;
    }
    const f = this.faults;
    if (this.rng.chance(f.drop)) {
      this.stats.dropped++;
      return;
    }
    const copies = this.rng.chance(f.duplicate) ? 2 : 1;
    if (copies === 2) this.stats.duplicated++;
    for (let c = 0; c < copies; c++) {
      const now = this.clock.now();
      let at = now + this.rng.range(f.latency[0], f.latency[1]);
      if (this.rng.chance(f.reorder)) {
        this.stats.reordered++;
        at += this.rng.range(f.reorderDelay[0], f.reorderDelay[1]);
      } else {
        const key = `${from.self.id}>${to}`;
        at = Math.max(at, this.lastAt.get(key) ?? 0);
        this.lastAt.set(key, at);
      }
      this.clock.schedule(() => this.deliver(from, dest, channel, data), at - now);
    }
  }

  private deliver(from: MemoryTransport, to: MemoryTransport, channel: Channel, data: string): void {
    if (!this.live(to) || !to._knows(from.self.id)) return;
    if (!this.reachable(from.self.id, to.self.id)) {
      this.stats.partitioned++;
      return;
    }
    this.stats.delivered++;
    if (this.record) this.log.push({ at: this.clock.now(), from: from.self.id, to: to.self.id, channel, data });
    to._deliver({ channel, from: from.self, data });
  }
}

/** One endpoint of a MemoryNetwork. */
export class MemoryTransport implements Transport {
  private readonly connected = new Map<string, PeerInfo>();
  private readonly states = new Map<string, string>();
  private readonly messages = new Handlers<[Message]>();
  private readonly joins = new Handlers<[PeerInfo]>();
  private readonly leaves = new Handlers<[PeerInfo]>();
  private readonly stateHandlers = new Handlers<[PeerInfo, string]>();
  private left = false;
  /** @internal */
  _state: string | undefined;

  constructor(
    private readonly net: MemoryNetwork,
    readonly self: PeerInfo,
  ) {}

  peers(): PeerInfo[] {
    return [...this.connected.values()];
  }

  send(channel: Channel, to: string, data: string): void {
    if (!this.left && this.connected.has(to)) this.net._send(this, to, channel, data);
  }

  broadcast(channel: Channel, data: string): void {
    for (const p of this.connected.keys()) this.send(channel, p, data);
  }

  setUserState(data: string): void {
    if (this.left) return;
    this._state = data;
    this.net._setState(this);
  }

  userState(peerId: string): string | undefined {
    return this.states.get(peerId);
  }

  onMessage(h: (m: Message) => void): Unsubscribe {
    return this.messages.add(h);
  }
  onPeerJoin(h: (p: PeerInfo) => void): Unsubscribe {
    return this.joins.add(h);
  }
  onPeerLeave(h: (p: PeerInfo) => void): Unsubscribe {
    return this.leaves.add(h);
  }
  onUserState(h: (p: PeerInfo, data: string) => void): Unsubscribe {
    return this.stateHandlers.add(h);
  }

  leave(): void {
    if (this.left) return;
    this.left = true;
    this.net._leave(this);
    this.connected.clear();
    for (const hs of [this.messages, this.joins, this.leaves]) hs.clear();
    this.stateHandlers.clear();
  }

  /** @internal */
  _knows(peerId: string): boolean {
    return this.connected.has(peerId);
  }
  /** @internal */
  _peerJoined(p: PeerInfo): void {
    if (this.left || this.connected.has(p.id)) return;
    this.connected.set(p.id, p);
    this.joins.emit(p);
  }
  /** @internal */
  _peerLeft(p: PeerInfo): void {
    if (!this.connected.delete(p.id)) return;
    this.states.delete(p.id);
    this.leaves.emit(p);
  }
  /** @internal */
  _stateFrom(p: PeerInfo, data: string): void {
    if (!this.connected.has(p.id)) return;
    this.states.set(p.id, data);
    this.stateHandlers.emit(p, data);
  }
  /** @internal */
  _deliver(m: Message): void {
    if (!this.left) this.messages.emit(m);
  }
}
