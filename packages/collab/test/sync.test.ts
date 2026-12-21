import { describe, expect, it } from 'vitest';
import {
  AuthorLog,
  LogStore,
  LogSync,
  MemoryNetwork,
  b64url,
  canonicalJson,
  createIdentity,
  createRng,
  signOp,
  type Faults,
  type LocalIdentity,
  type MemoryTransport,
  type Message,
  type Op,
  type OpBodies,
  type OpKind,
  type Reason,
  type Rng,
  type PeerInfo,
  type StoreCaps,
  type SyncOptions,
  type UnsignedOp,
} from '../src/index.js';

interface Peer {
  name: string;
  identity: LocalIdentity;
  store: LogStore;
  log: AuthorLog;
  transport: MemoryTransport;
  sync: LogSync;
}

type PeerOptions = Partial<
  Pick<SyncOptions, 'chunkBytes' | 'antiEntropyMs' | 'requestTimeoutMs' | 'serveRate' | 'maxOpen' | 'maxOpenPerPeer' | 'isAdmitted'>
> & { caps?: Partial<StoreCaps> };

async function addPeer(net: MemoryNetwork, name: string, { caps, ...opts }: PeerOptions = {}): Promise<Peer> {
  const identity = await createIdentity();
  const store = new LogStore(caps ? { caps } : {});
  const log = new AuthorLog(identity, store, { tabId: name.padEnd(8, '0').slice(0, 8), now: () => net.clock.now() });
  const transport = net.join(identity.userId, name);
  const sync = new LogSync({ transport, store, clock: net.clock, antiEntropyMs: 2000, requestTimeoutMs: 1500, ...opts });
  sync.start();
  return { name, identity, store, log, transport, sync };
}

/** heads of every peer, equal and naming every log in `logs` */
const converged = (peers: Peer[], logs: string[]) => {
  const ref = canonicalJson(peers[0]!.store.heads());
  return peers.every((p) => canonicalJson(p.store.heads()) === ref) && logs.every((l) => peers[0]!.store.has(l));
};

const sameOps = (peers: Peer[]) => {
  for (const log of peers[0]!.store.logs()) {
    const ref = JSON.stringify(peers[0]!.store.ops(log));
    for (const p of peers) expect(JSON.stringify(p.store.ops(log)), `${p.name} ${log}`).toBe(ref);
  }
};

/** Only reasons that faults alone can produce: duplicates and late answers. */
const BENIGN: ReadonlySet<Reason> = new Set<Reason>(['replay', 'unsolicited']);
const malign = (p: Peer) => Object.fromEntries(Object.entries(p.store.counters.byReason()).filter(([r]) => !BENIGN.has(r as Reason)));

const point = (id: string): OpBodies['point.add'] => ({ id, class: 'soma', geometry: { position_um: [1, 2, 3] } });

describe('log sync', () => {
  it('pushes live ops to every peer', async () => {
    const net = new MemoryNetwork({ seed: 1, faults: { latency: [5, 20] } });
    const [a, b, c] = [await addPeer(net, 'a'), await addPeer(net, 'b'), await addPeer(net, 'c')];
    await net.clock.advance(50);
    for (let i = 0; i < 10; i++) net.clock.track(a.log.append('point.add', point(`p${i}`)));
    await net.clock.advance(100); // well before the first heads exchange
    expect(b.store.head(a.log.id)?.seq).toBe(10);
    expect(c.store.head(a.log.id)?.seq).toBe(10);
    sameOps([a, b, c]);
    for (const p of [a, b, c]) expect(p.store.counters.total()).toBe(0);
  });

  it('pulls a long log in chunks that respect the chunk size, asking for the next once one is in', async () => {
    const net = new MemoryNetwork({ seed: 2, faults: { latency: [5, 20] } });
    net.record = true;
    const a = await addPeer(net, 'a', { chunkBytes: 8 * 1024 });
    for (let i = 0; i < 300; i++) await a.log.append('meta', { notes: `note ${i} `.repeat(10) });
    const b = await addPeer(net, 'b', { chunkBytes: 8 * 1024 });
    expect(await net.clock.runUntil(() => converged([a, b], [a.log.id]), 10_000)).toBe(true);
    const chunks = net.log.filter((d) => d.channel === 'sync' && d.data.startsWith('{"t":"chunk"'));
    expect(chunks.length).toBeGreaterThan(10);
    for (const d of net.log) if (d.channel === 'sync') expect(d.data.length).toBeLessThanOrEqual(8 * 1024);
    const reqs = net.log.filter((d) => d.channel === 'sync' && d.data.startsWith('{"t":"req"'));
    expect(reqs.length).toBe(chunks.length); // one chunk per request: no amplification
    sameOps([a, b]);
  });

  it('a peer that advertises a log but never answers does not stall the sync: the request goes elsewhere', async () => {
    const net = new MemoryNetwork({ seed: 3 });
    const a = await addPeer(net, 'a');
    for (let i = 0; i < 5; i++) await a.log.append('point.add', point(`p${i}`));
    const liar = net.join('liar', 'liar');
    const c = await addPeer(net, 'c');
    await net.clock.advance(1);
    // the liar claims more than anyone and answers nothing
    liar.send('sync', 'c', JSON.stringify({ t: 'heads', heads: { [a.log.id]: [99, 'X'.repeat(43)] } }));
    expect(await net.clock.runUntil(() => c.store.head(a.log.id)?.seq === 5, 10_000)).toBe(true);
    sameOps([a, c]);
  });

  it('after a request times out, asks the same peer again when no other peer has the ops', async () => {
    const net = new MemoryNetwork({ seed: 5 }); // latency 1 ms
    const a = await addPeer(net, 'a');
    for (let i = 0; i < 5; i++) await a.log.append('point.add', point(`p${i}`));
    const c = await addPeer(net, 'c');
    await net.clock.advance(2); // joined (t = 1), heads exchanged (t = 2); c's request is in flight
    expect(c.sync.pulling()).toEqual([a.log.id]);
    net.partition([['a'], ['c']]); // the request is lost
    await net.clock.advance(100);
    net.heal();
    await net.clock.advance(1500); // c's request times out; a is the only peer that has the log
    expect(c.store.head(a.log.id)?.seq).toBe(5);
  });

  it('a fast writer is never muted: pushes are paced, and the rest is pulled', async () => {
    const net = new MemoryNetwork({ seed: 6, faults: { latency: [5, 20] } });
    const [a, b, c] = [await addPeer(net, 'a'), await addPeer(net, 'b'), await addPeer(net, 'c')];
    await net.clock.advance(50);
    for (let i = 0; i < 500; i++) net.clock.track(a.log.append('point.add', point(`p${i}`))); // a paste of 500 objects
    expect(await net.clock.runUntil(() => converged([a, b, c], [a.log.id]), 20_000)).toBe(true);
    for (const p of [b, c]) {
      expect(p.store.counters.of('a')).toEqual({});
      expect(p.sync.limiter.isBlocked('a')).toBe(false);
    }
  });

  it('answers one asking peer within a byte budget', async () => {
    const net = new MemoryNetwork({ seed: 7 });
    const a = await addPeer(net, 'a', { chunkBytes: 4096, serveRate: { rate: 1024, burst: 10_000 } });
    for (let i = 0; i < 100; i++) await a.log.append('meta', { notes: 'n'.repeat(200) });
    const m = net.join('m', 'm');
    let answers = 0;
    m.onMessage((msg) => {
      if (msg.data.startsWith('{"t":"chunk"')) answers++;
    });
    await net.clock.advance(5);
    for (let i = 0; i < 10; i++) m.send('sync', 'a', JSON.stringify({ t: 'req', id: i, log: a.log.id, from: 1 }));
    await net.clock.advance(5);
    expect(answers).toBe(2); // two chunks of about 4 KiB fit the 10,000-byte burst
    await net.clock.advance(10_000);
    m.send('sync', 'a', JSON.stringify({ t: 'req', id: 99, log: a.log.id, from: 1 }));
    await net.clock.advance(5);
    expect(answers).toBe(3); // refilled at 1 KiB/s
  });

  it('keeps at most maxOpenPerPeer requests open to one peer, and maxOpen in all, whatever peers advertise', async () => {
    const net = new MemoryNetwork({ seed: 8 });
    const a = await addPeer(net, 'a', { maxOpen: 8, maxOpenPerPeer: 3 });
    const ms = ['m1', 'm2', 'm3', 'm4'].map((id) => net.join(id, id));
    await net.clock.advance(5);
    ms[0]!.send('sync', 'a', JSON.stringify({ t: 'heads', heads: fakeHeads(512, 0) }));
    await net.clock.advance(5);
    expect(a.sync.pulling()).toHaveLength(3);
    for (const [i, m] of ms.entries()) m.send('sync', 'a', JSON.stringify({ t: 'heads', heads: fakeHeads(512, i) }));
    await net.clock.advance(5);
    expect(a.sync.pulling()).toHaveLength(8);
    for (const m of ms) expect(a.sync.openRequests(m.self.id)).toBeLessThanOrEqual(3);
  });

  it('a peer that advertises 64 fake logs and never answers cannot starve a late joiner (the review’s attack)', async () => {
    async function run(attack: boolean) {
      const net = new MemoryNetwork({ seed: 13, faults: { latency: [5, 20] } });
      const a = await addPeer(net, 'alice');
      const b = await addPeer(net, 'bob');
      for (let i = 0; i < 15; i++) await a.log.append('point.add', point(`a${i}`));
      for (let i = 0; i < 15; i++) await b.log.append('point.add', point(`b${i}`));
      const asked: string[] = [];
      if (attack) {
        // Mallory claims 64 logs nobody has, and more of Alice's and Bob's logs than they wrote; she answers nothing
        const m = net.join('mallory', 'mallory');
        const heads = { ...fakeHeads(64, 9), [a.log.id]: [999, 'X'.repeat(43)], [b.log.id]: [999, 'X'.repeat(43)] };
        const advertise = () => m.broadcast('sync', JSON.stringify({ t: 'heads', heads }));
        m.onPeerJoin(() => advertise());
        net.clock.schedule(function again() {
          advertise();
          net.clock.schedule(again, 2000);
        }, 2000);
        m.onMessage((msg) => {
          if (msg.from.id === 'carol' && msg.data.startsWith('{"t":"req"')) asked.push((JSON.parse(msg.data) as { log: string }).log);
        });
      }
      await net.clock.advance(100);
      // Carol joins while Alice's and Bob's messages to her are lost (a silent partition), so Mallory's heads come first
      net.partition([['alice', 'bob']]);
      const joined = net.clock.now();
      const c = await addPeer(net, 'carol');
      let mostOpen = 0;
      net.clock.schedule(function sample() {
        mostOpen = Math.max(mostOpen, c.sync.openRequests('mallory'));
        net.clock.schedule(sample, 10);
      }, 10);
      await net.clock.advance(3000);
      net.heal();
      const t0 = net.clock.now();
      const ok = await net.clock.runUntil(() => converged([a, b, c], [a.log.id, b.log.id]), 10_000);
      const took = net.clock.now() - t0;
      await net.clock.advance(60_000 - took);
      return { ok, took, c, a, b, asked, mostOpen, elapsed: net.clock.now() - joined };
    }
    const calm = await run(false);
    const r = await run(true);
    expect(calm.ok && r.ok).toBe(true);
    expect(r.took).toBeLessThan(10_000);
    expect(r.c.store.head(r.a.log.id)?.seq).toBe(15);
    expect(r.c.store.head(r.b.log.id)?.seq).toBe(15);
    sameOps([r.a, r.b, r.c]);
    // Mallory never holds more than her share of Carol's request slots: at most 4 open at once, each for the 1.5 s
    // timeout; and a log she lied about is asked of her less and less often
    expect(r.mostOpen).toBeLessThanOrEqual(r.c.sync.maxOpenPerPeer);
    expect(r.asked.length).toBeLessThanOrEqual(r.c.sync.maxOpenPerPeer * (Math.floor(r.elapsed / 1500) + 1));
    const perLog = new Map<string, number>();
    for (const l of r.asked) perLog.set(l, (perLog.get(l) ?? 0) + 1);
    expect(Math.max(...perLog.values())).toBeLessThanOrEqual(8);
    expect(perLog.get(r.a.log.id) ?? 0).toBeLessThanOrEqual(8);
  });

  it('a peer that left a log unanswered is asked for it again only after a wait that grows with each miss', async () => {
    const net = new MemoryNetwork({ seed: 14 });
    const a = await addPeer(net, 'a');
    for (let i = 0; i < 5; i++) await a.log.append('point.add', point(`p${i}`));
    const liar = net.join('liar', 'liar');
    const times: number[] = [];
    liar.onMessage((msg) => {
      if (msg.data.startsWith('{"t":"req"')) times.push(net.clock.now());
    });
    const fromA: string[] = [];
    liar.onMessage((msg) => {
      if (msg.from.id === 'a' && msg.data.startsWith('{"t":"req"')) fromA.push(msg.data);
    });
    const heads = JSON.stringify({ t: 'heads', heads: { [a.log.id]: [99, 'X'.repeat(43)] } });
    liar.onPeerJoin((p) => liar.send('sync', p.id, heads));
    net.clock.schedule(function again() {
      liar.broadcast('sync', heads);
      net.clock.schedule(again, 2000);
    }, 2000);
    const c = await addPeer(net, 'c');
    expect(await net.clock.runUntil(() => c.store.head(a.log.id)?.seq === 5, 5000)).toBe(true);
    await net.clock.advance(60_000);
    // asked first (it claims the most), then only when no one else has more: waits of 0, 3, 6, 12, 24, 30 s (+ heads)
    expect(times.length).toBeGreaterThanOrEqual(3);
    expect(times.length).toBeLessThanOrEqual(7);
    const gaps = times.slice(1).map((t, i) => t - times[i]!);
    for (let i = 2; i < gaps.length; i++) expect(gaps[i]!).toBeGreaterThanOrEqual(gaps[i - 1]!);
    expect(c.store.counters.of('liar')).toEqual({});
    expect(fromA).toEqual([]); // Alice never asks anyone for her own log
  });

  it('a log stalled at a store cap is not pulled again until there is room; then it syncs', async () => {
    const net = new MemoryNetwork({ seed: 15 });
    net.record = true;
    const a = await addPeer(net, 'a');
    const b = await addPeer(net, 'b');
    for (let i = 0; i < 4; i++) await a.log.append('meta', { notes: 'x'.repeat(500) });
    for (let i = 0; i < 4; i++) await b.log.append('meta', { notes: 'y'.repeat(500) });
    const size = (ops: readonly Op[]) => ops.reduce((n, op) => n + JSON.stringify(op).length, 0);
    const room = size(a.store.ops(a.log.id)) + size(b.store.ops(b.log.id).slice(0, 2)) + 10;
    const c = await addPeer(net, 'c', { caps: { maxRoomBytes: room } });
    await net.clock.advance(10_000);
    const stalled = [a, b].find((p) => (c.store.head(p.log.id)?.seq ?? 0) < 4)!;
    expect(c.store.isStalled(stalled.log.id)).toBe(true);
    const reqs = () => net.log.filter((d) => d.from === 'c' && d.data.startsWith('{"t":"req"') && d.data.includes(stalled.log.id)).length;
    const before = reqs();
    await net.clock.advance(20_000);
    expect(reqs()).toBe(before); // no refetch loop
    c.store.drop(stalled === a ? b.log.id : a.log.id);
    expect(await net.clock.runUntil(() => c.store.head(stalled.log.id)?.seq === 4, 5000)).toBe(true);
    expect(c.store.flag(stalled.log.id)).toBeUndefined();
  });

  it('sends ops, heads and answers only to admitted peers, and ignores the log sync of others', async () => {
    const net = new MemoryNetwork({ seed: 16 });
    net.record = true;
    const admitted = new Set(['alice', 'bob']);
    const isAdmitted = (p: PeerInfo) => admitted.has(p.id);
    const a = await addPeer(net, 'alice', { isAdmitted });
    const b = await addPeer(net, 'bob', { isAdmitted });
    const l = await addPeer(net, 'lobby', { isAdmitted }); // runs the same code; alice and bob do not admit it
    await net.clock.advance(10);
    for (let i = 0; i < 3; i++) await a.log.append('point.add', point(`p${i}`));
    await l.log.append('point.add', point('q'));
    await net.clock.advance(5000);
    l.transport.send('sync', 'alice', JSON.stringify({ t: 'req', id: 7, log: a.log.id, from: 1 }));
    await net.clock.advance(100);
    const toLobby = net.log.filter((d) => d.to === 'lobby' && (d.channel === 'ops' || d.channel === 'sync'));
    expect(toLobby.filter((d) => d.from === 'alice' || d.from === 'bob')).toEqual([]);
    expect(l.store.has(a.log.id)).toBe(false);
    expect(b.store.head(a.log.id)?.seq).toBe(3);
    expect(a.store.has(l.log.id) || b.store.has(l.log.id)).toBe(false);
    expect(a.store.counters.of('lobby')['not-admitted']).toBeGreaterThan(0);
    // the host admits the peer: it gets heads at once, and the logs flow both ways
    admitted.add('lobby');
    a.sync.admissionChanged('lobby');
    b.sync.admissionChanged('lobby');
    expect(await net.clock.runUntil(() => converged([a, b, l], [a.log.id, l.log.id]), 5000)).toBe(true);
  });

  it('stops sending and pulling when stopped', async () => {
    const net = new MemoryNetwork({ seed: 4 });
    const a = await addPeer(net, 'a');
    const b = await addPeer(net, 'b');
    await net.clock.advance(10);
    b.sync.stop();
    await a.log.append('point.add', point('p'));
    await net.clock.advance(10_000);
    expect(b.store.has(a.log.id)).toBe(false);
    expect(b.sync.pulling()).toEqual([]);
  });
});

/** `n` log ids that nobody writes, each advertised with seq 1000 (`tag` keeps sets apart). */
function fakeHeads(n: number, tag: number): Record<string, [number, string]> {
  const id = (i: number) => `${'f'.repeat(16)}${String(tag).padStart(2, '0')}${String(i).padStart(4, '0')}/fakefake`;
  return Object.fromEntries(Array.from({ length: n }, (_, i) => [id(i), [1000, 'X'.repeat(43)]]));
}

/** Sign anything as anyone (a test hook for the malicious peer). */
async function forge<K extends OpKind>(
  signer: LocalIdentity,
  f: { log: string; seq: number; prev: string; kind: K; body: OpBodies[K]; pub?: string },
) {
  return signOp({ v: 1, hlc: [1, 0], pub: signer.pub, ...f } as UnsignedOp, signer);
}

describe('T4 at unit level, over the network: a malicious peer’s injections are rejected, counted, and change no one’s log', () => {
  it('forged-key op, bad signatures (direct and relayed), replays and a fork', async () => {
    const net = new MemoryNetwork({ seed: 10, faults: { latency: [2, 10] } });
    const a = await addPeer(net, 'alice');
    const c = await addPeer(net, 'carol');
    // Mallory has a real identity and log, but drives her transport by hand (no LogSync)
    const mIdentity = await createIdentity();
    const mStore = new LogStore();
    const mLog = new AuthorLog(mIdentity, mStore, { tabId: 'mallory0' });
    const m = net.join(mIdentity.userId, 'mallory');
    const requests: Message[] = [];
    m.onMessage((msg) => {
      if (msg.channel === 'sync' && msg.data.startsWith('{"t":"req"')) requests.push(msg);
    });
    await net.clock.advance(20);
    for (let i = 0; i < 3; i++) net.clock.track(a.log.append('point.add', point(`a${i}`)));
    for (let i = 0; i < 2; i++) m.broadcast('ops', JSON.stringify(await mLog.append('point.add', point(`m${i}`))));
    await net.clock.advance(3000);
    expect(c.store.head(a.log.id)?.seq).toBe(3);
    expect(a.store.head(mLog.id)?.seq).toBe(2);
    const aHead = a.store.head(a.log.id)!;
    const before = JSON.stringify(a.store.ops(a.log.id));
    const injectOps = (op: unknown) => m.broadcast('ops', JSON.stringify(op));

    // (a) an op for Alice's log, signed with Mallory's key
    injectOps(await forge(mIdentity, { log: a.log.id, seq: aHead.seq + 1, prev: aHead.hash, kind: 'obj.delete', body: { id: 'a0' } }));
    // (b) an op of Mallory's own log with a bad signature
    const mHead = mStore.head(mLog.id)!;
    const good3 = await forge(mIdentity, { log: mLog.id, seq: 3, prev: mHead.hash, kind: 'meta', body: { name: 'M' } });
    injectOps({ ...good3, sig: b64url(new Uint8Array(64).fill(1)) });
    // (c) replays: Mallory's own first op, and Alice's second op
    injectOps(mStore.ops(mLog.id)[0]);
    injectOps(a.store.ops(a.log.id)[1]);
    // (d) a fork of Mallory's log: another op with seq 2
    injectOps(await forge(mIdentity, { log: mLog.id, seq: 2, prev: mStore.ops(mLog.id)[1]!.prev, kind: 'meta', body: { notes: 'other' } }));
    await net.clock.advance(100);
    // (b, relayed) Mallory claims Alice's log goes on, and answers the pulls with an op that does not verify
    m.broadcast('sync', JSON.stringify({ t: 'heads', heads: { [a.log.id]: [aHead.seq + 1, 'X'.repeat(43)] } }));
    await net.clock.advance(50);
    const fake = await forge(mIdentity, {
      log: a.log.id,
      seq: aHead.seq + 1,
      prev: aHead.hash,
      kind: 'meta',
      body: { name: 'A?' },
      pub: a.identity.pub,
    });
    expect(requests.map((r) => r.from.id)).toEqual(['carol']); // Alice never asks anyone for her own log
    for (const r of requests) {
      const { id } = JSON.parse(r.data) as { id: number };
      m.send('sync', r.from.id, JSON.stringify({ t: 'chunk', id, log: a.log.id, ops: [fake], more: false }));
    }
    await net.clock.advance(5000);

    for (const victim of [a, c]) {
      expect(JSON.stringify(victim.store.ops(a.log.id)), victim.name).toBe(before);
      expect(victim.store.isFrozen(a.log.id)).toBe(false);
      const badSig = victim === a ? 1 : 2; // (b) direct, and for Carol (b) relayed
      expect(victim.store.counters.of('mallory'), victim.name).toEqual({ 'bad-key': 1, 'bad-sig': badSig, replay: 2, fork: 1 });
      expect(victim.store.flag(mLog.id)).toMatchObject({ reason: 'fork', seq: 2, frozen: true });
      expect(victim.store.head(mLog.id)?.seq).toBe(2); // Mallory's copy stays as first received
    }
    // the room keeps working
    await a.log.append('point.add', point('after'));
    await net.clock.advance(100);
    expect(c.store.head(a.log.id)?.seq).toBe(aHead.seq + 1);
  });

  it('a flood above the rate is dropped and counted; the flooder is muted, then blocked; others are not affected', async () => {
    const net = new MemoryNetwork({ seed: 11 });
    const a = await addPeer(net, 'alice');
    const b = await addPeer(net, 'bob');
    const m = net.join('flood', 'mallory');
    await net.clock.advance(5);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 300; i++) m.send('ops', 'alice', 'x');
      await net.clock.advance(11_000);
    }
    // each round: a full bucket (200) reaches the parser and is refused there, then 1 over + 99 muted; the third
    // time over is the third strike: blocked
    const counts = a.store.counters.of('mallory');
    expect(counts).toEqual({ 'bad-json': 600, rate: 200, blocked: 100 });
    expect(a.sync.limiter.isBlocked('mallory')).toBe(true);
    m.send('sync', 'alice', 'not even json');
    await net.clock.advance(5);
    expect(a.store.counters.of('mallory').blocked).toBe(counts.blocked! + 1);
    await b.log.append('point.add', point('p'));
    await net.clock.advance(50);
    expect(a.store.head(b.log.id)?.seq).toBe(1);
  });

  it('malformed messages on the sync channel are refused and counted by reason', async () => {
    const net = new MemoryNetwork({ seed: 12 });
    const a = await addPeer(net, 'alice');
    const m = net.join('m', 'mallory');
    await net.clock.advance(5);
    m.send('sync', 'alice', '{"t":"heads","heads":{},"x":1}');
    m.send('sync', 'alice', '{"t":"req","id":1,"log":"bad","from":1}');
    m.send('sync', 'alice', '[1,2]');
    m.send('sync', 'alice', ' '.repeat(2 * 1024 * 1024));
    m.send('sync', 'alice', JSON.stringify({ t: 'chunk', id: 99, log: a.log.id, ops: [], more: false }));
    await net.clock.advance(5);
    expect(a.store.counters.of('mallory')).toEqual({ 'unknown-field': 1, 'bad-value': 1, 'not-object': 1, 'too-large': 1, unsolicited: 1 });
  });
});

describe('late joiner', () => {
  async function room(faults: Partial<Faults>, seed: number) {
    const net = new MemoryNetwork({ seed, faults });
    const a = await addPeer(net, 'alice', { chunkBytes: 16 * 1024 });
    const b = await addPeer(net, 'bob', { chunkBytes: 16 * 1024 });
    const d = await addPeer(net, 'dave', { chunkBytes: 16 * 1024 });
    await net.clock.advance(100);
    const rng = createRng(seed);
    for (let i = 0; i < 250; i++) {
      net.clock.track(a.log.append('outline.add', randomOutline(rng, `a${i}`)));
      net.clock.track(b.log.append('point.add', point(`b${i}`)));
      if (i < 50) net.clock.track(d.log.append('meta', { notes: `d${i}` }));
      await net.clock.advance(20);
    }
    // everyone has everyone's log; then Dave leaves for good
    expect(await net.clock.runUntil(() => converged([a, b, d], [a.log.id, b.log.id, d.log.id]), 120_000, 500)).toBe(true);
    d.sync.stop();
    d.transport.leave();
    await net.clock.advance(100);
    return { net, a, b, d };
  }

  it('receives every log, including that of an author who has left (relayed and verified), within 10 s', async () => {
    const { net, a, b, d } = await room({ latency: [5, 50] }, 21);
    const t0 = net.clock.now();
    const c = await addPeer(net, 'carol', { chunkBytes: 16 * 1024 });
    expect(await net.clock.runUntil(() => converged([a, b, c], [a.log.id, b.log.id, d.log.id]), 10_000)).toBe(true);
    expect(net.clock.now() - t0).toBeLessThan(10_000);
    expect(c.store.head(a.log.id)?.seq).toBe(250);
    expect(c.store.head(d.log.id)?.seq).toBe(50);
    sameOps([a, b, c]);
    expect(malign(c)).toEqual({});
  }, 60_000);

  it('receives every log over a network that drops 20% and duplicates 5%', async () => {
    const faults = {
      latency: [5, 50] as [number, number],
      drop: 0.2,
      duplicate: 0.05,
      reorder: 0.1,
      reorderDelay: [50, 300] as [number, number],
    };
    const { net, a, b, d } = await room(faults, 22);
    const c = await addPeer(net, 'carol', { chunkBytes: 16 * 1024 });
    expect(await net.clock.runUntil(() => converged([a, b, c], [a.log.id, b.log.id, d.log.id]), 60_000, 500)).toBe(true);
    sameOps([a, b, c]);
    for (const p of [a, b, c]) expect(malign(p)).toEqual({});
  }, 60_000);
});

function randomOutline(rng: Rng, id: string): OpBodies['outline.add'] {
  const n = rng.int(3, 40);
  const cx = rng.range(0, 2000);
  const cy = rng.range(0, 2000);
  const vertices = Array.from({ length: n }, (_, i): [number, number] => {
    const t = (2 * Math.PI * i) / n;
    const r = rng.range(5, 50);
    return [Math.round((cx + r * Math.cos(t)) * 10) / 10, Math.round((cy + r * Math.sin(t)) * 10) / 10];
  });
  return {
    id,
    task: 'cells',
    cls: rng.int(1, 3),
    mode: rng.chance(0.8) ? 'add' : 'subtract',
    axis: rng.pick(['z', 'y', 'x']),
    index: rng.int(0, 500),
    vertices,
  };
}

/** One random edit by a simulated annotator; all random draws happen before the first await. */
function randomEdit(p: Peer, rng: Rng, n: number): Promise<Op> {
  const live = [...p.store.live(p.log.id)];
  const r = rng.next();
  if (p.log.seq === 0)
    return p.log.append('grid.set', { asset: 'asset-1', level: 1, off: [0, 0, 0], shape: [256, 2048, 2048], voxel_size_um: [4, 1.3, 1.3] });
  if (r < 0.4) return p.log.append('outline.add', randomOutline(rng, `${p.name}-o${n}`));
  if (r < 0.55)
    return p.log.append('point.add', {
      id: `${p.name}-p${n}`,
      class: 'soma',
      geometry: { position_um: [rng.range(0, 1000), rng.range(0, 2600), rng.range(0, 2600)] },
    });
  if (r < 0.65) {
    const lo: [number, number, number] = [rng.range(0, 900), rng.range(0, 900), rng.range(0, 900)];
    return p.log.append('box.add', {
      id: `${p.name}-b${n}`,
      class: 'vessel_segment',
      geometry: { min_um: lo, max_um: [lo[0] + 10, lo[1] + 20, lo[2] + 30] },
    });
  }
  if (r < 0.72) {
    const pts = Array.from({ length: rng.int(2, 12) }, (): [number, number, number] => [
      rng.range(0, 900),
      rng.range(0, 900),
      rng.range(0, 900),
    ]);
    return p.log.append('polyline.add', { id: `${p.name}-l${n}`, class: 'vessel_segment', geometry: { points_um: pts, radius_um: 2 } });
  }
  if (r < 0.87 && live.length) return p.log.append('obj.delete', { id: rng.pick(live) });
  if (r < 0.95 && live.length) return p.log.append('obj.update', { id: rng.pick(live), cls: rng.int(1, 3) });
  return p.log.append('meta', { notes: `edit ${n}` });
}

interface RunResult {
  stats: MemoryNetwork['stats'];
  seqs: number[];
  convergedAfterMs: number;
}

/** Design T5 at unit level: three annotators edit for 60 s over a faulty network with a 10 s partition. */
async function flakyRun(seed: number): Promise<RunResult> {
  const rng = createRng(seed * 7919 + 1);
  const drop = rng.range(0.1, 0.3);
  const net = new MemoryNetwork({ seed, faults: { drop, duplicate: 0.05, reorder: 0.15, latency: [5, 80], reorderDelay: [50, 500] } });
  const peers = [await addPeer(net, 'alice'), await addPeer(net, 'bob'), await addPeer(net, 'carol')];
  const EDIT_END = 60_000;
  let edits = 0;
  for (const p of peers) {
    const next = () => {
      const dt = rng.range(100, 1500);
      if (net.clock.now() + dt > EDIT_END) return;
      net.clock.schedule(() => {
        net.clock.track(randomEdit(p, rng, edits++));
        next();
      }, dt);
    };
    next();
  }
  const start = rng.range(10_000, 40_000);
  const isolated = rng.pick(peers).transport.self.id;
  const notify = seed % 2 === 0; // odd seeds: silent partition; even seeds: peers see each other leave and come back
  net.clock.schedule(() => net.partition([[isolated]], { notify }), start);
  let isolatedPeersMidway = -1;
  const lostBefore = { n: 0 };
  net.clock.schedule(() => (lostBefore.n = net.stats.partitioned), start + 1000);
  net.clock.schedule(() => {
    isolatedPeersMidway = peers.find((p) => p.transport.self.id === isolated)!.transport.peers().length;
  }, start + 5000);
  net.clock.schedule(() => net.heal(), start + 10_000);

  await net.clock.advance(EDIT_END);
  const logs = peers.map((p) => p.log.id);
  const t0 = net.clock.now();
  const ok = await net.clock.runUntil(() => converged(peers, logs), 60_000, 250);
  expect(ok, `seed ${seed}: heads ${peers.map((p) => JSON.stringify(p.store.heads())).join(' / ')}`).toBe(true);

  // identical logs: same heads, same ops; nothing an author wrote is missing, partition included
  sameOps(peers);
  for (const p of peers) expect(peers[0]!.store.head(p.log.id)?.seq).toBe(p.log.seq);
  expect(peers.reduce((n, p) => n + p.log.seq, 0)).toBe(edits);
  for (const p of peers) {
    expect(malign(p), p.name).toEqual({});
    for (const l of logs) expect(p.store.flag(l)).toBeUndefined();
  }
  // the faults did happen
  const s = net.stats;
  expect(s.dropped / s.sent).toBeGreaterThan(drop - 0.05);
  expect(s.duplicated).toBeGreaterThan(0);
  expect(s.reordered).toBeGreaterThan(0);
  if (notify)
    expect(isolatedPeersMidway).toBe(0); // everyone saw the isolated peer leave
  else expect(s.partitioned).toBeGreaterThan(lostBefore.n); // messages were lost to the partition while it lasted
  return { stats: { ...s }, seqs: peers.map((p) => p.log.seq), convergedAfterMs: net.clock.now() - t0 };
}

describe('T5 at unit level: three peers, 60 s of random edits, 10-30% loss, duplicates, reordering, a 10 s partition', () => {
  const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
  it.each(SEEDS)(
    'seed %i: after healing every peer holds identical logs',
    async (seed) => {
      const r = await flakyRun(seed);
      expect(r.seqs.every((n) => n > 20)).toBe(true);
    },
    60_000,
  );

  it('a run is reproducible from its seed', async () => {
    const [x, y] = [await flakyRun(3), await flakyRun(3)];
    expect(y).toEqual(x);
  }, 60_000);
});
