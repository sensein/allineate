import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkRegistry, loadRegistry, menuEntries, validate, type JsonSchema, type ModelEntry, type Registry } from '../src/index.js';

const read = <T>(p: string): T => JSON.parse(fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8')) as T;
const reg = read<Registry>('demo/models/registry.json');
const schema = read<JsonSchema>('demo/models/registry.schema.json');
const mutated = (mut: (r: Registry) => void) => {
  const r = structuredClone(reg);
  mut(r);
  return checkRegistry(r, schema);
};
const first = (r: Registry) => r.models[0]!;

describe('validate (JSON Schema subset)', () => {
  it('checks type, enum, ranges, lengths and patterns', () => {
    expect(validate({ type: 'integer', enum: [1] }, 1.0)).toEqual([]);
    expect(validate({ type: 'integer' }, 1.5)).toEqual(['$: expected integer']);
    expect(validate({ type: 'number' }, Infinity)).toEqual(['$: expected number']);
    expect(validate({ type: 'string', minLength: 3, pattern: '^a' }, 'b')).toEqual(['$: shorter than 3', '$: does not match ^a']);
    expect(validate({ type: 'number', minimum: 0, maximum: 1 }, 2)).toEqual(['$: above 1']);
    expect(validate({ type: 'array', minItems: 2, items: { type: 'string' } }, [1])).toEqual([
      '$: fewer than 2 items',
      '$[0]: expected string',
    ]);
  });
  it('checks objects and follows $ref', () => {
    const s: JsonSchema = {
      $defs: { pos: { type: 'number', minimum: 0 } },
      type: 'object',
      required: ['a'],
      additionalProperties: false,
      properties: { a: { $ref: '#/$defs/pos' } },
    };
    expect(validate(s, { a: 1 })).toEqual([]);
    expect(validate(s, { a: -1, b: 2 })).toEqual(['$.a: below 0', '$: unexpected property b']);
    expect(validate(s, {})).toEqual(['$: missing a']);
    expect(validate(s, [])).toEqual(['$: expected object']);
  });
});

describe('checkRegistry', () => {
  it('accepts the committed registry', () => expect(checkRegistry(reg, schema)).toEqual([]));
  it('rejects bad entries', () => {
    expect(mutated((r) => void ((first(r) as { status: string }).status = 'beta')).some((e) => /not in/.test(e))).toBe(true);
    expect(mutated((r) => void delete first(r).licence).some((e) => /missing licence/.test(e))).toBe(true);
    expect(mutated((r) => void (first(r).extra = 1)).some((e) => /unexpected property extra/.test(e))).toBe(true);
    expect(mutated((r) => void r.models.push(structuredClone(first(r)))).some((e) => /duplicate id/.test(e))).toBe(true);
    const unstable = mutated((r) => {
      const m = r.models.find((x) => x.id === 'hier_regions')!;
      (m as { status: string }).status = 'stable';
      delete m.gate_report;
    });
    expect(unstable.some((e) => /stable models need/.test(e))).toBe(true);
  });
  it('applies the rules the schema cannot express', () => {
    const m = { ...first(reg), components: ['nope'], zoom_um_per_px: [2, 1] as [number, number] };
    const errs = checkRegistry({ models: [m] });
    expect(errs).toContain(`${m.id}: unknown component nope`);
    expect(errs).toContain(`${m.id}: zoom range reversed`);
  });
  it('checks exported networks: files by commit-pinned url, and an onnx block with backend onnx only (issue #15)', () => {
    const onnx = reg.models.find((m) => m.backend === 'onnx')!;
    const pinned = /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//;
    expect(onnx.files.every((f) => f.url && pinned.test(f.url) && !f.path && !f.name && f.precision && f.bytes)).toBe(true);
    expect(onnx.status).not.toBe('stable');
    const both = { ...onnx, files: [{ ...onnx.files[0]!, name: 'm.onnx' }] };
    expect(checkRegistry({ models: [both] })).toContain(`${onnx.id}: each file needs exactly one of path / url / name`);
    const { onnx: block, ...bare } = onnx;
    expect(checkRegistry({ models: [bare] })).toContain(`${onnx.id}: an onnx block goes with backend onnx, and only with it`);
    expect(checkRegistry({ models: [{ ...first(reg), onnx: block }] })).toContain(
      `${first(reg).id}: an onnx block goes with backend onnx, and only with it`,
    );
  });
});

describe('menuEntries', () => {
  const byId = Object.fromEntries(reg.models.map((m) => [m.id, m]));
  const base = menuEntries(reg);
  const withExp = menuEntries(reg, { experimental: true });
  it('lists only stable menu models by default: none yet, so the default menu is empty', () => {
    expect(base).toEqual([]);
    expect(withExp.map((e) => e.key)).toEqual(expect.arrayContaining(['unet3d_tissue', 'unet3d_nuclei', 'synth_det3d', 'synth_det2d']));
    const promoted = structuredClone(reg);
    (promoted.models.find((m) => m.id === 'unet3d_tissue') as { status: string }).status = 'stable';
    expect(menuEntries(promoted).map((e) => e.key)).toEqual(['unet3d_tissue']);
    for (const e of menuEntries(promoted)) expect([byId[e.key]!.role]).toEqual(['menu']);
  });
  it('adds experimental models behind the toggle, flagged, and never retired ones', () => {
    expect(withExp.filter((e) => e.status === 'stable').map((e) => e.key)).toEqual(base.map((e) => e.key));
    for (const e of withExp) expect(byId[e.key]!.status).not.toBe('retired');
    for (const e of withExp.filter((x) => x.status === 'experimental')) expect(e.label).toMatch(/\[experimental\]$/);
  });
  it('offers no model with hand-written weights (issue #177)', () => {
    const says = (m: ModelEntry) =>
      [m.label, m.licence, m.training_data, m.author].some((v) => /hand-(written|programmed)/i.test(String(v ?? '')));
    const offered = (r: Registry) => menuEntries(r, { experimental: true }).filter((e) => says(r.models.find((m) => m.id === e.key)!));
    for (const k of ['fable_blobs_v2', 'fable_vessels_v2', 'hier_cells', 'hier_vessels', 'hier_regions']) {
      expect([k, byId[k]!.status, says(byId[k]!)]).toEqual([k, 'retired', true]);
      const back = structuredClone(reg);
      back.models.find((m) => m.id === k)!.status = 'experimental';
      expect(offered(back).map((e) => e.key)).toEqual([k]); // the check sees an entry that comes back
    }
    expect(offered(reg)).toEqual([]);
  });
});

describe('loadRegistry', () => {
  const files: Record<string, unknown> = { 'registry.json': reg, 'registry.schema.json': schema };
  const fakeFetch = (body: (name: string) => unknown) => async (url: string) => ({ json: async () => body(url.split('/').pop()!) });
  it('loads and validates', async () => {
    await expect(
      loadRegistry(
        'https://example.org/models/',
        fakeFetch((n) => files[n]),
      ),
    ).resolves.toEqual(reg);
  });
  it('throws on an invalid registry', async () => {
    const bad = fakeFetch((n) => (n === 'registry.json' ? { models: 'x' } : files[n]));
    await expect(loadRegistry('https://example.org/models/', bad)).rejects.toThrow(/model registry is invalid/);
  });
});
