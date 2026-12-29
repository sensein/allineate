// JSON that keeps its number literals: a parse tree where every number stays the text it was written as. Label documents
// are written by Python, which tells 26.0 from 26; JSON.parse would turn both into 26, and the document's content hash
// (allineate.labels: canonical JSON of the content) would then no longer match after a trip through the page. The project
// file moves label chunks in and out of documents on this tree, so everything else in them is passed through exactly.

export type JsonNode =
  | { t: 'obj'; e: [string, JsonNode][] }
  | { t: 'arr'; e: JsonNode[] }
  | { t: 'num'; raw: string }
  | { t: 'str'; v: string }
  | { t: 'lit'; v: true | false | null };

export class JsonTextError extends Error {
  override name = 'JsonTextError';
}

const NUM = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WS = /[ \t\n\r]*/y;

/** Parse JSON text into a tree that keeps number literals (strict JSON: no comments, no trailing commas). */
export function parseJsonText(text: string, maxDepth = 256): JsonNode {
  let i = 0;
  const ws = () => {
    WS.lastIndex = i;
    WS.exec(text);
    i = WS.lastIndex;
  };
  const fail = (what: string): never => {
    throw new JsonTextError(`invalid JSON at ${i}: ${what}`);
  };
  const str = (): string => {
    const start = ++i;
    for (;;) {
      const q = text.indexOf('"', i);
      if (q < 0) fail('unterminated string');
      let bs = 0;
      for (let k = q - 1; k >= start && text.charCodeAt(k) === 92; k--) bs++;
      i = q + 1;
      if (bs % 2 === 0) break;
    }
    const raw = text.slice(start, i - 1);
    let plain = true;
    for (let k = 0; k < raw.length && plain; k++) {
      const ch = raw.charCodeAt(k);
      plain = ch !== 92 && ch >= 32;
    }
    if (plain) return raw;
    try {
      return JSON.parse(text.slice(start - 1, i)) as string;
    } catch {
      return fail('bad string escape');
    }
  };
  const value = (depth: number): JsonNode => {
    if (depth > maxDepth) fail('nested too deeply');
    ws();
    const c = text[i];
    if (c === '{') {
      i++;
      const e: [string, JsonNode][] = [];
      ws();
      if (text[i] === '}') {
        i++;
        return { t: 'obj', e };
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail('expected a key');
        const k = str();
        ws();
        if (text[i++] !== ':') fail('expected ":"');
        e.push([k, value(depth + 1)]);
        ws();
        const d = text[i++];
        if (d === '}') return { t: 'obj', e };
        if (d !== ',') fail('expected "," or "}"');
      }
    }
    if (c === '[') {
      i++;
      const e: JsonNode[] = [];
      ws();
      if (text[i] === ']') {
        i++;
        return { t: 'arr', e };
      }
      for (;;) {
        e.push(value(depth + 1));
        ws();
        const d = text[i++];
        if (d === ']') return { t: 'arr', e };
        if (d !== ',') fail('expected "," or "]"');
      }
    }
    if (c === '"') return { t: 'str', v: str() };
    for (const [lit, v] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ] as const) {
      if (text.startsWith(lit, i)) {
        i += lit.length;
        return { t: 'lit', v };
      }
    }
    NUM.lastIndex = i;
    const m = NUM.exec(text);
    if (!m) return fail('unexpected character');
    i = NUM.lastIndex;
    return { t: 'num', raw: m[0] };
  };
  const out = value(0);
  ws();
  if (i !== text.length) fail('trailing characters');
  return out;
}

/** The tree as compact JSON text (numbers exactly as parsed). */
export function stringifyJsonText(n: JsonNode): string {
  const parts: string[] = [];
  const walk = (x: JsonNode): void => {
    switch (x.t) {
      case 'obj':
        parts.push('{');
        x.e.forEach(([k, v], j) => {
          if (j) parts.push(',');
          parts.push(JSON.stringify(k), ':');
          walk(v);
        });
        parts.push('}');
        break;
      case 'arr':
        parts.push('[');
        x.e.forEach((v, j) => {
          if (j) parts.push(',');
          walk(v);
        });
        parts.push(']');
        break;
      case 'num':
        parts.push(x.raw);
        break;
      case 'str':
        parts.push(JSON.stringify(x.v));
        break;
      default:
        parts.push(String(x.v));
    }
  };
  walk(n);
  return parts.join('');
}

/** Python's key order (sort_keys): by code point, which differs from UTF-16 order only past U+FFFF. */
function byCodePoint(a: string, b: string): number {
  for (let i = 0; i < a.length && i < b.length; i++) {
    const x = a.codePointAt(i)!;
    const y = b.codePointAt(i)!;
    if (x !== y) return x - y;
    if (x > 0xffff) i++;
  }
  return a.length - b.length;
}

/**
 * The tree as allineate.labels.canonical_json writes it, byte for byte: Python's json.dumps(sort_keys=True, indent=1,
 * separators=(",", ": "), ensure_ascii=False) plus a newline, numbers as written. A repeated key keeps its last value, as
 * Python's json.loads does. Label document content hashes are SHA-256 of this text.
 */
export function canonicalJsonText(n: JsonNode): string {
  const parts: string[] = [];
  const walk = (x: JsonNode, depth: number): void => {
    const pad = '\n' + ' '.repeat(depth + 1);
    switch (x.t) {
      case 'obj': {
        const last = new Map(x.e);
        if (!last.size) return void parts.push('{}');
        [...last.keys()].sort(byCodePoint).forEach((k, j) => {
          parts.push(j ? ',' + pad : '{' + pad, JSON.stringify(k), ': ');
          walk(last.get(k)!, depth + 1);
        });
        parts.push('\n' + ' '.repeat(depth) + '}');
        break;
      }
      case 'arr':
        if (!x.e.length) return void parts.push('[]');
        x.e.forEach((v, j) => {
          parts.push(j ? ',' + pad : '[' + pad);
          walk(v, depth + 1);
        });
        parts.push('\n' + ' '.repeat(depth) + ']');
        break;
      case 'num':
        parts.push(x.raw);
        break;
      case 'str':
        parts.push(JSON.stringify(x.v));
        break;
      default:
        parts.push(String(x.v));
    }
  };
  walk(n, 0);
  return parts.join('') + '\n';
}

/** The member `key` of an object node (undefined when absent or not an object). */
export function member(n: JsonNode | undefined, key: string): JsonNode | undefined {
  return n?.t === 'obj' ? n.e.find(([k]) => k === key)?.[1] : undefined;
}

/** Set (or add, at the end) member `key` of an object node. */
export function setMember(n: JsonNode, key: string, v: JsonNode): void {
  if (n.t !== 'obj') throw new JsonTextError('not an object');
  const at = n.e.findIndex(([k]) => k === key);
  if (at >= 0) n.e[at] = [key, v];
  else n.e.push([key, v]);
}

/** A plain JSON value as a node (for values the page makes itself). */
export function toJsonNode(v: unknown): JsonNode {
  return parseJsonText(JSON.stringify(v));
}
