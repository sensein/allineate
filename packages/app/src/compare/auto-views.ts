// Aligning two images that are open together by software (issue #654), the part in the Neuroglancer page: it reads one plane of both, has a
// worker fit them (packages/core/src/register), and shows the images before and after side by side. Both views show the same place and move
// together. The first image is green and the other one magenta: where they agree the picture is gray. The layers in the views are copies
// (ViewerCore.viewLayers), so the person's layers, links and exports stay as they are until the fit is kept.
import {
  besideSource,
  cutOut,
  openParts,
  fitInWorker,
  colorDisplay,
  grayShader,
  colorShader,
  DIM,
  isAsStored,
  isBright,
  isColorShader,
  isGrayShader,
  layByHand,
  lightnessOf,
  GROUND,
  withColorDisplay,
  type Affine,
  type FitAnswer,
  type BesideImage,
  type LayerSpec,
  type ManagedLayerLike,
  type ViewerCore,
  type VolumeInfo,
} from '@allineate/core';
import { ends, evened, framePlaces, planOf, resultOf, startOf, type AutoResult, type Frame, type Plan } from './auto-align.js';

export interface AutoStart {
  info: VolumeInfo;
  /** which of the images beside the first one is laid */
  beside: number;
  /** the names of the person's layers of both images */
  layers: { own: readonly string[]; other: readonly string[] };
  /** pixels of the longer side */
  side?: number;
}
/** `read`: files of the images; `fit`: the fit, 0 to 1 */
export type AutoStep = { step: 'read'; done: number; total: number } | { step: 'fit'; done: number; total: 1 };
/** what was read of each image: its darkest and brightest values, and whether its ground is light, so that its tissue is what is dark */
type Seen = Record<'own' | 'other', { range: [number, number]; light: boolean }>;
export type AutoEnd = (AutoResult & { plan?: Plan; seen?: Seen }) | { stopped: true } | { error: string };
const NAMES = ['Before', 'After'] as const;
/** the lightness of a gray */
const shade = (v: number) => lightnessOf([v, v, v]);
const COLORS = { other: '#00ff00', own: '#ff00ff' };
const CSS = `
.al-auto { position:fixed; z-index:20; pointer-events:none; padding:3px 10px; border-radius:0 0 8px 0; color:#eee; background:rgba(20,21,26,.9); }
.al-auto { font:600 14px/1.5 system-ui, sans-serif; }
body.al-auto-on :is(.neuroglancer-display-dimensions-widget, .neuroglancer-data-panel-layout-controls) { display:none !important; }`;

export function installAutoAlign(o: {
  core: ViewerCore;
  /** a shape is being drawn, or another tool has the views */
  waits(): string;
  worker(): Worker;
  /** what the tests ask of the worker */
  test?(): Parameters<typeof fitInWorker>[1]['test'];
}) {
  const { core } = o;
  const viewer = core.viewer as unknown as {
    layout: { restoreState(x: unknown): void; toJSON(): unknown };
    showScaleBar?: { value: boolean };
    uiControlVisibilityState?: Record<string, { value: boolean | undefined }>;
    layerManager: { managedLayers: readonly ManagedLayerLike[] };
    state: { changed: { add(f: () => void): () => void } };
    layerSpecification: { subsets?: Iterable<{ layerManager: unknown }> };
    display: { updateFinished?: { add(f: () => void): () => void } };
    position: { value: Float32Array; restoreState(x: unknown): void };
    crossSectionScale: { value: number; restoreState(x: unknown): void };
  };
  let work: AbortController | null = null;
  /** the two views have the colors of the person's own layers, not green and magenta */
  let plain = false;
  let shown: {
    info: VolumeInfo;
    now: BesideImage;
    next: Affine;
    seen: Seen;
    layers: AutoStart['layers'];
    layout: unknown;
    bar: boolean | undefined;
    scale: boolean | undefined;
    /** where the person looked */
    at: number[];
    zoom: number;
  } | null = null;
  let heads: HTMLElement[] = [];
  let quiet: (() => void) | null = null;
  let still: (() => void) | null = null;
  let soon = 0;
  /** what Display changes on a layer reaches its copies in the two views */
  function follow(): void {
    soon ||= window.setTimeout(() => {
      soon = 0;
      if (shown) core.refreshViews();
    }, 60);
  }

  /** one plane of an image, between 0 and 1 */
  async function read(
    b: Pick<BesideImage, 'zarr' | 'apart' | 'rgb' | 'dtype'>,
    names: readonly string[],
    f: Frame,
    m: ReturnType<typeof framePlaces>,
    a: AbortSignal,
    told: (n: number, all: number) => void,
  ) {
    const now = core.layers();
    // of channels that are layers of their own the first one that is on
    const at = Math.max(
      0,
      names.findIndex((n) => now.some((l) => l.name === n && l.visible !== false)),
    );
    const layer = viewer.layerManager.managedLayers.find((l) => (l as { name?: string }).name === names[at]);
    const channels = b.apart ? [at] : b.rgb ? [0, 1, 2] : [0];
    const got = await cutOut(layer, b.zarr.axes, { w: f.w, h: f.h, m, channels }, { signal: a, told });
    const range = ends(got.data, got.mask);
    // a value of 0 to 1 as an eye sees it; values of other types than these two are counts, on a dark ground
    const most = b.dtype === 'uint8' ? 255 : b.rgb && b.dtype === 'uint16' ? 65535 : 0;
    const light = !!most && isBright(got.data.filter((_, i) => got.mask[i]).map((v) => shade(v / most)));
    return { data: evened(got.data, range, !b.rgb && b.dtype !== 'uint8'), mask: got.mask, seen: { range, light } };
  }
  async function fit(s: AutoStart, told: (p: AutoStep) => void, a: AbortSignal): Promise<AutoEnd> {
    const b = s.info.beside![s.beside]!;
    const zarr = s.info.zarr?.[0];
    if (!zarr || s.info.zarr!.length !== 1) return { error: 'The first image cannot be read for this.' };
    const z = core.position()[core.dimensionNames().indexOf('z')] ?? 0.5;
    const p = planOf(b, s.info, z, s.side);
    if (typeof p === 'string') return { no: p, say: [] };
    const files = [
      [0, 0],
      [0, 0],
    ];
    const count = (i: number) => (n: number, all: number) => {
      files[i] = [n, all];
      told({ step: 'read', done: files[0]![0]! + files[1]![0]!, total: files[0]![1]! + files[1]![1]! });
    };
    const [fixed, moving] = await Promise.all([
      read({ ...s.info, zarr }, s.layers.other, p.fixed, framePlaces(p, p.fixed, null), a, count(0)),
      read(b, s.layers.own, p.moving, framePlaces(p, p.moving, b.matrix), a, count(1)),
    ]);
    a.throwIfAborted();
    told({ step: 'fit', done: 0, total: 1 });
    const test = o.test?.();
    const r = await fitInWorker(
      o.worker,
      {
        pair: {
          w: p.fixed.w,
          h: p.fixed.h,
          mw: p.moving.w,
          mh: p.moving.h,
          layers: [{ fixed: fixed.data, fixedMask: fixed.mask, moving: moving.data, movingMask: moving.mask }],
        },
        start: startOf(p),
        ...(test ? { test } : {}),
      },
      { signal: a, told: (done) => told({ step: 'fit', done, total: 1 }) },
    );
    if (!r) return { stopped: true };
    last = { ...r, plan: p };
    return { ...resultOf(p, r, b, s.info), plan: p, seen: { other: fixed.seen, own: moving.seen } };
  }
  let last: (FitAnswer & { plan: Plan }) | null = null;

  // ------------------------------------------------------------ before and after
  const copyOf = (i: number, name: string) => `${NAMES[i]}: ${name}`;
  /**
   * In green or magenta, with what the person or Auto gave the image; where nobody set anything, from its darkest to its brightest value. Of a
   * color image its lightness is drawn. On a light ground it is the negative, so that the tissue has the color and not the glass.
   */
  function tinted(l: LayerSpec, side: 'own' | 'other', b: Pick<BesideImage, 'dtype'>): Partial<LayerSpec> {
    const now = (l.shaderControls ?? {}) as Record<string, unknown>;
    const color = COLORS[side];
    const { range, light } = shown!.seen[side];
    if (isColorShader(l.shader)) {
      const d = colorDisplay(now);
      const most = b.dtype === 'uint16' ? 65535 : 255;
      const set = isAsStored(d) ? { ...d, black: shade(range[0] / most), white: shade(range[1] / most) } : { ...d };
      // Auto leaves a dark ground a little light. Here it is black, so that no image has a frame
      if (d.ground === GROUND.dark) set.black += DIM * (set.white - set.black);
      const glass = d.ground === GROUND.unknown ? light : d.ground === GROUND.light;
      const negative = glass !== (d.gray > 0 && d.invert > 0);
      return { shader: colorShader(false, true), shaderControls: { ...withColorDisplay({}, set), color, negative: +negative } };
    }
    const own = isGrayShader(l.shader) && now.value ? (now.value as { range?: unknown[] }) : null;
    const ends = own?.range ?? range;
    const value = { ...own, range: light ? [...ends].reverse() : ends };
    return { shader: grayShader(1), shaderControls: { ...(own ? now : {}), fire: false, value, color } };
  }
  function make(list: readonly LayerSpec[]): LayerSpec[] {
    if (!shown) return [];
    const { info, now, next, layers } = shown;
    return NAMES.flatMap((_, i) =>
      (['other', 'own'] as const).flatMap((side) =>
        layers[side].flatMap((name): LayerSpec[] => {
          const l = list.find((q) => q.name === name);
          if (!l) return [];
          const source = side === 'own' ? besideSource({ ...now, matrix: i ? next : now.matrix }, info) : l.source;
          return [
            {
              ...l,
              name: copyOf(i, name),
              source,
              // said in full: the layer in the view was green or magenta a moment ago
              ...(plain
                ? {
                    visible: l.visible !== false,
                    opacity: l.opacity ?? 0.5,
                    blend: l.blend ?? 'default',
                    shaderControls: l.shaderControls ?? {},
                  }
                : { visible: true, opacity: 1, blend: 'additive', ...tinted(l, side, side === 'own' ? now : info) }),
            } as LayerSpec,
          ];
        }),
      ),
    );
  }
  function groups(all: readonly LayerSpec[]): string[][] {
    const names = all.map((l) => l.name);
    const after = new Set([...shown!.layers.other, ...shown!.layers.own].map((n) => copyOf(1, n)));
    return [names.filter((n) => !after.has(n)), names.filter((n) => after.has(n))];
  }
  function show(s: AutoStart, next: Affine, p: Plan, seen: Seen): void {
    plain = false;
    const bar = viewer.uiControlVisibilityState?.showLayerPanel;
    shown = {
      info: s.info,
      now: s.info.beside![s.beside]!,
      next,
      seen,
      layers: s.layers,
      layout: viewer.layout.toJSON(),
      bar: bar?.value,
      scale: viewer.showScaleBar?.value,
      at: [...viewer.position.value],
      zoom: viewer.crossSectionScale.value,
    };
    core.viewLayers = { make, groups };
    core.refreshViews();
    const g = groups([...core.layers(), ...make(core.layers())]);
    const column = innerWidth < innerHeight;
    // all of what was compared, in each view
    const { fixed: f, dx, dy } = p;
    const mid = { z: p.z, y: f.y + (f.h * dy) / 2, x: f.x + (f.w * dx) / 2 } as Record<string, number>;
    viewer.position.restoreState(core.dimensionNames().map((n, i) => mid[n] ?? shown!.at[i]));
    const [wide, high] = [innerWidth / (column ? 1 : 2), innerHeight / (column ? 2 : 1)];
    viewer.crossSectionScale.restoreState(1.05 * dx * Math.max(f.w / wide, f.h / high));
    viewer.layout.restoreState({
      type: column ? 'column' : 'row',
      children: g.map((layers) => ({ type: 'viewer', layers, layout: 'xy' })),
    });
    if (bar) bar.value = false;
    // the bar under the image, with the scale, is away
    if (viewer.showScaleBar) viewer.showScaleBar.value = true;
    if (!document.getElementById('al-auto-css')) {
      const css = document.createElement('style');
      css.id = 'al-auto-css';
      css.textContent = CSS;
      document.head.append(css);
    }
    document.body.classList.add('al-auto-on');
    heads = NAMES.map((name) => {
      const e = document.createElement('div');
      e.className = 'al-auto';
      e.textContent = name;
      document.body.append(e);
      return e;
    });
    place();
    quiet = viewer.display.updateFinished?.add(place) ?? null;
    still = viewer.state.changed.add(follow);
  }
  function place(): void {
    const views = [...document.querySelectorAll<HTMLElement>('.neuroglancer-layer-group-viewer')];
    heads.forEach((e, i) => {
      const r = views[i]?.getBoundingClientRect();
      e.hidden = !r;
      if (r) Object.assign(e.style, { left: `${r.left}px`, top: `${r.top}px` });
    });
  }
  /** one view again, with the person's layers as they were */
  function close(): void {
    work?.abort();
    if (!shown) return;
    const { layout, bar, scale, at, zoom } = shown;
    shown = null;
    quiet?.();
    still?.();
    heads.forEach((e) => e.remove());
    heads = [];
    document.body.classList.remove('al-auto-on');
    viewer.layout.restoreState(layout ?? 'xy');
    viewer.position.restoreState(at);
    viewer.crossSectionScale.restoreState(zoom);
    core.viewLayers = null;
    core.refreshViews();
    const ui = viewer.uiControlVisibilityState?.showLayerPanel;
    if (ui) ui.value = bar;
    if (viewer.showScaleBar) viewer.showScaleBar.value = scale ?? true;
  }
  return {
    /** before and after are on screen */
    get on() {
      return !!shown;
    },
    /** the images are loaded so far that they can be read */
    loaded: (names: readonly string[]): boolean =>
      names.some((n) => openParts(viewer.layerManager.managedLayers.find((l) => (l as { name?: string }).name === n)) > 0),
    get busy() {
      return !!work;
    },
    /** what the worker found last (tests) */
    get last() {
      return last;
    },
    layout: (): unknown => shown?.layout ?? 'xy',
    /** Fits the image, and shows before and after when the fit is one to look at. */
    async start(s: AutoStart, told: (p: AutoStep) => void = () => {}): Promise<AutoEnd> {
      const why =
        work || shown ? 'Two images are being aligned already.' : !s.info.beside?.[s.beside] ? 'This image is not open.' : o.waits();
      if (why) return { error: why };
      const own = (work = new AbortController());
      try {
        const r = await fit(s, told, own.signal);
        if (own.signal.aborted) return { stopped: true };
        if ('hand' in r && r.hand) {
          const late = o.waits();
          if (late) return { error: late };
          const laid = layByHand(s.info.beside![s.beside]!, r.hand, s.info);
          if (typeof laid === 'string') return { error: laid };
          show(s, laid.matrix, r.plan!, r.seen!);
        }
        return r;
      } catch (e) {
        return own.signal.aborted ? { stopped: true } : { error: `The images could not be aligned: ${(e as Error)?.message ?? e}` };
      } finally {
        work = null;
      }
    },
    /** `own`: the images with their own colors, as in the view before; else green and magenta */
    colors(own: boolean): void {
      plain = own;
      if (shown) core.refreshViews();
    },
    /** stops the work, or ends the two views */
    close,
  };
}
