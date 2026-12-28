// Reading a shared view (issue #356): the text of a link (`#s=`) or a saved view of a project file, before anything looks into it.
// Anybody can write a link, so its parts may be anything. What is not of the right form is left out, and `problems` says what it was,
// in words for the person; the rest of the page then works with a view of the form it expects. What the view may load is checked after
// this (sanitize.ts). A copied link holds the text packed (#466); it is written out first, and then read like any other.
import { packText, TooLong, unpackText, WORD } from './pack.js';

type Obj = Record<string, unknown>;
const isRecord = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);

/** Levels of lists and objects inside each other that a view may have. Views of the page have about ten. */
export const VIEW_DEPTH = 100;

/** Is this value nested deeper than `max` levels? Level by level, not by recursion, which is what a very deep value would break. */
export function deeperThan(value: unknown, max: number): boolean {
  let level: unknown[] = [value];
  for (let depth = 0; ; depth++) {
    const next: unknown[] = [];
    for (const v of level) if (v && typeof v === 'object') for (const x of Object.values(v)) next.push(x);
    if (!level.some((v) => v && typeof v === 'object')) return false;
    if (depth >= max) return true;
    level = next;
  }
}

const isSingle = (x: unknown) => typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean';
const hasViews = (x: unknown) => isRecord(x) && Array.isArray(x.views);
const hasChannels = (x: unknown) => isRecord(x) && Array.isArray(x.channels);
/**
 * The choices of a view (`ui`), in words for the person, and the form of each: one value, or what its reader starts from. The
 * readers of the last eight check every value inside: readViewSet and readArrangement (`views`), readLooks (`looks`),
 * parseChannelState (`ch`), decodeModes, readChoice (`regions`) and ShapeNumbers (`numbers`). Not here: `image`, because an image that is none is refused
 * by its reader (image-spec.ts) with a message, and no other image opens in its place.
 */
const CHOICES: readonly (readonly [key: string, words: string, form: (x: unknown) => boolean])[] = [
  ['sub', 'subject', isSingle],
  ['stain', 'stain', isSingle],
  ['sample', 'sample', isSingle],
  ['session', 'acquisition', isSingle],
  ['mode', 'slab or strip', isSingle],
  ['strip', 'strip', isSingle],
  ['imageId', 'image', isSingle],
  ['name', 'name of the image', isSingle],
  ['local', 'image of this computer', isSingle],
  ['app', 'mode of the page', isSingle],
  ['model', 'model', isSingle],
  ['exp', 'experimental models', isSingle],
  ['depth', 'depth', isSingle],
  ['diam', 'object diameter', isSingle],
  ['auto', 'run the model again', isSingle],
  ['alpha', 'opacity', isSingle],
  ['even', 'even illumination', isSingle],
  ['seams', 'seams', isSingle],
  ['places', 'version of the places of the strips', isSingle],
  ['strips', 'places of the strips', isSingle],
  ['views', 'views side by side', hasViews],
  ['looks', 'settings of the MRI, the photo and other slabs', isRecord],
  ['ch', 'channels', hasChannels],
  ['annotate', 'Annotate', isRecord],
  ['review', 'Review', isRecord],
  ['explore', 'list of Explore', isRecord],
  ['regions', 'regions', isRecord],
  ['fill', 'fill of the annotations', isRecord],
  ['numbers', 'numbers of the shapes', isRecord],
];

/** `ui` with only the choices that have their form, and the names of the others. A choice that is null counts as not made. */
function readableChoices(ui: Obj): { ui: Obj; lost: string[] } {
  const out = { ...ui };
  const lost: string[] = [];
  for (const [key, words, form] of CHOICES) {
    if (out[key] === undefined || form(out[key])) continue;
    if (out[key] !== null) lost.push(words);
    delete out[key];
  }
  return { ui: out, lost };
}

/** A view as a link or project file holds it: the choices of the page, and Neuroglancer's state when there is one. */
export interface SharedView {
  ui: Obj;
  ng?: Obj;
  [key: string]: unknown;
}

/** The parts of a view that have the right form, and what is wrong with the others. */
export function readableView(saved: unknown): { view: SharedView | null; problems: string[] } {
  if (!isRecord(saved)) return { view: null, problems: ['it does not hold a view'] };
  const problems: string[] = [];
  const part = (key: 'ui' | 'ng', what: string): Obj | undefined => {
    const v = saved[key];
    if (v === undefined || v === null) return undefined;
    if (!isRecord(v)) problems.push(`${what} cannot be read`);
    else if (deeperThan(v, VIEW_DEPTH))
      problems.push(`${what} ${key === 'ui' ? 'are' : 'is'} nested too deeply (more than ${VIEW_DEPTH} levels)`);
    else return v;
    return undefined;
  };
  const { ui, lost } = readableChoices(part('ui', 'the choices of its view') ?? {});
  if (lost.length) problems.push(`these choices of its view cannot be read: ${lost.join(', ')}`);
  let ng = part('ng', 'the state of its viewer');
  if (ng && ng.layers !== undefined && ng.layers !== null) {
    const list = Array.isArray(ng.layers) ? (ng.layers as unknown[]) : null;
    const layers = (list ?? []).filter(isRecord);
    if (!list) problems.push('its list of layers cannot be read');
    else if (layers.length < list.length) {
      const n = list.length - layers.length;
      problems.push(`${n} ${n === 1 ? 'entry of its list of layers is not a layer' : 'entries of its list of layers are not layers'}`);
    }
    if (!list || layers.length < list.length) ng = { ...ng, layers };
  }
  const view: SharedView = { ...saved, ui, ng };
  if (!ng) delete view.ng;
  return { view, problems };
}

/**
 * One value in the `#` of an address, as `new URLSearchParams(hash.slice(1)).get(key)` gives it, read from its own part alone, so
 * that a very long link is read in a short time (#369). null when there is no such part.
 */
export function hashValue(hash: string, key: string): string | null {
  const part = hash
    .replace(/^#/, '')
    .split('&')
    .find((x) => x === key || x.startsWith(`${key}=`));
  return part === undefined ? null : new URLSearchParams(part).get(key);
}

/**
 * The longest view that a link can hold, as an address, where many signs take three characters: Chromium opens no address over 2,097,152
 * characters, so a link that is written out holds no more. The text itself is never longer than that, in bytes. A project file and a
 * reload have no such limit (#366).
 */
export const VIEW_BYTES = 2_000_000;
/** unpacking takes some milliseconds; a page that waits longer goes on without the view */
export const UNPACK_MS = 10_000;
const LARGE = 'it holds more than a link can (2 MB)';
const OLD = 'this browser is too old. Open it in a newer one';
const LATE = 'unpacking it took more than 10 seconds. Try again';

/**
 * The part after # of a link to the view with this text (JSON), or null when it is too long for a link. A browser that cannot pack
 * writes it out in full: that form is read as well.
 */
export async function packedHash(text: string): Promise<string | null> {
  const full = encodeURIComponent(text);
  if (full.length > VIEW_BYTES) return null;
  return `#s=${await packText(text, VIEW_BYTES, 'deflate').catch(() => full)}`;
}

/** The packed view in the part after # of an address, or null: a view that is written out begins with a brace, which no word has. */
export const packedIn = (hash: string): string | null => {
  const s = hashValue(hash, 's');
  return s !== null && WORD.test(s) ? s : null;
};

/**
 * The part after # with its view written out, as all that reads a link expects it. A word that holds no view stays as it is, and
 * `readLinkedView` says so. `unread`: why the view was not written out.
 */
export async function unpackedHash(hash: string): Promise<{ hash: string; unread?: string }> {
  const word = packedIn(hash);
  if (word === null) return { hash };
  if (typeof DecompressionStream === 'undefined') return { hash, unread: OLD };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Error(LATE);
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(tooLate), UNPACK_MS);
  });
  try {
    const text = encodeURIComponent(await Promise.race([unpackText(word, VIEW_BYTES, 'deflate'), late]));
    if (text.length > VIEW_BYTES) return { hash, unread: LARGE };
    const parts = hash.replace(/^#/, '').split('&');
    parts[parts.findIndex((p) => p.startsWith('s='))] = `s=${text}`;
    return { hash: `#${parts.join('&')}` };
  } catch (e) {
    if (e === tooLate) return { hash, unread: LATE };
    return e instanceof TooLong ? { hash, unread: LARGE } : { hash };
  } finally {
    clearTimeout(timer);
  }
}

/** `readableView` of the text of a link. `most`: another limit, for a view that did not come in a link. */
export function readLinkedView(text: string, most = VIEW_BYTES): { view: SharedView | null; problems: string[] } {
  let saved: unknown;
  try {
    if (text.length > most || (most < Infinity && encodeURIComponent(text).length > most)) return { view: null, problems: [LARGE] };
    saved = JSON.parse(text);
  } catch {
    return { view: null, problems: ['it is not complete, or not a link of this page'] };
  }
  return readableView(saved);
}

/** One sentence about a view that could not be read, or not in full, or '' for one that could. `what`: "link", "project file". */
export function problemsText({ view, problems }: { view: unknown; problems: readonly string[] }, what: string): string {
  return problems.length ? `The ${what} could not be read${view ? ' in full' : ''}: ${problems.join('; ')}.` : '';
}
