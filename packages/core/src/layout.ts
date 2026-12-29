// Layout, chrome and camera of a Neuroglancer viewer, for the UI modes (issue #19, docs/design/UI-MODES.md section 7).
// Each setter restores one state key (the layout, `uiControlVisibility`, the position or the zoom), never the whole state,
// so the layers, the view and everything else stay as they are. Layout names are validated first: the pinned build
// silently replaces an unknown name by `xy`.
//
// Not exported from `@allineate/core`'s index: the app (packages/app/site/modes.js) imports this module directly, so packages/app/site/core.js does not
// carry it.

/** Layout names the pinned Neuroglancer build accepts (checked in UI-MODES.md section 8). */
export const LAYOUT_NAMES = ['xy', 'xz', 'yz', '3d', '4panel', '4panel-alt', 'xy-3d', 'xz-3d', 'yz-3d'] as const;
export type LayoutName = (typeof LAYOUT_NAMES)[number];
/** A layout: a name, or a nested container (`row`, `column`, `viewer`) as Neuroglancer serializes it. */
export type Layout = string | Record<string, unknown>;

/** Overrides of Neuroglancer's top bar and layer panel: true / false, or null to follow the embedder's configuration. */
export interface UiVisibility {
  showTopBar?: boolean | null;
  showLayerPanel?: boolean | null;
}

interface Restorable {
  restoreState(x: unknown): void;
  toJSON(): unknown;
}
interface ValueLike<T> {
  value: T;
}
/** The parts of a Neuroglancer `Viewer` these helpers use. */
export interface NgLayoutViewerLike {
  layout: Restorable;
  uiControlVisibilityState?: { showTopBar: ValueLike<boolean | undefined>; showLayerPanel: ValueLike<boolean | undefined> };
  position?: Restorable;
  crossSectionScale?: Restorable;
  mouseState?: { setActive(v: boolean): void };
  /** the panel at the side with one layer's controls */
  selectedLayer?: { visible: boolean; layer?: unknown };
  helpPanelState?: { location: { visible: boolean } };
  layerManager?: { managedLayers: readonly { name: string; visible: boolean; setVisible(v: boolean): void }[] };
}

const CONTAINERS = new Set(['row', 'column']);

/** Whether a layout is one the pinned build restores as given (a known name, or a row / column of valid children). */
export function isValidLayout(layout: unknown): layout is Layout {
  if (typeof layout === 'string') return (LAYOUT_NAMES as readonly string[]).includes(layout);
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) return false;
  const o = layout as Record<string, unknown>;
  if (o.type === 'viewer') return o.layout === undefined || isValidLayout(o.layout);
  if (typeof o.type === 'string' && CONTAINERS.has(o.type))
    return Array.isArray(o.children) && o.children.length > 0 && o.children.every(isValidLayout);
  return typeof o.type === 'string' && (LAYOUT_NAMES as readonly string[]).includes(o.type);
}

/** The current layout as Neuroglancer serializes it. */
export const getLayout = (viewer: NgLayoutViewerLike): Layout => viewer.layout.toJSON() as Layout;

/** Restore only the layout. Returns false (and changes nothing) for a layout the build would not restore as given, or an unchanged one. */
export function setLayout(viewer: NgLayoutViewerLike, layout: Layout): boolean {
  if (!isValidLayout(layout)) return false;
  if (JSON.stringify(getLayout(viewer)) === JSON.stringify(layout)) return false;
  try {
    viewer.mouseState?.setActive(false); // as for a layer-list restore: no hover read on half-built panels
  } catch {
    /* older builds */
  }
  viewer.layout.restoreState(JSON.parse(JSON.stringify(layout)));
  return true;
}

/** The `uiControlVisibility` overrides (undefined: follow the embedder's configuration). */
export function getUiVisibility(viewer: NgLayoutViewerLike): UiVisibility {
  const u = viewer.uiControlVisibilityState;
  if (!u) return {};
  const out: UiVisibility = {};
  if (u.showTopBar.value !== undefined) out.showTopBar = u.showTopBar.value;
  if (u.showLayerPanel.value !== undefined) out.showLayerPanel = u.showLayerPanel.value;
  return out;
}

/**
 * Set the top bar and layer panel overrides; a key left out is not changed, null removes the override (the state then
 * carries no `uiControlVisibility` entry for it, as today). Returns false when the build has no such state.
 */
export function setUiVisibility(viewer: NgLayoutViewerLike, vis: UiVisibility): boolean {
  const u = viewer.uiControlVisibilityState;
  if (!u) return false;
  for (const k of ['showTopBar', 'showLayerPanel'] as const) {
    if (!(k in vis) || vis[k] === undefined) continue;
    const want = vis[k] ?? undefined;
    if (u[k].value !== want) u[k].value = want;
  }
  return true;
}

/** Move to a global position (voxel coordinates in the viewer's dimension order) and, if given, a zoom (`crossSectionScale`). */
export function setCamera(viewer: NgLayoutViewerLike, position: readonly number[] | undefined, crossSectionScale?: number): void {
  if (position && position.length && position.every(Number.isFinite)) viewer.position?.restoreState([...position]);
  if (crossSectionScale !== undefined && Number.isFinite(crossSectionScale) && crossSectionScale > 0)
    viewer.crossSectionScale?.restoreState(crossSectionScale);
}

/**
 * Show or hide layers by name without rebuilding the layer list (Neuroglancer's own eye toggle: nothing is reloaded and
 * the layer stays in the state, with `visible: false`). Returns the names whose visibility changed.
 */
export function setLayersVisible(viewer: NgLayoutViewerLike, names: Iterable<string>, visible: boolean): string[] {
  const want = new Set(names);
  const changed: string[] = [];
  for (const ml of viewer.layerManager?.managedLayers ?? [])
    if (want.has(ml.name) && ml.visible !== visible) {
      ml.setVisible(visible);
      changed.push(ml.name);
    }
  return changed;
}
