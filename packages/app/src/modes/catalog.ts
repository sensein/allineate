// Explore mode (issue #150): the DANDI 000108 catalog, pure (no DOM, no network). demo/catalog.json is built by
// scripts/build_catalog.py from the DANDI API listing and each slab's BIDS sidecar; the page reads it, groups its rows into
// samples (one slab, all its stains), filters them, and fetches each sidecar itself (S3, which the page's CSP allows) for
// the details. Everything read from the catalog or a sidecar is checked here, so the DOM code only ever sees plain strings
// and numbers.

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
}
export interface Catalog {
  dandiset: string;
  version: string;
  built: string;
  slabs: CatalogSlab[];
}
/** A sample: one slab of tissue from one subject, with every stain imaged on it. */
export interface Sample {
  key: string;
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
  sub?: string;
  stain?: string;
  /** a region the catalog states, or NO_REGION */
  region?: string;
  /** text in the subject or sample id */
  text?: string;
}

export const PRIMARY_STAINS = ['YO', 'NN', 'LEC'];
export const STAIN_NOTES: Record<string, string> = { YO: 'nuclei', NN: 'NeuN', LEC: 'vessels' };
export const NO_REGION = '(not stated)';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[A-Za-z0-9._-]{1,64}$/;

export const stainOrder = (a: string, b: string): number => {
  const ia = PRIMARY_STAINS.indexOf(a);
  const ib = PRIMARY_STAINS.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
};

const str = (v: unknown, re = ID): string | null => (typeof v === 'string' && re.test(v) ? v : null);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Validate demo/catalog.json; rows that do not check out are dropped (counted in `dropped`). */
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

/** Group slabs into samples (subject, sample), primary subjects and stains first, samples in numeric order. */
export function samplesOf(slabs: readonly CatalogSlab[]): Sample[] {
  const by = new Map<string, CatalogSlab[]>();
  for (const s of slabs) {
    const k = `${s.sub}/${s.sample}`;
    const list = by.get(k);
    if (list) list.push(s);
    else by.set(k, [s]);
  }
  const out: Sample[] = [];
  for (const [key, list] of by) {
    list.sort((a, b) => stainOrder(a.stain, b.stain));
    const first = list[0]!;
    const dates = list
      .flatMap((s) => s.sessions.map(sessionDate))
      .filter(Boolean)
      .sort();
    out.push({
      key,
      sub: first.sub,
      sample: first.sample,
      stains: list,
      region: list.find((s) => s.region)?.region ?? null,
      bytes: list.reduce((a, s) => a + s.bytes, 0),
      strips: Math.max(...list.map((s) => s.strips)),
      voxel: list.find((s) => s.voxel)?.voxel ?? null,
      date: dates[0] ?? '',
    });
  }
  const subRank = (s: string) => (s === 'MITU01' ? '' : s); // the BICCN dashboard's subject first, as the shell does
  return out.sort((a, b) => {
    const s = subRank(a.sub).localeCompare(subRank(b.sub));
    if (s) return s;
    const na = Number(a.sample);
    const nb = Number(b.sample);
    return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.sample.localeCompare(b.sample, undefined, { numeric: true });
  });
}

/** The values each filter can take, from the samples. */
export function filterOptions(samples: readonly Sample[]): { subs: string[]; stains: string[]; regions: string[] } {
  const subs = [...new Set(samples.map((s) => s.sub))];
  const stains = [...new Set(samples.flatMap((s) => s.stains.map((x) => x.stain)))].sort(stainOrder);
  const regions = [...new Set(samples.map((s) => s.region ?? NO_REGION))].sort((a, b) =>
    a === NO_REGION ? 1 : b === NO_REGION ? -1 : a.localeCompare(b),
  );
  return { subs, stains, regions };
}

export function filterSamples(samples: readonly Sample[], f: Filters): Sample[] {
  const text = (f.text ?? '').trim().toLowerCase();
  return samples.filter(
    (s) =>
      (!f.sub || s.sub === f.sub) &&
      (!f.stain || s.stains.some((x) => x.stain === f.stain)) &&
      (!f.region || (s.region ?? NO_REGION) === f.region) &&
      (!text || `${s.sub} ${s.sample}`.toLowerCase().includes(text)),
  );
}

/** The stain a sample opens with: the stain filter's, else the first primary stain it has. */
export function openStain(s: Sample, wanted?: string): CatalogSlab {
  return s.stains.find((x) => x.stain === wanted) ?? s.stains[0]!;
}

/** The other stains imaged in the same acquisition (session) as `primary`: they share its strips, so they overlay as channels. */
export function channelsWith(s: Sample, primary: CatalogSlab): CatalogSlab[] {
  const ses = primary.sessions[0];
  return s.stains.filter((x) => x !== primary && ses !== undefined && x.sessions.includes(ses));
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
