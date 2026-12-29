// Grouping, order, sections, gaps and neighbors (issue #272).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  arrange,
  gapsOf,
  headingsOf,
  inContrast,
  inOrder,
  offeredFor,
  runningOf,
  stepIn,
  sectionsOf,
  withAssumedPositions,
  withProperty,
  type Placed,
} from '../src/arrange.js';

const item = (section: string | undefined, contrast: string, position?: number, props: Record<string, string> = {}): Placed => ({
  id: `${props.subject ?? ''}${section}${contrast}`,
  path: `${props.subject ?? ''}/${section}_${contrast}.png`,
  props,
  facts: { section, contrast, position, ...(position === undefined ? {} : { from: 'measured' as const }) },
});
const ids = (l: readonly Placed[]) => l.map((t) => `${t.facts.section}${t.facts.contrast}`).join(' ');

describe('order', () => {
  it('goes along the cut by position, not by number, and by number where no position is known', () => {
    const measured = [item('57', 'NN', 50), item('53', 'NN', 60), item('10', 'NN', 10)];
    expect(ids(inOrder(measured, ['position']))).toBe('10NN 57NN 53NN');
    expect(ids(inOrder([item('10', 'NN'), item('9', 'NN')], ['position']))).toBe('9NN 10NN');
  });
  it('follows an order that the data state, whatever the positions, and then says nothing of missing sections', () => {
    const at = (s: string, position: number | undefined, order?: number): Placed => {
      const t = item(s, 'a', position);
      return { ...t, facts: { ...t.facts, order } };
    };
    const l = [at('c09s42', 6, 3), at('loose', undefined), at('c09s41', 7, 2), at('c19s41', 1, 1), at('c09s43', 30, 4)];
    expect(inOrder(l, ['position']).map((t) => t.facts.section)).toEqual(['c19s41', 'c09s41', 'c09s42', 'c09s43', 'loose']);
    expect(gapsOf(sectionsOf(l)).size).toBe(0);
  });
  it('never mixes the positions of two subjects', () => {
    const l = [item('1', 'a', 50, { subject: 'B' }), item('2', 'a', 10, { subject: 'A' }), item('3', 'a', 90, { subject: 'A' })];
    expect(ids(inOrder(l, ['position']))).toBe('2a 3a 1a');
    expect(ids(inOrder(l, ['position'], { subject: (a, b) => b.localeCompare(a) }))).toBe('1a 2a 3a');
  });
  it('keeps a subject of the same name in two datasets apart: order, groups and gaps', () => {
    const l = [
      item('1', 'a', 0, { dataset: 'B', subject: 'M1' }),
      item('9', 'a', 5, { dataset: 'A', subject: 'M1' }),
      item('2', 'a', 1000, { dataset: 'B', subject: 'M1' }),
    ];
    expect(ids(inOrder(l, ['position']))).toBe('9a 1a 2a');
    expect(arrange(l, ['subject', 'position']).map((g) => [g.value, ids(g.items)])).toEqual([
      ['M1', '9a'],
      ['M1', '1a 2a'],
    ]);
    expect(sectionsOf([...l, item('1', 'b', 0, { dataset: 'A', subject: 'M1' })]).map((s) => s.items.length)).toEqual([1, 1, 1, 1]);
  });
  it('orders by any property, along the cut within the same value; items without it come last', () => {
    const l = [
      item('3', 'a', 3, { date: '2021-02' }),
      item('2', 'a', 2),
      item('4', 'a', 4, { date: '2021-01' }),
      item('1', 'a', 1, { date: '2021-02' }),
    ];
    expect(ids(inOrder(l, ['date']))).toBe('4a 1a 3a 2a');
  });
  it('gives a section without a position a place between its numbered neighbors, as assumed', () => {
    const [, , c] = withAssumedPositions([item('10', 'a', 100), item('14', 'a', 500), item('11', 'a')]);
    expect(c!.facts).toMatchObject({ position: 200, from: 'assumed' });
    const none = [item('10', 'a'), item('11', 'a')];
    expect(withAssumedPositions(none)).toEqual(none);
  });
});

describe('groups', () => {
  const l = [item('1', 'NN', 1), item('1', 'YO', 1), item('2', 'NN', 2), item(undefined, 'NN')];
  it('the properties with few values give headings, up to the first one that runs on; what has no value stands last', () => {
    expect(arrange(l, ['position'])).toHaveLength(1);
    const g = arrange(l, ['contrast', 'region', 'section', 'subject']);
    expect(g.map((x) => [x.value, x.items.length, x.groups.map((y) => [y.value, y.groups.length])])).toEqual([
      ['NN', 3, [[undefined, 0]]],
      ['YO', 1, [[undefined, 0]]],
    ]);
    expect(headingsOf(['position', 'contrast'])).toEqual([]);
    expect([runningOf(['contrast']), runningOf(['-contrast', '-section', 'position'])]).toEqual(['position', 'section']);
  });
  it('a date gives a heading for each month, and sorts within it', () => {
    const at = (s: string, date?: string) => item(s, 'a', undefined, date ? { date } : {});
    const days = [at('1', '2021-03-02'), at('2'), at('3', '2021-02-20'), at('4', '2021-02-03')];
    const read = (by: string[]) => arrange(days, by).map((g) => [g.value, ids(g.items)]);
    expect(read(['date', 'contrast'])).toEqual([
      ['2021-02', '4a 3a'],
      ['2021-03', '1a'],
      [undefined, '2a'],
    ]);
    expect(read(['-date']).map(([m]) => m)).toEqual(['2021-03', '2021-02', undefined]);
  });
  it('turns each property around by itself; places turn within their block, and what has no value stays last', () => {
    expect(arrange(l, ['-contrast', '-position']).map((g) => [g.value, ids(g.items)])).toEqual([
      ['YO', '1YO'],
      ['NN', '2NN 1NN undefinedNN'],
    ]);
    const two = [item('1', 'a', 1, { subject: 'A' }), item('2', 'a', 2, { subject: 'A' }), item('3', 'a', 3, { subject: 'B' })];
    expect(ids(inOrder(two, ['-position']))).toBe('2a 1a 3a');
    expect(ids(inOrder(two, ['-subject', 'position']))).toBe('3a 1a 2a');
    expect(ids(inOrder([item('9', 'a'), item('10', 'a')], ['-position']))).toBe('10a 9a'); // by number where no place is known
  });
  it('puts headings in the order it is given', () => {
    expect(arrange(l, ['contrast'], { contrast: (a) => (a === 'YO' ? -1 : 1) }).map((x) => x.value)).toEqual(['YO', 'NN']);
  });
  it('offers what tells the images apart, and puts a new property where it changes the list', () => {
    expect(offeredFor(l, ['subject', 'contrast', 'date', 'position', 'section'])).toEqual(['contrast', 'position', 'section']);
    expect(offeredFor([], ['contrast', 'position'])).toEqual(['position']);
    expect(withProperty(['position'], 'contrast')).toEqual(['contrast', 'position']);
    expect(withProperty(['-subject', 'date'], 'section')).toEqual(['-subject', 'section', 'date']);
    expect(withProperty(['subject'], 'region')).toEqual(['subject', 'region']);
  });
});

describe('sections', () => {
  const l = [item('1', 'NN', 0), item('1', 'YO', 0), item('2', 'YO', 100), item('3', 'NN', 200), item('6', 'NN', 510)];
  it('images of one section stand together; an image of an unknown section stands alone', () => {
    expect(sectionsOf([...l, item(undefined, 'a'), item(undefined, 'b')]).map((s) => s.items.length)).toEqual([2, 1, 1, 1, 1, 1]);
    const s = sectionsOf(l)[0]!;
    expect([inContrast(s, 'YO')?.id, inContrast(s, 'LEC')]).toEqual([l[1]!.id, undefined]);
  });
  it('a gap is a distance along the cut; numbers count only where no position is known, and say so', () => {
    expect([...gapsOf(sectionsOf(l)).values()]).toEqual([{ missing: 2, by: 'position' }]);
    expect([...gapsOf(sectionsOf([item('1', 'a'), item('2', 'a'), item('6', 'a')])).values()]).toEqual([{ missing: 3, by: 'number' }]);
    // a number that is left out where the next section follows directly is no gap
    expect(gapsOf(sectionsOf([item('1', 'a', 0), item('2', 'a', 100), item('6', 'a', 200)])).size).toBe(0);
  });
  it('steps along a list, at most to its end; undefined from an item that is not in it', () => {
    const l_ = [1, 2, 3, 4];
    expect([2, 3, 1, -9].map((k) => stepIn(l_, (x) => x === 2, k))).toEqual([4, 4, 3, 1]);
    expect(stepIn(l_, (x) => x === 9, 1)).toBeUndefined();
  });
  it('a gap of one section between single steps', () => {
    const l_ = [0, 100, 300, 400].map((p, i) => item(String(i + 1), 'a', p));
    expect([...gapsOf(sectionsOf(l_))]).toEqual([['/3', { missing: 1, by: 'position' }]]);
  });
  it('images of one section at slightly different places make no gap', () => {
    const l_ = [item('1', 'a', 0), item('2', 'a', 100), item('2', 'b', 350), item('3', 'a', 200)];
    expect(gapsOf(sectionsOf(l_)).size).toBe(0);
  });
  it('the usual distance is the middle one, not the smallest, and sections at one place do not count', () => {
    const close = [0, 100, 110, 210, 310].map((p, i) => item(String(i + 1), 'a', p));
    expect(gapsOf(sectionsOf(close)).size).toBe(0);
    const same = [0, 0, 0, 0, 100, 200, 500].map((p, i) => item(String(i + 1), 'a', p));
    expect([...gapsOf(sectionsOf(same))]).toEqual([['/7', { missing: 2, by: 'position' }]]);
  });
  it('reads positions given as text, and numbers in names only where the name is a number', () => {
    const text = (section: string, position?: string): Placed => ({
      id: section,
      path: section,
      props: position ? { position } : {},
      facts: { section },
    });
    expect(withAssumedPositions([text('10', '100'), text('slab 12', '300'), text('11')])[2]!.facts.position).toBe(200);
    expect(gapsOf(sectionsOf([text('slab 1'), text('slab 4')])).get('/slab 4')).toEqual({ missing: 2, by: 'number' });
    expect(gapsOf(sectionsOf([text('ADO6R2'), text('112O6R2')])).size).toBe(0); // names of donors and rounds
  });
});

describe('packages/app/site/positions.json', () => {
  it('has the measured order of the slabs of MITU01', () => {
    const p = (
      JSON.parse(readFileSync(new URL('../../../packages/app/site/positions.json', import.meta.url), 'utf8')) as {
        subjects: Record<string, Record<string, [number, string]>>;
      }
    ).subjects.MITU01!;
    const order = sectionsOf(Object.entries(p).map(([s, [um]]) => item(s, 'YO', um)));
    const n = order.map((s) => s.section);
    expect(n.slice(0, 3)).toEqual(['6', '8', '9']);
    expect(n.slice(n.indexOf('57') - 1, n.indexOf('57') + 2)).toEqual(['50', '57', '53']);
    const gaps = gapsOf(order);
    expect(gaps.get('/147')).toMatchObject({ by: 'position' });
    expect(gaps.get('/147')!.missing).toBeGreaterThan(15);
    expect(gaps.get('/9')).toBeUndefined();
  });
});
