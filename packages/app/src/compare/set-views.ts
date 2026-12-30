// The views of a view set (view-set.ts, issue #306) for images that share one space, as the stains of a slab do: runs in the Neuroglancer
// page. Each view is a layer group with its own images; Neuroglancer keeps place and zoom of the linked ones together. The images in the
// views are layers of their own, made from the person's (ViewerCore.viewLayers): a stain alone as it is set, and beside others in a color,
// which it always has there. So the person's layers, links, exports and what models read stay as they are.
import {
  cameraOf,
  colorLook,
  grayAuto,
  type Auto,
  type ColorLook,
  imageReady,
  lookFrom,
  pixelsIn,
  slicePanels,
  type Camera,
  type LayerSpec,
  type NavigationLike,
  type SlicePanelLike,
  type ViewerCore,
  type VolumeInfo,
} from '@allineate/core';
import { autoWindow, CHANNEL_SHADER, channelControls, channelFromLayer, isWhite, paletteColor, type ChannelDisplay } from '../channels.js';
import { isResultLayer, isTraceLayer as isLabel, type LayerLike } from '../modes/state.js';
import { MAX_VIEWS, scaleBar, type Place } from './arrangement.js';
import { changedLook, photoAuto, pictureKind, pictureLook, pictureTrack, withLook, type Look, type PictureKind } from './picture-look.js';
import { closeMenu, openMenu, type MenuRow } from './popup.js';
import type { Beside } from './slab-mri.js';
import {
  ALL,
  bestGrid,
  isImage,
  isNear,
  LABELS,
  nextImage,
  otherIn,
  resultOver,
  sameImages,
  stainRole,
  stainsIn,
  viewText,
  type Has,
  type Other,
  type Role,
  type SetLayout,
  type SetView,
  type ViewSet,
} from './view-set.js';
import { HEAD } from './views.js';

/** a stain of the sample and the person's layer that shows it */
export interface StainLayer {
  stain: string;
  layer: string;
  /** its color beside others, until one is given to it */
  color?: string;
}
export interface SetInfo {
  on: boolean;
  set: ViewSet | null;
  /** the views on screen: all of them, or one */
  seen: number[];
  /** one view of several is shown: enlarged by hand, or because there is no room for more */
  single: 'enlarged' | 'room' | null;
  linked: boolean;
  /** a view is on its way to another image */
  loading: boolean;
}
/** the picture in the view that a person chose, as the panel shows its settings */
export interface ViewPicture {
  role: Role;
  /** as the view names it */
  name: string;
  /** null: it is not there yet */
  kind: PictureKind | null;
  look: Look;
  /** how it opened */
  opened: Look;
  /** the ends of the sliders of the two points */
  track: [number, number];
}
/** a stain as the chosen view shows it */
export interface ViewStain {
  layer: string;
  stain: string;
  shown: boolean;
  color: string;
  fire: boolean;
  /** the view has a range of its own for it, measured where several are combined */
  range?: Range;
}
/** brightness range of a stain (as the channel shader has it) */
export type Range = Pick<ChannelDisplay, 'lo' | 'hi' | 'gamma'>;
export interface SetViewsOptions {
  core: ViewerCore;
  /** a shape is drawn or dragged: then no view may show another image; the person is told why, unless the page only looks */
  drawing(look?: boolean): boolean;
  /** a press draws now: a tool is chosen, and the press does not move the image (Space, the middle button). Tools work in the views of stains only */
  tool?(): boolean;
  /** the picture beside the stains is open: a person can draw on it from now on (`drawOn` of Beside) */
  opened?(b: Beside): void;
  /** what is drawn over it (fill and outlines); null: one cannot draw on it */
  shapesOn?(b: Beside): LayerSpec[] | null;
  /** the device had no more memory: that is why a picture does not come, not the archive */
  short?(): boolean;
}

interface Progress {
  numVisibleChunksNeeded: number;
  numVisibleChunksAvailable: number;
}
/** a flip keeps the image before on screen until the next one is loaded, for this long at most; it says so after a moment */
const WAIT = 30_000;
const SAY = 250;
/** after this long without a part of a picture beside the stains, the page says that the archive does not answer */
const LONG = 15_000;
/** until the stains have come, a picture that says how fine it wants to be is this coarse: the stains are what one waits for (issue #473) */
const ROUGH = 3.5;
/** but not for longer than this */
const ROUGH_FOR = 30_000;
/** a press with a drawing tool in a picture beside the stains: the view says for so long where one can draw */
const ANSWER = 2500;
/** below this width of an image, one view is shown at a time */
const NARROW = 330;
/** what decides the layers of a view */
type Drawn = Pick<SetView, 'show' | 'color'>;
/** outlines on a picture beside the stains, as links keep them (packages/app/site/trace-ui.js) */
const BESIDE = 'trace outlines: ';
const alone = (stain: string) => `view: ${stain}`;
const inColor = (stain: string) => `view: ${stain} in color`;
const other = (role: string) => `view: ${role}, no stain`;

export function installSetViews(o: SetViewsOptions) {
  const { core, short } = o;
  const viewer = core.viewer as unknown as {
    display: { panels: Iterable<unknown> };
    navigationState: NavigationLike;
    layout: { restoreState(x: unknown): void; toJSON(): unknown };
    uiControlVisibilityState?: Record<string, { value: boolean | undefined }>;
    showScaleBar?: { value: boolean };
    showAxisLines?: { value: boolean };
    layerSpecification: { subsets?: Iterable<{ layerManager: unknown }> };
    state: { changed: { add(cb: () => void): unknown } };
  };
  let stains: StainLayer[] = [];
  /** pictures that are no stains, each in a view of its own */
  let beside: Beside[] = [];
  /** a person has read what they have to know before such a picture is shown */
  const known = new Set<string>();
  let set: ViewSet | null = null;
  let told: () => void = () => {};
  let answers: (ms: number) => void = () => {};
  /** a view keeps showing the image before until the next one is there */
  let going: { view: number; from: Drawn; slow: boolean } | null = null;
  /** since when the pictures beside the stains are coarse, while the stains load; 0: no longer */
  let rough = 0;
  /** what the page had before the views */
  let was: { layout: unknown; bar: boolean | undefined; scale: boolean | undefined; lines: boolean | undefined } | null = null;
  /** the color of each stain beside others, and alone; empty: gray, or fire */
  let colors: { stain: string; color: string; own: string }[] = [];
  /** the brightness range of each stain where several are combined; until it is known, that of the person's layer */
  let ranges = new Map<string, Range>();
  /** stains whose range a person set: it holds in every view */
  let owned = new Set<string>();
  /** stains that a person made gray: they are gray beside others too */
  let grays = new Set<string>();
  let match: ((stains: string[]) => void) | null = null;
  /** the sample (um) */
  let size = { width: 1, height: 1 };
  /** Explore: a double-click enlarges a view, and each view may look at a place of its own. Not in Annotate, where one draws */
  let quick = false;
  let enlarged: number | null = null;
  const has = (): Has => ({ stains: stains.map((s) => s.stain), others: roles((r) => !isNear(r)) as Other[], near: roles(isNear) });
  const roles = (of: (r: Role) => boolean) => beside.map((b) => b.role).filter(of);
  const besideIn = (show: readonly Role[]) => beside.find((b) => b.role === otherIn(show, has()));
  /** what a view shows, by its name: another slab has one of its own */
  /** the name over a view: the one of the picture, or the word for its reference */
  const titleOf = (b?: Beside | null) => b?.name ?? b?.called?.replace(/^./, (c) => c.toUpperCase());
  const nameOf = (show: readonly Role[]) => titleOf(besideIn(show)) ?? viewText(show);
  const theName = (show: readonly Role[]) =>
    isNear(besideIn(show)?.role ?? '') && besideIn(show)?.name ? `Slab ${besideIn(show)!.name}` : `The ${nameOf(show)}`;
  const shortName = (show: readonly Role[]) => {
    const name = besideIn(show) ? nameOf(show) : stainsIn(show, has()).join(' + ');
    return name.charAt(0).toUpperCase() + name.slice(1);
  };
  /** the view waits for a person to read something */
  const asks = (show: readonly Role[]) => {
    const b = besideIn(show);
    return b?.ask && !known.has(b.ask) ? b.ask : '';
  };

  /** there is no room for several views */
  function tight(): boolean {
    if (!set || set.views.length < 2) return false;
    if (set.layout === 'single') return true;
    return !set.layout && grid().width < NARROW;
  }
  /** the part of the page that the views have (the panel of a layer can stand beside them) */
  let area = { width: innerWidth, height: innerHeight };
  function measure(): void {
    const all = slicePanels(viewer).map((p) => p.element.getBoundingClientRect());
    if (!all.length || all.some((r) => !r.width)) return;
    const from = (k: 'left' | 'top') => Math.min(...all.map((r) => r[k]));
    const to = (k: 'right' | 'bottom') => Math.max(...all.map((r) => r[k]));
    area = { width: to('right') - from('left'), height: to('bottom') - from('top') + (panels.length ? HEAD : 0) };
  }
  const grid = () => bestGrid(set!.views.length, area.width, area.height, size.width / size.height, set!.layout ?? 'auto', HEAD);
  /** the views on screen */
  function seen(): number[] {
    if (!set) return [];
    return enlarged !== null || tight() ? [set.active] : set.views.map((_, i) => i);
  }
  /** shapes on a picture beside the stains; null: it cannot be drawn on */
  const shapesOn = (b: Beside | undefined) => (b?.drawOn && b.layer && !asks([b.role]) ? (o.shapesOn?.(b) ?? null) : null);
  /** the shapes over each picture, as they were made last */
  let shapes = new Map<Role, string[]>();
  /** the layers a view draws */
  function namesOf(v: Drawn): string[] {
    const b = besideIn(v.show);
    if (b) return asks(v.show) ? [] : [other(b.role)];
    const of = stainsIn(v.show, has());
    return of.length === 1 && !v.color ? [alone(of[0]!)] : of.map(inColor);
  }

  // ------------------------------------------------------------ the images in the views
  /** a stain beside others: in the color it has, else in the one it gets there */
  function lookBeside(l: LayerSpec, i: number): Pick<ChannelDisplay, 'color' | 'lut'> {
    const { kind, color, lut } = channelFromLayer(l);
    const own = kind === 'channel' && (!isWhite({ color, lut }) || grays.has(stains[i]!.stain));
    return own ? { color, lut } : { color: stains[i]!.color ?? paletteColor(i), lut: 'color' };
  }
  /** a link from before #549 has a stain alone in gray, whatever its color is */
  const grayAlone = (stain: string) => !!set?.views.some((v) => v.color === false && stainsIn(v.show, has()).join() === stain);
  /** a stain alone: in the color that was given to it, or gray */
  function lookAlone(l: LayerSpec, i: number): Pick<ChannelDisplay, 'color' | 'lut'> {
    const { color, lut } = channelFromLayer(l);
    return grayAlone(stains[i]!.stain) ? { color: '#ffffff', lut: 'color' } : { color, lut };
  }
  const nameColor = (c: Pick<ChannelDisplay, 'color' | 'lut'>) => (c.lut === 'fire' || isWhite(c) ? '' : c.color);
  const measured = (stain: string) => (owned.has(stain) ? undefined : ranges.get(stain));
  function make(list: readonly LayerSpec[]): LayerSpec[] {
    const on = new Set([...seen().map((i): Drawn => set!.views[i]!), ...(going ? [going.from] : [])].flatMap(namesOf));
    const out: LayerSpec[] = [];
    shapes = new Map();
    const found = stains.flatMap((s, i) => {
      const l = list.find((x) => x.name === s.layer);
      return l ? [{ s, i, l }] : [];
    });
    colors = found.map(({ s, i, l }) => ({ stain: s.stain, color: nameColor(lookBeside(l, i)), own: nameColor(lookAlone(l, i)) }));
    const base = (l: LayerSpec) => ({ type: 'image', source: l.source });
    const hidden = (name: string) => (on.has(name) ? {} : { visible: false });
    for (const { s, i, l } of found) {
      const c = channelFromLayer(l);
      const look =
        c.kind === 'channel'
          ? { shader: CHANNEL_SHADER, shaderControls: channelControls({ ...c, ...lookAlone(l, i) }) }
          : { shader: l.shader, shaderControls: l.shaderControls ?? {} };
      out.push({ ...base(l), ...look, name: alone(s.stain), opacity: 1, blend: 'default', ...hidden(alone(s.stain)) } as LayerSpec);
    }
    for (const { s, i, l } of found) {
      const c = { ...channelFromLayer(l), ...measured(s.stain), ...lookBeside(l, i) };
      out.push({
        ...base(l),
        name: inColor(s.stain),
        shader: CHANNEL_SHADER,
        shaderControls: channelControls(c),
        opacity: 1,
        blend: 'additive',
        ...hidden(inColor(s.stain)),
      } as LayerSpec);
    }
    // not there before a view shows it: a hidden layer reads its description
    for (const b of beside)
      if (on.has(other(b.role))) {
        if (b.layer)
          out.push({
            ...withLook(b.layer, set!.looks?.[b.role]),
            ...(rough && fine(b) ? { crossSectionRenderScale: ROUGH } : {}),
            name: other(b.role),
          });
        else bringIn(b);
        opens(b);
        const drawn = shapesOn(b) ?? [];
        shapes.set(
          b.role,
          drawn.map((l) => l.name),
        );
        out.push(...drawn);
      }
    return out;
  }
  /** how fine a picture beside the stains wants to be, if it says so */
  const fine = (b: Beside) => (b.layer as { crossSectionRenderScale?: number } | undefined)?.crossSectionRenderScale;
  /** the stains have come: the pictures beside them get as fine as they want to be, in place */
  function refine(): void {
    if (!set || !rough) return;
    const waits = seen().some((i) => stainsIn(set!.views[i]!.show, has()).length && !ready(i));
    if (waits && performance.now() - rough < ROUGH_FOR) return;
    rough = 0;
    for (const b of beside) {
      const l = core.viewer.layerManager.managedLayers.find((q) => q.name === other(b.role)) as unknown as
        { layer?: { sliceViewRenderScaleTarget?: { value: number } } | null } | undefined;
      const target = l?.layer?.sliceViewRenderScaleTarget;
      if (target && fine(b)) target.value = fine(b)!;
    }
  }
  const open = new WeakSet<Beside>();
  /** says once that a view shows the picture, and that a person can draw on it; not while the layers are being made */
  function opens(b: Beside): void {
    if (!b.layer || !b.drawOn || open.has(b)) return;
    open.add(b);
    setTimeout(() => o.opened?.(b), 0);
  }
  /** makes the layer of a picture that is opened when a view first shows it */
  function bringIn(b: Beside): void {
    const { load } = b;
    if (!load) return;
    delete b.load;
    const now = () => set && beside.includes(b) && changed();
    load().then(
      (l) => {
        b.layer = l;
        now();
      },
      (e: unknown) => {
        // the page around this frame makes errors of its own kind
        b.text = `The ${b.called ?? viewText([b.role])} cannot be shown: ${(e as Error | null)?.message ?? String(e)}.`;
        b.lost = true;
        now();
      },
    );
  }
  /** labels, results and shapes that view `i` draws over its image; another sample has none of them */
  function drawnIn(i: number, l: LayerLike): boolean {
    const v = set!.views[i]!;
    if (l.name.startsWith(BESIDE)) return false; // made anew over its picture (shapes)
    if (v.show.some(isNear)) return false;
    if (isLabel(l) && besideIn(v.show)) return false; // the shapes of the stains are dashed there (packages/app/site/trace-ui.js, #461)
    if (!v.over || (!isResultLayer(l) && !isLabel(l))) return true;
    if (isLabel(l) && !quick) return true; // in Annotate one sees what one draws, in every view
    return v.over.includes(isLabel(l) ? LABELS : resultOver(l.name));
  }
  const hides = (list: readonly LayerSpec[]) =>
    set ? list.filter((l) => l.type !== 'image' && !seen().some((i) => drawnIn(i, l))).map((l) => l.name) : [];
  function groups(all: readonly LayerSpec[]): string[][] {
    const names = all.map((l) => l.name);
    const mine = new Set([
      ...stains.flatMap((s) => [alone(s.stain), inColor(s.stain)]),
      ...beside.map((b) => other(b.role)),
      ...[...shapes.values()].flat(),
    ]);
    const own = all.filter((l) => !mine.has(l.name));
    const images = new Set(all.filter((l) => l.type === 'image').map((l) => l.name));
    const used = new Set<string>();
    const out = seen().map((i) => {
      const next = namesOf(set!.views[i]!);
      const from = going?.view === i ? namesOf(going.from) : [];
      // one image alone covers what is below it, so the one before lies on top until the next is loaded; where stains are combined one
      // sees through them, so they lie below
      const here = [...new Set(from.length === 1 ? [...next, ...from] : [...from, ...next])].filter((n) => names.includes(n));
      for (const n of here) used.add(n);
      const b = besideIn(set!.views[i]!.show);
      const over = set!.views[i]!.over;
      const drawn = b && (!quick || !over || over.includes(LABELS)) ? (shapes.get(b.role) ?? []).filter((n) => names.includes(n)) : [];
      for (const n of drawn) used.add(n);
      return [...here, ...drawn, ...own.filter((l) => l.type !== 'image' && drawnIn(i, l)).map((l) => l.name)];
    });
    // layers that no view shows are hidden, and stand in the first group: Neuroglancer drops a layer without one
    const no = new Set(hides(own));
    out[0]?.unshift(...names.filter((n) => no.has(n) || ((images.has(n) || mine.has(n)) && !used.has(n))));
    // Neuroglancer closes a view without a layer: one that waits for its picture holds an image that is hidden meanwhile
    const idle = own.find((l) => images.has(l.name))?.name;
    for (const g of out) if (!g.length && idle) g.push(idle);
    return out;
  }

  // ------------------------------------------------------------ the layout
  let panels: { panel: SlicePanelLike; nav: NavigationLike }[] = [];
  const stale = () => {
    const now = new Set([...viewer.display.panels]);
    return panels.length !== seen().length || panels.some((p) => !now.has(p.panel));
  };
  /**
   * The panel of each view, in the order of the views. By its layers, not by where it stands: a new panel has no place on the page yet, and
   * a name over the wrong image would be worse than none.
   */
  function panelsNow(): SlicePanelLike[] {
    const all = slicePanels(viewer);
    return [...(viewer.layerSpecification.subsets ?? [])].flatMap((s) => {
      const p = all.find((q) => (q.sliceView as unknown as { layerManager: unknown }).layerManager === s.layerManager);
      return p ? [p] : [];
    });
  }
  /** rows and columns on screen: what the layout was made for */
  let laid = '';
  /** a picture that lies at an angle to the image, not another image of the same plane */
  const cutAt = (v: SetView) => !!besideIn(v.show) && !isImage(besideIn(v.show)!.role);
  const layoutKey = () => {
    const g = seen().length > 1 ? grid() : { columns: 1, rows: 1 };
    return JSON.stringify([
      g.columns,
      g.rows,
      seen().length,
      seen().map((i) => !!set?.views[i]?.own),
      flat() && seen().map((i) => cutAt(set!.views[i]!)),
    ]);
  };
  function layoutOf(): unknown {
    const list = core.layers();
    const g = groups([...list, ...make(list)]);
    const vs = seen().map((i, k) => ({
      type: 'viewer',
      layers: g[k],
      layout: 'xy',
      // a picture that lies at an angle to a flat image is cut only where all three axes are on screen
      ...(cutAt(set!.views[i]!) && flat() ? { displayDimensions: { link: 'unlinked', value: ['x', 'y', 'z'] } } : {}),
      ...(set!.views[i]!.own ? { position: { link: 'unlinked' }, crossSectionScale: { link: 'unlinked' } } : {}),
    }));
    if (vs.length === 1) return vs[0];
    const { columns, rows } = grid();
    const lines = Array.from({ length: rows }, (_, k) => vs.slice(k * columns, (k + 1) * columns));
    const line = (l: unknown[]) => (l.length === 1 ? l[0] : { type: 'row', children: l });
    return rows === 1 ? line(lines[0]!) : { type: 'column', children: lines.map(line) };
  }
  /** micrometers of one step of x, y and z */
  function steps(): { x: number; y: number; z: number; least: number } | null {
    const cs = core.viewer.coordinateSpace?.value;
    const [x, y, z] = ['x', 'y', 'z'].map((k) => {
      const i = cs?.names.indexOf(k) ?? -1;
      return i >= 0 && cs!.units?.[i] === 'm' ? cs!.scales![i]! * 1e6 : NaN;
    }) as [number, number, number];
    if (!(x > 0 && y > 0)) return null;
    // Neuroglancer's zoom counts its smallest step; the planes of one image have no size along z, and are not on screen as an axis
    return z > 0 ? { x, y, z, least: Math.min(x, y, z) } : { x, y, z: 1, least: Math.min(x, y) };
  }
  /** the planes of the image have no size along z */
  const flat = () => {
    const cs = core.viewer.coordinateSpace?.value;
    return cs?.units?.[cs.names.indexOf('z')] === '';
  };
  function cameraAt(p: Place): Camera | null {
    const sp = steps();
    const main = cameraOf(viewer.navigationState);
    if (!main || !sp) return null;
    const at: Record<string, number | undefined> = { x: p.x / sp.x, y: p.y / sp.y, z: p.z === undefined ? undefined : p.z / sp.z };
    return { ...main, position: core.dimensionNames().map((k, i) => at[k] ?? main.position[i]!), zoom: p.um / sp.least };
  }
  /** where the view in panel `k` looks */
  function whereIs(k: number): Place | undefined {
    const c = panels[k] && cameraOf(panels[k]!.nav);
    const sp = steps();
    if (!c || !sp) return undefined;
    const at = (d: 'x' | 'y' | 'z') => c.position[core.dimensionNames().indexOf(d)]! * sp[d];
    return { x: at('x'), y: at('y'), um: c.zoom * sp.least, z: at('z') };
  }
  let laidAt = 0;
  /** the whole sample was on screen before the layout changed: then it is after */
  let fits = false;
  function whole(): boolean {
    const e = slicePanels(viewer)[0]?.element;
    const um = viewer.navigationState.zoomFactor.value * (steps()?.least ?? 0);
    return !!e && um > 0 && e.clientWidth * um > 0.9 * size.width && e.clientHeight * um > 0.9 * size.height;
  }
  function fit(): void {
    const e = slicePanels(viewer)[0]?.element;
    const sp = steps();
    if (!fits || !e || !sp || !e.clientWidth || !e.clientHeight) return;
    fits = false;
    viewer.navigationState.zoomFactor.value = (1.05 * Math.max(size.width / e.clientWidth, size.height / e.clientHeight)) / sp.least;
  }
  function layout(): void {
    fits ||= whole();
    laid = layoutKey();
    viewer.layout.restoreState(layoutOf());
    panels = [];
    pressed.clear(); // a finger on a panel that is gone is not heard of again
    laidAt = performance.now();
    settle();
  }
  function settle(): void {
    if (!set || !stale()) return;
    const found = panelsNow();
    if (found.length === seen().length && found.every((p) => p.element.clientWidth > 0)) {
      panels = found.map((panel) => ({ panel, nav: panel.sliceView.navigationState }));
      seen().forEach((i, k) => {
        const own = set!.views[i]!.own;
        const c = own && cameraAt(own);
        if (c) lookFrom(panels[k]!.nav, c);
      });
      fit();
      draw();
    } else if (performance.now() - laidAt < 1000) requestAnimationFrame(settle);
    else layout(); // someone else changed the layout
  }
  function chrome(on: boolean): void {
    const ui = viewer.uiControlVisibilityState?.showLayerPanel;
    document.body.classList.toggle('hwv-on', on);
    document.body.classList.toggle('hwv-many', on);
    if (ui) ui.value = on ? false : was?.bar;
    if (viewer.showScaleBar) viewer.showScaleBar.value = on ? false : (was?.scale ?? true); // each view has the bar of this module
    if (viewer.showAxisLines) viewer.showAxisLines.value = on ? false : (was?.lines ?? true); // they would cover the images
  }

  // ------------------------------------------------------------ what a person does
  /** `um`: width and height of the sample */
  function start(of: readonly StainLayer[], next: ViewSet, um: { width: number; height: number }, others: readonly Beside[] = []): void {
    const first = !set;
    stains = [...of];
    beside = [...others];
    ranges = new Map();
    owned = new Set();
    grays = new Set();
    size = um;
    panels = [];
    measure();
    going = null;
    enlarged = null;
    set = structuredClone(next);
    rough = performance.now();
    if (!quick) together(set);
    if (first)
      was = {
        layout: viewer.layout.toJSON(),
        bar: viewer.uiControlVisibilityState?.showLayerPanel?.value,
        scale: viewer.showScaleBar?.value,
        lines: viewer.showAxisLines?.value,
      };
    core.viewLayers = { make, groups, hides };
    core.refreshViews();
    layout();
    chrome(true);
    told();
  }
  function stop(): void {
    if (!set) return;
    keepPlaces();
    fits = whole();
    const old = slicePanels(viewer);
    const plain = typeof was?.layout === 'string' ? was.layout : 'xy';
    set = null;
    going = null;
    enlarged = null;
    closeMenu();
    panels = [];
    viewer.layout.restoreState(plain); // one group of all layers again, then the ones of the views go
    core.viewLayers = null;
    core.refreshViews();
    chrome(false);
    const before = new Set<unknown>(old);
    const late = performance.now() + 1000;
    const again = () => {
      if (set || !fits || performance.now() > late) return;
      const p = slicePanels(viewer)[0];
      if (p && !before.has(p) && p.element.clientWidth) fit();
      else requestAnimationFrame(again);
    };
    again();
    was = null;
    draw();
    told();
  }
  function keepPlaces(): void {
    if (!set || panels.length !== seen().length || stale()) return;
    seen().forEach((i, k) => {
      const v = set!.views[i]!;
      if (v.own) v.own = whereIs(k) ?? v.own;
    });
  }
  /** the views changed: the layers, the grid, and what is written over them */
  function changed(): void {
    if (!inUse()) measure();
    core.refreshViews();
    if (layoutKey() !== laid) layout();
    draw();
    told();
  }
  function setActive(i: number): void {
    if (!set || i === set.active || !set.views[i]) return;
    const one = seen().length === 1 && set.views.length > 1;
    if (one) keepPlaces();
    const from = set.views[set.active]!;
    set.active = i;
    if (enlarged !== null) enlarged = i;
    if (one) {
      const own = set.views[i]!.own;
      const c = own && panels[0] ? cameraAt(own) : null;
      if (c) lookFrom(panels[0]!.nav, c);
      return void arrive(i, from);
    }
    draw();
    told();
  }
  /** shows other images in view `i`; the ones before stay until these are loaded */
  async function show(i: number, next: readonly Role[]): Promise<void> {
    const v = set?.views[i];
    if (!set || !v || sameImages(v.show, next) || !(stainsIn(next, has()).length || besideIn(next)) || o.drawing()) return;
    const before = { ...v };
    if (stainsIn(v.show, has()).length > 1) v.color = true; // a stain that is alone next keeps the color it had here
    v.show = [...next];
    if (set.set !== 'flip' || next.length > 1 || next[0] === ALL) set.changed = true;
    if (seen().includes(i)) await arrive(i, before);
    else changed();
  }
  async function arrive(i: number, before: Drawn): Promise<void> {
    const mine: NonNullable<typeof going> = (going = { view: i, from: before, slow: false });
    changed();
    const from = performance.now();
    while (going === mine && performance.now() - from < WAIT && !ready(i)) {
      await new Promise((r) => requestAnimationFrame(r));
      if (!mine.slow && performance.now() - from > SAY) {
        mine.slow = true;
        draw();
      }
    }
    if (going !== mine) return; // another step came meanwhile
    going = null;
    if (set) changed();
  }
  /** what suits another image of the piece: the rule of every color image (core color.ts). `part`: its pixels in view; null: all of it */
  async function imageLook(file: VolumeInfo, role: Role, part: number[][] | null): Promise<ColorLook | null> {
    const l = core.viewer.layerManager.managedLayers.find((q) => q.name === other(role));
    const axes = file.zarr?.map((z) => z.axes);
    if (!l || !axes) return null;
    const all = await pixelsIn(l, axes, 0, file.channels.length, { x: [0, file.size[2]], y: [0, file.size[1]], z: 0 });
    const [data, n] = part ? [part.flat(), part[0]?.length ?? 0] : [all.data, all.n];
    return colorLook(data, n, /16/.test(file.dtype) ? 65535 : 255, set?.looks?.[role]?.gray ?? 0, all);
  }
  function ready(i: number, coarse = false): boolean {
    const p = panels[seen().indexOf(i)];
    if (!p || !set?.views[i]) return false;
    const names = new Set(namesOf(set.views[i]!));
    if (!names.size || besideIn(set.views[i]!.show)?.lost) return true; // it asks something first, or cannot be shown
    const { managedLayers } = core.viewer.layerManager as unknown as {
      managedLayers: { name: string; layer: { renderLayers: readonly unknown[] } | null }[];
    };
    const drawn = new Set(managedLayers.filter((m) => names.has(m.name)).flatMap((m) => m.layer?.renderLayers ?? []));
    return drawn.size > 0 && imageReady(p.panel.sliceView, (l) => drawn.has(l), coarse);
  }
  /** the person looks at stains in the colors that they have beside others */
  function colored(): boolean {
    const of = (v: SetView) => stainsIn(v.show, has()).length;
    const v = set && [set.views[set.active]!, ...set.views].find(of);
    return !!v && (of(v) > 1 || !!v.color);
  }
  /** the next image: of the view, or, where one view of several is on screen, the next view */
  async function flip(by: 1 | -1 = 1): Promise<void> {
    if (!set || o.drawing()) return;
    const n = set.views.length;
    if (n > 1 && seen().length === 1) return setActive((set.active + by + n) % n);
    const own = { ...has(), others: beside.filter((b) => !b.apart && !isNear(b.role)).map((b) => b.role) as Other[] };
    await show(set.active, nextImage(own, set.views[set.active]!.show, by));
  }
  /** `at`: the views from there on move up; left out: after the last one */
  function add(show_: readonly Role[], at = set?.views.length ?? 0): void {
    if (!set || set.views.length >= MAX_VIEWS || o.drawing()) return;
    enlarged = null;
    keepPlaces();
    going = null;
    set.views.splice(at, 0, { show: [...show_], ...(colored() ? { color: true } : {}) });
    set.active = at;
    set.changed = true;
    changed();
  }
  function remove(i: number): void {
    if (!set || set.views.length < 2 || !set.views[i] || o.drawing()) return;
    keepPlaces();
    going = null;
    enlarged = null;
    set.views.splice(i, 1);
    if (set.active >= i && set.active > 0) set.active--;
    set.changed = true;
    changed();
  }
  function enlarge(i: number | null): void {
    if (!set || set.views.length < 2 || o.drawing()) return;
    keepPlaces();
    going = null;
    if (i !== null && set.views[i]) set.active = i;
    enlarged = i;
    changed();
  }
  function setLayout(l: SetLayout): void {
    if (!set || o.drawing()) return;
    keepPlaces();
    enlarged = null;
    if (l === 'auto') delete set.layout;
    else set.layout = l;
    changed();
  }
  const linked = () => !set?.views.some((v) => v.own);
  /** the views move together, or each by itself */
  function setLinked(on: boolean): void {
    if (!set || on === linked() || o.drawing() || !(on || quick)) return;
    keepPlaces();
    if (on) together(set);
    else {
      const here = whereIs(0);
      for (const v of set.views) if (here) v.own = { ...here };
    }
    changed();
  }
  /** all views where the active one looks: the place of the page, which the tools, the models and the plane bar read, is on screen */
  function together(s: ViewSet): void {
    const own = s.views[s.active]?.own ?? s.views.find((v) => v.own)?.own;
    for (const v of s.views) delete v.own;
    const c = own && cameraAt(own);
    if (c) lookFrom(viewer.navigationState, c);
  }

  // ------------------------------------------------------------ over the views
  const el = (tag: string, className: string, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });
  interface Over {
    /** what the picture is and how sure its place is, or what to know before it is shown */
    what: HTMLElement;
    box: HTMLElement;
    head: HTMLElement;
    scale: HTMLElement;
    say: HTMLElement;
    cross: HTMLElement;
    key: string;
  }
  let over: Over[] = [];
  /** until then a view says that one can't draw in it */
  let noDraw = 0;
  let mouse: { view: number; x: number; y: number } | null = null;
  let frame = 0;
  const draw = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  };
  const drop = (h: Over) => (h.box.remove(), h.head.remove());
  const many = () => seen().length > 1;
  function makeOver(i: number): Over {
    const [box, head, scale, say, cross, what] = ['hwv', 'hwv-head', 'hwv-scale', 'hwv-none', 'hwv-cross', 'hwv-what'].map((c) =>
      el('div', c),
    ) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    box.append(cross, what, scale, say);
    head.addEventListener('mousedown', () => many() && setActive(seen()[i]!));
    document.body.append(box, head);
    return { box, head, scale, say, cross, what, key: '' };
  }
  const button = (text: string, label: string, onclick: (e: MouseEvent) => void) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text, title: label, onclick });
    b.setAttribute('aria-label', label);
    return b;
  };
  function larger(b: HTMLButtonElement): HTMLButtonElement {
    const NS = 'http://www.w3.org/2000/svg';
    const [svg, path] = [document.createElementNS(NS, 'svg'), document.createElementNS(NS, 'path')];
    for (const [k, v] of Object.entries({ viewBox: '0 0 14 14', width: 13, height: 13, fill: 'none', stroke: 'currentColor' }))
      svg.setAttribute(k, String(v));
    svg.setAttribute('style', 'position:static;width:13px;height:13px;vertical-align:-2px');
    path.setAttribute('d', 'M8 1h5v5M13 1L8 6M6 13H1V8M1 13l5-5');
    path.setAttribute('stroke-width', '1.6');
    svg.append(path);
    b.append(svg);
    return b;
  }
  /** what is drawn over an image, when it is not everything */
  const overText = (over: readonly string[]) =>
    over.length ? `with ${over.map((o) => (o === LABELS ? 'labels' : o.slice(7).replace(/^allineate /, ''))).join(', ')}` : 'image only';
  /** what view `v` draws over its image, as its name says it */
  const overOf = (v: { over?: string[] }) =>
    v.over && !quick && !v.over.includes(LABELS) && (core.layers() as LayerLike[]).some(isLabel) ? [LABELS, ...v.over] : v.over;
  const colorOf = (stain: string) => colors.find((c) => c.stain === stain)?.color || '#ffffff';
  /** what a view can show; a box adds a stain in color */
  function menu(at: HTMLElement, i: number): void {
    const now = () => stainsIn(set?.views[i]?.show ?? [], has());
    const pic = besideIn(set?.views[i]?.show ?? []);
    const roles = (l: string[]) =>
      has()
        .stains.filter((s) => l.includes(s))
        .map(stainRole);
    const rows: MenuRow[] = has().stains.map((s) => ({
      text: s,
      dot: colorOf(s),
      on: now().join() === s,
      onclick: () => void show(i, [stainRole(s)]),
      tick: {
        label: `Combine ${s}`,
        checked: now().includes(s),
        set: (on) => {
          const next = on ? [...now(), s] : now().filter((q) => q !== s);
          if (next.length) void show(i, roles(next));
          else closeMenu();
        },
      },
    }));
    if (has().stains.length > 1)
      rows.push({ text: 'All stains combined', on: now().length === has().stains.length, onclick: () => void show(i, [ALL]) });
    for (const b of beside) rows.push({ text: titleOf(b) ?? viewText([b.role]), on: b === pic, onclick: () => void show(i, [b.role]) });
    if (match && !pic) rows.push({ text: 'Match brightness to this place', onclick: () => (closeMenu(), match?.(now())) });
    if (!set?.views[i]?.show.some(isNear)) {
      const layers = core.layers() as LayerLike[];
      const over: [string, string][] = [
        ...(layers.some(isLabel) ? [[LABELS, 'Labels']] : []),
        ...layers.filter(isResultLayer).map((l) => [resultOver(l.name), l.name.replace(/^allineate /, '')]),
      ] as [string, string][];
      const drawn = () => set?.views[i]?.over ?? over.map(([k]) => k);
      const put = (next: string[]) => {
        const v = set?.views[i];
        if (!v) return;
        if (over.every(([k]) => next.includes(k))) delete v.over;
        else v.over = next;
        set!.changed = true;
        changed();
      };
      for (const [k, text] of over) {
        if (k === LABELS && !quick) continue; // always there in Annotate
        rows.push({
          text: `Over it: ${text}`,
          on: false,
          onclick: () => put([k]),
          tick: {
            label: `Draw ${text}`,
            checked: drawn().includes(k),
            set: (on) => put(on ? [...drawn(), k] : drawn().filter((q) => q !== k)),
          },
        });
      }
    }
    openMenu(at, 'This view shows', rows, pic?.trust ?? 'A name shows only that image. Boxes combine stains in color.');
  }
  function header(i: number, h: Over): void {
    const v = set!.views[i]!;
    const of = stainsIn(v.show, has());
    const alone = of[0] ?? nameOf(v.show);
    const own = colors.find((c) => c.stain === of[0])?.own;
    const letters =
      of.length > 1
        ? of.map((s) => ({ text: s, color: colorOf(s) }))
        : [{ text: alone, color: v.color && of[0] ? colorOf(of[0]) : (own ?? '') }];
    const n = set!.views.length;
    const one = seen().length === 1;
    const drawn = overOf(v);
    const over = drawn && overText(drawn);
    const key = JSON.stringify([i, letters, over, n, one, enlarged, tight()]);
    if (key === h.key) return;
    h.key = key;
    const pick = button('', 'What this view shows', () => menu(pick, i));
    pick.className = 'hwv-pick';
    pick.setAttribute('aria-haspopup', 'true');
    for (const l of letters) {
      const b = el('b', '', l.text);
      if (l.color) b.style.color = l.color;
      pick.append(b);
    }
    pick.append(over ? ` ${over} ▾` : ' ▾');
    const steps_ = one
      ? [button('‹', 'Image before (Shift+F)', () => void flip(-1)), button('›', 'Next image (F)', () => void flip(1))]
      : [];
    const size =
      n < 2 || (one && enlarged === null)
        ? []
        : [one ? button('All views', 'Back to all views', () => enlarge(null)) : larger(button('', 'Enlarge', () => enlarge(i)))];
    const gone = one ? [] : [button('×', 'Remove this view', () => remove(i))];
    h.head.replaceChildren(
      pick,
      ...(one && n > 1 ? [el('span', '', `${i + 1} of ${n}`)] : []),
      el('span', 'hwv-gap'),
      ...steps_,
      ...size,
      ...gone,
    );
  }
  function paint(): void {
    if (!set || stale()) {
      for (const h of over) drop(h);
      over = [];
      return;
    }
    const vis = seen();
    while (over.length > vis.length) drop(over.pop()!);
    while (over.length < vis.length) over.push(makeOver(over.length));
    const sp = steps();
    const unit = sp?.least ?? 0;
    over.forEach((h, k) => {
      const i = vis[k]!;
      const { panel, nav } = panels[k]!;
      const r = panel.element.getBoundingClientRect();
      h.box.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
      h.box.className = `hwv${many() ? ' many' : ''}${many() && i === set!.active ? ' active' : ''}`;
      h.head.style.cssText = `left:${r.left}px;top:${r.top - HEAD}px;width:${r.width}px`;
      header(i, h);
      const um = nav.zoomFactor.value * unit;
      h.scale.style.display = um > 0 ? '' : 'none';
      if (um > 0) {
        const b = scaleBar(um, 120);
        const bar = document.createElement('i');
        bar.style.width = `${b.px.toFixed(1)}px`;
        h.scale.replaceChildren(b.text, bar);
      }
      words(h, set!.views[i]!.show);
      const wait = (going?.slow && going.view === i) || empty(set!.views[i]!);
      const here = performance.now() < noDraw && i === set!.active && besideIn(set!.views[i]!.show);
      const lost = failed(set!.views[i]!.show);
      const slow = late(set!.views[i]!.show);
      const name = nameOf(set!.views[i]!.show);
      h.say.style.display = wait || here || lost || slow ? '' : 'none';
      h.say.textContent = here
        ? isNear(here.role)
          ? 'Draw in a view of the open sample'
          : isImage(here.role)
            ? `Draw in a view of ${stains[0]?.stain}, the open image`
            : 'Draw in a view of a stain'
        : lost ||
          (slow === 'long'
            ? `${theName(set!.views[i]!.show)} has not come yet: ${why()}. The page keeps asking.`
            : wait || slow
              ? loading(set!.views[i]!.show, name)
              : '');
      const at = sp && mouse && mouse.view !== k && panels[mouse.view] ? seenAt(mouse, k, sp) : null;
      h.cross.style.display = at ? '' : 'none';
      if (at) h.cross.style.transform = `translate(${at[0].toFixed(1)}px, ${at[1].toFixed(1)}px)`;
    });
  }
  /** what a view says until its image comes, with how much of a file is there */
  function loading(show_: readonly Role[], name: string): string {
    const b = besideIn(show_);
    if (!b?.part) return `Loading ${name}…`;
    const part = b.part();
    return `${theName(show_)} is loading…${part ? ` ${Math.floor(100 * part)} %` : ''}`;
  }
  function words(h: Over, show_: readonly Role[]): void {
    const b = besideIn(show_);
    const ask = asks(show_);
    const text = ask || b?.text || '';
    if (h.what.dataset.text === text) return;
    h.what.dataset.text = text;
    h.what.className = ask ? 'hwv-what ask' : 'hwv-what';
    h.what.style.display = text ? '' : 'none';
    const go = () => {
      known.add(ask);
      changed();
    };
    h.what.replaceChildren(text, ...(ask ? [button(`Show the ${viewText(show_)}`, `Show the ${viewText(show_)}`, go)] : []));
  }
  const why = () => (short?.() ? 'this device is short of memory' : 'the archive does not answer, or is slow');
  /** a picture beside the stains that cannot be read: why, for a person */
  function failed(show_: readonly Role[]): string {
    const b = besideIn(show_);
    if (!b) return '';
    const l = core.viewer.layerManager.managedLayers.find((q) => q.name === other(b.role)) as unknown as
      { layer?: { dataSources?: readonly { loadState?: { error?: unknown } }[] } | null } | undefined;
    return l?.layer?.dataSources?.some((d) => d.loadState?.error)
      ? `${theName(show_)} cannot be read now${short?.() ? ': this device is short of memory. Load the page again.' : '. Try again later.'}`
      : '';
  }
  /** a picture beside the stains that has not come: since when; the archive is asked again and again, without a word */
  const askedAt = new Map<string, number>();
  const parts = new Map<string, number>();
  function late(show_: readonly Role[]): 'soon' | 'long' | null {
    const b = besideIn(show_);
    if (!b || b.lost || asks(show_)) return null; // one that is lost says so in its text
    const l = core.viewer.layerManager.managedLayers.find((q) => q.name === other(b.role)) as unknown as
      { layer?: { renderLayers: readonly { layerChunkProgressInfo?: Progress }[] } | null } | undefined;
    const drawn = l?.layer?.renderLayers.length && !empty({ show: [...show_] });
    const part = b.part?.();
    if (drawn) askedAt.delete(b.role);
    else if (!askedAt.has(b.role) || (part !== undefined && part !== parts.get(b.role))) askedAt.set(b.role, performance.now()); // more of it came
    if (part !== undefined) parts.set(b.role, part);
    return drawn ? null : performance.now() - askedAt.get(b.role)! > LONG ? 'long' : 'soon';
  }
  /** no part of an image has come yet */
  function empty(v: Drawn): boolean {
    const names = new Set(namesOf(v));
    const b = besideIn(v.show);
    if (b && names.size && !b.layer) return !b.lost;
    const { managedLayers } = core.viewer.layerManager as unknown as {
      managedLayers: { name: string; layer: { renderLayers: readonly { layerChunkProgressInfo?: Progress }[] } | null }[];
    };
    const of = managedLayers
      .filter((m) => names.has(m.name))
      .flatMap((m) => m.layer?.renderLayers.map((r) => r.layerChunkProgressInfo) ?? []);
    const wanted = of.filter((q) => q?.numVisibleChunksNeeded);
    return wanted.length > 0 && wanted.every((q) => !q!.numVisibleChunksAvailable);
  }
  /**
   * What a layer holds in the part of it that view `k` shows, one list per color: at up to 40,000 places, from the parts that the viewer has.
   * The viewer knows the place of every picture, turned or cut, so this is the same for all of them.
   */
  function valuesIn(k: number, layer: string): number[][] {
    const c = panels[k] && cameraOf(panels[k]!.nav);
    const sp = steps();
    const l = core.viewer.layerManager.managedLayers.find((q) => q.name === layer) as unknown as
      { layer?: { renderLayers: readonly { getValueAt?(at: Float32Array): unknown }[] } | null } | undefined;
    const from = l?.layer?.renderLayers.find((r) => r.getValueAt);
    if (!c || !sp || !from) return [];
    const { clientWidth: w, clientHeight: h } = panels[k]!.panel.element;
    const [ix, iy] = ['x', 'y'].map((d) => core.dimensionNames().indexOf(d)) as [number, number];
    const px = c.zoom * sp.least;
    const step = Math.max(1, Math.sqrt((w * h) / 40_000));
    const out: number[][] = [];
    for (let y = step / 2; y < h; y += step)
      for (let x = step / 2; x < w; x += step) {
        const at = Float32Array.from(c.position);
        at[ix]! += ((x - w / 2) * px) / sp.x;
        at[iy]! += ((y - h / 2) * px) / sp.y;
        const v = from.getValueAt!(at);
        if (v === null || v === undefined) continue;
        (Array.isArray(v) || ArrayBuffer.isView(v) ? [...(v as unknown as Iterable<unknown>)] : [v]).forEach((q, i) =>
          (out[i] ??= []).push(Number(q)),
        );
      }
    return out;
  }
  /** where the place under the mouse is in another view, in pixels of its panel */
  function seenAt(m: NonNullable<typeof mouse>, i: number, sp: NonNullable<ReturnType<typeof steps>>): [number, number] | null {
    const [a, b] = [cameraOf(panels[m.view]!.nav), cameraOf(panels[i]!.nav)];
    if (!a || !b) return null;
    const [e, f] = [panels[m.view]!.panel.element, panels[i]!.panel.element];
    const names = core.dimensionNames();
    return (['x', 'y'] as const).map((k, d) => {
      const n = names.indexOf(k);
      const half = (q: HTMLElement) => (d ? q.clientHeight : q.clientWidth) / 2;
      const um = a.position[n]! * sp[k] + ((d ? m.y : m.x) - half(e)) * a.zoom * sp.least;
      return (um - b.position[n]! * sp[k]) / (b.zoom * sp.least) + half(f);
    }) as [number, number];
  }
  const pictureAt = (t: EventTarget | null) => {
    const k = set ? viewAt(t) : -1;
    return k < 0 ? undefined : besideIn(set!.views[seen()[k]!]!.show);
  };
  const viewAt = (t: EventTarget | null) => panels.findIndex((p) => p.panel.element.contains(t as Node | null));
  // A drag that moves the image goes on in the panel where it began. New panels in the middle of it would lose the rest of the drag, so
  // another grid waits until the button or the finger is up; the look twice a second makes it then. Until then the page is not measured
  // either: in a smaller area only one view can fit, and the views would be taken for old ones.
  const pressed = new Set<number>();
  addEventListener(
    'pointerdown',
    (e) => {
      if (e.isPrimary) pressed.clear(); // the lift of an earlier one was not heard
      if (set && viewAt(e.target) >= 0) pressed.add(e.pointerId);
    },
    true,
  );
  for (const t of ['pointerup', 'pointercancel'] as const) addEventListener(t, (e) => pressed.delete(e.pointerId), true);
  addEventListener('pointermove', (e) => e.buttons || pressed.delete(e.pointerId), true);
  const inUse = () => o.drawing(true) || pressed.size > 0;
  addEventListener(
    'mousemove',
    (e) => {
      if (!set || !many()) return;
      const i = viewAt(e.target);
      const r = i < 0 ? null : panels[i]!.panel.element.getBoundingClientRect();
      if (!r && !mouse) return;
      mouse = r ? { view: i, x: e.clientX - r.left, y: e.clientY - r.top } : null;
      draw();
    },
    true,
  );
  addEventListener(
    'mousedown',
    (e) => {
      const k = set ? viewAt(e.target) : -1;
      if (k < 0) return;
      if (many()) setActive(seen()[k]!);
      const b = besideIn(set!.views[seen()[k]!]!.show);
      if (e.button || !o.tool?.() || !b || shapesOn(b)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      noDraw = performance.now() + ANSWER;
      answers(ANSWER);
      draw();
      setTimeout(draw, ANSWER + 100);
    },
    true,
  );
  addEventListener(
    'dblclick',
    (e) => {
      const k = set && quick && set.views.length > 1 ? viewAt(e.target) : -1;
      if (k < 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (enlarged !== null) enlarge(null);
      else if (many()) enlarge(seen()[k]!);
    },
    true,
  );
  document.documentElement.addEventListener('mouseleave', () => {
    mouse = null;
    if (set) draw();
  });
  // the person changed how a stain looks, or moved: the views follow once that has ended
  let timer: ReturnType<typeof setTimeout> | undefined;
  viewer.state.changed.add(() => {
    if (!set) return;
    draw();
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!set) return;
      if (stale()) settle();
      core.refreshViews();
      draw();
    }, 120);
  });
  let sized: ReturnType<typeof setTimeout> | undefined;
  addEventListener('resize', () => {
    if (!set) return;
    draw();
    clearTimeout(sized);
    sized = setTimeout(() => {
      if (!set || inUse()) return; // the look twice a second does it afterwards
      keepPlaces();
      changed(); // the grid that draws the images largest can be another one now
    }, 200);
  });
  setInterval(() => {
    if (!set) return;
    refine();
    if (stale()) return settle();
    if (inUse()) return draw();
    measure();
    if (layoutKey() === laid) return draw();
    keepPlaces();
    changed(); // a panel beside the views was opened or closed
  }, 500);

  return {
    get on() {
      return !!set;
    },
    /** the set as a link or a project file keeps it */
    set(): ViewSet | null {
      keepPlaces();
      return structuredClone(set);
    },
    info: (): SetInfo => ({
      on: !!set,
      set,
      seen: seen(),
      single: !set || set.views.length < 2 || many() ? null : enlarged !== null ? 'enlarged' : 'room',
      linked: linked(),
      loading: !!going,
    }),
    /** the person's layer is on screen through a view of the set */
    shows(layer: string): boolean {
      const s = stains.find((q) => q.layer === layer);
      return !!s && seen().some((i) => stainsIn(set!.views[i]!.show, has()).includes(s.stain));
    },
    /** the mode has set the parts of the viewer that are shown; `free`: Explore, where no tool draws */
    chrome(free: boolean) {
      const other_ = quick !== free;
      quick = free;
      if (!set) return;
      // after the views, the viewer has what the mode on screen shows, not the one they began in: Annotate has a scale bar of its own, and no lines
      if (was) was = { ...was, bar: viewer.uiControlVisibilityState?.showLayerPanel?.value, scale: free, lines: free };
      chrome(true);
      if (!free) setLinked(true);
      if (other_ && set.views.some((v) => v.over)) changed(); // labels are in every view of Annotate
    },
    onChange(cb: () => void) {
      told = cb;
    },
    /** a view answers a press for `ms`: a note of the page that can lie over it steps back for so long */
    onAnswer(cb: (ms: number) => void) {
      answers = cb;
    },
    /** pictures that can stand beside the stains, known only after the set began; the other samples that the views show stay */
    offer(others: readonly Beside[]) {
      if (set) beside = [...others.filter((b) => !beside.some((q) => q.role === b.role)), ...beside];
      told();
    },
    /** in the view here no stain is drawn: a picture beside the stains, where shapes are not drawn or changed */
    noStain(target: EventTarget | null): boolean {
      return !!pictureAt(target);
    },
    /** the view here shows shapes: not one of another slab, and in Explore not one without labels */
    shapesIn(target: EventTarget | null): boolean {
      const k = set ? viewAt(target) : -1;
      const v = k < 0 ? null : set!.views[seen()[k]!]!;
      return !v || (!v.show.some(isNear) && (!quick || !v.over || v.over.includes(LABELS)));
    },
    /** the picture beside the stains that the view here shows, when a person can draw on it: as the page names it */
    imageIn(target: EventTarget | null): string | null {
      const b = pictureAt(target);
      return b && shapesOn(b) ? b.drawOn!.src.ids.join('+') : null;
    },
    start,
    /** one more picture that views can show */
    bring(b: Beside): void {
      beside = [...beside.filter((q) => q.role !== b.role), b];
    },
    /** other views in place of these, when a result or a label came: the page looks where it did. False: not now, someone draws */
    refit(next: ViewSet): boolean {
      if (!set || o.drawing()) return false;
      keepPlaces();
      going = null;
      enlarged = null;
      const here = linked() ? undefined : whereIs(0);
      const { looks } = set;
      set = { ...structuredClone(next), ...(looks ? { looks } : {}) };
      if (here) for (const v of set.views) v.own = { ...here };
      changed();
      return true;
    },
    stop,
    show,
    flip,
    add,
    remove,
    enlarge,
    setActive,
    setLayout,
    setLinked,
    /** what the menu of a view does for its stains: a range for the part of the image on screen (the ranges of a whole slab are too wide at cell level) */
    onMatch(cb: (stains: string[]) => void) {
      match = cb;
    },
    /** the picture that the chosen view shows; null: it shows stains */
    picture(): ViewPicture | null {
      const b = set && besideIn(set.views[set.active]!.show);
      if (!b) return null;
      const show_ = set!.views[set!.active]!.show;
      const name = nameOf(show_);
      const l = asks(show_) ? undefined : b.layer;
      const kind = l ? pictureKind(l) : null;
      if (!l || !kind) return { role: b.role, name, kind: null, look: {}, opened: {}, track: [0, 1] };
      const now = withLook(l, set!.looks?.[b.role]);
      return { role: b.role, name, kind, look: pictureLook(now), opened: pictureLook(l), track: pictureTrack(now) };
    },
    /** changes how a picture beside the stains is shown; null: as it opened. Gives all that is changed in it now */
    setLook(role: Role, change: Look | null): Look | undefined {
      const b = beside.find((q) => q.role === role);
      if (!set || !b?.layer) return undefined;
      const looks = { ...set.looks, [role]: changedLook(b.layer, set.looks?.[role], change) };
      if (!looks[role]) delete looks[role];
      if (Object.keys(looks).length) set.looks = looks;
      else delete set.looks;
      core.refreshViews();
      told();
      return looks[role];
    },
    /** another slab stands beside this one */
    slabs: (): boolean => !!set?.views.some((v) => v.show.some(isNear)),
    /** For Auto as an image opens: what stands alone in a view on screen, and is there at a coarse level.
     * Stains by their layers, pictures by their roles with what was changed in them. */
    lone(): { stains: string[]; pictures: { role: Role; look: Look | undefined }[] } {
      const out: { stains: string[]; pictures: { role: Role; look: Look | undefined }[] } = { stains: [], pictures: [] };
      if (this.slabs()) return out; // slabs beside each other open with the same range, so that one can compare how bright they are
      for (const i of set ? seen() : []) {
        const v = set!.views[i]!;
        const b = besideIn(v.show);
        const of = b ? [] : stainsIn(v.show, has());
        if (!(b ? b.layer && !asks(v.show) : of.length === 1 && !v.color) || !ready(i, true)) continue;
        if (b) out.pictures.push({ role: b.role, look: set!.looks?.[b.role] });
        else out.stains.push(...stains.filter((s) => s.stain === of[0]).map((s) => s.layer));
      }
      return out;
    },
    /**
     * Black and white point (and gamma) that suit a picture, from its part in a view that shows it, the chosen one first; null: nothing of it is
     * there. `whole`: as it opens, from all of another image of the piece
     */
    async autoLook(role: Role, whole = false): Promise<Auto | ColorLook | null> {
      const b = beside.find((q) => q.role === role);
      const shows = (i: number) => besideIn(set!.views[i]!.show) === b;
      const k = set ? seen().findIndex((i) => shows(i) && (i === set!.active || !shows(set!.active))) : -1;
      if (!b?.layer || k < 0) return null;
      const kind = pictureKind(b.layer);
      if (kind === 'color' && b.file) return imageLook(b.file, role, whole ? null : valuesIn(k, other(role)));
      const v = valuesIn(k, other(role));
      const n = v[0]?.length ?? 0;
      if (!n) return null;
      if (kind === 'color') {
        return photoAuto(v.flat(), n, set!.looks?.[role]?.gray ?? 0);
      }
      if (kind === 'stain') {
        const w = autoWindow(v[0]!.map((x) => Math.log(x + 1)));
        return w && { black: w.lo, white: w.hi, gamma: w.gamma, of: w.of };
      }
      return grayAuto(v[0]!, v[0]!);
    },
    /** the stains as the chosen view shows them; null: it shows another picture */
    stains(): ViewStain[] | null {
      if (!set || besideIn(set.views[set.active]!.show)) return null;
      const v = set.views[set.active]!;
      const on = stainsIn(v.show, has());
      const mixed = on.length > 1 || !!v.color;
      const list = core.layers();
      return stains.flatMap((s, i) => {
        const l = list.find((x) => x.name === s.layer);
        if (!l) return [];
        const range = mixed ? measured(s.stain) : undefined;
        const { color, lut } = (mixed ? lookBeside : lookAlone)(l, i);
        return [{ layer: s.layer, stain: s.stain, shown: on.includes(s.stain), color, fire: lut === 'fire', ...(range ? { range } : {}) }];
      });
    },
    /** the names of the views on screen, for a person who picks one */
    names: () => (set ? seen().map((i) => ({ view: i, name: shortName(set!.views[i]!.show) })) : []),
    /** the layers whose range a person set: where several are combined, too, it takes the place of the measured one; and those made gray */
    setOwned(ranged: readonly string[], gray: readonly string[]): void {
      const of = (layers: readonly string[]) => new Set(stains.filter((s) => layers.includes(s.layer)).map((s) => s.stain));
      const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((s) => b.has(s));
      const [r, g] = [of(ranged), of(gray)];
      if (same(r, owned) && same(g, grays)) return;
      owned = r;
      grays = g;
      if (set) core.refreshViews();
    },
    colored,
    /** a person gave a stain a color: a set from an old link, where a stain alone is gray, shows it from now on */
    recolored(): void {
      if (set) for (const v of set.views) if (v.color === false) delete v.color;
    },
    /** each stain gets its own brightness range where several are combined (at one range for all they look alike) */
    setRanges(next: Record<string, Range | null>) {
      for (const [k, v] of Object.entries(next)) if (v) ranges.set(k, v);
      if (set) core.refreshViews();
    },
  };
}
export type SetViewsApi = ReturnType<typeof installSetViews>;
