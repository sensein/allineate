// Review of Python code the person did not type (issue #67, security review M1): what the review panel shows and decides.
// Pure logic, no DOM: the code's lines as Python reads them, visible markers for invisible, bidirectional and control
// characters, its size and SHA-256, the approval record keyed by that hash, and whether the page is framed by another
// origin. The panel itself is review-panel.ts; the viewer hook (demo/ng-hook.js) keeps an ApprovalRecord per page load.
import { shownText } from '../../annotate/src/project.js';
import { shownPlane } from './modes/annotate-bars.js';

// ---------------------------------------------------------------------------------------------------------- SHA-256

const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
  0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
  0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
  0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
  0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const ror = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

/**
 * SHA-256 of a string (its UTF-8 bytes) or of bytes, as 64 lowercase hex digits. Synchronous, so the viewer hook can key
 * approvals by content hash inside its synchronous volume checks; WebCrypto gives the same digest (unit-tested).
 */
export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const n = bytes.length;
  const total = Math.ceil((n + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[n] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor(n / 0x20000000)); // length in bits, high word (n * 8 / 2^32)
  dv.setUint32(total - 4, (n * 8) >>> 0);
  const H = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + 4 * i);
    for (let i = 16; i < 64; i++) {
      const x = W[i - 15]!;
      const y = W[i - 2]!;
      W[i] = (W[i - 16]! + (ror(x, 7) ^ ror(x, 18) ^ (x >>> 3)) + W[i - 7]! + (ror(y, 17) ^ ror(y, 19) ^ (y >>> 10))) | 0;
    }
    let [a, b, c, d, e, f, g, h] = [H[0]!, H[1]!, H[2]!, H[3]!, H[4]!, H[5]!, H[6]!, H[7]!];
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + W[i]!) | 0;
      const t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    H[0] = H[0]! + a;
    H[1] = H[1]! + b;
    H[2] = H[2]! + c;
    H[3] = H[3]! + d;
    H[4] = H[4]! + e;
    H[5] = H[5]! + f;
    H[6] = H[6]! + g;
    H[7] = H[7]! + h;
  }
  return Array.from(H, (x) => x.toString(16).padStart(8, '0')).join('');
}

// ---------------------------------------------------------------------------------------------- reading the code

/** Kinds of characters the panel makes visible. */
export type MarkKind = 'bidi' | 'invisible' | 'control' | 'linebreak' | 'space' | 'nonascii';

/** A character the panel shows as a marker (or, for `nonascii`, underlined in place). */
export interface CodeMark {
  /** 1-based line, as Python counts lines */
  line: number;
  /** 0-based index in the line's text (UTF-16 units); a lone carriage return is marked at the end of its line */
  col: number;
  /** code point */
  cp: number;
  kind: MarkKind;
  /** short label shown in the marker, e.g. RLO, ZWSP, U+2063 */
  short: string;
  /** full description for the tooltip */
  name: string;
}

export interface CodeScan {
  /** the lines as Python reads them (split at \r\n, \r and \n), without their line breaks */
  lines: string[];
  /** UTF-8 size */
  bytes: number;
  sha256: string;
  /** every marked character, in reading order */
  marks: CodeMark[];
  /** number of marks per kind */
  counts: Record<MarkKind, number>;
  /** 1-based lines longer than LONG_LINE characters */
  longLines: number[];
  /** 1-based lines with a run of GAP or more spaces or tabs after their first visible character (code pushed out of view) */
  gapLines: number[];
}

/** Lines longer than this are flagged (the repository's own line limit). */
export const LONG_LINE = 160;
/** A run of this many spaces or tabs inside a line is flagged. */
export const GAP = 40;

const BIDI: Record<number, [string, string]> = {
  0x061c: ['ALM', 'ARABIC LETTER MARK'],
  0x200e: ['LRM', 'LEFT-TO-RIGHT MARK'],
  0x200f: ['RLM', 'RIGHT-TO-LEFT MARK'],
  0x202a: ['LRE', 'LEFT-TO-RIGHT EMBEDDING'],
  0x202b: ['RLE', 'RIGHT-TO-LEFT EMBEDDING'],
  0x202c: ['PDF', 'POP DIRECTIONAL FORMATTING'],
  0x202d: ['LRO', 'LEFT-TO-RIGHT OVERRIDE'],
  0x202e: ['RLO', 'RIGHT-TO-LEFT OVERRIDE'],
  0x2066: ['LRI', 'LEFT-TO-RIGHT ISOLATE'],
  0x2067: ['RLI', 'RIGHT-TO-LEFT ISOLATE'],
  0x2068: ['FSI', 'FIRST STRONG ISOLATE'],
  0x2069: ['PDI', 'POP DIRECTIONAL ISOLATE'],
};
const NAMED: Record<number, [MarkKind, string, string]> = {
  0x00ad: ['invisible', 'SHY', 'SOFT HYPHEN'],
  0x034f: ['invisible', 'CGJ', 'COMBINING GRAPHEME JOINER'],
  0x115f: ['invisible', 'HCF', 'HANGUL CHOSEONG FILLER'],
  0x1160: ['invisible', 'HJF', 'HANGUL JUNGSEONG FILLER'],
  0x17b4: ['invisible', 'KIVAQ', 'KHMER VOWEL INHERENT AQ'],
  0x17b5: ['invisible', 'KIVAA', 'KHMER VOWEL INHERENT AA'],
  0x180e: ['invisible', 'MVS', 'MONGOLIAN VOWEL SEPARATOR'],
  0x200b: ['invisible', 'ZWSP', 'ZERO WIDTH SPACE'],
  0x200c: ['invisible', 'ZWNJ', 'ZERO WIDTH NON-JOINER'],
  0x200d: ['invisible', 'ZWJ', 'ZERO WIDTH JOINER'],
  0x2060: ['invisible', 'WJ', 'WORD JOINER'],
  0x2061: ['invisible', 'FA', 'FUNCTION APPLICATION'],
  0x2062: ['invisible', 'IT', 'INVISIBLE TIMES'],
  0x2063: ['invisible', 'IS', 'INVISIBLE SEPARATOR'],
  0x2064: ['invisible', 'IP', 'INVISIBLE PLUS'],
  0x3164: ['invisible', 'HF', 'HANGUL FILLER'],
  0xfeff: ['invisible', 'BOM', 'ZERO WIDTH NO-BREAK SPACE (byte order mark)'],
  0xffa0: ['invisible', 'HWHF', 'HALFWIDTH HANGUL FILLER'],
  0x2028: ['linebreak', 'LS', 'LINE SEPARATOR (may look like a line break, and is not read as one)'],
  0x2029: ['linebreak', 'PS', 'PARAGRAPH SEPARATOR (may look like a line break, and is not read as one)'],
  0x0085: ['linebreak', 'NEL', 'NEXT LINE (a control character that may look like a line break)'],
  0x00a0: ['space', 'NBSP', 'NO-BREAK SPACE'],
  0x1680: ['space', 'OGSP', 'OGHAM SPACE MARK'],
  0x202f: ['space', 'NNBSP', 'NARROW NO-BREAK SPACE'],
  0x205f: ['space', 'MMSP', 'MEDIUM MATHEMATICAL SPACE'],
  0x3000: ['space', 'IDSP', 'IDEOGRAPHIC SPACE'],
};
const C0 = [
  'NUL',
  'SOH',
  'STX',
  'ETX',
  'EOT',
  'ENQ',
  'ACK',
  'BEL',
  'BS',
  'HT',
  'LF',
  'VT',
  'FF',
  'CR',
  'SO',
  'SI',
  'DLE',
  'DC1',
  'DC2',
  'DC3',
  'DC4',
];
const C0_REST = ['NAK', 'SYN', 'ETB', 'CAN', 'EM', 'SUB', 'ESC', 'FS', 'GS', 'RS', 'US'];
const FORMAT = /^\p{Cf}$/u;
const PRIVATE = /^\p{Co}$/u;
const UNASSIGNED = /^\p{Cn}$/u;
const hex = (cp: number): string => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');

/**
 * How the panel shows one code point: null for plain characters (printable ASCII, tab, and non-ASCII letters and symbols,
 * which are only underlined: see `scanCode`), otherwise the kind of marker with a short label and a name. Line breaks
 * (\n, \r) are handled by `splitPythonLines`.
 */
export function classifyChar(cp: number): { kind: MarkKind; short: string; name: string } | null {
  if (cp === 9 || (cp >= 0x20 && cp < 0x7f)) return null;
  if (cp < 0x20 || cp === 0x7f) {
    const short = cp === 0x7f ? 'DEL' : cp < C0.length ? C0[cp]! : C0_REST[cp - C0.length]!;
    return { kind: 'control', short, name: `CONTROL CHARACTER ${short} (${hex(cp)})` };
  }
  const bidi = BIDI[cp];
  if (bidi)
    return {
      kind: 'bidi',
      short: bidi[0],
      name: `${bidi[1]} (${hex(cp)}, a bidirectional control: text may display in another order than it runs)`,
    };
  const named = NAMED[cp];
  if (named) return { kind: named[0], short: named[1], name: `${named[2]} (${hex(cp)})` };
  if (cp >= 0x80 && cp <= 0x9f) return { kind: 'control', short: hex(cp), name: `C1 CONTROL CHARACTER (${hex(cp)})` };
  if (cp >= 0x2000 && cp <= 0x200a) return { kind: 'space', short: hex(cp), name: `UNUSUAL SPACE (${hex(cp)})` };
  if ((cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef) || (cp >= 0x180b && cp <= 0x180f))
    return { kind: 'invisible', short: hex(cp), name: `VARIATION SELECTOR (${hex(cp)}, invisible)` };
  if (cp >= 0xe0000 && cp <= 0xe007f) return { kind: 'invisible', short: hex(cp), name: `TAG CHARACTER (${hex(cp)}, invisible)` };
  if (cp >= 0xd800 && cp <= 0xdfff)
    return { kind: 'invisible', short: hex(cp), name: `LONE SURROGATE (${hex(cp)}, not a valid character)` };
  const ch = String.fromCodePoint(cp);
  if (FORMAT.test(ch)) return { kind: 'invisible', short: hex(cp), name: `FORMAT CHARACTER (${hex(cp)}, invisible)` };
  if (PRIVATE.test(ch)) return { kind: 'invisible', short: hex(cp), name: `PRIVATE-USE CHARACTER (${hex(cp)})` };
  if (UNASSIGNED.test(ch)) return { kind: 'invisible', short: hex(cp), name: `UNASSIGNED CODE POINT (${hex(cp)})` };
  return null;
}

/** The lines of `code` as Python reads them (universal newlines: \r\n, \r and \n end a line), with each line's ending. */
export function splitPythonLines(code: string): { text: string; end: '\n' | '\r\n' | '\r' | '' }[] {
  const out: { text: string; end: '\n' | '\r\n' | '\r' | '' }[] = [];
  const re = /\r\n|\r|\n/g;
  let last = 0;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    out.push({ text: code.slice(last, m.index), end: m[0] as '\n' | '\r\n' | '\r' });
    last = m.index + m[0].length;
  }
  if (last < code.length || !out.length) out.push({ text: code.slice(last), end: '' });
  return out;
}

/** Read code for review: lines (as Python numbers them), size, SHA-256, marked characters, long lines and wide gaps. */
export function scanCode(code: string): CodeScan {
  const split = splitPythonLines(code);
  const marks: CodeMark[] = [];
  const counts: Record<MarkKind, number> = { bidi: 0, invisible: 0, control: 0, linebreak: 0, space: 0, nonascii: 0 };
  const longLines: number[] = [];
  const gapLines: number[] = [];
  const gap = new RegExp(`\\S[ \\t]{${GAP},}\\S`);
  split.forEach(({ text, end }, i) => {
    const line = i + 1;
    let col = 0;
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      const c = classifyChar(cp);
      if (c) marks.push({ line, col, cp, ...c });
      else if (cp > 0x7f) marks.push({ line, col, cp, kind: 'nonascii', short: ch, name: `non-ASCII character ${hex(cp)}` });
      col += ch.length;
    }
    if (end === '\r')
      marks.push({
        line,
        col: text.length,
        cp: 13,
        kind: 'linebreak',
        short: 'CR',
        name: 'CARRIAGE RETURN (U+000D): read as a line break',
      });
    if ([...text].length > LONG_LINE) longLines.push(line);
    if (gap.test(text)) gapLines.push(line);
  });
  for (const m of marks) counts[m.kind]++;
  return {
    lines: split.map((l) => l.text),
    bytes: new TextEncoder().encode(code).length,
    sha256: sha256Hex(code),
    marks,
    counts,
    longLines,
    gapLines,
  };
}

/** A line cut into the pieces the panel renders: plain text, and marked characters (never the raw character). */
export type LinePiece = { text: string } | { mark: CodeMark };

/** Stands for a marked character that gets no marker of its own (linePieces, `max`): visible, and never the character itself. */
export const MARK_STAND_IN = '\u25af'; // WHITE VERTICAL RECTANGLE

/**
 * Pieces of one line (`marks` of that line, in order). Marked characters are replaced by their marker; others stay text. After
 * `max` markers the rest of the line is one piece of text, in which each marked character is MARK_STAND_IN (a non-ASCII letter or
 * symbol, which can be seen, stays itself): a text made of marked characters would otherwise take seconds to draw.
 */
export function linePieces(text: string, marks: readonly CodeMark[], max = Infinity): LinePiece[] {
  const out: LinePiece[] = [];
  const rest: string[] = [];
  let at = 0;
  marks.forEach((m, i) => {
    const before = m.col > at ? text.slice(at, m.col) : '';
    if (i < max) {
      if (before) out.push({ text: before });
      out.push({ mark: m });
    } else rest.push(before, m.kind === 'nonascii' ? m.short : MARK_STAND_IN);
    at = m.col + (m.cp === 13 && m.col >= text.length ? 0 : String.fromCodePoint(m.cp).length);
  });
  if (at < text.length) rest.push(text.slice(at));
  if (rest.length) out.push({ text: rest.join('') });
  return out;
}

/** Plain-language warnings for a scan, most serious first (empty when nothing stands out). */
export function scanWarnings(s: CodeScan): string[] {
  const n = (k: number, one: string, many = one + 's') => `${k} ${k === 1 ? one : many}`;
  const w: string[] = [];
  if (s.counts.bidi)
    w.push(`${n(s.counts.bidi, 'bidirectional control character')}: text can display in another order than it is read (marked in red)`);
  if (s.counts.invisible) w.push(`${n(s.counts.invisible, 'invisible or format character')} (marked in red)`);
  if (s.counts.control) w.push(`${n(s.counts.control, 'control character')} (marked in red)`);
  if (s.counts.linebreak)
    w.push(`${n(s.counts.linebreak, 'unusual line break')}: lines may look split or joined differently than they are read (marked)`);
  if (s.counts.space) w.push(`${n(s.counts.space, 'unusual space character')} (marked)`);
  if (s.longLines.length)
    w.push(`${n(s.longLines.length, 'line')} longer than ${LONG_LINE} characters (wrapped here, flagged in the margin)`);
  if (s.gapLines.length)
    w.push(`${n(s.gapLines.length, 'line')} with a wide run of spaces that can push code out of view (flagged in the margin)`);
  if (s.counts.nonascii)
    w.push(`${n(s.counts.nonascii, 'other non-ASCII character')} (underlined: letters that look like ASCII can hide a different name)`);
  return w;
}

// ---------------------------------------------------------------------------------------------- the approval record

/** What the person decided about a piece of code in this page load. */
export type Decision = 'pending' | 'approved' | 'declined';

/**
 * The image data a Python layer asks the page to read when it runs: its image source and the crop of its saved view (pyramid
 * level, box, planes). When the page regenerates the layer, `ng.read()` returns exactly this crop (demo/ng-hook.js, `forced`), so
 * an approval is given for this code on this data. It is the data the layer requests: the approved code still runs with the
 * page's access (it could fetch other data itself), which only the sandbox of issue #66 takes away.
 */
export interface DataScope {
  /** image volume ids (DANDI zarr ids, or the strips of a stitched slab) */
  ids: string[];
  /** a stitched slab (this site's virtual volume) rather than the zarr itself */
  virtual: boolean;
  seams: boolean;
  /** the strips at corrected places (issue #295) */
  joined?: true;
  level: number;
  /** [y0, y1, x0, x1] at that level, ends excluded */
  box: [number, number, number, number];
  /** planes [zA, zB) at that level */
  z: [number, number];
  /** the plane that was displayed (`v.plane` for the code, relative to the first plane read) */
  zl: number;
  /** size of a screen pixel in micrometers (`v.um_per_px` for the code), or null when the view has none */
  umPerPx: number | null;
}

const isIndex = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** The data scope of a Python layer's run parameters (their `view`), or null when the view cannot be read as one. */
export function scopeOf(params: unknown): DataScope | null {
  const v = params !== null && typeof params === 'object' ? (params as { view?: unknown }).view : undefined;
  if (!v || typeof v !== 'object') return null;
  const { level, box, zA, zB, zl, umPerPx = null, src } = v as Record<string, unknown>;
  if (!isIndex(level) || !isIndex(zA) || !isIndex(zB) || zB <= zA || !isIndex(zl)) return null;
  if (umPerPx !== null && !(typeof umPerPx === 'number' && Number.isFinite(umPerPx))) return null;
  if (!Array.isArray(box) || box.length !== 4 || !box.every(isIndex)) return null;
  const [y0, y1, x0, x1] = box as number[];
  if (y1! <= y0! || x1! <= x0!) return null;
  const { ids, virtual, seams, joined } = (src && typeof src === 'object' ? src : {}) as Record<string, unknown>;
  if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === 'string')) return null;
  // truthiness, as the page reads them when it opens the source
  const z: [number, number] = [zA, zB];
  return {
    ids: [...(ids as string[])],
    virtual: !!virtual,
    seams: !!seams,
    ...(joined ? { joined: true as const } : {}),
    level,
    box: [y0!, y1!, x0!, x1!],
    z,
    zl,
    umPerPx,
  };
}

/**
 * Whether data scope `a` holds all of `b`: the same source and level, b's box and planes inside a's, and the same displayed plane
 * and scale (numbers from the link that the code reads).
 */
export function scopeCovers(a: DataScope, b: DataScope): boolean {
  return (
    a.ids.length === b.ids.length &&
    a.ids.every((id, i) => id === b.ids[i]) &&
    a.virtual === b.virtual &&
    a.seams === b.seams &&
    !!a.joined === !!b.joined &&
    a.level === b.level &&
    a.box[0] <= b.box[0] &&
    b.box[1] <= a.box[1] &&
    a.box[2] <= b.box[2] &&
    b.box[3] <= a.box[3] &&
    a.z[0] <= b.z[0] &&
    b.z[1] <= a.z[1] &&
    a.zl === b.zl &&
    a.umPerPx === b.umPerPx
  );
}

/** The data scope in words, for the panel: source, level, planes (from 1, as on screen) and box (ends included), and the size in voxels. */
export function describeScope(s: DataScope | null): string {
  if (!s) return 'Reads: a view that cannot be read as a data scope, so an approval covers this layer only';
  const how = s.seams ? ' (seams on)' : s.joined ? ' (strips at corrected places)' : '';
  const src = s.virtual
    ? `the stitched slab of ${s.ids.length === 1 ? 'strip' : 'strips'} ${s.ids.join(', ')}${how}`
    : s.ids.length > 1
      ? `the strips ${s.ids.join(', ')}`
      : `the volume ${s.ids[0]}`;
  const [y0, y1, x0, x1] = s.box;
  const size = [s.z[1] - s.z[0], y1 - y0, x1 - x0].map((n) => n.toLocaleString('en-US')).join(' × ');
  return (
    `Reads ${src}, level ${s.level}: planes ${shownPlane(s.z[0])}–${shownPlane(s.z[1] - 1)}, y ${y0}–${y1 - 1}, x ${x0}–${x1 - 1} (${size} voxels), ` +
    `seen at plane ${shownPlane(s.zl)}${s.umPerPx === null ? '' : `, ${s.umPerPx} µm per screen pixel`}`
  );
}

/** A canonical text for a data scope (null: the layer's own id stands for it). */
const scopeText = (s: DataScope | null, id: string) =>
  s
    ? JSON.stringify([s.ids, s.virtual, s.seams, s.level, s.box, s.z, s.zl, s.umPerPx, ...(s.joined ? ['joined'] : [])])
    : JSON.stringify(['layer', id]);

export interface ReviewLayer {
  /** the segmentation volume id (run parameters, code included; without the stamp) */
  id: string;
  name: string;
}

export interface ReviewItem {
  /** what a decision is about: this code on this data scope (approve and decline take keys) */
  key: string;
  sha256: string;
  code: string;
  /** the data the layers read; null when their view cannot be read as a scope (the item then holds one layer) */
  scope: DataScope | null;
  decision: Decision;
  /** the layers whose parameters carry this code and read data inside this scope */
  layers: ReviewLayer[];
}

interface Item {
  sha256: string;
  code: string;
  scope: DataScope | null;
  decision: Decision;
  layers: Map<string, string>;
}

/**
 * Decisions about Python code that arrived with a view (link, project file, later a peer), keyed by the SHA-256 of the code
 * together with the data the code asks to read (its data scope: source volumes, level, box, planes; review of PR #87). One
 * payload encoded many ways (other names, key order, extra keys) is one review and one decision. An approval lets the same code
 * run on the same data, or on part of it, in this page load; the same code on other or more data waits for a new decision. A
 * decline is not asked again in the same page load, and the same code on other data is declined with it until the person
 * approves it. It lives in memory only: a reload or another view starts a new record.
 */
export class ApprovalRecord {
  private readonly byKey = new Map<string, Item>();
  private readonly hashOfId = new Map<string, string>();
  private readonly keyOfId = new Map<string, string>();

  /** The hash of a layer's code (computed once per layer id). Code that is not text is refused (see pythonCodeOf). */
  hashFor(id: string, code: string): string {
    if (typeof code !== 'string') throw new TypeError('Python code must be text');
    let h = this.hashOfId.get(id);
    if (!h) {
      h = sha256Hex(code);
      this.hashOfId.set(id, h);
    }
    return h;
  }

  /** Whether a layer id was noted. */
  has(id: string): boolean {
    const k = this.keyOfId.get(id);
    return !!k && !!this.byKey.get(k)?.layers.has(id);
  }

  /** The key a layer's code and data scope are decided under (the item that holds it, or the key a new item would get). */
  keyFor(id: string, code: string, scope: DataScope | null = null): string {
    const known = this.keyOfId.get(id);
    if (known) return known;
    const sha256 = this.hashFor(id, code);
    return this.holder(sha256, scope, id)?.[0] ?? `${sha256}:${sha256Hex(scopeText(scope, id)).slice(0, 16)}`;
  }

  /** The item a layer belongs to: the same code with the same scope, or else one whose scope holds the layer's (approved first). */
  private holder(sha256: string, scope: DataScope | null, id: string): [string, Item] | undefined {
    const same = [...this.byKey].filter(([, it]) => it.sha256 === sha256);
    if (!scope) return same.find(([, it]) => !it.scope && it.layers.has(id)); // no scope: the layer's own item only
    const exact = same.find(([, it]) => !!it.scope && scopeText(it.scope, '') === scopeText(scope, ''));
    if (exact) return exact;
    const rank: Record<Decision, number> = { approved: 0, pending: 1, declined: 2 };
    return same.filter(([, it]) => it.scope && scopeCovers(it.scope, scope)).sort(([, a], [, b]) => rank[a.decision] - rank[b.decision])[0];
  }

  /**
   * A layer whose code waits to run: kept under its code's hash and data scope. A layer reading data inside an item's scope joins
   * that item; other data makes a new item, pending, or declined when this code was declined in this page load. Returns the key,
   * the decision and whether the layer is new here.
   */
  note(
    id: string,
    name: string,
    code: string,
    scope: DataScope | null = null,
  ): { key: string; sha256: string; decision: Decision; added: boolean } {
    const sha256 = this.hashFor(id, code);
    const known = this.keyOfId.get(id);
    let found: [string, Item] | undefined = known ? [known, this.byKey.get(known)!] : this.holder(sha256, scope, id);
    if (!found) {
      const declined = [...this.byKey.values()].some((it) => it.sha256 === sha256 && it.decision === 'declined');
      const key = this.keyFor(id, code, scope);
      found = [key, { sha256, code, scope, decision: declined ? 'declined' : 'pending', layers: new Map() }];
      this.byKey.set(key, found[1]);
    }
    const [key, it] = found;
    const added = !it.layers.has(id);
    it.layers.set(id, name);
    this.keyOfId.set(id, key);
    return { key, sha256, decision: it.decision, added };
  }

  /** The decision under a key, or null when it was never seen. */
  decision(key: string): Decision | null {
    return this.byKey.get(key)?.decision ?? null;
  }

  /** The decision that applies to a layer: approved when an approval holds its code and data, else its item's (null: never seen). */
  decisionFor(id: string, code: string, scope: DataScope | null = null): Decision | null {
    if (this.allowed(id, code, scope)) return 'approved';
    const k = this.keyOfId.get(id);
    return k ? this.decision(k) : null;
  }

  /** Whether a layer's code may run on its data: an approval of the same code (by hash) whose data scope holds the layer's. */
  allowed(id: string, code: string, scope: DataScope | null = null): boolean {
    const sha256 = this.hashFor(id, code);
    for (const it of this.byKey.values()) {
      if (it.sha256 !== sha256 || it.decision !== 'approved') continue;
      if (scope ? !!it.scope && scopeCovers(it.scope, scope) : !it.scope && it.layers.has(id)) return true;
    }
    return false;
  }

  private decide(keys: Iterable<string>, d: 'approved' | 'declined'): ReviewLayer[] {
    const out: ReviewLayer[] = [];
    for (const k of keys) {
      const it = this.byKey.get(k);
      if (!it) continue;
      it.decision = d;
      for (const [id, name] of it.layers) out.push({ id, name });
    }
    return out;
  }

  /** Approve code on its data scope (by key) for this page load. Returns its layers (to regenerate). */
  approve(keys: Iterable<string>): ReviewLayer[] {
    return this.decide(keys, 'approved');
  }

  /** Decline code on its data scope (by key): it is not asked about again in this page load. Returns its layers (to mark). */
  decline(keys: Iterable<string>): ReviewLayer[] {
    return this.decide(keys, 'declined');
  }

  /** Every piece of code seen on each data scope, optionally only those with one decision; pending first, in the order they arrived. */
  items(only: Decision | null = null): ReviewItem[] {
    const order: Record<Decision, number> = { pending: 0, declined: 1, approved: 2 };
    return [...this.byKey.entries()]
      .filter(([, it]) => !only || it.decision === only)
      .map(([key, it]) => ({
        key,
        sha256: it.sha256,
        code: it.code,
        scope: it.scope,
        decision: it.decision,
        layers: [...it.layers].map(([id, name]) => ({ id, name })),
      }))
      .sort((a, b) => order[a.decision] - order[b.decision]);
  }
}

/**
 * A name from a link or a file (a layer name), safe to show in the panel's text: the project file's shownText (the helper the
 * page's other prompts use for names: control, format and line-separator characters become "?", a long name is cut at `max`
 * characters), after the characters the code scan marks as bidirectional, invisible, control or line breaks became "?" too
 * (they could reorder or hide parts of the sentence around them; some, such as variation selectors and private-use characters,
 * are not format characters). The code itself is never shown this way: it is shown in full, with markers (scanCode).
 */
export function displayName(name: string, max = 120): string {
  const marked = [...name].map((ch) => {
    const k = classifyChar(ch.codePointAt(0)!)?.kind;
    return k === 'bidi' || k === 'invisible' || k === 'control' || k === 'linebreak' ? '?' : ch;
  });
  return shownText(marked.join(''), max);
}

/**
 * The Python code in a layer's run parameters, or null when its `code` is not text (a number, a list, an object). Such a layer is
 * refused outright, never offered for review: the panel could only show something other than what Python would be given (Pyodide
 * turns a list into text of its own), so the code shown and hashed would not be the code that runs.
 */
export function pythonCodeOf(params: unknown): string | null {
  const code = params !== null && typeof params === 'object' ? (params as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : null;
}

/**
 * Entries that wait for a decision in `now` but were not among the `shown` ones (by key: code and data scope): code that arrived
 * while the panel was open. The open panel does not show them, and its allow button does not approve them, until the person asks
 * to see them.
 */
export function arrivedSince<E extends { key: string; decision: Decision }>(shown: readonly E[], now: readonly E[]): E[] {
  const seen = new Set(shown.map((e) => e.key));
  return now.filter((e) => e.decision === 'pending' && !seen.has(e.key));
}

// ---------------------------------------------------------------------------------------------- layers and links

/** What a layer list needs to look like for these helpers (a Neuroglancer layer spec). */
export interface NamedLayer {
  name: string;
  [k: string]: unknown;
}

/** Suffix that marks a layer whose Python code was not approved. */
export const NOT_APPROVED = ' (not approved)';

/**
 * Layer names that say which Python layers were not approved: `declined(layer)` true adds NOT_APPROVED to the name, false
 * removes it (after a later approval). Other layers are returned as they are.
 */
export function markNotApproved<L extends NamedLayer>(layers: readonly L[], declined: (l: L) => boolean | null): L[] {
  return layers.map((l) => {
    const d = declined(l);
    if (d === null) return l;
    const has = l.name.endsWith(NOT_APPROVED);
    if (d && !has) return { ...l, name: l.name + NOT_APPROVED };
    if (!d && has) return { ...l, name: l.name.slice(0, -NOT_APPROVED.length) };
    return l;
  });
}

/** Split a layer list for a copied link: layers whose code may not run here are left out unless `keep`. */
export function withoutUnapproved<L extends NamedLayer>(
  layers: readonly L[],
  unapproved: (l: L) => boolean,
  keep = false,
): { layers: L[]; left: string[] } {
  if (keep) return { layers: [...layers], left: [] };
  const left: string[] = [];
  const out = layers.filter((l) => (unapproved(l) ? (left.push(l.name), false) : true));
  return { layers: out, left };
}

// ---------------------------------------------------------------------------------------------- framing

/** The parts of a window this check reads (a fake one in unit tests). */
export interface FrameLike {
  readonly location: { readonly origin: string; readonly ancestorOrigins?: ArrayLike<string> };
  readonly parent: FrameLike;
}

/**
 * Origins of the windows that frame this one and are not its own origin (empty when it is a top-level page or framed only
 * by its own site). Approval is refused when this is not empty: a framing page can overlay or script clicks on the panel.
 * An opaque own origin (a sandboxed frame) counts as framed. Ancestors whose origin cannot be read are reported by
 * `location.ancestorOrigins` where the browser has it, otherwise as "another site".
 */
export function foreignAncestors(w: FrameLike): string[] {
  const own = w.location.origin;
  const ao = w.location.ancestorOrigins;
  const out: string[] = [];
  let cur = w;
  for (let i = 0; i < 64; i++) {
    const up = cur.parent;
    if (!up || up === cur) break;
    let o: string;
    try {
      o = up.location.origin;
      if (typeof o !== 'string') throw new Error('no origin');
    } catch {
      o = ao && i < ao.length ? ao[i]! : 'another site';
    }
    if (o !== own || own === 'null') out.push(o);
    cur = up;
  }
  return out;
}
