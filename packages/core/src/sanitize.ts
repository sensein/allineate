// Shared state is untrusted input (security review #26, finding F4, issue #69). One validator, sanitizeState(), for every
// Neuroglancer state that reaches the page from outside: shared links, project files (#22) and, later, peer messages (#24).
// It decides what loads as is, what needs the person's consent (sources on other hosts, custom shaders) and what never
// loads (login-flow schemes, local-network addresses, malformed or out-of-range run parameters, oversized lists).
// checkRunParams() checks the run parameters inside `virtual/seg/<id>` URLs against the run schema it shares with the job
// runtime (runschema.ts: legacy, tiled and exported-network runs); the page checks them again, with the volume's real geometry,
// before it computes anything. Pure: no DOM, no network.
import { deeperThan, VIEW_DEPTH } from './shared-view.js';
import type { ImageSource, LayerSpec } from './layers.js';
import { isWholeText } from './gray.js';
import { NG_SHADER, ownFileShader } from './ng-state.js';
import { FILE_VOLUME_ID, parseFileVolumeAddress } from './source.js';
import { urlSafeToJson } from './url-safe.js';
import type { ViewState } from './view.js';
import { zarrIdsOf } from './zarrimage.js';
import { decodeParams, KINDS, parseSlabId, splitSegId, type LevelGeometry, type SlabId } from './volumes.js';
import {
  ONNX_BACKENDS,
  PROGRAM_BACKENDS,
  REF_BACKENDS,
  RUN_FIELDS,
  RUN_FIELD_SINCE,
  RUN_KIND_SINCE,
  RUN_OPTIONAL,
  RUN_SCHEMA_VERSION,
  TILE_ALIGNS,
  TILE_RULES,
  onnxTileRule,
  precisionsOf,
  type RunModelEntry,
  type TileRule,
} from './runschema.js';

/** Where a state comes from. Python code never runs from a peer. */
export type StateOrigin = 'link' | 'project' | 'peer';

/** Caps on a whole state (a project file view can hold more than a link, so the caps are the project file's). */
export const STATE_LIMITS = {
  /** characters of the state as JSON */
  stateChars: 33_554_432, // 32 MiB
  layers: 100,
  nameChars: 200,
  sourcesPerLayer: 16,
  /** slides of one stack (OME-Zarr) */
  slides: 500,
  urlChars: 131_072,
  annotationsPerLayer: 50_000,
  /** annotations of all layers together */
  annotations: 200_000,
  pointsPerAnnotation: 10_001,
  descriptionChars: 4096,
  shaderChars: 16_384,
  shaderControls: 64,
  /** segment ids listed in a segmentation layer */
  segments: 10_000,
  /** characters of a source's transform as JSON */
  transformChars: 65_536,
};
export type StateLimits = typeof STATE_LIMITS;

/** Caps on the run parameters of a segmentation volume (`virtual/seg/<id>`). */
export const RUN_LIMITS = {
  /** characters of a volume id (Python runs carry their code) */
  idChars: 98_304,
  codeChars: 65_536,
  nameChars: 100,
  /** pyramid levels: a level index must be below this (and below the volume's own level count when it is known) */
  levels: 16,
  /** pixels of a run's box (y x) */
  boxPixels: 67_108_864, // 8192 x 8192
  /** planes of a run's z range, margins included */
  zPlanes: 256,
  /** zarr ids in one stitched slab */
  slabIds: 64,
} as const;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// a volume's stamp: a revision, and for a traced layer whose shapes the regions list hides, `.<hide revision>` after it (#149)
const STAMP = /^[a-z0-9]{1,32}(?:\.[a-z0-9]{1,16})?$/;
const DOC_ID = /^[a-z0-9]{1,16}$/;
const DANDI_HOST = 'dandiarchive.s3.amazonaws.com';
/** Kinds the page computes itself; reference models and the registry's programs come from the context. */
export const BUILTIN_KINDS = ['cells', 'vessels', 'regions', 'hregions', 'onnx', 'py', 'trace'] as const;
/** Label sets a traced layer may name (the semantic tasks of the label schema, demo/trace-ui.js TRACE_TASKS). */
export const TRACE_TASK_NAMES = ['tissue', 'regions', 'layers'] as const;
const LAYER_TYPES = new Set(['image', 'segmentation', 'annotation']);
/** Data formats a source may name; any other scheme (login flows, python://, gs://, s3://, file://, ...) is refused. */
const FORMATS = new Set(['precomputed', 'zarr', 'zarr2', 'zarr3', 'n5', 'nifti', 'deepzoom']);
const ZARR_FORMATS = new Set(['zarr', 'zarr2', 'zarr3']);
const LOGIN_SCHEME = /middleauth|ngauth|brainmaps|boss|dvid|graphene/;
/** The words of a list written as text. */
const words = (s: string): string[] => s.trim().split(/\s+/);
/** Top-level keys that set the viewer's resource limits: never taken from shared state. */
const RESOURCE_KEYS = ['gpuMemoryLimit', 'systemMemoryLimit', 'concurrentDownloads'];
/**
 * Top-level keys a shared state may set: Neuroglancer's viewer state (src/viewer.ts at the pinned commit, its legacy keys
 * included), without the resource limits and `selectedStateServer` (where "share" would upload the state). Others are dropped.
 */
const TOP_KEYS = /* @__PURE__ */ new Set(
  /* @__PURE__ */ words(`
    title dimensions relativeDisplayScales displayDimensions position velocity crossSectionOrientation crossSectionScale
    crossSectionDepth projectionOrientation projectionScale projectionDepth layers showAxisLines wireFrame
    enableAdaptiveDownsampling showScaleBar showDefaultAnnotations showSlices hideCrossSectionBackground3D prefetch
    selectedLayer crossSectionBackgroundColor projectionBackgroundColor layout statistics helpPanel settingsPanel selection
    layerListPanel partialViewport toolBindings toolPalettes uiControlVisibility showLayerPanel showTopBar navigation
    perspectiveOrientation perspectiveZoom perspectiveViewBackgroundColor
  `),
);
/** Layer keys of every type: Neuroglancer's UserLayer and its side panels, and the annotation display all layers have. */
const COMMON_LAYER_KEYS = `
  type name source visible archived tab panels tool toolBindings localDimensions localPosition localVelocity pick accordions
  annotationColor annotationsExpanded relatedSegmentsExpanded spacingExpanded
`;
/** The key set of each layer type: the common keys and the type's own. */
function layerKeys(own: Record<string, string>): Record<string, ReadonlySet<string>> {
  return Object.fromEntries(Object.entries(own).map(([type, keys]) => [type, new Set(words(COMMON_LAYER_KEYS + keys))]));
}
/**
 * Layer keys per type (Neuroglancer's layer/image, layer/segmentation and layer/annotation at the pinned commit). Left out on
 * purpose: the legacy `mesh` and `skeletons` keys of segmentation layers and the layer-level `transform` (they name more data
 * sources, which the source rules here would not see), and voxel editing (`voxelEditing`, `paintValue`, `brush*`, `floodFill*`,
 * `erasePaintValueOnly`). Anything else is dropped with a note.
 */
const LAYER_KEYS: Record<string, ReadonlySet<string>> = /* @__PURE__ */ layerKeys({
  image: `
    opacity blend shader shaderControls hideInactiveShaderControls codeVisible crossSectionRenderScale channelDimensions
    volumeRendering volumeRenderingGain volumeRenderingDepthSamples sliceExpanded volumeRenderingExpanded shaderExpanded
  `,
  segmentation: `
    selectedAlpha notSelectedAlpha objectAlpha saturation hoverHighlight hideSegmentZero baseSegmentColoring
    ignoreNullVisibleSet segments equivalences colorSeed segmentColors meshRenderScale crossSectionRenderScale
    segmentColorShader skeletonRendering skeletonShader codeVisible segmentQuery meshSilhouetteRendering
    linkedSegmentationGroup linkedSegmentationColorGroup segmentDefaultColor anchorSegment shaderControls visibilityExpanded
    appearanceExpanded sliceRenderingExpanded meshRenderingExpanded skeletonsExpanded
  `,
  annotation: `
    annotations annotationProperties annotationRelationships crossSectionAnnotationSpacing projectionAnnotationSpacing shader
    shaderControls hideInactiveShaderControls linkedSegmentationLayer filterBySegmentation ignoreNullSegmentFilter
    codeVisible shaderExpanded
  `,
});
/**
 * Numbers that set how much a layer renders: kept inside these ranges (a link must not make the GPU stall). Neuroglancer's
 * own ranges are wider (depth samples up to 2^21, render scales down to 1/16 of a screen pixel); its defaults are 64 and 1.
 */
export const RENDER_LIMITS = {
  /** samples per ray of volume rendering (3-D panels) */
  volumeRenderingDepthSamples: [1, 2048],
  /** screen pixels per rendered voxel (smaller loads finer data) */
  crossSectionRenderScale: [0.25, 1024],
  meshRenderScale: [0.25, 1024],
  crossSectionAnnotationSpacing: [0.25, 1024],
  projectionAnnotationSpacing: [0.25, 1024],
} as const satisfies Record<string, readonly [number, number]>;
const SOURCE_KEYS = new Set(['url', 'transform', 'subsources', 'enableDefaultSubsources']);
const ANNOTATION_TYPES = new Set(['point', 'line', 'axis_aligned_bounding_box', 'ellipsoid', 'polyline']);
const POINT_KEYS = ['point', 'pointA', 'pointB', 'center', 'radii'];
/** The kinds of source each layer type may read. */
const SOURCES_OF: Record<string, readonly string[]> = {
  image: ['zarr', 'slab', 'file', 'host'],
  segmentation: ['seg', 'host'],
  annotation: ['local', 'host'],
};

/** The annotation-line shader the app writes (outline and boundary layers in ng-hook.js and trace-ui.js). */
export const LINE_SHADER =
  'void main() { setColor(defaultColor()); setLineWidth(1.5); setEndpointMarkerSize(0.0); setEndpointMarkerBorderWidth(0.0); }';
/**
 * The shader of the tracing module's outline layer (demo/trace-ui.js, "trace outlines"): an outline only on its own plane (#145,
 * #146), in its color and unless hidden (the regions list, #149). A copy: packages/core/test/sanitize.test.ts checks that it is
 * the one trace-ui.js writes.
 */
export const TRACE_OUTLINE_SHADER = `void main() {
  if (prop_trace_hidden() > 0.5) discard;
  setColor(prop_trace_color()); setLineWidth(1.5); setEndpointMarkerSize(0.0); setEndpointMarkerBorderWidth(0.0);
  int a = int(prop_trace_axis());
  if (!PROJECTION_VIEW && a >= 0 && prop_trace_half() > 0.0) {
    vec3 n = vec3(uModelViewProjection[0][2], uModelViewProjection[1][2], uModelViewProjection[2][2]);
    float na = dot(n, uSubspaceMatrix[a]);
    if (dot(uSubspaceMatrix[a], uSubspaceMatrix[a]) > 0.0 && na * na < 0.98 * dot(n, n)) discard;
    float d = uModelClipBounds[a] - prop_trace_plane();
    if (d < -prop_trace_half() || d >= prop_trace_half()) discard;
  }
}`;
/** The same as links and project files from before #280 hold it: it drew no outline on sections that are shown one at a time. */
const TRACE_OUTLINE_SHADER_BEFORE = TRACE_OUTLINE_SHADER.replace('dot(uSubspaceMatrix[a], uSubspaceMatrix[a]) > 0.0 && ', '');
/**
 * The shader of a channel in a multi-channel view (packages/app/src/channels.ts, #18): one stain in a color or the fire look-up
 * table, with the single-stain shader's window. Its controls hold a color (`#rrggbb`) and a checkbox besides numbers. A copy:
 * packages/core/test/sanitize.test.ts checks that it is the one channels.ts writes.
 */
export const CHANNEL_SHADER = `// hwseg channel v1: one stain of a multi-channel view (color or fire LUT, log window, gamma)
#uicontrol vec3 color color(default="#ffffff")
#uicontrol bool fire checkbox(default=false)
#uicontrol float lo slider(min=0, max=12, step=0.05, default=4)
#uicontrol float hi slider(min=0, max=12, step=0.05, default=9)
#uicontrol float contrast slider(min=0.2, max=4, step=0.05, default=1)
#uicontrol float brightness slider(min=-0.5, max=0.5, step=0.01, default=0)
#uicontrol float gamma slider(min=0.2, max=3, step=0.05, default=1)
vec3 fireLut(float u) { return clamp(vec3(3.0 * u, 3.0 * u - 1.0, 3.0 * u - 2.0), 0.0, 1.0); }
void main() {
  float l = log(toNormalized(getDataValue()) * 65535.0 + 1.0);   // uint16 counts
  float u = clamp((l - lo) / max(hi - lo, 0.01), 0.0, 1.0);
  u = pow(clamp((u - 0.5) * contrast + 0.5 + brightness, 0.0, 1.0), gamma);
  emitRGB(fire ? fireLut(u) : color * u);
}`;
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
/**
 * The app's own shader for this layer type that `shader` is, whitespace aside, or null. The text given back is the one to load:
 * joined lines are the same words here, but after a `//` comment they are comment text for the graphics card.
 */
export function presetShader(type: string, shader: string): string | null {
  const file = type === 'image' ? ownFileShader(shader) : null;
  if (file) return file;
  const lines = [LINE_SHADER, TRACE_OUTLINE_SHADER, TRACE_OUTLINE_SHADER_BEFORE];
  const presets = type === 'image' ? [NG_SHADER, CHANNEL_SHADER] : type === 'annotation' ? lines : [];
  return presets.find((p) => squash(p) === squash(shader)) ?? null;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isInt = (x: unknown): x is number => Number.isInteger(x);
const json = (x: unknown) => JSON.stringify(x);
const short = (s: string, n = 120) => (s.length > n ? s.slice(0, n) + '...' : s);

// ---------------------------------------------------------------------------------------------------- run parameters

/** What the run parameters are checked against. */
export interface RunContext {
  origin?: StateOrigin;
  /** DANDI zarr ids this site lists (assets.json) */
  zarrIds: ReadonlySet<string>;
  /** ids of the images this page has opened from files (source.ts, FILE_VOLUME_ID): no other file image may be named (#269) */
  fileIds?: ReadonlySet<string>;
  /** the OME-Zarrs of the images this page has opened (#242), by the archive's id: an image layer may read them */
  openZarrs?: { has(id: string): boolean };
  /** stains of those zarrs: a Python run's `view.stain` must be one of them (without this list, any stain is refused) */
  stains?: ReadonlySet<string>;
  /** model ids: models/index.json keys and registry ids (families are model ids too) */
  models: ReadonlySet<string>;
  /** reference-model kinds (the registry's onnxruntime-web models, nd-seg.js REF) */
  refKinds: ReadonlySet<string>;
  /** label sets of traced layers (default TRACE_TASK_NAMES) */
  traceTasks?: ReadonlySet<string>;
  /**
   * the model registry by id (registryMap of demo/models/registry.json): an exported-network run (`kind: 'onnx'`) is checked
   * against its entry (backend, precision, tiling, input spacing) and refused without one; a program or reference-model run is
   * checked against its entry's backend and task when the entry is there
   */
  registry?: ReadonlyMap<string, RunModelEntry>;
}

/** The image source a run reads (`view.src` for Python runs), unchecked. */
export function runSource(p: unknown): unknown {
  if (!isObj(p)) return undefined;
  return p.kind === 'py' ? (isObj(p.view) ? p.view.src : undefined) : p.src;
}

/**
 * The zarr ids and values of a stitched-slab volume id (`<uuid>+<uuid>...[~s|~j]`: the former seam correction, or even
 * illumination with joined strips, #236, #295) when every strip is a zarr id (and, with `zarrIds`, one this site lists), at most
 * RUN_LIMITS.slabIds of them; null otherwise. The grammar is volumes.ts's parseSlabId, which does not check the ids.
 */
export function checkSlabId(id: string, zarrIds?: ReadonlySet<string>): SlabId | null {
  const s = parseSlabId(id);
  if (!s || !s.ids.length || s.ids.length > RUN_LIMITS.slabIds) return null;
  return s.ids.every((x) => UUID.test(x) && (!zarrIds || zarrIds.has(x))) ? s : null;
}

type Errs = string[];
function int(e: Errs, v: unknown, where: string, lo: number, hi: number): v is number {
  if (isInt(v) && v >= lo && v <= hi) return true;
  e.push(`${where}: an integer from ${lo} to ${hi} required (got ${short(json(v) ?? String(v), 40)})`);
  return false;
}
function num(e: Errs, v: unknown, where: string, lo: number, hi: number): v is number {
  if (isNum(v) && v >= lo && v <= hi) return true;
  e.push(`${where}: a number from ${lo} to ${hi} required (got ${short(json(v) ?? String(v), 40)})`);
  return false;
}

function checkSrc(e: Errs, v: unknown, where: string, ctx: RunContext): v is ImageSource {
  if (!isObj(v)) {
    e.push(`${where}: {ids, virtual, seams} required`);
    return false;
  }
  const ok0 = e.length;
  for (const k of Object.keys(v)) if (!['ids', 'virtual', 'seams', 'joined'].includes(k)) e.push(`${where}.${k}: unexpected`);
  if (!Array.isArray(v.ids) || !v.ids.length || v.ids.length > RUN_LIMITS.slabIds)
    e.push(`${where}.ids: 1 to ${RUN_LIMITS.slabIds} zarr ids required`);
  else
    for (const id of v.ids)
      if (typeof id === 'string' && FILE_VOLUME_ID.test(id)) {
        if (!ctx.fileIds?.has(id)) e.push(`${where}.ids: an image from a file that is not open here`);
        else if (v.ids.length !== 1 || v.virtual !== true || v.seams !== false)
          e.push(`${where}: an image from a file is read alone, as stored`);
      } else if (typeof id !== 'string' || !UUID.test(id)) e.push(`${where}.ids: ${short(json(id) ?? '', 60)} is not a zarr id`);
      else if (!ctx.zarrIds.has(id)) e.push(`${where}.ids: ${id} is not a DANDI zarr this site lists (assets.json)`);
  if (typeof v.virtual !== 'boolean') e.push(`${where}.virtual: true or false required`);
  if (typeof v.seams !== 'boolean') e.push(`${where}.seams: true or false required`);
  if (v.joined !== undefined && (v.joined !== true || v.virtual !== true || v.seams !== false))
    e.push(`${where}.joined: only true, for a stitched slab without the former seam correction`);
  return e.length === ok0;
}

/** The level's geometry when the volume is known and the level is in it (z, y, x shape). */
function checkLevel(e: Errs, v: unknown, where: string, levels: readonly LevelGeometry[] | null | undefined): LevelGeometry | null {
  const max = levels ? Math.min(levels.length, RUN_LIMITS.levels) - 1 : RUN_LIMITS.levels - 1;
  if (!int(e, v, where, 0, Math.max(0, max))) return null;
  return levels?.[v] ?? null;
}

function checkBox(e: Errs, v: unknown, where: string, L: LevelGeometry | null): void {
  if (!Array.isArray(v) || v.length !== 4 || !v.every(isInt)) {
    e.push(`${where}: [y0, y1, x0, x1] integers required`);
    return;
  }
  const [y0, y1, x0, x1] = v as number[];
  const ny = L ? (L.shape[1] ?? 0) : Infinity;
  const nx = L ? (L.shape[2] ?? 0) : Infinity;
  if (!(y0! >= 0 && y0! < y1! && x0! >= 0 && x0! < x1!)) e.push(`${where}: an empty or negative box ${json(v)}`);
  else if (y1! > ny || x1! > nx) e.push(`${where}: ${json(v)} is outside the volume (${ny} x ${nx} voxels at this level)`);
  else if ((y1! - y0!) * (x1! - x0!) > RUN_LIMITS.boxPixels) e.push(`${where}: more than ${RUN_LIMITS.boxPixels} pixels`);
}

/** z planes of a run: displayed plane zl and/or the slab [zA, zB) inside its margins [zA2, zB2). */
function checkZ(e: Errs, p: Obj, where: string, keys: readonly string[], L: LevelGeometry | null): void {
  const nz = L ? (L.shape[0] ?? 0) : Number.MAX_SAFE_INTEGER;
  const z: Record<string, number> = {};
  for (const k of keys) if (int(e, p[k], `${where}${k}`, 0, nz)) z[k] = p[k] as number;
  if ('zl' in z && L && z.zl! >= nz) e.push(`${where}zl: plane ${z.zl} is outside the volume (${nz} planes)`);
  if ('zA' in z && 'zB' in z && !(z.zA! < z.zB!)) e.push(`${where}zA..zB: an empty z range`);
  if ('zA2' in z && 'zB2' in z) {
    if (!(z.zA2! <= (z.zA ?? z.zA2!) && (z.zB ?? z.zB2!) <= z.zB2!)) e.push(`${where}zA2..zB2: the margins must enclose zA..zB`);
    if (z.zB2! - z.zA2! > RUN_LIMITS.zPlanes) e.push(`${where}zA2..zB2: more than ${RUN_LIMITS.zPlanes} planes`);
  } else if ('zA' in z && 'zB' in z && z.zB! - z.zA! > RUN_LIMITS.zPlanes) e.push(`${where}zA..zB: more than ${RUN_LIMITS.zPlanes} planes`);
}

function checkRec(e: Errs, v: unknown, where: string, nullable: boolean): void {
  if (v === null && nullable) return;
  if (!isObj(v)) {
    e.push(`${where}: {lo, hi, gamma} required`);
    return;
  }
  num(e, v.lo, `${where}.lo`, -100, 100);
  num(e, v.hi, `${where}.hi`, -100, 100);
  num(e, v.gamma, `${where}.gamma`, 0.001, 100);
}

/** a value other versions of the app may add without harm: kept, never read */
const smallScalar = (v: unknown) => v === null || typeof v === 'boolean' || isNum(v) || (typeof v === 'string' && v.length <= 100);
const PRECISION = /^[a-z0-9]{1,16}$/;

/** A stored tiling (`tile`, schema version 2): exactly {core, halo, align}, within the rule of the run's backend. */
function checkTile(e: Errs, v: unknown, rule: TileRule | null, what: string): void {
  if (!isObj(v)) {
    e.push('tile: {core, halo, align} required');
    return;
  }
  for (const k of Object.keys(v)) if (!['core', 'halo', 'align'].includes(k)) e.push(`tile.${short(k, 40)}: unexpected`);
  if (!(TILE_ALIGNS as readonly unknown[]).includes(v.align)) e.push(`tile.align: one of ${TILE_ALIGNS.join(', ')} required`);
  if (!rule) {
    e.push(`tile: ${what} has no tiling to check it against`);
    return;
  }
  int(e, v.core, `tile.core (${what})`, rule.core[0], rule.core[1]);
  if (v.halo !== rule.halo) e.push(`tile.halo (${what}): ${rule.halo} required (got ${short(json(v.halo) ?? String(v.halo), 40)})`);
}

const KIND_TASK: Record<string, string> = { cells: 'cells', vessels: 'vessels' };

/**
 * Check the run parameters of a segmentation volume against the run schema (runschema.ts, version RUN_SCHEMA_VERSION).
 * `levels`: the pyramid of the run's image source, when known (levels, boxes and z ranges must then lie inside it). Returns the
 * errors; none means the page may compute it (subject to the person's approval for Python, and to the automatic budget, which
 * asks before a link downloads model weights: see RunBudget and runWeights).
 */
export function checkRunParams(p: unknown, ctx: RunContext, levels: readonly LevelGeometry[] | null = null): string[] {
  if (!isObj(p) || typeof p.kind !== 'string') return ['run parameters: an object with a kind required'];
  const kind = p.kind;
  const ref = ctx.refKinds.has(kind);
  const okey = ref ? 'ref' : kind;
  const spec: readonly string[] | undefined = Object.hasOwn(RUN_FIELDS, okey) ? RUN_FIELDS[okey as keyof typeof RUN_FIELDS] : undefined;
  if (!spec || (!ref && okey === 'ref')) return [`kind ${short(json(kind), 40)} is neither a built-in kind nor a reference model`];
  if (kind === 'py' && ctx.origin === 'peer') return ['Python code is never run from a peer'];
  const e: Errs = [];
  // the schema version a writer may record (absent: read as the current one)
  if (p.v !== undefined) {
    if (!isInt(p.v) || (p.v as number) < 1)
      return [`v: a run schema version (an integer from 1) required (got ${short(json(p.v) ?? '', 20)})`];
    if ((p.v as number) > RUN_SCHEMA_VERSION)
      return [`made by a newer version of allineate (run schema v${p.v as number}; this page reads up to v${RUN_SCHEMA_VERSION})`];
    if ((RUN_KIND_SINCE[okey] ?? 1) > (p.v as number)) e.push(`kind ${kind}: not in run schema v${p.v as number}`);
    for (const [k, since] of Object.entries(RUN_FIELD_SINCE))
      if (k in p && since > (p.v as number)) e.push(`${k}: not in run schema v${p.v as number}`);
  }
  // other fields: small scalars are tolerated (kept, never read) on the pilot's kinds, whose old links may carry them; an ONNX run
  // (schema v2, no old links) has exactly its fields, so family, rec and norm, which the runtime would read (norm overrides the
  // input normalization in backends/onnx.ts, #58), are refused whatever their value
  for (const [k, v] of Object.entries(p))
    if (k !== 'kind' && k !== 'v' && !spec.includes(k) && (okey === 'onnx' || !smallScalar(v)))
      e.push(
        `${k}: unexpected ${v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v}${okey === 'onnx' ? ' (not a field of an ONNX run)' : ''}`,
      );
  for (const k of spec) if (!(k in p) && !RUN_OPTIONAL.has(`${k}:${okey}`)) e.push(`${k}: required`);
  if (e.length) return e;
  if (kind === 'py') {
    if (typeof p.name !== 'string' || !p.name || p.name.length > RUN_LIMITS.nameChars)
      e.push(`name: 1 to ${RUN_LIMITS.nameChars} characters`);
    if (typeof p.code !== 'string' || p.code.length > RUN_LIMITS.codeChars) e.push(`code: at most ${RUN_LIMITS.codeChars} characters`);
    const v = p.view;
    if (!isObj(v)) return [...e, 'view: an object required'];
    for (const k of Object.keys(v))
      if (!['level', 'box', 'zA', 'zB', 'zl', 'src', 'umPerPx', 'stain'].includes(k) && !smallScalar(v[k])) e.push(`view.${k}: unexpected`);
    // text the code could read: only a stain this site lists (review of PR #87)
    if (v.stain !== undefined && !(typeof v.stain === 'string' && ctx.stains?.has(v.stain)))
      e.push(`view.stain: ${short(json(v.stain) ?? '', 40)} is not a stain this site lists`);
    checkSrc(e, v.src, 'view.src', ctx);
    const L = checkLevel(e, v.level, 'view.level', levels);
    checkBox(e, v.box, 'view.box', L);
    checkZ(e, v, 'view.', ['zA', 'zB', 'zl'], L);
    if (v.umPerPx !== undefined) num(e, v.umPerPx, 'view.umPerPx', 0, 1e6);
    return e;
  }
  checkSrc(e, p.src, 'src', ctx);
  const L = checkLevel(e, p.level, 'level', levels);
  if (kind === 'trace') {
    const tasks = ctx.traceTasks ?? new Set<string>(TRACE_TASK_NAMES);
    if (typeof p.task !== 'string' || !tasks.has(p.task)) e.push(`task: one of ${[...tasks].join(', ')} required`);
    if (typeof p.doc !== 'string' || !DOC_ID.test(p.doc)) e.push('doc: a short id (1 to 16 lowercase letters or digits) required');
    if (p.loaded !== undefined && p.loaded !== 1) e.push('loaded: 1 or absent');
    return e;
  }
  checkBox(e, p.box, 'box', L);
  if (kind === 'regions' || kind === 'hregions') checkZ(e, p, '', ['zl'], L);
  else checkZ(e, p, '', ['zA', 'zB', 'zA2', 'zB2'], L);
  if (kind === 'regions') checkRec(e, p.rec, 'rec', false);
  const reg = ctx.registry;
  if (kind === 'cells' || kind === 'vessels') {
    for (const k of ['family', 'model'])
      if (typeof p[k] !== 'string' || !ctx.models.has(p[k] as string)) e.push(`${k}: ${short(json(p[k]) ?? '', 40)} is not a known model`);
    // a registry family runs on a WGSL program and does what the kind says (planJob: kind = the entry's task)
    const fam = typeof p.family === 'string' ? reg?.get(p.family) : undefined;
    if (fam && !PROGRAM_BACKENDS.has(fam.backend)) e.push(`family: ${fam.id} runs on ${short(fam.backend, 40)}, not on a WGSL program`);
    if (fam && fam.task !== undefined && fam.task !== KIND_TASK[kind])
      e.push(`family: ${fam.id} is a ${short(String(fam.task), 40)} model, not ${kind}`);
    if (p.rec !== undefined) checkRec(e, p.rec, 'rec', false);
    if (p.tile !== undefined) checkTile(e, p.tile, TILE_RULES.program, 'a WGSL program');
  }
  if (ref) {
    if (p.model !== kind) e.push('model: must equal kind for a reference model');
    const ent = reg?.get(kind);
    if (ent && !REF_BACKENDS.has(ent.backend)) e.push(`model: ${kind} runs on ${short(ent.backend, 40)}, not as a reference model`);
    num(e, p.diamUm, 'diamUm', 0.1, 1000);
    if (p.norm !== null) {
      if (!isObj(p.norm)) e.push('norm: {lo, hi} or null required');
      else {
        num(e, p.norm.lo, 'norm.lo', -1e9, 1e9);
        num(e, p.norm.hi, 'norm.hi', -1e9, 1e9);
      }
    }
    checkRec(e, p.rec, 'rec', true);
    const vessels = ent ? ent.task === 'vessels' : /vessel/.test(kind);
    if (p.tile !== undefined) checkTile(e, p.tile, vessels ? TILE_RULES.refVessels : TILE_RULES.ref, `the reference model ${kind}`);
  }
  if (kind === 'onnx') {
    // an exported network (#15): its registry entry decides the backend, the weights' precisions, the tiling and the input spacing
    const ent = typeof p.model === 'string' ? reg?.get(p.model) : undefined;
    if (!ent || !ONNX_BACKENDS.has(ent.backend)) {
      e.push(`model: ${short(json(p.model) ?? '', 40)} is not an exported network (backend onnx) in this site's model registry`);
      return e;
    }
    const precision = p.precision === undefined ? 'fp32' : p.precision;
    const have = precisionsOf(ent);
    if (typeof precision !== 'string' || !PRECISION.test(precision) || !have.includes(precision))
      e.push(`precision: one of ${have.join(', ') || '(none)'} required for ${ent.id} (got ${short(json(precision) ?? '', 20)})`);
    if (p.tile !== undefined) checkTile(e, p.tile, onnxTileRule(ent), `the exported network ${ent.id}`);
    // not coarser than the network's input spacing (planOnnx: the finest level when none fits)
    const hi = ent.input?.spacing_um?.[1];
    const sp = L?.sp[2];
    if (L && isInt(p.level) && (p.level as number) > 0 && isNum(hi) && isNum(sp) && sp > hi * (1 + 1e-6))
      e.push(`level: ${p.level as number} has ${sp} um voxels, coarser than the ${hi} um ${ent.id} takes`);
  }
  return e;
}

// ---------------------------------------------------------------------------------------------------- sources

export interface SourceContext extends RunContext {
  /** site root (the directory that serves sw.js): our virtual volumes, on whatever host a link names, are served from here */
  site: string;
  /** the pyramid of an image source, when the page knows it (run boxes are then checked against it) */
  levelsOf?: (src: ImageSource) => readonly LevelGeometry[] | null | undefined;
}

/** What a layer source URL is. */
export type SourceClass =
  | { kind: 'local'; url: string }
  | { kind: 'zarr'; id: string; url: string }
  | { kind: 'slab'; ids: string[]; seams: boolean; even: boolean; joined?: true; url: string }
  | { kind: 'seg'; id: string; stamp: string | null; params: Obj; url: string }
  | { kind: 'file'; id: string; url: string }
  | { kind: 'host'; host: string; url: string; note?: string }
  | { kind: 'refused'; reason: string };

const VIRTUAL_VOLUME_PATH = new RegExp(`/virtual/(?:([0-9a-f]{32})/)?(${KINDS})/([^/]+)/?$`);
const refused = (reason: string): SourceClass => ({ kind: 'refused', reason });

/** Whether an IPv4 address (four numbers) is loopback, private, link-local, shared (CGNAT), benchmarking or not unicast. */
function isLocalV4(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** The eight 16-bit words of an IPv6 address (a dotted IPv4 tail allowed), or null when it is not one. */
function ipv6Words(h: string): number[] | null {
  const halves = h.split('::');
  if (halves.length > 2) return null;
  const part = (x: string): number[] | null => {
    if (!x) return [];
    const out: number[] = [];
    const items = x.split(':');
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!;
      if (i === items.length - 1 && it.includes('.')) {
        const q = it.split('.');
        if (q.length !== 4 || !q.every((n) => /^\d{1,3}$/.test(n) && +n <= 255)) return null;
        out.push((+q[0]! << 8) | +q[1]!, (+q[2]! << 8) | +q[3]!);
      } else if (/^[0-9a-f]{1,4}$/.test(it)) out.push(parseInt(it, 16));
      else return null;
    }
    return out;
  };
  const head = part(halves[0]!);
  const tail = halves.length === 2 ? part(halves[1]!) : [];
  if (!head || !tail) return null;
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  return [...head, ...Array<number>(fill).fill(0), ...tail];
}

/**
 * Loopback, private, link-local and local-name hosts: a shared state never reaches into the person's network. IPv6 forms
 * that carry an IPv4 address count by that address (IPv4-compatible `::a.b.c.d` and IPv4-mapped `::ffff:a.b.c.d` always,
 * NAT64 `64:ff9b::/96` and 6to4 `2002::/16` when it is local), as do names with a trailing dot (`localhost.`).
 */
export function isLocalNetworkHost(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  let end = name.length;
  while (name[end - 1] === '.') end--; // no pattern: it would look at the dots inside a long name again and again (#548)
  const h = name.slice(0, end);
  if (h === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa)$/.test(h)) return true;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) return isLocalV4(+v4[1]!, +v4[2]!, +v4[3]!);
  if (h.includes(':')) {
    const w = ipv6Words(h);
    if (!w) return true; // not an address we can read: never contacted without the rules
    const v4of = (hi: number, lo: number) => isLocalV4(hi >> 8, hi & 255, lo >> 8);
    if (w.slice(0, 6).every((x) => x === 0)) return true; // ::, ::1 and IPv4-compatible ::a.b.c.d (deprecated)
    if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return true; // IPv4-mapped
    if (w[0] === 0x64 && w[1] === 0xff9b) return w.slice(2, 6).every((x) => x === 0) ? v4of(w[6]!, w[7]!) : w[2] === 1; // NAT64 (RFC 6052, 8215)
    if (w[0] === 0x2002) return v4of(w[1]!, w[2]!); // 6to4
    return (w[0]! & 0xfe00) === 0xfc00 || (w[0]! & 0xffc0) === 0xfe80 || (w[0]! & 0xffc0) === 0xfec0 || (w[0]! & 0xff00) === 0xff00;
  }
  return !h.includes('.'); // a single-label name resolves on the local network
}

/**
 * Classify a layer source URL: our local annotations, a DANDI zarr this site lists, our stitched slab or a segmentation
 * volume (checked, and pointed at `ctx.site`), a source on another host (allowed only with the person's consent), or
 * refused (login-flow schemes, python://, other schemes, local-network addresses, `..` paths, malformed run parameters).
 */
export function classifySource(url: unknown, ctx: SourceContext): SourceClass {
  if (typeof url !== 'string' || !url) return refused('no source URL');
  if (url.length > STATE_LIMITS.urlChars) return refused(`a source URL of ${url.length} characters`);
  if (url === 'local://annotations') return { kind: 'local', url };
  // eslint-disable-next-line no-control-regex
  if (/[\s|\\\u0000-\u001f]/.test(url)) return refused('spaces, pipes or control characters in the source URL');
  const chain = url.match(/^((?:[A-Za-z][A-Za-z0-9+.-]*:\/\/)+)/);
  if (!chain) return refused(`not a URL: ${short(url, 60)}`);
  const schemes = chain[1]!
    .split('://')
    .slice(0, -1)
    .map((s) => s.toLowerCase());
  const rest = url.slice(chain[1]!.length);
  const login = schemes.find((s) => LOGIN_SCHEME.test(s));
  if (login) return refused(`the login-flow scheme ${login}:// is not allowed`);
  if (schemes.includes('python')) return refused('python:// sources are not allowed');
  const transport = schemes[schemes.length - 1]!;
  const formats = schemes.slice(0, -1);
  if (formats.length > 1 || (formats[0] !== undefined && !FORMATS.has(formats[0])))
    return refused(`the data source ${schemes.join('://')}:// is not allowed`);
  if (transport !== 'https' && transport !== 'http') return refused(`${transport}:// is not allowed (only http and https)`);
  const rawPath = rest.replace(/^[^/?#]*/, '').replace(/[?#].*$/, '');
  if (/(^|\/)(\.|%2e){1,2}(\/|$)/i.test(rawPath)) return refused('a path with . or .. segments');
  let u: URL;
  try {
    u = new URL(`${transport}://${rest}`);
  } catch {
    return refused(`not a valid URL: ${short(url, 60)}`);
  }
  if (u.username || u.password) return refused('credentials in the source URL');
  const fmt = formats[0] ?? null;
  // virtual/<kind>/<id>, or virtual/<page token>/<kind>/<id> once volumes are routed by page token (issue #73): the token is kept,
  // and the page that opens the state points it at itself
  const form = fmt === 'precomputed' || fmt === 'zarr' ? fmt : null; // `zarr`: the OME-Zarr form (zarrface.ts), never of a slab
  const v = form ? u.pathname.match(VIRTUAL_VOLUME_PATH) : null;
  if (v && !u.search && !u.hash && !(form === 'zarr' && v[2] === 'slab')) {
    const id = v[3]!;
    const at = (kind: string) => {
      const p = new URL(`virtual/${v[1] ? v[1] + '/' : ''}${kind}/${id}`, ctx.site).href;
      return form === 'zarr' ? `zarr://${p}/` : `precomputed://${p}`;
    };
    if (v[2] === 'vol') {
      const file = parseFileVolumeAddress(id);
      if (!file) return refused('a malformed image id');
      if (!ctx.fileIds?.has(file.id)) return refused("an image from a file on someone's computer that is not open here");
      return { kind: 'file', id: file.id, url: at('vol') };
    }
    if (v[2] === 'slab') {
      const s = checkSlabId(id, ctx.zarrIds);
      if (!s) return refused(`the stitched slab ${short(id, 80)} names ids that are not DANDI zarrs this site lists`);
      return { kind: 'slab', ids: s.ids, seams: s.seams, even: s.even, ...(s.joined ? { joined: s.joined } : {}), url: at('slab') };
    }
    if (id.length > RUN_LIMITS.idChars) return refused(`a segmentation id of ${id.length} characters`);
    const { id: pid, stamp } = splitSegId(id);
    if (stamp !== null && !STAMP.test(stamp)) return refused(`the segmentation stamp ${short(stamp, 40)} is malformed`);
    let params: unknown;
    try {
      params = decodeParams(pid);
    } catch {
      return refused('malformed segmentation run parameters');
    }
    const src = runSource(params);
    const errs = checkRunParams(params, ctx, isObj(src) && Array.isArray(src.ids) ? ctx.levelsOf?.(src as unknown as ImageSource) : null);
    if (errs.length) return refused(`run parameters refused: ${errs.slice(0, 4).join('; ')}${errs.length > 4 ? '; ...' : ''}`);
    return { kind: 'seg', id: pid, stamp, params: params as Obj, url: at('seg') };
  }
  if (u.hostname === DANDI_HOST && transport === 'https' && (fmt === null || ZARR_FORMATS.has(fmt))) {
    const z = u.pathname.match(/^\/zarr\/([0-9a-f-]{36})(?:\/[A-Za-z0-9_./-]*)?$/);
    if (z && UUID.test(z[1]!) && (ctx.zarrIds.has(z[1]!) || ctx.openZarrs?.has(z[1]!)) && !u.search && !u.hash)
      return { kind: 'zarr', id: z[1]!, url };
    return { kind: 'host', host: u.host, url, note: 'not a DANDI zarr this site lists' };
  }
  if (isLocalNetworkHost(u.hostname) && !isLocalNetworkHost(new URL(ctx.site).hostname))
    return refused(`a local-network address (${u.hostname})`);
  return { kind: 'host', host: u.host, url };
}

// ---------------------------------------------------------------------------------------------------- states

export interface SanitizeContext extends SourceContext {
  /** what the person already allowed: single parts by their key (ConsentItem), sources on these hosts, or every custom shader */
  consent?: { items?: ReadonlySet<string>; hosts?: ReadonlySet<string>; shaders?: boolean };
  limits?: Partial<StateLimits>;
}

/** A part of the state that was left out or changed, and why (`layer` null: the state as a whole). */
export interface Finding {
  layer: string | null;
  reason: string;
}
/** A part that needs the person's consent; left out (a host) or loaded without it (a shader) until they give it. */
export interface ConsentItem {
  layer: string;
  what: 'host' | 'shader';
  /** the host (what: 'host') */
  host?: string;
  /** which shader of the layer (what: 'shader') */
  where?: string;
  /** all of what is asked about: the source URL, or the shader's code */
  text: string;
  /** stands for this part of this layer with this text: consent by key (SanitizeContext) covers nothing else */
  key: string;
  /** what the person should know about the source (what: 'host') */
  note?: string;
  /** a short description, for the log */
  detail: string;
}
/** A segmentation layer whose volume the page computes from the run parameters in its URL. */
export interface RunInfo {
  layer: string;
  id: string;
  kind: string;
}
export interface SanitizeResult {
  /** what may load: refused parts removed, consent items removed (sources) or reset (shaders) unless consented */
  state: ViewState;
  refused: Finding[];
  ask: ConsentItem[];
  /** the distinct hosts in `ask` */
  hosts: string[];
  /** changes that refuse nothing: dropped keys, virtual volumes pointed at this site */
  notes: Finding[];
  runs: RunInfo[];
}

/** shader controls: numbers for the presets, also colors and checkboxes for the channel shader, also ranges for a custom shader */
function cleanControls(
  c: unknown,
  kind: 'preset' | 'channel' | 'file' | 'custom',
  limits: StateLimits,
): Record<string, unknown> | undefined {
  if (!isObj(c)) return undefined;
  const out: Record<string, unknown> = {};
  const loose = kind === 'custom' || kind === 'file';
  for (const [k, v] of Object.entries(c).slice(0, limits.shaderControls)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)) continue;
    if (isNum(v)) out[k] = v;
    else if (kind !== 'preset' && typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) out[k] = v;
    else if ((kind === 'channel' || kind === 'file') && typeof v === 'boolean') out[k] = v;
    else if (
      loose &&
      isObj(v) &&
      Object.entries(v).every(
        ([q, a]) => ['range', 'window', 'channel'].includes(q) && Array.isArray(a) && a.every((n) => isNum(n) || isWholeText(n)),
      )
    )
      out[k] = v;
  }
  return out;
}

function annotationOk(a: unknown, limits: StateLimits): boolean {
  if (!isObj(a) || typeof a.type !== 'string' || !ANNOTATION_TYPES.has(a.type)) return false;
  if (a.id !== undefined && (typeof a.id !== 'string' || a.id.length > 200)) return false;
  if (a.description !== undefined && (typeof a.description !== 'string' || a.description.length > limits.descriptionChars)) return false;
  const vec = (v: unknown) => Array.isArray(v) && v.length <= 32 && v.every(isNum);
  for (const k of POINT_KEYS) if (a[k] !== undefined && !vec(a[k])) return false;
  if (a.type === 'polyline') return Array.isArray(a.points) && a.points.length <= limits.pointsPerAnnotation && a.points.every(vec);
  return a.points === undefined;
}

/**
 * Validate a Neuroglancer state from outside the page (a link, a project file, a peer) before any of it loads. Returns the
 * state that may load and what was refused, what needs consent and which segmentation runs it carries. Call it again with
 * `ctx.consent` once the person has answered (by item, so that one layer's answer allows no other layer). Rules (docs/dev/ARCHITECTURE.md, "Shared state"):
 * - layer types image, segmentation and annotation only; caps on layers, names, annotations, segments and the state size;
 * - sources: DANDI zarrs in assets.json, our virtual slab and segmentation volumes (run parameters checked by
 *   checkRunParams, the URL pointed at this site), `local://annotations`; any other host needs consent; login-flow schemes,
 *   python://, other schemes and local-network addresses are refused;
 * - shaders: the app's own presets with numeric controls; any other shader (layer, skeleton or segment-color shader) needs
 *   consent, and is dropped without it;
 * - keys: Neuroglancer's own top-level and layer keys only (TOP_KEYS, LAYER_KEYS; others are dropped with a note), render
 *   settings within RENDER_LIMITS; the viewer's memory and download limits are never taken from shared state.
 */
export function sanitizeState(state: unknown, ctx: SanitizeContext): SanitizeResult {
  const limits: StateLimits = { ...STATE_LIMITS, ...ctx.limits };
  const res: SanitizeResult = { state: {}, refused: [], ask: [], hosts: [], notes: [], runs: [] };
  if (!isObj(state)) return { ...res, refused: [{ layer: null, reason: 'not a Neuroglancer state (an object)' }] };
  let text: string;
  try {
    text = JSON.stringify(state);
  } catch {
    return { ...res, refused: [{ layer: null, reason: 'not JSON' }] };
  }
  if (text.length > limits.stateChars)
    return { ...res, refused: [{ layer: null, reason: `the state has ${text.length} characters (limit ${limits.stateChars})` }] };
  const out = JSON.parse(text) as ViewState;
  for (const k of RESOURCE_KEYS)
    if (k in out) {
      delete out[k];
      res.notes.push({ layer: null, reason: `${k} ignored (the viewer's own limits apply)` });
    }
  for (const k of Object.keys(out))
    if (!TOP_KEYS.has(k) && !RESOURCE_KEYS.includes(k)) {
      delete out[k];
      res.notes.push({ layer: null, reason: `${short(k, 40)} ignored (not a view setting this page takes from a shared state)` });
    }
  const raw: unknown[] = out.layers === undefined ? [] : Array.isArray(out.layers) ? out.layers : [];
  if (out.layers !== undefined && !Array.isArray(out.layers)) res.refused.push({ layer: null, reason: 'layers is not a list' });
  if (raw.length > limits.layers)
    res.refused.push({ layer: null, reason: `${raw.length - limits.layers} layers over the limit of ${limits.layers}` });
  const { items, hosts, shaders: allShaders } = ctx.consent ?? {};
  const kept: LayerSpec[] = [];
  let annotations = 0;
  for (const [at, l] of raw.slice(0, limits.layers).entries()) {
    const name = isObj(l) && typeof l.name === 'string' ? short(l.name, 80) : null;
    const refuse = (reason: string) => res.refused.push({ layer: name, reason });
    if (!isObj(l)) {
      refuse('a layer that is not an object');
      continue;
    }
    // eslint-disable-next-line no-control-regex
    if (typeof l.name !== 'string' || !l.name || l.name.length > limits.nameChars || /[\u0000-\u001f]/.test(l.name)) {
      refuse(`a layer name of 1 to ${limits.nameChars} printable characters required`);
      continue;
    }
    const type = l.type;
    if (typeof type !== 'string' || !LAYER_TYPES.has(type)) {
      refuse(`layer type ${short(json(type) ?? 'none', 40)} is not allowed (image, segmentation or annotation)`);
      continue;
    }
    // sources
    const list: unknown[] = l.source === undefined ? [] : Array.isArray(l.source) ? l.source : [l.source];
    // a stack of slides has one source per slide, all of an image that is open here
    const slides =
      type === 'image' && !!ctx.openZarrs && list.length <= limits.slides && !!zarrIdsOf(list)?.every((id) => ctx.openZarrs!.has(id));
    if (list.length > limits.sourcesPerLayer && !slides) {
      refuse(`${list.length} sources (limit ${limits.sourcesPerLayer})`);
      continue;
    }
    const why: string[] = [];
    // what this layer needs consent for: asked about only when the layer is not refused for another reason
    const asks: ConsentItem[] = [];
    const ask = (item: Omit<ConsentItem, 'layer' | 'key'>): ConsentItem => {
      const own = { ...item, layer: l.name as string, key: JSON.stringify([at, l.name, item.what, item.where ?? item.host, item.text]) };
      asks.push(own);
      return own;
    };
    let waits = false; // a source the person has not allowed: the layer stays out
    const runs: RunInfo[] = [];
    const sources = list.map((s) => {
      const obj = isObj(s) ? { ...s } : null;
      if (obj) {
        for (const k of Object.keys(obj))
          if (!SOURCE_KEYS.has(k)) {
            delete obj[k];
            res.notes.push({ layer: l.name as string, reason: `source key ${short(k, 40)} ignored` });
          }
        if (obj.transform !== undefined && (!isObj(obj.transform) || json(obj.transform).length > limits.transformChars))
          why.push('a malformed source transform');
      }
      const c = classifySource(obj ? obj.url : s, ctx);
      if (c.kind === 'refused') why.push(c.reason);
      else if (!SOURCES_OF[type]!.includes(c.kind))
        why.push(`a ${c.kind === 'seg' ? 'segmentation' : c.kind} source in ${type === 'segmentation' ? 'a' : 'an'} ${type} layer`);
      else if (c.kind === 'host') {
        const { key } = ask({
          what: 'host',
          host: c.host,
          text: c.url,
          ...(c.note ? { note: c.note } : {}),
          detail: short(c.url) + (c.note ? ` (${c.note})` : ''),
        });
        if (!items?.has(key) && !hosts?.has(c.host)) waits = true;
      } else if (c.kind === 'seg') runs.push({ layer: l.name as string, id: c.id, kind: String(c.params.kind) });
      if (c.kind === 'seg' || c.kind === 'slab' || c.kind === 'file') {
        const before = obj ? obj.url : s;
        if (before !== c.url) res.notes.push({ layer: l.name as string, reason: 'virtual volume pointed at this site' });
        return obj ? { ...obj, url: c.url } : c.url;
      }
      return obj ?? s;
    });
    if (why.length) {
      refuse(why.join('; '));
      continue;
    }
    const layer = { ...l } as LayerSpec;
    const allowed = LAYER_KEYS[type]!;
    const dropped = Object.keys(layer).filter((k) => !allowed.has(k));
    for (const k of dropped) delete layer[k];
    if (dropped.length)
      res.notes.push({ layer: layer.name, reason: `${dropped.map((k) => short(k, 40)).join(', ')} ignored (not ${type} layer settings)` });
    for (const [k, [lo, hi]] of Object.entries(RENDER_LIMITS)) {
      const v = layer[k];
      if (v === undefined) continue;
      if (!isNum(v)) delete layer[k];
      else if (v < lo || v > hi) layer[k] = Math.min(hi, Math.max(lo, v));
      else continue;
      res.notes.push({ layer: layer.name, reason: `${k} ${isNum(v) ? `${v} kept within ${lo} to ${hi}` : 'ignored (not a number)'}` });
    }
    if (l.source !== undefined) layer.source = (Array.isArray(l.source) ? sources : sources[0]) as LayerSpec['source'];
    // annotations
    let points = 0;
    if ('annotations' in layer) {
      const a = layer.annotations;
      if (type !== 'annotation') delete layer.annotations;
      else if (!Array.isArray(a)) {
        refuse('annotations is not a list');
        continue;
      } else if (a.length > limits.annotationsPerLayer) {
        refuse(`${a.length} annotations (limit ${limits.annotationsPerLayer} per layer)`);
        continue;
      } else if (annotations + a.length > limits.annotations) {
        refuse(`over the limit of ${limits.annotations} annotations in a view`);
        continue;
      } else {
        const good = a.filter((x) => annotationOk(x, limits));
        if (good.length < a.length)
          res.notes.push({ layer: layer.name, reason: `${a.length - good.length} malformed annotations left out` });
        layer.annotations = good;
        points = good.length;
      }
    }
    if (Array.isArray(layer.segments) && layer.segments.length > limits.segments) {
      refuse(`${layer.segments.length} listed segments (limit ${limits.segments})`);
      continue;
    }
    // shaders: the app's presets load as they are; anything else only with consent
    const shaders: { where: string; text: string }[] = [];
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    if (layer.shader !== undefined) shaders.push({ where: 'shader', text: str(layer.shader) });
    const sk = layer.skeletonRendering;
    if (isObj(sk) && sk.shader !== undefined) shaders.push({ where: 'skeleton shader', text: str(sk.shader) });
    if (layer.skeletonShader !== undefined) shaders.push({ where: 'skeleton shader', text: str(layer.skeletonShader) });
    if (layer.segmentColorShader !== undefined) shaders.push({ where: 'segment color shader', text: str(layer.segmentColorShader) });
    let custom = false;
    let dropShader = false;
    for (const s of shaders) {
      const fits = !!s.text && s.text.length <= limits.shaderChars; // first: nothing looks into a text that is too long
      const own = fits && s.where === 'shader' ? presetShader(type, s.text) : null;
      if (own) {
        layer.shader = own;
        continue;
      }
      if (!fits) {
        res.refused.push({
          layer: layer.name,
          reason: `${s.where} dropped (${s.text ? `${s.text.length} characters, limit ${limits.shaderChars}` : 'not text'})`,
        });
        dropShader = true;
        continue;
      }
      custom = true;
      const { key } = ask({ what: 'shader', where: s.where, text: s.text, detail: `a custom ${s.where} (${s.text.length} characters)` });
      if (!items?.has(key) && !allShaders) dropShader = true;
    }
    if (dropShader) {
      for (const k of ['shader', 'shaderControls', 'skeletonRendering', 'skeletonShader', 'segmentColorShader']) delete layer[k];
    } else if (layer.shaderControls !== undefined) {
      const channel = type === 'image' && typeof layer.shader === 'string' && squash(layer.shader) === squash(CHANNEL_SHADER);
      const file = type === 'image' && !!ownFileShader(str(layer.shader));
      const c = cleanControls(layer.shaderControls, custom ? 'custom' : file ? 'file' : channel ? 'channel' : 'preset', limits);
      if (c) layer.shaderControls = c;
      else delete layer.shaderControls;
    }
    res.ask.push(...asks);
    if (waits) continue; // asked about; loads once the person allows its sources
    annotations += points;
    kept.push(layer);
    res.runs.push(...runs);
  }
  out.layers = kept;
  res.state = out;
  res.hosts = [...new Set(res.ask.filter((a) => a.what === 'host').map((a) => a.host!))].sort();
  return res;
}

/** What a Neuroglancer URL hash asks the viewer to restore (src/ui/url_hash_binding.ts at the pinned commit). */
export type NgHash = { kind: 'state'; state: Obj; merge: boolean } | { kind: 'url'; url: string } | { kind: 'refused'; reason: string };

/**
 * Read a Neuroglancer URL hash: `#!{...}` (the whole state), `#!+{...}` (merged into the current one), `#!` or nothing (the
 * empty state), or `#!<scheme>://...` (a state stored at a URL, which Neuroglancer would fetch). The state is JSON or
 * Neuroglancer's URL-safe form of it (url-safe.ts); anything else is refused, as Neuroglancer does: Python literals
 * (`True`, tuples), and what is not an object.
 */
export function parseNgHash(hash: string): NgHash {
  const s = hash.startsWith('#') ? hash.slice(1) : hash;
  if (s === '' || s === '!') return { kind: 'state', state: {}, merge: false };
  if (!s.startsWith('!')) return { kind: 'refused', reason: 'not a Neuroglancer state (#!{...})' };
  if (/^!([a-z][a-z\d+.-]*):\/\//i.test(s)) return { kind: 'url', url: s.slice(1) };
  const merge = s.startsWith('!+');
  let state: unknown;
  try {
    const text = decodeURIComponent(s.slice(merge ? 2 : 1));
    try {
      state = JSON.parse(text);
    } catch {
      state = JSON.parse(urlSafeToJson(text));
    }
  } catch {
    return { kind: 'refused', reason: "the state is neither JSON nor Neuroglancer's URL-safe form of it" };
  }
  if (deeperThan(state, VIEW_DEPTH)) return { kind: 'refused', reason: `the state is nested too deeply (more than ${VIEW_DEPTH} levels)` };
  return isObj(state) ? { kind: 'state', state, merge } : { kind: 'refused', reason: 'not a Neuroglancer state (an object)' };
}

/**
 * Entry point for peer messages (#24, not built yet): the same rules as links, and Python runs are refused (code is never
 * sent or run from a peer). The room code must pass every state or layer a peer sends through it before applying any of it;
 * followers should apply only view fields (position, zoom, orientation, layout) from a leader without asking.
 */
export const sanitizePeerState = (state: unknown, ctx: Omit<SanitizeContext, 'origin'>): SanitizeResult =>
  sanitizeState(state, { ...ctx, origin: 'peer' });
