// Reading an answer of a server that is not trusted to be small. Pure: the answer is given.

/** ms without an answer after which a read from an archive counts as failed: a connection that stalls gives no error by itself (as Zarr.quietLimit, #268) */
export const STALLED = 60_000;
/**
 * The signal of one try of a read. It fires when `ms` have passed since the start or the last `again`, or when the caller's `stop` does;
 * `done` takes the timer and the listener away. Not AbortSignal.any, which Safari has from 17.4 on, Firefox from 124, Chrome from 116.
 */
export function timeLimit(stop?: AbortSignal, ms = STALLED): { signal: AbortSignal; again: () => void; done: () => void } {
  const c = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const again = () => {
    clearTimeout(timer);
    timer = setTimeout(() => c.abort(new Error(`nothing came for ${ms / 1000} s`)), ms);
  };
  const given = () => c.abort(stop!.reason);
  if (stop?.aborted) given();
  else {
    stop?.addEventListener('abort', given);
    again();
  }
  const done = () => {
    clearTimeout(timer);
    stop?.removeEventListener('abort', given);
  };
  return { signal: c.signal, again, done };
}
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
