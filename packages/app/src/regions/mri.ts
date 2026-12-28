// The labels that belong to the MRI, over the MRI beside a slab (issue #419): they lie in the MRI's own space, so they fit it as it is cut
// there, and reach as far as it does. The slab's labels do not fit it: they follow the bend of the slab, and the picture of the MRI does not.
import { placeOf, type SlabPlaces } from '../compare/slab-mri.js';
import { labelCuts, type CutOptions, type LabelCuts } from './cuts.js';
import { LabelError } from './zarr.js';

interface Options extends Omit<CutOptions, 'frames'> {
  slab: { session: string; sample: string; sp: readonly number[]; off: readonly number[] };
  places(): Promise<SlabPlaces>;
}
/** The labels of the MRI beside a slab, in the planes of the slab. */
export function mriLabels({ slab, places, ...o }: Options): LabelCuts {
  const xyz = (v: readonly number[]) => [v[2]!, v[1]!, v[0]!] as [number, number, number];
  return labelCuts({
    ...o,
    async frames() {
      const place = placeOf(await places(), { ...slab, stain: '', corrected: true });
      if (!place) throw new LabelError('the place of the MRI is not known');
      return { z: { place, sp: xyz(slab.sp), off: xyz(slab.off) } };
    },
  });
}
