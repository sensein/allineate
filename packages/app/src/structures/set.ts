// A review set (issue #288): labeled structures for a person to judge in the full image, and the answers. docs/review/REVIEW-SET.md
// describes both files. A set is a file from somebody else, so all of it is checked here before the page uses it: text stays text, an
// image is named by ids of the archive only, and every number has a limit. Pure: no DOM, no network (scripts/check_review_set.mjs runs
// the same checks from the command line).
import { type ShapeLabel, sanitizeLabel } from '../../../annotate/src/trace.js';
import { type ImageSpec, readSpec } from '../image-spec.js';

export const SET_SCHEMA = 'allineate.review-set';
export const ANSWERS_SCHEMA = 'allineate.review-answers';
export const VERSION = '1.0.0';
export const LIMITS = {
  bytes: 25e6,
  structures: 2000,
  places: 2000,
  images: 2000,
  versions: 50,
  shapes: 20000,
  points: 200_000,
  allPoints: 1_000_000,
} as const;

export type Axis = 'z' | 'y' | 'x';
export const AXES: readonly Axis[] = ['z', 'y', 'x'];
/** the two axes of a plane across `axis`, in the order the points of an outline have */
export const IN_PLANE: Record<Axis, readonly [Axis, Axis]> = { z: ['y', 'x'], y: ['z', 'x'], x: ['z', 'y'] };
export type Pair = [number, number];
/** where a plane lies: a position in the unit of the image, or the number of a section (from 0) */
export interface Depth {
  position?: number;
  plane?: number;
}
export interface Maker {
  kind: 'person' | 'software' | 'atlas';
  name: string;
  version?: string;
  note?: string;
}
interface ImageBase {
  title: string;
  unit: 'um' | 'pixel';
  voxel: [number | null, number | null, number | null];
}
export interface SlabImage extends ImageBase {
  kind: 'slab';
  dandiset: string;
  subject: string;
  session: string;
  sample: string;
  /** the strips of each stain, by zarr id */
  stains: Record<string, string[]>;
  /** where the strips lay when the outlines were made: `stated`, or `corrected` and the version of the places (#295) */
  strip_places: string;
}
export interface FilesImage extends ImageBase {
  kind: 'files';
  spec: ImageSpec;
}
export interface ZarrImage extends ImageBase {
  kind: 'zarr';
  dandiset: string;
  path: string;
  zarr: string;
}
export type ReviewImage = SlabImage | FilesImage | ZarrImage;
export interface Place extends Depth {
  id: string;
  title: string;
  image: string;
  stain?: string;
  axis: Axis;
  center: Pair;
  field: Pair;
  windows: Record<string, Pair>;
  look_at?: string;
  /** the axis that points up on the screen, with its sign ("+z"); absent: the axes grow downward, as in the file */
  up?: string;
}
export interface Outline extends Depth {
  axis: Axis;
  /** the range of planes in which the outline may be shown */
  shown?: Pair;
  closed: boolean;
  rings: Pair[][];
}
export interface OutlineVersion {
  version: number;
  made?: string;
  made_with?: string;
  shapes: Outline[];
}
export interface Structure {
  id: string;
  place: string;
  label: ShapeLabel;
  maker: string;
  origin: 'drawn' | 'tool' | 'atlas' | 'model';
  coverage: 'whole' | 'sample';
  coverage_note?: string;
  color: string;
  /** in ascending order; the last one is shown */
  versions: OutlineVersion[];
}
/** what the maker thought of a structure: shown only after both answers */
export interface Hidden {
  confidence?: number;
  evidence?: string;
  doubts?: string;
  other_names: string[];
}
export interface ReviewSet {
  id: string;
  set_version: number;
  title: string;
  created?: string;
  license?: string;
  note?: string;
  makers: Record<string, Maker>;
  images: Record<string, ReviewImage>;
  places: Place[];
  structures: Structure[];
  hidden: Record<string, Hidden>;
}
export interface ReadSet {
  /** null when something is wrong */
  set: ReviewSet | null;
  /** what is wrong, with the place in the file; at most 50 */
  problems: string[];
}

const COLORS = ['#ffb000', '#4dc3ff', '#ff6a4d', '#7ddc5a', '#e78bff', '#ffe14d', '#5ef0c8', '#ff8fb3', '#9db4ff', '#d6a36a'];
const ID_TEXT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
/** an id is a key of maps here and in the file: not a name that every object has, such as `constructor` */
const ID = { test: (s: string) => ID_TEXT.test(s) && !(s in {}) };
const NAME = /^[A-Za-z0-9]{1,40}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1e9;

/** Read a set from the text of its file. Every problem is named with its place, so that the maker can fix them in one go. */
export function readReviewSet(text: string): ReadSet {
  const problems: string[] = [];
  const bad = (where: string, what: string): undefined => {
    if (problems.length < 50) problems.push(`${where}: ${what}`);
    return undefined;
  };
  const end = (): ReadSet => ({ set: null, problems });
  if (text.length > LIMITS.bytes) return (bad('file', `larger than ${LIMITS.bytes / 1e6} MB`), end());
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return (bad('file', `not JSON (${e instanceof Error ? e.message : e})`), end());
  }
  if (!isObj(j) || j.schema !== SET_SCHEMA) return (bad('schema', `not a review set (it says "${SET_SCHEMA}")`), end());
  if (typeof j.schema_version !== 'string' || !/^1\.\d+\.\d+$/.test(j.schema_version))
    return (bad('schema_version', `this page reads 1.x, the file says ${JSON.stringify(j.schema_version)?.slice(0, 40)}`), end());

  const str = (o: Obj, k: string, where: string, max: number, need = false): string | undefined => {
    const v = o[k];
    if (v === undefined || v === null || v === '') return need ? bad(`${where}.${k}`, 'missing') : undefined;
    if (typeof v !== 'string') return bad(`${where}.${k}`, 'not text');
    return v.length > max ? bad(`${where}.${k}`, `longer than ${max} characters`) : v;
  };
  const oneOf = <T extends string>(o: Obj, k: string, where: string, of: readonly T[], or?: T): T => {
    const v = o[k];
    if (v === undefined && or !== undefined) return or;
    if (!of.includes(v as T)) bad(`${where}.${k}`, `one of ${of.join(', ')}`);
    return v as T;
  };
  const pair = (v: unknown, where: string): Pair =>
    Array.isArray(v) && v.length === 2 && v.every(isNum) ? [v[0]!, v[1]!] : (bad(where, 'two numbers'), [0, 0]);
  const list = (o: Obj, k: string, where: string, max: number): unknown[] => {
    const v = o[k];
    if (!Array.isArray(v) || !v.length) return (bad(where + k, 'an empty or missing list'), []);
    if (v.length > max) return (bad(where + k, `more than ${max}`), []);
    return v;
  };
  const map = (o: Obj, k: string, max: number): [string, unknown][] => {
    const v = o[k];
    if (!isObj(v)) return (bad(k, 'missing'), []);
    const all = Object.entries(v);
    if (all.length > max) return (bad(k, `more than ${max}`), []);
    return all.filter(([id]) => ID.test(id) || bad(k, `"${id.slice(0, 40)}" is not an id (letters, digits, . _ : -)`));
  };
  const depth = (o: Obj, where: string, im: ReviewImage | undefined): Depth => {
    if (o.plane !== undefined) {
      if (!Number.isInteger(o.plane) || (o.plane as number) < 0 || (o.plane as number) > 1e6)
        bad(`${where}.plane`, 'a whole number from 0');
      return { plane: o.plane as number };
    }
    if (!isNum(o.position)) bad(where, 'needs a `position`, or the number of a `plane`');
    else if (im && im.unit === 'um' && im.voxel[AXES.indexOf(o.axis as Axis)] === null)
      bad(`${where}.position`, 'the image has no voxel size along this axis: give the number of the `plane`');
    return { position: o.position as number };
  };

  const makers: ReviewSet['makers'] = {};
  for (const [id, v] of map(j, 'makers', 200)) {
    const w = `makers.${id}`;
    const o = isObj(v) ? v : (bad(w, 'not an object'), {});
    makers[id] = {
      kind: oneOf(o, 'kind', w, ['person', 'software', 'atlas']),
      name: str(o, 'name', w, 200, true) ?? '',
      version: str(o, 'version', w, 100),
      note: str(o, 'note', w, 1000),
    };
  }

  const images: ReviewSet['images'] = {};
  for (const [id, v] of map(j, 'images', LIMITS.images)) {
    const w = `images.${id}`;
    const o = isObj(v) ? v : (bad(w, 'not an object'), {});
    const size = (x: unknown) => x === null || (isNum(x) && x >= 1e-6 && x <= 1e6);
    const vox = Array.isArray(o.voxel) && o.voxel.length === 3 && o.voxel.every(size) ? (o.voxel as ImageBase['voxel']) : null;
    if (!vox) bad(`${w}.voxel`, 'three sizes in the order z, y, x (null when one is not known)');
    const base: ImageBase = {
      title: str(o, 'title', w, 200) ?? id,
      unit: oneOf(o, 'unit', w, ['um', 'pixel']),
      voxel: vox ?? [null, null, null],
    };
    const dandiset = () => {
      const d = str(o, 'dandiset', w, 6, true) ?? '';
      if (d && !/^\d{6}$/.test(d)) bad(`${w}.dandiset`, 'six digits');
      return d;
    };
    const kind = oneOf(o, 'kind', w, ['slab', 'files', 'zarr']);
    if (kind === 'slab') {
      const named = (k: string) => {
        const s = str(o, k, w, 40, true) ?? '';
        if (s && !NAME.test(s)) bad(`${w}.${k}`, 'letters and digits only');
        return s;
      };
      const stains: Record<string, string[]> = {};
      if (!isObj(o.stains) || !Object.keys(o.stains).length) bad(`${w}.stains`, 'missing');
      else
        for (const [st, ids] of Object.entries(o.stains)) {
          const ok =
            NAME.test(st) &&
            Array.isArray(ids) &&
            ids.length > 0 &&
            ids.length <= 200 &&
            ids.every((q) => typeof q === 'string' && UUID.test(q));
          if (ok) stains[st] = ids as string[];
          else bad(`${w}.stains.${st.slice(0, 40)}`, 'a list of the zarr ids of its strips');
        }
      const at = str(o, 'strip_places', w, 40) ?? 'stated';
      if (!STRIP_PLACES.test(at)) bad(`${w}.strip_places`, '"stated", or "corrected" and a version');
      if (base.unit !== 'um' || base.voxel.includes(null)) bad(w, 'a slab has a known voxel size: unit um and three numbers');
      images[id] = {
        ...base,
        kind,
        dandiset: dandiset(),
        subject: named('subject'),
        session: named('session'),
        sample: named('sample'),
        stains,
        strip_places: at,
      };
    } else if (kind === 'files') {
      try {
        const spec = readSpec(o.spec);
        const differs = base.voxel.some((v, i) => {
          const w = spec.voxel[i] ?? null;
          return v === null || w === null ? v !== w : Math.abs(v / w - 1) > 0.005;
        });
        if (differs) bad(`${w}.voxel`, 'not the voxel size that its `spec` gives');
        images[id] = { ...base, kind, spec };
      } catch (e) {
        bad(`${w}.spec`, e instanceof Error ? e.message : String(e));
      }
    } else if (kind === 'zarr') {
      const zarr = str(o, 'zarr', w, 36, true) ?? '';
      if (zarr && !UUID.test(zarr)) bad(`${w}.zarr`, 'the zarr id of the archive');
      images[id] = { ...base, kind, dandiset: dandiset(), path: str(o, 'path', w, 1000, true) ?? '', zarr };
    }
  }

  const places: Place[] = [];
  const seenPlace = new Map<string, Place>();
  for (const [i, v] of list(j, 'places', '', LIMITS.places).entries()) {
    const o = isObj(v) ? v : (bad(`places[${i}]`, 'not an object'), {});
    const id = str(o, 'id', `places[${i}]`, 100, true) ?? '';
    const w = `places[${i}]${id ? ` "${id}"` : ''}`;
    if (id && (!ID.test(id) || seenPlace.has(id))) bad(w, seenPlace.has(id) ? 'the same id twice' : 'not an id');
    const image = str(o, 'image', w, 100, true) ?? '';
    const im = Object.hasOwn(images, image) ? images[image] : undefined;
    if (image && !im) bad(`${w}.image`, `no image "${image}"`);
    const axis = oneOf(o, 'axis', w, AXES);
    const field = pair(o.field, `${w}.field`);
    if (!(field[0] > 0 && field[1] > 0)) bad(`${w}.field`, 'height and width above 0');
    const stain = str(o, 'stain', w, 40);
    if (stain && im?.kind === 'slab' && !Object.hasOwn(im.stains, stain)) bad(`${w}.stain`, `the image has no stain "${stain}"`);
    const windows: Record<string, Pair> = {};
    if (o.windows !== undefined) {
      if (!isObj(o.windows)) bad(`${w}.windows`, 'a map from stain to [low, high]');
      else
        for (const [st, p] of Object.entries(o.windows).slice(0, 50)) {
          const q = pair(p, `${w}.windows.${st.slice(0, 40)}`);
          if (!(q[1] > q[0] && q[0] >= 0)) bad(`${w}.windows.${st.slice(0, 40)}`, 'low, then high');
          windows[st] = q;
        }
    }
    const up = str(o, 'up', w, 2);
    const vertical = axis === 'y' ? 'z' : 'y';
    if (up && up !== `+${vertical}` && up !== `-${vertical}`)
      bad(`${w}.up`, `"+${vertical}" or "-${vertical}": the axis that is upright in the cut across ${axis}`);
    const p: Place = {
      id,
      title: str(o, 'title', w, 200) ?? `Place ${i + 1}`,
      image,
      stain,
      axis,
      ...depth(o, w, im),
      center: pair(o.center, `${w}.center`),
      field,
      windows,
      look_at: str(o, 'look_at', w, 1000),
      up,
    };
    seenPlace.set(id, p);
    places.push(p);
  }

  const structures: Structure[] = [];
  const seen = new Set<string>();
  let all = 0;
  for (const [i, v] of list(j, 'structures', '', LIMITS.structures).entries()) {
    const o = isObj(v) ? v : (bad(`structures[${i}]`, 'not an object'), {});
    const id = str(o, 'id', `structures[${i}]`, 100, true) ?? '';
    const w = `structures[${i}]${id ? ` "${id}"` : ''}`;
    if (id && (!ID.test(id) || seen.has(id))) bad(w, seen.has(id) ? 'the same id twice' : 'not an id');
    seen.add(id);
    const place = str(o, 'place', w, 100, true) ?? '';
    const at = seenPlace.get(place);
    if (place && !at) bad(`${w}.place`, `no place "${place}"`);
    const im = at && images[at.image];
    const label = sanitizeLabel(o.label);
    if (!label) bad(`${w}.label`, 'not a label record (docs/labels/SCHEMA.md: source, text; for an ontology also term, iri, ontology)');
    const maker = str(o, 'maker', w, 100, true) ?? '';
    if (maker && !Object.hasOwn(makers, maker)) bad(`${w}.maker`, `no maker "${maker}"`);
    const color = str(o, 'color', w, 7);
    if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) bad(`${w}.color`, 'a color such as #ff6a4d');
    let points = 0;
    const versions = list(o, 'versions', `${w}.`, LIMITS.versions).map((q, k): OutlineVersion => {
      const vw = `${w}.versions[${k}]`;
      const vo = isObj(q) ? q : (bad(vw, 'not an object'), {});
      if (!Number.isInteger(vo.version) || (vo.version as number) < 0) bad(`${vw}.version`, 'a whole number');
      const shapes = list(vo, 'shapes', `${vw}.`, LIMITS.shapes).map((s, n): Outline => {
        const sw = `${vw}.shapes[${n}]`;
        const so = isObj(s) ? s : (bad(sw, 'not an object'), {});
        const closed = so.closed !== false;
        const rings = list(so, 'rings', `${sw}.`, 10000).map((r, m): Pair[] => {
          const need = closed ? 3 : 2;
          if (!Array.isArray(r) || r.length < need) return (bad(`${sw}.rings[${m}]`, `fewer than ${need} points`), []);
          points += r.length;
          const wrong = r.findIndex((p) => !Array.isArray(p) || p.length !== 2 || !p.every(isNum));
          return wrong >= 0 ? (bad(`${sw}.rings[${m}][${wrong}]`, 'two numbers'), []) : (r as Pair[]);
        });
        if (!closed && rings.length > 1) bad(`${sw}.rings`, 'an open line has one ring');
        const shown = so.shown === undefined || so.shown === null ? undefined : pair(so.shown, `${sw}.shown`);
        if (shown && shown[1] < shown[0]) bad(`${sw}.shown`, 'low, then high');
        return { axis: oneOf(so, 'axis', sw, AXES), ...depth(so, sw, im), shown, closed, rings };
      });
      return { version: vo.version as number, made: str(vo, 'made', vw, 60), made_with: str(vo, 'made_with', vw, 400), shapes };
    });
    if (versions.some((q, k) => k > 0 && q.version <= versions[k - 1]!.version)) bad(`${w}.versions`, 'the numbers must go up');
    all += points;
    if (points > LIMITS.points) bad(w, `more than ${LIMITS.points} points`);
    structures.push({
      id,
      place,
      label: label ?? { source: 'text', text: '' },
      maker,
      origin: oneOf(o, 'origin', w, ['drawn', 'tool', 'atlas', 'model'], 'drawn'),
      coverage: oneOf(o, 'coverage', w, ['whole', 'sample'], 'whole'),
      coverage_note: str(o, 'coverage_note', w, 500),
      color: color ?? COLORS[i % COLORS.length]!,
      versions,
    });
  }
  if (all > LIMITS.allPoints) bad('structures', `more than ${LIMITS.allPoints} points in all`);

  const hidden: ReviewSet['hidden'] = {};
  if (j.hidden !== undefined) {
    for (const [id, v] of map(j, 'hidden', LIMITS.structures)) {
      const w = `hidden.${id}`;
      if (!seen.has(id)) bad(w, 'no structure with this id');
      const o = isObj(v) ? v : (bad(w, 'not an object'), {});
      if (o.confidence !== undefined && !(isNum(o.confidence) && o.confidence >= 0 && o.confidence <= 1))
        bad(`${w}.confidence`, 'from 0 to 1');
      const names = o.other_names === undefined ? [] : o.other_names;
      if (!Array.isArray(names) || names.length > 50 || !names.every((q) => typeof q === 'string' && q.length <= 256))
        bad(`${w}.other_names`, 'a list of names');
      hidden[id] = {
        confidence: o.confidence as number | undefined,
        evidence: str(o, 'evidence', w, 4000),
        doubts: str(o, 'doubts', w, 4000),
        other_names: Array.isArray(names) ? (names as string[]) : [],
      };
    }
  }
  const id = str(j, 'id', 'set', 100, true) ?? '';
  if (id && !ID.test(id)) bad('id', 'letters, digits, . _ : -');
  if (!Number.isInteger(j.set_version) || (j.set_version as number) < 0) bad('set_version', 'a whole number');
  const set: ReviewSet = {
    id,
    set_version: j.set_version as number,
    title: str(j, 'title', 'set', 200, true) ?? '',
    created: str(j, 'created', 'set', 60),
    license: str(j, 'license', 'set', 200),
    note: str(j, 'note', 'set', 1000),
    makers,
    images,
    places,
    structures,
    hidden,
  };
  return { set: problems.length ? null : set, problems };
}

/** The turn of the view (a quaternion) for a place: half a turn about the axis that runs across the screen when its upright axis grows upward. */
export const upTurn = (p: Pick<Place, 'axis' | 'up'>): [number, number, number, number] =>
  !p.up?.startsWith('+') ? [0, 0, 0, 1] : p.axis === 'x' ? [0, 0, 1, 0] : [1, 0, 0, 0];

/** the version of the outline that is on screen: the last one */
export const shownVersion = (s: Structure): OutlineVersion => s.versions[s.versions.length - 1]!;

/** what the page has opened for a slab: the strips per stain (`leftOut`: strips that the page does not use), and the voxel size */
export interface OpenedSlab {
  dandiset: string;
  subject: string;
  session: string;
  sample: string;
  strips: Record<string, string[]>;
  leftOut: string[];
  voxel: number[];
}
/**
 * Why the slab on screen is not the one of the set, or null. The outlines count from the corner of the joined slab, so another strip, another
 * session or another voxel size puts them in the wrong place without anybody noticing.
 */
export function wrongSlab(im: SlabImage, o: OpenedSlab): string | null {
  if (im.dandiset !== o.dandiset) return `it is of dandiset ${im.dandiset}, and this page has slabs of ${o.dandiset}`;
  for (const k of ['subject', 'sample', 'session'] as const) if (im[k] !== o[k]) return `there is no ${k} ${im[k]}`;
  const size = im.voxel.map((v, i) => Math.abs((v ?? 0) / (o.voxel[i] ?? 1) - 1));
  if (size.some((d) => !(d <= 0.005)))
    return `the set gives a voxel of ${im.voxel.join(' x ')} um, the slab has ${o.voxel.map((v) => +v.toFixed(4)).join(' x ')} um`;
  for (const [stain, ids] of Object.entries(im.stains)) {
    const on = Object.hasOwn(o.strips, stain) ? o.strips[stain] : undefined;
    if (!on) return `it has no stain ${stain}`;
    const other = on.filter((id) => !ids.includes(id));
    const gone = ids.filter((id) => !on.includes(id) && !o.leftOut.includes(id));
    const how = [other.length && `${other.length} more here`, gone.length && `${gone.length} not here`].filter(Boolean).join(', ');
    if (how) return `the strips of ${stain} are not the ones of the set (${how})`;
  }
  return null;
}

const STRIP_PLACES = /^(stated|corrected [\w.]{1,20})$/;
/**
 * Why the outlines of the set lie beside the tissue on screen, or null: they were made with the strips of the slab at other places
 * (#295), up to 1 mm away. `shown`: as `strip_places` says it, `mixed`, or null while the page does not know yet (then the text is empty).
 */
export function otherPlaces(im: ReviewImage, shown: string | null): string | null {
  if (im.kind !== 'slab' || shown === im.strip_places) return null;
  if (!shown) return '';
  const text = (where: string, now: string) =>
    `The outlines of this set were made with the strips ${where}. The outlines would lie beside the tissue. ${now}`;
  if (im.strip_places === 'stated') return text('where the archive states them', 'Switch even illumination off to answer.');
  if (shown === 'stated') return text('where they fit together', 'Switch even illumination on to answer; if it is on, reload the page.');
  return text(`at ${im.strip_places} places, the page has ${shown} ones`, 'Ask for a new set.');
}

// ---------------------------------------------------------------- the question

/** a name that stands alone: a code or something with a number or letter (CA1, layer IV, cortical layers II and III) */
const ALONE = /^[A-Z][A-Za-z]?\d+\w*\b|\b(layers?|areas?|fields?|laminae?|regions?|zones?) ([IVX]+|\d+|[A-Z]{1,3}\d*)\b/;
const MANY = /\b(vessel|capillary|arteriole|venule|cell|neuron|axon|space|artifact|slit)\b/i;
const a = (name: string) => `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;
/** a name as it reads in a sentence: with "the", with "a" when there are many of it, or alone */
export const withArticle = (name: string): string =>
  /^(the|a|an) /i.test(name) || ALONE.test(name) ? name : MANY.test(name) && !/ (layer|zone) *$/i.test(name) ? a(name) : `the ${name}`;
export const nameQuestion = (s: Pick<Structure, 'label' | 'coverage'>): string => {
  const { text } = s.label;
  if (ALONE.test(text) && /\b(layers|areas|fields|laminae|regions|zones)\b/i.test(text)) return `Are these ${text}?`;
  if (s.coverage === 'whole') return `Is this ${withArticle(text)}?`;
  return ALONE.test(text) ? `Is this ${text}?` : /[^su]s$/i.test(text) ? `Are these ${text}?` : `Is each of these ${a(text)}?`;
};
export const outlineQuestion = (s: Pick<Structure, 'coverage' | 'versions'>): string =>
  s.coverage === 'sample'
    ? 'Are the outlined ones right?'
    : shownVersion(s as Structure).shapes.every((q) => !q.closed)
      ? 'Is the line in the right place?'
      : 'Is the outline right?';
/** how exact an outline has to be */
export const outlineRule = (s: Pick<Structure, 'coverage' | 'versions'>): string => {
  const line = shownVersion(s as Structure).shapes.every((q) => !q.closed);
  const what = s.coverage === 'sample' ? 'each follows its border' : line ? 'it runs along the border' : 'it follows the border';
  return `Right means: ${what} on this plane, give or take the width of the line. Straight ends at the edge of the drawn area do not count.`;
};

// ---------------------------------------------------------------- the answers

/** `some`: for groups, where only some of the outlined ones are what the name says, or are outlined right */
export const NAME_ANSWERS = ['right', 'some', 'wrong', 'not there', "can't tell"] as const;
export const OUTLINE_ANSWERS = ['right', 'some', 'off', "can't tell"] as const;
export type NameAnswer = (typeof NAME_ANSWERS)[number];
export type OutlineAnswer = (typeof OUTLINE_ANSWERS)[number];
/** what was on screen when the person answered, in the unit of the image */
export interface SeenView extends Depth {
  image: string;
  axis: Axis;
  center: Pair;
  unit_per_pixel: number;
  stains: string[];
  /** even, stored, seams or mixed: which values of a slab were shown */
  values?: string;
  /** where the strips of a slab were shown: `stated`, or `corrected` and a version */
  strip_places?: string;
  /** false: the picture was still getting sharper */
  loaded?: boolean;
  /** how sharp the picture was: the voxel size of the finest level that was there all over the view; null when none was yet */
  picture_voxel?: number | null;
  /** false: the outlines were hidden */
  outlines?: boolean;
}
export interface Answer {
  structure: string;
  name: NameAnswer | null;
  outline: OutlineAnswer | null;
  correct_label: ShapeLabel | null;
  comment: string;
  shown: { version: number; label: ShapeLabel };
  /** when the name or the outline was answered last; empty before the first of them */
  at: string;
  /** what orders two copies: the last change of the judgment (name, outline, right name), and of the comment. Always later than the change
   * before it, so with a clock that was set back it can be later than `at`. */
  judged: string;
  commented: string;
  /** the later of the two */
  changed: string;
  seconds: number;
  view: SeenView | null;
  /** the maker's notes had been shown when this was answered */
  after_notes?: true;
  /** who gave the judgment, and who wrote the comment, when it is not the reviewer of the file */
  from?: string;
  comment_from?: string;
  /** the window the comment was typed in, and since when that window has been the only one to change it: what it replaced itself in that
   * time is gone for good, everything else that was finished is kept in `earlier` */
  comment_in?: string;
  comment_since?: string;
  /** the comment is still being typed: not kept when another one replaces it */
  comment_open?: true;
  /** what was replaced or lost, in the order of time. One without a name and an outline is a comment that lost against another. */
  earlier?: Answer[];
}
export interface Answers {
  reviewer: string;
  started: string;
  /** by structure id */
  by: Record<string, Answer>;
  /** the structures whose notes the person has opened, and when */
  notesSeen: Record<string, string>;
}
export const newAnswers = (now: string, reviewer = ''): Answers => ({ reviewer, started: now, by: {}, notesSeen: {} });

/** both questions are answered; "not there" answers the second one too */
export const isDone = (a: Answer | undefined): boolean => !!a && a.name !== null && (a.name === 'not there' || a.outline !== null);

export type AnswerPatch = Partial<Pick<Answer, 'name' | 'outline' | 'correct_label' | 'comment'>>;
/** now, or just after the change that this one replaces: another computer's clock may be ahead, and the later change must stay the later one */
function after(now: string, was: string | undefined): string {
  if (!was || was < now) return now;
  const t = Date.parse(was) + 1;
  return Number.isFinite(t) && t < 253402300800000 ? new Date(t).toISOString() : now;
}
const latest = (a: string, b: string): string => (a > b ? a : b);
const sameLabel = (a: ShapeLabel | null, b: ShapeLabel | null) => a?.text === b?.text && a?.term === b?.term;
/** something that was said is not said any more */
const replaced = (was: Answer, next: Answer): boolean =>
  (was.name !== null && was.name !== next.name) ||
  (was.outline !== null && was.outline !== next.outline) ||
  (was.correct_label !== null && !sameLabel(was.correct_label, next.correct_label));
const EARLIER = 50;
const said_ = (q: Answer) => q.name !== null || q.outline !== null || q.correct_label !== null;
/** the last ones of each kind: comments never push out a judgment */
function lastOf(all: Answer[]): Answer[] {
  const drop = new Set([true, false].flatMap((kind) => all.filter((q) => said_(q) === kind).slice(0, -EARLIER)));
  return all.filter((q) => !drop.has(q));
}
const withoutEarlier = (a: Answer): Answer => {
  const q = { ...a };
  delete q.earlier;
  delete q.comment_open;
  return q;
};
/** still being typed. A window that lives finishes a comment 2 seconds after the last letter, so after some minutes it is gone, and the text stands. */
const DEAD = 120_000; // not a product: that would stay in each module that needs only the axes of this file
const stillOpen = (q: Answer, at: string): boolean => !!q.comment_open && !(Date.parse(at) - Date.parse(q.commented) > DEAD);
/** a comment alone, as it goes into `earlier` */
const commentOf = (q: Answer): Answer => ({
  structure: q.structure,
  name: null,
  outline: null,
  correct_label: null,
  comment: q.comment,
  shown: q.shown,
  at: '',
  judged: '',
  commented: q.commented,
  changed: q.commented,
  seconds: 0,
  view: null,
  ...(q.comment_from ? { comment_from: q.comment_from } : {}),
  ...(q.comment_in ? { comment_in: q.comment_in } : {}),
  ...(q.comment_since ? { comment_since: q.comment_since } : {}),
});
/** the same words of the same window and person; two windows can also say the same, and then each of them said it */
const commentKey = (q: Answer): string => JSON.stringify([q.comment, q.comment_in ?? '', q.comment_from ?? '']);
const sameComment = (p: Answer, q: Answer): boolean => commentKey(p) === commentKey(q);
/** the reviewer wrote it in this window */
const ownComment = (q: Answer, window: string | undefined): boolean => q.comment_in === window && !q.comment_from;
/** the comment of p took the place of that of q in the window that wrote both, with nothing of another one in between: q is a step to p */
const steppedTo = (q: Answer, p: Answer): boolean =>
  !!q.comment_in &&
  p.comment_in === q.comment_in &&
  p.comment_from === q.comment_from &&
  p.commented > q.commented &&
  // (words of before that stand in it count only when it is finished: while it is typed they can go again)
  ((!p.comment_open && p.comment.includes(q.comment)) || (!!p.comment_since && p.comment_since === q.comment_since));
/**
 * The answers with one structure changed. Only an answer about the name or the outline sets `at` and `view`: a comment written later says
 * nothing about what was on the screen at the answer. A judgment that is replaced is kept in `earlier`, so that it leaves a trace, and what
 * the person thought before the maker's notes is not lost.
 */
export function answer(
  a: Answers,
  s: Structure,
  patch: AnswerPatch,
  at: {
    now: string;
    view: SeenView | null;
    seconds: number;
    window?: string;
    typing?: boolean;
    /** the answer before the person began to type this comment */
    before?: Answer;
  },
): Answers {
  const was = a.by[s.id];
  const looked = (patch.name !== undefined && patch.name !== null) || (patch.outline !== undefined && patch.outline !== null);
  const judges = patch.name !== undefined || patch.outline !== undefined || patch.correct_label !== undefined;
  const judged = judges ? after(at.now, was?.judged) : (was?.judged ?? '');
  const commented = patch.comment !== undefined ? after(at.now, was?.commented) : (was?.commented ?? '');
  // letters that were typed and taken back: the comment is still that of the other window or person, as it reads there by now
  let back = patch.comment !== undefined && at.before?.comment === patch.comment && !ownComment(at.before, at.window) ? at.before : null;
  if (back && was)
    for (const q of [was, ...(was.earlier ?? [])])
      if (q.comment && q.comment_in === back.comment_in && q.comment_from === back.comment_from && q.commented > back.commented) back = q;
  const next: Answer = {
    structure: s.id,
    name: was?.name ?? null,
    outline: was?.outline ?? null,
    correct_label: was?.correct_label ?? null,
    comment: was?.comment ?? '',
    ...patch,
    ...(back ? { comment: back.comment } : {}),
    shown: { version: shownVersion(s).version, label: s.label },
    at: looked ? at.now : (was?.at ?? ''),
    judged,
    commented,
    changed: latest(judged, commented),
    seconds: Math.round((was?.seconds ?? 0) + at.seconds),
    view: looked ? at.view : (was?.view ?? null),
    ...((judges ? s.id in a.notesSeen : was?.after_notes) ? { after_notes: true as const } : {}),
    ...(!judges && was?.from ? { from: was.from } : {}),
    ...(patch.comment === undefined
      ? {
          ...(was?.comment_from ? { comment_from: was.comment_from } : {}),
          ...(was?.comment_in ? { comment_in: was.comment_in } : {}),
          ...(was?.comment_since ? { comment_since: was.comment_since } : {}),
          ...(was?.comment_open ? { comment_open: true as const } : {}),
        }
      : back
        ? {
            ...(back.comment_from ? { comment_from: back.comment_from } : {}),
            ...(back.comment_in ? { comment_in: back.comment_in, comment_since: commented } : {}),
            ...(back.comment_open ? { comment_open: true as const } : {}),
          }
        : {
            ...(at.window
              ? {
                  comment_in: at.window,
                  comment_since: was && ownComment(was, at.window) ? (was.comment_since ?? was.commented) : commented,
                }
              : {}),
            ...(at.typing ? { comment_open: true as const } : {}),
          }),
  };
  if (next.name === 'not there') next.outline = null;
  if (next.name === 'right') next.correct_label = null;
  const earlier = [...(was?.earlier ?? []), ...(was && (replaced(was, next) || (judges && was.from)) ? [withoutEarlier(was)] : [])];
  // a finished comment of another window, which this one writes over
  if (was?.comment && next.comment !== was.comment && !ownComment(was, at.window) && !stillOpen(was, commented))
    if (!earlier.some((q) => sameComment(q, was))) earlier.push(commentOf(was));
  const others = earlier.filter((q) => said_(q) || !sameComment(q, next));
  if (others.length) next.earlier = lastOf(others);
  return { ...a, by: { ...a.by, [s.id]: next } };
}
/** which judgment this is: the same one has the same key in every copy; a comment that lost is known by its words and who wrote them where */
const judgmentKey = (a: Answer) =>
  said_(a) ? JSON.stringify([a.judged, a.name, a.outline, a.correct_label?.text, a.correct_label?.term]) : commentKey(a);
/**
 * Two copies of the answer for one structure. The judgment (name, outline, right name) and the comment are joined apart, of each the later
 * one. A judgment that loses and is not merely a step on the way to one that is kept goes into `earlier`; so does a comment of another
 * window that loses.
 */
function joinAnswer(a: Answer, b: Answer): Answer {
  const [ka, kb] = [judgmentKey(a), judgmentKey(b)];
  const [won, lost] = a.judged > b.judged || (a.judged === b.judged && ka >= kb) ? [a, b] : [b, a];
  const said = a.commented > b.commented || (a.commented === b.commented && a.comment >= b.comment) ? a : b;
  const chain = new Map<string, Answer>();
  for (const q of [...(a.earlier ?? []), ...(b.earlier ?? [])]) {
    const p = chain.get(judgmentKey(q));
    if (!p || p.commented < q.commented) chain.set(judgmentKey(q), q); // words that came back are as late as that
  }
  chain.delete(judgmentKey(won));
  if (ka !== kb && said_(lost) && ![won, ...chain.values()].some((q) => lost.judged <= q.judged && !replaced(lost, q)))
    chain.set(judgmentKey(lost), withoutEarlier(lost));
  // a half answer that another one completes is a step to it
  for (const [k, p] of chain)
    if (said_(p) && !isDone(p) && [won, ...chain.values()].some((q) => q !== p && said_(q) && p.judged <= q.judged && !replaced(p, q)))
      chain.delete(k);
  const unsaid = said === a ? b : a;
  chain.delete(commentKey(said));
  // what a window wrote on the way to its later text
  for (const [k, q] of chain) if (!said_(q) && [said, ...chain.values()].some((p) => p !== q && steppedTo(q, p))) chain.delete(k);
  // a finished comment stays, also when the judgment that it stood beside does not
  for (const q of [unsaid, ...(a.earlier ?? []), ...(b.earlier ?? [])])
    if (
      q.comment &&
      !stillOpen(q, said.commented) &&
      (said.comment_in || q.comment_in || said.comment_from !== q.comment_from) &&
      ![said, ...chain.values()].some((p) => (sameComment(p, q) && p.commented >= q.commented) || steppedTo(q, p))
    )
      chain.set(commentKey(q), commentOf(q));
  const when = (q: Answer) => q.judged || q.commented;
  const earlier = lastOf([...chain.values()].sort((p, q) => (when(p) < when(q) ? -1 : when(p) > when(q) ? 1 : 0)));
  return {
    structure: won.structure,
    name: won.name,
    outline: won.outline,
    correct_label: won.correct_label,
    comment: said.comment,
    shown: won.shown,
    at: won.at,
    judged: won.judged,
    commented: said.commented,
    changed: latest(won.judged, said.commented),
    seconds: Math.max(a.seconds, b.seconds),
    view: won.view,
    ...(won.after_notes ? { after_notes: true as const } : {}),
    ...(won.from ? { from: won.from } : {}),
    ...(said.comment_from ? { comment_from: said.comment_from } : {}),
    ...(said.comment_in ? { comment_in: said.comment_in } : {}),
    ...(said.comment_since ? { comment_since: said.comment_since } : {}),
    ...(said.comment_open ? { comment_open: true as const } : {}),
    ...(earlier.length ? { earlier } : {}),
  };
}
/** the same person: capitals and spaces at the ends do not count */
export const samePerson = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
/** the answers of `who` as they stand among those of somebody else */
function signed(q: Answer, who: string, among: string): Answer {
  const name = (was: string | undefined) => (samePerson(was ?? who, among) ? undefined : (was ?? who));
  const { from, comment_from, earlier, ...rest } = q;
  const [f, c] = [name(from), name(comment_from)];
  return {
    ...rest,
    ...(f && (q.name || q.outline || q.correct_label) ? { from: f } : {}),
    ...(c && q.comment ? { comment_from: c } : {}),
    ...(earlier ? { earlier: earlier.map((p) => signed(p, who, among)) } : {}),
  };
}
/**
 * Two copies of the answers of one person, from two tabs or a file, structure by structure. Whichever comes first, the result is the same.
 * Answers of somebody else are joined into those of `a`, and say from whom they are.
 */
export function mergeAnswers(a: Answers, b_: Answers): Answers {
  const b =
    a.reviewer && b_.reviewer && !samePerson(a.reviewer, b_.reviewer)
      ? { ...b_, by: Object.fromEntries(Object.entries(b_.by).map(([id, q]) => [id, signed(q, b_.reviewer, a.reviewer)])) }
      : b_;
  const by = { ...a.by };
  for (const [id, x] of Object.entries(b.by)) by[id] = by[id] ? joinAnswer(by[id], x) : x;
  const notesSeen = { ...b.notesSeen };
  for (const [id, t] of Object.entries(a.notesSeen)) if (!notesSeen[id] || t < notesSeen[id]!) notesSeen[id] = t;
  return { reviewer: a.reviewer || b.reviewer, started: b.started && b.started < a.started ? b.started : a.started, by, notesSeen };
}

export interface Progress {
  total: number;
  done: number;
  /** structures whose image this page can not show */
  blocked: number;
}
export function progress(set: ReviewSet, a: Answers, canShow: (im: ReviewImage) => boolean): Progress {
  const images = new Map(set.places.map((p) => [p.id, set.images[p.image]!]));
  const open = set.structures.filter((s) => canShow(images.get(s.place)!));
  return { total: open.length, done: open.filter((s) => isDone(a.by[s.id])).length, blocked: set.structures.length - open.length };
}

/** The structure to look at after `id`: the next one without an answer, from there on and then from the start; null when all are answered. */
export function nextOpen(ids: readonly string[], a: Answers, id: string | null): string | null {
  const i = id === null ? -1 : ids.indexOf(id);
  return (
    [...ids.slice(i + 1), ...ids.slice(0, i + 1)].find((q) => q !== id && !isDone(a.by[q])) ??
    (id !== null && !isDone(a.by[id]) ? id : null)
  );
}

/** what the page itself adds: its version, and for each image that was opened what it consisted of */
export interface PageFacts {
  app: string;
  images: Record<string, { strips?: Record<string, string[]>; voxel: (number | null)[] }>;
}
/** The file to send back. */
export function exportAnswers(
  set: ReviewSet,
  sha256: string,
  a: Answers,
  saved: string,
  page: PageFacts = { app: 'allineate', images: {} },
): string {
  const order = set.structures.map((s) => s.id);
  return (
    JSON.stringify(
      {
        schema: ANSWERS_SCHEMA,
        schema_version: VERSION,
        set: { id: set.id, set_version: set.set_version, title: set.title, sha256 },
        reviewer: a.reviewer.trim() || 'anonymous',
        started: a.started,
        saved,
        app: page.app,
        images: page.images,
        answers: order
          .filter((id) => a.by[id] && (said_(a.by[id]!) || a.by[id]!.comment || a.by[id]!.earlier?.length))
          .map((id) => a.by[id]),
        open: order.filter((id) => !isDone(a.by[id])),
        notes_seen: a.notesSeen,
      },
      null,
      1,
    ) + '\n'
  );
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/;
/** Answers from a file (to go on with on another computer) or from the browser's store, checked; throws with the reason. */
export function readAnswers(text: string, set: ReviewSet, sha256: string): Answers {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('the file is not JSON');
  }
  if (!isObj(j) || j.schema !== ANSWERS_SCHEMA) throw new Error('the file does not hold answers of a review');
  const of = isObj(j.set) ? j.set : {};
  if (of.sha256 !== sha256)
    throw new Error(of.id === set.id ? 'these answers are for another version of this set' : 'these answers are for another set');
  const s = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
  // a time orders two copies: one that is not a time, or lies more than a day ahead, must not win
  const t = (v: unknown) => (typeof v === 'string' && TIME.test(v) && Date.parse(v) <= Date.now() + 864e5 ? v : '');
  const known = new Map(set.structures.map((q) => [q.id, q]));
  const one = (v: unknown): Answer | null => {
    if (!isObj(v) || typeof v.structure !== 'string' || !known.has(v.structure)) return null;
    const shown = isObj(v.shown) ? v.shown : {};
    const view = isObj(v.view) ? v.view : null;
    const c = view && Array.isArray(view.center) && view.center.length === 2 && view.center.every(isNum) ? (view.center as Pair) : null;
    return {
      structure: v.structure,
      name: NAME_ANSWERS.includes(v.name as NameAnswer) ? (v.name as NameAnswer) : null,
      outline: OUTLINE_ANSWERS.includes(v.outline as OutlineAnswer) ? (v.outline as OutlineAnswer) : null,
      correct_label: sanitizeLabel(v.correct_label),
      comment: s(v.comment, 4000),
      shown: {
        version: Number.isInteger(shown.version) ? (shown.version as number) : 0,
        label: sanitizeLabel(shown.label) ?? known.get(v.structure)!.label,
      },
      at: t(v.at),
      judged: t(v.judged),
      commented: t(v.commented),
      changed: t(v.changed),
      seconds: isNum(v.seconds) ? v.seconds : 0,
      view:
        view && c && AXES.includes(view.axis as Axis)
          ? {
              image: s(view.image, 100),
              axis: view.axis as Axis,
              ...(isNum(view.plane) ? { plane: view.plane } : { position: isNum(view.position) ? view.position : 0 }),
              center: c,
              unit_per_pixel: isNum(view.unit_per_pixel) ? view.unit_per_pixel : 0,
              stains: Array.isArray(view.stains) ? view.stains.filter((q): q is string => typeof q === 'string').slice(0, 50) : [],
              ...(typeof view.values === 'string' ? { values: view.values.slice(0, 20) } : {}),
              ...(typeof view.strip_places === 'string' ? { strip_places: view.strip_places.slice(0, 40) } : {}),
              ...(typeof view.loaded === 'boolean' ? { loaded: view.loaded } : {}),
              ...(isNum(view.picture_voxel) || view.picture_voxel === null ? { picture_voxel: view.picture_voxel } : {}),
              ...(typeof view.outlines === 'boolean' ? { outlines: view.outlines } : {}),
            }
          : null,
      ...(v.after_notes === true ? { after_notes: true as const } : {}),
      ...(s(v.from, 200) ? { from: s(v.from, 200) } : {}),
      ...(s(v.comment_from, 200) ? { comment_from: s(v.comment_from, 200) } : {}),
      ...(s(v.comment_in, 20) ? { comment_in: s(v.comment_in, 20) } : {}),
      ...(s(v.comment_since, 40) ? { comment_since: s(v.comment_since, 40) } : {}),
      ...(v.comment_open === true ? { comment_open: true as const } : {}),
    };
  };
  const by: Answers['by'] = {};
  for (const v of Array.isArray(j.answers) ? j.answers : []) {
    const a = one(v);
    if (!a) continue;
    const earlier = (Array.isArray((v as Obj).earlier) ? ((v as Obj).earlier as unknown[]) : []).slice(0, 2 * EARLIER).map(one);
    if (earlier.some((q) => q)) a.earlier = earlier.filter((q): q is Answer => !!q);
    by[a.structure] = a;
  }
  const reviewer = s(j.reviewer, 200);
  const notesSeen: Answers['notesSeen'] = {};
  for (const [id, at] of Object.entries(isObj(j.notes_seen) ? j.notes_seen : {})) if (known.has(id)) notesSeen[id] = s(at, 60);
  return { reviewer: reviewer === 'anonymous' ? '' : reviewer, started: s(j.started, 60), by, notesSeen };
}

// ---------------------------------------------------------------- links

/** a longer link is cut by some mail and chat programs */
export const LINK_LONG = 8000;
export const LINK_MAX = 60_000;
const through = async (bytes: Uint8Array, t: CompressionStream | DecompressionStream, max: number): Promise<Uint8Array> => {
  const out = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(t as unknown as TransformStream<Uint8Array, Uint8Array>)
    .getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await out.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      await out.cancel();
      throw new Error('too large');
    }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
};
/** The text of a set as one word for a link (deflate, base64url), or null when it is too long for one. The very bytes come back, so the
 * hash of the set stays the same. */
export async function packSet(text: string): Promise<string | null> {
  const b = await through(new TextEncoder().encode(text), new CompressionStream('deflate-raw'), LIMITS.bytes);
  if (b.length > (LINK_MAX * 3) / 4) return null;
  let s = '';
  for (const q of b) s += String.fromCharCode(q);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function unpackSet(word: string): Promise<string> {
  if (word.length > LINK_MAX || !/^[A-Za-z0-9_-]+$/.test(word)) throw new Error('the link is cut or changed');
  try {
    const raw = atob(word.replace(/-/g, '+').replace(/_/g, '/'));
    const b = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(await through(b, new DecompressionStream('deflate-raw'), LIMITS.bytes));
  } catch {
    throw new Error('the link is cut or changed');
  }
}
export async function sha256Of(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
