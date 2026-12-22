// A virtual volume as a small OME-Zarr (v2, raw chunks): the same provider and chunks as the `precomputed` form (host.ts), other
// file names. Neuroglancer's `precomputed` always has a unit, so an image without a pixel size cannot be shown in that form; an
// OME-Zarr axis without a unit counts pixels. Paths: `.zattrs`, `.zarray` (absent at the root), `<scale>/.zarray`,
// `<scale>/<x>/<y>/<z>/<c>` (without `<c>` for one channel). The axes are x, y, z, c with x fastest (order F), as our chunks are:
// with z first Neuroglancer shows planes half a screen pixel too early, which with thin planes is the wrong plane. Pure.
import { bytesPerVoxel, clipToScale, type Box3, type DataType, type PrecomputedInfo, type ScaleInfo } from './volumes.js';

const DTYPE: Record<DataType, string> = {
  uint8: '|u1',
  int8: '|i1',
  uint16: '<u2',
  int16: '<i2',
  uint32: '<u4',
  int32: '<i4',
  uint64: '<u8',
  float32: '<f4',
};
const AXES = ['x', 'y', 'z'] as const;
const chunkOf = (s: ScaleInfo) => s.chunk_sizes[0]!;

/** `.zattrs`: axes x, y, z, c? with a unit where the size is known, and one dataset per scale at its place. */
export function zarrAttrs(info: PrecomputedInfo): unknown {
  const many = info.num_channels > 1;
  // OME-Zarr names voxel centers: voxel i of the image covers i to i + 1 in the view, at every scale
  const place = (s: ScaleInfo, a: number) => (s.voxel_offset[a]! + 0.5) * s.resolution[a]!;
  const unit = (a: number) => (info.pixelAxes?.[a] ? 1000 : 1); // an axis without a unit is given in level-0 pixels, stored as 1000 per pixel
  return {
    multiscales: [
      {
        version: '0.4',
        axes: [
          ...[0, 1, 2].map((a) => ({ name: AXES[a]!, type: 'space', ...(info.pixelAxes?.[a] ? {} : { unit: 'nanometer' }) })),
          ...(many ? [{ name: 'c', type: 'channel' }] : []),
        ],
        datasets: info.scales.map((s) => ({
          path: s.key,
          coordinateTransformations: [
            { type: 'scale', scale: [...[0, 1, 2].map((a) => s.resolution[a]! / unit(a)), ...(many ? [1] : [])] },
            { type: 'translation', translation: [...[0, 1, 2].map((a) => place(s, a) / unit(a)), ...(many ? [0] : [])] },
          ],
        })),
      },
    ],
  };
}

export function zarrArray(info: PrecomputedInfo, s: ScaleInfo): unknown {
  const c = info.num_channels > 1 ? [info.num_channels] : [];
  return {
    zarr_format: 2,
    shape: [...s.size, ...c],
    chunks: [...chunkOf(s), ...c],
    dtype: DTYPE[info.data_type],
    compressor: null,
    filters: null,
    fill_value: 0,
    order: 'F',
    dimension_separator: '/',
  };
}

export type ZarrPath =
  { kind: 'attrs' } | { kind: 'array'; scale: string } | { kind: 'chunk'; scale: string; at: [number, number, number] };
/** What a path under the volume asks for, or null (Neuroglancer also looks for files that are not there: a 404). */
export function parseZarrPath(path: string, channels: number): ZarrPath | null {
  if (path === '.zattrs') return { kind: 'attrs' };
  const m = path.match(/^(\d{1,2})\/(\.zarray|\d+(?:\/\d+){2,3})$/);
  if (!m) return null;
  if (m[2] === '.zarray') return { kind: 'array', scale: m[1]! };
  const n = m[2]!.split('/').map(Number);
  if (channels > 1 && n.pop() !== 0) return null;
  return n.length === 3 ? { kind: 'chunk', scale: m[1]!, at: [n[0]!, n[1]!, n[2]!] } : null;
}

/** The voxels (x, y, z) of chunk `at` (x, y, z) inside the scale, or null when there are none. */
export function zarrChunkBox(s: ScaleInfo, at: readonly [number, number, number]): Box3 | null {
  const c = chunkOf(s);
  const o = s.voxel_offset;
  const lo = (a: number) => o[a]! + at[a]! * c[a]!;
  return clipToScale([lo(0), lo(0) + c[0], lo(1), lo(1) + c[1], lo(2), lo(2) + c[2]], s);
}
/** Bytes of any chunk of a scale: Zarr chunks are whole, also at the edge. */
export const zarrChunkBytes = (info: PrecomputedInfo, s: ScaleInfo): number =>
  chunkOf(s).reduce((a, b) => a * b, 1) * info.num_channels * bytesPerVoxel(info.data_type);

/** The voxels of `box` (as the provider gives them: x fastest, then y, z, channel) as a whole Zarr chunk, 0 past the edge. */
export function wholeChunk(info: PrecomputedInfo, s: ScaleInfo, box: Box3, data: ArrayBufferView): ArrayBufferView {
  const total = zarrChunkBytes(info, s);
  if (data.byteLength === total) return data;
  const b = bytesPerVoxel(info.data_type);
  const [cx, cy, cz] = chunkOf(s);
  const w = box[1] - box[0];
  const h = box[3] - box[2];
  const d = box[5] - box[4];
  const src = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (src.length !== w * h * d * info.num_channels * b)
    throw new Error(`chunk has ${src.length} bytes, expected ${w * h * d * info.num_channels * b}`);
  const out = new Uint8Array(total);
  for (let c = 0; c < info.num_channels; c++)
    for (let z = 0; z < d; z++)
      for (let y = 0; y < h; y++) {
        const from = ((c * d + z) * h + y) * w * b;
        out.set(src.subarray(from, from + w * b), ((c * cz + z) * cy + y) * cx * b);
      }
  return out;
}
