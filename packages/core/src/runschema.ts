// The run-parameter schema shared by the writers of run parameters (the viewer hook and the job runtime, #4) and their reader
// (checkRunParams in sanitize.ts, issue #69; #133). A segmentation layer's source URL carries its run parameters
// (`virtual/seg/<id>`): whoever opens a link or a project file regenerates the layer from them, so writer and reader must
// agree on every field. This module holds what both sides need: the schema version, the fields of each kind, the tiling a
// run may store (#4) and the registry fields an exported-network run (#15, `kind: 'onnx'`) is checked against. Pure: no DOM,
// no network. The runtime imports it from @hwseg/core.
//
// Versions (`RUN_SCHEMA_VERSION`; a writer may record it as `v`, a reader refuses a newer one):
//   1: the pilot's kinds (cells, vessels, regions, hregions, reference models, py, trace), no tiling.
//   2: `tile: {core, halo, align}` on tiled runs (the job runtime, #4), and `kind: 'onnx'` with `model`, an optional
//      `precision` and `tile` (exported networks, #15).

export const RUN_SCHEMA_VERSION = 2;

/** Fields of each kind (reference models share one entry, `ref`; their kind is the model id). */
export const RUN_FIELDS = {
  cells: ['family', 'model', 'level', 'box', 'zA', 'zB', 'zA2', 'zB2', 'rec', 'src', 'tile'],
  vessels: ['family', 'model', 'level', 'box', 'zA', 'zB', 'zA2', 'zB2', 'rec', 'src', 'tile'],
  regions: ['level', 'zl', 'box', 'rec', 'src'],
  hregions: ['level', 'zl', 'box', 'src'],
  ref: ['model', 'level', 'box', 'zA', 'zB', 'zA2', 'zB2', 'diamUm', 'norm', 'rec', 'src', 'tile'],
  onnx: ['model', 'level', 'box', 'zA', 'zB', 'zA2', 'zB2', 'src', 'precision', 'tile'],
  py: ['name', 'code', 'view'],
  trace: ['task', 'doc', 'level', 'src', 'loaded'],
} as const satisfies Record<string, readonly string[]>;
export type RunFieldKind = keyof typeof RUN_FIELDS;

/** Fields a kind may leave out (`kind:field`). */
export const RUN_OPTIONAL: ReadonlySet<string> = new Set([
  'rec:cells',
  'rec:vessels',
  'loaded:trace',
  'tile:cells',
  'tile:vessels',
  'tile:ref',
  'tile:onnx',
  'precision:onnx',
]);

/** Fields that appeared in a schema version (absent: version 1). A run that declares an older `v` may not carry them. */
export const RUN_FIELD_SINCE: Readonly<Record<string, number>> = { tile: 2, precision: 2 };
/** Kinds that appeared in a schema version (absent: version 1). */
export const RUN_KIND_SINCE: Readonly<Record<string, number>> = { onnx: 2 };

/** Registry backends by how they tile (runtime geometry.ts: PROGRAM_BACKENDS, REF_BACKENDS, ONNX_BACKENDS). */
export const PROGRAM_BACKENDS: ReadonlySet<string> = new Set(['webgpu-program', 'webgpu-hier']);
export const REF_BACKENDS: ReadonlySet<string> = new Set(['onnxruntime-web', 'classical-js']);
export const ONNX_BACKENDS: ReadonlySet<string> = new Set(['onnx']);

/** How a tiled run's tiles line up: on the run box (the pilot, regenerations) or on a lattice of the level (new runs of view-independent backends). */
export const TILE_ALIGNS = ['box', 'lattice'] as const;

/** A tiling a run may store: core side (voxels at the run level) from `core[0]` to `core[1]`, and exactly this halo. */
export interface TileRule {
  core: readonly [number, number];
  halo: number;
}

/**
 * The tilings the runtime writes (packages/runtime plan.ts and geometry.ts), and so the ones a link may carry:
 * - WGSL programs (kinds cells and vessels): the planner's tile side, 160 to 512 voxels (tileSide), minus a 32-voxel halo
 *   (HAL) on each side;
 * - reference models: fixed cores (refCore: 128 for vessels, 160 for 2-D and 192 for 3-D networks) with a halo of 0 (vessels)
 *   or 16; at least 64 voxels;
 * - exported networks: exactly the registry entry's `onnx.tile` core and halo (96 and 16 for the 3-D U-Nets): the runtime's
 *   planner writes nothing else (tilingFor, #58).
 * The runtime uses a stored tiling only when it fits the device (otherwise it derives its own and says so); these bounds keep
 * a link from asking for more tiles, or other halos, than any writer makes.
 */
export const TILE_RULES = {
  program: { core: [96, 448], halo: 32 },
  refVessels: { core: [64, 128], halo: 0 },
  ref: { core: [64, 192], halo: 16 },
} as const;

/** The fields of a registry entry (demo/models/registry.json, @hwseg/models ModelEntry) that run parameters are checked against. */
export interface RunModelEntry {
  id: string;
  backend: string;
  task?: string;
  files?: readonly { precision?: string; bytes?: number; name?: string; path?: string; url?: string; [k: string]: unknown }[];
  input?: { spacing_um?: readonly number[]; [k: string]: unknown };
  onnx?: { tile?: { core?: unknown; halo?: unknown }; [k: string]: unknown } | null;
  [k: string]: unknown;
}

/** A registry as RunContext.registry wants it: entries by id. */
export function registryMap(models: readonly RunModelEntry[] | null | undefined): ReadonlyMap<string, RunModelEntry> {
  return new Map((models ?? []).map((m) => [m.id, m]));
}

/** The precision of a weights file ('fp32' when the entry gives none, as the runtime's pickFile reads it). */
export const filePrecision = (f: { precision?: string }): string => f.precision ?? 'fp32';
/** The precisions an exported network's registry entry has weights for. */
export const precisionsOf = (e: RunModelEntry): string[] => [...new Set((e.files ?? []).map(filePrecision))];

/** The tiling an exported network's registry entry allows (exactly its onnx.tile core and halo), or null when it has none. */
export function onnxTileRule(e: RunModelEntry): TileRule | null {
  const t = e.onnx?.tile;
  const core = t?.core;
  const halo = t?.halo;
  if (!Number.isInteger(core) || !Number.isInteger(halo) || (core as number) < 1 || (halo as number) < 0) return null;
  return { core: [core as number, core as number], halo: halo as number };
}

/** What a run downloads before it can start: model weights, named so a page can tell runs of the same weights apart. */
export interface RunWeights {
  /** the same key for every run that needs these weights (a model at a precision) */
  key: string;
  model: string;
  /** 'reference' (onnxruntime-web reference models, from Hugging Face) or 'onnx' (exported networks, from the weights location) */
  what: 'reference' | 'onnx';
  precision?: string;
  /** size of the file, when the registry entry gives it */
  bytes?: number;
  /** where the file comes from (exported networks: the runtime's fileUrl, #58), when the registry entry and the context say */
  from?: string;
  /** fp16 asked for on a device without fp16 support: the runtime takes the fp32 file instead (effectivePrecision, #58), this size */
  fallbackBytes?: number;
}

/**
 * Where an exported network's weights file is fetched from, as the runtime's fileUrl (#58) works it out: `url` as is, `path`
 * against the site (`siteBase`), `name` against the weights location (`models/weights/` on the site, or the page's `?weights=`).
 */
export function weightsUrl(
  f: { name?: string; path?: string; url?: string },
  o: { siteBase?: string; weightsBase?: string },
): string | undefined {
  try {
    if (typeof f.url === 'string') return new URL(f.url).href;
    if (typeof f.path === 'string' && o.siteBase) return new URL(f.path, o.siteBase).href;
    if (typeof f.name === 'string' && o.weightsBase) return new URL(f.name, o.weightsBase).href;
  } catch {
    /* a malformed registry entry or base: no location to show */
  }
  return undefined;
}

/**
 * The model weights a run needs before it starts, or null when it needs none: reference models (kinds in `refKinds`) and
 * exported networks (`kind: 'onnx'`, the file of the requested precision in `registry`). A page asks the person before a link
 * starts a download (RunBudget, 'weights'), unless it already loaded those weights. A run without `precision` regenerates with
 * the fp32 weights: the runtime reads the stored precision only (`params.precision ?? 'fp32'`, backends/onnx.ts, #58); the
 * page's `?precision=` applies to new runs, which then store it. `siteBase` (registry paths: the directory above models/) and
 * `weightsBase` (file names: models/weights/, or the page's `?weights=`), absolute URLs as the runtime's, locate the file.
 */
export function runWeights(
  p: unknown,
  ctx: { refKinds: ReadonlySet<string>; registry?: ReadonlyMap<string, RunModelEntry> | null; siteBase?: string; weightsBase?: string },
): RunWeights | null {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const P = p as { kind?: unknown; model?: unknown; precision?: unknown };
  if (typeof P.kind !== 'string') return null;
  if (ctx.refKinds.has(P.kind)) return { key: `ref:${P.kind}`, model: P.kind, what: 'reference' };
  if (P.kind !== 'onnx' || typeof P.model !== 'string') return null;
  const precision = typeof P.precision === 'string' ? P.precision : 'fp32';
  const files = ctx.registry?.get(P.model)?.files ?? [];
  const f = files.find((x) => filePrecision(x) === precision);
  const fp32 = precision === 'fp16' ? files.find((x) => filePrecision(x) === 'fp32') : undefined;
  const from = f ? weightsUrl(f, ctx) : undefined;
  return {
    key: `onnx:${P.model}:${precision}`,
    model: P.model,
    what: 'onnx',
    precision,
    ...(f && typeof f.bytes === 'number' ? { bytes: f.bytes } : {}),
    ...(from ? { from } : {}),
    ...(fp32 && typeof fp32.bytes === 'number' ? { fallbackBytes: fp32.bytes } : {}),
  };
}
