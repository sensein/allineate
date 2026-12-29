import { describe, expect, it } from 'vitest';
import { readArrangement } from '../src/compare/arrangement.js';
import {
  bestGrid,
  choicesOf,
  defaultSets,
  fitTo,
  inColors,
  nextImage,
  onImages,
  pressed,
  readViewSet,
  resultOver,
  resultsAgain,
  setName,
  stainsIn,
  viewText,
  type ViewSet,
} from '../src/compare/view-set.js';

const three = { stains: ['YO', 'NN', 'LEC'] };
const shows = (s: ViewSet | undefined | null) => s?.views.map((v) => v.show.join('+'));
const made = (id: ViewSet['set'], shows_: string[], more: Partial<ViewSet> = {}): ViewSet => ({
  set: id,
  views: shows_.map((s) => ({ show: s.split('+') })),
  active: 0,
  ...more,
});

describe('the choices of a section, side by side', () => {
  const choices = ['mri', 'stain:DF', 'image:BF', 'image:Nissl'].map((role) => ({ role, name: role }));
  const has = { stains: ['DF'], images: ['DF', 'BF'], choices };
  it('are there where images stand side by side', () => {
    expect(choicesOf(has, made('mri', ['mri', 'stain:DF']))).toBe(choices);
    expect(choicesOf(has, made('flip', ['stain:DF']))).toBeNull();
    expect(choicesOf(has, null)).toBeNull();
    expect(choicesOf(three, made('mri', ['mri', 'stains']))).toBeNull();
  });
  it('each is on or off by itself, at its place in the row', () => {
    const s = made('mri', ['mri', 'image:BF']);
    expect(pressed(choices, s, 'image:BF')).toEqual({ off: [1] });
    expect(pressed(choices, s, 'stain:DF')).toEqual({ at: 1 });
    expect(pressed(choices, s, 'image:Nissl')).toEqual({ at: 2 });
    expect(pressed(choices, made('mri', ['image:BF']), 'image:BF')).toHaveProperty('no');
    expect(pressed(choices, made('mri', ['image:BF', 'image:BF']), 'image:BF')).toHaveProperty('no');
    expect(pressed(choices, made('mri', ['mri', 'stain:DF', 'next', 'before']), 'image:BF')).toHaveProperty('no');
  });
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

describe('two samples side by side', () => {
  const near = { ...three, near: ['next', 'before'] };
  it('is this one and the next, and stays so on the next', () => {
    const s = defaultSets(near, 'NN').find((q) => q.set === 'samples')!;
    expect(shows(s)).toEqual(['stain:NN', 'next']);
    expect(fitTo(s, near, 'NN')).toEqual({ set: s, note: '' });
    expect(viewText(['slab:MITU01/91/YO'])).toBe('MITU01 91 YO');
  });
  it('at the end of the list shows the one before, and says why', () => {
    const s = defaultSets(near, 'NN').find((q) => q.set === 'samples')!;
    const r = fitTo(s, { ...three, near: ['before'], missing: { next: 'This is the last sample in the list.' } }, 'NN');
    expect([shows(r.set), r.note]).toEqual([['stain:NN', 'before'], 'This is the last sample in the list.']);
  });
  it('keeps a sample that was named, also where there is one stain', () => {
    const s = made('samples', ['stain:YO', 'slab:MITU01/91/YO'], { changed: true });
    expect(fitTo(s, { stains: ['YO'], near: ['next', 'slab:MITU01/91/YO'] })).toEqual({ set: s, note: '' });
    expect(readViewSet({ v: 2, ...JSON.parse(JSON.stringify(s)) })).toEqual(s);
    expect(readViewSet(made('samples', ['slab:../x/YO']))).toBeNull();
  });
});

describe('the MRI and the photo beside the stains', () => {
  it('stand in one set, which is named after what is there', () => {
    const both = { ...three, others: ['mri', 'photo'] as const };
    const s = defaultSets(both, 'NN').find((q) => q.set === 'mri')!;
    expect([shows(s), setName('mri', both)]).toEqual([['mri', 'photo', 'stains'], 'MRI and photo']);
    expect([setName('mri', { ...three, others: ['photo'] }), setName('mri', { ...three, others: ['mri'] })]).toEqual(['Photo', 'MRI']);
    const r = fitTo(s, { ...three, others: ['mri'], missing: { photo: 'There is no photo of this slab.' } }, 'NN');
    expect([shows(r.set), r.note]).toEqual([['mri', 'stains'], 'There is no photo of this slab.']);
    expect(nextImage(both, ['mri'], 1)).toEqual(['photo']);
    const none = { ...three, others: [], missing: { mri: 'No MRI.', photo: 'No photo.' } };
    expect(fitTo(s, none, 'NN').note).toBe('No MRI. No photo. The set comes back with the next slab that has one of them.');
  });
});

describe('results over the same image', () => {
  const over = (s: ViewSet | null | undefined) => s?.views.map((v) => v.over?.join('+'));
  it('stand beside the labels, or beside the image alone when there is one and no label', () => {
    const of = (has: { labels?: boolean; results: string[] }) =>
      over(defaultSets({ stains: ['YO'], ...has }).find((s) => s.set === 'results'));
    expect(of({ results: ['a'] })).toEqual(['', 'result:a']);
    expect(of({ labels: true, results: ['a', 'b'] })).toEqual(['labels', 'result:a', 'result:b']);
    expect(of({ results: ['a', 'b'] })).toEqual(['result:a', 'result:b']);
    expect(of({ labels: true, results: ['a', 'b', 'c', 'd'] })).toHaveLength(4);
    expect(of({ labels: true, results: [] })).toBeUndefined();
  });
  it('come back from a link, and wait where there is none', () => {
    const s = defaultSets({ stains: ['YO'], results: ['cells (model)'] }).find((q) => q.set === 'results')!;
    expect(readViewSet({ v: 2, ...JSON.parse(JSON.stringify(s)) })).toEqual(s);
    expect(readViewSet({ ...s, views: [{ show: ['stain:YO'], over: ['x', 3, 'labels'] }] })?.views[0]!.over).toEqual(['labels']);
    const r = fitTo(s, { stains: ['YO', 'NN'] });
    expect([r.set, r.note]).toEqual([null, 'There is no model result on this image. Results comes back with the next slab that has one.']);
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
    expect(readViewSet({ v: 2, ...JSON.parse(JSON.stringify(s)) })).toEqual(s);
    expect(readArrangement(s, 5)).toBeNull();
    const stack = { views: [{ plane: 2 }, { plane: 3, own: { x: 1, y: 2, um: 3 } }], active: 1 };
    expect(readViewSet(stack)).toBeNull();
    expect(readArrangement(stack, 5)).toEqual(stack);
  });
  it('a stain alone keeps its color; one from a link of before #549 is gray, as it was', () => {
    const s = made('stains', ['stain:YO', 'stain:NN', 'stains']);
    expect(readViewSet(s)!.views.map((v) => v.color)).toEqual([false, false, undefined]);
    const colored = inColors(s);
    expect(colored.views.map((v) => v.color)).toEqual([true, true, undefined]);
    expect(readViewSet({ v: 2, ...colored })).toEqual(colored);
    // on the next sample, with other stains, too
    expect(fitTo(colored, { stains: ['YO', 'LEC'] }).set!.views.map((v) => v.color)).toEqual([true, true, undefined]);
    expect(fitTo(s, { stains: ['YO', 'LEC'] }).set!.views.map((v) => v.color)).toEqual([undefined, undefined, undefined]);
  });
  it('drops what is not known', () => {
    for (const x of [null, 1, 'flip', [], {}, { set: 'x', views: [{ show: ['stains'] }] }, { set: 'flip', views: [{ show: ['<img>'] }] }])
      expect(readViewSet(x)).toBeNull();
    const r = readViewSet({ set: 'stains', views: Array(9).fill({ show: ['stains', 7, 'stains'], own: { x: 'a' } }), active: 8 });
    expect(r).toEqual(made('stains', ['stains', 'stains', 'stains', 'stains']));
  });
});

describe('Results, when something comes later', () => {
  const has = (labels: boolean, results: string[]) => ({ stains: ['YO', 'NN'], labels, results });
  const now = (h: ReturnType<typeof has>) => defaultSets(h, 'YO').find((s) => s.set === 'results')!;
  const over = (s: { views: { over?: string[] }[] } | null) => s?.views.map((v) => v.over?.join('+')).join(' | ');
  it('gives the labels and each result a view, and stays on the view one works in', () => {
    const one = { ...now(has(false, ['A'])), active: 1, layout: 'row' as const };
    const drawn = resultsAgain(one, has(true, ['A']), 'YO')!;
    expect(over(drawn)).toBe('labels | result:A');
    expect(drawn).toMatchObject({ active: 1, layout: 'row' });
    expect(over(resultsAgain(drawn, has(true, ['A', 'B']), 'YO'))).toBe('labels | result:A | result:B');
    expect(resultsAgain(drawn, has(true, ['A']), 'YO')).toBeNull();
  });
  it('keeps the view of a result when the next run covers all of the view, or only a part again (#421)', () => {
    expect(resultOver('A (part of the view)')).toBe(resultOver('A'));
    const part = now(has(true, ['A (part of the view)']));
    expect(over(part)).toBe('labels | result:A');
    expect(resultsAgain(part, has(true, ['A']), 'YO')).toBeNull();
  });
  it('leaves views that a person changed, and other sets', () => {
    expect(resultsAgain({ ...now(has(false, ['A'])), changed: true }, has(true, ['A']), 'YO')).toBeNull();
    expect(resultsAgain(defaultSets(has(false, []), 'YO')[0]!, has(true, ['A']), 'YO')).toBeNull();
  });
  it('says why a sample that was chosen is not there', () => {
    const chosen = {
      set: 'samples' as const,
      views: [{ show: ['stain:YO'] }, { show: ['slab:M/9/YO'] }],
      active: 0,
      changed: true as const,
    };
    const missing = { 'slab:M/9/YO': 'M 9 is not in the list.' };
    expect(fitTo(chosen, { ...has(false, []), near: [], missing }, 'YO')).toEqual({ set: null, note: 'M 9 is not in the list.' });
  });
});

describe('how the MRI, the photo and other slabs are shown (#547)', () => {
  const looks = { mri: { black: 5, white: 60 }, photo: { gamma: 1.6 } };
  it('goes along to the next slab, also to one that has no MRI, and into links', () => {
    const now = made('mri', ['mri', 'photo', 'stains'], { looks });
    expect(fitTo(now, { ...three, others: ['photo'] }, 'NN').set?.looks).toEqual(looks);
    expect(readViewSet(JSON.parse(JSON.stringify(now)))?.looks).toEqual(looks);
    expect(readViewSet(made('mri', ['mri', 'stains']))).not.toHaveProperty('looks');
  });
});

describe('images of a section that have colors of their own', () => {
  const two = { stains: ['DF'], images: ['DF', 'BF'], others: ['image:BF', 'mri'] as const, reference: 'Template', piece: 'section' };
  it('are views of their own, and are never combined', () => {
    expect(defaultSets(two).map((s) => [s.set, shows(s)])).toEqual([
      ['flip', ['stain:DF']],
      ['stains', ['stain:DF', 'image:BF']],
      ['mri', ['mri', 'stain:DF', 'image:BF']],
    ]);
    expect(setName('stains', two)).toBe('DF and BF');
    expect(shows(defaultSets(two, 'BF')[0])).toEqual(['image:BF']);
    expect(viewText(['image:BF'])).toBe('BF');
  });
  it('are stepped through before the template', () => {
    const at = [['stain:DF'], ['image:BF'], ['mri']];
    at.forEach((show, i) => expect(nextImage(two, show, 1)).toEqual(at[(i + 1) % 3]));
  });
  it('shows the open one where there are more than four', () => {
    const many = { stains: ['F'], images: ['A', 'B', 'C', 'D', 'E', 'F'] };
    const stains = defaultSets(many).find((s) => s.set === 'stains')!;
    expect(shows(stains)).toEqual(['image:A', 'image:B', 'image:C', 'stain:F']);
    expect(fitTo(stains, many).note).toBe('Not shown: D and E. Four views at most.');
  });
  it('keep what a view shows when another image is the open one', () => {
    const one = made('flip', ['image:BF']);
    expect(shows(onImages(one, 'BF', ['DF', 'BF']))).toEqual(['stain:BF']);
    expect(shows(onImages(one, 'DF', ['DF', 'BF-run-1', 'BF-run-2']))).toEqual(['image:BF-run-1']);
    expect(shows(onImages(one, 'Image', []))).toEqual(['stain:Image']);
    expect(shows(onImages(made('flip', ['stain:DF']), 'BF', ['DF', 'BF']))).toEqual(['stain:BF']);
    expect(shows(onImages(made('mri', ['stain:DF', 'image:BF', 'mri']), 'BF', ['DF', 'BF']))).toEqual(['image:DF', 'stain:BF', 'mri']);
  });
  it('are read from a link', () => {
    expect(shows(readViewSet({ v: 2, set: 'flip', views: [{ show: ['image:BF'] }] }))).toEqual(['image:BF']);
    expect(readViewSet({ v: 2, set: 'flip', views: [{ show: ['image:<b>'] }] })).toBeNull();
  });
});
