// The cross-section panels of a Neuroglancer viewer, each with its own place, zoom and turn (issue #280): layer groups side by side, a view
// without a panel that loads data ahead, and layer groups that keep all layers when the layer list is built again. Touches Neuroglancer's
// internals, as viewer.ts does; typed structurally.
import type { SliceProjectionLike } from './viewer.js';

interface Signal {
  add(cb: () => void): () => unknown;
}
/** Neuroglancer's NavigationState, the parts used. */
export interface NavigationLike {
  changed: Signal;
  position: { value: ArrayLike<number>; coordinateSpace: { value: { names: readonly string[] } } };
  pose: {
    orientation: { orientation: ArrayLike<number>; restoreState(q: unknown): void };
    displayDimensionRenderInfo: { addRef(): unknown };
  };
  zoomFactor: { value: number };
  depthRange: { addRef(): unknown };
}
interface VisibilityLike {
  value: number;
  changed: Signal;
}
/** A level of an image as a view draws it: how large its voxels are along the axes of the view, in the unit of `pixelSize`. */
interface LevelLike {
  effectiveVoxelSize: ArrayLike<number>;
}
const COARSE_PIXELS = 128;
interface SliceViewLike {
  chunkManager: unknown;
  layerManager: unknown;
  wireFrame: unknown;
  navigationState: NavigationLike;
  visibility: VisibilityLike & { add(v: VisibilityLike): () => void };
  projectionParameters: { value: SliceProjectionLike & { pixelSize: number }; setViewport(v: unknown): void };
  visibleLayers: Map<unknown, { visibleSources: readonly LevelLike[] }>;
  /** the lists `visibleSources` are worked out anew at the next question */
  visibleSourcesStale?: boolean;
  isReady(): boolean;
  flushBackendProjectionParameters(): void;
  dispose(): void;
}
export interface SlicePanelLike {
  element: HTMLElement;
  sliceView: SliceViewLike;
  renderViewport: unknown;
}
export interface PanelsViewerLike {
  display: { panels: Iterable<unknown> };
  navigationState: unknown;
}
/** Where a view looks: the global position, the turn (a quaternion) and voxels per screen pixel. */
export interface Camera {
  position: number[];
  orientation: number[];
  zoom: number;
}

const near = (a: ArrayLike<number>, b: ArrayLike<number>, tol: number, part = 0) =>
  a.length === b.length && Array.from(a).every((v, i) => Math.abs(v - b[i]!) <= Math.max(tol, part * Math.abs(v)));
const sameTurn = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  near(a, b, 1e-6) ||
  near(
    a,
    Array.from(b, (v) => -v),
    1e-6,
  );

/** the same place, but for what single precision loses */
export const samePlace = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => near(a, b, 1e-3, 2e-7);

/** Where a navigation state looks, or null while the layers and with them the axes are being built again. */
export function cameraOf(nav: NavigationLike): Camera | null {
  const p = Array.from(nav.position.value ?? []);
  const names = nav.position.coordinateSpace.value.names;
  const zoom = nav.zoomFactor.value;
  if (!p.length || p.length !== names.length || !p.every(Number.isFinite) || !(zoom > 0)) return null;
  return { position: p, orientation: Array.from(nav.pose.orientation.orientation), zoom };
}
/** Looks elsewhere; parts that are the same already are left alone, so nothing is told that did not change. */
export function lookFrom(nav: NavigationLike, c: Camera): void {
  if (!sameTurn(nav.pose.orientation.orientation, c.orientation)) nav.pose.orientation.restoreState(c.orientation);
  if (!(Math.abs(nav.zoomFactor.value - c.zoom) <= 1e-7 * c.zoom)) nav.zoomFactor.value = c.zoom;
  if (!samePlace(nav.position.value, c.position)) nav.position.value = Float32Array.from(c.position);
}

/** The cross-section panels, from the upper left, line by line. */
export function slicePanels(viewer: PanelsViewerLike): SlicePanelLike[] {
  const at = (p: SlicePanelLike) => p.element.getBoundingClientRect();
  return ([...viewer.display.panels] as SlicePanelLike[])
    .filter((p) => p.sliceView && p.element)
    .sort((a, b) => {
      const [r, s] = [at(a), at(b)];
      return Math.abs(r.top - s.top) > 4 ? r.top - s.top : r.left - s.left;
    });
}

/** All layers in each of `n` views: in a row, or two rows of two. */
export function viewsLayout(n: number, layers: readonly string[], tall = false): unknown {
  if (n < 2) return 'xy';
  const free = (value: unknown) => ({ link: 'unlinked', value });
  const view = () => ({
    type: 'viewer',
    layers: [...layers],
    layout: 'xy',
    position: { link: 'unlinked' },
    crossSectionOrientation: free([0, 0, 0, 1]),
    crossSectionScale: { link: 'unlinked' },
  });
  const line = (k: number, type = 'row') => ({ type, children: Array.from({ length: k }, view) });
  return n === 4 ? { type: 'column', children: [line(2), line(2)] } : line(n, tall ? 'column' : 'row');
}

/**
 * Whether every part of the image that a view shows has come. Labels do not count: they are drawn over the image when they come. Neuroglancer
 * asks this of all layers at once, so the lists of the others are empty for the question. `coarse`: only the coarsest level that still has
 * COARSE_PIXELS over the width of the view, or the finest one that it draws, has to be there; what is finer may still be on its way.
 */
export function imageReady(slice: SliceViewLike, isImage: (renderLayer: unknown) => boolean, coarse = false): boolean {
  slice.isReady(); // takes up new layers and places
  // that can move the view on, and then the lists of sources are old again: with the short lists below Neuroglancer would not get to correct them
  for (let k = 0; k < 3 && slice.visibleSourcesStale; k++) slice.isReady();
  if (slice.visibleSourcesStale) return false;
  const all = slice.visibleLayers;
  const { logicalWidth: w, pixelSize } = slice.projectionParameters.value;
  /** Neuroglancer lists the levels from the finest on */
  const level = (sources: readonly LevelLike[]) =>
    [...sources].reverse().find((s) => !(Math.max(s.effectiveVoxelSize[0]!, s.effectiveVoxelSize[1]!) > (w * pixelSize) / COARSE_PIXELS)) ??
    sources[0]!;
  // Each record gets another list for the question and stays the record itself: Neuroglancer may bring a layer up to date meanwhile, and what it
  // writes into a copy, or into another map of layers, would be lost. Such a view never got ready.
  const asked = [...all].map(([layer, l]) => {
    const was = l.visibleSources;
    const image = isImage(layer) && was.length > 0;
    const list = !image ? [] : coarse ? [level(was)] : [...was];
    return { l, was, image, list, first: list[0], n: list.length };
  });
  if (!asked.some((q) => q.image)) return false;
  for (const q of asked) q.l.visibleSources = q.list;
  let same = true;
  try {
    return slice.isReady() && asked.every((q) => q.list.length === q.n && q.list[0] === q.first);
  } finally {
    for (const { l, was, list, first, n } of asked) {
      if (list.length === n && list[0] === first) l.visibleSources = was;
      else same = false; // a new list, which is the right one
    }
    if (!same) slice.visibleSourcesStale = true;
  }
}

/**
 * A view without a panel. It asks for the data that a view at another place would show, after everything that is on screen, and
 * Neuroglancer keeps it as long as there is room.
 */
export class AheadView {
  private readonly nav: NavigationLike;
  private readonly slice: SliceViewLike;
  private readonly stop: () => void;
  constructor(
    private readonly panel: SlicePanelLike,
    private readonly isImage: (renderLayer: unknown) => boolean,
  ) {
    type Make = new (...a: unknown[]) => never;
    const of = (x: unknown) => (x as { constructor: Make }).constructor;
    const s = panel.sliceView;
    const n = s.navigationState;
    const dims = n.pose.displayDimensionRenderInfo;
    const position = new (of(n.position))(n.position.coordinateSpace);
    const turn = new (of(n.pose.orientation))();
    const zoom = new (of(n.zoomFactor))(dims.addRef());
    const pose = new (of(n.pose))(position, dims.addRef(), turn);
    this.nav = new (of(n))(pose, zoom, n.depthRange.addRef());
    this.slice = new (of(s))(s.chunkManager, s.layerManager, this.nav, s.wireFrame);
    // any finite number: wanted soon, never before what is on screen
    this.stop = this.slice.visibility.add({ value: 0, changed: { add: () => () => true, remove: () => true } as Signal });
  }
  look(c: Camera): void {
    lookFrom(this.nav, c);
    this.slice.projectionParameters.setViewport(this.panel.renderViewport);
    this.slice.flushBackendProjectionParameters();
  }
  /** the image is there whole, as this view would show it */
  ready(): boolean {
    return imageReady(this.slice, this.isImage);
  }
  dispose(): void {
    this.stop();
    this.slice.dispose();
  }
}

interface Subset {
  layerManager: { managedLayers: readonly { name: string }[] };
  restoreState(names: readonly string[]): void;
}
/**
 * When the layer list is built again, layer groups keep the layers from before, which are gone, and Neuroglancer then drops the new ones,
 * because no group has them. This gives every group all of `layers` (the new list) at once, before Neuroglancer looks. For views that show
 * the same layers at different places. The layers are compared themselves: a new one has the name of the one before.
 */
export function refillGroups(spec: { subsets?: Iterable<unknown> }, layers: readonly { name: string }[]): void {
  for (const s of (spec.subsets ?? []) as Iterable<Subset>) {
    const has = s.layerManager.managedLayers;
    if (has.length !== layers.length || has.some((l, i) => l !== layers[i])) s.restoreState(layers.map((l) => l.name));
  }
}

/**
 * Puts the layers named in `groups` into the layer groups, in the order of both. A layer that stands in no group is dropped by
 * Neuroglancer a moment later, so `groups` names every layer. Nothing happens while the layout has another number of groups.
 */
export function fillGroups(
  spec: { subsets?: Iterable<unknown> },
  groups: readonly (readonly string[])[],
  layers: readonly { name: string }[],
): void {
  const all = [...((spec.subsets ?? []) as Iterable<Subset>)];
  // the layout is not the one of these groups (yet): every group keeps all layers, as Neuroglancer drops one that no group has
  if (all.length !== groups.length) groups = all.map(() => layers.map((l) => l.name));
  const now = new Map(layers.map((l) => [l.name, l]));
  all.forEach((s, i) => {
    const has = s.layerManager.managedLayers;
    if (has.length !== groups[i]!.length || groups[i]!.some((n, k) => has[k] !== now.get(n))) s.restoreState(groups[i]!);
  });
}
