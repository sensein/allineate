import { describe, expect, it } from 'vitest';
import { readArrangement } from '../src/compare/arrangement.js';
import { bestGrid, defaultSets, fitTo, nextImage, readViewSet, stainsIn, viewText, type ViewSet } from '../src/compare/view-set.js';

const three = { stains: ['YO', 'NN', 'LEC'] };
const shows = (s: ViewSet | undefined | null) => s?.views.map((v) => v.show.join('+'));
const made = (id: ViewSet['set'], shows_: string[], more: Partial<ViewSet> = {}): ViewSet => ({
  set: id,
  views: shows_.map((s) => ({ show: s.split('+') })),
  active: 0,
  ...more,
});

describe('the sets a slab offers', () => {
  it('has one view to step through, and every stain with all of them combined', () => {
    const sets = defaultSets(three, 'NN');
    expect(sets.map((s) => [s.set, shows(s)])).toEqual([
      ['flip', ['stain:NN']],
      ['stains', ['stain:YO', 'stain:NN', 'stain:LEC', 'stains']],
    ]);
  });
  it('offers nothing where there is nothing to compare', () => {
    expect(defaultSets({ stains: ['YO'] })).toEqual([]);
  });
  it('steps one stain at a time, round both ways, and from a combined view to the first', () => {
    expect(nextImage(three, ['stain:YO'], 1)).toEqual(['stain:NN']);
    expect(nextImage(three, ['stain:LEC'], 1)).toEqual(['stain:YO']);
    expect(nextImage(three, ['stain:YO'], -1)).toEqual(['stain:LEC']);
    expect(nextImage(three, ['stains'], 1)).toEqual(['stain:YO']);
  });
  it('knows the stains of a view, in their order', () => {
    expect(stainsIn(['stains'], three)).toEqual(three.stains);
    expect(stainsIn(['stain:LEC', 'stain:YO', 'stain:PV'], three)).toEqual(['YO', 'LEC']);
    expect([viewText(['stain:YO', 'stain:NN']), viewText(['stains'])]).toEqual(['YO + NN', 'All stains combined']);
  });
});

describe('the chosen set on the next slab', () => {
  it('is unchanged where every image exists', () => {
    const s = made('stains', ['stain:YO', 'stain:NN', 'stain:LEC', 'stains'], { active: 2 });
    s.views[1]!.own = { x: 1, y: 2, um: 3, z: 4 };
    expect(fitTo(s, three)).toEqual({ set: s, note: '' });
  });
  it('has the stains of that slab, in the same layout', () => {
    const r = fitTo(made('stains', ['stain:YO', 'stain:NN', 'stains'], { layout: 'row' }), { stains: ['YO', 'PV', 'CR'] });
    expect([shows(r.set), r.set?.layout, r.note]).toEqual([['stain:YO', 'stain:PV', 'stain:CR', 'stains'], 'row', '']);
  });
  it('says which stains have no view of their own', () => {
    const r = fitTo(made('stains', ['stains']), { stains: ['A', 'B', 'C', 'D', 'E'] });
    expect([shows(r.set), r.note]).toEqual([
      ['stain:A', 'stain:B', 'stain:C', 'stains'],
      'D and E: only in the combined view, four views at most.',
    ]);
  });
  it('leaves out what is missing and says so', () => {
    const two = { stains: ['YO', 'NN'] };
    const flip = fitTo(made('flip', ['stain:LEC']), two, 'NN');
    expect([shows(flip.set), flip.note]).toEqual([['stain:NN'], 'This slab has no LEC. NN is shown.']);
    const own = fitTo(made('stains', ['stain:LEC', 'stain:NN+stain:LEC'], { active: 1, changed: true }), two);
    expect([shows(own.set), own.set?.active, own.note]).toEqual([
      ['stain:NN'],
      0,
      'This slab has no LEC. The views stay as chosen for the next one.',
    ]);
  });
  it('waits where there is one stain', () => {
    const r = fitTo(made('stains', ['stains']), { stains: ['YO'] });
    expect(r.set).toBeNull();
    expect(r.note).toContain('Stains comes back');
  });
});

describe('the layout', () => {
  it('is the grid that draws the images largest', () => {
    expect(bestGrid(4, 1400, 900, 2)).toMatchObject({ columns: 2, rows: 2, width: 700 });
    expect(bestGrid(3, 1400, 500, 1)).toMatchObject({ columns: 3, rows: 1 });
    expect(bestGrid(3, 600, 1400, 2)).toMatchObject({ columns: 1, rows: 3, width: 600 });
    expect(bestGrid(4, 1400, 900, 2, 'row')).toMatchObject({ columns: 4, rows: 1, width: 350 });
    expect(bestGrid(2, 1000, 400, 1, 'column', 30).width).toBe(170);
  });
});

describe('a set from a link or a file', () => {
  it('comes back as it was written, and is told from the arrangement of a stack', () => {
    const s = made('stains', ['stain:YO', 'stain:NN+stain:LEC'], { active: 1, layout: 'single', changed: true });
    s.views[0]!.own = { x: 1, y: 2, um: 0.5, z: 3 };
    expect(readViewSet(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(readArrangement(s, 5)).toBeNull();
    const stack = { views: [{ plane: 2 }, { plane: 3, own: { x: 1, y: 2, um: 3 } }], active: 1 };
    expect(readViewSet(stack)).toBeNull();
    expect(readArrangement(stack, 5)).toEqual(stack);
  });
  it('drops what is not known', () => {
    for (const x of [null, 1, 'flip', [], {}, { set: 'x', views: [{ show: ['stains'] }] }, { set: 'flip', views: [{ show: ['<img>'] }] }])
      expect(readViewSet(x)).toBeNull();
    const r = readViewSet({ set: 'stains', views: Array(9).fill({ show: ['stains', 7, 'stains'], own: { x: 'a' } }), active: 8 });
    expect(r).toEqual(made('stains', ['stains', 'stains', 'stains', 'stains']));
  });
});
