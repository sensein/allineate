// The page's side of the worker that aligns two pictures (worker.ts).
import type { FitAnswer, FitReply, FitRequest } from './worker.js';

type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;
/** A fit in a worker of its own; null when `signal` stopped it. */
export function fitInWorker(
  make: () => WorkerLike,
  q: FitRequest,
  o: { signal?: AbortSignal; told?: (done: number) => void } = {},
): Promise<FitAnswer | null> {
  if (o.signal?.aborted) return Promise.resolve(null);
  const w = make();
  const stop = () => end(null);
  let end: (a: FitAnswer | null) => void = () => {};
  return new Promise<FitAnswer | null>((ok, no) => {
    end = ok;
    o.signal?.addEventListener('abort', stop);
    w.onmessage = (e: MessageEvent<FitReply>) => {
      const r = e.data;
      if ('done' in r) o.told?.(r.done);
      else if ('answer' in r) ok(r.answer);
      else no(new Error(r.error));
    };
    w.onerror = (e) => no(new Error((e as ErrorEvent).message || 'the worker did not start'));
    w.postMessage(q);
  }).finally(() => {
    o.signal?.removeEventListener('abort', stop);
    w.terminate();
  });
}
