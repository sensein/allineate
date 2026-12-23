// Which images belong together, and in which order (issues #280 and #272): images of one section, neighboring sections, and the next stain
// of a section. It knows nothing of views, panels or files, so a list of images can use it as well. Pure.
export interface Placed {
  section?: string | undefined;
  contrast?: string | undefined;
  /** um along the cut */
  position?: number | undefined;
}
export interface Section {
  /** null: images whose section is not known; each stands alone */
  section: string | null;
  /** indices of its images, in the order they came */
  images: number[];
}

/** The images by section, sections in the order they first appear. An image without a section is a group of its own. */
export function sectionsOf(images: readonly Placed[]): Section[] {
  const out: Section[] = [];
  const at = new Map<string, Section>();
  images.forEach((im, i) => {
    const s = im.section;
    const known = s === undefined ? undefined : at.get(s);
    if (known) return void known.images.push(i);
    const g: Section = { section: s ?? null, images: [i] };
    out.push(g);
    if (s !== undefined) at.set(s, g);
  });
  return out;
}
/** the images of the section of image `i`, itself included */
export const sameSection = (images: readonly Placed[], i: number): number[] =>
  sectionsOf(images).find((g) => g.images.includes(i))?.images ?? [];

/** The next image of the same section (`by` 1) or the one before (-1), round and round; `i` itself when it is alone. */
export function nextStain(images: readonly Placed[], i: number, by: 1 | -1 = 1): number {
  const all = sameSection(images, i);
  return all[(all.indexOf(i) + by + all.length) % all.length] ?? i;
}
/** the other images of its section, the ones the next steps reach first */
export function stainsAhead(images: readonly Placed[], i: number): number[] {
  const all = sameSection(images, i);
  const k = all.indexOf(i);
  const out: number[] = [];
  for (let d = 1; d < all.length; d++) {
    const n = all[(k + (d % 2 ? (d + 1) / 2 : all.length - d / 2)) % all.length]!;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** `same`: one section; `next`: neighboring sections; `other`: sections with others between them; `unknown`: nobody said */
export type Relation = 'same' | 'next' | 'other' | 'unknown';
const number = (s: string): number | null => {
  const m = /^\D*(\d+)\D*$/.exec(s);
  return m ? Number(m[1]) : null;
};
/** How two images relate. Sections are neighbors when their numbers are, or, without numbers, when they follow each other in the order given. */
export function relation(images: readonly Placed[], a: number, b: number): Relation {
  const [p, q] = [images[a]?.section, images[b]?.section];
  if (a === b) return 'same';
  if (p === undefined || q === undefined) return 'unknown';
  if (p === q) return 'same';
  const [m, n] = [number(p), number(q)];
  if (m !== null && n !== null && m !== n) return Math.abs(m - n) === 1 ? 'next' : 'other';
  const order = sectionsOf(images)
    .map((g) => g.section)
    .filter((s) => s !== null);
  return Math.abs(order.indexOf(p) - order.indexOf(q)) === 1 ? 'next' : 'other';
}
export const RELATION_TEXT: Record<Relation, string> = {
  same: 'same section',
  next: 'neighboring section',
  other: 'another section',
  unknown: 'not known if same section',
};

/** The images to show in `n` views: the ones on screen, then the other stains of the first, then the images that follow. */
export function pickViews(images: readonly Placed[], now: readonly number[], n: number): number[] {
  const out = now.filter((i) => i >= 0 && i < images.length).slice(0, n);
  if (!out.length && images.length) out.push(0);
  const more = [...stainsAhead(images, out[0] ?? 0), ...images.map((_, i) => (i + (out[0] ?? 0)) % images.length)];
  for (const i of more) if (out.length < n && !out.includes(i)) out.push(i);
  return out;
}

/** The parts of a file name that not all of `names` have: "acq-2x" of "s1_acq-2x_Nissl.tif" beside "s1_acq-20x_Nissl.tif". */
export function tellApart(name: string, names: readonly string[]): string {
  const parts = (n: string) => n.replace(/\.[A-Za-z0-9]{1,5}$/, '').split(/[_\s]+/);
  const all = names.map((n) => new Set(parts(n)));
  return parts(name)
    .filter((t) => !all.every((s) => s.has(t)))
    .join(' ');
}
