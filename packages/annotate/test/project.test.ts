import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  decodeParams,
  encodeParams,
  registryMap,
  sanitizeState,
  splitSegId,
  volumeIdOf,
  type LayerSpec,
  type RunModelEntry,
  type ViewState,
} from '@allineate/core';
import { describe, expect, it } from 'vitest';
import {
  act,
  edited as historyEdit,
  PROJECT_LIMITS,
  PROJECT_VERSION,
  readAnnotateSettings,
  reviewErrors,
  buildProject,
  checkLabelFile,
  checkLabelFileSize,
  labelDocBytes,
  describeProject,
  shapeCodes,
  isShapeCode,
  readProject,
  readZip,
  resolveView,
  sniffProject,
  LABELS_OLDEST,
  LABELS_VERSION,
  parseVersion,
  validateLabelDoc,
  validateManifest,
  writeProject,
  writeZip,
  parseJsonText,
  stringifyJsonText,
  canonicalJsonText,
  labelContentHash,
  labelVersionHolds,
  member,
  setMember,
  sha256Hex,
  toJsonNode,
  ANONYMIZED_MESSAGE,
  REREAD_AUTHOR,
  SET_NAME_MAX,
  shownText,
  hasNames,
  isTracedShape,
  keptIdentifiers,
  summarizeLabels,
  withoutPageToken,
  type JsonNode,
  type LabelDocJson,
  type ProjectInput,
  type ProjectLimits,
  type ProjectManifest,
} from '../src/index.js';
import { schemaErrors } from './jsonschema-lite.js';

// Fixtures: tests/fixtures/project (scripts/make_project_fixtures.py writes all but the ts-*.allineate.zip files,
// which this file writes with UPDATE_PROJECT_FIXTURES=1 and the Python tests read).
const FIX = (f: string) => new URL(`../../../tests/fixtures/project/${f}`, import.meta.url);
const readJson = <T>(f: string): T => JSON.parse(fs.readFileSync(FIX(f), 'utf8')) as T;
const readBytes = (f: string) => new Uint8Array(fs.readFileSync(FIX(f)));
const LABELS = readJson<LabelDocJson>('labels-small.json');
const LABELS_TEXT = fs.readFileSync(FIX('labels-small.json'), 'utf8');
const NG = readJson<ViewState>('ng-state.json');
const UI = readJson<Record<string, unknown>>('ui.json');
const REVIEW = readJson<Record<string, unknown>>('review.json');
const SCHEMA = JSON.parse(fs.readFileSync(new URL('../schema/project-1.schema.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const ASSETS = JSON.parse(fs.readFileSync(new URL('../../../packages/app/site/assets.json', import.meta.url), 'utf8')) as {
  zarr: string;
}[];
const CREATED = '2026-12-16T12:00:00Z';
const EDITOR = "print('editor code: never run on load')\n";

const input = (over: Partial<ProjectInput> = {}): ProjectInput => ({
  ng: NG,
  ui: UI,
  labels: [{ name: 'trace', text: LABELS_TEXT }],
  editorCode: EDITOR,
  createdBy: 'annotator-a',
  created: CREATED,
  app: { name: 'make_project_fixtures.py' },
  ...over,
});
const urlOf = (l: LayerSpec): string => {
  const s = l.source as unknown;
  return typeof s === 'string' ? s : (s as { url: string }).url;
};
const paramsOfUrl = (u: string) => decodeParams<Record<string, unknown>>(splitSegId(volumeIdOf(u)!.id).id);
const layer = (ng: ViewState, name: string) => (ng.layers ?? []).find((l) => l.name === name);
const origParams = (name: string) => paramsOfUrl(urlOf(layer(NG, name)!));
const PY = 'py: probe';
/** a page token (issue #73): the volume URLs of a Neuroglancer page carry the token of that page */
const TOKEN = '0123456789abcdef0123456789abcdef';
/** the view as a page with page tokens has it: every virtual volume URL under `virtual/<token>/` */
const withTokens = (ng: ViewState): ViewState =>
  JSON.parse(JSON.stringify(ng).replace(/\/virtual\/(slab|seg)\//g, `/virtual/${TOKEN}/$1/`)) as ViewState;
const HREG = 'allineate regions (hierarchical): depth bands / white matter'; // of a model that the page no longer has (#646)
const GONE = (kind: string) => `run parameters refused: this page does not have the model that made it ("${kind}")`;
async function rezip(bytes: Uint8Array, edit: (files: Map<string, Uint8Array>) => void): Promise<Uint8Array> {
  const files = await readZip(bytes);
  edit(files);
  return writeZip([...files].map(([name, data]) => ({ name, data })));
}
const docs = (p: { labels: { name: string; doc: LabelDocJson }[] }) => p.labels.map(({ name, doc }) => ({ name, doc }));
/** allineate.labels.verify_version, for the JSON text of a label document (chunks inline). */
async function versionHolds(text: string): Promise<boolean> {
  type V = { number: number; content_hash: string; parent: string | null };
  const d = JSON.parse(text) as { version?: V | null; history?: V[] };
  if (!d.version) return false;
  const all = parseJsonText(text) as Extract<ReturnType<typeof parseJsonText>, { t: 'obj' }>;
  const content = { t: 'obj' as const, e: all.e.filter(([k]) => k !== 'version' && k !== 'history') };
  if ((await sha256Hex(canonicalJsonText(content))) !== d.version.content_hash) return false;
  const chain = [...(d.history ?? []), d.version];
  return chain.every((v, i) => (i ? v.parent === chain[i - 1]!.content_hash && v.number === chain[i - 1]!.number + 1 : v.parent === null));
}
const json = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b)) as Record<string, unknown>;
const bytesOf = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

describe('project file: build', () => {
  it('splits the view: tracing layers out, model runs out of the segmentation layers, Python code into its own entry', async () => {
    const { manifest: m, entries, report } = await buildProject(input({ assets: ASSETS, dandiset: '000108' }));
    expect(validateManifest(m)).toEqual([]);
    expect(schemaErrors(SCHEMA, m)).toEqual([]);
    const names = (m.view.neuroglancer.layers ?? []).map((l) => l.name);
    expect(names).toEqual(['YO slab (2 strips, stitched)', HREG, PY, 'trace outlines', 'allineate detections']);
    expect(
      (layer(m.view.neuroglancer, 'trace outlines') as unknown as { annotations: { id: string }[] }).annotations.map((a) => a.id),
    ).toEqual(['userpoly1']);
    expect(urlOf(layer(m.view.neuroglancer, HREG)!)).toBe('run:0');
    expect(urlOf(layer(m.view.neuroglancer, PY)!)).toBe('run:1');
    expect((layer(m.view.neuroglancer, PY)!.source as { transform?: unknown }).transform).toBeTruthy();
    expect(m.model_runs.map((r) => [r.layer, r.params.kind, !!r.code])).toEqual([
      [HREG, 'hregions', false],
      [PY, 'py', true],
    ]);
    expect(JSON.stringify(m)).not.toContain('ng.segmentation'); // no code anywhere in the manifest
    const code = entries.find((e) => e.name === m.model_runs[1]!.code!.entry)!;
    expect(new TextDecoder().decode(code.data)).toBe(origParams(PY).code);
    expect(m.editor_code!.entry).toBe('code/editor.py');
    expect(m.sources.map((s) => [s.zarr, s.stain, s.chunk, s.dandiset])).toEqual([
      ['209597b8-a433-4411-8697-ec99138fc7f6', 'YO', 1, '000108'],
      ['52cc05ca-d4af-4ca5-a25a-1ae7abdae442', 'YO', 2, '000108'],
    ]);
    expect(entries[0]!.name).toBe('project.json');
    expect(entries.filter((e) => e.name.startsWith('labels/trace/chunks/')).length).toBe(17);
    expect(report).toMatchObject({ runs: 2, pythonRuns: 1, strippedLayers: [], editorCode: true, names: true });
    expect(report.contains.join('; ')).toMatch(/Python code \(1 layer, editor\).*names/);
  });

  it('holds the Python code that drafted shapes once, by its SHA-256, as a run that nothing starts (#450)', async () => {
    const code = 'print("drafted")\n';
    const sha = createHash('sha256').update(code).digest('hex');
    const other = 'f'.repeat(64);
    const doc = JSON.parse(LABELS_TEXT) as LabelDocJson;
    const shape = (id: string, run: unknown) => ({ ...structuredClone(doc.annotations![0]!), id, properties: { params: { run } } });
    const run = { model: 'python', code_sha256: sha };
    doc.annotations = [
      shape('a', run),
      shape('b', run),
      shape('c', { model: 'python', code_sha256: other }),
      shape('d', { model: 'x', code_sha256: 'no' }),
    ];
    const save = (over: Partial<ProjectInput> = {}) =>
      writeProject(
        input({ labels: [{ name: 'trace', doc }], codeOf: (s) => (s === sha ? code : s === other ? 'not that code' : null), ...over }),
      );
    const { bytes, manifest: m, report } = await save({ editorCode: null });
    expect(validateManifest(m)).toEqual([]);
    expect(schemaErrors(SCHEMA, m)).toEqual([]);
    const own = m.model_runs.filter(isShapeCode);
    expect(own.map((r) => [r.layer, r.params.code_sha256, r.code!.sha256])).toEqual([[null, sha, sha]]);
    expect(report.contains.join('; ')).toMatch(
      /the Python code that drafted shapes \(1\); not the Python code that drafted some shapes \(1\): this browser does not have it/,
    );
    const p = await readProject(bytes);
    expect(p.code.get(own[0]!.code!.entry)).toBe(code);
    expect(describeProject(p).join('\n')).toMatch(/drafted shapes \(1\): never run on load[^]*2 model runs/);
    expect(shapeCodes(p)).toEqual({ codes: [[sha, code]], others: 0 });
    // other code under the name of the first, and code that no shape names, are not taken for it
    const runs = p.manifest.model_runs;
    const mine = runs.find(isShapeCode)!;
    const text = 'print("other")\n';
    const sha2 = createHash('sha256').update(text).digest('hex');
    const swapped = { ...mine, code: { ...mine.code!, entry: 'code/b.py', sha256: sha2 } };
    const extra = { ...swapped, params: { ...mine.params, code_sha256: sha2 } };
    const code2 = new Map([...p.code, ['code/b.py', text]]);
    const changed = { ...p, code: code2, manifest: { ...p.manifest, model_runs: [...runs.filter((r) => r !== mine), swapped, extra] } };
    expect(shapeCodes(changed)).toEqual({ codes: [], others: 2 });
    expect(describeProject(changed).join('\n')).toMatch(/other Python code that no shape of the file names \(2\): not used/);
    const without = await save({ includeCode: false });
    expect(without.manifest.model_runs.filter(isShapeCode)).toEqual([]);
    expect(without.report.contains.join('; ')).toMatch(/not the Python code that drafted some shapes \(2\): left out/);
  });

  it('leaves code and names out when asked: Python layers dropped, their runs marked, annotators anonymous', async () => {
    const { bytes, manifest: m, report } = await writeProject(input({ includeCode: false, includeNames: false }));
    expect(validateManifest(m)).toEqual([]);
    expect(schemaErrors(SCHEMA, m)).toEqual([]);
    expect(layer(m.view.neuroglancer, PY)).toBeUndefined();
    expect(m.model_runs[1]).toMatchObject({ layer: null, code: null, code_stripped: true, params: { kind: 'py' } });
    expect(m.editor_code).toBeNull();
    expect(m.created_by).toBeNull();
    expect(report).toMatchObject({ strippedLayers: [PY], pythonRuns: 0, editorCode: false, names: false });
    const p = await readProject(bytes);
    expect([...p.code.keys()]).toEqual([]);
    expect(p.labels[0]!.doc.provenance.map((x) => x.annotator).filter(Boolean)).toEqual(['anonymous']);
    expect(p.labels[0]!.doc.version!.author).toBe('anonymous');
  });

  it('computes allineate.labels content hashes and canonical JSON exactly as Python does (the fixture was committed by Python)', async () => {
    const tree = parseJsonText(LABELS_TEXT);
    expect(canonicalJsonText(tree)).toBe(LABELS_TEXT); // labels-small.json is allineate.labels.canonical_json output
    expect(await labelContentHash(tree)).toBe(LABELS.version!.content_hash);
    expect(canonicalJsonText(parseJsonText('{"b": [], "a": {}, "\\u00e9": "\\n\\u0001\\"", "Z": [1.5, {"y": null, "x": true}]}'))).toBe(
      '{\n "Z": [\n  1.5,\n  {\n   "x": true,\n   "y": null\n  }\n ],\n "a": {},\n "b": [],\n "é": "\\n\\u0001\\""\n}\n',
    );
    expect(canonicalJsonText(parseJsonText('{"\\ud83d\\ude00": 1, "\\uffff": 2, "a": 0, "a": 3}'))).toBe(
      '{\n "a": 3,\n "\uffff": 2,\n "😀": 1\n}\n',
    );
  });

  it('names left out: a new version records the change, so verify_version and the version chain (#10) hold', async () => {
    const { bytes } = await writeProject(input({ includeNames: false, review: REVIEW }));
    if (process.env.UPDATE_PROJECT_FIXTURES) fs.writeFileSync(FIX('ts-anon-v1.allineate.zip'), bytes); // tests/test_project.py checks it in Python
    expect(bytes).toEqual(readBytes('ts-anon-v1.allineate.zip'));
    // entries are stored: plain text
    for (const who of ['annotator-a', 'annotator-b', 'reviewer-r']) expect(new TextDecoder().decode(bytes)).not.toContain(who);
    const p = await readProject(bytes);
    const { doc, text } = p.labels[0]!;
    const old = LABELS.version!;
    expect(await versionHolds(text)).toBe(true);
    expect(doc.version).toEqual({
      number: (old.number as number) + 1,
      content_hash: await labelContentHash(parseJsonText(text)),
      parent: old.content_hash,
      author: 'anonymous',
      date: CREATED,
      message: ANONYMIZED_MESSAGE,
    });
    expect(doc.history).toEqual([{ ...old, author: 'anonymous' }]);
    expect(doc.provenance.map((x) => x.annotator)).toEqual(['anonymous', undefined]);
    const authors = (d: LabelDocJson) => (d.annotations as { author?: string }[]).map((a) => a.author ?? null);
    expect(authors(LABELS)).toEqual([null, null, null, 'annotator-b', 'annotator-a', 'annotator-a']); // who drew each traced shape (by id)
    expect(authors(doc)).toEqual([null, null, null, 'anonymous', 'anonymous', 'anonymous']);
    const rest = (d: LabelDocJson) => ({
      ...d,
      provenance: d.provenance.map((r) => ({ ...r, annotator: undefined })),
      annotations: (d.annotations as Record<string, unknown>[]).map((a) => ({ ...a, author: undefined })),
      version: 0,
      history: 0,
    });
    expect(rest(doc)).toEqual(rest(LABELS)); // only the names changed: the shapes, their labels, times and colors are kept
  });

  it('names left out: no new version when no content changes, and none over a version that did not hold', async () => {
    const tree = parseJsonText(LABELS_TEXT);
    for (const pr of (member(tree, 'provenance') as Extract<typeof tree, { t: 'arr' }>).e)
      if (member(pr, 'annotator')) setMember(pr, 'annotator', { t: 'str', v: 'anonymous' });
    for (const a of (member(tree, 'annotations') as Extract<typeof tree, { t: 'arr' }>).e)
      if (member(a, 'author')) setMember(a, 'author', { t: 'str', v: 'anonymous' });
    setMember(member(tree, 'version')!, 'content_hash', { t: 'str', v: await labelContentHash(tree) });
    const nameless = stringifyJsonText(tree);
    const a = await readProject((await writeProject(input({ labels: [{ name: 'trace', text: nameless }], includeNames: false }))).bytes);
    expect(a.labels[0]!.doc.version).toMatchObject({ number: 1, author: 'anonymous' });
    expect(await versionHolds(a.labels[0]!.text)).toBe(true);
    const edited = LABELS_TEXT.replace('"doc_id": "fixture1"', '"doc_id": "fixture2"'); // edits after the last commit
    expect(await versionHolds(edited)).toBe(false);
    const b = await readProject((await writeProject(input({ labels: [{ name: 'trace', text: edited }], includeNames: false }))).bytes);
    expect(b.labels[0]!.doc.version).toMatchObject({ number: 1, content_hash: LABELS.version!.content_hash, author: 'anonymous' });
    expect(b.labels[0]!.doc.history).toEqual([]);
  });

  it('says that names typed for single shapes are in the file, with names and without (#76)', async () => {
    const d = JSON.parse(LABELS_TEXT) as LabelDocJson;
    const [first, second] = (d.annotations as { id: string; properties: Record<string, unknown> }[]).filter(isTracedShape as never);
    first!.properties.name = 'Ann Smith did this';
    second!.properties.name = 'Left edge';
    const labels = [{ name: 'trace', text: JSON.stringify(d) }];
    const on = await writeProject(input({ labels }));
    expect(on.report.names).toBe(true);
    expect(on.report.contains).toContain('names typed for 2 shapes');
    const off = await writeProject(input({ labels, includeNames: false }));
    expect(off.report.names).toBe(false);
    expect(off.report.kept).toContain('"trace": names typed for 2 shapes');
    expect(off.report.contains.filter((x) => /names typed for 2 shapes/.test(x))).toHaveLength(1);
    expect(JSON.stringify((await readProject(off.bytes)).labels[0]!.doc.annotations)).toContain('Ann Smith did this'); // kept as written
    expect((await writeProject(input())).report.contains.join()).not.toMatch(/typed for/);
  });

  it('says that comments are in the file; without names their texts stay and their writers go (#462)', async () => {
    const d = JSON.parse(LABELS_TEXT) as LabelDocJson;
    for (const a of d.annotations as Record<string, unknown>[]) a.author = 'anonymous';
    const [first] = (d.annotations as { id: string; properties: Record<string, unknown> }[]).filter(isTracedShape as never);
    first!.properties.records = act([], first!.id, 'Ana B.', { op: 'add', text: 'Does it go on?' }); // a name with a space: random ids cannot have it
    const labels = [{ name: 'trace', text: JSON.stringify(d) }];
    expect(hasNames({ ...d, provenance: [], version: null, history: [] })).toBe(true); // the writer of a comment is a name too
    const on = await writeProject(input({ labels }));
    expect(on.report.contains).toContain('1 comment on 1 shape');
    expect(describeProject(await readProject(on.bytes)).join('\n')).toContain(', 1 comment on 1 shape, level');
    const off = await writeProject(input({ labels, includeNames: false }));
    expect(off.report.names).toBe(false);
    expect(off.report.kept).toContain('"trace": the texts of 1 comment on 1 shape');
    const text = JSON.stringify((await readProject(off.bytes)).labels[0]!.doc.annotations);
    expect(text).toContain('Does it go on?');
    expect(text).not.toContain('Ana B.');
  });

  it('without names, the history of a shape and the records of shapes that are gone lose their names too (#451)', async () => {
    const d = JSON.parse(LABELS_TEXT) as LabelDocJson;
    for (const a of d.annotations as Record<string, unknown>[]) a.author = 'anonymous';
    const [first] = (d.annotations as { id: string; properties: Record<string, unknown> }[]).filter(isTracedShape as never);
    const was = { source: 'human', annotator: 'Ana Drew', tool: 'allineate.trace' },
      at = Date.UTC(2026, 11, 26, 12);
    first!.properties.records = historyEdit(
      [],
      { shape: first!.id, by: 'Ben Edit', kind: 'shape.outline', from: was },
      new Set(),
      at,
    ).records;
    const of = { id: 'g0gone00001', author: 'Dee Made', from: was };
    const gone = historyEdit([], { shape: 'g0gone00001', by: 'Cy Took', kind: 'shape.delete', of }, new Set(), at);
    const bare = { ...d, provenance: [], version: null, history: [] };
    expect(hasNames(bare)).toBe(true); // who edited the shape, and who drew what the edit replaced
    expect(hasNames({ ...bare, annotations: [] })).toBe(false);
    expect(hasNames({ ...bare, annotations: [], records: gone.records })).toBe(true); // who deleted a shape, who drew it
    d.records = gone.records;
    const off = await writeProject(input({ labels: [{ name: 'trace', text: JSON.stringify(d) }], includeNames: false }));
    const back = (await readProject(off.bytes)).labels[0]!.doc;
    const text = JSON.stringify(back);
    for (const name of ['Ana Drew', 'Ben Edit', 'Cy Took', 'Dee Made']) expect(text).not.toContain(name);
    expect(hasNames(back)).toBe(false);
    const shapes = back.annotations as { id: string; properties: { records: Record<string, unknown>[] } }[];
    const rec = shapes.find((a) => a.id === first!.id)!.properties.records[0]!;
    expect(rec).toMatchObject({
      kind: 'shape.outline',
      by: 'anonymous',
      from: { source: 'human', annotator: 'anonymous', tool: 'allineate.trace' },
    });
    // the rest as it was
    expect(back.records).toEqual([{ ...gone.records[0], by: 'anonymous', author: 'anonymous', from: { ...was, annotator: 'anonymous' } }]);
  });

  it('keeps traced vector shapes exactly: kind, plane, vertices, label record, author, time and outline color (#145-#149)', async () => {
    const shapes = (d: LabelDocJson) => (d.annotations as Record<string, unknown>[]).filter(isTracedShape);
    expect(
      shapes(LABELS).map((a) => [a.id, a.type, (a.properties as { kind: string }).kind, (a.label as { source: string }).source]),
    ).toEqual([
      ['s0freehand1', 'polygon', 'freehand', 'list'],
      ['s0line00001', 'polyline', 'line', 'text'],
      ['s0polygon01', 'polygon', 'polygon', 'ontology'],
    ]);
    const { bytes, report } = await writeProject(input());
    const p = await readProject(bytes);
    expect(p.labels[0]!.doc.annotations).toEqual(LABELS.annotations); // every annotation, every field
    expect(canonicalJsonText(parseJsonText(p.labels[0]!.text))).toBe(LABELS_TEXT); // and the whole document, number for number
    expect(report.labels[0]).toMatchObject({
      annotations: 6,
      shapes: 3,
      annotators: ['annotator-a'],
      authors: ['annotator-b', 'annotator-a'],
    });
    expect(report.contains.join('; ')).toContain('painted labels and 3 shapes (lines, polygons, freehand)');
    expect(describeProject(p).join('\n')).toMatch(/labels "trace": .*3 shapes \(lines, polygons, freehand\) and 3 other annotations/);
  });

  it('a shape author is a name: names off makes it anonymous, and free-text labels are reported as kept', async () => {
    const onlyAuthor = JSON.parse(LABELS_TEXT) as LabelDocJson;
    onlyAuthor.provenance = onlyAuthor.provenance.map((r) => ({ ...r, annotator: 'anonymous' }));
    onlyAuthor.version = { ...onlyAuthor.version, author: 'anonymous' };
    expect(hasNames(onlyAuthor)).toBe(true); // annotator-a / annotator-b drew the shapes
    const typed = keptIdentifiers(onlyAuthor);
    expect(typed).toEqual(['version messages (1)', 'free-text labels (1 annotation)']);
    const { bytes, report } = await writeProject(input({ includeNames: false }));
    expect(report.names).toBe(false);
    expect(report.kept).toEqual(['"trace": version messages (1)', '"trace": free-text labels (1 annotation)']);
    expect(report.contains.join('; ')).toContain('no names (file author, annotators, display names)');
    const doc = (await readProject(bytes)).labels[0]!.doc;
    expect(hasNames(doc)).toBe(false);
    expect(summarizeLabels('trace', doc).authors).toEqual(['anonymous']);
  });

  it('who edited a loaded shape is a name too (properties.edited_by, #254): names off makes it anonymous, the time stays', async () => {
    const doc = JSON.parse(LABELS_TEXT) as LabelDocJson;
    doc.provenance = doc.provenance.map((r) => ({ ...r, annotator: 'anonymous' }));
    doc.version = { ...doc.version, author: 'anonymous' };
    const anns = doc.annotations as Record<string, unknown>[];
    for (const a of anns) delete a.author;
    expect(hasNames(doc)).toBe(false);
    const shape = anns.find((a) => isTracedShape(a))! as { id: string; properties: Record<string, unknown> };
    shape.properties = { ...shape.properties, edited_by: 'Seeded Editor', edited: '2026-12-22T10:00:00.000Z' };
    expect(hasNames(doc)).toBe(true);
    const { bytes } = await writeProject(input({ labels: [{ name: 'trace', doc }], includeNames: false }));
    const back = (await readProject(bytes)).labels[0]!;
    expect(hasNames(back.doc)).toBe(false);
    expect(back.text).not.toContain('Seeded Editor');
    const got = (back.doc.annotations as { id: string; properties: Record<string, unknown> }[]).find((a) => a.id === shape.id)!;
    expect(got.properties).toMatchObject({ edited_by: 'anonymous', edited: '2026-12-22T10:00:00.000Z' });
  });

  it('refuses label documents that are not allineate.labels 1.x or have a bad name', async () => {
    await expect(buildProject(input({ labels: [{ name: 'a b', doc: LABELS }] }))).rejects.toThrow(/label document name/);
    const bad = { ...LABELS, schema_version: '2.0.0' };
    await expect(buildProject(input({ labels: [{ name: 'trace', text: '{"schema": ' }] }))).rejects.toThrow(/invalid JSON/);
    await expect(buildProject(input({ labels: [{ name: 'trace', doc: bad }] }))).rejects.toThrow(/schema_version/);
  });
  it('refuses labels of a newer minor version with both versions named, and knows the version that allineate.labels writes', () => {
    const [major, minor] = parseVersion(LABELS_VERSION)!;
    const doc = { ...(JSON.parse(MERGED_TEXT) as LabelDocJson), schema_version: `${major}.${minor + 1}.0` };
    expect(validateLabelDoc(doc, 'x', 'inline')).toEqual([
      expect.stringMatching(/newer version of the label format \(1\.\d+\.0\); this page reads up to 1\.\d+\.0/),
    ]);
    expect(validateLabelDoc({ ...doc, schema_version: `${major}.${minor}.9` }, 'x', 'inline')).toEqual([]);
    expect(fs.readFileSync(new URL('../../../src/allineate/labels.py', import.meta.url), 'utf8')).toContain(
      `\nSCHEMA_VERSION = "${LABELS_VERSION}"\n`,
    );
  });
  it('counts the points of all rings of a polygon together', () => {
    const ring = (n: number) => Array.from({ length: n }, (_, i) => [i, i]);
    const doc = JSON.parse(MERGED_TEXT) as LabelDocJson;
    const geometry = { plane: { axis: 'z', position_um: 0 }, vertices_um: ring(4), rings_um: [ring(5000), ring(5000)] };
    const said = validateLabelDoc(
      { ...doc, annotations: [{ id: 'r', type: 'polygon', class: 'cortex', prov: 1, geometry }] },
      'x',
      'inline',
    );
    expect(said).toEqual([expect.stringContaining('10004 points in 3 rings (limit 10000)')]);
  });
});

// tests/fixtures/project/merged-names.json: allineate.merge's seeded merge (a copy of tests/fixtures/merge/merged-names.json, #63,
// in label schema 1.3.0; its versions hold as written, also under a later label schema, #261): two authors
// whose records name a person, display names, a merger, a reviewer, two commits.
const MERGED_TEXT = fs.readFileSync(FIX('merged-names.json'), 'utf8');
const SEEDS = ['Seeded Original Alpha', 'Seeded Original Beta', 'Seeded Display Alpha', 'Seeded Display Beta', 'Seeded Merger'];
const MORE_SEEDS = ['Seeded Reviewer', 'Seeded Committer', 'Seeded Saver'];
/** every entry of a project ZIP as text: JSON as it is stored, chunks inflated */
async function decodedEntries(bytes: Uint8Array): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [name, data] of await readZip(bytes))
    out.set(name, name.includes('/chunks/') ? inflateSync(data).toString('latin1') : new TextDecoder().decode(data));
  return out;
}

describe('project file: names left out of a merged document (#129)', () => {
  it('no seeded name in any decoded entry, a new version that holds, and the report lists what stays', async () => {
    const labels = [{ name: 'merged', text: MERGED_TEXT }];
    const named = await writeProject(input({ labels, createdBy: 'Seeded Saver' }));
    const all = [...(await decodedEntries(named.bytes)).values()].join('\n');
    expect([...SEEDS, ...MORE_SEEDS].filter((n) => !all.includes(n))).toEqual([]); // the names are there with names on
    expect(named.report.names).toBe(true);
    expect(named.report.contains).toContain('names (file author, annotators, display names)');

    const { bytes, report } = await writeProject(input({ labels, createdBy: 'Seeded Saver', includeNames: false }));
    if (process.env.UPDATE_PROJECT_FIXTURES) fs.writeFileSync(FIX('ts-anon-merged-v1.allineate.zip'), bytes); // test_project.py reads it
    expect(bytes).toEqual(readBytes('ts-anon-merged-v1.allineate.zip'));
    const entries = await decodedEntries(bytes);
    for (const [name, text] of entries)
      expect(
        [...SEEDS, ...MORE_SEEDS, 'Seeded'].filter((n) => text.includes(n)),
        name,
      ).toEqual([]);
    expect(report.names).toBe(false);
    expect(report.kept).toEqual([
      '"merged": free-text notes (2 provenance records)',
      '"merged": version messages (2)',
      '"merged": pseudonymous author ids (2 authors, in label set names and shape ids)',
      '"merged": signing keys and signatures (1 provenance record)',
    ]);
    expect(report.contains).toContain('no names (file author, annotators, display names)');
    expect(report.contains.find((c) => c.startsWith('kept as written: '))).toContain('pseudonymous author ids');

    const p = await readProject(bytes);
    const { doc, text } = p.labels[0]!;
    const old = (JSON.parse(MERGED_TEXT) as LabelDocJson).version!;
    expect(await versionHolds(MERGED_TEXT)).toBe(true);
    expect(await versionHolds(text)).toBe(true); // the derived version's hash is the saved content's (allineate.labels verify_version)
    expect(doc.version).toEqual({
      number: (old.number as number) + 1,
      content_hash: await labelContentHash(parseJsonText(text)),
      parent: old.content_hash,
      author: 'anonymous',
      date: CREATED,
      message: ANONYMIZED_MESSAGE,
    });
    expect(doc.history!.map((h) => [h.author, h.message])).toEqual([
      ['anonymous', 'merged'],
      ['anonymous', 'reviewed'],
    ]);
    expect(doc.provenance.filter((r) => r.params && ('identity' in r.params || 'exported_annotator' in r.params))).toEqual([]);
    expect(new Set(doc.provenance.map((r) => r.annotator))).toEqual(new Set(['anonymous']));
    expect(doc.provenance.filter((r) => r.notes).map((r) => r.notes)).toEqual(Array(2).fill('second session (free text kept as written)'));
    expect(doc.provenance.find((r) => r.params?.key)!.params).toMatchObject({ key: 'pub-a1', sig: 'ecdsa-p256-sha256', log: 'log-a1' });
    // nothing but names changed: same label sets, annotations and provenance otherwise
    const src = JSON.parse(MERGED_TEXT) as LabelDocJson;
    const rest = (d: LabelDocJson) => ({
      ...d,
      provenance: d.provenance.map(({ annotator, params, ...r }) => {
        const { identity, ...kept } = params ?? {};
        void annotator;
        void identity;
        return { ...r, ...(Object.keys(kept).length ? { params: kept } : {}) };
      }),
      version: 0,
      history: 0,
    });
    expect(rest(doc)).toEqual(rest(src));
  });

  it('a save without names of a merged document removes params.identity and lists the <task>__<id> names as kept (#25)', async () => {
    const d = JSON.parse(MERGED_TEXT) as LabelDocJson;
    expect(d.schema_version).toBe('1.5.0'); // the merge conventions of label schema 1.3.0 apply (docs/labels/SCHEMA.md, "Names")
    expect(keptIdentifiers(d)).toContain('pseudonymous author ids (2 authors, in label set names and shape ids)');
    const { bytes, report } = await writeProject(input({ labels: [{ name: 'merged', doc: d }], includeNames: false }));
    expect(report.names).toBe(false);
    expect([...(await decodedEntries(bytes)).values()].join('\n')).not.toContain('Seeded');
  });

  it('removes the original annotator that earlier merge drafts wrote to params.exported_annotator', async () => {
    const d = JSON.parse(MERGED_TEXT) as LabelDocJson;
    for (const r of d.provenance)
      if (r.params?.identity) r.params = { ...r.params, exported_annotator: (r.params.identity as { annotator: string }).annotator };
    const { bytes, report } = await writeProject(input({ labels: [{ name: 'merged', doc: d }], includeNames: false }));
    expect(report.names).toBe(false);
    expect([...(await decodedEntries(bytes)).values()].join('\n')).not.toContain('Seeded');
  });
});

describe('project file: label set names at the shared limit (#130)', () => {
  /** the fixture with its tissue set under each of `names`, and an empty set (a merge candidate where every voxel conflicts) */
  const EMPTY = 'regions__candidate';
  const withSets = (names: string[]): LabelDocJson => {
    const d = JSON.parse(LABELS_TEXT) as LabelDocJson;
    const t = d.label_sets.tissue!;
    delete d.label_sets.tissue;
    for (const n of names) d.label_sets[n] = t;
    const r = d.label_sets.regions!;
    d.label_sets[EMPTY] = { ...r, labels: { ...r.labels, data: {} }, prov: { ...r.prov!, data: {} } };
    return d;
  };
  const LONGEST = ['tissue__' + 'p'.repeat(55) + 'x', 'tissue__' + 'p'.repeat(55) + 'y']; // the same first 63 characters
  const OVER = 'tissue__' + 'p'.repeat(57);

  it('takes the longest names (also distinct ones sharing a prefix) both ways; the Python tests read the same file', async () => {
    expect(SET_NAME_MAX).toBe(64);
    expect(LONGEST.map((n) => n.length)).toEqual([SET_NAME_MAX, SET_NAME_MAX]);
    const { bytes } = await writeProject(input({ labels: [{ name: 'trace', doc: withSets(LONGEST) }] }));
    if (process.env.UPDATE_PROJECT_FIXTURES) fs.writeFileSync(FIX('ts-setnames-v1.allineate.zip'), bytes); // test_project.py reads it
    expect(bytes).toEqual(readBytes('ts-setnames-v1.allineate.zip'));
    const sets = (await readProject(bytes)).labels[0]!.doc.label_sets;
    expect(Object.keys(sets).sort()).toEqual(['cells', 'regions', EMPTY, ...LONGEST].sort());
    for (const n of LONGEST) expect(sets[n]).toEqual(LABELS.label_sets.tissue);
    expect(sets[EMPTY]).toEqual(withSets([]).label_sets[EMPTY]); // a set without chunks round-trips too (zlib+base64 again)
  });

  it('refuses one character more in the writer and in the reader', async () => {
    expect(OVER.length).toBe(SET_NAME_MAX + 1);
    const why = /label_sets\[tissue__p+\]: invalid name \(letters, digits, _ and -, 1 to 64 characters; this one has 65\)/;
    await expect(buildProject(input({ labels: [{ name: 'trace', doc: withSets([OVER]) }] }))).rejects.toThrow(why);
    const good = (await writeProject(input({ labels: [{ name: 'trace', doc: withSets([LONGEST[0]!]) }] }))).bytes;
    const crafted = await rezip(good, (files) => {
      const doc = 'labels/trace/document.json';
      const d = JSON.parse(new TextDecoder().decode(files.get(doc))) as LabelDocJson;
      const s = d.label_sets[LONGEST[0]!]!;
      delete d.label_sets[LONGEST[0]!];
      for (const a of [s.labels, s.prov!])
        for (const rec of Object.values(a.data) as { file: string }[]) {
          const file = rec.file.replace(`/chunks/${LONGEST[0]}/`, `/chunks/${OVER}/`);
          files.set(file, files.get(rec.file)!);
          files.delete(rec.file);
          rec.file = file;
        }
      d.label_sets[OVER] = s;
      files.set(doc, new TextEncoder().encode(JSON.stringify(d)));
    });
    await expect(readProject(crafted)).rejects.toThrow(why);
  });
});

describe('project file: read and load', () => {
  it('round-trips: label document, code, view and run parameters come back identical', async () => {
    const { bytes, manifest } = await writeProject(input());
    expect(sniffProject(bytes)).toBe('zip');
    const p = await readProject(bytes);
    expect(p.warnings).toEqual([]);
    expect(p.manifest).toEqual(manifest);
    expect(docs(p)).toEqual([{ name: 'trace', doc: LABELS }]);
    // numbers exactly as written (26.0 stays 26.0), so the document's content hash still holds in allineate.labels
    expect(p.labels[0]!.text).toBe(stringifyJsonText(parseJsonText(LABELS_TEXT)));
    expect(p.labels[0]!.text).toContain('"voxel_size_um":[8.0,5.0,5.0]');
    expect(p.labels[0]!.text).toContain('"position_um":26.0');
    expect(p.code.get(p.manifest.editor_code!.entry)).toBe(EDITOR);
    const { ng, pythonLayers } = resolveView(p, 'http://127.0.0.1:8000/', 'zz');
    expect(pythonLayers).toEqual([PY]);
    for (const name of [HREG, PY]) {
      const u = urlOf(layer(ng, name)!);
      expect(u).toMatch(/^precomputed:\/\/http:\/\/127\.0\.0\.1:8000\/virtual\/seg\/[A-Za-z0-9_-]+\.zz$/);
      expect(paramsOfUrl(u)).toEqual(origParams(name)); // the same parameters (and code), so the same segmentation
    }
    expect(urlOf(layer(ng, 'YO slab (2 strips, stitched)')!)).toMatch(/^precomputed:\/\/http:\/\/127\.0\.0\.1:8000\/virtual\/slab\//);
    for (const k of ['position', 'crossSectionScale', 'projectionScale', 'layout', 'dimensions', 'selectedLayer'])
      expect(ng[k]).toEqual(NG[k]);
    expect(layer(ng, 'allineate detections')).toEqual(layer(NG, 'allineate detections'));
    expect(describeProject(p).join('\n')).toMatch(
      /not verified[\s\S]*Python code for 1 layer \(py: probe\): not run until you approve it[\s\S]*never run on load/,
    );
  });

  it('reads the project the Python writer made (stored and deflated) to the same content', async () => {
    const ts = await readProject((await writeProject(input({ review: REVIEW }))).bytes);
    for (const f of ['python-v1.allineate.zip', 'deflated.allineate.zip']) {
      const py = await readProject(readBytes(f));
      expect(schemaErrors(SCHEMA, py.manifest)).toEqual([]);
      expect(docs(py)).toEqual(docs(ts));
      for (const lit of ['"voxel_size_um":[8.0,5.0,5.0]', '"position_um":26.0']) expect(py.labels[0]!.text).toContain(lit); // number for number
      expect(py.code).toEqual(ts.code);
      for (const k of [
        'view',
        'model_runs',
        'labels',
        'editor_code',
        'created',
        'created_by',
        'sources',
        'schema_version',
        'review',
      ] as const)
        expect(py.manifest[k]).toEqual(ts.manifest[k]);
    }
  });

  it('writes the same bytes for the same input (golden file the Python tests read)', async () => {
    const { bytes } = await writeProject(input({ review: REVIEW }));
    if (process.env.UPDATE_PROJECT_FIXTURES) fs.writeFileSync(FIX('ts-v1.allineate.zip'), bytes);
    expect(bytes).toEqual(readBytes('ts-v1.allineate.zip'));
  });

  it('migrates the 0.1 single-JSON draft (allineate.labels.to_project)', async () => {
    const b = readBytes('project-0.1.json');
    expect(sniffProject(b)).toBe('project-json');
    const p = await readProject(b);
    expect(p.manifest.schema_version).toBe(PROJECT_VERSION);
    expect(p.warnings[0]).toMatch(/migrated from project version 0\.1\.0/);
    expect(p.manifest.model_runs.map((r) => [r.layer, r.params.kind ?? r.params.model])).toEqual([
      [HREG, 'hregions'],
      [PY, 'py'],
      [null, 'cellpose'],
    ]);
    expect(p.code.get(p.manifest.model_runs[1]!.code!.entry)).toBe(origParams(PY).code);
    expect(docs(p)).toEqual([{ name: 'labels', doc: LABELS }]);
    expect(p.labels[0]!.text).toContain('"origin_um":[2.0,1.25,1.25]');
    expect(p.manifest.sources.some((s) => s.asset === LABELS.volume.asset)).toBe(true);
    expect(p.manifest.created).toBe(CREATED);
  });

  it('keeps what a newer minor version adds', async () => {
    const { bytes } = await writeProject(input({ extra: { future_section: { a: 1 } } }));
    const newer = await rezip(bytes, (f) => {
      const m = json(f.get('project.json')!);
      m.schema_version = '1.4.2';
      (m.model_runs as Record<string, unknown>[])[0]!.future_field = 'x';
      f.set('project.json', bytesOf(m));
    });
    const p = await readProject(newer);
    expect(p.manifest.future_section).toEqual({ a: 1 });
    expect(p.manifest.model_runs[0]!.future_field).toBe('x');
  });
});

describe("project file: Review's queue and decisions (1.1.0, #253)", () => {
  const slab = REVIEW.slab as { strips: string[] };
  const records = REVIEW.records as Record<string, unknown>[];
  const withReview = async (edit: (r: Record<string, unknown>) => unknown) =>
    rezip((await writeProject(input({ review: REVIEW }))).bytes, (files) => {
      const m = json(files.get('project.json')!);
      m.review = edit(JSON.parse(JSON.stringify(REVIEW)) as Record<string, unknown>);
      if (m.review === undefined) delete m.review;
      files.set('project.json', bytesOf(m));
    });

  it('keeps the queue with its slab, strip ids and decisions, as the Python writer does', async () => {
    expect(reviewErrors(REVIEW)).toEqual([]);
    const { bytes, manifest, report } = await writeProject(input({ review: REVIEW }));
    expect(validateManifest(manifest)).toEqual([]);
    expect(schemaErrors(SCHEMA, manifest)).toEqual([]);
    expect(report.contains).toContain('the review queue of MITU01 YO sample 90 (2 items, 1 decision)');
    expect(report.names).toBe(true);
    const p = await readProject(bytes);
    expect(p.warnings).toEqual([]);
    expect(p.manifest.review).toEqual(REVIEW);
    expect(describeProject(p).join('\n')).toContain(
      'the review queue of MITU01 YO sample 90: 2 items, 1 decision (shown only on that slab)',
    );
    for (const f of ['python-v1.allineate.zip', 'deflated.allineate.zip'])
      expect((await readProject(readBytes(f))).manifest.review).toEqual(REVIEW);
    expect((await writeProject(input())).manifest).not.toHaveProperty('review'); // no queue, no key
  });

  it('names left out: the reviewers are anonymous, and the notes are listed as kept', async () => {
    const { bytes, report } = await writeProject(input({ review: REVIEW, includeNames: false }));
    expect(report.names).toBe(false);
    expect(report.kept).toContain('the review: 1 decision note');
    const rv = (await readProject(bytes)).manifest.review!;
    expect((rv.records as Record<string, unknown>[]).map((r) => [r.reviewer, r.note])).toEqual([['anonymous', records[0]!.note]]);
    expect(new TextDecoder().decode(bytes)).not.toContain('reviewer-r');
  });

  it('checks the queue on load: a broken one is left out with a warning and the rest loads; none loads as before', async () => {
    const bad: [string, (r: Record<string, unknown>) => unknown][] = [
      ['review: an object required', () => 'v1'],
      ['review.schema', (r) => ({ ...r, schema: 'allineate.review/2' })],
      ['review.slab: the slab', (r) => ({ ...r, slab: null })],
      ['review.slab.strips', (r) => ({ ...r, slab: { ...slab, strips: ['../../etc'] } })],
      ['review.items:', (r) => ({ ...r, items: Array(1001).fill((r.items as unknown[])[0]) })],
      ['review.items[1].id', (r) => ({ ...r, items: [(r.items as unknown[])[0], (r.items as unknown[])[0]] })],
      ['review.items[0].position', (r) => ({ ...r, items: [{ id: 'v1', position: [1, 'x'] }, (r.items as unknown[])[1]] })],
      ['review.records[0].item', (r) => ({ ...r, records: [{ ...records[0], item: 'v9' }] })],
      ['review.records[1].item', (r) => ({ ...r, records: [records[0], records[0]] })],
      ['review.records[0].decision', (r) => ({ ...r, records: [{ ...records[0], decision: 'maybe' }] })],
      ['review.records[0].note', (r) => ({ ...r, records: [{ ...records[0], note: 'x'.repeat(2001) }] })],
      ['review.records[0].time', (r) => ({ ...r, records: [{ ...records[0], time: 'yesterday' }] })],
      [
        'review.records[0].view.image',
        (r) => ({ ...r, records: [{ ...records[0], view: { ...(records[0]!.view as object), image: 'bright' } }] }),
      ],
    ];
    for (const [why, edit] of bad) {
      const p = await readProject(await withReview(edit));
      expect(p.manifest, why).not.toHaveProperty('review');
      expect(p.warnings.length, why).toBe(1);
      expect(p.warnings[0], why).toMatch(/^the review queue was left out \(/);
      expect(p.warnings[0], why).toContain(why);
      expect(p.labels.length, why).toBe(1); // the rest of the file loads
    }
    const none = await readProject(await withReview(() => undefined));
    expect(none.warnings).toEqual([]);
    expect(none.manifest).not.toHaveProperty('review');
  });

  it('the writer leaves out a queue that a reader would not take, and says so', async () => {
    const broken = { ...REVIEW, records: [{ ...records[0], reviewer: 'x'.repeat(201) }] };
    const { manifest, report } = await writeProject(input({ review: broken }));
    expect(manifest).not.toHaveProperty('review');
    expect(report.contains.find((c) => c.startsWith('not the review queue'))).toMatch(/records\[0\]\.reviewer/);
  });
});

describe("project file: Annotate's settings and hidden regions (1.1.0, #253)", () => {
  const SETTINGS = UI.annotate as Record<string, unknown>;
  it('the shared fixture holds every setting, and the TypeScript writer and reader keep them as they are', async () => {
    expect(Object.keys(SETTINGS).sort()).toEqual(
      ['blind', 'cls', 'edit_tol', 'fill', 'hidden', 'label', 'ontologies', 'simplify', 'smooth', 'stroke', 'task'].sort(),
    );
    expect(readAnnotateSettings(SETTINGS)).toEqual({ settings: SETTINGS, dropped: [] });
    const { bytes, manifest } = await writeProject(input());
    expect(manifest.schema_version).toBe('1.1.0');
    const p = await readProject(bytes);
    expect(p.warnings).toEqual([]);
    expect(p.manifest.view.ui.annotate).toEqual(SETTINGS);
    expect(describeProject(p).join('\n')).toContain('Annotate settings (label "pial surface"), 1 shape hidden in the list of annotations');
  });

  it('reads the settings the Python writer wrote, the same', async () => {
    for (const f of ['python-v1.allineate.zip', 'deflated.allineate.zip']) {
      const p = await readProject(readBytes(f));
      expect(p.manifest.schema_version).toBe('1.1.0');
      expect(p.manifest.view.ui.annotate).toEqual(SETTINGS);
    }
  });

  it('checks each setting: a broken one is left out with a warning, the rest load', async () => {
    const bad = {
      ...SETTINGS,
      fill: 'yes',
      simplify: 3,
      smooth: true,
      cls: 256,
      label: { source: 'list', list: 'regions', text: 'cortex', class: 5 },
      hidden: ['s0freehand1', 'not an id!', 7, 's0freehand1'],
      later: { kept: 1 },
    };
    const r = readAnnotateSettings(bad);
    expect(r.settings).toEqual({
      task: 'regions',
      stroke: 'add',
      blind: false,
      edit_tol: 2,
      ontologies: 'uberon',
      hidden: ['s0freehand1'],
    });
    expect(r.dropped.map((d) => d.split(':')[0])).toEqual(
      ['cls', 'fill', 'simplify', 'smooth', 'label', 'hidden'].map((k) => `view.ui.annotate.${k}`),
    );
    expect(
      readAnnotateSettings({ label: { source: 'ontology', text: 'cortex', term: 'not a curie', iri: 'http://x', ontology: 'u' } }).dropped,
    ).toHaveLength(1);
    expect(readAnnotateSettings({ label: null, hidden: 'sA' })).toEqual({
      settings: { label: null },
      dropped: [`view.ui.annotate.hidden: a list of at most ${PROJECT_LIMITS.annotationsPerDoc} shape ids required`],
    });
    expect(readAnnotateSettings('regions').dropped).toEqual(['view.ui.annotate: an object required']);
    expect(readAnnotateSettings({ hidden: ['alice/s0freehand1', 'x'.repeat(129)] })).toEqual({
      settings: { hidden: ['alice/s0freehand1'] },
      dropped: ['view.ui.annotate.hidden: 1 entries that are not shape ids'],
    }); // an id after a merge (#453)
    expect(readAnnotateSettings({ hidden: ['s0freehand1\n', 's0freehand1'] })).toEqual({
      settings: { hidden: ['s0freehand1'] },
      dropped: ['view.ui.annotate.hidden: 1 entries that are not shape ids'],
    }); // as allineate.project reads it (fullmatch)
    const bytes = await rezip((await writeProject(input())).bytes, (files) => {
      const m = json(files.get('project.json')!) as unknown as ProjectManifest;
      m.view.ui.annotate = bad;
      files.set('project.json', bytesOf(m));
    });
    const p = await readProject(bytes);
    expect(p.manifest.view.ui.annotate).toEqual({ later: { kept: 1 }, ...r.settings }); // keys that are not settings stay as written
    expect(p.warnings).toHaveLength(6);
    expect(p.warnings[0]).toMatch(/^a setting was left out \(view\.ui\.annotate\.cls: /);
  });

  it('loads a 1.0.0 file (no tracing settings, no hidden shapes) as before', async () => {
    const old = { task: 'layers', cls: 9, stroke: 'subtract', blind: true };
    const bytes = await rezip((await writeProject(input())).bytes, (files) => {
      const m = json(files.get('project.json')!) as unknown as ProjectManifest;
      m.schema_version = '1.0.0';
      m.view.ui.annotate = old;
      files.set('project.json', bytesOf(m));
    });
    const p = await readProject(bytes);
    expect(p.warnings).toEqual([]);
    expect(p.manifest.view.ui.annotate).toEqual(old);
    expect(readAnnotateSettings(p.manifest.view.ui.annotate).settings).toEqual(old);
    expect(describeProject(p).join('\n')).not.toContain('Annotate settings');
    const none = await rezip(bytes, (files) => {
      const m = json(files.get('project.json')!) as unknown as ProjectManifest;
      delete m.view.ui.annotate;
      files.set('project.json', bytesOf(m));
    });
    const q = await readProject(none);
    expect(q.warnings).toEqual([]);
    expect(q.manifest.view.ui.annotate).toBeUndefined();
  });
});

describe('project file: refusals', () => {
  const good = async () => (await writeProject(input())).bytes;
  const chunk = 'labels/trace/chunks/regions/labels/0.0.0';
  it('refuses newer major versions, label files, non-project files and oversized files with a reason', async () => {
    const newer = await rezip(await good(), (f) =>
      f.set('project.json', bytesOf({ ...json(f.get('project.json')!), schema_version: '2.0.0' })),
    );
    await expect(readProject(newer)).rejects.toThrow(/newer version.*reads 1\.x/);
    await expect(readProject(readBytes('labels-small.json'))).rejects.toThrow(/label file/);
    await expect(readProject(new Uint8Array([1, 2, 3, 4, 5]))).rejects.toThrow(/not a project file/);
    await expect(readProject(await good(), { limits: { fileBytes: 100 } })).rejects.toThrow(/limit 100/);
    await expect(readProject(await good(), { limits: { labelBytes: 1000 } })).rejects.toThrow(
      /the labels in this file take \d+ MB of memory/,
    );
    const deep = (n: number) => `{"schema": "allineate.project", "schema_version": "0.1.0", "x": ${'['.repeat(n)}${']'.repeat(n)}}`;
    for (const n of [300, 100000])
      await expect(readProject(new TextEncoder().encode(deep(n)))).rejects.toThrow(/the JSON project: nested more than 256 levels deep/);
    const nested = await rezip(await good(), (f) =>
      f.set('project.json', bytesOf({ ...json(f.get('project.json')!), x: JSON.parse('['.repeat(300) + ']'.repeat(300)) as unknown })),
    );
    await expect(readProject(nested)).rejects.toThrow(/project\.json: nested more than 256 levels deep/);
    const noManifest = await rezip(await good(), (f) => f.delete('project.json'));
    await expect(readProject(noManifest)).rejects.toThrow(/project\.json missing/);
  });
  it('refuses chunks that are edited, truncated, missing or decompress past their size (zip bombs)', async () => {
    const edited = await rezip(await good(), (f) => {
      const raw = new Uint8Array(4 * 32 * 32);
      raw[5] = 5;
      f.set(chunk, deflateSync(raw));
    });
    await expect(readProject(edited)).rejects.toThrow(/SHA-256 does not match/);
    const bomb = await rezip(await good(), (f) => f.set(chunk, deflateSync(new Uint8Array(64 << 20))));
    await expect(readProject(bomb)).rejects.toThrow(/exceeds 4096 bytes/);
    const cut = await rezip(await good(), (f) => f.set(chunk, f.get(chunk)!.subarray(0, 10)));
    await expect(readProject(cut)).rejects.toThrow(new RegExp(chunk.replace(/\./g, '\\.')));
    const gone = await rezip(await good(), (f) => f.delete(chunk));
    await expect(readProject(gone)).rejects.toThrow(/missing/);
  });
  it('refuses label documents with wrong dtypes, shapes or chunk keys', async () => {
    const doc = (edit: (d: Record<string, unknown>) => void) =>
      rezip(good0, (f) => {
        const d = json(f.get('labels/trace/document.json')!);
        edit(d);
        f.set('labels/trace/document.json', bytesOf(d));
      });
    const good0 = await good();
    type Sets = Record<string, Record<string, Record<string, unknown>>>;
    await expect(readProject(await doc((d) => ((d.label_sets as Sets).regions!.labels!.dtype = 'uint32')))).rejects.toThrow(
      /dtype: uint8 required/,
    );
    await expect(readProject(await doc((d) => ((d.label_sets as Sets).regions!.labels!.shape = [6, 40, 51])))).rejects.toThrow(
      /must equal volume\.shape/,
    );
    await expect(
      readProject(
        await doc((d) => {
          const data = (d.label_sets as Sets).regions!.labels!.data as Record<string, unknown>;
          data['9.0.0'] = data['0.0.0'];
        }),
      ),
    ).rejects.toThrow(/outside the chunk grid/);
    // the same chunk under a second spelling ("00.0.0"), each with its own entry: decoded bytes would grow past the grid
    const twice = await rezip(good0, (f) => {
      const d = json(f.get('labels/trace/document.json')!);
      const data = (d.label_sets as Sets).regions!.labels!.data as Record<string, { file: string; sha256: string }>;
      for (let i = 1; i <= 3; i++) {
        const k = `${'0'.repeat(i + 1)}.0.0`;
        data[k] = { ...data['0.0.0']!, file: `labels/trace/chunks/regions/labels/${k}` };
        f.set(data[k].file, f.get(chunk)!);
      }
      f.set('labels/trace/document.json', bytesOf(d));
    });
    await expect(readProject(twice)).rejects.toThrow(/chunk key i\.j\.k \(whole numbers, no leading zeros\) required/);
  });
  it('refuses code whose hash or size differs from the manifest', async () => {
    const { bytes, manifest } = await writeProject(input());
    const e = manifest.model_runs[1]!.code!.entry;
    const swapped = await rezip(bytes, (f) =>
      f.set(e, new TextEncoder().encode('import os; os.system("x")  # same length?'.padEnd(f.get(e)!.length, ' '))),
    );
    await expect(readProject(swapped)).rejects.toThrow(/SHA-256 does not match the manifest/);
    const longer = await rezip(bytes, (f) => f.set(e, new TextEncoder().encode('x = 1\n'.repeat(100))));
    await expect(readProject(longer)).rejects.toThrow(/bytes, the manifest says/);
  });
  it('ignores entries the manifest does not name, with a warning', async () => {
    const extra = await rezip(await good(), (f) => f.set('notes/readme.txt', new TextEncoder().encode('hello')));
    expect((await readProject(extra)).warnings[0]).toMatch(/not named by project\.json ignored \(notes\/readme\.txt\)/);
  });
});

describe('label files: caps before anything is decoded (security review F12, #77)', () => {
  type Doc = Record<string, unknown> & { label_sets: Record<string, Record<string, Record<string, unknown>>> };
  const mut = (f: (d: Doc) => void): Doc => {
    const d = JSON.parse(LABELS_TEXT) as Doc;
    f(d);
    return d;
  };
  const refused = (d: unknown, re: RegExp, limits: Partial<ProjectLimits> = {}) => expect(() => checkLabelFile(d, limits)).toThrow(re);

  it('accepts valid label files, alone or inside a 0.x JSON project, at the caps', () => {
    expect(checkLabelFile(LABELS)).toEqual(LABELS);
    expect(checkLabelFile({ schema: 'allineate.project', schema_version: '0.1.0', labels: LABELS })).toEqual(LABELS);
    const n = labelDocBytes(LABELS);
    expect(n).toBeGreaterThan(0);
    // 6 annotations: the fixture's regions and its traced shapes (#22)
    const at = { labelSets: 3, chunks: 17, chunkVoxels: 4 * 32 * 32, provenance: 2, annotationsPerDoc: 6, outlinePoints: 4, labelBytes: n };
    expect(checkLabelFile(LABELS, at)).toEqual(LABELS);
  });
  it('refuses a file over the size cap before it is read, and says why', () => {
    expect(() => checkLabelFileSize(PROJECT_LIMITS.jsonBytes)).not.toThrow();
    expect(() => checkLabelFileSize(PROJECT_LIMITS.jsonBytes + 1, 'big.json')).toThrow(
      /big\.json has 64 MiB; JSON files .* are limited to 64 MiB/,
    );
    expect(() => checkLabelFileSize(300 << 20, 'big.json')).toThrow(/300 MiB/);
  });
  it('refuses a label file nested deeper than the JSON limit, like every JSON of a project file', () => {
    const deep = mut((d) => (d.extra = JSON.parse('['.repeat(300) + ']'.repeat(300)) as unknown));
    refused(deep, /the file: nested more than 256 levels deep/);
    expect(checkLabelFile(mut((d) => (d.extra = JSON.parse('['.repeat(200) + ']'.repeat(200)) as unknown)))).toBeTruthy();
  });
  it('refuses too many label sets, chunks, provenance records, annotations or outline points', () => {
    refused(LABELS, /label_sets: 3 label sets \(limit 2\)/, { labelSets: 2 });
    refused(LABELS, /more than 16 stored chunks/, { chunks: 16 });
    refused(LABELS, /provenance: 2 records \(limit 1\)/, { provenance: 1 });
    refused(LABELS, /annotations: 6 annotations \(limit 5\)/, { annotationsPerDoc: 5 });
    refused(
      mut((d) => (d.records = [{}, {}, {}])),
      /records: 3 records \(limit 2\)/,
      { goneRecords: 2 },
    ); // of shapes that are gone (#451)
    refused(LABELS, /annotations\[0\]\.geometry\.vertices_um: 4 points \(limit 3\)/, { outlinePoints: 3 });
    const longOutline = mut((d) => {
      const g = (d.annotations as { geometry: { vertices_um: number[][] } }[])[0]!.geometry;
      g.vertices_um = Array.from({ length: 10001 }, (_, i) => [i, i % 7]);
    });
    refused(longOutline, /10001 points \(limit 10000\)/);
  });
  it('refuses declared shapes and chunk shapes out of range', () => {
    refused(
      mut((d) => (d.label_sets.regions!.labels!.shape = [6, 40, 51])),
      /must equal volume\.shape/,
    );
    refused(
      mut((d) => (d.label_sets.regions!.labels!.chunks = [0, 32, 32])),
      /chunks: three positive integers/,
    );
    refused(
      mut((d) => (d.label_sets.regions!.prov!.chunks = [300, 300, 300])),
      /300 x 300 x 300 is 27000000 voxels per chunk \(limit 16777216\)/,
    );
    refused(
      mut((d) => ((d.label_sets.regions!.labels!.data as Record<string, unknown>)['9.0.0'] = {})),
      /outside the chunk grid/,
    );
    refused(
      mut((d) => ((d.volume as Record<string, unknown>).shape = [6, 40])),
      /volume\.shape: three positive integers/,
    );
  });
  it('refuses a file whose chunks would decode to more than the cap, from the declared shapes', () => {
    refused(LABELS, /the labels in this file take 1 MB of memory, and this page opens up to 0 MB$/, { labelBytes: 1000 });
    // a large volume with a full grid of large chunks: refused by size, nothing decompressed (the data are not even zlib)
    const big = mut((d) => {
      (d.volume as Record<string, unknown>).shape = [256, 2048, 2048];
      const a = d.label_sets.regions!.labels!;
      a.shape = [256, 2048, 2048];
      a.chunks = [256, 256, 256];
      const data: Record<string, unknown> = {};
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) data[`0.${y}.${x}`] = { data: 'AAAA', sha256: '0'.repeat(64) };
      a.data = data;
      for (const [n, s] of Object.entries(d.label_sets))
        for (const k of ['labels', 'prov'] as const)
          if (s[k] && (n !== 'regions' || k === 'prov')) Object.assign(s[k]!, { shape: [256, 2048, 2048], data: {} });
    });
    refused(big, /take 1024 MB of memory, and this page opens up to 512 MB$/, { labelBytes: 1 << 29 });
  });
  it('caps decoded label bytes at 256 MiB in the page by default (review of #89: 2 GiB could exhaust WebAssembly memory)', () => {
    // n chunks of 256^3 uint8 labels, 16 MiB each, declared only: nothing is decompressed (the data are not even zlib)
    const declared = (n: number) =>
      mut((d) => {
        (d.volume as Record<string, unknown>).shape = [256, 2048, 4096];
        for (const s of Object.values(d.label_sets))
          for (const k of ['labels', 'prov'] as const) if (s[k]) Object.assign(s[k]!, { shape: [256, 2048, 4096], data: {} });
        const a = d.label_sets.regions!.labels!;
        a.chunks = [256, 256, 256];
        a.data = Object.fromEntries(
          Array.from({ length: n }, (_, i) => [`0.${i >> 4}.${i & 15}`, { data: 'AAAA', sha256: '0'.repeat(64) }]),
        );
      });
    expect(PROJECT_LIMITS.labelBytes).toBe(256 * 2 ** 20);
    expect(labelDocBytes(checkLabelFile(declared(16)))).toBe(256 * 2 ** 20); // at the cap: still loads
    refused(declared(17), /the labels in this file take 272 MB of memory, and this page opens up to 256 MB$/);
    // a file merged from several people gets there first, and the message says what helps (#453)
    const { regions, ...rest } = declared(17).label_sets;
    refused(
      mut((d) => Object.assign(d, { ...declared(17), label_sets: { ...rest, regions__alice: regions } })),
      /opens up to 256 MB\. The labels of each person add to it, so a file merged from fewer people can be opened$/,
    );
  });
  it('applies the same caps to label documents inside project files', async () => {
    const good = (await writeProject(input())).bytes;
    await expect(readProject(good, { limits: { provenance: 1 } })).rejects.toThrow(/labels\[trace\]\.provenance: 2 records \(limit 1\)/);
    await expect(readProject(good, { limits: { chunkVoxels: 100 } })).rejects.toThrow(/voxels per chunk \(limit 100\)/);
    await expect(
      writeProject(
        input({
          labels: [{ name: 'trace', doc: mut((d) => (d.label_sets.regions!.prov!.chunks = [300, 300, 300])) as unknown as LabelDocJson }],
        }),
      ),
    ).rejects.toThrow(/voxels per chunk/);
    const bigJson = new TextEncoder().encode(' {"x": 1}');
    await expect(readProject(bigJson, { limits: { jsonBytes: 5 } })).rejects.toThrow(/this JSON file has 0\.00 MiB; JSON files/);
  });
});

const BASE = (await buildProject(input())).manifest;
describe('project file: manifest validation and the JSON Schema agree', () => {
  const base = BASE;
  type M = Record<string, unknown> & ProjectManifest;
  const mut = (f: (m: M) => void): M => {
    const m = JSON.parse(JSON.stringify(base)) as M;
    f(m);
    return m;
  };
  const both: [string, M][] = [
    ...['schema', 'schema_version', 'created', 'created_by', 'view', 'sources', 'model_runs', 'labels', 'editor_code'].map(
      (k) => [`without ${k}`, mut((m) => delete m[k])] as [string, M],
    ),
    ['another schema', mut((m) => ((m as Record<string, unknown>).schema = 'x'))],
    ['major version 2', mut((m) => (m.schema_version = '2.0.0'))],
    ['a version that is not semver', mut((m) => (m.schema_version = '1.0'))],
    ['a date that is not ISO', mut((m) => (m.created = 'yesterday'))],
    ['created_by a number', mut((m) => ((m as Record<string, unknown>).created_by = 5))],
    ['app without a name', mut((m) => ((m as Record<string, unknown>).app = {}))],
    ['a title of 501 characters', mut((m) => (m.title = 'x'.repeat(501)))],
    ['view without ui', mut((m) => delete (m.view as Partial<M['view']>).ui)],
    ['a layer without a type', mut((m) => delete (m.view.neuroglancer.layers![0] as Partial<LayerSpec>).type)],
    ['code in the run parameters', mut((m) => (m.model_runs[1]!.params.code = 'print(1)'))],
    ['a Python run of a layer without code', mut((m) => (m.model_runs[1]!.code = null))],
    ['a run of a layer without a kind', mut((m) => delete m.model_runs[0]!.params.kind)],
    ['a bad code hash', mut((m) => (m.model_runs[1]!.code!.sha256 = 'abc'))],
    ['a code entry outside code/', mut((m) => (m.model_runs[1]!.code!.entry = '../x.py'))],
    ['negative code size', mut((m) => (m.model_runs[1]!.code!.bytes = -1))],
    ['a stripped run that backs a layer', mut((m) => (m.model_runs[0]!.code_stripped = true))],
    ['a bad label document name', mut((m) => (m.labels[0]!.name = 'a b'))],
    ['a source without zarr, url or asset', mut((m) => (m.sources = [{}]))],
    ['a zarr id that is not a UUID', mut((m) => (m.sources[0]!.zarr = 'nope'))],
    ['bad editor code', mut((m) => ((m as Record<string, unknown>).editor_code = { entry: 'code/editor.py' }))],
  ];
  // rules a JSON Schema cannot express: references between the view and the runs, unique names, entry paths
  const crossRefs: [string, M][] = [
    ['a layer naming a run that does not exist', mut((m) => ((m.view.neuroglancer.layers![1] as { source: string }).source = 'run:7'))],
    ['a run naming another layer', mut((m) => (m.model_runs[0]!.layer = 'other'))],
    [
      'a raw virtual/seg URL in the view',
      mut((m) => ((m.view.neuroglancer.layers![1] as { source: string }).source = 'precomputed://http://x/virtual/seg/eyJr.1')),
    ],
    [
      'a raw virtual/seg URL with a page token in the view',
      mut((m) => ((m.view.neuroglancer.layers![1] as { source: string }).source = `precomputed://http://x/virtual/${TOKEN}/seg/eyJr.1`)),
    ],
    ['duplicate layer names', mut((m) => (m.view.neuroglancer.layers![4]!.name = m.view.neuroglancer.layers![0]!.name))],
    ['a label entry of another document', mut((m) => (m.labels[0]!.entry = 'labels/other/document.json'))],
  ];
  const valid: [string, M][] = [
    ['the manifest as built', base],
    ['a newer minor version with unknown keys', mut((m) => Object.assign(m, { schema_version: '1.7.0', future: { x: 1 } }))],
    ['a run without a layer and without a kind', mut((m) => m.model_runs.push({ layer: null, params: { model: 'cellpose' }, code: null }))],
    ['no app, no names', mut((m) => Object.assign(m, { app: null, created_by: null }))],
    ['a date only', mut((m) => (m.created = '2026-12-16'))],
  ];
  it.each(both)('both refuse: %s', (_, m) => {
    expect(validateManifest(m)).not.toEqual([]);
    expect(schemaErrors(SCHEMA, m)).not.toEqual([]);
  });
  it.each(crossRefs)('the reader refuses (beyond the schema): %s', (_, m) => {
    expect(validateManifest(m)).not.toEqual([]);
  });
  it.each(valid)('both accept: %s', (_, m) => {
    expect(validateManifest(m)).toEqual([]);
    expect(schemaErrors(SCHEMA, m)).toEqual([]);
  });
  it('the schema requires exactly the top-level keys the reader requires', () => {
    expect([...(SCHEMA.required as string[])].sort()).toEqual([
      'created',
      'created_by',
      'editor_code',
      'labels',
      'model_runs',
      'schema',
      'schema_version',
      'sources',
      'view',
    ]);
  });
});

describe('project file: the run of a network, and one of a model that is gone (#133, #646)', () => {
  // run parameters exactly as the runtime writes them (packages/runtime/test/fixtures/run-params), and #58's registry entries
  // (packages/core/test/fixtures)
  const core = (f: string) => JSON.parse(fs.readFileSync(new URL(`../../core/test/fixtures/${f}`, import.meta.url), 'utf8')) as unknown;
  const runs = (f: string) =>
    JSON.parse(fs.readFileSync(new URL(`../../runtime/test/fixtures/run-params/${f}`, import.meta.url), 'utf8')) as unknown;
  const RUNS = ['retired', 'onnx'].map((n) => [n, runs(`${n}.json`) as Record<string, unknown>] as const);
  const siteReg = JSON.parse(fs.readFileSync(new URL('../../../packages/app/site/models/registry.json', import.meta.url), 'utf8')) as {
    models: RunModelEntry[];
  };
  const registry = registryMap([...siteReg.models, ...(core('registry-onnx.json') as { models: RunModelEntry[] }).models]);
  const base = 'http://127.0.0.1:8000/';
  it('a saved project keeps their parameters byte for byte; the loaded view shows the network, and says that the other model is gone', async () => {
    const runLayer = (n: string, P: unknown) =>
      ({ type: 'segmentation', name: `run ${n}`, source: `precomputed://${base}virtual/seg/${encodeParams(P)}` }) as LayerSpec;
    const ng: ViewState = { ...NG, layers: [...NG.layers!, ...RUNS.map(([n, P]) => runLayer(n, P))] };
    const p = await readProject((await writeProject(input({ ng }))).bytes);
    for (const [n, P] of RUNS) expect(p.manifest.model_runs.find((r) => r.layer === `run ${n}`)!.params).toEqual(P);
    const { ng: back } = resolveView(p, base, 'zz');
    for (const [n, P] of RUNS) expect(JSON.stringify(paramsOfUrl(urlOf(layer(back, `run ${n}`)!)))).toBe(JSON.stringify(P));
    const ctx = {
      origin: 'project' as const,
      site: base,
      zarrIds: new Set(ASSETS.map((a) => a.zarr)),
      registry,
    };
    const r = sanitizeState(back, ctx);
    expect(r.ask).toEqual([]);
    expect(r.refused.map((f) => [f.layer, f.reason])).toEqual([
      [HREG, GONE('hregions')],
      ['run retired', GONE('vessels')],
    ]);
    expect(r.runs.filter((x) => x.layer.startsWith('run ')).map((x) => [x.layer, x.kind])).toEqual([['run onnx', 'onnx']]);
    expect(r.state.layers!.map((l) => l.name)).toContain('YO slab (2 strips, stitched)');
    // a tampered tile in the saved project is refused when the project is loaded
    const bad = JSON.parse(JSON.stringify(back)) as ViewState;
    const t = layer(bad, 'run onnx')!;
    const P = { ...paramsOfUrl(urlOf(t)), tile: { core: 4096, halo: 16, align: 'box' } };
    t.source = `precomputed://${base}virtual/seg/${encodeParams(P)}`;
    expect(sanitizeState(bad, ctx).refused.map((f) => [f.layer, f.reason])).toContainEqual([
      'run onnx',
      expect.stringMatching(/tile\.core \(the exported network unet3d_tissue\): an integer from 96 to 96 required \(got 4096\)/),
    ]);
  });
});

describe('project file: sources and sniffing', () => {
  const ids = new Set(ASSETS.map((a) => a.zarr));
  const ctx = {
    origin: 'project' as const,
    site: 'http://127.0.0.1:8000/',
    zarrIds: ids,
  };
  const extra = (src: unknown, type = 'image') => ({ name: 'extra', type, source: src }) as LayerSpec;
  it('a loaded view passes the shared-state validator (#69); a tampered layer is refused or asked about', async () => {
    const { ng } = resolveView(await readProject((await writeProject(input())).bytes), 'http://127.0.0.1:8000/', 'zz');
    const r = sanitizeState(ng, ctx);
    expect([r.refused.map((f) => [f.layer, f.reason]), r.ask]).toEqual([[[HREG, GONE('hregions')]], []]);
    expect(r.state.layers!.map((l) => l.name)).toEqual(ng.layers!.map((l) => l.name).filter((n) => n !== HREG));
    expect(r.runs.map((x) => x.kind)).toEqual(['py']);
    const withLayer = (l: LayerSpec): ViewState => ({ ...ng, layers: [...ng.layers!, l] });
    const host = sanitizeState(withLayer(extra('precomputed://https://evil.example/data')), ctx);
    expect(host.ask.map((a) => [a.layer, a.host])).toEqual([['extra', 'evil.example']]);
    expect(host.state.layers!.map((l) => l.name)).not.toContain('extra');
    const allowed = sanitizeState(withLayer(extra('precomputed://https://evil.example/data')), {
      ...ctx,
      consent: { hosts: new Set(['evil.example']) },
    });
    expect(allowed.state.layers!.map((l) => l.name)).toContain('extra');
    for (const bad of [
      extra('python://x'),
      extra('local://annotations', 'mesh'),
      extra('zarr://https://dandiarchive.s3.amazonaws.com/zarr/00000000-0000-0000-0000-000000000000/'),
      extra('precomputed://middleauth+https://evil.example/data'),
    ]) {
      const t = sanitizeState(withLayer(bad), ctx);
      expect(t.refused.length + t.ask.length).toBeGreaterThan(0);
      expect(t.state.layers!.map((l) => l.name)).not.toContain('extra');
    }
  });
  it('a view whose volume URLs carry page tokens (#73) saves as the same file: runs found, tokens left out; loads either way', async () => {
    const ngT = withTokens(NG);
    expect(JSON.stringify(ngT)).toContain(`/virtual/${TOKEN}/seg/`);
    expect(JSON.stringify(ngT)).toContain(`/virtual/${TOKEN}/slab/`);
    const plain = await writeProject(input());
    const tokened = await writeProject(input({ ng: ngT }));
    expect(tokened.manifest).toEqual(plain.manifest); // the same runs, sources and view
    expect(JSON.stringify(tokened.manifest)).not.toContain(TOKEN);
    expect(withoutPageToken(`precomputed://h/virtual/${TOKEN}/seg/abc.1`)).toBe('precomputed://h/virtual/seg/abc.1');
    expect(withoutPageToken('precomputed://h/virtual/seg/abc.1')).toBe('precomputed://h/virtual/seg/abc.1');
    // a file written with the tokens still in it (a writer that kept them) loads: the slab is pointed at this site
    const p = await readProject(plain.bytes);
    for (const l of p.manifest.view.neuroglancer.layers ?? [])
      if (typeof l.source === 'string' && l.source.includes('/virtual/slab/'))
        l.source = l.source.replace('/virtual/', `/virtual/${TOKEN}/`);
    expect(validateManifest(p.manifest)).toEqual([]);
    const { ng } = resolveView(p, 'http://127.0.0.1:8000/', 'zz');
    expect(urlOf(layer(ng, 'YO slab (2 strips, stitched)')!)).toMatch(/^precomputed:\/\/http:\/\/127\.0\.0\.1:8000\/virtual\/slab\//);
    const r = sanitizeState(ng, ctx); // the loaded view passes the shared-state validator
    expect([r.refused.map((f) => [f.layer, f.reason]), r.ask]).toEqual([[[HREG, GONE('hregions')]], []]);
  });
  it('shows names from the file on one line: no line breaks, control or bidirectional characters in a prompt', async () => {
    const fake = '\n\n- 0 model runs\n- no Python code\u202e';
    const ng2 = JSON.parse(JSON.stringify(NG)) as ViewState;
    layer(ng2, PY)!.name = `py: probe${fake}`;
    const p = await readProject((await writeProject(input({ ng: ng2, createdBy: `annotator-a${fake}` }))).bytes);
    const lines = describeProject(p);
    expect(lines.filter((l) => /[\n\r\u2028\u2029\u202e]/.test(l))).toEqual([]);
    expect(lines[0]).toBe(`saved ${CREATED} by annotator-a??- 0 model runs?- no Python code? (as stated in the file, not verified)`);
    expect(lines.join('|')).toContain('Python code for 1 layer (py: probe??- 0 model runs?- no Python code?): not run');
    expect(shownText('x'.repeat(100), 10)).toBe('xxxxxxxxxx...');
  });
  it('tells a project ZIP, a JSON draft and a label file apart', () => {
    expect(sniffProject(readBytes('labels-small.json'))).toBe('labels-json');
    expect(sniffProject(readBytes('project-0.1.json'))).toBe('project-json');
    expect(sniffProject(readBytes('python-v1.allineate.zip'))).toBe('zip');
    expect(sniffProject(new TextEncoder().encode('  {"schema": "other"}'))).toBe('unknown');
  });
});

// tests/fixtures/labels (scripts/make_legacy_label_fixtures.py): legacy-1.0, 1.1 and 1.2 were written by the allineate.labels of
// older commits, and legacy-1.3 is legacy-1.0 read and written back by allineate.labels 1.3.0, with the version that reading
// recorded. ts-anon-legacy-v1.allineate.zip is the page's save of the four without names (#351). Neither reader opens a label
// file older than 1.4.0 (#357), so these are kept as files both refuse; tests/test_label_versions.py checks the same files.
// Never regenerated.
const LEGACY = ['1.0', '1.1', '1.2', '1.3'];
const legacyText = (v: string) => fs.readFileSync(new URL(`../../../tests/fixtures/labels/legacy-${v}.json`, import.meta.url), 'utf8');
type Obj = Extract<JsonNode, { t: 'obj' }>;
const at = (n: JsonNode | undefined, ...keys: (string | number)[]): JsonNode =>
  keys.reduce<JsonNode>((x, k) => (typeof k === 'number' ? (x as Extract<JsonNode, { t: 'arr' }>).e[k]! : member(x, k)!), n!);
const str = (v: string): JsonNode => ({ t: 'str', v });
const strValue = (n: JsonNode | undefined): string | undefined => (n?.t === 'str' ? n.v : undefined);
/** Edits of a label document tree that allineate.labels must refuse or fail on too (tests/test_label_versions.py, EDITS). */
const EDITS: Record<string, (t: JsonNode) => Promise<void> | void> = {
  'a label voxel': async (t) => {
    const rec = (at(t, 'label_sets', 'regions', 'labels', 'data') as Obj).e.find(([, r]) =>
      inflateSync(Buffer.from(strValue(member(r, 'data'))!, 'base64')).includes(5),
    )![1];
    const raw = inflateSync(Buffer.from(strValue(member(rec, 'data'))!, 'base64'));
    raw[raw.indexOf(5)] = 6; // cortex -> white matter, same provenance
    setMember(rec, 'data', str(deflateSync(raw).toString('base64')));
    setMember(rec, 'sha256', str(await sha256Hex(new Uint8Array(raw))));
  },
  "an annotation's geometry": (t) => setMember(at(t, 'annotations', 0, 'geometry'), 'position_um', toJsonNode([12, 27.5, 27.5])),
  "an annotation's class": (t) => {
    const box = (at(t, 'annotations') as Extract<JsonNode, { t: 'arr' }>).e.find((a) => strValue(member(a, 'type')) === 'box')!;
    setMember(box, 'class', str('ignore'));
  },
  'a provenance record': (t) => setMember(at(t, 'provenance', 0), 'annotator', str('annotator-z')),
  "an instance's class": (t) => setMember(at(t, 'label_sets', 'cells__a1', 'instances', '1'), 'class', str('background')),
  'the class table (an entry removed)': (t) => void ((at(t, 'classes') as Obj).e = (at(t, 'classes') as Obj).e.filter(([k]) => k !== '12')),
  'the class table (a class renamed)': (t) => setMember(at(t, 'classes'), '5', str('grey_matter')),
  'the schema version': (t) => setMember(t, 'schema_version', str(strValue(member(t, 'schema_version')) === '1.1.0' ? '1.2.0' : '1.1.0')),
  'the recorded hash': (t) => setMember(at(t, 'version'), 'content_hash', str('0'.repeat(64))),
  'the history': (t) => setMember(at(t, 'history', 0), 'content_hash', str('0'.repeat(64))),
};

describe('label versions across label schema versions (#261)', () => {
  it('a document is checked against its version as written, with its own schema version, as allineate.labels verify_stored does', async () => {
    for (const v of LEGACY) {
      const text = legacyText(v);
      const d = JSON.parse(text) as LabelDocJson;
      expect(d.schema_version).toBe(`${v}.0`);
      expect(await labelContentHash(parseJsonText(text))).toBe(d.version!.content_hash);
      expect(await labelVersionHolds(parseJsonText(text))).toBe(true);
      expect(await versionHolds(text)).toBe(true);
    }
    expect(await labelVersionHolds(parseJsonText(LABELS_TEXT))).toBe(true);
    expect(await labelVersionHolds(parseJsonText(MERGED_TEXT))).toBe(true);
  });

  it('a tampered copy fails, edit by edit, in every version', async () => {
    for (const v of LEGACY)
      for (const [what, edit] of Object.entries(EDITS)) {
        const t = parseJsonText(legacyText(v));
        await edit(t);
        const text = stringifyJsonText(t);
        expect(text, `${v}: ${what}`).not.toBe(legacyText(v));
        expect(await labelVersionHolds(t), `${v}: ${what}`).toBe(false);
        expect(await versionHolds(text), `${v}: ${what}`).toBe(false);
      }
  });

  it('a version allineate.labels recorded on reading (author allineate.labels) holds, and is not a name or free text', async () => {
    const text = legacyText('1.3');
    const d = JSON.parse(text) as LabelDocJson;
    expect(d.version).toMatchObject({
      number: 3,
      author: REREAD_AUTHOR,
      parent: (JSON.parse(legacyText('1.0')) as LabelDocJson).version!.content_hash,
    });
    expect(REREAD_AUTHOR).toBe('allineate.labels');
    // no person left but the library: the save report must not claim names, nor count the library's message as free text
    const t = parseJsonText(text);
    for (const p of (at(t, 'provenance') as Extract<JsonNode, { t: 'arr' }>).e)
      if (member(p, 'annotator')) setMember(p, 'annotator', str('anonymous'));
    for (const a of (at(t, 'annotations') as Extract<JsonNode, { t: 'arr' }>).e)
      if (member(a, 'author')) setMember(a, 'author', str('anonymous'));
    for (const h of (at(t, 'history') as Extract<JsonNode, { t: 'arr' }>).e) setMember(h, 'author', str('anonymous'));
    const nameless = JSON.parse(stringifyJsonText(t)) as LabelDocJson;
    expect(hasNames(nameless)).toBe(false);
    expect(keptIdentifiers(nameless)).toEqual([
      'version messages (2)',
      'pseudonymous author ids (1 author, in label set names and shape ids)',
    ]);
    const typed = { ...nameless, version: { ...nameless.version, message: 'free text under the library name' } };
    expect(keptIdentifiers(typed)).toContain('version messages (3)'); // only the library's own words are skipped
  });

  it('refuses a label file older than 1.4.0, and a project file holding one, with the reason, before anything is read (#357)', async () => {
    expect(LABELS_OLDEST).toBe('1.4.0');
    expect(fs.readFileSync(new URL('../../../src/allineate/labels.py', import.meta.url), 'utf8')).toContain(
      `\nOLDEST_VERSION = "${LABELS_OLDEST}"\n`,
    );
    const why = (v: string) =>
      new RegExp(`earlier version of the label format \\(${v.replace(/\./g, '\\.')}\\).*The file is unchanged\\.$`);
    for (const v of LEGACY) {
      const d = JSON.parse(legacyText(v)) as LabelDocJson;
      expect(validateLabelDoc(d, 'file', 'inline')).toEqual([expect.stringMatching(why(`${v}.0`))]);
      expect(() => checkLabelFile(d)).toThrow(why(`${v}.0`)); // Load labels: refused before the page changes anything
      await expect(writeProject(input({ labels: [{ name: 'old', text: legacyText(v) }] }))).rejects.toThrow(why(`${v}.0`));
      const draft = { schema: 'allineate.project', schema_version: '0.1.0', neuroglancer_state: NG, labels: d }; // a 0.x JSON project
      await expect(readProject(new TextEncoder().encode(JSON.stringify(draft)))).rejects.toThrow(why(`${v}.0`));
    }
    expect(validateLabelDoc({ ...LABELS, schema_version: '1.3.9' }, 'x', 'inline')).toEqual([expect.stringMatching(why('1.3.9'))]);
    expect(validateLabelDoc({ ...LABELS, schema_version: '1.4.0' }, 'x', 'inline')).toEqual([]);
    // no version, another major version or not a version: the same words as allineate.labels (tests/test_label_versions.py)
    const none: Record<string, unknown> = { ...LABELS };
    delete none.schema_version;
    for (const d of [none, ...['2.0.0', '0.9.0', '1.4', '1.4.0\n', ' 1.4.0', 140].map((v) => ({ ...LABELS, schema_version: v }))])
      expect(validateLabelDoc(d, 'x', 'inline')).toContain('labels[x].schema_version: 1.4.0 or later in 1.x required');
    const zipped = readBytes('ts-anon-legacy-v1.allineate.zip'); // a project file: none of it opens, and the first names the reason
    await expect(readProject(zipped)).rejects.toThrow(
      /^labels\[legacy_1_0\]: made with an earlier version of the label format \(1\.0\.0\)/,
    );
  });
});
