// Neuroglancer's URL-safe form of JSON (packages/core/src/url-safe.ts, issue #120). The first cases are those of Neuroglancer's own
// src/util/json.spec.ts at the pinned commit.
import { describe, expect, it } from 'vitest';
import { urlSafeToJson } from '../src/index.js';

const parse = (x: string): unknown => JSON.parse(urlSafeToJson(x));
/** Neuroglancer's urlSafeStringify for plain values: strings in single quotes, "_" as the comma */
function stringify(x: unknown): string {
  const swap = (s: string) => s.replace(/['"]/g, (c) => (c === '"' ? "'" : '"'));
  if (typeof x === 'string') return swap(JSON.stringify(swap(x)));
  if (Array.isArray(x)) return `[${x.map(stringify).join('_')}]`;
  if (typeof x === 'object' && x !== null)
    return `{${Object.entries(x)
      .map(([k, v]) => `${stringify(k)}:${stringify(v)}`)
      .join('_')}}`;
  return JSON.stringify(x);
}

describe('urlSafeToJson', () => {
  it.each([
    [`{'a':'b'_'b':'c'}`, `{"a":"b","b":"c"}`],
    [`['a'_true]`, `["a",true]`],
    [`['a',true]`, `["a",true]`],
    [`["a","a'"]`, `["a","a'"]`],
    [`["a","a'","a'"]`, `["a","a'","a'"]`],
    [`'abc"'`, `"abc\\""`],
    [`'abc\\"'`, `"abc\\""`],
  ])('%s', (x, json) => expect(urlSafeToJson(x)).toBe(json));
  it('reads what Neuroglancer writes in this form', () => {
    for (const x of [
      1,
      'hello',
      { key: "'" },
      { key: `'"Hello"` },
      { a: ['_&,', 'x\\y', '\n', 'é\u2028'], b: { c: null, d: [1.5, -2e3, false] } },
    ])
      expect(parse(stringify(x))).toEqual(x);
  });
  it('leaves JSON as it is, and a comma, "_" or "&" inside a string too', () => {
    const json = JSON.stringify({ 'a_b&c,d': "it's", e: ['"', '\\', "\\'"] });
    expect(urlSafeToJson(json)).toBe(json);
    expect(parse(`['a_b&c,d'&1]`)).toEqual(['a_b&c,d', 1]);
  });
  it('a quote that nothing closes is not JSON, and a long one is read as fast as any other text', () => {
    for (const x of [`['a]`, `["a]`, `['a\\']`, `"\\''`, `'`, `['a'_'b]`]) expect(() => parse(x), x).toThrow();
    const start = performance.now();
    for (const x of ["'" + "\\'".repeat(500_000), '"' + "'".repeat(1_000_001)]) expect(() => parse(x)).toThrow();
    expect(performance.now() - start).toBeLessThan(5000); // quadratic work would take minutes
  });
});
