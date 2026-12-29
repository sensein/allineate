// Types for packages/app/site/unpack.js, which packages/* tests import as '@legacy/unpack.js'.
/** what a pool needs of a Worker */
export interface Port {
  onmessage: ((e: { data: { id: number; values?: Uint16Array; error?: string } }) => void) | null;
  onerror: ((e: { message?: string; preventDefault?: () => void }) => void) | null;
  onmessageerror: (() => void) | null;
  postMessage(m: { id: number; buf: Uint8Array; n: number; part?: readonly [number, number] }, transfer: Transferable[]): void;
  terminate(): void;
}
/** the `n` 16-bit values of a packed chunk (Blosc). `part`: [from, to), the values that are needed; the others may be 0 */
export function unpackChunk(buf: Uint8Array, n: number, part?: readonly [number, number]): Uint16Array;
/** A few workers that share the work, the coarsest level first; the page does it itself when none can start or one stops. */
export class Unpackers {
  /** chunks a worker has at a time */
  static EACH: number;
  /** `quiet`: ms after which a worker that has work and says nothing counts as stopped; `full`: chunks that may wait */
  constructor(max: number, start: () => Port, options?: { quiet?: number; full?: number });
  /** no workers: the page unpacks */
  off: boolean;
  /** chunks that no worker has yet */
  queue: { level: number }[];
  list: { jobs: Map<number, unknown> }[];
  /** called once, when the workers are given up */
  onstop: (e: Error) => void;
  /** called when a chunk leaves the queue */
  onroom: () => void;
  /** so many chunks of this level or a coarser one wait that no more should be read */
  full(level: number): boolean;
  /** `buf` goes to a worker and cannot be used afterwards; `signal`: not wanted any more; `here`: the page does it */
  unpack(
    buf: Uint8Array,
    n: number,
    options?: { level?: number; signal?: AbortSignal; here?: boolean; part?: readonly [number, number] },
  ): Promise<Uint16Array>;
}
export const UNPACK: Unpackers;
