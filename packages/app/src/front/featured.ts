// The featured datasets (issue #289), read from datasets/collections/index.json, the list that Explore reads too; the build joins it
// from the files in datasets/ (datasets/dataset.schema.json). What only the front page uses is in `front` of each dataset. The file is
// checked when it is read: a dataset that is hidden or not complete is left out. Pure.
import { packedHash } from '../../../core/src/shared-view.js';

export interface Fact {
  name: string;
  url: string;
}
/** a picture: how many micrometers it is wide, and short texts at places in it (fractions of its width and height) */
export interface Picture {
  src: string;
  alt: string;
  um: number;
  marks: { text: string; x: number; y: number }[];
}
export interface Dataset {
  id: string;
  name: string;
  text: string;
  picture: Picture;
  /** one line each: species, modality and stains; number of samples, voxel size and size */
  what: string;
  amount: string;
  license: Fact;
  archive: Fact;
  citation: string[];
  /** what a person should know about it */
  note: string;
  /** the address of its first view in the app */
  href: string;
  /** all images of the dataset, in Explore */
  browse?: { text: string; href: string };
}
export interface Step {
  src: string;
  um: number;
  text: string;
  /** the address of the dataset's first view at the place and the size of this picture */
  href: string;
}
export interface Featured {
  datasets: Dataset[];
  zoom: { dataset: string; caption: string; steps: Step[] } | null;
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const text = (x: unknown): string => (typeof x === 'string' ? x.trim() : '');
const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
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

/** how many pixels of the screen a step's picture is wide when it opens: most windows show a little more than the picture */
const STEP_PX = 1000;
/** `view` at `position` (its own voxels), with `um` across STEP_PX pixels; '' when the view does not say its voxel size */
async function viewAt(view: Obj, position: unknown, um: number): Promise<string> {
  const ng = obj(view.ng);
  const [size, unit] = list(obj(ng.dimensions).x);
  const at = list(position);
  if (view.v !== 1 || !num(size) || unit !== 'm' || at.length !== 3 || !at.every(Number.isFinite)) return '';
  const there = { ...view, ng: { ...ng, position: at, crossSectionScale: um / 1e6 / num(size) / STEP_PX } };
  return `index.html${(await packedHash(JSON.stringify(there))) ?? ''}`;
}

async function dataset(x: unknown): Promise<Dataset | null> {
  const row = obj(x);
  const o = obj(row.front);
  const pic = obj(o.picture);
  const view = obj(o.view);
  const license = web({ name: row.license, url: o.license_url });
  const archive = web(o.archive);
  const address = (x: unknown) => (/^\?app=(explore|annotate)(&\w+=[\w.-]+)+$/.test(text(x)) ? `index.html${text(x)}` : '');
  const short = address(o.open);
  const href = short || (view.v === 1 ? `index.html${(await packedHash(JSON.stringify(view))) ?? ''}` : '');
  const stains = list(o.stains).map(text).filter(Boolean);
  const d = {
    id: text(row.id),
    name: text(row.name),
    text: text(o.text),
    picture: {
      src: picture(pic.src),
      alt: text(pic.alt),
      um: num(pic.um),
      marks: list(pic.marks)
        .map(obj)
        .map((m) => ({ text: text(m.text), x: num(m.x), y: num(m.y) }))
        .filter((m) => m.text),
    },
    what: [text(o.species), text(o.modality), stains.join(', ')].filter(Boolean).join(' · '),
    amount: [text(o.samples), text(o.voxel), typeof o.bytes === 'number' && o.bytes > 0 ? size(o.bytes) : ''].filter(Boolean).join(' · '),
    citation: [row.citation, ...list(o.cite_also)].map(text).filter(Boolean),
    note: text(o.note),
    href,
  };
  if (o.hidden || !href || !d.picture.um || !license || !archive || !d.id || !d.name || !d.text || !d.picture.src || !d.citation.length)
    return null;
  return {
    ...d,
    license,
    archive,
    ...(text(o.browse)
      ? {
          browse: {
            text: text(o.browse),
            href: address(o.browse_open) || `?explore=${encodeURIComponent(JSON.stringify({ filter: { dataset: d.id } }))}`,
          },
        }
      : {}),
  };
}

export async function readFeatured(x: unknown): Promise<Featured> {
  const o = obj(x);
  const datasets = (await Promise.all(list(o.datasets).map(dataset))).filter((d): d is Dataset => !!d);
  const z = obj(obj(o.front).zoom);
  const of = datasets.find((d) => d.id === z.dataset);
  const view = obj(
    obj(
      list(o.datasets)
        .map(obj)
        .find((d) => d.id === z.dataset)?.front,
    ).view,
  );
  const steps = (
    await Promise.all(
      list(z.steps)
        .map(obj)
        .map(async (s) => {
          const um = num(s.um);
          return { src: picture(s.src), um, text: text(s.text), href: (await viewAt(view, s.position, um)) || (of?.href ?? '') };
        }),
    )
  ).filter((s) => s.src && s.um);
  return { datasets, zoom: of && steps.length ? { dataset: of.id, caption: text(z.caption), steps } : null };
}
