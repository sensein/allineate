import { describe, expect, it } from 'vitest';
import { MemoryNetwork, type Faults, type Message, type MemoryTransport } from '../src/index.js';

/** A network with peers a, b (and c), recording what each receives. */
function room(faults: Partial<Faults> = {}, seed = 1, n = 2) {
  const net = new MemoryNetwork({ seed, faults });
  const eps = Array.from({ length: n }, (_, i) => net.join(`user${i}`, 'abc'[i]));
  const got = new Map<string, Message[]>(eps.map((e) => [e.self.id, []]));
  for (const e of eps) e.onMessage((m) => got.get(e.self.id)!.push(m));
  return { net, eps, got, a: eps[0]!, b: eps[1]!, c: eps[2] };
}

const send = (from: MemoryTransport, to: MemoryTransport, n: number) => {
  for (let i = 0; i < n; i++) from.send('cur', to.self.id, String(i));
};
const payloads = (ms: Message[]) => ms.map((m) => Number(m.data));

describe('MemoryTransport without faults', () => {
  it('connects peers, delivers every message once and in order, and names the sender', async () => {
    const { net, a, b, got } = room({ latency: [5, 20] });
    expect(a.peers()).toEqual([]);
    await net.clock.advance(5);
    expect(a.peers()).toEqual([b.self]);
    expect(b.peers()).toEqual([a.self]);
    send(a, b, 200);
    await net.clock.advance(1000);
    expect(payloads(got.get('b')!)).toEqual(Array.from({ length: 200 }, (_, i) => i));
    expect(got.get('b')![0]!.from).toEqual({ id: 'a', userId: 'user0' });
    expect(net.stats).toMatchObject({ sent: 200, delivered: 200, dropped: 0, duplicated: 0, reordered: 0 });
  });
  it('broadcasts to every connected peer and ignores unknown targets', async () => {
    const { net, a, got } = room({}, 1, 3);
    await net.clock.advance(5);
    a.broadcast('view', 'hi');
    a.send('view', 'nobody', 'x');
    await net.clock.advance(5);
    expect(got.get('b')!.map((m) => m.data)).toEqual(['hi']);
    expect(got.get('c')!.map((m) => m.data)).toEqual(['hi']);
    expect(got.get('a')).toEqual([]);
  });
  it('delays messages within the latency range', async () => {
    const { net, a, b } = room({ latency: [40, 60] });
    net.record = true;
    await net.clock.advance(40);
    const t0 = net.clock.now();
    send(a, b, 100);
    await net.clock.advance(1000);
    const ats = net.log.map((d) => d.at - t0);
    expect(Math.min(...ats)).toBeGreaterThanOrEqual(40);
    expect(Math.max(...ats)).toBeLessThanOrEqual(60);
  });
  it('tells peers about joins and leaves; a peer that left receives and sends nothing', async () => {
    const { net, a, b, got } = room();
    const joined: string[] = [];
    const left: string[] = [];
    a.onPeerJoin((p) => joined.push(p.id));
    a.onPeerLeave((p) => left.push(p.id));
    await net.clock.advance(5);
    expect(joined).toEqual(['b']);
    joined.length = 0;
    const c = net.join('late', 'c');
    await net.clock.advance(5);
    expect(joined).toEqual(['c']);
    b.leave();
    await net.clock.advance(5);
    expect(left).toEqual(['b']);
    a.send('cur', 'b', 'x');
    b.send('cur', 'a', 'y');
    await net.clock.advance(5);
    expect(got.get('a')).toEqual([]);
    expect(a.peers().map((p) => p.id)).toEqual(['c']);
    expect(net.members()).toEqual([a, c]);
  });
  it('drops messages in flight to a peer that leaves', async () => {
    const { net, a, b, got } = room({ latency: [50, 50] });
    await net.clock.advance(50);
    send(a, b, 3);
    await net.clock.advance(10);
    b.leave();
    await net.clock.advance(100);
    expect(got.get('b')).toEqual([]);
  });
  it('refuses a taken peer id', () => {
    const { net } = room();
    expect(() => net.join('x', 'a')).toThrow(/taken/);
  });
});

describe('MemoryTransport fault injection', () => {
  it('drops about the configured fraction', async () => {
    const { net, a, b, got } = room({ drop: 0.2 });
    await net.clock.advance(1);
    send(a, b, 10_000);
    await net.clock.advance(10);
    const n = got.get('b')!.length;
    expect(Math.abs(n - 8000)).toBeLessThan(3 * Math.sqrt(10_000 * 0.2 * 0.8));
    expect(net.stats.dropped).toBe(10_000 - n);
  });
  it('duplicates about the configured fraction', async () => {
    const { net, a, b, got } = room({ duplicate: 0.05 });
    await net.clock.advance(1);
    send(a, b, 10_000);
    await net.clock.advance(10);
    const ps = payloads(got.get('b')!);
    expect(ps.length - 10_000).toBe(net.stats.duplicated);
    expect(Math.abs(net.stats.duplicated - 500)).toBeLessThan(3 * Math.sqrt(10_000 * 0.05 * 0.95));
    expect(new Set(ps).size).toBe(10_000);
  });
  it('reorders messages only when the reorder fault picks them', async () => {
    const ordered = room({ latency: [1, 30] });
    await ordered.net.clock.advance(1);
    send(ordered.a, ordered.b, 1000);
    await ordered.net.clock.advance(100);
    const ps = payloads(ordered.got.get('b')!);
    expect(ps).toEqual([...ps].sort((x, y) => x - y));

    const shuffled = room({ latency: [1, 30], reorder: 0.2, reorderDelay: [50, 200] });
    await shuffled.net.clock.advance(1);
    send(shuffled.a, shuffled.b, 1000);
    await shuffled.net.clock.advance(1000);
    const qs = payloads(shuffled.got.get('b')!);
    expect(qs).toHaveLength(1000);
    expect(qs).not.toEqual([...qs].sort((x, y) => x - y));
    expect(shuffled.net.stats.reordered).toBeGreaterThan(150);
  });
  it('partitions silently and heals', async () => {
    const { net, a, b, c, got } = room({}, 1, 3);
    await net.clock.advance(1);
    net.partition([['a'], ['b', 'c']]);
    expect(net.isPartitioned()).toBe(true);
    a.broadcast('cur', 'cut');
    b.broadcast('cur', 'inside');
    await net.clock.advance(5);
    expect(got.get('a')).toEqual([]);
    expect(got.get('b')!.map((m) => m.data)).toEqual([]);
    expect(got.get('c')!.map((m) => m.data)).toEqual(['inside']);
    expect(a.peers().length).toBe(2); // silent: nobody is told
    expect(net.stats.partitioned).toBe(3);
    net.heal();
    a.broadcast('cur', 'healed');
    await net.clock.advance(5);
    expect(got.get('b')!.map((m) => m.data)).toEqual(['healed']);
    expect(got.get('c')!.map((m) => m.data)).toEqual(['inside', 'healed']);
    expect(c).toBeDefined();
  });
  it('loses messages in flight when a partition starts', async () => {
    const { net, a, b, got } = room({ latency: [50, 50] });
    await net.clock.advance(50);
    send(a, b, 5);
    net.partition([['a'], ['b']]);
    await net.clock.advance(100);
    expect(got.get('b')).toEqual([]);
    expect(net.stats.partitioned).toBe(5);
  });
  it('with notify, peers see each other leave at the partition and join at the heal', async () => {
    const { net, a } = room({}, 1, 3);
    const events: string[] = [];
    a.onPeerLeave((p) => events.push(`-${p.id}`));
    a.onPeerJoin((p) => events.push(`+${p.id}`));
    await net.clock.advance(1);
    events.length = 0;
    net.partition([['a', 'b'], ['c']], { notify: true });
    await net.clock.advance(5);
    expect(events).toEqual(['-c']);
    const d = net.join('late', 'd'); // joins the unlisted group: cannot reach a
    await net.clock.advance(5);
    expect(a.peers().map((p) => p.id)).toEqual(['b']);
    net.heal();
    await net.clock.advance(5);
    expect(events.sort()).toEqual(['+c', '+d', '-c']);
    expect(d.peers().length).toBe(3);
  });
  it('is reproducible: the same seed gives the same deliveries, another seed others', async () => {
    const trace = async (seed: number) => {
      const { net, a, b } = room({ drop: 0.2, duplicate: 0.05, reorder: 0.1, latency: [1, 50], reorderDelay: [10, 100] }, seed);
      net.record = true;
      await net.clock.advance(1);
      send(a, b, 300);
      send(b, a, 300);
      await net.clock.advance(1000);
      return net.log.map((d) => `${d.at.toFixed(3)} ${d.from}>${d.to} ${d.data}`);
    };
    expect(await trace(5)).toEqual(await trace(5));
    expect(await trace(5)).not.toEqual(await trace(6));
  });
});

describe('MemoryTransport user state', () => {
  it('delivers state to peers, to late joiners, and the latest value after a partition heals', async () => {
    const { net, a, b } = room();
    const seen: string[] = [];
    b.onUserState((p, d) => seen.push(`${p.id}:${d}`));
    a.setUserState('v1');
    await net.clock.advance(5);
    expect(b.userState('a')).toBe('v1');
    const c = net.join('late', 'c');
    await net.clock.advance(5);
    expect(c.userState('a')).toBe('v1');
    net.partition([['a'], ['b', 'c']]);
    a.setUserState('v2');
    await net.clock.advance(5);
    expect(b.userState('a')).toBe('v1');
    net.heal();
    await net.clock.advance(5);
    expect(b.userState('a')).toBe('v2');
    expect(c.userState('a')).toBe('v2');
    expect(seen).toEqual(['a:v1', 'a:v2']);
  });
  it('is not lost to message faults, and is forgotten when the peer leaves', async () => {
    const { net, a, b } = room({ drop: 1 });
    a.setUserState('s');
    await net.clock.advance(5);
    expect(b.userState('a')).toBe('s');
    a.leave();
    await net.clock.advance(5);
    expect(b.userState('a')).toBeUndefined();
  });
});
