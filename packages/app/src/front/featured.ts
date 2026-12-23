// The featured datasets (issue #289), read from demo/collections/index.json, the list that Explore reads too. What only the front page
// uses is in `front` of each dataset. The file is checked when it is read: a dataset that is hidden or not complete is left out. Pure.

export interface Fact {
  name: string;
  url: string;
}
export interface Dataset {
  id: string;
  name: string;
  text: string;
  picture: { src: string; alt: string };
  /** one line each: species, modality and stains; number of samples, voxel size and size */
  what: string;
  amount: string;
  license: Fact;
  archive: Fact;
  citation: string[];
  /** what works for it today */
  can: string;
  /** where it opens */
  open: { in: 'allineate' | 'neuroglancer'; href: string };
  /** all images of the dataset, in Explore */
  browse?: { text: string; href: string };
}
export interface Step {
  src: string;
  width: string;
  text: string;
}
export interface Featured {
  datasets: Dataset[];
  zoom: { dataset: string; caption: string; steps: Step[] } | null;
}

export const NEUROGLANCER = 'https://neuroglancer-demo.appspot.com/';

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const text = (x: unknown): string => (typeof x === 'string' ? x.trim() : '');
const picture = (x: unknown): string => (/^featured\/[\w-]+\.webp$/.test(text(x)) ? text(x) : '');
const web = (x: unknown): Fact | null => {
  const o = obj(x);
  const url = URL.canParse(text(o.url)) ? new URL(text(o.url)) : null;
  return text(o.name) && url?.protocol === 'https:' ? { name: text(o.name), url: url.href } : null;
};

/** 376778821796357 -> '377 TB' (decimal units, as the archive counts) */
export function size(bytes: number): string {
  const units = ['bytes', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let n = bytes;
  let i = 0;
  while (n >= 999.5 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n < 9.95 && i ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

/** the address of what an entry opens, or '' when the entry does not say it */
function address(place: string, open: Obj): string {
  if (place === 'neuroglancer') {
    const state = obj(obj(open.neuroglancer).state);
    return list(state.layers).length ? `${NEUROGLANCER}#!${encodeURIComponent(JSON.stringify(state))}` : '';
  }
  const own = obj(open.allineate);
  if (own.view) return `index.html#s=${encodeURIComponent(JSON.stringify(own.view))}`;
  return text(own.data) ? `?data=${encodeURIComponent(text(own.data))}` : '';
}

function dataset(x: unknown): Dataset | null {
  const row = obj(x);
  const o = obj(row.front);
  const pic = obj(o.picture);
  const open = obj(o.open);
  const place = open.in === 'neuroglancer' || open.in === 'allineate' ? open.in : null;
  const license = web({ name: row.license, url: o.license_url });
  const archive = web(o.archive);
  const href = place ? address(place, open) : '';
  const stains = list(o.stains).map(text).filter(Boolean);
  const d = {
    id: text(row.id),
    name: text(row.name),
    text: text(o.text),
    picture: { src: picture(pic.src), alt: text(pic.alt) },
    what: [text(o.species), text(o.modality), stains.join(', ')].filter(Boolean).join(' · '),
    amount: [text(o.samples), text(o.voxel), typeof o.bytes === 'number' && o.bytes > 0 ? size(o.bytes) : ''].filter(Boolean).join(' · '),
    citation: [row.citation, ...list(o.cite_also)].map(text).filter(Boolean),
    can: text(o.can),
  };
  if (o.hidden || !place || !href || !license || !archive || !d.id || !d.name || !d.text || !d.picture.src || !d.citation.length)
    return null;
  return {
    ...d,
    license,
    archive,
    open: { in: place, href },
    ...(text(o.browse)
      ? { browse: { text: text(o.browse), href: `?explore=${encodeURIComponent(JSON.stringify({ filter: { dataset: d.id } }))}` } }
      : {}),
  };
}

export function readFeatured(x: unknown): Featured {
  const o = obj(x);
  const datasets = list(o.datasets)
    .map(dataset)
    .filter((d): d is Dataset => !!d);
  const z = obj(obj(o.front).zoom);
  const steps = list(z.steps)
    .map(obj)
    .map((s) => ({ src: picture(s.src), width: text(s.width), text: text(s.text) }))
    .filter((s) => s.src && s.width);
  const of = datasets.some((d) => d.id === z.dataset) ? text(z.dataset) : '';
  return { datasets, zoom: of && steps.length ? { dataset: of, caption: text(z.caption), steps } : null };
}
