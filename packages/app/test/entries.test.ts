// The files of datasets/collections: the form of a dataset and of an entry (entries.ts), and the files that the site ships.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dandisetOf, differsFromName, factsIn, isOpen, parseEntries, parseIndex } from '../src/entries.js';
import { gapsOf, sectionsOf } from '../src/arrange.js';
import { rowsOf, type Row } from '../src/modes/places.js';
import {
  BUILT_IN,
  canOpen,
  filterSamples,
  openStain,
  parseCatalog,
  parsePositions,
  PHOTO,
  samplesOf,
  slabsOfEntries,
  STAIN_WORDS,
} from '../src/modes/catalog.js';

const A = '11111111-0000-4000-8000-111111111111';
const NG = 'https://neuroglancer-demo.appspot.com/#!%7B%7D';
const entry = (o: Record<string, unknown> = {}) => ({
  id: 'e1',
  path: 'sub-M1/a.ome.zarr',
  props: { subject: 'M1' },
  facts: { section: 12, contrast: 'Nissl', position: 4800, from: 'measured' },
  open: { assets: [{ asset: A }] },
  ...o,
});
const file = (...entries: unknown[]) => ({ v: 1, dataset: '001278', version: '0.1.2', entries });
const read = (...e: unknown[]) => parseEntries(file(...e), '001278');

describe('index.json', () => {
  it('takes datasets with a file of entries; other fields and lines without entries are left alone', () => {
    const j = {
      v: 1,
      front: { x: 1 },
      datasets: [
        { id: '001278', name: 'Macaque', entries: '001278.json', license: 'CC-BY-4.0', citation: 'A (2026).\nB', front: {} },
        { id: '000108', name: 'built in, without entries' },
        { id: '001278', entries: 'twice.json' },
        { id: '000001', entries: '../secret.json' },
        { id: 'x', entries: 'x.json' },
      ],
    };
    expect(parseIndex(j)).toEqual([
      { id: '001278', name: 'Macaque', entries: '001278.json', license: 'CC-BY-4.0', citations: ['A (2026). B'] },
      { id: '000108', name: 'built in, without entries', entries: '', license: '', citations: [] },
    ]);
    expect([null, { v: 2, datasets: j.datasets }, 'x'].map((x) => parseIndex(x).length)).toEqual([0, 0, 0]);
  });
});

describe('citations', () => {
  it('names every dataset the images come from, also as the front page writes it, each once', () => {
    const d = { id: '000026', entries: '000026.json', citation: 'MRI', cite_also: ['Slabs', 7], front: { cite_also: ['Slabs', 'More'] } };
    expect(parseIndex({ v: 1, datasets: [d] })[0]!.citations).toEqual(['MRI', 'Slabs', '7', 'More']);
  });
});

describe('two datasets of the site in one dandiset', () => {
  const two = { id: '000108-mri', name: 'Slabs on MRI', entries: '000108-mri.json', front: { view: { v: 1 } } };
  it('are told apart by a word behind the number', () => {
    const l = parseIndex({
      v: 1,
      datasets: [{ ...two, id: '000108', front: undefined }, two, { ...two, id: '000108-' }, { ...two, id: '0108-mri' }],
    });
    expect(l.map((x) => [x.id, dandisetOf(x.id), x.view])).toEqual([
      ['000108', '000108', undefined],
      ['000108-mri', '000108', { v: 1 }],
    ]);
  });
  it('an image is looked for in the dandiset, not in the id; it can open as the card shows it', () => {
    const asset = '00000000-0000-4000-8000-000000000001';
    const e = { id: 'a', path: 'a/b.ome.zarr', props: { subject: 'M1', sample: 's' }, open: { assets: [{ asset }], asCard: true } };
    const [one] = parseEntries({ v: 1, dataset: '000108-mri', entries: [e] }, '000108-mri').entries;
    expect(one!.open).toEqual({ assets: [{ asset, dandiset: '000108', version: 'draft', path: 'a/b.ome.zarr' }], asCard: true });
  });
  it('an entry that opens as the card has the images of the card', () => {
    const list = JSON.parse(readFileSync(new URL('../../../datasets/collections/index.json', import.meta.url), 'utf8')) as {
      datasets: {
        id: string;
        entries?: string;
        front: { view?: { ui: { image: { files: { path: string }[]; beside?: { path: string }[] } } } };
      }[];
    };
    let n = 0;
    for (const d of list.datasets.filter((x) => x.entries)) {
      const file = JSON.parse(readFileSync(new URL(`../../../datasets/collections/${d.entries!}`, import.meta.url), 'utf8')) as unknown;
      for (const e of parseEntries(file, d.id).entries) {
        if (!('assets' in e.open) || !e.open.asCard) continue;
        n++;
        const { files, beside = [] } = d.front.view!.ui.image;
        expect(e.open.assets.map((a) => a.path)).toEqual([...files, ...beside].map((a) => a.path));
      }
    }
    expect(n).toBe(2); // the slabs in the MRI, and the sections in the template
  });
});

/** other words for a stain that the lists may use, by the word in the file name: written down on purpose */
const SAME = STAIN_WORDS;
describe('what an entry says, against its file name', () => {
  const path = 'sub-M1/micr/sub-M1_sample-s1_stain-Nissl_BF.png';
  const one = (facts: Record<string, unknown>, p = path) => differsFromName(read(entry({ path: p, facts })).entries[0]!, SAME);
  it('finds another stain or section', () => {
    expect(one({ section: '1', contrast: 'nissl' })).toEqual([]);
    expect(one({ section: '77', contrast: 'DAPI' })).toEqual(['contrast DAPI, file Nissl', 'section 77, file 1']);
    expect(one({})).toEqual([]);
    expect(one({ contrast: 'NeuN' }, 'sub-A_sample-hemisphere_stain-NN_SPIM.ome.zarr')).toEqual([]);
    expect(one({ contrast: 'nuclei' }, 'sub-A_sample-hemisphere_stain-NN_SPIM.ome.zarr')).toEqual(['contrast nuclei, file NN']);
  });
});

describe('a tracer in bright and dark field', () => {
  it('may be told apart by the end of the file name, and by nothing else', () => {
    const one = (contrast: string) =>
      differsFromName(read(entry({ path: 'sub-A_sample-c1s2_stain-FS_DF.ome.zarr', facts: { section: 'c1s2', contrast } })).entries[0]!);
    expect([one('DF'), one('FS'), one('BF')]).toEqual([[], [], ['contrast BF, file FS']]);
  });
});
describe('what a list says about an image of the archive', () => {
  it('goes by the asset, then by the path; a stack says nothing about its images', () => {
    const B = A.replace(/1/g, '2');
    const facts = factsIn(read(entry(), entry({ id: 's', path: 'stack', open: { assets: [{ asset: B }, { asset: A }] } })).entries);
    const nissl = { section: '12', contrast: 'Nissl', position: 4800, from: 'measured' };
    expect([facts({ id: A, path: 'x' }), facts({ id: B, path: 'sub-M1/a.ome.zarr' })]).toEqual([nissl, nissl]);
    expect([facts({ id: B, path: 'x' }), facts({ id: B, path: 'stack' })]).toEqual([undefined, undefined]);
    // another dandiset can have a file at the same path
    const at = (dandiset: string) => facts({ id: B, path: 'sub-M1/a.ome.zarr', dandiset });
    expect([at('001278'), at('000999'), at('none')]).toEqual([nissl, undefined, undefined]);
  });
});

describe('entries', () => {
  it('reads an entry; dandiset and version of an asset are those of the file unless it names its own', () => {
    const { entries, dropped } = read(entry(), entry({ id: 'e2', open: { assets: [{ asset: A, dandiset: '000108', version: 'draft' }] } }));
    expect(dropped).toBe(0);
    expect(entries[0]).toMatchObject({
      sample: '12',
      facts: { section: '12', contrast: 'Nissl', position: 4800, from: 'measured' },
      open: { assets: [{ asset: A, dandiset: '001278', version: '0.1.2', path: 'sub-M1/a.ome.zarr' }] },
    });
    expect(entries[1]!.open).toEqual({ assets: [{ asset: A, dandiset: '000108', version: 'draft', path: 'sub-M1/a.ome.zarr' }] });
  });
  it('is the open image by the asset or the path, plane by plane', () => {
    const B = A.replace(/1/g, '2');
    const e = read(
      entry(),
      entry({
        id: 's',
        open: {
          assets: [
            { asset: A, path: 'a' },
            { asset: B, path: '../b' },
          ],
        },
      }),
    ).entries;
    const at = (asset: string, path: string) => ({ asset, path });
    expect([isOpen(e[0], [at(A, 'moved')]), isOpen(e[0], [at(B, 'sub-M1/a.ome.zarr')]), isOpen(e[0], [at(B, 'x')])]).toEqual([
      true,
      true,
      false,
    ]);
    expect([isOpen(e[1], [at(B, 'a'), at(B, 'b')]), isOpen(e[1], [at(B, 'b'), at(A, 'a')]), isOpen(e[1], [at(A, 'a')])]).toEqual([
      true,
      false,
      false,
    ]);
    expect(isOpen(undefined, [])).toBe(false);
  });
  it('drops what does not check out, and counts it', () => {
    const bad = [
      entry({ id: '' }),
      entry({ props: {} }),
      entry({ id: 'b', open: { assets: [] } }),
      entry({ id: 'c', open: { assets: [{ asset: 'no id' }] } }),
      entry({ id: 'd', open: { neuroglancer: 'https://example.org/#!' } }),
      entry({ id: 'e', open: { neuroglancer: 'javascript:alert(1)' } }),
      entry({ id: 'f', open: { neuroglancer: 'https://neuroglancer-demo.appspot.com.example.org/#!' } }),
      entry({ id: 'g', open: { neuroglancer: 'https://neuroglancer-demo.appspot.com@example.org/#!' } }),
      entry({ id: 'h', open: { neuroglancer: 'http://neuroglancer-demo.appspot.com/#!' } }),
      'text',
    ];
    expect(read(entry(), entry(), ...bad)).toMatchObject({ entries: [{ id: 'e1' }], dropped: bad.length + 1 });
    expect(read(entry({ thumb: '../x.jpg' })).entries[0]!.thumb).toBeNull();
    expect(read(entry({ thumb: '001278/12.jpg' })).entries[0]!.thumb).toBe('001278/12.jpg');
    expect(() => parseEntries(file(), '000026')).toThrow(/not in the form/);
  });
  it('one card for the stains of a sample; the page prefers what it can open; equal names in two datasets stay apart', () => {
    const { entries } = read(
      entry({ facts: { section: '12', contrast: 'DAPI' }, open: { neuroglancer: NG, why: 'Too large.' } }),
      entry({ id: 'e2' }),
      entry({ id: 'e3', props: { subject: 'M1', sample: 'block zoom1' }, facts: {} }),
    );
    const own = samplesOf([...slabsOfEntries(entries), ...slabsOfEntries(entries.map((e) => ({ ...e, dataset: '000026' })))]);
    expect(own.map((s) => [s.key, s.stains.length])).toEqual([
      ['000026:M1/12', 2],
      ['000026:M1/block zoom1', 1],
      ['001278:M1/12', 2],
      ['001278:M1/block zoom1', 1],
    ]);
    expect(own[0]!.stains.map(canOpen)).toEqual([false, true]);
    expect([openStain(own[0]!).stain, openStain(own[0]!, 'DAPI').stain]).toEqual(['Nissl', 'Nissl']);
  });
});

describe('the same stain under several words', () => {
  it('stands under one name when the file name has it; other files keep their word', () => {
    const of = (contrast: string, path: string) => slabsOfEntries(read(entry({ facts: { contrast }, path })).entries)[0]!.stain;
    expect(of('NeuN', 'a_stain-NN_SPIM.ome.zarr')).toBe('NN');
    expect(of('nuclei', 'a_stain-YO_SPIM.ome.zarr')).toBe('YO');
    expect(of('nuclei', 'a_stain-DAPI_SPIM.ome.zarr')).toBe('nuclei');
    expect(of('nuclei', 'a.ome.zarr')).toBe('nuclei');
  });
  it('a photo joins the slabs of its sample, and opens only when it is asked for', () => {
    const photo = parseEntries(
      { ...file(entry({ facts: { contrast: 'photo' }, props: { subject: 'M1', sample: '9' } })), dataset: '000108' },
      '000108',
    );
    const slab = {
      sub: 'M1',
      sample: '9',
      stain: 'ZZ',
      sessions: [],
      strips: 1,
      bytes: 1,
      sidecar: null,
      voxel: null,
      region: null,
      broken: [],
    };
    const [s, ...more] = samplesOf([...slabsOfEntries(photo.entries), slab]);
    expect([more.length, s!.stains.map((x) => x.stain), openStain(s!).stain, openStain(s!, 'photo').stain]).toEqual([
      0,
      ['ZZ', 'photo'],
      'ZZ',
      'photo',
    ]);
  });
  it('search finds the name of an entry', () => {
    const all = samplesOf(slabsOfEntries(read(entry({ name: 'Left temporal lobe' })).entries));
    expect([filterSamples(all, { text: 'temporal' }).length, filterSamples(all, { text: 'frontal' }).length]).toEqual([1, 0]);
  });
});

describe('the files of the site', () => {
  const dir = new URL('../../../datasets/collections/', import.meta.url);
  const json = (f: string): unknown => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
  it('the photos of the slabs: one per sample, with a picture, and a note for the six whose slab shows another section', () => {
    const { entries, dropped } = parseEntries(json(BUILT_IN.entries), BUILT_IN.id);
    expect([entries.length, dropped, new Set(entries.map((e) => e.sample)).size]).toEqual([107, 0, 107]);
    expect(entries.every((e) => e.facts.contrast === PHOTO && e.thumb !== null && existsSync(new URL(e.thumb, dir)))).toBe(true);
    expect(
      entries.flatMap((e) => [...differsFromName(e, SAME), ...('assets' in e.open && e.open.assets[0]!.asset === e.id ? [] : [e.id])]),
    ).toEqual([]);
    expect(entries.filter((e) => e.note).map((e) => e.sample)).toEqual(['57', '81', '150', '151', '165', '166']);
    const at = (s: string) => entries.find((e) => e.sample === s)!.facts.position!;
    expect([at('50') < at('57'), at('53') < at('57'), at('57') < at('59'), at('150') < at('151')]).toEqual([true, true, true, true]);
  });
  it('photos do not move the slabs: the real lists of the built-in dataset', () => {
    const at = (f: string): unknown => JSON.parse(readFileSync(new URL(`../../../packages/app/site/${f}`, import.meta.url), 'utf8'));
    const slabs = parseCatalog(at('catalog.json')).slabs;
    const photos = slabsOfEntries(parseEntries(json(BUILT_IN.entries), BUILT_IN.id).entries);
    const places = parsePositions(at('positions.json'));
    const [alone, both] = [rowsOf(samplesOf(slabs), places), rowsOf(samplesOf([...slabs, ...photos]), places)];
    const order = (l: Row[]) => sectionsOf(l.filter((x) => x.s.sub === 'MITU01')).map((x) => x.section!);
    const gaps = (l: Row[]) => [...gapsOf(sectionsOf(l))];
    expect(order(both.slabs)).toEqual(order(alone.slabs));
    expect(gaps(both.slabs)).toEqual(gaps(alone.slabs));
    const part = (l: string[], ...of: string[]) => l.filter((x) => of.includes(x));
    expect(part(order(both.slabs), '150', '150R2', '151', '152')).toEqual(['151', '150', '150R2', '152']);
    expect(part(order(both.slabs), '165', '166', '167')).toEqual(['166', '165', '167']);
    expect(both.photos.length).toBe(107);
    expect(part(order(both.photos), '53', '57', '59', '150', '151', '152', '165', '166', '167')).toEqual([
      '53',
      '57',
      '59',
      '150',
      '151',
      '152',
      '165',
      '166',
      '167',
    ]);
    expect(gaps(both.photoSections).filter(([k]) => /\/(152|167)$/.test(k))).toEqual([]);
  });
  it('every dataset has a license and a citation, and every entry checks out, with its picture', () => {
    for (const d of parseIndex(json('index.json')).filter((x) => x.entries)) {
      expect([d.id, !!d.license, !!d.citations.length]).toEqual([d.id, true, true]);
      const { entries, dropped } = parseEntries(json(d.entries), d.id);
      expect([d.id, dropped, entries.length > 0]).toEqual([d.id, 0, true]);
      expect(entries.map((e) => [e.path, ...differsFromName(e, SAME)]).filter((x) => x.length > 1)).toEqual([]);
      // where the id of an entry is an asset id, it is the one that opens
      const other = entries.filter(
        (e) =>
          'assets' in e.open &&
          e.open.assets.length === 1 &&
          /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-/.test(e.id) &&
          e.open.assets[0]!.asset !== e.id,
      );
      expect(other.map((e) => e.path)).toEqual([]);
      for (const e of entries) if (e.thumb) expect([e.thumb, existsSync(new URL(e.thumb, dir))]).toEqual([e.thumb, true]);
    }
  });
});

describe('the macaque sections of 001762', () => {
  const { entries } = parseEntries(
    JSON.parse(readFileSync(new URL('../../../datasets/collections/001762.json', import.meta.url), 'utf8')),
    '001762',
  );
  const all = sectionsOf(entries.map((e) => ({ id: e.id, path: e.path, props: { subject: e.subject }, facts: e.facts })));
  it('stand in the order of their numbers, tracer and Nissl sections each, also those that show the hindbrain only or have no regions', () => {
    const of = (series: string) =>
      all.filter((s) => s.order !== undefined && s.section!.startsWith(series)).map((s) => Number(s.section!.slice(4)));
    const up = (l: number[]) => [...l].sort((a, b) => a - b);
    const [nissl, tracer] = [of('c09s'), of('c19s')];
    expect([nissl.length, tracer.length]).toEqual([75, 74]);
    expect(nissl).toEqual(up(nissl));
    expect(tracer).toEqual(up(tracer));
    expect(all.slice(0, 4).map((s) => s.section)).toEqual(['c09s01', 'c19s01', 'c09s02', 'c19s02']);
    expect(gapsOf(all).size).toBe(0);
  });
  it('and 26 of them say that their order is in question', () => {
    const noted = new Set(entries.filter((e) => /in question/.test(e.note)).map((e) => e.facts.section));
    expect(noted.size).toBe(26);
    const note = (s: string) => entries.find((e) => e.facts.section === s)!.note;
    expect(note('c09s46')).toContain('Nissl sections 45, 46, and 47');
    expect(note('c19s40')).toContain('hindbrain only');
    expect(note('c19s73')).toContain('No regions: this section shows loose pieces');
  });
});
