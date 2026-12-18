import { encodeParams, type LayerSpec, type ViewState } from '@hwseg/core';
import { describe, expect, it } from 'vitest';
import {
  describeLabelExport,
  describeLink,
  hasPython,
  isCodeLayer,
  isPyPointsLayer,
  linkContents,
  linkLayers,
  pythonLines,
  runOf,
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
    seg('hwseg regions', { kind: 'hregions', level: 3, box: [0, 1, 0, 1] }),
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
    expect(c.models.map((m) => m.kind)).toEqual(['hregions']); // painted labels are described by their outlines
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
    expect(r.layers.map((l) => l.name)).toEqual(['image', 'hwseg regions', 'trace outlines', 'trace: regions', 'notes']);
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
