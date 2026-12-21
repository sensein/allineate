import { describe, expect, it } from 'vitest';
import {
  CHANNELS,
  LIMITS,
  canonicalJson,
  parseMessage,
  utf8Length,
  validate,
  validateOp,
  type Channel,
  type OpKind,
  type SchemaReason,
} from '../src/index.js';

// Syntactically valid stand-ins: the schema checks forms; keys and signatures are checked by the log store.
const PUB = 'A'.repeat(43) + '.' + 'B'.repeat(43);
const SIG = 'C'.repeat(86);
const LOG = '0'.repeat(22) + '/tab_id-1';
const HASH = 'H'.repeat(43);
const USER = 'u'.repeat(22);

const BODIES: Record<OpKind, Record<string, unknown>> = {
  'grid.set': { asset: 'a1b2+c3d4', level: 2, off: [0, 10.5, -3], shape: [64, 128, 128], voxel_size_um: [2, 0.65, 0.65] },
  'outline.add': {
    id: 'o1',
    task: 'cells',
    cls: 2,
    mode: 'add',
    axis: 'z',
    index: 12,
    vertices: [
      [0, 0],
      [0, 5.5],
      [4.1, 2],
    ],
    params: { snap: true, tol: 0.5, note: 'ok' },
  },
  'point.add': { id: 'p1', class: 'soma', geometry: { position_um: [1, 2, 3] } },
  'box.add': { id: 'b1', class: 'vessel_segment', geometry: { min_um: [0, 0, 0], max_um: [1, 2, 3] } },
  'polyline.add': {
    id: 'l1',
    class: 'vessel_segment',
    geometry: {
      points_um: [
        [0, 0, 0],
        [1, 1, 1],
      ],
      radius_um: 1.5,
    },
  },
  'obj.delete': { id: 'o1' },
  'obj.update': { id: 'o1', cls: 3 },
  meta: { name: 'Ada', notes: 'line one\nline two' },
};

const op = (kind: OpKind = 'outline.add', extra: Record<string, unknown> = {}) => ({
  v: 1,
  log: LOG,
  seq: 2,
  prev: HASH,
  hlc: [1_700_000_000_000, 3],
  kind,
  body: structuredClone(BODIES[kind]),
  pub: PUB,
  sig: SIG,
  ...extra,
});

const GOOD: Record<Channel, Record<string, unknown>[]> = {
  presence: [
    { v: 1, name: 'Ada Lovelace', color: '#a0b1c2', pub: PUB, role: 'member', shares: ['view', 'cursor'], blind: false },
    { v: 1, name: 'Zoë 李', color: '#000000', pub: PUB, role: 'host', shares: [], blind: true, follows: USER },
  ],
  view: [
    { seq: 0, image: 'asset-1', dims: 'abcdefgh' },
    {
      seq: 9,
      image: 'asset-1+asset-2',
      dims: 'abcdefgh_-12',
      position: [1.5, 2, 3, 0],
      crossSectionScale: 0.5,
      crossSectionOrientation: [0, 0, 0, 1],
      projectionScale: 1024,
      projectionOrientation: [0.5, 0.5, 0.5, 0.5],
      layout: '4panel',
      displayDimensions: ['x', 'y', 'z'],
      layers: ['image', 'trace: cells (Ada)'],
      shader: { preset: 'ng-gray', controls: { contrast: 1.2 } },
      settled: true,
    },
  ],
  cur: [{ seq: 4, pos: [10, 20, 30], panel: 'xy', t: 1_700_000_000_000 }],
  ops: (Object.keys(BODIES) as OpKind[]).map((k) => op(k)).concat([op('meta', { seq: 1, prev: '' })]),
  sync: [
    { t: 'heads', heads: { [LOG]: [3, HASH] } },
    { t: 'heads', heads: {} },
    { t: 'req', id: 1, log: LOG, from: 1 },
    { t: 'chunk', id: 1, log: LOG, ops: [op('meta', { seq: 1, prev: '' }), op()], more: true },
    { t: 'viewreq', id: 7 },
  ],
  ctl: [
    { t: 'room', locked: true, admitted: [USER], ended: false },
    { t: 'rotate', secret: 'S'.repeat(22) },
  ],
};

type Case = [name: string, message: unknown, reason: SchemaReason];

/** Malformed variants of one good message per channel; `raw` strings are sent as they are. */
function malformed(channel: Channel): Case[] {
  const good = GOOD[channel][GOOD[channel].length > 1 && channel !== 'sync' ? 1 : 0]!;
  const without = (k: string) => {
    const m = structuredClone(good);
    delete m[k];
    return m;
  };
  const common: Case[] = [
    ['unknown top-level field', { ...good, extra: 1 }, 'unknown-field'],
    ['an array', [good], 'not-object'],
    ['null', null, 'not-object'],
    ['a string', 'hello', 'not-object'],
  ];
  const specific: Record<Channel, Case[]> = {
    presence: [
      ['missing name', without('name'), 'missing-field'],
      ['name as a number', { ...good, name: 42 }, 'bad-type'],
      ['empty name', { ...good, name: '' }, 'bad-value'],
      ['name over 40 characters', { ...good, name: 'x'.repeat(41) }, 'bad-value'],
      ['bidi override in name', { ...good, name: 'evil\u202Egnp.exe' }, 'bad-value'],
      ['newline in name', { ...good, name: 'a\nb' }, 'bad-value'],
      ['NUL in name', { ...good, name: 'a\u0000b' }, 'bad-value'],
      ['lone surrogate in name', { ...good, name: 'a\uD800' }, 'bad-value'],
      ['bad color', { ...good, color: 'red' }, 'bad-value'],
      ['bad pub', { ...good, pub: 'abc' }, 'bad-value'],
      ['unknown role', { ...good, role: 'admin' }, 'bad-value'],
      ['duplicate shares', { ...good, shares: ['view', 'view'] }, 'bad-value'],
      ['unknown share', { ...good, shares: ['screen'] }, 'bad-value'],
      ['blind as a string', { ...good, blind: 'no' }, 'bad-type'],
      ['follows not a userId', { ...good, follows: 'bob' }, 'bad-value'],
      ['version 0', { ...good, v: 0 }, 'bad-value'],
      ['fractional version', { ...good, v: 1.5 }, 'bad-value'],
    ],
    view: [
      ['missing seq', without('seq'), 'missing-field'],
      ['negative seq', { ...good, seq: -1 }, 'bad-value'],
      ['position with a string', { ...good, position: [1, '2', 3] }, 'bad-type'],
      ['position too long', { ...good, position: new Array(17).fill(0) }, 'bad-value'],
      ['zero scale', { ...good, crossSectionScale: 0 }, 'bad-value'],
      ['orientation of 3 numbers', { ...good, crossSectionOrientation: [0, 0, 1] }, 'bad-value'],
      ['unknown layout', { ...good, layout: 'grid' }, 'bad-value'],
      ['image with a space', { ...good, image: 'a b' }, 'bad-value'],
      ['unknown field in shader', { ...good, shader: { preset: 'x', code: 'void main(){}' } }, 'unknown-field'],
      ['shader control as a string', { ...good, shader: { preset: 'x', controls: { a: '1' } } }, 'bad-type'],
      ['shader control with a bad key', { ...good, shader: { preset: 'x', controls: { 'a-b': 1 } } }, 'bad-value'],
      ['shader control keyed by __proto__', { ...good, shader: { preset: 'x', controls: JSON.parse('{"__proto__":1}') } }, 'bad-value'],
      ['too many layers', { ...good, layers: Array.from({ length: 33 }, (_, i) => `l${i}`) }, 'bad-value'],
      ['bidi control in a layer name', { ...good, layers: ['a\u2066b'] }, 'bad-value'],
    ],
    cur: [
      ['missing pos', without('pos'), 'missing-field'],
      ['unknown panel', { ...good, panel: 'zz' }, 'bad-value'],
      ['position as null (JSON.stringify writes Infinity so)', { ...good, pos: [Infinity] }, 'bad-type'],
      ['fractional time', { ...good, t: 1.5 }, 'bad-value'],
    ],
    ops: [
      ['missing sig', without('sig'), 'missing-field'],
      ['version 2', { ...good, v: 2 }, 'bad-version'],
      ['unknown kind', { ...good, kind: 'review.decide' }, 'unknown-kind'],
      ['kind as a number', { ...good, kind: 3 }, 'bad-type'],
      ['seq 0', { ...good, seq: 0 }, 'bad-value'],
      ['seq 1 with a prev', { ...good, seq: 1 }, 'bad-value'],
      ['seq 2 without a prev', { ...good, prev: '' }, 'bad-value'],
      ['malformed prev', { ...good, prev: 'abc' }, 'bad-value'],
      ['malformed log id', { ...good, log: 'alice/1' }, 'bad-value'],
      ['malformed pub', { ...good, pub: PUB.replace('.', '') }, 'bad-value'],
      ['short sig', { ...good, sig: 'C'.repeat(85) }, 'bad-value'],
      ['hlc of one number', { ...good, hlc: [1] }, 'bad-value'],
      ['unknown body field', op('outline.add', { body: { ...BODIES['outline.add'], color: 'red' } }), 'unknown-field'],
      ['missing body field', op('point.add', { body: { id: 'p', class: 'soma' } }), 'missing-field'],
      ['class id out of range', op('outline.add', { body: { ...BODIES['outline.add'], cls: 256 } }), 'bad-value'],
      ['unknown stroke mode', op('outline.add', { body: { ...BODIES['outline.add'], mode: 'xor' } }), 'bad-value'],
      [
        'two vertices',
        op('outline.add', {
          body: {
            ...BODIES['outline.add'],
            vertices: [
              [0, 0],
              [1, 1],
            ],
          },
        }),
        'bad-value',
      ],
      [
        'vertex with 3 numbers',
        op('outline.add', {
          body: {
            ...BODIES['outline.add'],
            vertices: [
              [0, 0, 0],
              [1, 1],
              [2, 0],
            ],
          },
        }),
        'bad-value',
      ],
      ['custom fill', op('outline.add', { body: { ...BODIES['outline.add'], params: { custom_fill: 1 } } }), 'bad-value'],
      ['param object value', op('outline.add', { body: { ...BODIES['outline.add'], params: { a: {} } } }), 'bad-type'],
      // JSON.parse makes "__proto__" an own key; copying it into a fresh object would drop it (or set a prototype)
      [
        'param keyed by __proto__',
        op('outline.add', { body: { ...BODIES['outline.add'], params: JSON.parse('{"__proto__":1}') } }),
        'bad-value',
      ],
      [
        'box with min above max',
        op('box.add', { body: { id: 'b', class: 'soma', geometry: { min_um: [0, 5, 0], max_um: [1, 2, 3] } } }),
        'bad-value',
      ],
      ['class name with capitals', op('point.add', { body: { ...BODIES['point.add'], class: 'Soma' } }), 'bad-value'],
      [
        'polyline of one point',
        op('polyline.add', { body: { id: 'l', class: 'soma', geometry: { points_um: [[0, 0, 0]] } } }),
        'bad-value',
      ],
      ['empty update', op('obj.update', { body: { id: 'o1' } }), 'bad-value'],
      ['empty meta', op('meta', { body: {} }), 'bad-value'],
      ['bidi control in meta notes', op('meta', { body: { notes: 'x\u202Ay' } }), 'bad-value'],
      ['grid level out of range', op('grid.set', { body: { ...BODIES['grid.set'], level: 40 } }), 'bad-value'],
      ['grid with zero extent', op('grid.set', { body: { ...BODIES['grid.set'], shape: [0, 1, 1] } }), 'bad-value'],
      ['body as an array', op('meta', { body: [] }), 'not-object'],
    ],
    sync: [
      ['missing t', without('t'), 'missing-field'],
      ['t as a number', { ...good, t: 1 }, 'bad-type'],
      ['unknown message type', { ...good, t: 'gossip' }, 'bad-value'],
      ['heads keyed by a non-log id', { t: 'heads', heads: { alice: [1, HASH] } }, 'bad-value'],
      ['heads keyed by __proto__', JSON.parse(`{"t":"heads","heads":{"__proto__":[1,"${HASH}"]}}`), 'bad-value'],
      ['head of three items', { t: 'heads', heads: { [LOG]: [1, HASH, 0] } }, 'bad-value'],
      ['head with seq 0', { t: 'heads', heads: { [LOG]: [0, HASH] } }, 'bad-value'],
      ['head as an object', { t: 'heads', heads: { [LOG]: { seq: 1 } } }, 'bad-type'],
      ['request from seq 0', { t: 'req', id: 1, log: LOG, from: 0 }, 'bad-value'],
      ['unknown field in a request', { t: 'req', id: 1, log: LOG, from: 1, all: true }, 'unknown-field'],
      [
        'chunk op of another log',
        { t: 'chunk', id: 1, log: LOG, ops: [op('meta', { log: '1'.repeat(22) + '/tab_id-1' })], more: false },
        'bad-value',
      ],
      ['chunk with a malformed op', { t: 'chunk', id: 1, log: LOG, ops: [op('meta', { sig: 'x' })], more: false }, 'bad-value'],
      ['chunk without more', { t: 'chunk', id: 1, log: LOG, ops: [] }, 'missing-field'],
    ],
    ctl: [
      ['missing t', without('t'), 'missing-field'],
      ['short secret', { t: 'rotate', secret: 'abc' }, 'bad-value'],
      ['admitted not userIds', { t: 'room', locked: true, admitted: ['bob'], ended: false }, 'bad-value'],
      ['locked as a number', { t: 'room', locked: 1, admitted: [], ended: false }, 'bad-type'],
    ],
  };
  return [...common, ...specific[channel]];
}

describe('channel validators accept good messages', () => {
  for (const channel of CHANNELS) {
    it.each(GOOD[channel].map((m, i) => [i, m] as const))(`${channel} #%i`, (_, m) => {
      const r = parseMessage(channel, JSON.stringify(m));
      expect(r.ok ? 'ok' : `${r.reason} at ${r.path}: ${r.message}`).toBe('ok');
      if (!r.ok) return;
      expect(r.value).toEqual(m);
      expect(r.value).not.toBe(m);
      expect(canonicalJson(r.value)).toBe(canonicalJson(m)); // same values: the signed bytes of an op survive validation
    });
  }
});

describe('channel validators refuse each malformed kind', () => {
  for (const channel of CHANNELS) {
    it.each(malformed(channel))(`${channel}: %s`, (_, message, reason) => {
      const r = parseMessage(channel, JSON.stringify(message));
      expect(r.ok ? 'accepted' : r.reason).toBe(reason);
    });
    it(`${channel}: over the size cap, before parsing`, () => {
      const text = JSON.stringify(GOOD[channel][0]) + ' '.repeat(LIMITS.bytes[channel]);
      expect(parseMessage(channel, text)).toMatchObject({ ok: false, reason: 'too-large' });
    });
    it(`${channel}: not JSON, or not text`, () => {
      expect(parseMessage(channel, '{"t":')).toMatchObject({ ok: false, reason: 'bad-json' });
      expect(parseMessage(channel, 42)).toMatchObject({ ok: false, reason: 'bad-type' });
      expect(parseMessage(channel, new Uint8Array(4))).toMatchObject({ ok: false, reason: 'bad-type' });
    });
  }
});

describe('caps on ops', () => {
  const outline = (n: number, c = 99_999.9) =>
    op('outline.add', { body: { ...BODIES['outline.add'], vertices: Array.from({ length: n }, (_, i) => [c - (i % 7), c - (i % 5)]) } });

  it('an outline of 5,000 vertices at 0.1-voxel precision with five-digit coordinates fits the 128 KiB op cap', () => {
    const text = JSON.stringify(outline(5000));
    expect(utf8Length(text)).toBeGreaterThan(64 * 1024); // the reason the op cap is 128 KiB, not 64 KiB
    expect(utf8Length(text)).toBeLessThan(LIMITS.bytes.ops);
    expect(parseMessage('ops', text).ok).toBe(true);
  });
  it('refuses an outline of 5,001 vertices', () => {
    expect(parseMessage('ops', JSON.stringify(outline(5001)))).toMatchObject({ ok: false, reason: 'bad-value' });
  });
  it('refuses coordinates beyond 1e9 and non-finite ones', () => {
    expect(validateOp(outline(3, 2e9))).toMatchObject({ ok: false, reason: 'bad-value' });
    expect(validateOp(op('point.add', { body: { id: 'p', class: 'soma', geometry: { position_um: [0, Infinity, 0] } } }))).toMatchObject({
      ok: false,
      reason: 'bad-value',
    });
  });
  it('refuses numbers that parse to Infinity', () => {
    expect(parseMessage('cur', '{"seq":1,"pos":[1e400],"panel":"xy","t":1}')).toMatchObject({ ok: false, reason: 'bad-value' });
  });
  it('reports the path of the offending field', () => {
    const r = validate(
      'ops',
      op('outline.add', {
        body: {
          ...BODIES['outline.add'],
          vertices: [
            [0, 0],
            [1, 'x'],
            [2, 2],
          ],
        },
      }),
    );
    expect(r).toMatchObject({ ok: false, reason: 'bad-type', path: 'ops.body.vertices[1][1]' });
  });
});
