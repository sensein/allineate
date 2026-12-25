// UI modes (issue #19, docs/design/UI-MODES.md): the pure part. The mode table, the mode in links (`ui.app` plus small
// per-mode state, section 9), what a mode switch does to the Neuroglancer layout and chrome (section 6), the Compare
// layout (two linked layer groups, section 8), the Annotate palette keys and the blind rule. No DOM, no viewer: unit
// tested in node (packages/app/test/modes.test.ts); the DOM side is ui.ts.
import type { Arrangement } from '../arrange.js';
import type { Layout, UiVisibility } from '../../../core/src/layout.js';

export const MODES = ['explore', 'annotate', 'compare', 'review', 'workbench'] as const;
export type ModeName = (typeof MODES)[number];
export const isMode = (x: unknown): x is ModeName => typeof x === 'string' && (MODES as readonly string[]).includes(x);

export interface ModeSpec {
  label: string;
  /** what the mode is for, shown as the switch's tooltip */
  hint: string;
  /** Neuroglancer layout on entering the mode the first time: a layout, 'keep' (the current one), or 'compare' (built from the A/B pairing) */
  layout: Layout | 'keep' | 'compare';
  ui: Required<UiVisibility>;
}

export const MODE_SPECS: Record<ModeName, ModeSpec> = {
  explore: {
    label: 'Explore',
    hint: 'Browse the samples and stains of DANDI 000108; open one in the viewer',
    layout: 'keep',
    ui: { showTopBar: null, showLayerPanel: null },
  },
  annotate: { label: 'Annotate', hint: 'Trace regions plane by plane', layout: 'xy', ui: { showTopBar: false, showLayerPanel: false } },
  compare: { label: 'Compare', hint: 'Two linked views side by side', layout: 'compare', ui: { showTopBar: null, showLayerPanel: null } },
  review: {
    label: 'Review',
    hint: 'Judge labeled structures, or a queue of views',
    layout: 'xy',
    ui: { showTopBar: false, showLayerPanel: false },
  },
  workbench: {
    label: 'Workbench',
    hint: 'All controls, and Python on the view',
    layout: 'keep',
    ui: { showTopBar: null, showLayerPanel: null },
  },
};

// ---------------------------------------------------------------- per-mode state

export type Stroke = 'add' | 'subtract';
export interface AnnotateState {
  task: string;
  cls: number;
  stroke: Stroke;
  blind: boolean;
}
export const LINK_KEYS = ['position', 'zoom', 'plane'] as const;
export type LinkKey = (typeof LINK_KEYS)[number];
export interface CompareState {
  a: string[];
  b: string[];
  link: LinkKey[];
}
export interface ReviewLinkState {
  /** seed of the random queue (the queue is rebuilt from it and the open slab), and the cursor */
  seed: number;
  i: number;
}

/** what Explore's list can be grouped and ordered by (#272); the first order is where it starts */
export const EXPLORE_GROUPS = ['dataset', 'subject', 'contrast', 'region', 'month'] as const;
/** where the browser keeps the person's groups and order */
export const ARRANGE_KEY = 'hw-explore-arrange';
export const EXPLORE_ORDERS = ['position', 'section', 'date'] as const;
export const EXPLORE_FILTERS = ['dataset', 'subject', 'contrast', 'region', 'text'] as const;
/** how Explore's list stands, as a link gives it: `ui.explore`, or `?explore=` for the list without a view (entries: entries.ts) */
export interface ExploreList extends Arrangement {
  filter: Partial<Record<(typeof EXPLORE_FILTERS)[number], string>>;
}

export interface ModeSession {
  mode: ModeName;
  /** the person's last layout in each mode (a mode remembers it when left) */
  layouts: Partial<Record<ModeName, Layout>>;
  annotate: AnnotateState;
  compare: CompareState;
  review: ReviewLinkState | null;
  explore: ExploreList;
}

export const DEFAULT_ANNOTATE: AnnotateState = { task: 'regions', cls: 5, stroke: 'add', blind: false };
export const DEFAULT_COMPARE: CompareState = { a: [], b: [], link: [...LINK_KEYS] };

export function newSession(mode: ModeName = 'explore'): ModeSession {
  return {
    mode,
    layouts: {},
    annotate: { ...DEFAULT_ANNOTATE },
    compare: { ...DEFAULT_COMPARE, link: [...LINK_KEYS] },
    review: null,
    explore: { group: [], order: EXPLORE_ORDERS[0], filter: {} },
  };
}

// ---------------------------------------------------------------- links

export interface DecodedModes {
  session: ModeSession;
  /** a message for the status line (an unknown mode in the link), or '' */
  notice: string;
}

const strings = (x: unknown): string[] =>
  (Array.isArray(x) ? x : typeof x === 'string' ? [x] : []).filter((s): s is string => typeof s === 'string').slice(0, 64);
const obj = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
const parsed = (x: string | null): unknown => {
  try {
    return x ? (JSON.parse(x) as unknown) : undefined;
  } catch {
    return undefined;
  }
};
const int = (x: unknown, lo: number, hi: number): number | null =>
  Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi ? (x as number) : null;

/**
 * Read the mode from a link: the `ui` object of `#s=` and the query string (`?app=<mode>`). Links without a mode, older
 * links included, open in Explore. Untrusted input: every field is checked and anything malformed falls back to its
 * default.
 */
export function decodeModes(ui: unknown, search: string): DecodedModes {
  const q = new URLSearchParams(search);
  const u = obj(ui);
  const raw = u.app ?? q.get('app') ?? undefined;
  const session = newSession();
  let notice = '';
  if (raw !== undefined) {
    if (isMode(raw)) session.mode = raw;
    else
      notice = `This link names an unknown mode${typeof raw === 'string' ? ` (${JSON.stringify(raw.slice(0, 40))})` : ''}; opened in Explore.`;
  }
  session.annotate = decodeAnnotate(u.annotate);
  const cm = obj(u.compare);
  session.compare.a = strings(cm.a);
  session.compare.b = strings(cm.b);
  if (Array.isArray(cm.link)) session.compare.link = LINK_KEYS.filter((k) => (cm.link as unknown[]).includes(k));
  const rv = obj(u.review);
  const seed = int(rv.seed, 0, 2 ** 31 - 1);
  if (seed !== null) session.review = { seed, i: int(rv.i, 0, 9999) ?? 0 };
  const ex = obj(u.explore ?? parsed(q.get('explore')));
  session.explore.group = [...new Set(strings(ex.group))].filter((k) => (EXPLORE_GROUPS as readonly string[]).includes(k)).slice(0, 2);
  session.explore.order = EXPLORE_ORDERS.find((k) => k === ex.order) ?? EXPLORE_ORDERS[0];
  const wanted = obj(ex.filter);
  for (const k of EXPLORE_FILTERS) {
    const v = wanted[k];
    if (typeof v === 'string' && v.trim() && v.length <= 80) session.explore.filter[k] = v.trim();
  }
  return { session, notice };
}

/**
 * Annotate's state from a link or a project file (`ui.annotate`): each field is checked, and a missing or malformed one keeps
 * its value in `base`. Project files also keep the tracing tool, label and hidden shapes there (issue #253); the shell applies
 * those (packages/annotate/src/project.ts, readAnnotateSettings).
 */
export function decodeAnnotate(x: unknown, base: AnnotateState = DEFAULT_ANNOTATE): AnnotateState {
  const an = obj(x);
  const out: AnnotateState = { ...base };
  if (typeof an.task === 'string' && an.task.length <= 40) out.task = an.task;
  const cls = int(an.cls, 0, 255);
  if (cls !== null) out.cls = cls;
  if (an.stroke === 'add' || an.stroke === 'subtract') out.stroke = an.stroke;
  if (typeof an.blind === 'boolean') out.blind = an.blind;
  return out;
}

/** The `ui` keys a link carries for the modes (merged into the shell's own `ui` object). */
export function encodeModes(s: ModeSession): Record<string, unknown> {
  const out: Record<string, unknown> = { app: s.mode, annotate: { ...s.annotate } };
  if (s.compare.a.length || s.compare.b.length) out.compare = { a: [...s.compare.a], b: [...s.compare.b], link: [...s.compare.link] };
  if (s.review) out.review = { ...s.review };
  const { group, order, filter } = s.explore;
  const filtered = Object.keys(filter).length > 0;
  if (group.length || order !== EXPLORE_ORDERS[0] || filtered)
    out.explore = { group: [...group], order, ...(filtered ? { filter: { ...filter } } : {}) };
  return out;
}

// ---------------------------------------------------------------- switching

// ---------------------------------------------------------------- Annotate's tools and keys

export interface Tool {
  /** the name on the button */
  name: string;
  /** #trace-tool's value */
  id: string;
  key: string;
  how: string;
}
export const TOOLS: readonly Tool[] = [
  { name: 'Select', id: 'edit', key: 'v', how: 'drag to move the image, click a shape to select it, drag its points' },
  { name: 'Freehand', id: 'freehand', key: 'd', how: 'drag to draw a line; end where you started to close it' },
  { name: 'Polygon', id: 'polygon', key: 'p', how: 'click the corners; Enter ends, the first corner closes' },
];
/** The list of keys in Annotate (the ? key). The tools come from TOOLS, so that the list and the keys are one. */
export const KEY_LIST: readonly { title: string; keys: readonly (readonly [string, string])[] }[] = [
  { title: 'Tools', keys: TOOLS.map((t) => [t.key.toUpperCase(), `${t.name}: ${t.how}`] as const) },
  {
    title: 'While you draw',
    keys: [
      ['Enter', 'finish the shape'],
      ['Backspace', 'take back the last point'],
      ['Esc', 'cancel the shape; once more: back to Select'],
      ['1 to 9', 'choose a label'],
      ['A or S', 'close and fill: add, or cut out'],
    ],
  },
  {
    title: 'Changes',
    keys: [
      ['Ctrl or Cmd + Z', 'undo; with Shift: do it again'],
      ['Shift + drag', 'move the selected shape'],
      ['Delete', 'delete the selected shape, or the point you chose'],
      ['H', 'hide or show the selected shape'],
      ['Ctrl or Cmd + S', 'save the project'],
    ],
  },
  {
    title: 'The image',
    keys: [
      ['Space + drag', 'always moves the image; so does the middle button'],
      ['Ctrl + wheel', 'zoom (or pinch)'],
      ['Wheel or , .', 'plane before, next plane; with Shift + , . ten planes'],
      ['F', 'next stain'],
      ['M', 'hide or show model results'],
      ['I', 'even illumination on or off'],
    ],
  },
];

/** a layout made of layer groups (Compare's row): not a layout to come back to outside Compare */
export const isGroupLayout = (l: Layout | undefined): boolean => !!l && typeof l === 'object' && (l.type === 'row' || l.type === 'column');

export interface SwitchPlan {
  session: ModeSession;
  /** the layout to restore, or null to keep the current one */
  layout: Layout | null;
  ui: Required<UiVisibility>;
}

/**
 * Switch `s` to mode `to`. `current` is the viewer's layout now (remembered for the mode being left); `compare` is the
 * Compare layout for the session's pairing (built by the caller from the layers that exist). Idempotent: switching to the
 * mode already shown gives the same layout and chrome again.
 */
export function planSwitch(s: ModeSession, to: ModeName, current: Layout | undefined, compare: Layout): SwitchPlan {
  const session: ModeSession = { ...s, layouts: { ...s.layouts }, mode: to };
  if (current !== undefined && s.mode !== to) session.layouts[s.mode] = current;
  const spec = MODE_SPECS[to];
  let layout: Layout | null;
  if (spec.layout === 'compare') layout = compare;
  else if (session.layouts[to] !== undefined && !isGroupLayout(session.layouts[to])) layout = session.layouts[to] ?? null;
  else if (spec.layout === 'keep') layout = isGroupLayout(current) ? (session.layouts.explore ?? 'xy') : null;
  else layout = spec.layout;
  if (layout !== null && isGroupLayout(layout) && spec.layout !== 'compare') layout = 'xy';
  return { session, layout, ui: { ...spec.ui } };
}

// ---------------------------------------------------------------- Compare

export interface LayerLike {
  name: string;
  type?: string;
  visible?: boolean;
}
export interface CameraLike {
  position?: number[];
  crossSectionScale?: number;
  crossSectionOrientation?: number[];
}

// `hwseg ` is the result-layer prefix of links made before the rename (#177): still recognized, never written
const MODEL_LAYER = /^(allineate |hwseg |python )/;
/** this page's own tracing layers */
export const isTraceLayer = (l: LayerLike): boolean => l.name.startsWith('trace: ') || l.name === 'trace outlines';
/** model and Python result layers (Compare's B side, Annotate's reference overlay, hidden in blind mode) */
export const isResultLayer = (l: LayerLike): boolean => (l.type === 'segmentation' && !isTraceLayer(l)) || MODEL_LAYER.test(l.name);

/**
 * The default pairing: A = everything but the model results, B = the image layers and the model results. Layers that are
 * hidden are on neither side. Two stains without a result go one to each side instead (`opensOnStains`).
 */
export function defaultPairing(layers: readonly LayerLike[]): { a: string[]; b: string[] } {
  const shown = layers.filter((l) => l.visible !== false);
  const a = shown.filter((l) => !isResultLayer(l)).map((l) => l.name);
  const b = shown.filter((l) => l.type === 'image' || isResultLayer(l)).map((l) => l.name);
  return { a, b };
}

/** Keep only the names that exist (a layer group that names a missing layer fails to restore), in the layer list's order. */
export function pairingFor(c: CompareState, layers: readonly LayerLike[]): { a: string[]; b: string[] } {
  const names = layers.map((l) => l.name);
  const keep = (want: string[]) => names.filter((n) => want.includes(n));
  let { a, b } = { a: keep(c.a), b: keep(c.b) };
  if (!a.length && !b.length) ({ a, b } = defaultPairing(layers));
  return { a, b };
}

// ---------------------------------------------------------------- Compare presets (#151)

export const COMPARE_EXPLAINER =
  'Compare shows two sets of layers side by side, A on the left and B on the right, in views linked by position, zoom and plane. ' +
  'Pick a preset, or tick the layers of each side.';
export const COMPARE_EMPTY = 'Run a model or draw an annotation to compare.';
export type PresetId = 'model-vs-labels' | 'two-stains' | 'two-models' | 'two-annotators';
export interface Preset {
  id: PresetId;
  label: string;
  /** what each side shows, or why the preset is not available */
  hint: string;
  enabled: boolean;
  a: string[];
  b: string[];
  /** layers to make visible (a channel that opened hidden) */
  show: string[];
}
export interface ChannelLike {
  stain: string;
  layer: string;
}
/** this page's traced labels: the filled label layers (an outline layer alone, with no fill, is not labels yet) */
export const isLabelLayer = (l: LayerLike): boolean => l.name.startsWith('trace: ');

/**
 * The presets for the layers in the view. `channels` are the stains the shell opened (main first). A side always carries an
 * image under its labels or results, so each view is readable on its own.
 */
export function comparePresets(layers: readonly LayerLike[], channels: readonly ChannelLike[] = []): Preset[] {
  const names = new Set(layers.map((l) => l.name));
  const chans = channels.filter((c) => names.has(c.layer));
  const image = chans[0]?.layer ?? layers.find((l) => l.type === 'image')?.name;
  const base = image ? [image] : [];
  const results = layers.filter(isResultLayer).map((l) => l.name);
  const labels = layers.filter(isLabelLayer).map((l) => l.name);
  const outlines = layers.filter((l) => l.name === 'trace outlines').map((l) => l.name);
  const need = (what: string[]) => `Needs ${what.join(' and ')}.`;
  const mvl = !!results.length && !!labels.length;
  return [
    {
      id: 'model-vs-labels',
      label: 'Model output vs your labels',
      enabled: mvl,
      hint: mvl
        ? `A: your labels (${labels.join(', ')}); B: ${results[0]}`
        : need([
            ...(results.length ? [] : ['a model result (run a model in Workbench)']),
            ...(labels.length ? [] : ['your labels (draw in Annotate)']),
          ]),
      a: mvl ? [...base, ...labels, ...outlines] : [],
      b: mvl ? [...base, results[0]!] : [],
      show: mvl ? [results[0]!, ...labels] : [],
    },
    {
      id: 'two-stains',
      label: chans.length >= 2 ? `Two stains of the same slab (${chans[0]!.stain} vs ${chans[1]!.stain})` : 'Two stains of the same slab',
      enabled: chans.length >= 2,
      hint:
        chans.length >= 2
          ? `A: ${chans[0]!.stain}; B: ${chans[1]!.stain}`
          : need(['a sample with two or more stains (open one in Explore)']),
      a: chans.length >= 2 ? [chans[0]!.layer] : [],
      b: chans.length >= 2 ? [chans[1]!.layer] : [],
      show: chans.length >= 2 ? [chans[0]!.layer, chans[1]!.layer] : [],
    },
    {
      id: 'two-models',
      label: 'Two models',
      enabled: results.length >= 2,
      hint: results.length >= 2 ? `A: ${results[0]}; B: ${results[1]}` : need(['two model results (run two models in Workbench)']),
      a: results.length >= 2 ? [...base, results[0]!] : [],
      b: results.length >= 2 ? [...base, results[1]!] : [],
      show: results.length >= 2 ? [results[0]!, results[1]!] : [],
    },
    {
      id: 'two-annotators',
      label: "Two annotators' labels",
      enabled: false,
      hint: 'Needs #25: labels from more than one annotator in one view.',
      a: [],
      b: [],
      show: [],
    },
  ];
}

/** Compare opens on two stains side by side when there are two, unless a result is there to be compared. */
export const opensOnStains = (layers: readonly LayerLike[], channels: readonly ChannelLike[] = []): boolean =>
  !layers.some(isResultLayer) && comparePresets(layers, channels).some((p) => p.id === 'two-stains' && p.enabled);

/** Nothing to compare yet: no model result, no labels, and a single stain. */
export const compareIsEmpty = (layers: readonly LayerLike[], channels: readonly ChannelLike[] = []): boolean =>
  !comparePresets(layers, channels).some((p) => p.enabled);

/**
 * Neuroglancer's row of two layer-group viewers (UI-MODES.md section 8). A group without a key is linked to the root;
 * an unlinked key carries the current value so the group starts where the root is.
 */
export function compareLayout(a: readonly string[], b: readonly string[], link: readonly LinkKey[], cam: CameraLike): Layout {
  const group = (layers: readonly string[]): Record<string, unknown> => {
    const g: Record<string, unknown> = { type: 'viewer', layers: [...layers], layout: 'xy' };
    if (!link.includes('position') && cam.position) g.position = { link: 'unlinked', value: [...cam.position] };
    if (!link.includes('zoom') && cam.crossSectionScale !== undefined)
      g.crossSectionScale = { link: 'unlinked', value: cam.crossSectionScale };
    if (!link.includes('plane') && cam.crossSectionOrientation)
      g.crossSectionOrientation = { link: 'unlinked', value: [...cam.crossSectionOrientation] };
    return g;
  };
  return { type: 'row', children: [group(a), group(b)] };
}

/**
 * Layers that neither group lists. Neuroglancer drops a layer that no layer group of the layout names, so Compare keeps
 * these at the end of group A, hidden, until the person picks them again (or leaves Compare).
 */
export const parkedLayers = (layers: readonly LayerLike[], a: readonly string[], b: readonly string[]): string[] =>
  layers.map((l) => l.name).filter((n) => !a.includes(n) && !b.includes(n));

/** The person's A / B lists from a Compare layout's groups: the parked layers (in A) are not theirs. */
export const unpark = (p: { a: string[]; b: string[] }, parked: readonly string[]): { a: string[]; b: string[] } => ({
  a: p.a.filter((n) => !parked.includes(n)),
  b: p.b,
});

/** The A / B layer lists of a Compare layout as Neuroglancer reports it (after the person edited a group), or null. */
export function pairingOf(layout: Layout | undefined): { a: string[]; b: string[] } | null {
  if (!layout || typeof layout !== 'object' || layout.type !== 'row' || !Array.isArray(layout.children) || layout.children.length !== 2)
    return null;
  const [ga, gb] = layout.children.map((c) => strings(obj(c).layers));
  return ga && gb ? { a: ga, b: gb } : null;
}

// ---------------------------------------------------------------- Annotate

/** palette entries: each class with its number key (1-9, in the label set's order) */
export const paletteKeys = (classes: readonly number[]): { cls: number; key: string | null }[] =>
  classes.map((cls, i) => ({ cls, key: i < 9 ? String(i + 1) : null }));

/** the class a number key selects, or null */
export function classForKey(key: string, classes: readonly number[]): number | null {
  if (!/^[1-9]$/.test(key)) return null;
  return classes[+key - 1] ?? null;
}

/** Blind mode hides every visible layer that is not an image and not this page's own tracing (model, Python, other labels). */
export const blindHides = (layers: readonly LayerLike[]): string[] =>
  layers.filter((l) => l.visible !== false && l.type !== 'image' && !isTraceLayer(l)).map((l) => l.name);
