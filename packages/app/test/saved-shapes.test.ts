// What is in the saved file after every order of steps (#539). Three rounds of review each found one more order that lost or doubled a shape, so
// this goes through all of them: where the shapes come from, how the image is left and opened again, and what changes. It drives the page's own
// state code (demo/trace-ui.js, demo/project-ui.js, saved-shapes.ts, again.ts, comments.ts). Not real here: Neuroglancer, Python (a label file
// keeps each shape as it is) and demo/shell.js, whose few steps `Page` repeats. The browser tests are same_image_test and drafts_reload_test.
//
// The rule: each shape and comment is in the file once and in its newest state, or Save asks first and names what is missing.
import { resolveObjectURL } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installProject, type ProjectUi } from '@legacy/project-ui.js';
import { installTrace, type TraceApi, type TraceState } from '@legacy/trace-ui.js';
import { readProject, writeProject, type KeptTalk } from '../../annotate/src/index.js';
import { drawnAsSaved } from '../src/again.js';
import { SavedShapes, talkWithSets } from '../src/saved-shapes.js';

type Layer = { type: string; name: string; source?: unknown; annotations?: { id: string }[] };
type Shape = Record<string, unknown> & { id: string; vertices: number[][]; records?: unknown[] };
const g = globalThis as unknown as Record<string, unknown>;
const SIZE = [4, 64, 64];

// ---- Python, as far as these steps need it: a document keeps each shape in the properties of its annotation
const volume = (asset: string) => ({
  shape: SIZE,
  voxel_size_um: [1, 1, 1],
  origin_um: [0.5, 0.5, 0.5],
  level: 0,
  dandiset: '000108',
  asset,
});
const annotation = (s: Shape) => ({
  id: s.id,
  type: 'polygon',
  label_set: 'regions',
  class: 'cortex',
  prov: 1,
  geometry: { plane: { axis: 'z', position_um: 1.5 }, vertices_um: s.vertices },
  properties: { shape: JSON.stringify({ ...s, records: undefined }), ...(s.records?.length ? { records: s.records } : {}) },
});
const document_ = (asset: string, id: string, annotations: unknown[]) =>
  JSON.stringify({
    schema: 'hwseg.labels',
    schema_version: '1.4.0',
    doc_id: id,
    volume: volume(asset),
    label_sets: {},
    provenance: [{ id: 1, source: 'human', date: '2026-12-19T00:00:00Z', annotator: 'a', tool: 'allineate.trace' }],
    annotations,
  });
type Ann = ReturnType<typeof annotation>;
const shapeIn = (a: Ann): Shape => ({ ...(JSON.parse(a.properties.shape) as Shape), records: a.properties.records ?? [] });
const answer = (meta: unknown, data: Uint8Array) => ({
  get: (i: number) => (i ? { getBuffer: () => ({ data, release: () => {} }), destroy: () => {} } : JSON.stringify(meta)),
  destroy: () => {},
});
const js = <F extends (...a: never[]) => unknown>(f: F) => Object.assign(f, { destroy: () => {} });
const PY = {
  FS: { mkdirTree: () => {}, writeFile: () => {} },
  runPython: () => {},
  pyimport: () => ({
    trace: {
      fill_js: js((text: string) => {
        const { vertices } = JSON.parse(text) as { vertices: number[][] };
        const at = (k: number) => vertices.map((v) => v[k]!);
        const [a0, b0] = [Math.floor(Math.min(...at(0))), Math.floor(Math.min(...at(1)))];
        const [h, w] = [Math.ceil(Math.max(...at(0))) - a0, Math.ceil(Math.max(...at(1))) - b0];
        return answer({ a0, b0, h, w, vertices, custom_fill: false }, new Uint8Array(h * w).fill(1));
      }),
      load_js: js((text: string) => {
        const d = JSON.parse(text) as { annotations: Ann[] };
        const outlines = d.annotations.map((a, i) => ({
          ...shapeIn(a),
          task: 'regions',
          mask: { box: [1, 0, 0, 1, 1, 1], offset: i, length: 1 },
        }));
        return answer({ blocks: [], outlines }, new Uint8Array(outlines.length).fill(5));
      }),
      document_js: js((vol: string, edits: string, _data: unknown, _who: string, id: string, base: string | null, records: string) => {
        const was = base ? (JSON.parse(base) as { doc_id: string; annotations: Ann[] }) : { doc_id: id, annotations: [] };
        const talk = JSON.parse(records) as Record<string, unknown[]>;
        const all = new Map(was.annotations.map((a) => [a.id, talk[a.id] ? annotation({ ...shapeIn(a), records: talk[a.id]! }) : a]));
        for (const e of JSON.parse(edits) as { shape?: Shape; base_shape?: string; removed?: boolean }[]) {
          if (e.removed) all.delete(e.base_shape!);
          else if (e.shape) all.set(e.shape.id, annotation(e.shape));
        }
        return document_((JSON.parse(vol) as { asset: string }).asset, was.doc_id, [...all.values()]);
      }),
    },
  }),
};

// ---- the page
interface Hook {
  ready: true;
  viewState: () => { layers: Layer[] };
  trace: TraceApi;
  layers: () => Layer[];
  /** Neuroglancer asks for the label layers, which redraws the shapes of a kept view */
  shown: () => Promise<void>;
}
/** the next viewer (#531). waits: the shapes of its kept view wait for the person's approval, as more than 20 do; late: the page is left
 *  before Neuroglancer asks for them */
const nextView = { waits: false, late: false };
/** the viewer with this image, and the layers of a kept view */
function viewer(asset: string, layers: Layer[] = []): Hook {
  const at = { layers };
  const dims = { x: [1e-6, 'm'], y: [1e-6, 'm'], z: [1e-6, 'm'] };
  const { api, serve } = installTrace({
    core: {
      state: () => ({ dimensions: dims, crossSectionScale: 1, layers: at.layers }),
      setLayers: (f: (l: Layer[]) => Layer[]) => void (at.layers = f(at.layers)),
      dimensionNames: () => ['x', 'y', 'z'],
      position: () => [10, 10, 1],
    },
    say: () => {},
    openSource: async () => ({ z: { levels: [{ sp: [1, 1, 1], shape: SIZE }], top: 0 }, off: [0, 0, 0] }),
    // the first image layer, as the page around Neuroglancer takes it (#521)
    imageSource: (j: { layers: Layer[] }) => ({ ids: [String(j.layers.find((l) => l.type === 'image')?.source ?? asset)] }),
    segUrl: (P: unknown) => JSON.stringify(P),
    segSource: (url: string) => ({ url }),
    segAlpha: () => 0.4,
    imageOnScreen: () => null,
    pyCall: async (f: (py: unknown) => unknown) => f(PY),
    here: 'http://127.0.0.1/',
    linkGate: () => {
      if (nextView.waits) throw new Error('more to compute: waits for approval');
    },
  });
  const shown = async () => {
    if (nextView.late) return;
    for (const l of at.layers.filter((x) => x.name.startsWith('trace: '))) {
      await serve(JSON.parse((l.source as { url: string }).url), 0, 1, 0, 1, 0, 1, [0, 0, 0], 'r').catch((e: unknown) => {
        if (!nextView.waits) throw e;
      });
      await api.settled();
    }
  };
  return { ready: true, viewState: () => ({ layers: [] }), trace: api, layers: () => at.layers, shown };
}

let downloads: Blob[];
let confirms: string[];
let parent: Record<string, unknown>;
beforeEach(() => {
  downloads = [];
  confirms = [];
  parent = {};
  g.location = { href: 'http://127.0.0.1/index.html' };
  g.fetch = async () => ({ text: async () => '' });
  g.window = {
    parent,
    addEventListener: () => {},
    confirm: (m: string) => {
      if (!/^Load the project file/.test(m)) confirms.push(m);
      return true;
    },
  };
  const el = () => ({ style: {}, classList: { toggle: () => {} }, append: () => {}, setAttribute: () => {} });
  g.document = {
    createElement: () => ({
      ...el(),
      href: '',
      download: '',
      click(this: { href: string }) {
        downloads.push(resolveObjectURL(this.href) as Blob);
      },
    }),
    addEventListener: () => {},
    head: el(),
    body: el(),
    documentElement: el(),
  };
});
const real = { fetch: g.fetch };
afterEach(() => {
  for (const k of ['window', 'document', 'location']) delete g[k];
  g.fetch = real.fetch;
});

/** demo/shell.js around the viewer, as far as saved shapes go */
class Page {
  hook!: Hook;
  image = 'LEC';
  project!: ProjectUi;
  saved!: SavedShapes<TraceState, { docs: { name: string; text: string }[]; same: boolean }, Hook>;
  asked = '';
  private tab = new Map<string, string>();
  constructor() {
    this.start(null, []);
    this.hook = viewer(this.image);
  }
  private start(talk: KeptTalk | null, layers: Layer[]) {
    const els: Record<string, object> = {};
    const el = (id: string) =>
      (els[id] ??= { style: {}, checked: /names|code/.test(id), value: '', files: [], contentWindow: { addEventListener: () => {} } });
    this.project = installProject({
      $: el,
      hook: () => this.hook,
      uiState: () => ({}),
      restore: async () => {},
      askAway: async (also = '') => {
        this.asked = [also, this.hook.trace.away(true)].filter(Boolean).join('. ');
        return true;
      },
      savePoint: () => {
        const t = this.hook.trace;
        const m = t.mark();
        return () => t.saved(m);
      },
      banner: { log: () => {} },
      assets: [],
      offerEditorCode: () => {},
    });
    this.saved = new SavedShapes(() => this.project, {
      getItem: (k) => this.tab.get(k) ?? null,
      setItem: (k, v) => void this.tab.set(k, v),
      removeItem: (k) => void this.tab.delete(k),
    });
    const ids = layers.flatMap((l) => l.annotations ?? []).map((a) => a.id);
    this.saved.start(talk, ids.filter((id) => id.startsWith('trace-')).map((id) => id.slice(6))); // prettier-ignore
  }
  private back(plain: boolean) {
    const h = this.hook;
    const empty = h.trace.info().edits === 0;
    return this.saved.back(h, this.image, { plain, empty, still: () => true, kept: () => {}, failed: (e) => { throw e; } }); // prettier-ignore
  }
  /** the first shape on screen, whole */
  shape(): Shape {
    return JSON.parse(JSON.stringify(this.hook.trace.shapes()[0])) as Shape;
  }
  /** opens an image with the pickers. The page has asked, and what was not saved is given up */
  async open(image: string) {
    this.saved.park(this.hook);
    delete parent.__talkAgain;
    this.image = image;
    this.hook = viewer(image);
    await this.back(true);
  }
  async reload() {
    const t = this.hook.trace;
    const d = t.draft();
    const kept = d && structuredClone({ ...d.state, sets: this.project.otherSets(this.hook) });
    const now = this.hook.layers();
    const talk = JSON.parse(JSON.stringify(talkWithSets(t.savedTalk(), this.project.otherSets(this.hook)))) as KeptTalk;
    const o = t.savedOutlines(now)!;
    const layers = JSON.parse(JSON.stringify(drawnAsSaved(now, o.name, o.ids, o.outlines))) as Layer[];
    parent.__talkAgain = () => talk;
    this.hook = viewer(this.image, layers);
    this.start(talk, layers);
    await this.hook.shown();
    if (kept && this.hook.trace.asLoaded) await this.hook.trace.takeDraft(kept, true);
    await this.back(false);
  }
  /** Save: the label documents of the file */
  async save() {
    this.asked = '';
    await this.project.save();
    expect(this.project.last?.ok, this.project.last?.msg).toBe(true);
    const p = await readProject(new Uint8Array(await downloads.at(-1)!.arrayBuffer()));
    return p.labels.map((l) => ({ name: l.name, shapes: (l.doc as unknown as { annotations: Ann[] }).annotations.map(shapeIn) }));
  }
}

// ---- the table
type Model = Map<string, { vertices: number[][]; records: unknown[] }>;
const square = (x: number) => [[x, 10], [x + 8, 10], [x + 8, 18], [x, 18]].map(([a, b]) => [a!, b!, 1]); // prettier-ignore
const draw = (p: Page, x: number) => p.hook.trace.trace(square(x), 'z', {}, { kind: 'polygon', fill: true });
const comment = (p: Page, id: string, text: string) => p.hook.trace.edit(id, { op: 'comment', act: { op: 'add', text } });
const onScreen = (p: Page): Model =>
  new Map(p.hook.trace.shapes().map((s) => [s.id, { vertices: s.vertices, records: [...p.hook.trace.records(s.id)] }]));
/** two shapes, one with a comment, saved; as in a project file with one or two label sets, or drawn here */
async function begin(from: string): Promise<Page> {
  const p = new Page();
  await draw(p, 2);
  await draw(p, 20);
  await comment(p, p.hook.trace.shapes()[0]!.id, 'first');
  if (from === 'drawn') {
    await p.save();
    return p;
  }
  const labels = [{ name: 'trace', text: await p.hook.trace.exportJson() }];
  if (from.includes('two'))
    labels.push({
      name: 'second',
      text: document_('LEC', 'other', [
        annotation({
          id: 'other1',
          vertices: [
            [1, 1],
            [5, 1],
            [5, 5],
          ],
        }),
      ]),
    });
  const { bytes } = await writeProject({ ng: { layers: [] }, labels, created: '2026-12-19T00:00:00Z' });
  const q = new Page();
  await q.project.load(new File([bytes as Uint8Array<ArrayBuffer>], 'p.zip'));
  expect(q.project.last?.ok, q.project.last?.msg).toBe(true);
  return q;
}
const CHANGES: Record<string, (p: Page, m: Model) => Promise<void>> = {
  'no change': async () => {},
  'a comment': async (p, m) => {
    const s = p.hook.trace.shapes()[0];
    if (s) await comment(p, s.id, `more ${m.size}`);
  },
  'a moved shape': async (p) => {
    const s = p.hook.trace.shapes()[0];
    if (s) await p.hook.trace.edit(s.id, { op: 'translate', d: [2, 3] });
  },
  'a deleted shape': async (p, m) => {
    const s = p.hook.trace.shapes()[0];
    if (s) await p.hook.trace.edit(s.id, { op: 'remove' });
    if (s) m.delete(s.id);
  },
  'a new shape': async (p) => void (await draw(p, 40)),
};
const TRIPS: Record<string, string[]> = {
  'another image and back': ['NN', 'LEC'],
  'twice another image and back': ['NN', 'LEC', 'NN', 'LEC'],
  'the same image again': ['LEC'],
  'a reload': ['reload'],
  'two reloads': ['reload', 'reload'],
  'another image, a reload there, and back': ['NN', 'reload', 'LEC'],
  'another image, a reload there, back, and a reload': ['NN', 'reload', 'LEC', 'reload'],
  'another image and back, and a reload': ['NN', 'LEC', 'reload'],
  'a reload, another image and back': ['reload', 'NN', 'LEC'],
};
/** the change, and what the file has to hold after it */
async function change(p: Page, what: string, m: Model) {
  await CHANGES[what]!(p, m);
  for (const [id, s] of onScreen(p)) m.set(id, s);
}
/** the way; what is not saved goes when an image is opened, and the page has to know that it asks. Gives back what is still expected */
async function go(p: Page, trip: string[], m: Model, saved: Model, dirty: boolean): Promise<Model> {
  for (const step of trip) {
    if (step === 'reload') {
      await p.reload();
      continue;
    }
    if (dirty) expect(p.hook.trace.unsaved(), 'the page asks before it opens another image').not.toBeNull();
    if (dirty) m = new Map(saved);
    dirty = false;
    await p.open(step);
    if (step !== 'LEC') expect(onScreen(p).size, 'another image does not get the shapes').toBe(0);
  }
  return m;
}
const texts = (l: unknown[]) => l.filter((r) => (r as { kind: string }).kind === 'comment.add').length;
/** Save. Every shape and comment of `m` is in the file once, as it is now, or Save asked and named how many are missing. Gives back what the file has */
async function check(p: Page, m: Model, sets: number): Promise<Model> {
  const docs = await p.save();
  const all = docs.filter((d) => d.name !== 'second').flatMap((d) => d.shapes);
  const file: Model = new Map(all.map((s) => [s.id, { vertices: s.vertices, records: s.records ?? [] }]));
  expect(all.length, 'each shape once').toBe(file.size);
  expect(
    [...file.keys()].filter((id) => !m.has(id)),
    'nothing that was deleted or given up',
  ).toEqual([]);
  for (const [id, s] of file) expect(s, `shape ${id} in its newest state`).toEqual(m.get(id));
  const missing = [...m].filter(([id]) => !file.has(id));
  const named = (what: RegExp) => +(what.exec(p.asked)?.[1] ?? 0);
  expect(named(/(\d+) shapes?\b/), `missing shapes that Save names: ${p.asked}`).toBe(missing.length);
  expect(named(/(\d+) comments?\b/), `missing comments that Save names: ${p.asked}`).toBe(
    missing.reduce((n, [, s]) => n + texts(s.records), 0),
  );
  const here = docs.filter((d) => d.name === 'second' && d.shapes.length === 1).length;
  expect(here + named(/(\d+) other label set/), `the other label set: ${p.asked}`).toBe(sets - 1);
  expect(confirms, 'no question about labels that are here').toEqual([]);
  expect(p.hook.trace.away(true), 'after a save nothing is missing').toBeNull();
  return file;
}

describe('the saved file after every order of steps (#539)', () => {
  for (const [from, sets] of [
    ['drawn', 1],
    ['a project', 1],
    ['a project with two label sets', 2],
  ] as const)
    // prettier-ignore
    for (const [trip, steps] of Object.entries(TRIPS))
      describe(`${from}, ${trip}`, () => {
        it.each(Object.keys(CHANGES))('then %s, and Save', async (what) => {
          const p = await begin(from);
          const saved = onScreen(p);
          expect(saved.size).toBe(2);
          const m = await go(p, steps, new Map(saved), saved, false);
          await change(p, what, m);
          await check(p, m, sets);
        });
        it.each(Object.keys(CHANGES).slice(1))('after %s that was not saved', async (what) => {
          const p = await begin(from);
          const saved = onScreen(p);
          const now = new Map(saved);
          await change(p, what, now);
          await check(p, await go(p, steps, now, saved, true), sets);
        });
        it.each(Object.keys(CHANGES).slice(1))('after %s that was saved, and once more', async (what) => {
          const p = await begin(from);
          const m = onScreen(p);
          await change(p, what, m);
          const first = await check(p, m, sets);
          const left = await go(p, steps, new Map(first), first, false);
          await change(p, 'a comment', left);
          const second = await check(p, left, sets);
          await check(p, await go(p, ['NN', 'LEC'], new Map(second), second, false), 1 + (sets - 1) * (steps.includes('reload') ? 0 : 1));
        });
      });

  it('two projects, each on its own image: each goes with its shapes', async () => {
    const p = await begin('a project with two label sets');
    const lec = onScreen(p);
    const one = p.shape();
    await p.open('NN');
    const { bytes } = await writeProject({
      ng: { layers: [] },
      labels: [{ name: 'trace', text: document_('NN', 'nn', [annotation({ ...one, id: 'nn1' })]) }],
      created: '2026-12-19T00:00:00Z',
    });
    await p.project.load(new File([bytes as Uint8Array<ArrayBuffer>], 'nn.zip'));
    const nn = onScreen(p);
    expect([...nn.keys()]).toEqual(['nn1']);
    for (const [image, m, sets] of [
      ['LEC', lec, 2],
      ['NN', nn, 1],
      ['LEC', lec, 2],
    ] as const) {
      // prettier-ignore
      await p.open(image);
      await change(p, 'a comment', m);
      await check(p, m, sets);
    }
  });
  it('an image whose shapes are kept no longer, after ten others: Save asks', async () => {
    const p = await begin('drawn');
    const m = onScreen(p);
    for (let i = 0; i < 11; i++) {
      await p.open(`other ${i}`);
      await draw(p, 2);
      await p.save();
    }
    await p.open('LEC');
    expect(p.hook.trace.away()).toMatch(/2 shapes and 1 comment/);
    await change(p, 'a new shape', m);
    expect((await check(p, m, 1)).size).toBe(1);
  });
  it('after "Clear" and a save nothing is said to be missing', async () => {
    const p = await begin('drawn');
    p.hook.trace.clear();
    await draw(p, 40);
    const m = await check(p, onScreen(p), 1);
    for (const image of ['NN', 'LEC']) await p.open(image);
    expect((await check(p, m, 1)).size).toBe(1);
  });
});

describe('own shapes after a reload that are not back yet (#531)', () => {
  // They wait for the person's approval (more than 20), or another image opens before Neuroglancer asks for them. Then they are missing, so
  // Save names them, also after another image and a reload there
  const many = async (n: number) => {
    const p = new Page();
    for (let i = 0; i < n; i++) {
      const [x, y] = [2 + (i % 6) * 9, 2 + Math.floor(i / 6) * 9];
      await p.hook.trace.trace([[x, y, 1], [x + 8, y, 1], [x + 8, y + 8, 1], [x, y + 8, 1]], 'z', {}, { kind: 'polygon', fill: true }); // prettier-ignore
    }
    await comment(p, p.hook.trace.shapes()[0]!.id, 'first');
    await p.save();
    return p;
  };
  const reload = async (p: Page, how: Partial<typeof nextView>) => {
    Object.assign(nextView, how);
    try {
      await p.reload();
    } finally {
      Object.assign(nextView, { waits: false, late: false });
    }
  };
  for (const [what, n, waits] of [
    ['21 that wait for approval', 21, true],
    ['5 that were not redrawn yet', 5, false],
  ] as const)
    for (const trip of [
      ['NN', 'LEC'],
      ['NN', 'reload', 'LEC'],
    ])
      it(`${what}, then ${trip.join(', ')}: Save names them`, async () => {
        const p = await many(n);
        const m = onScreen(p);
        await reload(p, waits ? { waits } : { late: true });
        expect(p.hook.trace.waiting).toBe(waits ? n : 0);
        await go(p, trip, m, m, false);
        expect(p.hook.trace.away()).toMatch(new RegExp(`\\b${n} shapes and 1 comment\\b`));
        await check(p, m, 1);
      });
  it('21 that wait for approval, and "Save without them": then none waits or is missing', async () => {
    const p = await many(21);
    await reload(p, { waits: true });
    expect([p.hook.trace.waiting, p.hook.trace.coming]).toEqual([21, 0]);
    expect((await p.save()).flatMap((l) => l.shapes)).toHaveLength(0);
    expect([p.hook.trace.waiting, p.hook.trace.away(), p.hook.trace.away(true)]).toEqual([0, null, null]);
  });
  for (const [what, n, waits] of [
    ['5 not redrawn yet', 5, false],
    ['21 that wait for approval', 21, true],
  ] as const)
    it(`${what}, and the work of another tab is taken: Save names the ${n}`, async () => {
      const p = await many(n);
      const q = new Page();
      await draw(q, 40);
      const d = structuredClone(q.hook.trace.draft()!.state);
      await reload(p, waits ? { waits } : { late: true });
      expect(p.hook.trace.coming).toBe(waits ? 0 : n);
      await p.hook.trace.takeDraft(d, false);
      expect([p.hook.trace.coming, p.hook.trace.waiting]).toEqual([0, 0]);
      expect(p.hook.trace.away(true)).toMatch(new RegExp(`^The saved file has ${n} shapes and 1 comment that`));
    });
  it('21 that wait for approval, a shape drawn, a reload: Save names the 21', async () => {
    const p = await many(21);
    const m = onScreen(p);
    await reload(p, { waits: true });
    await draw(p, 40);
    for (const [id, s] of onScreen(p)) m.set(id, s);
    await reload(p, { waits: true });
    expect(onScreen(p).size).toBe(1);
    await check(p, m, 1);
  });
});

describe('image layers in another order (#521)', () => {
  /** a second stain beside the first, as two image layers; then the second on top */
  const stains = (p: Page) => p.hook.layers().unshift(...['LEC', 'NN'].map((name) => ({ type: 'image', name, source: name })));
  const swap = (p: Page) => {
    const l = p.hook.layers(),
      [i, k] = ['LEC', 'NN'].map((n) => l.findIndex((x) => x.name === n)) as [number, number];
    [l[i], l[k]] = [l[k]!, l[i]!];
  };
  for (const then of ['a reload', 'a shape drawn', 'a reload and a shape drawn'])
    it(`two stains, the second moved on top, then ${then}: the shapes are those of the first stain, and come back`, async () => {
      const p = new Page();
      stains(p);
      await draw(p, 2);
      await draw(p, 20);
      await comment(p, p.hook.trace.shapes()[0]!.id, 'first');
      await p.save();
      const m = onScreen(p);
      swap(p);
      if (then.includes('reload')) await p.reload();
      expect(onScreen(p), 'the shapes are back').toEqual(m);
      expect(p.hook.trace.away(true), 'nothing is missing').toBeNull();
      if (then.includes('drawn')) await change(p, 'a new shape', m);
      await check(p, m, 1);
    });
});
