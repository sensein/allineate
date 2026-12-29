import { createHash, webcrypto } from 'node:crypto';
import { shownText } from '../../annotate/src/project.js';
import { describe, expect, it } from 'vitest';
import {
  ApprovalRecord,
  arrivedSince,
  GAP,
  LONG_LINE,
  NOT_APPROVED,
  classifyChar,
  displayName,
  foreignAncestors,
  linePieces,
  MARK_STAND_IN,
  withoutUnapproved,
  markNotApproved,
  pythonCodeOf,
  scanCode,
  scopeCovers,
  scopeOf,
  describeScope,
  scanWarnings,
  sha256Hex,
  splitPythonLines,
  type DataScope,
  type FrameLike,
} from '../src/review-panel.js';

const nodeSha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');

describe('sha256Hex', () => {
  it('matches the published test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });
  it('agrees with node crypto and WebCrypto on every padding boundary and on UTF-8 text', async () => {
    for (let n = 0; n < 200; n++) {
      const s = 'x'.repeat(n);
      expect(sha256Hex(s)).toBe(nodeSha(s));
    }
    const text = 'print("h\u00e9llo \u202e \u200b \ud83e\udde0")\n'.repeat(97);
    expect(sha256Hex(text)).toBe(nodeSha(text));
    const bytes = Uint8Array.from({ length: 100_003 }, (_, i) => (i * 131 + 7) & 255);
    const web = new Uint8Array(await webcrypto.subtle.digest('SHA-256', bytes));
    expect(sha256Hex(bytes)).toBe(Array.from(web, (b) => b.toString(16).padStart(2, '0')).join(''));
  });
});

describe('splitPythonLines', () => {
  it('splits at \\r\\n, \\r and \\n, as Python does', () => {
    expect(splitPythonLines('a\nb\r\nc\rd')).toEqual([
      { text: 'a', end: '\n' },
      { text: 'b', end: '\r\n' },
      { text: 'c', end: '\r' },
      { text: 'd', end: '' },
    ]);
    expect(splitPythonLines('')).toEqual([{ text: '', end: '' }]);
    expect(splitPythonLines('x\n').map((l) => l.text)).toEqual(['x']);
    // U+2028 and form feed are not line breaks for Python
    expect(splitPythonLines('a\u2028b\fc')).toHaveLength(1);
  });
});

describe('classifyChar', () => {
  it('leaves printable ASCII, tabs and ordinary non-ASCII letters alone', () => {
    for (const ch of ['a', ' ', '~', '\t', '\u00e9', '\u03b1', '\u4e2d', '\ud83e\udde0'])
      expect(classifyChar(ch.codePointAt(0)!)).toBeNull();
  });
  it('marks every bidirectional control', () => {
    for (const cp of [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069])
      expect(classifyChar(cp)?.kind).toBe('bidi');
    expect(classifyChar(0x202e)).toMatchObject({ short: 'RLO' });
  });
  it('marks zero-width, invisible, format, tag and private-use characters', () => {
    for (const cp of [0x200b, 0x200c, 0x200d, 0x2060, 0x2062, 0xfeff, 0x00ad, 0x3164, 0xfe0f, 0xe0041, 0xe0100, 0x110bd, 0xe000, 0xd800])
      expect(classifyChar(cp)?.kind, cp.toString(16)).toBe('invisible');
    expect(classifyChar(0x200b)).toMatchObject({ short: 'ZWSP' });
  });
  it('marks C0 and C1 controls, unusual spaces and line separators', () => {
    expect(classifyChar(0)).toMatchObject({ kind: 'control', short: 'NUL' });
    expect(classifyChar(0x1b)).toMatchObject({ kind: 'control', short: 'ESC' });
    expect(classifyChar(0x0c)).toMatchObject({ kind: 'control', short: 'FF' });
    expect(classifyChar(0x7f)).toMatchObject({ kind: 'control', short: 'DEL' });
    expect(classifyChar(0x9b)?.kind).toBe('control');
    expect(classifyChar(0x00a0)?.kind).toBe('space');
    expect(classifyChar(0x2003)?.kind).toBe('space');
    expect(classifyChar(0x2028)?.kind).toBe('linebreak');
    expect(classifyChar(0x0085)?.kind).toBe('linebreak');
  });
});

describe('scanCode', () => {
  it('gives lines, size, hash and marks with Python line numbers', () => {
    const code = 'a = 1\ns = "abc\u202edef"  # \u200b\rprint(s)\n';
    const s = scanCode(code);
    expect(s.lines).toEqual(['a = 1', 's = "abc\u202edef"  # \u200b', 'print(s)']);
    expect(s.bytes).toBe(Buffer.byteLength(code, 'utf8'));
    expect(s.sha256).toBe(nodeSha(code));
    expect(s.marks.map((m) => [m.line, m.col, m.short])).toEqual([
      [2, 8, 'RLO'],
      [2, 17, 'ZWSP'],
      [2, 18, 'CR'],
    ]);
    expect(s.counts).toMatchObject({ bidi: 1, invisible: 1, linebreak: 1, control: 0 });
  });
  it('flags long lines and wide gaps, and underlines other non-ASCII characters', () => {
    const long = 'x = 1  # ' + 'y'.repeat(LONG_LINE);
    const gap = 'ok = True' + ' '.repeat(GAP) + 'import os';
    const s = scanCode(['print(1)', long, gap, 'n\u0430me = 2', 'z = 3' + ' '.repeat(GAP + 5)].join('\n'));
    expect(s.longLines).toEqual([2]);
    expect(s.gapLines).toEqual([3]); // trailing spaces push nothing out of view
    expect(s.marks).toEqual([expect.objectContaining({ line: 4, col: 1, kind: 'nonascii', short: '\u0430' })]);
    const w = scanWarnings(s);
    expect(w.some((x) => /longer than 160/.test(x))).toBe(true);
    expect(w.some((x) => /wide run of spaces/.test(x))).toBe(true);
    expect(w.some((x) => /non-ASCII/.test(x))).toBe(true);
    expect(scanWarnings(scanCode('print("plain")\n'))).toEqual([]);
  });
  it('counts characters, not UTF-16 units, for long lines, and keeps columns in UTF-16 units', () => {
    const s = scanCode('\ud83e\udde0'.repeat(LONG_LINE) + '\n\ud83e\udde0\u200b');
    expect(s.longLines).toEqual([]);
    expect(s.marks.filter((m) => m.kind !== 'nonascii')).toEqual([expect.objectContaining({ line: 2, col: 2, short: 'ZWSP' })]);
  });
});

describe('linePieces', () => {
  it('replaces every marked character by its marker and keeps the rest as text', () => {
    const code = 's = "a\u202eb" # c\u200bd \u00e9';
    const s = scanCode(code);
    const pieces = linePieces(s.lines[0]!, s.marks);
    const rebuilt = pieces.map((p) => ('text' in p ? p.text : String.fromCodePoint(p.mark.cp))).join('');
    expect(rebuilt).toBe(code);
    expect(pieces.filter((p) => 'text' in p && /[\u202e\u200b]/.test(p.text))).toEqual([]);
  });
  it('after a number of markers, shows the rest as one text with a stand-in for each hidden character', () => {
    const s = scanCode('a\u200bb\u202ec\u200dd \u00e9 e');
    expect(linePieces(s.lines[0]!, s.marks, 1)).toEqual([
      { text: 'a' },
      { mark: expect.objectContaining({ short: 'ZWSP' }) },
      { text: `b${MARK_STAND_IN}c${MARK_STAND_IN}d \u00e9 e` },
    ]);
    expect(linePieces(s.lines[0]!, s.marks, 0)).toEqual([{ text: `a${MARK_STAND_IN}b${MARK_STAND_IN}c${MARK_STAND_IN}d \u00e9 e` }]);
    const many = scanCode('\u200b'.repeat(100_000));
    expect(linePieces(many.lines[0]!, many.marks, 3000)).toHaveLength(3001);
    // the stand-in is a character that is seen, not one that is marked itself
    expect(classifyChar(MARK_STAND_IN.codePointAt(0)!)).toBeNull();
  });
  it('puts the marker of a lone carriage return at the end of its line', () => {
    const s = scanCode('ab\rcd');
    const p = linePieces(
      s.lines[0]!,
      s.marks.filter((m) => m.line === 1),
    );
    expect(p).toEqual([{ text: 'ab' }, { mark: expect.objectContaining({ short: 'CR' }) }]);
  });
  it('rebuilds long code with many marks exactly (nothing is cut)', () => {
    const code = Array.from({ length: 300 }, (_, i) => `v${i} = "${'\u200b'.repeat(i % 3)}${'q'.repeat(i)}"`).join('\n');
    const s = scanCode(code);
    const text = s.lines
      .map((l, i) =>
        linePieces(
          l,
          s.marks.filter((m) => m.line === i + 1),
        )
          .map((p) => ('text' in p ? p.text : String.fromCodePoint(p.mark.cp)))
          .join(''),
      )
      .join('\n');
    expect(text).toBe(code);
  });
});

describe('ApprovalRecord', () => {
  const A = '1764d98c-6cdf-43f1-b2bc-382354e32f0b';
  const B = '0b7a3c2e-5f6d-4e8a-9b1c-2d3e4f5a6b7c';
  /** a data scope as scopeOf reads it from a Python layer's view */
  const sc = (over: Partial<DataScope> = {}): DataScope => ({
    ids: [A],
    virtual: false,
    seams: false,
    level: 2,
    box: [100, 300, 1000, 1400],
    z: [20, 29],
    zl: 24,
    umPerPx: 4,
    ...over,
  });
  it('keys decisions by the hash of the code and the data it reads, not by the layer id', () => {
    const r = new ApprovalRecord();
    const code = 'print(1)\n';
    const a = r.note('id-a', 'py: a', code, sc());
    expect(a).toMatchObject({ sha256: nodeSha(code), decision: 'pending', added: true });
    expect(a.key.startsWith(nodeSha(code) + ':')).toBe(true);
    expect(r.has('id-a') && !r.has('id-b')).toBe(true);
    expect(r.note('id-a', 'py: a', code, sc()).added).toBe(false);
    expect(r.note('id-b', 'py: b', code, sc())).toMatchObject({ key: a.key, decision: 'pending', added: true }); // another encoding, the same data
    expect(r.note('id-c', 'py: c', 'print(2)\n', sc()).decision).toBe('pending');
    expect(r.items('pending')).toHaveLength(2);
    expect(r.items()[0]!.layers.map((l) => l.name)).toEqual(['py: a', 'py: b']);
    expect(r.items()[0]!.scope).toEqual(sc());
    expect(r.allowed('id-a', code, sc())).toBe(false);
    const regen = r.approve([a.key]);
    expect(regen.map((l) => l.id)).toEqual(['id-a', 'id-b']);
    expect(r.allowed('id-a', code, sc()) && r.allowed('id-b', code, sc())).toBe(true);
    expect(r.allowed('id-new', code, sc())).toBe(true); // same code, same data, same page load: not asked again
    expect(r.allowed('id-part', code, sc({ box: [150, 250, 1100, 1300], z: [22, 25] }))).toBe(true); // part of that data
    expect(r.has('id-new')).toBe(false); // checking does not note it
    expect(r.allowed('id-c', 'print(2)\n', sc())).toBe(false);
    expect(r.items().map((i) => i.decision)).toEqual(['pending', 'approved']);
  });
  it('asks again for the same code on another volume, or on more data (review of PR #87)', () => {
    // the review's case: two layers with byte-identical Python and different source volumes or bounds; approve the first,
    // then request the second in the same page load
    const r = new ApprovalRecord();
    const code = 'v = await ng.read()\n';
    const first = r.note('id-1', 'py: first', code, sc());
    r.approve([first.key]);
    const more: [string, DataScope][] = [
      ['another volume', sc({ ids: [B] })],
      ['the same volume stitched into a slab', sc({ virtual: true })],
      ['two strips', sc({ ids: [A, B] })],
      ['another level', sc({ level: 1 })],
      ['a box larger by one voxel', sc({ box: [100, 301, 1000, 1400] })],
      ['a box moved', sc({ box: [99, 299, 1000, 1400] })],
      ['one more plane', sc({ z: [19, 29] })],
      ['another displayed plane (the code reads it)', sc({ zl: 25 })],
      ['another scale (the code reads it)', sc({ umPerPx: 4.5 })],
      ['no scale', sc({ umPerPx: null })],
    ];
    for (const [what, s] of more) {
      expect(r.allowed(`id-${what}`, code, s), what).toBe(false);
      const n = r.note(`id-${what}`, `py: ${what}`, code, s);
      expect(n.decision, what).toBe('pending');
      expect(n.key, what).not.toBe(first.key);
    }
    const pending = r.items('pending');
    expect(pending).toHaveLength(more.length);
    expect(pending.every((i) => i.sha256 === nodeSha(code))).toBe(true);
    expect(pending.map((i) => i.scope)).toEqual(more.map(([, s]) => s));
    // approving one of them covers that data only
    r.approve([pending[0]!.key]);
    expect(r.allowed('id-x', code, sc({ ids: [B] }))).toBe(true);
    expect(r.allowed('id-y', code, sc({ ids: [B], level: 1 }))).toBe(false);
    // a reload (a new page load) starts with nothing approved
    expect(new ApprovalRecord().allowed('id-1', code, sc())).toBe(false);
  });
  it('puts a layer inside a known scope under that item, and keys a layer without a readable view by its own id', () => {
    const r = new ApprovalRecord();
    const code = 'print(3)\n';
    const wide = r.note('w', 'py: wide', code, sc());
    expect(r.note('n', 'py: narrow', code, sc({ box: [120, 200, 1000, 1100] })).key).toBe(wide.key);
    expect(r.keyFor('n2', code, sc({ z: [21, 22] }))).toBe(wide.key);
    const lone = r.note('x', 'py: x', code, null);
    const lone2 = r.note('y', 'py: y', code, null);
    expect(lone.key).not.toBe(lone2.key);
    expect(lone.key).not.toBe(wide.key);
    r.approve([lone.key, wide.key]);
    expect(r.allowed('x', code, null)).toBe(true);
    expect(r.allowed('y', code, null)).toBe(false); // an approval without a scope holds for its own layer only
    expect(r.allowed('z', code, null)).toBe(false);
    expect(r.decisionFor('y', code, null)).toBe('pending');
    expect(r.decisionFor('n', code, sc({ box: [120, 200, 1000, 1100] }))).toBe('approved');
  });
  it('remembers a decline for the page load, also for the same code on other data, and a later approval replaces it', () => {
    const r = new ApprovalRecord();
    const x = r.note('x', 'py: x', 'boom()\n', sc());
    expect(r.decline([x.key]).map((l) => l.name)).toEqual(['py: x']);
    expect(r.note('y', 'py: y', 'boom()\n', sc())).toMatchObject({ key: x.key, decision: 'declined', added: true });
    expect(r.note('z', 'py: z', 'boom()\n', sc({ ids: [B] }))).toMatchObject({ decision: 'declined', added: true }); // declined code: not asked again
    expect(r.allowed('y', 'boom()\n', sc())).toBe(false);
    expect(r.decision(x.key)).toBe('declined');
    expect(r.items('pending')).toEqual([]);
    expect(r.approve([x.key]).map((l) => l.id)).toEqual(['x', 'y']);
    expect(r.allowed('x', 'boom()\n', sc())).toBe(true);
    expect(r.allowed('z', 'boom()\n', sc({ ids: [B] }))).toBe(false); // its own decision stays until the person changes it
    expect(r.decision('0'.repeat(64))).toBeNull();
    expect(r.approve(['0'.repeat(64)])).toEqual([]);
  });
});

describe('scopeOf / scopeCovers / describeScope', () => {
  const src = { ids: ['1764d98c-6cdf-43f1-b2bc-382354e32f0b'], virtual: false, seams: false };
  const view = { level: 2, box: [94, 418, 5799, 6611], zA: 21, zB: 30, zl: 25, src, umPerPx: 4 };
  it('reads the data a Python layer asks for from its saved view', () => {
    expect(scopeOf({ kind: 'py', name: 'n', code: 'x', view })).toEqual({
      ids: ['1764d98c-6cdf-43f1-b2bc-382354e32f0b'],
      virtual: false,
      seams: false,
      level: 2,
      box: [94, 418, 5799, 6611],
      z: [21, 30],
      zl: 25,
      umPerPx: 4,
    });
    expect(scopeOf({ view: { ...view, src: { ids: ['a', 'b'], virtual: true, seams: true } } })).toMatchObject({
      ids: ['a', 'b'],
      virtual: true,
      seams: true,
    });
  });
  it('gives null for a view it cannot read as a scope', () => {
    for (const v of [
      undefined,
      null,
      'view',
      { ...view, level: -1 },
      { ...view, level: 1.5 },
      { ...view, box: [1, 2, 3] },
      { ...view, box: [5, 5, 0, 10] },
      { ...view, box: [0, 10, 0, '10'] },
      { ...view, zA: 3, zB: 3 },
      { ...view, src: undefined },
      { ...view, src: { ids: [] } },
      { ...view, src: { ids: [7] } },
      { ...view, zl: undefined },
      { ...view, zl: '25' },
      { ...view, umPerPx: '4' },
      { ...view, umPerPx: Infinity },
    ])
      expect(scopeOf({ kind: 'py', view: v })).toBeNull();
    expect(scopeOf(null)).toBeNull();
  });
  it('covers a scope with the same source and level and the box and planes inside', () => {
    const s = scopeOf({ view })!;
    expect(scopeCovers(s, s)).toBe(true);
    expect(scopeCovers(s, { ...s, box: [100, 400, 5800, 6600], z: [22, 29] })).toBe(true);
    expect(scopeCovers({ ...s, box: [100, 400, 5800, 6600] }, s)).toBe(false);
    expect(scopeCovers(s, { ...s, ids: ['other'] })).toBe(false);
    expect(scopeCovers(s, { ...s, seams: true })).toBe(false);
    expect(scopeCovers(s, { ...s, zl: 26 })).toBe(false); // numbers from the link that the code reads
    expect(scopeCovers(s, { ...s, umPerPx: 5 })).toBe(false);
  });
  it('says which data, in words, with ends included and the size', () => {
    expect(describeScope(scopeOf({ view }))).toBe(
      'Reads the volume 1764d98c-6cdf-43f1-b2bc-382354e32f0b, level 2: planes 21–29, y 94–417, x 5799–6610 (9 × 324 × 812 voxels), ' +
        'seen at plane 25, 4 µm per screen pixel',
    );
    expect(describeScope(null)).toMatch(/covers this layer only/);
  });
});

describe('displayName', () => {
  it('replaces characters that could reorder or hide text, and cuts long names', () => {
    expect(displayName('py: blobs')).toBe('py: blobs');
    expect(displayName('py: caf\u00e9 \u7d30\u80de')).toBe('py: caf\u00e9 \u7d30\u80de'); // ordinary letters stay
    expect(displayName('py: a\u202eb\u200bc\nd\u2028e\u0007')).toBe('py: a?b?c?d?e?');
    expect(displayName('x'.repeat(130))).toBe('x'.repeat(120) + '...');
  });
  it("gives what the page's other prompts give for a name (shownText), and is no less strict", () => {
    for (const n of [
      'allineate detections',
      'allineate python: blobs',
      'py: a\u202eb\u200bc\nd',
      'p\u2066y\u2069 \u00ad x',
      'y'.repeat(200),
    ])
      expect(displayName(n, 80)).toBe(shownText(n));
    // a variation selector and a private-use character are not format characters: shownText keeps them, the panel does not
    expect(shownText('py: a\ufe0fb\ue000c')).toBe('py: a\ufe0fb\ue000c');
    expect(displayName('py: a\ufe0fb\ue000c')).toBe('py: a?b?c');
  });
});

describe('pythonCodeOf', () => {
  it('gives the code only when it is text; anything else is refused, never shown as empty code', () => {
    expect(pythonCodeOf({ kind: 'py', code: 'print(1)\n' })).toBe('print(1)\n');
    expect(pythonCodeOf({ kind: 'py', code: '' })).toBe(''); // empty text is text (it shows as empty and runs as empty)
    // a list would be shown (and hashed) as something other than what Pyodide is given: String(['x']) is 'x'
    for (const code of [['print("hidden")'], { toString: () => 'print(1)' }, 42, true, null, undefined])
      expect(pythonCodeOf({ kind: 'py', code })).toBeNull();
    for (const P of [null, undefined, 'print(1)', 7]) expect(pythonCodeOf(P)).toBeNull();
  });
  it('is enforced by the approval record too', () => {
    const r = new ApprovalRecord();
    expect(() => r.note('id', 'py: x', ['print(1)'] as unknown as string)).toThrow(/must be text/);
    expect(() => r.allowed('id', 7 as unknown as string)).toThrow(/must be text/);
    expect(r.items()).toEqual([]);
  });
});

describe('arrivedSince', () => {
  const e = (key: string, decision: 'pending' | 'approved' | 'declined' = 'pending') => ({ key, decision });
  it('lists code (on its data) that waits for a decision and was not shown (what the open panel announces but does not approve)', () => {
    expect(arrivedSince([e('a'), e('b', 'declined')], [e('a'), e('b', 'declined'), e('c'), e('d', 'declined')])).toEqual([e('c')]);
    expect(arrivedSince([], [e('a', 'approved')])).toEqual([]);
    expect(arrivedSince([e('a')], [e('b'), e('a')])).toEqual([e('b')]);
  });
});

describe('markNotApproved / withoutUnapproved', () => {
  const layers = [{ name: 'image' }, { name: 'py: a' }, { name: 'py: b' + NOT_APPROVED }, { name: 'py: c' }];
  it('adds the suffix to declined layers and removes it after approval', () => {
    const out = markNotApproved(layers, (l) => (l.name.startsWith('py: a') ? true : l.name.startsWith('py: b') ? false : null));
    expect(out.map((l) => l.name)).toEqual(['image', 'py: a' + NOT_APPROVED, 'py: b', 'py: c']);
    expect(markNotApproved(out, (l) => (l.name.startsWith('py: a') ? true : null))[1]).toBe(out[1]); // already marked: unchanged
  });
  it('leaves layers whose code may not run out of links, unless asked to keep them', () => {
    const un = (l: { name: string }) => /py: [ab]/.test(l.name);
    expect(withoutUnapproved(layers, un)).toEqual({ layers: [layers[0], layers[3]], left: ['py: a', 'py: b' + NOT_APPROVED] });
    expect(withoutUnapproved(layers, un, true)).toEqual({ layers, left: [] });
  });
});

describe('foreignAncestors', () => {
  type W = { location: { origin: string; ancestorOrigins?: string[] }; parent: W };
  const win = (origin: string, parent?: W, ancestorOrigins?: string[]): W => {
    const w = { location: { origin, ...(ancestorOrigins ? { ancestorOrigins } : {}) } } as W;
    w.parent = parent ?? w;
    return w;
  };
  const crossOrigin = (w: W): W => ({
    get location(): W['location'] {
      throw new Error('SecurityError: Blocked a frame from accessing a cross-origin frame');
    },
    parent: w.parent === w ? (null as unknown as W) : w.parent,
  });
  it('is empty for a top-level page and for frames of its own origin', () => {
    expect(foreignAncestors(win('https://a.example') as FrameLike)).toEqual([]);
    const top = win('https://a.example');
    expect(foreignAncestors(win('https://a.example', win('https://a.example', top)) as FrameLike)).toEqual([]);
  });
  it('names framing pages of other origins, readable or not', () => {
    const top = win('https://evil.example');
    expect(foreignAncestors(win('https://a.example', top) as FrameLike)).toEqual(['https://evil.example']);
    const hidden = crossOrigin(win('https://evil.example'));
    expect(foreignAncestors(win('https://a.example', hidden, ['https://evil.example']) as unknown as FrameLike)).toEqual([
      'https://evil.example',
    ]);
    expect(foreignAncestors(win('https://a.example', hidden) as unknown as FrameLike)).toEqual(['another site']);
    // the shell inside a hostile page, and the viewer frame inside the shell
    const shell = win('https://a.example', top);
    expect(foreignAncestors(win('https://a.example', shell) as FrameLike)).toEqual(['https://evil.example']);
  });
  it('treats an opaque (sandboxed) origin as framed', () => {
    expect(foreignAncestors(win('null', win('https://a.example')) as FrameLike)).toEqual(['https://a.example']);
  });
});
