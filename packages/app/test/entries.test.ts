// The files of demo/collections: the form of a dataset and of an entry (entries.ts), and the files that the site ships.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseEntries, parseIndex } from '../src/entries.js';
import { canOpen, openStain, samplesOf, slabsOfEntries } from '../src/modes/catalog.js';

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
      { id: '001278', name: 'Macaque', entries: '001278.json', license: 'CC-BY-4.0', citation: 'A (2026). B' },
    ]);
    expect([null, { v: 2, datasets: j.datasets }, 'x'].map((x) => parseIndex(x).length)).toEqual([0, 0, 0]);
  });
});

describe('entries', () => {
  it('reads an entry; dandiset and version of an asset are those of the file unless it names its own', () => {
    const { entries, dropped } = read(entry(), entry({ id: 'e2', open: { assets: [{ asset: A, dandiset: '000108', version: 'draft' }] } }));
    expect(dropped).toBe(0);
    expect(entries[0]).toMatchObject({
      sample: '12',
      facts: { section: '12', contrast: 'Nissl', position: 4800, from: 'measured' },
      open: { assets: [{ asset: A, dandiset: '001278', version: '0.1.2' }] },
    });
    expect(entries[1]!.open).toEqual({ assets: [{ asset: A, dandiset: '000108', version: 'draft' }] });
  });
  it('drops what does not check out, and counts it', () => {
    const bad = [
      entry({ id: '' }),
      entry({ props: {} }),
      entry({ id: 'b', open: { assets: [] } }),
      entry({ id: 'c', open: { assets: [{ asset: 'no id' }] } }),
      entry({ id: 'd', open: { neuroglancer: 'https://example.org/#!' } }),
      entry({ id: 'e', open: { neuroglancer: 'javascript:alert(1)' } }),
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

describe('the files of the site', () => {
  const dir = new URL('../../../demo/collections/', import.meta.url);
  const json = (f: string): unknown => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
  it('every dataset has a license and a citation, and every entry checks out, with its picture', () => {
    for (const d of parseIndex(json('index.json'))) {
      expect([d.id, !!d.license, !!d.citation]).toEqual([d.id, true, true]);
      const { entries, dropped } = parseEntries(json(d.entries), d.id);
      expect([d.id, dropped, entries.length > 0]).toEqual([d.id, 0, true]);
      for (const e of entries) if (e.thumb) expect([e.thumb, existsSync(new URL(e.thumb, dir))]).toEqual([e.thumb, true]);
    }
  });
});
