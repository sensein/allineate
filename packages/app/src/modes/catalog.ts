// Explore mode (issue #150): the DANDI 000108 catalog, pure (no DOM, no network). The page lists the dandiset live from the
// DANDI API (listing pages checked here: parseListingPage, nextListingUrl; joined by liveCatalog) and falls back to
// packages/app/site/catalog.json, a snapshot built by scripts/build_catalog.py from the same listing and each slab's BIDS sidecar, when
// the API does not answer. It groups the rows into samples (one slab, all its stains), filters them, and fetches each
// sidecar itself (S3) for the details. Everything read from the API, the catalog or a sidecar is checked here, so the DOM
// code only ever sees plain strings and numbers.

import type { Dataset, Entry } from '../entries.js';

/** the dataset that the page has built in; license and citation as the archive gives them, the authors shortened */
export const BUILT_IN: Dataset = {
  id: '000108',
  name: 'Light sheet imaging of the human brain',
  entries: '000108.json', // its photos; the slabs are listed live
  license: 'CC-BY-4.0',
  citations: [
    'Park, Juhyuk; et al. (2026) Light sheet imaging of the human brain (Version draft) [Data set]. DANDI Archive. ' +
      'https://dandiarchive.org/dandiset/000108/draft',
  ],
};

/** One (subject, sample, stain) slab, as the catalog lists it. */
export interface CatalogSlab {
  sub: string;
  sample: string;
  stain: string;
  sessions: string[];
  strips: number;
  bytes: number;
  /** the sidecar's DANDI blob id (a UUID), or null */
  sidecar: string | null;
  /** the sidecar's PixelSize (um; x, y, z), or null */
  voxel: [number, number, number] | null;
  /** the body part the sidecar states (BodyPartDetails, else BodyPart), or null */
  region: string | null;
  /** zarr ids of its strips that have no metadata (.zattrs) on S3: incomplete uploads, left out of thumbnails and views */
  broken: string[];
  /** an image of another dataset (entries.ts); left out for the built-in one */
  entry?: Entry;
}
export interface Catalog {
  dandiset: string;
  version: string;
  built: string;
  slabs: CatalogSlab[];
  /** listed live from the DANDI API (else the snapshot, packages/app/site/catalog.json) */
  live?: boolean;
}
/** A sample: one slab of tissue from one subject, with every stain imaged on it. */
export interface Sample {
  /** unique over the datasets */
  key: string;
  dataset: string;
  sub: string;
  sample: string;
  /** its stains, primary stains first (YO, NN, LEC), then alphabetical */
  stains: CatalogSlab[];
  region: string | null;
  bytes: number;
  strips: number;
  voxel: [number, number, number] | null;
  /** the first acquisition date of any of its stains (YYYY-MM-DD), or '' */
  date: string;
}
export interface Filters {
  dataset?: string;
  sub?: string;
  stain?: string;
  /** a region the catalog states, or NO_REGION */
  region?: string;
  /** text in the subject or sample id */
  text?: string;
}

export const PRIMARY_STAINS = ['YO', 'NN', 'LEC'];
export { STAIN_NOTES } from '../stains.js';
/** other words for the stains above, so that an image whose file name says "stain-NN" stands with them, however its entry puts it */
export const STAIN_WORDS: Record<string, readonly string[]> = {
  YO: ['nuclei', 'YOYO-1'],
  NN: ['neurons', 'NeuN'],
  LEC: ['vessels', 'blood vessels', 'lectin'],
};
const stainOf = (e: Entry): string => {
  const said = e.facts.contrast ?? '';
  const file = /_stain-([A-Za-z0-9]+)/.exec(e.path)?.[1] ?? '';
  return STAIN_WORDS[file]?.includes(said) ? file : said;
};
export const NO_REGION = '(not stated)';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[A-Za-z0-9._-]{1,64}$/;

/** a photo of the section, not a stain: it stands last, and opens only when it is asked for */
export const PHOTO = 'photo';
export const stainsOf = (s: Sample): CatalogSlab[] => s.stains.filter((x) => x.stain !== PHOTO);
export const stainOrder = (a: string, b: string): number => {
  if ((a === PHOTO) !== (b === PHOTO)) return a === PHOTO ? 1 : -1;
  const ia = PRIMARY_STAINS.indexOf(a);
  const ib = PRIMARY_STAINS.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
};

const str = (v: unknown, re = ID): string | null => (typeof v === 'string' && re.test(v) ? v : null);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Validate packages/app/site/catalog.json; rows that do not check out are dropped (counted in `dropped`). */
export function parseCatalog(json: unknown): Catalog & { dropped: number } {
  const o = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const rows = Array.isArray(o.slabs) ? o.slabs : [];
  const slabs: CatalogSlab[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const sub = str(r.sub);
    const sample = str(r.sample);
    const stain = str(r.stain);
    if (!sub || !sample || !stain) continue;
    const sessions = Array.isArray(r.sessions) ? r.sessions.map((s) => str(s)).filter((s): s is string => !!s) : [];
    const vox = Array.isArray(r.voxel) && r.voxel.length === 3 && r.voxel.every((v) => finite(v) && v > 0) ? (r.voxel as number[]) : null;
    const region = typeof r.region === 'string' && r.region.trim() && r.region.length <= 80 ? r.region.trim() : null;
    slabs.push({
      sub,
      sample,
      stain,
      sessions,
      strips: finite(r.strips) && r.strips > 0 ? Math.round(r.strips) : 0,
      bytes: finite(r.bytes) && r.bytes >= 0 ? r.bytes : 0,
      sidecar: str(r.sidecar, UUID),
      voxel: vox ? [vox[0]!, vox[1]!, vox[2]!] : null,
      region,
      broken: Array.isArray(r.broken) ? r.broken.map((s) => str(s, UUID)).filter((s): s is string => !!s) : [],
    });
  }
  return {
    dandiset: str(o.dandiset) ?? '000108',
    version: str(o.version) ?? 'draft',
    built: typeof o.built === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.built) ? o.built : '',
    slabs,
    dropped: rows.length - slabs.length,
  };
}

/** `20210919h18m20s55` -> `2021-09-19` ('' if it is not a session label). */
export const sessionDate = (s: string): string => (/^\d{8}/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '');

/** one acquisition of a slab in one stain */
export interface Acquisition<T> {
  session: string;
  /** its date, with the time when another one is of the same day */
  when: string;
  strips: T[];
  /** how many different strips (one can be imaged twice) */
  count: number;
}
/** The acquisitions of a slab in one stain: the whole ones (with the most strips) first, and of those the newest first. */
export function acquisitionsOf<T extends { zarr: string; sub: string; sample: string; stain: string; session: string; chunk: number }>(
  rows: readonly T[],
  slab: Pick<CatalogSlab, 'sub' | 'sample' | 'stain'>,
  left: readonly string[] = [],
): Acquisition<T>[] {
  const by = new Map<string, T[]>();
  for (const r of rows) {
    if (r.sub !== slab.sub || r.sample !== slab.sample || r.stain !== slab.stain || left.includes(r.zarr)) continue;
    by.set(r.session, [...(by.get(r.session) ?? []), r]);
  }
  const day = (session: string) => sessionDate(session) || session;
  const time = (session: string) => session.replace(/^\d{8}h(\d\d)m(\d\d).*$|^.*$/, (_, h, m) => (h ? ` ${h}:${m}` : ''));
  const days = [...by.keys()].map(day);
  return [...by]
    .map(([session, strips]) => ({
      session,
      when: day(session) + (days.filter((x) => x === day(session)).length > 1 ? time(session) : ''),
      strips: strips.sort((a, b) => a.chunk - b.chunk),
      count: new Set(strips.map((r) => r.chunk)).size,
    }))
    .sort((a, b) => b.count - a.count || b.session.localeCompare(a.session));
}

/** the built-in dataset first */
export const datasetOrder = (a: string, b: string): number => Number(b === BUILT_IN.id) - Number(a === BUILT_IN.id) || a.localeCompare(b);
/** the BICCN dashboard's subject first, as the shell does */
export const subjectOrder = (a: string, b: string): number => {
  const rank = (s: string) => (s === 'MITU01' ? '' : s);
  return rank(a).localeCompare(rank(b));
};
/** um along the cut and how it is known, by subject and sample (packages/app/site/positions.json, scripts/build_positions.py) */
export type Positions = Record<string, Record<string, [number, 'measured' | 'assumed']>>;
export function parsePositions(json: unknown): Positions {
  const out: Positions = {};
  const subjects = (json as { subjects?: unknown } | null)?.subjects;
  if (!subjects || typeof subjects !== 'object') return out;
  for (const [sub, list] of Object.entries(subjects as Record<string, unknown>)) {
    if (!ID.test(sub) || !list || typeof list !== 'object') continue;
    const rows = Object.entries(list as Record<string, unknown>).filter(
      (r): r is [string, [number, 'measured' | 'assumed']] =>
        ID.test(r[0]) && Array.isArray(r[1]) && finite(r[1][0]) && (r[1][1] === 'measured' || r[1][1] === 'assumed'),
    );
    out[sub] = Object.fromEntries(rows);
  }
  return out;
}

/** The images of other datasets as rows of the list. */
export const slabsOfEntries = (entries: readonly Entry[]): CatalogSlab[] =>
  entries.map((entry) => ({
    sub: entry.subject,
    sample: entry.sample,
    stain: stainOf(entry),
    sessions: [],
    strips: 0,
    bytes: 0,
    sidecar: null,
    voxel: null,
    region: entry.region,
    broken: [],
    entry,
  }));
/** whether this page can open it */
export const canOpen = (s: CatalogSlab): boolean => !s.entry || 'assets' in s.entry.open;

/**
 * The piece of tissue that a sample name stands for. In sub-U01hm15x the archive writes the stain into it ("mEhm11206x15R2_YO"): the
 * images of one slab then stand together. To open an image, the name as the archive has it (CatalogSlab.sample) is used.
 */
export const tissueOf = (sample: string, stain: string): string =>
  stain && sample.length > stain.length + 1 && sample.toLowerCase().endsWith(`_${stain.toLowerCase()}`)
    ? sample.slice(0, -stain.length - 1)
    : sample;

/** Group slabs into samples (subject, sample), primary subjects and stains first, samples in numeric order. */
export function samplesOf(slabs: readonly CatalogSlab[]): Sample[] {
  const by = new Map<string, CatalogSlab[]>();
  for (const s of slabs) {
    const k = `${s.entry && s.entry.dataset !== BUILT_IN.id ? `${s.entry.dataset}:` : ''}${s.sub}/${tissueOf(s.sample, s.stain)}`;
    const list = by.get(k);
    if (list) list.push(s);
    else by.set(k, [s]);
  }
  const out: Sample[] = [];
  for (const [key, list] of by) {
    list.sort((a, b) => stainOrder(a.stain, b.stain));
    const first = list[0]!;
    const dates = list
      .flatMap((s) => (s.entry ? [s.entry.date] : s.sessions.map(sessionDate)))
      .filter(Boolean)
      .sort();
    out.push({
      key,
      dataset: first.entry?.dataset ?? BUILT_IN.id,
      sub: first.sub,
      sample: tissueOf(first.sample, first.stain),
      stains: list,
      region: list.find((s) => s.region)?.region ?? null,
      bytes: list.reduce((a, s) => a + s.bytes, 0),
      strips: Math.max(...list.map((s) => s.strips)),
      voxel: list.find((s) => s.voxel)?.voxel ?? null,
      date: dates[0] ?? '',
    });
  }
  return out.sort((a, b) => {
    const s = datasetOrder(a.dataset, b.dataset) || subjectOrder(a.sub, b.sub);
    if (s) return s;
    const na = Number(a.sample);
    const nb = Number(b.sample);
    return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.sample.localeCompare(b.sample, undefined, { numeric: true });
  });
}

/** The values each filter can take, from the samples. */
export function filterOptions(samples: readonly Sample[]): { subs: string[]; stains: string[]; regions: string[] } {
  const subs = [...new Set(samples.map((s) => s.sub))];
  const stains = [...new Set(samples.flatMap((s) => s.stains.map((x) => x.stain)))].filter(Boolean).sort(stainOrder);
  const regions = [...new Set(samples.map((s) => s.region ?? NO_REGION))].sort((a, b) =>
    a === NO_REGION ? 1 : b === NO_REGION ? -1 : a.localeCompare(b),
  );
  return { subs, stains, regions };
}

export function filterSamples(samples: readonly Sample[], f: Filters): Sample[] {
  const text = (f.text ?? '').trim().toLowerCase();
  return samples.filter(
    (s) =>
      (!f.dataset || s.dataset === f.dataset) &&
      (!f.sub || s.sub === f.sub) &&
      (!f.stain || s.stains.some((x) => x.stain === f.stain)) &&
      (!f.region || (s.region ?? NO_REGION) === f.region) &&
      (!text || [s.sub, s.sample, ...s.stains.map((x) => x.entry?.name ?? x.sample)].join(' ').toLowerCase().includes(text)),
  );
}

/** The stain a sample opens with: the stain filter's, else the first primary stain it has. */
export function openStain(s: Sample, wanted?: string): CatalogSlab {
  const can = s.stains.filter(canOpen);
  const of = can.length ? can : s.stains;
  return of.find((x) => x.stain === wanted) ?? of[0]!;
}

/** The other stains imaged in the same acquisition (session) as `primary`: they share its strips, so they overlay as channels. */
export function channelsWith(s: Sample, primary: CatalogSlab): CatalogSlab[] {
  const ses = primary.sessions[0];
  // the viewer finds the others by the same sample name
  return s.stains.filter((x) => x !== primary && x.sample === primary.sample && ses !== undefined && x.sessions.includes(ses));
}

export function formatBytes(n: number): string {
  if (!(n > 0)) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}

export const formatVoxel = (v: readonly number[] | null): string => (v ? `${v.map((x) => +x.toFixed(3)).join(' x ')} µm` : '');

/** The DANDI S3 URL of a blob (the sidecars are blobs); null unless `id` is a UUID. */
export function blobUrl(id: string | null): string | null {
  return id && UUID.test(id) ? `https://dandiarchive.s3.amazonaws.com/blobs/${id.slice(0, 3)}/${id.slice(3, 6)}/${id}` : null;
}

/** Sidecar fields shown in a sample's details, as [label, text] rows. Only known keys, only plain values. */
const SIDECAR_FIELDS: [string, string][] = [
  ['PixelSize', 'Voxel (sidecar)'],
  ['FieldOfView', 'Field of view'],
  ['BodyPartDetails', 'Region'],
  ['Pathology', 'Pathology'],
  ['SampleFixation', 'Fixation'],
  ['SampleEmbedding', 'Embedding'],
  ['SampleExtractionInstitution', 'Tissue from'],
  ['InstitutionName', 'Imaged at'],
  ['StationName', 'Microscope'],
  ['Magnification', 'Magnification'],
  ['NumericalAperture', 'Numerical aperture'],
  ['Immersion', 'Immersion'],
  ['SliceThickness', 'Slab thickness'],
];
export function sidecarRows(json: unknown): [string, string][] {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return [];
  const o = json as Record<string, unknown>;
  const unit = typeof o.PixelSizeUnits === 'string' && o.PixelSizeUnits.length < 8 ? o.PixelSizeUnits.replace(/^um$/, 'µm') : 'µm';
  const rows: [string, string][] = [];
  for (const [k, label] of SIDECAR_FIELDS) {
    const v = o[k];
    let text = '';
    if (typeof v === 'string') text = v.slice(0, 120);
    else if (finite(v)) text = k === 'SliceThickness' ? `${v} ${unit}` : String(v);
    else if (Array.isArray(v) && v.length <= 4 && v.every(finite))
      text = `${v.map((x) => +(+x).toFixed(3)).join(' x ')}${k === 'PixelSize' || k === 'FieldOfView' ? ' ' + unit : ''}`;
    if (text) rows.push([label, text]);
  }
  return rows;
}

// ------------------------------------------------------------ the live listing (DANDI API)

export const DANDI_API = 'https://api.dandiarchive.org';
const API_HOST = 'api.dandiarchive.org';
export const LISTING = `${DANDI_API}/api/dandisets/000108/versions/draft/assets/`;
/** 1000 assets a page: 000108 has under 9000 */
export const LISTING_MAX_PAGES = 50;
export const listingUrl = (glob: string): string => `${LISTING}?page_size=1000&glob=${encodeURIComponent(glob)}`;

/** One asset of a listing page, checked: a BIDS path, its zarr or blob id (UUIDs) and its size. */
export interface ListedAsset {
  path: string;
  zarr: string | null;
  blob: string | null;
  size: number;
}

/** A listing page's `next` link: null at the end; an error unless it is an https URL on the DANDI API host. */
export function nextListingUrl(next: unknown): string | null {
  if (next === null || next === undefined || next === '') return null;
  let u: URL | null;
  try {
    u = typeof next === 'string' ? new URL(next) : null;
  } catch {
    u = null;
  }
  if (!u || u.protocol !== 'https:' || u.hostname !== API_HOST || u.port || u.username || u.password)
    throw new Error('listing: refusing to follow a next link off the DANDI API');
  return u.href;
}

const PATH = /^[A-Za-z0-9._/-]{1,300}$/;
/** A listing page: its checked assets (others dropped) and its next link. */
export function parseListingPage(json: unknown): { results: ListedAsset[]; next: string | null } {
  const o = (json && typeof json === 'object' && !Array.isArray(json) ? json : null) as Record<string, unknown> | null;
  if (!o || !Array.isArray(o.results)) throw new Error('listing: not a DANDI asset page');
  const results: ListedAsset[] = [];
  for (const r of o.results as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const path = str(r.path, PATH);
    if (!path || path.includes('..')) continue;
    results.push({ path, zarr: str(r.zarr, UUID), blob: str(r.blob, UUID), size: finite(r.size) && r.size >= 0 ? r.size : 0 });
  }
  return { results, next: nextListingUrl(o.next) };
}

const STRIP =
  /^sub-([A-Za-z0-9]+)\/ses-([A-Za-z0-9]+)\/micr\/sub-\1_ses-\2_sample-([A-Za-z0-9]+)_stain-([A-Za-z0-9]+)_run-\d+_chunk-(\d+)_SPIM\.ome\.zarr$/;
/** A strip's BIDS path -> its entities, or null. */
export function parseStripPath(path: string): { sub: string; session: string; sample: string; stain: string; chunk: number } | null {
  const m = STRIP.exec(path);
  return m ? { sub: m[1]!, session: m[2]!, sample: m[3]!, stain: m[4]!, chunk: Number(m[5]) } : null;
}

/** A strip of the page's asset table (packages/app/site/assets.json): its zarr id and the labels the page opens it by. */
export interface TableStrip {
  zarr: string;
  sub: string;
  sample: string;
  stain: string;
  session: string;
  chunk: number;
}

/**
 * The catalog from the live listing: one row per (subject, sample, stain) of the page's asset table (`table`, the strips it
 * can open, matched to the listing by zarr id, so the labels are the ones the page opens by), with sessions, strips, bytes
 * and the sidecar's blob id (the *_SPIM.json next to its first strip) from the listing. The voxel size, region and
 * incomplete strips are not in the listing: they come from the snapshot's row for the same slab (null for a slab the
 * snapshot does not have). `extra`: slabs listed that the table does not have (the page cannot open them yet).
 */
export function liveCatalog(
  zarrs: readonly ListedAsset[],
  sidecars: readonly ListedAsset[],
  snapshot: Catalog,
  table: readonly TableStrip[],
  built: string,
): Catalog & { extra: number } {
  const blobs = new Map(sidecars.filter((s) => s.blob).map((s) => [s.path, s.blob!]));
  const prev = new Map(snapshot.slabs.map((s) => [`${s.sub}/${s.sample}/${s.stain}`, s]));
  const byZarr = new Map(table.map((t) => [t.zarr, t]));
  const groups = new Map<string, { a: ListedAsset; t: TableStrip }[]>();
  const others = new Set<string>();
  for (const a of zarrs) {
    if (!a.zarr) continue;
    const t = byZarr.get(a.zarr);
    if (!t) {
      const p = parseStripPath(a.path);
      others.add(p ? `${p.sub}/${p.sample}/${p.stain}` : a.zarr);
      continue;
    }
    const k = `${t.sub}/${t.sample}/${t.stain}`;
    const list = groups.get(k);
    if (list) list.push({ a, t });
    else groups.set(k, [{ a, t }]);
  }
  const slabs: CatalogSlab[] = [];
  for (const k of [...groups.keys()].sort()) {
    const xs = groups.get(k)!.sort((x, y) => x.t.session.localeCompare(y.t.session) || x.t.chunk - y.t.chunk);
    const first = xs[0]!;
    const old = prev.get(k);
    const ids = new Set(xs.map((x) => x.a.zarr));
    slabs.push({
      sub: first.t.sub,
      sample: first.t.sample,
      stain: first.t.stain,
      sessions: [...new Set(xs.map((x) => x.t.session))].sort(),
      strips: xs.length,
      bytes: xs.reduce((n, x) => n + x.a.size, 0),
      sidecar: blobs.get(first.a.path.replace(/\.ome\.zarr$/, '.json')) ?? null,
      voxel: old?.voxel ?? null,
      region: old?.region ?? null,
      broken: (old?.broken ?? []).filter((z) => ids.has(z)),
    });
  }
  // a slab of the table that is also listed under other ids is not "extra"
  for (const k of groups.keys()) others.delete(k);
  return {
    dandiset: '000108',
    version: 'draft',
    built: /^\d{4}-\d{2}-\d{2}$/.test(built) ? built : '',
    slabs,
    live: true,
    extra: others.size,
  };
}
