// The one place that touches Neuroglancer internals. Everything else (ng-hook.js, the shell, later the app) reads the
// view and changes layers through ViewerCore. The viewer is typed structurally (NgViewerLike), so the adapter is tested
// in node with a fake viewer; the Playwright tests (tests/browser/viewer_core_test.mjs) run it against the real build.
import { fovFromProbes, fovFromState, type Fov, type PanelSize } from './fov.js';
import {
  inViewerSpace,
  isHwLayer,
  patchLayerSpec,
  removeLayers,
  sourceUrls,
  upsertLayer,
  type BlendMode,
  type LayerPatch,
  type LayerSpec,
} from './layers.js';
import { fillGroups, refillGroups } from './panels.js';
import { cloneState, viewKey, type ViewState } from './view.js';
import { namePadding } from './zarrimage.js';

/** Neuroglancer's NullarySignal: add() returns a function that removes the handler. */
export interface SignalLike {
  add(cb: () => void): () => unknown;
}
export interface UserLayerLike {
  selectionState?: Record<string, unknown>;
  initializeSelectionState?(state: Record<string, unknown>): void;
  displayState?: { selectedAlpha?: { value: number } };
  /** image layers: display trackables edited in place by patchLayer (no reload of the layer's data) */
  opacity?: { value: number };
  blendMode?: { restoreState(x: unknown): void };
  fragmentMain?: { value: string };
  shaderControlState?: { restoreState(x: unknown): void };
}
export interface ManagedLayerLike {
  name: string;
  layer: UserLayerLike | null;
  visible?: boolean;
  setVisible?(v: boolean): void;
}
/** How patchLayer applied a patch: to the live layer, by rebuilding the layer list, or not at all (no such layer). */
export type PatchResult = 'live' | 'rebuilt' | 'none';
export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface PanelElementLike {
  getBoundingClientRect(): RectLike;
  dispatchEvent?(ev: Event): boolean;
  contains?(node: unknown): boolean;
  clientWidth?: number;
  clientHeight?: number;
  clientLeft?: number;
  clientTop?: number;
}
/** Neuroglancer's SliceViewProjectionParameters (the parts used to map a pointer position to global coordinates). */
export interface SliceProjectionLike {
  logicalWidth: number;
  logicalHeight: number;
  invViewMatrix: ArrayLike<number>;
  viewportNormalInGlobalCoordinates: ArrayLike<number>;
}
export interface PanelLike {
  element?: PanelElementLike | null;
  /** 2-D cross-section panels only */
  sliceView?: {
    isReady?(): boolean;
    visibleLayers?: { size: number };
    projectionParameters: { value: SliceProjectionLike };
    /** in a layout of several groups each view has its own place */
    navigationState?: { position: { value: ArrayLike<number> } };
  };
}
/** A 2-D cross-section panel and its current projection. */
export interface SlicePanel {
  readonly element: PanelElementLike;
  /** read at call time: the projection changes with every pan, zoom and resize */
  projection(): { logicalWidth: number; logicalHeight: number; invViewMatrix: ArrayLike<number>; viewportNormal: ArrayLike<number> };
  /** the global position this panel shows: with several views, not always that of the viewer */
  position(): number[];
}
/** The parts of Neuroglancer's `Viewer` (window.viewer) the core uses. */
export interface NgViewerLike {
  state: { toJSON(): unknown; restoreState(st: unknown): void; changed: SignalLike };
  layerSpecification: {
    restoreState(layers: unknown): void;
    /** merges the layers' spaces into the global one; retained, it keeps the dimensions it has (src/coordinate_transform.ts) */
    coordinateSpaceCombiner?: { retain(): () => void };
    /** the layer groups of the layout, when it has several */
    subsets?: Iterable<unknown>;
  };
  layerManager: { managedLayers: readonly ManagedLayerLike[]; layersChanged?: SignalLike };
  mouseState: {
    active?: boolean;
    setActive(v: boolean): void;
    /** where the pointer is, up to 6 pixels off: it goes to a thing that can be picked */
    position: ArrayLike<number>;
    /** where the pointer is */
    unsnappedPosition?: ArrayLike<number>;
    /** both follow the pointer a frame or more later; this brings them up to date, and says whether it is over the data */
    updateUnconditionally?(): boolean;
  };
  display: { panels: Iterable<PanelLike> };
  /** the live position and the view's display dimensions (put back after a layer-list restore) */
  navigationState?: {
    position?: { value: ArrayLike<number>; coordinateSpace?: { value: { names: readonly string[] } } };
    pose: { displayDimensions: { restoreState(names: unknown): void; value?: { displayDimensionIndices: ArrayLike<number> } } };
  };
  /** the global coordinate space; empty for a moment while the layer list is rebuilt */
  coordinateSpace?: { value: CoordinateSpaceLike; changed: SignalLike };
}

/** The parts of Neuroglancer's CoordinateSpace (src/coordinate_transform.ts) a permutation touches. */
export interface CoordinateSpaceLike {
  readonly names: readonly string[];
  readonly rank?: number;
  readonly ids?: readonly unknown[];
  readonly timestamps?: readonly number[];
  readonly scales?: ArrayLike<number>;
  readonly units?: readonly string[];
  readonly coordinateArrays?: readonly unknown[];
  readonly boundingBoxes?: readonly { box: unknown; transform: ArrayLike<number> }[];
  readonly bounds?: Record<string, unknown>;
  readonly [k: string]: unknown;
}

/**
 * A coordinate space with its dimensions in a new order (new dimension i = old dimension newToOld[i]), as Neuroglancer's own
 * permuteCoordinateSpace does when a dimension is dragged in the position bar: per-dimension fields permuted, each bounding box's
 * output rows permuted, ids kept (the position and the layers follow the dimensions by id).
 */
export function permuteSpace(cs: CoordinateSpaceLike, newToOld: readonly number[]): CoordinateSpaceLike {
  const rank = cs.names.length;
  const per = <T>(a: ArrayLike<T> | undefined): T[] | undefined => (a && a.length === rank ? newToOld.map((i) => a[i]!) : undefined);
  const out: Record<string, unknown> = { ...cs, names: per(cs.names) };
  for (const k of ['ids', 'timestamps', 'units', 'coordinateArrays'] as const) if (cs[k]) out[k] = per(cs[k] as ArrayLike<unknown>);
  if (cs.scales) out.scales = Float64Array.from(per(cs.scales) ?? []);
  if (cs.boundingBoxes)
    out.boundingBoxes = cs.boundingBoxes.map((b) => {
      const cols = b.transform.length / rank; // column-major: rank output rows, inputRank + 1 columns
      const t = new Float64Array(b.transform.length);
      for (let c = 0; c < cols; c++) for (let r = 0; r < rank; r++) t[c * rank + r] = b.transform[c * rank + newToOld[r]!]!;
      return { ...b, transform: t };
    });
  if (cs.bounds) {
    const b: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(cs.bounds)) {
      const a = v as ArrayLike<unknown> | undefined;
      b[k] =
        a && typeof a === 'object' && a.length === rank
          ? ArrayBuffer.isView(a)
            ? (a.constructor as Float64ArrayConstructor).from(per(a as ArrayLike<number>)!)
            : per(a)
          : v;
    }
    out.bounds = b;
  }
  return out as CoordinateSpaceLike;
}

export interface SettledOptions {
  /** quiet time after the last change (ms) */
  delayMs?: number;
  /** layers whose appearance or removal is not a view change (default: the app's own `allineate ...` layers) */
  ignoreLayer?: (name: string) => boolean;
  /** while this returns false, changes are not tracked at all */
  enabled?: () => boolean;
  /** called at each change, before the quiet time starts */
  onChange?: () => void;
}
export interface SettledHandle {
  dispose(): void;
  /** take the current view as the settled one (e.g. after a run started from it) */
  rebase(): void;
}

export interface ViewLayers {
  /** the layers that are drawn instead of the images of this list: after its images, below labels and shapes */
  make(layers: readonly LayerSpec[]): LayerSpec[];
  /** the names in each layer group, in the order of the groups; every layer of `all` stands in one of them */
  groups(all: readonly LayerSpec[]): string[][];
  /** labels, results or shapes that no view draws now: hidden like the images, since every layer stands in a group */
  hides?(layers: readonly LayerSpec[]): string[];
}

export interface ViewerCore {
  readonly viewer: NgViewerLike;
  /** every layer group of the layout holds all layers, also after the layer list was built again (side by side views, panels.ts) */
  allLayersInGroups: boolean;
  /**
   * Layers that views draw instead of the person's images (a stain alone, a stain in its color, an MRI, issue #306). They are made
   * from the list whenever it changes. Nobody else sees them: state(), layers() and all that is built on them leave them out, and
   * say of the person's images whether they are visible as if there were no views. So nothing of it is in a link, an export or a list
   * of stains. Call refreshViews() after setting this, or after what it makes has changed.
   */
  viewLayers: ViewLayers | null;
  /**
   * A layer of the page itself, above the images (the areas of brain regions, issue #419); null: none. As with the layers of the views,
   * nobody else sees it. While views are shown it is left out.
   */
  setPageLayer(spec: LayerSpec | null): void;
  /** brings the layers for the views up to date: in place where that is possible, else the layer list is built again */
  refreshViews(): void;
  /** the view state as Neuroglancer serializes it */
  state(): ViewState;
  /** a copy of the layer list */
  layers(): LayerSpec[];
  /**
   * the source URLs of the layer list, kept until the view state changes: cheap enough to ask per chunk request (layers()
   * serializes every layer, annotations included)
   */
  layerSourceUrls(): string[];
  /**
   * Replace the layer list (a list, or a function of a copy of the current one). Only the layer list is restored: view,
   * layout and display dimensions are never reset. Returns false when nothing changed.
   */
  setLayers(next: readonly LayerSpec[] | ((cur: LayerSpec[]) => readonly LayerSpec[] | void)): boolean;
  /** add a layer at the end, replacing one of the same name */
  addLayer(spec: LayerSpec): boolean;
  /** remove layers by name or predicate; returns how many were removed */
  removeLayer(which: string | ((l: LayerSpec) => boolean)): number;
  /** selected-segment opacity of every segmentation layer; returns how many layers took it */
  setSelectedAlpha(alpha: number, which?: (layer: string) => boolean): number;
  /**
   * Change display properties of one layer (visibility, opacity, blending, shader and its controls, segment opacity). Applied
   * to the live layer when it has every property the patch names, so its data is not reloaded; otherwise the layer list is
   * rebuilt with the patched spec (setLayers).
   */
  patchLayer(name: string, patch: LayerPatch): PatchResult;
  /** field of view of the first cross-section panel (from the state; hover probing only as a fallback) */
  getFov(): Promise<Fov>;
  /** call `cb` once the view stopped changing for `delayMs` (position, zoom, layout, the person's layers) */
  onViewSettled(cb: (state: ViewState) => void, options?: SettledOptions): SettledHandle;
  /** the live global position (cheap: for pointer tracking, where state() would serialize every layer) */
  position(): number[];
  /**
   * Move the view: the named global dimensions to the given coordinates (others keep theirs). Returns false when the
   * position cannot be set (no navigation state yet, or no dimension of that name).
   */
  moveTo(coords: Record<string, number>): boolean;
  /** names of the global coordinate space, in order (empty for a moment while the layer list is rebuilt) */
  dimensionNames(): string[];
  /**
   * Restores a whole view state. The restore empties the coordinate space for a moment, and Neuroglancer builds it again in the order of the
   * images' own axes with the position's values by index: another place, on another plane. The order, place and shown axes of `st` come back.
   */
  restoreView(st: ViewState): void;
  /** global index of each displayed dimension (-1: none) */
  displayDimensionIndices(): number[];
  /** the 2-D cross-section panel whose element contains `target` (an event target), if any */
  slicePanelAt(target: unknown): SlicePanel | null;
  dispose(): void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Neuroglancer keeps a hover (selection) state per layer and reads it for every layer whenever the mouse is active over a
 * view. A layer gets that state only when its initialization completes, and the layer list is restored in two passes
 * (create and add every layer, then initialize them), so an active mouse during a restore reads a layer without one:
 * "Cannot set properties of undefined (setting 'localPositionValid')" and from then on "Cannot read properties of
 * undefined (reading 'generation')". The core deactivates the mouse for the restore (it reactivates on the next move) and
 * gives any layer still missing it an initial selection state.
 */
export function ensureSelectionStates(layers: readonly ManagedLayerLike[]): number {
  let n = 0;
  for (const ml of layers) {
    const l = ml.layer;
    if (l && l.selectionState === undefined && typeof l.initializeSelectionState === 'function') {
      const s: Record<string, unknown> = {};
      l.initializeSelectionState(s);
      l.selectionState = s;
      n++;
    }
  }
  return n;
}

export function createViewerCore(viewer: NgViewerLike): ViewerCore {
  const disposers: (() => unknown)[] = [];
  const patch = () => ensureSelectionStates(viewer.layerManager.managedLayers);
  if (viewer.layerManager.layersChanged) disposers.push(viewer.layerManager.layersChanged.add(patch));

  const quietMouse = () => {
    try {
      viewer.mouseState.setActive(false);
    } catch {
      /* older builds */
    }
  };
  /** the layers for the views that are in the viewer now */
  let made: LayerSpec[] = [];
  let page: LayerSpec | null = null;
  /** the person's images, which the views stand in for: whether each is visible without them */
  let own = new Map<string, boolean>();
  const state = () => {
    const st = viewer.state.toJSON() as ViewState;
    for (const l of st.layers ?? []) if (l.type === 'image') namePadding(l.source);
    if (!st.layers || !(made.length + own.size)) return st;
    const extra = new Set(made.map((l) => l.name));
    const layers = st.layers
      .filter((l) => !extra.has(l.name))
      .map((l) => {
        if (!own.has(l.name)) return l;
        const out: LayerSpec = { ...l, visible: false };
        if (own.get(l.name)) delete out.visible; // as Neuroglancer writes it
        return out;
      });
    return { ...st, layers };
  };
  /** what the views need for `list`; a layer of the person keeps its name, whatever it is */
  function forViews(list: readonly LayerSpec[]): LayerSpec[] {
    const taken = new Set(list.map((l) => l.name));
    return (api.viewLayers?.make(list) ?? []).filter((l) => !taken.has(l.name));
  }
  /** the layers of the person that the views hide: the images, and what no view draws over them */
  function toHide(list: readonly LayerSpec[]): Set<string> {
    if (!api.viewLayers) return new Set();
    return new Set([...list.filter((l) => l.type === 'image').map((l) => l.name), ...(api.viewLayers.hides?.(list) ?? [])]);
  }
  /** `list` as the viewer gets it: its images hidden, and the layers for the views after them */
  function withViews(list: readonly LayerSpec[]): LayerSpec[] {
    made = [...forViews(list), ...(page && !api.viewLayers && !list.some((l) => l.name === page!.name) ? [page] : [])];
    const hide = toHide(list);
    own = new Map(list.filter((l) => hide.has(l.name)).map((l) => [l.name, l.visible !== false]));
    const at = list.reduce((k, l, i) => (l.type === 'image' ? i + 1 : k), 0);
    const all = list.map((l) => (own.has(l.name) ? { ...l, visible: false } : l));
    return [...all.slice(0, at), ...made, ...all.slice(at)];
  }
  const layers = () => cloneState(state().layers ?? []);
  let urls: string[] | null = null;
  disposers.push(viewer.state.changed.add(() => (urls = null)));
  const layerSourceUrls = () => [...(urls ??= sourceUrls(state().layers ?? []))];

  function setLayers(next: readonly LayerSpec[] | ((cur: LayerSpec[]) => readonly LayerSpec[] | void)): boolean {
    const st = state();
    const cur = cloneState(st.layers ?? []);
    const before = JSON.stringify(cur);
    const had = new Set(cur.map((l) => l.name));
    const edited = typeof next === 'function' ? (next(cur) ?? cur) : next;
    // new annotation layers live in the viewer's own coordinate space, so adding or removing them never moves the view
    const out = edited.map((l) => (had.has(l.name) ? l : inViewerSpace(l, st.dimensions)));
    if (JSON.stringify(out) === before) return false;
    restoreLayers(out, st);
    return true;
  }

  function restoreLayers(list: readonly LayerSpec[], st: ViewState): void {
    const all = withViews(list);
    const text = JSON.stringify(all);
    patch();
    quietMouse();
    // Hold the global coordinate space for the restore, as Neuroglancer does while a layer loads. The restore removes the
    // layers one by one: the space follows the ones left (segmentation layers after the image have no t), then empties.
    // The first layer to bind back has every dimension again, and Position re-centres when the rank changed (to 0.5 on
    // every axis after an annotation layer). Held, the space keeps its dimensions until the new layers have loaded.
    const release = viewer.layerSpecification.coordinateSpaceCombiner?.retain();
    try {
      viewer.layerSpecification.restoreState(JSON.parse(text));
      if (api.viewLayers) fillGroups(viewer.layerSpecification, api.viewLayers.groups(all), viewer.layerManager.managedLayers);
      else if (api.allLayersInGroups) refillGroups(viewer.layerSpecification, viewer.layerManager.managedLayers);
    } finally {
      release?.();
    }
    urls = null;
    patch();
    keepView(Object.keys(st.dimensions ?? {}), st.position, Array.isArray(st.displayDimensions) ? st.displayDimensions : null);
  }

  function setPageLayer(spec: LayerSpec | null): void {
    const was = page;
    page = spec;
    if (JSON.stringify(was) === JSON.stringify(spec)) return;
    // only its opacity: in place
    const rest = (l: LayerSpec | null) => l && JSON.stringify({ ...l, selectedAlpha: 0 });
    const p: LayerPatch = { selectedAlpha: Number(spec?.selectedAlpha ?? 0) };
    const live = spec && rest(was) === rest(spec) && made.some((l) => l.name === spec.name) ? liveLayer(spec.name, p) : null;
    if (live) {
      made = made.map((l) => (l.name === spec!.name ? spec! : l));
      return patchLive(live, p);
    }
    const st = state();
    if (!st.layers?.length) return; // it comes with the next list
    restoreLayers(cloneState(st.layers), st);
  }

  function refreshViews(): void {
    const st = state();
    const list = st.layers ?? [];
    const next = forViews(list);
    const what = (l: LayerSpec) => JSON.stringify([l.name, l.type, l.source, l.annotations]);
    const hide = toHide(list);
    const same =
      !!api.viewLayers && next.map(what).join() === made.map(what).join() && list.every((l) => l.type !== 'image' || own.has(l.name));
    if (!same) {
      if (next.length + made.length + own.size) restoreLayers(cloneState(list), st);
      return;
    }
    // what is drawn over the images changes in place, without building the list again
    for (const l of list) {
      if (hide.has(l.name) === own.has(l.name)) continue;
      const visible = own.has(l.name) ? own.get(l.name)! : false;
      const ml = liveLayer(l.name, { visible });
      if (!ml) return restoreLayers(cloneState(list), st);
      if (own.has(l.name)) own.delete(l.name);
      else own.set(l.name, l.visible !== false);
      patchLive(ml, { visible });
    }
    for (const [i, l] of next.entries()) {
      const was = made[i]!;
      const p: LayerPatch = {};
      if (l.shader !== was.shader) p.shader = l.shader as string;
      if (p.shader !== undefined || JSON.stringify(l.shaderControls) !== JSON.stringify(was.shaderControls))
        p.shaderControls = (l.shaderControls ?? {}) as Record<string, unknown>;
      if (l.opacity !== was.opacity) p.opacity = Number(l.opacity ?? 1);
      if (l.blend !== was.blend) p.blend = l.blend as BlendMode;
      if ((l.visible !== false) !== (was.visible !== false)) p.visible = l.visible !== false;
      if (!Object.keys(p).length) continue;
      const ml = liveLayer(l.name, p);
      if (!ml) return restoreLayers(cloneState(list), st); // not loaded yet
      patchLive(ml, p);
    }
    made = next;
    fillGroups(viewer.layerSpecification, api.viewLayers!.groups([...list, ...next]), viewer.layerManager.managedLayers);
  }

  // Without the hold above (a viewer with no combiner to retain), rebuilding the layer list empties the global coordinate
  // space for a moment, and Neuroglancer then builds it again in the layers' order and falls back to its default display
  // dimensions (the first three: t, z, y on a zarr strip), while the position keeps its values by index. Once the space has
  // every dimension again, put back the view's own: the dimension order (the person may have reordered them in the position
  // bar), the position (by dimension name) and the display dimensions.
  //
  // While one rebuild is settling, the view is a transient one (an emptied or half-built space, default display dimensions),
  // so a second setLayers in that time keeps the first pending view instead of capturing the transient one; the watch ends
  // when every dimension is back, or after 30 s by a timer (it does not wait for another change of the space).
  // A rebuild that adds dimensions: the shared ones go back in the person's order, the new ones follow in Neuroglancer's
  // order. One that removes dimensions never has them all back: at the timeout the remaining shared dimensions are put back
  // in the person's order (and their position by name); the display dimensions are restored only if all of them exist.
  const KEEP_VIEW_MS = 30_000;
  let ddWatch: (() => void) | null = null;
  function keepView(order: readonly string[], pos: readonly number[] | undefined, dd: readonly string[] | null) {
    if (ddWatch) return; // a rebuild still settling: its watch keeps the view from before it
    const pd = viewer.navigationState?.pose.displayDimensions;
    const cs = viewer.coordinateSpace;
    if (!cs) return;
    let ddDone = false;
    const reorder = () => {
      const names = Array.from(cs.value.names);
      const want = [...order.filter((n) => names.includes(n)), ...names.filter((n) => !order.includes(n))];
      if (!names.length || want.join() === names.join()) return;
      // the person's dimension order: permute the rebuilt space back, then the position, which kept its values by index
      const p = viewer.navigationState?.position as { value: ArrayLike<number> } | undefined;
      const cur = p ? Array.from(p.value) : [];
      cs.value = permuteSpace(
        cs.value,
        want.map((n) => names.indexOf(n)),
      );
      if (p && cur.length === names.length) {
        const byName = (n: string) => {
          const i = order.indexOf(n);
          return pos && pos.length === order.length && i >= 0 ? pos[i]! : cur[names.indexOf(n)]!;
        };
        p.value = Float32Array.from(want.map(byName));
      }
    };
    const fix = (): boolean => {
      const names = Array.from(cs.value.names);
      const haveDd = !dd || dd.every((n) => names.includes(n));
      const back = order.every((n) => names.includes(n));
      if (back) reorder();
      if (pd && dd && haveDd && !ddDone) {
        ddDone = true;
        if (JSON.stringify(state().displayDimensions) !== JSON.stringify(dd)) pd.restoreState([...dd]);
      }
      return haveDd && back;
    };
    if (fix()) return;
    const off = cs.changed.add(() => {
      if (fix()) stop();
    });
    const timer = setTimeout(() => {
      stop();
      reorder(); // dimensions that never came back: keep the person's order for the shared ones
    }, KEEP_VIEW_MS);
    const stop = () => {
      off();
      clearTimeout(timer);
      ddWatch = null;
    };
    ddWatch = stop;
  }

  function restoreView(st: ViewState): void {
    viewer.state.restoreState(cloneState(st));
    keepView(Object.keys(st.dimensions ?? {}), st.position, Array.isArray(st.displayDimensions) ? st.displayDimensions : null);
  }

  function panel(): PanelLike & { element: NonNullable<PanelLike['element']> } {
    for (const p of viewer.display.panels)
      if (p.element && p.element.getBoundingClientRect().width > 100)
        return p as PanelLike & { element: NonNullable<PanelLike['element']> };
    throw new Error('no cross-section panel');
  }

  async function getFov(): Promise<Fov> {
    const p = panel();
    const r = p.element.getBoundingClientRect();
    const size: PanelSize = { width: r.width, height: r.height };
    const f = fovFromState(state(), size);
    if (f) return f;
    // fallback (the x-y plane is not displayed as the first two dimensions): hover just inside the corners and extrapolate
    const at = async (fx: number, fy: number) => {
      patch();
      p.element.dispatchEvent?.(
        new MouseEvent('mousemove', { clientX: r.left + fx * r.width, clientY: r.top + fy * r.height, bubbles: true }),
      );
      await sleep(120);
      return Array.from(viewer.mouseState.position);
    };
    try {
      const c = await at(0.5, 0.5);
      const a = await at(0.02, 0.02);
      const b = await at(0.98, 0.98);
      return fovFromProbes(c, a, b, size, 0.02);
    } finally {
      quietMouse();
    }
  }

  function onViewSettled(cb: (s: ViewState) => void, o: SettledOptions = {}): SettledHandle {
    const ignore = o.ignoreLayer ?? isHwLayer;
    const delay = o.delayMs ?? 600;
    let last = viewKey(state(), ignore);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remove = viewer.state.changed.add(() => {
      if (o.enabled && !o.enabled()) return;
      const k = viewKey(state(), ignore);
      if (k === last) return;
      last = k;
      clearTimeout(timer);
      o.onChange?.();
      timer = setTimeout(() => cb(state()), delay);
    });
    const h: SettledHandle = {
      dispose: () => {
        remove();
        clearTimeout(timer);
      },
      rebase: () => {
        last = viewKey(state(), ignore);
      },
    };
    disposers.push(h.dispose);
    return h;
  }

  /** the live layer named `name`, when it can take every property of `patch` in place */
  function liveLayer(name: string, p: LayerPatch): (ManagedLayerLike & { layer: UserLayerLike }) | null {
    const ml = viewer.layerManager.managedLayers.find((m) => m.name === name);
    const u = ml?.layer;
    if (!ml || !u) return null;
    const ok =
      (p.visible === undefined || typeof ml.setVisible === 'function') &&
      (p.opacity === undefined || !!u.opacity) &&
      (p.blend === undefined || !!u.blendMode) &&
      (p.shader === undefined || !!u.fragmentMain) &&
      (p.shaderControls === undefined || !!u.shaderControlState) &&
      (p.selectedAlpha === undefined || !!u.displayState?.selectedAlpha);
    return ok ? (ml as ManagedLayerLike & { layer: UserLayerLike }) : null;
  }

  function patchLayer(name: string, given: LayerPatch): PatchResult {
    let p = given;
    if (own.has(name) && p.visible !== undefined) {
      // an image the views stand in for: what the person wants is kept for later
      const { visible, ...rest } = p;
      own.set(name, visible);
      p = rest;
    }
    const ml = liveLayer(name, p);
    if (!ml) {
      let found = false;
      setLayers((cur) =>
        cur.map((l) => {
          if (l.name !== name) return l;
          found = true;
          return patchLayerSpec(l, p);
        }),
      );
      return found ? 'rebuilt' : 'none';
    }
    patchLive(ml, p);
    return 'live';
  }
  function patchLive(ml: ManagedLayerLike & { layer: UserLayerLike }, p: LayerPatch): void {
    const u = ml.layer;
    const unit = (v: number) => Math.max(0, Math.min(1, +v));
    // the shader first: its new controls exist right after (Neuroglancer parses it synchronously), then their values
    if (p.shader !== undefined && u.fragmentMain!.value !== p.shader) u.fragmentMain!.value = p.shader;
    if (p.shaderControls !== undefined) u.shaderControlState!.restoreState(p.shaderControls);
    if (p.opacity !== undefined) u.opacity!.value = unit(p.opacity);
    if (p.blend !== undefined) u.blendMode!.restoreState(p.blend);
    if (p.selectedAlpha !== undefined) u.displayState!.selectedAlpha!.value = unit(p.selectedAlpha);
    if (p.visible !== undefined && ml.visible !== p.visible) ml.setVisible!(p.visible);
  }

  const position = () => Array.from(viewer.navigationState?.position?.value ?? state().position ?? []);
  const api: ViewerCore = {
    viewer,
    allLayersInGroups: false,
    viewLayers: null,
    setPageLayer,
    refreshViews,
    state,
    layers,
    layerSourceUrls,
    setLayers,
    patchLayer,
    addLayer: (spec) => setLayers((cur) => upsertLayer(cur, spec)),
    removeLayer(which) {
      let n = 0;
      setLayers((cur) => {
        const out = removeLayers(cur, which);
        n = cur.length - out.length;
        return out;
      });
      return n;
    },
    setSelectedAlpha(alpha, which = () => true) {
      const a = Math.max(0, Math.min(1, +alpha));
      let n = 0;
      for (const ml of viewer.layerManager.managedLayers) {
        const sa = ml.layer?.displayState?.selectedAlpha;
        if (sa && which(ml.name)) {
          sa.value = a;
          n++;
        }
      }
      return n;
    },
    getFov,
    onViewSettled,
    position,
    moveTo(coords: Record<string, number>): boolean {
      const pos = viewer.navigationState?.position;
      const names = Array.from((viewer.coordinateSpace ?? pos?.coordinateSpace)?.value.names ?? []);
      if (!pos || !names.length) return false;
      const next = Float32Array.from(pos.value);
      for (const [k, v] of Object.entries(coords)) {
        const i = names.indexOf(k);
        if (i < 0 || !Number.isFinite(v)) return false;
        next[i] = v;
      }
      pos.value = next;
      return true;
    },
    restoreView,
    dimensionNames: () => Array.from((viewer.coordinateSpace ?? viewer.navigationState?.position?.coordinateSpace)?.value.names ?? []),
    displayDimensionIndices: () => Array.from(viewer.navigationState?.pose.displayDimensions.value?.displayDimensionIndices ?? []),
    slicePanelAt(target: unknown): SlicePanel | null {
      for (const p of viewer.display.panels) {
        const el = p.element,
          sv = p.sliceView;
        if (!el || !sv || !el.contains?.(target)) continue;
        return {
          element: el,
          projection: () => {
            const pp = sv.projectionParameters.value;
            const { logicalWidth, logicalHeight, invViewMatrix } = pp;
            return { logicalWidth, logicalHeight, invViewMatrix, viewportNormal: pp.viewportNormalInGlobalCoordinates };
          },
          position: () => (sv.navigationState ? Array.from(sv.navigationState.position.value) : position()),
        };
      }
      return null;
    },
    dispose() {
      ddWatch?.();
      for (const d of disposers.splice(0)) d();
    },
  };
  return api;
}

/** Wait until Neuroglancer has created `window.viewer`. */
export async function waitForViewer(w: { viewer?: unknown } = globalThis as { viewer?: unknown }, intervalMs = 100): Promise<NgViewerLike> {
  while (!w.viewer) await sleep(intervalMs);
  return w.viewer as NgViewerLike;
}

/** The whole-state methods of Neuroglancer's viewer state (`viewer.state`). */
export interface StateRestoreLike {
  restoreState(state: unknown): void;
  reset(): void;
}

/**
 * Route every whole-state restore of the viewer through `check` (a state Neuroglancer loads from a URL, its state editor, a
 * changed hash it was not kept from): `check` returns the state to restore, or null to restore nothing. Without `check` nothing
 * is routed. Returns the unchecked restore and reset, for states the caller has checked itself.
 */
export function guardStateRestore(
  viewer: { state: StateRestoreLike },
  check?: (state: unknown) => unknown,
): { restore(state: unknown): void; reset(): void } {
  const st = viewer.state;
  const restore = st.restoreState.bind(st);
  if (check)
    st.restoreState = (state: unknown) => {
      const ok = check(state);
      if (ok !== null && ok !== undefined) restore(ok);
    };
  return { restore, reset: () => st.reset() };
}
