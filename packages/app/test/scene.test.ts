// Scene files (issue #242): what is taken from a made-up one, what is refused, and that the images lie where the viewer would put them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applied, fileNgState, inverse, presetShader, type FileRef, type VolumeInfo } from '@allineate/core';
import { openOmeZarrs, type GetJson } from '@allineate/readers';
import { DandiCollection, DandiError, dandisetInfo, filesOfScene, getJson, type DandiItem, type Get } from '../src/dandi.js';
import { besideLayers, pixelsAt, seenIn } from '../src/layer-list.js';
import { readSpec, specOf } from '../src/image-spec.js';
import {
  ADDED,
  brightnessOf,
  dressed,
  leftText,
  PLACES,
  placesAgain,
  placesOf,
  readScene,
  SCENE,
  sceneOf,
  spacesText,
} from '../src/scene.js';

const ID = (c: string) => `${c.repeat(8)}-0000-4000-8000-${c.repeat(12)}`;
const BASE = 'https://dandiarchive.s3.amazonaws.com/zarr/';
const dims = (u: number) => ({ x: [u, 'm'], y: [u, 'm'], z: [u, 'm'] });
const HOLLOW =
  '#uicontrol invlerp normalized\nvoid main() {\n  int val = int(getDataValue().value);\n  if(val == 0) discard;\n  emitGrayscale(normalized());\n}\n';
// the block is turned by a quarter about z: its x runs along y of the scene, its y against x
const TURN = [
  [0, -1, 0, 60],
  [1, 0, 0, 20],
  [0, 0, 1, 5],
];
const layer = (c: string, o: object = {}, transform?: object) => ({
  type: 'image',
  name: `scan ${c}`,
  source: transform ? { url: `${BASE}${ID(c)}/|zarr3:`, transform } : `${BASE}${ID(c)}/|zarr3:`,
  ...o,
});
const made = (o: object = {}, layers: object[] = []) => ({
  title: 'Two scans',
  dimensions: dims(20e-6),
  position: [30, 25, 10],
  crossSectionScale: 0.5,
  layers: [
    layer('a', { shaderControls: { normalized: { range: [100, 900] } } }),
    layer(
      'b',
      { opacity: 0, shader: HOLLOW, shaderControls: { normalized: { range: [5, 9] } } },
      { matrix: TURN, outputDimensions: dims(20e-6) },
    ),
    {
      type: 'annotation',
      name: 'targets',
      source: { url: 'local://annotations', transform: { outputDimensions: dims(20e-6) } },
      annotations: [{ type: 'point', id: '1', point: [50, 22, 7], description: 'first target\u202e' }],
    },
    ...layers,
  ],
  ...o,
});

describe('what is read of a scene file', () => {
  it('images, how they are shown, places and the view', () => {
    const s = readScene(made());
    expect(s.images.map((i) => [i.zarr, i.on, i.opacity, i.range, i.place.hollow])).toEqual([
      [ID('a'), true, 0.5, [100, 900], undefined],
      [ID('b'), false, 1, [5, 9], true],
    ]);
    // lengths over lengths, and the shift in um
    expect(s.images[1]!.place.matrix![0]).toEqual([0, -1, 0, 1200]);
    expect(s).toMatchObject({
      title: 'Two scans',
      points: [{ name: 'first target', at: [1000, 440, 140] }],
      position: [600, 500, 200],
      zoom: 10,
      left: [],
    });
  });
  it('says what it leaves out: marks that are no points, a brightness, a turned view', () => {
    const marks = (...annotations: object[]) => ({ type: 'annotation', name: 'marks', source: 'local://annotations', annotations });
    const [point, unread] = [
      { type: 'point', point: [1, 2, 3], description: 'p' },
      { type: 'point', point: [1, 2, 'x'] },
    ];
    const line = { type: 'line', pointA: [0, 0, 0], pointB: [1, 1, 1] };
    const others = [line, { type: 'axis_aligned_bounding_box' }, { type: 'ellipsoid' }, { type: 'polyline' }, unread];
    const left = (o: object, ...l: object[]) => readScene(made(o, l)).left;
    expect(left({}, marks(point, ...others))).toEqual(['"marks": 1 of its 6 marks are shown: the page reads single points only']);
    expect(left({}, marks(line), marks(point))).toEqual(['"marks": 0 of its 1 marks are shown: the page reads single points only']);
    const dull = '"scan c": its brightness is not one that its values can have';
    for (const range of [['0', '9'], [1, 1], 'x', [1]]) expect(left({}, layer('c', { shaderControls: { n: { range } } }))).toEqual([dull]);
    expect(left({}, layer('c', { shaderControls: { gain: 3, n: { window: [0, 1] } } }))).toEqual([]);
    expect(left({ crossSectionOrientation: [0, 0, 0, 1] })).toEqual([]);
    expect(left({ crossSectionOrientation: [0, 0.7, 0, 0.7] })).toEqual(['the view is turned in the file, and straight here']);
  });
  it('one line for the person, and that colors are not used', () => {
    expect(leftText([])).toBe('');
    expect(leftText(['a', 'b'])).toBe('Not shown from the scene: a; b. Colors and other settings of the scene file are not used.');
    expect(leftText([...'abcdefg'])).toMatch(/: a; b; c; d; e; and 2 more\. Colors/);
    expect(leftText([...'abcdefg'], Infinity)).toMatch(/: a; b; c; d; e; f; g\. Colors/);
  });
  it('says which space an image lies in when its file names several', () => {
    expect(spacesText(['a\u202e\n b', 'c'])).toBe(
      'Its file puts it into 2 spaces, and the scene does not say which one is meant. It lies in the first one, "a b", as in the viewer.',
    );
  });
  it('without a matrix, the names that the scene gives to the axes of the file, in their order', () => {
    const { x, y, z } = dims(1e-6);
    const s = readScene(made({}, [layer('c', {}, { outputDimensions: { x, z, y } }), layer('d')]));
    expect(s.images.slice(-2).map((i) => i.place)).toEqual([{ matrix: null, names: ['x', 'z', 'y'] }, { matrix: null }]);
  });
  it('axes are taken by their names', () => {
    const o = { z: [20e-6, 'm'], y: [20e-6, 'm'], x: [20e-6, 'm'] };
    const s = readScene(made({}, [layer('c', {}, { matrix: [TURN[2], TURN[1], TURN[0]], outputDimensions: o })]));
    expect(s.images[2]!.place.matrix).toEqual(s.images[1]!.place.matrix);
  });
  it.each([
    ['another site', { type: 'image', name: 'q', source: `https://example.org/zarr/${ID('c')}/|zarr3:` }],
    ['another site before the archive', { type: 'image', name: 'q', source: `https://example.org/${BASE}${ID('c')}/` }],
    ['another kind of file', { type: 'image', name: 'q', source: 'nifti://https://dandiarchive.s3.amazonaws.com/blobs/aaa/bbb/x' }],
    ['labels', { type: 'segmentation', name: 'q', source: `${BASE}${ID('c')}/|zarr3:` }],
    ['a matrix without a way back', layer('c', {}, { matrix: [TURN[0], TURN[0], TURN[2]], outputDimensions: dims(1e-6) })],
    [
      'a matrix with other things than numbers',
      layer('c', {}, { matrix: [TURN[0], TURN[1], [0, 0, 1, '5']], outputDimensions: dims(1e-6) }),
    ],
    ['a matrix without its space', layer('c', {}, { matrix: TURN })],
    ['four axes', layer('c', {}, { matrix: TURN, outputDimensions: { ...dims(1e-6), t: [1, 's'] } })],
    ['a unit that is no length', layer('c', {}, { matrix: TURN, outputDimensions: { ...dims(1e-6), z: [1, 's'] } })],
    ['an image that is there already', layer('b')],
    ['a matrix that presses the image flat', layer('c', {}, { matrix: [[0, 1e-6, 0, 0], TURN[1], TURN[2]], outputDimensions: dims(1e-6) })],
  ])('%s is left out, and said', (_, l) => {
    const s = readScene(made({}, [l]));
    expect(s.images).toHaveLength(2);
    expect(s.left).toHaveLength(1);
  });
  // a matrix for one level counts the voxels of that level: with the whole image it would give another size and place
  it.each(['2/|zarr3:', '2|zarr2:', '0/', '|zarr3:2/', '|zarr2:/0', 'labels/cells/|zarr3:'])(
    'an address inside a Zarr (%s) is not the Zarr: left out, and said',
    (inner) => {
      for (const start of ['', 'zarr://', 'zarr3://']) {
        const one = { type: 'image', name: 'one level', source: { url: `${start}${BASE}${ID('c')}/${inner}`, transform: undefined } };
        // the whole image after it is still shown, with its own place
        const s = readScene(made({}, [one, layer('c', {}, { matrix: TURN, outputDimensions: dims(20e-6) })]));
        expect(s.images.map((i) => i.name)).toEqual(['scan a', 'scan b', 'scan c']);
        expect(s.images[2]!.place.matrix).toEqual(s.images[1]!.place.matrix);
        expect(s.left).toEqual(['"one level": its address is a part of an OME-Zarr, such as one level, and not the whole image']);
      }
    },
  );
  it.each([
    `zarr://${BASE}${ID('c')}/`,
    `zarr2://${BASE}${ID('c')}`,
    `zarr3://${BASE}${ID('c')}/`,
    `${BASE}${ID('c')}|zarr2:`,
    `${BASE}${ID('c')}/|zarr3:/`,
  ])('the whole Zarr, written as %s', (source) => {
    const s = readScene(made({}, [{ type: 'image', name: 'q', source }]));
    expect(s.images[2]!.zarr).toBe(ID('c'));
    expect(s.left).toEqual([]);
  });
  it.each([
    ['a comment that leaves out 0', '// if (v == 0) discard;\nvoid main() { emitGrayscale(1.0); }', false],
    ['a comment of several lines', 'void main() {\n/* if (v == 0)\n discard; */ emitGrayscale(1.0); }', false],
    ['a comment without an end', 'void main() { emitGrayscale(1.0); } /* if (v == 0) discard;', false],
    ['another value', 'void main() { if (v == 10) discard; }', false],
    ['code with comments in it', 'void main() { if (v == 0.0) { // no data\n /* none */ discard; } }', true],
    ['code after a comment', '// 0 is no data\nvoid main() { if (v == 0) discard; }', true],
  ])('a shader with %s', (_, shader, hollow) => {
    expect(readScene(made({}, [layer('c', { shader })])).images[2]!.place.hollow ?? false).toBe(hollow);
  });
  it('a file made to be slow is read at once', () => {
    const n = SCENE.bytes / 2;
    let t = performance.now();
    // a small one first: a search that goes back and forth fails here after seconds, and would not end at the full size
    for (const size of [n / 10, n]) {
      for (const shader of [`if (v == 0)${' '.repeat(size)}`, '/*'.repeat(size / 2), '== 0) '.repeat(size / 6), `== 0.${'0'.repeat(size)}`])
        expect(readScene(made({}, [layer('c', { shader })])).images[2]!.place.hollow).toBeUndefined();
      expect(performance.now() - t).toBeLessThan(2000);
    }
    t = performance.now();
    const deep = JSON.parse(`{"a":${'['.repeat(n / 2)}${']'.repeat(n / 2)}}`) as { a: unknown };
    for (const o of [{ layers: deep.a }, { position: deep.a }, { dimensions: deep }])
      expect(() => readScene({ ...made(), ...o })).not.toThrow(RangeError);
    expect(readScene(made({}, [layer('c', { shaderControls: deep }, { matrix: deep.a, outputDimensions: deep })])).left).toHaveLength(1);
    const [a, b, places] = made().layers as { annotations: object[] }[];
    const bad = { type: 'point', id: '0', point: [1, 2, deep.a] };
    expect(readScene({ ...made(), layers: [a, b, { ...places, annotations: [bad, ...places!.annotations] }] }).points).toHaveLength(1);
    expect(performance.now() - t).toBeLessThan(3000);
  });
  it('says what is over its limits', () => {
    const points = Array.from({ length: SCENE.points + 5 }, () => ({ type: 'point', point: [1, 2, 3] }));
    const places = { type: 'annotation', name: 'p', source: 'local://annotations', annotations: points };
    const more = Array.from({ length: SCENE.layers }, () => places);
    const s = readScene(made({}, more));
    expect(s.points).toHaveLength(SCENE.points);
    expect(s.left).toEqual([
      `the file has ${SCENE.layers + 3} layers, and the page reads the first ${SCENE.layers}`,
      expect.stringMatching(/^the file names \d+ places, and the page keeps the first 200$/),
    ]);
  });
  it('throws when nothing is left, and keeps to its limits', () => {
    expect(() => readScene([])).toThrow(/no layers/);
    expect(() => readScene({ layers: [{ type: 'image', source: 'x' }] })).toThrow(/no image that this page can show/);
    const many = Array.from({ length: 40 }, (_, i) => ({
      type: 'image',
      name: `${i}`,
      source: `${BASE}${String(i).padStart(8, '0')}-0000-4000-8000-000000000000/`,
    }));
    expect(readScene({ layers: many }).images).toHaveLength(SCENE.images);
  });
});

const arr = (shape: number[]) => ({
  zarr_format: 3,
  node_type: 'array',
  shape,
  data_type: 'uint16',
  chunk_grid: { name: 'regular', configuration: { chunk_shape: shape.map((n) => Math.min(n, 64)) } },
  codecs: [{ name: 'bytes' }],
});
const store = (order: string, shape: number[], um: number, t: number[], unit: object = { unit: 'micrometer' }) => ({
  'zarr.json': {
    zarr_format: 3,
    node_type: 'group',
    attributes: {
      ome: {
        version: '0.5',
        multiscales: [
          {
            axes: [...order].map((name) => (name === 'c' ? { name, type: 'channel' } : { name, type: 'space', ...unit })),
            datasets: [
              {
                path: '0',
                coordinateTransformations: [
                  { type: 'scale', scale: shape.map(() => um) },
                  { type: 'translation', translation: t },
                ],
              },
            ],
          },
        ],
      },
    },
  },
  '0/zarr.json': arr(shape),
});
const stores: Record<string, Record<string, unknown>> = {
  [ID('a')]: store('zyx', [100, 100, 100], 20, [0, 0, 0]),
  // stored as x, y, z, and its file says that it begins at 8 um in x
  [ID('b')]: store('xyz', [50, 60, 70], 4, [8, 0, 0]),
  // two that a scene cannot show: with channels, and without the size of a voxel
  [ID('d')]: store('czyx', [2, 50, 60, 70], 4, [0, 0, 0, 0]),
  [ID('e')]: store('zyx', [50, 60, 70], 4, [0, 0, 0], {}),
};
const get: GetJson = async (url) => {
  const [id, ...rest] = url.slice(BASE.length).split('/');
  if (id === ID('f')) throw new Error('the archive did not answer (HTTP 503); try again');
  return stores[id!]?.[rest.join('/')] ?? null;
};
const file = (c: string): FileRef => ({
  name: `${c}.ome.zarr`,
  size: 10,
  digest: `dandi-zarr:${c.repeat(32)}-1--10`,
  url: `${BASE}${ID(c)}/`,
  dandi: { dandiset: '000001', version: 'draft', asset: ID(c), path: `sub-A/${c}.ome.zarr` },
});
const json: FileRef = {
  name: 's_scene.json',
  size: 9,
  digest: 'dandi-etag:x',
  dandi: { dandiset: '000001', version: 'draft', asset: ID('d'), path: 's_scene.json' },
};
async function opened(): Promise<{ v: VolumeInfo; back: number[][]; s: ReturnType<typeof readScene> }> {
  const s = readScene(made());
  const z = await openOmeZarrs([file('b'), file('a')], get, undefined, { scene: placesOf(s) });
  const back = inverse(z.inScene!)! as number[][];
  return { v: { ...z.opened.info, scene: sceneOf(s, back, json) }, back, s };
}

describe('the images of a scene', () => {
  it('lie where Neuroglancer would put them', async () => {
    const { v } = await opened();
    expect(v.name).toBe('a.ome.zarr');
    const b = v.beside![0]!;
    expect(b).toMatchObject({ how: 'scene', hollow: true });
    // the middle of the block's voxel x 10, y 20, z 30: Neuroglancer's x begins at the place of the file, half a voxel before its center
    const file = [(10 + 2) * 4, 20 * 4, 30 * 4];
    const um = [1200 - file[1]!, 400 + file[0]!, 100 + file[2]!];
    // in the first image, too, the viewer's 0 is the middle of the first voxel
    expect(applied(b.matrix, [30.5, 20.5, 10.5]).map((q) => +q.toFixed(6))).toEqual(
      [um[2]!, um[1]!, um[0]!].map((q) => +(q / 20 + 0.5).toFixed(6)),
    );
    expect(v.notes[0]).toMatch(/placed by a scene file of the dataset/);
    expect(besideLayers(v).map((l) => [l.aligned, l.how])).toEqual([
      [true, undefined],
      [true, 'scene'],
    ]);
  });
  it('open as the scene shows them', async () => {
    const { v, back, s } = await opened();
    const state = fileNgState(v, '', { width: 1000, height: 800 });
    dressed(state, s, back, v);
    expect(state.position.map((q) => +q.toFixed(6))).toEqual([30.5, 25.5, 10.5]);
    expect(state.crossSectionScale).toBeCloseTo(0.5);
    const [a, b, p] = state.layers as unknown as {
      name: string;
      visible?: boolean;
      opacity: number;
      shader: string;
      shaderControls: object;
      annotations: object[];
    }[];
    expect(a).toMatchObject({ name: 'image', opacity: 1, shaderControls: { value: { range: [100, 900] } } });
    expect(b).toMatchObject({ visible: false, opacity: 1, shaderControls: { value: { range: [5, 9] } } });
    expect(b!.shader).toMatch(/emitTransparent/);
    expect(presetShader('image', b!.shader)).toBe(b!.shader);
    expect(p).toMatchObject({ name: PLACES, annotations: [{ type: 'point', description: 'first target' }] });
    expect((p!.annotations[0] as { point: number[] }).point.map((q) => +q.toFixed(6))).toEqual([50.5, 22.5, 7.5]);
  });
  it('a brightness that the data cannot have is not used, and said', async () => {
    const { v, back } = await opened();
    for (const [range, ok] of [
      [[0, 65535], true],
      [[900, 100.4], true],
      [[-5, 1e9], false],
      [[0, 65536], false],
    ] as const) {
      const s = readScene(made({}, []));
      s.images[0]!.range = [...range];
      expect(brightnessOf(s, v).left).toEqual(ok ? [] : ['"scan a": its brightness is not one that its values can have']);
      const state = fileNgState(v, '', { width: 1000, height: 800 });
      dressed(state, s, back, v);
      expect((state.layers[0] as { shaderControls?: object }).shaderControls).toEqual(ok ? { value: { range } } : undefined);
    }
    // any number will do for values with a fraction
    const s = readScene(made());
    s.images[0]!.range = [-5, 1e9];
    expect(brightnessOf(s, { ...v, dtype: 'float32' }).left).toEqual([]);
  });
  // so nothing of it has to be asked about: a person is asked about shaders and other sites when a view is loaded, and a scene is not
  it('no shader, address or setting of the file is in the view that the page builds', async () => {
    const MARK = 'zz_of_the_file';
    const own = {
      shader: `${HOLLOW}// ${MARK} https://example.org/`,
      shaderControls: { normalized: { range: [1, 2], window: [0, 9], channel: [MARK] }, [MARK]: MARK },
      panels: [{ tab: MARK }],
      [MARK]: MARK,
    };
    const source = (c: string) => ({
      url: `${BASE}${ID(c)}/|zarr3:`,
      subsources: { [MARK]: true },
      enableDefaultSubsources: false,
      [MARK]: MARK,
    });
    const { v, back } = await opened();
    const x = made({
      layers: [layer('a', { ...own, source: source('a') }), layer('b', { ...own, source: source('b') })],
      selectedLayer: { layer: MARK },
      layout: MARK,
      dataSources: [`https://${MARK}.example.org/`],
      [MARK]: `https://${MARK}.example.org/`,
    });
    const s = readScene(x);
    expect(s.images.map((i) => i.range)).toEqual([
      [1, 2],
      [1, 2],
    ]);
    const state = fileNgState(v, '', { width: 1000, height: 800 });
    dressed(state, s, back, v);
    expect(JSON.stringify([s, state])).not.toMatch(/zz_of_the_file|example\.org/);
    for (const l of state.layers as { type: string; shader?: string }[])
      if (l.type === 'image') expect(presetShader('image', l.shader!)).toBe(l.shader);
  });
  it('the pixel size is that of the finest image that is on at a place', async () => {
    const { v } = await opened();
    const at = applied(v.beside![0]!.matrix, [30, 20, 10]);
    const first = { name: 'scan a', um: 20 };
    expect(pixelsAt(v, at, () => true)).toEqual({ first, finest: { name: 'scan b', um: 4, beside: 0 } });
    expect(pixelsAt(v, at, (l) => l === 'image')!.finest!.name).toBe('scan a');
    expect(pixelsAt(v, [1, 1, 1], () => true)!.finest!.name).toBe('scan a');
    expect(pixelsAt(v, [-5, 1, 1], () => true)!.finest).toBeNull();
    expect(pixelsAt({ ...v, beside: undefined }, at, () => true)).toBeNull();
  });
  it('another size than that of its file, and left for right, are said', async () => {
    const at = async (matrix: number[][]) => {
      const s = readScene({ layers: [layer('a'), layer('b', {}, { matrix, outputDimensions: dims(1e-6) })] });
      const { info } = (await openOmeZarrs([file('b'), file('a')], get, undefined, { scene: placesOf(s) })).opened;
      return { info, notes: info.notes.filter((t) => /Next to/.test(t)) };
    };
    const [x, y, z] = TURN as [number[], number[], number[]];
    expect((await at(TURN)).notes).toEqual([]);
    expect((await at([y, x, z])).notes).toEqual(['b.ome.zarr: Next to "a.ome.zarr", shown mirrored: check left and right.']);
    const three = await at(TURN.map((r) => r.map((v) => 3 * v)));
    expect(three.notes).toEqual(['b.ome.zarr: Next to "a.ome.zarr", shown 3 times as large as the files say.']);
    const middle = applied(three.info.beside![0]!.matrix, [35, 30, 25]);
    // and the size of a pixel is the one on the screen; the other one is given beside it
    expect(pixelsAt(three.info, middle, () => true)!.finest).toMatchObject({ um: expect.closeTo(12, 6) as number, file: 4 });
  });
  it('a link names the scene file, not the places', async () => {
    const { v } = await opened();
    const s = specOf(v);
    expect(s.scene).toEqual({ asset: ID('d'), dandiset: '000001', version: 'draft', path: 's_scene.json', digest: 'dandi-etag:x' });
    expect(readSpec(JSON.parse(JSON.stringify(s))).scene).toEqual(s.scene);
    expect(() => readSpec({ ...s, beside: undefined })).toThrow(/the scene/);
    expect(() => readSpec({ ...s, scene: { asset: 'https://example.org' } })).toThrow(/an asset id/);
  });
  it('the named places in a link are those of the scene file, not its own', async () => {
    const { v, back, s } = await opened();
    type Mark = { id: string; type: string; point: number[]; description?: string };
    type Layer = { name: string; type: string; visible?: boolean; source?: object; annotations: Mark[] };
    const view = (change: (l: Layer) => unknown = () => {}) => {
      const state = fileNgState(v, '', { width: 1000, height: 800 });
      dressed(state, s, back, v);
      // as a link has it
      const l = JSON.parse(JSON.stringify(state)) as typeof state;
      change((l.layers as unknown as Layer[]).find((q) => q.name === PLACES)!);
      return l;
    };
    const { points } = v.scene!;
    const names = (l: ReturnType<typeof view>) =>
      (l.layers as unknown as Layer[])
        .filter((q) => q.type === 'annotation')
        .map((q) => [q.name, ...q.annotations.map((a) => a.description)]);
    const plain = view();
    expect([placesAgain(plain, points, true), plain]).toEqual(['', view()]);
    // another text, another place: not in the scene's layer, whatever its id is
    for (const forge of [
      (l: Layer) => (l.annotations[0]!.description = 'forged'),
      (l: Layer) => (l.annotations[0] = { ...l.annotations[0]!, description: 'forged', id: 'x' }),
      (l: Layer) => (l.annotations[0] = { ...l.annotations[0]!, description: 'forged', point: [1, 2, 3] }),
    ]) {
      const l = view(forge);
      expect(placesAgain(l, points, true)).toBe('One mark that is not in the scene file is in the layer "added places".');
      expect(names(l)).toEqual([
        [PLACES, 'first target'],
        [ADDED, 'forged'],
      ]);
      expect((l.layers as unknown as Layer[]).find((q) => q.name === ADDED)!.annotations[0]!.id).not.toMatch(/^scene/);
    }
    // the scene file has changed: its old places go, but not one that a person moved or renamed
    const other = [{ name: 'moved', at: [1, 2, 3] as [number, number, number] }];
    for (const [change, text] of [
      [(l: Layer) => (l.annotations[0]!.description = 'mine'), 'mine'],
      [(l: Layer) => (l.annotations[0]!.point = [1.5, 2.5, 3.5]), 'first target'],
      // the viewer keeps places as 32-bit numbers
      [(l: Layer) => (l.annotations[0]!.point = l.annotations[0]!.point.map(Math.fround)), undefined],
    ] as const) {
      const l = view(change);
      expect(placesAgain(l, other, false)).toMatch(text ? /^One mark that is not in the scene file/ : /^$/);
      expect(names(l)).toEqual([[PLACES, 'moved'], ...(text ? [[ADDED, text]] : [])]);
    }
    const old = view((l) => l.annotations.push({ id: 'mine', type: 'point', point: [4, 5, 6], description: 'my own' }));
    expect(placesAgain(old, other, false)).toMatch(/^One mark/);
    expect(names(old)).toEqual([
      [PLACES, 'moved'],
      [ADDED, 'my own'],
    ]);
    // opened, added to and saved again: one layer for all that was added
    (old.layers as unknown as Layer[])
      .find((q) => q.name === PLACES)!
      .annotations.push({ id: 'mine', type: 'point', point: [7, 8, 9], description: 'more' });
    expect(placesAgain(old, other, true)).toMatch(/^One mark/);
    expect(names(old)).toEqual([
      [PLACES, 'moved'],
      [ADDED, 'my own', 'more'],
    ]);
    const ids = (old.layers as unknown as Layer[]).find((q) => q.name === ADDED)!.annotations.map((a) => a.id);
    expect(new Set(ids).size).toBe(2);
    // hidden stays hidden; a scene without places has no such layer; a layer that the person removed stays away
    const hidden = view((l) => (l.visible = false));
    placesAgain(hidden, points, true);
    expect((hidden.layers as unknown as Layer[]).find((q) => q.name === PLACES)!.visible).toBe(false);
    const none = view();
    expect([placesAgain(none, [], false), names(none)]).toEqual(['', []]);
    expect([placesAgain(none, points, true), names(none)]).toEqual(['', []]);
  });
  it('very many marks and layers in a link do not hold the page up', () => {
    const at = (n: number) => ({ type: 'point', point: [n, 0, 0] });
    const layers = (k: number, n: number) =>
      Array.from({ length: k }, (_, i) => ({
        type: 'annotation',
        name: PLACES,
        source: { url: `x${i}` },
        annotations: Array.from({ length: n }, (_, j) => at(j)),
      }));
    for (const [k, n] of [
      [1, 30000],
      [3000, 1],
    ] as const) {
      const state = { position: [0, 0, 0], crossSectionScale: 1, layers: layers(k, n) as object[] };
      const t = performance.now();
      expect(placesAgain(state, [], true)).toMatch(/^30?000 marks|^30000 marks/);
      expect(performance.now() - t).toBeLessThan(2000);
      const kept = state.layers as { name: string; annotations: { id: string }[] }[];
      expect(new Set(kept.map((l) => l.name)).size).toBe(k);
      expect(new Set(kept[0]!.annotations.map((a) => a.id)).size).toBe(n);
    }
  });
  it('one that cannot be shown is left out, and said; a link needs all of its images', async () => {
    const s = readScene(made({}, [layer('c'), layer('d'), layer('e'), layer('f')]));
    const all = ['c', 'b', 'd', 'a', 'e', 'f'].map(file);
    const left: string[] = [];
    const how = { scene: placesOf(s), leave: (f: FileRef, why: string) => void left.push(`${f.name}: ${why}`) };
    const z = await openOmeZarrs(all, get, undefined, how);
    expect([z.opened.info.name, ...z.opened.info.beside!.map((b) => b.name)]).toEqual(['a.ome.zarr', 'b.ome.zarr']);
    expect(z.opened.info.beside![0]!.matrix).toEqual((await opened()).v.beside![0]!.matrix);
    expect(left).toEqual([
      'c.ome.zarr: it has no Zarr metadata at its top',
      'd.ome.zarr: it is not a volume with the axes x, y and z alone',
      'e.ome.zarr: it does not give the size of its voxels',
      'f.ome.zarr: the archive did not answer (HTTP 503); try again',
    ]);
    await expect(openOmeZarrs(all, get, undefined, { ...how, scene: placesOf(readScene(made())) })).resolves.toBeTruthy();
    await expect(openOmeZarrs(['a', 'c'].map(file), get, undefined, how)).rejects.toThrow(/fewer than two images/);
    await expect(openOmeZarrs([], get, undefined, how)).rejects.toThrow(/fewer than two images/);
    await expect(openOmeZarrs(['a', 'b', 'd'].map(file), get, undefined, { scene: placesOf(s), first: 0 })).rejects.toThrow(
      /d\.ome\.zarr: it is not a volume/,
    );
  });
  it('what a view costs counts the places of the images, and those that are on', async () => {
    const id = (i: number) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;
    // 24 images of small parts in one place: 1,936 requests each
    const small = store('zyx', [64, 2800, 2800], 1, [0, 0, 0]);
    small['0/zarr.json'] = {
      ...arr([64, 2800, 2800]),
      chunk_grid: { name: 'regular', configuration: { chunk_shape: [4, 64, 64] } },
    };
    const layers = (off: (i: number) => boolean = () => false) =>
      Array.from({ length: 24 }, (_, i) => ({ type: 'image', name: `s${i}`, source: `${BASE}${id(i)}/`, visible: !off(i) }));
    const files = Array.from({ length: 24 }, (_, i) => ({ ...file('a'), name: `s${i}`, url: `${BASE}${id(i)}/` }));
    const read: GetJson = async (url) => small[url.slice(BASE.length).split('/').slice(1).join('/') as keyof typeof small] ?? null;
    const open = async (off?: (i: number) => boolean) => {
      const left: string[] = [];
      const scene = placesOf(readScene({ layers: layers(off) }));
      return { left, z: await openOmeZarrs(files, read, undefined, { scene, leave: (f, why) => void left.push(`${f.name}: ${why}`) }) };
    };
    const all = await open();
    expect(all.left).toHaveLength(11);
    expect(all.left[0]).toBe(
      's23: one view of all images would need 46,464 requests, 1,936 of them for this one. That is too much for this page',
    );
    expect(all.z.opened.info.beside).toHaveLength(12);
    expect(all.z.cost()).toBe('One view of these 13 images together can need 25,168 requests. They open slowly.');
    // what is off is not loaded: all are there, and nothing is asked
    const one = await open((i) => i > 0);
    expect([one.left, one.z.cost()]).toEqual([[], '']);
    // a link can have them on
    const v = one.z.opened.info;
    const view = (off: (i: number) => boolean) => ({
      layers: files.map((_, i) => ({ name: i ? `image ${i + 1}` : 'image', visible: !off(i) })),
    });
    const seen = (of: unknown) => one.z.cost(v, seenIn(of, v));
    expect(seen(view((i) => i > 0))).toBe('');
    expect(seen(view((i) => i > 1))).toMatch(/these 24 images together can need 3,872 requests/);
    for (const x of [view(() => false), {}, null, { layers: 'x' }, { layers: [null] }])
      expect(() => seen(x)).toThrow(/one view of these 24 images together would need 46,464 requests.*open fewer of them/);
  });
  /** `c`: planes that are stored each on its own */
  const withPlanes =
    (n: number): GetJson =>
    async (url) => {
      const planes = store('zyx', [n, 4000, 4000], 1, [0, 0, 0]) as Record<string, object>;
      planes['0/zarr.json'] = {
        ...arr([n, 4000, 4000]),
        chunk_grid: { name: 'regular', configuration: { chunk_shape: [1, 512, 512] } },
      };
      return url.includes(ID('c')) ? (planes[url.split(`${ID('c')}/`)[1]!] ?? null) : get(url);
    };
  it('an image that the scene hides, and that needs much when it is switched on, is asked about', async () => {
    const upright = [[0, 0, 1, 0], [1, 0, 0, 0], [0, 1, 0, 0]]; // prettier-ignore
    const open = async (n: number, visible: boolean) => {
      const c = layer('c', { visible }, { matrix: upright, outputDimensions: dims(1e-6) });
      const left: string[] = [];
      const scene = placesOf(readScene({ layers: [layer('a'), layer('b'), c] }));
      const z = await openOmeZarrs(['a', 'b', 'c'].map(file), withPlanes(n), undefined, {
        scene,
        first: 0,
        leave: (_, why) => void left.push(why),
      });
      return [z.cost(), ...left];
    };
    expect(await open(300, false)).toEqual(['']);
    expect(await open(400, true)).toEqual(['One view of these 3 images together can need 3,205 requests. They open slowly.']);
    expect(await open(400, false)).toEqual(['A hidden image can need 3,200 requests when switched on.']);
    // one that needs too much is not there at all
    expect((await open(6000, false))[1]).toMatch(/one view of it, as it lies here, would need 48,000 requests/);
  });
  it('a link that says where an image lies, by marked places, is asked about these places', async () => {
    const read = withPlanes(6000);
    const s = readScene({ layers: [layer('a'), layer('c')] });
    const z = await openOmeZarrs(['a', 'c'].map(file), read, undefined, { scene: placesOf(s), leave: () => {}, first: 0 });
    expect(z.cost()).toBe('');
    const v = z.opened.info;
    const [front, down, across] = v.beside![0]!.matrix as [number[], number[], number[]];
    expect(() => z.cost({ ...v, beside: [{ ...v.beside![0]!, matrix: [across, front, down] }] })).toThrow(
      /c\.ome\.zarr: one view of it, as it lies here, would need 48,000 requests/,
    );
  });
  it('its images are found in the dataset; one that is not there, or not read, is left out', async () => {
    const row = (c: string) => ({ asset_id: ID(c), zarr: ID(c), blob: null, path: `sub-A/${c}.ome.zarr`, size: 10 });
    const asked: string[] = [];
    const archive: Get = async (url) => {
      const u = new URL(url);
      const p = u.pathname.replace('/api', '');
      asked.push(p);
      const [, id = ''] = /^\/(?:assets|zarr)\/([0-9a-f-]+)\//.exec(p) ?? [];
      if (p.startsWith('/assets/')) {
        // the list has it, but the archive says nothing about it
        if (id === ID('b')) throw new DandiError('the DANDI archive did not answer (HTTP 503); try again');
        return row(id[0]!);
      }
      if (p.startsWith('/zarr/')) {
        if (id === ID('e')) throw new DandiError('the archive does not have it');
        return { dandiset: id === ID('d') ? '000002' : '000001', name: `sub-A/${id[0]}.ome.zarr` };
      }
      if (/^\/dandisets\/\d+\/$/.test(p)) return { embargo_status: 'OPEN', draft_version: { version: 'draft' } };
      if (p.endsWith('/versions/draft/')) return { name: 'x' };
      const path = u.searchParams.get('path');
      return { count: path ? 1 : 0, next: null, results: path ? [row(path.slice(6, 7))] : [] };
    };
    const c = new DandiCollection(await dandisetInfo('000001', undefined, archive), '', archive);
    const item = (q: string): DandiItem => ({ id: ID(q), kind: 'zarr', name: q, path: q, props: {}, url: `${BASE}${ID(q)}/`, size: 10 });
    const listed = new Map(['a', 'b'].map((q) => [ID(q), item(q)]));
    const left: string[] = [];
    const images = ['a', 'b', 'c', 'd', 'e'].map((q) => ({ zarr: ID(q), name: `scan ${q}` }));
    const files = await filesOfScene(images, c, listed, archive, (name, why) => void left.push(`${name}: ${why}`));
    expect(files.map((f) => [f.url, f.dandi!.dandiset])).toEqual([
      [`${BASE}${ID('a')}/`, '000001'],
      [`${BASE}${ID('c')}/`, '000001'],
    ]);
    expect(left).toEqual([
      'scan b: the DANDI archive did not answer (HTTP 503); try again',
      'scan d: its image is not in dandiset 000001',
      'scan e: the archive does not have it',
    ]);
    const stop = new AbortController();
    stop.abort();
    await expect(filesOfScene(images, c, listed, archive, () => {}, stop.signal)).rejects.toThrow();
  });
  describe('a request to the archive', () => {
    const signals = AbortSignal as unknown as { any?: unknown };
    const any = signals.any;
    /** the first `mute` requests get no answer */
    const archive = (mute: number) => {
      const asked: AbortSignal[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, o) => {
        if (asked.push(o!.signal!) > mute) return new Response('{"a": 1}');
        return new Promise((_ok, no) => o!.signal!.addEventListener('abort', () => no(o!.signal!.reason as Error)));
      });
      return asked;
    };
    beforeEach(() => {
      vi.useFakeTimers();
      signals.any = undefined; // Safari before 17.4, Firefox before 124, Chrome before 116
    });
    afterEach(() => {
      signals.any = any;
      vi.useRealTimers();
      vi.restoreAllMocks();
    });
    it('is made again when no answer comes for a minute', async () => {
      const asked = archive(1);
      const got = getJson('https://api.dandiarchive.org/api/x', new AbortController().signal);
      await vi.advanceTimersByTimeAsync(59_900);
      expect(asked).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(asked).toHaveLength(2);
      expect(await got).toEqual({ a: 1 });
      expect(vi.getTimerCount()).toBe(0);
    });
    it('fails with the reason when none comes at all', async () => {
      const asked = archive(9);
      const got = expect(getJson('https://api.dandiarchive.org/api/x')).rejects.toThrow(/did not answer \(nothing came for 60 s\)/);
      await vi.advanceTimersByTimeAsync(200_000);
      await got;
      expect(asked).toHaveLength(3);
    });
    it('ends when the caller stops it, and is not made again', async () => {
      const asked = archive(9);
      const stop = new AbortController();
      const got = expect(getJson('https://api.dandiarchive.org/api/x', stop.signal)).rejects.toThrow('enough');
      await vi.advanceTimersByTimeAsync(1000);
      stop.abort(new Error('enough'));
      await got;
      await vi.advanceTimersByTimeAsync(200_000);
      expect(asked).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
  it('the file is read up to its limit, whatever size is stated', async () => {
    let sent = 0;
    let gone = false;
    const part = new Uint8Array(100_000).fill(32);
    const endless = new ReadableStream<Uint8Array>({
      pull: (q) => void ((sent += part.length), q.enqueue(part)),
      cancel: () => void (gone = true),
    });
    const answer = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(endless));
    await expect(getJson('https://dandiarchive.s3.amazonaws.com/blobs/x', undefined, SCENE.bytes)).rejects.toThrow(/larger than 2 MB/);
    expect(gone).toBe(true);
    expect(sent).toBeLessThan(SCENE.bytes + 5 * part.length);
    expect(answer).toHaveBeenCalledTimes(1);
    answer.mockImplementation(async () => new Response('{"layers": ['));
    await expect(getJson('https://dandiarchive.s3.amazonaws.com/blobs/x', undefined, SCENE.bytes)).rejects.toThrow(/not JSON/);
    expect(answer).toHaveBeenCalledTimes(2);
    answer.mockImplementation(async () => new Response(JSON.stringify(made())));
    expect(readScene(await getJson('https://dandiarchive.s3.amazonaws.com/blobs/x', undefined, SCENE.bytes)).images).toHaveLength(2);
    answer.mockRestore();
  });
  it('an image that the scene does not name is refused', async () => {
    const { s } = await opened();
    const of = new Map([[ID('a'), placesOf(s).get(ID('a'))!]]);
    await expect(openOmeZarrs([file('a'), file('b')], get, undefined, { scene: of })).rejects.toThrow(/does not say where b/);
  });
});
