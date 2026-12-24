// Types for demo/unpack.js, which packages/* tests import as '@legacy/unpack.js'.
/** what a pool needs of a Worker */
export interface Port {
  onmessage: ((e: { data: { id: number; values?: Uint16Array; error?: string } }) => void) | null;
  onerror: ((e: { message?: string; preventDefault?: () => void }) => void) | null;
  postMessage(m: { id: number; buf: Uint8Array; n: number }, transfer: Transferable[]): void;
  terminate(): void;
}
/** the `n` 16-bit values of a packed chunk (Blosc) */
export function unpackChunk(buf: Uint8Array, n: number): Uint16Array;
/** A few workers that share the work; the page does it itself when none can start or one stops. */
export class Unpackers {
  constructor(max: number, start: () => Port);
  /** no workers: the page unpacks */
  off: boolean;
  /** `buf` goes to the worker and cannot be used afterwards */
  unpack(buf: Uint8Array, n: number): Promise<Uint16Array>;
}
export const UNPACK: Unpackers;
