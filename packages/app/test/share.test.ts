import { ANONYMIZED_MESSAGE } from '@allineate/annotate';
import { encodeParams, type LayerSpec, type ViewState } from '@allineate/core';
import { describe, expect, it } from 'vitest';
import {
  commentsLine,
  describeKeptNames,
  describeLabelExport,
  describeLink,
  hasPython,
  isCodeLayer,
  isPyPointsLayer,
  linkContents,
  linkLayers,
  namesInLabels,
  NOTES_FIELD,
  otherIdentifiers,
  pythonLines,
  runOf,
  typedNames,
  shownName,
} from '../src/index.js';

const BASE = 'https://example.org/allineate/';
const seg = (name: string, params: Record<string, unknown>, stamp = 'k1'): LayerSpec => ({
  name,
  type: 'segmentation',
  source: { url: `precomputed://${BASE}virtual/seg/${encodeParams(params)}.${stamp}`, transform: { outputDimensions: {} } },
});
const PY = 'import numpy as np\nv = await ng.read()\nprint(v)\n';
const view: ViewState = {
  layers: [
    { name: 'image', type: 'image', source: 'zarr://https://dandiarchive.s3.amazonaws.com/zarr/0f0e/' },
    seg('allineate tissue segmentation', { kind: 'onnx', model: 'unet3d_tissue', level: 3, box: [0, 1, 0, 1] }),
    seg('py: blobs', { kind: 'py', name: 'blobs', code: PY, view: { level: 2 } }),
    seg('py: other', { kind: 'py', name: 'other', code: 'x = 1', view: { level: 2 } }),
    { name: 'py: centroids', type: 'annotation', source: 'local://annotations', annotations: [{}, {}, {}] },
    { name: 'trace outlines', type: 'annotation', source: 'local://annotations', annotations: [{}, {}] },
    {
      name: 'trace: regions',
      type: 'segmentation',
      source: `precomputed://${BASE}virtual/seg/${encodeParams({ kind: 'trace', doc: 'd' })}.3`,
    },
    { name: 'notes', type: 'annotation', source: 'local://annotations', annotations: [] },
  ],
};

describe('runOf / isCodeLayer / pythonLines', () => {
  it('decodes the run parameters of our segmentation layers only', () => {
    expect(runOf(view.layers![2]!)).toMatchObject({ params: { kind: 'py', name: 'blobs', code: PY } });
    expect(runOf(view.layers![2]!)!.id).not.toContain('.');
    expect(runOf(view.layers![0]!)).toBeNull();
    expect(runOf({ name: 'x', type: 'segmentation', source: 'precomputed://https://other.example/seg' })).toBeNull();
    expect(runOf({ name: 'x', type: 'segmentation', source: `precomputed://${BASE}virtual/seg/not*base64` })).toBeNull();
    expect(view.layers!.filter(isCodeLayer).map((l) => l.name)).toEqual(['py: blobs', 'py: other']);
    expect(view.layers!.filter(isPyPointsLayer).map((l) => l.name)).toEqual(['py: centroids']);
  });
  it('counts lines as Python does', () => {
    expect(pythonLines('')).toBe(0);
    expect(pythonLines('a')).toBe(1);
    expect(pythonLines('a\n')).toBe(1);
    expect(pythonLines('a\nb')).toBe(2);
    expect(pythonLines('a\r\nb\rc\n')).toBe(3);
    expect(pythonLines(PY)).toBe(3);
  });
});

describe('linkContents / describeLink', () => {
  it('groups the layers by what they reveal', () => {
    const c = linkContents(view, (l) => l.name !== 'py: other');
    expect(c.images).toEqual(['image']);
    expect(c.models.map((m) => m.kind)).toEqual(['onnx']); // painted labels are described by their outlines
    expect(c.code).toEqual([
      { name: 'py: blobs', lines: 3, bytes: PY.length, approved: true },
      { name: 'py: other', lines: 1, bytes: 5, approved: false },
    ]);
    expect(c.pyAnnotations).toEqual([{ name: 'py: centroids', points: 3 }]);
    expect(c.outlines).toBe(2);
    expect(c.other).toEqual(['notes']);
    const lines = describeLink(c);
    expect(lines).toContain('Python code of "py: blobs": 3 lines');
    expect(lines).toContain('Python code of "py: other": 1 line (not approved on this page)');
    expect(lines).toContain('Python annotation layer "py: centroids": 3 points');
    expect(lines.some((l) => /2 traced outlines/.test(l))).toBe(true);
  });
  it('says the names that somebody typed for shapes, and takes a damaged description for none', () => {
    const outline = (d: unknown) => ({ description: typeof d === 'string' ? d : JSON.stringify(d) });
    const of = (...ds: unknown[]) =>
      linkContents({ layers: [{ name: 'trace outlines', type: 'annotation', annotations: ds.map(outline) } as LayerSpec] });
    const c = of(
      { sid: 'a', name: 'Ann Smith did this' },
      { sid: 'b' },
      { sid: 'c', name: 'Left edge' },
      { sid: 'd', name: 7 },
      'not json',
      null,
    );
    expect([c.outlines, c.names]).toEqual([6, ['Ann Smith did this', 'Left edge']]);
    expect(describeLink(c)).toContain('names typed for 2 shapes: free text, as written');
    expect(describeLink(of({ sid: 'b' })).join()).not.toMatch(/typed/);
  });
  it('says only the view for an empty view', () => {
    expect(describeLink(linkContents({}))).toHaveLength(1);
    expect(hasPython(linkContents({}))).toBe(false);
  });
  it('counts Python annotation points as Python too: the copy notice is shown for them alone', () => {
    const points = linkContents({ layers: view.layers!.filter((l) => !isCodeLayer(l)) });
    expect(points.code).toEqual([]);
    expect(hasPython(points)).toBe(true);
    expect(hasPython(linkContents({ layers: view.layers!.filter((l) => !isCodeLayer(l) && !isPyPointsLayer(l)) }))).toBe(false);
  });
});

describe('linkLayers', () => {
  const layers = view.layers!;
  const approved = (l: LayerSpec) => l.name !== 'py: other';
  it('leaves out layers whose code may not run here, by default', () => {
    const r = linkLayers(layers, approved);
    expect(r.layers.map((l) => l.name)).not.toContain('py: other');
    expect(r.layers.map((l) => l.name)).toContain('py: blobs');
    expect(r.left).toEqual([{ name: 'py: other', why: 'not approved' }]);
  });
  it('keeps them when the person asks', () => {
    expect(linkLayers(layers, approved, { unapproved: true }).left).toEqual([]);
  });
  it('without Python layers: no kind py layer and no Python annotation points are left, everything else is kept', () => {
    const r = linkLayers(layers, approved, { python: false });
    expect(r.layers.filter((l) => runOf(l)?.params.kind === 'py' || isPyPointsLayer(l))).toEqual([]);
    expect(r.layers).toHaveLength(layers.length - 3);
    expect(r.left).toEqual([
      { name: 'py: blobs', why: 'code' },
      { name: 'py: other', why: 'code' },
      { name: 'py: centroids', why: 'points' },
    ]);
    expect(r.layers.map((l) => l.name)).toEqual(['image', 'allineate tissue segmentation', 'trace outlines', 'trace: regions', 'notes']);
  });
});

describe('describeLabelExport', () => {
  const since = '2026-12-17T10:00:00Z';
  const doc = {
    label_sets: { regions: { kind: 'semantic', labels: { data: { '0.0.0': {}, '0.0.1': {} } } } },
    provenance: [
      { id: 1, source: 'human', annotator: 'earlier person', date: '2026-12-01T09:00:00Z', tool: 'allineate.trace' },
      { id: 2, source: 'human', annotator: 'e2e person', date: '2026-12-17T10:00:03Z', tool: 'allineate.trace' },
    ],
    annotations: [{}, {}, {}],
    version: { author: 'e2e person' },
  };
  const until = '2026-12-17T10:00:04Z';
  it('says what the file records: labels, the annotator and export time, loaded provenance', () => {
    const lines = describeLabelExport(doc, since, until);
    expect(lines[0]).toMatch(/regions \(2 chunks\); 3 outlines/);
    expect(lines.some((l) => /annotator "e2e person".*export time 2026-12-17T10:00:03Z/.test(l))).toBe(true);
    expect(lines.some((l) => /loaded from a file keep their provenance: "earlier person" \(2026-12-01T09:00:00Z\)/.test(l))).toBe(true);
    expect(lines.some((l) => /version history authors: e2e person/.test(l))).toBe(true);
  });
  it('says how many shapes are lines or outlines without an area', () => {
    const drawn = (fill: boolean) => ({ properties: { tool: 'trace', fill } });
    const lines = (l: object[]) => describeLabelExport({ ...doc, annotations: l } as never, since, until);
    expect(lines([drawn(false), drawn(true), drawn(false)])).toContain('2 shapes are not filled: outlines only, no area');
    expect(lines([drawn(false)])).toContain('1 shape is not filled: outlines only, no area');
    expect(lines([drawn(true), {}]).join()).not.toMatch(/not filled/);
  });
  it('says how many shapes have a name that somebody typed, also in what stays without the current name', () => {
    const named = { ...doc, annotations: [{ properties: { name: 'Ann Smith did this' } }, { properties: {} }, {}] };
    expect(typedNames(named)).toEqual(['Ann Smith did this']);
    expect(describeLabelExport(named, since, until)).toContain('names typed for 1 shape: free text, as written');
    expect(describeLabelExport(doc, since, until).join()).not.toMatch(/typed/);
    expect(describeKeptNames(named, 'Bob').lines.join()).toContain('names typed for shapes (1)');
  });
  it("takes a loaded record dated in the future for a loaded one, not for the person's own", () => {
    const future = {
      ...doc,
      provenance: [...doc.provenance, { id: 3, source: 'human', annotator: 'time traveller', date: '2099-01-01T00:00:00Z' }],
    };
    const lines = describeLabelExport(future, since, until);
    expect(lines.filter((l) => /^your labels/.test(l))).toHaveLength(1);
    expect(lines.some((l) => /^your labels.*time traveller/.test(l))).toBe(false);
    expect(lines.some((l) => /loaded from a file keep their provenance: .*"time traveller" \(2099-01-01T00:00:00Z\)/.test(l))).toBe(true);
  });
});

describe('namesInLabels / describeKeptNames ("Omit my current name", review of #90)', () => {
  // the review's case: a label file credited to Alice, with a merged record (allineate.merge, #63: a pseudonymous author id as
  // annotator, params.identity with the display name and the original annotator; a draft's params.exported_annotator; a
  // display name written into notes), loaded in a tab where Bob traces and then omits his name. This is the file that
  // button writes.
  const omitted = {
    label_sets: { regions: {}, regions__a7: {}, regions__candidate: {} },
    provenance: [
      { id: 1, source: 'human', annotator: 'Alice', date: '2026-12-01T09:00:00Z', tool: 'allineate.trace' },
      {
        id: 2,
        source: 'human',
        annotator: 'a7',
        date: '2026-12-02T09:00:00Z',
        tool: 'allineate.trace',
        notes: 'Alice Liddell',
        params: {
          identity: { annotator: 'alice.l', display_name: 'Alice L.' },
          exported_annotator: 'alice.old',
          key: 'pub-a7',
          sig: 'ecdsa',
        },
      },
      { id: 3, source: 'human', annotator: 'anonymous', date: '2026-12-19T10:00:00Z', tool: 'allineate.trace' },
    ],
    version: { author: 'Alice', message: 'merged' },
    history: [{ author: 'Alice A.', message: 'first labels' }, { author: 'anonymous' }],
  };
  it('finds every name in the name fields (as a project saved without names changes them), then the notes', () => {
    expect(namesInLabels(omitted)).toEqual([
      { name: 'Alice', fields: ['provenance[].annotator', 'version.author'] },
      { name: 'a7', fields: ['provenance[].annotator'] },
      { name: 'alice.l', fields: ['provenance[].params.identity.annotator'] },
      { name: 'Alice L.', fields: ['provenance[].params.identity.display_name'] },
      { name: 'alice.old', fields: ['provenance[].params.exported_annotator'] },
      { name: 'Alice A.', fields: ['history[].author'] },
      { name: 'Alice Liddell', fields: [NOTES_FIELD] },
    ]);
    expect(
      namesInLabels({ provenance: [{ annotator: 'anonymous', notes: '  ', params: { exported_annotator: 7, identity: 'x' } }] }),
    ).toEqual([]);
  });
  it('finds the authors of the shapes in the file (#145), after the provenance, version and history names', () => {
    const withShapes = {
      ...omitted,
      annotations: [{ id: 's1', author: 'Alice' }, { id: 's2', author: 'anonymous' }, { id: 's3', author: 'Carol' }, 'x', null],
    };
    expect(namesInLabels(withShapes)).toEqual([
      { name: 'Alice', fields: ['provenance[].annotator', 'version.author', 'annotations[].author'] },
      { name: 'a7', fields: ['provenance[].annotator'] },
      { name: 'alice.l', fields: ['provenance[].params.identity.annotator'] },
      { name: 'Alice L.', fields: ['provenance[].params.identity.display_name'] },
      { name: 'alice.old', fields: ['provenance[].params.exported_annotator'] },
      { name: 'Alice A.', fields: ['history[].author'] },
      { name: 'Carol', fields: ['annotations[].author'] },
      { name: 'Alice Liddell', fields: [NOTES_FIELD] },
    ]);
    expect(describeKeptNames({ annotations: [{ author: 'Carol' }] }, 'Bob').lines[0]).toBe('"Carol": annotations[].author');
  });
  it('lists who edited a loaded shape (properties.edited_by, #254) among the names that stay', () => {
    const doc = {
      annotations: [
        { author: 'Carol', properties: { edited_by: 'Dave' } },
        { author: 'Dave', properties: { edited_by: 'anonymous' } },
        { properties: 'x' },
      ],
    };
    expect(namesInLabels(doc)).toEqual([
      { name: 'Carol', fields: ['annotations[].author'] },
      { name: 'Dave', fields: ['annotations[].author', 'annotations[].properties.edited_by'] },
    ]);
    expect(describeKeptNames({ annotations: [{ author: 'Carol', properties: { edited_by: 'Dave' } }] }, 'Bob').lines.slice(0, 2)).toEqual([
      '"Carol": annotations[].author',
      '"Dave": annotations[].properties.edited_by',
    ]);
  });
  it('lists what else may identify someone: messages, pseudonymous ids in set names, signing records', () => {
    expect(otherIdentifiers(omitted)).toEqual([
      'version messages (2)',
      'pseudonymous author ids in the names of label sets and in shape ids (a7)',
      'signing keys and signatures (1 provenance record)',
    ]);
    expect(otherIdentifiers({ label_sets: { regions: {} }, provenance: [{ params: { level: 3 } }] })).toEqual([]);
    // the message a project saved without names records (#59) names nobody; any other message counts
    const saved = ANONYMIZED_MESSAGE;
    expect(otherIdentifiers({ version: { author: 'anonymous', message: saved }, history: [{ message: '' }] })).toEqual([]);
    expect(otherIdentifiers({ version: { message: saved }, history: [{ message: 'traced by Alice' }] })).toEqual(['version messages (1)']);
  });
  it('says that omitting the current name changes only the records this export adds, and names what stays', () => {
    const k = describeKeptNames(omitted, 'Bob');
    expect(k.intro).toBe(
      '"Omit my current name" writes "anonymous" instead of "Bob" in the records this export adds, and changes nothing else. ' +
        'These names stay in the file either way:',
    );
    expect(k.lines).toEqual([
      '"Alice": provenance[].annotator, version.author',
      '"a7": provenance[].annotator',
      '"alice.l": provenance[].params.identity.annotator',
      '"Alice L.": provenance[].params.identity.display_name',
      '"alice.old": provenance[].params.exported_annotator',
      '"Alice A.": history[].author',
      '"Alice Liddell": provenance[].notes (free text)',
      'also kept as written: version messages (2); pseudonymous author ids in the names of label sets and in shape ids (a7); ' +
        'signing keys and signatures (1 provenance record)',
      'A de-identified export, which would remove every name, is not built yet (issues #121 and #129).',
    ]);
    expect(k.lines.some((l) => l.includes('Bob'))).toBe(false);
  });
  it('says so when no other name is in the file, and when the panel has no name', () => {
    const own = { provenance: [{ id: 1, annotator: 'anonymous' }] };
    expect(describeKeptNames(own, 'Bob')).toEqual({
      intro:
        '"Omit my current name" writes "anonymous" instead of "Bob" in the records this export adds, and changes nothing else. No other names are in the file.',
      lines: [],
    });
    expect(describeKeptNames(own, 'anonymous')).toEqual({ intro: 'No names are in the file.', lines: [] });
    expect(describeKeptNames(omitted, 'anonymous').intro).toBe('These names stay in the file:');
  });
  it('shows names from a file with characters that could reorder the sentence as "?"', () => {
    const k = describeKeptNames({ provenance: [{ annotator: 'Al\u202eice' }] }, 'B\u200bob');
    expect(k.lines[0]).toBe('"Al?ice": provenance[].annotator');
    expect(k.intro).toContain('instead of "B?ob"');
    expect(shownName('a\nb\u2028c\u0007d\ue000e caf\u00e9')).toBe('a?b?c?d?e caf\u00e9');
    expect(shownName('x'.repeat(130))).toBe('x'.repeat(120) + '…');
  });
});

describe('comments on shapes (#462)', () => {
  const rec = (by: string, text: string) => ({
    id: 'k3J9xQ_w0bTz5LrA',
    shape: 's1',
    by,
    at: '2026-12-25T21:18:13.123Z',
    kind: 'comment.add',
    text,
  });
  const doc = {
    annotations: [
      { id: 's1', properties: { records: [rec('Ana', 'Is this the edge?')] } },
      { id: 's2', properties: {} },
    ],
  };
  it('a file says that it holds them, and who wrote them', () => {
    expect(commentsLine([doc, doc])).toBe('2 comments on 2 shapes: free text, as written');
    expect(commentsLine([{ annotations: [{ id: 's2' }, null] }, {}])).toBe('');
    expect(describeLabelExport(doc as never, '2026-01-01', '2026-01-02')).toContain('1 comment on 1 shape: free text, as written');
    expect(namesInLabels(doc)).toEqual([{ name: 'Ana', fields: ['annotations[].properties.records[].by'] }]);
    expect(otherIdentifiers(doc)).toEqual(['the texts of comments (1)']);
  });
  it('the history of a shape names who edited or deleted it, who drew it, and who made what an edit replaced (#451)', () => {
    const from = { source: 'human', annotator: 'Ana' };
    const shape = { id: 's1', properties: { records: [{ ...rec('Ben', ''), kind: 'shape.outline', text: undefined, from }] } };
    const gone = [
      { id: 'gone0001', shape: 's2', by: 'Cy', at: '2026-12-26T10:00:00.000Z', kind: 'shape.delete', of: 's2', author: 'Dee', from },
    ];
    expect(namesInLabels({ annotations: [shape], records: gone })).toEqual([
      { name: 'Ben', fields: ['annotations[].properties.records[].by'] },
      { name: 'Ana', fields: ['annotations[].properties.records[].from.annotator', 'records[].from.annotator'] },
      { name: 'Cy', fields: ['records[].by'] },
      { name: 'Dee', fields: ['records[].author'] },
    ]);
  });
  it('a list that is no list of comments is none', () => {
    const odd = { annotations: [{ properties: { records: 'x' } }, { properties: { records: [null, 7, { by: 3 }] } }] };
    expect(commentsLine([odd])).toBe('');
    expect(namesInLabels(odd)).toEqual([]);
  });
});
