import { describe, expect, it } from 'vitest';
import {
  besideVolume,
  endsAtStart,
  rescaleLabels,
  countTilted,
  TraceStore,
  changedVoxels,
  constantAxis,
  countLabels,
  displayToGlobal,
  fractionalTransform,
  mergedSets,
  outlineSkipReason,
  peopleNames,
  personSet,
  fromLevelCoord,
  inPlaneAxes,
  inSlab,
  pathToPlane,
  planeAxis,
  planeSlab,
  renderBox,
  strokeEdit,
  toLevelCoord,
  toLevelIndex,
  viewportToDisplay,
  type Edit,
} from '../src/index.js';

/** column-major mat4: scale s per CSS pixel along display x / y, translated to centre c */
const inv = (s: number, c: [number, number, number]) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1, 0, c[0], c[1], c[2], 1];

describe('panel geometry', () => {
  it('maps viewport pixels to display coordinates through the inverse view matrix', () => {
    expect(viewportToDisplay(inv(2, [100, 50, 7]), 0, 0)).toEqual([100, 50, 7]);
    expect(viewportToDisplay(inv(2, [100, 50, 7]), 10, -5)).toEqual([120, 40, 7]);
    // an xz panel: viewport y runs along display z
    const xz = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 10, 20, 30, 1];
    expect(viewportToDisplay(xz, 3, 4)).toEqual([13, 20, 34]);
  });
  it('writes display coordinates into the global position by display dimension index', () => {
    // global order t, z, y, x (zarr state); display x, y, z
    expect(displayToGlobal([5, 6, 7], [0, 1, 2, 3], [3, 2, 1])).toEqual([0, 7, 6, 5]);
  });
  it('finds the axis a panel looks along, and refuses oblique panels', () => {
    const names = ['t', 'z', 'y', 'x'];
    expect(planeAxis([0, 0, 1], [3, 2, 1], names)).toBe('z');
    expect(planeAxis([0, -1, 0], [3, 2, 1], names)).toBe('y');
    expect(planeAxis([2, 0, 0], [3, 2, 1], names)).toBe('x');
    expect(planeAxis([0, 0.6, 0.8], [3, 2, 1], names)).toBeNull();
  });
  it('converts global level-0 coordinates to level voxels (centres at integers, voxel k spans [k, k+1))', () => {
    expect(toLevelCoord(0.5, 0, 1)).toBe(0);
    expect(toLevelCoord(12, 4, 8)).toBe(0.5);
    expect(toLevelIndex(11.99, 4, 8)).toBe(0);
    expect(toLevelIndex(12, 4, 8)).toBe(1);
    expect(fromLevelCoord(toLevelCoord(123.4, 7, 4), 7, 4)).toBeCloseTo(123.4, 9);
    expect(inPlaneAxes('z')).toEqual(['y', 'x']);
    expect(inPlaneAxes('y')).toEqual(['z', 'x']);
    expect(inPlaneAxes('x')).toEqual(['z', 'y']);
  });
  it('gives the slab of level-0 positions where a level voxel (and so its outline) shows, exactly as toLevelIndex', () => {
    expect(planeSlab(3, 5, 4)).toEqual({ plane: 19, half: 2 });
    for (const [off, f] of [
      [0, 1],
      [5, 4],
      [-3, 8],
      [2.25, 2],
    ] as const)
      for (let index = -2; index < 4; index++) {
        const slab = planeSlab(index, off, f);
        for (let g = off - 4 * f; g < off + 6 * f; g += 0.25) expect(inSlab(g, slab)).toBe(toLevelIndex(g, off, f) === index);
        expect(inSlab(off + index * f, slab)).toBe(true);
        expect(inSlab(off + (index + 1) * f, slab)).toBe(false);
      }
  });
  it('turns a pointer path into a plane index and level-voxel vertices, per orientation', () => {
    const dim = { z: 1, y: 2, x: 3 };
    const pts = [
      [0, 40.2, 16.5, 32.5],
      [0, 40.2, 16.5, 32.5],
      [0, 40.2, 48.5, 32.5],
      [0, 40.2, 48.5, 64.5],
    ];
    const r = pathToPlane(pts, 'z', dim, [0, 0, 0], 2);
    expect(r.index).toBe(20);
    expect(r.vertices).toEqual([
      [7.75, 15.75],
      [23.75, 15.75],
      [23.75, 31.75],
    ]);
    const ry = pathToPlane(
      [
        [0, 9, 4.5, 1],
        [0, 13, 4.5, 3],
      ],
      'y',
      dim,
      [1, 0.5, 1],
      1,
    );
    expect(ry.index).toBe(4);
    expect(ry.vertices).toEqual([
      [7.5, -0.5],
      [11.5, 1.5],
    ]);
  });
  it('detects the plane of a 3-D outline (Neuroglancer polyline)', () => {
    const dim = { z: 2, y: 1, x: 0 };
    expect(
      constantAxis(
        [
          [1, 2, 5],
          [3, 9, 5.2],
          [7, 1, 5.1],
        ],
        dim,
      ),
    ).toBe('z');
    expect(
      constantAxis(
        [
          [1, 2, 5],
          [1, 9, 6],
          [1, 1, 9],
        ],
        dim,
      ),
    ).toBe('x');
    expect(
      constantAxis(
        [
          [1, 2, 5],
          [3, 9, 6],
          [7, 1, 9],
        ],
        dim,
      ),
    ).toBeNull();
  });
});

describe('the label sets of a merged file (#453)', () => {
  const of = (...names: string[]) => mergedSets(new Map(names.map((n) => [n, n.split('__')[0]!])), new Set(['regions']));
  const quiet = (...names: string[]) => [...of(...names).quiet];
  const people = ['regions__alice', 'regions__bob'];
  it('says whose each set is', () => {
    const m = of('regions', ...people, 'regions__candidate', 'cells__alice', 'layers__carol__2');
    expect(m.people).toEqual(['alice', 'bob', 'carol__2']);
    expect([...m.whose]).toEqual([
      ['regions__alice', 'alice'],
      ['regions__bob', 'bob'],
      ['regions__candidate', 'candidate'],
      ['cells__alice', 'alice'],
      ['layers__carol__2', 'carol__2'],
    ]);
  });
  it('paints the accepted set of a list, else the computed one, else those of the persons', () => {
    expect(quiet('regions', ...people, 'regions__candidate')).toEqual([...people, 'regions__candidate']);
    const layers = ['layers', 'layers__alice', 'layers__bob'];
    expect(quiet(...layers, 'layers__candidate')).toEqual(layers.slice(1));
    expect(quiet(...layers)).toEqual([]);
    expect(quiet('regions', ...people, 'regions__candidate', ...layers, 'layers__candidate')).toEqual([
      ...people,
      'regions__candidate',
      ...layers.slice(1),
    ]);
  });
  it('a set `regions` without an accepted record does not take the place of the computed one', () => {
    const names = ['regions', ...people, 'regions__candidate'];
    expect([...mergedSets(new Map(names.map((n) => [n, 'regions']))).quiet]).toEqual(people);
  });
  it('does not paint what the merge derived for a list that nobody labeled, unless there is nothing else', () => {
    expect(quiet('layers__alice', 'layers__candidate', 'tissue__candidate')).toEqual(['layers__alice', 'tissue__candidate']);
    expect(quiet('layers__candidate', 'tissue__candidate')).toEqual([]);
  });
  it('leaves other files alone: their own sets, and names that only look like it', () => {
    expect(of('regions', 'tissue')).toMatchObject({ whose: new Map(), people: [], quiet: new Set() });
    expect(mergedSets(new Map([['first__try', 'regions'], ['regions__', 'regions'], ['__proto__', 'regions']])).whose.size).toBe(0); // prettier-ignore
  });
});

describe('the set of a merged file that a new shape goes into (#453)', () => {
  const people = ['alice', 'lab-2'];
  it('is the one of who drew it, never the plain one, which means accepted', () => {
    expect(personSet('regions', 'alice', people)).toBe('regions__alice');
    expect(personSet('regions', ' Alice ', people)).toBe('regions__alice');
    expect(personSet('layers', 'Lab 2', people)).toBe('layers__lab-2');
    expect(personSet('regions', 'Ana', people)).toBe('regions__Ana');
  });
  it('has an id that a set name can hold', () => {
    expect(personSet('regions', 'Zoë Müller-Łoś (MIT)', people)).toBe('regions__Zoe-Muller-os-MIT');
    expect(personSet('regions', 'ana@lab.org', people)).toBe('regions__ana-lab-org');
    const long = personSet('regions', 'x'.repeat(54) + ' y'.repeat(40), people);
    expect(long).toBe('regions__' + 'x'.repeat(54));
    expect(personSet('regions', 'x'.repeat(300), people)).toHaveLength(64);
  });
  it('is a neutral one without a usable name, and never the computed one', () => {
    for (const who of ['', '  ', 'anonymous', 'Anonymous', '山田', '--', '__', 'candidate', 'Candidate'])
      expect(personSet('regions', who, people)).toBe('regions__new');
  });
  it('finds a person by the name that the file has for the id', () => {
    const whose = new Map([['regions__a1', 'a1'], ['regions__b2', 'b2'], ['regions__c3', 'c3'], ['regions__candidate', 'candidate']]); // prettier-ignore
    const by = (task: string, identity: unknown, source = 'human') => ({ task, prov: { source, params: { identity } } });
    const names = peopleNames(
      [
        by('regions__a1', { display_name: 'Ana M.', annotator: 'ana' }),
        by('regions__a1', { display_name: 'Ana M.', annotator: 'ana' }),
        by('regions__b2', { annotator: 'bob' }), // bob's labels, with some that eve edited: neither name says whose the set is
        by('regions__b2', { annotator: 'eve' }),
        by('regions__c3', { display_name: 'Chris' }),
        by('regions__c3', 'Dan'),
        by('regions__c3', { display_name: 7 }),
        by('regions__candidate', { display_name: 'Mia' }),
        by('regions', { display_name: 'Rob' }),
        by('regions__c3', { display_name: 'Net' }, 'pseudo'),
        { task: 'regions__c3', prov: null },
      ],
      whose,
    );
    expect([...names]).toEqual([['ana m.', 'a1'], ['chris', 'c3'], ['ana', 'a1']]); // prettier-ignore
    expect(personSet('regions', 'ANA M.', ['a1', 'b2'], names)).toBe('regions__a1');
    expect(personSet('regions', 'eve', ['a1', 'b2'], names)).toBe('regions__eve');
    // a name that several people have is nobody's, also when it is the name of three, or of one of them twice
    const sam = (...ids: string[]) => peopleNames(ids.map((id) => by(`regions__${id}`, { display_name: 'Sam' })), whose); // prettier-ignore
    for (const ids of [
      ['a1', 'b2'],
      ['a1', 'b2', 'c3'],
      ['a1', 'b2', 'a1'],
      ['a1', 'b2', 'c3', 'c3'],
    ])
      expect(personSet('regions', 'Sam', ['a1', 'b2', 'c3'], sam(...ids)), ids.join()).toBe('regions__Sam');
    expect(personSet('regions', 'Sam', ['a1', 'b2', 'c3'], sam('a1', 'a1'))).toBe('regions__a1');
  });
});

const square = (n: number) => new Uint8Array(n * n).fill(1);

describe('TraceStore', () => {
  it('says how many steps undo can take back; the shapes of a file are none', () => {
    const s = new TraceStore();
    const edit = (task: string) => ({ id: s.newId(), task, box: [0, 0, 0, 0, 0, 0] as never, data: new Uint8Array(0), fill: 5 });
    s.addBase(edit('file'));
    expect(s.depth).toBe(0);
    s.add(edit('a'));
    s.add(edit('b'));
    expect(s.depth).toBe(2);
    s.undo();
    expect(s.depth).toBe(1);
    s.redo();
    expect(s.depth).toBe(2);
  });
  it('says whether an edit of a kind is in any step, also one that was undone', () => {
    const s = new TraceStore();
    const edit = (on?: string) => ({
      id: s.newId(),
      task: 'regions',
      box: [0, 0, 0, 0, 0, 0] as never,
      data: new Uint8Array(0),
      fill: 5,
      ...(on ? { on } : {}),
    });
    s.add(edit('photo'));
    expect(s.holds((e) => !e.on)).toBe(false);
    s.add(edit());
    s.undo();
    expect(s.holds((e) => !e.on)).toBe(true);
    s.add(edit('photo'));
    expect(s.holds((e) => !e.on)).toBe(false);
  });
  it('keeps the edits of a loaded file through undo and redo', () => {
    const s = new TraceStore();
    const edit = (task: string) => ({ id: s.newId(), task, box: [0, 0, 0, 0, 0, 0] as never, data: new Uint8Array(0), fill: 5 });
    s.add(edit('mine'));
    s.undo();
    s.addBase(edit('file'), edit('file'));
    expect(s.undo()).toBe(false);
    expect(s.edits.map((e) => e.task)).toEqual(['file', 'file']);
    expect(s.redo()).toBe(true);
    expect(s.edits.map((e) => e.task)).toEqual(['mine', 'file', 'file']);
  });
  it('gives back a file that could not be shown, from every step, and leaves what was drawn (#453)', () => {
    const s = new TraceStore();
    const edit = (task: string) => ({ id: s.newId(), task, box: [0, 0, 0, 0, 0, 0] as never, data: new Uint8Array(0), fill: 5 });
    s.add(edit('one'));
    s.add(edit('two'));
    s.undo();
    const file = [edit('file'), edit('file')];
    s.addBase(...file);
    const rev = s.rev;
    s.takeBase(...file);
    expect([s.edits.map((e) => e.task), s.depth, s.rev > rev]).toEqual([['one'], 1, true]);
    s.redo();
    expect(s.edits.map((e) => e.task)).toEqual(['one', 'two']);
  });
  it('changes several edits in one undo step, and none when nothing changes', () => {
    const s = new TraceStore();
    const edit = (task: string) => ({ id: s.newId(), task, box: [0, 0, 0, 0, 0, 0] as never, data: new Uint8Array(0), fill: 5 });
    s.add(edit('a'), edit('b'), edit('a'));
    expect(s.replaceEach((e) => e)).toBe(false);
    expect(s.replaceEach((e) => (e.task === 'a' ? { ...e, fill: 6 } : e))).toBe(true);
    expect(s.edits.map((e) => e.fill)).toEqual([6, 5, 6]);
    s.undo();
    expect(s.edits.map((e) => e.fill)).toEqual([5, 5, 5]);
  });
  it('places a plane mask on each orientation', () => {
    const m = new Uint8Array([1, 0, 1, 1, 1, 0]); // 2 rows x 3 columns
    const z = strokeEdit(1, 't', 'add', 5, 'z', 4, 10, 20, 2, 3, m, []);
    expect(z.box).toEqual([4, 10, 20, 1, 2, 3]);
    expect(Array.from(renderBox([z], 't', 20, 23, 10, 12, 4, 5))).toEqual([5, 0, 5, 5, 5, 0]);
    const y = strokeEdit(1, 't', 'add', 5, 'y', 4, 10, 20, 2, 3, m, []);
    expect(y.box).toEqual([10, 4, 20, 2, 1, 3]);
    expect(Array.from(renderBox([y], 't', 20, 23, 4, 5, 10, 12))).toEqual([5, 0, 5, 5, 5, 0]);
    const x = strokeEdit(1, 't', 'add', 5, 'x', 4, 10, 20, 2, 3, m, []);
    expect(x.box).toEqual([10, 20, 4, 2, 3, 1]);
    // x fastest: the single x column, then y (b), then z (a)
    expect(Array.from(renderBox([x], 't', 4, 5, 20, 23, 10, 12))).toEqual([5, 0, 5, 5, 5, 0]);
    expect(() => strokeEdit(1, 't', 'add', 5, 'z', 0, 0, 0, 2, 2, m, [])).toThrow(RangeError);
  });

  it('replays add, subtract and loaded blocks in order, clipped to the requested box', () => {
    const a = strokeEdit(1, 'regions', 'add', 5, 'z', 0, 0, 0, 4, 4, square(4), []);
    const b = strokeEdit(2, 'regions', 'add', 6, 'z', 0, 2, 2, 4, 4, square(4), []);
    const e = strokeEdit(3, 'regions', 'subtract', 6, 'z', 0, 1, 1, 2, 2, square(2), []);
    const blk: Edit = { id: 4, task: 'regions', box: [0, 0, 6, 1, 1, 2], data: new Uint8Array([7, 0]), fill: null };
    const other = strokeEdit(5, 'tissue', 'add', 4, 'z', 0, 0, 0, 8, 8, square(8), []);
    const out = renderBox([a, b, e, blk, other], 'regions', 0, 8, 0, 6, 0, 1);
    const row = (y: number) => Array.from(out.slice(y * 8, y * 8 + 8));
    expect(row(0)).toEqual([5, 5, 5, 5, 0, 0, 7, 0]);
    expect(row(1)).toEqual([5, 0, 0, 5, 0, 0, 0, 0]);
    expect(row(2)).toEqual([5, 0, 0, 6, 6, 6, 0, 0]);
    expect(row(3)).toEqual([5, 5, 6, 6, 6, 6, 0, 0]);
    expect(row(5)).toEqual([0, 0, 6, 6, 6, 6, 0, 0]);
    expect(countLabels([a, b, e, blk, other], 'regions')).toEqual({ 5: 9, 6: 15, 7: 1 });
    // a chunk request that starts inside the edits
    expect(Array.from(renderBox([a, b, e], 'regions', 3, 5, 3, 4, 0, 1))).toEqual([6, 6]);
    expect(renderBox([a], 'regions', 10, 12, 10, 12, 0, 1).every((v) => v === 0)).toBe(true);
  });

  it('undoes and redoes edits and clears, and bumps the revision each time', () => {
    const s = new TraceStore();
    const a = strokeEdit(s.newId(), 'regions', 'add', 5, 'z', 3, 0, 0, 2, 2, square(2), []);
    const b = strokeEdit(s.newId(), 'regions', 'subtract', 5, 'z', 3, 0, 0, 1, 1, square(1), []);
    s.add(a);
    s.add(b);
    expect(s.counts('regions')).toEqual({ 5: 3 });
    const r0 = s.rev;
    expect(s.undo()).toBe(true);
    expect(s.counts('regions')).toEqual({ 5: 4 });
    expect(s.rev).toBe(r0 + 1);
    expect(s.redo()).toBe(true);
    expect(s.counts('regions')).toEqual({ 5: 3 });
    expect(s.redo()).toBe(false);
    s.clear();
    expect(s.edits).toHaveLength(0);
    s.undo();
    expect(s.edits).toHaveLength(2);
    s.undo();
    s.add(strokeEdit(s.newId(), 'tissue', 'add', 4, 'z', 0, 0, 0, 1, 1, square(1), []));
    expect(s.canRedo).toBe(false); // a new edit drops the redo branch
    expect(s.tasks()).toEqual(['regions', 'tissue']);
    s.clear('tissue');
    expect(s.tasks()).toEqual(['regions']);
  });
});

describe('voxels a stroke changes (#79)', () => {
  const ones = (n: number) => new Uint8Array(n).fill(1);
  const drop = (before: readonly Edit[], e: Edit, cls: number) =>
    (countLabels(before, 'regions')[cls] ?? 0) - (countLabels([...before, e], 'regions')[cls] ?? 0);

  it('counts an erase by the painted voxels it clears, not the voxels inside its outline', () => {
    const a = strokeEdit(1, 'regions', 'add', 5, 'z', 0, 0, 0, 4, 4, square(4), []);
    const e = strokeEdit(2, 'regions', 'subtract', 5, 'z', 0, 0, 2, 4, 4, square(4), []); // half outside the painted square
    expect(changedVoxels([a], e)).toBe(8);
    expect(drop([a], e, 5)).toBe(8);
    expect(changedVoxels([], e)).toBe(0); // nothing painted: nothing erased
    // an erase clears every class of its label set
    const b = strokeEdit(3, 'regions', 'add', 6, 'z', 0, 0, 4, 4, 2, ones(8), []);
    expect(changedVoxels([a, b], e)).toBe(16);
  });

  it('counts an add by the voxels it newly paints or relabels', () => {
    const a = strokeEdit(1, 'regions', 'add', 5, 'z', 0, 0, 0, 4, 4, square(4), []);
    const same = strokeEdit(2, 'regions', 'add', 5, 'z', 0, 2, 2, 4, 4, square(4), []);
    expect(changedVoxels([a], same)).toBe(12);
    expect(-drop([a], same, 5)).toBe(12);
    expect(changedVoxels([a], strokeEdit(3, 'regions', 'add', 6, 'z', 0, 2, 2, 4, 4, square(4), []))).toBe(16);
    expect(changedVoxels([a, same], same)).toBe(0); // the same stroke again changes nothing
    // a mask with holes: only its set voxels count
    const holes = strokeEdit(4, 'regions', 'add', 5, 'z', 0, 3, 3, 2, 2, new Uint8Array([1, 0, 0, 1]), []);
    expect(changedVoxels([a], holes)).toBe(1);
  });

  it('ignores other label sets and other planes, and compares a loaded block value by value', () => {
    const e = strokeEdit(1, 'regions', 'subtract', 5, 'z', 0, 0, 0, 4, 4, square(4), []);
    expect(changedVoxels([strokeEdit(2, 'tissue', 'add', 4, 'z', 0, 0, 0, 4, 4, square(4), [])], e)).toBe(0);
    expect(changedVoxels([strokeEdit(3, 'regions', 'add', 5, 'z', 1, 0, 0, 4, 4, square(4), [])], e)).toBe(0);
    const a = strokeEdit(4, 'regions', 'add', 5, 'z', 0, 0, 0, 4, 4, square(4), []);
    const blk: Edit = { id: 5, task: 'regions', box: [0, 0, 0, 1, 1, 3], data: new Uint8Array([5, 6, 0]), fill: null };
    expect(changedVoxels([a], blk)).toBe(1);
  });

  it('gives the same count when it renders the box in slabs (x planes, planes over a million voxels)', () => {
    // an x plane: box (h, 1 column of x): several rows of the plane per slab
    const ax = strokeEdit(1, 'regions', 'add', 5, 'x', 7, 0, 0, 30, 20, ones(600), []);
    const ex = strokeEdit(2, 'regions', 'subtract', 5, 'x', 7, 10, 10, 30, 20, ones(600), []);
    expect(changedVoxels([ax], ex)).toBe(200);
    expect(drop([ax], ex, 5)).toBe(200);
    // a z plane of 1.1 M voxels is rendered in two bands of rows; the erase overlaps both
    const a = strokeEdit(3, 'regions', 'add', 5, 'z', 0, 0, 0, 1100, 1000, ones(1.1e6), []);
    const e = strokeEdit(4, 'regions', 'subtract', 5, 'z', 0, 20, 0, 1100, 1000, ones(1.1e6), []); // its rows 0-1079 overlap: bands 0-1047, 1048-1099
    expect(changedVoxels([a], e)).toBe(1080000);
    expect(drop([a], e, 5)).toBe(1080000);
  });
});

describe('layer placement and link outlines', () => {
  it('translates a rounded voxel offset by its fractional rest, in level voxels', () => {
    expect(fractionalTransform([0, 64, 128], 32, [6, 3, 3])).toBeNull();
    const t = fractionalTransform([10, 50, 75], 32, [6, 3.2, 3])!;
    // x: 75 / 32 = 2.34 -> rounded 2, rest 0.34; y: 50 / 32 = 1.5625 -> 2, rest -0.4375; z: 10 / 32 -> 0, rest 0.3125
    expect(t.matrix.map((r) => r[3])).toEqual([75 / 32 - 2, 50 / 32 - 2, 10 / 32]);
    expect(t.outputDimensions).toEqual({ x: [3e-6, 'm'], y: [3.2e-6, 'm'], z: [6e-6, 'm'] });
    // a level-voxel index i at voxel_offset round(off / f) plus the rest lands at the exact global place i f + off
    const vo = Math.round(75 / 32);
    expect((5 + vo + t.matrix[0]![3]!) * 32).toBeCloseTo(5 * 32 + 75, 9);
  });
  it('fills only whitelisted outlines from a link', () => {
    const T = { regions: [5, 6, 1, 254, 255] };
    expect(outlineSkipReason({ task: 'regions', cls: 5, mode: 'add' }, T)).toBeNull();
    expect(outlineSkipReason({ task: 'regions', cls: 5, mode: 'subtract' }, T)).toBeNull();
    expect(outlineSkipReason({ task: 'cells', cls: 2, mode: 'add' }, T)).toMatch(/label set/);
    expect(outlineSkipReason({ task: 'constructor', cls: 5, mode: 'add' }, T)).toMatch(/label set/);
    expect(outlineSkipReason({ task: 'regions', cls: 9, mode: 'add' }, T)).toMatch(/class/);
    expect(outlineSkipReason({ task: 'regions', cls: '5', mode: 'add' }, T)).toMatch(/class/);
    expect(outlineSkipReason({ task: 'regions', cls: 5, mode: 'paint' }, T)).toMatch(/mode/);
    expect(outlineSkipReason({ task: 'regions', cls: 255, mode: 'add', loaded: 1 }, T)).toMatch(/loaded/);
  });
});

describe('a panel that shows two axes', () => {
  it('looks along the third', () => {
    expect(planeAxis([0, 0, 1], [0, 1, -1], ['x', 'y', 'z'])).toBe('z');
    expect(planeAxis([0, 0, 1], [1], ['z', 'y', 'x', 'c^'])).toBeNull(); // x or z
    expect(planeAxis([0, 0, 1], [2, 1, -1], ['z', 'y', 'x', 'c^'])).toBe('z');
    expect(planeAxis([0, 1, 0], [0, 1, -1], ['x', 'y', 'z'])).toBe('y');
  });
});

describe('another pixel size for the same image (#269)', () => {
  const doc = (f: number) => ({
    schema: 'allineate.labels',
    volume: { shape: [2, 10, 10], voxel_size_um: [1, 2 * f, 2 * f], origin_um: [0.5, f, f] },
    annotations: [
      {
        geometry: {
          plane: { axis: 'z', position_um: 1.5 },
          vertices_um: [
            [3 * f, 4 * f],
            [7 * f, 4 * f],
          ],
          rings_um: [
            [
              [f, f],
              [2 * f, f],
            ],
          ],
        },
      },
      { geometry: { points_um: [[1.5, 3 * f, 5 * f]] } },
      { geometry: { position_um: [0.5, f, 2 * f], radius_um: 4 * f } },
      { geometry: { min_um: [0, 0, 0], max_um: [1, 6 * f, 8 * f] } },
    ],
  });
  it('moves no shape: each place is still that of the same pixel', () => {
    const px = { ...doc(1), version: { number: 1, content_hash: 'x' }, history: [] };
    Object.assign(px.volume, { pixel_axes: ['z', 'y', 'x'] });
    const um = JSON.parse(rescaleLabels(JSON.stringify(px), [1, 2, 2], [1, 50, 50], ['z']));
    expect(um).toEqual({ ...doc(25), volume: { ...doc(25).volume, pixel_axes: ['z'] } }); // the old checksum is gone
    expect(JSON.parse(rescaleLabels(JSON.stringify(um), [1, 50, 50], [1, 2, 2], []))).toEqual(doc(1));
  });
  it('moves an outline on a tilted plane with its pixels, and keeps its directions at right angles (#461)', () => {
    const [c, s] = [Math.cos(0.3), Math.sin(0.3)];
    const plane = { point_um: [5, 6, 7], a: [s, c * 0.8, c * 0.6], b: [0, -0.6, 0.8] };
    const geometry = {
      plane,
      vertices_um: [
        [1, 2],
        [3, -4],
        [5, 6],
      ],
      rings_um: [
        [
          [1, 1],
          [2, 1],
          [1, 2],
        ],
      ],
    };
    const text = JSON.stringify({ ...doc(1), annotations: [{ type: 'polygon', geometry }] });
    type G = typeof geometry;
    const at = (g: G) =>
      [...g.vertices_um, ...g.rings_um[0]!].map(([u, v]) => g.plane.point_um.map((p, i) => p + u! * g.plane.a[i]! + v! * g.plane.b[i]!));
    const got = (JSON.parse(rescaleLabels(text, [1, 2, 2], [3, 2, 5])) as { annotations: { geometry: G }[] }).annotations[0]!.geometry;
    at(geometry).forEach((p, n) => p.forEach((x, i) => expect(at(got)[n]![i]).toBeCloseTo(x * [3, 1, 2.5][i]!, 9)));
    const dot = (u: number[], v: number[]) => u.reduce((t, x, i) => t + x * v[i]!, 0);
    expect(
      [dot(got.plane.a, got.plane.a), dot(got.plane.b, got.plane.b), dot(got.plane.a, got.plane.b)].map((x) => Math.abs(+x.toFixed(9))),
    ).toEqual([1, 1, 0]);
    expect([countTilted(JSON.parse(text)), countTilted(doc(1)), countTilted({})]).toEqual([1, 0, 0]);
  });
  it('leaves outlines that are not rings as they are, for allineate.labels to refuse, and does not throw on them', () => {
    const plane = { axis: 'z', position_um: 1.5 };
    const bad = [
      { type: 'polyline', geometry: { plane, points_um: [[1.5, 2, 2]], rings_um: [5] } },
      { type: 'polygon', geometry: { plane, vertices_um: [5], rings_um: [[5]] } },
      { type: 'polygon', geometry: { plane, vertices_um: [[2, 'a']], rings_um: 'x' } },
      { type: 'polygon', geometry: { plane: { axis: 'q', position_um: 1.5 }, vertices_um: [[2, 2]] } },
    ];
    const out = JSON.parse(rescaleLabels(JSON.stringify({ ...doc(1), annotations: bad }), [1, 2, 2], [1, 4, 4]));
    expect(
      out.annotations.map((a: { geometry: { rings_um?: unknown; vertices_um?: unknown } }) => [
        a.geometry.vertices_um,
        a.geometry.rings_um,
      ]),
    ).toEqual([
      [undefined, [5]],
      [[5], [[5]]],
      [[[2, 'a']], 'x'],
      [[[2, 2]], undefined],
    ]);
    expect(out.annotations[0].geometry.points_um).toEqual([[1.5, 4, 4]]);
  });
});

describe('endsAtStart', () => {
  const line = (n: number, f: (t: number) => [number, number]) => Array.from({ length: n }, (_, i) => f(i / (n - 1)));
  const ring = (r: number, part = 1) => line(40, (t) => [r * Math.cos(2 * Math.PI * part * t), r * Math.sin(2 * Math.PI * part * t)]);
  it('closes a line that comes back to its start', () => {
    expect(endsAtStart(ring(40))).toBe(true);
    expect(endsAtStart(ring(40, 0.95))).toBe(true); // 12.5 pixels short
    expect(endsAtStart(ring(40, 0.8))).toBe(false);
  });
  it('leaves a short line drawn slowly open', () => {
    expect(endsAtStart(line(20, (t) => [14 * t, 0]))).toBe(false);
    expect(endsAtStart(line(20, (t) => [14 * t, 2 * Math.sin(9 * t)]))).toBe(false);
    expect(endsAtStart(line(30, () => [5, 5]))).toBe(false); // a press that did not move
  });
  it('gives a finger more room', () => {
    expect(endsAtStart(ring(60, 0.94))).toBe(false);
    expect(endsAtStart(ring(60, 0.94), 2)).toBe(true);
  });
});

describe('the image beside the first one, as a link states it (#461)', () => {
  const id = `f${'1b'.repeat(32)}`;
  const vol = {
    shape: [1, 40, 30],
    voxel_size_um: [1, 1, 1],
    origin_um: [0.5, 0.5, 0.5],
    level: 0,
    asset: id,
    pixel_axes: ['z', 'y', 'x'],
  };
  it('keeps what the label document needs, and nothing else', () => {
    expect(besideVolume({ ...vol, url: 'https://example.org', orientation: [6] }, id)).toEqual(vol);
  });
  it('keeps a coarser level: another image of a section is drawn on at the one that fits the zoom', () => {
    expect(besideVolume({ ...vol, level: 4 }, id)).toEqual({ ...vol, level: 4 });
  });
  it.each([
    ['another image', { asset: `f${'2c'.repeat(32)}` }],
    ['a level that is none', { level: -1 }],
    ['a level that is no whole number', { level: 1.5 }],
    ['no level', { level: undefined }],
    ['no size', { shape: [1, 40] }],
    ['a size below one', { shape: [0, 40, 30] }],
    ['a size that is no number', { voxel_size_um: [1, 'a', 1] }],
    ['a place that is not finite', { origin_um: [0, Infinity, 0] }],
  ])('is refused with %s', (_, x) => expect(besideVolume({ ...vol, ...x }, id)).toBeNull());
  it('is refused when it is none', () => expect([null, 'x', 3].map((v) => besideVolume(v, id))).toEqual([null, null, null]));
});
