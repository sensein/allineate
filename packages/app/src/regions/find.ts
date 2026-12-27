// Which label files belong to an image (issue #419). They are looked up in the dataset itself: datasets/<id>.json says which files hold
// labels, their names say of which sample, and their descriptions of which image. The archive is asked only when a person wants to see the
// regions. `get` is injected.
import { API, blobUrl, type Get } from '../dandi.js';
import type { LabelAt } from './zarr.js';

/** `features.labels` of a dataset: where its labels are */
export interface LabelPlace {
  dandiset: string;
  version: string;
  /** patterns of their paths, where * stands for any text: one label file for each image */
  files?: string[];
  /** or the pattern of one OME-Zarr per subject with the labels of all its samples, each in a group `sample-<sample>_ses-<session>` */
  store?: string;
}
/** the image on screen: of an opened image its path in the dandiset, of a slab its subject, acquisition and sample */
export interface LabeledImage {
  path?: string;
  sub: string;
  session?: string;
  sample: string;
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
  /** the label image that says where the labels are less certain */
  certain?: LabelAt;
  /** the same labels in the space of the MRI that they came from, for all of it */
  mri?: LabelAt;
}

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

/** subject and sample of an opened image, from its name; null when it does not say them */
export function imageOf(path: string): LabeledImage | null {
  const say = (k: string) => new RegExp(`(?:^|_)${k}-([A-Za-z0-9]{1,80})(?=[_.])`).exec(nameOf(path))?.[1];
  const [sub, sample, session] = [say('sub'), say('sample'), say('ses')];
  return sub && sample ? { path, sub, sample, ...(session ? { session } : {}) } : null;
}

/** what the list of datasets (demo/collections/index.json) says of the labels of a dataset; null: of the one whose slabs are put together from strips */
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

/** The labels of a sample in the store of its subject. Its root lists the samples, and holds what is the same for all of them. */
async function inStore(place: LabelPlace, image: LabeledImage, get: Get, signal?: AbortSignal): Promise<LabelSet[]> {
  const [before, after] = place.store!.split('*') as [string, string];
  const rows = await assets(place, { glob: `${before}*/sub-${image.sub}_*${after}`, page_size: '20' }, get, signal);
  const file = rows.find((r) => matches(r.path, place.store!) && nameOf(r.path).startsWith(`sub-${image.sub}_`));
  if (!file) return [];
  const about = async (path: string) => obj(obj(obj(await get(`${file.url}${path}zarr.json`, signal, JSON_BYTES)).attributes).allineate);
  const root = await about('');
  const slabs = Array.isArray(root.slabs) ? root.slabs.map(obj) : [];
  const slab = slabs.find((s) => s.sample === image.sample && (!image.session || s.session === image.session));
  const has = slab && Array.isArray(slab.labels) ? slab.labels : [];
  if (!slab || !WORD.test(String(slab.session))) return [];
  const group = `sample-${image.sample}_ses-${String(slab.session)}`;
  const own = await about(`${group}/`);
  const hemisphere = root.hemisphere;
  const names = ['regions', 'layers', 'ba4445'].filter((n) => has.includes(n));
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
  if (![image.sub, image.sample, image.session ?? 'x'].every((w) => WORD.test(w))) return [];
  if (place.store) return inStore(place, image, get, signal);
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
