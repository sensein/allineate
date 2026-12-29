// A read of image data that gets nothing from the archive is given up and tried once more; a slow one goes on (packages/app/site/zarr.js READS, issue #442).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freeChunks, LINE, READS, Zarr } from '@legacy/zarr.js';
import { ANSWER_MS, LINGER_MS, VolumeHost } from '../src/host.js';
import { slabInfo } from '../src/volumes.js';

/** a memcpy-coded blosc chunk of 1 x 4 x 4 uint16 voxels, all `v` */
function blosc(v: number): Uint8Array {
  const out = new Uint8Array(48);
  const dv = new DataView(out.buffer);
  out.set([2, 1, 2, 2]);
  [32, 32, 48].forEach((n, i) => dv.setUint32(4 + 4 * i, n, true));
  new Uint16Array(out.buffer, 16).fill(v);
  return out;
}
/** one request of the page: `answer` begins it, `send` gives bytes from .. to of the chunk, `end` ends it, `fail` breaks it */
interface Asked {
  x: number;
  priority?: string;
  stopped: boolean;
  answer(): void;
  send(from: number, to: number): void;
  end(): void;
  fail(e: Error): void;
}
let asked: Asked[] = [];
const min = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);
const sec = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
/** as long as the archive takes at least: an answer that comes sooner can be the browser's own copy */
const trip = () => sec(0.3);
const last = (x: number) => asked.filter((a) => a.x === x).at(-1)!;
const strip = (keep = true) => {
  const z = new Zarr('00000000-0000-0000-0000-00000000000a', keep);
  z.levels = [{ path: '0', shape: [1, 4, 256], chunks: [1, 4, 4], sp: [1, 1, 1], tr: [0, 0, 0] }];
  z.top = 0;
  return z;
};

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  READS.all = true;
  Object.assign(READS, { n: 0, answered: 0, heard: -Infinity, outside: 0, seen: 0, looked: 0, awake: 0 }); // the clock starts anew in each test
  vi.stubGlobal('fetch', (url: string, o: { signal: AbortSignal; priority?: string }) =>
    new Promise<Response>((ok, no) => {
      let body!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({ start: (c) => void (body = c) });
      const a: Asked = {
        x: +url.split('/').at(-1)!,
        priority: o.priority,
        stopped: false,
        answer: () => ok(new Response(stream as unknown as BodyInit)),
        send: (from, to) => body.enqueue(blosc(7).slice(from, to)),
        end: () => body.close(),
        fail: (e) => body.error(e),
      };
      asked.push(a);
      o.signal.addEventListener('abort', () => {
        a.stopped = true;
        const e = new DOMException('The operation was aborted', 'AbortError');
        no(e);
        try {
          body.error(e);
        } catch {
          /* it has ended */
        }
      });
    }),
  ); // prettier-ignore
});
afterEach(() => {
  expect([READS.on.size, LINE.run, vi.getTimerCount()]).toEqual([0, 0, 0]);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  freeChunks(false);
});

describe('a read of image data', () => {
  it('without an answer is given up after a minute, and tried once more', async () => {
    const got = strip().chunk(0, 0, 0, 1);
    await min(1.3);
    expect(asked.map((a) => a.stopped)).toEqual([true, false]);
    last(1).answer();
    last(1).send(0, 48);
    last(1).end();
    expect((await got)[0]).toBe(7);
  });
  it('fails when the second try gets nothing either, and is asked for again later', async () => {
    const z = strip();
    const got = expect(z.chunk(0, 0, 0, 1)).rejects.toMatchObject({
      transient: true,
      message: expect.stringContaining('nothing came from the archive for 60 s'),
    });
    await min(3);
    await got;
    expect(asked.map((a) => a.stopped)).toEqual([true, true]);
    expect([z.cache.size, z.inflight.size]).toEqual([0, 0]); // never kept as "no data"
  });
  it('that stalls in the middle is given up too', async () => {
    const got = strip().chunk(0, 0, 0, 1);
    await min(0);
    last(1).answer();
    last(1).send(0, 20);
    await min(1.3);
    expect(asked.map((a) => a.stopped)).toEqual([true, false]);
    last(1).answer();
    last(1).send(0, 48);
    last(1).end();
    expect((await got)[0]).toBe(7);
  });
  it('that is slow goes on for as long as something comes', async () => {
    const got = strip().chunk(0, 0, 0, 1);
    await min(0.8);
    last(1).answer();
    for (let i = 0; i < 48; i += 8) {
      await min(0.8);
      last(1).send(i, i + 8);
    }
    last(1).end();
    expect((await got)[0]).toBe(7);
    expect(asked).toHaveLength(1);
  });
  it('that waits for a connection behind others goes on while something comes for them', async () => {
    const z = strip();
    const [first, second] = [z.chunk(0, 0, 0, 1), z.chunk(0, 0, 0, 2)];
    await min(0);
    last(1).answer();
    for (let i = 0; i < 48; i += 8) {
      await min(0.8);
      last(1).send(i, i + 8);
    }
    last(1).end();
    await first;
    await min(0.8);
    last(2).answer();
    last(2).send(0, 48);
    last(2).end();
    expect((await second)[0]).toBe(7);
    expect(asked).toHaveLength(2);
  });
  it('that waits behind what the page does not see, such as the MRI, goes on while that comes', async () => {
    const got = strip().chunk(0, 0, 0, 1);
    for (let i = 0; i < 5; i++) {
      await min(0.8);
      READS.hear();
    }
    last(1).answer();
    last(1).send(0, 20);
    for (let i = 0; i < 3; i++) {
      await min(0.4);
      READS.hear(); // it has a connection now: what comes for others does not count any more
    }
    await min(0.2);
    expect(asked.map((a) => a.stopped)).toEqual([true, false]);
    last(1).answer();
    last(1).send(0, 48);
    last(1).end();
    expect((await got)[0]).toBe(7);
  });
  it('that alone gets nothing is given up, although others get theirs: one asked for later was answered', async () => {
    const z = strip();
    const stalled = z.chunk(0, 0, 0, 1);
    const long = z.chunk(0, 0, 0, 2);
    await trip();
    last(2).answer();
    for (let i = 0; i < 40; i += 8) {
      await min(0.4);
      last(2).send(i, i + 8);
    }
    expect(asked.map((a) => [a.x, a.stopped])).toEqual([[1, true], [2, false], [1, false]]); // prettier-ignore
    last(1).answer();
    last(1).send(0, 48);
    last(1).end();
    last(2).send(40, 48);
    last(2).end();
    expect([(await stalled)[0], (await long)[0]]).toEqual([7, 7]);
  });
  it('of a small picture waits behind all others, without a limit until it is answered', async () => {
    const got = strip(false).chunk(0, 0, 0, 1);
    await min(10);
    expect(asked.map((a) => [a.priority, a.stopped])).toEqual([['low', false]]);
    last(1).answer();
    await min(1.3);
    expect(asked.map((a) => a.stopped)).toEqual([true, false]);
    last(1).answer();
    last(1).send(0, 48);
    last(1).end();
    expect((await got)[0]).toBe(7);
  });
  it('that finds no more memory in the middle is read again', async () => {
    const got = strip().chunk(0, 0, 0, 1);
    await min(0);
    last(1).answer();
    last(1).send(0, 20);
    await min(0);
    last(1).fail(new RangeError('Out of memory'));
    await min(0.1);
    expect(asked).toHaveLength(2);
    last(1).answer();
    last(1).send(0, 48);
    last(1).end();
    expect((await got)[0]).toBe(7);
  });
  it('where the page does not hear what comes for others has no limit until it is answered', async () => {
    READS.all = false;
    const got = strip().chunk(0, 0, 0, 1);
    await min(10);
    expect(asked.map((a) => a.stopped)).toEqual([false]);
    last(1).answer();
    await min(1.3);
    expect(asked.map((a) => a.stopped)).toEqual([true, false]);
    last(1).answer();
    last(1).send(0, 48);
    last(1).end();
    expect((await got)[0]).toBe(7);
  });
  it('that nobody wants any more ends at once, and is not tried again', async () => {
    const ctl = new AbortController();
    const got = expect(strip().chunk(0, 0, 0, 1, ctl.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await min(0.5);
    ctl.abort();
    await got;
    await min(3);
    expect(asked.map((a) => a.stopped)).toEqual([true]);
  });
});

describe('a part that takes longer than one request', () => {
  /** the page's answers; part `x` is one voxel, made from chunk `x` of the archive */
  function page() {
    const z = strip();
    const provider = {
      info: async () => slabInfo([{ shape: [1, 1, 64], sp: [1, 1, 1] }]),
      chunk: async (_s: unknown, box: number[], _i: unknown, signal?: AbortSignal) =>
        (await z.chunk(0, 0, 0, box[0]!, signal)).slice(0, 1) as Uint16Array,
    };
    const host = new VolumeHost({ provider: () => provider, claim: () => 3 }, { onError: (m) => expect.unreachable(m) });
    return (x: number, gone?: AbortSignal) =>
      host.serve({ which: 'slab', id: 'x', path: `0/${x}-${x + 1}_0-1_0-1` }, undefined, gone).then((r) => r.status);
  }
  it('keeps its read when it is asked for again, for as long as something comes', async () => {
    const ask = page();
    const statuses: number[] = [];
    void (async () => {
      do {
        if (statuses.length) await new Promise((r) => setTimeout(r, 10_000)); // Neuroglancer's longest wait
        statuses.push(await ask(1));
      } while (statuses.at(-1) === 503);
    })();
    await sec(0);
    last(1).answer();
    for (let i = 0; i < 48; i++) {
      await sec(20); // 16 minutes in all
      last(1).send(i, i + 1);
    }
    last(1).end();
    await sec(0);
    expect(statuses).toEqual([503, 503, 503, 200]);
    expect(asked.map((a) => a.stopped)).toEqual([false]);
  });
  it('ends when nobody asks for it again, or the viewer gives up the next request, and the next in the line is read', async () => {
    const ask = page();
    const first = Array.from({ length: 9 }, (_, x) => ask(x)); // eight are read at once
    const comes = async (n: number) => {
      for (const t = Date.now(); Date.now() - t < n * 1000; await sec(1)) for (const a of asked) if (!a.stopped) READS.hear();
    };
    await comes(ANSWER_MS / 1000);
    expect(await Promise.all(first)).toEqual(Array(9).fill(503));
    const gone = new AbortController();
    const [moved, ninth] = [ask(0, gone.signal), ask(8)];
    await comes(5);
    gone.abort();
    expect(await moved).toBe(499);
    await comes(LINGER_MS / 1000 - 6);
    expect(asked.map((a) => a.stopped)).toEqual(Array(8).fill(false));
    await sec(1);
    expect(asked.map((a) => [a.x, a.stopped])).toEqual([...Array.from({ length: 8 }, (_, x) => [x, true]), [8, false]]);
    last(8).answer();
    last(8).send(0, 48);
    last(8).end();
    expect(await ninth).toBe(200);
  });
});

describe('a small file or a list of files (#438)', () => {
  const list = () => {
    let came!: () => void;
    let end!: (v: string) => void;
    const read = (signal: AbortSignal, c: () => void) =>
      new Promise<string>((ok, no) => {
        [came, end] = [c, ok];
        signal.addEventListener('abort', () => no(new Error('aborted')));
      });
    const got = READS.go(new AbortController().signal, read, { small: true });
    return { got, came: () => came(), end: (v: string) => end(v), me: [...READS.on].at(-1)! };
  };
  it('has the limit in every page, also where nobody says what comes for others', async () => {
    READS.all = false;
    const { got } = list();
    const no = expect(got).rejects.toMatchObject({ silent: true });
    await min(1.3);
    await no;
  });
  it('waits for a connection while the viewer reads images, and is on its own once the viewer got what it asked for later', async () => {
    const a = list();
    const start = Date.now();
    const no = expect(a.got).rejects.toMatchObject({ silent: true });
    for (let i = 0; i < 5; i++) {
      await min(0.8);
      READS.hear(start - 1000); // the viewer still gets what it asked for before
      expect(a.me.last).toBe(Date.now());
    }
    const quiet = Date.now();
    await min(0.4);
    READS.hear(start + 1000); // an answer to a read that came later: this one has a connection too
    expect(a.me.last).toBe(quiet);
    await min(0.9);
    await no;
  });
  it('is not silent while its own data come', async () => {
    const a = list();
    READS.hear(Date.now() + 1);
    for (let i = 0; i < 5; i++) {
      await min(0.8);
      a.came();
      expect(a.me.last).toBe(Date.now());
    }
    a.end('all');
    expect(await a.got).toBe('all');
  });
  it('is given up when it is not complete after five minutes, but not while it waits for a connection', async () => {
    const a = list();
    const no = expect(a.got).rejects.toMatchObject({ silent: true, message: 'not complete after 5 minutes' });
    for (let i = 0; i < 20; i++) {
      await min(0.5);
      READS.hear();
    }
    for (let i = 0; i < 28; i++) {
      a.came(); // a byte
      await sec(10);
    }
    expect(READS.on.size).toBe(1);
    for (let i = 0; i < 4; i++) {
      if (READS.on.size) a.came();
      await sec(10);
    }
    await no;
  });
  it("still waits for a connection when the browser's own copy of a part comes at once, as on a second visit", async () => {
    const a = list();
    const z = strip();
    for (let x = 1; x < 6; x++) {
      await sec(18);
      const part = z.chunk(0, 0, 0, x);
      await sec(0.04);
      last(x).answer();
      last(x).send(0, 48);
      last(x).end();
      await part;
      expect(a.me.last).toBe(Date.now());
      await sec(4);
      expect(READS.late(0)).toBe(false);
    }
    a.end('');
    await a.got;
  });

  describe('that shell.js asks for, while the viewer reads in its own frame', () => {
    /** what shell.js does in `n` seconds; whether the page would say in one of them that the archive has not answered */
    const said = async (frame: Partial<typeof READS>, n: number, since = 0) => {
      let late = false;
      for (let i = 0; i < n; i++) {
        await sec(1);
        READS.follow(frame as typeof READS);
        late ||= READS.late(since);
      }
      return late;
    };
    it('waits longer while parts of the MRI are on their way, since they are heard only when they are whole', async () => {
      const a = list();
      const frame = { heard: Date.now(), answered: 0, outside: 6 };
      for (let i = 0; i < 4; i++) {
        expect(await said(frame, 30)).toBe(false);
        frame.heard = Date.now();
      }
      frame.outside = 0; // the MRI is complete
      expect(await said(frame, 20)).toBe(false);
      expect(await said(frame, 2)).toBe(true);
      a.end('');
      await a.got;
    });
    it('names a silent archive after a minute while the MRI is on its way, at whatever moment the silence begins', async () => {
      const named: number[] = [];
      for (let k = 0; k < 60; k++) {
        const begun = Date.now();
        const gone = new AbortController();
        // two at once; when one is given up, the next in the line is asked for at once (shell.js)
        const ask = () => {
          const read = (s: AbortSignal) => new Promise<never>((_, no) => s.addEventListener('abort', () => no(new Error('aborted'))));
          READS.go(gone.signal, read, { small: true }).catch(() => gone.signal.aborted || ask());
        };
        ask();
        ask();
        await sec(k / 4); // the reads are counted every 15 s, and the page looks once a second
        const frame = { heard: Date.now(), answered: 0, outside: 6 };
        let n = 0;
        do {
          await sec(1.01);
          n++;
          READS.follow(frame as typeof READS);
        } while (!READS.late(begun) && n < 200);
        named.push(n);
        gone.abort();
        await sec(0);
        Object.assign(READS, { looked: 0 });
      }
      expect(named.filter((n) => n < 60 || n > 62)).toEqual([]);
    });
    it('is on its own once the viewer got what it asked for later, although more comes there', async () => {
      const a = list();
      const begun = Date.now();
      const frame = { heard: 0, answered: Date.now() + 5000, outside: 0 };
      const more = async (n: number) => {
        frame.heard = Date.now();
        return said(frame, n, begun);
      };
      expect(await more(15)).toBe(false);
      expect(await more(8)).toBe(true);
      a.end('');
      await a.got;
    });
    it('gets its time anew after the computer slept', async () => {
      const a = list();
      const frame = { heard: Date.now(), answered: 0, outside: 0 };
      expect(await said(frame, 5)).toBe(false);
      vi.setSystemTime(Date.now() + 3_600_000);
      expect(await said(frame, 19)).toBe(false);
      expect(await said(frame, 3)).toBe(true);
      a.end('');
      await a.got;
    });
  });
});
