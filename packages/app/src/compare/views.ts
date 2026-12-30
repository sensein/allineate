// Several images of a stack side by side (issue #280): runs in the Neuroglancer page, on its own viewer. Every view shows one image, all
// layers, and its own place; this module keeps the places together through the alignment of the images, marks the cursor, draws the shapes
// of other images as outlines, and loads the other stains of the section ahead. The images are never turned or changed: the view is.
import {
  AheadView,
  cameraOf,
  imageReady,
  lookFrom,
  samePlace,
  slicePanels,
  viewsLayout,
  type Camera,
  type NavigationLike,
  type PlaneAlign,
  type PlaneInfo,
  type SlicePanelLike,
  type ViewerCore,
  type VolumeInfo,
} from '@allineate/core';
import {
  apply,
  compose,
  fitEitherWay,
  invert,
  laidTogether,
  lay,
  letGo,
  matrixOf,
  mirrored,
  moved,
  partsOf,
  poseOf,
  stackImages,
  turned,
  withAligns,
  type Fit,
  type Pose,
  type StackImage,
  type XY,
} from './align.js';
import {
  cameraFor,
  MAX_VIEWS,
  placeOf,
  readArrangement,
  scaleBar,
  toView,
  type Arrangement,
  type Place,
  type ViewSpec,
} from './arrangement.js';
import { placedOf } from '../image-spec.js';
import { movedPoint, nextPoint, NO_POINTS, pairsOf, placed, withoutPair, type Match, type Side } from './match.js';
import { outlineOf, roughFit } from './rough.js';
import { nextStain, pickViews, relation, RELATION_TEXT, sameSection, sectionsOf, stainsAhead, tellApart, type Placed } from './together.js';

export interface OutlineLike {
  id: string;
  plane: number;
  closed: boolean;
  color: string;
  /** pixels of its image */
  points: readonly XY[];
}
export interface ViewsOptions {
  core: ViewerCore;
  /** the shapes drawn, by image (packages/app/site/trace-ui.js) */
  outlines(): readonly OutlineLike[];
  /** why an image cannot be shown */
  problem(plane: number): string | null;
  /** the images wanted now, the one worked on first; the others of its section last */
  wanted(planes: number[]): void;
  /** bytes of decoded images that may be kept */
  room: number;
  /** an image is being read for the first time: no part of it has come yet */
  loading(plane: number): boolean;
  /** a small version of an image: channels one after the other, and how many of its pixels one of these spans */
  small(plane: number): Promise<{ data: ArrayLike<number>; w: number; h: number; channels: number; factor: number }>;
  /** true while a shape is drawn or dragged: then no view may show another image; the person is told why */
  drawing(): boolean;
}
/** `move`: the image is dragged and turned; `points`: places are matched, each view moves alone; `check`: the points were used, look at it */
export type Way = 'move' | 'points' | 'check';
interface AlignMode {
  /** which view's image is laid on that of which other view */
  view: number;
  on: number;
  way: Way;
  match: Match;
  /** the points before each step */
  steps: Match[];
  picked: { side: Side; k: number } | null;
  stretch: boolean;
  /** the points are not used yet, and the person wants to end: asked first */
  asks: 'cancel' | 'done' | null;
  /** what Cancel brings back */
  before: { aligns: (PlaneAlign | undefined)[]; at: Place; own: (Place | undefined)[]; undo: number };
}
export interface AlignInfo {
  view: number;
  on: number;
  /** where these two views are on the page, in words */
  where: [view: string, on: string];
  way: Way;
  points: [own: number, other: number];
  /** the view the next point belongs to; null: either one, or none when `full` */
  next: { view: number | null; number: number; full: boolean };
  picked: number | null;
  asks: AlignMode['asks'];
  stretch: boolean;
  fit: Pick<Fit, 'rms' | 'worst' | 'mirror' | 'scale'> | null;
  /** false: the pixel size is not known, and distances are pixels */
  sized: boolean;
  together: boolean;
  turn: number;
  mirror: boolean;
  canUndo: boolean;
}
export interface ViewsInfo {
  on: boolean;
  views: (ViewSpec & { name: string; status: string })[];
  active: number;
  outlines: boolean;
  /** images of the section on screen, itself included */
  stains: number;
  align: AlignInfo | null;
}

const SVG = 'http://www.w3.org/2000/svg';
/** height of the line above each view */
export const HEAD = typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches ? 48 : 30;
const CSS = `
.hwv { position:fixed; overflow:hidden; pointer-events:none; z-index:20; box-sizing:border-box; }
.hwv.many { border:2px solid transparent; }
.hwv.many.active { border-color:#4da3ff; }
/* the views of a set (set-views.ts): the place under the mouse, in the other views; the box of a view has a border of 2 */
.hwv-cross { position:absolute; left:-9px; top:-9px; width:14px; height:14px; box-sizing:border-box; border-radius:50%; }
/* the name of a view is its menu */
.hwv-head .hwv-pick { display:flex; gap:6px; font-weight:600; } .hwv-head .hwv-gap { flex:1 1 0; } .hwv-head .hwv-pick b { font-weight:600; }
.hwv-cross { border:2px solid #00e5ff; box-shadow:0 0 0 1px #000, inset 0 0 0 1px #000; }
.hwv svg { position:absolute; inset:0; width:100%; height:100%; }
body.hwv-on :is(.neuroglancer-display-dimensions-widget, .neuroglancer-data-panel-layout-controls) { display:none !important; }
.hwv-head, .hwv-scale, .hwv-none { color:#eee; background:rgba(20,21,26,.86); font:12px/1.5 system-ui, sans-serif; }
/* the headers stand above the images, not on them */
body.hwv-many .neuroglancer-layer-group-viewer { padding-top:${HEAD}px; box-sizing:border-box; }
.hwv-head { position:fixed; z-index:20; height:${HEAD}px; padding:0 8px; box-sizing:border-box; overflow:hidden; }
.hwv-head { display:flex; gap:8px; align-items:center; white-space:nowrap; }
.hwv-head select { flex:0 1 auto; min-width:6em; text-overflow:ellipsis; } .hwv-head button { flex:none; }
.hwv-head span { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; }
.hwv-head select { flex-shrink:4; } .hwv-head span:last-of-type { flex-shrink:8; }
.hwv-head :is(select, button) { font:inherit; color:#eee; background:#2b2d35; border:1px solid #666; }
.hwv-head :is(select, button) { border-radius:5px; padding:1px 6px; max-width:100%; }
.hwv-head select { font-weight:600; }
.hwv-head button { cursor:pointer; } @media (pointer:coarse) { .hwv-head :is(select, button) { min-width:44px; min-height:44px; } }
.hwv-head :is(select, button):focus-visible { outline:2px solid #4da3ff; }
.hwv-head .warn { color:#ffc56b; }
.hwv-what { position:absolute; left:8px; top:6px; max-width:calc(100% - 16px); box-sizing:border-box; padding:2px 8px; border-radius:5px; }
.hwv-what { color:#eee; background:rgba(20,21,26,.8); font:12px/1.45 system-ui, sans-serif; }
.hwv-what.ask { inset:0; margin:auto; width:fit-content; height:fit-content; max-width:min(80%, 34em); padding:14px 16px; pointer-events:auto; }
.hwv-what.ask { font-size:14px; border:1px solid #e0a040; color:#ffd9a0; background:#1b1c22; }
.hwv-what button { display:block; margin:10px 0 0; padding:5px 12px; font:inherit; color:#eee; background:#2b2d35; border:1px solid #666; }
.hwv-what button { border-radius:6px; cursor:pointer; }
.hwv-scale { position:absolute; left:10px; bottom:10px; padding:2px 8px 6px; font-size:13px; font-weight:600; text-align:center; }
.hwv-scale i { display:block; height:4px; background:#fff; }
.hwv-none { position:absolute; inset:0; margin:auto; width:fit-content; height:fit-content; max-width:80%; }
.hwv-none { padding:8px 14px; border-radius:8px; font-size:14px; }
.hwv-next { position:absolute; left:50%; bottom:12px; transform:translateX(-50%); width:max-content; max-width:90%; }
.hwv-next { padding:4px 12px; border-radius:8px; background:#ffe14d; color:#111; font:600 13px/1.4 system-ui, sans-serif; }
body.hwv-points .neuroglancer-panel, body.hwv-points .neuroglancer-panel * { cursor:crosshair !important; }
body.hwv-points.hwv-hand .neuroglancer-panel, body.hwv-points.hwv-hand .neuroglancer-panel * { cursor:grab !important; }`;
/** a flip keeps the image before on screen until the next one is loaded, for this long at most; it says so after a moment */
const FLIP_WAIT = 30_000;
const FLIP_SAY = 250;
/** views that load ahead start once the view has stood still for this long */
const AHEAD_AFTER = 120;
const AHEAD_MAX = 3;
const APART = 'not aligned: linked by center and size';
/** where nothing is placed, a drag starts here */
const DRAG = 4;
/** a press this near to a point takes it */
const NEAR = 10;
/** scrolling that goes on by itself after the fingers are lifted comes in events closer than this */
const COAST = 150;
/** the zoom key: how much closer */
const CLOSER = 4;
const BYTES: Record<string, number> = { uint8: 1, int8: 1, uint16: 2, int16: 2 };

export function installViews(o: ViewsOptions) {
  const { core } = o;
  const viewer = core.viewer as unknown as {
    display: { panels: Iterable<unknown> };
    navigationState: NavigationLike;
    layout: { restoreState(x: unknown): void };
    uiControlVisibilityState?: Record<string, { value: boolean | undefined }>;
    showScaleBar?: { value: boolean };
    showAxisLines?: { value: boolean };
    layerManager: { layersChanged: { add(cb: () => void): unknown } };
  };
  let info: VolumeInfo | null = null;
  let images: StackImage[] = [];
  let views: ViewSpec[] = [];
  let active = 0;
  let at: Place = { x: 0, y: 0, um: 1 };
  let outlines = true;
  let align: AlignMode | null = null;
  let undo: (PlaneAlign | undefined)[][] = [];
  let told: () => void = () => {};
  let alignedNow: () => void = () => {};
  const planes = (): readonly PlaneInfo[] => info?.planes ?? [];
  /** what tells which images belong together: also the subject and the folder, which stand in the path of the file */
  const placed_ = (): Placed[] => {
    if (knownOf.planes !== info?.planes || knownOf.info !== info)
      knownOf = { info, planes: info?.planes, list: info ? placedOf(info) : [] };
    return knownOf.list;
  };
  let knownOf: { info: VolumeInfo | null; planes: unknown; list: Placed[] } = { info: null, planes: undefined, list: [] };
  const aligns = () => images.map((_, i) => planes()[i]?.align);
  const pose = (i: number): Pose => poseOf(images[i]!, planes()[i]?.align);
  const placeNow = (v: ViewSpec): Place => v.own ?? at;
  const zAxis = () => core.dimensionNames().indexOf('z');

  // ------------------------------------------------------------ places: from the common plane to each view, and back
  let panels: { panel: SlicePanelLike; nav: NavigationLike; off: () => unknown }[] = [];
  let busy = false;
  /** the page builds the viewer's state again: what the viewer says meanwhile is not where the person looks */
  let held = false;
  /** the axes the views were placed in */
  let space: unknown = null;
  /** what this module wrote last into the viewer's own place */
  let wrote: { position: number[]; zoom: number } | null = null;
  function camera(v: ViewSpec, place = placeNow(v)): Camera | null {
    const names = core.dimensionNames();
    if (!['x', 'y', 'z'].every((k) => names.includes(k))) return null;
    const c = cameraFor(images[v.plane]!, pose(v.plane), planes()[v.plane]?.align, place);
    const p = { x: c.x, y: c.y, z: v.plane + 0.5 } as Record<string, number>;
    return { position: names.map((k) => p[k] ?? 0), orientation: c.turn, zoom: c.zoom };
  }
  /** puts every view, and the viewer's own place (which is that of the active view), where they belong */
  function put(): void {
    if (busy || held || !info) return;
    busy = true;
    try {
      const main = camera(views[active]!);
      if (main) {
        space = viewer.navigationState.position.coordinateSpace.value;
        lookFrom(viewer.navigationState, main);
        wrote = { position: main.position, zoom: main.zoom };
      }
      if (views.length > 1)
        views.forEach((v, i) => {
          const c = camera(v);
          if (c && panels[i]) lookFrom(panels[i]!.nav, c);
        });
    } finally {
      busy = false;
    }
    draw();
    wanted();
    aheadSoon();
  }
  /** view `i` was moved by hand (or, for the active one, by the page): the linked ones follow */
  /** true when no view may show another image now: in the middle of a shape, or while two images are aligned */
  let hint = '';
  function locked(): boolean {
    if (o.drawing()) return true;
    if (!align) return false;
    hint = 'The images stay while you align them. Finish that first.';
    told();
    return true;
  }
  function followed(i: number, nav: NavigationLike, page: boolean): void {
    if (busy || held || !info) return;
    const c = cameraOf(nav);
    let v = views[i];
    if (!c || !v) return;
    if (space !== nav.position.coordinateSpace.value) {
      // the layers and their axes were built again, and Neuroglancer went to the middle: nobody moved
      space = nav.position.coordinateSpace.value;
      return put();
    }
    const names = core.dimensionNames();
    const [ix, iy, iz] = [names.indexOf('x'), names.indexOf('y'), names.indexOf('z')];
    if (ix < 0 || iy < 0 || iz < 0) return;
    const plane = Math.max(0, Math.min(images.length - 1, Math.floor(c.position[iz]!)));
    const changed = plane !== v.plane;
    if (changed && locked()) return put();
    if (changed) {
      const same = wrote && samePlace([c.position[ix]!, c.position[iy]!], [wrote.position[ix]!, wrote.position[iy]!]);
      // the page goes to a place of another image (a shape of the list): in the view that shows it, when there is one
      const shown = page && !same ? views.findIndex((x) => x.plane === plane) : -1;
      if (shown >= 0) {
        dropAhead();
        active = shown;
        v = views[shown]!;
      } else v.plane = plane;
      if (page && same) {
        // only the image changed: the same place in the next image
        told();
        return put();
      }
    }
    const kept = page && changed && wrote && Math.abs(c.zoom - wrote.zoom) < 1e-7 * c.zoom;
    const now = placeOf(images[plane]!, pose(plane), planes()[plane]?.align, { x: c.position[ix]!, y: c.position[iy]!, zoom: c.zoom });
    if (kept) now.um = placeNow(v).um; // the page went to a place and did not speak of the zoom
    if (v.own) v.own = now;
    else at = now;
    if (changed) told();
    put();
  }
  let mainOff: (() => unknown) | null = null;
  function bind(): void {
    for (const p of panels) p.off();
    panels = [];
    if (!info) return;
    const found = slicePanels(viewer);
    if (found.length !== views.length) return;
    panels = found.map((panel, i) => {
      const nav = panel.sliceView.navigationState;
      return { panel, nav, off: views.length > 1 ? nav.changed.add(() => followed(i, nav, false)) : () => {} };
    });
  }
  /** the panels are the ones of the layout now on screen */
  const stale = () => {
    const now = new Set([...viewer.display.panels]);
    return panels.length !== views.length || panels.some((p) => !now.has(p.panel));
  };

  // ------------------------------------------------------------ the layout
  /** Neuroglancer's layer bar as it was with one view */
  let barWas: [boolean | undefined] | null = null;
  let laidAt = 0;
  function chrome(on: boolean): void {
    const ui = viewer.uiControlVisibilityState;
    const set = (k: string, v: boolean | undefined) => ui?.[k] && ui[k].value !== v && (ui[k].value = v);
    document.body.classList.toggle('hwv-on', on);
    document.body.classList.toggle('hwv-many', on && views.length > 1);
    if (views.length > 1) {
      if (barWas === null) barWas = [ui?.showLayerPanel?.value];
      set('showLayerPanel', false);
    } else if (barWas) {
      set('showLayerPanel', barWas[0]);
      barWas = null;
    }
    if (on && viewer.showAxisLines?.value) viewer.showAxisLines.value = false;
    // Neuroglancer counts pixels when each image has its own size: the bar of this module says micrometers
    if (viewer.showScaleBar) viewer.showScaleBar.value = !(on && ownSizes());
  }
  const ownSizes = () => planes().some((p) => p.pixel !== undefined);
  function layout(): void {
    const names = core.layers().map((l) => l.name);
    dropAhead();
    core.allLayersInGroups = views.length > 1;
    busy = true; // a new layout tells of moves that nobody made
    try {
      viewer.layout.restoreState(viewsLayout(views.length, names, innerHeight > innerWidth));
    } finally {
      busy = false;
    }
    chrome(true);
    laidAt = performance.now();
    bind();
    put();
    if (stale()) requestAnimationFrame(settle);
  }
  /** Neuroglancer makes the panels of a new layout a moment later */
  function settle(): void {
    if (!info || !stale()) return;
    if (slicePanels(viewer).length === views.length) {
      dropAhead();
      bind();
      put();
    } else if (performance.now() - laidAt < 1000) requestAnimationFrame(settle);
    else if (views.length > 1)
      layout(); // someone else changed the layout
    else draw();
  }

  // ------------------------------------------------------------ loading ahead
  const isImage = (layer: unknown): boolean => {
    const { managedLayers } = core.viewer.layerManager as unknown as {
      managedLayers: { layer: { renderLayers: readonly unknown[]; constructor: { type?: string } } | null }[];
    };
    return managedLayers.some((m) => m.layer?.constructor.type === 'image' && m.layer.renderLayers.includes(layer));
  };
  let ahead: { plane: number; view: AheadView }[] = [];
  let aheadTimer: ReturnType<typeof setTimeout> | undefined;
  function dropAhead(): void {
    clearTimeout(aheadTimer);
    going = null; // a flip that waits for one of them ends here
    for (const a of ahead) a.view.dispose();
    ahead = [];
  }
  /** what stays in memory of an image for the zoom on screen: this level and the coarser ones (packages/readers drops the largest first) */
  const bytes = (i: number) => {
    if (info?.zarr) return 0; // the viewer reads these in parts and keeps its own account
    const im = images[i]!;
    const zoom = placeNow(views[active]!).um / (partsOf(planes()[i]?.align?.m).scale * Math.min(...im.um));
    const pixels = (im.w * im.h) / 4 ** Math.max(0, Math.floor(Math.log2(zoom)));
    return (pixels * (info?.channels.length ?? 1) * (BYTES[info?.dtype ?? ''] ?? 4) * 4) / 3;
  };
  /** other stains of the section worth loading: as many as fit beside what is on screen */
  function ahead_(): number[] {
    const shown = new Set(views.map((v) => v.plane));
    let left = o.room - [...shown].reduce((t, i) => t + bytes(i), 0);
    const out: number[] = [];
    for (const i of stainsAhead(placed_(), views[active]!.plane)) {
      if (shown.has(i)) continue;
      left -= bytes(i);
      if (left < 0 || out.length === AHEAD_MAX) break;
      out.push(i);
    }
    return out;
  }
  function wanted(): void {
    if (info)
      o.wanted([
        ...new Set([views[active]!.plane, ...(going ? [going.plane] : []), ...views.map((v) => v.plane), ...ahead.map((a) => a.plane)]),
      ]);
  }
  function lookAhead(plane: number): AheadView | null {
    const panel = panels[active]?.panel;
    const c = camera({ ...views[active]!, plane });
    if (!panel || !c) return null;
    let a = ahead.find((x) => x.plane === plane);
    if (!a) ahead.push((a = { plane, view: new AheadView(panel, isImage) }));
    a.view.look(c);
    return a.view;
  }
  function aheadSoon(): void {
    clearTimeout(aheadTimer);
    aheadTimer = setTimeout(() => {
      if (!info || stale()) return;
      const want = going ? [going.plane] : ahead_(); // the one a person waits for comes alone
      for (const a of ahead.filter((x) => !want.includes(x.plane))) a.view.dispose();
      ahead = ahead.filter((x) => want.includes(x.plane));
      for (const i of want) lookAhead(i);
      wanted();
    }, AHEAD_AFTER);
  }

  /** the image a flip is on its way to */
  let going: { plane: number; view: number; slow?: boolean } | null = null;
  /** shows image `plane` in view `i`, once it is loaded, so that the view does not turn gray in between */
  async function show(i: number, plane: number): Promise<void> {
    const v = views[i];
    if (!info || !v || !images[plane] || (plane !== v.plane && locked())) return;
    const mine: NonNullable<typeof going> = (going = { plane, view: i });
    if (i === active && plane !== v.plane && !stale()) {
      const next = lookAhead(plane);
      wanted();
      const from = performance.now();
      while (next && !next.ready() && going === mine && performance.now() - from < FLIP_WAIT && !o.problem(plane)) {
        await new Promise((r) => requestAnimationFrame(r));
        if (!mine.slow && performance.now() - from > FLIP_SAY) {
          mine.slow = true;
          draw();
        }
      }
    }
    if (going !== mine) return; // another step came meanwhile
    going = null;
    draw();
    aheadSoon();
    if (!info || views[i] !== v || (plane !== v.plane && locked())) return; // a shape was begun while it loaded
    v.plane = plane;
    put();
    told();
  }
  function flip(by: 1 | -1 = 1): Promise<void> {
    if (!info) return Promise.resolve();
    const from = going && going.view === active ? going.plane : views[active]!.plane;
    return show(active, nextStain(placed_(), from, by));
  }

  // ------------------------------------------------------------ over the panels: what each view shows, outlines, the cursor
  document.head.append(Object.assign(document.createElement('style'), { textContent: CSS }));
  const svg = (tag: string, at_: Record<string, string | number>) => {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(at_)) e.setAttribute(k, String(v));
    return e;
  };
  interface Over {
    box: HTMLElement;
    shapes: SVGElement;
    marks: SVGElement;
    head: HTMLElement;
    key: string;
    scale: HTMLElement;
    none: HTMLElement;
    next: HTMLElement;
  }
  let over: Over[] = [];
  let mouse: { view: number; p: XY } | null = null;
  let frame = 0;
  let drawn = '';
  const draw = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  };
  /** from the common plane to pixels of the panel that shows view `i` */
  function screen(i: number): { to: Pose; r: DOMRect } | null {
    const p = panels[i];
    const v = views[i];
    if (!p || !v) return null;
    const e = p.panel.element;
    const r = e.getBoundingClientRect();
    const mid = [e.clientLeft + e.clientWidth / 2, e.clientTop + e.clientHeight / 2] as const;
    return { to: toView(planes()[v.plane]?.align, placeNow(v), mid), r };
  }
  /** a way over the screen in view `i`, in the common plane */
  function way(i: number, dx: number, dy: number): XY {
    const back = invert({ ...toView(planes()[views[i]!.plane]?.align, placeNow(views[i]!), [0, 0]), x: 0, y: 0 });
    return apply(back, [dx, dy]);
  }
  /** what an image is called beside the others of its section: its stain, and what tells it from another one with the same stain */
  const stain = (i: number): string => {
    const p = planes()[i];
    const twins = sameSection(placed_(), i).filter((k) => planes()[k]?.contrast === p?.contrast);
    const file = p?.name ?? `Image ${i + 1}`;
    if (!p?.contrast) return file;
    return twins.length > 1
      ? `${p.contrast} (${
          tellApart(
            file,
            twins.map((k) => planes()[k]?.name ?? ''),
          ) || file
        })`
      : p.contrast;
  };
  const name = (i: number): string => {
    const p = planes()[i];
    // without a stain, the file tells the images of a section apart
    const what = p?.contrast || sameSection(placed_(), i).length > 1 ? stain(i) : '';
    const who = new Set(placed_().map((q) => q.subject)).size > 1 ? placed_()[i]?.subject : undefined;
    const parts = [who ?? '', p?.section !== undefined ? `Section ${p.section}` : '', what].filter(Boolean);
    return parts.length ? parts.join(' · ') : (p?.name ?? `Image ${i + 1}`);
  };
  /** where a view is on the page, for a person */
  function where(i: number): string {
    const r = panels.map((p) => p.panel.element.getBoundingClientRect());
    const a = r[i];
    if (!a) return '';
    const word = (all: number[], mine: number, first: string, last: string) => {
      const l = [...new Set(all.map(Math.round))].sort((x, y) => x - y);
      const k = l.indexOf(Math.round(mine));
      return l.length < 2 ? '' : k === 0 ? first : k === l.length - 1 ? last : 'middle';
    };
    const [down, across] = [r.map((q) => q.top), r.map((q) => q.left)];
    return [word(down, a.top, 'upper', 'lower'), word(across, a.left, 'left', 'right')].filter(Boolean).join(' ');
  }
  const others = (i: number) => sameSection(placed_(), i).filter((k) => k !== i);
  const matching = (i: number) => align?.way === 'points' && (i === align.view || i === align.on);
  /** how images that lie on each other came there: the least sure way counts, and the files only where nobody changed it */
  const laidHow = (of: readonly number[]): PlaneAlign['how'] => {
    const all = of.map((k) => aligns()[k]?.how);
    return all.includes('outline') ? 'outline' : all.every((x) => x === 'file') ? 'file' : 'hand';
  };
  /** what is known about the image of view `i`, beside the first view's */
  function status(i: number): { text: string; warn: boolean }[] {
    const v = views[i]!;
    const out: { text: string; warn: boolean }[] = [];
    const laid = (a: number, b: number) => {
      const on = laidTogether(aligns(), a, b);
      const how = laidHow([a, b]);
      return {
        text: on ? { outline: 'roughly aligned by outline', file: 'placed by its file', hand: 'aligned by hand' }[how] : APART,
        warn: how === 'outline' || !on,
      };
    };
    if (matching(i)) {
      const rough = laid(views[align!.view]!.plane, views[align!.on]!.plane);
      return [...(/^roughly/.test(rough.text) ? [rough] : []), { text: 'moves by itself while you match points', warn: false }];
    }
    if (i > 0 && views[0]!.plane !== v.plane) {
      const first = views[0]!.plane;
      const rel = relation(placed_(), first, v.plane);
      out.push({ text: RELATION_TEXT[rel], warn: rel !== 'same' }, laid(first, v.plane));
    } else if (views.length === 1 && others(v.plane).length) {
      const n = others(v.plane).filter((k) => !laidTogether(aligns(), v.plane, k)).length;
      const file = laidHow([v.plane, ...others(v.plane)]) === 'file';
      out.push({ text: n ? `stains ${APART}` : file ? 'stains placed by their files' : 'stains aligned by hand', warn: !!n });
    }
    if (!images[v.plane]!.sized && images.length > 1) out.push({ text: 'pixel size not known', warn: true });
    if (v.own) out.push({ text: 'let go', warn: true });
    return out;
  }
  function makeOver(i: number): Over {
    const box = Object.assign(document.createElement('div'), { className: 'hwv' });
    const s = svg('svg', {});
    const [shapes, marks] = [svg('g', {}), svg('g', {})];
    s.append(shapes, marks);
    const head = Object.assign(document.createElement('div'), { className: 'hwv-head' });
    const scale = Object.assign(document.createElement('div'), { className: 'hwv-scale' });
    const none = Object.assign(document.createElement('div'), { className: 'hwv-none' });
    const next = Object.assign(document.createElement('div'), { className: 'hwv-next' });
    box.append(s, none, scale, next);
    head.addEventListener('mousedown', () => setActive(i));
    document.body.append(box, head);
    return { box, shapes, marks, head, key: '', scale, none, next };
  }
  const remove = (h: Over) => {
    h.box.remove();
    h.head.remove();
  };
  function header(i: number, h: Over): void {
    const v = views[i]!;
    const said = status(i);
    const key = JSON.stringify([v.plane, !!v.own, !!align, said, placed_().map((p) => [p.subject, p.section, p.contrast]), views.length]);
    if (key === h.key) return;
    h.key = key;
    const pick = document.createElement('select');
    pick.setAttribute('aria-label', `Image in view ${i + 1}`);
    pick.append(...sectionsOf(placed_()).flatMap((g) => g.images.map((k) => new Option(name(k), String(k)))));
    pick.value = String(v.plane);
    pick.onchange = () => {
      setActive(i);
      void show(i, Number(pick.value)).then(() => (pick.value = String(views[i]?.plane ?? v.plane))); // the one before, when it was refused
      pick.blur(); // keys go to the page again
    };
    const words = said.map(({ text, warn }) =>
      Object.assign(document.createElement('span'), { textContent: text, className: warn ? 'warn' : '' }),
    );
    const link = Object.assign(document.createElement('button'), { type: 'button', textContent: v.own ? 'Link again' : 'Let go' });
    link.title = v.own ? 'This view follows the others again' : 'Move this view alone';
    link.onclick = () => setLink(i, !!v.own);
    pick.disabled = !!align;
    h.head.title = said.map((x) => x.text).join(', ');
    h.head.replaceChildren(pick, ...words, ...(align ? [] : [link]));
  }
  function paint(): void {
    const many = views.length > 1;
    if (!info || stale()) {
      for (const h of over) remove(h);
      over = [];
      return;
    }
    while (over.length > views.length) remove(over.pop()!);
    while (over.length < views.length) over.push(makeOver(over.length));
    const list = outlines ? o.outlines() : [];
    over.forEach((h, i) => {
      const s = screen(i)!;
      const v = views[i]!;
      const { r } = s;
      h.box.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
      h.box.className = `hwv${many ? ' many' : ''}${many && i === active ? ' active' : ''}`;
      h.head.style.cssText = many ? `left:${r.left}px;top:${r.top - HEAD}px;width:${r.width}px` : 'display:none';
      if (many) header(i, h);
      const inset = many ? 2 : 0;
      const shift = `translate(${-inset} ${-inset})`;
      h.shapes.setAttribute('transform', shift);
      h.marks.setAttribute('transform', shift);
      // shapes of the images on screen and of the same section, where they lie on this one
      const near_ = new Set([...views.map((x) => x.plane), ...sameSection(placed_(), v.plane)]);
      near_.delete(v.plane);
      const show_ = list.filter((q) => near_.has(q.plane));
      const poses = new Map<number, Pose>();
      h.shapes.replaceChildren(
        ...show_.map((q) => {
          let p = poses.get(q.plane);
          if (!p) poses.set(q.plane, (p = compose(s.to, pose(q.plane))));
          const pts = q.points.map((x) =>
            apply(p, x)
              .map((n) => n.toFixed(1))
              .join(),
          );
          return svg(q.closed ? 'polygon' : 'polyline', {
            points: pts.join(' '),
            fill: 'none',
            stroke: q.color,
            'stroke-width': 1.5,
            'stroke-dasharray': '6 4',
            'data-shape': q.id,
          });
        }),
      );
      // the cursor of another view, and the points of the alignment
      const marks: SVGElement[] = [];
      if (many && mouse && mouse.view !== i && views[mouse.view] && !matching(i) && !matching(mouse.view)) {
        const from = views[mouse.view]!;
        // through the common plane; a view that was let go still shows where the same place is
        const [x, y] = apply(compose(s.to, pose(from.plane)), mouse.p);
        marks.push(
          svg('circle', { cx: x, cy: y, r: 7, fill: 'none', stroke: '#000', 'stroke-width': 3.5, 'data-cursor': 1 }),
          svg('circle', { cx: x, cy: y, r: 7, fill: 'none', stroke: '#00e5ff', 'stroke-width': 1.5 }),
          svg('path', { d: `M${x - 13} ${y}h8M${x + 5} ${y}h8M${x} ${y - 13}v8M${x} ${y + 5}v8`, stroke: '#00e5ff', 'stroke-width': 1.5 }),
        );
      }
      if (align && (i === align.view || i === align.on)) {
        const side: Side = i === align.view ? 'own' : 'other';
        const p = compose(s.to, pose(v.plane));
        (align.way === 'points' ? align.match[side] : []).forEach((q, k) => {
          const color = align?.picked?.k === k ? '#ff6b5e' : '#ffe14d';
          const [x, y] = apply(p, q);
          const t = svg('text', {
            x: x + 9,
            y: y - 7,
            fill: color,
            stroke: '#000',
            'stroke-width': 3,
            'paint-order': 'stroke',
            'font-size': 14,
          });
          t.textContent = String(k + 1);
          marks.push(
            svg('circle', { cx: x, cy: y, r: 7, fill: 'none', stroke: '#000', 'stroke-width': 4 }),
            svg('circle', { cx: x, cy: y, r: 7, fill: 'none', stroke: color, 'stroke-width': 2, 'data-point': k + 1 }),
            svg('circle', { cx: x, cy: y, r: 1.2, fill: color, stroke: '#000', 'stroke-width': 0.6 }),
            t,
          );
        });
      }
      h.marks.replaceChildren(...marks);
      const own = ownSizes() && images[v.plane]!.sized;
      h.scale.style.display = own ? '' : 'none';
      if (own) {
        const b = scaleBar(placeNow(v).um / partsOf(planes()[v.plane]?.align?.m).scale, 120);
        const bar = document.createElement('i');
        bar.style.width = `${b.px.toFixed(1)}px`;
        h.scale.replaceChildren(b.text, bar);
      }
      const bad = many && i !== active ? o.problem(v.plane) : null;
      const wait = going?.slow && going.view === i ? going.plane : many && i !== active && o.loading(v.plane) ? v.plane : null;
      const text = bad ? `This image cannot be shown: ${bad}.` : wait !== null ? `Loading ${name(wait)}…` : '';
      h.none.style.display = text ? '' : 'none';
      h.none.textContent = text;
      const next = align?.way === 'points' ? nextPoint(align.match) : null;
      const here = !!next?.side && i === (next.side === 'own' ? align!.view : align!.on);
      h.next.style.display = here ? '' : 'none';
      h.next.textContent = here ? `Point ${next!.number}: click the same place here` : '';
    });
    drawn = drawnKey();
  }
  /** what changes without a word to this module: the shapes, the size of the page, a file that cannot be read */
  const drawnKey = () =>
    JSON.stringify([
      o.outlines().length && listId(o.outlines()),
      panels.map((p) => {
        const r = p.panel.element.getBoundingClientRect();
        return [r.left, r.top, r.width, r.height];
      }),
      views.map((v) => [o.problem(v.plane), o.loading(v.plane)]),
    ]);
  const lists = new WeakMap<object, number>();
  let listN = 0;
  const listId = (l: object) => lists.get(l) ?? (lists.set(l, ++listN), listN);
  setInterval(() => {
    if (!info || held) return;
    if (stale()) settle();
    else if (drawnKey() !== drawn) {
      draw();
      aheadSoon();
    }
  }, 200);
  // the layer list was built again: the views stay where they were
  viewer.layerManager.layersChanged.add(() => info && setTimeout(put, 0));

  // ------------------------------------------------------------ the mouse
  const viewAt = (t: EventTarget | null): number => panels.findIndex((p) => p.panel.element.contains(t as Node | null));
  /** the pixel of the image of view `i` under the mouse */
  function pixel(i: number, e: MouseEvent): XY {
    const s = screen(i)!;
    return apply(invert(compose(s.to, pose(views[i]!.plane))), [e.clientX - s.r.left, e.clientY - s.r.top]);
  }
  addEventListener(
    'mousemove',
    (e) => {
      if (!info) return;
      if (grab) return dragged(e);
      const i = views.length > 1 ? viewAt(e.target) : -1;
      if (i < 0 && !mouse) return;
      mouse = i < 0 ? null : { view: i, p: pixel(i, e) };
      draw();
    },
    true,
  );
  document.documentElement.addEventListener('mouseleave', () => {
    mouse = null;
    draw();
  });
  interface Grab {
    view: number;
    x: number;
    y: number;
    x0: number;
    y0: number;
    moved: boolean;
    /** where the press was, in pixels of the image */
    p: XY;
    /** what a drag does: the image that is laid, a placed point (and how far from it the press was), the view, or nothing */
    what: 'image' | 'view' | 'none' | { side: Side; k: number; off: XY };
    aligns: (PlaneAlign | undefined)[];
  }
  let grab: Grab | null = null;
  /** the space bar is down: a drag moves the view */
  let hand = false;
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const sideOf = (i: number): Side | null => (i === align?.view ? 'own' : i === align?.on ? 'other' : null);
  /** the placed point under the mouse */
  function pointAt(i: number, e: MouseEvent): Extract<Grab['what'], object> | null {
    const side = sideOf(i);
    if (align?.way !== 'points' || !side) return null;
    const s = screen(i)!;
    const to = compose(s.to, pose(views[i]!.plane));
    const [mx, my] = [e.clientX - s.r.left, e.clientY - s.r.top];
    let best: ReturnType<typeof pointAt> = null;
    let d = NEAR;
    align.match[side].forEach((q, k) => {
      const [x, y] = apply(to, q);
      const far = Math.hypot(x - mx, y - my);
      if (far <= d) [best, d] = [{ side, k, off: [x - mx, y - my] }, far];
    });
    return best;
  }
  addEventListener(
    'mousedown',
    (e) => {
      if (!info) return;
      const i = viewAt(e.target);
      if (i < 0) return;
      setActive(i);
      if (!align) return;
      stop(e); // the right button too: Neuroglancer moves the view to where it was pressed
      const move = hand || e.shiftKey || e.button === 1;
      if (e.button > 1 || (e.button === 0 && !e.shiftKey && (e.ctrlKey || e.metaKey || e.altKey))) return;
      still = true;
      const [x, y] = [e.clientX, e.clientY];
      const own = align.way === 'move' && i === align.view ? 'image' : align.way === 'points' && sideOf(i) ? 'none' : 'view';
      grab = { view: i, x, y, x0: x, y0: y, moved: false, p: pixel(i, e), what: move ? 'view' : (pointAt(i, e) ?? own), aligns: aligns() };
      // keys (zoom, delete, undo) go where the mouse is
      if (!document.hasFocus()) window.focus();
    },
    true,
  );
  addEventListener('contextmenu', (e) => align && viewAt(e.target) >= 0 && stop(e), true);
  function shift(i: number, dx: number, dy: number): void {
    const v = views[i]!;
    const p = placeNow(v);
    const [x, y] = way(i, dx, dy);
    const next = { ...p, x: p.x - x, y: p.y - y };
    if (v.own) v.own = next;
    else at = next;
    put();
  }
  function dragged(e: MouseEvent): void {
    const g = grab!;
    stop(e);
    if (e.buttons === 0) return void (grab = null);
    // a point lands where the button went down, however far the finger drifts
    if (!align || g.what === 'none') return;
    if (!g.moved && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < (typeof g.what === 'object' ? 3 : DRAG)) return;
    const first = !g.moved;
    g.moved = true;
    const v = views[g.view]!;
    if (typeof g.what === 'object') {
      const { side, k, off } = g.what;
      if (first) remember();
      const s = screen(g.view)!;
      const p = apply(invert(compose(s.to, pose(v.plane))), [e.clientX - s.r.left + off[0], e.clientY - s.r.top + off[1]]);
      align.match = movedPoint(align.match, side, k, p);
      align.picked = { side, k };
      return draw();
    }
    const [dx, dy] = [e.clientX - g.x, e.clientY - g.y];
    [g.x, g.y] = [e.clientX, e.clientY];
    if (g.what === 'image') {
      if (first) undo.push(g.aligns);
      setPose(moved(pose(v.plane), ...way(g.view, dx, dy)), false);
    } else shift(g.view, dx, dy);
  }
  addEventListener(
    'mouseup',
    (e) => {
      if (!grab) return;
      const g = grab;
      grab = null;
      stop(e);
      const side = sideOf(g.view);
      if (!align || !side) return;
      if (typeof g.what === 'object') align.picked = { side, k: g.what.k };
      else if (g.what === 'none') {
        const next = placed(align.match, side, g.p);
        if (next !== align.match) {
          remember();
          align.match = next;
        }
        align.picked = null;
      }
      align.asks = null;
      draw();
      told();
    },
    true,
  );
  /** scrolling that began before a press goes on by itself for a while: it must not move the image under a point */
  let still = false;
  let wheelAt = -Infinity;
  /** the same tissue stays under the mouse */
  function zoomAt(v: ViewSpec, by: number, [x, y]: XY): void {
    const p = placeNow(v);
    const um = Math.max(1e-4, Math.min(1e5, p.um * by));
    const next = { x: x + ((p.x - x) * um) / p.um, y: y + ((p.y - y) * um) / p.um, um };
    if (v.own) v.own = next;
    else at = next;
    put();
  }
  addEventListener(
    'wheel',
    (e) => {
      const i = info && views.length > 1 ? viewAt(e.target) : -1;
      if (i < 0) return;
      if (!align) {
        // the wheel steps through the images of the view it is over (the page does it, for the active view); with Ctrl it zooms there
        if (!e.ctrlKey) setActive(i);
        return;
      }
      // while two images are aligned, scrolling moves the image and pinching zooms; it never shows another one
      stop(e);
      if (e.timeStamp - wheelAt > COAST) still = false;
      wheelAt = e.timeStamp;
      if (grab || still) return;
      const line = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1;
      const v = views[i]!;
      if (!e.ctrlKey && !e.metaKey) return shift(i, -e.deltaX * line, -e.deltaY * line);
      zoomAt(v, Math.exp(Math.max(-35, Math.min(35, e.deltaY * line)) * 0.01), apply(pose(v.plane), pixel(i, e)));
    },
    { capture: true, passive: false },
  );
  /** the zoom before the key was pressed, by view */
  let closer = new Map<number, number>();
  /** Keys while two images are aligned, pressed (or let go) here or in the page around; true: the key was used. */
  function alignKey(e: KeyboardEvent): boolean {
    if (!align) return false;
    const k = e.key.toLowerCase();
    if (k === ' ') {
      hand = e.type === 'keydown';
      document.body.classList.toggle('hwv-hand', hand);
      return true;
    }
    if (e.type !== 'keydown') return false;
    if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) aligner.undo();
    else if (e.ctrlKey || e.metaKey || e.altKey) return false;
    else if (k === 'z') {
      if (e.repeat) return true;
      const i = mouse?.view ?? active;
      const v = views[i]!;
      const p: XY = mouse ? apply(pose(v.plane), mouse.p) : [placeNow(v).x, placeNow(v).y];
      const was = closer.get(i);
      if (was === undefined) closer.set(i, placeNow(v).um);
      else closer.delete(i);
      zoomAt(v, was === undefined ? 1 / CLOSER : was / placeNow(v).um, p);
    } else if (k === 'delete' || k === 'backspace') aligner.removePoint();
    else if (k === 'escape') {
      if (align.asks) aligner.answer(false);
      else if (align.way === 'points') aligner.cancel();
      else aligner.stop();
    } else if (k === 'f' || k === 'pageup' || k === 'pagedown') locked();
    else return false;
    return true;
  }
  for (const type of ['keydown', 'keyup'] as const)
    addEventListener(
      type,
      (e) => {
        const t = e.target as HTMLElement | null;
        if (info && !/^(INPUT|SELECT|TEXTAREA)$/.test(t?.tagName ?? '') && alignKey(e)) stop(e);
      },
      true,
    );

  // ------------------------------------------------------------ aligning
  function save(next: (PlaneAlign | undefined)[]): void {
    if (!info) return;
    // the page's own description of the image: a link and a project file are made from it
    info.planes = withAligns(
      images.map((_, i) => info!.planes?.[i] ?? {}),
      next,
    );
    alignedNow();
    put();
  }
  function setPose(p: Pose, step = true, how: PlaneAlign['how'] = 'hand'): void {
    if (!align) return;
    if (step) undo.push(aligns());
    save(lay(images, aligns(), views[align.view]!.plane, views[align.on]!.plane, p, how));
    if (step) told();
  }
  /** the points as they are now can be brought back */
  function remember(): void {
    if (align) align.steps = [...align.steps, align.match];
  }
  const fitNow = (): Fit | null => {
    if (!align) return null;
    const n = pairsOf(align.match);
    const [z, ref] = [views[align.view]!.plane, views[align.on]!.plane];
    const to = pose(ref);
    return fitEitherWay(
      images[z]!,
      align.match.own.slice(0, n),
      align.match.other.slice(0, n).map((p) => apply(to, p)),
      { mirror: partsOf(planes()[z]?.align?.m).mirror, scale: align.stretch },
    );
  };
  function setWay(w: Way): void {
    if (!align) return;
    const [v, on] = [views[align.view]!, views[align.on]!];
    if (w === 'points') {
      // each of the two views moves alone from where it is
      v.own ??= { ...at };
      on.own ??= { ...at };
    } else {
      // linked again: the image that is laid on stays where it is on screen
      if (on.own) at = on.own;
      delete v.own;
      delete on.own;
    }
    align.way = w;
    align.picked = align.asks = null;
    grab = null;
    closer = new Map();
    document.body.classList.toggle('hwv-points', w === 'points');
  }
  function end(): void {
    align = null;
    hand = false;
    document.body.classList.remove('hwv-hand');
  }
  /** points that would be lost: asks first */
  function mayEnd(how: 'cancel' | 'done', sure: boolean): boolean {
    if (!align) return false;
    if (sure || align.way !== 'points' || !(align.match.own.length + align.match.other.length)) return true;
    align.asks = how;
    told();
    return false;
  }
  let guess = 0;
  const aligner = {
    /** the image of view `view` is laid on that of view `on` */
    start(view = active, on = view === 0 ? 1 : 0): boolean {
      if (!info || o.drawing() || view === on || !views[view] || !views[on] || views[view]!.plane === views[on]!.plane) return false;
      const before = { aligns: aligns(), at: { ...at }, own: views.map((v) => v.own && { ...v.own }), undo: undo.length };
      align = { view, on, way: 'points', match: NO_POINTS, steps: [], picked: null, stretch: false, asks: null, before };
      setWay('points');
      put();
      told();
      return true;
    },
    /** keeps what was done; points that were not used are asked about */
    stop(sure = false): void {
      if (!mayEnd('done', sure)) return;
      setWay('check');
      end();
      put();
      told();
    },
    /** everything is again as it was when the panel was opened */
    cancel(sure = false): void {
      if (!align || !mayEnd('cancel', sure)) return;
      const { before } = align;
      setWay('check');
      end();
      undo.length = before.undo;
      at = before.at;
      views.forEach((v, i) => {
        if (before.own[i]) v.own = before.own[i];
        else delete v.own;
      });
      if (aligns().some((x, i) => x !== before.aligns[i])) save(before.aligns);
      put();
      told();
    },
    /** to the question about points that are not used: true drops them */
    answer(drop: boolean): void {
      const how = align?.asks;
      if (!align || !how) return;
      align.asks = null;
      if (!drop) told();
      else if (how === 'cancel') aligner.cancel(true);
      else aligner.stop(true);
    },
    way(w: 'move' | 'points'): void {
      setWay(w);
      put();
      told();
    },
    stretch(on: boolean): void {
      if (align) align.stretch = on;
      told();
    },
    /** turned about the middle of the view */
    turn(deg: number): void {
      if (align && Number.isFinite(deg)) setPose(turned(pose(views[align.view]!.plane), deg, [at.x, at.y]));
    },
    turnTo(deg: number): void {
      if (align) aligner.turn(deg - partsOf(planes()[views[align.view]!.plane]?.align?.m).turn);
    },
    mirror(): void {
      if (align) setPose(mirrored(pose(views[align.view]!.plane), [at.x, at.y]));
    },
    /** lays the outline of the tissue on that of the other image; false: they do not fit. The points stay: they are places in the images */
    async rough(): Promise<boolean> {
      if (!align) return false;
      const mine = ++guess;
      const mode = align;
      const [z, ref] = [views[align.view]!.plane, views[align.on]!.plane];
      const outline = async (i: number) => {
        const q = await o.small(i);
        return outlineOf(q.data, q.w, q.h, q.channels, q.factor * images[i]!.um[0]);
      };
      const [a, b] = await Promise.all([outline(z), outline(ref)]);
      if (mine !== guess || align !== mode) return true; // closed or asked again meanwhile
      const f = a && b && roughFit(a, b);
      if (!f) return false;
      const on = compose(pose(ref), invert(poseOf(images[ref]!)));
      if (align.way === 'check') setWay('move');
      const { own } = views[align.on]!;
      if (own) views[align.view]!.own = { ...own }; // the same place in both, once
      setPose(compose(on, poseOf(images[z]!, { m: matrixOf(f), x: f.x, y: f.y })), true, 'outline');
      return true;
    },
    removePoint(): void {
      if (align?.way !== 'points' || !align.picked) return;
      remember();
      align.match = withoutPair(align.match, align.picked.k);
      align.picked = null;
      draw();
      told();
    },
    usePoints(): Fit | null {
      const f = fitNow();
      if (!f || !align) return null;
      setWay('check'); // linked again first: then the view turns
      setPose(f.pose);
      return f;
    },
    /** this image is not aligned any more */
    reset(): void {
      if (!align) return;
      undo.push(aligns());
      save(letGo(aligns(), views[align.view]!.plane));
      told();
    },
    /** the last point, or when there is none the last change of the alignment */
    undo(): void {
      if (!align) return;
      align.asks = null;
      const last = align.way === 'points' ? align.steps.at(-1) : undefined;
      if (last) {
        align.match = last;
        align.steps = align.steps.slice(0, -1);
        align.picked = null;
        draw();
      } else if (undo.length > align.before.undo) {
        // the points that were used are there again
        if (align.way === 'check' && pairsOf(align.match)) setWay('points');
        save(undo.pop()!);
      }
      told();
    },
  };

  // ------------------------------------------------------------ what the page asks for
  function setActive(i: number): void {
    if (!info || !views[i] || i === active) return;
    active = i;
    going = null;
    dropAhead();
    put();
    told();
  }
  function setLink(i: number, on: boolean): void {
    const v = views[i];
    if (!info || !v) return;
    if (align) return; // the two views are linked and let go by it
    if (on) delete v.own;
    else v.own ??= { ...at };
    put();
    told();
  }
  function setCount(n: number): void {
    if (!info) return;
    const k = Math.max(1, Math.min(MAX_VIEWS, images.length, Math.round(n)));
    if (k === views.length || locked()) return;
    const now = views.map((v) => v.plane);
    if (k < views.length && active >= k) {
      // fewer views: the one worked on stays
      const v = views[active]!;
      if (v.own && k === 1) at = v.own;
      views = [v, ...views.filter((x) => x !== v)].slice(0, k);
      active = 0;
    } else views = pickViews(placed_(), now, k).map((plane, i) => (views[i]?.plane === plane ? views[i]! : { plane }));
    if (k === 1) delete views[0]!.own;
    layout();
    told();
  }
  /** the images are one volume now: Neuroglancer has its view, its layout and its bars to itself again */
  function leave(): void {
    dropAhead();
    if (align) end();
    document.body.classList.remove('hwv-points');
    for (const p of panels) p.off();
    panels = [];
    views = views.slice(0, 1);
    core.allLayersInGroups = false;
    info = null;
    busy = true;
    try {
      viewer.layout.restoreState('xy');
      chrome(false);
    } finally {
      busy = false;
    }
    paint();
    told();
  }
  const api = {
    /** a stack of sections is on screen: from now on this module places the views. `was`: an arrangement from a link or a project file */
    start(v: VolumeInfo, was?: unknown): void {
      info = v;
      images = stackImages(v);
      undo = [];
      const a: Arrangement | null = readArrangement(was, images.length);
      const c = cameraOf(viewer.navigationState);
      const z = Math.max(0, Math.min(images.length - 1, Math.floor(c?.position[zAxis()] ?? 0)));
      views = a?.views ?? [{ plane: z }];
      active = a?.active ?? 0;
      outlines = a?.outlines ?? true;
      if (a?.at) at = a.at;
      else if (c) {
        const names = core.dimensionNames();
        const [x, y] = [c.position[names.indexOf('x')] ?? 0, c.position[names.indexOf('y')] ?? 0];
        at = placeOf(images[z]!, pose(z), planes()[z]?.align, { x, y, zoom: c.zoom });
        const [x0, y0] = [v.size[2] / 2, v.size[1] / 2];
        const im = images[z]!;
        // the page opens an image at the middle of the stack: a smaller image has its own middle, and its own size on screen
        if (samePlace([x, y], [x0, y0]) && (im.w !== v.size[2] || im.h !== v.size[1])) {
          const [cx, cy] = apply(pose(z), [im.w / 2, im.h / 2]);
          at = {
            x: cx,
            y: cy,
            um: 1.05 * Math.max((im.w * im.um[0]) / Math.max(innerWidth, 300), (im.h * im.um[1]) / Math.max(innerHeight - 40, 300)),
          };
        }
      }
      mainOff ??= viewer.navigationState.changed.add(() => followed(active, viewer.navigationState, true));
      layout();
      told();
    },
    /** the page is about to build the viewer's state again (another pixel size); update() ends it */
    hold(): void {
      held = true;
    },
    /** the page changed what is known about the images: sections, stains, sizes */
    update(v: VolumeInfo = info!): void {
      held = false;
      if (!info) return;
      if (v.shape !== 'sections' || v.size[0] < 2) return leave();
      const f = Math.min(...stackImages(v)[0]!.um) / Math.min(...images[0]!.um);
      const same = ownSizes() || v.planes?.some((p) => p.pixel !== undefined);
      info = v;
      images = stackImages(v);
      if (!same && f !== 1)
        for (const p of [at, ...views.flatMap((x) => (x.own ? [x.own] : []))]) [p.x, p.y, p.um] = [p.x * f, p.y * f, p.um * f];
      layout();
      told();
    },
    get on(): boolean {
      return !!info;
    },
    setCount,
    setActive,
    setLink,
    show,
    flip,
    align: aligner,
    alignKey,
    /** why the last thing asked for was not done, once */
    hint(): string {
      const h = hint;
      hint = '';
      return h;
    },
    setOutlines(on: boolean): void {
      outlines = on;
      draw();
      told();
    },
    /** Neuroglancer's own bars, put away again after the page changed its mode */
    chrome: () => info && chrome(true),
    info(): ViewsInfo {
      const z = align ? views[align.view]!.plane : 0;
      const al = planes()[z]?.align;
      const f = align?.way === 'points' ? fitNow() : null;
      const next = align && nextPoint(align.match);
      return {
        on: !!info,
        views: (info ? views : []).map((v, i) => ({
          ...v,
          name: name(v.plane),
          status: status(i)
            .map((s) => s.text)
            .join(', '),
        })),
        active,
        outlines,
        stains: info ? sameSection(placed_(), views[active]!.plane).length : 0,
        align: align && {
          view: align.view,
          on: align.on,
          way: align.way,
          where: [where(align.view), where(align.on)],
          points: [align.match.own.length, align.match.other.length],
          next: { ...next!, view: next!.side && (next!.side === 'own' ? align.view : align.on) },
          picked: align.picked && align.picked.k,
          asks: align.asks,
          sized: images[z]!.sized && images[views[align.on]!.plane]!.sized,
          stretch: align.stretch,
          fit: f && { rms: f.rms, worst: f.worst, mirror: f.mirror, scale: f.scale },
          together: laidTogether(aligns(), z, views[align.on]!.plane),
          turn: partsOf(al?.m).turn,
          mirror: partsOf(al?.m).mirror,
          canUndo: undo.length > align.before.undo || (align.way === 'points' && align.steps.length > 0),
        },
      };
    },
    /** for a link or a project file; undefined: nothing but one view, which the viewer's own place describes */
    arrangement(): Arrangement | undefined {
      if (!info) return undefined;
      return {
        views: views.map((v) => ({ plane: v.plane, ...(v.own ? { own: { ...v.own } } : {}) })),
        at: { ...at },
        active,
        ...(outlines ? {} : { outlines: false }),
      };
    },
    /** called after every change that the page's own controls show, and after a change of an alignment */
    onChange(cb: () => void, aligned: () => void): void {
      told = cb;
      alignedNow = aligned;
    },
    /** for tests: where a pixel of the image in view `i` is on this page */
    clientOf(i: number, p: XY): [number, number] | null {
      const s = info && !stale() ? screen(i) : null;
      if (!s) return null;
      const [x, y] = apply(compose(s.to, pose(views[i]!.plane)), p);
      return [s.r.left + x, s.r.top + y];
    },
    /** for tests: where the placed points are, in pixels of their images */
    match: (): Match | null => align && align.match,
    /** for tests: the image of view `i` is there whole */
    imageReady: (i: number): boolean => !stale() && !!panels[i] && imageReady(panels[i]!.panel.sliceView, isImage),
    aheadReady: (): number[] => ahead.filter((a) => a.view.ready()).map((a) => a.plane),
  };
  return api;
}
export type ViewsApi = ReturnType<typeof installViews>;
