// UI modes (issue #19, docs/design/UI-MODES.md): the pure part. The mode table, the mode in links (`ui.app` plus small
// per-mode state, section 9), what a mode switch does to the Neuroglancer layout and chrome (section 6), the Annotate
// palette keys and the blind rule. No DOM, no viewer: unit
// tested in node (packages/app/test/modes.test.ts); the DOM side is ui.ts.
import type { Arrangement } from '../arrange.js';
import type { Layout, UiVisibility } from '../../../core/src/layout.js';

export const MODES = ['explore', 'annotate', 'review', 'workbench'] as const;
export type ModeName = (typeof MODES)[number];
/** the modes the top bar shows. Workbench is going away (#450): it opens at ?app=workbench, and for code that waits for a yes */
export const SHOWN_MODES = ['explore', 'annotate', 'review'] as const satisfies readonly ModeName[];
export const isMode = (x: unknown): x is ModeName => typeof x === 'string' && (MODES as readonly string[]).includes(x);

export interface ModeSpec {
  label: string;
  /** what the mode is for, shown as the switch's tooltip */
  hint: string;
  /** Neuroglancer layout on entering the mode the first time: a layout, or 'keep' (the current one) */
  layout: Layout | 'keep';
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
  review: ReviewLinkState | null;
  explore: ExploreList;
}

export const DEFAULT_ANNOTATE: AnnotateState = { task: 'regions', cls: 5, stroke: 'add', blind: false };

export function newSession(mode: ModeName = 'explore'): ModeSession {
  return {
    mode,
    layouts: {},
    annotate: { ...DEFAULT_ANNOTATE },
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
 * links included, open in Explore. So does a view that was shared from Workbench: only `?app=workbench` opens that (#450),
 * and it does so for any link, as no button leads there.
 * Untrusted input: every field is checked and anything malformed falls back to its default.
 */
export function decodeModes(ui: unknown, search: string): DecodedModes {
  const q = new URLSearchParams(search);
  const u = obj(ui);
  const asked = q.get('app');
  const raw = asked === 'workbench' ? asked : ((u.app === 'workbench' ? null : u.app) ?? asked ?? undefined);
  const session = newSession();
  let notice = '';
  if (raw !== undefined) {
    if (isMode(raw)) session.mode = raw;
    else notice = `This link names an unknown mode (${JSON.stringify(String(raw).slice(0, 40))}); opened in Explore.`;
  }
  session.annotate = decodeAnnotate(u.annotate);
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

/** The `ui` keys a link carries for the modes (merged into the shell's own `ui` object). Workbench is never named (#450). */
export function encodeModes(s: ModeSession): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(s.mode === 'workbench' ? {} : { app: s.mode }), annotate: { ...s.annotate } };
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
/** the one panel with the settings of the image: its name, its key and what the button says (#374) */
export const DISPLAY = { name: 'Display', key: 'C', title: 'Black and white point, color and more of the image (key C)' } as const;

/** opens the tab with the models (#450) */
export const RUN_KEY = 'R';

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
      ['Wheel or , .', 'plane before, next plane (also Page Up, Page Down); with Shift + , . ten planes'],
      ['F', 'next stain'],
      ['M', 'hide or show model results'],
      [RUN_KEY, 'Run: a model finds shapes for you to check'],
      [DISPLAY.key, `${DISPLAY.name}: how the image is shown`],
      [`Shift + ${DISPLAY.key}`, 'Auto: black and white point from the part in view'],
      ['I', 'even illumination on or off'],
      ['Shift + H', 'show or hide the fill of all annotations'],
    ],
  },
];

/** a layout made of layer groups (images side by side, or one of them alone: `viewer`). It names layers that go with the views, so it is not
 *  a layout to come back to */
export const isGroupLayout = (l: Layout | undefined): boolean =>
  !!l && typeof l === 'object' && ['row', 'column', 'viewer'].includes(String(l.type));

export interface SwitchPlan {
  session: ModeSession;
  /** the layout to restore, or null to keep the current one */
  layout: Layout | null;
  ui: Required<UiVisibility>;
}

/**
 * Switch `s` to mode `to`. `current` is the viewer's layout now (remembered for the mode being left). Idempotent:
 * switching to the mode already shown gives the same layout and chrome again.
 */
export function planSwitch(s: ModeSession, to: ModeName, current: Layout | undefined): SwitchPlan {
  const session: ModeSession = { ...s, layouts: { ...s.layouts }, mode: to };
  if (current !== undefined && s.mode !== to) session.layouts[s.mode] = current;
  const spec = MODE_SPECS[to];
  let layout: Layout | null;
  if (session.layouts[to] !== undefined && !isGroupLayout(session.layouts[to])) layout = session.layouts[to] ?? null;
  else if (spec.layout === 'keep') layout = isGroupLayout(current) ? (session.layouts.explore ?? 'xy') : null;
  else layout = spec.layout;
  if (layout !== null && isGroupLayout(layout)) layout = 'xy';
  return { session, layout, ui: { ...spec.ui } };
}

// ---------------------------------------------------------------- layers

export interface LayerLike {
  name: string;
  type?: string;
  visible?: boolean;
}
// `hwseg ` is the result-layer prefix of links made before the rename (#177): still recognized, never written
const MODEL_LAYER = /^(allineate |hwseg |python )/;
/** this page's own tracing layers */
export const isTraceLayer = (l: LayerLike): boolean => l.name.startsWith('trace: ') || /^trace outlines(: |$)/.test(l.name);
/** model and Python result layers (a view of its own in a view set, Annotate's reference overlay, hidden in blind mode) */
export const isResultLayer = (l: LayerLike): boolean => (l.type === 'segmentation' && !isTraceLayer(l)) || MODEL_LAYER.test(l.name);

// ---------------------------------------------------------------- Annotate

/** palette entries: each class with its number key (1-9, in the label set's order) */
export const paletteKeys = (classes: readonly number[]): { cls: number; key: string | null }[] =>
  classes.map((cls, i) => ({ cls, key: i < 9 ? String(i + 1) : null }));

/** Blind mode hides every visible layer that is not an image and not this page's own tracing (model, Python, other labels). */
export const blindHides = (layers: readonly LayerLike[]): string[] =>
  layers.filter((l) => l.visible !== false && l.type !== 'image' && !isTraceLayer(l)).map((l) => l.name);
