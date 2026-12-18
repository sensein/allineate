import { describe, expect, it } from 'vitest';
import {
  AppendError,
  AuthorLog,
  Hlc,
  KeyCache,
  LogStore,
  OP_DOMAIN,
  b64url,
  createIdentity,
  opHash,
  signOp,
  signedBytes,
  unsignedOf,
  utf8,
  validateOp,
  type Identity,
  type Op,
  type OpBodies,
  type OpKind,
  type PeerInfo,
  type StoreCaps,
  type UnsignedOp,
} from '../src/index.js';

const tri = (o = 0): [number, number][] => [
  [o, 0],
  [o, 5],
  [o + 4, 2],
];
const outline = (id: string, o = 0): OpBodies['outline.add'] => ({
  id,
  task: 'cells',
  cls: 2,
  mode: 'add',
  axis: 'z',
  index: 3,
  vertices: tri(o),
});
const point = (id: string): OpBodies['point.add'] => ({ id, class: 'soma', geometry: { position_um: [1, 2, 3] } });

async function writer(tabId = 'tab00001', caps: Partial<StoreCaps> = {}) {
  const identity = await createIdentity();
  const store = new LogStore({ caps });
  const log = new AuthorLog(identity, store, { tabId });
  const peer: PeerInfo = { id: `peer-${tabId}`, userId: identity.userId };
  return { identity, store, log, peer };
}

/** An op signed by `signer` with any fields (for forgeries). */
async function forge<K extends OpKind>(
  signer: Identity,
  fields: { log: string; seq: number; prev: string; kind: K; body: OpBodies[K]; pub?: string; hlc?: [number, number] },
): Promise<Op> {
  const u = { v: 1 as const, hlc: [1, 0] as [number, number], pub: signer.pub, ...fields } as UnsignedOp;
  return signOp(u, signer);
}

const snapshot = (store: LogStore, log: string) => JSON.stringify({ ops: store.ops(log), head: store.head(log) });

describe('author log round trip', () => {
  it('appends signed, chained ops and another store verifies and holds the same log', async () => {
    const a = await writer();
    const ops: Op[] = [
      await a.log.append('grid.set', { asset: 'x+y', level: 1, off: [0, 0, 0], shape: [10, 20, 30], voxel_size_um: [1, 1, 1] }),
      await a.log.append('outline.add', outline('o1')),
      await a.log.append('point.add', point('p1')),
      await a.log.append('obj.delete', { id: 'o1' }),
      await a.log.append('meta', { name: 'Ada' }),
    ];
    expect(ops.map((o) => o.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(a.log.seq).toBe(5);
    expect(ops[0]!.prev).toBe('');
    for (let i = 1; i < ops.length; i++) expect(ops[i]!.prev).toBe(await opHash(unsignedOf(ops[i - 1]!)));
    expect(a.store.heads()).toEqual({ [a.log.id]: [5, await opHash(unsignedOf(ops[4]!))] });
    expect([...a.store.live(a.log.id)]).toEqual(['p1']);

    const b = new LogStore();
    for (const op of ops) {
      const wire = JSON.parse(JSON.stringify(op)) as unknown; // what a receiver gets
      expect(await b.ingest(wire, { via: 'sync', from: { id: 'x', userId: 'someone' } })).toEqual({ status: 'accepted', applied: 1 });
    }
    expect(b.heads()).toEqual(a.store.heads());
    expect(JSON.stringify(b.ops(a.log.id))).toBe(JSON.stringify(a.store.ops(a.log.id)));
    expect(b.counters.total()).toBe(0);
    expect(b.logs()).toEqual([a.log.id]);
  });

  it('signs the domain-prefixed canonical bytes without sig, verifiable by anyone with the pub', async () => {
    const a = await writer();
    const op = await a.log.append('point.add', point('p1'));
    const bytes = signedBytes(unsignedOf(op));
    expect(new TextDecoder().decode(bytes).startsWith(OP_DOMAIN + '{"body":')).toBe(true);
    expect(await new KeyCache().verify(op.pub, op.sig, bytes)).toBe(true);
    expect(op.log).toBe(`${a.identity.userId}/tab00001`);
  });

  it('runs concurrent appends one at a time, in call order', async () => {
    const a = await writer();
    const ops = await Promise.all(Array.from({ length: 20 }, (_, i) => a.log.append('point.add', point(`p${i}`))));
    expect(ops.map((o) => o.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(ops.map((o) => o.body.id)).toEqual(Array.from({ length: 20 }, (_, i) => `p${i}`));
  });

  it('refuses a malformed op before signing; the log is unchanged and later appends work', async () => {
    const a = await writer();
    await a.log.append('meta', { name: 'Ada' });
    await expect(a.log.append('meta', { name: 'x'.repeat(41) })).rejects.toThrow(AppendError);
    await expect(a.log.append('outline.add', { ...outline('o'), vertices: [] })).rejects.toThrow(/vertices/);
    expect(a.log.seq).toBe(1);
    expect((await a.log.append('meta', { notes: 'ok' })).seq).toBe(2);
  });

  it('does not let a store claim a malformed log id', () => {
    expect(() => new LogStore().claim('alice')).toThrow(/log id/);
  });

  it('counts schema refusals of raw input', async () => {
    const s = new LogStore();
    expect(await s.ingest({ v: 1 }, { via: 'sync', from: { id: 'x', userId: 'u' } })).toMatchObject({
      status: 'rejected',
      reason: 'missing-field',
    });
    expect(s.counters.of('x')).toEqual({ 'missing-field': 1 });
  });
});

describe('T4 at unit level: ops that are not the author’s are rejected, counted, and leave the log unchanged', () => {
  async function setup() {
    const a = await writer('tabAAAAA');
    const mallory = await writer('tabMMMMM');
    for (let i = 0; i < 3; i++) await a.log.append('outline.add', outline(`o${i}`, i));
    const victim = new LogStore();
    for (const op of a.store.ops(a.log.id)) await victim.ingestValid(op, { via: 'ops', from: a.peer });
    const head = a.store.head(a.log.id)!;
    return { a, mallory, victim, head, before: snapshot(victim, a.log.id) };
  }

  it('(a) an op for A’s log signed with another key', async () => {
    const { a, mallory, victim, head, before } = await setup();
    const op = await forge(mallory.identity, { log: a.log.id, seq: head.seq + 1, prev: head.hash, kind: 'obj.delete', body: { id: 'o0' } });
    expect(await victim.ingestValid(op, { via: 'sync', from: mallory.peer })).toMatchObject({ status: 'rejected', reason: 'bad-key' });
    // the same, claiming A's key: the signature does not verify
    const claimed = await forge(mallory.identity, {
      log: a.log.id,
      seq: head.seq + 1,
      prev: head.hash,
      kind: 'obj.delete',
      body: { id: 'o0' },
      pub: a.identity.pub,
    });
    expect(await victim.ingestValid(claimed, { via: 'sync', from: mallory.peer })).toMatchObject({ status: 'rejected', reason: 'bad-sig' });
    expect(snapshot(victim, a.log.id)).toBe(before);
    expect(victim.counters.of(mallory.peer.id)).toEqual({ 'bad-key': 1, 'bad-sig': 1 });
  });

  it('(b) a bad signature, and a tampered op', async () => {
    const { a, mallory, victim, head, before } = await setup();
    const good = await forge(a.identity, { log: a.log.id, seq: head.seq + 1, prev: head.hash, kind: 'meta', body: { name: 'A' } });
    const junk = { ...good, sig: b64url(new Uint8Array(64).fill(7)) };
    expect(await victim.ingestValid(junk, { via: 'sync', from: mallory.peer })).toMatchObject({ reason: 'bad-sig' });
    const tampered = { ...good, body: { name: 'Mallory' } } as Op;
    expect(await victim.ingestValid(tampered, { via: 'sync', from: mallory.peer })).toMatchObject({ reason: 'bad-sig' });
    expect(snapshot(victim, a.log.id)).toBe(before);
    expect(victim.counters.of(mallory.peer.id)).toEqual({ 'bad-sig': 2 });
    // the genuine op still goes in afterwards
    expect(await victim.ingestValid(good, { via: 'sync', from: mallory.peer })).toMatchObject({ status: 'accepted' });
  });

  it('(c) a replayed op, also with a re-encoded (malleated) signature', async () => {
    const { a, mallory, victim, before } = await setup();
    const old = a.store.ops(a.log.id)[1]!;
    expect(await victim.ingestValid(old, { via: 'sync', from: mallory.peer })).toMatchObject({ reason: 'replay' });
    expect(await victim.ingestValid({ ...old, sig: 'Z'.repeat(86) }, { via: 'sync', from: mallory.peer })).toMatchObject({
      reason: 'replay',
    });
    expect(snapshot(victim, a.log.id)).toBe(before);
    expect(victim.counters.of(mallory.peer.id)).toEqual({ replay: 2 });
  });

  it('(d) a fork: same seq, other body, validly signed; the log is frozen with both ops as evidence', async () => {
    const { a, mallory, victim, before } = await setup();
    const held = a.store.ops(a.log.id)[1]!;
    // only A's key can sign this (a buggy client, or a stolen key)
    const fork = await forge(a.identity, { log: a.log.id, seq: 2, prev: held.prev, kind: 'meta', body: { notes: 'other history' } });
    expect(await victim.ingestValid(fork, { via: 'sync', from: mallory.peer })).toMatchObject({ status: 'rejected', reason: 'fork' });
    expect(snapshot(victim, a.log.id)).toBe(before);
    expect(victim.isFrozen(a.log.id)).toBe(true);
    expect(victim.flag(a.log.id)).toMatchObject({ reason: 'fork', seq: 2, frozen: true, evidence: [held, fork] });
    // frozen: even A's genuine next op is refused now, and counted
    const next = await a.log.append('meta', { name: 'A' });
    expect(await victim.ingestValid(next, { via: 'ops', from: a.peer })).toMatchObject({ reason: 'frozen' });
    expect(snapshot(victim, a.log.id)).toBe(before);
    expect(victim.counters.of(mallory.peer.id)).toEqual({ fork: 1 });
    expect(victim.counters.of(a.peer.id)).toEqual({ frozen: 1 });
  });

  it('(d) a fork that shows as a prev that does not chain', async () => {
    const { a, mallory, victim, head, before } = await setup();
    const fork = await forge(a.identity, { log: a.log.id, seq: head.seq + 1, prev: 'Q'.repeat(43), kind: 'meta', body: { notes: 'x' } });
    expect(await victim.ingestValid(fork, { via: 'sync', from: mallory.peer })).toMatchObject({ reason: 'fork' });
    expect(victim.flag(a.log.id)).toMatchObject({ reason: 'fork', seq: head.seq + 1, frozen: true });
    expect(snapshot(victim, a.log.id)).toBe(before);
  });

  it('a signature over the bytes with a malleated s still verifies, so it can never make a fork', async () => {
    // (r, s) and (r, n - s) both verify under ECDSA; the hash and the fork check exclude sig, so this is only a replay
    const { a, mallory, victim } = await setup();
    const op = a.store.ops(a.log.id)[0]!;
    const raw = Uint8Array.from(atob(op.sig.replace(/-/g, '+').replace(/_/g, '/') + '=='), (c) => c.charCodeAt(0));
    const n = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
    const s = BigInt('0x' + Array.from(raw.slice(32), (b) => b.toString(16).padStart(2, '0')).join(''));
    const s2 = (n - s).toString(16).padStart(64, '0');
    const sig2 = new Uint8Array([...raw.slice(0, 32), ...Array.from({ length: 32 }, (_, i) => parseInt(s2.slice(2 * i, 2 * i + 2), 16))]);
    const malleated = { ...op, sig: b64url(sig2) };
    expect(malleated.sig).not.toBe(op.sig);
    expect(await new KeyCache().verify(op.pub, malleated.sig, signedBytes(unsignedOf(op)))).toBe(true);
    expect(await victim.ingestValid(malleated, { via: 'sync', from: mallory.peer })).toMatchObject({ reason: 'replay' });
    expect(victim.isFrozen(a.log.id)).toBe(false);
  });

  it('on the ops channel, accepts only ops of the sender’s own logs; relays go through sync', async () => {
    const { a, mallory } = await setup();
    const fresh = new LogStore();
    const first = a.store.ops(a.log.id)[0]!;
    expect(await fresh.ingestValid(first, { via: 'ops', from: mallory.peer })).toMatchObject({ reason: 'wrong-sender' });
    expect(await fresh.ingestValid(first, { via: 'sync', from: mallory.peer })).toMatchObject({ status: 'accepted' });
  });

  it('an op for one’s own log that this tab did not write is flagged but does not stop the writer', async () => {
    const { a, mallory } = await setup();
    const head = a.store.head(a.log.id)!;
    const intruder = await forge(a.identity, { log: a.log.id, seq: head.seq + 1, prev: head.hash, kind: 'meta', body: { name: 'not me' } });
    expect(await a.store.ingestValid(intruder, { via: 'sync', from: mallory.peer })).toMatchObject({ reason: 'fork' });
    expect(a.store.flag(a.log.id)).toMatchObject({ reason: 'fork', frozen: false });
    expect(a.store.head(a.log.id)).toEqual(head);
    expect((await a.log.append('meta', { name: 'me' })).seq).toBe(head.seq + 1);
  });
});

describe('ops arriving out of order', () => {
  it('wait for the gap and are applied when it fills', async () => {
    const a = await writer();
    for (let i = 0; i < 6; i++) await a.log.append('point.add', point(`p${i}`));
    const ops = a.store.ops(a.log.id);
    const b = new LogStore();
    const from = { id: 'r', userId: 'x' };
    for (const i of [5, 3, 4, 1]) expect(await b.ingestValid(ops[i]!, { via: 'sync', from })).toEqual({ status: 'pending' });
    expect(await b.ingestValid(ops[3]!, { via: 'sync', from })).toMatchObject({ reason: 'replay' }); // pending duplicate
    expect(b.has(a.log.id)).toBe(false);
    expect(await b.ingestValid(ops[0]!, { via: 'sync', from })).toEqual({ status: 'accepted', applied: 2 });
    expect(await b.ingestValid(ops[2]!, { via: 'sync', from })).toEqual({ status: 'accepted', applied: 4 });
    expect(b.heads()).toEqual(a.store.heads());
  });

  it('detect a fork among waiting ops, and bound how many wait', async () => {
    const a = await writer('tab00001');
    for (let i = 0; i < 4; i++) await a.log.append('point.add', point(`p${i}`));
    const ops = a.store.ops(a.log.id);
    const b = new LogStore({ caps: { maxPending: 2 } });
    const from = { id: 'r', userId: 'x' };
    await b.ingestValid(ops[2]!, { via: 'sync', from });
    const fork = await forge(a.identity, { log: a.log.id, seq: 3, prev: ops[1]!.prev, kind: 'meta', body: { name: 'B' } });
    expect(await b.ingestValid(fork, { via: 'sync', from })).toMatchObject({ reason: 'fork' });
    expect(b.isFrozen(a.log.id)).toBe(true);

    const c = new LogStore({ caps: { maxPending: 2 } });
    await c.ingestValid(ops[1]!, { via: 'sync', from });
    await c.ingestValid(ops[2]!, { via: 'sync', from });
    expect(await c.ingestValid(ops[3]!, { via: 'sync', from })).toMatchObject({ reason: 'gap-overflow' });

    // a byte cap over all waiting ops, released as they are applied
    const size = JSON.stringify(ops[1]).length;
    const d = new LogStore({ caps: { maxPendingBytes: 2 * size + 10 } });
    await d.ingestValid(ops[1]!, { via: 'sync', from });
    await d.ingestValid(ops[2]!, { via: 'sync', from });
    expect(await d.ingestValid(ops[3]!, { via: 'sync', from })).toMatchObject({ reason: 'gap-overflow' });
    expect(await d.ingestValid(ops[0]!, { via: 'sync', from })).toEqual({ status: 'accepted', applied: 3 });
    expect(await d.ingestValid(ops[3]!, { via: 'sync', from })).toEqual({ status: 'accepted', applied: 1 });
  });
});

describe('caps', () => {
  const from = { id: 'r', userId: 'x' };

  it('stops accepting a log over the op cap and says why; the writer gets an error instead', async () => {
    const a = await writer('tab00001', { maxOps: 3 });
    for (let i = 0; i < 3; i++) await a.log.append('meta', { name: `n${i}` });
    await expect(a.log.append('meta', { name: 'n3' })).rejects.toThrow(/more than 3 ops/);
    expect(a.store.isFrozen(a.log.id)).toBe(false);
    const big = await writer('tab00002');
    for (let i = 0; i < 4; i++) await big.log.append('meta', { name: `n${i}` });
    const b = new LogStore({ caps: { maxOps: 3 } });
    for (const op of big.store.ops(big.log.id)) await b.ingestValid(op, { via: 'sync', from });
    expect(b.head(big.log.id)?.seq).toBe(3);
    expect(b.flag(big.log.id)).toMatchObject({ reason: 'cap', detail: 'more than 3 ops', frozen: false });
    expect(b.isStalled(big.log.id)).toBe(true);
    expect(b.counters.of('r')).toEqual({ 'over-cap': 1 });
  });

  it('counts live objects: adds minus deletes', async () => {
    const a = await writer('tab00001', { maxLive: 2 });
    await a.log.append('point.add', point('p1'));
    await a.log.append('outline.add', outline('o1'));
    await expect(a.log.append('point.add', point('p2'))).rejects.toThrow(/live objects/);
    await a.log.append('point.add', point('p1')); // re-adding a live id adds nothing
    await a.log.append('obj.delete', { id: 'p1' });
    await a.log.append('point.add', point('p2'));
    expect([...a.store.live(a.log.id)].sort()).toEqual(['o1', 'p2']);
  });

  it('caps bytes per log, bytes per room, the number of logs and the size of one op', async () => {
    const w1 = await writer('tab00001');
    const w2 = await writer('tab00002');
    for (let i = 0; i < 3; i++) {
      await w1.log.append('meta', { notes: 'x'.repeat(500) });
      await w2.log.append('meta', { notes: 'y'.repeat(500) });
    }
    const sizes = (w: typeof w1) => w.store.ops(w.log.id).map((o) => JSON.stringify(o).length);
    const [s1 = 0, s2 = 0] = sizes(w1);
    const feed = async (s: LogStore) => {
      for (const w of [w1, w2]) for (const op of w.store.ops(w.log.id)) await s.ingestValid(op, { via: 'sync', from });
    };
    const perLog = new LogStore({ caps: { maxLogBytes: s1 + s2 + 10 } });
    await feed(perLog);
    expect(perLog.head(w1.log.id)?.seq).toBe(2);
    expect(perLog.flag(w1.log.id)).toMatchObject({ reason: 'cap', seq: 3, detail: expect.stringMatching(/in the log/) });
    const roomCap = sizes(w1).reduce((x, y) => x + y) + sizes(w2)[0]! + 10;
    const perRoom = new LogStore({ caps: { maxRoomBytes: roomCap } });
    await feed(perRoom);
    expect(perRoom.head(w1.log.id)?.seq).toBe(3);
    expect(perRoom.head(w2.log.id)?.seq).toBe(1);
    expect(perRoom.flag(w2.log.id)).toMatchObject({ reason: 'cap', seq: 2, detail: expect.stringMatching(/in the room/), frozen: false });
    expect(perRoom.bytes).toBeLessThanOrEqual(roomCap);
    const fewLogs = new LogStore({ caps: { maxLogs: 1 } });
    await feed(fewLogs);
    expect(fewLogs.logs()).toEqual([w1.log.id]);
    expect(fewLogs.counters.of('r')).toEqual({ 'over-cap': 3 });
    const smallOps = new LogStore({ caps: { maxOpBytes: 200 } });
    expect(await smallOps.ingestValid(w1.store.ops(w1.log.id)[0]!, { via: 'sync', from })).toMatchObject({ reason: 'too-large' });
  });

  it('budgets bytes and logs per author: one author cannot use up the room, and the others are not affected', async () => {
    const mallory = await createIdentity();
    const tabs = Array.from({ length: 5 }, (_, i) => new AuthorLog(mallory, new LogStore(), { tabId: `mtab000${i}` }));
    for (const t of tabs) for (let i = 0; i < 4; i++) await t.append('meta', { notes: 'm'.repeat(400) });
    const alice = await writer('alicetab');
    for (let i = 0; i < 4; i++) await alice.log.append('meta', { notes: 'a'.repeat(400) });
    const mOps = tabs.flatMap((t) => t.store.ops(t.id));
    const sizeOf = (ops: readonly Op[]) => ops.reduce((n, op) => n + JSON.stringify(op).length, 0);
    const caps = { maxUserLogs: 3, maxUserBytes: sizeOf(mOps.slice(0, 10)), maxRoomBytes: 4 * sizeOf(mOps) };
    const s = new LogStore({ caps });
    for (const t of tabs) for (const op of t.store.ops(t.id)) await s.ingestValid(op, { via: 'sync', from });
    // three logs (the author's log budget), and ten ops over them (the byte budget); the rest refused
    expect(s.logs().filter((l) => l.startsWith(mallory.userId))).toHaveLength(3);
    expect(tabs.map((t) => s.head(t.id)?.seq ?? 0)).toEqual([4, 4, 2, 0, 0]);
    expect(s.bytesOf(mallory.userId)).toBe(caps.maxUserBytes);
    expect(s.counters.of('r')).toEqual({ 'over-cap': 20 - 10 });
    expect(s.flag(tabs[2]!.id)).toMatchObject({ reason: 'cap', seq: 3, detail: expect.stringMatching(/of one author/) });
    expect(s.bytes).toBeLessThan(caps.maxRoomBytes / 2);
    // another author is not affected by the first one's budget
    for (const op of alice.store.ops(alice.log.id)) await s.ingestValid(op, { via: 'sync', from });
    expect(s.head(alice.log.id)?.seq).toBe(4);
    expect(s.flag(alice.log.id)).toBeUndefined();
    // the author's logs are stalled at their budget, none is frozen
    for (const l of s.logs()) expect(s.isFrozen(l)).toBe(false);
  });

  it('a log stalled at a cap is refused there, not frozen, and goes on once a dropped log frees the budget', async () => {
    const w1 = await writer('tab00001');
    const w2 = await writer('tab00002');
    for (let i = 0; i < 3; i++) {
      await w1.log.append('meta', { notes: 'x'.repeat(500) });
      await w2.log.append('meta', { notes: 'y'.repeat(500) });
    }
    const size = (ops: readonly Op[]) => ops.reduce((n, op) => n + JSON.stringify(op).length, 0);
    const ops2 = w2.store.ops(w2.log.id);
    const s = new LogStore({ caps: { maxRoomBytes: size(w1.store.ops(w1.log.id)) + size(ops2.slice(0, 1)) + 10 } });
    for (const op of w1.store.ops(w1.log.id)) await s.ingestValid(op, { via: 'sync', from });
    for (const op of ops2) await s.ingestValid(op, { via: 'sync', from });
    expect(s.head(w2.log.id)?.seq).toBe(1);
    expect(s.flag(w2.log.id)).toMatchObject({ reason: 'cap', seq: 2, frozen: false });
    expect(s.isStalled(w2.log.id) && !s.wants(w2.log.id)).toBe(true);
    // nothing waits behind the refused op
    expect(await s.ingestValid(ops2[2]!, { via: 'ops', from: w2.peer })).toMatchObject({ status: 'rejected', reason: 'over-cap' });
    // dropping the other log frees the room's bytes: the refused op fits now, and the log goes on
    s.drop(w1.log.id);
    expect(s.bytes).toBe(size(ops2.slice(0, 1)));
    expect(s.isStalled(w2.log.id) || !s.wants(w2.log.id)).toBe(false);
    for (const op of ops2.slice(1)) expect((await s.ingestValid(op, { via: 'sync', from })).status).toBe('accepted');
    expect(s.head(w2.log.id)?.seq).toBe(3);
    expect(s.flag(w2.log.id)).toBeUndefined();
    // a dropped log is refused from then on, and a log written here cannot be dropped
    expect(await s.ingestValid(w1.store.ops(w1.log.id)[0]!, { via: 'sync', from })).toMatchObject({ reason: 'dropped' });
    expect(s.has(w1.log.id) || s.wants(w1.log.id)).toBe(false);
    expect(() => w1.store.drop(w1.log.id)).toThrow(/written here/);
  });

  it('hands out ops in chunks that fit a byte budget, at least one op each', async () => {
    const a = await writer();
    for (let i = 0; i < 10; i++) await a.log.append('meta', { notes: 'z'.repeat(100) });
    const budget = JSON.stringify(a.store.ops(a.log.id).slice(0, 3)).length;
    const c1 = a.store.opsFrom(a.log.id, 1, budget);
    expect(c1.ops.map((o) => o.seq)).toEqual([1, 2, 3]);
    expect(c1.more).toBe(true);
    expect(a.store.opsFrom(a.log.id, 1, budget - 1).ops).toHaveLength(2);
    expect(a.store.opsFrom(a.log.id, 9, 1e6)).toMatchObject({ more: false, ops: [{ seq: 9 }, { seq: 10 }] });
    expect(a.store.opsFrom(a.log.id, 1, 10).ops).toHaveLength(1);
    expect(a.store.opsFrom(a.log.id, 11, 1e6)).toEqual({ ops: [], more: false });
    expect(a.store.opsFrom('nobody/aaaaaaaa', 1, 1e6)).toEqual({ ops: [], more: false });
  });
});

describe('hybrid logical clock', () => {
  it('is monotonic when the wall clock stalls or goes back', () => {
    let wall = 1000;
    const h = new Hlc(() => wall);
    expect(h.tick()).toEqual([1000, 0]);
    expect(h.tick()).toEqual([1000, 1]);
    wall = 900;
    expect(h.tick()).toEqual([1000, 2]);
    wall = 1001;
    expect(h.tick()).toEqual([1001, 0]);
  });
  it('moves past received timestamps, but not ones far in the future', () => {
    const h = new Hlc(() => 1000, 60_000);
    h.observe([5000, 7]);
    expect(h.tick()).toEqual([5000, 8]);
    h.observe([1_000_000, 0]);
    expect(h.tick()).toEqual([5000, 9]);
  });
  it('an author orders its next op after the ops it has received', async () => {
    const a = await writer('tab00001');
    const b = await writer('tab00002');
    const theirs = await forge(b.identity, {
      log: b.log.id,
      seq: 1,
      prev: '',
      kind: 'meta',
      body: { name: 'B' },
      hlc: [Date.now() + 30_000, 5],
    });
    await a.store.ingestValid(theirs, { via: 'sync' });
    const mine = await a.log.append('meta', { name: 'A' });
    expect(mine.hlc).toEqual([theirs.hlc[0], 6]);
  });
});

describe('validated ops keep their signed bytes', () => {
  it('validateOp output hashes like the original', async () => {
    const a = await writer();
    const op = await a.log.append('outline.add', { ...outline('o'), params: { tol: 0.5, snap: true } });
    const v = validateOp(JSON.parse(JSON.stringify(op)));
    expect(v.ok).toBe(true);
    if (v.ok) expect(await opHash(unsignedOf(v.value))).toBe(await opHash(unsignedOf(op)));
    expect(utf8(OP_DOMAIN).length).toBe(OP_DOMAIN.length);
  });
});
