// A scene file: a view that the makers of a dataset saved from Neuroglancer (issue #242), which puts several of its images together: a whole
// hemisphere and finer and finer scans inside it. It is a file of the archive, so nothing in it is trusted: the page takes the ids of
// Zarrs, numbers and short texts out of it, and builds its own view. Addresses, shaders and settings of the file are never loaded. Pure.
import {
  applied,
  besideName,
  inverse,
  ZARR_BASE,
  zarrIdOf,
  type Affine,
  type DataType,
  type FileRef,
  type VolumeInfo,
} from '@allineate/core';
import type { ScenePlace } from '@allineate/readers';

type Three = [number, number, number];
export interface SceneImage {
  zarr: string;
  /** the name of the layer */
  name: string;
  place: ScenePlace;
  /** the values shown from black to white */
  range?: [number, number];
  opacity: number;
  on: boolean;
}
export interface Scene {
  title: string;
  images: SceneImage[];
  /** places with a name; x, y, z in um of the scene */
  points: { name: string; at: Three }[];
  /** the middle of the view, x, y, z in um, and um for one pixel of the screen */
  position?: Three;
  zoom?: number;
  /** what the page does not show, in words */
  left: string[];
}
/** the largest scene file that is read, and how much of it is used */
export const SCENE = { bytes: 2e6, layers: 200, images: 24, points: 200 };

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
/** a short text on one line, without the characters that turn the direction of writing */
const text = (x: unknown, n: number): string =>
  typeof x === 'string'
    ? x
        .slice(0, 10 * n)
        .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
        .trim()
        .slice(0, n)
    : '';
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const XYZ = ['x', 'y', 'z'] as const;
const UM: Record<string, number> = { m: 1e6, mm: 1e3, um: 1, '\u00b5m': 1, nm: 1e-3 };

/** the axes of a space and the um of one step on each; null when it is not a space of x, y and z in a unit of length */
function spaceOf(x: unknown): { names: string[]; um: number[] } | null {
  const names = Object.keys(obj(x));
  const um = names.map((n) => {
    const [size, unit] = list(obj(x)[n]);
    return isNum(size) && typeof unit === 'string' && Object.hasOwn(UM, unit) ? size * UM[unit]! : NaN;
  });
  return names.length === 3 && XYZ.every((a) => names.includes(a)) && um.every((u) => u >= 1e-6 && u <= 1e6) ? { names, um } : null;
}
/** a place in the order x, y, z, in um */
const placeIn = (s: { names: string[]; um: number[] }, p: unknown): Three | null => {
  const q = list(p);
  // looked at before it is used: a list in a list in a list, and so on, made into a number would end the reading of the file
  if (q.length !== 3 || !q.every(isNum)) return null;
  const at = XYZ.map((a) => q[s.names.indexOf(a)]! * s.um[s.names.indexOf(a)]!) as Three;
  return at.every((v) => Math.abs(v) < 1e9) ? at : null;
};
/** where a source lies: without a matrix when the scene does not say it, undefined when the page cannot follow it */
function whereOf(transform: unknown): Pick<ScenePlace, 'matrix' | 'names'> | undefined {
  if (transform === undefined) return { matrix: null };
  const { matrix, outputDimensions, inputDimensions } = obj(transform);
  const out = spaceOf(outputDimensions);
  // other steps on the axes of the file itself: no scene of a dataset was seen that has them
  if (!out || inputDimensions !== undefined) return undefined;
  // the viewer takes the place from the file then, and the names of its axes from here
  if (matrix === undefined) return { matrix: null, names: out.names as ('x' | 'y' | 'z')[] };
  const rows = list(matrix).map(list);
  if (rows.length !== 3 || !rows.every((r) => r.length === 4 && r.every(isNum))) return undefined;
  const m = XYZ.map((a) => {
    const k = out.names.indexOf(a);
    const r = rows[k] as number[];
    return [...r.slice(0, 3), r[3]! * out.um[k]!];
  });
  // a scan is not stretched or pressed together a thousand times, in any direction, and lies within a kilometer
  const mild = (a: Affine | null) => !!a?.every((r) => r.slice(0, 3).every((v) => Math.abs(v) <= 1001));
  return mild(m) && mild(inverse(m)) && m.every((r) => Math.abs(r[3]!) < 1e9) ? { matrix: m } : undefined;
}
/** the values from black to white; undefined when the file gives none, null when they cannot be read */
const rangeOf = (controls: unknown): [number, number] | undefined | null => {
  const all = Object.values(obj(controls)).map((c) => obj(c).range);
  const r = all.map(list).find((q) => q.length === 2 && q.every(isNum) && q[0] !== q[1]);
  return (r as [number, number] | undefined) ?? (all.some((q) => q !== undefined) ? null : undefined);
};
/**
 * The Zarr that a layer shows, whatever way the address is written: its id, or in words why not. Only the archive's own Zarrs, and only a whole
 * one: a matrix for one level counts the voxels of that level, and would give the image another size and place.
 */
function zarrOf(source: unknown): { zarr: string } | string {
  const url = typeof source === 'string' ? source : obj(source).url;
  const [, base = '', inner = ''] =
    (typeof url === 'string' && /^(?:zarr[23]?:\/\/)?([^|]*)(?:\|zarr[23]?:\/?([^|?#]*))?$/.exec(url)) || [];
  const at = base.replace(/([^/])$/, '$1/');
  const zarr = zarrIdOf(at);
  if (!zarr) return 'it is not an OME-Zarr image of the archive';
  return at === `${ZARR_BASE}${zarr}/` && !inner
    ? { zarr }
    : 'its address is a part of an OME-Zarr, such as one level, and not the whole image';
}
/** Whether a shader leaves out the value 0. Comments do not count. Each step goes through the text once, however it is made. */
const leavesOut0 = (shader: unknown): boolean =>
  typeof shader === 'string' && /==0(\.0*)?\)\{?discard/.test(shader.replace(/\/\*[^]*?(?:\*\/|$)|\/\/.*/g, ' ').replace(/\s+/g, ''));

const BRIGHTNESS = 'its brightness is not one that its values can have';
/** said of every scene: a shader can do anything, and is not read */
export const SETTINGS = 'Colors and other settings of the scene file are not used.';
/** what the page leaves out of a scene, for the person; empty when that is nothing */
export const leftText = (left: readonly string[], most = 5): string =>
  left.length
    ? `Not shown from the scene: ${left.slice(0, most).join('; ')}${left.length > most ? `; and ${left.length - most} more` : ''}. ${SETTINGS}`
    : '';

/** of an image whose file names several further spaces, when the scene does not say which one is meant: the viewer takes the first one */
export const spacesText = (names: readonly string[]): string =>
  `Its file puts it into ${names.length} spaces, and the scene does not say which one is meant. ` +
  `It lies in the first one, "${text(names[0], 40)}", as in the viewer.`;

/** Reads a scene file. Throws, with the reason, when nothing in it can be shown. */
export function readScene(x: unknown): Scene {
  const s = obj(x);
  const out: Scene = { title: text(s.title, 120), images: [], points: [], left: [] };
  const layers = list(s.layers);
  if (!layers.length) throw new Error('this file is not a scene of the viewer: it has no layers');
  let named = 0;
  for (const l of layers.slice(0, SCENE.layers).map(obj)) {
    const name = text(l.name, 80) || 'a layer without a name';
    const no = (why: string) => void out.left.push(`"${name}": ${why}`);
    const source = Array.isArray(l.source) && l.source.length === 1 ? l.source[0] : l.source;
    if (l.type === 'annotation') {
      const { url, transform } = obj(source);
      const space = transform === undefined ? spaceOf(s.dimensions) : spaceOf(obj(transform).outputDimensions);
      const own = (typeof source === 'string' ? source : url) === 'local://annotations';
      if (!own || !space || obj(transform).matrix !== undefined || obj(transform).inputDimensions !== undefined) {
        no('its places are not in the file, or not in a way that this page reads');
        continue;
      }
      const marks = list(l.annotations).map(obj);
      let other = 0;
      for (const a of marks) {
        const at = a.type === 'point' ? placeIn(space, a.point) : null;
        if (!at) other++;
        else if (++named <= SCENE.points) out.points.push({ name: text(a.description, 120) || `place ${out.points.length + 1}`, at });
      }
      if (other) no(`${marks.length - other} of its ${marks.length} marks are shown: the page reads single points only`);
      continue;
    }
    // a layer without a type is an image, for the viewer too
    const from = l.type === 'image' || l.type === undefined ? zarrOf(source) : 'it is not an image';
    const where = whereOf(obj(source).transform);
    if (typeof from === 'string') {
      no(from);
      continue;
    }
    const { zarr } = from;
    if (!where) no('its place is written in a way that this page does not read');
    else if (out.images.some((i) => i.zarr === zarr)) no('its image is there already');
    else if (out.images.length >= SCENE.images) no(`a scene can have ${SCENE.images} images here`);
    else {
      const range = rangeOf(l.shaderControls);
      if (range === null) no(BRIGHTNESS);
      const opacity = isNum(l.opacity) ? Math.min(1, Math.max(0, l.opacity)) : 0.5;
      // the one thing that is asked of its shader
      const hollow = leavesOut0(l.shader);
      out.images.push({
        zarr,
        name,
        place: { ...where, ...(hollow ? { hollow } : {}) },
        ...(range ? { range } : {}),
        // what cannot be seen is off: switched on, it is seen
        opacity: opacity || 1,
        on: opacity > 0 && l.visible !== false && l.archived !== true,
      });
    }
  }
  if (layers.length > SCENE.layers) out.left.push(`the file has ${layers.length} layers, and the page reads the first ${SCENE.layers}`);
  if (named > SCENE.points) out.left.push(`the file names ${named} places, and the page keeps the first ${SCENE.points}`);
  if (!out.images.length) throw new Error(`this scene has no image that this page can show. ${out.left.slice(0, 3).join('; ')}`);
  const space = spaceOf(s.dimensions);
  if (
    list(s.crossSectionOrientation)
      .slice(0, 3)
      .some((v) => v !== 0)
  )
    out.left.push('the view is turned in the file, and straight here');
  const position = space && placeIn(space, s.position);
  if (position) out.position = position;
  const zoom = space && isNum(s.crossSectionScale) ? s.crossSectionScale * Math.min(...space.um) : 0;
  if (zoom > 1e-4 && zoom < 1e6) out.zoom = zoom;
  return out;
}
export const placesOf = (s: Scene): Map<string, ScenePlace> =>
  new Map(s.images.map((i) => [i.zarr, { ...i.place, ...(i.on ? {} : { off: true }) }]));

/** The scene as part of the opened image: its file and the named places, for the list, a link and a project. */
export function sceneOf(s: Scene, back: Affine, file: FileRef): NonNullable<VolumeInfo['scene']> {
  const at = ([x, y, z]: Three) => applied(back, [z, y, x]);
  return {
    file,
    title: s.title,
    names: Object.fromEntries(s.images.map((i) => [i.zarr, i.name])),
    points: s.points.map((p) => ({ name: p.name, at: at(p.at) })),
  };
}
const WHOLE: Partial<Record<DataType, readonly [number, number]>> = {
  uint8: [0, 255],
  int8: [-128, 127],
  uint16: [0, 65535],
  int16: [-32768, 32767],
  uint32: [0, 2 ** 32 - 1],
  int32: [-(2 ** 31), 2 ** 31 - 1],
};
/** the brightness that a scene gives to its images, by the id of the Zarr, and in words where the data cannot have it: the viewer drops that */
export function brightnessOf(
  s: Scene,
  info: Pick<VolumeInfo, 'zarr' | 'dtype' | 'beside'>,
): { ranges: Map<string, [number, number]>; left: string[] } {
  const types = new Map([[info.zarr?.[0]?.zarr, info.dtype], ...(info.beside ?? []).map((b) => [b.zarr.zarr, b.dtype] as const)]);
  const given = s.images.filter((i) => i.range && types.has(i.zarr));
  const can = (i: SceneImage) => {
    const [lo, hi] = WHOLE[types.get(i.zarr)!] ?? [-Infinity, Infinity];
    return i.range!.every((v) => Math.round(v) >= lo && Math.round(v) <= hi);
  };
  return {
    ranges: new Map(given.filter(can).map((i) => [i.zarr, i.range!])),
    left: given.filter((i) => !can(i)).map((i) => `"${i.name}": ${BRIGHTNESS}`),
  };
}
interface Layer {
  type?: string;
  name: string;
  opacity?: number;
  visible?: boolean;
  shaderControls?: unknown;
}
type State = { dimensions?: unknown; position: number[]; crossSectionScale: number; layers: object[] };
/** the layer with the named places of a scene, and one for what a person added to it */
export const PLACES = 'scene places';
export const ADDED = 'added places';
const RED = '#ff5050';
type Points = NonNullable<VolumeInfo['scene']>['points'];
type Marks = { type: string; name: string; visible?: boolean; annotationColor?: string; source?: unknown; annotations?: Obj[] };
const marksOf = (l: Marks) => list(l.annotations).map(obj);
/** a place (z, y, x) in the order that the view or a layer names its axes */
const inOrder = (dimensions: unknown, at: Three) => Object.keys(obj(dimensions)).map((a) => at['zyx'.indexOf(a)] ?? 0);
/** the id of a mark of the scene ends with this: a mark that a person moved or renamed keeps its id, and does not fit it any more */
function sealed(name: unknown, point: unknown): string {
  let n = 0x811c9dc5;
  // the viewer keeps places as 32-bit numbers
  for (const c of JSON.stringify([name, list(point).map((v) => Math.fround(Number(v)))])) n = Math.imul(n ^ c.charCodeAt(0), 0x01000193);
  return (n >>> 0).toString(36);
}
const ITS = /^scene(\d+)(?:-(\w+))?$/;
const placesLayer = (state: State, points: Points): Marks => ({
  type: 'annotation',
  name: PLACES,
  // the viewer's own axes: others would move the view (inViewerSpace)
  source: { url: 'local://annotations', transform: { outputDimensions: state.dimensions } },
  annotationColor: RED,
  annotations: points.map((p, i) => {
    const point = inOrder(state.dimensions, p.at);
    return { type: 'point', id: `scene${i}-${sealed(p.name, point)}`, point, description: p.name };
  }),
});
/**
 * The named places in a view that a link or project file holds: those of the scene file, whatever the link says, so that it cannot claim a place
 * that the dataset does not state. In place. What a person added to their layer or changed in it is kept, in a layer of its own; returns that in
 * words. `same`: the scene file is as when the view was saved; else its marks can be old ones, which nobody changed.
 */
export function placesAgain(state: State, points: Points, same: boolean): string {
  const all = state.layers as Marks[];
  const isPlaces = (l: Marks) => l.type === 'annotation' && l.name === PLACES;
  const was = all.filter(isPlaces);
  if (!was.length) return '';
  const own = was.map((l) => {
    const axes = obj(obj(l.source).transform).outputDimensions ?? state.dimensions;
    const isIts = (a: Obj) => {
      const [, k, seal] = ITS.exec(String(a.id)) ?? [];
      if (k === undefined || a.type !== 'point') return false;
      if (!same) return seal === sealed(a.description, a.point);
      const p = points[Number(k)];
      const [at, q] = [p ? inOrder(axes, p.at) : [], list(a.point)];
      return !!p && a.description === p.name && at.every((v, n) => Math.abs(v - Number(q[n])) <= 1e-3 + 1e-6 * Math.abs(v));
    };
    return { ...l, annotations: marksOf(l).filter((a) => !isIts(a)) };
  });
  const first = all.indexOf(was[0]!);
  const rest = all.filter((l) => !isPlaces(l));
  const its = points.length ? [{ ...placesLayer(state, points), ...(was[0]!.visible === false ? { visible: false } : {}) }] : [];
  // a link can hold very many marks and layers: each is looked at once
  const names = new Set(rest.map((l) => l.name));
  const added = new Map<string, { l: Marks; ids: Set<string> }>();
  for (const l of rest)
    if (l.type === 'annotation' && new RegExp(`^${ADDED}( \\d+)?$`).test(l.name))
      added.set(JSON.stringify(l.source), { l, ids: new Set(marksOf(l).map((a) => String(a.id))) });
  let [n, layer, mark] = [0, 1, 0];
  for (const l of own.filter((q) => q.annotations.length)) {
    n += l.annotations.length;
    const from = JSON.stringify(l.source);
    let into = added.get(from);
    if (!into) {
      let name = ADDED;
      while (names.has(name)) name = `${ADDED} ${++layer}`;
      names.add(name);
      into = { l: { ...l, name, annotationColor: '#ffd040', annotations: [] }, ids: new Set() };
      added.set(from, into);
      rest.push(into.l);
    }
    const marks = (into.l.annotations = marksOf(into.l));
    for (const a of l.annotations) {
      let id = String(a.id ?? '');
      while (!id || into.ids.has(id) || ITS.test(id)) id = `added${mark++}`;
      into.ids.add(id);
      marks.push({ ...a, id });
    }
  }
  rest.splice(Math.min(first, rest.length), 0, ...its);
  state.layers = rest;
  return n
    ? `${n === 1 ? 'One mark that is' : `${n} marks that are`} not in the scene file ${n === 1 ? 'is' : 'are'} in the layer "${ADDED}".`
    : '';
}
/** Shows an opened image as the scene does: place and zoom, how much of each image is seen, its brightness, the named places. In place. */
export function dressed(state: State, s: Scene, back: Affine, info: VolumeInfo): void {
  const step = Math.min(...info.voxel.map((v) => v ?? 1));
  if (s.position) state.position = [...applied(back, [s.position[2], s.position[1], s.position[0]])].reverse();
  if (s.zoom) state.crossSectionScale = s.zoom / step;
  const shown = new Map([
    ['image', info.zarr?.[0]?.zarr] as const,
    ...(info.beside ?? []).map((b, i) => [besideName(i), b.zarr.zarr] as const),
  ]);
  const { ranges } = brightnessOf(s, info);
  for (const l of state.layers as Layer[]) {
    const i = s.images.find((q) => q.zarr === shown.get(l.name));
    if (!i) continue;
    // under all others, half of the first image would only be a darker one
    if (l.name !== 'image') l.opacity = i.opacity;
    if (!i.on) l.visible = false;
    const range = ranges.get(i.zarr);
    if (range) l.shaderControls = { ...obj(l.shaderControls), value: { range } };
  }
  const points = info.scene?.points ?? [];
  if (points.length) state.layers.push(placesLayer(state, points));
}
