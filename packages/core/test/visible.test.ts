// Field-of-view visibility line (issue #158): scale rules from demo/models/fov_labels.json, content from the last model run.
import fs from 'node:fs';
import { contentFromRun, runMatchesView, scaleVisible, viewScale, visibleLabels, visibleText, type FovRules } from '@legacy/visible.js';
import { describe, expect, it } from 'vitest';

const rules = JSON.parse(fs.readFileSync(new URL('../../../demo/models/fov_labels.json', import.meta.url), 'utf8')) as FovRules;
const ids = (umPerPx: number, fovUm: number, content: Parameters<typeof visibleLabels>[1]['content'] = null) =>
  visibleLabels(rules, { umPerPx, fovUm, content }).labels.map((l) => l.id);

describe('fov_labels.json', () => {
  it('has the eleven labels with ontology terms (background is a text label); region labels are marked', () => {
    expect(rules.schema).toBe('hwseg.fov_labels');
    expect(rules.labels.map((l) => l.id)).toEqual([
      'whole_brain',
      'hemisphere',
      'brainstem',
      'cerebellum',
      'cortex',
      'white_matter',
      'striatum',
      'laminae',
      'cells',
      'vessels',
      'background',
    ]);
    expect(rules.labels.filter((l) => l.needs_region).map((l) => l.id)).toEqual([
      'whole_brain',
      'hemisphere',
      'brainstem',
      'cerebellum',
      'striatum',
    ]);
    for (const l of rules.labels) {
      if (l.id === 'background') expect(l.term).toBeNull();
      else expect(l.term).toMatch(/^(UBERON|CL):\d{7}$/);
    }
  });
});

describe('scale rules', () => {
  const by = (id: string) => rules.labels.find((l) => l.id === id)!;
  it('applies the pixel-size ceiling and the field-of-view floor', () => {
    expect(scaleVisible(by('cells'), 2.4, 300)).toBe(true);
    expect(scaleVisible(by('cells'), 20, 2560)).toBe(false);
    expect(scaleVisible(by('laminae'), 20, 2560)).toBe(true);
    expect(scaleVisible(by('laminae'), 20, 500)).toBe(false);
    expect(scaleVisible(by('whole_brain'), 1000, 150000)).toBe(true);
    expect(scaleVisible(by('background'), 1e6, 0)).toBe(true);
  });
  it('lists cells and vessels at cell scale and cortex, white matter and laminae at mid scale', () => {
    expect(ids(2.4, 300)).toEqual(['cells', 'vessels']);
    expect(ids(20, 2560)).toEqual(['cortex', 'white_matter', 'laminae', 'vessels']);
    expect(ids(1000, 150000)).toEqual([]);
    expect(visibleLabels(rules, { umPerPx: 1000, fovUm: 150000 }).unchecked).toEqual(['brain', 'cerebral hemisphere']);
    expect(ids(185, 20000)).toEqual(['cortex', 'white_matter']);
  });
});

describe('content from a model run', () => {
  it('drops labels the run contradicts and claims background only when there is no tissue', () => {
    const hreg = { hregions: true, level: 3, counts: [9000, 10, 10, 10, 10, 10, 10, 940, 0] };
    const c = contentFromRun(hreg)!;
    expect(c.wm).toBeCloseTo(0.094, 3);
    expect(ids(20, 2560, c)).toEqual(['white_matter', 'vessels']);
    expect(ids(20, 2560, { tissue: 0.001 })).toEqual(['background']);
    expect(ids(2.4, 300, contentFromRun({ n: 0, model: 'hier_cells', level: 0 }))).toEqual(['vessels']);
    expect(contentFromRun(null)).toBeNull();
  });
  it('names the labels the run checked and the ones by scale only', () => {
    const hreg = contentFromRun({ hregions: true, level: 3, counts: [0, 100, 100, 100, 100, 100, 100, 400, 0] });
    const res = visibleLabels(rules, { umPerPx: 20, fovUm: 2560, content: hreg });
    expect(res.checked).toEqual(['cerebral cortex', 'white matter']);
    expect(res.scaleOnly).toEqual(['layer of neocortex', 'blood vessel']);
    expect(visibleText(res)).toBe(
      'cerebral cortex, white matter, layer of neocortex, blood vessel ' +
        '(cerebral cortex, white matter checked by the last run; layer of neocortex, blood vessel by scale only)',
    );
    const cells = visibleLabels(rules, { umPerPx: 2.4, fovUm: 300, content: contentFromRun({ n: 12, model: 'hier_cells', level: 0 }) });
    expect(visibleText(cells)).toBe('cell, blood vessel (cell checked by the last run; blood vessel by scale only)');
    expect(contentFromRun({ regions: true, tissuePct: 50, wmPct: 10, level: 2 })!.checked).toEqual(['background', 'white_matter']);
  });
  it('writes the line with its basis', () => {
    expect(visibleText(visibleLabels(rules, { umPerPx: 20, fovUm: 2560 }))).toBe(
      'cerebral cortex, white matter, layer of neocortex, blood vessel (by scale only; run a model to check the content)',
    );
    expect(visibleText(visibleLabels(rules, { umPerPx: 20, fovUm: 2560, stale: true }))).toBe(
      'cerebral cortex, white matter, layer of neocortex, blood vessel (by scale only; the last model run was on another view)',
    );
    expect(visibleText({ labels: [], basis: 'scale+model' })).toBe('nothing at this scale (checked by the last run)');
    expect(visibleText(visibleLabels(rules, { umPerPx: 185, fovUm: 20000 }))).toBe(
      'cerebral cortex, white matter (by scale only; run a model to check the content; brain regions not checked)',
    );
  });
});

describe('runMatchesView', () => {
  const last = {
    hregions: true,
    level: 2,
    umPerPx: 10,
    fovG: [
      [1000, 2000],
      [500, 1500],
    ],
    zG: 40,
    counts: [1, 1, 0, 0, 0, 0, 0, 0, 0],
  };
  const view = (umPerPx: number, x: number, y: number, z: number) => ({ umPerPx, fovUm: 1000, center: { x, y, z } });
  it('uses a run only on its own level, place and plane', () => {
    expect(runMatchesView(last, view(10, 1500, 1000, 41.5))).toBe(true);
    expect(runMatchesView(last, view(12, 1500, 1000, 41.5))).toBe(true);
    expect(runMatchesView(last, view(20, 1500, 1000, 41.5))).toBe(false);
    expect(runMatchesView(last, view(10, 2500, 1000, 41.5))).toBe(false);
    expect(runMatchesView(last, view(10, 1500, 1000, 60))).toBe(false);
    expect(runMatchesView({ hregions: true, level: 2, counts: [] }, view(10, 1500, 1000, 41.5))).toBe(false);
    expect(runMatchesView(null, view(10, 1500, 1000, 41.5))).toBe(false);
  });
});

describe('viewScale', () => {
  it('reads micrometers per pixel from the Neuroglancer state', () => {
    const v = viewScale({ dimensions: { x: [2.5e-6, 'm'] }, crossSectionScale: 4 }, { width: 800, height: 600 })!;
    expect(v.umPerPx).toBeCloseTo(10, 9);
    expect(v.fovUm).toBeCloseTo(6000, 6);
    expect(v.center).toBeNull();
    const w = viewScale(
      { dimensions: { x: [2.5e-6, 'm'], y: [2.5e-6, 'm'], z: [5e-6, 'm'] }, crossSectionScale: 4, position: [10, 20, 30] },
      { width: 800, height: 600 },
    )!;
    expect(w.center).toEqual({ x: 10, y: 20, z: 30 });
    expect(viewScale({}, { width: 800, height: 600 })).toBeNull();
  });
});
