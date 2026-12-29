// Which label files belong to an image (issue #419). They are looked up in the dataset itself: datasets/<id>.json says which files hold
// labels, their names say of which sample, and their descriptions of which image. The archive is asked only when a person wants to see the
// regions. `get` is injected.
import { API, blobUrl, type Get } from '../dandi.js';
import { shownName } from '../share.js';
import type { LabelAt } from './zarr.js';

/** `features.labels` of a dataset: where its labels are */
export interface LabelPlace {
  dandiset: string;
  version: string;
  /** patterns of their paths, where * stands for any text: one label file for each image */
  files?: string[];
  /** or the pattern of one OME-Zarr per subject with the labels of all its samples, each in a group. With both, the store holds where it is there */
  store?: string;
}
/** the image on screen: of an opened image its path in the dandiset, of a slab its subject, acquisition and sample */
export interface LabeledImage {
  path?: string;
  sub: string;
  session?: string;
  /** none: an image of more than one sample, as the MRI of a whole brain */
  sample?: string;
}
export interface LabelSet {
  /** its name in links: `HOMBA`, `brainchopRegions` */
  key: string;
  name: string;
  path: string;
  /** the address of the Zarr */
  url: string;
  /** its group and its name in the store, when that holds several */
  group?: string;
  label?: string;
  /** its description */
  side: unknown;
  /** path of the table of its names, when the name of the file says which */
  table: string | null;
  /** the label image that says where the labels are less certain; `words`: what it says stands in its names */
  certain?: LabelAt & { words?: boolean };
  /** from um in the space of the labels to um in the image on screen, both (y, x): another picture of the same tissue */
  toImage?: Affine;
  /** the same labels in the space of the MRI that they came from, for all of it */
  mri?: LabelAt;
  /** they fill the volume of the image on screen, in its own space (um): cut as the views cut it (volume.ts) */
  volume?: boolean;
}
/** rows of 2 x 3 numbers: y and x from y, x and 1 */
export type Affine = readonly [readonly [number, number, number], readonly [number, number, number]];

const NAMES: Record<string, string> = {
  HOMBA: 'HOMBA names',
  CHARMSARM: 'CHARM and SARM names',
  brainchopRegions: 'Regions by brainchop',
  wholehemiLayers: 'White matter and layers',
  ba4445Layers: 'Layers in BA 44/45',
  regions: 'Regions by brainchop',
  layers: 'White matter and layers',
  ba4445: 'Layers in BA 44/45',
};
const obj = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const WORD = /^[A-Za-z0-9]{1,80}$/;
const JSON_BYTES = 1e6;
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** does a path have this pattern? */
export function matches(path: string, glob: string): boolean {
  const parts = glob.split('*');
  if (parts.length === 1) return path === glob;
  const last = parts.pop()!;
  let i = 0;
  for (const [k, p] of parts.entries()) {
    const at = path.indexOf(p, i);
    if (at < 0 || (!k && at)) return false;
    i = at + p.length;
  }
  return path.length - last.length >= i && path.endsWith(last);
}

/** subject and sample of an opened image, from its name; null when it does not say of whom it is */
export function imageOf(path: string): LabeledImage | null {
  const say = (k: string) => new RegExp(`(?:^|_)${k}-([A-Za-z0-9]{1,80})(?=[_.])`).exec(nameOf(path))?.[1];
  const [sub, sample, session] = [say('sub'), say('sample'), say('ses')];
  return sub ? { path, sub, ...(sample ? { sample } : {}), ...(session ? { session } : {}) } : null;
}

/** what the list of datasets (datasets/collections/index.json) says of the labels of a dataset; null: of the one whose slabs are put together from strips */
export function labelPlace(index: unknown, dandiset: string | null): LabelPlace | null {
  const all = obj(index).datasets;
  const d = Array.isArray(all) ? all.map(obj).find((q) => (dandiset === null ? obj(q.features).tiles : q.id === dandiset)) : null;
  const l = obj(obj(d?.features).labels);
  return Array.isArray(l.files) || typeof l.store === 'string' ? (l as unknown as LabelPlace) : null;
}

const assets = async (place: LabelPlace, q: Record<string, string>, get: Get, signal?: AbortSignal) => {
  const url = `${API}/dandisets/${place.dandiset}/versions/${place.version}/assets/?${new URLSearchParams(q)}`;
  const r = obj(await get(url, signal, JSON_BYTES)).results;
  return (Array.isArray(r) ? r : []).map(obj).flatMap(({ path, zarr, blob }) => {
    const is = (id: unknown): id is string => typeof id === 'string' && UUID.test(id);
    const url = is(zarr) ? `https://dandiarchive.s3.amazonaws.com/zarr/${zarr}/` : is(blob) ? blobUrl(blob) : null;
    return typeof path === 'string' && path.length < 1000 && url ? [{ path, url }] : [];
  });
};

/** the words of a store that lists its samples with their images: here only, since the form is not settled */
const KEYS = {
  samples: 'samples',
  sets: 'label_sets',
  template: 'template',
  first: 'opens_first',
  orders: 'order_groups',
  order: 'order_group',
  images: 'images',
  space: 'section',
  certainty: 'certainty-',
} as const;
/** a path in the dataset, from a path or from a BIDS address of its raw data */
const pathOf = (x: unknown): string => (typeof x === 'string' ? x.replace(/^bids:raw:/, 'rawbids/') : '');
const numbers = (x: unknown): x is number[] =>
  Array.isArray(x) && x.length === 3 && x.every((v) => typeof v === 'number' && Number.isFinite(v));
/** a turn, a shift and a small change of size; null when it is something else */
export function affineOf(x: unknown): Affine | null {
  if (!Array.isArray(x) || x.length !== 2 || !numbers(x[0]) || !numbers(x[1])) return null;
  const [[a, b], [c, d]] = x as unknown as Affine;
  const size = Math.abs(a * d - b * c);
  return size > 0.25 && size < 4 ? (x as unknown as Affine) : null;
}
/** the label sets of a store of slabs, in the order of the menu */
const ORDER = ['regions', 'layers', 'ba4445'];
/** a name of a group or a label image: one step down */
const STEP = /^[A-Za-z0-9][A-Za-z0-9-]{0,80}$/;

/**
 * The labels of a section where the root lists the sections with the images that show each: one set for each atlas, the one that the file
 * wants first before the others, and after them how sure each is, as label images of their own.
 */
async function ofSection(
  file: { path: string; url: string },
  root: Record<string, unknown>,
  sections: readonly unknown[],
  image: LabeledImage,
  get: Get,
  signal?: AbortSignal,
): Promise<LabelSet[]> {
  const all = sections.slice(0, 4000).map(obj);
  const images = (s: Record<string, unknown>) => {
    const l = s[KEYS.images];
    return Array.isArray(l) ? l.map(obj) : [];
  };
  const section = all.find((s) => images(s).some((q) => pathOf(q.path) === image.path));
  const group = section?.path;
  if (!section || typeof group !== 'string' || !STEP.test(group)) return [];
  const space = images(section).find((q) => pathOf(q.path) === image.path)!.space;
  const read = async (path: string) => obj(obj(await get(`${file.url}${path}zarr.json`, signal, JSON_BYTES)).attributes);
  const own = await read(`${group}/`);
  let toImage: Affine | undefined;
  if (space !== KEYS.space) {
    const steps = obj(obj(own.ome).scene).coordinateTransformations;
    const t = (Array.isArray(steps) ? steps.map(obj) : []).find((q) => q.type === 'affine' && obj(q.output).name === space);
    const m = affineOf(t?.affine);
    if (!m) return []; // drawn at a wrong place would be worse
    toImage = m;
  }
  const has = (Array.isArray(section.labels) ? section.labels : [])
    .filter((l): l is string => typeof l === 'string' && STEP.test(l))
    .slice(0, 24);
  const sure = (l: string) => l.startsWith(KEYS.certainty);
  const atlases = has.filter((l) => !sure(l)).sort((a, b) => +(b === root[KEYS.first]) - +(a === root[KEYS.first]));
  const about = obj(root[KEYS.sets]);
  const order = obj(obj(root[KEYS.orders])[String(section[KEYS.order])]);
  const folder = file.path.split('/').slice(0, 2).join('/');
  const sets = await Promise.all(
    atlases.map(async (label): Promise<LabelSet[]> => {
      const side: Record<string, unknown> = {
        ...obj(own.allineate),
        ...obj((await read(`${group}/labels/${label}/`)).allineate),
        // the label images name these in a word; the root says the rest
        atlas: obj(about[label]),
        template: obj(root[KEYS.template]),
        order_in_question: order,
      };
      const title = obj(about[label]).title;
      const name = typeof title === 'string' ? shownName(title, 60) : label;
      const set = { url: file.url, group, side, ...(toImage ? { toImage } : {}) };
      const less = `${KEYS.certainty}${label}`;
      const certain = has.includes(less) ? { url: file.url, group, label: less, words: true } : undefined;
      const one: LabelSet = {
        ...set,
        key: label.replace(/-/g, ''),
        name,
        path: `${file.path}/${group}/${label}`,
        label,
        table: `${folder}/seg-${label}_dseg.tsv`,
        ...(certain ? { certain } : {}),
      };
      return certain
        ? [
            one,
            {
              ...set,
              key: `certainty${one.key}`,
              name: `How sure: ${name}`,
              path: `${file.path}/${group}/${less}`,
              label: less,
              table: null,
            },
          ]
        : [one];
    }),
  );
  return sets.flat().sort((a, b) => +sure(a.label!) - +sure(b.label!));
}

/** The labels of a whole brain, where the image on screen is the one that they say they lie on: `SpatialReference` is its path. */
async function ofWhole(
  file: { path: string; url: string },
  root: Record<string, unknown>,
  image: string,
  get: Get,
  signal?: AbortSignal,
): Promise<LabelSet[]> {
  const group = root.hemisphere;
  if (typeof group !== 'string' || !STEP.test(group)) return [];
  const read = async (path: string) => obj(obj(await get(`${file.url}${group}/labels/${path}zarr.json`, signal, JSON_BYTES)).attributes);
  const listed = obj((await read('')).ome).labels;
  const has = Array.isArray(listed) ? listed.filter((l): l is string => typeof l === 'string' && STEP.test(l)).slice(0, 24) : [];
  const at = (l: string) => (ORDER.includes(l) ? ORDER.indexOf(l) : ORDER.length);
  const sets = await Promise.all(
    has
      .sort((a, b) => at(a) - at(b))
      .map(async (label): Promise<LabelSet | null> => {
        const own = obj((await read(`${label}/`)).allineate);
        const on = own.SpatialReference;
        if (on !== image && on !== `bids:raw:${image}` && pathOf(on) !== image) return null;
        const side = { ...obj(obj(root.same_for_all_slabs)[label]), ...own };
        const key = label.replace(/-/g, '');
        const path = `${file.path}/${group}/${label}`;
        return { key, name: NAMES[label] ?? label, path, url: file.url, group, label, side, table: null, volume: true };
      }),
  );
  return sets.filter((s) => s !== null);
}

/** The labels of a sample in the store of its subject. Its root lists the samples, and holds what is the same for all of them. */
async function inStore(place: LabelPlace, image: LabeledImage, get: Get, signal?: AbortSignal): Promise<LabelSet[] | null> {
  const [before, after] = place.store!.split('*') as [string, string];
  const rows = await assets(place, { glob: `${before}*/sub-${image.sub}*${after}`, page_size: '20' }, get, signal);
  const file = rows.find((r) => matches(r.path, place.store!) && nameOf(r.path).startsWith(`sub-${image.sub}_`));
  if (!file) return null;
  const about = async (path: string) => obj(obj(obj(await get(`${file.url}${path}zarr.json`, signal, JSON_BYTES)).attributes).allineate);
  const root = await about('');
  const listed = root[KEYS.samples];
  if (Array.isArray(listed)) return ofSection(file, root, listed, image, get, signal);
  const slabs = Array.isArray(root.slabs) ? root.slabs.map(obj) : [];
  const slab = slabs.find((s) => s.sample === image.sample && (!image.session || s.session === image.session));
  const has = slab && Array.isArray(slab.labels) ? slab.labels : [];
  if (!slab && image.path) return ofWhole(file, root, image.path, get, signal);
  if (!slab || !WORD.test(String(slab.session))) return [];
  const group = `sample-${image.sample}_ses-${String(slab.session)}`;
  const own = await about(`${group}/`);
  const hemisphere = root.hemisphere;
  const names = ORDER.filter((n) => has.includes(n));
  return Promise.all(
    names.map(async (label): Promise<LabelSet> => {
      const side = { ...obj(obj(root.same_for_all_slabs)[label]), ...own, ...(await about(`${group}/labels/${label}/`)) };
      const certain = has.includes('certainty') ? { url: file.url, group, label: 'certainty' } : undefined;
      return {
        key: label,
        name: NAMES[label]!,
        path: `${file.path}/${group}/${label}`,
        url: file.url,
        group,
        label,
        side,
        table: null,
        certain,
        ...(typeof hemisphere === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(hemisphere)
          ? { mri: { url: file.url, group: hemisphere, label } }
          : {}),
      };
    }),
  );
}

/** The label files of an image, in the order of the patterns; none when the dataset has none for it. */
export async function findLabels(place: LabelPlace, image: LabeledImage, get: Get, signal?: AbortSignal): Promise<LabelSet[]> {
  if (![image.sub, image.sample ?? 'x', image.session ?? 'x'].every((w) => WORD.test(w))) return [];
  if (place.store) {
    const sets = await inStore(place, image, get, signal);
    if (sets || !place.files) return sets ?? [];
  }
  if (!image.sample) return [];
  const who = `sub-${image.sub}${image.session ? `_ses-${image.session}` : ''}_sample-${image.sample}_`;
  const listed = await assets(place, { glob: `derivatives/*${who}*`, page_size: '200' }, get, signal);
  const rows = listed.filter((r) => nameOf(r.path).startsWith(who));
  const at = (path: string) => rows.find((r) => r.path === path)?.url;
  const hits = (place.files ?? []).flatMap((g) => rows.filter((r) => r.path.endsWith('.ome.zarr') && matches(r.path, g)));
  const files = [...new Set(hits)].slice(0, 24); // a file can have two of the patterns
  const own = image.path && nameOf(image.path);
  const sets = await Promise.all(
    files.map(async ({ path, url }): Promise<LabelSet | null> => {
      const stem = path.slice(0, -'.ome.zarr'.length);
      const json = at(`${stem}.json`);
      const side = json ? await get(json, signal, JSON_BYTES) : null;
      // labels of an opened image say which one they were made on; those of a slab hold for all its stains
      const sources = obj(side).Sources;
      if (own && !(Array.isArray(sources) && sources.some((s) => typeof s === 'string' && nameOf(s) === own))) return null;
      const [seg, desc] = ['seg', 'desc'].map((k) => new RegExp(`_${k}-([A-Za-z0-9]+)_`).exec(nameOf(stem))?.[1]);
      const key = seg ?? desc ?? 'labels';
      const less = desc && at(`${stem.replace(`_desc-${desc}_`, '_desc-certainty_')}.ome.zarr`);
      const table = seg ? `${path.split('/').slice(0, 2).join('/')}/seg-${seg}_dseg.tsv` : null;
      return { key, name: NAMES[key] ?? key, path, url, side, table, ...(less ? { certain: { url: less } } : {}) };
    }),
  );
  return sets.filter((s) => s !== null);
}

/** the address of one file of the dandiset by its path; null when it is not there */
export const addressOf = async (place: LabelPlace, path: string, get: Get, signal?: AbortSignal): Promise<string | null> =>
  (await assets(place, { path, page_size: '10' }, get, signal)).find((r) => r.path === path)?.url ?? null;
