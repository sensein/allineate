// Labels and brain regions over an image (issue #419): reading, outlines, what is said of them, and which file belongs to which image.
import { describe, expect, it } from 'vitest';
import { countText, inOrder, MOST } from '../src/warnings.js';
import {
  affineOf,
  findLabels,
  freeSurfer,
  imageOf,
  inSteps,
  inWords,
  labelPlace,
  LabelError,
  levelsAbove,
  matches,
  outlines,
  readChoice,
  readLabels,
  regionsOf,
  rowsOf,
  segmentationLayer,
  setFacts,
  UNCHECKED,
} from '../src/regions/index.js';

const enc = (x: unknown) => new TextEncoder().encode(JSON.stringify(x));
const um = (name: string) => ({ name, type: 'space', unit: 'micrometer' });
/** 300 times 5, then 724 times 2001, as uint16 by Blosc with zstd and bitshuffle (numcodecs) */
const BITS = 'AgGUAgAIAAAACAAASAAAABQAAAAwAAAAKLUv/WAABzUBAEj//wD/DwDw/wAJgJDaA1jwiv6BqfSBlQoBqoHpPaAGJBykdwpk';
interface Made {
  shape?: number[];
  chunk?: number[];
  codecs?: unknown[];
  type?: string;
  part?: Uint8Array;
  names?: unknown;
  steps?: unknown[];
}
/** a label image of one level and one part, under `at` */
function store(at: string, o: Made = {}): Record<string, Uint8Array> {
  const label = { colors: [{ 'label-value': 5, rgba: [255, 0, 16, 255] }], properties: o.names ?? [{ 'label-value': 5, name: 'five' }] };
  const steps = o.steps ?? [{ type: 'scale', scale: [20, 10] }, { type: 'translation', translation: [7, 5] }]; // prettier-ignore
  const datasets = [{ path: '0', coordinateTransformations: [{ type: 'sequence', transformations: steps }] }];
  const coordinateSystems = [{ name: 'image', axes: [um('y'), um('x')] }];
  return {
    [`${at}/zarr.json`]: enc({
      attributes: { ome: { version: '0.6', multiscales: [{ coordinateSystems, datasets }], 'image-label': label } },
    }),
    [`${at}/0/zarr.json`]: enc({
      zarr_format: 3,
      node_type: 'array',
      data_type: o.type ?? 'uint16',
      shape: o.shape ?? [32, 32],
      chunk_grid: { name: 'regular', configuration: { chunk_shape: o.chunk ?? [32, 32] } },
      chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
      fill_value: 0,
      codecs: o.codecs ?? [{ name: 'bytes', configuration: { endian: 'little' } }, { name: 'blosc' }],
    }),
    [`${at}/0/c/0/0`]: o.part ?? Uint8Array.from(Buffer.from(BITS, 'base64')),
  };
}
const url = 'https://a/z/';
const read = (files: Record<string, Uint8Array>) => async (u: string) => files[u.replace(url, '')] ?? null;
const holds = (...names: string[]) => ({
  'zarr.json': enc({ attributes: {} }),
  'labels/zarr.json': enc({ attributes: { ome: { labels: names } } }),
});
const one = (o: Made = {}) => readLabels({ url }, read({ ...holds('regions'), ...store('labels/regions', o) }));
const PLAIN = [{ name: 'bytes', configuration: { endian: 'little' } }];

describe('reading labels', () => {
  it('unpacks Blosc with bitshuffle, and knows size and place', async () => {
    const l = await one();
    expect([...l.values.subarray(298, 302)]).toEqual([5, 5, 2001, 2001]);
    expect(l.values.filter((v) => v === 5).length).toBe(300);
    expect(l).toMatchObject({ size: [1, 32, 32], um: [1, 20, 10], first: [0, 7, 5], flat: true });
    expect(l.named.get(5)).toEqual({ name: 'five', color: '#ff0010' });
  });
  it('takes the place from 0.6 (the space that the levels lead to) and from 0.5 and 0.4 in the same way', async () => {
    const files: Record<string, Uint8Array> = { ...holds('regions'), ...store('labels/regions') };
    const at = 'labels/regions/zarr.json';
    const put = async (version: string, image: object) => {
      files[at] = enc({ attributes: { ome: { version, multiscales: [image] } } });
      const { um: size, first } = await readLabels({ url }, read(files));
      return { size, first };
    };
    const transformations = [{ type: 'scale', scale: [20, 10] }, { type: 'translation', translation: [7, 5] }]; // prettier-ignore
    const steps = [{ type: 'sequence', input: { path: '0' }, output: { name: 'mine' }, transformations }];
    const wrong = { name: 'array', axes: [{ name: 'y' }, { name: 'x' }] };
    const right = { name: 'mine', axes: [um('y'), um('x')] };
    const want = { size: [1, 20, 10], first: [0, 7, 5] };
    expect(await put('0.6', { coordinateSystems: [wrong, right], datasets: [{ path: '0', coordinateTransformations: steps }] })).toEqual(
      want,
    );
    const old = { axes: [um('y'), um('x')], datasets: [{ path: '0', coordinateTransformations: transformations }] };
    for (const v of ['0.5', '0.4']) expect(await put(v, old)).toEqual(want);
  });
  it('takes a label image by its group and name, from a store of many sections', async () => {
    const other = { codecs: PLAIN, part: new Uint8Array(2048).fill(1) };
    const labels = enc({ attributes: { ome: { labels: ['regions', 'side'] } } });
    const at = 'sub-A/s1';
    const files = read({
      [`${at}/labels/zarr.json`]: labels,
      ...store(`${at}/labels/regions`),
      ...store(`${at}/labels/side`, other),
      ...store('sub-A/s2', other),
    });
    expect((await readLabels({ url, group: at }, files)).values[0]).toBe(5);
    expect((await readLabels({ url, group: at, label: 'side' }, files)).values[0]).toBe(257);
    expect((await readLabels({ url, group: 'sub-A/s2' }, files)).values[0]).toBe(257); // the group is the label image itself
    await expect(readLabels({ url, group: at, label: 'other' }, files)).rejects.toThrow(LabelError);
    await expect(readLabels({ url, group: '../x' }, files)).rejects.toThrow('not valid');
  });
  it('a part that is not stored is background', async () => {
    const files: Record<string, Uint8Array> = { ...holds('regions'), ...store('labels/regions') };
    delete files['labels/regions/0/c/0/0'];
    expect((await readLabels({ url }, read(files))).values.every((v) => v === 0)).toBe(true);
  });
  it('refuses what is too large or not what it says, before it makes room', async () => {
    await expect(one({ shape: [1e6, 1e6], chunk: [1e6, 1e6] })).rejects.toThrow('too large');
    await expect(one({ chunk: [1e6, 1e6] })).rejects.toThrow('too many or too large');
    await expect(one({ shape: [5000, 5000], chunk: [1, 1] })).rejects.toThrow('too many or too large');
    await expect(one({ chunk: [16, 32] })).rejects.toThrow('another size');
    await expect(one({ part: new Uint8Array(8) })).rejects.toThrow(LabelError);
    await expect(one({ type: 'float32' })).rejects.toThrow(LabelError);
    await expect(one({ shape: [-1, 32] })).rejects.toThrow(LabelError);
    await expect(one({ codecs: [...PLAIN, { name: 'x' }] })).rejects.toThrow(LabelError);
    await expect(one({ steps: [{ type: 'affine', affine: [] }] })).rejects.toThrow(LabelError);
    await expect(one({ steps: [{ type: 'scale', scale: [0, 1] }] })).rejects.toThrow(LabelError);
    const up = read({ ...holds('../../other'), ...store('labels/regions') });
    await expect(readLabels({ url }, up)).rejects.toThrow(LabelError);
  });
  it('names are cut, and odd ones do no harm', async () => {
    const long = { 'label-value': 5, name: 'x'.repeat(5000) };
    const l = await one({ names: [long, { 'label-value': -1, name: 'no' }, null, { 'label-value': 7, name: {} }] });
    expect(l.named.get(5)!.name.length).toBeLessThan(200);
    expect([...l.named.keys()]).toEqual([5, 7]);
  });
});

describe('the areas as a layer of the viewer', () => {
  it('place and colors in the state, for 0.6; up to 0.5 the viewer adds the place itself', async () => {
    const l = await one();
    const regions = regionsOf(l.named, {}, [], []);
    regions.set(9, { ...regions.get(5)!, id: 9, none: true });
    const s = segmentationLayer(l, regions, 'HOMBA', [2, 2.5], 0.3);
    expect(s).toMatchObject({
      type: 'segmentation',
      name: 'regions: HOMBA',
      selectedAlpha: 0.3,
      segments: ['5'],
      segmentColors: { 5: '#ff0010' },
    });
    const at = (x: typeof s) => (x.source as { url: string; transform: { matrix: number[][] } }).transform.matrix.map((r) => r[2]);
    expect((s.source as { url: string }).url).toBe('zarr://https://a/z/labels/regions/');
    expect([at(s), at(segmentationLayer({ ...l, old: true }, regions, 'HOMBA', [2, 2.5], 0.3))]).toEqual([[3.5, 2], [0, 0]]); // prettier-ignore
  });
});

describe('outlines', () => {
  it('follow a region with a hole, and give its area', () => {
    const v = Uint8Array.from([1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 2]);
    const [a, b] = outlines(v, 4, 3);
    expect([a!.id, a!.area, a!.rings.length]).toEqual([1, 8, 2]);
    expect([b!.id, b!.area, b!.rings.length]).toEqual([2, 1, 1]);
    const xs = [...b!.rings[0]!].filter((_, i) => i % 2 === 0);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([3, 4]);
  });
  it('take the plane that is asked for', () => {
    expect(outlines(Uint8Array.from([1, 1, 0, 3]), 2, 1, 2).map((r) => r.id)).toEqual([3]);
  });
});

it('a long side of a border gets places on the way, so that it can bend', () => {
  expect(inSteps([0, 0, 10, 0, 10, 2, 0, 2], 5)).toEqual([0, 0, 5, 0, 10, 0, 10, 2, 5, 2, 0, 2]);
});

describe('the list of warnings', () => {
  it("a file adds to it, below the page's own, and cannot take one away", () => {
    const flood = Array.from({ length: 50 }, (_, i) => ({ text: i ? `${i} ${'x'.repeat(5000)}` : UNCHECKED, file: true }));
    const all = inOrder([[...flood, { text: UNCHECKED }], [], [{ text: 'dark' }]]);
    expect(all.slice(0, 2)).toEqual([{ text: UNCHECKED }, { text: 'dark' }]);
    expect(all.length).toBe(2 + MOST.files + 1);
    expect(all.at(-1)!.text).toBe('and 42 more');
    expect(all.every((w) => w.text.length <= MOST.signs + 1)).toBe(true);
    expect([countText(1), countText(2)]).toEqual(['1 warning', '2 warnings']);
  });
});

describe('what is said of them', () => {
  it('unchecked, unless the file says that a person checked it', () => {
    for (const s of [null, {}, [], { checked_by_person: 'yes' }, { CheckedByPerson: 1 }]) expect(setFacts(s).status).toBe(UNCHECKED);
    // a file that says so is quoted, and our own sentence stays
    expect(setFacts({ checked_by_person: true }).status).toBe(`${UNCHECKED} The file says it was checked by a person.`);
    expect(setFacts({ CheckedByPerson: true, checked_by: 'A. B.' }).status).toBe(`${UNCHECKED} The file says it was checked by A. B.`);
  });
  it('strips that lie elsewhere, a slab that moved, and known problems are warnings', () => {
    const { warn, beside, photo } = setFacts({
      known_problems: ['The temporal lobe is off.'],
      over_the_strips: { strips_with_missing_images_that_lie_elsewhere_mm: { 3: 0.4, 7: 12, 8: 'not known' } },
      place_in_the_MRI: { state: 'moved', moved_median_mm: 0.38 },
    });
    expect(warn[0]).toMatchObject({ file: false });
    expect(warn[0]!.text).toContain('3 (0.4 mm), 7 (12 mm), 8 (distance not known)');
    expect(warn[1]).toEqual({ text: 'The temporal lobe is off.', file: true });
    expect(beside).toContain('0.4 mm');
    expect(photo).toMatch(/^Over the photo beside the slab, .*0\.4 mm/);
  });
  it('regions that the file says not to use are a warning, by name', () => {
    const regions = { 2005: 'ctx-rh-cuneus', 254: 'CC_Mid_Anterior' };
    expect(setFacts({ do_not_use: { regions, why: 'four variants differ' } }).warn).toEqual([
      { text: 'Do not use these regions: CC Mid Anterior, cuneus. Four variants differ.', file: true },
    ]);
  });
  it('strips without images of one stain are said for that stain', () => {
    const strips = { 'YO strip 3': 0.3, 'YO strip 4': 0.7, 'NN strip 2': 1 };
    const { warn } = setFacts({ over_the_strips: { strips_with_missing_images_that_lie_elsewhere_mm: strips } });
    expect(warn.map((w) => w.stain)).toEqual(['YO', 'NN']);
    expect(warn[0]!.text).toContain('YO strip 3 (0.3 mm), YO strip 4 (0.7 mm).');
  });
  it('names the template and the atlas, from the fields of the file', () => {
    const line = (x: object) => setFacts(x).from;
    const SpatialReference = 'bids:raw:derivatives/EPIC/sub-MITU01/ses-MRI/anat/sub-MITU01_ses-MRI_flip-2_VFA.ome.zarr';
    const Atlas = 'HOMBA basal ganglia on Mac25Rhesus (Allen Institute, 2025); names and ids from HOMBA for the other regions';
    expect(line({ Template: 'LINC macaque template (DANDI:001372)', Atlas })).toBe(
      'Template: LINC macaque template (DANDI:001372) · Atlas: HOMBA basal ganglia on Mac25Rhesus (Allen Institute, 2025)',
    );
    const Description = 'Named regions of the MRI of this brain (Desikan-Killiany), made by software.';
    expect(line({ SpatialReference, Description, made_with: { version: 'brainchop 1.2.3' } })).toBe(
      'From the MRI of this brain · Desikan-Killiany names by brainchop 1.2.3',
    );
    const layers = { source_label: { dandiset: 'DANDI:000026' }, what_the_labels_are: 'tissue and cortical layers' };
    expect(line({ SpatialReference, ...layers, how_the_source_was_made: 'Not documented. It is only named.' })).toBe(
      'From the MRI of this brain · layer labels of DANDI:000026 (how they were made is not documented)',
    );
    expect(line({})).toBe('Template not stated · atlas not stated');
  });
  it('names of FreeSurfer in words', () => {
    const joined = [
      'caudalanteriorcingulate',
      'lateralorbitofrontal',
      'parsorbitalis',
      'rostralmiddlefrontal',
      'frontalpole',
      'isthmuscingulate',
    ];
    const words = [
      'caudal anterior cingulate',
      'lateral orbitofrontal',
      'pars orbitalis',
      'rostral middle frontal',
      'frontal pole',
      'isthmus cingulate',
    ];
    expect(joined.map(inWords)).toEqual(words);
    for (const n of ['precuneus', 'insula', 'parahippocampal', 'paracentral', 'x'.repeat(200)]) expect(inWords(n)).toBe(n);
  });
  it('a stain tells nothing about the fit when labels at a wrong place lie hardly further from its border', () => {
    const q = (median_mm: number, wrong: number) => ({ median_mm, labels_moved_8_mm: { median_mm: wrong } });
    const fit = { YO: q(1.52, 1.62), NN: q(0.34, 1.72), LEC: q(0.9, 1), X: { median_mm: 3 } };
    const { blind } = setFacts({ border_fit: { after_the_bend: fit } });
    expect(blind.map((b) => b.stain)).toEqual(['YO']);
    expect(blind[0]!.text).toContain('1.52 mm from its border, and 1.62 mm when put at a wrong place');
  });
  it('a region that should not be used stays in the list, with the reason', () => {
    const color = '#ffffff';
    const named = new Map([17, 5].map((k) => [k, { name: k === 17 ? 'Left-Hippocampus' : 'not assigned', color }]));
    const r = regionsOf(named, { do_not_use: { regions: { 17: 'x' }, why: 'It is not there.' } }, [], []);
    expect(r.get(17)).toMatchObject({ name: 'Hippocampus', above: ['left hemisphere'], unused: 'It is not there.', none: false });
    expect(r.get(5)!.none).toBe(true);
  });
  it('levels above: from the terms, also when they go in a circle', () => {
    const rows = [
      ['1', 'brain', '', [], -1],
      ['2', 'putamen', '', [], 0],
      ['3', 'a', '', [], 2],
    ];
    const terms = [{ prefix: 'HOMBA', terms: rows }] as never;
    expect(levelsAbove(terms, 'HOMBA:2')).toEqual(['brain']);
    expect(levelsAbove(terms, 'HOMBA:3').length).toBeLessThan(20);
    expect(levelsAbove(terms, 'X:1')).toEqual([]);
    expect(freeSurfer('ctx-rh-insula')).toEqual({ name: 'insula', above: ['cerebral cortex', 'right hemisphere'] });
  });
  it('a table: n/a is nothing', () => {
    expect(rowsOf('index\tname\tuberon_id\r\n1\tputamen\tn/a\n')).toEqual([{ index: '1', name: 'putamen' }]);
  });
});

describe('which labels belong to an image', () => {
  const place = {
    dandiset: '001762',
    version: 'draft',
    files: ['derivatives/atlas/*_seg-HOMBA_dseg.ome.zarr', 'derivatives/atlas/*_dseg.ome.zarr'],
  };
  const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
  const at = (s: string) => `derivatives/atlas/sub-A/micr/sub-A_sample-c1_${s}`;
  const paths = [at('acq-DF_seg-CHARMSARM_dseg'), at('acq-DF_seg-HOMBA_dseg'), at('acq-BF_seg-HOMBA_dseg')];
  const results = paths.flatMap((path, i) => [
    { path: `${path}.ome.zarr`, zarr: id(2 * i), blob: null },
    { path: `${path}.json`, zarr: null, blob: id(2 * i + 1) },
  ]);
  const asked: string[] = [];
  const get = async (u: string) => {
    asked.push(u);
    if (u.includes('/assets/')) return { results };
    return { Sources: [`bids::rawbids/sub-A/micr/sub-A_sample-c1_${u.includes(id(5)) ? 'BF' : 'DF'}.ome.zarr`] };
  };
  it('those that name it, in the order of the dataset', async () => {
    const image = imageOf('rawbids/sub-A/micr/sub-A_sample-c1_DF.ome.zarr')!;
    const sets = await findLabels(place, image, get);
    expect(sets.map((s) => s.key)).toEqual(['HOMBA', 'CHARMSARM']);
    expect(sets[0]!.table).toBe('derivatives/atlas/seg-HOMBA_dseg.tsv');
  });
  it('of a store with all samples: by known paths, with the facts that are the same for all and those of the sample', async () => {
    const path = 'derivatives/labels/sub-M/micr/sub-M_desc-labels_SPIM.ome.zarr';
    const slabs = [{ sample: '3', session: 's1', path: '../../elsewhere', labels: ['layers', 'regions', 'certainty', 'odd'] }];
    const files: Record<string, unknown> = {
      '': { hemisphere: 'sample-hemisphere', slabs, same_for_all_slabs: { regions: { do_not_use: { regions: { 5: 'x' } } } } },
      'sample-3_ses-s1/': { over_the_strips: 'odd', known_problems: ['of the slab'] },
      'sample-3_ses-s1/labels/regions/': { checked_by_person: false },
      'sample-3_ses-s1/labels/layers/': {},
    };
    const seen: string[] = [];
    const from = async (u: string) => {
      if (u.includes('/assets/')) return { results: [{ path, zarr: id(9), blob: null }] };
      seen.push(u.split(`${id(9)}/`)[1]!);
      return { attributes: { allineate: files[seen.at(-1)!.replace('zarr.json', '')] } };
    };
    const at = { dandiset: '000108', version: 'draft', store: 'derivatives/*_desc-labels_SPIM.ome.zarr' };
    const sets = await findLabels(at, { sub: 'M', session: 's1', sample: '3' }, from);
    expect(sets.map((s) => [s.label, s.group, s.certain?.label])).toEqual(
      ['regions', 'layers'].map((l) => [l, 'sample-3_ses-s1', 'certainty']),
    );
    expect(sets.map((s) => s.mri?.group + '/' + s.mri?.label)).toEqual(['sample-hemisphere/regions', 'sample-hemisphere/layers']);
    expect(sets[0]!.side).toMatchObject({ do_not_use: { regions: { 5: 'x' } }, known_problems: ['of the slab'], checked_by_person: false });
    expect(seen.length).toBe(4);
    expect(seen.join()).not.toContain('..');
    expect(await findLabels(at, { sub: 'M', session: 's2', sample: '3' }, from)).toEqual([]);
  });
  it('of a whole brain: only the sets that name the image on screen as the one they lie on', async () => {
    const mri = 'derivatives/x/sub-M/ses-MRI/anat/sub-M_ses-MRI_VFA.ome.zarr';
    const files: Record<string, unknown> = {
      '': { allineate: { hemisphere: 'sample-hemisphere', slabs: [], same_for_all_slabs: { regions: { license: 'x' } } } },
      'sample-hemisphere/labels/': { ome: { labels: ['more', 'layers', 'regions', 'odd', '../up'] } },
      'sample-hemisphere/labels/regions/': { allineate: { SpatialReference: `bids:raw:${mri}`, status: 'made' } },
      'sample-hemisphere/labels/layers/': { allineate: { SpatialReference: mri } },
      'sample-hemisphere/labels/more/': { allineate: { SpatialReference: 'bids:raw:sub-M/other.ome.zarr' } },
    };
    const from = async (u: string) => {
      if (u.includes('/assets/'))
        return { results: [{ path: 'derivatives/labels/sub-M/micr/sub-M_desc-labels_SPIM.ome.zarr', zarr: id(9), blob: null }] };
      expect(u).not.toContain('..');
      return { attributes: files[u.split(`${id(9)}/`)[1]!.replace('zarr.json', '')] ?? {} };
    };
    const at = { dandiset: '000108', version: 'draft', store: 'derivatives/*_desc-labels_SPIM.ome.zarr' };
    const sets = await findLabels(at, imageOf(mri)!, from);
    expect(sets.map((s) => [s.key, s.group, s.volume])).toEqual(['regions', 'layers'].map((l) => [l, 'sample-hemisphere', true]));
    expect(sets[0]!.side).toMatchObject({ license: 'x', status: 'made' });
    expect(await findLabels(at, imageOf('derivatives/x/sub-M/anat/sub-M_T2w.ome.zarr')!, from)).toEqual([]);
    // one label file for each image: they are found by the sample in the name
    expect(await findLabels(place, imageOf(mri)!, from)).toEqual([]);
  });
  describe('of a store that lists its samples with their images', () => {
    const path = 'derivatives/labels/sub-M/micr/sub-M_desc-labels_dseg.ome.zarr';
    const raw = (stain: string) => `rawbids/sub-M/micr/sub-M_sample-c1_stain-${stain}.ome.zarr`;
    const images = [
      { path: `bids:raw:${raw('DF').slice(8)}`, space: 'section' },
      { path: `bids:raw:${raw('BF').slice(8)}`, space: 'bright field' },
      { path: `bids:raw:${raw('odd').slice(8)}`, space: 'nowhere' },
    ];
    const samples = [
      { path: '../x', images: [{ path: `bids:raw:${raw('bad').slice(8)}`, space: 'section' }], labels: ['ARM'] },
      { path: 'sample-c1', images, labels: ['D99', 'certainty-ARM', 'ARM', 'a/b', '..'], order_group: 'N1/2' },
    ];
    const step = { type: 'affine', input: { name: 'section' }, output: { name: 'bright field' }, affine: [[1, 0, 50], [0, 1, 100]] }; // prettier-ignore
    const files: Record<string, unknown> = {
      '': {
        allineate: {
          opens_first: 'ARM',
          template: { name: 'T', version: '3' },
          label_sets: { ARM: { title: 'CHARM', version: '2' }, D99: { title: 'D99 v2', version: '2.0' } },
          order_groups: { 'N1/2': { series: 'Nissl', sections: [1, 2], text: 'Another order.' } },
          samples,
        },
      },
      'sample-c1/': {
        allineate: { depth_by_number_mm: 1, depth_by_images_mm: 2.5 },
        ome: { scene: { coordinateTransformations: [step] } },
      },
      'sample-c1/labels/ARM/': { allineate: { template: 'T', atlas: 'CHARM', checked_by_person: false } },
      'sample-c1/labels/D99/': {},
    };
    const seen: string[] = [];
    const from = async (u: string) => {
      if (u.includes('/assets/')) return { results: [{ path, zarr: id(9), blob: null }] };
      seen.push(u.split(`${id(9)}/`)[1]!.replace('zarr.json', ''));
      return { attributes: files[seen.at(-1)!] };
    };
    const store = { ...place, store: 'derivatives/labels/*_desc-labels_dseg.ome.zarr' };
    const of = (stain: string) => findLabels(store, imageOf(raw(stain))!, from);
    it('one set for each atlas, the first one that the file wants, and how sure they are at the end', async () => {
      const sets = await of('DF');
      expect(sets.map((s) => [s.key, s.name, s.label])).toEqual([
        ['ARM', 'CHARM', 'ARM'],
        ['D99', 'D99 v2', 'D99'],
        ['certaintyARM', 'How sure: CHARM', 'certainty-ARM'],
      ]);
      expect(sets[0]).toMatchObject({ table: 'derivatives/labels/seg-ARM_dseg.tsv', certain: { label: 'certainty-ARM', words: true } });
      expect(sets[0]!.toImage).toBeUndefined();
      expect(sets[1]!.certain).toBeUndefined();
      const { from: line, warn } = setFacts(sets[0]!.side);
      expect(line).toBe('Template: T (3) · Atlas: CHARM (2)');
      expect(warn[0]!.text).toMatch(/^The order of Nissl sections 1 and 2 is in question\. .* by 1\.5 mm\./);
    });
    it('another picture of the section gets its place from the file; without a place nothing is drawn', async () => {
      expect((await of('BF'))[0]!.toImage).toEqual([[1, 0, 50], [0, 1, 100]]); // prettier-ignore
      expect(await of('odd')).toEqual([]);
    });
    it('an image that is not listed has none, and an odd path is never asked for', async () => {
      seen.length = 0;
      expect(await of('other')).toEqual([]);
      expect(await of('bad')).toEqual([]);
      expect(seen).toEqual(['', '']);
    });
    it('the old files are read only while there is no store', async () => {
      const both = async (u: string) => (u.includes('desc-labels') ? { results: [] } : get(u));
      const sets = await findLabels(store, imageOf('rawbids/sub-A/micr/sub-A_sample-c1_DF.ome.zarr')!, both);
      expect(sets.map((s) => s.key)).toEqual(['HOMBA', 'CHARMSARM']);
    });
    it('a place is a turn, a shift and a small change of size', () => {
      expect(affineOf([[0, -1, 5], [1, 0, 5]])).not.toBeNull(); // prettier-ignore
      const odd = [null, [[1, 0, 0]], [[9, 0, 0], [0, 9, 0]], [[1, 0, NaN], [0, 1, 0]], [[1, 1, 0], [1, 1, 0]]]; // prettier-ignore
      for (const x of odd) expect(affineOf(x)).toBeNull();
    });
  });
  it('a name that is no name of a sample is never asked for', async () => {
    asked.length = 0;
    expect(await findLabels(place, { sub: 'A*', sample: '../x' }, get)).toEqual([]);
    expect(asked).toEqual([]);
    expect(imageOf('a/b.tif')).toBeNull();
  });
  it('patterns, and the place of labels in the list of datasets', () => {
    expect(matches('derivatives/labels/a_Regions_SPIM.ome.zarr', 'derivatives/labels/*Regions_SPIM.ome.zarr')).toBe(true);
    expect(matches('x/derivatives/labels/a', 'derivatives/*')).toBe(false);
    expect(matches('ab', 'ab*b')).toBe(false);
    expect(labelPlace({ datasets: [{ id: '1', features: { labels: place } }] }, '1')).toEqual(place);
    expect(labelPlace({ datasets: [{ id: '1', features: { tiles: {}, labels: place } }] }, null)).toEqual(place);
    expect(labelPlace(null, '1')).toBeNull();
  });
});

describe('the choice in a link', () => {
  it('keeps what is known, and drops the rest', () => {
    expect(readChoice({ on: true, set: 'HOMBA', fill: true, alpha: 40, more: 1 })).toEqual({
      on: true,
      set: 'HOMBA',
      fill: true,
      alpha: 40,
    });
    expect(readChoice({ on: true, set: '<b>', alpha: 1e9 })).toEqual({ on: true });
    for (const x of [null, 1, [], { on: 'yes' }]) expect(readChoice(x)).toBeNull();
  });
});
