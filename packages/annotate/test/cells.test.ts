import { describe, expect, it } from 'vitest';
import { boxOfRuns, cellsName, fitRuns, freeRuns, paintRuns, RUN, runsOf, StoredChunks, storedRuns, tooMuch } from '../src/cells.js';
import { runProvenance } from '../src/proposals.js';
import { changedVoxels, renderBox, taskBounds, TraceStore, type Edit, type Vec3 } from '../src/trace.js';

const image = (planes: string[][]) => (z: number) => Uint32Array.from(planes[z]!.join(''), (c) => (c === '.' ? 0 : c.charCodeAt(0)));
const sizeOf = (planes: string[][]) => [0, planes.length, 0, planes[0]!.length, 0, planes[0]![0]!.length] as const;
const taken = (planes: string[][]) => runsOf(image(planes), sizeOf(planes))!;
const painted = (runs: Uint32Array, [nz, ny, nx]: Vec3) => {
  const out = new Uint32Array(nz * ny * nx);
  paintRuns(runs, out, 0, nx, 0, ny, 0, nz);
  return [...out];
};
const A = [
  ['aa.b', 'a..b'],
  ['a.cc', '....'],
];

describe('objects as runs', () => {
  it('hold every voxel, with the objects numbered as they come', () => {
    const { runs, n } = taken(A);
    expect(n).toBe(3);
    expect(runs.length / RUN).toBe(6);
    expect(painted(runs, [2, 2, 4])).toEqual([1, 1, 0, 2, 1, 0, 0, 2, 1, 0, 3, 3, 0, 0, 0, 0]);
    expect(boxOfRuns(runs)).toEqual([0, 2, 0, 2, 0, 4]);
    expect(boxOfRuns(new Uint32Array(0))).toBeNull();
  });
  it('lie where the box of the run lies, and more than the limit are refused', () => {
    expect([...runsOf(image([['.a']]), [0, 1, 7, 8, 100, 102])!.runs]).toEqual([0, 7, 101, 1, 1]);
    expect(runsOf(image(A), sizeOf(A), 5)).toBeNull();
    expect(runsOf(image(A), sizeOf(A), 6)).not.toBeNull();
  });
  it('are drawn in a part of the volume, over what is there', () => {
    const out = new Uint32Array(4).fill(9);
    paintRuns(taken(A).runs, out, 1, 3, 0, 1, 0, 2);
    expect([...out]).toEqual([1, 9, 9, 3]);
  });
});

describe('objects on another grid', () => {
  it('stay as they are on the same one, and grow on a finer one', () => {
    const a = taken(A);
    const same = fitRuns(a, [2, 2, 2], [2, 2, 2], [2, 2, 4])!;
    expect(painted(same.runs, [2, 2, 4])).toEqual(painted(a.runs, [2, 2, 4]));
    const fine = fitRuns(a, [1, 2, 2], [1, 1, 1], [2, 4, 8])!;
    const big = painted(fine.runs, [2, 4, 8]);
    const small = painted(a.runs, [2, 2, 4]);
    for (let z = 0; z < 2; z++)
      for (let y = 0; y < 4; y++)
        for (let x = 0; x < 8; x++) expect(big[(z * 4 + y) * 8 + x]).toBe(small[(z * 2 + (y >> 1)) * 4 + (x >> 1)]);
    expect([fine.n, fine.lost]).toEqual([3, 0]);
    expect(fitRuns(a, [1, 2, 2], [1, 1, 1], [2, 4, 8], 11)).toBeNull();
  });
  it('one that no middle of a coarse voxel meets gets one voxel; without a free one it is counted', () => {
    const one = fitRuns(taken([['a...', '....', '....', '....']]), [1, 1, 1], [1, 4, 4], [1, 1, 1])!;
    expect([[...one.runs], one.n, one.lost]).toEqual([[0, 0, 0, 1, 1], 1, 0]);
    const two = fitRuns(taken([['a..b', '....', '....', '....']]), [1, 1, 1], [1, 4, 4], [1, 1, 1])!;
    expect([two.runs.length / RUN, two.n, two.lost]).toEqual([1, 1, 1]);
    // the numbers have a gap now: freeRuns closes it
    expect(freeRuns(two.runs, [], 5)).toMatchObject({ n: 1, taken: 0 });
    expect(freeRuns(two.runs, [], 5).runs[4]).toBe(5);
  });
  it('of a grid whose levels are not whole multiples, no voxel is missed or taken twice', () => {
    const row = taken([['aaabbbccc']]);
    const r = fitRuns(row, [1, 1, 1], [1, 1, 0.7], [1, 1, 12])!;
    expect(painted(r.runs, [1, 1, 12])).toEqual(
      Array.from({ length: 12 }, (_, i) => [1, 1, 1, 2, 2, 2, 3, 3, 3][Math.floor((i + 0.5) * 0.7)] ?? 0),
    );
  });
});

describe('objects beside those that are there', () => {
  it('those that share a voxel are left out and counted; the rest are numbered on', () => {
    const { runs, n, taken: over } = freeRuns(taken(A).runs, [new Uint32Array([1, 0, 3, 1, 1])], 8);
    expect([n, over]).toEqual([2, 1]);
    expect(painted(runs, [2, 2, 4])).toEqual([8, 8, 0, 9, 8, 0, 0, 9, 8, 0, 0, 0, 0, 0, 0, 0]);
  });
  it('the room that they take is that of the chunks they touch, at the size they are stored', () => {
    const shape: Vec3 = [5, 200, 200];
    expect(storedRuns([new Uint32Array([0, 0, 127, 2, 1])], shape, [4, 128, 128]).bytes).toBe(4 * 4 * 128 * (128 + 72));
    expect(storedRuns([new Uint32Array([4, 0, 0, 1, 1]), new Uint32Array([4, 5, 5, 1, 1])], shape, [4, 128, 128]).bytes).toBe(
      4 * 128 * 128,
    );
  });
  it('a run over the side of a chunk is two runs in the file', () => {
    expect(storedRuns([new Uint32Array([0, 0, 120, 20, 1, 0, 1, 0, 5, 1])], [5, 200, 200]).runs).toBe(3);
    expect(storedRuns([new Uint32Array([0, 0, 0, 300, 1])], [5, 200, 300]).runs).toBe(3);
  });
  it('a box takes every chunk that it touches, once', () => {
    const room = new StoredChunks([40, 200, 200], [32, 128, 128], 3);
    room.box([30, 100, 0, 4, 40, 10]);
    room.box([0, 0, 0, 1, 1, 1]);
    room.box([0, 0, 0, 0, 0, 0]);
    expect(room.bytes).toBe(3 * (32 + 8) * (128 + 72) * 128);
  });
  it('what the page would not show again is refused, with the reason', () => {
    const shape: Vec3 = [5, 3000, 3000];
    const one = (y: number) => new Uint32Array([0, y, 0, 3, y + 1]);
    const groups = Array.from({ length: 51 }, (_, i) => one(i));
    expect(tooMuch(groups.slice(1), shape)).toBeNull();
    expect(tooMuch(groups, shape)).toMatch(/at most 50 groups/);
    // 400,000 runs that are 800,000 in the file, and then as many again
    const many = (z: number) =>
      Uint32Array.from({ length: 400_000 * RUN }, (_, i) => [z, Math.floor(i / RUN) % 3000, 120, 16, 1][i % RUN]!);
    expect(tooMuch([many(0)], shape)).toBeNull();
    expect(tooMuch([many(0), many(1)], shape)).toMatch(/with the nuclei in the list they are more than this page can show/);
    expect(tooMuch([Uint32Array.from([...many(0), ...many(1)])], shape)).toMatch(/^they are more than this page can show/);
    const bytes = storedRuns([one(1)], shape).bytes;
    expect(tooMuch([one(1)], shape, undefined, 1000, bytes + 1000)).toBeNull();
    expect(tooMuch([one(1)], shape, undefined, 1001, bytes + 1000)).toMatch(/with the other annotations they would take 1 MB/);
  });
});

describe('a group in the labels', () => {
  const group = (runs: Uint32Array, n: number): Edit => ({
    id: 1,
    task: 'cells',
    box: [0, 0, 0, 0, 0, 0],
    data: new Uint8Array(0),
    fill: null,
    cells: { id: 'cells-1', runs, n, first: 1, last: n, cls: 2 },
  });
  it('is drawn in its own set only, and is one undo step', () => {
    const { runs, n } = taken(A);
    const store = new TraceStore();
    store.add(group(runs, n));
    expect([...store.render('cells', 0, 4, 0, 2, 0, 1)]).toEqual([1, 1, 0, 2, 1, 0, 0, 2]);
    expect(renderBox(store.edits, 'regions', 0, 4, 0, 2, 0, 1).some(Boolean)).toBe(false);
    expect(taskBounds(store.edits, 'cells')).toBeNull();
    expect(changedVoxels(store.edits, group(runs, n))).toBe(0);
    store.undo();
    expect(store.edits).toHaveLength(0);
    store.redo();
    expect(store.edits[0]!.cells!.n).toBe(3);
  });
  it('has a name with its count, and the record of the model that found it', () => {
    expect(cellsName({ cls: 2, n: 1234 })).toBe('Nuclei: 1,234');
    expect(cellsName({ cls: 77, n: 1 })).toBe('Objects: 1');
    const run = { model: 'synth_det2d', weights_sha256: 'ab'.repeat(32), at: '2026-01-02T03:04:05.678Z', objects: 3 };
    expect(runProvenance({ run }, 'these objects')).toMatchObject({
      source: 'pseudo',
      tool: 'allineate.run',
      tool_version: 'synth_det2d@abababababab',
      params: { objects: 3 },
      notes: 'A model found these objects, and a person kept them.',
    });
    expect(runProvenance({ run })!.notes).toBe('A model found this shape, and a person kept it.');
  });
});
