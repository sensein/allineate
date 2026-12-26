// A JSON Schema (draft 2020-12) checker for the subset project-1.schema.json and datasets/dataset.schema.json use, so the tests can
// hold a schema and its files or validator together without a validator dependency. Keywords: type, const, enum, required,
// properties, additionalProperties, items, maxItems, minLength, maxLength, pattern, minimum, maximum, anyOf, oneOf, allOf, not,
// if / then, $ref (local #/$defs only). Anything else in the schema makes it throw, so the subset cannot silently grow.
type Schema = Record<string, unknown> | boolean;

const KNOWN = new Set([
  '$schema',
  '$id',
  '$defs',
  'title',
  'description',
  'type',
  'const',
  'enum',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'maxItems',
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'anyOf',
  'oneOf',
  'allOf',
  'not',
  'if',
  'then',
  '$ref',
]);

const typeOf = (x: unknown): string =>
  x === null ? 'null' : Array.isArray(x) ? 'array' : Number.isInteger(x) ? 'integer' : typeof x === 'number' ? 'number' : typeof x;

export function schemaErrors(root: Schema, value: unknown): string[] {
  const run = (s: Schema, v: unknown, at: string): string[] => {
    const out: string[] = [];
    check(s, v, at, out);
    return out;
  };
  const check = (s: Schema, v: unknown, at: string, out: string[]): void => {
    if (s === true) return;
    if (s === false) return void out.push(`${at}: not allowed`);
    for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`jsonschema-lite: unsupported keyword ${k}`);
    if (typeof s.$ref === 'string') {
      const m = s.$ref.match(/^#\/\$defs\/(.+)$/);
      if (!m) throw new Error(`jsonschema-lite: unsupported $ref ${s.$ref}`);
      check(((root as Record<string, unknown>).$defs as Record<string, Schema>)[m[1]!]!, v, at, out);
    }
    if (s.type !== undefined) {
      const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string];
      const t = typeOf(v);
      if (!types.some((x) => x === t || (x === 'number' && t === 'integer')))
        return void out.push(`${at}: type ${t}, expected ${types.join('|')}`);
    }
    if ('const' in s && JSON.stringify(s.const) !== JSON.stringify(v)) out.push(`${at}: must be ${JSON.stringify(s.const)}`);
    if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) out.push(`${at}: not in enum`);
    if (typeof v === 'string') {
      if (typeof s.minLength === 'number' && v.length < s.minLength) out.push(`${at}: shorter than ${s.minLength}`);
      if (typeof s.maxLength === 'number' && v.length > s.maxLength) out.push(`${at}: longer than ${s.maxLength}`);
      if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) out.push(`${at}: does not match ${s.pattern}`);
    }
    if (typeof v === 'number') {
      if (typeof s.minimum === 'number' && v < s.minimum) out.push(`${at}: below ${s.minimum}`);
      if (typeof s.maximum === 'number' && v > s.maximum) out.push(`${at}: above ${s.maximum}`);
    }
    if (Array.isArray(v)) {
      if (typeof s.maxItems === 'number' && v.length > s.maxItems) out.push(`${at}: more than ${s.maxItems} items`);
      if (s.items !== undefined) v.forEach((x, i) => check(s.items as Schema, x, `${at}[${i}]`, out));
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      for (const r of (s.required as string[] | undefined) ?? []) if (!(r in o)) out.push(`${at}.${r}: required`);
      for (const [k, sub] of Object.entries((s.properties as Record<string, Schema> | undefined) ?? {}))
        if (k in o) check(sub, o[k], `${at}.${k}`, out);
      if (s.additionalProperties !== undefined)
        for (const k of Object.keys(o))
          if (!Object.hasOwn((s.properties as object | undefined) ?? {}, k))
            check(s.additionalProperties as Schema, o[k], `${at}.${k}`, out);
    }
    const passes = (sub: Schema): boolean => run(sub, v, at).length === 0;
    if (Array.isArray(s.anyOf) && !(s.anyOf as Schema[]).some(passes)) out.push(`${at}: matches none of anyOf`);
    if (Array.isArray(s.oneOf) && (s.oneOf as Schema[]).filter(passes).length !== 1) out.push(`${at}: does not match exactly one of oneOf`);
    for (const sub of (s.allOf as Schema[] | undefined) ?? []) check(sub, v, at, out);
    if (s.not !== undefined && passes(s.not as Schema)) out.push(`${at}: matches a "not" schema`);
    if (s.if !== undefined && passes(s.if as Schema) && s.then !== undefined) check(s.then as Schema, v, at, out);
  };
  return run(root, value, '$');
}
