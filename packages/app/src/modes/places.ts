// Where the images of Explore's list lie along the cut (issue #272): one row per image, for arrange.ts. Pure.
//
// A sample lies where its slab lies. Its photo has a place of its own: for six samples of the built-in dataset the photo shows another
// section than the slab with the same number (docs/models/STACK.md). So the photos never move a slab, and they are a list of their own.
import { withAssumedPositions, type Placed } from '../arrange.js';
import { PHOTO, stainsOf, type CatalogSlab, type Positions, type Sample } from './catalog.js';

export interface Row extends Placed {
  s: Sample;
  slab: CatalogSlab;
}
export interface Rows {
  /** every image but the photos; the photo of a sample that has nothing else */
  slabs: Row[];
  /** the photos at their own places */
  photos: Row[];
  /** the order of the photos with the samples without one between them: a missing photo is no gap in the tissue */
  photoSections: Row[];
}
export function rowsOf(samples: readonly Sample[], positions: Positions): Rows {
  const row = (s: Sample, slab: CatalogSlab): Row => {
    const p = slab.entry ? undefined : positions[s.sub]?.[s.sample];
    const e = slab.entry?.facts;
    return {
      id: slab.entry ? `${s.dataset}/${slab.entry.id}` : `${s.key}/${slab.stain}`,
      path: slab.entry?.path || `${s.key}/${slab.stain}`,
      props: {
        dataset: s.dataset,
        subject: s.sub,
        ...(s.region ? { region: s.region } : {}),
        ...(s.date ? { date: s.date, month: s.date.slice(0, 7) } : {}),
      },
      facts: {
        section: e?.section ?? s.sample,
        contrast: slab.stain || undefined,
        ...(p ? { position: p[0], from: p[1] } : e?.position !== undefined ? { position: e.position, from: e.from } : {}),
        ...(e?.order !== undefined ? { order: e.order } : {}),
      },
      s,
      slab,
    };
  };
  const slabs = withAssumedPositions(samples.flatMap((s) => (stainsOf(s).length ? stainsOf(s) : s.stains).map((x) => row(s, x))));
  const first = new Map<Sample, Row>();
  for (const x of slabs) if (!first.has(x.s)) first.set(x.s, x);
  const photos: Row[] = [];
  const photoSections = samples.flatMap((s) => {
    const own = s.stains.filter((x) => x.stain === PHOTO).map((x) => row(s, x));
    const at = first.get(s);
    // a photo whose place is not stated lies with its slab
    const placed = own.map((x) =>
      x.facts.position === undefined && at?.facts.position !== undefined
        ? { ...x, facts: { ...x.facts, position: at.facts.position, from: at.facts.from } }
        : x,
    );
    photos.push(...placed);
    return placed.length ? placed : at ? [at] : [];
  });
  return { slabs, photos, photoSections };
}
