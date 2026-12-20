// Cancellation for segmentation jobs, on the platform's AbortController / AbortSignal (browsers, Web Workers and node all have
// them). A job checks its signal between steps (tiles, planes); work already started on a GPU finishes, its result is dropped
// (or kept in the tile cache for a later resume).

/** The error a cancelled job rejects with. `reason` says why (e.g. "the view moved", "superseded by a newer run"). */
export class CancelledError extends Error {
  override readonly name = 'CancelledError';
  constructor(readonly reason: string = 'cancelled') {
    super(reason);
  }
}

/** Whether an error is a cancellation (ours, or a DOMException AbortError from fetch and friends). */
export function isCancelled(e: unknown): boolean {
  if (e instanceof CancelledError) return true;
  const n = (e as { name?: unknown } | null)?.name;
  return n === 'CancelledError' || n === 'AbortError';
}

const reasonText = (r: unknown): string =>
  r instanceof CancelledError ? r.reason : r instanceof Error ? r.message : typeof r === 'string' ? r : 'cancelled';

/** Throw a CancelledError if the signal was aborted. */
export function throwIfCancelled(signal: AbortSignal | null | undefined): void {
  if (signal?.aborted) throw new CancelledError(reasonText(signal.reason));
}

/** Abort a controller with a CancelledError carrying `reason` (so every listener sees the same text). */
export function cancel(ctrl: AbortController, reason: string): void {
  if (!ctrl.signal.aborted) ctrl.abort(new CancelledError(reason));
}

/** The reason text of an aborted signal ('' while it is not aborted). */
export const cancelReason = (signal: AbortSignal): string => (signal.aborted ? reasonText(signal.reason) : '');

/**
 * Race a promise against a signal: rejects with CancelledError as soon as the signal aborts (the promise itself keeps
 * running; its result is ignored). Used so that a cancel is prompt even while a tile is still computing.
 */
export function raceCancel<T>(p: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) {
    p.catch(() => {});
    return Promise.reject(new CancelledError(reasonText(signal.reason)));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      p.catch(() => {});
      reject(new CancelledError(reasonText(signal.reason)));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** A controller that aborts when any of the given signals aborts (with that signal's reason). */
export function linkedController(...signals: (AbortSignal | null | undefined)[]): AbortController {
  const ctrl = new AbortController();
  for (const s of signals) {
    if (!s) continue;
    if (s.aborted) {
      ctrl.abort(s.reason);
      break;
    }
    s.addEventListener('abort', () => ctrl.abort(s.reason), { once: true });
  }
  return ctrl;
}
