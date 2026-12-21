// LogSync with handlers that really interleave: a hand-driven Transport and a clock without `track`, so a message can
// arrive while the previous one is still being verified (VirtualClock runs never interleave).
import { describe, expect, it } from 'vitest';
import {
  AuthorLog,
  Handlers,
  LogStore,
  LogSync,
  createIdentity,
  type Channel,
  type Clock,
  type Message,
  type PeerInfo,
  type Transport,
} from '../src/index.js';

class FakeTransport implements Transport {
  readonly sent: { channel: Channel; to: string; data: string }[] = [];
  private readonly messages = new Handlers<[Message]>();
  private readonly joins = new Handlers<[PeerInfo]>();
  constructor(
    readonly self: PeerInfo,
    private readonly others: PeerInfo[],
  ) {}
  peers = () => [...this.others];
  send = (channel: Channel, to: string, data: string) => void this.sent.push({ channel, to, data });
  broadcast = (channel: Channel, data: string) => this.others.forEach((p) => this.send(channel, p.id, data));
  setUserState = () => undefined;
  userState = () => undefined;
  onMessage = (h: (m: Message) => void) => this.messages.add(h);
  onPeerJoin = (h: (p: PeerInfo) => void) => this.joins.add(h);
  onPeerLeave = () => () => undefined;
  onUserState = () => () => undefined;
  leave = () => undefined;
  deliver = (m: Message) => this.messages.emit(m);
}

const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  return ok();
};

describe('log sync with interleaved handlers', () => {
  it('keeps a request open while its answer is verified: no second pull of the range, a duplicate answer is refused', async () => {
    const author = await createIdentity();
    const astore = new LogStore();
    const alog = new AuthorLog(author, astore, { tabId: 'author00' });
    for (let i = 0; i < 50; i++) await alog.append('meta', { notes: `n${i}` });
    const a: PeerInfo = { id: 'a', userId: author.userId };

    const t = new FakeTransport({ id: 'c', userId: 'c'.repeat(22) }, [a]);
    const store = new LogStore();
    const clock: Clock = { now: () => Date.now(), schedule: () => () => undefined }; // no timeouts fire, no tracking
    const sync = new LogSync({ transport: t, store, clock });
    sync.start();
    const reqs = () => t.sent.filter((s) => s.data.startsWith('{"t":"req"'));
    const heads = JSON.stringify({ t: 'heads', heads: astore.heads() });

    t.deliver({ channel: 'sync', from: a, data: heads });
    await until(() => reqs().length === 1);
    const { id } = JSON.parse(reqs()[0]!.data) as { id: number };
    const chunk = JSON.stringify({ t: 'chunk', id, log: alog.id, ops: astore.ops(alog.id), more: false });
    t.deliver({ channel: 'sync', from: a, data: chunk });
    t.deliver({ channel: 'sync', from: a, data: chunk }); // a duplicate, while the first is being verified
    t.deliver({ channel: 'sync', from: a, data: heads }); // heads again, while the first is being verified
    expect(await until(() => store.head(alog.id)?.seq === 50)).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(reqs()).toHaveLength(1);
    expect(store.counters.of('a')).toEqual({ unsolicited: 1 });
    expect(sync.pulling()).toEqual([]);
    sync.stop();
  });
});
