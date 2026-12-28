import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkRegistry,
  loadRegistry,
  menuEntries,
  RUN_LIMITS,
  runProblems,
  runSettings,
  validate,
  type JsonSchema,
  type ModelEntry,
  type Registry,
  type RunInput,
  type RunSetting,
  type RunSpec,
} from '../src/index.js';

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

describe('what a model needs and gives (run block, issue #450)', () => {
  const tissue = reg.models.find((m) => m.id === 'unet3d_tissue')!;
  /** a model that is no exported network, so that its run block may say anything */
  const plain = (run: unknown): ModelEntry => {
    const m = {
      ...structuredClone(tissue),
      backend: 'webgpu-program',
      input: { ...tissue.input, stains: ['YO', 'NN'] },
      run: run as RunSpec,
    };
    delete (m as ModelEntry).onnx;
    return m;
  };
  const input = (o: Partial<RunInput> = {}): RunInput => ({ name: 'image', label: 'Image', forms: ['shown'], ...o });
  const setting = (o: Partial<RunSetting> = {}): RunSetting => ({
    name: 'size',
    label: 'Size',
    type: 'number',
    default: 1,
    range: [0, 5],
    ...o,
  });
  const pair: RunSpec = {
    inputs: [
      input({ name: 'stays', label: 'Stays', forms: ['planes', 'mip'], planes: [8, 16] }),
      input({ name: 'moves', label: 'Moves', stains: ['NN'] }),
    ],
    settings: [
      setting(),
      setting({ name: 'allow', label: 'Allow', type: 'choice', default: 'turn', range: undefined, choices: ['turn', 'scale'] }),
    ],
    result: { kind: 'transform' },
  };
  const drop = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const errors = (run: unknown) =>
    checkRegistry({ ...reg, models: [plain(drop(run))] }, schema).map((e) => e.replace('unet3d_tissue: ', ''));

  it('is there for every model that the menu can offer', () => {
    for (const e of menuEntries(reg, { experimental: true }))
      expect([e.key, !!reg.models.find((m) => m.id === e.key)!.run]).toEqual([e.key, true]);
    expect(mutated((r) => void delete r.models.find((m) => m.id === 'unet3d_tissue')!.run)).toEqual([
      'unet3d_tissue: listed models need a run block',
    ]);
  });
  it('takes several inputs, forms and settings', () => expect(errors(pair)).toEqual([]));
  it.each<[string, unknown, string]>([
    ['no input', { ...pair, inputs: [] }, '$.models[0].run.inputs: fewer than 1 items'],
    [
      'an unknown form',
      { ...pair, inputs: [{ ...input(), forms: ['3d'] }] },
      '$.models[0].run.inputs[0].forms[0]: "3d" not in ["shown","mip","planes"]',
    ],
    [
      'an unknown result',
      { ...pair, result: { kind: 'html' } },
      '$.models[0].run.result.kind: "html" not in ["annotation","segmentation","image","transform"]',
    ],
    ['an input twice', { ...pair, inputs: [input(), input()] }, 'run input image twice'],
    [
      'planes without a form for them',
      { ...pair, inputs: [input({ views: [2, 2], planes: [1, 3] })] },
      'run input image: planes go with the forms mip and planes, and only with them',
    ],
    [
      'a MIP without planes',
      { ...pair, inputs: [input({ views: [2, 2], forms: ['mip'] })] },
      'run input image: planes go with the forms mip and planes, and only with them',
    ],
    [
      'planes reversed',
      { ...pair, inputs: [input({ views: [2, 2], forms: ['mip'], planes: [9, 3] })] },
      'run input image: planes reversed',
    ],
    ['views reversed', { ...pair, inputs: [input({ views: [3, 2] })] }, 'run input image: views reversed'],
    ['a form twice', { ...pair, inputs: [input({ views: [2, 2], forms: ['shown', 'shown'] })] }, 'run input image: a form twice'],
    [
      'a stain the model does not have',
      { ...pair, inputs: [input({ views: [2, 2], stains: ['LEC'] })] },
      'run input image: stain LEC is not one of the model',
    ],
    ['a transform of one view', { ...pair, inputs: [input()] }, 'run result transform needs two views'],
    ['a setting twice', { ...pair, settings: [setting(), setting()] }, 'run setting size twice'],
    [
      'a number without a range',
      { ...pair, settings: [setting({ range: undefined })] },
      'run setting size: a range goes with numbers, and only with them',
    ],
    [
      'a choice without choices',
      { ...pair, settings: [setting({ type: 'choice', default: 'a', range: undefined })] },
      'run setting size: choices go with type choice, and only with it',
    ],
    ['a default out of range', { ...pair, settings: [setting({ default: 6 })] }, 'run setting size: the default does not fit'],
    [
      'a default that is no whole number',
      { ...pair, settings: [setting({ type: 'integer', default: 1.5 })] },
      'run setting size: the default does not fit',
    ],
    [
      'a default that is no choice',
      { ...pair, settings: [setting({ type: 'choice', default: 'c', range: undefined, choices: ['a'] })] },
      'run setting size: the default does not fit',
    ],
  ])('refuses %s', (_name, run, message) => expect(errors(run)).toContain(message));
  it('agrees with the onnx block, which is what runs', () => {
    const change = (f: (r: RunSpec) => void) => mutated((r) => f(r.models.find((m) => m.id === 'unet3d_tissue')!.run!));
    expect(change((r) => void (r.settings![0]!.default = 0.7))).toEqual([
      'unet3d_tissue: run setting threshold: not the value of onnx.decode',
    ]);
    expect(change((r) => void (r.settings![0]!.name = 'other'))).toEqual([
      'unet3d_tissue: run setting other: not the value of onnx.decode',
    ]);
    expect(change((r) => void (r.inputs[0]!.planes = [1, 9]))).toEqual([
      'unet3d_tissue: run input image: the network reads planes, 9 or more',
    ]);
    expect(change((r) => void (r.inputs[0]!.forms = ['mip']))).toEqual([
      'unet3d_tissue: run input image: the network reads planes, 9 or more',
    ]);
  });

  const m = plain(pair);
  const stays = { name: 'stays', layer: 'YO slab', stain: 'YO', form: 'planes' as const, planes: 8 };
  const moves = { name: 'moves', layer: 'NN slab', position: [10, 20, 3], stain: 'NN', form: 'shown' as const };
  const view = { layers: ['YO slab', 'NN slab'], dims: 3 };
  const problems = (e: ModelEntry, c: unknown) => runProblems(e, c, view);
  it('says nothing about a choice that fits', () => {
    expect(problems(m, { inputs: [stays, moves] })).toEqual([]);
    expect(problems(m, { inputs: [{ ...stays, form: 'mip', planes: 16 }, moves], settings: { size: 5, allow: 'scale' } })).toEqual([]);
    expect(problems(tissue, { inputs: [{ name: 'image', layer: 'YO slab', stain: 'YO', form: 'planes', planes: 9 }] })).toEqual([]);
  });
  it('says in words what does not fit', () => {
    expect(problems(m, { inputs: [stays] })).toEqual(['Moves: choose 1 view.']);
    expect(problems(m, { inputs: [stays, stays, moves] })).toEqual(['Stays: choose 1 view.']);
    expect(problems(m, { inputs: [{ ...stays, form: 'shown' }, moves] })).toEqual(['Stays: this model takes planes or a MIP.']);
    for (const planes of [7, 17, 8.5, undefined])
      expect(problems(m, { inputs: [{ ...stays, planes }, moves] })).toEqual(['Stays: choose 8 to 16 planes.']);
    expect(problems(m, { inputs: [stays, { ...moves, stain: 'YO' }] })).toEqual(['Moves: this model reads NN.']);
    expect(problems(m, { inputs: [stays, moves], settings: { size: 9, allow: 'bend' } })).toEqual([
      'Size: a number from 0 to 5.',
      'Allow: one of turn, scale.',
    ]);
    expect(problems(m, { inputs: [{ ...stays, position: [1, Number.NaN, 2] }, moves] })).toEqual([
      'Stays: the position is not a list of numbers.',
    ]);
    expect(problems({ ...m, run: undefined }, { inputs: [] })).toEqual(['This model does not say what it needs.']);
  });
  it('refuses names from a link or a file that the model does not declare, and does not repeat them', () => {
    expect(problems(m, { inputs: [stays, moves, { ...moves, name: '<b>x' }], settings: { __proto__x: 1, constructor: 2 } })).toEqual([
      'An input that this model does not have.',
      'A setting that this model does not have.',
    ]);
    expect(problems(m, { inputs: [stays, moves], settings: { size: Number.NaN } })).toEqual(['Size: a number from 0 to 5.']);
    expect(problems(m, { inputs: [stays, moves], settings: { size: '1' } })).toEqual(['Size: a number from 0 to 5.']);
  });
  it('reads any value without an error, and refuses what has not the form of a choice', () => {
    const no = ['What was chosen for this run cannot be read.'];
    const odd = [
      undefined,
      null,
      'x',
      7,
      [],
      {},
      { inputs: null },
      { inputs: 'stays' },
      { inputs: [null, moves] },
      { inputs: [[], moves] },
    ];
    for (const c of [
      ...odd,
      { inputs: new Array(2) },
      { inputs: [stays, moves], settings: null },
      { inputs: [stays, moves], settings: [1] },
    ])
      expect(problems(m, c)).toEqual(no);
    const parts = [
      { name: 1 },
      { layer: 3 },
      { layer: undefined },
      { form: null },
      { stain: null },
      { planes: '8' },
      { position: '1,2,3' },
      { position: { length: 3 } },
    ];
    for (const part of parts) expect(problems(m, { inputs: [{ ...stays, ...part }, moves] })).toEqual(no);
  });
  it('refuses what is larger than a choice can be', () => {
    const no = ['What was chosen for this run cannot be read.'];
    const long = 'x'.repeat(RUN_LIMITS.text + 1);
    for (const part of [{ name: long }, { layer: long }, { form: long }, { stain: long }, { position: new Array(1e6).fill(0) }])
      expect(problems(m, { inputs: [{ ...stays, ...part }, moves] })).toEqual(no);
    expect(problems(m, { inputs: new Array(RUN_LIMITS.inputs + 1).fill(stays) })).toEqual(no);
    const many = Object.fromEntries(Array.from({ length: RUN_LIMITS.settings + 1 }, (_, i) => [`s${i}`, 1]));
    for (const settings of [many, { [long]: 1 }]) expect(problems(m, { inputs: [stays, moves], settings })).toEqual(no);
  });
  it('takes only an image layer of the view, and a position in its dimensions', () => {
    for (const layer of ['', 'yo slab', 'other', '__proto__'])
      expect(problems(m, { inputs: [{ ...stays, layer }, moves] })).toEqual(['Stays: this image is not in the view.']);
    for (const position of [[], [1, 2], [1, 2, 3, 4]])
      expect(problems(m, { inputs: [stays, { ...moves, position }] })).toEqual(['Moves: the position does not fit the view.']);
    expect(problems(m, { inputs: [stays, { ...moves, position: new Array(3) }] })).toEqual([
      'Moves: the position is not a list of numbers.',
    ]);
  });
  it('limits the texts and lists of a declaration', () => {
    const change = (f: (r: RunSpec) => void) => mutated((r) => f(r.models.find((x) => x.id === 'unet3d_tissue')!.run!));
    expect(change((r) => void (r.inputs[0]!.label = 'x'.repeat(61))).join()).toMatch(/label: longer than 60$/);
    expect(change((r) => void (r.settings = new Array(33).fill(r.settings![0]))).join()).toMatch(/settings: more than 32 items$/);
  });
  it('fills in the defaults, and takes only settings that are declared', () => {
    expect(runSettings(m)).toEqual({ size: 1, allow: 'turn' });
    expect(runSettings(m, { size: 2, other: 3 })).toEqual({ size: 2, allow: 'turn' });
    expect(runSettings({ ...m, run: undefined })).toEqual({});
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
