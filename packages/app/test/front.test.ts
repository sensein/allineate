import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { wantsFront } from '../src/front/address.js';
import { readFeatured, size } from '../src/front/featured.js';

const DEMO = new URL('../../../demo/', import.meta.url);
const file = JSON.parse(fs.readFileSync(new URL('collections/index.json', DEMO), 'utf8')) as {
  front: unknown;
  datasets: { id: string; entries?: string; front: Record<string, unknown> }[];
};

describe('which addresses show the front page', () => {
  const at = (s: string) => wantsFront(new URL(s, 'https://example.org/allineate/'));
  it('the bare address does, also with what other sites add', () => {
    for (const s of ['', 'index.html', '#', '?utm_source=x&utm_medium=y', '?fbclid=1']) expect(at(s), s).toBe(true);
  });
  it('an address that names something goes to the app', () => {
    const links = ['#s=%7B%22v%22%3A1%7D', '#id=abc', '?stain=YO&sample=90', '?channels=NN', '?app=annotate', '?ui=modes', '?data=000108'];
    for (const s of [...links, '?something=old', '?utm_source=x&app=explore', 'index.html#s=x']) expect(at(s), s).toBe(false);
  });
});

describe('the list of featured datasets', () => {
  const f = readFeatured(file);
  it('every entry that is not hidden is complete and shown, in order', () => {
    expect(f.datasets.map((d) => d.id)).toEqual(file.datasets.filter((d) => !d.front.hidden).map((d) => d.id));
    expect(f.datasets.length).toBeGreaterThan(0);
    expect(f.zoom?.steps).toHaveLength(4);
  });
  it('a hidden entry becomes complete when it is no longer hidden', () => {
    const all = readFeatured({ datasets: file.datasets.map((d) => ({ ...d, front: { ...d.front, hidden: undefined } })) });
    expect(all.datasets).toHaveLength(file.datasets.length);
  });
  it('says for each fact where it was looked up', () => {
    for (const d of file.datasets) {
      const from = d.front.facts_from as Record<string, string>;
      for (const k of ['text', 'samples', 'bytes', 'voxel', 'license']) expect(from[k], `${d.id} ${k}`).toBeTruthy();
    }
  });
  it('shows no held-out sample, and opens Zarr only', () => {
    for (const d of file.datasets.filter((q) => !q.front.hidden)) {
      const view = JSON.stringify([d.front.open, d.front.picture]);
      expect(view).not.toMatch(/SChmi53|"sample":"15[567]"|\.tiff?\b|nifti/i);
    }
  });
  it('the entries of a dataset are complete, and their pictures exist', () => {
    for (const d of file.datasets.filter((q) => q.entries)) {
      const e = JSON.parse(fs.readFileSync(new URL(`collections/${d.entries}`, DEMO), 'utf8')) as {
        dataset: string;
        entries: {
          id: string;
          thumb: string;
          props: { subject: string; sample: string };
          open: { neuroglancer?: string; assets?: unknown[] };
        }[];
      };
      expect(e.dataset).toBe(d.id);
      expect(new Set(e.entries.map((q) => q.id)).size).toBe(e.entries.length);
      for (const q of e.entries) {
        expect(q.props.subject && q.props.sample).toBeTruthy();
        expect(fs.statSync(new URL(`collections/${q.thumb}`, DEMO)).size).toBeLessThan(20_000);
        expect(q.open.assets ?? q.open.neuroglancer).toBeTruthy();
      }
    }
  });
  it('has small pictures', () => {
    const srcs = [...f.datasets.map((d) => d.picture.src), ...f.zoom!.steps.map((s) => s.src)];
    const bytes = srcs.map((s) => fs.statSync(new URL(s, DEMO)).size);
    expect(Math.max(...bytes)).toBeLessThan(80_000);
    expect(bytes.reduce((a, b) => a + b, 0)).toBeLessThan(400_000);
  });
  it('one word moves an entry from Neuroglancer to allineate', () => {
    const d = structuredClone(file.datasets.find((q) => q.id === '001278')!);
    expect(readFeatured({ datasets: [d] }).datasets[0]!.open.href).toMatch(/^https:\/\/neuroglancer-demo\.appspot\.com\/#!%7B/);
    (d.front.open as { in: string }).in = 'allineate';
    expect(readFeatured({ datasets: [d] }).datasets[0]!.open.href).toMatch(/^\?data=[0-9a-f-]{36}$/);
  });
  it('leaves out what is not complete, and does not throw', () => {
    const d = file.datasets[0]!;
    const front = [
      { archive: { name: 'x', url: 'javascript:alert(1)' } },
      { license_url: '' },
      { picture: { src: 'https://x.org/a.webp' } },
      { open: {} },
    ].map((q) => ({ ...d, front: { ...d.front, ...q } }));
    const bad = [...front, { ...d, license: '' }, 7];
    expect(readFeatured({ datasets: bad }).datasets).toEqual([]);
    expect(readFeatured(null)).toEqual({ datasets: [], zoom: null });
  });
  it('gives sizes as the archive does', () => {
    expect([376778821796357, 6910900278488, 5079934722, 12].map(size)).toEqual(['377 TB', '6.9 TB', '5.1 GB', '12 bytes']);
  });
});
