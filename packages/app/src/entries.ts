// The entries of Explore for datasets other than the built-in one (issues #289, #272): what they look like, and the one check of their
// files. A new dataset needs no code: a file in datasets/ (docs/dev/GUIDE.md, "Adding a dataset"), and a file with its entries here.
//
// index.json, which the build joins from the files in datasets/:
//   { "v": 1, "datasets": [ { "id": "001278", "name": "Short name", "entries": "001278.json", "license": "CC-BY-4.0",
//   "citation": "as the archive gives it" } ] }. A dataset whose images lie in another one has that one's citation in "cite_also": [ "..." ]
// (also read from the front page's object "front"). Other fields belong to the front page. A line without "entries" has no list here.
//
// <dandiset>.json: { "v": 1, "dataset": "001278", "version": "draft", "entries": [ ... ] }. An entry is ONE image: one section or
// volume in one stain. Images with the same dataset, subject and sample (or section, without a sample) become one card.
//   { "id": "unique in the file, best the asset id",
//     "name": "what the card says; optional",
//     "path": "path in the dandiset",
//     "props": { "subject": "M1", "sample": "...", "region": "...", "date": "YYYY-MM-DD" },        all but the subject optional
//     "facts": { "section": "12", "contrast": "Nissl", "position": 4800, "from": "measured" },     Facts (facts.ts): only what is
//                                              known; position in um along the cut; from: measured, stated or assumed;
//                                              "order": 12, its place in the stack where the data state it (then not by position)
//     "thumb": "001278/12.jpg",                                      a small picture next to the file; optional
//     "note": "one or two sentences to show with the image, when a person must know them; optional",
//     "open": { "assets": [ { "asset": "<asset id>", "dandiset": "001278", "version": "draft" } ] } }
// An image is looked up by its path, then by its asset id, which the archive can change. Several assets are the planes of one stack, in
// order, each with a "path" of its own; a volume stands alone. Volumes that lie in one space open together, as layers; with "asCard": true
// they open as the card of the front page shows them, and must be those of its view. When this app cannot open the image yet:
//     "open": { "neuroglancer": "https://neuroglancer-demo.appspot.com/#!...", "why": "one sentence" }
//
// datasets/collections/000108.json has the photos of the built-in dataset (scripts/build_photos.py): they stand with the slabs of their sample.
//
// The files come with the site, but several people and programs write them: what does not check out is dropped and counted.
import { bidsProperties } from './bids.js';
import type { Facts } from './facts.js';
import { placeIn, type SpecAsset } from './image-spec.js';

export interface Dataset {
  id: string;
  name: string;
  /** the file with its entries, next to index.json; '' for the built-in dataset */
  entries: string;
  license: string;
  /** all that must be cited, the dataset itself first */
  citations: string[];
  /** the view of its card on the front page (front/featured.ts) */
  view?: unknown;
}
/** `asCard`: with the view of the dataset's card, which shows the same images */
export type EntryOpen = { assets: SpecAsset[]; asCard?: boolean } | { neuroglancer: string; why: string };
export interface Entry {
  dataset: string;
  id: string;
  name: string;
  path: string;
  subject: string;
  /** the sample, else the section, else the name: what a card stands for */
  sample: string;
  region: string | null;
  date: string;
  facts: Facts;
  /** relative to index.json */
  thumb: string | null;
  /** what a person must know when looking at it, or '' */
  note: string;
  open: EntryOpen;
}

/** where links to Neuroglancer may go */
const NEUROGLANCER = 'https://neuroglancer-demo.appspot.com';
const MAX = 20000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DANDISET = /^\d{6}$/;
/** the id of a dataset of the site: a dandiset, and a word behind it where a dandiset has more than one */
const DATASET = /^\d{6}(-[a-z0-9]+)?$/;
/** the dandiset that a dataset of the site is in: its id is not always the number */
export const dandisetOf = (dataset: string): string => dataset.slice(0, 6);
const VERSION = /^(draft|\d+\.\d+\.\d+)$/;
/** a file next to index.json: no way out of its folder */
const FILE = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
/** a text in one line; numbers count as text, so that a section can be written as 12 */
const text = (x: unknown, n: number): string =>
  typeof x === 'string' || typeof x === 'number' ? String(x).replace(/\s+/g, ' ').trim().slice(0, n) : '';
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x.slice(0, MAX) : []);

export function parseIndex(json: unknown): Dataset[] {
  const o = obj(json);
  const seen = new Set<string>();
  return (o.v === 1 ? list(o.datasets) : []).map(obj).flatMap((d) => {
    const id = text(d.id, 40);
    const entries = d.entries === undefined ? '' : text(d.entries, 200);
    const file = FILE.test(entries) && entries.endsWith('.json');
    if (!DATASET.test(id) || seen.has(id) || (d.entries !== undefined && !file)) return [];
    seen.add(id);
    const citations = [d.citation, ...list(d.cite_also), ...list(obj(d.front).cite_also)].map((c) => text(c, 4000)).filter(Boolean);
    return [
      {
        id,
        name: text(d.name, 120) || `DANDI:${dandisetOf(id)}`,
        entries,
        license: text(d.license, 80),
        citations: [...new Set(citations)].slice(0, 10),
        ...(obj(d.front).view ? { view: obj(d.front).view } : {}),
      },
    ];
  });
}

function parseOpen(x: unknown, dataset: string, version: string, path: string): EntryOpen | null {
  const o = obj(x);
  if (Array.isArray(o.assets)) {
    const assets = o.assets.map(obj).map((a): SpecAsset | null => {
      const [asset, d, v] = [text(a.asset, 40), text(a.dandiset, 40) || dandisetOf(dataset), text(a.version, 40) || version];
      const at = placeIn(a.path ?? ((o.assets as unknown[]).length === 1 ? path : undefined));
      return UUID.test(asset) && DANDISET.test(d) && VERSION.test(v)
        ? { asset, dandiset: d, version: v, ...(at ? { path: at } : {}) }
        : null;
    });
    return assets.length && assets.every((a) => a)
      ? { assets: assets as SpecAsset[], ...(o.asCard === true ? { asCard: true } : {}) }
      : null;
  }
  try {
    const u = new URL(typeof o.neuroglancer === 'string' ? o.neuroglancer : '');
    return u.origin === NEUROGLANCER ? { neuroglancer: u.href, why: text(o.why, 200) } : null;
  } catch {
    return null;
  }
}

/** The entries of one dataset's file; `dropped`: how many did not check out. Throws when it is not such a file. */
export function parseEntries(json: unknown, dataset: string): { entries: Entry[]; dropped: number } {
  const o = obj(json);
  if (o.v !== 1 || o.dataset !== dataset) throw new Error(`the entries of ${dataset} are not in the form this page reads`);
  const version = VERSION.test(text(o.version, 40)) ? text(o.version, 40) : 'draft';
  const rows = list(o.entries);
  const seen = new Set<string>();
  const entries = rows.map(obj).flatMap((e): Entry[] => {
    const [p, f] = [obj(e.props), obj(e.facts)];
    const [id, subject, path, name] = [text(e.id, 200), text(p.subject, 80), text(e.path, 1000), text(e.name, 120)];
    const [section, contrast] = [text(f.section, 80), text(f.contrast, 80)];
    const sample = text(p.sample, 80) || section || name || path.slice(path.lastIndexOf('/') + 1);
    const open = parseOpen(e.open, dataset, version, path);
    if (!id || seen.has(id) || !subject || !sample || !open) return [];
    seen.add(id);
    const [date, thumb] = [text(p.date, 40), text(e.thumb, 300)];
    const from = f.from === 'measured' || f.from === 'stated' || f.from === 'assumed' ? f.from : undefined;
    const facts: Facts = {
      ...(section ? { section } : {}),
      ...(contrast ? { contrast } : {}),
      ...(typeof f.position === 'number' && Number.isFinite(f.position) ? { position: f.position } : {}),
      ...(Number.isSafeInteger(f.order) ? { order: f.order as number } : {}),
      ...(from ? { from } : {}),
    };
    return [
      {
        ...{ dataset, id, name, path, subject, sample, facts, open },
        region: text(p.region, 80) || null,
        note: text(e.note, 400),
        date: /^\d{4}(-\d{2}(-\d{2})?)?$/.test(date) ? date : '',
        thumb: FILE.test(thumb) && /\.(jpe?g|png|webp)$/i.test(thumb) ? thumb : null,
      },
    ];
  });
  return { entries, dropped: rows.length - entries.length };
}

/** The entries that the site has for a dataset, or for all (`''`); none when a file is missing or cannot be read. `base`: the folder of index.json. */
export async function siteEntries(base: string, dataset = ''): Promise<Entry[]> {
  const get = async (file: string): Promise<unknown> => {
    const r = await fetch(new URL(file, base).href);
    return r.ok ? r.json() : null;
  };
  try {
    const all = await Promise.all(
      parseIndex(await get('index.json'))
        .filter((d) => d.entries && (!dataset || d.id === dataset))
        .map(async (d) => parseEntries(await get(d.entries), d.id).entries)
        .map((p) => p.catch(() => [])),
    );
    return all.flat();
  } catch {
    return [];
  }
}
/** What the lists of the site say about these images, one by one; undefined for those they do not have. */
export const listedFacts = async (
  base: string,
  images: readonly { id: string; path: string; dandiset: string }[],
): Promise<(Facts | undefined)[]> => images.map(factsIn(await siteEntries(base)));
/** Whether an entry is the image that is open: file by file the same asset or the same path. */
export const isOpen = (e: Entry | undefined, files: readonly { asset: string; path: string }[]): boolean =>
  !!e &&
  'assets' in e.open &&
  e.open.assets.length === files.length &&
  e.open.assets.every((a, i) => a.asset === files[i]!.asset || (!!a.path && a.path === files[i]!.path));
/**
 * The entry of a dataset's list for an image of the archive: by its asset, else by its path in the same dandiset (a file that was uploaded again
 * has another asset). Without `dandiset` the entries are those of the image's own.
 */
export function entryIn(entries: readonly Entry[]): (image: { id: string; path: string; dandiset?: string }) => Entry | undefined {
  const one = entries.filter((e) => 'assets' in e.open && e.open.assets.length === 1);
  const byAsset = new Map(one.map((e) => [(e.open as { assets: SpecAsset[] }).assets[0]!.asset, e]));
  const from = (e: Entry) => (e.open as { assets: SpecAsset[] }).assets[0]!.dandiset;
  const byPath = new Map(one.filter((e) => e.path).flatMap((e) => ['', from(e)].map((d) => [`${d}/${e.path}`, e] as const)));
  return (i) => byAsset.get(i.id) ?? byPath.get(`${i.dandiset ?? ''}/${i.path}`);
}
/** What a dataset's list says about an image of the archive. */
export function factsIn(entries: readonly Entry[]): (image: { id: string; path: string; dandiset?: string }) => Facts | undefined {
  const of = entryIn(entries);
  return (i) => of(i)?.facts;
}

/**
 * What the file name of an entry says otherwise: its stain, or the number of its section. For the test of the lists (entries.test.ts),
 * so that a wrong line is seen before people annotate the wrong image. `same`: other words for a stain, by the word in the file name.
 */
export function differsFromName(e: Entry, same: Record<string, readonly string[]> = {}): string[] {
  const own = bidsProperties(e.path);
  const stain = /_(?:stain|ce)-/.test(e.path) ? String(own.contrast) : '';
  const said = e.facts.contrast ?? '';
  const out: string[] = [];
  // a tracer in bright and dark field: the list may tell the images apart by how they were taken, which the file name ends with
  if (stain && said && said !== own.suffix && stain.toLowerCase() !== said.toLowerCase() && !same[stain]?.includes(said))
    out.push(`contrast ${said}, file ${stain}`);
  const number = (x: unknown) => /^\D*0*(\d+)$/.exec(String(x ?? ''))?.[1];
  const [a, b] = [number(e.facts.section), number(own.sample)];
  if (a !== undefined && b !== undefined && a !== b) out.push(`section ${a}, file ${b}`);
  return out;
}
