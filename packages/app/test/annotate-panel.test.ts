import { describe, expect, it } from 'vitest';
import { inOrder } from '../../annotate/src/numbers.js';
import {
  factLines,
  groupShapes,
  iconOf,
  kindText,
  nameShapes,
  planeShort,
  planeText,
  sizeText,
  type Label,
  type PanelRegion,
} from '../src/modes/annotate-panel.js';

const list = (text: string, cls: number): Label => ({ source: 'list', list: 'regions', text, class: cls });
const cortex = list('cortex', 5);
const white = list('white_matter', 6);
const own: Label = { source: 'text', text: 'hilus', class: 5 };
const classes = [cortex, white, list('background', 1)];
const shape = (id: string, label: Label, o: Partial<PanelRegion> = {}): PanelRegion => ({
  id,
  label,
  axis: 'z',
  plane: 1181,
  planes: [1181, 1181],
  color: '#ffa028',
  hidden: false,
  chosen: false,
  closed: true,
  fill: false,
  cls: label.class ?? 0,
  task: 'regions',
  kind: 'freehand',
  mode: 'add',
  here: true,
  drawnHere: true,
  saved: true,
  ...o,
});
const groups = (regions: PanelRegion[], o: Partial<Parameters<typeof groupShapes>[0]> = {}) =>
  groupShapes({ regions, current: cortex, added: [], classes, filter: 'all', query: '', colorOf: () => '#111111', ...o });

describe('names of shapes', () => {
  it('counts within each label, and a typed name wins', () => {
    const n = nameShapes([shape('a', cortex), shape('b', white), shape('c', cortex), shape('d', cortex, { name: 'My one' })]);
    expect([...n.values()]).toEqual(['Cortex 1', 'White matter 1', 'Cortex 2', 'My one']);
  });
  it('uses the number that a shape has', () => {
    const n = nameShapes([
      shape('b', cortex, { number: 2 }),
      shape('e', cortex, { number: 5 }),
      shape('d', cortex, { number: 4, name: 'My one' }),
    ]);
    expect([...n.values()]).toEqual(['Cortex 2', 'Cortex 5', 'My one']);
  });
  it('says whose a shape is where two people have the same number, and only there', () => {
    const ana = { author: 'Ana', loaded: true };
    const names = (...l: PanelRegion[]) => [...nameShapes(l).values()];
    const [a1, a2, b1] = [
      shape('a', cortex, { number: 1, ...ana }),
      shape('b', cortex, { number: 2, ...ana }),
      shape('c', cortex, { number: 1, author: 'Ben' }),
    ];
    expect(names(a1, a2, b1)).toEqual(['Cortex 1 · Ana', 'Cortex 2', 'Cortex 1 · Ben']);
    expect(names(a1, a2)).toEqual(['Cortex 1', 'Cortex 2']);
    expect(names(a1, shape('c', white, { number: 1, author: 'Ben' }))).toEqual(['Cortex 1', 'White matter 1']);
    expect(names(a1, shape('c', cortex, { number: 1, author: 'anonymous' }))).toEqual(['Cortex 1 · Ana', 'Cortex 1 · no name']);
    // one person, or nobody named: the file tells them apart
    expect(names(a1, shape('c', cortex, { number: 1, author: 'Ana' }))).toEqual(['Cortex 1 · from the file', 'Cortex 1']);
  });
});

describe('the order of shapes', () => {
  const at = (id: string, created?: string) => shape(id, cortex, { created });
  const drawn = [
    at('z', '2026-12-01T10:00:00.000Z'),
    at('b', '2026-12-01T10:00:05.000Z'),
    at('a', '2026-12-01T11:00:07.000+01:00'), // the same day, written in another time zone
    at('c', '2026-12-02T09:00:00.000Z'),
  ];
  const names = (l: PanelRegion[]) => Object.fromEntries(nameShapes(inOrder(l)));
  it('is that of drawing, so that a shape keeps its number whatever the order of the file', () => {
    expect(names(drawn)).toEqual({ z: 'Cortex 1', b: 'Cortex 2', a: 'Cortex 3', c: 'Cortex 4' });
    expect(names([drawn[2]!, drawn[0]!, drawn[3]!, drawn[1]!])).toEqual(names(drawn));
    expect(names([...drawn].reverse())).toEqual(names(drawn));
  });
  it('puts shapes without a time first, and lets the ids decide at the same time', () => {
    const odd = [at('n'), at('m', ''), at('k', 'no time'), ...drawn, at('y', drawn[3]!.created)];
    expect(inOrder(odd).map((r) => r.id)).toEqual(['k', 'm', 'n', 'z', 'b', 'a', 'c', 'y']);
    expect(inOrder([...odd].reverse()).map((r) => r.id)).toEqual(['k', 'm', 'n', 'z', 'b', 'a', 'c', 'y']);
    expect(odd[0]!.id).toBe('n'); // the list that came in stays as it is
  });
});

describe('the list by label', () => {
  const three = [
    shape('a', own, { color: '#123456' }),
    shape('b', white, { saved: false }),
    shape('c', cortex, { here: false, plane: 1245 }),
  ];
  it('has the labels of the set first, each with the number key that chooses it', () => {
    const g = groups(three);
    expect(g.map((x) => [x.label.text, x.digit, x.current])).toEqual([
      ['cortex', '1', true],
      ['white_matter', '2', false],
      ['hilus', '4', false],
    ]);
    expect(g[2]!.color).toBe('#123456');
  });
  it('lists a label without shapes only when it is current or was added', () => {
    expect(groups([]).map((x) => x.label.text)).toEqual(['cortex']);
    expect(groups([], { added: [own] }).map((x) => x.label.text)).toEqual(['cortex', 'hilus']);
    expect(groups([], { current: white }).map((x) => x.label.text)).toEqual(['white_matter']);
  });
  it('filters by plane, by what is not saved, and by name, label or plane', () => {
    const ids = (o: object) => groups(three, o).flatMap((x) => x.rows.map((r) => r.id));
    expect(ids({ filter: 'here' })).toEqual(['b', 'a']);
    expect(ids({ filter: 'new' })).toEqual(['b']);
    expect(ids({ query: 'white m' })).toEqual(['b']);
    expect(ids({ query: '1245' })).toEqual(['c']);
    expect(groups([...three, shape('d', cortex, { of: 'alice' })], { query: 'Alice' }).flatMap((g) => g.rows.map((r) => r.id))).toEqual([
      'd',
    ]); // whose labels, in a merged file (#453)
    expect(groups(three, { query: 'nothing' })).toEqual([]);
  });
  it('keeps all shapes of a label for its eye, whatever the filter leaves', () => {
    const g = groups([shape('a', cortex, { hidden: true }), shape('b', cortex, { hidden: true, saved: false })], { filter: 'new' });
    expect(g[0]!.ids).toEqual(['a', 'b']);
    expect(g[0]!.hidden).toBe(true);
    expect(g[0]!.rows.map((r) => r.id)).toEqual(['b']);
  });
});

describe('text and numbers of shapes that a file or a link can bring', () => {
  it('groups thousands of shapes, each with a label of its own, in one pass', () => {
    // how often the labels are read, not how long it takes: a busy computer must not fail it. A pass over the shapes for each label
    // would read them n * n times
    const n = 3000;
    let reads = 0;
    const many = Array.from({ length: n }, (_, i) => {
      const label: Label = { source: 'text', text: `label ${i}` };
      return Object.defineProperty(shape(`s${i}`, label), 'label', { get: () => (reads++, label) });
    });
    expect(groups(many).length).toBe(n + 1);
    expect(reads).toBeGreaterThanOrEqual(n);
    expect(reads).toBeLessThan(10 * n);
  });
  it('cuts a long author, and shows characters that would turn the line around', () => {
    const r = shape('a', cortex, { drawnHere: false, loaded: true });
    expect(factLines({ ...r, author: 'x'.repeat(5000) }, '')[1]).toBe(`by ${'x'.repeat(80)}... · from a file`);
    expect(factLines({ ...r, author: 'ab\u202eelif a morf\u2028' }, '')[1]).toBe('by ab?elif a morf? · from a file');
  });
});

describe('what the box says', () => {
  it('gives sizes in units that fit', () => {
    expect(sizeText({ area: 13.42, unit: 'mm' })).toBe('13.4 mm²');
    expect(sizeText({ area: 0.00085, unit: 'mm' })).toBe('850 µm²');
    expect(sizeText({ length: 0.42, unit: 'mm' })).toBe('420 µm');
    expect(sizeText({ length: 2.1, unit: 'mm' })).toBe('2.1 mm');
    expect(sizeText({ area: 4200.4, unit: 'px' })).toBe('4200 px²');
    expect(sizeText({})).toBe('');
  });
  it('says the kind, the plane, the stain, the size and who', () => {
    const r = shape('a', cortex, { fill: true, area: 13.42, unit: 'mm' });
    expect(factLines(r, 'YO')).toEqual(['filled · plane 1181 · YO · 13.4 mm²', 'by you']);
    expect(factLines({ ...r, drawnHere: false, author: 'ab', loaded: true }, '')[1]).toBe('by ab · from a file');
    expect(factLines({ ...r, drawnHere: false, author: 'ab', loaded: true, edited_by: 'cd' }, '')[1]).toBe(
      'by ab · from a file · edited by cd',
    );
    expect(factLines({ ...r, drawnHere: false, author: 'anonymous' }, '')[1]).toBe('no name given');
    const merged = { ...r, drawnHere: false, author: 'ab', loaded: true, edited_by: 'cd' }; // #453
    expect(factLines({ ...merged, of: 'alice' }, '')[1]).toBe('by ab · from the labels of alice · edited by cd');
    expect(factLines({ ...merged, author: '', edited_by: '', of: 'new' }, '')[1]).toBe('no name given · drawn after the merge'); // `new` is nobody
    expect(factLines({ ...merged, author: '', edited_by: '', of: '' }, '')[1]).toBe('no name given · made by the merge');
  });
  it('says that a shape cuts out only while it has its fill (#338)', () => {
    const cut = (o: Partial<PanelRegion>) => kindText(shape('a', cortex, { mode: 'subtract', ...o }));
    expect([cut({ fill: true }), cut({ filling: true }), cut({}), cut({ closed: false })]).toEqual([
      'cuts out',
      'cuts out',
      'closed outline',
      'open line',
    ]);
  });
  it('names the axis of a cut, and the planes of a thick shape', () => {
    expect(planeText(shape('a', cortex, { axis: 'y', plane: 340 }))).toBe('plane y 340');
    const photo = shape('a', cortex, { on: 'photo', plane: 0 }); // on a picture beside the image: no plane, no stain (#461)
    expect(planeText(photo)).toBe('on the photo');
    expect(factLines(photo, 'NN')[0]).toMatch(/ · drawn on the photo( · |$)/);
    expect(factLines(photo, 'NN')[0]).not.toContain('NN');
    expect(planeText(shape('a', cortex, { planes: [1120, 1151] }))).toBe('plane 1181 (fills 1120 to 1151)');
    expect(planeShort(shape('a', cortex, { planes: [1120, 1151] }))).toBe('z 1181');
    const linked = shape('a', cortex, { planes: [896, 959], plane: 928, drawnHere: false }); // the plane that it was drawn on is not known
    expect([planeShort(linked), planeText(linked)]).toEqual(['z 896–959', 'planes 896 to 959']);
    expect(planeText({ ...linked, axis: 'y' })).toBe('planes y 896 to 959');
    expect(planeShort(shape('a', cortex, { drawnHere: false }))).toBe('z 1181');
  });
  it('has an icon for each kind', () => {
    expect([{ closed: false }, { closed: true }, { closed: true, fill: true }].map((o) => iconOf(shape('a', cortex, o)))).toEqual([
      'open',
      'shut',
      'full',
    ]);
  });
});
