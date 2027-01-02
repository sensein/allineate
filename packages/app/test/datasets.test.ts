// The dataset files (datasets/*.json, issue #375): their form, what they name, and the list that the build joins from them.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { presetShader } from '@allineate/core';
import { schemaErrors } from '../../annotate/test/jsonschema-lite.js';
import { joinDatasets, LIST, readDatasets } from '../../../scripts/datasets.mjs';
import { parseEntries, parseIndex } from '../src/entries.js';
import { BUILT_IN, parseCatalog, STAIN_NOTES, STAIN_WORDS, stainOrder, subjectOrder } from '../src/modes/catalog.js';
import { tiledDatasets } from '../src/dandi-files.js';

interface DatasetFile {
  entries?: string;
  listing?: { dandiset: string; version: string; snapshot?: string };
  properties?: { key: string; first?: string[] }[];
  contrasts?: { id: string; meaning?: string; also?: string[] }[];
  first?: { path?: string; subject?: string; sample?: string; contrast?: string };
  features?: Record<string, { file?: string }>;
  front?: { picture?: { src: string }; hidden?: string; view?: { ui: View } };
}
interface View {
  sub?: string;
  sample?: string;
  stain?: string;
  image?: { files: { dandiset: string; path: string }[] };
}
const root = new URL('../../../', import.meta.url);
const text = (f: string): string => readFileSync(new URL(f, root), 'utf8');
const json = (f: string): unknown => JSON.parse(text(f));
const there = (f: string): boolean => existsSync(new URL(f, root));
const files = readDatasets(fileURLToPath(new URL('datasets/', root)));
const schema = json('datasets/dataset.schema.json') as Record<string, unknown>;
const all = Object.entries(files.datasets) as [string, DatasetFile][];
const slabs = files.datasets['000108']!;
/** what is wrong with the file of 000108 when these fields are changed; undefined: left out */
const errors = (o: Record<string, unknown>): string[] => schemaErrors(schema, JSON.parse(JSON.stringify({ ...slabs, ...o })));

describe('the form of a dataset file', () => {
  it('every file has it', () => {
    expect(all.length).toBeGreaterThan(0);
    for (const [id, d] of all) expect([id, ...schemaErrors(schema, d)]).toEqual([id]);
  });
  it('a field that nobody knows is an error, which names it, at every depth', () => {
    expect(errors({ stainz: [] })).toEqual(['$.stainz: not allowed']);
    expect(errors({ contrasts: [{ id: 'YO', colour: '#ffffff' }] })).toEqual(['$.contrasts[0].colour: not allowed']);
    expect(errors({ features: { places: { file: 'a.json' } } })).toEqual(['$.features.places: not allowed']);
    expect(errors({ front: { ...(slabs.front as object), script: 'x' } })).toEqual(['$.front.script: not allowed']);
  });
  it('what is needed must be there, and in the version that the site knows', () => {
    for (const k of ['v', 'id', 'name', 'license', 'citation']) expect(errors({ [k]: undefined })).toEqual([`$.${k}: required`]);
    expect(errors({ front: undefined })).toContain('$.front: required');
    expect(errors({ v: 2 })).toEqual(['$.v: must be 1']);
    // where the images come from: a file, a live list, or none and off the front page
    expect(errors({ listing: undefined })).toEqual(['$: matches none of anyOf']);
    expect(errors({ listing: undefined, entries: '000108.json' })).toEqual([]);
    expect(errors({ listing: undefined, front: { hidden: 'No images yet' } })).toEqual([]);
    for (const k of ['text', 'picture', 'license_url', 'archive', 'facts_from', 'view'])
      expect(errors({ front: { ...(slabs.front as object), [k]: undefined } })).toEqual(['$.front: matches none of anyOf']);
  });
  it('an address is a file of the site, a place in a dandiset, or a link that a person clicks', () => {
    const bad = (o: Record<string, unknown>) => expect(errors(o).length, JSON.stringify(o)).toBeGreaterThan(0);
    for (const f of ['../a.json', '/a.json', 'https://example.org/a.json', '//example.org/a.json', 'a/../b.json', '.git/a.json', '']) {
      bad({ entries: f });
      bad({ features: { slabs: { file: f } } });
      bad({ listing: { ...(slabs.listing as object), snapshot: f } });
    }
    const paths = [
      '../a',
      'a/../b',
      'a/..',
      './a',
      'a//b',
      '/a',
      '',
      'a\\b',
      '%2e%2e/a',
      'a?b',
      'a#b',
      'a\nb',
      'a\n',
      'javascript:alert(1)',
    ];
    for (const p of paths) {
      bad({ features: { slabs: { dandiset: '000108', version: 'draft', path: p } } });
      bad({ features: { tiles: { path: p } } });
      bad({ first: { path: p } });
    }
    for (const g of ['..', '../*.ome.zarr', 'a/../*', '/etc/*', '//evil.test/*', 'https://example.org/*', '']) {
      bad({ listing: { ...(slabs.listing as object), files: g } });
      bad({ listing: { ...(slabs.listing as object), sides: g } });
    }
    for (const d of ['108', '000108/x', 'https://example.org']) bad({ listing: { ...(slabs.listing as object), dandiset: d } });
    for (const v of ['latest', '1.2', '0.1.2/x']) bad({ listing: { ...(slabs.listing as object), version: v } });
    for (const u of ['http://example.org', 'javascript:alert(1)', 'data:text/html,x', 'https://a b'])
      bad({ front: { ...(slabs.front as object), license_url: u } });
    for (const src of ['https://example.org/a.webp', '../a.webp', 'featured/a.svg'])
      bad({ front: { ...(slabs.front as object), picture: { ...(slabs.front as { picture: object }).picture, src } } });
    expect(errors({ features: { slabs: { dandiset: '000108', version: 'draft', path: 'derivatives/a+b/x.json' } } })).toEqual([]);
    expect(errors({ listing: { ...(slabs.listing as object), files: 'rawdata/sub-*/micr/*_a..b.ome.zarr' } })).toEqual([]);
  });
  it('a color is a color', () => {
    for (const color of ['red', '#fff', '#ff5be0;}', 'url(x)']) expect(errors({ contrasts: [{ id: 'YO', color }] }).length, color).toBe(1);
  });
});

describe('what the dataset files name', () => {
  it('a path of strips has all parts of a name, and a list of files to look in', () => {
    const tiled = tiledDatasets({ datasets: Object.values(files.datasets) });
    expect(tiled.map((d) => d.dandiset)).toEqual(all.filter(([, d]) => d.features?.tiles).map(([id]) => id));
  });
  it('files are there', () => {
    for (const [id, d] of all) {
      if (d.entries) expect([id, there(`datasets/collections/${d.entries}`)]).toEqual([id, true]);
      const named = [d.listing?.snapshot, d.front?.picture?.src, ...Object.values(d.features ?? {}).map((x) => x.file)];
      for (const f of named) if (f) expect([id, f, there(`packages/app/site/${f}`)]).toEqual([id, f, true]);
    }
  });
  it('the image to start with is in the list', () => {
    for (const [id, d] of all) {
      if (!d.first) continue;
      const { path, subject, sample, contrast } = d.first;
      const images = d.entries ? parseEntries(json(`datasets/collections/${d.entries}`), id).entries : [];
      const live = d.listing?.snapshot ? parseCatalog(json(`packages/app/site/${d.listing.snapshot}`)).slabs : [];
      const found = path
        ? images.filter((e) => e.path === path)
        : live.filter((s) => s.sub === subject && s.sample === sample && s.stain === contrast);
      expect([id, found.length]).toEqual([id, 1]);
    }
  });
  it('the view of a card opens an image of its own dataset', () => {
    const views = all.filter(([, d]) => d.front?.view);
    expect(views.length).toBeGreaterThan(0);
    for (const [id, d] of views) {
      const { sub, sample, stain, image } = d.front!.view!.ui;
      if (image) {
        const own = d.entries ? parseEntries(json(`datasets/collections/${d.entries}`), id).entries : [];
        const files = own.flatMap((e) => ('assets' in e.open ? e.open.assets : []).map((a) => `${a.dandiset}/${a.path}`));
        expect(image.files.length).toBeGreaterThan(0);
        for (const f of image.files) expect([id, f.path, files.includes(`${f.dandiset}/${f.path}`)]).toEqual([id, f.path, true]);
      } else {
        const live = d.listing?.snapshot ? parseCatalog(json(`packages/app/site/${d.listing.snapshot}`)).slabs : [];
        const found = live.filter((s) => s.sub === sub && s.sample === sample && s.stain === stain);
        expect([id, sub, sample, stain, found.length]).toEqual([id, sub, sample, stain, 1]);
      }
    }
  });
  it('values that stand first are in the list, and contrasts stand once', () => {
    for (const [id, d] of all) {
      const said = (d.contrasts ?? []).map((c) => c.id);
      expect([id, new Set(said).size]).toEqual([id, said.length]);
      for (const v of d.properties?.find((p) => p.key === 'contrast')?.first ?? [])
        expect([id, said]).toEqual([id, expect.arrayContaining([v])]);
      expect(new Set(d.properties?.map((p) => p.key)).size).toBe(d.properties?.length ?? 0);
    }
  });
});

describe('datasets/collections/index.json', () => {
  it('is what the build joins from the files', () => {
    expect(text(LIST) === joinDatasets(files), 'datasets/ and the list differ: run `npm run build`').toBe(true);
  });
  it('differs as soon as a file does', () => {
    const changed = structuredClone(files);
    changed.datasets['001278']!.name = 'Another name';
    expect(joinDatasets(changed)).not.toBe(text(LIST));
  });
  it('has every dataset, in the order given, for the front page and Explore', () => {
    const list = JSON.parse(joinDatasets(files)) as { v: number; datasets: Record<string, unknown>[] };
    expect(list.datasets.map((d) => d.id)).toEqual(files.index.order);
    expect(parseIndex(list).map((d) => d.id)).toEqual(files.index.order);
    for (const { ...row } of list.datasets) expect({ v: 1, ...row }).toEqual(files.datasets[row.id as string]);
  });
  it('is not made from an index with a field too few or too many: the message names it and the file', () => {
    const join = (o: Record<string, unknown>) => () =>
      joinDatasets({ ...files, index: JSON.parse(JSON.stringify({ ...files.index, ...o })) as typeof files.index });
    for (const k of ['v', 'checked', 'order', 'front']) expect(join({ [k]: undefined })).toThrow(`datasets/index.json: "${k}" is missing`);
    expect(join({ order: '000108' })).toThrow('datasets/index.json: "order" must be a list');
    expect(join({ zoom: {} })).toThrow('datasets/index.json: "zoom" is not a field of it');
  });
  it('is not made when the files and the order do not agree', () => {
    const join =
      (order: string[], datasets = files.datasets) =>
      () =>
        joinDatasets({ index: { ...files.index, order }, datasets });
    const { order } = files.index;
    expect(join(order.slice(1))).toThrow('"order" does not have 000108');
    expect(join([...order, '999999'])).toThrow('no datasets/999999.json');
    expect(join([...order, order[0]!])).toThrow('has 000108 twice');
    expect(join(['000001'], { '000001': files.datasets['001278']! })).toThrow('datasets/000001.json: "id" must be "000001"');
  });
});

// Explore still has these in its code (issue #375, step 3). Until it reads the file, both must say the same.
describe('DANDI:000108, as Explore has it built in', () => {
  const d = slabs as DatasetFile;
  const cat = parseCatalog(json(`packages/app/site/${d.listing!.snapshot}`));
  /** the values of `first`, in their order, then the others by name */
  const byFile = (key: string, of: DatasetFile = d) => {
    const first = of.properties?.find((p) => p.key === key)?.first ?? [];
    const rank = (x: string) => (first.includes(x) ? first.indexOf(x) : first.length);
    return (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b);
  };
  const each = (l: string[]) => [...new Set(l)];
  it('stains and subjects stand in the same order', () => {
    const stains = each(cat.slabs.map((s) => s.stain));
    expect(stains.length).toBeGreaterThan(10);
    expect([...stains].sort(byFile('contrast'))).toEqual([...stains].sort(stainOrder));
    const subjects = each(cat.slabs.map((s) => s.sub));
    expect([...subjects].sort(byFile('subject'))).toEqual([...subjects].sort(subjectOrder));
  });
  it('so do the contrasts of the other datasets', () => {
    for (const [id, x] of all.filter(([, q]) => q.entries)) {
      const said = each(parseEntries(json(`datasets/collections/${x.entries}`), id).entries.map((e) => e.facts.contrast!));
      expect([id, ...[...said].sort(byFile('contrast', x))]).toEqual([id, ...[...said].sort(stainOrder)]);
      expect([id, said]).toEqual([id, expect.arrayContaining((x.contrasts ?? []).map((c) => c.id))]);
    }
  });
  it('stains have the same meaning and the same other words', () => {
    for (const [id, note] of Object.entries(STAIN_NOTES)) {
      const c = d.contrasts!.find((x) => x.id === id)!;
      expect([id, c.meaning]).toEqual([id, note]);
      expect([c.meaning!, ...(c.also ?? [])].sort()).toEqual([...STAIN_WORDS[id]!].sort());
    }
  });
  it('the license and the id are the same', () => {
    const { dandiset } = d.listing!;
    expect([dandiset, slabs.license]).toEqual([BUILT_IN.id, BUILT_IN.license]);
  });
});

describe('the views that the front page opens (#374)', () => {
  /** every shader in the list, with the type of the layer it belongs to */
  const shaders = (o: unknown, type = ''): [string, string][] =>
    o === null || typeof o !== 'object'
      ? []
      : Object.entries(o).flatMap(([k, v]): [string, string][] =>
          /shader$/i.test(k) && typeof v === 'string'
            ? [[(o as { type?: string }).type ?? type, v]]
            : shaders(v, (o as { type?: string }).type ?? type),
        );
  it('have only shaders of the page, as it writes them, so none of them asks for approval', () => {
    const found = shaders(json(LIST));
    expect(found.length).toBeGreaterThan(4);
    for (const [type, s] of found) expect(presetShader(type, s)).toBe(s);
  });
});
