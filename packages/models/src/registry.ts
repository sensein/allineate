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
