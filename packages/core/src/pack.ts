// A long text as one word for a link: packed with deflate, written in base64url. Review sets (#288) and shared views (#466) use it.
// Anybody can write a link, and a short word can hold a very long text, so unpacking stops at a limit. No DOM, no network.

/** the text is longer than the limit */
export class TooLong extends Error {}

/** the characters of a word */
export const WORD = /^[A-Za-z0-9_-]+$/;

/** The checksum of `deflate` finds a changed character. Review sets have none: the links that were sent stay as they are, and a set shows its hash. */
export type Packing = 'deflate' | 'deflate-raw';

/** What `t` makes of `bytes`, up to `max` bytes. It gets them in small pieces: one piece is unpacked whole, up to a thousand times as long. */
async function through(bytes: Uint8Array, t: CompressionStream | DecompressionStream, max: number, piece: number): Promise<Uint8Array> {
  const to = t.writable.getWriter();
  const out = (t.readable as ReadableStream<Uint8Array>).getReader();
  let over = false;
  void (async () => {
    for (let i = 0; i < bytes.length && !over; i += piece) await to.write(bytes.slice(i, i + piece));
    if (!over) await to.close();
  })().catch(() => {}); // what is wrong with the bytes comes out of `out` too
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await out.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      over = true;
      void out.cancel().catch(() => {});
      throw new TooLong(`larger than ${max} bytes`);
    }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** `text` as one word. Throws TooLong when it has more than `max` bytes, so that no link is made that cannot be read. */
export async function packText(text: string, max: number, form: Packing): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > max) throw new TooLong(`larger than ${max} bytes`);
  const b = await through(bytes, new CompressionStream(form), Infinity, bytes.length);
  const s: string[] = [];
  for (let i = 0; i < b.length; i += 8192) s.push(String.fromCharCode(...b.subarray(i, i + 8192)));
  return btoa(s.join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The very text of a word. Throws TooLong for a word that is longer than `max` bytes can need, and as soon as more than `max` bytes have
 * come out; another error for a word that is cut or changed.
 */
export async function unpackText(word: string, max: number, form: Packing): Promise<string> {
  try {
    if (word.length > 1.4 * max) throw new TooLong(`packed, it is larger than ${max} bytes`); // bytes that do not get shorter need 1.34 characters each
    if (!WORD.test(word)) throw new Error('not a word');
    const raw = atob(word.replace(/-/g, '+').replace(/_/g, '/'));
    const b = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await through(b, new DecompressionStream(form), max, 4096));
  } catch (e) {
    if (e instanceof TooLong) throw e;
    throw new Error('the link is cut or changed', { cause: e });
  }
}
