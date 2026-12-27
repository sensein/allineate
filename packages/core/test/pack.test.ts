// A text as one word for a link (packages/core/src/pack.ts, #466). What a link makes of it: shared-view.test.ts.
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packText, TooLong, unpackText } from '../src/pack.js';

afterEach(() => vi.unstubAllGlobals());

describe('unpacking a word', () => {
  it('takes it in small pieces, and no more of them than it needs to see that the text is too long', async () => {
    const taken: number[] = [];
    // each byte becomes 1000: one piece alone holds more than the limit
    const makes = (c: Uint8Array, out: TransformStreamDefaultController) => {
      taken.push(c.length);
      out.enqueue(new Uint8Array(c.length * 1000));
    };
    vi.stubGlobal('DecompressionStream', function () {
      return new TransformStream({ transform: makes });
    });
    await expect(unpackText('A'.repeat(1_000_000), 2_000_000, 'deflate')).rejects.toBeInstanceOf(TooLong);
    expect(Math.max(...taken)).toBeLessThanOrEqual(4096);
    expect(taken.length).toBeLessThanOrEqual(2);
  });
  it('takes only the characters of a word, not all that the browser would read', async () => {
    const text = Array.from({ length: 200 }, (_, i) => (i * i * 7919).toString(36)).join(' ');
    const word = await packText(text, 2000, 'deflate');
    expect(word).toMatch(/-/); // both signs that a word has in place of others
    expect(word).toMatch(/_/);
    expect(await unpackText(word, 2000, 'deflate')).toBe(text);
    for (const w of [` ${word}`, `${word.slice(0, 9)}\n${word.slice(9)}`, word.replace(/[-_]/g, (c) => (c === '-' ? '+' : '/'))]) {
      expect(w).not.toBe(word);
      expect(atob(w.replace(/-/g, '+').replace(/_/g, '/'))).toBeTruthy(); // the browser reads it
      await expect(unpackText(w, 2000, 'deflate'), w).rejects.toThrow('cut or changed');
    }
  });
  it('gives only a text that is whole: bytes that are none are refused, and a mark at its start stays', async () => {
    const word = (b: number[]) => deflateSync(Buffer.from(b)).toString('base64url');
    expect(await unpackText(word([0x7b, 0x7d]), 100, 'deflate')).toBe('{}');
    await expect(unpackText(word([0x7b, 0xff, 0x7d]), 100, 'deflate')).rejects.toThrow('cut or changed');
    await expect(unpackText(word([0x7b, 0xc3]), 100, 'deflate')).rejects.toThrow('cut or changed');
    expect(await unpackText(word([0xef, 0xbb, 0xbf, 0x7b, 0x7d]), 100, 'deflate')).toBe('\ufeff{}');
  });
});
