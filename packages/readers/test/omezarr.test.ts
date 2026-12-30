// The metadata of OME-Zarrs (issue #242): what each version states about axes, sizes and places, and what is refused. The values, and that
// Neuroglancer puts them where this says, are tested in the browser (tests/browser/open_zarr_test.mjs).
import { describe, expect, it } from 'vitest';
import { contentChange, fileNgState, imageLevels, zarrLayerSource, type FileRef } from '@allineate/core';
import { archiveJson, flatPlaces, openOmeZarrs, readOmeZarr, type GetJson, type ScenePlace } from '../src/omezarr.js';
import { costOfView, viewCost } from '../src/view-cost.js';

const ID = (c: string) => `${c.repeat(8)}-0000-4000-8000-${c.repeat(12)}`;
const URL_ = (c: string) => `https://dandiarchive.s3.amazonaws.com/zarr/${ID(c)}/`;
type Json = Record<string, unknown>;
const space = (name: string, unit?: string) => ({ name, type: 'space', ...(unit ? { unit } : {}) });
const um = (...n: string[]) => n.map((x) => space(x, 'micrometer'));
const scale = (...s: number[]) => ({ type: 'scale', scale: s });
const move = (...t: number[]) => ({ type: 'translation', translation: t });
const arr3 = (shape: number[], o: Json = {}) => ({
  zarr_format: 3,
  node_type: 'array',
  shape,
  data_type: 'uint16',
  chunk_grid: { name: 'regular', configuration: { chunk_shape: shape.map((n) => Math.min(n, 64)) } },
  codecs: [{ name: 'bytes' }, { name: 'zstd' }],
  ...o,
});
const arr2 = (shape: number[], o: Json = {}) => ({
  zarr_format: 2,
  shape,
  chunks: shape,
  dtype: '<u2',
  compressor: { id: 'blosc' },
  filters: null,
  ...o,
});
const v3 = (ms: Json, arrays: Json[], version = '0.5', ome: Json = {}): Json => ({
  'zarr.json': { zarr_format: 3, node_type: 'group', attributes: { ome: { version, multiscales: [ms], ...ome } } },
  ...Object.fromEntries(arrays.map((a, i) => [`${i}/zarr.json`, a])),
});
const sets = (...t: unknown[][]) => t.map((coordinateTransformations, i) => ({ path: String(i), coordinateTransformations }));
/** answers for several stores, by the letter of their id */
const from =
  (stores: Record<string, Json>): GetJson =>
  async (url) => {
    for (const [c, s] of Object.entries(stores)) if (url.startsWith(URL_(c))) return s[url.slice(URL_(c).length)] ?? null;
    return null;
  };
const read = (s: Json) => readOmeZarr({ name: 'x.ome.zarr', url: URL_('a') }, from({ a: s }));
const file = (c: string, name = `${c}.ome.zarr`): FileRef => ({ name, size: 10, digest: `dandi-zarr:${c.repeat(32)}-1--10`, url: URL_(c) });

describe('volumes', () => {
  it('0.5: sizes in micrometers, levels whose factor is not whole, and the place of the first voxel', async () => {
    const r = await read(
      v3(
        {
          axes: um('z', 'y', 'x'),
          datasets: sets([scale(7.888, 7.888, 7.888), move(0, 0, 0)], [scale(15.776, 15.7737, 15.7737), move(3.944, 3.94287, 3.94287)]),
        },
        [arr3([7526, 6985, 6985]), arr3([3763, 3493, 3493])],
      ),
    );
    expect(r).toMatchObject({
      size: [7526, 6985, 6985],
      voxel: [7.888, 7.888, 7.888],
      dtype: 'uint16',
      notes: [],
      rgb: false,
      apart: false,
    });
    expect(r.part.levels[1]!.factor[0]).toBeCloseTo(2, 9);
    expect(r.part.levels[1]!.factor[2]).toBeCloseTo(1.999709, 5);
    // voxel 0 has its middle at 0 in the file: its corner is half a voxel before
    expect(r.part.shift).toEqual([0.5, 0.5, 0.5]);
    const half = await read(v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(2, 2, 2), move(1, 1, 5)]) }, [arr3([9, 9, 9])]));
    expect(half.part.shift).toEqual([0, 0, -2]);
  });
  it('0.6: a sequence into a named system, five axes, floats, millimeters', async () => {
    const step = (s: number, t: number) => [
      {
        type: 'sequence',
        input: { path: '0' },
        output: { name: 'physical' },
        transformations: [scale(1, 1, s, s, s), move(0, 0, t, t, t)],
      },
    ];
    const r = await read(
      v3(
        {
          coordinateSystems: [
            {
              name: 'physical',
              axes: [
                { name: 't', type: 'time', unit: 'second' },
                { name: 'c', type: 'channel' },
                ...['z', 'y', 'x'].map((n) => space(n, 'millimeter')),
              ],
            },
          ],
          datasets: sets(step(0.12, -94), step(0.24, -93.94)),
        },
        [arr3([1, 1, 40, 30, 20], { data_type: 'float32' }), arr3([1, 1, 20, 15, 10], { data_type: 'float32' })],
        '0.6',
      ),
    );
    expect(r).toMatchObject({ size: [40, 30, 20], voxel: [120, 120, 120], dtype: 'float32', notes: [], channels: [{ name: 'gray' }] });
    expect(r.part).toMatchObject({
      names: ['t', "c'", 'z', 'y', 'x'],
      axes: ['rest', 'rest', 'z', 'y', 'x'],
      shift: [0.5, 0.5, 0.5, 0.5, 0.5],
    });
  });
  it('0.6: an image turned in space is shown along its own rows, with the size of its own voxels', async () => {
    const affine = { type: 'affine', input: { path: '0' }, output: { name: 'p' }, affine: [[0, 0, 3, 1], [0, 2, 0, 1], [-1, 0, 0, 1]] }; // prettier-ignore
    const r = await read(
      v3({ coordinateSystems: [{ name: 'p', axes: um('z', 'y', 'x') }], datasets: sets([affine]) }, [arr3([5, 6, 7])], '0.6'),
    );
    expect(r.part.axes).toEqual(['x', 'y', 'z']);
    expect(r.voxel).toEqual([3, 2, 1]);
    expect(r.size).toEqual([7, 6, 5]);
    expect(r.notes.join()).toMatch(/turned in space/);
  });
  // an image with a system of its own, and a transform from there into another space
  const into = (name: string, affine: number[][] | null) => ({
    type: affine ? 'affine' : 'identity',
    ...(affine ? { affine } : {}),
    input: { name: 'physical' },
    output: { name },
  });
  const own = (s: number[]) => ({ ...scale(...s), input: { path: '0' }, output: { name: 'physical' } });
  it('0.6: pixels are measured in the own system of the image, not in the space it is put into', async () => {
    const cyx = [{ name: 'c', type: 'channel' }, ...um('y', 'x')];
    const slide = (name: string, affine: number[][] | null) =>
      v3(
        {
          coordinateSystems: ['physical', name].map((q) => ({ name: q, axes: cyx })),
          datasets: sets([own([1, 0.438748, 0.438748])], [own([1, 0.877496, 0.877496])]),
          coordinateTransformations: [into(name, affine)],
        },
        [arr3([3, 400, 600], { data_type: 'uint8' }), arr3([3, 200, 300], { data_type: 'uint8' })],
        '0.6',
      );
    const turn = (k: number) => [[1, 0, 0, 0], [0, 1 + k, -0.0017, 389.1], [0, 0.0015, 1 - k, 526.3]]; // prettier-ignore
    const r = await read(slide('dark 1', turn(0.001)));
    expect(r.voxel).toEqual([null, 0.438748, 0.438748]);
    expect(r.part).toMatchObject({ names: ["c'", 'y', 'x'], axes: ['c', 'y', 'x'], shift: [0.5, 0.5, 0.5] });
    expect(r.part.levels[1]!.factor).toEqual([1, 2, 2]);
    expect(r.notes.join()).toMatch(/lies in another space/);
    expect((await read(slide('dark 1', null))).notes.join()).not.toMatch(/space/);
    // a piece that lies turned by 90 degrees in the other image: still its own rows and columns
    const quarter = await read(slide('dark 1', [[1, 0, 0, 0], [0, 0.01, -1, 900], [0, 1, 0.01, 20]])); // prettier-ignore
    expect([quarter.part.axes, quarter.size, quarter.voxel[2]]).toEqual([['c', 'y', 'x'], [1, 400, 600], 0.438748]);
    const three = { a: slide('dark 1', turn(0.001)), b: slide('dark 2', turn(-0.002)), e: slide('dark 3', null) };
    const files = ['a', 'b', 'e'].map((c) => file(c));
    const all = await openOmeZarrs(files, from(three));
    expect(all.opened.info).toMatchObject({ shape: 'sections', size: [3, 400, 600], voxel: [null, 0.438748, 0.438748] });
    expect(all.opened.info.planes!.some((p) => p.pixel)).toBe(false);
  });
  it('0.6: an axis swap into another space keeps the view along its axes, and the sizes of the own voxels', async () => {
    const swap = [[0, -1, 0, 0], [0, 0, -1, 0], [1, 0, 0, 0]]; // prettier-ignore
    const swapped = (unit: string | undefined, affine = swap) =>
      v3(
        {
          coordinateSystems: [
            { name: 'physical', axes: ['z', 'y', 'x'].map((q) => space(q, unit)) },
            { name: 'scanner', axes: ['z', 'y', 'x'].map((q) => space(q, 'millimeter')) },
          ],
          datasets: sets([own([0.1, 0.2, 0.3])]),
          coordinateTransformations: [into('scanner', affine)],
        },
        [arr3([114, 80, 132])],
        '0.6',
      );
    const r = await read(swapped('millimeter'));
    expect([r.part.axes, r.voxel, r.size]).toEqual([
      ['x', 'z', 'y'],
      [200, 300, 100],
      [80, 132, 114],
    ]);
    expect(r.notes.join()).toMatch(/turned in space/);
    // no unit of its own: the space it is put into says it, with its scale
    const s = await read(swapped(undefined, swap.map((q) => q.map((x) => 2 * x)))); // prettier-ignore
    expect(s.voxel).toEqual([400, 600, 200]);
  });
  // a slide of 400 x 600 pixels, with a system of its own and an affine from there into another space
  const placed = (affine: number[][], unit?: string, shape = [400, 600]) =>
    v3(
      {
        coordinateSystems: [
          { name: 'physical', axes: ['y', 'x'].map((q) => space(q, unit)) },
          { name: 'other', axes: um('y', 'x') },
        ],
        datasets: sets([own([0.5, 0.5])]),
        coordinateTransformations: [into('other', affine)],
      },
      [arr3(shape, { data_type: 'uint8' })],
      '0.6',
    );
  it('0.6: a slide is shown as it is stored, also when its own system has no unit', async () => {
    const r = await read(placed([[0, -2, 90], [2, 0, 10]])); // prettier-ignore
    expect([r.part.axes, r.size, r.voxel]).toEqual([
      ['y', 'x'],
      [1, 400, 600],
      [null, 1, 1],
    ]);
    expect(r.notes.join()).toMatch(/lies in another space/);
  });
  it('0.6: two pixel sizes that differ by more than a little are both said', async () => {
    const at = async (k: number) => (await read(placed([[k, 0, 0], [0, 1, 0]], 'micrometer'))).notes.join(); // prettier-ignore
    expect(await at(1.2)).toMatch(/0\.5 µm wide by the image's own system, and 0\.6 µm in the other space/);
    expect(await at(1.04)).not.toMatch(/wide/);
  });
  it('0.6: a transform that lays pixels on top of each other is refused', async () => {
    const flat = { line: [[1, 1, 0], [1, 1, 0]], none: [[0, 0, 0], [0, 1, 0]], nearly: [[1, 2, 0], [2, 4.0000001, 0]] }; // prettier-ignore
    for (const m of Object.values(flat)) await expect(read(placed(m, 'micrometer'))).rejects.toThrow(/cannot be turned back/);
    expect((await read(placed([[1e-3, 0, 0], [0, 1e-3, 0]], 'micrometer'))).size).toEqual([1, 400, 600]); // prettier-ignore
  });
  it('the id stays when the description changes, and not when the pixels can be others (issue #320)', async () => {
    const plain = (shape = [400, 600]) =>
      v3({ axes: um('y', 'x'), datasets: sets([scale(0.5, 0.5)]) }, [arr3(shape, { data_type: 'uint8' })]);
    const of = async (s: Json, digest: string, c = 'a') => (await openOmeZarrs([{ ...file(c), digest }], from({ [c]: s }))).opened.info;
    const was = await of(plain(), 'dandi-zarr:1');
    const now = await of(placed([[1, 0.01, 5], [-0.01, 1, 9]], 'micrometer'), 'dandi-zarr:2'); // prettier-ignore
    expect([was.format, now.format]).toEqual(['OME-Zarr 0.5 (Zarr v3)', 'OME-Zarr 0.6 (Zarr v3)']);
    expect(now.id).toBe(was.id);
    expect([was.content, now.content].every((x) => /^[0-9a-f]{6}$/.test(x!))).toBe(true);
    expect(now.content).not.toBe(was.content);
    // the archive states no checksum yet: the same image, and nothing to compare
    const early = await of(plain(), 'dandi-zarr-id:a');
    expect([early.id, early.content]).toEqual([was.id, '......']);
    const states = [was.content, now.content, early.content, undefined];
    expect(states.map((c) => contentChange(was.content, c))).toEqual(['same', 'changed', 'unknown', 'unknown']);
    // a slide without a checksum does not hide that another one changed
    expect(contentChange(`${was.content}......`, `${now.content}aaaaaa`)).toBe('changed');
    expect(contentChange(`${was.content}......`, `${was.content}......`)).toBe('unknown');
    expect(contentChange(undefined, undefined)).toBe('same');
    // the earlier form, 16 digits in all, says nothing about single files
    expect(contentChange('0123456789abcdef', 'aaaaaabbbbbb')).toBe('unknown');
    expect([was.former!.length, early.former![1]]).toEqual([2, was.former![1]]);
    expect(was.former).not.toContain(was.id);
    expect((await of(plain([400, 601]), 'dandi-zarr:1')).id).not.toBe(was.id);
    expect((await of(plain(), 'dandi-zarr:1', 'b')).id).not.toBe(was.id);
  });
  it('0.4 in Zarr v2, x first, another scale for all levels', async () => {
    const r = await read({
      '.zattrs': {
        multiscales: [
          {
            version: '0.4',
            axes: um('x', 'y', 'z'),
            datasets: sets([scale(1, 1, 2)], [scale(2, 2, 4)]),
            coordinateTransformations: [scale(3, 3, 3)],
          },
        ],
      },
      '0/.zarray': arr2([30, 20, 10]),
      '1/.zarray': arr2([15, 10, 5]),
    });
    expect(r).toMatchObject({ format: 'OME-Zarr 0.4 (Zarr v2)', size: [10, 20, 30], voxel: [6, 3, 3] });
    expect(r.part.axes).toEqual(['x', 'y', 'z']);
  });
});

describe('what cannot be opened says why', () => {
  const ok = (a: Json = {}, ms: Json = {}, version = '0.5') =>
    v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(1, 1, 1)]), ...ms }, [arr3([4, 5, 6], a)], version);
  it.each([
    ['nothing there', {}, /no Zarr metadata/],
    ['values of 64 bits', ok({ data_type: 'float64' }), /stored as float64/],
    ['a codec', ok({ codecs: [{ name: 'bytes' }, { name: 'zfpy' }] }), /compressed with "zfpy"/],
    [
      'a codec in a shard',
      ok({ codecs: [{ name: 'sharding_indexed', configuration: { chunk_shape: [4, 5, 6], codecs: [{ name: 'lz77' }] } }] }),
      /"lz77"/,
    ],
    ['a version', ok({}, {}, '0.9'), /OME-Zarr 0\.9/],
    ['a unit', ok({}, { axes: [space('z', 'cubit'), ...um('y', 'x')] }), /"cubit"/],
    ['a scale of 0', ok({}, { datasets: sets([scale(1, 0, 1)]) }), /above 0/],
    ['no axes', ok({}, { axes: undefined }), /does not name its axes/],
    ['a path outside', ok({}, { datasets: [{ path: '../../x', coordinateTransformations: [scale(1, 1, 1)] }] }), /path of a level/],
    ['a size', ok({ shape: [4, 5, 1e12] }), /too large/],
    ['a size that is no number', ok({ shape: [4, 5, '6'] }), /no size/],
    [
      'the wrong order',
      v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(2, 2, 2)], [scale(1, 1, 1)]) }, [arr3([4, 4, 4]), arr3([8, 8, 8])]),
      /not the finest/,
    ],
    ['a plate', { 'zarr.json': { attributes: { ome: { version: '0.5', plate: {} } } } }, /plate of wells/],
  ])('%s', async (_, store, why) => {
    await expect(read(store as Json)).rejects.toThrow(why);
    await expect(read(store as Json)).rejects.toThrow(/^x\.ome\.zarr: /);
  });
  it('only the archive is read', async () => {
    await expect(readOmeZarr({ name: 'x', url: 'https://example.org/x.zarr/' }, async () => ({}))).rejects.toThrow(/DANDI archive/);
    const asked: string[] = [];
    const get = archiveJson(async (u) => (asked.push(String(u)), new Response('{"a":1}')), []);
    await expect(get('https://example.org/zarr.json')).rejects.toThrow(/DANDI archive/);
    await expect(get(`${URL_('a')}../../x/zarr.json`)).rejects.toThrow(/DANDI archive/);
    expect(await get(`${URL_('a')}0/zarr.json`)).toEqual({ a: 1 });
    expect(asked).toEqual([`${URL_('a')}0/zarr.json`]);
    expect(await archiveJson(async () => new Response('', { status: 404 }), [])(`${URL_('a')}zarr.json`)).toBeNull();
    await expect(archiveJson(async () => new Response('', { status: 503 }), [])(`${URL_('a')}zarr.json`)).rejects.toThrow(
      /did not answer \(HTTP 503\)/,
    );
    await expect(archiveJson(async () => new Response('{', { status: 200 }), [])(`${URL_('a')}zarr.json`)).rejects.toThrow(/damaged/);
  });
});

describe('slides', () => {
  const C = { name: 'c', type: 'channel' };
  const slide = (h: number, w: number, px: number, chunk = 3, o: Json = {}) =>
    v3({ axes: [C, ...um('y', 'x')], datasets: sets([scale(1, px, px)]) }, [
      arr3([3, h, w], {
        data_type: 'uint8',
        chunk_grid: { name: 'regular', configuration: { chunk_shape: [chunk, 64, 64] } },
        codecs: [{ name: 'jpegxl' }],
        ...o,
      }),
    ]);
  it('one: a plane in color, one voxel thick', async () => {
    const { opened } = await openOmeZarrs([file('a')], from({ a: slide(480, 640, 0.5) }));
    expect(opened.info).toMatchObject({ shape: 'plane', rgb: true, size: [1, 480, 640], voxel: [null, 0.5, 0.5] });
    const s = zarrLayerSource(opened.info) as { transform: Record<string, unknown> };
    expect(s.transform.sourceRank).toBe(3);
    expect(Object.keys(s.transform.outputDimensions as object)).toEqual(['c^', 'y', 'x', 'z']);
    expect(s.transform.outputDimensions).toMatchObject({ x: [0.5e-6, 'm'], z: [1, ''] });
  });
  it('several: a plane each, with their own sizes when they differ', async () => {
    const get = from({ a: slide(480, 640, 0.5), b: slide(240, 320, 1) });
    const { opened, levels } = await openOmeZarrs([file('a'), file('b')], get);
    expect(opened.info).toMatchObject({
      shape: 'sections',
      size: [2, 480, 640],
      voxel: [null, null, null],
      planes: [
        { pixel: 0.5, size: [480, 640] },
        { pixel: 1, size: [240, 320] },
      ],
    });
    expect(levels[0]!.factor).toEqual([1, 1, 1]);
    const s = zarrLayerSource(opened.info) as unknown as { transform: { matrix: number[][] } }[];
    expect(s.map((q) => q.transform.matrix[3]![4])).toEqual([0, 1]);
    // the same files in another order are another image; the same again is the same
    const again = async (f: FileRef[]) => (await openOmeZarrs(f, get)).opened.info.id;
    expect(await again([file('a'), file('b')])).toBe(opened.info.id);
    expect(await again([file('b'), file('a')])).not.toBe(opened.info.id);
    expect(opened.info.id).toMatch(/^f[0-9a-f]{64}$/);
  });
  it('channels apart: a layer each, at its channel', async () => {
    const { opened } = await openOmeZarrs([file('a')], from({ a: slide(480, 640, 0.5, 1) }));
    expect(opened.info).toMatchObject({ rgb: true, apart: true });
    const st = fileNgState(opened.info, '', { width: 900, height: 700 });
    expect(st.layers.map((l) => (l as { localPosition?: number[] }).localPosition)).toEqual([[0.5], [1.5], [2.5]]);
    expect(st.layers.map((l) => (l.shaderControls as { color: string }).color)).toEqual(['#ff0000', '#00ff00', '#0000ff']);
  });
  // two images with a system of their own of one name, and a further one
  const other = (name: string, affine: number[][] | null, shape: number[], axes: string[], px = 1) =>
    v3(
      {
        coordinateSystems: ['physical', name].map((q) => ({ name: q, axes: um(...axes) })),
        datasets: sets([{ ...scale(...shape.map(() => px)), input: { path: '0' }, output: { name: 'physical' } }]),
        coordinateTransformations: [
          { type: affine ? 'affine' : 'identity', ...(affine ? { affine } : {}), input: { name: 'physical' }, output: { name } },
        ],
      },
      [arr3(shape, { data_type: 'uint8' })],
      '0.6',
    );
  it('two slides that name one space lie on each other, with their turn', async () => {
    const get = from({
      a: other('dark 1', [[0, -1, 300], [1, 0, 0]], [400, 300], ['y', 'x'], 0.5), // prettier-ignore
      b: other('dark 1', null, [600, 400], ['y', 'x'], 0.5),
    });
    const { opened } = await openOmeZarrs([file('a'), file('b')], get);
    const v = opened.info;
    expect(v).toMatchObject({ name: 'b.ome.zarr', shape: 'plane', size: [1, 600, 400], files: [{ name: 'b.ome.zarr' }] });
    expect(v.beside).toMatchObject([{ name: 'a.ome.zarr', how: 'space', space: 'dark 1', size: [1, 400, 300] }]);
    // y = 300 um - x, half a voxel aside: the file counts from the middle of its first voxel
    expect(v.beside![0]!.matrix.map((r) => r.map((n) => +n.toFixed(6) || 0))).toEqual([[1, 0, 0, 0], [0, 0, -1, 601], [0, 1, 0, 0]]); // prettier-ignore
    expect(v.notes).toHaveLength(1);
    expect(v.notes[0]).toMatch(/placed by the space "dark 1"/);
    // labels belong to the first image: it has the id that it has alone. A link says which one is the first
    expect(v.id).toBe((await openOmeZarrs([file('b')], get)).opened.info.id);
    const again = (await openOmeZarrs([file('a'), file('b')], get, undefined, 'together')).opened.info;
    expect([again.name, again.beside![0]!.name]).toEqual(['a.ome.zarr', 'b.ome.zarr']);
    const st = fileNgState(v, '', { width: 900, height: 700 });
    expect(st.layers.map((l) => [l.name, (l as { opacity?: number }).opacity])).toEqual([['image', 1], ['image 2', 0.5]]); // prettier-ignore
  });
  it('two slides that name one space are a stack where they are to stand side by side', async () => {
    const get = from({
      a: other('dark 1', null, [400, 300], ['y', 'x'], 0.5),
      b: other('dark 1', null, [600, 400], ['y', 'x'], 0.5),
    });
    const { opened } = await openOmeZarrs([file('a'), file('b')], get, undefined, 'apart');
    expect(opened.info).toMatchObject({ shape: 'sections', size: [2, 600, 400], options: { apart: true } });
    expect(opened.info.beside).toBeUndefined();
    // middle on middle they would be 50 and 25 um off: their corners are one place
    const al = opened.info.planes!.map((p) => p.align);
    expect(al).toEqual([
      { set: 1, m: [1, 0, 0, 1], x: 0, y: 0, how: 'file' },
      { set: 1, m: [1, 0, 0, 1], x: 25, y: 50, how: 'file' },
    ]);
  });
  it('a flat place in the files is kept whole side by side: turn, stretch, and another pixel size', () => {
    const q = (matrix: number[][], size: [number, number, number], um: number) => ({
      size,
      voxel: [null, um, um] as [null, number, number],
      flat: true,
      places: [{ space: 's', matrix }],
    });
    const one = q([[1, 0, 0, 0], [0, 2, 0, 0], [0, 0, 2, 0]], [1, 300, 400], 2); // prettier-ignore
    const two = q([[1, 0, 0, 0], [0, 1.1, 0.2, 7], [0, -0.1, 0.95, -9]], [1, 500, 600], 1); // prettier-ignore
    const [a, b] = flatPlaces([one, two])!;
    expect(a).toEqual({ set: 1, m: [1, 0, 0, 1], x: 0, y: 0, how: 'file' });
    b!.m.forEach((v, i) => expect(v).toBeCloseTo([0.95, 0.2, -0.1, 1.1][i]!, 12));
    // its middle (300, 250) goes to 251 and 342 um in the space; that of the first one is at 400 and 300
    expect([b!.x, b!.y].map((v) => +v.toFixed(9))).toEqual([-149, 42]);
    // tilted, without a pixel size, or alone in its space: no place
    const tilted = q([[1, 0, 0.1, 0], [0, 1, 0, 0], [0, 0, 1, 0]], [1, 500, 600], 1); // prettier-ignore
    expect(flatPlaces([one, tilted])).toBeNull();
    expect(flatPlaces([one, { ...two, voxel: [null, null, null] }])).toBeNull();
    expect(flatPlaces([one, { ...two, places: [] }])).toBeNull();
    expect(flatPlaces([{ ...two, places: [] }, one, two])!.map((x) => x?.how)).toEqual([undefined, 'file', 'file']);
  });
  it('the name of its own system is not a space that images share', async () => {
    const get = from({ a: other('dark 1', null, [40, 40], ['y', 'x']), b: other('dark 2', null, [40, 40], ['y', 'x']) });
    expect((await openOmeZarrs([file('a'), file('b')], get)).opened.info).toMatchObject({ shape: 'sections', size: [2, 40, 40] });
    // two of three that belong together: a stack, and the page says so
    const to = (name: string) => other(name, null, [40, 40], ['y', 'x']);
    const three = from({ a: to('dark 1'), b: to('dark 1'), e: to('dark 2') });
    const stack = (await openOmeZarrs([file('a'), file('b'), file('e')], three)).opened.info;
    expect([stack.size[0], stack.notes.at(-1)]).toEqual([3, expect.stringMatching(/^2 of these images name the space "dark 1"/)]);
    // but it is when another file says how it gets there
    const system = { name: 'physical 2', axes: um('y', 'x') };
    const itself = v3(
      { coordinateSystems: [system], datasets: sets([{ ...scale(2, 2), output: { name: 'physical 2' } }]) },
      [arr3([90, 90], { data_type: 'uint8' })],
      '0.6',
    );
    const into = from({ a: other('physical 2', null, [40, 40], ['y', 'x']), b: itself });
    expect((await openOmeZarrs([file('a'), file('b')], into)).opened.info.beside).toMatchObject([{ how: 'space', space: 'physical 2' }]);
  });
  it('a further file does not make the own systems of two others one space', async () => {
    const axes = ['z', 'y', 'x'];
    const alone = (n: number, o: Json = {}) =>
      v3(
        {
          coordinateSystems: [{ name: 'physical', axes: um(...axes) }],
          datasets: sets([{ ...scale(1, 1, 1), input: { path: '0' }, output: { name: 'physical' } }]),
          ...o,
        },
        [arr3([n, n, n])],
        '0.6',
      );
    // c is measured in a system of its own, and says how it gets to "physical": to which one, nobody knows
    const c = v3(
      {
        coordinateSystems: ['stage', 'physical'].map((name) => ({ name, axes: um(...axes) })),
        datasets: sets([{ ...scale(1, 1, 1), input: { path: '0' }, output: { name: 'stage' } }]),
        coordinateTransformations: [
          { type: 'translation', translation: [1, 2, 3], input: { name: 'stage' }, output: { name: 'physical' } },
        ],
      },
      [arr3([20, 20, 20])],
      '0.6',
    );
    const how = async (...l: string[]) =>
      (
        await openOmeZarrs(
          l.map((q) => file(q)),
          from({ a: alone(40), b: alone(30), c }),
        )
      ).opened.info.beside!.map((q) => q.how);
    expect(await how('a', 'b')).toEqual(['center']);
    expect(await how('a', 'b', 'c')).toEqual(['center', 'center']);
    expect(await how('a', 'c')).toEqual(['space']);
  });
  it('names of spaces that differ only after 80 letters are two spaces', async () => {
    const long = 's'.repeat(90);
    const open = async (...l: string[]) =>
      (
        await openOmeZarrs(
          [file('a'), file('b')],
          from({ a: other(l[0]!, null, [40, 40], ['y', 'x']), b: other(l[1]!, null, [40, 40], ['y', 'x']) }),
        )
      ).opened.info;
    expect((await open(`${long}1`, `${long}2`)).shape).toBe('sections');
    const same = await open(`${long}1`, `${long}1`);
    expect(same.beside).toMatchObject([{ how: 'space', space: `${long}1` }]);
    expect(same.notes[0]).toMatch(/placed by the space "s{79}\u2026"/);
  });
  it('the memory of all images together is counted, and asked about', async () => {
    // stored in one part of 2 GB
    const big = v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(1, 1, 1)]) }, [
      arr3([5, 10000, 10000], { data_type: 'float32', chunk_grid: { name: 'regular', configuration: { chunk_shape: [5, 10000, 10000] } } }),
    ]);
    const get = from({ a: big, b: big });
    expect((await openOmeZarrs([file('a')], get)).cost()).toBe('');
    const two = await openOmeZarrs([file('a'), file('b')], get);
    expect(two.cost()).toBe('One view of these 2 images together can need 4 GB of memory. They open slowly.');
  });
  it('volumes and slides without a common space are open together, not aligned', async () => {
    const block = v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(1, 1, 1)]) }, [arr3([40, 50, 60])]);
    const v = (await openOmeZarrs([file('a'), file('b')], from({ a: slide(4, 5, 1), b: block }))).opened.info;
    expect(v).toMatchObject({ name: 'b.ome.zarr', shape: 'volume', beside: [{ name: 'a.ome.zarr', how: 'center' }] });
    expect(v.notes[0]).toMatch(/name no common space\. One image is not aligned/);
    // slides that cannot be one stack
    const two = from({ a: slide(4, 5, 1), b: slide(4, 5, 1, 3, { data_type: 'uint16' }) });
    expect((await openOmeZarrs([file('a'), file('b')], two)).opened.info.beside).toHaveLength(1);
    const many = Array.from({ length: 25 }, () => file('b'));
    await expect(openOmeZarrs(many, from({ b: block }))).rejects.toThrow(/25 images are too many to open together/);
  });
  it('levels of one image are those of its file', async () => {
    const { opened } = await openOmeZarrs([file('a')], from({ a: slide(480, 640, 0.5) }));
    expect(imageLevels(opened.info)).toEqual([{ shape: [1, 480, 640], factor: [1, 1, 1], sp: [1, 0.5, 0.5] }]);
  });
});

describe('the value that stands for no data', () => {
  const vol = (attributes: Json | undefined, o: Json = {}) =>
    v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(1, 1, 1)]) }, [arr3([9, 9, 9], { ...(attributes ? { attributes } : {}), ...o })]);
  it('0 is clear in an image over another one when its array says so with _FillValue, and only then', async () => {
    for (const [attributes, clear] of [
      [{ _FillValue: 0 }, true],
      [{ _FillValue: 255 }, false],
      [undefined, false],
    ] as const) {
      const { opened } = await openOmeZarrs([file('a'), file('b')], from({ a: vol(undefined), b: vol(attributes) }));
      const [, over] = fileNgState(opened.info, '', { width: 900, height: 700 }).layers;
      expect(/emitTransparent/.test(over!.shader)).toBe(clear);
    }
  });
});

describe('color', () => {
  const C = { name: 'c', type: 'channel' };
  const RGB = ['FF0000', '00FF00', '0000FF'].map((color) => ({ color, label: color }));
  const three = (dtype: string, channels: number, omero: Json) =>
    v3({ axes: [C, ...um('y', 'x')], datasets: sets([scale(1, 1, 1)]) }, [
      arr3([3, 64, 64], { data_type: dtype, chunk_grid: { name: 'regular', configuration: { chunk_shape: [channels, 64, 64] } } }),
    ], '0.5', omero); // prettier-ignore
  it.each([1, 3])(
    'only 8 bit is a photo: 16-bit stains in red, green and blue keep their brightness (%i channels in a part)',
    async (n) => {
      expect(await read(three('uint8', n, { omero: { channels: RGB } }))).toMatchObject({ rgb: true });
      const { opened } = await openOmeZarrs([file('a')], from({ a: three('uint16', n, { omero: { channels: RGB } }) }));
      expect(opened.info).toMatchObject({ rgb: false, channels: [{ color: '#ff0000' }, { color: '#00ff00' }, { color: '#0000ff' }] });
      const st = fileNgState(opened.info, '', { width: 900, height: 700 });
      // a control for the brightness of each channel, and no fixed range that would show it black
      expect(st.layers.every((l) => /invlerp/.test(l.shader))).toBe(true);
      expect(JSON.stringify(st.layers.map((l) => l.shaderControls))).not.toMatch(/65535|255/);
    },
  );
});

describe('what a view costs', () => {
  const plane = (n: number, chunk: number, levels = 1): Json =>
    v3(
      {
        axes: um('y', 'x'),
        datasets: sets(...Array.from({ length: levels }, (_, l) => [scale(2 ** l, 2 ** l), move((2 ** l - 1) / 2, (2 ** l - 1) / 2)])),
      },
      Array.from({ length: levels }, (_, l) =>
        arr3([Math.ceil(n / 2 ** l), Math.ceil(n / 2 ** l)], {
          data_type: 'uint8',
          chunk_grid: { name: 'regular', configuration: { chunk_shape: [chunk, chunk] } },
        }),
      ),
    );
  it('an ordinary pyramid costs nothing worth a word', async () => {
    const r = await read(plane(30000, 512, 7));
    expect(r.cost.parts).toBeLessThan(30);
    expect(costOfView(r.cost)).toBe('');
  });
  it('small parts, or no small version: the person is asked', async () => {
    const r = await read(plane(14000, 256));
    expect(r.cost.parts).toBe(55 * 55);
    expect(costOfView(r.cost)).toMatch(/can need 3,025 requests/);
    expect((await openOmeZarrs([file('a')], from({ a: plane(14000, 256) }))).cost()).toMatch(/3,025/);
    expect(costOfView({ parts: 10, bytes: 3.4e9 })).toMatch(/3\.4 GB of memory/);
  });
  it('what no page can load is refused', async () => {
    await expect(read(plane(30000, 64))).rejects.toThrow(/219,961 requests/);
    await expect(read(plane(9_999_999, 512))).rejects.toThrow(/too much for this page/);
    await expect(read(plane(3000, 1, 3))).rejects.toThrow(/4,725,000 requests/); // 2400 x 1500 parts, a quarter of it, and a sixteenth
    await expect(read(plane(90000, 90000))).rejects.toThrow(/8\.1 GB of memory/);
  });
  /** two levels of a plane, `step` apart */
  const gap = (n: number, step: number): Json =>
    v3({ axes: um('y', 'x'), datasets: sets([scale(1, 1)], [scale(step, step), move((step - 1) / 2, (step - 1) / 2)]) }, [
      arr3([n, n], { data_type: 'uint8' }),
      arr3([Math.ceil(n / step), Math.ceil(n / step)], { data_type: 'uint8' }),
    ]);
  it('a large step between two levels keeps the fine one in use far too long', async () => {
    // the coarse one adds four parts and one
    await expect(read(gap(9_000_000, 100_000))).rejects.toThrow(/19,775,390,629 requests/);
    // the fine level is asked for until a pixel of the screen is about as large as 500 of its own
    await expect(read(gap(100_000, 1000))).rejects.toThrow(/2,442,973 requests/);
    expect((await read(gap(4000, 10))).cost.parts).toBe(63 * 63 + 7 * 7);
    // seen whole, the coarser one alone needs 32 x 32: a little nearer the two need more
    expect((await read(gap(4000, 2))).cost.parts).toBe(38 * 24 + 19 * 12);
  });
  it('voxels that are far thicker than wide keep the fine level in use too, when the levels are coarser on z as well', () => {
    const L = (z: number) => [
      { shape: [100, 20000, 20000], chunk: [64, 64, 64], pixel: [50, 1, 1] },
      { shape: [z === 1 ? 100 : 50, 10000, 10000], chunk: [64, 64, 64], pixel: [50 * z, 2, 2] },
      { shape: [z === 1 ? 100 : 25, 500, 500], chunk: [64, 64, 64], pixel: [50 * z * z, 40, 40] },
    ];
    const cost = (z: number) => viewCost(L(z), ['z', 'y', 'x'], 1, 'uint8').parts;
    expect(cost(2)).toBe(313 * 313 + 157 * 157 + 8 * 8);
    expect(cost(1)).toBe(157 * 157 + 8 * 8); // here only the step from 2 to 40 counts
  });
  it('a slide whose thickness grows from level to level is asked about in a volume, not alone or on another slide', async () => {
    const step = (l: number) => [scale(4 * 2 ** l, 2 ** l, 2 ** l), move(2 * (2 ** l - 1), (2 ** l - 1) / 2, (2 ** l - 1) / 2)];
    const levels = [0, 1, 2, 3, 4, 5, 6];
    const slide = v3(
      { axes: um('z', 'y', 'x'), datasets: sets(...levels.map(step)) },
      levels.map((l) => arr3([1, 16000 / 2 ** l, 16000 / 2 ** l], { data_type: 'uint8' })),
    );
    const block = v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(20, 20, 20)]) }, [arr3([50, 800, 800])]);
    const get = from({ a: slide, b: slide, c: block });
    const scene = new Map(['a', 'b', 'c'].map((c) => [ID(c), { matrix: null }]));
    const cost = async (...l: string[]) =>
      (await openOmeZarrs(l.map((c) => file(c)), get, undefined, l.length > 1 ? { scene, first: 0 } : undefined)).cost(); // prettier-ignore
    expect(await cost('a')).toBe('');
    expect(await cost('a', 'b')).toBe('');
    expect(await cost('c', 'a')).toMatch(/^One view of these 2 images together can need 1\d,\d{3} requests/);
  });
  it('planes in parts of their own: a word about the views across them', async () => {
    const s = v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(1, 1, 1)]) }, [
      arr3([3000, 2000, 2000], { chunk_grid: { name: 'regular', configuration: { chunk_shape: [1, 512, 512] } } }),
    ]);
    const r = await read(s);
    expect(costOfView(r.cost)).toBe('');
    expect(r.notes.join()).toMatch(/xz and yz, and "all", open slowly: .* 12,000 requests/);
  });
  it('channels apart count each', () => {
    const L = [{ shape: [4, 100, 100], chunk: [1, 50, 50], pixel: [1, 1, 1] }];
    expect(viewCost(L, ['c', 'y', 'x'], 4, 'uint16')).toEqual({ parts: 16, bytes: 80000 });
    expect(viewCost([{ shape: [4, 100, 100], chunk: [4, 50, 50], pixel: [1, 1, 1] }], ['c', 'y', 'x'], 4, 'uint16').parts).toBe(4);
  });
});

describe('more of what a file can say', () => {
  const two = (t: number, o: Json = {}) =>
    v3({ ...o, axes: um('y', 'x'), datasets: sets([scale(1, 1)], [scale(4, 4), move(t, t)]) }, [arr3([64, 64]), arr3([16, 16])]);
  it('a shard can be as large as its level or larger: a view costs the parts in it', async () => {
    const at = (shard: number[]) =>
      arr3([3, 30208, 40192], {
        data_type: 'uint8',
        chunk_grid: { name: 'regular', configuration: { chunk_shape: shard } },
        codecs: [
          {
            name: 'sharding_indexed',
            configuration: { chunk_shape: [3, 256, 256], codecs: [{ name: 'jpegxl' }], index_location: 'start' },
          },
        ],
      });
    const of = (shard: number[]) =>
      read(v3({ axes: [{ name: 'c', type: 'channel' }, ...um('y', 'x')], datasets: sets([scale(1, 0.5, 0.5)]) }, [at(shard)]));
    const [whole, small] = await Promise.all([of([3, 30208, 40192]), of([3, 8192, 8192])]);
    expect(whole).toEqual(small);
    expect(await of([3, 65536, 65536])).toEqual(small);
  });
  it('coarser levels without their offset, and in a wrong place', async () => {
    expect((await read(two(1.5))).notes).toEqual([]);
    expect((await read(two(0))).notes.join()).toMatch(/half a pixel beside/);
    expect((await read(two(9))).notes.join()).toMatch(/beside the finest one: check/);
    // levels that keep the center of the first pixel, as the file states
    for (const type of ['wavelet low-pass', 'nearest']) {
      expect((await read(two(0, { type }))).notes).toEqual([]);
      expect((await read(two(1.5, { type }))).notes.join()).toMatch(/half a pixel beside/);
    }
    expect((await read(two(0, { type: 'mean' }))).notes.join()).toMatch(/half a pixel beside/);
  });
  it('the slides of 001762: wavelet levels from the same first pixel, as measured in their pixels (#269)', async () => {
    // a wavelet low-pass keeps pixels 0, 2, 4, ...: the center of pixel n of level L is the center of pixel 2^L n of level 0
    const px = 0.438748;
    const step = (l: number) => ({ ...scale(1, px * 2 ** l, px * 2 ** l), input: { path: String(l) }, output: { name: 'physical' } });
    const slide = (type: string) =>
      read(
        v3(
          {
            coordinateSystems: [{ name: 'physical', axes: [{ name: 'c', type: 'channel' }, ...um('y', 'x')] }],
            datasets: sets([step(0)], [step(1)], [step(2)], [step(3)]),
            type,
          },
          [
            [22583, 26791],
            [11292, 13396],
            [5646, 6698],
            [2823, 3349],
          ].map(([h, w]) => arr3([3, h!, w!], { data_type: 'uint8' })),
          '0.6',
        ),
      );
    expect((await slide('wavelet low-pass')).notes).toEqual([]);
    expect((await slide('')).notes.join()).toMatch(/half a pixel beside/);
  });
  it('at most 16 levels', async () => {
    const n = 17;
    const s = v3(
      { axes: um('y', 'x'), datasets: sets(...Array.from({ length: n }, () => [scale(1, 1)])) },
      Array.from({ length: n }, () => arr3([4, 4])),
    );
    await expect(read(s)).rejects.toThrow(/17 levels/);
  });
  it('metadata that are too long are not read to the end', async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({ pull: (c) => void (sent++, c.enqueue(new Uint8Array(1e6).fill(32))) });
    await expect(archiveJson(async () => new Response(body), [])(`${URL_('a')}zarr.json`)).rejects.toThrow(/too large/);
    expect(sent).toBeLessThan(12);
  });
  it('slides with a z axis of their own stand at their plane, each dimension under its own name', async () => {
    const s = v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(5, 1, 1)]) }, [arr3([1, 8, 8])]);
    const { opened } = await openOmeZarrs([file('a'), file('b')], from({ a: s, b: s }));
    const q = zarrLayerSource(opened.info) as unknown as { transform: { matrix: number[][]; inputDimensions: object } }[];
    expect(q.map((p) => p.transform.matrix[0]![3])).toEqual([0.5, 1.5]);
    expect(Object.keys(q[0]!.transform.inputDimensions)).toEqual(['z', 'y', 'x']);
  });
});

// Where the viewer puts these files in a scene was measured with an untouched Neuroglancer: the numbers here follow the same rules
describe('a file of 0.6 in a scene', () => {
  const sys = (name: string, unit?: string) => ({ name, axes: ['z', 'y', 'x'].map((a) => space(a, unit)) });
  const way = (input: string, output: string, affine: number[][]) => ({
    type: 'affine',
    input: { name: input },
    output: { name: output },
    affine,
  });
  /** voxels of 6 x 5 x 4 um, the first one with its middle at 13, 17, 19 in the file's own space */
  const six = (systems: Json[], ways: Json[] = []) =>
    v3(
      {
        coordinateSystems: systems,
        datasets: sets([
          { type: 'sequence', transformations: [scale(6, 5, 4), move(13, 17, 19)], input: { path: '0' }, output: { name: 'physical' } },
        ]),
        ...(ways.length ? { coordinateTransformations: ways } : {}),
      },
      [arr3([40, 40, 40])],
      '0.6',
    );
  const physical = sys('physical', 'micrometer');
  const [a, b] = [sys('a', 'micrometer'), sys('b', 'micrometer')];
  // turned about x, `k` times as large, and moved
  const turn = (k: number, z: number, y: number, x: number) => [[0.8 * k, 0.6 * k, 0, z], [-0.6 * k, 0.8 * k, 0, y], [0, 0, k, x]]; // prettier-ignore
  /** opens it on an image of voxels of 1 um: the place of the middle of the voxel 10, 20, 30 there in um, and the spaces to choose from */
  const lies = async (store: Json, place: ScenePlace = { matrix: null }) => {
    const base = v3({ axes: um('z', 'y', 'x'), datasets: sets([scale(1, 1, 1)]) }, [arr3([900, 900, 900])]);
    const scene = new Map<string, ScenePlace>([[ID('a'), { matrix: null }], [ID('b'), place]]); // prettier-ignore
    const { opened, spaces } = await openOmeZarrs([file('a'), file('b')], from({ a: base, b: store }), undefined, { scene, first: 0 });
    const at = opened.info.beside![0]!.matrix.map((r) => r[0]! * 10.5 + r[1]! * 20.5 + r[2]! * 30.5 + r[3]! - 0.5);
    return { at: at.map((v) => +v.toFixed(6)), spaces: [...spaces!] };
  };
  // the middle of that voxel in the file's own space
  const [z, y, x] = [73, 117, 139];
  const through = ([p, q, r]: number[][]) => [p, q, r].map((m) => +(m![0]! * z + m![1]! * y + m![2]! * x + m![3]!).toFixed(6));

  it('lies in the further space that it names, also when that has another size, or its own space has no unit', async () => {
    const turned = turn(1, 150, 300, 250);
    expect(through(turned)).toEqual([278.6, 349.8, 389]);
    expect((await lies(six([physical, a], [way('physical', 'a', turned)]))).at).toEqual([278.6, 349.8, 389]);
    const large = turn(1.3, 120, 300, 250);
    expect((await lies(six([physical, a], [way('physical', 'a', large)]))).at).toEqual(through(large));
    expect((await lies(six([sys('physical'), a], [way('physical', 'a', large)]))).at).toEqual(through(large));
  });
  it('lies in its own space when it names no other one, or only says how another one gets there', async () => {
    expect(await lies(six([physical]))).toEqual({ at: [z, y, x], spaces: [] });
    expect((await lies(six([physical, a], [way('a', 'physical', turn(1, 1, 2, 3))]))).at).toEqual([z, y, x]);
  });
  it('goes one step, not along a chain', async () => {
    const chain = await lies(six([physical, a, b], [way('a', 'b', turn(1, 9, 9, 9)), way('physical', 'a', turn(1, 150, 300, 250))]));
    expect(chain).toEqual({ at: [278.6, 349.8, 389], spaces: [] });
  });
  it('lies in the first of several further spaces, and the page gets their names', async () => {
    const [one, two] = [way('physical', 'a', turn(1, 150, 300, 250)), way('physical', 'b', turn(1, 420, 120, 300))];
    const r = await lies(six([physical, b, a], [one, two]));
    expect(r).toEqual({ at: [278.6, 349.8, 389], spaces: [[ID('b'), ['a', 'b']]] });
    expect((await lies(six([physical, a, b], [two, one]))).at).toEqual(through(turn(1, 420, 120, 300)));
  });
  it('is not put into a second space when the first one cannot be used', async () => {
    const [one, two] = [way('physical', 'a', turn(1, 150, 300, 250)), way('physical', 'b', turn(1, 420, 120, 300))];
    await expect(lies(six([physical, sys('a'), b], [one, two]))).rejects.toThrow(/b\.ome\.zarr: it does not give the size of its voxels/);
  });
  it('with a matrix of the scene, its voxels have the size of the further space', async () => {
    const store = six([physical, a], [way('physical', 'a', turn(0.7, 150, 300, 250))]);
    // rows x, y, z; columns the dimensions of the file: z, y, x
    const r = await lies(store, { matrix: [[0, 0, 1, 100], [0, 1, 0, 200], [1, 0, 0, 300]] }); // prettier-ignore
    expect(r.at).toEqual([300 + 10 * 4.2, 200 + 20 * 3.5, 100 + 30 * 2.8]);
    const plain = await lies(six([physical]), { matrix: [[0, 0, 1, 100], [0, 1, 0, 200], [1, 0, 0, 300]] }); // prettier-ignore
    expect(plain.at).toEqual([360, 300, 220]);
  });
  it('turns with the names that a scene gives to the axes of the file, without a matrix', async () => {
    expect((await lies(six([physical]), { matrix: null, names: ['z', 'y', 'x'] })).at).toEqual([z, y, x]);
    expect((await lies(six([physical]), { matrix: null, names: ['x', 'y', 'z'] })).at).toEqual([x, y, z]);
    expect((await lies(six([physical]), { matrix: null, names: ['x', 'z', 'y'] })).at).toEqual([y, x, z]);
  });
});
