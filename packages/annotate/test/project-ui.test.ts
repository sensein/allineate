// The page's real "Save project" / "Load project" handlers (demo/project-ui.js, issue #22) driven with a simulated DOM and a
// stand-in for the tracing module. Issue #128: saving a loaded project keeps every label document under its own name and
// replaces only the shown one; leaving one out needs the person's OK.
import fs from 'node:fs';
import { resolveObjectURL } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installProject, modeAfterLoad, type ProjectUi, type ProjectUiHook } from '@legacy/project-ui.js';
import { labelContentHash, parseJsonText, readProject, setMember, stringifyJsonText, writeProject } from '../src/index.js';

const FIX = (f: string) => new URL(`../../../tests/fixtures/project/${f}`, import.meta.url);
const LABELS_TEXT = fs.readFileSync(FIX('labels-small.json'), 'utf8');
/** the fixture document under another doc_id: a second, distinct label document */
const withDocId = (text: string, id: string): string => {
  const tree = parseJsonText(text);
  setMember(tree, 'doc_id', { t: 'str', v: id });
  return stringifyJsonText(tree);
};
const hashOf = (text: string) => labelContentHash(parseJsonText(text));
const FIRST = LABELS_TEXT;
const SECOND = withDocId(LABELS_TEXT, 'second-document');

/** the document of an image that stands beside the first one */
const PHOTO_ASSET = `f${'a'.repeat(64)}`;
const PHOTO = (() => {
  const d = JSON.parse(SECOND) as { volume: { asset: string } };
  d.volume.asset = PHOTO_ASSET;
  return JSON.stringify(d);
})();

/**
 * The tracing module as project-ui.js sees it (demo/trace-ui.js api): a loaded document passes through export untouched,
 * edits are added on top (here: one provenance record per edit), clear() starts a new store with a new session id.
 */
class FakeTrace {
  doc = 'session-1';
  rev = 0;
  loaded: string | null = null;
  edits = 0;
  /** an image beside the first one (#461): whether it is there, and the document of its shapes */
  stands = false;
  photo: string | null = null;
  async loadBeside(_asset: string, text: string) {
    this.photo = text;
    this.rev++;
    return 1;
  }
  async exportAll() {
    const first = this.loaded || this.edits ? await this.exportJson() : FIRST;
    return [{ asset: null, role: null, text: first }, ...(this.photo ? [{ asset: PHOTO_ASSET, role: 'photo', text: this.photo }] : [])];
  }
  info() {
    const own = (this.loaded ? 1 : 0) + this.edits;
    const grid = own || this.photo ? { level: 2 } : null;
    const beside = this.stands ? [{ asset: PHOTO_ASSET, role: 'photo', edits: this.photo ? 1 : 0 }] : [];
    return { grid, edits: own + (this.photo ? 1 : 0), own, beside, doc: this.doc };
  }
  clear() {
    this.doc += '-cleared';
    this.rev = 0;
    this.loaded = null;
    this.edits = 0;
    this.photo = null;
  }
  unsaved() {
    return null;
  }
  async isOf() {
    return true;
  }
  async loadFile(f: File) {
    return this.loadJson(await f.text());
  }
  /** `replace`: in place of the labels on screen (a project file, #526) */
  async loadJson(text: string, replace = false) {
    if (refuse) throw new Error('these labels belong to another volume');
    if (this.loaded && !replace) throw new Error('labels from a file are already loaded');
    if (replace) this.clear();
    this.loaded = text;
    this.rev++;
    return { blocks: 1, outlines: 0 };
  }
  paint() {
    this.edits++;
    this.rev++;
  }
  async exportJson(): Promise<string> {
    if (!this.loaded && !this.edits) throw new Error('nothing traced yet');
    if (!this.edits) return this.loaded!;
    const d = JSON.parse(this.loaded ?? FIRST) as { provenance: { id: number }[] };
    const top = Math.max(0, ...d.provenance.map((p) => p.id));
    for (let i = 1; i <= this.edits; i++)
      d.provenance.push({
        id: top + i,
        source: 'human',
        date: '2026-12-19T00:00:00Z',
        annotator: 'annotator-a',
        tool: 'allineate.trace',
      } as never);
    return JSON.stringify(d);
  }
}
const hookWith = (trace: FakeTrace): ProjectUiHook => ({ ready: true, viewState: () => ({ layers: [] }), trace });

type El = {
  textContent: string;
  style: { color: string };
  checked: boolean;
  value: string;
  disabled: boolean;
  open: boolean;
  files: File[];
};
const g = globalThis as unknown as Record<string, unknown>;
let els: Record<string, El>;
let downloads: Promise<Uint8Array>[];
let dialogs: string[];
let answer: (msg: string) => boolean;
let current: ProjectUiHook;
let project: ProjectUi;
/** listeners project-ui.js put on the document (drag and drop), and the class names it put on the body */
let docListeners: Record<string, (e: unknown) => void>;
let bodyClasses: Set<string>;
/** the frame of the image: the listeners in it, and an event on it goes on to the document */
let frame: ReturnType<typeof newFrame>;
const newFrame = () => {
  const inside: Record<string, (e: unknown) => void> = {};
  const f = {
    tagName: 'IFRAME',
    inside,
    contentWindow: { addEventListener: (type: string, h: (e: unknown) => void) => void (inside[type] = h) },
    dispatchEvent: (e: { type: string }) => docListeners[e.type]!(Object.assign(e, { target: f })),
  };
  return f;
};
/** the modes UI as project-ui.js drives it: the modes it was asked to show */
let modesAsked: string[];
let withModes: boolean;
/** what the page showed on the image, and the label documents it was asked about before a save */
let shown: string[];
let close: () => void;
let asked: string[][];
let mayNames: boolean;
/** pairs are marked to align two images, and what the page said on the image */
let marking: boolean;
let told: string[];
/** code for the Python editor that a load offered to the review panel (shell.js) */
let offered: { code: string; source: string }[];
/** the labels of the next file cannot be opened */
let refuse: boolean;

beforeEach(() => {
  els = {};
  downloads = [];
  dialogs = [];
  answer = (m) => /^Load the project file/.test(m);
  docListeners = {};
  bodyClasses = new Set();
  modesAsked = [];
  withModes = true;
  marking = false;
  told = [];
  offered = [];
  refuse = false;
  shown = [];
  asked = [];
  mayNames = true;
  const el = (id: string): El =>
    (els[id] ??= { textContent: '', style: { color: '' }, checked: false, value: '', disabled: false, open: false, files: [] });
  el('proj-names').checked = true;
  el('proj-code').checked = true;
  el('trace-annotator').value = 'annotator-a';
  g.location = { href: 'http://127.0.0.1/index.html' };
  g.window = {
    confirm: (m: string) => {
      dialogs.push(m);
      return answer(m);
    },
  };
  g.document = {
    createElement: () => ({
      href: '',
      download: '',
      click(this: { href: string }) {
        const blob = resolveObjectURL(this.href);
        if (blob) downloads.push(blob.arrayBuffer().then((b) => new Uint8Array(b)));
      },
    }),
    addEventListener: (type: string, f: (e: unknown) => void) => {
      docListeners[type] = f;
    },
    body: { classList: { toggle: (c: string, on: boolean) => (on ? bodyClasses.add(c) : bodyClasses.delete(c)) } },
  };
  frame = newFrame();
  current = hookWith(new FakeTrace());
  installProject({
    $: (id: string) => (id === 'ng' ? frame : el(id)),
    hook: () => current,
    uiState: () => ({}),
    restore: async () => {},
    sayNames: async (texts: string[]) => {
      asked.push(texts);
      return mayNames;
    },
    failed: (text, read) => {
      shown.push(text);
      close = read;
    },
    banner: { log: () => {} },
    assets: [],
    offerEditorCode: (code: string, source: string) => offered.push({ code, source }),
    modes: () =>
      withModes
        ? {
            get mode() {
              return modesAsked.at(-1) ?? 'explore';
            },
            setMode: (m: string) => modesAsked.push(m),
          }
        : null,
    marking: () => marking,
    tell: (t: string) => told.push(t),
  });
  project = (g.window as { __project: typeof project }).__project;
});
afterEach(() => {
  for (const k of ['window', 'document', 'location']) delete g[k];
});

/** a project file (no view) with these label documents */
async function file(labels: { name: string; text: string }[]): Promise<File> {
  const { bytes } = await writeProject({ ng: { layers: [] }, labels, created: '2026-12-19T00:00:00Z' });
  return new File([bytes as Uint8Array<ArrayBuffer>], 'two-documents.allineate.zip', { type: 'application/zip' });
}
/** click "Save project"; the downloaded file's label documents: name -> content hash */
async function save(): Promise<Record<string, string>> {
  const n = downloads.length;
  await project.save();
  expect(project.last?.ok, project.last?.msg).toBe(true);
  expect(downloads.length).toBe(n + 1);
  const p = await readProject(await downloads[n]!);
  return Object.fromEntries(await Promise.all(p.labels.map(async (l) => [l.name, await hashOf(l.text)] as const)));
}
const trace = () => current.trace as unknown as FakeTrace;

describe('project file in the page: saving a loaded project keeps every label document (#128)', () => {
  for (const [shown, other] of [
    ['trace', 'second'],
    ['first', 'second'],
  ] as const) {
    it(`two documents "${shown}" and "${other}": a save without edits keeps both, byte for byte`, async () => {
      await project.load(
        await file([
          { name: other, text: SECOND },
          { name: shown, text: FIRST },
        ]),
      );
      expect(project.last?.ok, project.last?.msg).toBe(true);
      // "trace" is shown when there is one, else the first document
      expect(await hashOf(trace().loaded!)).toBe(await hashOf(shown === 'trace' ? FIRST : SECOND));
      expect(project.last?.msg).toMatch(/1 more label document\(s\) .* saving keeps them/);
      const saved = await save();
      expect(Object.keys(saved).sort()).toEqual([other, shown].sort());
      expect(saved[shown]).toBe(await hashOf(FIRST));
      expect(saved[other]).toBe(await hashOf(SECOND));
      expect(project.last?.msg).toMatch(/Label documents: .*\(as loaded\)/);
    });

    it(`two documents "${shown}" and "${other}": an edit replaces only the shown one, under its own name`, async () => {
      await project.load(
        await file([
          { name: shown, text: FIRST },
          { name: other, text: SECOND },
        ]),
      );
      trace().paint();
      const saved = await save();
      expect(Object.keys(saved).sort()).toEqual([other, shown].sort());
      expect(saved[shown]).not.toBe(await hashOf(FIRST));
      expect(saved[shown]).toBe(await hashOf(await trace().exportJson()));
      expect(saved[other]).toBe(await hashOf(SECOND));
      expect(project.last?.msg).toContain(`"${shown}" (with your changes)`);
      expect(dialogs.filter((d) => !/^Load the project file/.test(d))).toEqual([]);
    });
  }

  it('an image beside the first one: its document comes in when the image is there, and is asked about when it was emptied (#461)', async () => {
    const all = { trace: await hashOf(FIRST), 'trace-photo': await hashOf(PHOTO) };
    await project.load(
      await file([
        { name: 'trace', text: FIRST },
        { name: 'trace-photo', text: PHOTO },
      ]),
    );
    const open = (window as unknown as { __project: { openBeside(h: unknown): Promise<void> } }).__project.openBeside;
    expect(trace().photo).toBe(null);
    trace().stands = true;
    await open(current);
    expect(trace().photo).toBe(PHOTO);
    expect(await save()).toEqual(all);
    trace().paint();
    expect(await save()).toEqual({ ...all, trace: await hashOf(await trace().exportJson()) });
    trace().photo = null;
    trace().rev++;
    answer = () => false;
    expect(Object.keys(await save())).toEqual(['trace', 'trace-photo']);
    expect(dialogs.at(-1)).toMatch(/The labels "trace-photo" .* were cleared in this view/);
    trace().rev++;
    trace().photo = null;
    await open(current); // it stayed in the file, so it is there again
    expect(trace().photo).toBe(PHOTO);
    trace().photo = null;
    trace().rev++;
    answer = () => true;
    expect(Object.keys(await save())).toEqual(['trace']);
    const asked = dialogs.length;
    trace().paint();
    expect(Object.keys(await save())).toEqual(['trace']); // it does not come back
    trace().photo = PHOTO;
    trace().rev++;
    expect(await save()).toMatchObject({ 'trace-photo': all['trace-photo'] }); // drawn on again: under the name that it had
    expect(dialogs.length).toBe(asked);
  });

  it('shapes only on an image beside the first one: the file also says what the first image is (#461)', async () => {
    Object.assign(trace(), { stands: true, photo: PHOTO });
    expect(await save()).toEqual({ trace: await hashOf(FIRST), 'trace-photo': await hashOf(PHOTO) });
  });

  it('labels cleared after loading: asks; OK leaves the shown document out, Cancel keeps it as loaded', async () => {
    await project.load(
      await file([
        { name: 'trace', text: FIRST },
        { name: 'second', text: SECOND },
      ]),
    );
    trace().clear();
    answer = (m) => /were cleared in this view/.test(m);
    expect(await save()).toEqual({ second: await hashOf(SECOND) });
    answer = () => false;
    expect(await save()).toEqual({ trace: await hashOf(FIRST), second: await hashOf(SECOND) });
    expect(dialogs.filter((d) => /were cleared in this view/.test(d))).toHaveLength(2);
  });

  it('a new view opened after loading: asks; OK keeps the documents and adds this view as a new name, Cancel saves this view only', async () => {
    await project.load(
      await file([
        { name: 'trace', text: FIRST },
        { name: 'second', text: SECOND },
      ]),
    );
    current = hookWith(new FakeTrace());
    trace().paint();
    const mine = await hashOf(await trace().exportJson());
    const all = { trace: await hashOf(FIRST), second: await hashOf(SECOND), 'trace-2': mine };
    answer = () => false;
    expect(await save()).toEqual({ trace: mine });
    expect(project.last?.msg).toContain('2 document(s) of two-documents.allineate.zip left out (you chose to)');
    answer = (m) => /A new view was opened/.test(m);
    expect(await save()).toEqual(all); // asked again: the last file was without them
    expect(questions()).toHaveLength(2);
    expect(await save()).toEqual(all); // they are kept from now on, and nothing is asked
    expect(questions()).toHaveLength(2);
  });

  // the shapes of an image come back with its project, as saved-shapes.ts does it
  const another = () => {
    current = hookWith(new FakeTrace());
    trace().paint();
    return current;
  };
  const backTo = (h: ProjectUiHook) => {
    const p = project.shownIn(h)!;
    current = hookWith(h.trace as unknown as FakeTrace);
    project.follow(current, p);
  };
  const questions = () => dialogs.filter((d) => /A new view was opened/.test(d));
  const start = async () => {
    await project.load(await file([{ name: 'trace', text: FIRST }]));
    answer = (m) => /A new view was opened/.test(m);
    return current;
  };

  it('shapes saved on other images stay in the project: a save back on the first image has all of them (#587)', async () => {
    const a = await start();
    const b = another();
    const two = await save();
    expect(Object.keys(two)).toEqual(['trace', 'trace-2']);
    backTo(a);
    expect(await save()).toEqual(two);
    const c = another();
    trace().paint();
    const three = await save();
    expect(Object.keys(three)).toEqual(['trace', 'trace-2', 'trace-3']);
    expect(questions()).toHaveLength(2);
    for (const h of [a, b, c]) {
      backTo(h);
      expect(await save()).toEqual(three);
    }
    backTo(b);
    trace().paint();
    const more = await save();
    expect(more).toEqual({ ...three, 'trace-2': await hashOf(await trace().exportJson()) });
    backTo(a);
    expect(await save()).toEqual(more);
    expect(questions()).toHaveLength(2);
  });

  it('... also when the file of the other image was made without them, or was a label file; that image asks again (#587)', async () => {
    for (const label of [false, true]) {
      dialogs = [];
      const a = await start();
      const b = another();
      const mine = await hashOf(await trace().exportJson());
      answer = () => false;
      if (label) (await project.labelFile(b)).written();
      else expect(await save()).toEqual({ trace: mine });
      backTo(a);
      expect(await save()).toEqual({ trace: await hashOf(FIRST), 'trace-2': mine });
      const n = questions().length;
      backTo(b);
      expect(await save()).toEqual({ trace: mine });
      expect(questions()).toHaveLength(n + 1);
      answer = (m) => /^Load the project file/.test(m);
    }
  });

  it('shapes that were cleared and left out of the file do not come back under the name of others (#587)', async () => {
    const a = await start();
    trace().clear();
    answer = (m) => /were cleared in this view|A new view was opened/.test(m);
    expect(await save()).toEqual({});
    const b = another();
    expect(Object.keys(await save())).toEqual(['trace']);
    backTo(a);
    trace().paint();
    const both = await save();
    expect(Object.keys(both).sort()).toEqual(['trace', 'trace-2']);
    expect(both['trace-2']).toBe(await hashOf(await (b.trace as unknown as FakeTrace).exportJson()));
  });

  it('a project loaded next replaces the documents kept from the first one', async () => {
    await project.load(
      await file([
        { name: 'trace', text: FIRST },
        { name: 'second', text: SECOND },
      ]),
    );
    trace().clear();
    await project.load(await file([{ name: 'only', text: SECOND }]));
    expect(await save()).toEqual({ only: await hashOf(SECOND) });
  });

  it('without a loaded project, the traced labels are saved as "trace"', async () => {
    trace().paint();
    expect(Object.keys(await save())).toEqual(['trace']);
  });

  it('pairs that are marked to align two images are not in the file, and that is said while they are marked', async () => {
    const said = 'The marked pairs are not in the file until you press Done.';
    trace().paint();
    await save();
    expect(project.last?.msg).not.toContain('marked pairs');
    expect(told).toEqual([]);
    marking = true;
    await save();
    expect(project.last?.msg).toContain(said);
    expect(told).toEqual([said]);
  });
});

describe('project file in the modes UI', () => {
  /** a drag event as the browser gives it: files, over an element with this tag (and input type) */
  const dragEvent = (f: File | null, tagName = 'DIV', type = '') => {
    const e = {
      dataTransfer: { types: f ? ['Files'] : ['text/plain'], files: f ? [f] : [], dropEffect: '' },
      target: { tagName, type },
      relatedTarget: null,
      prevented: false,
      preventDefault() {
        e.prevented = true;
      },
    };
    return e;
  };
  const settle = async () => {
    for (let i = 0; i < 200 && (project.busy || !project.last); i++) await new Promise((r) => setTimeout(r, 5));
  };

  it('a file dropped anywhere on the page loads, with the page outlined while it is dragged over', async () => {
    const over = dragEvent(await file([{ name: 'trace', text: FIRST }]));
    docListeners.dragover!(over);
    expect(over.prevented).toBe(true);
    expect(bodyClasses.has('proj-drop')).toBe(true);
    const drop = dragEvent(over.dataTransfer.files[0]!);
    docListeners.drop!(drop);
    expect(drop.prevented).toBe(true);
    expect(bodyClasses.has('proj-drop')).toBe(false);
    await settle();
    expect(project.last?.ok, project.last?.msg).toBe(true);
    expect(project.last?.msg).toMatch(/^loaded two-documents\.allineate\.zip/);
    expect(await hashOf(trace().loaded!)).toBe(await hashOf(FIRST));
  });

  it('a file dropped on the image is handed to the page, in the frame of a later view too; other drags stay with the viewer (#402)', async () => {
    g.DragEvent = class {
      relatedTarget = null;
      constructor(type: string, init: object) {
        Object.assign(this, init, { type, preventDefault: () => {} });
      }
    };
    for (const later of [false, true]) {
      if (later) docListeners.load!({ target: (frame = newFrame()) });
      const inFrame = (type: string, f: File | null) => {
        const e = {
          ...dragEvent(f),
          type,
          stopped: false,
          preventDefault: () => (e.prevented = true),
          stopPropagation: () => (e.stopped = true),
        };
        frame.inside[type]!(e);
        return [e.prevented, e.stopped];
      };
      expect(inFrame('dragover', null)).toEqual([false, false]);
      expect(bodyClasses.has('proj-drop')).toBe(false);
      const f = await file([{ name: 'trace', text: FIRST }]);
      expect(inFrame('dragover', f)).toEqual([true, true]);
      expect(bodyClasses.has('proj-drop')).toBe(true);
      expect(inFrame('drop', f)).toEqual([true, true]);
      expect(bodyClasses.has('proj-drop')).toBe(false);
      await settle();
      expect(project.last?.ok, project.last?.msg).toBe(true);
      expect(await hashOf(trace().loaded!)).toBe(await hashOf(FIRST));
      trace().clear();
    }
    delete g.DragEvent;
  });

  it('a drag that leaves the window is over, and one that ends without a word after a second', async () => {
    vi.useFakeTimers();
    try {
      docListeners.dragover!(dragEvent(new File([''], 'a.json')));
      vi.advanceTimersByTime(900);
      docListeners.dragover!(dragEvent(new File([''], 'a.json')));
      vi.advanceTimersByTime(900);
      expect(bodyClasses.has('proj-drop')).toBe(true);
      vi.advanceTimersByTime(200);
      expect(bodyClasses.has('proj-drop')).toBe(false);
      docListeners.dragover!(dragEvent(new File([''], 'a.json')));
      docListeners.dragleave!(dragEvent(null)); // out of the window
      expect(bodyClasses.has('proj-drop')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a drop on a file input (Load labels, a review queue) or of text is left alone', async () => {
    const f = await file([{ name: 'trace', text: FIRST }]);
    for (const e of [dragEvent(f, 'INPUT', 'file'), dragEvent(null)]) {
      docListeners.dragover!(e);
      docListeners.drop!(e);
      expect(e.prevented).toBe(false);
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(project.last).toBeNull();
    expect(trace().loaded).toBeNull();
  });

  it('a loaded project opens in Review if it was saved there, else in Annotate', async () => {
    expect(modeAfterLoad({ app: 'review' })).toBe('review');
    expect(modeAfterLoad({ app: 'workbench' })).toBe('annotate'); // nobody lands there without having asked (#450)
    expect(modeAfterLoad({ app: 'explore' })).toBe('annotate');
    expect(modeAfterLoad({})).toBe('annotate');
    expect(modeAfterLoad({ app: 'nonsense' })).toBe('annotate');
    for (const app of ['annotate', 'review', 'workbench']) expect(modeAfterLoad({ app }, 'workbench')).toBe('workbench'); // no way back there
    const order: string[] = [];
    const t = trace();
    const loadJson = t.loadJson.bind(t);
    t.loadJson = async (text: string, replace?: boolean) => {
      order.push(`labels in ${modesAsked.at(-1) ?? 'explore'}`);
      return loadJson(text, replace);
    };
    await project.load(await file([{ name: 'trace', text: FIRST }]));
    expect(modesAsked).toEqual(['annotate']); // asked once: the mode shown is not asked again
    // a file with a view gets its mode first, so the new viewer has that mode's layout. Without a view the page stays as it
    // is until the labels are there (#526): the mode comes after them. The labels do not depend on the mode, which sets the
    // layout, the tools and the panels
    expect(order).toEqual(['labels in explore']);
    withModes = false; // the page without the modes UI: nothing to switch
    trace().clear();
    await project.load(await file([{ name: 'trace', text: FIRST }]));
    expect(project.last?.ok, project.last?.msg).toBe(true);
    expect(modesAsked).toEqual(['annotate']);
    withModes = true; // labels that cannot be opened leave the mode as it was, as they leave the shapes (#526)
    modesAsked = ['review'];
    refuse = true;
    await project.load(await file([{ name: 'trace', text: FIRST }]));
    expect(project.last?.ok).toBe(false);
    expect(project.last?.msg).toMatch(/another volume\. The shapes on screen are as they were/);
    expect(modesAsked).toEqual(['review']);
  });
  it('code for the Python editor waits in the review panel: no prompt, and the editor is not touched (#67)', async () => {
    const code = 'print("from the file")\n';
    const { bytes } = await writeProject({
      ng: { layers: [] },
      labels: [{ name: 'trace', text: FIRST }],
      editorCode: code,
      created: '2026-12-19T00:00:00Z',
    });
    await project.load(new File([bytes as Uint8Array<ArrayBuffer>], 'with-code.allineate.zip', { type: 'application/zip' }));
    expect(project.last?.ok, project.last?.msg).toBe(true);
    expect(offered).toEqual([{ code, source: 'the project file with-code.allineate.zip' }]);
    expect(dialogs.filter((d) => !/^Load the project file/.test(d))).toEqual([]);
    expect(els.pycode?.value ?? '').toBe('');
    expect(modesAsked).toEqual(['annotate']); // Workbench comes when the person puts the code in the editor (shell.js)
  });
});

describe('a label file at each way in (#357)', () => {
  it('"Load labels" says what is wrong as a project file does, and a load that works clears it', async () => {
    trace().loadFile = async () => {
      throw new Error('labels[file]: made with an earlier version of the label format (1.3.0)');
    };
    await project.loadLabels(new File([FIRST], 'old.json'));
    expect(project.last?.ok).toBe(false);
    expect(shown.at(-1)).toBe('The file was not opened: labels[file]: made with an earlier version of the label format (1.3.0).');
    trace().loadFile = async (f: File) => trace().loadJson(await f.text());
    await project.loadLabels(new File([FIRST], 'labels.json'));
    expect(project.last?.msg).toBe('loaded labels from labels.json: 1 label blocks, 0 outlines');
    expect(shown.at(-1)).toBe('');
  });
  it('a file dropped in Review is taken when it is a label or project file, and a review set is left to Review', async () => {
    expect(await project.takes(new File([JSON.stringify({ schema: 'allineate.review-set', schema_version: '9.0.0' })], 'set.json'))).toBe(
      false,
    );
    expect(await project.takes(new File(['{"schema": '], 'broken.json'))).toBe(false);
    expect(await project.takes(new File([FIRST], 'labels.json'))).toBe(true);
    for (let i = 0; i < 200 && (project.busy || !project.last); i++) await new Promise((r) => setTimeout(r, 5));
    expect(project.last?.msg).toBe('loaded labels from labels.json: 1 label blocks, 0 outlines');
    expect(await hashOf(trace().loaded!)).toBe(await hashOf(FIRST));
  });
});

describe('what a person sees of a save', () => {
  it('shows on the image that it failed, and why, until one works', async () => {
    trace().paint();
    trace().exportJson = async () => {
      throw new Error('KeyError: 0');
    };
    await project.save();
    expect(project.last).toEqual({ ok: false, msg: 'KeyError: 0' });
    expect(shown.at(-1)).toBe('The file was not saved: KeyError: 0.');
    expect(downloads).toHaveLength(0);
    trace().exportJson = async () => FIRST;
    mayNames = false;
    await project.save(); // not saved: the person said no
    expect(shown.at(-1)).toBe('The file was not saved: KeyError: 0.');
    mayNames = true;
    await save();
    expect(shown.at(-1)).toBe('');
  });
  it('a file that cannot be opened is said next to a save that failed, until the person has read both', async () => {
    trace().paint();
    trace().exportJson = async () => {
      throw new Error('no room');
    };
    await project.save();
    await project.load(new File([new Uint8Array(10)], 'other.zip'));
    expect(shown.at(-1)).toMatch(/^The file was not saved: no room\. The file was not opened: /);
    trace().exportJson = async () => FIRST;
    await project.load(new File([FIRST], 'labels.json'));
    expect(project.last?.msg).toMatch(/^loaded labels/);
    expect(shown.at(-1)).toBe('The file was not saved: no room.'); // the work is still in no file
    await project.load(new File([new Uint8Array(10)], 'other.zip'));
    close();
    mayNames = false;
    await project.save();
    expect(shown.at(-1)).toBe('');
  });
  it('shows a file that cannot be opened, cut and with its invisible characters shown', async () => {
    await project.load(new File([new Uint8Array(10)], `${'x'.repeat(400)}\u202e.zip`));
    expect(project.last?.ok).toBe(false);
    expect(shown.at(-1)).toMatch(/^The file was not opened: /);
    expect(shown.at(-1)!.length).toBeLessThan(340);
    expect(shown.at(-1)).not.toContain('\u202e');
  });
  it('asks before names typed for shapes go into the file, about every document in it, and saves nothing when the answer is no', async () => {
    await project.load(
      await file([
        { name: 'trace', text: FIRST },
        { name: 'second', text: SECOND },
      ]),
    );
    mayNames = false;
    await project.save();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toHaveLength(2);
    expect(downloads).toHaveLength(0);
    expect(project.last).toEqual({ ok: true, msg: 'not saved' });
    mayNames = true;
    expect(Object.keys(await save()).sort()).toEqual(['second', 'trace']);
  });
});
