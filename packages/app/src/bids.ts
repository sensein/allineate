// What BIDS names and side files say about an image (issue #269), as the properties of a collection (core collection.ts). Pure.
import type { Properties, PropertyInfo } from '@allineate/core';

export const IMAGE_PROPERTIES: readonly PropertyInfo[] = [
  { key: 'subject', label: 'Subject', type: 'text' },
  { key: 'session', label: 'Session', type: 'text' },
  { key: 'sample', label: 'Sample', type: 'text' },
  { key: 'section', label: 'Section', type: 'text' },
  { key: 'contrast', label: 'Stain or contrast', type: 'text' },
  { key: 'position', label: 'Position (um)', type: 'number' },
  { key: 'acquisition', label: 'Acquisition', type: 'text' },
  { key: 'chunk', label: 'Part', type: 'text' },
  { key: 'suffix', label: 'Kind', type: 'text' },
  { key: 'format', label: 'Format', type: 'text' },
  { key: 'size', label: 'File size (bytes)', type: 'number' },
  { key: 'date', label: 'Added', type: 'date' },
];
const ENTITY: Record<string, string> = {
  sub: 'subject',
  ses: 'session',
  sample: 'sample',
  stain: 'contrast',
  ce: 'contrast',
  acq: 'acquisition',
  chunk: 'chunk',
  run: 'run',
  desc: 'description',
};
/** contrasts that BIDS writes as the suffix */
const SUFFIX_CONTRAST: Record<string, string> = {
  BF: 'brightfield',
  DF: 'darkfield',
  PC: 'phase contrast',
  DIC: 'interference contrast',
  FLUO: 'fluorescence',
  CONF: 'confocal',
  PLI: 'polarized light',
  TEM: 'electron (TEM)',
  SEM: 'electron (SEM)',
  '2PE': 'two-photon',
  SPIM: 'light sheet',
  photo: 'photo',
};
const EXT = /(\.ome)?\.(tiff?|png|jpe?g|zarr|btf|nii(?:\.gz)?)$/i;

/** the file name without folder and image extension */
export const stemOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(EXT, '');
/** `sub-x_sample-y_stain-z_FLUO` -> properties; names that are not BIDS give what they can */
export function bidsProperties(path: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const parts = stemOf(path).split('_');
  for (const p of parts) {
    const m = p.match(/^([a-zA-Z]+)-(.+)$/);
    const key = m && ENTITY[m[1]!];
    if (key && m) out[key] = m[2]!;
  }
  const last = parts[parts.length - 1] ?? '';
  if (parts.length > 1 && /^[A-Za-z0-9]+$/.test(last)) {
    out.suffix = last;
    if (out.contrast === undefined && SUFFIX_CONTRAST[last]) out.contrast = SUFFIX_CONTRAST[last];
  }
  const e = path.match(EXT);
  if (e)
    out.format = (e[1] ? 'OME-' : '') + { t: 'TIFF', p: 'PNG', j: 'JPEG', z: 'Zarr', b: 'TIFF', n: 'NIfTI' }[e[2]!.toLowerCase()[0] as 't'];
  return out;
}

const UNIT: Record<string, number> = { um: 1, '\u00b5m': 1, '\u03bcm': 1, micrometer: 1, micrometers: 1, micron: 1, nm: 1e-3, mm: 1e3 };
/** What a BIDS microscopy side file says: pixel size in um (z, y, x; null: not said), slice thickness in um, stain. */
export function sideFile(json: unknown): { voxel: [number | null, number | null, number | null]; thickness?: number; contrast?: string } {
  const j = (json && typeof json === 'object' && !Array.isArray(json) ? json : {}) as Record<string, unknown>;
  const u = UNIT[String(j.PixelSizeUnits ?? 'um').trim()];
  const good = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && u ? v * u : null);
  // BIDS gives [X, Y] or [X, Y, Z]; some files give one number
  const p = Array.isArray(j.PixelSize) ? j.PixelSize : [j.PixelSize, j.PixelSize];
  const t = typeof j.SliceThickness === 'number' && j.SliceThickness > 0 ? j.SliceThickness : undefined;
  const s = Array.isArray(j.SampleStaining) ? j.SampleStaining.filter((x) => typeof x === 'string').join(', ') : j.SampleStaining;
  return {
    voxel: [good(p[2]), good(p[1]), good(p[0])],
    ...(t !== undefined ? { thickness: t } : {}),
    ...(typeof s === 'string' && s.trim() ? { contrast: s.trim().slice(0, 80) } : {}),
  };
}
/**
 * The side files among `files` (one folder, at or above the image's) that say something about an image, the closest to it first: the same
 * suffix, and no name part that the image does not have (`sub-1_SEM.json` holds for `sub-1_sample-2_SEM.png`).
 */
export function inheritedFrom(image: string, files: readonly string[]): string[] {
  const parts = stemOf(image).split('_');
  const own = new Set(parts);
  const last = parts[parts.length - 1];
  const parts_ = (f: string) => f.slice(f.lastIndexOf('/') + 1, -5).split('_');
  return files
    .filter((f) => {
      if (!/\.json$/.test(f)) return false;
      const p = parts_(f);
      return p[p.length - 1] === last && p.every((x) => own.has(x));
    })
    .sort((a, b) => parts_(b).length - parts_(a).length);
}
/** natural order: "s2" before "s10" */
const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const byName = (a: string, b: string): number => natural.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
/** items in the order of a property, then by path; items without it come last */
export function ordered<T extends { path: string; props: Properties }>(items: readonly T[], key: string | null): T[] {
  const v = (t: T) => (key ? t.props[key] : undefined);
  return [...items].sort((a, b) => {
    const x = v(a);
    const y = v(b);
    if (x !== undefined && y !== undefined && x !== y)
      return typeof x === 'number' && typeof y === 'number' ? x - y : byName(String(x), String(y));
    if ((x === undefined) !== (y === undefined)) return x === undefined ? 1 : -1;
    return byName(a.path, b.path);
  });
}
