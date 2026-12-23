// The review of labeled structures (issue #288): reading a set from somebody else, the answers, links, terms, and where outlines fall.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crossings, onPlane, panelView, toPixels } from '../src/structures/overlay.js';
import {
  answer,
  exportAnswers,
  isDone,
  LIMITS,
  nameQuestion,
  newAnswers,
  nextOpen,
  outlineQuestion,
  packSet,
  progress,
  readAnswers,
  readReviewSet,
  sha256Of,
  shownVersion,
  unpackSet,
  withArticle,
  upTurn,
  type SeenView,
} from '../src/structures/set.js';
import { readTerms, searchTerms } from '../src/structures/terms.js';

const EXAMPLE = readFileSync(new URL('../../../demo/reviews/example.json', import.meta.url), 'utf8');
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
    ['another file', () => readReviewSet('{"schema":"hwseg.labels"}'), 'not a review set'],
    ['no JSON', () => readReviewSet('<html>'), 'not JSON'],
    ['a later format', () => changed((j) => (j.schema_version = '2.0.0')), 'this page reads 1.x'],
    ['an address in place of a zarr id', () => changed((j) => (j.images.slab105.stains.YO[0] = 'https://example.org/x')), 'zarr ids'],
    ['a sample that is not a name', () => changed((j) => (j.images.slab105.sample = '../x')), 'letters and digits'],
    ['a color that is style', () => changed((j) => (j.structures[0].color = 'url(x)')), 'color'],
    ['a prototype as an image', () => changed((j) => (j.places[0].image = 'constructor')), 'no image "constructor"'],
    ['infinite numbers', () => readReviewSet(EXAMPLE.replace('"position":2834.7', '"position":1e999')), 'needs a `position`'],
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
  it('keeps what was answered before the notes were seen', () => {
    let a = answer(newAnswers('t0'), s0, { name: 'right', outline: 'right' }, at('t1'));
    a = answer(a, s0, { outline: 'off' }, at('t2'));
    expect(a.by.granule!.earlier).toBeUndefined();
    a = { ...a, notesSeen: ['granule'] };
    a = answer(a, s0, { name: 'wrong' }, at('t3'));
    a = answer(a, s0, { comment: 'x' }, at('t4'));
    expect(a.by.granule).toMatchObject({ name: 'wrong', after_notes: true });
    expect(a.by.granule!.earlier).toHaveLength(1);
    expect(a.by.granule!.earlier![0]).toMatchObject({ name: 'right', outline: 'off', at: 't2' });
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
      { ...newAnswers('t0', 'Ann'), notesSeen: ['granule'] },
      s0,
      { name: 'wrong', outline: 'right', comment: '<b>x</b>' },
      at('t1'),
    );
    a = answer(a, s1, { name: "can't tell" }, at('t2'));
    const text = exportAnswers(set, sha, a, 't9');
    const j = JSON.parse(text) as Json;
    expect(j).toMatchObject({
      reviewer: 'Ann',
      saved: 't9',
      set: { id: 'example', set_version: 1, sha256: sha },
      open: ['polymorphic', 'band', 'vessel'],
    });
    expect(readAnswers(text, set, sha)).toEqual(a);
    expect(() => readAnswers(text, set, 'other')).toThrow('another version');
    expect(() => readAnswers('{}', set, sha)).toThrow('does not hold answers');
  });
  it('does not put the notes of the maker into the answers', async () => {
    const text = exportAnswers(set, 'x', answer(newAnswers('t0'), s0, { name: 'right', outline: 'right' }, at('t1')), 't2');
    for (const h of Object.values(set.hidden)) expect(text).not.toContain(h.evidence!);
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
