// Several images chosen under "Open" (#654): in which ways they can be seen, and why one of them cannot
import { ZARR_LIMITS } from '@allineate/readers';
import { MAX_VIEWS } from './compare/arrangement.js';

export interface Ways {
  /** the words on the button that lets the files decide: sections of different numbers become a stack */
  asStack: string;
  /** why they cannot lie on each other, or '' */
  notOn: string;
  /** why they cannot stand side by side, or '' */
  notBeside: string;
}
export function waysToSee(images: readonly { zarr: boolean; section?: string | undefined }[]): Ways {
  const sections = images.map((i) => i.section);
  const different = sections.every((s) => s !== undefined) && new Set(sections).size > 1;
  return {
    asStack: different || images.some((i) => !i.zarr) ? 'One after the other, as a stack' : 'Together, as their files say',
    notOn: !images.every((i) => i.zarr)
      ? 'Only OME-Zarr images can lie on each other.'
      : images.length > ZARR_LIMITS.layers
        ? `Up to ${ZARR_LIMITS.layers} images can lie on each other.`
        : '',
    notBeside: images.length > MAX_VIEWS ? `Up to ${MAX_VIEWS} images can stand side by side.` : '',
  };
}
