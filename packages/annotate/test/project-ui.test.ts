// The page's real "Save project" / "Load project" handlers (demo/project-ui.js, issue #22) driven with a simulated DOM and a
// stand-in for the tracing module. Issue #128: saving a loaded project keeps every label document under its own name and
// replaces only the shown one; leaving one out needs the person's OK.
import fs from 'node:fs';
import { resolveObjectURL } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installProject, type ProjectUiHook } from '@legacy/project-ui.js';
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

/**
 * The tracing module as project-ui.js sees it (demo/trace-ui.js api): a loaded document passes through export untouched,
 * edits are added on top (here: one provenance record per edit), clear() starts a new store with a new session id.
 */
class FakeTrace {
  doc = 'session-1';
  rev = 0;
  loaded: string | null = null;
  edits = 0;
  info() {
    return { grid: this.loaded || this.edits ? { level: 2 } : null, edits: (this.loaded ? 1 : 0) + this.edits, doc: this.doc };
  }
  clear() {
    this.doc += '-cleared';
    this.rev = 0;
    this.loaded = null;
    this.edits = 0;
  }
  async loadJson(text: string) {
    if (this.loaded) throw new Error('labels from a file are already loaded');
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
let project: { save: () => Promise<void>; load: (f: File) => Promise<void>; last: { ok: boolean; msg: string } | null };

beforeEach(() => {
  els = {};
  downloads = [];
  dialogs = [];
  answer = (m) => /^Load the project file/.test(m);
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
    querySelector: () => ({ addEventListener: () => {}, classList: { add: () => {}, remove: () => {} }, contains: () => false }),
  };
  current = hookWith(new FakeTrace());
  installProject({ $: el, hook: () => current, uiState: () => ({}), restore: async () => {}, banner: { log: () => {} }, assets: [] });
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
    answer = (m) => /A new view was opened/.test(m);
    expect(await save()).toEqual({ trace: await hashOf(FIRST), second: await hashOf(SECOND), 'trace-2': mine });
    answer = () => false;
    expect(await save()).toEqual({ trace: mine });
    expect(project.last?.msg).toContain('left out (you chose to)');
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
});
