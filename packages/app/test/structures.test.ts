// The review of labeled structures (issue #288): reading a set from somebody else, the answers, links, terms, and where outlines fall.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crossings, onPlane, thickness, panelView, toPixels } from '../src/structures/overlay.js';
import {
  answer,
  exportAnswers,
  isDone,
  mergeAnswers,
  LIMITS,
  nameQuestion,
  newAnswers,
  nextOpen,
  outlineQuestion,
  packSet,
  progress,
  readAnswers,
  otherPlaces,
  readReviewSet,
  sha256Of,
  shownVersion,
  unpackSet,
  withArticle,
  wrongSlab,
  outlineRule,
  type OpenedSlab,
  type SlabImage,
  upTurn,
  type SeenView,
} from '../src/structures/set.js';
import { mayGo } from '../src/structures/store.js';
import { readTerms, searchTerms, typos } from '../src/structures/terms.js';
import { direction, isMirrored, readFrames, sidesOf, whereText } from '../src/structures/where.js';

const EXAMPLE = readFileSync(new URL('../../../packages/app/site/reviews/example.json', import.meta.url), 'utf8');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const changed = (f: (j: Json) => void) => {
  const j = JSON.parse(EXAMPLE) as Json;
  f(j);
  return readReviewSet(JSON.stringify(j));
};
const VIEW: SeenView = { image: 'slab105', axis: 'z', position: 2834.7, center: [1, 2], unit_per_pixel: 9, stains: ['YO'] };
const at = (now: string, seconds = 3) => ({ now, seconds, view: VIEW });

describe('a review set', () => {
  it('reads the example', () => {
    const { set, problems } = readReviewSet(EXAMPLE);
    expect(problems).toEqual([]);
    expect(set!.structures.map((s) => s.id)).toEqual(['granule', 'polymorphic', 'band', 'vessel']);
    expect(set!.images.slab105).toMatchObject({ kind: 'slab', subject: 'MITU01', unit: 'um' });
  });
  it('names every problem with its place', () => {
    const { set, problems } = changed((j) => {
      j.places[0].image = 'other';
      j.structures[0].maker = 'nobody';
      j.structures[1].versions[0].shapes[0].rings[0][3] = [1, 'x'];
      j.structures[2].label = { source: 'ontology', text: 'x' };
      j.structures[3].id = 'granule';
      j.hidden.none = {};
    });
    expect(set).toBeNull();
    const all = problems.join('\n');
    for (const p of [
      'no image "other"',
      'no maker "nobody"',
      'rings[0][3]: two numbers',
      'not a label record',
      'the same id twice',
      'hidden.none',
    ])
      expect(all).toContain(p);
  });
  it.each([
    ['another file', () => readReviewSet('{"schema":"allineate.labels"}'), 'not a review set'],
    ['no JSON', () => readReviewSet('<html>'), 'not JSON'],
    ['a later format', () => changed((j) => (j.schema_version = '2.0.0')), 'this page reads 1.x'],
    ['an address in place of a zarr id', () => changed((j) => (j.images.slab105.stains.YO[0] = 'https://example.org/x')), 'zarr ids'],
    ['a sample that is not a name', () => changed((j) => (j.images.slab105.sample = '../x')), 'letters and digits'],
    ['a color that is style', () => changed((j) => (j.structures[0].color = 'url(x)')), 'color'],
    ['a name that every object has as an id', () => changed((j) => (j.structures[0].id = 'constructor')), 'not an id'],
    ['a prototype as an image', () => changed((j) => (j.places[0].image = 'constructor')), 'no image "constructor"'],
    ['infinite numbers', () => readReviewSet(EXAMPLE.replace('"position":2875.4', '"position":1e999')), 'needs a `position`'],
    ['no points', () => changed((j) => (j.structures[0].versions[0].shapes[0].rings = [[[1, 1]]])), 'fewer than 3 points'],
  ])('refuses %s', (_, read, why) => {
    const r = read();
    expect(r.set).toBeNull();
    expect(r.problems.join('\n')).toContain(why);
  });
  it('has limits', () => {
    const r = changed((j) => (j.structures[0].versions[0].shapes[0].rings = [Array.from({ length: LIMITS.points + 1 }, () => [1, 1])]));
    expect(r.problems.join()).toContain('more than 200000 points');
  });
  it('takes 2-D images with sections counted from 0, and images that can not be shown yet', () => {
    const spec = {
      v: 1,
      id: 'f' + 'a'.repeat(64),
      files: [{ asset: '00000000-0000-0000-0000-000000000000', dandiset: '000000', version: 'draft' }],
    };
    const add = (voxel: unknown, where: Json) => (j: Json) => {
      j.images.sec = { kind: 'files', unit: 'um', voxel, spec: { ...spec, options: {}, voxel, shape: 'sections' } };
      j.images.mri = {
        kind: 'zarr',
        unit: 'um',
        voxel: [300, 300, 300],
        dandiset: '000026',
        path: 'x.ome.zarr',
        zarr: '00000000-0000-0000-0000-000000000000',
      };
      j.places.push({ id: '2', image: 'sec', axis: 'z', center: [5, 5], field: [9, 9], ...where });
      j.places.push({ id: '3', image: 'mri', axis: 'y', position: 900, center: [5, 5], field: [9, 9] });
    };
    expect(changed(add([null, 0.5, 0.5], { plane: 2 })).problems).toEqual([]);
    expect(changed(add([null, 0.5, 0.5], { position: 2 })).problems.join()).toContain('give the number of the `plane`');
  });
});

describe('the slab on screen', () => {
  const im = readReviewSet(EXAMPLE).set!.images.slab105 as SlabImage;
  const { YO, NN, LEC } = im.stains as { YO: string[]; NN: string[]; LEC: string[] };
  const on = (o: Partial<OpenedSlab> = {}): OpenedSlab => ({
    dandiset: '000108',
    subject: 'MITU01',
    session: im.session,
    sample: '105',
    strips: { YO, NN, LEC },
    leftOut: [],
    voxel: [2.563, 3.625, 2.563],
    ...o,
  });
  it('is the one of the set', () => expect(wrongSlab(im, on())).toBeNull());
  it('has no stain with the name of something every object has', () =>
    expect(wrongSlab({ ...im, stains: { constructor: [YO[0]!] } } as never, on())).toContain('no stain constructor'));
  it('may leave out strips that the page knows and does not use', () => {
    expect(wrongSlab(im, on({ strips: { YO: YO.slice(1), NN, LEC }, leftOut: [YO[0]!] }))).toBeNull();
  });
  it('is the same one when the archive stored a strip anew, but not when that one got room for missing camera images', () => {
    const now = '00000000-0000-4000-8000-000000000001';
    const o = (filled: boolean, was = [YO[0]!]) =>
      on({ strips: { YO: [now, ...YO.slice(1)], NN, LEC }, replaced: { [now]: { was, filled } } });
    expect(wrongSlab(im, o(false))).toBeNull();
    expect(wrongSlab(im, o(false, [YO[0]!, '00000000-0000-4000-8000-000000000002']))).toBeNull();
    expect(wrongSlab(im, o(true))).toContain('room for camera images that are missing');
    expect(wrongSlab(im, o(false, []))).toContain('1 more here, 1 not here');
  });
  it.each([
    ['another dandiset', im, { dandiset: '000109' }, 'dandiset'],
    ['another session', im, { session: '20200101' }, 'session'],
    ['a voxel ten times as large', { ...im, voxel: [25.63, 36.25, 25.63] } as SlabImage, {}, 'voxel'],
    ['strips that are made up', { ...im, stains: { YO: ['00000000-0000-0000-0000-000000000000'] } } as SlabImage, {}, 'strips of YO'],
    ['a strip more on screen', { ...im, stains: { YO: YO.slice(1) } } as SlabImage, {}, '1 more here'],
    ['a stain that is not there', im, { strips: { YO, NN } }, 'no stain LEC'],
  ])('is not: %s', (_, set, o, why) => expect(wrongSlab(set, on(o))).toContain(why));
});

describe('the places of the strips', () => {
  const im = readReviewSet(EXAMPLE).set!.images.slab105 as SlabImage;
  const made = (at: string) => ({ ...im, strip_places: at });
  it('of the example are those of the page', () => {
    const table = JSON.parse(readFileSync(new URL('../../../packages/app/site/joins.json', import.meta.url), 'utf8')) as { places: string };
    expect(im.strip_places).toBe(`corrected ${table.places}`);
  });
  it('are the stated ones when the set does not say, and only text of that form', () => {
    const old = changed((j) => delete j.images.slab105.strip_places).set!.images.slab105 as SlabImage;
    expect(old.strip_places).toBe('stated');
    expect(changed((j) => (j.images.slab105.strip_places = '<b>')).problems.join()).toContain('strip_places');
  });
  it('must be those on screen', () => {
    expect(otherPlaces(im, im.strip_places)).toBeNull();
    expect(otherPlaces(im, null)).toBe('');
    expect(otherPlaces(made('stated'), 'corrected 3.4')).toContain('put them” on');
    expect(otherPlaces(im, 'stated')).toContain('put them” off');
    expect(otherPlaces(made('corrected 1'), 'corrected 2')).toContain('corrected 1 places, the page has corrected 2 ones');
  });
});

describe('where a slab lies', () => {
  const all = readFrames(JSON.parse(readFileSync(new URL('../../../packages/app/site/slab-frames.json', import.meta.url), 'utf8'))).MITU01!;
  const f = all.slabs['105']!;
  it('gives directions in words, two when they are nearly as strong', () => {
    expect(direction([0.1, 0.99, 0])).toBe('anterior');
    expect(direction([-0.7, 0, -0.71])).toBe('inferior, left');
  });
  it('names the sides of the panel, and follows a turned view', () => {
    const v = {
      width: 1,
      height: 1,
      mid: { z: 0, y: 0, x: 0 },
      right: { z: 0, y: 0, x: 1 },
      down: { z: 0, y: 1, x: 0 },
      normal: 'z' as const,
    };
    const [top, right, bottom, left] = sidesOf(v, f, [2.5, 3.6, 2.5]);
    expect([top, right, bottom, left]).toEqual(['left', 'inferior', 'right', 'superior']);
    const turned = { ...v, down: { z: 0, y: -1, x: 0 } };
    expect(sidesOf(turned, f, [2.5, 3.6, 2.5])[0]).toBe('right');
  });
  it('says that the stored slabs are mirror images, and how far back they lie', () => {
    expect(Object.values(all.slabs).every(isMirrored)).toBe(true);
    expect(whereText('Slab 105', f, all)).toMatch(/^Slab 105 lies about 9\d mm behind .* mirror image/);
    expect(whereText('Slab 105', f, all)).toMatch(/our own fit to the MRI, not yet confirmed by an anatomist\.$/);
  });
});

describe('which way is up', () => {
  it('turns the view about the axis across the screen, and only for an axis that grows upward', () => {
    expect(upTurn({ axis: 'y', up: '+z' })).toEqual([1, 0, 0, 0]);
    expect(upTurn({ axis: 'x', up: '+y' })).toEqual([0, 0, 1, 0]);
    expect([upTurn({ axis: 'y', up: '-z' }), upTurn({ axis: 'z' })]).toEqual([
      [0, 0, 0, 1],
      [0, 0, 0, 1],
    ]);
    expect(changed((j) => (j.places[0].up = '+x')).problems.join()).toContain('"+y" or "-y"');
    expect(changed((j) => (j.places[0].up = '+y')).problems).toEqual([]);
  });
});

describe('the question', () => {
  it.each([
    ['cortical layers II and III', 'whole', 'Are these cortical layers II and III?'],
    ['cortical layer IV', 'sample', 'Is this cortical layer IV?'],
    ['white matter', 'whole', 'Is this the white matter?'],
    ['slit in the tissue', 'sample', 'Is each of these a slit in the tissue?'],
    ['neurons', 'sample', 'Are these neurons?'],
    ['neuron', 'sample', 'Is each of these a neuron?'],
    ['field CA1 and subiculum', 'whole', 'Is this field CA1 and subiculum?'],
    ['dentate gyrus granule cell layer', 'whole', 'Is this the dentate gyrus granule cell layer?'],
    ['hippocampus', 'sample', 'Is each of these a hippocampus?'],
  ] as const)('%s (%s)', (text, coverage, q) => expect(nameQuestion({ label: { source: 'text', text }, coverage })).toBe(q));
  it('reads as a person would ask it', () => {
    expect(withArticle('claustrum')).toBe('the claustrum');
    expect(withArticle('CA1')).toBe('CA1');
    expect(withArticle('layer IV')).toBe('layer IV');
    expect(withArticle('blood vessel')).toBe('a blood vessel');
    const s = readReviewSet(EXAMPLE).set!.structures[0]!;
    expect(nameQuestion(s)).toBe('Is this the dentate gyrus granule cell layer?');
    expect(outlineQuestion(s)).toBe('Is the outline right?');
    expect(outlineRule(s)).toContain('it follows the border on this plane');
    expect(outlineRule({ ...s, coverage: 'sample' })).toContain('each follows its border');
    expect(outlineQuestion({ ...s, coverage: 'sample' })).toBe('Are the outlined ones right?');
    const open = { ...s, versions: [{ version: 1, shapes: [{ ...shownVersion(s).shapes[0]!, closed: false }] }] };
    expect(outlineQuestion(open)).toBe('Is the line in the right place?');
  });
});

describe('answers', () => {
  const set = readReviewSet(EXAMPLE).set!;
  const [s0, s1] = set.structures as [(typeof set.structures)[0], (typeof set.structures)[0]];
  it('keeps the two questions apart, and "not there" answers both', () => {
    let a = answer(newAnswers('t0'), s0, { name: 'right' }, at('t1'));
    expect(isDone(a.by.granule)).toBe(false);
    a = answer(a, s0, { outline: 'off' }, at('t2'));
    expect(isDone(a.by.granule)).toBe(true);
    expect(a.by.granule).toMatchObject({
      name: 'right',
      outline: 'off',
      seconds: 6,
      at: 't2',
      shown: { version: 1, label: s0.label },
      view: VIEW,
    });
    const label = { source: 'text' as const, text: 'hilus' };
    a = answer(a, s1, { name: 'not there', correct_label: label, comment: 'it lies deeper' }, at('t3'));
    expect(a.by.polymorphic).toMatchObject({ name: 'not there', outline: null, correct_label: label, comment: 'it lies deeper' });
    expect(isDone(a.by.polymorphic)).toBe(true);
    expect(progress(set, a, () => true)).toEqual({ total: 4, done: 2, blocked: 0 });
  });
  it('keeps every finished answer that was changed, and says which came after the notes', () => {
    let a = answer(newAnswers('t0'), s0, { name: 'right', outline: 'right' }, at('t1'));
    a = answer(a, s0, { outline: 'off' }, at('t2'));
    expect(a.by.granule!.earlier).toHaveLength(1);
    a = { ...a, notesSeen: { granule: 't2b' } };
    a = answer(a, s0, { name: 'wrong' }, at('t3'));
    a = answer(a, s0, { comment: 'x' }, at('t4'));
    expect(a.by.granule).toMatchObject({ name: 'wrong', after_notes: true });
    expect(a.by.granule!.earlier!.map((q) => [q.name, q.outline, q.at, q.after_notes])).toEqual([
      ['right', 'right', 't1', undefined],
      ['right', 'off', 't2', undefined],
    ]);
  });
  it('a comment or a name typed later leaves the view and the time of the answer as they were', () => {
    let a = answer(newAnswers('t0'), s0, { name: 'wrong', outline: 'off' }, at('t1'));
    const moved = { now: 't2', seconds: 1, view: { ...VIEW, position: 9, stains: ['NN'] } };
    a = answer(a, s0, { comment: 'too far medial' }, moved);
    a = answer(a, s0, { correct_label: { source: 'text', text: 'hilus' } }, { ...moved, now: 't3' });
    expect(a.by.granule).toMatchObject({ at: 't1', changed: 't3', view: VIEW, comment: 'too far medial' });
    const only = answer(newAnswers('t0'), s0, { comment: 'x' }, moved).by.granule!;
    expect([only.at, only.view]).toEqual(['', null]);
  });
  it('joins the answers of two tabs, whichever comes first', () => {
    const one = answer(answer(newAnswers('t0', 'Ann'), s0, { name: 'right' }, at('t1')), s1, { name: 'wrong' }, at('t5'));
    const two = answer(answer(newAnswers('t0'), s0, { name: "can't tell" }, at('t3')), s1, { name: 'right' }, at('t2'));
    for (const m of [mergeAnswers(one, two), mergeAnswers(two, one)]) {
      expect([m.by.granule!.name, m.by.polymorphic!.name, m.reviewer]).toEqual(["can't tell", 'wrong', 'Ann']);
      expect([m.by.granule!.earlier!.map((q) => q.name), m.by.polymorphic!.earlier!.map((q) => q.name)]).toEqual([['right'], ['right']]);
      expect(mergeAnswers(mergeAnswers(m, one), two)).toEqual(m);
    }
  });
  it('two windows on one structure: a judgment in one and a comment in the other are both kept', () => {
    const one = answer(newAnswers('t0'), s0, { name: 'right', outline: 'right' }, at('t1'));
    const two = answer(newAnswers('t0'), s0, { comment: 'x' }, at('t2'));
    for (const m of [mergeAnswers(one, two), mergeAnswers(two, one)]) {
      expect(m.by.granule).toMatchObject({
        name: 'right',
        outline: 'right',
        comment: 'x',
        at: 't1',
        judged: 't1',
        commented: 't2',
        view: VIEW,
      });
      expect(m.by.granule!.earlier).toBeUndefined();
    }
  });
  it('two windows on one structure: the judgment that loses stays in `earlier`, the steps to a judgment do not', () => {
    const base = answer(newAnswers('t0'), s0, { name: 'right' }, at('t1'));
    const one = answer(base, s0, { outline: 'right' }, at('t2'));
    const two = answer(newAnswers('t0'), s0, { name: "can't tell", outline: "can't tell" }, at('t3'));
    for (const m of [mergeAnswers(one, two), mergeAnswers(two, one), mergeAnswers(mergeAnswers(base, two), one)]) {
      expect(m.by.granule!.name).toBe("can't tell");
      expect(m.by.granule!.earlier!.map((q) => [q.name, q.outline]).filter((q) => q[1])).toEqual([['right', 'right']]);
    }
    expect(mergeAnswers(base, one).by.granule!.earlier).toBeUndefined();
    expect(mergeAnswers(one, base)).toEqual(one);
  });
  it('a change is later than the one it replaces, also when the clock of another computer was ahead', () => {
    const ahead = answer(newAnswers('t0'), s0, { name: 'right', outline: 'right', comment: 'a' }, at('2026-01-01T10:03:00.000Z'));
    const changed = answer(ahead, s0, { outline: 'off' }, at('2026-01-01T10:00:00.000Z'));
    expect(changed.by.granule).toMatchObject({ at: '2026-01-01T10:00:00.000Z', judged: '2026-01-01T10:03:00.001Z' });
    const said = answer(changed, s0, { comment: 'b' }, at('2026-01-01T10:00:05.000Z'));
    for (const m of [mergeAnswers(ahead, said), mergeAnswers(said, ahead)]) {
      expect([m.by.granule!.outline, m.by.granule!.comment, m.by.granule!.earlier!.map((q) => q.outline)]).toEqual(['off', 'b', ['right']]);
    }
  });
  it('a right name that is replaced stays in `earlier`; a comment after the notes does not mark the judgment', () => {
    const name = (text: string) => ({ source: 'text' as const, text });
    let a = answer(newAnswers('t0'), s0, { name: 'wrong', outline: 'off', correct_label: name('hilus') }, at('t1'));
    a = { ...a, notesSeen: { granule: 't2' } };
    a = answer(a, s0, { comment: 'x' }, at('t3'));
    expect(a.by.granule!.after_notes).toBeUndefined();
    a = answer(a, s0, { correct_label: name('CA3') }, at('t4'));
    expect(a.by.granule).toMatchObject({ after_notes: true, correct_label: name('CA3') });
    expect(a.by.granule!.earlier!.map((q) => q.correct_label?.text)).toEqual(['hilus']);
  });
  it('goes to the next one without an answer, and says when there is none', () => {
    const ids = ['a', 'b', 'c'];
    const by = (...done: string[]) =>
      ({ ...newAnswers(''), by: Object.fromEntries(done.map((d) => [d, { name: 'right', outline: 'right' }])) }) as never;
    expect(nextOpen(ids, by('b'), 'a')).toBe('c');
    expect(nextOpen(ids, by('c'), 'b')).toBe('a');
    expect(nextOpen(ids, by('a', 'b'), 'c')).toBe('c');
    expect(nextOpen(ids, by('a', 'b', 'c'), 'c')).toBeNull();
  });
  it('comes back from the file, for this very set only', async () => {
    const sha = await sha256Of(EXAMPLE);
    let a = answer(
      { ...newAnswers('2025-12-31T00:00:00.000Z', 'Ann'), notesSeen: { granule: '2026-01-01T01:00:00.000Z' } },
      s0,
      { name: 'wrong', outline: 'right', comment: '<b>x</b>' },
      at('2026-01-01T00:00:00.000Z'),
    );
    a = answer(a, s1, { name: "can't tell" }, at('2026-01-02T00:00:00.000Z'));
    const text = exportAnswers(set, sha, a, '2026-01-09T00:00:00.000Z');
    const j = JSON.parse(text) as Json;
    expect(j).toMatchObject({
      reviewer: 'Ann',
      saved: '2026-01-09T00:00:00.000Z',
      set: { id: 'example', set_version: 1, sha256: sha },
      open: ['polymorphic', 'band', 'vessel'],
    });
    expect(readAnswers(text, set, sha)).toEqual(a);
    expect(() => readAnswers(text, set, 'other')).toThrow('another version');
    expect(() => readAnswers('{}', set, sha)).toThrow('does not hold answers');
  });
  it('a time that is no time, or lies far ahead, does not win against a real one', async () => {
    const sha = await sha256Of(EXAMPLE);
    const mine = answer(
      newAnswers('2026-01-01T00:00:00.000Z', 'Ann'),
      s0,
      { name: 'right', outline: 'right' },
      at('2026-01-02T00:00:00.000Z'),
    );
    for (const time of ['zzz', '9999-12-31T23:59:59.999Z', '2026-13-45T00:00:00.000Z']) {
      const file = JSON.parse(exportAnswers(set, sha, answer(newAnswers('t0', 'Ann'), s0, { name: 'not there' }, at(time)), 't9')) as Json;
      const other = readAnswers(JSON.stringify(file), set, sha);
      for (const m of [mergeAnswers(mine, other), mergeAnswers(other, mine)]) {
        expect(m.by.granule!.name).toBe('right');
        expect(m.by.granule!.earlier!.map((q) => q.name)).toEqual(['not there']);
      }
    }
  });
  it('a comment that loses against one from another window is kept, once; the steps of typing are not', () => {
    const said = (comment: string, now: string, window: string, base = newAnswers('t0')) =>
      answer(base, s0, { comment }, { ...at(now), window });
    const one = said('from A', 't1', 'a');
    const two = said('from B', 't2', 'b');
    for (const m of [mergeAnswers(one, two), mergeAnswers(two, one), mergeAnswers(mergeAnswers(one, two), one)]) {
      expect(m.by.granule!.comment).toBe('from B');
      expect(m.by.granule!.earlier!.map((q) => [q.name, q.comment, q.commented])).toEqual([[null, 'from A', 't1']]);
    }
    expect(mergeAnswers(said('from A, and more', 't3', 'a', one), one).by.granule!.earlier).toBeUndefined();
    expect(mergeAnswers(said('fr', 't3', 'a', one), one).by.granule!.earlier).toBeUndefined();
    // another window that adds to it may still take it out later, so it is kept
    expect(mergeAnswers(said('from A, and B', 't3', 'b', one), one).by.granule!.earlier!.map((q) => q.comment)).toEqual(['from A']);
  });
  it('two windows that type at the same moment leave no half comments', () => {
    const type = (base: ReturnType<typeof newAnswers>, comment: string, now: string, window: string, typing: boolean) =>
      answer(base, s0, { comment }, { ...at(now), window, typing });
    let [a, b] = [newAnswers('t0'), newAnswers('t0')];
    const texts = ['from this window', 'second window'];
    let t = 1000;
    for (let n = 1; n <= texts[0]!.length; n++) {
      a = mergeAnswers(type(a, texts[0]!.slice(0, n), `t${t++}`, 'a', true), b);
      b = mergeAnswers(type(b, texts[1]!.slice(0, n), `t${t++}`, 'b', true), a);
    }
    expect([a.by.granule!.earlier, b.by.granule!.earlier]).toEqual([undefined, undefined]);
    a = type(a, texts[0]!, `t${t++}`, 'a', false);
    b = type(mergeAnswers(b, a), texts[1]!, `t${t++}`, 'b', false);
    for (const m of [mergeAnswers(a, b), mergeAnswers(b, a), mergeAnswers(mergeAnswers(a, b), a)]) {
      expect([m.by.granule!.comment, m.by.granule!.comment_open]).toEqual([texts[1], undefined]);
      expect(m.by.granule!.earlier!.map((q) => q.comment)).toEqual([texts[0]]);
    }
    // the same window goes on after a pause: its text up to the pause is not one of its own
    const more = mergeAnswers(b, type(mergeAnswers(a, b), 'from this window, and more', `t${t}`, 'a', false));
    expect([more.by.granule!.comment, more.by.granule!.earlier!.map((q) => q.comment)]).toEqual(['from this window, and more', [texts[1]]]);
  });
  it('a finished comment stays, whoever writes over it, unless its own window changed it', () => {
    const type = (base: ReturnType<typeof newAnswers>, comment: string, now: string, window: string, typing = false) =>
      answer(base, s0, { comment }, { ...at(now), window, typing });
    const kept = (m: ReturnType<typeof newAnswers>) => (m.by.granule!.earlier ?? []).map((q) => q.comment);
    // A finishes one, B replaces it, A adds to the text of B
    const a1 = type(newAnswers('t0'), 'the border is too wide', 't10', 'a');
    const b1 = type(mergeAnswers(newAnswers('t0'), a1), 'looks good', 't20', 'b');
    expect(kept(b1)).toEqual(['the border is too wide']);
    const a2 = type(mergeAnswers(a1, b1), 'looks good, but thin', 't30', 'a');
    for (const m of [a2, mergeAnswers(a2, b1), mergeAnswers(b1, a2), mergeAnswers(a1, a2), mergeAnswers(mergeAnswers(a1, b1), a2)]) {
      expect(m.by.granule!.comment).toBe('looks good, but thin');
      expect(kept(m)).toEqual(['the border is too wide', 'looks good']);
    }
    // B clears it
    expect(kept(type(mergeAnswers(newAnswers('t0'), a1), '', 't21', 'b'))).toEqual(['the border is too wide']);
    // A corrects its own: no trace, also where the other window had the first text
    const own = type(a1, 'the border is wide', 't11', 'a');
    for (const m of [own, mergeAnswers(own, a1), mergeAnswers(a1, own)])
      expect([m.by.granule!.comment, kept(m)]).toEqual(['the border is wide', []]);
  });
  it('a half comment of a window that was closed is kept once it has stood for two minutes', () => {
    const type = (base: ReturnType<typeof newAnswers>, comment: string, now: string, window: string, typing: boolean) =>
      answer(base, s0, { comment }, { ...at(now), window, typing });
    const a = type(newAnswers('t0'), 'the border is', '2026-01-01T10:00:00.000Z', 'a', true);
    for (const [now, kept] of [
      ['2026-01-01T10:00:30.000Z', undefined],
      ['2026-01-01T10:02:30.000Z', ['the border is']],
    ] as const) {
      const over = type(a, 'mine', now, 'b', false);
      const apart = mergeAnswers(a, type(newAnswers('t0'), 'mine', now, 'b', false));
      for (const m of [over, apart]) expect(m.by.granule!.earlier?.map((q) => q.comment)).toEqual(kept);
    }
  });
  it('three windows, at random: no finished comment is lost', () => {
    let seed = 5;
    const dice = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
    for (let round = 0; round < 200; round++) {
      const w = ['a', 'b', 'c'].map((id) => ({ id, m: newAnswers('t0') }));
      const said = new Map<string, string>(); // finished text -> its window
      for (let t = 100; t < 125; t++) {
        const one = w[dice(3)]!;
        if (dice(3)) {
          const was = one.m.by.granule;
          if (was?.comment && was.comment_in === one.id) said.delete(was.comment); // its own: the person changed it
          const text = `note ${round} ${t}`;
          one.m = answer(one.m, s0, { comment: text }, { ...at(`t${t}`), window: one.id });
          said.set(text, one.id);
        } else one.m = mergeAnswers(one.m, w[dice(3)]!.m);
      }
      const all = mergeAnswers(mergeAnswers(w[dice(3)]!.m, w[0]!.m), mergeAnswers(w[1]!.m, w[2]!.m)).by.granule!;
      const there = [all.comment, ...(all.earlier ?? []).map((q) => q.comment)];
      expect([...said.keys()].filter((q) => !there.includes(q))).toEqual([]);
    }
  });
  it('no finished comment is lost when judgments change beside it, in three windows at random', () => {
    let seed = 5;
    const dice = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
    const patches = [{ name: 'right' }, { name: 'wrong' }, { outline: 'right' }, { outline: 'off' }] as const;
    for (let round = 0; round < 2000; round++) {
      const w = ['a', 'b', 'c'].map((id) => ({ id, m: newAnswers('t0') }));
      const said = new Set<string>();
      for (let t = 100; t < 112; t++) {
        const one = w[dice(3)]!;
        const now = { ...at(`t${t}`), window: one.id };
        const what = dice(5);
        if (what === 0) {
          const was = one.m.by.granule;
          if (was?.comment && was.comment_in === one.id) said.delete(was.comment); // its own: the person changed it
          one.m = answer(one.m, s0, { comment: `note ${t}` }, now);
          said.add(`note ${t}`);
        } else one.m = what < 3 ? answer(one.m, s0, patches[dice(4)]!, now) : mergeAnswers(one.m, w[dice(3)]!.m);
      }
      const all = mergeAnswers(mergeAnswers(w[0]!.m, w[1]!.m), w[2]!.m);
      for (const m of [all, mergeAnswers(all, all)]) {
        const there = [m.by.granule, ...(m.by.granule?.earlier ?? [])].map((q) => q?.comment);
        expect([round, [...said].filter((q) => !there.includes(q))]).toEqual([round, []]);
      }
    }
  });
  it('a comment that was cleared leaves the one of another window in the file', async () => {
    const sha = await sha256Of(EXAMPLE);
    const say = (base: ReturnType<typeof newAnswers>, comment: string, day: number, window: string) =>
      answer(base, s0, { comment }, { ...at(`2026-01-0${day}T00:00:00.000Z`), window });
    const m = say(say(say(newAnswers('2026-01-01T00:00:00.000Z'), 'the border is too wide', 2, 'a'), 'looks good', 3, 'b'), '', 4, 'b');
    const again = readAnswers(exportAnswers(set, sha, m, '2026-01-05T00:00:00.000Z'), set, sha).by.granule;
    expect([again?.comment, again?.earlier?.map((q) => q.comment)]).toEqual(['', ['the border is too wide']]);
    expect(JSON.parse(exportAnswers(set, sha, m, '')).open).toContain('granule');
  });
  it('comments never push a judgment out of `earlier`, however many there are', () => {
    let m = answer(newAnswers('t0'), s0, { name: 'right', outline: 'right' }, at('t0001'));
    m = answer(m, s0, { outline: 'off' }, at('t0002'));
    for (let i = 0; i < 120; i++) {
      const one = answer(newAnswers('t0'), s0, { comment: `comment ${i}` }, { ...at(`t1${String(i).padStart(3, '0')}`), window: `w${i}` });
      m = mergeAnswers(m, one);
    }
    const kept = m.by.granule!.earlier!;
    expect(kept.filter((q) => q.name).map((q) => q.outline)).toEqual(['right']);
    expect(kept.filter((q) => !q.name).length).toBe(50);
    expect(kept.at(-1)!.comment).toBe('comment 118');
  });
  describe('letters that are typed and taken back', () => {
    type All = ReturnType<typeof newAnswers>;
    const type = (m: All, comment: string, now: string, window: string, more: { typing?: boolean; before?: All } = {}) =>
      answer(m, s0, { comment }, { ...at(now), window, typing: !!more.typing, before: more.before?.by.granule });
    const texts = (m: All) => [m.by.granule!, ...(m.by.granule!.earlier ?? [])].map((q) => [q.comment, q.comment_in, q.comment_from]);
    const a = type(newAnswers('t0', 'Ann'), 'the border is too wide', 't10', 'a');
    it('leave the comment to the window that wrote it, and it stays when it is written over then', () => {
      const [half, one] = [
        type(a, 'the border is too wide.', 't20', 'b', { typing: true, before: a }),
        ['the border is too wide', 'a', undefined],
      ];
      for (const store of [a, mergeAnswers(a, half)]) {
        const back = type(mergeAnswers(half, store), 'the border is too wide', 't21', 'b', { typing: true, before: a });
        for (const m of [back, mergeAnswers(back, store), mergeAnswers(store, back)]) {
          expect([texts(m), m.by.granule!.comment_open]).toEqual([[one], undefined]);
          const over = type(m, 'fine', 't30', 'b');
          for (const q of [over, mergeAnswers(over, store), mergeAnswers(store, over)])
            expect(texts(q)).toEqual([['fine', 'b', undefined], one]);
        }
      }
    });
    it('after a pause the words are those of both windows, and stay when one of them goes on', () => {
      const dot = type(a, 'the border is too wide.', 't20', 'b', { before: a });
      const both = type(mergeAnswers(dot, a), 'the border is too wide', 't25', 'b', { before: dot });
      const over = type(mergeAnswers(both, a), 'fine', 't30', 'b', { before: both });
      for (const m of [over, mergeAnswers(over, a), mergeAnswers(a, over)])
        expect(texts(m)).toEqual([
          ['fine', 'b', undefined],
          ['the border is too wide', 'a', undefined],
        ]);
    });
    it('leave the comment of another person to that person, also when both used the same window', () => {
      for (const window of ['b', 'a']) {
        const bob = mergeAnswers(newAnswers('t0', 'Ann'), { ...a, reviewer: 'Bob' });
        const [his, x] = [['the border is too wide', 'a', 'Bob'], 'the border is too widex'];
        const half = type(bob, x, 't20', window, { typing: true, before: bob });
        expect(texts(half)).toEqual([[x, window, undefined], his]);
        const back = type(mergeAnswers(half, bob), 'the border is too wide', 't21', window, { typing: true, before: bob });
        for (const m of [back, mergeAnswers(back, half), mergeAnswers(half, back)]) expect(texts(m)).toEqual([his]);
        // after a pause it is what Ann says too, and the one of Bob stays beside it
        const paused = type(type(bob, x, 't20', window, { before: bob }), 'the border is too wide', 't25', window);
        for (const m of [paused, mergeAnswers(paused, bob), mergeAnswers(bob, paused)])
          expect(texts(m)).toEqual([['the border is too wide', window, undefined], his]);
      }
    });
    it('keep a finished comment that the letters held for a moment', () => {
      const ann = type(newAnswers('t0', 'Ann'), 'too wide', 't10', 'a');
      const both = mergeAnswers(ann, type(newAnswers('t0', 'Bob'), 'fine', 't20', 'b'));
      const more = type(both, 'fine, but too wide', 't30', 'a', { typing: true, before: both });
      const m = type(mergeAnswers(more, both), 'fine', 't40', 'a', { before: both });
      const [his, hers] = [
        ['fine', 'b', 'Bob'],
        ['too wide', 'a', undefined],
      ];
      for (const q of [m, mergeAnswers(m, more), mergeAnswers(both, m)]) expect(texts(q)).toEqual([his, hers]);
    });
    it('leave a comment as its writer corrected it in the meantime', () => {
      const old = type(newAnswers('t0', 'Bob'), 'not CA3', 't10', 'b');
      const his = type(old, 'not CA2', 't30', 'b');
      const bob = mergeAnswers(newAnswers('t0', 'Ann'), old);
      const x = mergeAnswers(type(bob, 'not CA3x', 't20', 'a', { typing: true, before: bob }), his);
      expect(x.by.granule!.comment).toBe('not CA2');
      const y = type(x, 'not CA3xy', 't40', 'a', { typing: true, before: bob });
      for (const half of [x, y]) {
        const back = type(half, 'not CA3', 't50', 'a', { before: bob });
        for (const q of [back, mergeAnswers(back, half), mergeAnswers(back, bob)]) expect(texts(q)[0]).toEqual(['not CA2', 'b', 'Bob']);
      }
    });
    it('lose no finished comment, in three windows at random', () => {
      let seed = 11;
      const dice = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
      for (let round = 0; round < 2000; round++) {
        const w = ['a', 'b', 'c'].map((id) => ({ id, m: newAnswers('t0') }));
        const said = new Map<string, Set<string>>(); // finished words -> the windows that said them
        for (let t = 100; t < 160; t += 5) {
          const one = w[dice(3)]!;
          const was = one.m.by.granule;
          const mine = was?.comment && was.comment_in === one.id;
          const what = dice(4);
          if (what === 0) {
            if (mine) said.get(was.comment)?.delete(one.id); // the person changed the own words
            one.m = type(one.m, `note ${t}`, `t${t}`, one.id);
            said.set(`note ${t}`, new Set([one.id]));
          } else if (what === 1 && was?.comment) {
            const [before, pause] = [one.m, dice(2) === 0];
            one.m = type(one.m, `${was.comment}.`, `t${t}`, one.id, { typing: !pause, before });
            if (dice(2)) one.m = mergeAnswers(one.m, w[dice(3)]!.m);
            const other = one.m.by.granule!;
            if (other.comment !== `${was.comment}.`) continue; // another window was later: the field shows its words
            one.m = type(one.m, was.comment, `t${t + 1}`, one.id, { before: pause ? one.m : before });
            if (pause) said.get(was.comment)?.add(one.id);
          } else one.m = mergeAnswers(one.m, w[dice(3)]!.m);
        }
        const all = mergeAnswers(mergeAnswers(w[dice(3)]!.m, w[0]!.m), mergeAnswers(w[1]!.m, w[2]!.m));
        const there = all.by.granule ? texts(all).map(([q]) => q) : [];
        expect([round, [...said].filter(([q, who]) => who.size && !there.includes(q)).map(([q]) => q)]).toEqual([round, []]);
      }
    });
  });
  it('answers of two people say who gave which', async () => {
    const sha = await sha256Of(EXAMPLE);
    const day = (n: number) => `2026-01-0${n}T00:00:00.000Z`;
    const ann = answer(newAnswers(day(1), 'Ann'), s0, { name: 'right', outline: 'right', comment: 'ann says' }, at(day(2)));
    let bob = answer(newAnswers(day(1), 'Bob'), s0, { name: 'right', outline: 'off', comment: 'bob says' }, at(day(3)));
    bob = answer(bob, s1, { name: 'wrong', outline: 'off' }, at(day(3)));
    const m = mergeAnswers(ann, bob);
    expect(m.reviewer).toBe('Ann');
    expect(m.by.granule).toMatchObject({ outline: 'off', from: 'Bob', comment: 'bob says', comment_from: 'Bob' });
    expect(m.by.granule!.earlier!.map((q) => [q.outline, q.from, q.comment])).toEqual([['right', undefined, 'ann says']]);
    expect(m.by.polymorphic!.from).toBe('Bob');
    expect(readAnswers(exportAnswers(set, sha, m, day(4)), set, sha)).toEqual(m);
    // given back to Bob they are his own again, and those of Ann are marked
    const back = mergeAnswers(bob, m);
    expect([back.by.granule!.from, back.by.granule!.earlier!.map((q) => q.from)]).toEqual([undefined, ['Ann']]);
    // a judgment changed by Ann is hers; the one of Bob stays before it
    const next = answer(m, s1, { outline: 'right' }, at(day(5))).by.polymorphic!;
    expect([next.from, next.earlier!.map((q) => [q.outline, q.from])]).toEqual([undefined, [['off', 'Bob']]]);
    expect(mergeAnswers(ann, { ...bob, reviewer: ' ann' }).by.polymorphic!.from).toBeUndefined();
  });
  it('a half answer that a later one completes does not stay in `earlier`', () => {
    const half = answer(newAnswers('t0'), s0, { name: 'right' }, at('t1'));
    const whole = answer(half, s0, { outline: 'right' }, at('t2'));
    const other = answer(newAnswers('t0'), s0, { name: "can't tell", outline: "can't tell" }, at('t3'));
    expect(mergeAnswers(mergeAnswers(half, other), whole).by.granule!.earlier!.map((q) => [q.name, q.outline])).toEqual([
      ['right', 'right'],
    ]);
  });
  it('does not put the notes of the maker into the answers', async () => {
    const text = exportAnswers(set, 'x', answer(newAnswers('t0'), s0, { name: 'right', outline: 'right' }, at('t1')), 't2');
    for (const h of Object.values(set.hidden)) expect(text).not.toContain(h.evidence!);
  });
});

describe('what this browser keeps', () => {
  it('only a review that is in a file, or that holds nothing, may go when there are many', () => {
    const set = readReviewSet(EXAMPLE).set!;
    const s0 = set.structures[0]!;
    const kept = (a: ReturnType<typeof newAnswers>, saved = false, done = 0) => ({
      saved,
      done,
      answers: exportAnswers(set, 'x', a, 't9'),
    });
    const none = newAnswers('t0');
    const half = answer(none, s0, { name: 'right' }, at('t1'));
    const comment = answer(none, s0, { comment: 'the border is too wide' }, at('t1'));
    expect([kept(none), kept(half, true), kept(half, true, 1)].map(mayGo)).toEqual([true, true, true]);
    expect([kept(half), kept(comment), kept(half, false, 1)].map(mayGo)).toEqual([false, false, false]);
  });
});

describe('a link to a set', () => {
  it('brings back the very text', async () => {
    const word = (await packSet(EXAMPLE))!;
    expect(word).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await unpackSet(word)).toBe(EXAMPLE);
    await expect(unpackSet(word.slice(0, -40))).rejects.toThrow('cut or changed');
    await expect(unpackSet('x y')).rejects.toThrow('cut or changed');
  });
});

describe('terms', () => {
  const list = readTerms({
    v: 1,
    id: 'homba',
    prefix: 'HOMBA',
    iri: 'https://purl.brain-bican.org/ontology/HOMBA_',
    version: '1',
    terms: [
      ['1', 'cerebral nuclei', 'CN', [], -1],
      ['2', 'claustrum', 'Cla', ['claustrum of brain'], 0],
      ['3', 'dorsal claustrum', 'CLd', [], 1],
      ['4', 'CA1 field of hippocampus', '', ['cornu ammonis 1'], -1],
      ['5', 'putamen', 'Pu', [], 0],
    ],
  });
  const names = (q: string) => searchTerms([list], q).map((h) => h.label.text);
  it('finds names by their start, words, abbreviation and synonyms', () => {
    expect(names('claus')).toEqual(['claustrum', 'dorsal claustrum']);
    expect(names('field ca1')).toEqual(['CA1 field of hippocampus']);
    expect(names('pu')[0]).toBe('putamen');
    expect(names('cornu')).toEqual(['CA1 field of hippocampus']);
    expect(names('x')).toEqual([]);
  });
  const more = readTerms({
    v: 1,
    id: 'homba',
    prefix: 'HOMBA',
    iri: 'https://purl.brain-bican.org/ontology/HOMBA_',
    version: '1',
    terms: [
      ['1', 'layer 4 of LG', 'LG4', [], -1],
      ['2', 'layer 4 (granular cell layer) of NCx', 'L4', [], -1],
      ['3', "layer 4a of NCx (Brodmann's IVCa)", 'L4a', [], 1],
      ['4', "layer 4b of NCx (Brodmann's IVCb)", 'L4b', [], 1],
      ['5', 'lateral geniculate nucleus', 'LG', [], -1],
      ['6', 'subthalamic nucleus', 'STH', [], -1],
      ['7', 'basal nucleus of Meynert', 'BNM', [], -1],
      ['8', 'claustrum', 'Cla', [], -1],
    ],
  });
  const first = (q: string) => searchTerms([more], q)[0]?.label.text;
  it.each([
    ['LGN', 'lateral geniculate nucleus'],
    ['STN', 'subthalamic nucleus'],
    ['nucleus basalis of Meynert', 'basal nucleus of Meynert'],
    ['layer 4', 'layer 4 (granular cell layer) of NCx'],
    ['layer IV', 'layer 4 (granular cell layer) of NCx'],
    ['4Cb', "layer 4b of NCx (Brodmann's IVCb)"],
    ['4Cβ', "layer 4b of NCx (Brodmann's IVCb)"],
    ['claustrm', 'claustrum'],
    ['clasutrum', 'claustrum'],
    ['subthalmic nucelus', 'subthalamic nucleus'],
  ])('finds %s', (q, name) => expect(first(q)).toBe(name));
  it('finds both parts of layer 4C', () => expect(searchTerms([more], 'layer 4C').map((h) => h.abbreviation)).toEqual(['L4a', 'L4b']));
  it('does not take any word for a typing mistake', () => {
    expect(first('putamen')).toBeUndefined();
    expect([typos('abcd', 'abdc', 2), typos('abcd', 'abc', 2), typos('a', 'xyz', 1)]).toEqual([1, 1, 2]);
  });
  it('gives a label record of the schema, with the version of the list', () => {
    const h = searchTerms([list], 'dorsal claustrum')[0]!;
    expect(h.parent).toBe('claustrum');
    expect(h.label).toEqual({
      source: 'ontology',
      text: 'dorsal claustrum',
      term: 'HOMBA:3',
      iri: 'https://purl.brain-bican.org/ontology/HOMBA_3',
      ontology: 'homba',
      version: '1',
    });
  });
  it('refuses something else', () => expect(() => readTerms({ v: 1, prefix: 'X', iri: 'javascript:1', terms: [[]] })).toThrow());
});

describe('where an outline falls', () => {
  // x to the right 2 per pixel, y down 3 per pixel, looking along z at 7.5; the middle of a 200 x 100 panel is at x 50, y 60
  const m = [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1, 0, 50, 60, 7.5, 1];
  const v = panelView({ logicalWidth: 200, logicalHeight: 100, invViewMatrix: m }, ['x', 'y', 'z'], [0, 1, 2], [50, 60, 7.5]);
  it('maps points of the plane to pixels', () => {
    expect(v.normal).toBe('z');
    const [a, b, c, d, e, f] = toPixels(v, 'z')!;
    const px = (y: number, x: number) => [a * y + c * x + e, b * y + d * x + f];
    expect(px(60, 50)).toEqual([100, 50]);
    expect(px(63, 52)).toEqual([101, 51]);
    expect(toPixels(v, 'y')).toBeNull();
  });
  it('knows the plane of a section that is shown without a third axis', () => {
    const s = panelView({ logicalWidth: 9, logicalHeight: 9, invViewMatrix: m }, ['x', 'y', 'z'], [0, 1, -1], [50, 60, 3.5]);
    expect([s.normal, s.mid.z]).toEqual(['z', 3.5]);
  });
  it('shows on its plane, dashed near it, and not beyond', () => {
    const s = { at: 7.2, shown: [5, 9] as [number, number] };
    expect([7.5, 8.5, 9.5].map((z) => onPlane(s, z))).toEqual(['on', 'near', null]);
    expect(onPlane({ at: 7.2, shown: null }, 8.5)).toBeNull();
  });
  it('is as thick as a band is wide and as a disc has a radius', () => {
    const band = [[0, 0], [0, 500], [20, 500], [20, 0]] as [number, number][]; // prettier-ignore
    const disc = Array.from({ length: 90 }, (_, i): [number, number] => [
      40 * Math.cos((i * Math.PI) / 45),
      40 * Math.sin((i * Math.PI) / 45),
    ]);
    expect(thickness([band], true)).toBeCloseTo(19.2, 1);
    expect(thickness([band, band], true)).toBeCloseTo(19.2, 1);
    expect(thickness([disc], true)).toBeCloseTo(40, 0);
    expect(thickness([[[0, 0], [30, 200]]], false)).toBe(20); // prettier-ignore
  });
  it('leaves a hole out of the thickness', () => {
    const square = (a: number, b: number): [number, number][] => [
      [a, a],
      [b, a],
      [b, b],
      [a, b],
    ];
    // a frame: 100 x 100 without 80 x 80 inside, so bands 10 wide
    expect(thickness([square(0, 100), square(10, 90)], true)).toBeCloseTo((2 * 3600) / 720);
    expect(thickness([square(10, 90), square(0, 100)], true)).toBeCloseTo(10);
  });
  it('cuts through an outline with a hole', () => {
    const sq = (r: number): [number, number][] => [
      [-r, -r],
      [-r, r],
      [r, r],
      [r, -r],
    ];
    expect(crossings({ axis: 'z', closed: true, rings: [sq(4), sq(1)] }, 'y', 0)).toEqual([
      [-4, -1],
      [1, 4],
    ]);
    expect(crossings({ axis: 'z', closed: true, rings: [sq(4)] }, 'x', 9)).toEqual([]);
  });
});
