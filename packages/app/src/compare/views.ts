// Several images of a stack side by side (issue #280): runs in the Neuroglancer page, on its own viewer. Every view shows one image, all
// layers, and its own place; this module keeps the places together through the alignment of the images, marks the cursor, draws the shapes
// of other images as outlines, and loads the other stains of the section ahead. The images are never turned or changed: the view is.
import {
  AheadView,
  cameraOf,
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
} from '@hwseg/core';
import {
  apply,
  compose,
  fitEitherWay,
  invert,
  laidTogether,
  lay,
  letGo,
  mirrored,
  moved,
  poseOf,
  stackImages,
  turned,
  withAligns,
  type Fit,
  type Pose,
  type StackImage,
  type XY,
} from './align.js';
import { cameraFor, MAX_VIEWS, placeOf, readArrangement, scaleBar, type Arrangement, type Place, type ViewSpec } from './arrangement.js';
import { nextStain, pickViews, relation, RELATION_TEXT, sameSection, sectionsOf, stainsAhead, tellApart } from './together.js';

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
  /** the shapes drawn, by image (demo/trace-ui.js) */
  outlines(): readonly OutlineLike[];
  /** why an image cannot be shown */
  problem(plane: number): string | null;
  /** the images wanted now, the one worked on first; the others of its section last */
  wanted(planes: number[]): void;
  /** bytes of decoded images that may be kept */
  room: number;
}
interface AlignMode {
  /** which view's image is laid on that of which other view */
  view: number;
  on: number;
  way: 'move' | 'points';
  /** pairs of points: pixels of the image, pixels of the other */
  own: XY[];
  other: XY[];
  stretch: boolean;
}
export interface AlignInfo {
  view: number;
  on: number;
  way: 'move' | 'points';
  points: [own: number, other: number];
  stretch: boolean;
  fit: Pick<Fit, 'rms' | 'worst' | 'mirror' | 'scale'> | null;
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
const CSS = `
.hwv { position:fixed; overflow:hidden; pointer-events:none; z-index:20; box-sizing:border-box; }
.hwv.many { border:2px solid transparent; }
.hwv.many.active { border-color:#4da3ff; }
.hwv svg { position:absolute; inset:0; width:100%; height:100%; }
body.hwv-on :is(.neuroglancer-display-dimensions-widget, .neuroglancer-data-panel-layout-controls) { display:none !important; }
.hwv-head, .hwv-scale, .hwv-none { color:#eee; background:rgba(20,21,26,.86); font:12px/1.5 system-ui, sans-serif; }
.hwv-head { position:absolute; left:0; top:0; right:0; padding:4px 8px; pointer-events:auto; }
.hwv-head { display:flex; flex-wrap:wrap; gap:4px 8px; align-items:center; }
.hwv-head :is(select, button) { font:inherit; color:#eee; background:#2b2d35; border:1px solid #666; }
.hwv-head :is(select, button) { border-radius:5px; padding:1px 6px; max-width:100%; }
.hwv-head select { font-weight:600; }
.hwv-head button { cursor:pointer; }
.hwv-head :is(select, button):focus-visible { outline:2px solid #4da3ff; }
.hwv-head .warn { color:#ffc56b; }
.hwv-scale { position:absolute; left:10px; bottom:10px; padding:2px 8px 6px; font-size:13px; font-weight:600; text-align:center; }
.hwv-scale i { display:block; height:4px; background:#fff; }
.hwv-none { position:absolute; inset:0; margin:auto; width:fit-content; height:fit-content; max-width:80%; }
.hwv-none { padding:8px 14px; border-radius:8px; font-size:14px; }`;
/** a flip keeps the image before on screen until the next one is loaded, for this long at most; it says so after a moment */
const FLIP_WAIT = 8000;
const FLIP_SAY = 250;
/** views that load ahead start once the view has stood still for this long */
const AHEAD_AFTER = 120;
const AHEAD_MAX = 3;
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
    if (changed) {
      const same = wrote && samePlace([c.position[ix]!, c.position[iy]!], [wrote.position[ix]!, wrote.position[iy]!]);
      // the page goes to a place of another image (a shape of the list): in the view that shows it, when there is one
      const shown = page && !same ? views.findIndex((x) => x.plane === plane) : -1;
      if (shown >= 0) {
        dropAhead();
        active = shown;
        v = views[shown]!;
      } else v.plane = plane;
      if (align) stopAlign();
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
    const im = images[i]!;
    const zoom = placeNow(views[active]!).um / ((planes()[i]?.align?.scale ?? 1) * Math.min(...im.um));
    const pixels = (im.w * im.h) / 4 ** Math.max(0, Math.floor(Math.log2(zoom)));
    return (pixels * (info?.channels.length ?? 1) * (BYTES[info?.dtype ?? ''] ?? 4) * 4) / 3;
  };
  /** other stains of the section worth loading: as many as fit beside what is on screen */
  function ahead_(): number[] {
    const shown = new Set(views.map((v) => v.plane));
    let left = o.room - [...shown].reduce((t, i) => t + bytes(i), 0);
    const out: number[] = [];
    for (const i of stainsAhead(planes(), views[active]!.plane)) {
      if (shown.has(i)) continue;
      left -= bytes(i);
      if (left < 0 || out.length === AHEAD_MAX) break;
      out.push(i);
    }
    return out;
  }
  function wanted(): void {
    if (info) o.wanted([...new Set([views[active]!.plane, ...views.map((v) => v.plane), ...ahead.map((a) => a.plane)])]);
  }
  function lookAhead(plane: number): AheadView | null {
    const panel = panels[active]?.panel;
    const c = camera({ ...views[active]!, plane });
    if (!panel || !c) return null;
    let a = ahead.find((x) => x.plane === plane);
    if (!a) ahead.push((a = { plane, view: new AheadView(panel) }));
    a.view.look(c);
    return a.view;
  }
  function aheadSoon(): void {
    clearTimeout(aheadTimer);
    aheadTimer = setTimeout(() => {
      if (!info || stale()) return;
      const want = ahead_();
      if (going && !want.includes(going.plane)) want.push(going.plane);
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
    if (!info || !v || !images[plane]) return;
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
    if (!info || views[i] !== v) return;
    v.plane = plane;
    if (align) stopAlign();
    put();
    told();
  }
  function flip(by: 1 | -1 = 1): Promise<void> {
    if (!info) return Promise.resolve();
    const from = going && going.view === active ? going.plane : views[active]!.plane;
    return show(active, nextStain(planes(), from, by));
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
  /** from pixels of an image to pixels of the panel that shows view `i` */
  function screen(i: number): { to: Pose; r: DOMRect } | null {
    const p = panels[i];
    const v = views[i];
    if (!p || !v) return null;
    const e = p.panel.element;
    const r = e.getBoundingClientRect();
    const place = placeNow(v);
    const k = 1 / place.um;
    const [cx, cy] = [e.clientLeft + e.clientWidth / 2, e.clientTop + e.clientHeight / 2];
    return { to: { a: k, b: 0, c: 0, d: k, x: cx - place.x * k, y: cy - place.y * k }, r };
  }
  /** what an image is called beside the others of its section: its stain, and what tells it from another one with the same stain */
  const stain = (i: number): string => {
    const p = planes()[i];
    const twins = sameSection(planes(), i).filter((k) => planes()[k]?.contrast === p?.contrast);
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
    const what = p?.contrast || sameSection(planes(), i).length > 1 ? stain(i) : '';
    const parts = [p?.section !== undefined ? `Section ${p.section}` : '', what].filter(Boolean);
    return parts.length ? parts.join(' · ') : (p?.name ?? `Image ${i + 1}`);
  };
  const others = (i: number) => sameSection(planes(), i).filter((k) => k !== i);
  /** what is known about the image of view `i`, beside the first view's */
  function status(i: number): { text: string; warn: boolean }[] {
    const v = views[i]!;
    const out: { text: string; warn: boolean }[] = [];
    const hand = (on: boolean) => ({ text: on ? 'aligned by hand' : 'not aligned: linked by center and size', warn: !on });
    if (i > 0 && views[0]!.plane !== v.plane) {
      const first = views[0]!.plane;
      const rel = relation(planes(), first, v.plane);
      out.push({ text: RELATION_TEXT[rel], warn: rel !== 'same' }, hand(laidTogether(aligns(), first, v.plane)));
    } else if (views.length === 1 && others(v.plane).length) {
      const n = others(v.plane).filter((k) => !laidTogether(aligns(), v.plane, k)).length;
      out.push({ text: n ? 'stains not aligned: linked by center and size' : 'stains aligned by hand', warn: !!n });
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
    box.append(s, none, head, scale);
    head.addEventListener('mousedown', () => setActive(i));
    document.body.append(box);
    return { box, shapes, marks, head, key: '', scale, none };
  }
  function header(i: number, h: Over): void {
    const v = views[i]!;
    const said = status(i);
    const key = JSON.stringify([v.plane, !!v.own, said, planes().map((p) => [p.section, p.contrast]), views.length]);
    if (key === h.key) return;
    h.key = key;
    const pick = document.createElement('select');
    pick.setAttribute('aria-label', `Image in view ${i + 1}`);
    pick.append(...sectionsOf(planes()).flatMap((g) => g.images.map((k) => new Option(name(k), String(k)))));
    pick.value = String(v.plane);
    pick.onchange = () => {
      setActive(i);
      void show(i, Number(pick.value));
      pick.blur(); // keys go to the page again
    };
    const words = said.map(({ text, warn }) =>
      Object.assign(document.createElement('span'), { textContent: text, className: warn ? 'warn' : '' }),
    );
    const link = Object.assign(document.createElement('button'), { type: 'button', textContent: v.own ? 'Link again' : 'Let go' });
    link.title = v.own ? 'This view follows the others again' : 'Move this view alone';
    link.onclick = () => setLink(i, !!v.own);
    h.head.replaceChildren(pick, ...words, link);
  }
  function paint(): void {
    const many = views.length > 1;
    if (!info || stale()) {
      for (const h of over) h.box.remove();
      over = [];
      return;
    }
    while (over.length > views.length) over.pop()!.box.remove();
    while (over.length < views.length) over.push(makeOver(over.length));
    const list = outlines ? o.outlines() : [];
    over.forEach((h, i) => {
      const s = screen(i)!;
      const v = views[i]!;
      const { r } = s;
      h.box.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
      h.box.className = `hwv${many ? ' many' : ''}${many && i === active ? ' active' : ''}`;
      h.head.hidden = !many;
      h.head.style.display = many ? '' : 'none';
      if (many) header(i, h);
      const inset = many ? 2 : 0;
      const shift = `translate(${-inset} ${-inset})`;
      h.shapes.setAttribute('transform', shift);
      h.marks.setAttribute('transform', shift);
      // shapes of the images on screen and of the same section, where they lie on this one
      const near_ = new Set([...views.map((x) => x.plane), ...sameSection(planes(), v.plane)]);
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
      if (many && mouse && mouse.view !== i && views[mouse.view]) {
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
        const pts = i === align.view ? align.own : align.other;
        const p = compose(s.to, pose(v.plane));
        pts.forEach((q, k) => {
          const [x, y] = apply(p, q);
          const t = svg('text', {
            x: x + 9,
            y: y - 7,
            fill: '#ffe14d',
            stroke: '#000',
            'stroke-width': 3,
            'paint-order': 'stroke',
            'font-size': 14,
          });
          t.textContent = String(k + 1);
          marks.push(
            svg('circle', { cx: x, cy: y, r: 5, fill: 'none', stroke: '#000', 'stroke-width': 4 }),
            svg('circle', { cx: x, cy: y, r: 5, fill: 'none', stroke: '#ffe14d', 'stroke-width': 2, 'data-point': k + 1 }),
            t,
          );
        });
      }
      h.marks.replaceChildren(...marks);
      const own = ownSizes() && images[v.plane]!.sized;
      h.scale.style.display = own ? '' : 'none';
      if (own) {
        const b = scaleBar(placeNow(v).um / (planes()[v.plane]?.align?.scale ?? 1), 120);
        const bar = document.createElement('i');
        bar.style.width = `${b.px.toFixed(1)}px`;
        h.scale.replaceChildren(b.text, bar);
      }
      const bad = many && i !== active ? o.problem(v.plane) : null;
      const text = bad ? `This image cannot be shown: ${bad}.` : going?.slow && going.view === i ? `Loading ${name(going.plane)}…` : '';
      h.none.style.display = text ? '' : 'none';
      h.none.textContent = text;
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
      views.map((v) => o.problem(v.plane)),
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
  let grab: { view: number; x: number; y: number; x0: number; y0: number; moved: boolean; before: (PlaneAlign | undefined)[] } | null =
    null;
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  addEventListener(
    'mousedown',
    (e) => {
      if (!info) return;
      const i = viewAt(e.target);
      if (i < 0) return;
      setActive(i);
      if (!align || e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      stop(e);
      grab = { view: i, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, moved: false, before: aligns() };
    },
    true,
  );
  function dragged(e: MouseEvent): void {
    const g = grab!;
    stop(e);
    if (e.buttons === 0) return void (grab = null);
    if (!g.moved && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 4) return;
    const v = views[g.view]!;
    const { um } = placeNow(v);
    const [dx, dy] = [(e.clientX - g.x) * um, (e.clientY - g.y) * um];
    const first = !g.moved;
    [g.x, g.y, g.moved] = [e.clientX, e.clientY, true];
    if (align?.way === 'move' && g.view === align.view) {
      if (first) undo.push(g.before);
      setPose(moved(pose(v.plane), dx, dy), false);
    } else {
      const p = placeNow(v);
      const next = { ...p, x: p.x - dx, y: p.y - dy };
      if (v.own) v.own = next;
      else at = next;
      put();
    }
  }
  addEventListener(
    'mouseup',
    (e) => {
      if (!grab || e.button !== 0) return;
      const g = grab;
      grab = null;
      stop(e);
      if (g.moved || align?.way !== 'points') return void (g.moved && told());
      const list = g.view === align.view ? align.own : g.view === align.on ? align.other : null;
      const partner = g.view === align.view ? align.other : align.own;
      if (!list) return;
      if (list.length > partner.length)
        list[list.length - 1] = pixel(g.view, e); // the partner is still missing: this one again
      else if (list.length < 3) list.push(pixel(g.view, e));
      draw();
      told();
    },
    true,
  );
  // the wheel steps through the images of the view it is over (the page does it, for the active view); with Ctrl it zooms there
  addEventListener(
    'wheel',
    (e) => {
      const i = info && views.length > 1 && !e.ctrlKey ? viewAt(e.target) : -1;
      if (i >= 0) setActive(i);
    },
    { capture: true, passive: true },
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
  function setPose(p: Pose, remember = true): void {
    if (!align) return;
    if (remember) undo.push(aligns());
    if (undo.length > 100) undo.shift();
    save(lay(images, aligns(), views[align.view]!.plane, views[align.on]!.plane, p));
    if (remember) told();
  }
  const fitNow = (): Fit | null => {
    if (!align) return null;
    const n = Math.min(align.own.length, align.other.length);
    const [z, ref] = [views[align.view]!.plane, views[align.on]!.plane];
    const to = pose(ref);
    return fitEitherWay(
      images[z]!,
      align.own.slice(0, n),
      align.other.slice(0, n).map((p) => apply(to, p)),
      { mirror: !!planes()[z]?.align?.mirror, scale: align.stretch },
    );
  };
  function stopAlign(): void {
    align = null;
    grab = null;
    draw();
    told();
  }
  const aligner = {
    /** the image of view `view` is laid on that of view `on`; the views are linked for it */
    start(view = active, on = view === 0 ? 1 : 0): boolean {
      if (!info || view === on || !views[view] || !views[on] || views[view]!.plane === views[on]!.plane) return false;
      delete views[view]!.own;
      delete views[on]!.own;
      align = { view, on, way: 'move', own: [], other: [], stretch: false };
      put();
      told();
      return true;
    },
    stop: stopAlign,
    way(w: 'move' | 'points'): void {
      if (align) align = { ...align, way: w, own: [], other: [] };
      draw();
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
      if (align) aligner.turn(deg - (planes()[views[align.view]!.plane]?.align?.turn ?? 0));
    },
    mirror(): void {
      if (align) setPose(mirrored(pose(views[align.view]!.plane), [at.x, at.y]));
    },
    clearPoints(): void {
      if (align) [align.own, align.other] = [[], []];
      draw();
      told();
    },
    usePoints(): Fit | null {
      const f = fitNow();
      if (!f || !align) return null;
      setPose(f.pose);
      [align.own, align.other] = [[], []];
      draw();
      told();
      return f;
    },
    /** this image is not aligned any more */
    reset(): void {
      if (!align) return;
      undo.push(aligns());
      save(letGo(aligns(), views[align.view]!.plane));
      told();
    },
    undo(): void {
      const was = undo.pop();
      if (was) save(was);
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
    if (on) delete v.own;
    else v.own = { ...at };
    if (align && !on) stopAlign();
    put();
    told();
  }
  function setCount(n: number): void {
    if (!info) return;
    const k = Math.max(1, Math.min(MAX_VIEWS, images.length, Math.round(n)));
    if (k === views.length) return;
    const now = views.map((v) => v.plane);
    if (k < views.length && active >= k) {
      // fewer views: the one worked on stays
      const v = views[active]!;
      if (v.own && k === 1) at = v.own;
      views = [v, ...views.filter((x) => x !== v)].slice(0, k);
      active = 0;
    } else views = pickViews(planes(), now, k).map((plane, i) => (views[i]?.plane === plane ? views[i]! : { plane }));
    if (k === 1) delete views[0]!.own;
    if (align) stopAlign();
    layout();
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
      const f = fitNow();
      return {
        on: !!info,
        views: views.map((v, i) => ({
          ...v,
          name: name(v.plane),
          status: status(i)
            .map((s) => s.text)
            .join(', '),
        })),
        active,
        outlines,
        stains: info ? sameSection(planes(), views[active]!.plane).length : 0,
        align: align && {
          view: align.view,
          on: align.on,
          way: align.way,
          points: [align.own.length, align.other.length],
          stretch: align.stretch,
          fit: f && { rms: f.rms, worst: f.worst, mirror: f.mirror, scale: f.scale },
          together: laidTogether(aligns(), z, views[align.on]!.plane),
          turn: al?.turn ?? 0,
          mirror: !!al?.mirror,
          canUndo: undo.length > 0,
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
    aheadReady: (): number[] => ahead.filter((a) => a.view.ready()).map((a) => a.plane),
  };
  return api;
}
export type ViewsApi = ReturnType<typeof installViews>;
