import { describe, expect, it } from 'vitest';
import { CanonicalJsonError, b64url, canonicalJson, fitsBytes, fromB64url, utf8, utf8Length } from '../src/index.js';

describe('utf8Length', () => {
  it('matches TextEncoder for ASCII, 2-, 3- and 4-byte characters and lone surrogates', () => {
    for (const s of ['', 'abc', 'é', '€', '😀', 'a😀b€é', '\uD800', '\uDC00x', 'x\uD83D']) {
      expect(utf8Length(s), JSON.stringify(s)).toBe(utf8(s).length);
    }
  });
  it('fitsBytes uses cheap bounds and the exact length in between', () => {
    expect(fitsBytes('abc', 3)).toBe(true);
    expect(fitsBytes('abcd', 3)).toBe(false);
    expect(fitsBytes('€€', 6)).toBe(true);
    expect(fitsBytes('€€', 5)).toBe(false);
  });
});

describe('base64url', () => {
  it('round-trips bytes without padding', () => {
    for (let n = 0; n < 40; n++) {
      const b = new Uint8Array(n).map((_, i) => (i * 37 + n) & 255);
      const s = b64url(b);
      expect(s).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(fromB64url(s)).toEqual(b);
    }
  });
  it('refuses non-canonical text: other alphabets, padding, impossible lengths, non-zero trailing bits', () => {
    expect(fromB64url('ab+c')).toBeNull();
    expect(fromB64url('abc=')).toBeNull();
    expect(fromB64url('abcde')).toBeNull();
    expect(b64url(new Uint8Array([0xff]))).toBe('_w');
    expect(fromB64url('_x')).toBeNull(); // same byte, other trailing bits
  });
});

describe('canonicalJson', () => {
  it('sorts keys at every depth and writes no whitespace', () => {
    expect(canonicalJson({ b: 1, a: [true, null, { d: 'x', c: 2.5 }] })).toBe('{"a":[true,null,{"c":2.5,"d":"x"}],"b":1}');
  });
  it('is independent of key insertion order', () => {
    expect(canonicalJson({ x: 1, y: { p: 1, q: 2 } })).toBe(canonicalJson({ y: { q: 2, p: 1 }, x: 1 }));
  });
  it('sorts keys by UTF-16 code units, as RFC 8785 does', () => {
    expect(canonicalJson({ é: 1, z: 2, Z: 3, '😀': 4 })).toBe('{"Z":3,"z":2,"é":1,"😀":4}');
  });
  it('refuses values JSON cannot carry exactly', () => {
    for (const bad of [NaN, Infinity, undefined, () => 1, new Date(0), { a: undefined }, [1n]]) {
      expect(() => canonicalJson(bad), String(bad)).toThrow(CanonicalJsonError);
    }
    let deep: unknown = 1;
    for (let i = 0; i < 40; i++) deep = [deep];
    expect(() => canonicalJson(deep)).toThrow(/too deep/);
  });
  it('round-trips through JSON.parse to the same text', () => {
    const v = { s: 'a"b\\c\n\u2028', n: [0, -1.5, 1e21, 5e-7], o: {} };
    const c = canonicalJson(v);
    expect(canonicalJson(JSON.parse(c))).toBe(c);
  });
});
