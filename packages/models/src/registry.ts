// Model registry (demo/models/registry.json): loader, validator and menu generation.
// Pure module: no DOM, works in node and the browser. Built into demo/registry.js by scripts/build.mjs.
// The validator implements the subset of JSON Schema that registry.schema.json uses; src/hwseg/registry.py implements
// the same subset. Menu rule (issue #6): `stable` models are listed; `experimental` ones only when the person opts in
// (with a warning); `retired` never.

export const STATUSES = ['stable', 'experimental', 'retired'] as const;
export type Status = (typeof STATUSES)[number];

/** The JSON Schema keywords registry.schema.json uses. */
export interface JsonSchema {
  $ref?: string;
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object' | 'null';
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  [keyword: string]: unknown;
}

export interface ModelFile {
  path?: string;
  url?: string;
  /** fetched at run time from the configurable weights location (not committed, not at a fixed URL) */
  name?: string;
  precision?: string;
  bytes?: number;
  sha256?: string;
}

/** How a view goes into a model: the picture as on the screen, the brightest value through some planes, or the planes themselves. */
export type InputForm = 'shown' | 'mip' | 'planes';

/** One input of a model: which views a person can choose for it. */
export interface RunInput {
  name: string;
  label: string;
  /** how many views it takes, least and most (default: one) */
  views?: [number, number];
  /** the first one is the default */
  forms: InputForm[];
  /** planes read around the one on the screen, itself included, least and most: with the forms `mip` and `planes` */
  planes?: [number, number];
  /** stains it was made for (default: those of the entry's `input`) */
  stains?: string[];
}

/** One setting of a model that a person can change. */
export interface RunSetting {
  name: string;
  label: string;
  type: 'number' | 'integer' | 'boolean' | 'choice';
  default: number | boolean | string;
  /** least and most, for a number */
  range?: [number, number];
  choices?: string[];
  unit?: string;
}

/**
 * What comes out, in a form that Neuroglancer reads already; what the page does with it is the page's decision.
 * annotation: lines and points of an annotation layer, as in a scene. A closed outline is a polyline there, because a scene has no
 *   polygon. As for shapes drawn by hand, its label is in the description, and its history is in the label file only
 *   (docs/labels/SCHEMA.md): a scene has no field for it.
 * segmentation: an OME-Zarr label image, for a segmentation layer. image: an OME-Zarr image, for an image layer.
 * transform: the `transform` of a layer source (outputDimensions, matrix). It holds turns, moves and scales, but no bending.
 */
export type ResultKind = 'annotation' | 'segmentation' | 'image' | 'transform';

/** What a model needs and gives (issue #450): the Run panel is drawn from this, not written for each model. */
export interface RunSpec {
  inputs: RunInput[];
  settings?: RunSetting[];
  result: { kind: ResultKind };
}

export interface ModelEntry {
  id: string;
  label: string;
  task: string;
  backend: string;
  role: string;
  status: Status;
  files: ModelFile[];
  input: { stains: string[]; spacing_um: [number, number]; [k: string]: unknown };
  components?: string[];
  menu?: { note?: string; hook_label?: string; ref?: boolean; diam?: boolean };
  zoom_um_per_px?: [number, number];
  run?: RunSpec;
  card?: string;
  gate_report?: string;
  [k: string]: unknown;
}

export interface Registry {
  models: ModelEntry[];
  [k: string]: unknown;
}

export interface MenuEntry {
  key: string;
  label: string;
  hookLabel: string;
  stains: string[];
  note: string;
  ref: boolean;
  diam: boolean;
  status: Status;
  task: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function typeOk(t: string, v: unknown): boolean {
  switch (t) {
    case 'integer':
      return Number.isInteger(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'array':
      return Array.isArray(v);
    case 'object':
      return isObject(v);
    case 'null':
      return v === null;
    default:
      return typeof v === t;
  }
}

function resolveRef(root: JsonSchema, ref: string): JsonSchema {
  const keys = ref.replace(/^#\//, '').split('/');
  return keys.reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], root) as JsonSchema;
}

/** Validate `value` against the JSON Schema subset; returns error strings (empty = valid). */
export function validate(schema: JsonSchema, value: unknown, root: JsonSchema = schema, path = '$'): string[] {
  const errs: string[] = [];
  if (schema.$ref) return validate(resolveRef(root, schema.$ref), value, root, path);
  if (schema.type && !typeOk(schema.type, value)) return [`${path}: expected ${schema.type}`];
  if (schema.enum && !schema.enum.some((e) => e === value)) {
    errs.push(`${path}: ${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return [...errs, `${path}: longer than ${schema.maxLength}`];
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errs.push(`${path}: does not match ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${path}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${path}: more than ${schema.maxItems} items`);
    const items = schema.items;
    if (items) value.forEach((v, i) => errs.push(...validate(items, v, root, `${path}[${i}]`)));
  }
  if (isObject(value)) {
    for (const k of schema.required ?? []) if (!(k in value)) errs.push(`${path}: missing ${k}`);
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties?.[k];
      if (sub) errs.push(...validate(sub, v, root, `${path}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${path}: unexpected property ${k}`);
    }
  }
  return errs;
}

const NEEDS_FILES = ['webgpu-program', 'webgpu-hier', 'onnx', 'onnxruntime-web'];

/** Whether a value fits a setting: its type, its range, its choices. */
export function settingFits(s: RunSetting, v: unknown): boolean {
  if (s.type === 'boolean') return typeof v === 'boolean';
  if (s.type === 'choice') return typeof v === 'string' && !!s.choices?.includes(v);
  return typeOk(s.type, v) && !!s.range && (v as number) >= s.range[0] && (v as number) <= s.range[1];
}

/** The rules of a `run` block that the schema cannot express. */
function checkRun(m: ModelEntry): string[] {
  const errs: string[] = [];
  const { inputs, settings = [], result } = m.run!;
  const twice = (names: string[]) => names.filter((n, i) => names.indexOf(n) !== i);
  for (const n of twice(inputs.map((i) => i.name))) errs.push(`run input ${n} twice`);
  for (const n of twice(settings.map((s) => s.name))) errs.push(`run setting ${n} twice`);
  for (const i of inputs) {
    const deep = i.forms.some((f) => f !== 'shown');
    if (twice(i.forms).length) errs.push(`run input ${i.name}: a form twice`);
    if (deep !== !!i.planes) errs.push(`run input ${i.name}: planes go with the forms mip and planes, and only with them`);
    if (i.planes && i.planes[0] > i.planes[1]) errs.push(`run input ${i.name}: planes reversed`);
    if (i.views && i.views[0] > i.views[1]) errs.push(`run input ${i.name}: views reversed`);
    for (const s of i.stains ?? []) if (!m.input.stains.includes(s)) errs.push(`run input ${i.name}: stain ${s} is not one of the model`);
  }
  for (const s of settings) {
    const number = s.type === 'number' || s.type === 'integer';
    if (number !== !!s.range) errs.push(`run setting ${s.name}: a range goes with numbers, and only with them`);
    if ((s.type === 'choice') !== !!s.choices) errs.push(`run setting ${s.name}: choices go with type choice, and only with it`);
    if (!settingFits(s, s.default)) errs.push(`run setting ${s.name}: the default does not fit`);
  }
  if (result.kind === 'transform' && inputs.reduce((n, i) => n + (i.views?.[0] ?? 1), 0) < 2)
    errs.push('run result transform needs two views');
  // an exported network says the same twice: its onnx block is what runs, so the two must agree
  const onnx = m.onnx as { decode: Record<string, unknown>; z_context?: number } | undefined;
  if (onnx) {
    const least = 1 + 2 * (onnx.z_context ?? 4);
    for (const i of inputs)
      if (i.forms.join() !== 'planes' || i.planes?.[0] !== least)
        errs.push(`run input ${i.name}: the network reads planes, ${least} or more`);
    for (const s of settings) if (onnx.decode[s.name] !== s.default) errs.push(`run setting ${s.name}: not the value of onnx.decode`);
  }
  return errs.map((e) => `${m.id}: ${e}`);
}

/**
 * What a person chose for one input. `layer` and `position` are those of the Neuroglancer scene: the name of an image layer, and a
 * coordinate in the scene's `dimensions`. `form` and `planes` are ours: a scene does not say how many planes a model reads.
 */
export interface InputChoice {
  name: string;
  layer: string;
  /** default: the position of the scene */
  position?: number[];
  stain?: string;
  form: InputForm;
  planes?: number;
}
export interface RunChoice {
  inputs: InputChoice[];
  /** only what differs from the defaults */
  settings?: Record<string, unknown>;
}

const FORM: Record<InputForm, string> = { shown: 'the view as shown', mip: 'a MIP', planes: 'planes' };
const between = ([a, b]: [number, number]) => (a === b ? `${a}` : `${a} to ${b}`);

const wanted = (s: RunSetting): string => {
  if (s.range) return `a ${s.type === 'integer' ? 'whole ' : ''}number from ${s.range[0]} to ${s.range[1]}`;
  return s.choices ? `one of ${s.choices.join(', ')}` : 'on or off';
};

/** What the view has, to check a choice against: the names of its image layers, and how many dimensions a position has. */
export interface RunScene {
  layers: readonly string[];
  dims: number;
}
/** The most that a choice may hold. More than any model takes, and little enough to check at once. */
export const RUN_LIMITS = { inputs: 16, settings: 64, text: 1000, dims: 16 };

/** Whether a value has the form of a choice, whatever a link or a file holds, and is not larger than one can be. */
export function isRunChoice(c: unknown): c is RunChoice {
  const text = (v: unknown) => typeof v === 'string' && v.length <= RUN_LIMITS.text;
  const input = (q: unknown) =>
    isObject(q) &&
    text(q.name) &&
    text(q.layer) &&
    text(q.form) &&
    (q.stain === undefined || text(q.stain)) &&
    (q.planes === undefined || typeof q.planes === 'number') &&
    (q.position === undefined || (Array.isArray(q.position) && q.position.length <= RUN_LIMITS.dims));
  if (!isObject(c) || !Array.isArray(c.inputs) || c.inputs.length > RUN_LIMITS.inputs || !Array.from(c.inputs).every(input)) return false;
  if (c.settings === undefined) return true;
  if (!isObject(c.settings)) return false;
  let n = 0;
  for (const k in c.settings) if (++n > RUN_LIMITS.settings || k.length > RUN_LIMITS.text) return false;
  return true;
}

/**
 * Why a model cannot run on what was chosen, in words for the person; empty: it can. The names of a link or a file may be anything, so
 * what the model does not declare is refused, never passed on.
 */
export function runProblems(m: ModelEntry, c: unknown, scene: RunScene): string[] {
  if (!m.run) return ['This model does not say what it needs.'];
  if (!isRunChoice(c)) return ['What was chosen for this run cannot be read.'];
  const { inputs, settings = [] } = m.run;
  const out: string[] = [];
  for (const i of inputs) {
    const mine = c.inputs.filter((q) => q.name === i.name);
    const views = i.views ?? [1, 1];
    if (mine.length < views[0] || mine.length > views[1])
      out.push(`${i.label}: choose ${between(views)} ${views[1] === 1 ? 'view' : 'views'}.`);
    const stains = i.stains ?? m.input.stains;
    for (const q of mine) {
      if (!i.forms.includes(q.form)) out.push(`${i.label}: this model takes ${i.forms.map((f) => FORM[f]).join(' or ')}.`);
      else if (q.form !== 'shown' && i.planes && !(Number.isInteger(q.planes) && q.planes! >= i.planes[0] && q.planes! <= i.planes[1]))
        out.push(`${i.label}: choose ${between(i.planes)} planes.`);
      if (!scene.layers.includes(q.layer)) out.push(`${i.label}: this image is not in the view.`);
      if (q.position && !Array.from(q.position).every(Number.isFinite)) out.push(`${i.label}: the position is not a list of numbers.`);
      else if (q.position && q.position.length !== scene.dims) out.push(`${i.label}: the position does not fit the view.`);
      if (q.stain !== undefined && !stains.includes(q.stain)) out.push(`${i.label}: this model reads ${stains.join(', ')}.`);
    }
  }
  if (c.inputs.some((q) => !inputs.some((i) => i.name === q.name))) out.push('An input that this model does not have.');
  for (const [name, v] of Object.entries(c.settings ?? {})) {
    const s = settings.find((q) => q.name === name);
    if (!s) out.push('A setting that this model does not have.');
    else if (!settingFits(s, v)) out.push(`${s.label}: ${wanted(s)}.`);
  }
  return [...new Set(out)];
}

/** All settings of a run: what the person chose, and the defaults for the rest. Check the choice first (runProblems). */
export const runSettings = (m: ModelEntry, chosen: Record<string, unknown> = {}): Record<string, unknown> =>
  Object.fromEntries((m.run?.settings ?? []).map((s) => [s.name, Object.hasOwn(chosen, s.name) ? chosen[s.name] : s.default]));

/** Schema validation (if a schema is given) plus the rules the schema cannot express. Empty list = valid. */
export function checkRegistry(reg: Registry, schema: JsonSchema | null = null): string[] {
  const errs = schema ? validate(schema, reg) : [];
  if (errs.length) return errs;
  const ids = new Set<string>();
  for (const m of reg.models) {
    if (ids.has(m.id)) errs.push(`${m.id}: duplicate id`);
    ids.add(m.id);
  }
  for (const m of reg.models) {
    const components = m.components ?? [];
    for (const c of components) if (!ids.has(c)) errs.push(`${m.id}: unknown component ${c}`);
    if (m.backend === 'composite' && !components.length) errs.push(`${m.id}: composite without components`);
    if (NEEDS_FILES.includes(m.backend) && !m.files.length) errs.push(`${m.id}: ${m.backend} needs files`);
    for (const f of m.files)
      if ([f.path, f.url, f.name].filter((x) => !!x).length !== 1) errs.push(`${m.id}: each file needs exactly one of path / url / name`);
    if ((m.backend === 'onnx') !== !!m.onnx) errs.push(`${m.id}: an onnx block goes with backend onnx, and only with it`);
    if (m.role === 'menu' && m.status !== 'retired' && !m.menu) errs.push(`${m.id}: listed models need a menu block`);
    if (m.role === 'menu' && m.status !== 'retired' && !m.run) errs.push(`${m.id}: listed models need a run block`);
    if (m.run) errs.push(...checkRun(m));
    if (m.status === 'stable' && !(m.gate_report && m.card)) errs.push(`${m.id}: stable models need a card and a gate report`);
    if (m.zoom_um_per_px && m.zoom_um_per_px[0] > m.zoom_um_per_px[1]) errs.push(`${m.id}: zoom range reversed`);
    if (m.input.spacing_um[0] > m.input.spacing_um[1]) errs.push(`${m.id}: spacing range reversed`);
  }
  return errs;
}

/** Menu entries, in registry order. opts.experimental: include experimental models (flagged so the UI can warn). */
export function menuEntries(reg: Registry, opts: { experimental?: boolean } = {}): MenuEntry[] {
  const listed = (m: ModelEntry) => m.status === 'stable' || (!!opts.experimental && m.status === 'experimental');
  return reg.models
    .filter((m) => m.role === 'menu' && listed(m))
    .map((m) => ({
      key: m.id,
      label: m.label + (m.status === 'experimental' ? ' [experimental]' : ''),
      hookLabel: m.menu?.hook_label || m.label,
      stains: m.input.stains,
      note: m.menu?.note || '',
      ref: !!m.menu?.ref,
      diam: !!m.menu?.diam,
      status: m.status,
      task: m.task,
    }));
}

type FetchLike = (url: string) => Promise<{ json(): Promise<unknown> }>;

/** Fetch registry.json and registry.schema.json from `base` and validate; throws if the registry is invalid. */
export async function loadRegistry(
  base: string = new URL('./models/', import.meta.url).href,
  fetchFn: FetchLike = globalThis.fetch,
): Promise<Registry> {
  const files = ['registry.json', 'registry.schema.json'];
  const [reg, schema] = await Promise.all(files.map(async (f) => (await fetchFn(new URL(f, base).href)).json()));
  const errs = checkRegistry(reg as Registry, schema as JsonSchema);
  if (errs.length) throw new Error('model registry is invalid: ' + errs.slice(0, 5).join('; '));
  return reg as Registry;
}
