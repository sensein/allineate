import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { wantsFront } from '../src/front/address.js';
import { unpackedHash } from '../../core/src/shared-view.js';
import { readFeatured, size } from '../src/front/featured.js';
import { cover, scaleBar } from '../src/front/scale.js';

const DEMO = new URL('../../../packages/app/site/', import.meta.url);
const LISTS = new URL('../../../datasets/collections/', import.meta.url);
const file = JSON.parse(fs.readFileSync(new URL('index.json', LISTS), 'utf8')) as {
  front: unknown;
  datasets: { id: string; entries?: string; front: Record<string, unknown> }[];
};

describe('which addresses show the front page', () => {
  const at = (s: string) => wantsFront(new URL(s, 'https://example.org/allineate/'));
  it('the bare address does, also with what other sites add', () => {
    for (const s of ['', 'index.html', '#', '?utm_source=x&utm_medium=y', '?fbclid=1']) expect(at(s), s).toBe(true);
  });
  it('About opens over the front page: a link to it does not start the app (#444)', () => {
    for (const s of ['?about=data', '?about', '?utm_source=x&about=models']) expect(at(s), s).toBe(true);
    for (const s of ['?app=explore&about=data', '?about=data#s=x', '?about=data&data=000108']) expect(at(s), s).toBe(false);
  });
  it('an address that names something goes to the app', () => {
    const links = ['#s=%7B%22v%22%3A1%7D', '?stain=YO&sample=98', '?channels=NN', '?app=annotate', '?data=000108'];
    for (const s of [...links, '?utm_source=x&app=explore', 'index.html#s=x']) expect(at(s), s).toBe(false);
  });
});

describe('the list of featured datasets', async () => {
  const f = await readFeatured(file);
  it('every entry that is not hidden is complete and shown, in order', () => {
    expect(f.datasets.map((d) => d.id)).toEqual(file.datasets.filter((d) => !d.front.hidden).map((d) => d.id));
    expect(f.datasets.length).toBeGreaterThan(0);
    expect(f.zoom?.steps).toHaveLength(4);
  });
  it('each picture of the zoom row has an address of its own', () => {
    const links = f.zoom!.steps.map((s) => s.href);
    expect(new Set(links).size).toBe(4);
    for (const l of links) expect(l).toMatch(/^index\.html#s=[\w-]+$/);
  });
  it('a picture without a place opens the first view of its dataset', async () => {
    const zoom = (file.front as { zoom: { dataset: string; steps: object[] } }).zoom;
    const steps = zoom.steps.map((s) => ({ ...s, position: undefined }));
    const g = await readFeatured({ ...file, front: { zoom: { ...zoom, steps } } });
    const first = g.datasets.find((d) => d.id === zoom.dataset)!.href;
    expect(g.zoom!.steps.map((s) => s.href)).toEqual(steps.map(() => first));
  });
  it('a hidden entry becomes complete with a view, when it is no longer hidden', async () => {
    const view = { v: 1 };
    const made = file.datasets.filter((d) => d.front.picture); // one without a picture waits for its card
    const all = await readFeatured({ datasets: made.map((d) => ({ ...d, front: { view, ...d.front, hidden: undefined } })) });
    expect(all.datasets).toHaveLength(made.length);
  });
  it('opens a short address where one is given, and only one of the app', async () => {
    const d = file.datasets.find((q) => q.id === '000108-mri')!;
    const href = async (open: unknown) => (await readFeatured({ datasets: [{ ...d, front: { ...d.front, open } }] })).datasets[0]!.href;
    expect(await href(d.front.browse_open)).toBe('index.html?app=explore&sub=MITU01&stain=NN&sample=33&views=mri');
    for (const bad of [undefined, 'https://example.org/?app=explore&a=b', '?app=other&a=b', '?app=explore&a=<b>', 'javascript:0'])
      expect(await href(bad), String(bad)).toMatch(/^index\.html#s=[\w-]+$/);
    // the second link too: else it is the list
    const second = async (browse_open: unknown) =>
      (await readFeatured({ datasets: [{ ...d, front: { ...d.front, browse_open } }] })).datasets[0]!.browse!.href;
    expect(await second(d.front.browse_open)).toBe(await href(d.front.browse_open));
    for (const bad of [undefined, 'https://example.org/?app=explore&a=b']) expect(await second(bad)).toMatch(/^\?explore=/);
  });
  it('says for each fact where it was looked up', () => {
    for (const d of file.datasets.filter((q) => q.front.picture)) {
      const from = d.front.facts_from as Record<string, string>;
      for (const k of ['text', 'samples', ...(d.front.bytes ? ['bytes'] : []), 'voxel', 'license'])
        expect(from[k], `${d.id} ${k}`).toBeTruthy();
    }
  });
  it('shows no held-out sample, and opens Zarr only', () => {
    for (const d of file.datasets.filter((q) => !q.front.hidden)) {
      const view = JSON.stringify([d.front.view, d.front.open, d.front.picture]);
      expect(view).not.toMatch(/SChmi53|sample=15[567]\b|"sample":"15[567]"|\.tiff?\b|nifti/i);
    }
  });
  it('the entries of a dataset are complete, and their pictures exist', () => {
    for (const d of file.datasets.filter((q) => q.entries)) {
      const e = JSON.parse(fs.readFileSync(new URL(`${d.entries}`, LISTS), 'utf8')) as {
        dataset: string;
        entries: {
          id: string;
          thumb?: string;
          props: { subject: string; sample: string };
          open: { assets: unknown[]; asCard?: boolean };
        }[];
      };
      expect(e.dataset).toBe(d.id);
      expect(new Set(e.entries.map((q) => q.id)).size).toBe(e.entries.length);
      for (const q of e.entries) {
        expect(q.props.subject && q.props.sample).toBeTruthy();
        if (q.thumb || !d.front.hidden) expect(fs.statSync(new URL(`${q.thumb}`, LISTS)).size).toBeLessThan(20_000);
        expect(q.open.assets.length === 1 || q.open.asCard).toBe(true);
      }
    }
  });
  it('has small pictures', () => {
    const srcs = [...f.datasets.map((d) => d.picture.src), ...f.zoom!.steps.map((s) => s.src)];
    const bytes = srcs.map((s) => fs.statSync(new URL(s, DEMO)).size);
    expect(Math.max(...bytes)).toBeLessThan(80_000);
    expect(bytes.reduce((a, b) => a + b, 0)).toBeLessThan(420_000);
  });
  it('every dataset opens in Explore, with its other images beside the view', async () => {
    for (const d of f.datasets) {
      if (file.datasets.find((q) => q.id === d.id)!.front.open) {
        expect(d.href).toMatch(/^index\.html\?app=explore&/); // a slab, with the list of its own dataset
        continue;
      }
      const [page, word] = d.href.split('#s=');
      expect(page).toBe('index.html');
      expect(word!.length).toBeLessThan(3500); // packed, as Share copies it (#466); a color image has the longest shader
      const { hash } = await unpackedHash(`#s=${word}`);
      const view = JSON.parse(decodeURIComponent(hash.slice(3))) as { ui: { app: string; explore: { filter: unknown } } };
      expect(view.ui.app).toBe('explore');
      expect(view.ui.explore.filter).toEqual({ dataset: d.id });
    }
  });
  it('leaves out what is not complete, and does not throw', async () => {
    const d = file.datasets[0]!;
    const front = [
      { archive: { name: 'x', url: 'javascript:alert(1)' } },
      { license_url: '' },
      { picture: { src: 'https://x.org/a.webp' } },
      { view: {} },
      { picture: { ...(d.front.picture as object), um: 0 } },
    ].map((q) => ({ ...d, front: { ...d.front, ...q } }));
    const bad = [...front, { ...d, license: '' }, 7];
    expect((await readFeatured({ datasets: bad })).datasets).toEqual([]);
    expect(await readFeatured(null)).toEqual({ datasets: [], zoom: null });
  });
  it('gives sizes as the archive does', () => {
    expect([376778821796357, 6910900278488, 5079934722, 12].map(size)).toEqual(['377 TB', '6.9 TB', '5.1 GB', '12 bytes']);
  });
});

describe('scale bars', () => {
  it('have a round length that fits, true at the size shown', () => {
    expect(scaleBar(100, 100)).toEqual({ px: 100, text: '1 cm' });
    expect(scaleBar(100, 99)).toEqual({ px: 50, text: '5 mm' });
    expect(scaleBar(2.5, 100)).toEqual({ px: 80, text: '200 µm' });
    expect(scaleBar(1000, 250)).toEqual({ px: 200, text: '20 cm' });
    expect(scaleBar(0, 100)).toBeNull();
    expect(scaleBar(NaN, 100)).toBeNull();
  });
  it('count the picture as it fills its box', () => {
    expect(cover(720, 450, { width: 360, height: 225 })).toEqual({ k: 0.5, x: 0, y: 0 });
    expect(cover(720, 450, { width: 720, height: 200 })).toEqual({ k: 1, x: 0, y: -125 });
  });
});
