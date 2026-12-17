import { encodeParams, type LayerSpec, type ViewState } from '@hwseg/core';
import { describe, expect, it } from 'vitest';
import { describeLabelExport, describeLink, isCodeLayer, linkContents, linkLayers, namesIn, pythonLines, runOf } from '../src/index.js';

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
  it('without code layers: no kind py layer is left, everything else is kept', () => {
    const r = linkLayers(layers, approved, { code: false });
    expect(r.layers.filter((l) => runOf(l)?.params.kind === 'py')).toEqual([]);
    expect(r.layers).toHaveLength(layers.length - 2);
    expect(r.left.map((x) => x.why)).toEqual(['code', 'code']);
    expect(r.layers.map((l) => l.name)).toContain('py: centroids'); // points, not code: kept (and named in the notice)
  });
});

describe('describeLabelExport / namesIn', () => {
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
  it('says what the file records: labels, the annotator and export time, loaded provenance', () => {
    const lines = describeLabelExport(doc, since);
    expect(lines[0]).toMatch(/regions \(2 chunks\); 3 outlines/);
    expect(lines.some((l) => /annotator "e2e person".*export time 2026-12-17T10:00:03Z/.test(l))).toBe(true);
    expect(lines.some((l) => /loaded from a file keep their provenance: "earlier person" \(2026-12-01T09:00:00Z\)/.test(l))).toBe(true);
    expect(lines.some((l) => /version history authors: e2e person/.test(l))).toBe(true);
  });
  it('lists every name in the file once', () => {
    expect(namesIn(doc)).toEqual(['earlier person', 'e2e person']);
    expect(namesIn({})).toEqual([]);
  });
});
