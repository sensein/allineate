// The requests that Neuroglancer dropped (issue #279). It asks for the parts of a volume from a worker of its own, and aborts the fetch
// when the view has moved on. Browsers do not tell the service worker, so the request kept its place there, and the page went on with work
// that nobody wanted. Now each request has a number in a header, and Neuroglancer's worker tells the numbers of those it aborted with a
// request of its own (scripts/neuroglancer/dropped-requests.patch). A number that never comes does no harm: the time limit of the request
// holds then. Not a BroadcastChannel: that would also reach the service workers of the other sites on this origin (nested-site.ts).

import { scopedPath } from './volumes.js';

/** the header with the number of a request */
export const REQUEST_NUMBER = 'x-request-number';
/** numbers kept of requests that are not here, and for how long (ms): the two are sent apart, so a request can come after its number */
const EARLY = 1000;
const EARLY_MS = 60_000;

/** The numbers in `<scope>virtual/dropped?<who asked>=<n>,<n>...`, as the header has them; null for any other address. */
export function droppedNumbers(url: string, scope: string): string[] | null {
  if (scopedPath(url, scope) !== 'virtual/dropped') return null;
  return [...new URL(url).searchParams].flatMap(([who, numbers]) => numbers.split(',').map((n) => `${who}-${n}`));
}

export class DroppedRequests {
  private readonly here = new Map<string, AbortController>();
  private readonly early = new Map<string, number>(); // number -> when it came

  /** A request was dropped: it ends now, or as soon as it comes. */
  drop(number: string): void {
    const request = this.here.get(number);
    if (request) return request.abort();
    const now = Date.now();
    this.early.set(number, now);
    for (const [n, came] of this.early) {
      if (this.early.size <= EARLY && now - came < EARLY_MS) break;
      this.early.delete(n);
    }
  }

  /** Answers a request. The signal that `answer` gets fires when it is dropped, or when the browser itself says so (`own`). */
  async serve<T>(number: string | null, own: AbortSignal | undefined, answer: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const request = new AbortController();
    const stop = () => request.abort();
    if (own?.aborted || (number !== null && this.early.delete(number))) stop();
    own?.addEventListener('abort', stop, { once: true });
    if (number !== null) this.here.set(number, request);
    try {
      return await answer(request.signal);
    } finally {
      own?.removeEventListener('abort', stop);
      if (number !== null) this.here.delete(number);
    }
  }
}
