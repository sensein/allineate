// A pasted link of a dashboard or of Neuroglancer: which images of the archive it names. Only their ids are used. Nothing else of the
// link gets into the page: not its layers, shaders, colors or position (a view that is shared goes through the state guard instead).
import { hashValue, problemsText, readLinkedView, unpackedHash } from '../../core/src/shared-view.js';

/** the most text that is looked at, and the most images of one link */
export const MOST = { text: 2_000_000, sources: 2000 };
const IN_ARCHIVE = /dandiarchive\.s3\.amazonaws\.com\/zarr\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?![0-9a-f-])/g;

export interface PastedLink {
  /** ids of the Zarrs in the archive, each once, in the order of the link */
  zarrs: string[];
  /** how many other sources its layers have */
  others: number;
  /** the view is not in the link itself, but on a server */
  elsewhere?: boolean;
}

/** `s` without its percent signs; as it is when one of them stands alone */
export const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const idsIn = (s: string): string[] => [...s.matchAll(IN_ARCHIVE)].map((m) => m[1]!);

/** the addresses of a layer's `source`: a text, an object with `url` (a text), or a list of these */
function addresses(source: unknown): string[] {
  return (Array.isArray(source) ? source.slice(0, MOST.sources) : [source])
    .map((x: unknown) => (x && typeof x === 'object' ? (x as { url?: unknown }).url : x))
    .filter((x) => typeof x === 'string');
}

/** what to say of a text that is too long to be looked at, else '' */
export function tooLong(text: string): string {
  const t = text.trim();
  if (t.length <= MOST.text) return '';
  return /^[a-z][a-z0-9+|]*:\/\/|^#/i.test(t)
    ? 'This link is too long: this page reads up to 2,000,000 characters. Copy it again with fewer layers or notes.'
    : 'This text is too long: this page reads up to 2,000,000 characters. Type the number of a dandiset, or paste a link.';
}

/**
 * A pasted text as the front page hands it to the app. Of one that is too long, a little more than is read, so that the app says so. Half a
 * sign, as at such a cut, becomes "\ufffd": no address can hold it.
 */
export const handedOn = (text: string): string =>
  (text.length > MOST.text ? `${text.slice(0, MOST.text)}…` : text).replace(/\p{Surrogate}/gu, '\ufffd');

/** Null when the text is not a link with a view of Neuroglancer in it. */
export function readLink(text: string): PastedLink | null {
  const t = text.trim();
  if (t.length > MOST.text || !/^[a-z0-9+|]+:\/\//i.test(t)) return null;
  const at = t.search(/#!|#%21/i);
  const view = at < 0 ? '' : decoded(t.slice(at).replace(/^#(!|%21)/i, ''));
  if (view && !view.startsWith('{') && /^[a-z0-9+]+:\/\//i.test(view)) return { zarrs: [], others: 0, elsewhere: true };
  let layers: unknown;
  try {
    layers = (JSON.parse(view) as { layers?: unknown } | null)?.layers;
  } catch {
    /* another way of writing it: the addresses are looked for in the text */
  }
  if (!Array.isArray(layers)) {
    const zarrs = [...new Set(idsIn(decoded(t)))].slice(0, MOST.sources);
    return zarrs.length ? { zarrs, others: 0 } : null;
  }
  const all = [...new Set(layers.slice(0, MOST.sources).flatMap((l) => addresses((l as { source?: unknown } | null)?.source)))];
  const zarrs = [...new Set(all.flatMap(idsIn))].slice(0, MOST.sources);
  // a layer drawn on the page (local://annotations) is no image
  return { zarrs, others: all.filter((u) => !idsIn(u).length && !u.startsWith('local://')).length };
}

/**
 * `readLink` of what a person pasted. A link copied from this page holds its view packed (#466): it is written out first. `say`: what to
 * do with such a link when it names no image of the archive (a whole slab is a source of this page), or why it could not be read.
 */
export async function readPasted(text: string): Promise<{ link: PastedLink | null; say: string }> {
  const t = text.trim();
  const at = t.indexOf('#');
  const hash = at < 0 ? '' : t.slice(at);
  if (hashValue(hash, 's') === null) return { link: readLink(t), say: '' };
  const r = await unpackedHash(hash);
  const link = readLink(t.slice(0, at) + r.hash);
  if (link) return { link, say: '' };
  const { view, problems } = readLinkedView(hashValue(r.hash, 's')!);
  if (view) return { link, say: 'Open this link in the address bar.' };
  return { link, say: problemsText({ view, problems: r.unread ? [r.unread] : problems }, 'link') };
}

const images = (n: number) => `${n} image${n === 1 ? '' : 's'}`;
/** what of the link is not on screen, as a sentence; empty when all its images are */
export const leftText = (n: number): string => (n ? `The link has ${images(n)} more, which ${n === 1 ? 'is' : 'are'} not shown here.` : '');
/** said with every link that opens */
export const ONLY_IMAGES = 'Only the images of the link are used, not its colors or its position.';
