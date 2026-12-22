// The description of an opened image and its OME-Zarr form (issue #269).
import { describe, expect, it } from 'vitest';
import {
  classifySource,
  fileShader,
  fileVolumeAddress,
  parseFileVolumeAddress,
  hashWithPageToken,
  isPresetShader,
  levelFactor,
  parseZarrPath,
  planeLevels,
  sampleRanges,
  VolumeHost,
  volumeIdOf,
  volumeInfoJson,
  volumeSourceUrl,
  wholeChunk,
  zarrAttrs,
  type SourceContext,
  type VolumeInfo,
} from '../src/index.js';

const ID = 'f' + '0a'.repeat(32);
const info = (o: Partial<VolumeInfo> = {}): VolumeInfo => ({
  id: ID,
  name: 'x.tif',
  format: 'TIFF',
  shape: 'sections',
  dtype: 'uint16',
  channels: [{ name: 'image' }],
  rgb: false,
  size: [3, 600, 1500],
  voxel: [null, 0.5, 0.5],
  range: null,
  files: [],
  options: {},
  notes: [],
  ...o,
});

describe('levels of a stack', () => {
  it('get coarser in the plane only', () => {
    const L = planeLevels([3, 600, 1500], [null, 0.5, 0.5]);
    expect(L.map((l) => l.shape)).toEqual([
      [3, 600, 1500],
      [3, 300, 750],
    ]);
    expect(L[1]).toMatchObject({ factor: [1, 2, 2], sp: [1, 1, 1] });
    expect(levelFactor(L, 1)).toEqual([1, 2, 2]);
    expect(levelFactor([{ sp: [], shape: [] }], 3)).toBe(8); // the strips: the same on every axis
  });
  it('samples of a large file cover its start and end', () => {
    const r = sampleRanges(3e9);
    expect([r.length, r[0], r[63]![1]]).toEqual([64, [0, 1 << 20], 3e9]);
  });
});

describe('the OME-Zarr form', () => {
  const i = volumeInfoJson(info(), planeLevels([3, 600, 1500], [null, 0.5, 0.5]));
  it('gives a unit only to axes whose size is known, and puts coarser voxels over what they average', () => {
    const m = (zarrAttrs(i) as { multiscales: [{ axes: unknown[]; datasets: { coordinateTransformations: unknown[] }[] }] }).multiscales[0];
    expect(m.axes).toEqual([
      { name: 'x', type: 'space', unit: 'nanometer' },
      { name: 'y', type: 'space', unit: 'nanometer' },
      { name: 'z', type: 'space' },
    ]);
    expect(m.datasets[1]!.coordinateTransformations).toEqual([
      { type: 'scale', scale: [1000, 1000, 1] },
      { type: 'translation', translation: [500, 500, 0.5] },
    ]);
  });
  it('knows its paths', () => {
    expect(parseZarrPath('.zattrs', 1)).toEqual({ kind: 'attrs' });
    expect(parseZarrPath('1/.zarray', 1)).toEqual({ kind: 'array', scale: '1' });
    expect(parseZarrPath('1/4/3/2', 1)).toEqual({ kind: 'chunk', scale: '1', at: [4, 3, 2] });
    expect(parseZarrPath('1/4/3/2/0', 3)).toEqual({ kind: 'chunk', scale: '1', at: [4, 3, 2] });
    for (const p of ['1/4/3/2/1', '1/2/3', 'zarr.json', '.zarray', '1/../2/3']) expect(parseZarrPath(p, 3)).toBeNull();
  });
  it('fills chunks at the edge with 0', () => {
    const s = { ...i.scales[0]!, size: [3, 2, 1] as [number, number, number], chunk_sizes: [[4, 3, 1]] as [number, number, number][] };
    const d = wholeChunk(i, s, [0, 3, 0, 2, 0, 1], Uint16Array.of(1, 2, 3, 4, 5, 6));
    expect([...new Uint16Array(d.buffer)]).toEqual([1, 2, 3, 0, 4, 5, 6, 0, 0, 0, 0, 0]);
  });
  it('is served by the page: description, chunks of whole size, quiet 404 for files it does not have', async () => {
    const said: string[] = [];
    const host = new VolumeHost(
      {
        provider: (which) =>
          which === 'vol' ? { info: async () => i, chunk: async (_s, b) => new Uint16Array((b[1] - b[0]) * (b[3] - b[2])).fill(7) } : null,
        claim: () => 3,
      },
      { onError: (m) => said.push(m) },
    );
    const get = (path: string) => host.serve({ which: 'vol', id: fileVolumeAddress(ID, [null, 0.5, 0.5]), path });
    expect(JSON.parse(new TextDecoder().decode((await get('0/.zarray')).body))).toMatchObject({
      shape: [1500, 600, 3],
      chunks: [256, 256, 1],
      dtype: '<u2',
    });
    const c = await get('0/5/2/2'); // x 1280 to 1500, y 512 to 600
    expect([c.status, c.body.byteLength]).toEqual([200, 256 * 256 * 2]);
    const v = new Uint16Array(c.body);
    expect([v[0], v[219], v[220], v[87 * 256], v[88 * 256]]).toEqual([7, 7, 0, 7, 0]);
    expect([(await get('zarr.json')).status, (await get('0/0/0/9')).status]).toEqual([404, 404]);
    expect(said).toHaveLength(1); // the chunk outside, not the file Neuroglancer only looks for
  });
});

describe('addresses and the validator', () => {
  const ctx = (ids: string[]): SourceContext => ({
    site: 'https://h/a/',
    zarrIds: new Set(),
    fileIds: new Set(ids),
    models: new Set(),
    refKinds: new Set(),
  });
  const token = '1'.repeat(32);
  const ADDR = fileVolumeAddress(ID, [null, 0.5, 0.21]);
  const url = volumeSourceUrl('vol', ADDR, 'https://h/a/', token);
  it('are of the zarr form and carry the page token', () => {
    expect(url).toBe(`zarr://https://h/a/virtual/${token}/vol/${ADDR}/`);
    expect(volumeIdOf(url)).toEqual({ which: 'vol', id: ADDR, token });
    const other = hashWithPageToken(`#!{"s":"zarr://https://x/y/virtual/${'2'.repeat(32)}/vol/${ADDR}/"}`, 'https://h/a/', token);
    expect(other).toBe(`#!{"s":"${url}"}`);
  });
  it('carry the voxel size, so a corrected size is another address', () => {
    expect(ADDR).toBe(`${ID}.p_0.5_0.21`);
    expect(parseFileVolumeAddress(ADDR)).toEqual({ id: ID, voxel: [null, 0.5, 0.21] });
    expect(parseFileVolumeAddress(fileVolumeAddress(ID, [100, 1e-3, 3.25]))!.voxel).toEqual([100, 0.001, 3.25]);
    for (const x of [ID, `${ID}.1_1`, `${ID}.0_1_1`, `${ID}.1_1_1/..`, `${ID}.1e3_1_1`]) expect(parseFileVolumeAddress(x)).toBeNull();
  });
  it('an image that is not open here is refused, whoever names it', () => {
    expect(classifySource(url, ctx([ID]))).toEqual({ kind: 'file', id: ID, url });
    expect(classifySource(`zarr://https://evil.org/virtual/vol/${ADDR}/`, ctx([ID]))).toMatchObject({
      kind: 'file',
      url: `zarr://https://h/a/virtual/vol/${ADDR}/`,
    });
    expect(classifySource(url, ctx([]))).toMatchObject({ kind: 'refused' });
    expect(classifySource(url.replace(ID, 'fff'), ctx([ID]))).toMatchObject({ kind: 'refused' });
  });
  it('its shaders are those of the app', () => {
    for (const s of [fileShader(3, true), fileShader(1, false), fileShader(4, false)]) expect(isPresetShader('image', s)).toBe(true);
    expect(isPresetShader('image', fileShader(4, false) + 'x')).toBe(false);
  });
});
