// Job descriptions (pure). A segmentation job is described by its run parameters, the JSON object a segmentation layer's
// source URL carries (core SegmentationStore): the hook builds them for a new run, and a shared link hands the same object to
// whoever opens it. `describeJob` turns them into one normalized description (model, level, box, z planes, tiling), whatever
// the model, so a fresh run and a regeneration from a link go through the same code. Which backend runs a model, and what
// its output means, comes from the model registry (demo/models/registry.json), not from per-model branches.
import { canonicalJson } from './cache.js';
import type { OnnxFile, OnnxSpec } from './onnx.js';
import { rawSpec, type RawSpec } from './raw.js';
import type { SyntheticSpec } from './synthetic.js';
import type { Box } from './plan.js';

/** Run parameters as stored in a link: `kind` plus model-specific fields. */
export interface SegParams {
  kind: string;
  [k: string]: unknown;
}

/** The image a job reads: DANDI zarr ids (one strip, or a stitched slab), as in the layer source of the view. */
export interface JobSource {
  ids: string[];
  virtual?: boolean;
  seams?: boolean;
  /** the strips at corrected places (packages/core/src/join.ts) */
  joined?: boolean;
  /** a synthetic pyramid instead of DANDI data (benchmarks, tests) */
  synthetic?: SyntheticSpec;
  /** a raw float32 volume served by the site (fixed inputs of parity tests and benchmarks; same origin only) */
  raw?: RawSpec;
}

/** Tiling stored with a new run, so a link regenerates on the same tiles on any device that can hold them. */
export interface TileSpec {
  /** core side (voxels at the run level) */
  core: number;
  /** in-plane overlap read around each core */
  halo: number;
  align: 'box' | 'lattice';
}

/** z planes of a run: [zA, zB) is the slab the result belongs to, [zA2, zB2) what the model sees (with margin planes). */
export interface ZRange {
  zA: number;
  zB: number;
  zA2: number;
  zB2: number;
}

/** What a job's labels mean. */
export type OutputKind = 'instances' | 'classes' | 'regions' | 'labels';

export interface JobDescription {
  /** canonical text of the parameters (object keys sorted): the cache key of the whole run */
  key: string;
  params: SegParams;
  kind: string;
  /** model id in the registry ('python' for code from the Python panel) */
  model: string;
  level: number;
  /** level-local voxel box [y0, y1, x0, x1] */
  box: Box;
  z: ZRange;
  src: JobSource | null;
  /** tiling from the link (absent in links made before the runtime: the backend derives it) */
  tile: TileSpec | null;
  /** one pass over the whole box (region maps), no tiles */
  onePass: boolean;
  /** filled in by resolveJob from the registry: the backend, what the labels mean, a composite model's components */
  backend?: string;
  output?: OutputKind;
  components?: string[];
  /** a new run (not a regeneration from a link): backends may choose a tiling (TileSpec) that the link then stores */
  fresh?: boolean;
  /** exported networks (backend 'onnx'): the registry entry's onnx block and weight files */
  onnx?: OnnxSpec;
  files?: OnnxFile[];
  /** filled in by resolveJob: the identity of the model's weights or programs in the registry (weightsOf), part of the tile cache key */
  weights?: string;
}

/** The registry fields dispatch reads (a subset of @hwseg/models ModelEntry). */
export interface RegistryEntryLike {
  id: string;
  backend: string;
  task: string;
  components?: string[];
  [k: string]: unknown;
}
export interface RegistryLike {
  models: readonly RegistryEntryLike[];
}

/** Parameters kinds that name their model implicitly (links made by the pilot). Every other kind names it in `model` or is the model id. */
const KIND_MODEL: Record<string, string> = { hregions: 'hier_regions', regions: 'regions', py: 'python' };
/** Kinds that are not jobs: the page renders them itself (painted labels of the tracing module). */
export const RENDERED_KINDS: ReadonlySet<string> = new Set(['trace']);

const num = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new RangeError(`run parameters: ${what} is not a number`);
  return v;
};
const box4 = (v: unknown, what: string): Box => {
  if (!Array.isArray(v) || v.length !== 4) throw new RangeError(`run parameters: ${what} is not a [y0, y1, x0, x1] box`);
  return v.map((x, i) => num(x, `${what}[${i}]`)) as Box;
};
const source = (v: unknown): JobSource | null => {
  if (!v || typeof v !== 'object') return null;
  const s = v as { ids?: unknown; virtual?: unknown; seams?: unknown; joined?: unknown; synthetic?: unknown; raw?: unknown };
  if (!Array.isArray(s.ids) || !s.ids.every((x) => typeof x === 'string')) return null;
  const syn = s.synthetic as SyntheticSpec | undefined;
  const raw = rawSpec(s.raw);
  return {
    ids: s.ids as string[],
    ...(s.virtual ? { virtual: true } : {}),
    ...(s.seams ? { seams: true } : {}),
    ...(s.joined ? { joined: true } : {}),
    ...(syn && Array.isArray(syn.shape) && Array.isArray(syn.sp) ? { synthetic: syn } : {}),
    ...(raw ? { raw } : {}),
  };
};
const tileSpec = (v: unknown): TileSpec | null => {
  if (!v || typeof v !== 'object') return null;
  const t = v as Partial<TileSpec>;
  if (typeof t.core !== 'number' || !(t.core >= 1)) return null;
  return { core: Math.floor(t.core), halo: Math.max(0, Math.floor(Number(t.halo) || 0)), align: t.align === 'lattice' ? 'lattice' : 'box' };
};

/** The model a parameters object names. */
export function modelOf(P: SegParams): string {
  if (RENDERED_KINDS.has(P.kind)) throw new RangeError(`'${P.kind}' layers are rendered by the page, not computed by a model`);
  const implicit = KIND_MODEL[P.kind];
  if (implicit) return implicit;
  return typeof P.model === 'string' && P.model ? P.model : P.kind;
}

/** Normalize run parameters (a fresh run or a link) into a job description. Throws RangeError on malformed parameters. */
export function describeJob(P: SegParams): JobDescription {
  if (!P || typeof P !== 'object' || typeof P.kind !== 'string') throw new RangeError('run parameters need a kind');
  const model = modelOf(P);
  const key = canonicalJson(P);
  if (P.kind === 'py') {
    const v = (P.view ?? {}) as Record<string, unknown>;
    const zA = num(v.zA, 'view.zA');
    const zB = num(v.zB, 'view.zB');
    return {
      key,
      params: P,
      kind: P.kind,
      model,
      level: num(v.level, 'view.level'),
      box: box4(v.box, 'view.box'),
      z: { zA, zB, zA2: zA, zB2: zB },
      src: source(v.src),
      tile: null,
      onePass: true,
    };
  }
  const level = num(P.level, 'level');
  const box = box4(P.box, 'box');
  if (P.zl !== undefined && P.zA === undefined) {
    const zl = num(P.zl, 'zl');
    return {
      key,
      params: P,
      kind: P.kind,
      model,
      level,
      box,
      z: { zA: zl, zB: zl + 1, zA2: zl, zB2: zl + 1 },
      src: source(P.src),
      tile: null,
      onePass: true,
    };
  }
  const z = { zA: num(P.zA, 'zA'), zB: num(P.zB, 'zB'), zA2: num(P.zA2 ?? P.zA, 'zA2'), zB2: num(P.zB2 ?? P.zB, 'zB2') };
  if (!(z.zB > z.zA && z.zA2 <= z.zA && z.zB2 >= z.zB)) throw new RangeError(`run parameters: bad z planes ${JSON.stringify(z)}`);
  return { key, params: P, kind: P.kind, model, level, box, z, src: source(P.src), tile: tileSpec(P.tile), onePass: false };
}

/** The registry backend that runs a job ('pyodide' for Python code). Throws when the model is not in the registry. */
export function backendOf(job: JobDescription, reg: RegistryLike): string {
  if (job.model === 'python') return 'pyodide';
  const e = reg.models.find((m) => m.id === job.model);
  if (!e) throw new RangeError(`model '${job.model}' is not in the model registry`);
  return e.backend;
}

/** What a job's labels mean, from the registry task (cells: one id per object; vessels: classes; regions: region classes). */
export function outputOf(job: JobDescription, reg: RegistryLike): OutputKind {
  if (job.model === 'python') return 'labels';
  const task =
    reg.models.find((m) => m.id === job.model)?.task ?? (job.kind === 'vessels' ? 'vessels' : job.kind === 'cells' ? 'cells' : '');
  return task === 'cells' ? 'instances' : task === 'vessels' ? 'classes' : task === 'regions' ? 'regions' : 'labels';
}

/**
 * The identity of a model's weights in the registry (issue #111): the sha256 of every file its entry and its components list
 * (or the entry's `version`), so a registry that changes the weights under a session changes the tile cache key. '' when
 * the registry lists none (Python code, classical models without files).
 */
export function weightsOf(model: string, reg: RegistryLike): string {
  const ids: string[] = [];
  const add = (id: string, depth: number) => {
    const e = reg.models.find((m) => m.id === id);
    if (!e) return;
    const files = Array.isArray(e.files) ? (e.files as { sha256?: unknown; precision?: unknown }[]) : [];
    for (const f of files)
      if (typeof f?.sha256 === 'string') ids.push(`${typeof f.precision === 'string' ? f.precision + ':' : ''}${f.sha256}`);
    if (!files.length && typeof e.version === 'string') ids.push(`v${e.version}`);
    if (depth < 2) for (const c of e.components ?? []) add(c, depth + 1);
  };
  add(model, 0);
  return ids.join(',');
}

/**
 * The cache key prefix of a job's tiles (canonical JSON): everything that shapes a tile's output except the run box: the run
 * parameters, the backend and the registry's weights (weightsOf). What a tile actually ran on (execution provider, precision,
 * the weights loaded) is added per tile by the runner (TileVariant, runner.ts tileKey).
 */
export function tileKeyPrefix(job: JobDescription): string {
  const rest: Record<string, unknown> = { ...job.params };
  delete rest.box;
  delete rest.tile;
  return canonicalJson({ params: rest, backend: job.backend ?? null, weights: job.weights ?? null });
}

/** describeJob plus what the registry says about the model (backend, output, components): what a backend needs to run it. */
export function resolveJob(P: SegParams, reg: RegistryLike, o: { fresh?: boolean } = {}): JobDescription {
  const job = describeJob(P);
  job.backend = backendOf(job, reg);
  job.output = outputOf(job, reg);
  const entry = reg.models.find((m) => m.id === job.model);
  const comps = entry?.components;
  if (comps) job.components = comps.filter((c) => c !== 'exposure');
  job.weights = weightsOf(job.model, reg);
  if (entry && job.backend === 'onnx') {
    job.onnx = entry.onnx as OnnxSpec;
    job.files = entry.files as OnnxFile[];
  }
  if (o.fresh) job.fresh = true;
  return job;
}
