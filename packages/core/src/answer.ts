// Reading an answer of a server that is not trusted to be small. Pure: the answer is given.
/** the text of an answer, or null when it is longer than `most` bytes: it is not read to its end then */
export async function textUpTo(r: Response, most: number): Promise<string | null> {
  const from = r.body?.getReader();
  if (!from) return '';
  const words = new TextDecoder();
  let [out, n] = ['', 0];
  for (;;) {
    const { done, value } = await from.read();
    if (done) return out + words.decode();
    n += value.length;
    if (n > most) {
      await from.cancel().catch(() => {});
      return null;
    }
    out += words.decode(value, { stream: true });
  }
}
