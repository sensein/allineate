// What is in the saved file after every order of steps (#539). Three rounds of review each found one more order that lost or doubled a shape, so
// this goes through all of them: where the shapes come from, how the image is left and opened again, and what changes. It drives the page's own
// state code (packages/app/site/trace-ui.js, packages/app/site/project-ui.js, saved-shapes.ts, again.ts, comments.ts). Not real
// here: Neuroglancer, Python (a label file
// keeps each shape as it is) and packages/app/site/shell.js, whose few steps `Page` repeats. The browser tests are same_image_test and drafts_reload_test.
//
// The rule: each shape and comment is in the file once and in its newest state, or Save asks first and names what is missing.
import { resolveObjectURL } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installProject, type ProjectUi } from '@legacy/project-ui.js';
import { installTrace, type TraceApi, type TraceState } from '@legacy/trace-ui.js';
import { readProject, writeProject, type KeptTalk } from '../../annotate/src/index.js';
import { drawnAsSaved } from '../src/again.js';
import { SavedShapes, talkWithSets } from '../src/saved-shapes.js';

type Layer = { type: string; name: string; visible?: boolean; source?: unknown; annotations?: { id: string }[] };
type Shape = Record<string, unknown> & { id: string; vertices: number[][]; records?: unknown[] };
type Sets = Record<string, object>;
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
const annotation = (s: Shape, set = 'regions') => ({
  id: s.id,
  type: 'polygon',
  label_set: set,
  class: 'cortex',
  prov: 1,
  geometry: { plane: { axis: 'z', position_um: 1.5 }, vertices_um: s.vertices },
  properties: { shape: JSON.stringify({ ...s, records: undefined }), ...(s.records?.length ? { records: s.records } : {}) },
});
const document_ = (asset: string, id: string, annotations: unknown[], label_sets: Sets = {}) =>
  JSON.stringify({
    schema: 'allineate.labels',
    schema_version: '1.4.0',
    doc_id: id,
    volume: volume(asset),
    label_sets,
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
          task: a.label_set,
          mask: { box: [1, 0, 0, 1, 1, 1], offset: i, length: 1 },
        }));
        return answer({ blocks: [], outlines }, new Uint8Array(outlines.length).fill(5));
      }),
      document_js: js((vol: string, edits: string, _data: unknown, _who: string, id: string, base: string | null, records: string) => {
        const was = base
          ? (JSON.parse(base) as { doc_id: string; annotations: Ann[]; label_sets: Sets })
          : { doc_id: id, annotations: [], label_sets: {} };
        const talk = JSON.parse(records) as Record<string, unknown[]>;
        const all = new Map(
          was.annotations.map((a) => [a.id, talk[a.id] ? annotation({ ...shapeIn(a), records: talk[a.id]! }, a.label_set) : a]),
        );
        for (const e of JSON.parse(edits) as { task: string; shape?: Shape; base_shape?: string; removed?: boolean }[]) {
          if (e.removed) all.delete(e.base_shape!);
          else if (e.shape) all.set(e.shape.id, annotation(e.shape, e.task));
        }
        return document_((JSON.parse(vol) as { asset: string }).asset, was.doc_id, [...all.values()], was.label_sets);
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
  /** Neuroglancer asks for the label layers that are shown, and the page looks for itself (#580): the shapes of a kept view are redrawn */
  shown: () => Promise<void>;
}
/** the next viewer (#531). waits: the shapes of its kept view wait for the person's approval, as more than 20 do; late: the page is left
 *  before Neuroglancer asks for them */
const nextView = { waits: false, late: false };
/** the viewer with this image, and the layers of a kept view */
function viewer(asset: string, layers: Layer[] = []): Hook {
  const at = { layers };
  const dims = { x: [1e-6, 'm'], y: [1e-6, 'm'], z: [1e-6, 'm'] };
  const { api, serve, wake } = installTrace({
    core: {
      viewer: { state: { changed: { add: () => {} } }, layerManager: { get managedLayers() { return at.layers; } } }, // prettier-ignore
      state: () => ({ dimensions: dims, crossSectionScale: 1, layers: at.layers }),
      setLayers: (f: (l: Layer[]) => Layer[]) => void (at.layers = f(at.layers)),
      dimensionNames: () => ['x', 'y', 'z'],
      position: () => [10, 10, 1],
    },
    say: () => {},
    openSource: async () => {
      await late;
      return { z: { levels: [{ sp: [1, 1, 1], shape: SIZE }], top: 0 }, off: [0, 0, 0] };
    },
    // the first image layer, as the page around Neuroglancer takes it (#521)
    imageSource: (j: { layers: Layer[] }) => ({ ids: [String(j.layers.find((l) => l.type === 'image')?.source ?? asset)] }),
    segUrl: (P: unknown) => JSON.stringify(P),
    segSource: (url: string) => ({ url }),
    fillAlpha: () => 0.4,
    imageOnScreen: () => null,
    pyCall: async (f: (py: unknown) => unknown) => f(PY),
    here: 'http://127.0.0.1/',
    linkGate: () => {
      if (nextView.waits) throw new Error('more to compute: waits for approval');
    },
  });
  const shown = async () => {
    if (nextView.late) return;
    for (const l of at.layers.filter((x) => x.name.startsWith('trace: ') && x.visible !== false)) {
      await serve(JSON.parse((l.source as { url: string }).url), 0, 1, 0, 1, 0, 1, [0, 0, 0], 'r').catch((e: unknown) => {
        if (!nextView.waits) throw e;
      });
      await api.settled();
    }
    await wake();
    await api.settled();
  };
  return { ready: true, viewState: () => ({ layers: [] }), trace: api, layers: () => at.layers, shown };
}

let late: Promise<void> | undefined; // the image answers after this
let downloads: Blob[];
let confirms: string[];
let parent: Record<string, unknown>;
beforeEach(() => {
  late = undefined;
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

/** packages/app/site/shell.js around the viewer, as far as saved shapes go */
class Page {
  hook!: Hook;
  image = 'LEC';
  project!: ProjectUi;
  saved!: SavedShapes<TraceState, { sets: number; same: boolean; id: object }, Hook>;
  asked = '';
  /** what Save said about other images (#566) */
  others = '';
  /** a merged file: whose set each of its shapes is in (#453) */
  whose = new Map<string, string>();
  told = '';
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
      askAway: async (also = '', inFile: (string | null)[] | null = null) => {
        const only = this.hook.trace.notListed.shapes; // outlines whose shapes are not in the list, and that away() does not say (#580)
        this.asked = [also, this.hook.trace.away(true), only && `This view shows ${only} more`].filter(Boolean).join('. ');
        this.others = this.saved.leftOut(this.image, inFile, (asset) => `the image ${asset}`);
        return true;
      },
      savePoint: () => {
        const t = this.hook.trace;
        const m = t.mark();
        return () => {
          t.saved(m);
          this.saved.saved(this.image);
        };
      },
      tell: (text) => void (this.told = text),
      imageName: (asset) => `the image ${asset}`,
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
  back(plain: boolean, again: { now: TraceState | null } | null = null, fails = false) {
    const h = this.hook;
    const did = h.trace.did;
    const empty = again ? h.trace.asLoaded : h.trace.info().edits === 0;
    const failed = (e: unknown) => {
      if (!fails) throw e;
    };
    return this.saved.back(h, this.image, {
      plain,
      empty,
      again,
      still: () => true,
      may: again ? undefined : () => h.trace.did === did,
      kept: () => {},
      failed,
    });
  }
  /** the first shape on screen, whole */
  shape(): Shape {
    return JSON.parse(JSON.stringify(this.hook.trace.shapes()[0])) as Shape;
  }
  /** the browser loads the viewer's page alone again (#568): its address has the view as it is on screen */
  async frame(fails = false) {
    const t = this.hook.trace;
    const now = t.draft()?.state ?? null;
    const layers = JSON.parse(JSON.stringify(this.hook.layers())) as Layer[];
    const talk = JSON.parse(JSON.stringify(t.savedTalk())) as KeptTalk;
    this.saved.park(this.hook);
    parent.__talkAgain = () => talk;
    this.hook = viewer(this.image, layers);
    if (fails) this.hook.trace.takeDraft = () => Promise.reject(new Error('the image cannot be read'));
    await this.hook.shown();
    return this.back(false, { now }, fails);
  }
  /** opens an image with the pickers. The page has asked, and what was not saved is given up */
  async open(image: string) {
    this.saved.park(this.hook);
    delete parent.__talkAgain;
    this.image = image;
    this.hook = viewer(image);
    await this.back(true);
  }
  /** room: the tab keeps the view (keepView). Without room it is gone, and the image opens again without its shapes (#366) */
  async reload(room = true) {
    const t = this.hook.trace;
    this.saved.keep(room ? null : this.hook);
    const d = t.draft();
    const kept = d && structuredClone({ ...d.state, sets: this.project.otherSets(this.hook) });
    const now = this.hook.layers();
    const talk = JSON.parse(JSON.stringify(talkWithSets(t.savedTalk(), this.project.otherSets(this.hook)))) as KeptTalk;
    const o = t.savedOutlines(now)!;
    const layers = room ? (JSON.parse(JSON.stringify(drawnAsSaved(now, o.name, o.ids, o.outlines))) as Layer[]) : [];
    parent.__talkAgain = () => (room ? talk : null);
    this.hook = viewer(this.image, layers);
    this.start(room ? talk : null, layers);
    await this.hook.shown();
    const own = !!kept && this.hook.trace.asLoaded;
    if (own) await this.hook.trace.takeDraft(kept, true);
    await this.back(!room && !own);
  }
  /** the page starts in the same tab without a kept view, and opens the image */
  async anew() {
    delete parent.__talkAgain;
    this.hook = viewer(this.image);
    this.start(null, []);
    await this.back(true);
  }
  /** "Export labels", with "Omit my current name" or not: the text of the file */
  async exportLabels(omit = false) {
    const t = this.hook.trace;
    const m = t.mark();
    const file = await this.project.labelFile(this.hook, true);
    t.saved(m);
    file.written();
    return omit ? file.omitted : file.named;
  }
  /** Save: the label documents of the file */
  async save() {
    this.asked = this.others = '';
    await this.project.save();
    expect(this.project.last?.ok, this.project.last?.msg).toBe(true);
    const p = await readProject(new Uint8Array(await downloads.at(-1)!.arrayBuffer()));
    return p.labels.map((l) => {
      const { annotations } = l.doc as unknown as { annotations: Ann[] };
      return { name: l.name, shapes: annotations.map(shapeIn), sets: annotations.map((a) => a.label_set) };
    });
  }
}

// ---- the table
type Model = Map<string, { vertices: number[][]; records: unknown[] }>;
const square = (x: number) => [[x, 10], [x + 8, 10], [x + 8, 18], [x, 18]].map(([a, b]) => [a!, b!, 1]); // prettier-ignore
const draw = (p: Page, x: number) => p.hook.trace.trace(square(x), 'z', {}, { kind: 'polygon', fill: true });
const comment = (p: Page, id: string, text: string) => p.hook.trace.edit(id, { op: 'comment', act: { op: 'add', text } });
const onScreen = (p: Page): Model =>
  new Map(p.hook.trace.shapes().map((s) => [s.id, { vertices: s.vertices, records: [...p.hook.trace.records(s.id)] }]));
/** two shapes, one with a comment, saved; as in a project file with one or two label sets, or of two people in a merged one, or drawn here */
async function begin(from: string): Promise<Page> {
  const p = new Page();
  await draw(p, 2);
  await draw(p, 20);
  await comment(p, p.hook.trace.shapes()[0]!.id, 'first');
  if (from === 'drawn') {
    await p.save();
    return p;
  }
  const whose = new Map<string, string>();
  const labels = [{ name: 'trace', text: await p.hook.trace.exportJson() }];
  if (from === 'a merged file') {
    p.hook.trace.shapes().forEach((s, i) => whose.set(s.id, ['regions__alice', 'regions__bob'][i]!));
    const { annotations } = JSON.parse(labels[0]!.text) as { annotations: Ann[] };
    const of = Object.fromEntries(
      [...whose.values()].map((name) => [
        name,
        { task: 'regions', kind: 'instance', labels: { dtype: 'uint32', shape: SIZE, chunks: SIZE, encoding: 'zlib+base64', data: {} } },
      ]),
    );
    labels[0]!.text = document_('LEC', 'merged', annotations.map((a) => ({ ...a, label_set: whose.get(a.id) })), of); // prettier-ignore
  }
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
  q.whose = whose;
  await q.project.load(new File([bytes as Uint8Array<ArrayBuffer>], 'p.zip'));
  expect(q.project.last?.ok, q.project.last?.msg).toBe(true);
  if (!from.includes('history')) return q;
  // the shapes of the file have a history (#451): somebody moved the first and named the second, and that file is opened again
  const [s1, s2] = q.hook.trace.shapes();
  await q.hook.trace.edit(s1!.id, { op: 'translate', d: [1, 1] });
  await q.hook.trace.edit(s2!.id, { op: 'name', name: 'edge' });
  const edited = [{ name: 'trace', text: await q.hook.trace.exportJson() }];
  const again = await writeProject({ ng: { layers: [] }, labels: edited, created: '2026-12-19T00:00:00Z' });
  const r = new Page();
  await r.project.load(new File([again.bytes as Uint8Array<ArrayBuffer>], 'h.zip'));
  expect(r.project.last?.ok, r.project.last?.msg).toBe(true);
  const kinds = r.hook.trace.shapes().flatMap((s) => r.hook.trace.records(s.id).map((x) => x.kind));
  expect(kinds.filter((k) => k.startsWith('shape.')).sort(), 'the history is in the file').toEqual(['shape.name', 'shape.outline']);
  return r;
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
  'the frame alone': ['frame'],
  'the frame alone, and a reload': ['frame', 'reload'],
  'a reload, and twice the frame alone': ['reload', 'frame', 'frame'],
  'another image and back, the frame alone, and the same way': ['NN', 'LEC', 'frame', 'NN', 'LEC'],
  'a reload': ['reload'],
  'two reloads': ['reload', 'reload'],
  'another image, a reload there, and back': ['NN', 'reload', 'LEC'],
  'another image, a reload there, back, and a reload': ['NN', 'reload', 'LEC', 'reload'],
  'another image and back, and a reload': ['NN', 'LEC', 'reload'],
  'a reload, another image and back': ['reload', 'NN', 'LEC'],
  'a reload without room for the view': ['no room'],
  'a reload without room, another image and back': ['no room', 'NN', 'LEC'],
  'a reload without room, and one with it': ['no room', 'reload'],
  'another image and back, and a reload without room': ['NN', 'LEC', 'no room'],
};
const reloads = (steps: string[]) => steps.some((s) => s === 'reload' || s === 'no room');
/** the change, and what the file has to hold after it */
async function change(p: Page, what: string, m: Model) {
  await CHANGES[what]!(p, m);
  for (const [id, s] of onScreen(p)) m.set(id, s);
}
/** the way; what is not saved goes when an image is opened, and the page has to know that it asks. Gives back what is still expected */
async function go(p: Page, trip: string[], m: Model, saved: Model, dirty: boolean): Promise<Model> {
  for (const step of trip) {
    if (step === 'reload' || step === 'no room') {
      await p.reload(step === 'reload');
      continue;
    }
    if (step === 'frame') {
      await p.frame();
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
  // next to the shapes of a merged file, a new one goes into a set of its own (#453)
  for (const d of docs.filter((x) => x.name !== 'second')) {
    const own = d.shapes.some((s) => p.whose.has(s.id)) ? 'regions__new' : 'regions';
    expect(d.sets, 'each shape in its set').toEqual(d.shapes.map((s) => p.whose.get(s.id) ?? own));
  }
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

/** Save on another image (#556). `m`: what was last saved on LEC. known: it belongs to a project that this page still has, so Save asks whether to keep
 *  its labels, and they are in the file as they were last saved. From then on the shapes of this image belong to the project, too: Save does not ask
 *  again here, and back on LEC it has the shapes of both images (#587).
 *  named: how many label sets a reload on that image lost: Save names them, once.
 *  Shapes that were drawn here, or before a reload, are in their own file, and not here */
async function saveElsewhere(p: Page, m: Model, sets: number, known: boolean, named = 0) {
  await p.open('NN');
  const joined = known && onScreen(p).size > 0;
  await draw(p, 30);
  const here = onScreen(p);
  const own = [...here.keys()];
  const docs = await p.save();
  const all = docs.filter((d) => d.name !== 'second').flatMap((d) => d.shapes);
  expect(all.filter((s) => own.includes(s.id)).length, 'the shapes of this image, once').toBe(own.length);
  const lec = all.filter((s) => !own.includes(s.id));
  const file: Model = new Map(lec.map((s) => [s.id, { vertices: s.vertices, records: s.records ?? [] }]));
  expect(lec.length, 'each shape of the project once').toBe(file.size);
  expect(file, 'the shapes of the project as they were last saved').toEqual(known ? m : new Map());
  expect(docs.filter((d) => d.name === 'second' && d.shapes.length === 1).length, 'the other label set').toBe(known ? sets - 1 : 0);
  expect(confirms.length, 'Save asks once about the labels of the project').toBe(known && !joined ? 1 : 0);
  if (known && !joined) expect(confirms.pop()).toMatch(/not shown.*Keep them/s);
  expect(+(/(\d+) other label set/.exec(p.asked)?.[1] ?? 0), `label sets that Save names: ${p.asked}`).toBe(named);
  expect(p.asked).not.toMatch(/shape|comment/);
  // what is not in the file, and in one that was saved before (#566)
  const n = (k: number, one: string) => (k ? [`${k} ${one}${k === 1 ? '' : 's'}`] : []);
  const some = [
    ...n(m.size, 'shape'),
    ...n(
      [...m.values()].reduce((k, s) => k + texts(s.records), 0),
      'comment',
    ),
  ].join(' and ');
  if (known || !m.size) expect(p.others).not.toMatch(/shape|comment/);
  else
    expect(p.others.replace(/, (\d+ comments?) and \d+ other label sets?/, ' and $1').replace(/ and \d+ other label sets?/, '')).toBe(
      `The new file will not have the ${some} on the image LEC`,
    );
  await p.save();
  expect(p.others, 'Save says it once').toBe('');
  await p.open('LEC');
  await check(p, known ? new Map([...m, ...here]) : m, known ? sets : 1);
}

describe('the saved file after every order of steps (#539)', () => {
  for (const [from, sets] of [
    ['drawn', 1],
    ['a project', 1],
    ['a project with two label sets', 2],
    ['a project whose shapes have a history', 1],
    ['a merged file', 1],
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
          await check(p, await go(p, ['NN', 'LEC'], new Map(second), second, false), 1 + (sets - 1) * (reloads(steps) ? 0 : 1));
        });
        it.each(Object.keys(CHANGES))('after %s that was saved, and Save on another image', async (what) => {
          const p = await begin(from);
          const m = onScreen(p);
          await change(p, what, m);
          const first = await check(p, m, sets);
          const left = await go(p, steps, new Map(first), first, false);
          await change(p, what, left);
          const second = await check(p, left, sets);
          const known = from !== 'drawn' && !reloads(steps);
          const lost = from !== 'drawn' && steps.join().startsWith('NN,reload') ? sets : 0;
          for (const named of [lost, 0]) await saveElsewhere(p, second, sets, known, named);
        });
        // where a reload lost the shapes, the rows above say what Save on this image asks
        const whole = from === 'drawn' ? !steps.join().startsWith('NN,reload') && !steps.includes('no room') : !reloads(steps);
        it.each(whole ? Object.keys(CHANGES) : [])('after %s that was not saved, and Save on another image', async (what) => {
          const p = await begin(from);
          const saved = onScreen(p);
          const m = await go(p, steps, new Map(saved), saved, false);
          expect(onScreen(p)).toEqual(m);
          await change(p, what, new Map());
          await saveElsewhere(p, saved, sets, from !== 'drawn' && !reloads(steps));
        });
      });

  it('Save on another image after a reload names what is in the file before, once for each saved state (#566)', async () => {
    const p = await begin('a project with two label sets');
    await p.reload();
    const lec = 'The new file will not have the 2 shapes, 1 comment and 1 other label set on the image LEC';
    await p.open('NN');
    await draw(p, 30);
    await p.exportLabels();
    await p.save();
    expect(p.others, 'a label file is about its own image').toBe(lec);
    await p.reload();
    await p.save();
    expect(p.others, 'nor again after a reload').toBe('');
    await p.open('YO');
    await draw(p, 30);
    await p.save();
    expect(p.others).toBe('The new file will not have the 1 shape on the image NN');
    await p.save();
    expect(p.others).toBe('');
    await p.open('NN');
    await change(p, 'a moved shape', new Map());
    await p.save();
    expect(p.others).toBe('The new file will not have the 1 shape on the image YO');
    await p.open('YO');
    await p.save();
    expect(p.others, 'NN was saved again').toBe('The new file will not have the 1 shape on the image NN');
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
  it('the frame alone, before anything was saved: the shapes and comments are back, and not saved (#568)', async () => {
    const p = new Page();
    await draw(p, 2);
    await comment(p, p.hook.trace.shapes()[0]!.id, 'first');
    const m = onScreen(p);
    // an outline of a link that the page could not make a shape of
    const outlines = p.hook.layers().find((l) => l.annotations?.length)!;
    const one = outlines.annotations![0] as { id: string; points: unknown[] };
    outlines.annotations!.push({ ...one, id: 'trace-odd', points: one.points.slice(0, 1) } as { id: string });
    expect(await p.frame()).toBe('back');
    expect(onScreen(p)).toEqual(m);
    expect(p.hook.trace.unsaved()?.count).toBe(1);
    expect(p.hook.layers().flatMap((l) => l.annotations ?? []).map((a) => a.id), 'it stays on screen').toContain('trace-odd'); // prettier-ignore
  });
  it('the frame alone, and the image cannot be read: what its view does not bring back is missing, and Save asks (#568)', async () => {
    const p = await begin('a project with two label sets');
    const m = onScreen(p);
    expect(await p.frame(true)).toBe('missing');
    expect(p.hook.trace.away()).toMatch(/2 shapes, 1 comment and 1 other label set/);
    expect(p.hook.trace.unsaved()).toMatchObject({ away: true });
    const q = await begin('drawn');
    await q.frame(true);
    expect(q.hook.trace.away(), 'the view has these').toBeNull();
    expect(onScreen(q).size).toBe(m.size);
  });
  it('the frame alone, and a shape was drawn before the others are back: it stays, and Save names the others (#568)', async () => {
    const p = await begin('a project');
    p.saved.park(p.hook);
    p.hook = viewer('LEC');
    await draw(p, 40);
    expect(await p.back(false, { now: null })).toBe('missing');
    expect(onScreen(p).size).toBe(1);
    expect(p.hook.trace.away()).toMatch(/2 shapes and 1 comment/);
  });
  for (const how of ['a reload', 'the frame alone'])
    it(`the layer of the labels is hidden, then ${how}: the file has the shapes and comments, and the layer stays hidden (#580)`, async () => {
      const p = await begin('drawn');
      const m = onScreen(p);
      const hidden = () => p.hook.layers().filter((l) => l.visible === false).map((l) => l.name); // prettier-ignore
      p.hook.layers().find((l) => l.name === 'trace: regions')!.visible = false;
      await (how === 'a reload' ? p.reload() : p.frame());
      expect(onScreen(p)).toEqual(m);
      expect(hidden()).toEqual(['trace: regions']);
      await check(p, m, 1);
      expect(p.asked).toBe('');
      await draw(p, 40);
      expect(hidden(), 'a new shape shows it again').toEqual([]);
      expect((await p.save()).flatMap((l) => l.shapes)).toHaveLength(3);
    });
  it('the layer of the labels is deleted, then a reload: the file has the shapes and comments, and the layer is back (#580)', async () => {
    const p = await begin('drawn');
    const m = onScreen(p);
    const labels = () => p.hook.layers().filter((l) => l.name === 'trace: regions').map((l) => l.visible !== false); // prettier-ignore
    p.hook.layers().splice(
      p.hook.layers().findIndex((l) => l.name === 'trace: regions'),
      1,
    );
    expect(labels()).toEqual([]);
    await p.reload();
    expect(onScreen(p)).toEqual(m);
    expect(labels()).toEqual([true]);
    await check(p, m, 1);
    expect(p.asked).toBe('');
  });
  /** one more outline in the view, like the first one */
  const outline = (p: Page, id: string, change: (a: { points: unknown[]; description: string }) => object) => {
    const all = p.hook.layers().find((l) => l.annotations?.length)!.annotations as { id: string }[];
    const one = all[0] as { id: string; points: unknown[]; description: string };
    all.push({ ...one, ...change(one), id });
  };
  const short = (a: { points: unknown[] }) => ({ points: a.points.slice(0, 1) });
  it('an outline that the page can make no shape of: it counts as not in the list (#580)', async () => {
    const p = await begin('drawn');
    outline(p, 'trace-odd', short);
    expect(p.hook.trace.notListed).toEqual({ shapes: 1, how: 'lost' });
    expect(await p.frame()).toBe('back');
    expect(p.hook.trace.notListed, 'a reload does not help').toEqual({ shapes: 1, how: 'stay' });
    await p.save();
    expect(p.asked).toBe('This view shows 1 more');
    await p.save();
    expect(p.asked, 'asked once in this view').toBe('');
    outline(p, 'trace-odd-2', short);
    await p.save();
    expect(p.asked, 'but another one is asked about').toBe('This view shows 1 more');
    await p.reload();
    await p.save();
    expect(p.asked).toBe('This view shows 2 more');
  });
  it('an outline of a second document stays an outline: it counts as not in the list, also after a reload (#580)', async () => {
    const p = await begin('drawn');
    const m = onScreen(p);
    outline(p, 'trace-other', (a) => ({ description: JSON.stringify({ ...(JSON.parse(a.description) as object), doc: 'other' }) }));
    for (let i = 0; i < 2; i++) {
      await p.reload();
      expect(onScreen(p)).toEqual(m);
      expect(p.hook.trace.notListed).toEqual({ shapes: 1, how: 'stay' });
    }
  });
  it('a shape that is drawn while the image has not answered yet stays, and Save names the saved ones (#492)', async () => {
    const p = await begin('drawn');
    const m = onScreen(p);
    await p.open('NN');
    p.saved.park(p.hook);
    p.image = 'LEC';
    p.hook = viewer('LEC');
    let answers = () => {};
    late = new Promise((r) => (answers = r));
    const back = p.back(true);
    late = undefined;
    await draw(p, 40);
    answers();
    expect([await back, onScreen(p).size]).toEqual(['missing', 1]);
    expect(p.hook.trace.away()).toMatch(/2 shapes and 1 comment/);
    // and unsaved work of an earlier page, which is still kept
    const kept = structuredClone({ ...p.hook.trace.draft()!.state, sets: 0 });
    const did = p.hook.trace.did;
    late = new Promise((r) => (answers = r));
    const took = p.hook.trace.takeDraft(kept, false, () => p.hook.trace.did === did);
    p.hook.trace.clear();
    answers();
    expect([await took, onScreen(p).size, m.size]).toEqual([false, 0, 2]);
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
  it('a view without room is noted for the next page, until it has room again (#366)', async () => {
    for (const again of [false, true]) {
      const p = await begin('drawn');
      p.saved.keep(p.hook);
      if (again) p.saved.keep(null);
      await p.anew();
      const away = expect(p.hook.trace.away());
      if (again) away.toBeNull();
      else away.toMatch(/2 shapes and 1 comment/);
    }
  });
  it('after "Clear" and a save nothing is said to be missing', async () => {
    const p = await begin('drawn');
    p.hook.trace.clear();
    await draw(p, 40);
    const m = await check(p, onScreen(p), 1);
    for (const image of ['NN', 'LEC']) await p.open(image);
    expect((await check(p, m, 1)).size).toBe(1);
  });
  it('a project whose labels were cleared and left out: they stay out, also on another image', async () => {
    const p = await begin('a project with two label sets');
    p.hook.trace.clear();
    const cleared = await p.save();
    expect(cleared.map((d) => d.name)).toEqual(['second']);
    expect(confirms.pop()).toMatch(/were cleared/);
    await draw(p, 40);
    const m = await check(p, onScreen(p), 2);
    expect(m.size).toBe(1);
    p.hook.trace.clear();
    await p.save();
    confirms.pop();
    await p.open('NN');
    await draw(p, 30);
    expect((await p.save()).map((d) => [d.name, d.shapes.length])).toEqual([
      ['second', 1],
      ['trace-2', 1],
    ]); // prettier-ignore; "trace" was the name of the shapes that were left out
    expect(confirms.pop()).toMatch(/\("second"\) are not shown/);
  });
  it('labels that were exported to a label file count as saved, too', async () => {
    const p = await begin('a project');
    const m = onScreen(p);
    await change(p, 'a comment', m);
    await p.exportLabels();
    await saveElsewhere(p, m, 1, true);
  });
  it.each(['this image', 'another image'])(
    '"Omit my current name" is about the label file only: a save on %s has the name',
    async (where) => {
      const p = await begin('a project');
      const m = onScreen(p);
      p.hook.trace.set({ annotator: 'Ana B.' }); // with a space: a random id in the file can have "Ana" in it
      await draw(p, 20);
      const id = p.hook.trace.shapes().find((s) => !m.has(s.id))!.id;
      await change(p, 'a comment', m);
      m.set(id, onScreen(p).get(id)!);
      const file = await p.exportLabels(true);
      expect(file).toContain('anonymous');
      expect(file).not.toContain('Ana B.');
      if (where === 'this image') {
        const all = (await p.save()).flatMap((d) => d.shapes);
        expect(all.find((s) => s.id === id)!.author).toBe('Ana B.');
        expect(JSON.stringify(all.map((s) => s.records))).toContain('"by":"Ana B."');
      } else {
        await saveElsewhere(p, m, 1, true);
        expect(JSON.stringify([...m.values()])).toContain('"by":"Ana B."');
        expect(p.hook.trace.shapes().find((s) => s.id === id)).toMatchObject({ author: 'Ana B.' });
      }
    },
  );

  // The file of a save on another image has the labels of both images (#565)
  describe('a project saved on another image', () => {
    it.each([
      ['BF-chunk-01', 'BF-chunk-02'],
      ['BF-run-1', 'BF-run-2'],
    ])('a partial save keeps both numbered images %s and %s', async (a, b) => {
      const p = await begin('a project');
      await p.open('NN');
      await draw(p, 30);
      const t = p.hook.trace,
        main = await t.exportAll();
      t.exportAll = async () => [...main, ...[a, b].map((asset) => ({ asset, role: 'image-' + asset, text: document_(asset, asset, []) }))];
      window.confirm = () => false;
      expect((await p.save()).map((d) => d.name)).toEqual(['trace', 'trace-image-' + a, 'trace-image-' + b]);
    });
    const again = async (image: string) => {
      const p = await begin('a project');
      const lec = onScreen(p);
      await p.open('NN');
      await draw(p, 30);
      const nn = onScreen(p);
      await p.save();
      const file = new File([downloads.at(-1)!], 'both.zip');
      confirms = [];
      const q = new Page();
      if (image !== 'LEC') await q.open(image);
      await q.project.load(file);
      expect(q.project.last?.ok, q.project.last?.msg).toBe(true);
      return { q, lec, nn };
    };
    /** Save: the shapes of both images, each once and in its newest state */
    const both = async (p: Page, ...m: Model[]) => {
      const all = (await p.save()).flatMap((d) => d.shapes);
      const file: Model = new Map(all.map((s) => [s.id, { vertices: s.vertices, records: s.records ?? [] }]));
      expect(all.length, 'each shape once').toBe(file.size);
      expect(file).toEqual(new Map(m.flatMap((x) => [...x])));
      expect(confirms, 'no question about labels that this page has').toEqual([]);
      expect(p.asked).toBe('');
    };
    it('opens with the shapes of the image that is open, says where the others are, and shows them there', async () => {
      const { q, lec, nn } = await again('NN');
      expect(onScreen(q)).toEqual(nn);
      expect(q.told).toBe('The file also has 2 shapes on the image LEC. Open that image to see them. Saving keeps them.');
      await q.open('LEC');
      expect(onScreen(q)).toEqual(lec);
      await both(q, lec, nn);
    });
    it('opens on the first image, too', async () => {
      const { q, lec, nn } = await again('LEC');
      expect(onScreen(q)).toEqual(lec);
      expect(q.told).toContain('1 shape on the image NN.');
      await q.open('NN');
      expect(onScreen(q)).toEqual(nn);
      await both(q, lec, nn);
    });
    it.each(Object.keys(CHANGES))('keeps what was saved on both images, in turn: %s', async (what) => {
      const { q, lec, nn } = await again('NN');
      const now = { NN: nn, LEC: lec };
      for (const image of ['LEC', 'NN', 'LEC', 'NN'] as const) {
        await change(q, 'a comment', now[q.image as 'NN']);
        await both(q, lec, nn);
        await q.open(image);
        expect(onScreen(q)).toEqual(now[image]);
        if (now[image].size > 1 || what !== 'a deleted shape') await change(q, what, now[image]);
        await both(q, lec, nn);
      }
    });
    it('keeps a shape that is drawn while the labels of the image are being opened', async () => {
      const { q, lec, nn } = await again('NN');
      const opening = q.open('LEC');
      await draw(q, 50);
      await opening;
      const now = onScreen(q);
      expect(now.size).toBe(lec.size + 1);
      for (const [id, s] of lec) expect(now.get(id)).toEqual(s);
      expect(q.hook.trace.unsaved()).not.toBeNull();
      await both(q, now, nn);
    });
    it('gives up what was not saved, on the image that is left only', async () => {
      const { q, lec, nn } = await again('NN');
      await draw(q, 50);
      await q.open('LEC');
      const m = new Map(lec);
      await change(q, 'a comment', m);
      await both(q, m, nn);
      await q.open('NN');
      expect(onScreen(q)).toEqual(nn);
      await both(q, m, nn);
    });
    it('of an image that is not in it: Save asks once about all of it, and keeps both', async () => {
      const { q, lec, nn } = await again('NN');
      await q.open('YO');
      expect(onScreen(q).size).toBe(0);
      await draw(q, 30);
      const yo = onScreen(q);
      const docs = await q.save();
      expect(confirms.length).toBe(1);
      const file = new Map(docs.flatMap((d) => d.shapes).map((s) => [s.id, { vertices: s.vertices, records: s.records ?? [] }]));
      expect(file).toEqual(new Map([...lec, ...nn, ...yo]));
    });
    it('labels left out on one image are not in the file, and do not come back', async () => {
      const { q, lec, nn } = await again('NN');
      q.hook.trace.clear();
      expect((await q.save()).flatMap((d) => d.shapes.map((s) => s.id))).toEqual([...lec.keys()]);
      confirms = [];
      await q.open('LEC');
      await both(q, lec);
      await q.open('NN');
      expect(onScreen(q).size).toBe(0);
      await draw(q, 30);
      nn.clear();
      for (const [id, s] of onScreen(q)) nn.set(id, s);
      const all = (await q.save()).flatMap((d) => d.shapes.map((s) => s.id));
      expect(all.sort()).toEqual([...lec.keys(), ...nn.keys()].sort());
    });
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
