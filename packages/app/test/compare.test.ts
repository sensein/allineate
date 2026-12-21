// Compare presets and the empty state (issue #151).
import { describe, expect, it } from 'vitest';
import { compareIsEmpty, comparePresets, COMPARE_EMPTY, COMPARE_EXPLAINER, isLabelLayer } from '../src/modes/state.js';

const img = { name: 'slab (10 strips, stitched)', type: 'image' };
const nn = { name: 'NN (10 strips)', type: 'image', visible: false };
const lec = { name: 'LEC (10 strips)', type: 'image', visible: false };
const labels = { name: 'trace: regions', type: 'segmentation' };
const outlines = { name: 'trace outlines', type: 'annotation' };
const m1 = { name: 'allineate regions', type: 'segmentation' };
const m2 = { name: 'python blobs', type: 'segmentation' };
const chans = [
  { stain: 'YO', layer: img.name },
  { stain: 'NN', layer: nn.name },
  { stain: 'LEC', layer: lec.name },
];
const byId = (ps: ReturnType<typeof comparePresets>) => Object.fromEntries(ps.map((p) => [p.id, p]));

describe('Compare presets', () => {
  it('says what Compare is for, and what to do when there is nothing to compare', () => {
    expect(COMPARE_EXPLAINER).toMatch(/side by side/);
    expect(COMPARE_EXPLAINER).toMatch(/position, zoom and plane/);
    expect(COMPARE_EMPTY).toBe('Run a model or draw an annotation to compare.');
  });
  it('a lone image: every preset off, each says what it needs; the empty state shows', () => {
    const p = byId(comparePresets([img, outlines], [chans[0]!]));
    expect(Object.values(p).every((x) => !x.enabled)).toBe(true);
    expect(p['model-vs-labels']!.hint).toMatch(/model result.*labels/);
    expect(p['two-stains']!.hint).toMatch(/two or more stains/);
    expect(p['two-annotators']!.hint).toMatch(/#25/);
    expect(compareIsEmpty([img, outlines], [chans[0]!])).toBe(true);
  });
  it('model output vs your labels: the image under each side, labels with their outlines in A, the model in B', () => {
    const p = byId(comparePresets([img, labels, outlines, m1], [chans[0]!]))['model-vs-labels']!;
    expect(p.enabled).toBe(true);
    expect(p.a).toEqual([img.name, labels.name, outlines.name]);
    expect(p.b).toEqual([img.name, m1.name]);
    expect(p.show).toEqual([m1.name, labels.name]);
  });
  it('two stains of the same slab: the main stain in A, the next in B, both shown', () => {
    const p = byId(comparePresets([img, nn, lec], chans))['two-stains']!;
    expect(p.enabled).toBe(true);
    expect(p.label).toBe('Two stains of the same slab (YO vs NN)');
    expect(p.a).toEqual([img.name]);
    expect(p.b).toEqual([nn.name]);
    expect(p.show).toEqual([img.name, nn.name]);
    expect(compareIsEmpty([img, nn, lec], chans)).toBe(false);
  });
  it('a channel the view no longer has does not count', () => {
    expect(byId(comparePresets([img], chans))['two-stains']!.enabled).toBe(false);
  });
  it('two models: one result per side over the image', () => {
    const p = byId(comparePresets([img, m1, m2], [chans[0]!]))['two-models']!;
    expect(p.enabled).toBe(true);
    expect(p.a).toEqual([img.name, m1.name]);
    expect(p.b).toEqual([img.name, m2.name]);
  });
  it('two annotators stays off until #25', () => {
    expect(byId(comparePresets([img, labels, m1, m2, nn], chans))['two-annotators']!.enabled).toBe(false);
  });
  it('labels are the filled trace layers, not the outline layer alone', () => {
    expect(isLabelLayer(labels)).toBe(true);
    expect(isLabelLayer(outlines)).toBe(false);
    expect(isLabelLayer(m1)).toBe(false);
  });
});
