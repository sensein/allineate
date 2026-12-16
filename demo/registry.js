// Model registry (demo/models/registry.json): loader, validator and menu generation. Pure module: no DOM, works in node and the browser.
// The validator implements the subset of JSON Schema that registry.schema.json uses; src/hwseg/registry.py implements the same subset.
// Menu rule (issue #6): `stable` models are listed; `experimental` ones only when the person opts in (with a warning); `retired` never.

export const STATUSES = ['stable', 'experimental', 'retired'];
const typeOk = (t, v) => (t === 'integer' ? Number.isInteger(v) : t === 'number' ? typeof v === 'number' && Number.isFinite(v) : t === 'array' ? Array.isArray(v)
  : t === 'object' ? v !== null && typeof v === 'object' && !Array.isArray(v) : t === 'null' ? v === null : typeof v === t);

// JSON Schema subset: type, enum, required, properties, additionalProperties (false), items, minItems, maxItems, minLength, pattern, minimum, maximum, $ref (#/...)
export function validate(schema, value, root = schema, path = '$') {
  const errs = [];
  if (schema.$ref) { const s = schema.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], root); return validate(s, value, root, path); }
  if (schema.type && !typeOk(schema.type, value)) return [`${path}: expected ${schema.type}`];
  if (schema.enum && !schema.enum.some((e) => e === value)) errs.push(`${path}: ${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`);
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
    if (schema.items) value.forEach((v, i) => errs.push(...validate(schema.items, v, root, `${path}[${i}]`)));
  }
  if (typeOk('object', value)) {
    for (const k of schema.required || []) if (!(k in value)) errs.push(`${path}: missing ${k}`);
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties && schema.properties[k]) errs.push(...validate(schema.properties[k], v, root, `${path}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${path}: unexpected property ${k}`);
    }
  }
  return errs;
}

// Rules the schema cannot express. Returns a list of error strings (empty = valid).
export function checkRegistry(reg, schema = null) {
  const errs = schema ? validate(schema, reg) : [];
  if (errs.length) return errs;
  const ids = new Set();
  for (const m of reg.models) {
    if (ids.has(m.id)) errs.push(`${m.id}: duplicate id`); ids.add(m.id);
  }
  for (const m of reg.models) {
    for (const c of m.components || []) if (!ids.has(c)) errs.push(`${m.id}: unknown component ${c}`);
    if (m.backend === 'composite' && !(m.components || []).length) errs.push(`${m.id}: composite without components`);
    if (['webgpu-program', 'webgpu-hier', 'onnxruntime-web'].includes(m.backend) && !m.files.length) errs.push(`${m.id}: ${m.backend} needs files`);
    for (const f of m.files) if (!f.path === !f.url) errs.push(`${m.id}: each file needs exactly one of path / url`);
    if (m.role === 'menu' && m.status !== 'retired' && !m.menu) errs.push(`${m.id}: listed models need a menu block`);
    if (m.status === 'stable' && !(m.gate_report && m.card)) errs.push(`${m.id}: stable models need a card and a gate report`);
    if (m.zoom_um_per_px && m.zoom_um_per_px[0] > m.zoom_um_per_px[1]) errs.push(`${m.id}: zoom range reversed`);
    if (m.input.spacing_um[0] > m.input.spacing_um[1]) errs.push(`${m.id}: spacing range reversed`);
  }
  return errs;
}

// Menu entries, in registry order. opts.experimental: include experimental models (flagged so the UI can warn).
export function menuEntries(reg, opts = {}) {
  return reg.models.filter((m) => m.role === 'menu' && (m.status === 'stable' || (opts.experimental && m.status === 'experimental')))
    .map((m) => ({ key: m.id, label: m.label + (m.status === 'experimental' ? ' [experimental]' : ''), hookLabel: (m.menu && m.menu.hook_label) || m.label, stains: m.input.stains,
      note: (m.menu && m.menu.note) || '', ref: !!(m.menu && m.menu.ref), diam: !!(m.menu && m.menu.diam), status: m.status, task: m.task }));
}

export async function loadRegistry(base = new URL('./models/', import.meta.url).href, fetchFn = globalThis.fetch) {
  const [reg, schema] = await Promise.all(['registry.json', 'registry.schema.json'].map(async (f) => (await fetchFn(new URL(f, base).href)).json()));
  const errs = checkRegistry(reg, schema);
  if (errs.length) throw new Error('model registry is invalid: ' + errs.slice(0, 5).join('; '));
  return reg;
}
