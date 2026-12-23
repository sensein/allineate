// The MRI of the same brain in the space of a slab (issue #306): demo/slab-places.json says where it lies (scripts/slab_places.py), this
// makes the layer that Neuroglancer cuts in the plane of the slab, and the words that go with it. Pure.
import type { LayerSpec } from '@hwseg/core';
import type { Role } from './view-set.js';

type Row = [number, number, number, number];
/** a matrix 3 x 4: um in the MRI (x, y, z) -> um as the files of the slab state them */
export type Affine = [Row, Row, Row];
interface Placed {
  slab_from_mri_um?: Affine;
  off_mm?: number | null;
  /** numbers of strips that the files put elsewhere */
  strips_elsewhere?: number[];
  /** why there is no matrix */
  no?: string;
}
export interface SlabPlaces {
  mri: { name: string; url: string; axes: string; origin_um: Record<'x' | 'y' | 'z', number>; range: [number, number] };
  /** by sample and acquisition */
  slabs: Record<string, { stains: Record<string, Placed>; warn?: string; doubt?: string }>;
}
/** the slab on screen: um per voxel and um of its first voxel, both z, y, x as the shell has them */
export interface SlabGrid {
  sample: string;
  session: string;
  stain: string;
  sp: readonly number[];
  off: readonly number[];
}
/** A picture that stands beside the stains in a view of its own. */
export interface Beside {
  role: Role;
  /** what stands over the view; left out: what the role says */
  name?: string;
  /** without a name: the views give it one */
  layer: LayerSpec;
  /** what it is and how sure its place is */
  text: string;
  /** what a person has to know before it is shown */
  ask?: string;
}

/**
 * The transform of a source with these axes, as Neuroglancer takes it. It replaces what the file says, except for the voxel size: the
 * columns multiply lengths, and the last one counts output voxels. A whole number is the middle of a voxel in the file and the edge of one
 * in the viewer (half a voxel). `slabFromFile`: um as the file states them -> um of the slab.
 */
export function sourceTransform(
  slabFromFile: Affine,
  axes: string,
  origin: Record<'x' | 'y' | 'z', number>,
  grid: Pick<SlabGrid, 'sp' | 'off'>,
): { outputDimensions: Record<string, [number, string]>; matrix: number[][] } {
  const [sp, off] = [[...grid.sp].reverse(), [...grid.off].reverse()]; // x, y, z
  const others = [...axes].filter((a) => !'xyz'.includes(a));
  const o = [origin.x, origin.y, origin.z];
  const matrix = slabFromFile.map((r, i) => {
    const start = r[0] * o[0]! + r[1] * o[1]! + r[2] * o[2]! + r[3] - off[i]!;
    return [...[...axes].map((a) => ('xyz'.includes(a) ? r['xyz'.indexOf(a)]! : 0)), start / sp[i]! + 0.5];
  });
  for (const a of others) matrix.push([...[...axes].map((b) => Number(a === b)), 0]);
  const um = (i: number): [number, string] => [sp[i]! * 1e-6, 'm'];
  return {
    outputDimensions: { x: um(0), y: um(1), z: um(2), ...Object.fromEntries(others.map((a) => [`${a}^`, [1, a === 't' ? 's' : '']])) },
    matrix,
  };
}

/** the stain whose fit places a slab: its own, or another one, since all stains of an acquisition share the space of their files */
const fitted = (p: SlabPlaces, at: SlabGrid): string | undefined => {
  const all = p.slabs[`${at.sample} ${at.session}`]?.stains ?? {};
  return all[at.stain]?.slab_from_mri_um ? at.stain : Object.keys(all).find((s) => all[s]!.slab_from_mri_um);
};
export function placeOf(p: SlabPlaces, at: SlabGrid): Affine | null {
  const by = fitted(p, at);
  return by ? p.slabs[`${at.sample} ${at.session}`]!.stains[by]!.slab_from_mri_um! : null;
}

const list = (n: readonly number[]) => (n.length > 1 ? `Strips ${n.slice(0, -1).join(', ')} and ${n.at(-1)} lie` : `Strip ${n[0]} lies`);
/** The MRI for the slab on screen; or why there is none (`no`, to say when a person asks for it). Null: nothing is known of this slab. */
export function mriFor(p: SlabPlaces, at: SlabGrid): Beside | { no: string } | null {
  const slab = p.slabs[`${at.sample} ${at.session}`];
  if (!slab) return null;
  const own = slab.stains[at.stain];
  const by = fitted(p, at);
  if (!by) {
    const why = own?.no ?? Object.values(slab.stains)[0]?.no ?? 'its place is not known';
    return { no: slab.warn ? `${slab.warn} Its place in the MRI is not known.` : `The MRI cannot be shown for this slab: ${why}.` };
  }
  const { slab_from_mri_um: m, off_mm: off, strips_elsewhere: out } = slab.stains[by]!;
  const text = [
    'MRI, cut in this plane.',
    `Approximate: fitted by software${by === at.stain ? '' : ` for ${by}`}, ${off ? `about ${off} mm off` : 'error not known'}, not checked.`,
    ...(slab.doubt ? [`This slab ${slab.doubt}.`] : []),
    ...(out?.length ? [`${list(out)} elsewhere.`] : []),
  ].join(' ');
  return {
    role: 'mri',
    layer: {
      type: 'image',
      source: { url: p.mri.url, transform: sourceTransform(m!, p.mri.axes, p.mri.origin_um, at) },
      shader: `#uicontrol invlerp normalized(range=[${p.mri.range.join(', ')}])\nvoid main() { emitGrayscale(normalized()); }`,
      opacity: 1,
      blend: 'default',
    } as unknown as LayerSpec,
    text,
    ...(slab.warn ? { ask: `${slab.warn} The MRI is cut where the tissue fits. The lab has not confirmed this.` } : {}),
  };
}
