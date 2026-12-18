// Byte and text encodings shared by the collaboration protocol: UTF-8, base64url and canonical JSON.
// Pure functions, no state; they run the same in browsers and in node.

const ENCODER = new TextEncoder();

/** UTF-8 bytes of a string. */
export const utf8 = (s: string): Uint8Array<ArrayBuffer> => ENCODER.encode(s);

/**
 * UTF-8 length of a string without encoding it. A lone surrogate counts 3 bytes, as TextEncoder writes it (U+FFFD).
 * Every UTF-16 code unit is at least one byte, so `s.length` is a lower bound and `3 * s.length` an upper bound.
 */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/** Whether a string's UTF-8 length is at most `max` bytes (cheap bounds first). */
export function fitsBytes(s: string, max: number): boolean {
  if (s.length > max) return false;
  if (3 * s.length <= max) return true;
  return utf8Length(s) <= max;
}

/** base64url without padding (RFC 4648 section 5). */
export function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const B64URL_RE = /^[A-Za-z0-9_-]*$/;

/**
 * base64url (no padding) -> bytes. null when the text is not canonical base64url: wrong alphabet, impossible length, or
 * non-zero trailing bits (so each byte string has exactly one accepted encoding).
 */
export function fromB64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!B64URL_RE.test(s) || s.length % 4 === 1) return null;
  let bin: string;
  try {
    bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  } catch {
    return null;
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return b64url(out) === s ? out : null;
}

/** Thrown by canonicalJson for values JSON cannot represent exactly. */
export class CanonicalJsonError extends Error {}

/**
 * Canonical JSON (the RFC 8785 rules for the values the protocol uses): object keys sorted by UTF-16 code units, no
 * whitespace, numbers and strings as JSON.stringify writes them. Only plain objects, arrays, strings, finite numbers,
 * booleans and null are allowed; anything else (undefined, NaN, Infinity, functions, class instances, cycles, nesting
 * deeper than `maxDepth`) throws, so two peers can never serialize the same value differently.
 */
export function canonicalJson(value: unknown, maxDepth = 32): string {
  const out: string[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > maxDepth) throw new CanonicalJsonError('nesting too deep');
    if (v === null || typeof v === 'boolean' || typeof v === 'string') {
      out.push(JSON.stringify(v));
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new CanonicalJsonError('non-finite number');
      out.push(JSON.stringify(v));
    } else if (Array.isArray(v)) {
      out.push('[');
      for (let i = 0; i < v.length; i++) {
        if (i) out.push(',');
        walk(v[i], depth + 1);
      }
      out.push(']');
    } else if (typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new CanonicalJsonError('not a plain object');
      const rec = v as Record<string, unknown>;
      const keys = Object.keys(rec).sort();
      out.push('{');
      keys.forEach((k, i) => {
        if (i) out.push(',');
        out.push(JSON.stringify(k), ':');
        walk(rec[k], depth + 1);
      });
      out.push('}');
    } else {
      throw new CanonicalJsonError(`cannot encode a ${typeof v}`);
    }
  };
  walk(value, 0);
  return out.join('');
}
