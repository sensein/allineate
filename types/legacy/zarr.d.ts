// Types for the parts of packages/app/site/zarr.js (not yet migrated) that packages/* import as '@legacy/zarr.js'.

/** A pyramid that crops are read from (Zarr or Slab): log(I + 1), z y x. */
interface VolumeLike {
  levels: { sp: number[]; shape: number[]; [k: string]: unknown }[];
  top: number;
  crop(
    level: number,
    z0: number,
    z1: number,
    y0: number,
    y1: number,
    x0: number,
    x1: number,
    valid?: Uint8Array,
    signal?: AbortSignal,
  ): Promise<Float32Array>;
}

export interface ZarrLevel {
  path: string;
  shape: number[];
  chunks: number[];
  /** Zarr v3: how many chunks a file holds along each axis */
  shard?: number[];
  sp: number[];
  tr: number[];
  origin?: number[];
  /** a slab, after widen(): as in LevelGeometry (packages/core/src/volumes.ts) */
  start?: number[];
  frame?: { from: number[]; to: number[] };
  [k: string]: unknown;
}
/** strips the archive does not hold completely, found so far: zarr id -> what it lacks */
export const lacking: Map<string, 'data' | 'place' | 'image'>;
/** what the metadata of a strip say, in either form (issue #242): voxel size and place of each level, and of level 0 before its correction */
export function describe(doc: unknown): {
  v: 2 | 3;
  levels: { path: string; sp: number[]; tr: number[] }[] | null;
  before: { sp: number[]; tr: number[] } | null;
  /** oldest first */
  was: string[];
  filled: boolean;
};
/** images that took the place of others (issue #242), of those read so far: id -> the ids before it, oldest first, and whether it has empty parts now */
export const replaced: Map<string, { was: string[]; filled: boolean; moved?: number }>;
/**
 * whether what names the image `kept` (zarr ids joined by "+") was made on the image `now`: null when not, or the strips that got room for missing
 * camera images since (without any, labels hold), and those of a slab that lie elsewhere since, with how far (um)
 */
export function madeOn(kept: string, now: string): { filled: string[]; moved: [string, number][] } | null;
/**
 * where a strip lies as its file states it (um, z y x), or null when it gives none; for a file with a correction the place before it, or with
 * `alone` the corrected one
 */
export function statedPlace(id: string, alone?: boolean): Promise<number[] | null>;
/**
 * One memory budget for the chunk caches of every open zarr (security review #26, L2): `lru` maps `<zarr serial>/<chunk key>`
 * to the chunk's zarr, key and bytes, least recently used first; past `max` bytes the oldest go, whichever zarr holds them.
 * `onshort` is called when the device has no more memory; `max` never goes below `least` then. `freed`: when that was (ms)
 */
export const CHUNK_CACHE: {
  max: number;
  least: number;
  bytes: number;
  lru: Map<string, { z: Zarr; key: string; n: number }>;
  onshort: () => void;
  freed: number;
};
/** whether a read failed because the device has no more memory */
export function outOfMemory(e: unknown): boolean;
/** memory is short: empties the cache and halves its limit, once in 5 s; `tell` false: without a call of `onshort` */
export function freeChunks(tell?: boolean): void;
/** strips that say 1 um where all others of the slab agree on another size: id -> what the file says, and what is used (um; z, y, x) */
export const resized: Map<string, { said: number[]; used: number[] }>;
export function agreedSize(sizes: readonly (readonly number[])[]): { strip: number; used: readonly number[] } | null;
export class Zarr implements VolumeLike {
  /** `keep` false: its chunks are not kept */
  constructor(id: string, keep?: boolean);
  /** this zarr's decoded chunks (`<level>/<cz>/<cy>/<cx>`), and their bytes; CHUNK_CACHE bounds them */
  cache: Map<string, Uint16Array>;
  bytes: number;
  /** ms to wait before each retry of a failed chunk fetch (backoff) */
  static retryDelays: number[];
  /** ms without anything from the archive until a read is given up, and tried again */
  static quietLimit: number;
  static reads: typeof READS;
  base: string;
  stat: { inflight: number; chunks: number; bytes: number };
  /** chunks being fetched (shared by every caller of the same chunk) */
  inflight: Map<string, unknown>;
  /** the read-slot limiter */
  lim: { run: number };
  levels: ZarrLevel[];
  top: number;
  /** level 0 as stated before the correction that the file carries (issue #242); null without one */
  before?: { sp: number[]; tr: number[] } | null;
  /** the zarrs that stood in its place before, oldest first, and whether it has empty parts now where camera images were missing */
  was?: string[];
  filled?: boolean;
  /** in a slab, for a file that carries its correction: the corrected place. `levels` has the stated one there */
  placed?: { at: number[]; h: number; filled: boolean };
  /**
   * `ends`: only the finest and the coarsest level are read, or with 'top' the coarsest alone; the others are null then; `later`: behind
   * all other reads until it fires; `signal`: stops the read
   */
  init(ends?: boolean | 'top', later?: AbortSignal, signal?: AbortSignal): Promise<void>;
  /**
   * whether the archive holds the whole strip, a part, or no chunk of it; null when its answer does not tell. Rejects when the archive
   * gives no answer, or when `signal` fires. `delays`: ms before each new try after a broken connection
   */
  held(signal?: AbortSignal, delays?: number[]): Promise<'all' | 'part' | 'none' | null>;
  /**
   * one decoded chunk (uint16, C order); 404/403 = missing (all 0, cached); a failed fetch is retried, then rejects
   * (`transient`), never read as 0. `signal` ends this caller's wait (and the fetch once nobody waits). `part`: as for unpackChunk, for
   * a zarr that keeps nothing
   */
  chunk(level: number, cz: number, cy: number, cx: number, signal?: AbortSignal, part?: readonly [number, number]): Promise<Uint16Array>;
  /** log(I+1); `valid` (same length) is set to 1 where the raw value is not 0 (no data otherwise) */
  crop(
    level: number,
    z0: number,
    z1: number,
    y0: number,
    y1: number,
    x0: number,
    x1: number,
    valid?: Uint8Array,
    signal?: AbortSignal,
  ): Promise<Float32Array>;
  /** the stored counts of a box */
  counts(level: number, z0: number, z1: number, y0: number, y1: number, x0: number, x1: number, signal?: AbortSignal): Promise<Uint16Array>;
}
/** what an even slab asks of its field (packages/core/src/illumination.ts) */
interface EvenValues {
  corrected(id: string, sp: readonly number[], box: readonly number[], raw: Uint16Array): Float32Array;
  correct(id: string, sp: readonly number[], box: readonly number[], raw: Uint16Array): Float32Array;
}
/** What Slab.joined asks of a StripJoin (packages/core/src/join.ts) */
export interface StripPlaces {
  strips: readonly { placed?: { filled: boolean } }[];
  /** the strips with a known place, from top to bottom */
  order: readonly number[];
  /** from where to where the strips reach at a level, in voxels of the page (z, y, x) */
  reach(level: number): { from: readonly number[]; to: readonly number[] };
  stripAt(level: number, y: number): number;
  shift(i: number, level: number, y: number): [number, number, number];
  share(i: number, level: number, y: number): number;
  gain(i: number, level: number, y: number, even: boolean): number;
}
/** The line all strips wait in for the archive: the coarsest level first, then who came first; an aborted read leaves it. */
export class Line {
  /** `wait`: whether no read of this level may start now; call `next` when that changes */
  constructor(n: number, wait?: (level: number) => boolean);
  next(): void;
  /** reads under way */
  run: number;
  q: { level: number }[];
  go<T>(level: number, fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}
export const LINE: Line;
/**
 * the reads from the archive that run now, each with a time limit for silence; `heard`: when something last came (Date.now()); `answered`: when the
 * latest of those that were answered was asked for; `hear`: something came, `answered` for a read of another copy of the file; a read's `last`: when
 * something last came that counts for it, `small`: it is a small file or a list of files
 */
export const READS: {
  on: Set<{ last: number; small: boolean }>;
  heard: number;
  /** when the last read was asked for: ms, no two alike */
  n: number;
  answered: number;
  all: boolean;
  /** how many parts are on their way that are heard only when they are whole (the MRI) */
  outside: number;
  hear(answered?: number): void;
  /** each second: what came for `other`, the copy of the file in the viewer's frame */
  follow(other?: Pick<typeof READS, 'heard' | 'answered' | 'outside'> | null): void;
  /** whether nothing came for too long for what waits since `since` */
  late(since: number): boolean;
  go<T>(
    signal: AbortSignal,
    read: (signal: AbortSignal, came: () => void) => Promise<T>,
    how?: { behind?: boolean; small?: boolean },
  ): Promise<T>;
};

/** Several strips stacked along y (a stitched slab), with the same interface as Zarr. */
export class Slab implements VolumeLike {
  /** `keep` false: nothing that is read is kept (small pictures) */
  constructor(ids: string[], keep?: boolean);
  levels: ZarrLevel[];
  top: number;
  /**
   * `ends`: only the finest and the coarsest level are read, or with 'top' the coarsest alone; the others are null then; `later`: behind
   * all other reads until it fires
   */
  init(ends?: boolean | 'top', later?: AbortSignal): Promise<void>;
  members: Zarr[];
  /** the zarr ids of the members */
  ids: string[];
  /** the ids left out because the archive does not hold them completely (after init) */
  lacks: string[];
  /** the ids for a volume id: `ids` and `dropped`, in the order given (after init) */
  listed: string[];
  /** ids and strips left out because the archive states them on top of others; joined() shows them again where they belong (after init) */
  dropped?: string[];
  spare?: Zarr[];
  /** the same slab with even illumination (packages/core/src/illumination.ts); shares the strips and their chunk cache */
  even(field: EvenValues): Slab;
  /** makes the grid large enough for the strips at corrected places too; its zero point stays */
  widen(join: StripPlaces): Slab;
  /** the same slab with its strips at corrected places, the sharper one where two overlap (packages/core/src/join.ts); alone or after even().
   *  `own`: every voxel as stored in one strip, not mixed and without the change of brightness (models and Python) */
  joined(join: StripPlaces, own?: boolean): Slab;
  /** the box as 16-bit counts, what the viewer shows */
  counts(level: number, z0: number, z1: number, y0: number, y1: number, x0: number, x1: number, signal?: AbortSignal): Promise<Uint16Array>;
  /** the whole coarsest level at its planes [z0, z1), read into the chunk cache */
  preview(z0: number, z1: number): Promise<void>;
  /** the seam correction, set only once every pair was estimated */
  seam?: Map<number, unknown>;
  setSeams(on: boolean, signal?: AbortSignal): Promise<void>;
  /** with `valid`: 1 where some strip has a raw value other than 0, and raw-0 voxels stay out of the blend */
  crop(
    level: number,
    z0: number,
    z1: number,
    y0: number,
    y1: number,
    x0: number,
    x1: number,
    valid?: Uint8Array,
    signal?: AbortSignal,
  ): Promise<Float32Array>;
}
