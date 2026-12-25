// Layer specifications (the JSON Neuroglancer keeps in `state.layers`) and pure edits of a layer list. The viewer adapter
// (viewer.ts) applies an edited list without touching the view; nothing here reads or writes the viewer.
import { parseFileVolumeAddress } from './source.js';
import type { Dimensions } from './view.js';
import { parseSlabId, volumeIdOf } from './volumes.js';

/** A data source as written in a layer spec: a URL, an object with a URL (and an optional transform), or several. */
export type SourceObject = { url: string; transform?: Record<string, unknown>; [k: string]: unknown };
export type SourceSpec = string | SourceObject | (string | SourceObject)[];

export interface LayerSpec {
  name: string;
  type: string;
  source?: SourceSpec;
  visible?: boolean;
  tab?: string;
  [k: string]: unknown;
}
export interface ImageLayerSpec extends LayerSpec {
  type: 'image';
  shader?: string;
  /** slider values are numbers; color controls are '#rrggbb' strings and checkbox controls booleans */
  shaderControls?: Record<string, number | string | boolean>;
  opacity?: number;
  blend?: string;
}
export interface SegmentationLayerSpec extends LayerSpec {
  type: 'segmentation';
  selectedAlpha?: number;
  notSelectedAlpha?: number;
  segmentColors?: Record<string, string>;
}
export type Annotation =
  | { type: 'ellipsoid'; id: string; center: number[]; radii: number[] }
  | { type: 'line'; id: string; pointA: number[]; pointB: number[] }
  | { type: 'point'; id: string; point: number[] };
export interface AnnotationLayerSpec extends LayerSpec {
  type: 'annotation';
  annotations?: Annotation[];
  annotationColor?: string;
  shader?: string;
}

/** The app's own result layers are named `allineate ...`; everything else belongs to the person (image, their annotations). */
export const HW_PREFIX = 'allineate ';
/** The prefix of result layers in links and project files made before the rename (#177): still recognized, never written. */
export const LEGACY_HW_PREFIX = 'hwseg ';
export const isHwLayer = (name: string): boolean => name.startsWith(HW_PREFIX) || name.startsWith(LEGACY_HW_PREFIX);

/** The end of a result layer's name when its run covered only part of the view (issue #421): links and project files keep it. */
export const PART_OF_VIEW = ' (part of the view)';
/** Layer names that say so: `part(layer)` true adds PART_OF_VIEW, false takes it away, null leaves the layer as it is. */
export function markPart(layers: readonly LayerSpec[], part: (l: LayerSpec) => boolean | null): LayerSpec[] {
  return layers.map((l) => {
    const is = part(l);
    const has = l.name.endsWith(PART_OF_VIEW);
    if (is === null || is === has) return l;
    return { ...l, name: is ? l.name + PART_OF_VIEW : l.name.slice(0, -PART_OF_VIEW.length) };
  });
}

export const isImageLayer = (l: LayerSpec): l is ImageLayerSpec => l.type === 'image';
export const isSegmentationLayer = (l: LayerSpec): l is SegmentationLayerSpec => l.type === 'segmentation';

/** Exposure window found by the exposure program: log(I+1) lower / upper bound and gamma. */
export interface Exposure {
  lo: number;
  hi: number;
  gamma: number;
}

/** A segmentation layer showing a label volume, with the app's display defaults (selected-segment opacity, no outlines of the rest). */
export function segLayer(
  name: string,
  source: SourceSpec,
  alpha: number,
  extra: Partial<SegmentationLayerSpec> = {},
): SegmentationLayerSpec {
  return { type: 'segmentation', name, source, selectedAlpha: alpha, notSelectedAlpha: 0, tab: 'rendering', ...extra };
}

/** The (first) URL of a layer's source, or undefined. */
export function layerSourceUrl(l: LayerSpec): string | undefined {
  const s = Array.isArray(l.source) ? l.source[0] : l.source;
  return typeof s === 'string' ? s : s?.url;
}

/** Every source URL a list of layers reads from. */
export function sourceUrls(layers: readonly LayerSpec[]): string[] {
  const out: string[] = [];
  for (const l of layers)
    for (const s of Array.isArray(l.source) ? l.source : l.source === undefined ? [] : [l.source])
      out.push(typeof s === 'string' ? s : s.url);
  return out;
}

/** `layers` without those `drop` selects, then `add` appended (a layer named like an added one is replaced). */
export function replaceLayers(layers: readonly LayerSpec[], drop: (l: LayerSpec) => boolean, add: readonly LayerSpec[] = []): LayerSpec[] {
  const names = new Set(add.map((l) => l.name));
  return [...layers.filter((l) => !drop(l) && !names.has(l.name)), ...add];
}

/** Add a layer at the end, replacing any layer of the same name. */
export const upsertLayer = (layers: readonly LayerSpec[], spec: LayerSpec): LayerSpec[] => replaceLayers(layers, () => false, [spec]);

/** Remove layers by name, or by a predicate. */
export function removeLayers(layers: readonly LayerSpec[], which: string | ((l: LayerSpec) => boolean)): LayerSpec[] {
  const drop = typeof which === 'string' ? (l: LayerSpec) => l.name === which : which;
  return layers.filter((l) => !drop(l));
}

/** Neuroglancer's blend modes of an image layer: `default` draws over the layers below, `additive` adds to them. */
export type BlendMode = 'default' | 'additive';
/**
 * Display properties of one layer that can change without reloading its data (ViewerCore.patchLayer applies them to the live
 * layer). `shaderControls` is the whole control map: controls it leaves out go back to their shader defaults.
 */
export interface LayerPatch {
  visible?: boolean;
  /** image layers */
  opacity?: number;
  blend?: BlendMode;
  shader?: string;
  shaderControls?: Record<string, unknown>;
  /** segmentation layers: opacity of the selected segments */
  selectedAlpha?: number;
}

/** A layer spec with a patch applied (as Neuroglancer writes it: `visible` only when false). */
export function patchLayerSpec<T extends LayerSpec>(spec: T, patch: LayerPatch): T {
  const out: LayerSpec = { ...spec };
  for (const k of ['opacity', 'blend', 'shader', 'selectedAlpha'] as const) if (patch[k] !== undefined) out[k] = patch[k];
  if (patch.shaderControls !== undefined) out.shaderControls = { ...patch.shaderControls };
  if (patch.visible === false) out.visible = false;
  else if (patch.visible === true) delete out.visible;
  return out as T;
}

/** Set the exposure window (2 decimals) on the first image layer whose shader has our `lo` / `hi` / `gamma` sliders. */
export function withExposure(layers: readonly LayerSpec[], rec: Exposure | null | undefined): LayerSpec[] {
  if (!rec) return [...layers];
  let done = false;
  return layers.map((l) => {
    if (done || !isImageLayer(l)) return l;
    done = true;
    if (!/uicontrol float lo/.test(String(l.shader ?? ''))) return l;
    return {
      ...l,
      shaderControls: { ...(l.shaderControls ?? {}), lo: +rec.lo.toFixed(2), hi: +rec.hi.toFixed(2), gamma: +rec.gamma.toFixed(2) },
    };
  });
}

/**
 * An annotation layer on `local://annotations` without a transform gets the viewer's own dimensions (same names, order and
 * scales). Any other annotation space changes the global coordinate space when the layer comes or goes, which moves or
 * resets the view (Neuroglancer re-derives the position).
 */
export function inViewerSpace(spec: LayerSpec, dims: Dimensions | undefined): LayerSpec {
  if (spec.type !== 'annotation' || !dims || Array.isArray(spec.source)) return spec;
  const s = spec.source;
  const url = typeof s === 'string' ? s : s?.url;
  if (url !== 'local://annotations' || (typeof s === 'object' && s.transform)) return spec;
  return { ...spec, source: { ...(typeof s === 'object' ? s : {}), url, transform: { outputDimensions: dims } } };
}

const SEG_ID = /(virtual\/(?:[0-9a-f]{32}\/)?seg\/[A-Za-z0-9_-]+)(\.[a-z0-9]+)?/;
/**
 * Give the virtual segmentation layers a fresh source URL (`virtual/<token>/seg/<id>.<stamp>`) so Neuroglancer fetches them again;
 * `only` limits it to one volume id. Returns the new list and how many layers changed.
 */
export function restampSegSources(
  layers: readonly LayerSpec[],
  stamp: string,
  only: string | null = null,
): { layers: LayerSpec[]; n: number } {
  let n = 0;
  const out = layers.map((l) => {
    if (l.type !== 'segmentation') return l;
    const u = layerSourceUrl(l);
    if (!u || volumeIdOf(u)?.which !== 'seg' || (only && !u.includes(only))) return l;
    if (Array.isArray(l.source)) return l; // virtual volumes are single-source layers; leave anything else alone (not counted)
    const nu = u.replace(SEG_ID, '$1.' + stamp);
    n++;
    if (typeof l.source === 'string') return { ...l, source: nu };
    return { ...l, source: { ...(l.source as SourceObject), url: nu } };
  });
  return { layers: out, n };
}

/** Where the image of a view comes from: DANDI zarr ids, and whether it is our virtual stitched slab (with seam correction). */
export interface ImageSource {
  ids: string[];
  virtual: boolean;
  seams: boolean;
  /** the strips at corrected places, joined as the page shows them (issue #295); absent: as the archive places them */
  joined?: true;
}

/**
 * The image source of the first image layer. Throws when there is none or it is not a DANDI zarr / virtual slab. `opened`: the id of the
 * image this page shows, when a source is that of an OME-Zarr from "Open data" (zarrimage.ts).
 */
export function imageSource(layers: readonly LayerSpec[] | undefined, opened?: (source: unknown) => string | null): ImageSource {
  const L = (layers ?? []).find((l) => l.type === 'image');
  if (!L) throw new Error('no image layer');
  const own = opened?.(L.source);
  if (own) return { ids: [own], virtual: true, seams: false };
  // our stitched slab, with or without a page token (the core's parser, so both URL forms mean the same here and everywhere)
  for (const u of sourceUrls([L])) {
    const v = volumeIdOf(u);
    const file = v && v.which === 'vol' ? parseFileVolumeAddress(v.id) : null; // an image opened from files
    if (file) return { ids: [file.id], virtual: true, seams: false };
    const slab = v && v.which === 'slab' ? parseSlabId(v.id) : null;
    // even illumination is for looking only: models and Python read the counts without it, so it is not part of the source (#236).
    // Places are: a result must lie on the tissue that the person sees
    // key order matters: the object is part of the run parameters encoded in segmentation volume ids
    if (slab) return { ids: slab.ids, virtual: true, seams: slab.seams, ...(slab.joined ? { joined: true as const } : {}) };
  }
  const txt = JSON.stringify(L.source);
  const ids = [...new Set([...txt.matchAll(/dandiarchive\.s3\.amazonaws\.com\/zarr\/([0-9a-f-]{36})/g)].map((m) => m[1] ?? ''))];
  if (!ids.length) throw new Error('image layer is not a DANDI zarr source');
  return { ids, virtual: false, seams: false };
}
