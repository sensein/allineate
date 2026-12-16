// The one place that touches Neuroglancer internals. Everything else (ng-hook.js, the shell, later the app) reads the
// view and changes layers through ViewerCore. The viewer is typed structurally (NgViewerLike), so the adapter is tested
// in node with a fake viewer; the Playwright tests (demo/test/viewer_core_test.mjs) run it against the real build.
import { fovFromProbes, fovFromState, type Fov, type PanelSize } from './fov.js';
import {
  inViewerSpace,
  isHwLayer,
  patchLayerSpec,
  removeLayers,
  sourceUrls,
  upsertLayer,
  type LayerPatch,
  type LayerSpec,
} from './layers.js';
import { cloneState, viewKey, type ViewState } from './view.js';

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
  sliceView?: { projectionParameters: { value: SliceProjectionLike } };
}
/** A 2-D cross-section panel and its current projection. */
export interface SlicePanel {
  readonly element: PanelElementLike;
  /** read at call time: the projection changes with every pan, zoom and resize */
  projection(): { logicalWidth: number; logicalHeight: number; invViewMatrix: ArrayLike<number>; viewportNormal: ArrayLike<number> };
}
/** The parts of Neuroglancer's `Viewer` (window.viewer) the core uses. */
export interface NgViewerLike {
  state: { toJSON(): unknown; changed: SignalLike };
  layerSpecification: { restoreState(layers: unknown): void };
  layerManager: { managedLayers: readonly ManagedLayerLike[]; layersChanged?: SignalLike };
  mouseState: { active?: boolean; setActive(v: boolean): void; position: ArrayLike<number> };
  display: { panels: Iterable<PanelLike> };
  /** the live position and the view's display dimensions (put back after a layer-list restore) */
  navigationState?: {
    position?: { value: ArrayLike<number>; coordinateSpace?: { value: { names: readonly string[] } } };
    pose: { displayDimensions: { restoreState(names: unknown): void; value?: { displayDimensionIndices: ArrayLike<number> } } };
  };
  /** the global coordinate space; empty for a moment while the layer list is rebuilt */
  coordinateSpace?: { value: { names: readonly string[] }; changed: SignalLike };
}

export interface SettledOptions {
  /** quiet time after the last change (ms) */
  delayMs?: number;
  /** layers whose appearance or removal is not a view change (default: the app's own `hwseg ...` layers) */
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

export interface ViewerCore {
  readonly viewer: NgViewerLike;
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
  setSelectedAlpha(alpha: number): number;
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
  /** names of the global coordinate space, in order (empty for a moment while the layer list is rebuilt) */
  dimensionNames(): string[];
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
  const state = () => viewer.state.toJSON() as ViewState;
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
    const text = JSON.stringify(out);
    if (text === before) return false;
    patch();
    quietMouse();
    viewer.layerSpecification.restoreState(JSON.parse(text));
    urls = null;
    patch();
    if (Array.isArray(st.displayDimensions)) keepDisplayDims(st.displayDimensions);
    return true;
  }

  // Rebuilding the layer list empties the global coordinate space for a moment, and Neuroglancer then falls back to its
  // default display dimensions (the first three: t, z, y on a zarr strip). Put the view's own back once the space has them.
  let ddWatch: (() => void) | null = null;
  function keepDisplayDims(dd: readonly string[]) {
    ddWatch?.();
    const pd = viewer.navigationState?.pose.displayDimensions;
    const cs = viewer.coordinateSpace;
    if (!pd || !cs) return;
    const t0 = Date.now();
    const fix = (): boolean => {
      const names = Array.from(cs.value.names);
      if (!dd.every((n) => names.includes(n))) return Date.now() - t0 > 30_000; // not all back yet (give up after 30 s)
      if (JSON.stringify(state().displayDimensions) !== JSON.stringify(dd)) pd.restoreState([...dd]);
      return true;
    };
    if (fix()) return;
    const off = cs.changed.add(() => {
      if (fix()) stop();
    });
    const stop = () => {
      off();
      ddWatch = null;
    };
    ddWatch = stop;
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

  function patchLayer(name: string, p: LayerPatch): PatchResult {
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
    const u = ml.layer;
    const unit = (v: number) => Math.max(0, Math.min(1, +v));
    // the shader first: its new controls exist right after (Neuroglancer parses it synchronously), then their values
    if (p.shader !== undefined && u.fragmentMain!.value !== p.shader) u.fragmentMain!.value = p.shader;
    if (p.shaderControls !== undefined) u.shaderControlState!.restoreState(p.shaderControls);
    if (p.opacity !== undefined) u.opacity!.value = unit(p.opacity);
    if (p.blend !== undefined) u.blendMode!.restoreState(p.blend);
    if (p.selectedAlpha !== undefined) u.displayState!.selectedAlpha!.value = unit(p.selectedAlpha);
    if (p.visible !== undefined && ml.visible !== p.visible) ml.setVisible!(p.visible);
    return 'live';
  }

  return {
    viewer,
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
    setSelectedAlpha(alpha) {
      const a = Math.max(0, Math.min(1, +alpha));
      let n = 0;
      for (const ml of viewer.layerManager.managedLayers) {
        const sa = ml.layer?.displayState?.selectedAlpha;
        if (sa) {
          sa.value = a;
          n++;
        }
      }
      return n;
    },
    getFov,
    onViewSettled,
    position: () => Array.from(viewer.navigationState?.position?.value ?? state().position ?? []),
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
        };
      }
      return null;
    },
    dispose() {
      ddWatch?.();
      for (const d of disposers.splice(0)) d();
    },
  };
}

/** Wait until Neuroglancer has created `window.viewer`. */
export async function waitForViewer(w: { viewer?: unknown } = globalThis as { viewer?: unknown }, intervalMs = 100): Promise<NgViewerLike> {
  while (!w.viewer) await sleep(intervalMs);
  return w.viewer as NgViewerLike;
}
