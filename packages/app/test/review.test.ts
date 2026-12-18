import { createHash, webcrypto } from 'node:crypto';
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
  withoutUnapproved,
  markNotApproved,
  pythonCodeOf,
  scanCode,
  scanWarnings,
  sha256Hex,
  splitPythonLines,
  type FrameLike,
} from '../src/index.js';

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
  it('keys decisions by the hash of the code, not by the layer id', () => {
    const r = new ApprovalRecord();
    const code = 'print(1)\n';
    expect(r.note('id-a', 'py: a', code)).toEqual({ sha256: nodeSha(code), decision: 'pending', added: true });
    expect(r.has('id-a') && !r.has('id-b')).toBe(true);
    expect(r.note('id-a', 'py: a', code).added).toBe(false);
    expect(r.note('id-b', 'py: b', code)).toMatchObject({ decision: 'pending', added: true }); // another encoding of the same code
    expect(r.note('id-c', 'py: c', 'print(2)\n').decision).toBe('pending');
    expect(r.items('pending')).toHaveLength(2);
    expect(r.items()[0]!.layers.map((l) => l.name)).toEqual(['py: a', 'py: b']);
    expect(r.allowed('id-a', code)).toBe(false);
    const regen = r.approve([nodeSha(code)]);
    expect(regen.map((l) => l.id)).toEqual(['id-a', 'id-b']);
    expect(r.allowed('id-a', code) && r.allowed('id-b', code)).toBe(true);
    expect(r.allowed('id-new', code)).toBe(true); // same code, same page load: not asked again
    expect(r.has('id-new')).toBe(false); // checking does not note it
    expect(r.allowed('id-c', 'print(2)\n')).toBe(false);
    expect(r.items().map((i) => i.decision)).toEqual(['pending', 'approved']);
  });
  it('remembers a decline for the page load, and a later approval replaces it', () => {
    const r = new ApprovalRecord();
    r.note('x', 'py: x', 'boom()\n');
    const h = nodeSha('boom()\n');
    expect(r.decline([h]).map((l) => l.name)).toEqual(['py: x']);
    expect(r.note('y', 'py: y', 'boom()\n')).toMatchObject({ decision: 'declined', added: true });
    expect(r.allowed('y', 'boom()\n')).toBe(false);
    expect(r.decision(h)).toBe('declined');
    expect(r.items('pending')).toEqual([]);
    expect(r.approve([h]).map((l) => l.id)).toEqual(['x', 'y']);
    expect(r.allowed('x', 'boom()\n')).toBe(true);
    expect(r.decision('0'.repeat(64))).toBeNull();
    expect(r.approve(['0'.repeat(64)])).toEqual([]);
  });
});

describe('displayName', () => {
  it('replaces characters that could reorder or hide text, and cuts long names', () => {
    expect(displayName('py: blobs')).toBe('py: blobs');
    expect(displayName('py: caf\u00e9 \u7d30\u80de')).toBe('py: caf\u00e9 \u7d30\u80de'); // ordinary letters stay
    expect(displayName('py: a\u202eb\u200bc\nd\u2028e\u0007')).toBe('py: a?b?c?d?e?');
    expect(displayName('x'.repeat(130))).toBe('x'.repeat(120) + '…');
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
  const e = (sha256: string, decision: 'pending' | 'approved' | 'declined' = 'pending') => ({ sha256, decision });
  it('lists code that waits for a decision and was not shown (what the open panel announces but does not approve)', () => {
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
