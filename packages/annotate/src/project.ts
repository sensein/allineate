// The project file (issue #22): one downloadable ZIP that holds a session's view, model runs, painted labels, traced shapes
// (lines, polygons, freehand regions: label schema 1.2 annotations) and provenance, and reloads into the viewer. Pure: no
// DOM, no Neuroglancer, no Pyodide. The page glue is packages/app/site/project-ui.js; the Python reader and writer is
// src/allineate/project.py; the format is docs/project/SCHEMA.md and packages/annotate/schema/project-1.schema.json.
//
// Layout of the ZIP (entries stored, not compressed again):
//   project.json                                 the manifest (schema allineate.project, version 1.x)
//   labels/<name>/document.json                  a label document (allineate.labels, docs/labels/SCHEMA.md), its chunks moved out:
//   labels/<name>/chunks/<set>/<array>/<i.j.k>   one zlib stream per non-empty chunk (the bytes base64 holds in the JSON form)
//   code/<sha256 prefix>.py, code/editor.py      Python code, each with its SHA-256 in the manifest; never run on load
//
// The Neuroglancer state is stored without the tracing module's own layers (its labels are the label document) and with
// every model-run layer's source replaced by `run:<n>`, an index into `model_runs`: the run parameters live in one place,
// and Python code is never inside the view state. Loading rebuilds the layer URLs from the runs (resolveView).
import { decodeParams, encodeParams, splitSegId, volumeIdOf, volumeSourceUrl, type LayerSpec, type ViewState } from '@allineate/core';
import { commentsIn, commentsText, earlierIn, earlierText } from './comments.js';
import { canonicalJsonText, member, parseJsonText, setMember, stringifyJsonText, toJsonNode, type JsonNode } from './jsontext.js';
import { listZip, readZip, streamInflate, writeZip, ZipError, type Inflate, type ZipEntryIn } from './zip.js';
import { sanitizeLabel, type ShapeLabel } from './trace.js';

export { writeZip } from './zip.js';

export const PROJECT_SCHEMA = 'allineate.project';
export const PROJECT_VERSION = '1.1.0';
export const LABELS_SCHEMA = 'allineate.labels';
/** the newest label schema that this page reads (allineate.labels SCHEMA_VERSION; a test compares them) */
export const LABELS_VERSION = '1.6.0';
/**
 * the oldest label schema that this page opens (allineate.labels OLDEST_VERSION): 1.4.0 changed what an outline marks (holes
 * and separate pieces), and there is no release before it, so an older file is refused with a message and left as it is
 */
export const LABELS_OLDEST = '1.4.0';
export const PROJECT_MANIFEST = 'project.json';
/** Suffix of downloaded project files: a plain ZIP, so any unzip tool can open it. */
export const PROJECT_SUFFIX = '.allineate.zip';

/**
 * Caps the page's reader enforces (security review #26: total size, entry count, compression ratio, code size). The
 * label-document caps (label sets to points per outline) also apply to label files ("Load labels", issue #77) and are the
 * numbers of allineate.labels.LIMITS in Python, except labelBytes: 256 MiB in the page, 2 GiB in allineate offline.
 * docs/project/SCHEMA.md lists them all.
 */
export const PROJECT_LIMITS = {
  /** the file itself */
  fileBytes: 512 << 20,
  entries: 50000,
  /** uncompressed ZIP entries, one and all */
  entryBytes: 256 << 20,
  totalBytes: 1 << 30,
  /** uncompressed / compressed, deflated ZIP entries (made by other tools; ours are stored) */
  ratio: 1000,
  /** project.json, each label document.json, and a label file (JSON), checked before it is read */
  jsonBytes: 64 << 20,
  /** levels of nested lists and objects in any JSON of the file */
  jsonDepth: 256,
  /**
   * decoded label voxels of all label documents (bytes; chunks are checked against it before they are decompressed). The
   * page's cap: Python in the page (WebAssembly) decodes what passes, and a few MB of highly compressed chunks could
   * otherwise ask it for gigabytes. allineate reads up to 2 GiB offline (allineate.labels.LIMITS).
   */
  labelBytes: 256 << 20,
  labelDocs: 16,
  annotationsPerDoc: 200000,
  /** records of shapes that are no longer in a label document (its `records`, label schema 1.5.0, #451), as allineate.labels LIMITS.records */
  goneRecords: 200000,
  /** per label document: label sets, stored chunks (all arrays), voxels per chunk (declared shape), provenance records */
  labelSets: 64,
  chunks: 50000,
  chunkVoxels: 256 ** 3,
  provenance: 65535,
  /** points of one polygon or polyline annotation (packages/app/site/trace-ui.js draws and loads outlines up to this many) */
  outlinePoints: 10000,
  codeBytes: 1 << 20,
  runs: 64,
  layers: 100,
  /** annotations in the Neuroglancer state's annotation layers, all together */
  viewAnnotations: 200000,
} as const;

/** The caps as numbers (PROJECT_LIMITS holds literal types), for readers that take overrides. */
export type ProjectLimits = { -readonly [K in keyof typeof PROJECT_LIMITS]: number };

/**
 * The tracing module's layers (packages/app/site/trace-ui.js): its painted labels and outlines travel as the label document instead. `beside`: the
 * outlines on an image that stands beside the first one.
 */
export const TRACE = { layerPrefix: 'trace: ', outlines: 'trace outlines', beside: 'trace outlines: ', annotationId: /^trace-/ } as const;

export class ProjectError extends Error {
  override name = 'ProjectError';
  readonly errors: string[];
  constructor(errors: string[] | string) {
    const list = Array.isArray(errors) ? errors : [errors];
    super(list.slice(0, 8).join('; ') + (list.length > 8 ? `; ... (${list.length - 8} more)` : ''));
    this.errors = list;
  }
}

// ---------------------------------------------------------------------------------------------------- types

/** `params.kind` of a run that holds the code which drafted shapes (`properties.params.run.code_sha256`): it backs no layer and is never run by the page */
export const SHAPE_CODE = 'shape-code';
export const isShapeCode = (r: ModelRun): boolean => r.layer === null && r.params.kind === SHAPE_CODE && r.code !== null;
/** Python code stored as its own entry. */
export interface CodeRef {
  entry: string;
  sha256: string;
  bytes: number;
}

/**
 * A model run: the parameters a segmentation layer's source carries (core SegmentationStore), without Python code, which is
 * the entry `code` names. `layer` is the view layer it backs (its source in the view is `run:<index>`), or null for a run
 * recorded for provenance only (e.g. one made offline by a Python script).
 */
export interface ModelRun {
  layer: string | null;
  params: { kind?: string; [k: string]: unknown };
  code: CodeRef | null;
  /** the person saved without code: the run is listed, its layer was left out of the view */
  code_stripped?: boolean;
  [k: string]: unknown;
}

/** A DANDI zarr the view reads, an asset, or a file on the person's computer (`computer`: `asset` is its path in `folder`). */
export interface SourceRef {
  zarr?: string;
  url?: string;
  asset?: string;
  dandiset?: string;
  layers?: string[];
  [k: string]: unknown;
}

export interface LabelsRef {
  name: string;
  entry: string;
  [k: string]: unknown;
}

export interface ProjectManifest {
  schema: typeof PROJECT_SCHEMA;
  schema_version: string;
  /** when the file was saved: self-asserted by the saving page */
  created: string;
  /** who saved it: self-asserted (no signature), null when names were left out */
  created_by: string | null;
  app: { name: string; url?: string; [k: string]: unknown } | null;
  title?: string;
  view: { ui: Record<string, unknown>; neuroglancer: ViewState };
  sources: SourceRef[];
  model_runs: ModelRun[];
  labels: LabelsRef[];
  editor_code: CodeRef | null;
  /** Review's queue and decisions with their slab (1.1.0, issue #253): checked by reviewErrors, left out with a warning when broken */
  review?: Record<string, unknown>;
  [k: string]: unknown;
}

/** A label document in its JSON form (docs/labels/SCHEMA.md); only what the project file touches is typed. */
export interface LabelDocJson {
  schema: string;
  schema_version: string;
  doc_id: string;
  volume: { shape: number[]; level?: number; asset?: string; [k: string]: unknown };
  label_sets: Record<string, LabelSetJson>;
  provenance: { id: number; source: string; annotator?: string; params?: Record<string, unknown>; notes?: string; [k: string]: unknown }[];
  annotations: unknown[];
  version?: { author?: string; message?: string; [k: string]: unknown } | null;
  history?: { author?: string; message?: string; [k: string]: unknown }[];
  [k: string]: unknown;
}
export interface LabelSetJson {
  task: string;
  kind: 'semantic' | 'instance';
  labels: ArrayJson;
  prov?: ArrayJson;
  [k: string]: unknown;
}
export interface ArrayJson {
  shape: number[];
  chunks: number[];
  dtype: string;
  encoding: string;
  data: Record<string, { data?: string; file?: string; sha256: string }>;
  [k: string]: unknown;
}

/**
 * A project read from a file: the manifest, its label documents in JSON form (chunks inline again; `text` is the document as
 * written, numbers exactly as the file has them, ready for allineate.labels; `doc` the same parsed) and its code.
 */
export interface Project {
  manifest: ProjectManifest;
  labels: { name: string; doc: LabelDocJson; text: string }[];
  /** code entry -> text */
  code: Map<string, string>;
  /** things that were accepted but are worth saying (an older format migrated, unreferenced entries ignored) */
  warnings: string[];
}

// ---------------------------------------------------------------------------------------------------- small helpers

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
export function parseVersion(v: unknown): [number, number, number] | null {
  const m = typeof v === 'string' ? v.match(SEMVER) : null;
  return m ? [+m[1]!, +m[2]!, +m[3]!] : null;
}
const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/**
 * Longest name of a label set or label document: letters, digits, `_` and `-`, 1 to SET_NAME_MAX characters. Set names
 * are path segments of chunk entries. allineate.labels.SET_NAME_MAX is the same limit: the Python reader and writer
 * (allineate.project) and the merge, whose `<task>__<author>` names must fit (allineate.merge, issue #130), use it.
 */
export const SET_NAME_MAX = 64;
const NAME = new RegExp(`^[A-Za-z0-9_-]{1,${SET_NAME_MAX}}$`);
const NAME_RULE = `letters, digits, _ and -, 1 to ${SET_NAME_MAX} characters`;
const CODE_ENTRY = /^code\/[A-Za-z0-9_-]{1,64}\.py$/;
const CHUNK_KEY = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RUN_REF = /^run:(\d+)$/;
const enc = new TextEncoder();
const strictUtf8 = (b: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(b);
/** True when lists and objects nest more than `max` levels (iterative: any depth is safe to check). */
function nestedDeeper(x: unknown, max: number): boolean {
  const stack: [unknown, number][] = [[x, 1]];
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (!v || typeof v !== 'object') continue;
    if (d > max) return true;
    for (const c of Array.isArray(v) ? v : Object.values(v)) stack.push([c, d + 1]);
  }
  return false;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const b = typeof data === 'string' ? enc.encode(data) : data;
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>));
  return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
}
export function base64Encode(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64Decode(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const BYTES: Record<string, number> = { uint8: 1, uint16: 2, uint32: 4 };

/** The layer source URL of a layer spec (string, object or first of a list). */
function sourceUrlOf(l: LayerSpec): string | undefined {
  const s = Array.isArray(l.source) ? l.source[0] : l.source;
  return typeof s === 'string' ? s : isObj(s) && typeof s.url === 'string' ? s.url : undefined;
}
function withSourceUrl(l: LayerSpec, url: string): LayerSpec {
  if (typeof l.source === 'string' || l.source === undefined) return { ...l, source: url };
  if (Array.isArray(l.source)) return { ...l, source: [isObj(l.source[0]) ? { ...l.source[0], url } : url, ...l.source.slice(1)] };
  return { ...l, source: { ...l.source, url } };
}
/**
 * A virtual volume URL without its page token: `.../virtual/<token>/<kind>/...` (issue #73: the token of the page that serves
 * it, 32 hex digits) -> `.../virtual/<kind>/...`. A token means nothing outside its page, so a file goes without it, and the
 * page that loads it puts in its own. Other URLs are returned as they are.
 */
export const withoutPageToken = (url: string): string => url.replace(/virtual\/[0-9a-f]{32}\/(slab|seg|vol)\//, 'virtual/$1/');
/** `virtual/[<page token>/]<kind>/` in a source URL: which kind of our virtual volumes it reads */
const VIRTUAL_KIND = /virtual\/(?:[0-9a-f]{32}\/)?(slab|seg|vol)\//;
/** Run parameters of a `virtual/[<page token>/]seg/<id>` source URL, or null when it is not one. */
export function runParamsOf(url: string | undefined): Record<string, unknown> | null {
  const v = url ? volumeIdOf(withoutPageToken(url)) : null;
  if (!v || v.which !== 'seg') return null;
  try {
    const p = decodeParams<unknown>(splitSegId(v.id).id);
    return isObj(p) && typeof p.kind === 'string' ? p : null;
  } catch {
    return null;
  }
}
const isTraceLayer = (l: LayerSpec): boolean => l.name.startsWith(TRACE.layerPrefix) || runParamsOf(sourceUrlOf(l))?.kind === 'trace';
const annotationsOf = (l: LayerSpec): unknown[] => {
  const a = (l as { annotations?: unknown }).annotations;
  return Array.isArray(a) ? (a as unknown[]) : [];
};

// ---------------------------------------------------------------------------------------------------- validation

const codeRefErrors = (c: unknown, where: string): string[] => {
  if (!isObj(c)) return [`${where}: {entry, sha256, bytes} required`];
  const e: string[] = [];
  if (typeof c.entry !== 'string' || !CODE_ENTRY.test(c.entry)) e.push(`${where}.entry: a code/<name>.py entry required`);
  if (typeof c.sha256 !== 'string' || !HEX64.test(c.sha256)) e.push(`${where}.sha256: 64 lowercase hex digits required`);
  if (!Number.isInteger(c.bytes) || (c.bytes as number) < 0 || (c.bytes as number) > PROJECT_LIMITS.codeBytes)
    e.push(`${where}.bytes: an integer from 0 to ${PROJECT_LIMITS.codeBytes} required`);
  return e;
};

/**
 * Structural validation of a manifest (version 1.x). Returns the errors (empty: valid). The rules are the ones of
 * packages/annotate/schema/project-1.schema.json plus the cross-references a JSON Schema cannot express (every `run:<n>`
 * layer names an existing run that names it back). Unknown keys are allowed everywhere (forward compatibility).
 */
export function validateManifest(m: unknown): string[] {
  if (!isObj(m)) return ['project.json: an object required'];
  const e: string[] = [];
  if (m.schema !== PROJECT_SCHEMA) e.push(`schema: ${JSON.stringify(PROJECT_SCHEMA)} required`);
  const v = parseVersion(m.schema_version);
  if (!v) e.push('schema_version: MAJOR.MINOR.PATCH required');
  else if (v[0] !== 1) e.push(`schema_version: ${m.schema_version} is not a 1.x version (this reader reads ${PROJECT_VERSION})`);
  if (typeof m.created !== 'string' || !DATE.test(m.created)) e.push('created: an ISO 8601 date or date-time required');
  if (m.created_by !== null && (typeof m.created_by !== 'string' || m.created_by.length > 200))
    e.push('created_by: a string (<= 200 characters) or null required');
  if (m.app !== null && m.app !== undefined && !(isObj(m.app) && typeof m.app.name === 'string'))
    e.push('app: {name, url?} or null required');
  if (m.title !== undefined && (typeof m.title !== 'string' || m.title.length > 500))
    e.push('title: a string (<= 500 characters) required');
  // runs
  const runs = m.model_runs;
  const runLayers = new Map<number, string | null>();
  if (!Array.isArray(runs)) e.push('model_runs: a list required');
  else {
    if (runs.length > PROJECT_LIMITS.runs) e.push(`model_runs: ${runs.length} runs (limit ${PROJECT_LIMITS.runs})`);
    runs.forEach((r, i) => {
      const w = `model_runs[${i}]`;
      if (!isObj(r)) return void e.push(`${w}: an object required`);
      if (r.layer !== null && (typeof r.layer !== 'string' || !r.layer)) e.push(`${w}.layer: a layer name or null required`);
      if (!isObj(r.params)) e.push(`${w}.params: an object required`);
      else {
        if (r.layer !== null && typeof r.params.kind !== 'string')
          e.push(`${w}.params.kind: a string required for a run that backs a layer`);
        if ('code' in r.params)
          e.push(`${w}.params.code: Python code is stored as its own entry (model_runs[].code), not in the parameters`);
      }
      if (r.code !== null) e.push(...codeRefErrors(r.code, `${w}.code`));
      if (r.code_stripped !== undefined && typeof r.code_stripped !== 'boolean') e.push(`${w}.code_stripped: true or false required`);
      if (r.code_stripped && r.layer !== null) e.push(`${w}: a run saved without its code backs no layer (layer: null)`);
      if (isObj(r.params) && r.params.kind === 'py' && r.layer !== null && r.code === null)
        e.push(`${w}: a Python run that backs a layer needs its code`);
      runLayers.set(i, typeof r.layer === 'string' ? r.layer : null);
    });
  }
  // view
  const view = m.view;
  if (!isObj(view) || !isObj(view.ui) || !isObj(view.neuroglancer)) e.push('view: {ui: object, neuroglancer: object} required');
  else {
    const layers = view.neuroglancer.layers;
    if (layers !== undefined && !Array.isArray(layers)) e.push('view.neuroglancer.layers: a list required');
    else if (Array.isArray(layers)) {
      if (layers.length > PROJECT_LIMITS.layers)
        e.push(`view.neuroglancer.layers: ${layers.length} layers (limit ${PROJECT_LIMITS.layers})`);
      const names = new Set<string>();
      const used = new Set<number>();
      let nAnn = 0;
      layers.forEach((l, i) => {
        const w = `view.neuroglancer.layers[${i}]`;
        if (!isObj(l) || typeof l.name !== 'string' || typeof l.type !== 'string') return void e.push(`${w}: {name, type} required`);
        if (names.has(l.name)) e.push(`${w}: duplicate layer name ${JSON.stringify(l.name)}`);
        names.add(l.name);
        nAnn += annotationsOf(l as unknown as LayerSpec).length;
        const url = sourceUrlOf(l as unknown as LayerSpec);
        const ref = url?.match(RUN_REF);
        if (ref) {
          const k = +ref[1]!;
          if (!runLayers.has(k)) e.push(`${w}: source run:${k} names no model run`);
          else if (runLayers.get(k) !== l.name) e.push(`${w}: source run:${k} belongs to layer ${JSON.stringify(runLayers.get(k))}`);
          else used.add(k);
        } else if (url && url.match(VIRTUAL_KIND)?.[1] === 'seg')
          e.push(`${w}: a model-run layer must reference model_runs (source run:<n>), not a virtual/seg URL`);
      });
      if (nAnn > PROJECT_LIMITS.viewAnnotations) e.push(`view: ${nAnn} annotations (limit ${PROJECT_LIMITS.viewAnnotations})`);
      for (const [k, name] of runLayers)
        if (name !== null && !used.has(k)) e.push(`model_runs[${k}].layer: no view layer ${JSON.stringify(name)} with source run:${k}`);
    } else for (const [k, name] of runLayers) if (name !== null) e.push(`model_runs[${k}].layer: the view has no layers`);
  }
  // sources
  if (!Array.isArray(m.sources)) e.push('sources: a list required');
  else
    m.sources.forEach((s, i) => {
      const w = `sources[${i}]`;
      if (!isObj(s)) return void e.push(`${w}: an object required`);
      if (![s.zarr, s.url, s.asset].some((x) => typeof x === 'string')) e.push(`${w}: one of zarr, url, asset required`);
      if (s.zarr !== undefined && (typeof s.zarr !== 'string' || !UUID.test(s.zarr))) e.push(`${w}.zarr: a DANDI zarr id (UUID) required`);
      if (s.layers !== undefined && !(Array.isArray(s.layers) && s.layers.every((x) => typeof x === 'string')))
        e.push(`${w}.layers: a list of layer names required`);
    });
  // labels
  if (!Array.isArray(m.labels)) e.push('labels: a list required');
  else {
    if (m.labels.length > PROJECT_LIMITS.labelDocs) e.push(`labels: ${m.labels.length} documents (limit ${PROJECT_LIMITS.labelDocs})`);
    const seen = new Set<string>();
    m.labels.forEach((r, i) => {
      const w = `labels[${i}]`;
      if (!isObj(r) || typeof r.name !== 'string' || !NAME.test(r.name)) return void e.push(`${w}.name: ${NAME_RULE} required`);
      if (seen.has(r.name)) e.push(`${w}.name: duplicate ${r.name}`);
      seen.add(r.name);
      if (r.entry !== `labels/${r.name}/document.json`) e.push(`${w}.entry: labels/${r.name}/document.json required`);
    });
  }
  if (m.editor_code !== null) e.push(...codeRefErrors(m.editor_code, 'editor_code'));
  return e;
}

/**
 * Structural checks of label document `docName` (allineate.labels, LABELS_OLDEST to LABELS_VERSION) in a project file or a
 * label file; `form` says whether chunks are inline (the JSON form) or entries of the ZIP. Includes the caps of PROJECT_LIMITS that need no decoding (label
 * sets, chunks, chunk shape, provenance records, annotations, points per outline). The deep checks (classes per task,
 * provenance of every voxel) are allineate.labels'.
 */
export function validateLabelDoc(d: unknown, docName: string, form: 'inline' | 'entries', limits: Partial<ProjectLimits> = {}): string[] {
  const L = { ...PROJECT_LIMITS, ...limits };
  const where = `labels[${docName}]`;
  if (!isObj(d)) return [`${where}: an object required`];
  const caps: [string, unknown, number, string][] = [
    ['label_sets', isObj(d.label_sets) ? Object.keys(d.label_sets) : null, L.labelSets, 'label sets'],
    ['provenance', d.provenance, L.provenance, 'records'],
    ['annotations', d.annotations, L.annotationsPerDoc, 'annotations'],
    ['records', d.records, L.goneRecords, 'records'],
  ];
  const over = caps.filter(([, v, cap]) => Array.isArray(v) && v.length > cap);
  if (over.length) return over.map(([k, v, cap, what]) => `${where}.${k}: ${(v as unknown[]).length} ${what} (limit ${cap})`);
  const e: string[] = [];
  if (d.schema !== LABELS_SCHEMA) e.push(`${where}.schema: ${JSON.stringify(LABELS_SCHEMA)} required`);
  const v = parseVersion(d.schema_version);
  const known = parseVersion(LABELS_VERSION)!;
  const oldest = parseVersion(LABELS_OLDEST)!;
  if (!v || v[0] !== known[0]) e.push(`${where}.schema_version: ${LABELS_OLDEST} or later in ${known[0]}.x required`);
  else if (v[1] > known[1])
    // what a newer version adds could change what is labeled (a hole, say): never guessed at
    return [
      `${where}: made by a newer version of the label format (${String(d.schema_version)}); this page reads up to ` +
        `${LABELS_VERSION}: load the page again to get the newest one`,
    ];
  else if (v[1] < oldest[1] || (v[1] === oldest[1] && v[2] < oldest[2]))
    return [
      `${where}: made with an earlier version of the label format (${String(d.schema_version)}); this page opens label files ` +
        `of ${LABELS_OLDEST} or later only, since ${LABELS_OLDEST} changed what an outline marks (holes and separate pieces). ` +
        'The file is unchanged.',
    ];
  if (typeof d.doc_id !== 'string' || !d.doc_id) e.push(`${where}.doc_id: a non-empty string required`);
  const vol = d.volume;
  const shape =
    isObj(vol) && Array.isArray(vol.shape) && vol.shape.length === 3 && vol.shape.every((s) => Number.isInteger(s) && s > 0)
      ? (vol.shape as number[])
      : null;
  if (!shape) e.push(`${where}.volume.shape: three positive integers required`);
  if (!Array.isArray(d.provenance)) e.push(`${where}.provenance: a list required`);
  if (!Array.isArray(d.annotations)) e.push(`${where}.annotations: a list required`);
  else
    d.annotations.forEach((a, i) => {
      const g = isObj(a) && isObj(a.geometry) ? a.geometry : {};
      for (const k of ['vertices_um', 'points_um'] as const) {
        const pts = g[k];
        if (Array.isArray(pts) && pts.length > L.outlinePoints)
          e.push(`${where}.annotations[${i}].geometry.${k}: ${pts.length} points (limit ${L.outlinePoints})`);
      }
      if (Array.isArray(g.rings_um)) {
        const n = [g.vertices_um, ...(g.rings_um as unknown[])].reduce((s: number, r) => s + (Array.isArray(r) ? r.length : 0), 0);
        if (Math.max(n, g.rings_um.length) > L.outlinePoints)
          e.push(`${where}.annotations[${i}].geometry.rings_um: ${n} points in ${g.rings_um.length + 1} rings (limit ${L.outlinePoints})`);
      }
    });
  if (!isObj(d.label_sets)) return [...e, `${where}.label_sets: an object required`];
  let nChunks = 0;
  for (const [name, s] of Object.entries(d.label_sets)) {
    const w = `${where}.label_sets[${name}]`;
    if (!NAME.test(name)) e.push(`${w}: invalid name (${NAME_RULE}; this one has ${name.length})`);
    if (!isObj(s) || (s.kind !== 'semantic' && s.kind !== 'instance')) {
      e.push(`${w}.kind: semantic or instance required`);
      continue;
    }
    const arrays: [string, string][] =
      s.kind === 'semantic'
        ? [
            ['labels', 'uint8'],
            ['prov', 'uint16'],
          ]
        : [['labels', 'uint32']];
    for (const [an, dtype] of arrays) {
      const a = s[an];
      const wa = `${w}.${an}`;
      if (!isObj(a)) {
        e.push(`${wa}: an array object required`);
        continue;
      }
      if (a.dtype !== dtype) e.push(`${wa}.dtype: ${dtype} required`);
      if (shape && JSON.stringify(a.shape) !== JSON.stringify(shape))
        e.push(`${wa}.shape: must equal volume.shape ${JSON.stringify(shape)}`);
      const chunks =
        Array.isArray(a.chunks) && a.chunks.length === 3 && a.chunks.every((c) => Number.isInteger(c) && c > 0)
          ? (a.chunks as number[])
          : null;
      if (!chunks) e.push(`${wa}.chunks: three positive integers required`);
      else if (chunks[0]! * chunks[1]! * chunks[2]! > L.chunkVoxels) {
        e.push(`${wa}.chunks: ${chunks.join(' x ')} is ${chunks[0]! * chunks[1]! * chunks[2]!} voxels per chunk (limit ${L.chunkVoxels})`);
        continue;
      }
      const want = form === 'inline' ? 'zlib+base64' : 'zlib';
      if (a.encoding !== want) e.push(`${wa}.encoding: ${want} required`);
      if (!isObj(a.data)) {
        e.push(`${wa}.data: an object required`);
        continue;
      }
      nChunks += Object.keys(a.data).length;
      if (nChunks > L.chunks) return [...e, `${where}.label_sets: more than ${L.chunks} stored chunks`];
      for (const [k, rec] of Object.entries(a.data)) {
        // one spelling per chunk ("0.0.0", never "00.0.0"), so a document decodes to at most its grid
        if (!CHUNK_KEY.test(k)) e.push(`${wa}.data[${k.slice(0, 40)}]: chunk key i.j.k (whole numbers, no leading zeros) required`);
        else if (shape && chunks && k.split('.').some((p, i) => +p >= Math.ceil(shape[i]! / chunks[i]!)))
          e.push(`${wa}.data[${k}]: chunk key outside the chunk grid`);
        if (!isObj(rec) || typeof rec.sha256 !== 'string' || !HEX64.test(rec.sha256))
          e.push(`${wa}.data[${k}].sha256: 64 lowercase hex digits required`);
        else if (form === 'inline' ? typeof rec.data !== 'string' : rec.file !== chunkEntry(docName, name, an, k))
          e.push(`${wa}.data[${k}]: ${form === 'inline' ? 'data (base64)' : 'file (its chunk entry)'} required`);
      }
    }
  }
  return e;
}

/** Decoded bytes of a (validated) label document's stored chunks, from the declared shapes only: nothing is decompressed. */
export function labelDocBytes(doc: LabelDocJson): number {
  let n = 0;
  for (const s of Object.values(doc.label_sets))
    for (const a of [s.labels, s.prov]) if (a) for (const k of Object.keys(a.data)) n += chunkBytes(a, k);
  return n;
}

/** Why labels over the cap are not opened. The blocks of each person's set count, so a merged file gets there first (#453). */
function tooManyLabels(bytes: number, cap: number, docs: readonly LabelDocJson[]): string {
  const merged = docs.some((d) => Object.keys(d.label_sets).some((name) => name.includes('__')));
  return (
    `the labels in this file take ${Math.ceil(bytes / 2 ** 20)} MB of memory, and this page opens up to ${Math.floor(cap / 2 ** 20)} MB` +
    (merged ? '. The labels of each person add to it, so a file merged from fewer people can be opened' : '')
  );
}

/**
 * A label file's size, before it is read ("Load labels", a label file dropped on the page): at most `jsonBytes`, the cap of
 * every JSON document the readers take. Throws ProjectError saying why.
 */
export function checkLabelFileSize(bytes: number, name = 'the file', limits: Partial<ProjectLimits> = {}): void {
  const cap = { ...PROJECT_LIMITS, ...limits }.jsonBytes;
  const mib = (n: number) => (n / 2 ** 20).toFixed(n < 2 ** 20 ? 2 : 0);
  if (bytes > cap)
    throw new ProjectError(`${name} has ${mib(bytes)} MiB; JSON files (labels, 0.x projects) are limited to ${mib(cap)} MiB`);
}

/**
 * A parsed label file, before anything decodes it: an allineate.labels document in JSON form, or a 0.x JSON project holding one
 * as `labels`. Checks its nesting (jsonDepth, as for every JSON of a project), its structure and the caps of PROJECT_LIMITS
 * (validateLabelDoc), and the bytes its chunks decode to, from the declared shapes; returns the document. Each chunk is
 * then decompressed to exactly its size by allineate.labels (Python, in the page), which also runs the deep checks. Throws
 * ProjectError listing what is wrong.
 */
export function checkLabelFile(d: unknown, limits: Partial<ProjectLimits> = {}): LabelDocJson {
  const L = { ...PROJECT_LIMITS, ...limits };
  if (nestedDeeper(d, L.jsonDepth)) throw new ProjectError(`the file: nested more than ${L.jsonDepth} levels deep`);
  const doc = isObj(d) && d.schema === PROJECT_SCHEMA ? d.labels : d;
  const errs = validateLabelDoc(doc, 'file', 'inline', L);
  if (errs.length) throw new ProjectError(errs);
  const n = labelDocBytes(doc as LabelDocJson);
  if (n > L.labelBytes) throw new ProjectError(tooManyLabels(n, L.labelBytes, [doc as LabelDocJson]));
  return doc as LabelDocJson;
}

const chunkEntry = (doc: string, set: string, array: string, key: string): string => `labels/${doc}/chunks/${set}/${array}/${key}`;
/** Bytes of chunk `key` of an array, clipped to the array bounds (chunks are stored clipped, as allineate.labels does). */
function chunkBytes(a: ArrayJson, key: string): number {
  const idx = key.split('.').map(Number);
  let n = BYTES[a.dtype] ?? 1;
  for (let i = 0; i < 3; i++) n *= Math.min(a.chunks[i]!, a.shape[i]! - idx[i]! * a.chunks[i]!);
  return n;
}

// ---------------------------------------------------------------------------------------------------- Annotate's settings

/**
 * The choices of Annotate's menus (packages/app/site/index.html): outline simplification and the edit tolerance in label voxels,
 * smoothing passes, ontologies searched.
 */
export const ANNOTATE_CHOICES = {
  simplify: [0, 0.5, 1, 2],
  smooth: [0, 1, 2],
  edit_tol: [0.5, 1, 2, 4],
  ontologies: ['uberon,cl', 'uberon', 'cl', ''],
} as const;
const SHAPE_ID = /^[A-Za-z0-9_./-]{1,128}$/; // a merge puts the person before it: alice/s0freehand1 (#453)

/**
 * Annotate's settings, as `view.ui.annotate` stores them. 1.0.0: the modes UI's label set, class, stroke and blind (also in
 * shared links). 1.1.0 (issue #253, project files only): whether closed shapes fill, outline simplification and smoothing,
 * the edit tolerance, the label for new shapes (an ontology term or free text; null: the class's own label), the ontologies
 * searched, and the shapes hidden in the list of annotations (ids in the label document the page shows).
 */
export interface AnnotateSettings {
  task?: string;
  cls?: number;
  stroke?: 'add' | 'subtract';
  blind?: boolean;
  fill?: boolean;
  simplify?: number;
  smooth?: number;
  edit_tol?: number;
  label?: ShapeLabel | null;
  ontologies?: string;
  hidden?: string[];
}
const SETTING_KEYS = ['task', 'cls', 'stroke', 'blind', 'fill', 'simplify', 'smooth', 'edit_tol', 'label', 'ontologies', 'hidden'];
/** the settings only a project file keeps (links keep the first four) */
const ONLY_FILES = ['fill', 'simplify', 'smooth', 'edit_tol', 'label', 'ontologies'] as const;

/**
 * Annotate's settings from a project file or a link (`ui.annotate`), each one checked: a value this page does not accept is
 * left out and named in `dropped`, so a file with a broken setting still loads with the default for it. The 1.0.0 keys get
 * the modes UI's own checks (packages/app/src/modes/state.ts, decodeAnnotate). Keys this version does not know are not
 * settings and are not returned.
 */
export function readAnnotateSettings(x: unknown): { settings: AnnotateSettings; dropped: string[] } {
  const settings: AnnotateSettings = {};
  const dropped: string[] = [];
  if (x === undefined) return { settings, dropped };
  if (!isObj(x)) return { settings, dropped: ['view.ui.annotate: an object required'] };
  const one = <T>(k: keyof AnnotateSettings, ok: boolean, v: T, why: string) => {
    if (x[k] === undefined) return;
    if (ok) (settings as Record<string, unknown>)[k] = v;
    else dropped.push(`view.ui.annotate.${k}: ${why}`);
  };
  const choice = (k: keyof typeof ANNOTATE_CHOICES) =>
    one(k, (ANNOTATE_CHOICES[k] as readonly unknown[]).includes(x[k]), x[k], `one of ${JSON.stringify(ANNOTATE_CHOICES[k])}`);
  one('task', typeof x.task === 'string' && x.task.length <= 40, x.task, 'a label set name (at most 40 characters)');
  one('cls', Number.isInteger(x.cls) && (x.cls as number) >= 0 && (x.cls as number) <= 255, x.cls, 'a class id from 0 to 255');
  one('stroke', x.stroke === 'add' || x.stroke === 'subtract', x.stroke, 'add or subtract');
  one('blind', typeof x.blind === 'boolean', x.blind, 'true or false');
  one('fill', typeof x.fill === 'boolean', x.fill, 'true or false');
  choice('simplify');
  choice('smooth');
  choice('edit_tol');
  choice('ontologies');
  const lab = x.label === null ? null : sanitizeLabel(x.label);
  one('label', x.label === null || (!!lab && lab.source !== 'list'), lab, 'null, or an ontology or free-text label (label schema 1.2)');
  if (x.hidden !== undefined) {
    const ids = Array.isArray(x.hidden) ? x.hidden : null;
    const ok = (ids ?? []).filter((id): id is string => typeof id === 'string' && SHAPE_ID.test(id));
    if (!ids || ids.length > PROJECT_LIMITS.annotationsPerDoc)
      dropped.push(`view.ui.annotate.hidden: a list of at most ${PROJECT_LIMITS.annotationsPerDoc} shape ids required`);
    else {
      settings.hidden = [...new Set(ok)];
      if (ok.length < ids.length) dropped.push(`view.ui.annotate.hidden: ${ids.length - ok.length} entries that are not shape ids`);
    }
  }
  return { settings, dropped };
}

/** `view.ui` with its Annotate settings as readAnnotateSettings accepts them; other keys of `ui.annotate` are kept as written. */
function withAnnotateSettings(ui: Record<string, unknown>): { ui: Record<string, unknown>; dropped: string[] } {
  if (ui.annotate === undefined) return { ui, dropped: [] };
  const { settings, dropped } = readAnnotateSettings(ui.annotate);
  const rest = isObj(ui.annotate) ? Object.fromEntries(Object.entries(ui.annotate).filter(([k]) => !SETTING_KEYS.includes(k))) : {};
  return { ui: { ...ui, annotate: { ...rest, ...settings } }, dropped };
}

// ---------------------------------------------------------------------------------------------------- the review queue

export const REVIEW_SCHEMA = 'allineate.review/1';
/** The caps of a review queue in a project file: those of Review's queue files (packages/app/src/modes/review.ts). */
export const REVIEW_LIMITS = { items: 1000, strips: 200, reasons: 10, note: 2000, reviewer: 200, layers: 200 } as const;
const REVIEW_DECISIONS: readonly unknown[] = ['accept', 'reject', 'unsure'];
const REVIEW_SLAB_NAMES = ['sub', 'stain', 'sample', 'session'];
/** the image a decision was made on (a record's `view.image`, #273) */
const REVIEW_IMAGES: readonly unknown[] = ['even', 'stored', 'seams', 'mixed'];

/**
 * The problems of the review queue of a project file (`review`, 1.1.0, issue #253; empty: none). It is Review's export
 * (allineate.review/1): the slab it is for (its names and the zarr ids of its strips), the queue's items and one record per
 * decided item. Review checks it again against the open viewer (readReview) and restores it only on the same strips.
 */
export function reviewErrors(r: unknown): string[] {
  if (!isObj(r)) return ['review: an object required'];
  const R = REVIEW_LIMITS;
  const e: string[] = [];
  const text = (v: unknown, max: number): boolean => typeof v === 'string' && v.length <= max;
  const nums = (v: unknown): boolean =>
    Array.isArray(v) && v.length >= 1 && v.length <= 32 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
  const scale = (v: unknown): boolean => v === undefined || (typeof v === 'number' && v > 0 && Number.isFinite(v));
  if (r.schema !== REVIEW_SCHEMA) e.push(`review.schema: ${JSON.stringify(REVIEW_SCHEMA)} required`);
  const slab = r.slab;
  if (!isObj(slab)) e.push('review.slab: the slab of the queue required');
  else {
    const st = slab.strips;
    if (!Array.isArray(st) || !st.length || st.length > R.strips || !st.every((v) => typeof v === 'string' && UUID.test(v)))
      e.push(`review.slab.strips: 1 to ${R.strips} zarr ids required`);
    for (const k of REVIEW_SLAB_NAMES)
      if (slab[k] !== undefined && !text(slab[k], 80)) e.push(`review.slab.${k}: a name of at most 80 characters required`);
    if (slab.mode !== undefined && slab.mode !== 'slab' && slab.mode !== 'strip') e.push('review.slab.mode: slab or strip required');
  }
  if (r.queue_without_slab !== undefined && typeof r.queue_without_slab !== 'boolean')
    e.push('review.queue_without_slab: true or false required');
  const ids = new Set<string>();
  const items = r.items;
  if (!Array.isArray(items) || !items.length || items.length > R.items) e.push(`review.items: a list of 1 to ${R.items} items required`);
  else
    items.forEach((it, i) => {
      const w = `review.items[${i}]`;
      if (!isObj(it)) return void e.push(`${w}: an object required`);
      if (!text(it.id, 80) || ids.has(it.id as string)) e.push(`${w}.id: an id of at most 80 characters, not used before, required`);
      else ids.add(it.id as string);
      if (!nums(it.position)) e.push(`${w}.position: a list of numbers required`);
      if (!scale(it.crossSectionScale)) e.push(`${w}.crossSectionScale: a positive number required`);
      if (it.question !== undefined && !text(it.question, 300)) e.push(`${w}.question: a text of at most 300 characters required`);
    });
  const recs = r.records;
  if (!Array.isArray(recs) || recs.length > ids.size) e.push('review.records: a list of at most one record per item required');
  else {
    const done = new Set<string>();
    recs.forEach((x, i) => {
      const w = `review.records[${i}]`;
      if (!isObj(x)) return void e.push(`${w}: an object required`);
      if (typeof x.item !== 'string' || !ids.has(x.item) || done.has(x.item)) e.push(`${w}.item: an item of the queue, once, required`);
      else done.add(x.item);
      if (!REVIEW_DECISIONS.includes(x.decision)) e.push(`${w}.decision: one of ${REVIEW_DECISIONS.join(', ')} required`);
      if (!Array.isArray(x.reasons) || x.reasons.length > R.reasons || !x.reasons.every((v) => text(v, 80)))
        e.push(`${w}.reasons: a list of at most ${R.reasons} texts required`);
      if (!text(x.note, R.note)) e.push(`${w}.note: a text of at most ${R.note} characters required`);
      if (!text(x.reviewer, R.reviewer)) e.push(`${w}.reviewer: a name of at most ${R.reviewer} characters required`);
      if (typeof x.time !== 'string' || !DATE.test(x.time)) e.push(`${w}.time: an ISO 8601 date-time required`);
      if (!isObj(x.view) || !nums(x.view.position) || !scale(x.view.crossSectionScale))
        e.push(`${w}.view: {position, crossSectionScale?} required`);
      else if (x.view.image !== undefined && !REVIEW_IMAGES.includes(x.view.image))
        e.push(`${w}.view.image: one of ${REVIEW_IMAGES.join(', ')} required`);
      if (!Array.isArray(x.layers) || x.layers.length > R.layers || !x.layers.every((v) => text(v, 200)))
        e.push(`${w}.layers: a list of at most ${R.layers} layer names required`);
    });
  }
  return e;
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const reviewSlabText = (s: Record<string, unknown>): string =>
  shownText(`${String(s.sub ?? '')} ${String(s.stain ?? '')} sample ${String(s.sample ?? '')}${s.mode === 'strip' ? ', one strip' : ''}`);

// ---------------------------------------------------------------------------------------------------- building

export interface AssetRow {
  zarr: string;
  [k: string]: unknown;
}

export interface ProjectInput {
  /** the viewer's state (core.state()) */
  ng: ViewState;
  /** the page's controls and the mode shown, as links store them (`ui`) */
  ui?: Record<string, unknown>;
  /**
   * label documents in JSON form (the tracing module's export is named 'trace'). Prefer `text` (the JSON as allineate.labels
   * wrote it): its numbers are kept exactly, so the document's content hash still holds; `doc` goes through JSON.stringify.
   */
  labels?: ({ name: string; text: string } | { name: string; doc: LabelDocJson })[];
  /** the code that drafted a shape, by its SHA-256 (python-run.ts), or null: each code that the saved shapes name goes in once, unless includeCode is false */
  codeOf?: (sha256: string) => string | null;
  /** the Python editor's code, stored only when given and includeCode */
  editorCode?: string | null;
  createdBy?: string | null;
  created?: string;
  app?: ProjectManifest['app'];
  title?: string;
  /** keep Python code (default true): without it, Python layers are left out and their runs marked code_stripped */
  includeCode?: boolean;
  /**
   * keep names (default true). Without them created_by is null, every label document's annotators and version authors
   * are "anonymous" and its NAME_PARAMS (merge display names, original annotators) are removed; free text, pseudonymous
   * author ids and signing records stay, and the report lists them (`kept`). docs/project/SCHEMA.md, "Names".
   */
  includeNames?: boolean;
  /** DANDI zarr rows (assets.json) to describe the sources with (subject, stain, sample, ...); dandiset added to each */
  assets?: readonly AssetRow[];
  dandiset?: string;
  /** more runs to record (provenance only; layer null) */
  extraRuns?: ModelRun[];
  /** more sources (e.g. from an older project) */
  extraSources?: SourceRef[];
  /** top-level keys to keep (unknown keys of a newer minor version, read earlier) */
  extra?: Record<string, unknown>;
  /**
   * Review's queue and decisions (its export, allineate.review/1, with the slab; issue #253). Without names its reviewers are
   * "anonymous" and its notes are kept as written (the report lists them). One that reviewErrors finds broken is left out,
   * and the report says why.
   */
  review?: Record<string, unknown> | null;
}

/** What a saved file contains, for the person saving it (security review #26: say what goes into the file). */
export interface ProjectReport {
  runs: number;
  pythonRuns: number;
  /** layers left out because their Python code was not saved */
  strippedLayers: string[];
  labels: LabelSummary[];
  editorCode: boolean;
  /** a name is in the file: created_by, or a label document's annotator, version or history author, or NAME_PARAMS key */
  names: boolean;
  /** what may still identify people when names are left out (keptIdentifiers over every label document, per document) */
  kept: string[];
  /** plain-language list: "Python code (2 layers)", "names (file author, annotators, display names)", ... */
  contains: string[];
}

export interface LabelSummary {
  name: string;
  level: number | null;
  shape: number[];
  sets: Record<string, { kind: string; chunks: number }>;
  annotations: number;
  /** traced vector shapes among the annotations: lines, polygons and freehand regions (label schema 1.1, issue #145) */
  shapes: number;
  annotators: string[];
  /** who drew the annotations (their `author`, label schema 1.1) */
  authors: string[];
  /** what people said about shapes (#462) */
  talk: { comments: number; shapes: number };
  /** SHA-256 of the Python code that drafted shapes (`properties.params.run`) */
  codes: string[];
}

/** A traced vector shape (docs/labels/SCHEMA.md, "Vector shapes"): an annotation the tracing tools wrote with its kind. */
export const isTracedShape = (a: unknown): boolean =>
  isObj(a) && isObj(a.properties) && a.properties.tool === 'trace' && ['line', 'polygon', 'freehand'].includes(a.properties.kind as string);
const annotationsList = (doc: LabelDocJson): Record<string, unknown>[] => (doc.annotations ?? []).filter(isObj);
const shapesText = (n: number): string => (n ? `${n} shape${n === 1 ? '' : 's'} (lines, polygons, freehand)` : 'no shapes');

/** the code that the shapes of a document name, once each; what is no SHA-256 is left out */
function codesOf(doc: LabelDocJson): string[] {
  const out = new Set<string>();
  for (const a of annotationsList(doc)) {
    const props = isObj(a.properties) ? a.properties : {};
    const run = isObj(props.params) && isObj(props.params.run) ? props.params.run : {};
    if (run.model === 'python' && typeof run.code_sha256 === 'string' && /^[0-9a-f]{64}$/.test(run.code_sha256)) out.add(run.code_sha256);
  }
  return [...out];
}
export function summarizeLabels(name: string, doc: LabelDocJson): LabelSummary {
  const sets: LabelSummary['sets'] = {};
  for (const [k, s] of Object.entries(doc.label_sets ?? {})) sets[k] = { kind: s.kind, chunks: Object.keys(s.labels?.data ?? {}).length };
  const annotators = [...new Set((doc.provenance ?? []).map((p) => p.annotator).filter((a): a is string => typeof a === 'string'))];
  const authors = [
    ...new Set(
      annotationsList(doc)
        .map((a) => a.author)
        .filter((a): a is string => typeof a === 'string'),
    ),
  ];
  return {
    name,
    level: typeof doc.volume?.level === 'number' ? doc.volume.level : null,
    shape: doc.volume?.shape ?? [],
    sets,
    annotations: doc.annotations?.length ?? 0,
    shapes: (doc.annotations ?? []).filter(isTracedShape).length,
    annotators,
    authors,
    talk: commentsIn(doc.annotations),
    codes: codesOf(doc),
  };
}

/**
 * allineate.labels' content hash of a label document (tree, chunks inline): SHA-256 of its canonical JSON without `version`
 * and `history`. Equal to `LabelDocument.content_hash()` for a document as allineate.labels writes it (every document the
 * page exports); for a document allineate.labels would normalize first (keys it drops, numbers it rewrites) the two differ.
 */
export async function labelContentHash(tree: JsonNode): Promise<string> {
  if (tree.t !== 'obj') throw new ProjectError('a label document must be an object');
  return sha256Hex(canonicalJsonText({ t: 'obj', e: tree.e.filter(([k]) => k !== 'version' && k !== 'history') }));
}

/**
 * The author of the version allineate.labels records when it reads a document whose stored version held in another form (a
 * newer patch version of the label schema, say; issue #261; `REREAD_AUTHOR` in allineate.labels). It names the library, not a person: a save
 * without names keeps it, and it counts as no name.
 */
export const REREAD_AUTHOR = LABELS_SCHEMA;
/** The message of that version, as allineate.labels writes it: the library's words, not free text. */
const REREAD_MESSAGE = /^read as label schema \d+\.\d+\.\d+ \(written as \d+\.\d+\.\d+\); the version held as written$/;

/**
 * allineate.labels `verify_stored`: the label document as written (tree, chunks inline) matches its version (labelContentHash
 * of the document with its own schema_version) and the history chain is unbroken: each version names the previous one's
 * hash as its parent and numbers one more, and the first has no parent. A version's hash covers the document as it was
 * written, so a document of another label schema version verifies here as it is; what allineate.labels writes after reading it carries
 * the version recording that change (docs/labels/SCHEMA.md, "Versions and diffs").
 */
export async function labelVersionHolds(tree: JsonNode): Promise<boolean> {
  const ver = member(tree, 'version');
  const hist = member(tree, 'history') ?? { t: 'arr', e: [] };
  if (ver?.t !== 'obj' || hist.t !== 'arr' || !hist.e.every((v) => v.t === 'obj')) return false;
  if ((await labelContentHash(tree)) !== strOf(member(ver, 'content_hash'))) return false;
  const value = (n: JsonNode | undefined): string | null =>
    n === undefined || (n.t === 'lit' && n.v === null) ? null : n.t === 'str' ? n.v : `\u0000${canonicalJsonText(n)}`;
  const count = (v: JsonNode): number => {
    const n = member(v, 'number');
    return n?.t === 'num' && /^-?(0|[1-9]\d*)$/.test(n.raw) && Number.isSafeInteger(+n.raw) ? +n.raw : NaN;
  };
  const chain = [...hist.e, ver];
  return (
    value(member(chain[0], 'parent')) === null &&
    chain.every(
      (v, i) => !i || (value(member(v, 'parent')) === value(member(chain[i - 1], 'content_hash')) && count(v) === count(chain[i - 1]!) + 1),
    )
  );
}

const ANON = 'anonymous';
/** The version record when names leave a document (the date is the save's). */
export const ANONYMIZED_MESSAGE = 'names removed when the project was saved (annotators and authors: anonymous)';
/**
 * Provenance `params` keys that hold names (docs/project/SCHEMA.md, "Names"): `identity` holds the display name and the
 * original annotator that allineate.merge records for an author layer (issue #129); `exported_annotator` is where earlier
 * drafts of the merge put the original annotator.
 */
export const NAME_PARAMS: readonly string[] = ['identity', 'exported_annotator'];
/** Provenance `params` keys of signed author logs (allineate.merge, design #25 8.2): kept, so signatures still verify. */
export const SIGNING_PARAMS: readonly string[] = ['key', 'sig', 'log', 'head'];
const MERGE_SEP = '__';
const CANDIDATE_SET = 'candidate';

/**
 * Names out of a label document (tree), for a save without names: every provenance `annotator`, every annotation `author`
 * (who drew a shape, label schema 1.1) and `properties.edited_by` (who edited a loaded shape, #254), the names in the records of a shape
 * (`by`; of its history also `author` and `from.annotator`, #451) and in the document's own `records` (label schema 1.5.0), the version author and
 * the history authors become "anonymous" (but REREAD_AUTHOR, the library), and the NAME_PARAMS keys leave provenance `params`
 * (a `params` left empty goes too, as allineate.labels writes it). What stays is listed by keptIdentifiers. Names are content,
 * so the document's hash changes: when its version held before
 * (allineate.labels verify_version), a new version records the change (number + 1, parent = the old hash), so it still holds
 * and the version chain (#10) continues. A version that did not hold before (edits since the last commit) is left as it was.
 */
async function anonymize(tree: JsonNode, date: string): Promise<void> {
  const list = (n: JsonNode | undefined): JsonNode[] => (n?.t === 'arr' ? n.e : []);
  const anon = (o: JsonNode | undefined, key: string): boolean => {
    const v = member(o, key);
    if (!o || v?.t !== 'str' || v.v === ANON) return false;
    setMember(o, key, { t: 'str', v: ANON });
    return true;
  };
  /** a record of a shape: who wrote it, and of an edit, who drew the old shape and who made its voxels */
  const anonRecord = (r: JsonNode): boolean => {
    let c = anon(r, 'by');
    c = anon(r, 'author') || c;
    return anon(member(r, 'from'), 'annotator') || c;
  };
  const ver = member(tree, 'version');
  const oldHash = strOf(member(ver, 'content_hash'));
  const number = member(ver, 'number');
  const held = !!oldHash && number?.t === 'num' && (await labelContentHash(tree)) === oldHash;
  let changed = false;
  for (const p of list(member(tree, 'provenance'))) {
    changed = anon(p, 'annotator') || changed;
    const prm = member(p, 'params');
    if (p.t !== 'obj' || prm?.t !== 'obj') continue;
    const keep = prm.e.filter(([k]) => !NAME_PARAMS.includes(k));
    if (keep.length === prm.e.length) continue;
    changed = true;
    if (keep.length) prm.e = keep;
    else p.e = p.e.filter(([k]) => k !== 'params');
  }
  for (const a of list(member(tree, 'annotations'))) {
    changed = anon(a, 'author') || changed;
    changed = anon(member(a, 'properties'), 'edited_by') || changed; // who edited a loaded shape (#254)
    // who wrote a comment (#462), or edited the shape (#451)
    for (const r of list(member(member(a, 'properties'), 'records'))) changed = anonRecord(r) || changed;
  }
  for (const r of list(member(tree, 'records'))) changed = anonRecord(r) || changed; // the records of shapes that are gone (#451)
  const anonVersion = (v: JsonNode | undefined) => strOf(member(v, 'author')) === REREAD_AUTHOR || anon(v, 'author');
  anonVersion(ver);
  for (const h of list(member(tree, 'history'))) anonVersion(h);
  const n = Number(number?.t === 'num' ? number.raw : NaN);
  if (!held || !changed || !ver || !Number.isSafeInteger(n)) return;
  const history = member(tree, 'history');
  if (history?.t === 'arr') history.e.push(ver);
  else setMember(tree, 'history', { t: 'arr', e: [ver] });
  const content_hash = await labelContentHash(tree);
  setMember(tree, 'version', toJsonNode({ number: n + 1, content_hash, parent: oldHash, author: ANON, date, message: ANONYMIZED_MESSAGE }));
}

/**
 * True when a label document holds a name: an annotator, an annotation author or editor (`properties.edited_by`), a version
 * or history author other than "anonymous" and REREAD_AUTHOR, or a NAME_PARAMS key.
 */
export function hasNames(doc: LabelDocJson): boolean {
  const named = (v: unknown) => typeof v === 'string' && v !== '' && v !== ANON;
  const byPerson = (v: unknown) => named(v) && v !== REREAD_AUTHOR;
  const namedRecord = (r: unknown): boolean => isObj(r) && (named(r.by) || named(r.author) || (isObj(r.from) && named(r.from.annotator)));
  return (
    (doc.provenance ?? []).some((p) => named(p.annotator) || NAME_PARAMS.some((k) => isObj(p.params) && k in p.params)) ||
    annotationsList(doc).some(
      (a) =>
        named(a.author) ||
        (isObj(a.properties) &&
          (named(a.properties.edited_by) || (Array.isArray(a.properties.records) && a.properties.records.some(namedRecord)))),
    ) ||
    (Array.isArray(doc.records) && doc.records.some(namedRecord)) ||
    byPerson(doc.version?.author) ||
    (doc.history ?? []).some((h) => byPerson(h?.author))
  );
}

/** How many shapes of a label document have a name that a person typed. It is free text, and stays also without names. */
const shapeNames = (doc: LabelDocJson): number =>
  annotationsList(doc).filter((a) => isObj(a.properties) && typeof a.properties.name === 'string').length;

/**
 * What still identifies people in a label document after its names are removed (docs/project/SCHEMA.md, "Names"): the
 * save report lists these, so "no names" never claims more than it does. Free text (provenance `notes`, version and
 * history messages, labels typed as free text, names typed for single shapes, comments) is kept as written; pseudonymous author ids
 * (merge label sets `<task>__<id>`) and signing records (SIGNING_PARAMS) are kept, because attribution and signature checks depend on them.
 */
export function keptIdentifiers(doc: LabelDocJson): string[] {
  const prov = doc.provenance ?? [];
  const said = (v: unknown) => typeof v === 'string' && v !== '' && v !== ANONYMIZED_MESSAGE;
  const notes = prov.filter((p) => said(p.notes)).length;
  // the message of a version the library recorded on reading is the library's, not free text
  const byLibrary = (v: { author?: unknown; message?: unknown } | null | undefined) =>
    v?.author === REREAD_AUTHOR && typeof v.message === 'string' && REREAD_MESSAGE.test(v.message);
  const messages = [doc.version, ...(doc.history ?? [])].filter((v) => !byLibrary(v) && said(v?.message)).length;
  const typed = annotationsList(doc).filter((a) => isObj(a.label) && a.label.source === 'text' && said(a.label.text)).length;
  const ids = new Set(
    Object.keys(doc.label_sets ?? {})
      .map((k) => k.split(MERGE_SEP).slice(1).join(MERGE_SEP))
      .filter((id) => id && id !== CANDIDATE_SET),
  );
  const signed = prov.filter((p) => isObj(p.params) && SIGNING_PARAMS.some((k) => k in p.params!)).length;
  const out: string[] = [];
  const s = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  if (notes) out.push(`free-text notes (${s(notes, 'provenance record')})`);
  if (messages) out.push(`version messages (${messages})`);
  if (typed) out.push(`free-text labels (${s(typed, 'annotation')})`);
  if (shapeNames(doc)) out.push(`names typed for ${s(shapeNames(doc), 'shape')}`);
  const talk = commentsIn(doc.annotations);
  if (talk.comments) out.push(`the texts of ${commentsText(talk)}`);
  if (earlierIn(doc.annotations)) out.push(earlierText(earlierIn(doc.annotations)));
  if (ids.size) out.push(`pseudonymous author ids (${s(ids.size, 'author')}, in label set names and shape ids)`);
  if (signed) out.push(`signing keys and signatures (${s(signed, 'provenance record')})`);
  return out;
}

/** The arrays of a label document tree (labels and prov of every set), chunks or not. */
function* labelArrays(tree: JsonNode): Generator<JsonNode> {
  const sets = member(tree, 'label_sets');
  if (sets?.t !== 'obj') return;
  for (const [, s] of sets.e)
    for (const an of ['labels', 'prov']) {
      const a = member(s, an);
      if (a?.t === 'obj') yield a;
    }
}
/** Chunk records of a label document tree: (set, array, key, the array node, the record node), in document order. */
function* chunkRecords(tree: JsonNode): Generator<[string, string, string, JsonNode, JsonNode]> {
  const sets = member(tree, 'label_sets');
  if (sets?.t !== 'obj') return;
  for (const [set, s] of sets.e)
    for (const an of ['labels', 'prov']) {
      const a = member(s, an);
      const data = member(a, 'data');
      if (a && data?.t === 'obj') for (const [k, rec] of data.e) yield [set, an, k, a, rec];
    }
}
const strOf = (n: JsonNode | undefined): string => (n?.t === 'str' ? n.v : '');

/** The DANDI zarrs the image layers read (S3 zarr URLs and our virtual stitched slabs), described from `assets`. */
export function viewSources(ng: ViewState, assets: readonly AssetRow[] = [], dandiset?: string): SourceRef[] {
  const byId = new Map(assets.map((a) => [a.zarr, a]));
  const out = new Map<string, SourceRef>();
  for (const l of ng.layers ?? []) {
    if (l.type !== 'image') continue;
    const txt = JSON.stringify(l.source ?? '');
    // slabs with their strips at corrected places (docs/models/STRIPS.md)
    const joined = new Set([...txt.matchAll(/slab\/([0-9a-f+-]+)~[jp]/g)].flatMap((m) => (m[1] ?? '').split('+')));
    const ids = [
      ...[...txt.matchAll(/virtual\/(?:[0-9a-f]{32}\/)?slab\/([0-9a-f+-]+)/g)].flatMap((m) => (m[1] ?? '').split('+')),
      ...[...txt.matchAll(/dandiarchive\.s3\.amazonaws\.com\/zarr\/([0-9a-f-]{36})/g)].map((m) => m[1] ?? ''),
    ].filter((x) => UUID.test(x));
    for (const id of ids) {
      const s = out.get(id) ?? { zarr: id, url: `https://dandiarchive.s3.amazonaws.com/zarr/${id}/`, layers: [] };
      if (!s.layers!.includes(l.name)) s.layers!.push(l.name);
      const row = byId.get(id);
      if (row) for (const [k, v] of Object.entries(row)) if (k !== 'zarr' && !(k in s)) s[k] = v;
      if (dandiset && row) s.dandiset = dandiset;
      if (joined.has(id)) s.places = 'corrected'; // absent: where the archive states them
      out.set(id, s);
    }
  }
  return [...out.values()];
}

/**
 * A project from the page's state: the view without the tracing module's layers, model runs out of the segmentation
 * layers (Python code moved to its own entries), label documents with their chunks as entries. Returns the manifest, the
 * ZIP entries (project.json first) and a report of what the file contains.
 */
export async function buildProject(
  input: ProjectInput,
): Promise<{ manifest: ProjectManifest; entries: ZipEntryIn[]; report: ProjectReport }> {
  const includeCode = input.includeCode !== false;
  const includeNames = input.includeNames !== false;
  const created = input.created ?? new Date().toISOString();
  const ng = clone(input.ng);
  const entries: ZipEntryIn[] = [];
  const codeEntries = new Map<string, CodeRef>();
  const addCode = async (text: string, name?: string): Promise<CodeRef> => {
    const bytes = enc.encode(text);
    if (bytes.length > PROJECT_LIMITS.codeBytes)
      throw new ProjectError(`Python code of ${bytes.length} bytes (limit ${PROJECT_LIMITS.codeBytes})`);
    const sha256 = await sha256Hex(bytes);
    const entry = `code/${name ?? sha256.slice(0, 16)}.py`;
    const have = codeEntries.get(entry);
    if (have) return have;
    const ref = { entry, sha256, bytes: bytes.length };
    codeEntries.set(entry, ref);
    entries.push({ name: entry, data: bytes });
    return ref;
  };
  // the view: drop the tracing module's layers and outlines, turn model-run layers into run references
  const runs: ModelRun[] = [];
  const stripped: string[] = [];
  const layers: LayerSpec[] = [];
  for (const l of ng.layers ?? []) {
    if (isTraceLayer(l)) continue;
    if (l.name === TRACE.outlines || l.name.startsWith(TRACE.beside)) {
      const own = annotationsOf(l).filter((a) => !(isObj(a) && typeof a.id === 'string' && TRACE.annotationId.test(a.id)));
      if (own.length) layers.push({ ...l, annotations: own } as LayerSpec);
      continue;
    }
    const params = l.type === 'segmentation' ? runParamsOf(sourceUrlOf(l)) : null;
    if (!params) {
      const url = sourceUrlOf(l);
      layers.push(url && withoutPageToken(url) !== url ? withSourceUrl(l, withoutPageToken(url)) : l); // our slab: no page token
      continue;
    }
    const { code, ...rest } = params;
    const run: ModelRun = { layer: l.name, params: rest, code: null };
    if (typeof code === 'string') {
      if (!includeCode) {
        stripped.push(l.name);
        runs.push({ ...run, layer: null, code_stripped: true });
        continue;
      }
      run.code = await addCode(code);
    }
    layers.push(withSourceUrl(l, `run:${runs.length}`));
    runs.push(run);
  }
  if (ng.layers) ng.layers = layers;
  for (const r of input.extraRuns ?? []) runs.push({ ...clone(r), layer: null });
  // label documents: chunks out of the JSON into entries
  const labels: LabelsRef[] = [];
  const summaries: LabelSummary[] = [];
  const kept: string[] = [];
  let namedDocs = false;
  let namedShapes = 0;
  for (const item of input.labels ?? []) {
    const name = item.name;
    const text = 'text' in item ? item.text : JSON.stringify(item.doc);
    let tree: JsonNode;
    try {
      tree = parseJsonText(text);
    } catch (e) {
      throw new ProjectError(`label document ${name}: ${(e as Error).message}`);
    }
    const errs = validateLabelDoc(JSON.parse(text), name, 'inline');
    if (!NAME.test(name)) errs.unshift(`label document name ${JSON.stringify(name)}: ${NAME_RULE} required`);
    if (errs.length) throw new ProjectError(errs);
    if (!includeNames) await anonymize(tree, created);
    for (const [set, an, k, a, rec] of chunkRecords(tree)) {
      const file = chunkEntry(name, set, an, k);
      entries.push({ name: file, data: base64Decode(strOf(member(rec, 'data'))) });
      const data = member(a, 'data') as Extract<JsonNode, { t: 'obj' }>;
      data.e[data.e.findIndex(([kk]) => kk === k)] = [k, toJsonNode({ file, sha256: strOf(member(rec, 'sha256')) })];
    }
    for (const a of labelArrays(tree)) setMember(a, 'encoding', { t: 'str', v: 'zlib' }); // also arrays without chunks, as Python writes
    const entry = `labels/${name}/document.json`;
    const out = stringifyJsonText(tree);
    entries.push({ name: entry, data: enc.encode(out) });
    labels.push({ name, entry });
    const saved = JSON.parse(out) as LabelDocJson;
    summaries.push(summarizeLabels(name, saved));
    namedDocs = namedDocs || hasNames(saved);
    namedShapes += shapeNames(saved);
    for (const k of keptIdentifiers(saved)) kept.push(`"${name}": ${k}`);
  }
  // the code that drafted shapes, once each: a run without a layer, so nothing starts it
  const drafted = [...new Set(summaries.flatMap((x) => x.codes))];
  const without: string[] = [];
  let shapeCodes = 0;
  for (const sha of drafted) {
    const text = includeCode ? (input.codeOf?.(sha) ?? null) : null;
    if (text === null || (await sha256Hex(enc.encode(text))) !== sha) without.push(sha);
    else {
      runs.push({ layer: null, params: { kind: SHAPE_CODE, code_sha256: sha }, code: await addCode(text) });
      shapeCodes++;
    }
  }
  const editor = includeCode && input.editorCode && input.editorCode.trim() ? await addCode(input.editorCode, 'editor') : null;
  // the review queue: checked as a reader checks it; its reviewers are names, its notes free text
  let review: Record<string, unknown> | null = input.review ? clone(input.review) : null;
  const reviewBad = review ? reviewErrors(review) : [];
  if (reviewBad.length) review = null;
  const records = (review?.records ?? []) as Record<string, unknown>[];
  if (review && !includeNames) for (const r of records) r.reviewer = ANON;
  const reviewNotes = records.filter((r) => r.note).length;
  if (review && !includeNames && reviewNotes) kept.push(`the review: ${reviewNotes} decision note${reviewNotes > 1 ? 's' : ''}`);
  const manifest: ProjectManifest = {
    schema: PROJECT_SCHEMA,
    schema_version: PROJECT_VERSION,
    created,
    created_by: includeNames && input.createdBy ? input.createdBy : null,
    app: input.app ?? null,
    ...(input.title ? { title: input.title } : {}),
    view: { ui: clone(input.ui ?? {}), neuroglancer: ng },
    sources: [...viewSources(ng, input.assets, input.dandiset), ...clone(input.extraSources ?? [])],
    model_runs: runs,
    labels,
    editor_code: editor,
    ...(review ? { review } : {}),
  };
  for (const [k, v] of Object.entries(input.extra ?? {})) if (!(k in manifest)) manifest[k] = clone(v);
  const errs = validateManifest(manifest);
  if (errs.length) throw new ProjectError(errs);
  entries.unshift({ name: PROJECT_MANIFEST, data: enc.encode(JSON.stringify(manifest, null, 1) + '\n') });
  const pythonRuns = runs.filter((r) => r.code && !isShapeCode(r)).length;
  const names = !!manifest.created_by || namedDocs || records.some((r) => r.reviewer !== ANON);
  const reviewOf =
    review && `${reviewSlabText(review.slab as Record<string, unknown>)} (${count((review.items as unknown[]).length, 'item')}`;
  const own = manifest.sources.filter((s) => s.computer === true).length;
  const talk = { comments: 0, shapes: 0 };
  for (const x of summaries) {
    talk.comments += x.talk.comments;
    talk.shapes += x.talk.shapes;
  }
  const contains = [
    'view (position, zoom, layers)',
    ...(runs.length > shapeCodes ? [`${runs.length - shapeCodes} model run${runs.length - shapeCodes > 1 ? 's' : ''} (parameters)`] : []),
    ...(summaries.length ? [`painted labels and ${shapesText(summaries.reduce((n, x) => n + x.shapes, 0))}`] : []),
    ...(shapeCodes ? [`the Python code that drafted shapes (${shapeCodes})`] : []),
    ...(without.length
      ? [`not the Python code that drafted some shapes (${without.length}): ${includeCode ? 'this browser does not have it' : 'left out'}`]
      : []),
    ...(review
      ? [`the review queue of ${reviewOf}, ${count(records.length, 'decision')})`]
      : reviewBad.length
        ? [`not the review queue (${reviewBad[0]})`]
        : []),
    ...(pythonRuns || editor
      ? [
          `Python code (${[pythonRuns ? `${pythonRuns} layer${pythonRuns > 1 ? 's' : ''}` : '', editor ? 'editor' : ''].filter(Boolean).join(', ')})`,
        ]
      : []),
    ...(names
      ? ['names (file author, annotators, display names)']
      : summaries.length
        ? ['no names (file author, annotators, display names)']
        : []),
    ...(!names && kept.length ? [`kept as written: ${kept.join(', ')}`] : []),
    ...(names && namedShapes ? [`names typed for ${namedShapes} shape${namedShapes === 1 ? '' : 's'}`] : []),
    ...(names && talk.comments ? [commentsText(talk)] : []),
    ...(own ? [`names of ${own} image file${own === 1 ? '' : 's'} on this computer and of their folder (not the images)`] : []),
    'times',
  ];
  return {
    manifest,
    entries,
    report: { runs: runs.length, pythonRuns, strippedLayers: stripped, labels: summaries, editorCode: !!editor, names, kept, contains },
  };
}

/** buildProject, then the ZIP bytes (entries stored; every entry dated `created`). */
export async function writeProject(input: ProjectInput): Promise<{ bytes: Uint8Array; manifest: ProjectManifest; report: ProjectReport }> {
  const { manifest, entries, report } = await buildProject(input);
  const t = new Date(manifest.created);
  return { bytes: writeZip(entries, Number.isFinite(t.getTime()) ? t : undefined), manifest, report };
}

// ---------------------------------------------------------------------------------------------------- reading

/** Whether the first non-blank byte (within 64) is `{`. */
function looksLikeJson(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length && i < 64 && /\s/.test(String.fromCharCode(bytes[i]!))) i++;
  return bytes[i] === 0x7b;
}

/** What a file is: a project ZIP, a JSON project (0.x draft) or label document, or neither (JSON is parsed to tell). */
export function sniffProject(bytes: Uint8Array): 'zip' | 'project-json' | 'labels-json' | 'unknown' {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4) return 'zip';
  if (!looksLikeJson(bytes) || bytes.length > PROJECT_LIMITS.jsonBytes) return 'unknown';
  let schema: unknown;
  try {
    schema = (JSON.parse(strictUtf8(bytes)) as { schema?: unknown }).schema;
  } catch {
    return 'unknown';
  }
  return schema === PROJECT_SCHEMA ? 'project-json' : schema === LABELS_SCHEMA ? 'labels-json' : 'unknown';
}

/**
 * A project 0.x (the draft single-JSON form of allineate.labels.to_project: `neuroglancer_state`, `model_runs`, `labels`,
 * `sources`) -> the inputs of a 1.0 project. Raw `virtual/seg` layers become model runs; free-form 0.x runs are kept as
 * runs without a layer.
 */
export function migrateProject(d: Record<string, unknown>, labelsText?: string): ProjectInput {
  const v = parseVersion(d.schema_version);
  if (d.schema !== PROJECT_SCHEMA || !v || v[0] !== 0)
    throw new ProjectError(`not a 0.x project (${String(d.schema)} ${String(d.schema_version)})`);
  const extraRuns: ModelRun[] = (Array.isArray(d.model_runs) ? d.model_runs : []).map((r) => ({
    layer: null,
    params: isObj(r) ? clone(r) : { value: r },
    code: null,
  }));
  const known = new Set(['schema', 'schema_version', 'created', 'created_by', 'sources', 'neuroglancer_state', 'model_runs', 'labels']);
  const extra = Object.fromEntries(Object.entries(d).filter(([k]) => !known.has(k)));
  const ng = isObj(d.neuroglancer_state) ? (clone(d.neuroglancer_state) as ViewState) : {};
  if (Array.isArray(ng.layers))
    ng.layers = ng.layers.map(
      (l, i) => (isObj(l) && typeof l.name === 'string' ? l : { ...(isObj(l) ? l : {}), name: `layer ${i + 1}` }) as LayerSpec,
    );
  return {
    ng,
    ui: {},
    labels: isObj(d.labels)
      ? [labelsText ? { name: 'labels', text: labelsText } : { name: 'labels', doc: d.labels as unknown as LabelDocJson }]
      : [],
    createdBy: typeof d.created_by === 'string' ? d.created_by : null,
    ...(typeof d.created === 'string' && DATE.test(d.created) ? { created: d.created } : {}),
    extraRuns,
    extraSources: (Array.isArray(d.sources) ? d.sources : []).filter(
      (s): s is SourceRef => isObj(s) && [s.zarr, s.url, s.asset].some((x) => typeof x === 'string'),
    ),
    extra,
  };
}

export interface ReadOptions {
  inflate?: Inflate;
  limits?: Partial<ProjectLimits>;
}

/**
 * Read and validate a project file: a ZIP (1.x) or a JSON project 0.x, which is migrated. Refuses newer major versions,
 * unsafe or oversized archives, chunks that do not decompress to exactly their size or do not match their SHA-256, and code
 * whose SHA-256 differs from the manifest. Nothing in the file is run.
 */
export async function readProject(bytes: Uint8Array, opts: ReadOptions = {}): Promise<Project> {
  const L = { ...PROJECT_LIMITS, ...opts.limits };
  const inflate = opts.inflate ?? streamInflate;
  if (bytes.length > L.fileBytes) throw new ProjectError(`the file has ${bytes.length} bytes (limit ${L.fileBytes})`);
  const kind = sniffProject(bytes);
  if (kind === 'labels-json')
    throw new ProjectError('this is a label file (allineate.labels), not a project: load it with "Load labels" under Trace regions');
  if (kind === 'project-json') {
    if (bytes.length > L.jsonBytes) throw new ProjectError(`the JSON project has ${bytes.length} bytes (limit ${L.jsonBytes})`);
    const text = strictUtf8(bytes);
    const d = JSON.parse(text) as Record<string, unknown>;
    if (nestedDeeper(d, L.jsonDepth)) throw new ProjectError(`the JSON project: nested more than ${L.jsonDepth} levels deep`);
    const v = parseVersion(d.schema_version);
    if (v && v[0] > 0) throw new ProjectError(`a ${String(d.schema_version)} project is a ZIP file, not JSON`);
    let lab: JsonNode | undefined;
    try {
      lab = member(parseJsonText(text, L.jsonDepth + 1), 'labels');
    } catch (e) {
      throw new ProjectError(`the JSON project: ${(e as Error).message}`);
    }
    const { bytes: zipped } = await writeProject(migrateProject(d, lab ? stringifyJsonText(lab) : undefined));
    const p = await readProject(zipped, opts);
    p.warnings.unshift(`migrated from project version ${String(d.schema_version)} (the single-JSON draft) to ${PROJECT_VERSION}`);
    return p;
  }
  if (kind !== 'zip') {
    if (looksLikeJson(bytes)) checkLabelFileSize(bytes.length, 'this JSON file', L); // too large to tell a label file from a JSON project
    throw new ProjectError('not a project file (expected a ZIP with project.json)');
  }
  let files: Map<string, Uint8Array>;
  try {
    files = await readZip(
      bytes,
      { maxEntries: L.entries, maxEntryBytes: L.entryBytes, maxTotalBytes: L.totalBytes, maxRatio: L.ratio },
      inflate,
    );
  } catch (e) {
    throw new ProjectError(e instanceof ZipError ? e.message : String(e));
  }
  const raw = files.get(PROJECT_MANIFEST);
  if (!raw) throw new ProjectError('project.json missing: not a project file');
  if (raw.length > L.jsonBytes) throw new ProjectError(`project.json has ${raw.length} bytes (limit ${L.jsonBytes})`);
  let manifest: unknown;
  try {
    manifest = JSON.parse(strictUtf8(raw));
  } catch (e) {
    throw new ProjectError(`project.json is not valid JSON: ${(e as Error).message}`);
  }
  if (nestedDeeper(manifest, L.jsonDepth)) throw new ProjectError(`project.json: nested more than ${L.jsonDepth} levels deep`);
  const v = isObj(manifest) ? parseVersion(manifest.schema_version) : null;
  if (v && v[0] > 1)
    throw new ProjectError(
      `made by a newer version of the format (${String((manifest as ProjectManifest).schema_version)}); this page reads 1.x: update the page`,
    );
  const errs = validateManifest(manifest);
  if (errs.length) throw new ProjectError(errs);
  const m = manifest as ProjectManifest;
  const used = new Set<string>([PROJECT_MANIFEST]);
  const warnings: string[] = [];
  const kept = withAnnotateSettings(m.view.ui); // Annotate's settings (1.1.0): each one checked, a broken one left out
  m.view.ui = kept.ui;
  for (const d of kept.dropped) warnings.push(`a setting was left out (${d})`);
  const reviewBad = m.review === undefined ? [] : reviewErrors(m.review); // the review queue (1.1.0): left out when broken
  if (reviewBad.length) {
    delete m.review;
    warnings.push(`the review queue was left out (${reviewBad.slice(0, 3).join('; ')}${reviewBad.length > 3 ? '; ...' : ''})`);
  }
  // code: present, within limits, matching its hash, UTF-8
  const code = new Map<string, string>();
  for (const ref of [...m.model_runs.map((r) => r.code), m.editor_code]) {
    if (!ref || code.has(ref.entry)) continue;
    const b = files.get(ref.entry);
    if (!b) throw new ProjectError(`${ref.entry}: missing`);
    if (b.length !== ref.bytes || b.length > L.codeBytes)
      throw new ProjectError(`${ref.entry}: ${b.length} bytes, the manifest says ${ref.bytes}`);
    if ((await sha256Hex(b)) !== ref.sha256) throw new ProjectError(`${ref.entry}: SHA-256 does not match the manifest`);
    try {
      code.set(ref.entry, strictUtf8(b));
    } catch {
      throw new ProjectError(`${ref.entry}: not UTF-8 text`);
    }
    used.add(ref.entry);
  }
  // label documents: chunks back inline, each decompressed within its exact size and checked against its hash
  const labels: Project['labels'] = [];
  let labelBytes = 0;
  for (const ref of m.labels) {
    const b = files.get(ref.entry);
    if (!b) throw new ProjectError(`${ref.entry}: missing`);
    if (b.length > L.jsonBytes) throw new ProjectError(`${ref.entry}: ${b.length} bytes (limit ${L.jsonBytes})`);
    used.add(ref.entry);
    let doc: LabelDocJson;
    let tree: JsonNode;
    try {
      const text = strictUtf8(b);
      doc = JSON.parse(text) as LabelDocJson;
      tree = parseJsonText(text, L.jsonDepth + 1);
    } catch (e) {
      throw new ProjectError(`${ref.entry}: not valid JSON: ${(e as Error).message}`);
    }
    if (nestedDeeper(doc, L.jsonDepth)) throw new ProjectError(`${ref.entry}: nested more than ${L.jsonDepth} levels deep`);
    const de = validateLabelDoc(doc, ref.name, 'entries', L);
    if (de.length) throw new ProjectError(de);
    labelBytes += labelDocBytes(doc);
    if (labelBytes > L.labelBytes) throw new ProjectError(tooManyLabels(labelBytes, L.labelBytes, [...labels.map((l) => l.doc), doc]));
    for (const [set, an, k, a, rec] of chunkRecords(tree)) {
      const arr = doc.label_sets[set]![an as 'labels' | 'prov']!;
      const file = strOf(member(rec, 'file'));
      const sha = strOf(member(rec, 'sha256'));
      const z = files.get(file);
      if (!z) throw new ProjectError(`${file}: missing`);
      const want = chunkBytes(arr, k);
      let rawChunk: Uint8Array;
      try {
        rawChunk = await inflate('deflate', z, want);
      } catch (e) {
        throw new ProjectError(`${file}: ${(e as Error).message}`);
      }
      if (rawChunk.length !== want) throw new ProjectError(`${file}: decodes to ${rawChunk.length} bytes, expected ${want}`);
      if ((await sha256Hex(rawChunk)) !== sha) throw new ProjectError(`${file}: SHA-256 does not match (corrupt or edited)`);
      const data = member(a, 'data') as Extract<JsonNode, { t: 'obj' }>;
      data.e[data.e.findIndex(([kk]) => kk === k)] = [k, toJsonNode({ data: base64Encode(z), sha256: sha })];
      used.add(file);
    }
    for (const a of labelArrays(tree)) setMember(a, 'encoding', { t: 'str', v: 'zlib+base64' });
    const text = stringifyJsonText(tree);
    labels.push({ name: ref.name, doc: JSON.parse(text) as LabelDocJson, text });
  }
  const unused = [...files.keys()].filter((k) => !used.has(k));
  if (unused.length)
    warnings.push(
      `${unused.length} entr${unused.length > 1 ? 'ies' : 'y'} not named by project.json ignored (${unused.slice(0, 3).join(', ')})`,
    );
  return { manifest: m, labels, code, warnings };
}

/** Entry names and sizes of a project ZIP without decompressing anything (for a quick look). */
export function listProject(bytes: Uint8Array): { name: string; size: number }[] {
  return listZip(bytes).map((e) => ({ name: e.name, size: e.size }));
}

// ---------------------------------------------------------------------------------------------------- loading into the page

/**
 * The Neuroglancer state to restore: `run:<n>` sources become `virtual/seg` URLs under `base` (the site root) built from
 * the run's parameters (and its code, for Python runs), with a fresh `stamp`; our virtual volumes saved on another host
 * are pointed at this one. Returns the state and the layers whose runs carry Python code (they wait for approval).
 */
export function resolveView(p: Pick<Project, 'manifest' | 'code'>, base: string, stamp: string): { ng: ViewState; pythonLayers: string[] } {
  const ng = clone(p.manifest.view.neuroglancer);
  const pythonLayers: string[] = [];
  const site = new URL('virtual/', base).href;
  ng.layers = (ng.layers ?? []).map((l) => {
    const url = sourceUrlOf(l);
    const ref = url?.match(RUN_REF);
    if (ref) {
      const run = p.manifest.model_runs[+ref[1]!]!;
      const params: Record<string, unknown> = { ...run.params };
      if (run.code) {
        const text = p.code.get(run.code.entry);
        if (text === undefined) throw new ProjectError(`${run.code.entry}: missing`);
        params.code = text;
        pythonLayers.push(l.name);
      }
      return withSourceUrl(l, `${volumeSourceUrl('seg', encodeParams(params), base)}.${stamp}`);
    }
    if (url && /^precomputed:\/\/https?:\/\/.*?\/virtual\/(?:[0-9a-f]{32}\/)?slab\//.test(url))
      return withSourceUrl(l, url.replace(/^(precomputed:\/\/)https?:\/\/.*?\/virtual\/(?:[0-9a-f]{32}\/)?/, `$1${site}`));
    return l;
  });
  return { ng, pythonLayers };
}

/**
 * Text from a file, made safe to show in a prompt: line breaks and other control characters, bidirectional overrides and
 * other invisible format characters become "?", and long text is cut at `max` characters. A name in a file must not be able
 * to add lines to a confirmation prompt or reorder its text.
 */
export function shownText(s: string, max = 80): string {
  const cps = [...s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?')];
  return cps.length > max ? cps.slice(0, max).join('') + '...' : cps.join('');
}

/** A short description of a project for the person loading it ("who" and "when" are what the file says, not verified). */
/** the Python code of a project file that drafted its shapes: named by a shape, and with the SHA-256 that the run says (that of the text was checked on
 *  reading). others: runs that say so of code which no shape names, or of other code than the one they hold. Those are not used */
export function shapeCodes(p: Project): { codes: [sha256: string, code: string][]; others: number } {
  const named = new Set(p.labels.flatMap((l) => codesOf(l.doc)));
  const runs = p.manifest.model_runs.filter(isShapeCode);
  const codes = new Map<string, string>();
  let others = 0;
  for (const r of runs) {
    const sha = r.code!.sha256;
    const text = p.code.get(r.code!.entry);
    if (text !== undefined && r.params.code_sha256 === sha && named.has(sha)) codes.set(sha, text);
    else others++;
  }
  return { codes: [...codes], others };
}

export function describeProject(p: Project): string[] {
  const m = p.manifest;
  const py = m.model_runs.filter((r) => r.code && r.layer).map((r) => shownText(r.layer!));
  const mine = m.sources.filter((s) => s.computer === true).length;
  const lines = [
    `saved ${m.created}${m.created_by ? ` by ${shownText(m.created_by)}` : ''} (as stated in the file, not verified)`,
    `view: ${(m.view.neuroglancer.layers ?? []).length} layers, ${m.sources.length - mine} DANDI source${m.sources.length - mine === 1 ? '' : 's'}`,
    ...(mine ? [`${mine} image file${mine === 1 ? '' : 's'} on a computer: the page asks for the folder`] : []),
  ];
  const { codes, others } = shapeCodes(p);
  const drafted = codes.length;
  const computed = m.model_runs.filter((r) => !isShapeCode(r)).length;
  if (drafted) lines.push(`Python code that drafted shapes (${drafted}): never run on load`);
  if (others) lines.push(`other Python code that no shape of the file names (${others}): not used`);
  if (computed) lines.push(`${computed} model run${computed > 1 ? 's' : ''} (segmentations are recomputed from their parameters)`);
  for (const { name, doc } of p.labels) {
    const s = summarizeLabels(name, doc);
    const sets = Object.entries(s.sets).map(([k, v]) => `${k} (${v.chunks} chunk${v.chunks === 1 ? '' : 's'})`);
    const other = s.annotations - s.shapes;
    const more = other ? ` and ${other} other annotation${other === 1 ? '' : 's'}` : '';
    const talk = s.talk.comments ? `, ${commentsText(s.talk)}` : '';
    lines.push(`labels "${name}": ${sets.join(', ') || 'no label sets'}, ${shapesText(s.shapes)}${more}${talk}, level ${s.level}`);
  }
  if (py.length)
    lines.push(`Python code for ${py.length} layer${py.length > 1 ? 's' : ''} (${py.join(', ')}): not run until you approve it`);
  if (m.editor_code) lines.push(`Python editor code (${m.editor_code.bytes} bytes): never run on load`);
  const an = readAnnotateSettings(m.view.ui.annotate).settings;
  const hid = an.hidden?.length ?? 0;
  if (ONLY_FILES.some((k) => an[k] !== undefined) || hid)
    lines.push(
      `Annotate settings${an.label ? ` (label "${shownText(an.label.text)}")` : ''}` +
        (hid ? `, ${hid} shape${hid > 1 ? 's' : ''} hidden in the list of annotations` : ''),
    );
  const rv = m.review;
  if (rv) {
    const n = `${count((rv.items as unknown[]).length, 'item')}, ${count((rv.records as unknown[]).length, 'decision')}`;
    lines.push(`the review queue of ${reviewSlabText(rv.slab as Record<string, unknown>)}: ${n} (shown only on that slab)`);
  }
  const strip = m.model_runs.filter((r) => r.code_stripped).length;
  if (strip) lines.push(`${strip} Python run${strip > 1 ? 's' : ''} saved without code (not shown)`);
  return [...lines, ...p.warnings];
}
