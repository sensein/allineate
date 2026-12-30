// Aligning two of the images that are open together (issue #242): runs in the Neuroglancer page. Each image stands in a view of its own,
// along its own axes, with its own cut, place and zoom, so nothing moves in one view while a person looks for a place in the other. The
// person marks the same places in both; align3d.ts makes the matrix. To look at the result both views take the same place in one space.
// The layers in the views are copies (ViewerCore.viewLayers): the person's layers, links and exports stay as they are until "Done".
import {
  applied,
  besideSource,
  cameraOf,
  fitByHand,
  HAND_POINTS,
  inverse,
  lookFrom,
  slicePanels,
  type Affine,
  type Camera,
  type FitKind,
  type HandAlign,
  type HandFit,
  type LayerSpec,
  type NavigationLike,
  type Place3,
  type SlicePanelLike,
  type ViewerCore,
  type VolumeInfo,
} from '@allineate/core';
import { scaleBar } from './arrangement.js';
import { movedPoint, nextPoint, NO_POINTS, pairsOf, placed, withoutPair, type Match, type Side } from './match.js';
import { panelView } from '../structures/overlay.js';

export type Cut = 'xy' | 'xz' | 'yz';
export interface Align3dStart {
  info: VolumeInfo;
  /** which of the images beside the first one is laid */
  beside: number;
  /** the names of the person's layers of both images */
  layers: { own: readonly string[]; other: readonly string[] };
  names: { own: string; other: string };
}
export interface Align3dInfo {
  on: boolean;
  names: { own: string; other: string };
  kind: FitKind;
  mirror: boolean;
  /** pairs that are whole, and the place that waits for its partner */
  pairs: number;
  next: { side: Side | null; number: number; full: boolean };
  /** the fit of the pairs, or why there is none */
  fit: HandFit | string;
  /** both views show the same place of one space */
  joined: boolean;
  picked: number | null;
  canUndo: boolean;
  changed: boolean;
}
type Pairs = Match<Place3>;
interface Work extends Align3dStart {
  match: Pairs;
  kind: FitKind;
  mirror: boolean;
  joined: boolean;
  picked: number | null;
  cuts: Record<Side, Cut>;
  undo: { match: Pairs; kind: FitKind; mirror: boolean }[];
  was: string;
}
/** a press that moves less than this is a click */
const CLICK = 4;
/** a press this near to a point takes it */
const NEAR = 10;
/** scrolling that goes on by itself comes in events closer than this */
const COAST = 150;
const HEAD = 30;
const SIDES = ['other', 'own'] as const; // the first image at the left
const AXES: Record<Cut, string> = { xy: 'x, y', xz: 'x, z', yz: 'z, y' };
const CSS = `
.al3 { position:fixed; overflow:hidden; pointer-events:none; z-index:20; }
.al3 svg { position:absolute; inset:0; width:100%; height:100%; }
body.al3-on .neuroglancer-layer-group-viewer { padding-top:${HEAD}px; box-sizing:border-box; }
body.al3-on :is(.neuroglancer-display-dimensions-widget, .neuroglancer-data-panel-layout-controls) { display:none !important; }
.al3-head { position:fixed; z-index:20; height:${HEAD}px; box-sizing:border-box; padding:0 8px; display:flex; gap:8px; align-items:center; }
.al3-head, .al3-scale { color:#eee; background:rgba(20,21,26,.9); font:12px/1.5 system-ui, sans-serif; white-space:nowrap; }
.al3-head b { overflow:hidden; text-overflow:ellipsis; flex:0 1 auto; min-width:0; } .al3-head span { flex:1 1 0; }
.al3-head input { flex:0 1 140px; min-width:50px; margin:0; } .al3-head .al3-step { padding:1px 6px; }
.al3-head button { font:inherit; color:#eee; background:#2b2d35; border:1px solid #666; border-radius:5px; padding:1px 8px; cursor:pointer; }
.al3-head button[aria-pressed=true] { background:#2a6fdb; border-color:#2a6fdb; } .al3-head button:focus-visible { outline:2px solid #4da3ff; }
@media (pointer:coarse) { .al3-head button { min-width:40px; min-height:28px; } }
.al3-scale { position:absolute; left:10px; bottom:10px; padding:2px 8px 6px; font-size:13px; font-weight:600; text-align:center; }
.al3-scale i { display:block; height:4px; background:#fff; }
.al3-next { position:absolute; left:50%; bottom:12px; transform:translateX(-50%); width:max-content; max-width:90%; }
.al3-next { padding:4px 12px; border-radius:8px; background:#ffe14d; color:#111; font:600 13px/1.4 system-ui, sans-serif; }
body.al3-on .neuroglancer-panel, body.al3-on .neuroglancer-panel * { cursor:crosshair !important; }
body.al3-hand .neuroglancer-panel, body.al3-hand .neuroglancer-panel * { cursor:grab !important; }`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
};
const svg = (tag: string, attrs: Record<string, string | number>): SVGElement => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};
const copyOf = (side: Side, layer: string) => `align ${side}: ${layer}`;

/** An image along its own axes, its first corner at 0, in voxels of the first image: the size is right, nothing is turned. */
export function plainOn(b: Pick<VolumeInfo, 'size' | 'voxel'>, a: Pick<VolumeInfo, 'size' | 'voxel'>): Affine {
  const known = [a, b].every((v) => v.voxel[1] !== null && v.voxel[2] !== null);
  const slides = a.size[0] === 1 && b.size[0] === 1;
  return [0, 1, 2].map((k) => {
    const r = [0, 0, 0, 0];
    const [p, q] = [b.voxel[k]!, a.voxel[k]!];
    // a slide of unknown thickness is as thick as a voxel of the first image
    r[k] = known && p !== null && q !== null && !(slides && k === 0) ? p / q : 1;
    return r;
  });
}

export function installAlign3d(o: { core: ViewerCore; drawing(): boolean }) {
  const { core } = o;
  const viewer = core.viewer as unknown as {
    display: { panels: Iterable<unknown>; updateFinished?: { add(f: () => void): unknown } };
    navigationState: NavigationLike & { pose: { displayDimensions: { value: { displayDimensionIndices: ArrayLike<number> } } } };
    layout: { restoreState(x: unknown): void; toJSON(): unknown };
    uiControlVisibilityState?: Record<string, { value: boolean | undefined }>;
    showScaleBar?: { value: boolean };
    showAxisLines?: { value: boolean };
    layerSpecification: { subsets?: Iterable<{ layerManager: unknown }> };
  };
  let w: Work | null = null;
  let told: () => void = () => {};
  let before: { layout: unknown; bar: boolean | undefined; scale: boolean | undefined; lines: boolean | undefined } | null = null;
  let heads: Record<
    Side,
    { box: HTMLElement; marks: SVGElement; head: HTMLElement; scale: HTMLElement; next: HTMLElement; plane: HTMLInputElement | null }
  > | null = null;
  const beside = () => w!.info.beside![w!.beside]!;
  const imageOf = (side: Side): Pick<VolumeInfo, 'size' | 'voxel'> => (side === 'own' ? beside() : w!.info);
  const flat = (side: Side) => imageOf(side).size[0] === 1;

  // ------------------------------------------------------------ the fit
  const handOf = (x: Pick<Work, 'match' | 'kind' | 'mirror'>): HandAlign => ({
    kind: x.kind,
    points: Array.from({ length: pairsOf(x.match) }, (_, i) => [x.match.own[i]!, x.match.other[i]!] as const),
    ...(x.mirror ? { mirror: true as const } : {}),
  });
  const fitNow = (): HandFit | string => fitByHand(handOf(w!), beside(), w!.info);
  /** from the voxels of the image to the space of its view */
  let shownBy: Affine | null = null;
  const matrixOf = (side: Side): Affine | null => (side === 'own' ? shownBy : null);
  const toView = (side: Side, p: Place3): Place3 => {
    const m = matrixOf(side);
    return m ? applied(m, p) : p;
  };
  const toImage = (side: Side, p: Place3): Place3 | null => {
    const m = matrixOf(side);
    const back = m && inverse(m);
    if (m && !back) return null;
    const [z, y, x] = back ? applied(back, p) : p;
    return [flat(side) ? 0.5 : z, y, x];
  };

  // ------------------------------------------------------------ layers and layout
  function make(list: readonly LayerSpec[]): LayerSpec[] {
    if (!w) return [];
    const b = beside();
    return SIDES.flatMap((side) =>
      w!.layers[side].flatMap((name): LayerSpec[] => {
        const l = list.find((q) => q.name === name);
        if (!l) return [];
        const source = side === 'own' ? besideSource({ ...b, matrix: shownBy! }, w!.info) : l.source;
        return [{ ...l, name: copyOf(side, name), source, visible: true, opacity: 1 } as LayerSpec];
      }),
    );
  }
  const groups = (all: readonly LayerSpec[]): string[][] => {
    const own = new Set(w!.layers.own.map((n) => copyOf('own', n)));
    const names = all.map((l) => l.name);
    return [names.filter((n) => !own.has(n)), names.filter((n) => own.has(n))];
  };
  function panelOf(side: Side): SlicePanelLike | null {
    const s = [...(viewer.layerSpecification.subsets ?? [])][SIDES.indexOf(side)];
    return (
      (s && slicePanels(viewer).find((p) => (p.sliceView as unknown as { layerManager: unknown }).layerManager === s.layerManager)) || null
    );
  }
  /** x, y, z and the zoom of a view */
  type Look = { at: Place3; zoom: number; turn: number[] };
  function lookOf(side: Side): Look | null {
    const p = panelOf(side);
    const c = p && cameraOf(p.sliceView.navigationState);
    if (!c) return null;
    const names = core.dimensionNames();
    return {
      at: (['z', 'y', 'x'] as const).map((k) => c.position[names.indexOf(k)] ?? 0.5) as unknown as Place3,
      zoom: c.zoom,
      turn: c.orientation,
    };
  }
  function look(side: Side, to: Partial<Look>): void {
    const p = panelOf(side);
    const c = p && cameraOf(p.sliceView.navigationState);
    if (!c) return;
    const names = core.dimensionNames();
    const next: Camera = { ...c, position: [...c.position] };
    (['z', 'y', 'x'] as const).forEach((k, i) => {
      const at = names.indexOf(k);
      if (at >= 0 && to.at) next.position[at] = to.at[i]!;
    });
    if (to.zoom) next.zoom = to.zoom;
    if (to.turn) next.orientation = to.turn;
    lookFrom(p.sliceView.navigationState, next);
  }
  let waiting: { looks: Partial<Record<Side, Partial<Look>>>; since: number; old: unknown[] } | null = null;
  function layout(looks: Partial<Record<Side, Partial<Look>>>): void {
    if (!w) return;
    const g = groups([...core.layers(), ...make(core.layers())]);
    const free = { link: 'unlinked' };
    const view = (side: Side, i: number) => ({
      type: 'viewer',
      layers: g[i],
      layout: w!.cuts[w!.joined ? 'other' : side],
      ...(w!.joined ? {} : { position: free, crossSectionScale: free, crossSectionOrientation: { link: 'unlinked', value: [0, 0, 0, 1] } }),
    });
    waiting = { looks, since: performance.now(), old: slicePanels(viewer) };
    viewer.layout.restoreState({ type: innerWidth < innerHeight ? 'column' : 'row', children: SIDES.map(view) });
    settle();
  }
  function settle(): void {
    if (!w || !waiting) return;
    const found = SIDES.map(panelOf);
    if (found.every((p) => p && !waiting!.old.includes(p) && p.element.clientWidth > 0)) {
      const { looks } = waiting;
      waiting = null;
      for (const side of SIDES) if (looks[side]) look(side, looks[side]);
      draw();
      told();
    } else if (performance.now() - waiting.since < 5000) requestAnimationFrame(settle);
    else waiting = null;
  }
  /** the zoom at which the whole image is in its view */
  function whole(side: Side): number {
    const size = imageOf(side).size.map((n, k) => n * (side === 'own' ? plainOn(beside(), w!.info)[k]![k]! : 1));
    const v = w!.info.voxel;
    const um = v.map((u) => u ?? 1);
    const least = Math.min(...um.slice(w!.info.shape === 'volume' ? 0 : 1));
    const [a, b] = { xy: [2, 1], xz: [2, 0], yz: [0, 1] }[w!.cuts[side]] as [number, number];
    const [W, H] = innerWidth < innerHeight ? [innerWidth, innerHeight / 2] : [innerWidth / 2, innerHeight];
    return (1.05 * Math.max((size[a]! * um[a]!) / W, (size[b]! * um[b]!) / H)) / least;
  }
  const middle = (side: Side): Place3 =>
    toView(side, imageOf(side).size.map((n) => (n === 1 ? 0.5 : Math.floor(n / 2) + 0.5)) as unknown as Place3);

  // ------------------------------------------------------------ start and stop
  function start(s: Align3dStart): string {
    if (o.drawing()) return 'A shape is being drawn. Finish it first.';
    if (!s.info.beside?.[s.beside]) return 'This image is not open.';
    if (w) stop();
    const b = s.info.beside[s.beside]!;
    // what software fitted has no places that a person marked: they begin with none
    const hand = b.hand?.by === 'software' ? undefined : b.hand;
    const pts = hand?.points ?? [];
    const main = cameraOf(viewer.navigationState);
    w = {
      ...s,
      match: { own: pts.map((p) => p[0]), other: pts.map((p) => p[1]) },
      kind: hand?.kind ?? (b.voxel[2] === null || s.info.voxel[2] === null ? 'similar' : 'rigid'),
      mirror: !!hand?.mirror,
      joined: false,
      picked: null,
      cuts: { own: 'xy', other: 'xy' },
      undo: [],
      was: '',
    };
    w.was = JSON.stringify(handOf(w));
    before = {
      layout: viewer.layout.toJSON(),
      bar: viewer.uiControlVisibilityState?.showLayerPanel?.value,
      scale: viewer.showScaleBar?.value,
      lines: viewer.showAxisLines?.value,
    };
    shownBy = plainOn(b, s.info);
    // the first image stays where the person was; the other one shows the same place when it is known, else its middle
    const names = core.dimensionNames();
    const at = main
      ? ((['z', 'y', 'x'] as const).map((k) => main.position[names.indexOf(k)] ?? 0.5) as unknown as Place3)
      : middle('other');
    const inside = (p: readonly number[], n: readonly number[]) => p.every((v, k) => v >= 0 && v <= n[k]!);
    const back = b.how === 'center' ? null : inverse(b.matrix);
    const there = back && applied(back, at);
    const own = there && inside(there, b.size) ? toView('own', there) : middle('own');
    const near = main ? Math.min(main.zoom, whole('other')) : whole('other');
    core.viewLayers = { make, groups };
    core.refreshViews();
    layout({
      other: { at: inside(at, s.info.size) ? at : middle('other'), zoom: near },
      own: { at: own, zoom: Math.min(near, whole('own')) },
    });
    chrome(true);
    return '';
  }
  function stop(): void {
    if (!w) return;
    const there = lookOf('other');
    w = null;
    waiting = null;
    viewer.layout.restoreState(before?.layout ?? 'xy');
    core.viewLayers = null;
    core.refreshViews();
    chrome(false);
    before = null;
    if (there) {
      const [z, y, x] = there.at;
      core.moveTo({ x, y, z });
    }
    told();
  }
  function chrome(on: boolean): void {
    document.body.classList.toggle('al3-on', on);
    const ui = viewer.uiControlVisibilityState?.showLayerPanel;
    if (ui) ui.value = on ? false : before?.bar;
    if (viewer.showScaleBar) viewer.showScaleBar.value = on ? false : (before?.scale ?? true);
    if (viewer.showAxisLines) viewer.showAxisLines.value = on ? false : (before?.lines ?? true);
    if (!on) {
      if (heads) for (const h of Object.values(heads)) [h.box, h.head].forEach((e) => e.remove());
      heads = null;
      return;
    }
    if (!document.getElementById('al3-css')) {
      const s = el('style', '', CSS);
      s.id = 'al3-css';
      document.head.append(s);
    }
    const one = (side: Side) => {
      const box = el('div', 'al3');
      box.dataset.side = side;
      const marks = svg('svg', {});
      const [scale, next] = [el('div', 'al3-scale'), el('div', 'al3-next')];
      box.append(marks, scale, next);
      const head = el('div', 'al3-head');
      head.dataset.side = side;
      const name = el('b', '', w!.names[side]);
      name.title = w!.names[side];
      head.append(name, el('span'));
      let plane: HTMLInputElement | null = null;
      if (!flat(side)) {
        plane = el('input');
        Object.assign(plane, { type: 'range', min: '0', title: 'The plane of this view' });
        plane.setAttribute('aria-label', `Plane of ${w!.names[side]}`);
        plane.oninput = () => toPlane(side, +plane!.value);
        const step = (by: number, text: string, title: string) => {
          const b = el('button', 'al3-step', text);
          Object.assign(b, { type: 'button', title });
          b.onclick = () => toPlane(side, planeOf(side).at + by);
          return b;
        };
        head.append(step(-1, '\u2212', 'One plane back'), plane, step(1, '+', 'One plane ahead'));
      }
      if (!flat(side))
        for (const c of ['xy', 'xz', 'yz'] as const) {
          const b = el('button', '', AXES[c]);
          b.type = 'button';
          b.dataset.cut = c;
          b.title = `Look at the plane of ${AXES[c]}`;
          b.onclick = () => cut(side, c);
          head.append(b);
        }
      document.body.append(box, head);
      return { box, marks, head, scale, next, plane };
    };
    heads = { own: one('own'), other: one('other') };
  }
  /** the plane that a view shows, and how many there are: of its image, or of the first one while both show one space */
  function planeOf(side: Side) {
    const k = { xy: 0, xz: 1, yz: 2 }[w!.cuts[w!.joined ? 'other' : side]];
    const own = side === 'own' && !w!.joined;
    const [n, step] = own ? [beside().size[k]!, shownBy![k]![k]!] : [w!.info.size[k]!, 1];
    const at = Math.floor((lookOf(side)?.at[k] ?? 0) / step + 1e-6);
    return { k, n, step, at: Math.min(n - 1, Math.max(0, at)) };
  }
  function toPlane(side: Side, z: number): void {
    const now = lookOf(side);
    if (!w || !now) return;
    const { k, n, step } = planeOf(side);
    const at = [...now.at];
    at[k] = (Math.min(n - 1, Math.max(0, z)) + 0.5) * step;
    look(w.joined ? 'other' : side, { at: at as unknown as Place3 });
    draw();
  }
  function cut(side: Side, to: Cut): void {
    if (!w || w.cuts[w.joined ? 'other' : side] === to) return;
    const [own, other] = [lookOf('own'), lookOf('other')];
    w.cuts[w.joined ? 'other' : side] = to;
    layout({ ...(own && !w.joined ? { own } : {}), ...(other ? { other } : {}) });
    told();
  }
  /** both views in one space, as the pairs say; or each along its own axes again */
  function join(on: boolean): string {
    if (!w || w.joined === on) return '';
    const f = fitNow();
    if (on && typeof f === 'string') return f;
    const [own, other] = [lookOf('own'), lookOf('other')];
    // the place that the other image shows stays in the middle
    const place = own && toImage('own', own.at);
    w.joined = on;
    shownBy = on ? (f as HandFit).matrix : plainOn(beside(), w.info);
    core.refreshViews();
    const back = !on && other && typeof f !== 'string' ? inverse(f.matrix) : null;
    const at = back ? applied(back, other!.at) : place;
    layout({
      ...(other ? { other } : {}),
      ...(!on && at ? { own: { at: toView('own', at), ...(other ? { zoom: other.zoom } : {}) } } : {}),
    });
    return '';
  }

  // ------------------------------------------------------------ the pairs
  const remember = () => w!.undo.push({ match: w!.match, kind: w!.kind, mirror: w!.mirror });
  function changed(): void {
    if (!w) return;
    // the views in one space follow the pairs
    if (w.joined) {
      const f = fitNow();
      if (typeof f === 'string') join(false);
      else {
        shownBy = f.matrix;
        core.refreshViews();
      }
    }
    draw();
    told();
  }
  const api = {
    start,
    stop,
    get on() {
      return !!w;
    },
    info(): Align3dInfo | null {
      if (!w) return null;
      return {
        on: true,
        names: w.names,
        kind: w.kind,
        mirror: w.mirror,
        pairs: pairsOf(w.match),
        next: nextPoint(w.match, HAND_POINTS),
        fit: fitNow(),
        joined: w.joined,
        picked: w.picked,
        canUndo: w.undo.length > 0,
        changed: JSON.stringify(handOf(w)) !== w.was || w.match.own.length !== w.match.other.length,
      };
    },
    /** the layout that comes back afterwards: what a link made now holds */
    layout: (): unknown => before?.layout ?? 'xy',
    /** what the person marked, when it gives a fit */
    result: (): HandAlign | null => (w && typeof fitNow() !== 'string' ? handOf(w) : null),
    set(next: { kind?: FitKind; mirror?: boolean }): void {
      if (!w) return;
      remember();
      Object.assign(w, next);
      changed();
    },
    join,
    cut,
    /** both views show pair `k` */
    goTo(k: number): void {
      if (!w) return;
      for (const side of SIDES) {
        const p = w.match[side][k];
        if (p && !(w.joined && side === 'own')) look(side, { at: toView(side, p) });
      }
      w.picked = k;
      draw();
      told();
    },
    remove(k = w?.picked ?? null): void {
      if (!w || k === null) return;
      remember();
      w.match = withoutPair(w.match, k);
      w.picked = null;
      changed();
    },
    clear(): void {
      if (!w) return;
      remember();
      w.match = NO_POINTS;
      w.picked = null;
      changed();
    },
    undo(): void {
      const last = w?.undo.pop();
      if (!w || !last) return;
      Object.assign(w, last, { picked: null });
      changed();
    },
    onChange(f: () => void): void {
      told = f;
    },
    /** two fingers on a view: what was between them stays between them */
    pinch(target: EventTarget | null, from: { x: number; y: number; d: number }, to: { x: number; y: number; d: number }): void {
      const side = sideAt(target);
      const q = side && view(side);
      const now = side && lookOf(w!.joined ? 'other' : side);
      if (!q || !now) return;
      grab = null;
      const by = from.d / to.d;
      const [i, j] = [to.x - q.left - q.v.width / 2, to.y - q.top - q.v.height / 2].map((v) => v * by) as [number, number];
      const [a, mid] = [under(q, from.x, from.y), under(q, q.left + q.v.width / 2, q.top + q.v.height / 2)];
      const at = (['z', 'y', 'x'] as const).map((k, n) => now.at[n]! + a[n]! - mid[n]! - i * q.v.right[k] - j * q.v.down[k]);
      look(w!.joined ? 'other' : side, { at: at as unknown as Place3, zoom: now.zoom * by });
      draw();
    },
    /** a key pressed here or in the page around; true: it was used */
    key(e: KeyboardEvent): boolean {
      if (!w) return false;
      const k = e.key.toLowerCase();
      if (k === ' ') {
        hand = e.type === 'keydown';
        document.body.classList.toggle('al3-hand', hand);
        return true;
      }
      if (e.type !== 'keydown') return false;
      if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) api.undo();
      else if (e.ctrlKey || e.metaKey || e.altKey) return false;
      else if (k === 'delete' || k === 'backspace') {
        // never on to the drawing tools: they would delete the shape that is chosen there
        if (w.picked !== null) api.remove();
      }
      // letters are the keys of tools and of the viewer: a layer or a plane must not change here
      else return /^[a-z0-9]$/.test(k);
      return true;
    },
  };

  // ------------------------------------------------------------ the mouse
  let hand = false;
  interface Grab {
    side: Side;
    x: number;
    y: number;
    x0: number;
    y0: number;
    moved: boolean;
    what: 'place' | 'view' | { k: number; dx: number; dy: number };
    /** where the button went down: a point lands there however far the finger drifts */
    at: Place3 | null;
  }
  let grab: Grab | null = null;
  const halt = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  function view(side: Side) {
    const p = panelOf(side);
    if (!p) return null;
    const { projectionParameters, navigationState } = p.sliceView;
    const v = panelView(
      projectionParameters.value,
      core.dimensionNames(),
      viewer.navigationState.pose.displayDimensions.value.displayDimensionIndices,
      navigationState.position.value,
    );
    const r = p.element.getBoundingClientRect();
    return { v, r, left: r.left + (p.element.clientLeft || 0), top: r.top + (p.element.clientTop || 0) };
  }
  type View = NonNullable<ReturnType<typeof view>>;
  const under = (q: View, x: number, y: number): Place3 => {
    const [i, j] = [x - q.left - q.v.width / 2, y - q.top - q.v.height / 2];
    return (['z', 'y', 'x'] as const).map((k) => q.v.mid[k] + i * q.v.right[k] + j * q.v.down[k]) as unknown as Place3;
  };
  /** where a place is drawn in its view, and how many planes it lies before or behind it */
  function screenOf(q: View, p: Place3): { x: number; y: number; off: number } {
    const d = { z: p[0] - q.v.mid.z, y: p[1] - q.v.mid.y, x: p[2] - q.v.mid.x };
    const um = { z: w!.info.voxel[0] ?? 1, y: w!.info.voxel[1] ?? 1, x: w!.info.voxel[2] ?? 1 };
    const along = (a: Record<'x' | 'y' | 'z', number>) => {
      const k = ['x', 'y', 'z'] as const;
      const n = k.reduce((s, i) => s + (a[i] * um[i]) ** 2, 0);
      return n ? k.reduce((s, i) => s + a[i] * d[i] * um[i] ** 2, 0) / n : 0;
    };
    const [i, j] = [along(q.v.right), along(q.v.down)];
    const rest = (['x', 'y', 'z'] as const).map((k) => (d[k] - i * q.v.right[k] - j * q.v.down[k]) * um[k]);
    const thick = q.v.normal ? um[q.v.normal] : Math.min(um.x, um.y, um.z);
    const sign = Math.sign(rest.reduce((s, v) => (Math.abs(v) > Math.abs(s) ? v : s), 0)) || 1;
    return { x: i + q.v.width / 2, y: j + q.v.height / 2, off: (sign * Math.hypot(...rest)) / thick };
  }
  const sideAt = (t: EventTarget | null): Side | null => (w && SIDES.find((s) => panelOf(s)?.element.contains(t as Node | null))) || null;
  addEventListener(
    'mousedown',
    (e) => {
      const side = sideAt(e.target);
      if (!w || !side) return;
      if (e.button === 2 || (e.button === 0 && (e.ctrlKey || e.metaKey || e.altKey))) return halt(e);
      halt(e);
      still = true;
      const q = view(side);
      if (!q) return;
      const [x, y] = [e.clientX, e.clientY];
      let what: Grab['what'] = hand || e.shiftKey || e.button === 1 ? 'view' : 'place';
      if (what === 'place') {
        let best = NEAR;
        w.match[side].forEach((p, k) => {
          const s = screenOf(q, toView(side, p));
          const far = Math.hypot(s.x + q.left - x, s.y + q.top - y);
          if (far <= best && Math.abs(s.off) < 1) [best, what] = [far, { k, dx: s.x + q.left - x, dy: s.y + q.top - y }];
        });
      }
      grab = { side, x, y, x0: x, y0: y, moved: false, what, at: toImage(side, under(q, x, y)) };
      if (!document.hasFocus()) window.focus();
    },
    true,
  );
  addEventListener('contextmenu', (e) => sideAt(e.target) && halt(e), true);
  addEventListener(
    'mousemove',
    (e) => {
      const g = grab;
      if (!g || !w) return;
      halt(e);
      if (!e.buttons) return void (grab = null);
      if (g.what === 'place' || (!g.moved && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < CLICK)) return;
      const q = view(g.side);
      if (!q) return;
      if (g.what === 'view') {
        const [a, b] = [under(q, g.x, g.y), under(q, e.clientX, e.clientY)];
        const now = lookOf(w.joined ? 'other' : g.side);
        if (now) look(w.joined ? 'other' : g.side, { at: now.at.map((v, k) => v + a[k]! - b[k]!) as unknown as Place3 });
        [g.x, g.y] = [e.clientX, e.clientY];
      } else {
        if (!g.moved) remember();
        const p = toImage(g.side, under(q, e.clientX + g.what.dx, e.clientY + g.what.dy));
        if (p) w.match = movedPoint(w.match, g.side, g.what.k, p);
        w.picked = g.what.k;
      }
      g.moved = true;
      draw();
    },
    true,
  );
  addEventListener(
    'mouseup',
    (e) => {
      const g = grab;
      if (!g || !w) return;
      grab = null;
      halt(e);
      if (typeof g.what === 'object') {
        w.picked = g.what.k;
        return g.moved ? changed() : (draw(), told());
      }
      if (g.what === 'view' || !g.at) return;
      const n = imageOf(g.side).size;
      if (g.at.some((v, k) => v < 0 || v > n[k]!)) return; // beside the image
      const next = placed(w.match, g.side, g.at, HAND_POINTS);
      if (next === w.match) return;
      remember();
      w.match = next;
      w.picked = null;
      changed();
    },
    true,
  );
  let still = false;
  let wheelAt = -Infinity;
  addEventListener(
    'wheel',
    (e) => {
      if (!w || !sideAt(e.target)) return;
      // scrolling that began before a press goes on by itself for a while: no plane may change under a point
      if (e.timeStamp - wheelAt > COAST) still = false;
      wheelAt = e.timeStamp;
      if (grab || still) halt(e);
    },
    { capture: true, passive: false },
  );
  for (const type of ['keydown', 'keyup'] as const)
    addEventListener(
      type,
      (e) => {
        if (w && !/^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement | null)?.tagName ?? '') && api.key(e)) halt(e);
      },
      true,
    );

  // ------------------------------------------------------------ what is written over the views
  function draw(): void {
    if (!w || !heads) return;
    const next = nextPoint(w.match, HAND_POINTS);
    for (const side of SIDES) {
      const h = heads[side];
      const q = waiting ? null : view(side);
      h.box.style.display = h.head.style.display = q ? '' : 'none';
      if (!q) continue;
      Object.assign(h.box.style, { left: `${q.left}px`, top: `${q.top}px`, width: `${q.v.width}px`, height: `${q.v.height}px` });
      Object.assign(h.head.style, { left: `${q.left}px`, top: `${q.r.top - HEAD}px`, width: `${q.v.width}px` });
      if (h.plane) {
        const p = planeOf(side);
        Object.assign(h.plane, { max: String(p.n - 1), value: String(p.at) });
      }
      const c = w.cuts[w.joined ? 'other' : side];
      h.head.querySelectorAll<HTMLElement>('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cut === c)));
      h.marks.replaceChildren(
        ...w.match[side].flatMap((p, k) => {
          const s = screenOf(q, toView(side, p));
          const on = Math.abs(s.off) < 1;
          const color = w!.picked === k ? '#ff6b5e' : '#ffe14d';
          const g = svg('g', { opacity: on ? 1 : 0.45, 'data-point': k + 1, 'data-on': String(on) });
          const t = svg('text', {
            x: s.x + 9,
            y: s.y - 7,
            fill: color,
            stroke: '#000',
            'stroke-width': 3,
            'paint-order': 'stroke',
            'font-size': 14,
          });
          // a place on another plane says how far away it is
          t.textContent = on ? String(k + 1) : `${k + 1} (${s.off > 0 ? '+' : '\u2212'}${Math.round(Math.abs(s.off))})`;
          g.append(
            svg('circle', { cx: s.x, cy: s.y, r: 7, fill: 'none', stroke: '#000', 'stroke-width': 4 }),
            svg('circle', {
              cx: s.x,
              cy: s.y,
              r: 7,
              fill: 'none',
              stroke: color,
              'stroke-width': 2,
              ...(on ? {} : { 'stroke-dasharray': '3 3' }),
            }),
            ...(on ? [svg('circle', { cx: s.x, cy: s.y, r: 1.2, fill: color, stroke: '#000', 'stroke-width': 0.6 })] : []),
            t,
          );
          return [g];
        }),
      );
      const v = w.info.voxel;
      const um = Math.hypot(...(['x', 'y', 'z'] as const).map((k, i) => q.v.right[k] * (v[2 - i] ?? 1)));
      const known = v[1] !== null && v[2] !== null && imageOf(side).voxel[2] !== null;
      h.scale.style.display = known && um > 0 ? '' : 'none';
      if (known && um > 0) {
        const b = scaleBar(um, 120);
        const bar = el('i');
        bar.style.width = `${b.px.toFixed(1)}px`;
        h.scale.replaceChildren(b.text, bar);
      }
      h.next.style.display = next.side === side ? '' : 'none';
      h.next.textContent = `Point ${next.number}: click the same place here`;
    }
  }
  viewer.display.updateFinished?.add(draw);
  addEventListener('resize', () => w && setTimeout(draw, 100));
  return api;
}
