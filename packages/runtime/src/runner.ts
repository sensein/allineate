// The job runner (pure orchestration; the backend does the compute): prepare, tile centre first, guard memory, run tiles one
// after the other with a cancellation check before each, reuse cached tiles (resume), report progress, and assemble the
// result as label blocks for the segmentation volume (core SegmentationStore). The same function runs a fresh view and a
// regeneration from a shared link: only the job description differs.
import type { LabelBlock } from '@hwseg/core';
import { outputBytes, type Backend, type Detection, type PreparedJob, type TileOutput, type TileVariant } from './backend.js';
import { ByteLru, canonicalJson } from './cache.js';
import { raceCancel, throwIfCancelled } from './cancel.js';
import { tileKeyPrefix, type JobDescription } from './job.js';
import { decodeChannels } from './onnx.js';
import { FeatherAssembler, boxArea, clampBox, planTiles, type Tile } from './tiler.js';

export interface RunLimits {
  /**
   * memory guard: most bytes of labels one result may hold (4 bytes per voxel); farther tiles are not run beyond it, and a run
   * whose first tile alone exceeds it is refused. With a cache, also what its shared budget leaves (ByteLru.available).
   */
  maxResultBytes: number;
  /** most tiles one run may use (time guard) */
  maxTiles: number;
}
/** Defaults: a result of up to 768 MiB of labels and 400 tiles (the pilot stopped at the 100 tiles nearest the centre). */
export const DEFAULT_LIMITS: RunLimits = { maxResultBytes: 768 * 2 ** 20, maxTiles: 400 };

export interface RunProgress {
  key: string;
  phase: 'prepare' | 'prepared' | 'tile' | 'done';
  /** tiles finished (computed or from the cache) and tiles to run */
  done: number;
  total: number;
  cached: number;
  tile?: Tile;
  seconds: number;
  /** the execution provider as soon as it is known ('prepared', then each 'tile'): its reason and a WebGPU fallback note */
  ep?: { ep: string; epReason?: string; epFallback?: string };
}

/** The provider fields of a backend's info, or nothing for a backend without one. */
const epOf = (info: Record<string, unknown> | undefined): Pick<RunProgress, 'ep'> => {
  const i = info as { ep?: unknown; epReason?: unknown; epFallback?: unknown } | undefined;
  if (!i || typeof i.ep !== 'string') return {};
  return {
    ep: {
      ep: i.ep,
      ...(typeof i.epReason === 'string' ? { epReason: i.epReason } : {}),
      ...(typeof i.epFallback === 'string' ? { epFallback: i.epFallback } : {}),
    },
  };
};

export interface RunOptions extends Partial<RunLimits> {
  signal?: AbortSignal;
  /** finished tiles, keyed by job parameters and tile: a re-run resumes, a cancelled tile's late result is kept */
  cache?: ByteLru<TileOutput> | null;
  onProgress?: (p: RunProgress) => void;
  /** status messages from the backend while a tile runs */
  say?: (text: string) => void;
  /** priority centre (y, x) in level voxels (default: the box centre) */
  center?: readonly [number, number];
  /** feather backends: also return the blended float outputs (JobResult.float; for parity tests) */
  keepFloat?: boolean;
  /**
   * awaited before each tile: the scheduler may run a more urgent job there (JobContext.pause, issue #110); the tile in flight
   * is never interrupted
   */
  pause?: () => Promise<void>;
  /**
   * wraps prepare, which needs no slot: the scheduler may run a more urgent job meanwhile, and the job goes on once it has the
   * slot again (JobContext.pauseDuring, issue #255)
   */
  pauseDuring?: <T>(work: Promise<T>) => Promise<T>;
}

/** Blended float outputs over one tile core (level voxels, half-open), one array per channel (z, y, x). */
export interface FloatBlock {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
  data: Float32Array[];
}

export interface JobResult {
  blocks: LabelBlock[];
  comps: Detection[];
  extra?: Record<string, Uint8Array>;
  /** what the backend reported with its last computed tile (TileOutput.info) */
  info?: Record<string, unknown>;
  /** what the tiles ran on (weights, execution provider, precision): prepare's, or the last computed tile's (TileVariant) */
  variant?: TileVariant;
  /** tiles over the box, tiles run (or reused), tiles reused from the cache, tiles left out by the guards */
  nTiles: number;
  nUsed: number;
  cached: number;
  skipped: number;
  /** every tile of the box was run */
  complete: boolean;
  /** why tiles were left out */
  reason?: string;
  seconds: number;
  /** compute time of each tile that was not cached (ms) */
  tileMs: number[];
  prep: PreparedJob;
  /** feather backends with keepFloat: the blended outputs per core, and the names of their channels */
  float?: FloatBlock[];
  channels?: string[];
}

/** What is said of a run that left out tiles: how much of the view has a result, and what to do (issue #421). */
export const partialText = (r: Pick<JobResult, 'nUsed' | 'nTiles' | 'reason'>): string =>
  `only part of the view was run: ${r.nUsed} of ${r.nTiles} tiles, from the center out${r.reason ? ` (${r.reason})` : ''}. ` +
  'Zoom in, or move, and run again';

/** The tiles of a prepared job, centre first (one tile over the whole box for a one-pass job). */
export function tilesFor(job: JobDescription, prep: PreparedJob, center?: readonly [number, number]): Tile[] {
  if (prep.core === null) return [{ index: 0, row: 0, col: 0, core: job.box, read: job.box, priority: 0 }];
  return planTiles(job.box, { core: prep.core, halo: prep.halo, bounds: prep.bounds, align: prep.align, ...(center ? { center } : {}) });
}

/**
 * Memory and time guard: the tiles (centre first) a run may use within the limits, and the bytes of labels they make; the
 * rest are skipped. A first tile larger than the result cap is not admitted either (`use` is empty: the run is refused).
 */
export function guardTiles(
  tiles: readonly Tile[],
  planes: number,
  limits: RunLimits,
): { use: Tile[]; skipped: number; reason?: string; bytes: number } {
  const use: Tile[] = [];
  let bytes = 0;
  let reason: string | undefined;
  for (const t of tiles) {
    const b = 4 * planes * boxArea(t.core);
    if (use.length >= limits.maxTiles) {
      reason = `more than ${limits.maxTiles} tiles`;
      break;
    }
    if (bytes + b > limits.maxResultBytes) {
      reason = `the result would exceed ${Math.round(limits.maxResultBytes / 2 ** 20)} MiB of labels`;
      if (!use.length) reason = `its first tile alone would exceed ${Math.round(limits.maxResultBytes / 2 ** 20)} MiB of labels`;
      break;
    }
    bytes += b;
    use.push(t);
  }
  return { use, skipped: tiles.length - use.length, ...(reason ? { reason } : {}), bytes };
}

/**
 * The job over its run box clipped to the level's shape (`prep.bounds`, known once the backend has prepared it), so tiles are
 * never planned over voxels the level does not have (issue #112). A box that does not overlap the level is refused.
 */
export function clampJob(job: JobDescription, prep: PreparedJob): JobDescription {
  const box = clampBox(job.box, prep.bounds);
  if (!(box[1] > box[0] && box[3] > box[2])) {
    throw new RangeError(`the run box ${JSON.stringify(job.box)} does not overlap level ${job.level} (${prep.bounds.join(' x ')} voxels)`);
  }
  return box.every((v, i) => v === job.box[i]) ? job : { ...job, box };
}

/**
 * Cache key of one tile of a job: the job's prefix (tileKeyPrefix), what the tile runs on (TileVariant: weights, execution
 * provider, precision; prepare's by default), the halo and the tile's boxes.
 */
export const tileKey = (prefix: string, prep: PreparedJob, t: Tile, variant: TileVariant | undefined = prep.variant): string =>
  `${prefix}|${canonicalJson(variant ?? {})}|${prep.halo}|${t.read.join(',')}|${t.core.join(',')}`;

function offsetIds(lab: Uint32Array, base: number): Uint32Array {
  if (!base) return lab;
  const out = new Uint32Array(lab.length);
  for (let i = 0; i < lab.length; i++) out[i] = lab[i] ? lab[i]! + base : 0;
  return out;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Run a job on a backend. Rejects with CancelledError as soon as `signal` aborts (the tile in flight finishes in the background).
 * With a cache, the result's bytes are reserved in the cache's shared budget while the job runs (ByteLru.reserve, issue #112).
 * While it waits in `pause` for a run that goes first, it holds only the labels of its finished tiles, so that run may use the
 * rest; it takes the rest again when it goes on (issue #232).
 */
export async function runJob(job: JobDescription, backend: Backend, o: RunOptions = {}): Promise<JobResult> {
  let release: (() => void) | undefined;
  return runTiles(job, backend, o, (r) => (release = r)).finally(() => release?.());
}

async function runTiles(job: JobDescription, backend: Backend, o: RunOptions, hold: (release: () => void) => void): Promise<JobResult> {
  const t0 = now();
  const { signal, onProgress } = o;
  const limits: RunLimits = {
    maxResultBytes: o.maxResultBytes ?? DEFAULT_LIMITS.maxResultBytes,
    maxTiles: o.maxTiles ?? DEFAULT_LIMITS.maxTiles,
  };
  const seconds = () => (now() - t0) / 1000;
  throwIfCancelled(signal);
  onProgress?.({ key: job.key, phase: 'prepare', done: 0, total: 0, cached: 0, seconds: 0 });
  const ctx = { ...(signal ? { signal } : {}), ...(o.say ? { say: o.say } : {}) };
  // a model to load and compile, the level's metadata to read: a more urgent job may run meanwhile (issue #255)
  const prepared = backend.prepare(job, ctx);
  const prep = await raceCancel(o.pauseDuring ? o.pauseDuring(prepared) : prepared, signal);
  onProgress?.({ key: job.key, phase: 'prepared', done: 0, total: 0, cached: 0, seconds: seconds(), ...epOf(prep.info) });
  job = clampJob(job, prep);
  const cache = prep.caps.cacheable === false ? null : (o.cache ?? null);
  const tiles = tilesFor(job, prep, o.center);
  const planes = job.z.zB2 - job.z.zA2;
  // the result shares the cache's budget with the cached tiles and the other runs in progress: tiles are evicted to make room
  // for it (reserve) rather than the run refused; only what the other runs hold limits it
  if (o.cache) limits.maxResultBytes = Math.min(limits.maxResultBytes, o.cache.available);
  const guard = guardTiles(tiles, planes, limits);
  const { use, bytes } = guard;
  let { skipped, reason } = guard;
  if (tiles.length && !use.length) throw new RangeError(`run refused: ${reason}; zoom in or run fewer planes`);
  let release = (): void => {};
  const reserve = (b: number): void => {
    release();
    hold((release = o.cache!.reserve(b)));
  };
  if (o.cache) reserve(bytes);
  const prefix = tileKeyPrefix(job);
  const blocks: LabelBlock[] = [];
  const comps: Detection[] = [];
  const tileMs: number[] = [];
  let extra: Record<string, Uint8Array> | undefined;
  let info: Record<string, unknown> | undefined;
  let idBase = 0;
  let cached = 0;
  // float outputs (backend blend 'feather'): overlapping tiles are averaged, and each core is decoded into labels once final
  const asm = prep.caps.blend === 'feather' ? new FeatherAssembler(use, job.box, prep.halo, planes) : null;
  const float: FloatBlock[] = [];
  let channels: string[] | undefined;
  const { zA, zB, zA2 } = job.z;
  // what the tiles run on: prepare's expectation, then what the last computed tile reported (a WebGPU run that fell back to
  // WASM runs the rest of the job on WASM): cached tiles are looked up under it
  let variant = prep.variant;
  // labels of the tiles done, as guardTiles counts them
  let made = 0;
  for (let i = 0; i < use.length; i++) {
    const t = use[i]!;
    if (o.pause) {
      // while a run that goes first has the slot, this one keeps reserved only what it made, and that run may use the rest
      // (issue #232); it takes the rest again when it goes on
      if (o.cache) reserve(made);
      await o.pause();
      if (o.cache && bytes - made > o.cache.available) {
        // only runs side by side (scheduler concurrency above 1) can hold that room now: rather than exceed the budget, the run
        // ends here (with feather blending, also without the cores whose neighbours did not run)
        if (!i) throw new RangeError('run refused: the runs in progress hold the memory its result needs; zoom in or run fewer planes');
        reason = `the runs in progress held the memory of its last ${use.length - i} tiles`;
        skipped += use.length - i;
        use.length = i;
        break;
      }
      if (o.cache) reserve(bytes);
    }
    throwIfCancelled(signal);
    let out = cache?.get(tileKey(prefix, prep, t, variant));
    if (out) cached++;
    else {
      const ts = now();
      const asked = variant;
      const p = backend.runTile(prep, job, t, ctx);
      // a tile still computing when the job is cancelled is kept for a later run of the same job (resume), under what it ran on
      if (cache) p.then((r) => cache.set(tileKey(prefix, prep, t, r.variant ?? asked), r, outputBytes(r))).catch(() => {});
      out = await raceCancel(p, signal);
      if (out.variant) variant = out.variant;
      tileMs.push(now() - ts);
    }
    const [y0, y1, x0, x1] = t.core;
    if (asm) {
      if (!out.float) throw new Error(`${backend.id}: a blending backend returned no float outputs`);
      channels ??= out.channels;
      for (const b of asm.add(t, out.float)) {
        const [by0, by1, bx0, bx1] = b.tile.core;
        const d = decodeChannels(prep.decode ?? { kind: 'threshold' }, b.data, [planes, by1 - by0, bx1 - bx0]);
        blocks.push({ x0: bx0, x1: bx1, y0: by0, y1: by1, z0: zA2, z1: zA2 + planes, lab: offsetIds(d.lab, d.n ? idBase : 0) });
        // objects found in the core (core-local voxels) whose center lies in the job's slab, in level coordinates
        for (const c of d.objs)
          if (zA2 + c.z >= zA - 0.5 && zA2 + c.z < zB - 0.5) comps.push({ ...c, x: bx0 + c.x, y: by0 + c.y, z: zA2 + c.z });
        idBase += d.n;
        if (o.keepFloat) float.push({ x0: bx0, x1: bx1, y0: by0, y1: by1, z0: zA2, z1: zA2 + planes, data: b.data });
      }
    } else if (out.blocks) blocks.push(...out.blocks);
    else blocks.push({ x0, x1, y0, y1, z0: out.z0, z1: out.z1, lab: offsetIds(out.lab, out.n ? idBase : 0) });
    for (const c of out.objs ?? []) comps.push({ ...c });
    if (out.extra && prep.core === null) extra = out.extra;
    if (out.info) info = out.info;
    idBase += out.n;
    made += 4 * planes * boxArea(t.core);
    onProgress?.({
      key: job.key,
      phase: 'tile',
      done: i + 1,
      total: use.length,
      cached,
      tile: t,
      seconds: seconds(),
      ...epOf(info ?? prep.info),
    });
  }
  onProgress?.({ key: job.key, phase: 'done', done: use.length, total: use.length, cached, seconds: seconds() });
  return {
    blocks,
    comps,
    ...(extra ? { extra } : {}),
    ...(info ? { info } : {}),
    ...(variant ? { variant } : {}),
    nTiles: tiles.length,
    nUsed: use.length,
    cached,
    skipped,
    complete: skipped === 0,
    ...(reason ? { reason } : {}),
    seconds: seconds(),
    tileMs,
    prep,
    ...(o.keepFloat && asm ? { float } : {}),
    ...(channels ? { channels } : {}),
  };
}
