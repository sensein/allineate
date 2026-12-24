// The image series of an OME-TIFF: which page holds which plane, and the sizes, from the OME-XML in its first page.
import { startTags, type Tag } from './xml.js';
import { READ_LIMITS, ReadError } from './types.js';

export interface OmeSeries {
  name: string;
  sizes: { x: number; y: number; z: number; c: number; t: number };
  /** um; null when the file does not say, or says it in a unit without a length (pixel, reference frame) */
  voxel: [number | null, number | null, number | null];
  channels: { name: string; color?: string; samples: number }[];
  /** the page of plane (z, channel, time) */
  page(z: number, c: number, t: number): number | undefined;
}
const UM: Record<string, number> = {
  '\u00b5m': 1,
  '\u03bcm': 1,
  um: 1,
  micron: 1,
  nm: 1e-3,
  mm: 1e3,
  cm: 1e4,
  m: 1e6,
  pm: 1e-6,
  '\u00c5': 1e-4,
  in: 25400,
  ft: 304800,
};
const num = (v: string | undefined): number | null => (v !== undefined && Number.isFinite(+v) && +v > 0 ? +v : null);
const int = (v: string | undefined, d: number) => (v !== undefined && /^\d+$/.test(v) ? +v : d);
function size(t: Tag, axis: string): number | null {
  const v = num(t.attrs[`PhysicalSize${axis}`]);
  const u = UM[t.attrs[`PhysicalSize${axis}Unit`] ?? 'um'];
  return v !== null && u !== undefined ? v * u : null;
}
/** OME colors are signed 32-bit RGBA. */
const color = (v: string | undefined): string | undefined =>
  v !== undefined && /^-?\d+$/.test(v) ? '#' + ((+v >>> 8) & 0xffffff).toString(16).padStart(6, '0') : undefined;

/** `fileName`: this file's name, to tell a set of files from one. Throws a ReadError for what this page cannot read. */
export function omeSeries(xml: string, fileName: string): OmeSeries[] {
  const out: OmeSeries[] = [];
  let image: Tag | null = null;
  let cur: { px: Tag; name: string; channels: OmeSeries['channels']; pages: Map<string, number>; any: boolean; next: number } | null = null;
  let data: Tag | null = null;
  let named = 0; // planes that TiffData elements have named so far
  const sizes = (px: Tag) => {
    const s = {
      x: int(px.attrs.SizeX, 0),
      y: int(px.attrs.SizeY, 0),
      z: int(px.attrs.SizeZ, 1),
      c: int(px.attrs.SizeC, 1),
      t: int(px.attrs.SizeT, 1),
    };
    if (!(s.z > 0 && s.c > 0 && s.t > 0) || s.z * s.c * s.t > READ_LIMITS.omePlanes || s.c > 64)
      throw new ReadError(`the OME description names ${s.z} planes, ${s.c} channels and ${s.t} time points, more than this page reads`);
    return s;
  };
  const close = () => {
    if (!cur) return;
    const { px, name, channels, pages, any } = cur;
    const s = sizes(px);
    if (!channels.length) for (let i = 0; i < s.c; i++) channels.push({ name: `channel ${i + 1}`, samples: 1 });
    const planes = channels.length; // an RGB channel has three samples and one page
    const order = (px.attrs.DimensionOrder ?? 'XYZCT').slice(2);
    const n: Record<string, number> = { Z: s.z, C: planes, T: s.t };
    const stride = (k: string) => [...order.slice(0, order.indexOf(k))].reduce((a, q) => a * (n[q] ?? 1), 1);
    const at = (z: number, c: number, t: number) => z * stride('Z') + c * stride('C') + t * stride('T');
    const first = out.reduce((a, q) => a + q.sizes.z * q.channels.length * q.sizes.t, 0);
    out.push({
      name,
      sizes: s,
      voxel: [size(px, 'Z'), size(px, 'Y'), size(px, 'X')],
      channels,
      page: (z, c, t) => (any ? pages.get(`${z},${c},${t}`) : first + at(z, c, t)),
    });
    cur = null;
  };
  for (const t of startTags(xml)) {
    if (t.name === 'Image') {
      close();
      image = t;
    } else if (t.name === 'Pixels' && image) {
      sizes(t);
      cur = {
        px: t,
        name: image.attrs.Name || image.attrs.ID || `image ${out.length + 1}`,
        channels: [],
        pages: new Map(),
        any: false,
        next: 0,
      };
    } else if (t.name === 'Channel' && cur) {
      const c = color(t.attrs.Color);
      cur.channels.push({
        name: t.attrs.Name || `channel ${cur.channels.length + 1}`,
        samples: int(t.attrs.SamplesPerPixel, 1),
        ...(c ? { color: c } : {}),
      });
    } else if (t.name === 'TiffData' && cur) {
      data = t;
      if (
        t.attrs.IFD === undefined &&
        t.attrs.FirstZ === undefined &&
        t.attrs.PlaneCount === undefined &&
        Object.keys(t.attrs).length === 0
      )
        continue;
      const ifd = int(t.attrs.IFD, cur.next);
      const count = t.attrs.PlaneCount !== undefined ? int(t.attrs.PlaneCount, 1) : t.attrs.IFD !== undefined ? 1 : 1e9;
      const px = cur.px.attrs;
      const n: Record<string, number> = { Z: int(px.SizeZ, 1), C: cur.channels.length || int(px.SizeC, 1), T: int(px.SizeT, 1) };
      const p: Record<string, number> = { Z: int(t.attrs.FirstZ, 0), C: int(t.attrs.FirstC, 0), T: int(t.attrs.FirstT, 0) };
      const order = (px.DimensionOrder ?? 'XYZCT').slice(2);
      cur.any = true;
      for (let i = 0; i < count; i++) {
        if (++named > READ_LIMITS.omePlanes) throw new ReadError(`the OME description names more than ${READ_LIMITS.omePlanes} planes`);
        if (p.Z! >= n.Z! || p.C! >= n.C! || p.T! >= n.T!) break;
        cur.pages.set(`${p.Z},${p.C},${p.T}`, ifd + i);
        cur.next = ifd + i + 1;
        for (const k of order) {
          p[k] = p[k]! + 1;
          if (p[k]! < n[k]!) break;
          if (k !== order[order.length - 1]) p[k] = 0;
        }
      }
    } else if (t.name === 'UUID' && data && t.attrs.FileName && t.attrs.FileName !== fileName && cur) {
      throw new ReadError(`this OME-TIFF is one of a set of files (it names ${t.attrs.FileName}); sets are not read yet`);
    } else if (t.name === 'BinaryOnly') throw new ReadError('this OME-TIFF keeps its description in another file; sets are not read yet');
  }
  close();
  if (!out.length) throw new ReadError('the OME description of this TIFF names no image');
  return out;
}
