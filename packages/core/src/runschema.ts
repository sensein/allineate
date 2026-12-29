// The run-parameter schema shared by the writers of run parameters (the viewer hook and the job runtime, #4) and their reader
// (checkRunParams in sanitize.ts, issue #69; #133). A segmentation layer's source URL carries its run parameters
// (`virtual/seg/<id>`): whoever opens a link or a project file regenerates the layer from them, so writer and reader must
// agree on every field. This module holds what both sides need: the schema version, the fields of each kind, the tiling a
// run may store (#4) and the registry fields an exported-network run (#15, `kind: 'onnx'`) is checked against. Pure: no DOM,
// no network. The runtime imports it from @allineate/core.
//
// Versions (`RUN_SCHEMA_VERSION`; a writer may record it as `v`, a reader refuses a newer one):
//   1: py and trace, and the kinds of the pilot's own models (cells, vessels, regions, hregions), which this page no longer has (#646).
//   2: `tile: {core, halo, align}` on tiled runs (the job runtime, #4), and `kind: 'onnx'` with `model`, an optional
//      `precision` and `tile` (exported networks, #15).

export const RUN_SCHEMA_VERSION = 2;

/** Fields of each kind. */
export const RUN_FIELDS = {
  onnx: ['model', 'level', 'box', 'zA', 'zB', 'zA2', 'zB2', 'src', 'precision', 'tile'],
  py: ['name', 'code', 'view'],
  trace: ['task', 'doc', 'level', 'src', 'loaded'],
} as const satisfies Record<string, readonly string[]>;
export type RunFieldKind = keyof typeof RUN_FIELDS;

/** Fields a kind may leave out (`kind:field`). */
export const RUN_OPTIONAL: ReadonlySet<string> = new Set(['loaded:trace', 'tile:onnx', 'precision:onnx']);

/** Fields that appeared in a schema version (absent: version 1). A run that declares an older `v` may not carry them. */
export const RUN_FIELD_SINCE: Readonly<Record<string, number>> = { tile: 2, precision: 2 };
/** Kinds that appeared in a schema version (absent: version 1). */
export const RUN_KIND_SINCE: Readonly<Record<string, number>> = { onnx: 2 };

/** Registry backends that run an exported network. */
export const ONNX_BACKENDS: ReadonlySet<string> = new Set(['onnx']);

/** How a tiled run's tiles line up: on the run box (regenerations) or on a lattice of the level (new runs of view-independent backends). */
export const TILE_ALIGNS = ['box', 'lattice'] as const;

/**
 * The tiling a run may store: exactly this core side (voxels at the run level) and halo, those of the registry entry's `onnx.tile`. The
 * runtime's planner writes nothing else (tilingFor, #58), so a link cannot ask for more tiles, or other halos.
 */
export interface TileRule {
  core: number;
  halo: number;
}

/** The fields of a registry entry (packages/app/site/models/registry.json, @allineate/models ModelEntry) that run parameters are checked against. */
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
  return { core: core as number, halo: halo as number };
}

/** What a run downloads before it can start: model weights, named so a page can tell runs of the same weights apart. */
export interface RunWeights {
  /** the same key for every run that needs these weights (a model at a precision) */
  key: string;
  model: string;
  precision?: string;
  /** size of the file, when the registry entry gives it */
  bytes?: number;
  /** where the file comes from (the runtime's fileUrl, #58), when the registry entry and the context say */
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
 * The model weights a run needs before it starts, or null when it needs none: exported networks need theirs (`kind: 'onnx'`,
 * the file of the requested precision in `registry`). A page asks the person before a link
 * starts a download (RunBudget, 'weights'), unless it already loaded those weights. A run without `precision` regenerates with
 * the fp32 weights: the runtime reads the stored precision only (`params.precision ?? 'fp32'`, backends/onnx.ts, #58); the
 * page's `?precision=` applies to new runs, which then store it. `siteBase` (registry paths: the directory above models/) and
 * `weightsBase` (file names: models/weights/, or the page's `?weights=`), absolute URLs as the runtime's, locate the file.
 */
export function runWeights(
  p: unknown,
  ctx: { registry?: ReadonlyMap<string, RunModelEntry> | null; siteBase?: string; weightsBase?: string },
): RunWeights | null {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const P = p as { kind?: unknown; model?: unknown; precision?: unknown };
  if (P.kind !== 'onnx' || typeof P.model !== 'string') return null;
  const precision = typeof P.precision === 'string' ? P.precision : 'fp32';
  const files = ctx.registry?.get(P.model)?.files ?? [];
  const f = files.find((x) => filePrecision(x) === precision);
  const fp32 = precision === 'fp16' ? files.find((x) => filePrecision(x) === 'fp32') : undefined;
  const from = f ? weightsUrl(f, ctx) : undefined;
  return {
    key: `onnx:${P.model}:${precision}`,
    model: P.model,
    precision,
    ...(f && typeof f.bytes === 'number' ? { bytes: f.bytes } : {}),
    ...(from ? { from } : {}),
    ...(fp32 && typeof fp32.bytes === 'number' ? { fallbackBytes: fp32.bytes } : {}),
  };
}
