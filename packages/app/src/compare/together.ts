// Which images belong together, and in which order (issues #280 and #272): images of one section, neighboring sections, and the next stain
// of a section. It knows nothing of views, panels or files, so a list of images can use it as well. Pure.
export interface Placed {
  /** the animal or person: section 1 of one is not section 1 of another */
  subject?: string | undefined;
  section?: string | undefined;
  contrast?: string | undefined;
  /** um along the cut */
  position?: number | undefined;
  /** `stated`: a person or the archive said it, not a guess from the name */
  from?: string | undefined;
  /** the folder of its file */
  folder?: string | undefined;
}
export interface Section {
  /** null: images whose section is not known; each stands alone */
  section: string | null;
  /** indices of its images, in the order they came */
  images: number[];
}

/**
 * Whether two sections with one number can be one: of the same subject. When a subject is not known, only images of one folder, or sections
 * that somebody stated, count as such: the same number read from names in two folders may be of two animals.
 */
const oneBody = (a: Placed, b: Placed): boolean =>
  a.subject && b.subject
    ? a.subject === b.subject
    : a.folder === b.folder || (!a.subject && !b.subject && a.from === 'stated' && b.from === 'stated');

/** The images by section, sections in the order they first appear. An image without a section is a group of its own. */
export function sectionsOf(images: readonly Placed[]): Section[] {
  const out: Section[] = [];
  const at = new Map<string, Section[]>();
  images.forEach((im, i) => {
    const alike = im.section === undefined ? undefined : at.get(im.section);
    const known = alike?.find((g) => g.images.some((k) => oneBody(images[k]!, im)));
    if (known) return void known.images.push(i);
    const g: Section = { section: im.section ?? null, images: [i] };
    out.push(g);
    if (im.section !== undefined) at.set(im.section, [...(alike ?? []), g]);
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

/** `same`: one section; `next`: neighboring sections; `other`: sections with others between them; `subject`: of another subject; `unknown`: nobody said */
export type Relation = 'same' | 'next' | 'other' | 'subject' | 'unknown';
const number = (s: string): number | null => {
  const m = /^\D*(\d+)\D*$/.exec(s);
  return m ? Number(m[1]) : null;
};
/** How two images relate. Sections are neighbors when their numbers are, or, without numbers, when they follow each other in the order given. */
export function relation(images: readonly Placed[], a: number, b: number): Relation {
  if (a === b) return 'same';
  const [v, w] = [images[a], images[b]];
  if (v?.subject && w?.subject && v.subject !== w.subject) return 'subject';
  const [p, q] = [v?.section, w?.section];
  if (!v || !w || p === undefined || q === undefined) return 'unknown';
  if (p === q) return sameSection(images, a).includes(b) ? 'same' : 'unknown';
  if (!oneBody(v, w)) return 'unknown';
  const [m, n] = [number(p), number(q)];
  if (m !== null && n !== null && m !== n) return Math.abs(m - n) === 1 ? 'next' : 'other';
  const order = sectionsOf(images.filter((im) => oneBody(im, v)))
    .map((g) => g.section)
    .filter((s) => s !== null);
  return Math.abs(order.indexOf(p) - order.indexOf(q)) === 1 ? 'next' : 'other';
}
export const RELATION_TEXT: Record<Relation, string> = {
  same: 'same section',
  next: 'neighboring section',
  other: 'another section',
  subject: 'another subject',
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
