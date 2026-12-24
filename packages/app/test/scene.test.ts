// Scene files (issue #242): what is taken from a made-up one, what is refused, and that the images lie where the viewer would put them.
import { describe, expect, it } from 'vitest';
import { applied, fileNgState, inverse, presetShader, type FileRef, type VolumeInfo } from '@hwseg/core';
import { openOmeZarrs, type GetJson } from '@hwseg/readers';
import { besideLayers, pixelsAt } from '../src/layer-list.js';
import { readSpec, specOf } from '../src/image-spec.js';
import { dressed, PLACES, placesOf, readScene, SCENE, sceneOf } from '../src/scene.js';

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
      annotations: [
        { type: 'point', id: '1', point: [50, 22, 7], description: 'first target\u202e' },
        { type: 'line', id: '2', pointA: [0, 0, 0], pointB: [1, 1, 1] },
        { type: 'point', id: '3', point: [1, 2, 'x'] },
      ],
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
    const t = performance.now();
    for (const shader of [`if (v == 0)${' '.repeat(n)}`, '/*'.repeat(n / 2), '== 0) '.repeat(n / 6), `== 0.${'0'.repeat(n)}`])
      expect(readScene(made({}, [layer('c', { shader })])).images[2]!.place.hollow).toBeUndefined();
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
const store = (order: string, shape: number[], um: number, t: number[]) => ({
  'zarr.json': {
    zarr_format: 3,
    node_type: 'group',
    attributes: {
      ome: {
        version: '0.5',
        multiscales: [
          {
            axes: [...order].map((name) => ({ name, type: 'space', unit: 'micrometer' })),
            datasets: [
              {
                path: '0',
                coordinateTransformations: [
                  { type: 'scale', scale: [um, um, um] },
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
};
const get: GetJson = async (url) => {
  const [id, ...rest] = url.slice(BASE.length).split('/');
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
    expect(b!.shader).toMatch(/discard/);
    expect(presetShader('image', b!.shader)).toBe(b!.shader);
    expect(p).toMatchObject({ name: PLACES, annotations: [{ type: 'point', description: 'first target' }] });
    expect((p!.annotations[0] as { point: number[] }).point.map((q) => +q.toFixed(6))).toEqual([50.5, 22.5, 7.5]);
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
  it('a link names the scene file, not the places', async () => {
    const { v } = await opened();
    const s = specOf(v);
    expect(s.scene).toEqual({ asset: ID('d'), dandiset: '000001', version: 'draft', path: 's_scene.json', digest: 'dandi-etag:x' });
    expect(readSpec(JSON.parse(JSON.stringify(s))).scene).toEqual(s.scene);
    expect(() => readSpec({ ...s, beside: undefined })).toThrow(/the scene/);
    expect(() => readSpec({ ...s, scene: { asset: 'https://example.org' } })).toThrow(/an asset id/);
  });
  it('an image that the scene does not name is refused', async () => {
    const { s } = await opened();
    const of = new Map([[ID('a'), placesOf(s).get(ID('a'))!]]);
    await expect(openOmeZarrs([file('a'), file('b')], get, undefined, { scene: of })).rejects.toThrow(/does not say where b/);
  });
});
