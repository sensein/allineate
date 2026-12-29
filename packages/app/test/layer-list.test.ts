// Images that are open together (issue #242): the lines of the list, and how a link or project file names them.
import { describe, expect, it } from 'vitest';
import { fileNgState, SAME, type BesideImage, type FileRef, type VolumeInfo, type ZarrPart } from '@allineate/core';
import { describe as described, readSpec, specOf } from '../src/image-spec.js';
import { besideLayers, shortNames, stackName } from '../src/layer-list.js';
import { ownImage } from '../src/own-image.js';

const id = (c: string) => `${c.repeat(8)}-0000-4000-8000-${c.repeat(12)}`;
const file = (c: string): FileRef => ({
  name: `sub-1_acq-${c}_XPCT.ome.zarr`,
  size: 1,
  digest: 'd',
  dandi: { dandiset: '000001', version: 'draft', asset: id(c), path: `micr/sub-1_acq-${c}_XPCT.ome.zarr` },
});
const part = (c: string): ZarrPart => ({
  zarr: id(c),
  url: `https://dandiarchive.s3.amazonaws.com/zarr/${id(c)}/`,
  names: ['z', 'y', 'x'],
  axes: ['z', 'y', 'x'],
  shift: [0.5, 0.5, 0.5],
  levels: [{ shape: [9, 9, 9], factor: [1, 1, 1] }],
});
const one = (c: string) => ({
  name: file(c).name,
  format: 'OME-Zarr 0.6',
  dtype: 'uint16' as const,
  channels: [{ name: 'gray' }],
  rgb: false,
  size: [9, 9, 9] as [number, number, number],
  voxel: [1, 1, 1] as [number, number, number],
  notes: [],
});
const beside = (c: string, o: Partial<BesideImage> = {}): BesideImage => ({
  ...one(c),
  matrix: SAME,
  how: 'space',
  space: 's',
  file: file(c),
  zarr: part(c),
  ...o,
});
const v: VolumeInfo = {
  ...one('a'),
  id: `f${'0'.repeat(64)}`,
  shape: 'volume',
  range: null,
  files: [file('a')],
  options: {},
  zarr: [part('a')],
  beside: [beside('b'), beside('c', { how: 'center', apart: true, channels: [{ name: 'nuclei' }, { name: 'vessels' }] })],
};
const state = () => fileNgState(v, '', { width: 900, height: 700 });

describe('images open together', () => {
  it('a line for each layer, with an id that stays', () => {
    expect(besideLayers(v).map((l) => [l.id, l.layer, l.aligned])).toEqual([
      [id('a'), 'image', true],
      [id('b'), 'image 2', true],
      [`${id('c')}:0`, 'image 3', false],
      [`${id('c')}:1`, 'image 3, channel 2', false],
    ]);
    expect(state().layers.map((l) => l.name)).toEqual(besideLayers(v).map((l) => l.layer));
  });
  it('one space, two subjects: not checked', () => {
    const at = (path: string) =>
      beside('b', { file: { ...file('b'), dandi: { dandiset: '000001', version: 'draft', asset: id('b'), path } } });
    const seen = (b: BesideImage) => besideLayers({ ...v, beside: [b] })[1]!.unchecked;
    expect(seen(at('sub-1/micr/sub-1_XPCT.ome.zarr'))).toBeUndefined();
    expect(seen(at('sub-2/micr/sub-2_XPCT.ome.zarr'))).toBe(true);
    expect(seen(at('derivatives/tpl-MNI/tpl-MNI_T1w.ome.zarr'))).toBe(true);
    // nobody says whose it is
    expect(seen(at('scan.ome.zarr'))).toBeUndefined();
    // what is not placed by a space is "not aligned" already
    expect(seen({ ...at('sub-2/sub-2_XPCT.ome.zarr'), how: 'center' })).toBeUndefined();
  });
  it('names are cut to what differs', () => {
    expect(shortNames(['sub-1_stain-FS_BF.ome.zarr', 'sub-1_stain-FS_DF.ome.zarr'])).toEqual(['BF', 'DF']);
    expect(shortNames(['a_b.ome.zarr', 'a_b.ome.zarr'])).toEqual(['a_b.ome.zarr', 'a_b.ome.zarr']);
  });
  it('a link names the first image and those beside it, and is checked', () => {
    const s = readSpec(JSON.parse(JSON.stringify(specOf(v))));
    expect([s.files, s.beside].map((l) => l!.map((f) => (f as { asset: string }).asset))).toEqual([[id('a')], [id('b'), id('c')]]);
    const many = { ...specOf(v), beside: Array.from({ length: 24 }, () => s.beside![0]) };
    expect(() => readSpec(many)).toThrow(/the images beside it/);
    expect(() => readSpec({ ...specOf(v), beside: [{ asset: 'x' }] })).toThrow(/an asset id/);
  });
  it('a link cannot change what a layer reads, only how it looks', () => {
    const ng = JSON.parse(JSON.stringify(state())) as {
      layers: { name: string; visible?: boolean; source: { url: string; transform: unknown } }[];
    };
    ng.layers[1]!.visible = false;
    ng.layers[1]!.source.transform = { matrix: 'moved' };
    ng.layers[2]!.source.url = 'zarr://https://example.org/';
    const { state: got, say } = ownImage(ng, state());
    const layers = got.layers as typeof ng.layers;
    expect(say).toMatch(/does not fit/);
    expect(layers.map((l) => [l.name, l.visible !== false])).toEqual([
      ['image', true],
      ['image 2', false],
      ['image 3, channel 2', true],
      ['image 3', false],
    ]);
    for (const l of layers) expect(l.source).toEqual(state().layers.find((q) => q.name === l.name)!.source);
  });
  it('a corrected pixel size moves only what was put in the middle', () => {
    const about = { size: [9, 9, 9] as [number, number, number], voxel: [1, 1, 1] as [number, number, number], rel: SAME };
    const now = described({ ...v, beside: [v.beside![0]!, beside('c', { how: 'center', about })] }, { voxel: [2, 2, 2] });
    expect(now.beside!.map((b) => b.matrix[1]![1])).toEqual([1, 0.5]);
  });
});

describe('the images of a stack in words', () => {
  const contrasts = [
    { id: 'BF', meaning: 'bright field' },
    { id: 'DF', meaning: 'dark field' },
    { id: 'Nissl' },
    { id: 'NN', meaning: 'neurons' },
  ];
  it.each([
    ['template_res-250um_desc-MSME_T2w.ome.zarr', 'Template (MRI)'],
    ['sub-MR243_stain-FS_space-LINC_desc-stacked_DF.ome.zarr', 'DF (dark field)'],
    ['sub-MR243_stain-FS_space-LINC_desc-stacked_BF.ome.zarr', 'BF (bright field)'],
    ['sub-MR243_stain-nissl_space-LINC_desc-stacked_BF.ome.zarr', 'Nissl'],
    ['a/sub-MITU01_sample-hemisphere_stain-NN_space-individual_desc-stacked_SPIM.ome.zarr', 'NN (neurons)'],
    ['sub-MITU01_ses-MRI_flip-2_VFA.ome.zarr', 'MRI'],
    ['photo.png', ''],
  ])('%s', (path, name) => expect(stackName(path, contrasts)).toBe(name));
});
