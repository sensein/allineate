// UI modes (issues #19, #176): the DOM side, the page's only layout (demo/shell.js always loads this module). A mode is a
// layout of the same page (UI-MODES.md section 6): switching changes CSS grid areas, which existing controls are shown
// where, Neuroglancer's layout and chrome, and some layer visibility. It never reloads or moves the Neuroglancer frame
// (moving an iframe in the DOM reloads it), so the view, the layers, the traced labels with their undo history and the
// Python runtime survive a switch.
//
// The existing controls keep their ids and handlers (demo/shell.js): this module moves them into the mode panels once, at
// start, before the Neuroglancer frame loads, and drives them by setting their value and dispatching `change`.
import type { LayerSpec } from '../../../core/src/layers.js';
import { cutAxis, type ViewState } from '../../../core/src/view.js';
import {
  getLayout,
  setCamera,
  setLayersVisible,
  setLayout,
  setUiVisibility,
  type Layout,
  type NgLayoutViewerLike,
} from '../../../core/src/layout.js';
import {
  chipText,
  fillText,
  lockedText,
  outlineText,
  drawMarks,
  drawScale,
  icon,
  labelName,
  placeText,
  markAt,
  planeMarks,
  umPerPixel,
  zoomBy,
  type Mark,
  type Region,
  type ZoomViewer,
} from './annotate-bars.js';
import { labelAtPointer, type PointerAt, type RegionAt, type ShapeAt } from './at-pointer.js';
import type { OverlayViewer } from '../structures/overlay.js';
import { annotatePanel, type Label, type PanelRegion } from './annotate-panel.js';
import { shownText } from '../../../annotate/src/project.js';
import { commentsPanel } from './comments-panel.js';
import type { Rec } from '../../../annotate/src/comments.js';
import { BUILT_IN } from './catalog.js';
import { adopt, byId, download, h, isTextField, section, setControl } from './dom.js';
import { buildExplore, type Channel, type ExploreShell, type OtherSlab } from './explore.js';
import { modesCss, safeLayout, startsEmpty } from './first.js';
import { installStart, type Kept } from './start-panel.js';
import {
  PANE_KEY,
  PANE_MIN_H,
  PANE_MIN_W,
  clampPane,
  defaultPane,
  nudgePane,
  parsePane,
  serializePane,
  type PaneState,
  LIST_KEY,
  nextListWidth,
  stepListWidth,
  type ListWidth,
} from './pane.js';
import {
  DECISION_KEYS,
  DECISIONS,
  REASONS,
  decide,
  emptyReview,
  exportReview,
  progress,
  randomQueue,
  readQueue,
  reviewCsv,
  sameStrips,
  slabTitle,
  step,
  type Decision,
  type ReviewSlab,
  type ReviewState,
} from './review.js';
import { busy, COMPARE } from './busy.js';
import { runPanel, type RunDeps, type RunHook } from './run-panel.js';
import { installStructures, type ReviewShell, type StructuresApi } from '../structures/panel.js';
import {
  MODE_SPECS,
  SHOWN_MODES,
  blindHides,
  decodeAnnotate,
  ARRANGE_KEY,
  decodeModes,
  encodeModes,
  isResultLayer,
  paletteKeys,
  planSwitch,
  KEY_LIST,
  RUN_KEY,
  TOOLS,
  type ModeName,
  type ModeSession,
  DISPLAY,
} from './state.js';

interface Thickness {
  planes: number;
  /** so many that shapes on planes nearby fall together */
  coarse: boolean;
  um: number | null;
  /** the first shape has fixed it */
  fixed: boolean;
  shapes: number;
  /** undo could still bring shapes back */
  history: boolean;
  /** the zoom at which a first shape gets thin planes */
  scale: number;
}
interface TraceLike extends NonNullable<RunHook['trace']> {
  hideProposals?(on: boolean): void;
  shapes?(): unknown[];
  set(o: Record<string, unknown>): unknown;
  readonly status: string;
  readonly canUndo?: boolean;
  undo?(): boolean;
  redo?(): boolean;
  clear?(): void;
  /** how many image planes one label plane takes in (demo/trace-ui.js) */
  thickness?(axis: string): Promise<Thickness>;
  info?(): { drawing?: boolean };
  /** true while a shape is drawn: the plane stays, and the person is told why */
  hold?(): boolean;
  wait?(keys: ((e: KeyboardEvent, typing: boolean) => boolean) | null, why?: string): void;
  /** Space is held: a drag moves the image */
  hand?(on: boolean): void;
  draftPress?(key: string): boolean;
  /** the shape that Select works on */
  selection?(): { id: string; vertex: number | null } | null;
  /** lines drawn with Neuroglancer's own tool, which are no shapes yet */
  ngLines?(): number;
  select?(id: string | null): unknown;
  deleteKey?(e: KeyboardEvent): void;
  /** the shapes whose area holds a point of the frame (client pixels), the smallest first; null while the person draws or drags */
  at?(x: number, y: number): ShapeAt[] | null;
  readonly did?: string;
  /** what the page calls the shapes and the stains, for the names on dashed outlines */
  naming?: { names(): Map<string, string>; stain(): string };
  /** every shape as the list shows it */
  regions?(): Region[];
  /** how many shapes of the saved file wait for the person's approval of their layer, after a reload (#531) */
  readonly waiting?: number;
  setHidden?(id: string, on: boolean): boolean;
  setHiddenAll?(ids: string[], on: boolean): boolean;
  showOnly?(ids: string[] | null): void;
  edit?(id: string, op: Record<string, unknown>): Promise<unknown>;
  options?(): { label?: { text: string; source?: string } | null; annotator?: string };
  /** what people said about a shape (#462) */
  records?(id: string): readonly Rec[];
  /** a record that was written in this tab */
  wrote?(id: string): boolean;
}
interface CoreLike {
  viewer: NgLayoutViewerLike & { display?: { isReady(): boolean } };
  state(): ViewState;
  layers(): LayerSpec[];
  position(): number[];
}
interface HookLike extends Omit<RunHook, 'ready' | 'trace'> {
  ready?: boolean;
  core?: CoreLike;
  trace?: TraceLike;
  /** images of a stack side by side (#280); while two are aligned, undo is theirs */
  views?: { on: boolean; info(): { align?: unknown } };
  /** the model run on screen when it covered only part of its view (#421), in tiles */
  partial?(): { used: number; tiles: number } | null;
}
/** The slab on screen (demo/shell.js sets it together with the layers) */
export interface SlabName {
  sub: string;
  stain: string;
  sample: string;
  session: string;
  mode: string;
  /** an opened image (mode 'image'): its name, its id, and whether it is a file on the person's computer */
  name?: string;
  imageId?: string;
  local?: boolean;
}
export interface ShellLike extends ExploreShell {
  regions?: { mark?(e: PointerAt | null): RegionAt | null };
  openImage?(spec: unknown): Promise<unknown>;
  hook(): HookLike | null | undefined;
  /** the label of new shapes, and how to choose another (demo/shell.js) */
  currentLabel?(): Label;
  /** the label of a class of the label set in use, as it is stored */
  classLabel?(cls: number): Label;
  chooseLabel?(l: Label): void;
  /** a class takes the place of a typed label; Undo brings the label back */
  dropPicked?(): void;
  stainOf?(r: PanelRegion): string;
  goToShape?(r: PanelRegion): void;
  /** the page's question before unsaved work goes (demo/shell.js): true when the person goes on without it */
  askReview?(decisions: number): Promise<boolean | null>;
  askShape?(): Promise<boolean | null>;
  /** changes that a project file would hold and none does yet */
  readonly unsavedCount?: number;
  runCodes?: { put(sha256: string, code: string): void };
  /** aligning two images that are open together by software (issue #654) */
  align?: RunDeps['align'];
  keepNow?(): Promise<boolean>;
  /** switch even illumination on or off (#273) */
  toggleEven?(): void;
  /** the fill of the annotations on screen, on or off (demo/fill-ui.js) */
  toggleFill?(): void;
  /** images of a stack are side by side (#280): the page places the views itself, in every mode */
  readonly ownsLayout?: boolean;
  /** the mode is about to change: views that the next mode does not have are put aside (#306) */
  beforeMode?(to: ModeName): void;
  /** true while a view set shows the images, whatever is ticked in the list of channels (#306) */
  readonly viewSetOn?: boolean;
  /** the stains of the slab, those on screen, and a stain put on screen in the one view (#306) */
  stainButtons?(): { all: string[]; on: string[] } | null;
  /** the plane in the middle of a slab at this place, and how far it is; null: no slab with a measured depth */
  middle?(): Promise<number | null>;
  middleText?(): string;
  showStain?(stain: string): void;
  /** the mode changed: the views follow it */
  modeViews?(mode: ModeName): void;
  /** Open data, with what is typed there; load a project file; the unsaved work that this browser kept (start-panel.ts) */
  dataPanel?(): Promise<{ open(what?: string): unknown }>;
  loadProject?(file: File): unknown;
  keptWork?(): Promise<Kept[]>;
  /** a short message on the image */
  tell?(text: string, kind?: string): void;
  /** what the image on screen shows: even, stored, seams or mixed; null while it is not known */
  readonly imageShown?: string | null;
  readonly current: {
    ids: string[];
    sp: number[];
    off: number[];
    shape: number[];
    channels?: Channel[];
    at?: SlabName;
    /** the panels of the link or project file that this view came with */
    layout?: Layout;
    /** an opened image (#269) */
    image?: { files: readonly { dandi?: { asset: string; path: string } }[] };
  } | null;
}
export interface ModesApi {
  readonly mode: ModeName;
  setMode(m: ModeName): void;
  /** nothing in this address names something to open (first.ts) */
  startsEmpty(search: string, hash: string): boolean;
  /** Annotate's label set, class, stroke and blind from a project file (`ui.annotate`, checked as a link's are; issue #253) */
  restoreAnnotate(ui: unknown): void;
  /**
   * An image was opened that Explore's list did not ask for (a link, Open data, a folder): the mode stays, and the list becomes that of
   * its dataset (null: of none), closed beside a view or open (`list`). `keep`: the link says how the list stands.
   */
  follow(dataset: string | null, how?: { list?: boolean; keep?: boolean }): void;
  /** the dataset whose list Explore shows, when that is not the built-in one: nothing of another dataset opens beside it then */
  readonly listOf: { dataset: string; /** no other filter is set */ all: boolean } | null;
  /** its first image opens beside the list; false when there is none, or it did not open */
  openFirst(say?: string): Promise<boolean>;
  /** the `ui` keys a shared link carries for the modes */
  linkState(): Record<string, unknown>;
  readonly session: ModeSession;
  readonly review: ReviewState;
  /** decisions of the review that no export holds yet */
  readonly unsavedReview: number;
  /** comments on shapes that were begun and not sent (#462) */
  readonly unsentComments: number;
  /** Annotate shows the panel that looks along this axis: the list goes to a shape on another kind of plane */
  /** the views beside each other came or went: the scale bar of the page follows at once */
  /** the control for the planes and the bar above the image, for what is open now */
  updatePlane(): void;
  /** before and after an alignment by software are on screen: tools, shapes, and planes wait */
  compare(on: boolean): void;
  scaleBar(): void;
  /** draw the list of annotations again, while it is on screen */
  panel(): void;
  lookAlong(axis: string): void;
  /** empty the queue and its decisions (the person left its slab) */
  dropReview(): void;
  /** open the panel with the settings of the image */
  openDisplay(): void;
  /** the slab that a view of another sample shows (#306) */
  beside(role: string, stain: string): Promise<OtherSlab>;
  /** a message for the status line from reading the link ('' if none) */
  readonly notice: string;
  /** the review of labeled structures (#288) */
  readonly structures: StructuresApi;
  /**
   * Show Workbench with the Python pane open (#218), without changing the open state the person stored: code the person put in
   * the editor from the review panel (#67) is then on screen even when they had collapsed the pane.
   */
  showPythonPane(): void;
  /** the editor with the person's own code, in the mode on screen */
  showCode(): void;
}

const CLASS_NAMES: Record<number, string> = {
  1: 'background',
  4: 'tissue',
  5: 'cortex',
  6: 'white matter',
  7: 'layer I',
  8: 'layer II',
  9: 'layer III',
  10: 'layer IV',
  11: 'layer V',
  12: 'layer VI',
  254: 'unknown',
  255: 'ignore (artifact)',
};
const CLASS_COLORS: Record<number, string> = {
  1: '#7f7f7f',
  4: '#5ac878',
  5: '#ffa028',
  6: '#3c8cff',
  7: '#fde725',
  8: '#aadc32',
  9: '#5ec962',
  10: '#21918c',
  11: '#3b528b',
  12: '#6e2896',
  254: '#c8c8c8',
  255: '#ff3c3c',
};
const PLANE_AXIS: Record<string, string> = { xy: 'z', xz: 'y', yz: 'x' };
/** Neuroglancer's name for the three planes and 3-D together */
const ALL_PLANES = '4panel';
const SHAPE_INDEX: Record<string, number> = { z: 0, y: 1, x: 2 }; // the shell's level-0 shape and spacing are z, y, x

export interface InstallOptions {
  shell: ShellLike;
  /** the `ui` object of the link (`#s=`), or {} */
  ui: unknown;
  search: string;
  /** what follows # in the address; after a reload, the view that was on screen (../again.ts) */
  hash: string;
  again?: 'view' | 'browse';
  /** an error for the page's log */
  log?(text: string): void;
  /** URL of modes.css (next to modes.js) */
  css: string;
}

/** where the person put the Display panel (#374); and the least of it that is in the window */
const DISPLAY_AT = 'allineate.display.at';
const DISPLAY_LEAST = 200;
/** what it keeps above its button where the image is low */
const DISPLAY_LOW = 120;
function readPlace(key: string): { x: number; y: number } | null {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? 'null') as { x?: unknown; y?: unknown } | null;
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x as number, y: p.y as number } : null;
  } catch {
    return null; // no storage, or not a place
  }
}

/** Build the modes UI around today's controls. Resolves once the style sheet is in, so the frame has its final size. */
/** planes to go: with Shift ten */
const PLANE_KEYS: Record<string, number> = { ',': -1, '.': 1, '<': -10, '>': 10, PageUp: -1, PageDown: 1 };

export async function installModes(o: InstallOptions): Promise<ModesApi> {
  const decoded = decodeModes(o.ui, o.search);
  let session = decoded.session;
  if (!/(^|[#&])s=/.test(o.again ? location.hash : o.hash) && !new URLSearchParams(o.again ? location.search : o.search).has('explore')) {
    // no link says how Explore's list stands: as the person left it (checked like a link)
    try {
      const kept = decodeModes({ explore: JSON.parse(localStorage.getItem(ARRANGE_KEY) ?? 'null') as unknown }, '').session.explore;
      session.explore = o.again ? { ...kept, filter: session.explore.filter } : kept; // a reload keeps what was looked for, too
    } catch {
      /* private mode, or not JSON */
    }
  }
  let review: ReviewState = emptyReview();
  let reviewReturn: number | null = null;
  let exportedRecords = review.records; // the decisions of the last export
  let linkSlab: ReviewSlab | null = null; // the slab a link's queue belongs to: the first one on screen
  const { shell } = o;

  // the styles of the modes: the wait start.js began in the head, to draw the page in its mode from the first paint (#367). The
  // page is not drawn without them; when they are late, it says so, and goes on when they come (#426)
  await modesCss();
  document.body.classList.add('hw-modes');
  const app = byId('app')!;

  // ------------------------------------------------------------ top bar
  const modeButtons = new Map<ModeName, HTMLButtonElement>();
  const switcher = h('nav', { id: 'hw-modeswitch', 'aria-label': 'Mode' });
  for (const m of SHOWN_MODES) {
    const b = h('button', {
      type: 'button',
      textContent: MODE_SPECS[m].label,
      title: MODE_SPECS[m].hint,
      dataset: { mode: m },
      onclick: () => chooseMode(m),
    });
    modeButtons.set(m, b);
    switcher.append(b);
  }
  const dataLine = h('button', { type: 'button', id: 'hw-dataline', title: 'Browse the samples (Explore)', onclick: () => showData() });
  const status = h('div', { id: 'hw-status' });
  const banner = byId('banner');
  if (banner) status.append(banner);
  const copy = byId<HTMLButtonElement>('copy');
  // the project file (#22): its controls (demo/index.html #projpanel, wired by demo/project-ui.js, which also loads a file
  // dropped on the page) move into a panel under the top bar's "Project" button
  const projPanel = byId<HTMLDetailsElement>('projpanel');
  const projPop = h('div', { id: 'hw-projpop', hidden: true, role: 'dialog', 'aria-label': 'Project file' });
  const project = h(
    'button',
    {
      type: 'button',
      id: 'hw-project',
      disabled: !projPanel,
      'aria-expanded': 'false',
      'aria-controls': 'hw-projpop',
      title: projPanel ? 'Save this session as a project file, or load one (or drop it on the page)' : 'Project files are not available',
      onclick: () => showProject(!projOpen),
    },
    '▾',
  );
  project.setAttribute('aria-label', 'Project and label files');
  if (projPanel) {
    const close = h('button', { type: 'button', id: 'hw-projpop-close', onclick: () => showProject(false) }, 'Close');
    projPop.append(h('h3', {}, 'Project file'), ...[...projPanel.children].filter((n) => n.tagName !== 'SUMMARY'), close);
    projPanel.remove();
    projPop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') showProject(false);
    });
  }
  let projOpen = false;
  function showProject(on: boolean) {
    projOpen = on;
    projPop.hidden = !on;
    project.setAttribute('aria-expanded', String(on));
    if (on) byId('proj-save')?.focus();
    else if (projPop.contains(document.activeElement)) project.focus();
  }
  // with a review link the page shows the review alone (#288); its name leads to everything else
  const showGuest = (on: boolean) => {
    if (on) document.body.dataset.hwGuest = '1';
    else delete document.body.dataset.hwGuest;
  };
  const whole = h(
    'button',
    {
      type: 'button',
      id: 'hw-whole',
      title: 'Show the whole page; the review stays open',
      onclick: () => {
        structures.whole();
        showGuest(false);
        ngResize();
      },
    },
    'allineate',
  );
  const top = h(
    'header',
    { id: 'hw-top' },
    h('a', { className: 'hw-brand', href: './', title: 'Front page' }, 'allineate'),
    whole,
    switcher,
    dataLine,
    status,
  );
  if (copy) {
    copy.textContent = 'Share';
    copy.title = 'Copy a link to this view';
    top.append(copy);
  }
  // Save stands in the top bar in every mode, with the number of changes that no file holds yet
  const unsavedN = h('span', { id: 'hw-unsaved', hidden: true });
  const savedText = h('span');
  const saved = h('span', { id: 'hw-saved', role: 'status' }, '', unsavedN, savedText);
  const save = h(
    'button',
    { type: 'button', id: 'hw-save-project', disabled: !projPanel, onclick: () => byId<HTMLButtonElement>('proj-save')?.click() },
    'Save',
  );
  let savedAt = '';
  let savedSaid = ''; // what the project panel said last: "saved ..." once a file is out
  let savedKey = '';
  function renderSave() {
    const n = shell.unsavedCount ?? 0;
    const said = byId('proj-status')?.textContent ?? '';
    if (said !== savedSaid && /^saved /.test(said)) savedAt = new Date().toTimeString().slice(0, 5);
    savedSaid = said;
    const key = `${n} ${savedAt}`;
    if (key === savedKey) return;
    savedKey = key;
    unsavedN.textContent = String(n);
    unsavedN.hidden = !n;
    savedText.textContent = n ? ' not saved' : savedAt ? `Saved ${savedAt}` : '';
    saved.dataset.n = String(n);
    save.classList.toggle('on', n > 0);
    const what = n === 0 ? 'Nothing new to save.' : `${n} change${n === 1 ? ' is' : 's are'} not saved.`;
    save.title = `${what} Saves a project file with this view and your annotations (Ctrl or Cmd + S).`;
    save.setAttribute('aria-label', n ? `Save, ${n} not saved` : 'Save');
  }
  renderSave();
  top.append(saved, h('span', { className: 'hw-saves' }, save, project));
  if (copy) top.append(h('span', { id: 'hw-share' }, copy, byId('copied') ?? '')); // one box: what Share says stands on the button (#497)
  document.body.prepend(top);
  document.body.append(projPop);

  const panel = (mode: string, area: string, ...kids: (Node | null)[]) => {
    const p = h('div', { className: 'hw-panel', dataset: { for: mode, area } }, ...kids);
    app.append(p);
    return p;
  };

  // The settings of the image (demo/color-ui.js, in <details id="chanpanel">) are one panel in one place in every mode: it opens over the
  // image, from its button at the lower left, and stays open until the person closes it (#374).
  const chan = byId<HTMLDetailsElement>('chanpanel');
  if (chan) {
    chan.removeAttribute('style');
    chan.open = true;
  }

  // ------------------------------------------------------------ Workbench (left): today's sidebar, in sections ("all controls")
  const dataSec = section('Data', true);
  adopt(dataSec, ['stain', 'sub', 'sample', 'session', 'mode', 'strip']);
  const modelSec = section('Model', true);
  adopt(modelSec, ['model', 'modelstain', 'showexp', 'expwarn', 'modelnote', 'depth', 'runrow', 'modelreads', 'auto']);
  const displaySec = section('Display', true);
  adopt(displaySec, ['segalpha', 'fit', 'regen']);
  const aboutSec = section('Info and about', true);
  adopt(aboutSec, ['legend']);
  const info = byId('info'); // about the open image: in Explore's panel, and here while this mode is still there
  const aside = document.querySelector('aside');
  if (aside) {
    for (const n of [...aside.querySelectorAll(':scope > h1, :scope > p.sub, :scope > p.note')]) aboutSec.append(n);
  }
  aboutSec.append(
    h(
      'p',
      { className: 'note' },
      'Browsing samples is in ',
      h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), showData()) }, 'Explore'),
      ', tracing in ',
      h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), setMode('annotate')) }, 'Annotate'),
      '.',
    ),
  );
  panel('workbench', 'above', h('span', {}, 'Workbench is going away. Models and Python will move to Annotate.')).id = 'hw-going';
  panel('workbench', 'left', h('h3', {}, 'All controls'), dataSec, modelSec, displaySec, aboutSec);

  // ------------------------------------------------------------ Explore: the DANDI 000108 browser (#150)
  let notice: HTMLElement | null = null;
  const explore = buildExplore({
    shell,
    arrangement: session.explore,
    onArrange: (a) => {
      session.explore = a;
      try {
        localStorage.setItem(ARRANGE_KEY, JSON.stringify({ group: a.group, order: a.order })); // filters are not kept
      } catch {
        /* private mode */
      }
    },
    catalogUrl: new URL('catalog.json', o.css).href,
    loading: () => {
      if (document.body.dataset.hwExploreOpening) return true;
      if (!shell.current) return false;
      const h = shell.hook();
      return !h?.ready || h.core?.viewer.display?.isReady() === false;
    },
    onScreen: () => {
      const cur = shell.current;
      if (!cur?.at) return null;
      return cur.image
        ? { ...cur.at, files: cur.image.files.map((f) => ({ asset: f.dandi?.asset ?? '', path: f.dandi?.path ?? '' })) }
        : cur.at;
    },
    // the page says "Opening …" for a slab or image that is not on screen yet, and takes it away when that cannot be opened. While a
    // list waits for its first image, the page says that no image is open (demo/shell.js, clearView)
    openingElsewhere: () =>
      !shell.current &&
      !document.body.dataset.hwExploreOpening &&
      document.body.dataset.hwNone !== 'No image' &&
      byId('openwait')?.hidden === false,
    onState: () => render(),
    toAnnotate: () => chooseMode('annotate'),
    log: (msg, kind = 'info') => {
      notice?.remove();
      notice = h('span', { className: 'hw-notice', role: kind === 'error' ? 'alert' : 'status' }, msg);
      status.append(notice);
    },
  });
  // the handle beside its left panel (#272): full, thumbnails only, closed
  const listLess = h('button', {
    type: 'button',
    id: 'hw-list-less',
    'aria-keyshortcuts': 'T',
    onclick: (e: MouseEvent) => setListWidth(stepListWidth(listWidth, 1), e.detail > 0),
  });
  const listMore = h('button', {
    type: 'button',
    id: 'hw-list-more',
    'aria-keyshortcuts': 'T',
    onclick: (e: MouseEvent) => setListWidth(stepListWidth(listWidth, -1), e.detail > 0),
  });
  const listSplit = h('div', { className: 'hw-list-split', role: 'group', 'aria-label': 'Width of the left panel' }, listLess, listMore);
  app.append(listSplit, explore.browse, explore.view);
  let listWidth: ListWidth = 'list';
  const LIST_TEXT: Record<ListWidth, string> = { list: 'Show the full panel', thumbs: 'Show thumbnails only', closed: 'Close the panel' };
  function applyListWidth() {
    document.body.dataset.hwList = listWidth;
    for (const [b, by] of [
      [listLess, 1],
      [listMore, -1],
    ] as const) {
      const to = stepListWidth(listWidth, by);
      b.disabled = to === listWidth;
      b.title = `${LIST_TEXT[to]} (key T goes through the three widths)`;
      b.setAttribute('aria-label', LIST_TEXT[to]);
    }
    explore.setWidth(listWidth);
  }
  function setListWidth(w: ListWidth, mouse = false) {
    if (w === listWidth) return;
    const focused = document.activeElement as HTMLButtonElement | null;
    listWidth = w;
    applyListWidth();
    const onHandle = focused === listLess || focused === listMore;
    if (mouse) {
      if (onHandle) focused.blur(); // a click with the mouse leaves the keys to the viewer
    } else if (onHandle || (w === 'closed' && (explore.browse.contains(focused) || explore.view.contains(focused)))) {
      // the focus stays on the handle; from a button that is at its end, or from the panel that closed, it goes to the other arrow
      const keep = !onHandle || focused.disabled ? (focused === listMore ? listLess : listMore) : focused;
      keep.focus();
      // Neuroglancer takes the focus when its frame changes size: back to the handle, so that the keyboard can go on
      const taken = () => setTimeout(() => document.activeElement?.id === 'ng' && keep.focus());
      keep.addEventListener('blur', taken);
      setTimeout(() => keep.removeEventListener('blur', taken), 500);
    }
    try {
      localStorage.setItem(LIST_KEY, w);
    } catch {
      /* private mode */
    }
    ngResize();
  }

  // ------------------------------------------------------------ Annotate
  // every tool stands in one bar over the image, sorted by what one wants to do: draw, edit, look, align
  const toolButtons = new Map<string, HTMLButtonElement>();
  const rail = h('div', {
    id: 'hw-rail',
    className: 'hw-panel',
    role: 'toolbar',
    'aria-label': 'Tools',
    dataset: { for: 'annotate', area: 'rail' },
  });
  const toolGroup = (name: string, ...kids: (Node | null)[]) => {
    const g = h('div', { className: 'hw-tools', role: 'group', 'aria-label': name }, ...kids);
    rail.append(g);
    return g;
  };
  const selectGroup = toolGroup('Select');
  const drawGroup = toolGroup('Draw');
  for (const { name, id, key, how } of TOOLS) {
    const b = h(
      'button',
      { type: 'button', title: `${name} (${key.toUpperCase()}): ${how}`, dataset: { tool: id }, onclick: () => setTool(id) },
      icon(id),
      h('span', {}, name),
    );
    b.setAttribute('aria-keyshortcuts', key.toUpperCase());
    toolButtons.set(id, b);
    (id === 'edit' ? selectGroup : drawGroup).append(b);
  }
  const runBtn = h(
    'button',
    {
      type: 'button',
      id: 'hw-run-open',
      title: `Run (${RUN_KEY}): a model finds shapes for you to check`,
      'aria-pressed': 'false',
      'aria-keyshortcuts': RUN_KEY,
      onclick: () => switchRun(),
    },
    icon('run'),
    h('span', {}, 'Run'),
  );
  toolGroup('Run', runBtn);
  const keyList = h(
    'dialog',
    { id: 'hw-keys', 'aria-labelledby': 'hw-keys-title' },
    h(
      'header',
      {},
      h('h2', { id: 'hw-keys-title' }, 'Keys in Annotate'),
      h('button', { type: 'button', id: 'hw-keys-close', onclick: () => keyList.close() }, 'Close'),
    ),
    ...KEY_LIST.map(({ title, keys }) =>
      h('section', {}, h('h3', {}, title), h('dl', {}, ...keys.flatMap(([k, what]) => [h('dt', {}, h('kbd', {}, k)), h('dd', {}, what)]))),
    ),
  );
  keyList.addEventListener('keydown', (e) => {
    if (e.key === '?') keyList.close();
  });
  document.body.append(keyList);
  const showKeys = () => {
    if (!keyList.open) keyList.showModal();
  };
  const planeSel = h('select', {
    id: 'hw-plane',
    onchange: () => setPlane(planeSel.value),
  });
  for (const p of ['xy', 'xz', 'yz']) planeSel.add(new Option(p, p));
  planeSel.add(new Option('all', ALL_PLANES));
  planeSel.lastElementChild!.setAttribute('title', 'All three planes, and 3-D');
  const noPlane = new Option('–', ''); // what the list shows while the view is turned; not one to choose
  noPlane.hidden = noPlane.disabled = true;
  planeSel.add(noPlane);
  const keysBtn = h(
    'button',
    { type: 'button', id: 'hw-keys-open', title: 'The keys in Annotate (?)', 'aria-label': 'Keys', onclick: showKeys },
    '?',
  );
  // what is not needed all the time opens under its button; a press elsewhere, or Esc, closes it
  let openPop: { pop: HTMLElement; button: HTMLButtonElement } | null = null;
  function closePop(back = false) {
    if (!openPop) return false;
    const { pop, button } = openPop;
    openPop = null;
    pop.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (back) button.focus();
    return true;
  }
  function popButton(id: string, text: string, title: string, face: string, ...kids: (Node | null)[]) {
    const pop = h('div', { id: `${id}-pop`, className: 'hw-pop', role: 'group', 'aria-label': text, hidden: true }, ...kids);
    const button = h(
      'button',
      {
        type: 'button',
        id,
        title,
        'aria-label': text,
        'aria-expanded': 'false',
        'aria-controls': pop.id,
        onclick: () => {
          const was = openPop?.pop === pop;
          closePop();
          if (was) return;
          openPop = { pop, button };
          pop.hidden = false;
          button.setAttribute('aria-expanded', 'true');
          placePop();
        },
      },
      face,
    );
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && closePop(true)) e.stopPropagation();
    });
    pop.addEventListener('focusout', (e) => {
      const to = e.relatedTarget as Node | null; // none: the window lost the focus, or a press on nothing
      if (to && !pop.contains(to) && !button.contains(to) && openPop?.pop === pop) closePop();
    });
    return h('span', { className: 'hw-popbox' }, button, pop);
  }
  /** under its button, or over it where the bar stands low; never past the edge of the window */
  function placePop() {
    if (!openPop) return;
    const { pop, button } = openPop;
    const r = button.getBoundingClientRect();
    const up = r.top > innerHeight / 2;
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
    pop.style.top = up ? 'auto' : `${r.bottom + 6}px`;
    pop.style.bottom = up ? `${innerHeight - r.top + 6}px` : 'auto';
    pop.style.maxHeight = `${(up ? r.top : innerHeight - r.bottom) - 14}px`;
  }
  const pressed = (e: Event) => {
    if (openPop && !openPop.pop.contains(e.target as Node) && !openPop.button.contains(e.target as Node)) closePop();
  };
  document.addEventListener('pointerdown', pressed, true);
  window.addEventListener('resize', () => placePop());
  let currentTool = 'edit'; // Select
  let toolIn: CoreLike | null = null; // the viewer that was there when the tool was last chosen

  const backToReview = h(
    'button',
    { type: 'button', id: 'hw-back-review', hidden: true, onclick: () => returnToReview() },
    'Back to Review',
  );
  // what new shapes are: the label set with its classes, and a label of one's own from a list, an ontology or free text (#148)
  const palette = h('div', { id: 'hw-palette', role: 'listbox', 'aria-label': 'Class' });
  const labelSec = h('section', { id: 'hw-labels' });
  adopt(labelSec, ['trace-task']);
  labelSec.append(palette);
  // what the search finds opens over the panel, not in it: nothing moves away under a click when it closes
  const found = h('div', { id: 'hw-pick-found' });
  adopt(found, ['trace-label-results', 'trace-label-ont', 'trace-label-status']);
  const searchBox = h('div', { id: 'hw-pick-label' });
  adopt(searchBox, ['trace-label-q']);
  searchBox.append(found);
  const pick = h('div', {}, searchBox);
  adopt(pick, ['trace-label-current', 'trace-label-reset']);
  labelSec.append(pick);
  labelSec.querySelector('label[for="trace-task"]')!.textContent = 'Set';
  const search = pick.querySelector<HTMLInputElement>('#trace-label-q');
  if (search) {
    search.placeholder = 'Find a label, or type your own';
    search.title = 'Searches your recent labels, the classes and the ontologies. Enter takes the first line.';
  }
  const ont = pick.querySelector<HTMLElement>('#trace-label-ont');
  if (ont)
    ont.title =
      'Terms come from the EBI Ontology Lookup Service and are kept in this browser. A shape keeps the label, the id and the version of its term.';
  // a choice in the label's menu closes it; the drawing goes on
  const chose = (own: boolean) => {
    if (own || openPop?.button === plusBtn) annots.add(currentLabel()); // it stays in the list, also before its first shape
    if (closePop()) byId('ng')?.focus();
  };
  labelSec.addEventListener('click', (e) => {
    // a line that was chosen has left the page by now: the way of the click still knows where it was
    const own = e.composedPath().some((x) => (x as HTMLElement).id === 'trace-label-results');
    if ((e.target as HTMLElement).closest(own ? 'button' : '.hw-cls')) chose(own);
  });
  labelSec.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target === search && !search?.value) chose(true);
  });
  const labelPop = popButton('hw-label', 'Label', 'Label for what you draw next (keys 1 to 9)', '', labelSec);
  const labelBtn = labelPop.querySelector('button')!;
  /** the labels under another button: the + of the list */
  function openLabels(button: HTMLButtonElement) {
    const pop = labelPop.querySelector<HTMLElement>('.hw-pop')!;
    const was = openPop?.button === button;
    closePop();
    if (was) return;
    openPop = { pop, button };
    pop.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    placePop();
    search?.focus();
  }
  const labelSwatch = h('i', { className: 'hw-swatch' });
  const labelText = h('span');
  labelBtn.append(labelSwatch, labelText, h('span', { className: 'note' }, '▾'));
  // what the tool in use can do, and nothing else. Close and fill is one setting for Freehand and Polygon
  const fillBtn = h(
    'button',
    {
      type: 'button',
      id: 'hw-fill',
      title: 'Off: you get the line you drew. On: each new shape is closed and filled',
      onclick: () => setFill(!byId<HTMLInputElement>('trace-fill')?.checked),
    },
    icon('fill'),
    'Close and fill',
  );
  const addBtn = h('button', { type: 'button', id: 'hw-add', title: 'Add (A)', onclick: () => setStroke('add') }, icon('add'), 'Add');
  const subBtn = h(
    'button',
    { type: 'button', id: 'hw-sub', title: 'Cut out of what is there (S)', onclick: () => setStroke('subtract') },
    icon('cut'),
    'Cut out',
  );
  const strokeGroup = h('div', { id: 'hw-stroke', role: 'group', 'aria-label': 'How it draws' }, fillBtn, addBtn, subBtn);
  adopt(strokeGroup, ['trace-fill']);
  const selFill = h('button', { type: 'button', id: 'hw-sel-fill', onclick: () => fillSelected() });
  const selGroup = h('div', { id: 'hw-sel', role: 'group', 'aria-label': 'The selected shape', hidden: true }, selFill);
  adopt(selGroup, ['trace-toggle-closed', 'trace-simplify-shape', 'trace-del-vertex', 'trace-del-shape']);
  /** a button of the bar for the selected shape: an icon with a word, like the tools beside it */
  const say = (b: HTMLButtonElement, picture: string, word: string, title: string, off = false) => {
    if (b.dataset.word !== word) {
      b.dataset.word = word;
      b.replaceChildren(icon(picture), ...(word ? [h('span', {}, word)] : []));
    }
    b.title = title;
    b.disabled = off;
  };
  const shapeTool = (id: string) => selGroup.querySelector<HTMLButtonElement>(`#${id}`);
  const openBtn = shapeTool('trace-toggle-closed');
  const simplifyBtn = shapeTool('trace-simplify-shape');
  const pointBtn = shapeTool('trace-del-vertex');
  // the trash of the list, here only while the row of the selected shape is not on the screen (#410)
  const delBtn = shapeTool('trace-del-shape');
  if (delBtn) {
    delBtn.onclick = () => {
      const x = chosenShape();
      if (x) void annots.remove(x.id);
    };
  }
  const options = h('div', { id: 'hw-opt' }, strokeGroup, selGroup);
  const undoGroup = h('div', { className: 'hw-undo', role: 'group', 'aria-label': 'Undo and redo' });
  adopt(undoGroup, ['trace-undo', 'trace-redo']);
  for (const [id, sign, word] of [
    ['trace-undo', '↶', 'Undo'],
    ['trace-redo', '↷', 'Redo'],
  ] as const) {
    const b = undoGroup.querySelector<HTMLElement>(`#${id}`);
    if (!b) continue;
    b.replaceChildren(sign, ...(id === 'trace-undo' ? [h('span', { className: 'hw-word' }, ' Undo')] : []));
    b.setAttribute('aria-label', word);
    b.title = id === 'trace-undo' ? 'Undo (Ctrl or Cmd + Z)' : 'Redo (Ctrl or Cmd + Shift + Z)';
  }
  // how many points the selected shape has, and how far Simplify may go (#147): in its box in the panel
  const editSec = h('section', { id: 'hw-points' });
  adopt(editSec, ['trace-edit']);
  editSec.hidden = true;
  // the right panel: the annotations, and the selected one
  const plusBtn: HTMLButtonElement = h(
    'button',
    { type: 'button', id: 'hw-label-add', title: 'New label', 'aria-label': 'New label', onclick: () => openLabels(plusBtn) },
    '＋',
  );
  /**
   * A comment is being written. On a tablet the keyboard then covers the lower part of the page: the page ends above it, and what is
   * not needed for writing goes, so that the image, its scale bar and the comments are in sight together (demo/modes.css)
   */
  let writing = false;
  function setWriting(on: boolean) {
    if (on === writing) return;
    writing = on;
    document.body.classList.toggle('hw-writing', on);
    fitKeyboard();
    if (on) requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' }));
  }
  function fitKeyboard() {
    const v = window.visualViewport;
    const covered = v && writing && v.scale < 1.01 ? Math.max(0, Math.round(innerHeight - v.height)) : 0;
    document.body.style.setProperty('--hw-kb', `${covered}px`);
  }
  window.visualViewport?.addEventListener('resize', fitKeyboard);
  const listLabel = (cls: number): Label =>
    shell.classLabel?.(cls) ?? { source: 'list', text: CLASS_NAMES[cls] ?? String(cls), class: cls };
  const currentLabel = (): Label => shell.currentLabel?.() ?? listLabel(session.annotate.cls);
  const annots = annotatePanel(
    {
      regions: () => (shell.hook()?.trace?.regions?.() as PanelRegion[] | undefined) ?? null,
      waiting: () => shell.hook()?.trace?.waiting ?? 0,
      current: currentLabel,
      classes: () => classes().map(listLabel),
      classColor: (l) => CLASS_COLORS[l.class ?? NaN] ?? '#999',
      stain: (r) => shell.stainOf?.(r) ?? '',
      selected: () => (currentTool === 'edit' ? (shell.hook()?.trace?.selection?.()?.id ?? null) : null),
      choose: (l) => chooseLabel(l),
      go: (r) => {
        const t = shell.hook()?.trace;
        if (t?.hold?.()) return;
        setTool('edit');
        if (r.hidden) t?.setHidden?.(r.id, false);
        shell.goToShape?.(r);
      },
      close: () => shell.hook()?.trace?.select?.(null),
      more: editSec,
      edit: async (id, op) => shell.hook()?.trace?.edit?.(id, op),
      hide: (ids, on) => shell.hook()?.trace?.setHiddenAll?.(ids, on),
      showOnly: (ids) => shell.hook()?.trace?.showOnly?.(ids),
      shown: (id) => talk.show(id),
    },
    plusBtn,
  );
  const talk = commentsPanel(
    {
      records: (id) => shell.hook()?.trace?.records?.(id) ?? [],
      wrote: (id) => !!shell.hook()?.trace?.wrote?.(id),
      me: () => shell.hook()?.trace?.options?.().annotator || 'anonymous',
      act: async (id, act) => {
        const t = shell.hook()?.trace;
        if (!t?.edit) throw new Error('The view is not there yet.');
        await t.edit(id, { op: 'comment', act });
      },
      writing: setWriting,
      close: () => shell.hook()?.trace?.select?.(null),
      there: (id) =>
        !!shell
          .hook()
          ?.trace?.regions?.()
          .some((r) => r.id === id),
      tell: (text) => shell.tell?.(text, 'error'),
    },
    annots.box,
  );
  const regions = annots.list;
  // drawn as Annotate opens: on a page that is busy the timer can come many seconds later (#268)
  new MutationObserver(() => regions.dataset.live === '1' && annots.render()).observe(regions, { attributeFilter: ['data-live'] });
  // the second tab of the column: a model finds shapes (#450)
  const waiting = busy({
    // Share, the list beside the image with its two tabs, Display, zoom and Fit stay free
    parts: () => [
      top.querySelector<HTMLElement>('.hw-brand'),
      whole,
      switcher,
      dataLine,
      ...[
        'hw-save-project',
        'hw-project',
        'hw-rail',
        'regionspanel',
        'hw-one',
        'hw-found',
        'setbar',
        'rv-bar',
        'draft',
        'banner',
        'hw-more',
        'hw-stackchip',
      ].map((id) => byId(id)),
      stainBtns,
    ],
    image: (waits, why) => shell.hook()?.trace?.wait?.(waits, why),
    tell: (text) => shell.tell?.(text),
  });
  let [running, comparing] = [false, false];
  const hold = () => waiting.set(running || comparing, comparing ? COMPARE : undefined);
  /** the shape or proposal that is picked on the image now, and at the last look */
  const pickedNow = () => {
    const t = shell.hook()?.trace;
    return t?.selection?.()?.id ?? t?.proposals?.().find((x) => x.chosen)?.id ?? '';
  };
  let pickedBefore = '';
  const runs = runPanel({
    hook: () => shell.hook(),
    labels: () => {
      const task = byId<HTMLSelectElement>('trace-task')?.value ?? session.annotate.task;
      const now = currentLabel();
      return [...(now.source !== 'list' ? [now] : []), ...classes().map(listLabel)].map((label) => ({
        task,
        cls: label.class ?? session.annotate.cls,
        label,
      }));
    },
    plane: () => {
      const p = planeInfo();
      return p?.axis === 'z' ? Math.floor(p.pos[p.d] ?? 0) : null;
    },
    at: () => JSON.stringify(shell.current?.at ?? null),
    blind: () => session.annotate.blind,
    shown: (tab) => {
      document.body.dataset.hwSide = tab;
      runBtn.setAttribute('aria-pressed', String(tab === 'run'));
      if (tab === 'run') pickedBefore = pickedNow(); // picked before the person opened Run: it does not lead back to the list
    },
    code: {
      get: () => byId<HTMLTextAreaElement>('pycode')?.value ?? '',
      from: () => byId('pycode')?.dataset.from ?? '',
      set: (code) => {
        const e = byId<HTMLTextAreaElement>('pycode');
        if (!e) return;
        e.value = code;
        e.dispatchEvent(new Event('input')); // the shell keeps it in this browser
      },
      own: () => !!byId<HTMLTextAreaElement>('pycode')?.value.trim() && !byId('pycode')?.dataset.demo,
    },
    keepCode: (sha256, code) => shell.runCodes?.put(sha256, code),
    keepWork: () => shell.keepNow?.() ?? Promise.resolve(true),
    busy: (on) => {
      if (on && !waiting.on) closePop();
      running = on;
      hold();
    },
    align: {
      images: () => shell.align?.images() ?? null,
      run: (beside, told) => shell.align?.run(beside, told) ?? Promise.resolve({ error: 'Not here.' }),
      stop: () => shell.align?.stop(),
    },
    drawer: (state) => {
      document.body.dataset.hwCode = state;
      ngResize();
    },
  });
  panel('annotate', 'code', runs.drawer);
  document.body.dataset.hwSide = 'list';
  regions.querySelector('#regions-show')?.after(runs.found);
  /** the button and the key: open the tab with the models; once more: back to the list */
  function switchRun() {
    const open = listOn && runs.tab === 'run';
    if (!listOn) setList(true);
    runs.show(open ? 'list' : 'run');
  }
  const refList = h('div', { id: 'hw-ref', role: 'group', 'aria-label': 'Reference overlay' });
  const blind = h('input', { type: 'checkbox', id: 'hw-blind', onchange: () => setBlind(blind.checked) });
  const resultsSec = h(
    'section',
    {},
    h('h3', {}, 'Results of software'),
    refList,
    h(
      'label',
      {
        className: 'check',
        title: 'For a gold set: hides model results, Python layers and other labels. The label file does not say that you labeled blind.',
      },
      blind,
      'Hide results of software (blind)',
    ),
  );
  const advSec = h('section', {}, h('h3', {}, 'New shapes'));
  adopt(advSec, ['trace-simplify', 'trace-smooth', 'trace-polylines', 'trace-clear']);
  const ngLinesBtn = advSec.querySelector<HTMLButtonElement>('#trace-polylines'); // only for lines of the viewer's own tool, where there are some
  const annSec = h('section', {});
  adopt(annSec, ['trace-annotator']);
  const annLabel = annSec.querySelector('label[for="trace-annotator"]');
  if (annLabel) annLabel.textContent = 'Your name or initials';
  const annName = annSec.querySelector<HTMLElement>('#trace-annotator');
  if (annName) annName.title = 'Kept with the shapes, and in this browser tab only. Not checked.';
  // the name and the label files stand with the project file: what is saved, and as whose
  const labelFiles = h('section', {}, h('h3', {}, 'Label file, for other programs'));
  adopt(labelFiles, ['trace-export', 'trace-load', 'trace-comments']);
  const projClose = projPop.querySelector('#hw-projpop-close');
  if (projClose) projClose.before(annSec, labelFiles);
  // more: what is not needed all the time. The page's own line of state and its buttons are here in Annotate, and in the bar elsewhere
  const openData = byId('open-data');
  const about = byId('bn-about');
  const bannerRow = openData?.parentElement ?? null;
  const moreFirst = h('section', { className: 'hw-items' });
  const viewerBtn = h(
    'button',
    {
      type: 'button',
      id: 'hw-ngown',
      title: "Neuroglancer's own bar and list of layers, for special cases",
      onclick: () => setNgOwn(!ngOwn),
    },
    'Viewer controls (Neuroglancer)',
  );
  const moreLast = h('section', { className: 'hw-items' }, viewerBtn);
  const moreState = h('section', {}, h('h3', {}, 'What the page does now'));
  adopt(moreState, ['trace-status']);
  const morePop = popButton(
    'hw-more',
    'More',
    'More: open data, results, outlines, the viewer, about',
    '•••',
    moreFirst,
    resultsSec,
    advSec,
    moreLast,
    moreState,
  );
  const listBtn = h(
    'button',
    {
      type: 'button',
      id: 'hw-list',
      title: 'Show or hide the list of annotations',
      'aria-pressed': 'true',
      onclick: () => setList(!listOn),
    },
    'List',
  );
  const own = h('span', { id: 'hw-own' }, listBtn, keysBtn, morePop);
  top.append(own);
  let listOn = true;
  function setList(on: boolean) {
    listOn = on;
    document.body.classList.toggle('hw-nolist', !on);
    listBtn.setAttribute('aria-pressed', String(on));
    syncTool();
  }
  let ngOwn = false;
  function setNgOwn(on: boolean) {
    ngOwn = on;
    viewerBtn.setAttribute('aria-pressed', String(on));
    const v = viewer();
    if (v) setUiVisibility(v, ngUi(MODE_SPECS.annotate.ui));
    plainViewer();
  }
  /** the names of the axes and the layout buttons that Neuroglancer puts on the image */
  const plainViewer = () =>
    byId<HTMLIFrameElement>('ng')?.contentDocument?.body?.classList.toggle('hw-plain', session.mode === 'annotate' && !ngOwn);
  /** Annotate shows none of the viewer's own controls, unless the person wants them */
  const ngUi = (u: Parameters<typeof setUiVisibility>[1]) =>
    session.mode === 'annotate' && ngOwn ? { showTopBar: null, showLayerPanel: null } : u;
  // on the image: what the tool does; stains, brightness and views; place, scale and zoom
  const chip = h('div', { id: 'hw-chip', role: 'status' });
  const stainBtns = h('span', { id: 'hw-stainbtns', role: 'group', 'aria-label': 'Stain' });
  const displayBtn = h(
    'button',
    { type: 'button', id: 'hw-display', title: DISPLAY.title, 'aria-expanded': 'false', 'aria-controls': 'hw-display-pop' },
    icon('sliders'),
    h('span', {}, DISPLAY.name),
  );
  const displayHead = h(
    'div',
    { className: 'hw-display-head' },
    icon('sliders'),
    h('b', {}, DISPLAY.name),
    h('kbd', { title: `Key ${DISPLAY.key}: open or close. Shift + ${DISPLAY.key}: Auto` }, DISPLAY.key),
    h(
      'button',
      { type: 'button', id: 'hw-display-fold', 'aria-controls': 'hw-display-pop', onclick: () => foldDisplay(!displayFolded) },
      h('span', { 'aria-hidden': 'true' }, '▾'),
    ),
    h(
      'button',
      { type: 'button', id: 'hw-display-close', 'aria-label': 'Close', title: 'Close', onclick: () => showDisplay(false, true) },
      '×',
    ),
  );
  const displayPop = h(
    'div',
    { id: 'hw-display-pop', className: 'hw-pop', role: 'group', 'aria-label': DISPLAY.name, hidden: true },
    displayHead,
    byId('evenctl'), // the one switch for even illumination (#273)
    chan,
  );
  /** the panel is folded down to its title */
  let displayFolded = false;
  /** the upper left corner of the panel: where the person put it (kept in the browser), before that where it first opened; null: not yet */
  let displayAt: { x: number; y: number } | null = readPlace(DISPLAY_AT);
  /** the person put it there; before that it leaves its button free */
  let displayPut = displayAt !== null;
  /** the height it first opened with: where it opens follows from this, not from what is open in it later */
  let displayHigh = 0;
  function putDisplay(x: number, y: number) {
    displayPut = true;
    displayAt = { x: Math.round(x), y: Math.round(y) };
    try {
      localStorage.setItem(DISPLAY_AT, JSON.stringify(displayAt));
    } catch {
      /* no storage: for this page only */
    }
    placeDisplay();
  }
  function foldDisplay(on: boolean) {
    displayFolded = on;
    displayPop.classList.toggle('folded', on);
    const b = byId('hw-display-fold');
    if (b) b.title = on ? 'Unfold' : 'Fold down to the title';
    b?.setAttribute('aria-label', on ? 'Unfold' : 'Fold');
    b?.setAttribute('aria-expanded', String(!on));
    displayBtn.setAttribute('aria-expanded', String(!on && !displayPop.hidden));
    placeDisplay();
  }
  function showDisplay(on: boolean, back = false) {
    displayPop.hidden = !on;
    document.body.classList.toggle('hw-display-open', on);
    foldDisplay(false);
    if (back) displayBtn.focus();
  }
  /** the button and the key: open it, unfold it, close it */
  const switchDisplay = () => (displayFolded && !displayPop.hidden ? foldDisplay(false) : showDisplay(displayPop.hidden === true));
  /**
   * Its title stays where it is, and what is below it grows down and scrolls. It opens over its button, at once as high as most images need,
   * so that what comes later has room. Its title is always in reach: below the top bar, and in the window. A smaller window moves it in; a
   * larger one gives its place back. Until the person moves it, it ends above its button, or stands beside it in a window that is too low
   * for that.
   */
  function placeDisplay() {
    const box = document.querySelector('main')?.getBoundingClientRect();
    const r = displayBtn.getBoundingClientRect();
    if (displayPop.hidden || !box || !r.height) return;
    const highest = Math.max(0, top.getBoundingClientRect().bottom) + 8;
    const foot = r.top - 6;
    if (!displayAt) {
      displayPop.style.maxHeight = '';
      displayHigh ||= Math.max(displayPop.offsetHeight, coarse.matches ? 440 : 380);
      // below the row with the views and the planes as well
      const roof = Math.max(highest, box.top + 8, viewBar.hidden ? 0 : viewBar.getBoundingClientRect().bottom + 8);
      const beside = foot - roof < DISPLAY_LEAST;
      const x = beside ? r.right + 8 : look.getBoundingClientRect().left;
      displayAt = { x: Math.round(x), y: Math.round(Math.max(roof, foot - displayHigh)) };
    }
    const lowest = innerHeight - 8 - (displayFolded ? displayPop.offsetHeight : DISPLAY_LEAST);
    const x = Math.max(8, Math.min(displayAt.x, innerWidth - displayPop.offsetWidth - 8));
    const place = Math.max(highest, Math.min(displayAt.y, lowest));
    const over = !displayPut && x < r.right && place < r.top;
    // it leaves its button free: another mode can have the button higher up
    const y = over ? Math.max(highest, Math.min(place, foot - DISPLAY_LOW)) : place;
    const end = over ? Math.max(foot, y + DISPLAY_LOW) : innerHeight - 8;
    Object.assign(displayPop.style, { left: `${x}px`, top: `${y}px`, maxHeight: `${end - y}px` });
    // the hint at the upper left goes away where the panel reaches it
    const [p, c] = [displayPop, chip].map((e) => e.getBoundingClientRect()) as [DOMRect, DOMRect];
    const hidden = p.top < c.bottom + 4 && p.bottom > c.top && p.left < c.right && p.right > c.left;
    document.body.classList.toggle('hw-display-high', hidden);
  }
  // the title is what one drags, with the mouse or a finger. The browser must not take a fast drag for a scroll with momentum: it would
  // keep the next tap for itself
  displayHead.addEventListener('touchstart', (e) => !(e.target as Element).closest('button') && e.preventDefault(), { passive: false });
  displayHead.addEventListener('pointerdown', (e) => {
    if (e.button || (e.target as Element).closest('button')) return;
    const r = displayPop.getBoundingClientRect();
    const [dx, dy] = [e.clientX - r.left, e.clientY - r.top];
    let moved = false; // a press on the title is not a drag
    const move = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      moved ||= Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 3;
      if (moved) putDisplay(m.clientX - dx, m.clientY - dy);
    };
    const end = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      displayHead.removeEventListener('pointermove', move);
      for (const k of ['pointerup', 'pointercancel'] as const) displayHead.removeEventListener(k, end);
      const at = displayPop.getBoundingClientRect(); // not outside the window
      if (moved) putDisplay(at.left, at.top);
    };
    displayHead.setPointerCapture(e.pointerId);
    displayHead.addEventListener('pointermove', move);
    for (const k of ['pointerup', 'pointercancel'] as const) displayHead.addEventListener(k, end);
  });
  displayBtn.onclick = switchDisplay;
  /** Esc closes it for a person who is in it; one who draws has Esc for the shape */
  const leaveDisplay = () => {
    const at = document.activeElement;
    if (displayPop.hidden || byId('evenpop')?.hidden === false || !(at === displayBtn || displayPop.contains(at))) return false;
    showDisplay(false, true);
    return true;
  };
  window.addEventListener('resize', () => {
    if (!displayPut) displayAt = null; // it opens where it would in this window
    placeDisplay();
  });
  const look = h('div', { id: 'hw-fl', hidden: true }, stainBtns, h('span', { className: 'hw-popbox' }, displayBtn, displayPop));
  const posBtn = h('button', {
    type: 'button',
    id: 'hw-pos',
    title: 'Place under the pointer. Click to copy it',
    onclick: () => void copyPlace(),
  });
  const scale = h('span', { id: 'hw-scale', role: 'img', 'aria-label': 'Scale bar' });
  const zoomBtn = (sign: string, name: string, by: number) =>
    h('button', { type: 'button', title: name, 'aria-label': name, onclick: () => zoomBy(viewer() as ZoomViewer | null, by) }, sign);
  const place = h(
    'div',
    { id: 'hw-fr' },
    posBtn,
    scale,
    zoomBtn('−', 'Zoom out', 1.4),
    zoomBtn('+', 'Zoom in', 1 / 1.4),
    h('button', { type: 'button', id: 'hw-fit', title: 'The whole image', onclick: () => fitView() }, 'Fit'),
  );
  document.querySelector('main')?.append(chip, look, place);
  const setbar = byId('setbar');
  // the bar above the image: the views of a slab on the left, the planes on the right. Annotate has them in its own bars
  const viewBar = h('div', { id: 'hw-viewbar', hidden: true });
  setbar?.before(viewBar);
  /** the sign with the warnings (warnings.ts) stands beside the views of a slab; without that bar it lies on the image, which does not move */
  const warnSign = byId('hw-warn');
  function placeWarnings() {
    const main = document.querySelector('main');
    if (!warnSign || !main) return;
    const lane = !viewBar.hidden && !document.body.classList.contains('hw-align3d');
    // with fingers the slider has a line of its own; in a narrow bar only that one has room
    const low = lane && coarse.matches && !track.hidden && main.clientWidth < 620;
    const [host, before] =
      session.mode === 'annotate' && setbar?.parentElement === look
        ? [look, setbar]
        : !lane
          ? [main, null]
          : low
            ? [viewBar, null]
            : [viewBar, planeNav.parentElement === viewBar ? planeNav : null];
    if (warnSign.parentElement !== host || (warnSign !== before && warnSign.nextSibling !== before)) host.insertBefore(warnSign, before);
    placeMeasuring();
  }
  /**
   * "Setting brightness…" lies in the largest free gap of the row with the planes. It is no part of the row, so nothing there moves; where
   * no gap is wide enough, it is not shown.
   */
  const measuring = byId('hw-measuring');
  function placeMeasuring() {
    const bar = planeNav.parentElement;
    if (!measuring || !bar) return;
    if (measuring.parentElement !== bar) bar.append(measuring);
    if (!measuring.textContent) return void (measuring.style.visibility = 'hidden');
    const [row, all, own] = [planeNav.getBoundingClientRect(), bar.getBoundingClientRect(), measuring.getBoundingClientRect()];
    const taken = [...bar.querySelectorAll('button, select, input, span, b, svg, #hw-opt')]
      .filter((e) => !measuring.contains(e))
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width && r.bottom > row.top && r.top < row.bottom)
      .sort((a, b) => a.left - b.left);
    let [end, gap, at] = [all.left, 0, 0];
    for (const { left, right } of [...taken, { left: all.right, right: all.right }]) {
      if (left - end > gap) [gap, at] = [left - end, end];
      end = Math.max(end, right);
    }
    const fits = row.width > 0 && gap >= own.width + 20;
    measuring.style.visibility = fits ? 'visible' : 'hidden';
    if (!fits) return;
    measuring.style.left = `${at - all.left - bar.clientLeft + 10}px`;
    measuring.style.top = `${(row.top + row.bottom - own.height) / 2 - all.top - bar.clientTop}px`;
  }
  /** what the modes share stands in the bar, and in Annotate where it is needed */
  function placeShared() {
    const here = session.mode === 'annotate';
    if (here) {
      if (openData) moreFirst.append(openData);
      if (about) moreLast.append(about);
      moreState.append(status);
      if (setbar) look.append(setbar);
    } else {
      if (bannerRow) bannerRow.append(...[openData, about].filter((x) => x !== null));
      dataLine.after(status);
      if (setbar) viewBar.prepend(setbar);
    }
  }
  rail.append(labelPop, options, undoGroup);
  app.append(rail);

  const planeLabel = h('b', { id: 'hw-plane-z' }, '');
  const planeSlider = h('input', {
    type: 'range',
    id: 'hw-plane-slider',
    min: '0',
    max: '1',
    step: '1',
    oninput: () => goPlane(+planeSlider.value),
  });
  const nav = (id: string, txt: string, d: number, title: string) =>
    h('button', { type: 'button', id, title, 'aria-label': title, onclick: () => stepPlane(d) }, txt);
  const midBtn = h('button', { type: 'button', id: 'hw-plane-mid', onclick: () => void goMiddle() }, 'Middle');
  const marks = h('span', { id: 'hw-marks', role: 'group', 'aria-label': 'Planes with annotations' });
  const track = h('div', { id: 'hw-track' }, planeSlider, marks);
  planeSlider.setAttribute('aria-label', 'Plane');
  const planeNav = h(
    'div',
    { id: 'hw-planenav', role: 'group', 'aria-label': 'Plane' },
    planeSel,
    nav('hw-plane-prev', '‹', -1, 'Previous plane (, or Page Up; Shift + , ten planes)'),
    planeLabel,
    nav('hw-plane-next', '›', 1, 'Next plane (. or Page Down; Shift + . ten planes)'),
    midBtn,
    track,
  );
  rail.append(planeNav);
  const placePlanes = () => {
    (session.mode === 'annotate' ? rail : viewBar).append(planeNav);
    placeTrack();
  };
  // with fingers the track needs more room to hit it: what is left of the bar, or a line of its own there
  const coarse = matchMedia('(pointer: coarse)');
  const placeTrack = () => {
    if (coarse.matches) (session.mode === 'annotate' ? rail : viewBar).append(track);
    else planeNav.append(track);
  };
  placeTrack();
  coarse.addEventListener('change', placeTrack);
  // with fingers the marks are only drawn (modes.css), so the handle can be dragged where one lies. A tap near a mark, not a drag, goes to its plane
  let shown: Mark[] = [];
  let down = { x: 0, from: 0 };
  planeSlider.addEventListener('pointerdown', (ev) => {
    const p = planeInfo();
    down = { x: ev.clientX, from: p ? Math.floor(p.pos[p.d] ?? 0) : -1 };
  });
  // not `click`: a slider that a finger taps sends none
  planeSlider.addEventListener('pointerup', (ev) => {
    if (!coarse.matches || Math.abs(ev.clientX - down.x) > 8) return;
    const box = marks.getBoundingClientRect();
    const m = markAt(shown, down.x - box.left, box.width, down.from);
    if (!m) return;
    // after the slider's own handling of the finger, which goes to the plane under it
    setTimeout(() => {
      planeSlider.value = String(m.plane);
      goPlane(m.plane);
    });
  });
  panel('annotate', 'right', backToReview, runs.tabs, regions, talk.box, runs.panel).id = 'hw-side';
  const coarseBox = h('div', { id: 'hw-coarse', role: 'status', hidden: true });
  // a model result that covers only part of its view: said here, because the messages of a run are in the menu in Annotate (#421)
  const partBox = h('div', { id: 'hw-part', role: 'status', hidden: true });
  byId('notes')?.append(partBox, coarseBox);
  function sayPart() {
    const run = session.mode === 'annotate' ? shell.hook()?.partial?.() : null;
    partBox.hidden = !run;
    const text = run ? `${run.used} of ${run.tiles} tiles, from the center out. Zoom in, or move, and run the model again.` : '';
    if (partBox.dataset.text === text) return;
    partBox.dataset.text = text;
    partBox.replaceChildren(h('b', {}, 'Only part of this view was run.'), ' ', text);
  }

  // ------------------------------------------------------------ Review: labeled structures (#288), in place of the queue while a set is open
  const structures = installStructures({
    shell: shell as unknown as ReviewShell,
    core: () => core() as unknown as ReturnType<Parameters<typeof installStructures>[0]['core']>,
    // the same listener as below, added once however often it is asked for
    keysInFrame: () => byId<HTMLIFrameElement>('ng')?.contentWindow?.addEventListener('keydown', onKey, true),
    base: new URL('.', o.css).href,
    search: o.search,
    hash: o.hash,
    onChange: (open) => {
      document.body.dataset.hwReview = open ? 'set' : 'queue';
      if (!open) showGuest(false);
      if (open && session.mode !== 'review') setMode('review');
      ngResize();
    },
  });
  app.append(structures.left, structures.right, structures.below, structures.card, structures.sign);
  document.body.dataset.hwReview = structures.pending ? 'set' : 'queue';
  showGuest(structures.guest);
  if (structures.pending) session.mode = 'review';

  // ------------------------------------------------------------ Review: the queue of views
  const qList = h('ol', { id: 'hw-queue' });
  const qProgress = h('p', { className: 'note', id: 'hw-progress' });
  const qSlab = h('p', { className: 'note', id: 'hw-queue-slab' });
  const qFile = h('input', { type: 'file', id: 'hw-queue-file', accept: '.json,application/json', onchange: () => loadQueue() });
  panel(
    'review',
    'left',
    structures.entry,
    h('h3', {}, 'Queue of views'),
    qProgress,
    h(
      'button',
      {
        type: 'button',
        id: 'hw-newqueue',
        onclick: () => void askNewQueue(),
        title: 'Random fields of view on this plane of the open volume',
      },
      'New queue: 20 random views',
    ),
    h('button', { type: 'button', id: 'hw-addview', onclick: () => addView() }, 'Add this view'),
    h('label', {}, 'Load a queue (JSON)'),
    qFile,
    qSlab,
    qList,
  );
  const itemTitle = h('h3', { id: 'hw-item' }, 'No item');
  const itemQ = h('p', { className: 'note' });
  const decisionBtns = new Map<Decision, HTMLButtonElement>();
  const decRow = h('div', { className: 'hw-row hw-decide' });
  for (const d of DECISIONS) {
    const key = Object.entries(DECISION_KEYS).find(([, v]) => v === d)![0];
    const b = h(
      'button',
      { type: 'button', dataset: { decision: d }, onclick: () => decideNow(d) },
      d[0]!.toUpperCase() + d.slice(1) + ' ',
      h('kbd', {}, key.toUpperCase()),
    );
    decisionBtns.set(d, b);
    decRow.append(b);
  }
  const chips = h('div', { className: 'hw-chips' });
  const chipOn = new Set<string>();
  for (const r of REASONS) {
    const c = h('button', { type: 'button', className: 'hw-chip', textContent: r, 'aria-pressed': 'false' });
    c.onclick = () => {
      if (chipOn.has(r)) chipOn.delete(r);
      else chipOn.add(r);
      c.setAttribute('aria-pressed', String(chipOn.has(r)));
    };
    chips.append(c);
  }
  const note = h('textarea', { id: 'hw-note', rows: 3, placeholder: 'note (optional)' });
  const reviewer = h('input', { type: 'text', id: 'hw-reviewer', placeholder: 'anonymous' });
  try {
    reviewer.value = localStorage.getItem('hw-reviewer') ?? '';
  } catch {
    /* private mode */
  }
  reviewer.onchange = () => {
    try {
      localStorage.setItem('hw-reviewer', reviewer.value.trim());
    } catch {
      /* private mode */
    }
  };
  panel(
    'review',
    'right',
    itemTitle,
    itemQ,
    decRow,
    h('label', {}, 'Reasons'),
    chips,
    note,
    h('label', { htmlFor: 'hw-reviewer' }, 'Reviewer (self-asserted)'),
    reviewer,
    h(
      'div',
      { className: 'hw-row' },
      h('button', { type: 'button', onclick: () => step_(-1) }, '‹ Previous ', h('kbd', {}, 'K')),
      h('button', { type: 'button', onclick: () => step_(1) }, 'Next › ', h('kbd', {}, 'J')),
    ),
    h('button', { type: 'button', id: 'hw-itemview', onclick: () => goItem(review.i) }, "Back to the item's view"),
    h('button', { type: 'button', id: 'hw-fix', onclick: () => fixInAnnotate() }, 'Fix in Annotate'),
    h(
      'div',
      { className: 'hw-row' },
      h('button', { type: 'button', id: 'hw-export-json', onclick: () => exportNow('json') }, 'Export JSON'),
      h('button', { type: 'button', onclick: () => exportNow('csv') }, 'Export CSV'),
    ),
    h('p', { className: 'note' }, 'Decisions are kept in this page only (export them as JSON or CSV); project files do not hold them yet.'),
  );

  // ------------------------------------------------------------ Workbench
  const wbCode = h('div', { className: 'hw-wb-code' });
  adopt(wbCode, ['pydemo', 'pycode']);
  const wbRun = h('div', { className: 'hw-row' });
  adopt(wbRun, ['pyrun', 'pyselftest']);
  const tabs = h('div', { className: 'hw-tabs', role: 'tablist' });
  const tabBody = h('div', { className: 'hw-tabbody' });
  adopt(wbCode, ['pyreads']);
  const consoleTab = h('div', { dataset: { tab: 'console' } });
  adopt(consoleTab, ['pyout', 'pynote']);
  const figTab = h(
    'div',
    { dataset: { tab: 'figures' }, hidden: true },
    h(
      'p',
      { className: 'note' },
      'Figures (PNG images from the code, e.g. matplotlib) will appear here once the Python bridge can send images to the page (planned, #19).',
    ),
  );
  const layerList = h('ul', { id: 'hw-wb-layers' });
  const layTab = h(
    'div',
    { dataset: { tab: 'layers' }, hidden: true },
    h('p', { className: 'note' }, 'Layers in the view: show or hide them (nothing is deleted).'),
    layerList,
  );
  tabBody.append(consoleTab, figTab, layTab);
  for (const [k, label] of [
    ['console', 'Console'],
    ['figures', 'Figures'],
    ['layers', 'Layers'],
  ] as const) {
    const b = h(
      'button',
      { type: 'button', role: 'tab', dataset: { tab: k }, 'aria-selected': String(k === 'console'), onclick: () => showTab(k) },
      label,
    );
    tabs.append(b);
  }
  const pyPane = panel('workbench', 'right', h('h3', {}, 'Python on this view'), wbCode, wbRun, tabs, tabBody);
  pyPane.id = 'hw-pypane';
  pyPane.setAttribute('role', 'region');
  pyPane.setAttribute('aria-label', 'Python on this view');
  // the divider between the viewer and the pane (#218): drag it to resize; its handle collapses and expands the pane
  const pyHandle = h('button', { type: 'button', id: 'hw-py-handle', 'aria-controls': 'hw-pypane', 'aria-expanded': 'true' });
  const pySplit = h('div', { className: 'hw-split', id: 'hw-py-split', dataset: { for: 'workbench' } }, pyHandle);
  app.append(pySplit);
  let pane: PaneState = defaultPane();
  try {
    pane = parsePane(localStorage.getItem(PANE_KEY));
  } catch {
    /* private mode */
  }
  // what is stored is the person's own choice: a pane opened by a link (setPaneOpen(true, false)) stays open on screen but
  // is stored as it was, until the person toggles or resizes it
  let savedOpen = pane.open;
  const narrow = window.matchMedia('(max-width:820px)'); // the one-column layout (#185): the pane sits below the viewer
  const stacked = () => narrow.matches;
  const paneSize = () => (stacked() ? pyPane.getBoundingClientRect().height : pyPane.getBoundingClientRect().width);
  function savePane() {
    try {
      localStorage.setItem(PANE_KEY, serializePane({ ...pane, open: savedOpen }));
    } catch {
      /* private mode */
    }
  }
  /** Neuroglancer lays out its panels on the frame's resize event: send one once the grid has its new size */
  function ngResize() {
    requestAnimationFrame(() => {
      try {
        byId<HTMLIFrameElement>('ng')?.contentWindow?.dispatchEvent(new Event('resize'));
      } catch {
        /* the frame is loading */
      }
    });
  }
  function applyPane() {
    document.body.dataset.hwPy = pane.open ? 'open' : 'closed';
    for (const [k, v] of [
      ['--hw-py-w', pane.w],
      ['--hw-py-h', pane.h],
    ] as const)
      if (v) app.style.setProperty(k, `${v}px`);
      else app.style.removeProperty(k);
    pyHandle.setAttribute('aria-expanded', String(pane.open));
    pyHandle.setAttribute('aria-label', 'Python pane');
    pyHandle.setAttribute(
      'aria-keyshortcuts',
      stacked()
        ? 'Enter Space ArrowUp ArrowDown Shift+ArrowUp Shift+ArrowDown'
        : 'Enter Space ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight',
    );
    pyHandle.textContent = stacked() ? (pane.open ? '▾' : '▴') : pane.open ? '›' : '‹';
    pyHandle.title = `${pane.open ? 'Collapse' : 'Expand'} the Python pane (Enter or Space); arrow keys or dragging the divider resize it`;
  }
  function setPaneOpen(open: boolean, save = true) {
    if (save) savedOpen = open;
    if (pane.open === open) return;
    pane.open = open;
    applyPane();
    if (save) savePane();
    ngResize();
  }
  /** Workbench with the pane open; what is stored stays the person's choice (a link or the review panel opened it) */
  function showPythonPane() {
    if (session.mode !== 'workbench') setMode('workbench');
    setPaneOpen(true, false);
  }
  /** the person's own code: in the drawer of Run in Annotate, elsewhere in the Python pane */
  function showCode() {
    if (session.mode !== 'annotate') return showPythonPane();
    setList(true);
    runs.showCode();
  }
  /** set the pane's size (kept within its limits), opening it; drawn at once, stored and sent to Neuroglancer by the caller */
  function sizePane(x: number) {
    if (stacked()) pane.h = clampPane(x, window.innerHeight, PANE_MIN_H);
    else pane.w = clampPane(x, document.querySelector('main')!.getBoundingClientRect().width + (pane.open ? paneSize() : 0), PANE_MIN_W);
    if (!pane.open) savedOpen = true; // dragging or a key opened a collapsed pane: the person's choice
    pane.open = true; // resizing a pane a link opened stores its size, not an open state the person did not choose
    applyPane();
  }
  pyHandle.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return; // the browser's and the system's own shortcuts
    const next = nudgePane(pane.open ? paneSize() : 0, e.key, e.shiftKey, stacked());
    if (next === null) return;
    e.preventDefault();
    if (!pane.open) {
      if (next > 0) setPaneOpen(true); // a growing key opens the pane at its stored size
      return;
    }
    sizePane(next);
    savePane();
    ngResize();
  });
  // a press on the divider is captured, so a drag goes on over the Neuroglancer frame; a press and release on the handle
  // without moving toggles the pane (the captured release may not send the handle a click). The click handler serves the
  // keyboard (Enter, Space) and any click that came without that press.
  let drag: { x: number; y: number; size: number; id: number; onHandle: boolean } | null = null;
  let dragged = false;
  let pointerToggled = false;
  pyHandle.addEventListener('click', () => {
    if (!pointerToggled) setPaneOpen(!pane.open);
  });
  pySplit.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, size: pane.open ? paneSize() : 0, id: e.pointerId, onHandle: e.target === pyHandle };
    dragged = false;
    pySplit.setPointerCapture(e.pointerId);
  });
  pySplit.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = stacked() ? drag.y - e.clientY : drag.x - e.clientX; // toward the viewer grows the pane
    if (!dragged && Math.abs(d) < 4) return; // a click on the handle, not a drag
    if (!dragged) document.body.classList.add('hw-dragging');
    dragged = true;
    const x = drag.size + d;
    if (!pane.open && x < (stacked() ? PANE_MIN_H : PANE_MIN_W) / 2) return; // a collapsed pane opens once dragged out far enough
    sizePane(x);
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { onHandle } = drag;
    drag = null;
    if (dragged) {
      document.body.classList.remove('hw-dragging');
      savePane();
      ngResize();
    } else if (onHandle && e.type === 'pointerup') setPaneOpen(!pane.open);
    else return;
    pointerToggled = true; // the click this release may still send the handle is not a second toggle
    setTimeout(() => (pointerToggled = false), 0);
  };
  pySplit.addEventListener('pointerup', endDrag);
  pySplit.addEventListener('pointercancel', endDrag);
  narrow.addEventListener('change', () => {
    applyPane();
    ngResize();
  });
  applyPane();
  const showTab = (k: string) => {
    for (const b of tabs.querySelectorAll<HTMLElement>('button')) b.setAttribute('aria-selected', String(b.dataset.tab === k));
    for (const d of tabBody.children) (d as HTMLElement).hidden = (d as HTMLElement).dataset.tab !== k;
    if (k === 'layers') renderWbLayers();
  };

  // ------------------------------------------------------------ the viewer
  const hook = () => {
    const x = shell.hook();
    return x && x.ready && x.core ? x : null;
  };
  const core = () => hook()?.core ?? null;
  const viewer = () => core()?.viewer ?? null;

  function applyViewer(plan: { layout: Layout | null; ui: Parameters<typeof setUiVisibility>[1] }) {
    const v = viewer();
    if (!v) return;
    const { layout } = plan;
    if (layout !== null && !shell.ownsLayout && !inViewer(() => setLayout(v, layout))) {
      const layouts = { ...session.layouts };
      delete layouts[session.mode]; // it would be refused the next time, too
      session = { ...session, layouts };
      inViewer(() => setLayout(v, 'xy'));
    }
    inViewer(() => {
      setUiVisibility(v, ngUi(plan.ui));
      // Annotate has a scale bar of its own, beside the zoom; and lines through the middle would lie over what one draws
      const own = v as { showScaleBar?: { value: boolean }; showAxisLines?: { value: boolean } };
      for (const k of ['showScaleBar', 'showAxisLines'] as const) if (own[k]) own[k].value = session.mode !== 'annotate';
      plainViewer();
      shell.modeViews?.(session.mode);
      showScale();
    });
  }
  /** Does something with the viewer. False when that failed: the log says why, and the change of mode goes on (#523). */
  function inViewer(change: () => unknown): boolean {
    try {
      change();
      return true;
    } catch (e) {
      o.log?.(`the view of ${MODE_SPECS[session.mode].label} is not as it was: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  // Neuroglancer's own panel for a layer (its program and sliders) starts closed; these buttons open it where a mode has room for it
  const ngButtons = [explore.view, displaySec].map((at) => {
    const b = h('button', { type: 'button', className: 'hw-ng-panel', onclick: () => toggleNgPanel() }, 'Neuroglancer panel');
    b.title = "Neuroglancer's own controls of a layer: all sliders, and the program that draws it";
    at.append(b);
    return b;
  });
  function toggleNgPanel() {
    const l = viewer()?.selectedLayer;
    if (l) l.visible = !l.visible;
    renderNgPanel();
  }
  function renderNgPanel() {
    const on = !!viewer()?.selectedLayer?.visible;
    for (const b of ngButtons) b.setAttribute('aria-pressed', String(on));
  }

  // ------------------------------------------------------------ switching
  function setMode(to: ModeName) {
    const from = session.mode;
    const v = viewer();
    if (from !== to) shell.beforeMode?.(to);
    if (from === 'annotate' && to !== 'annotate') leaveAnnotate();
    const plan = planSwitch(session, to, v ? getLayout(v) : undefined);
    session = plan.session;
    applyViewer(plan);
    render();
    if (to === 'annotate') enterAnnotate();
    if (to === 'review') enterReview();
    if (to === 'workbench') renderWbLayers();
  }

  /** a mode the person picks: leaving Annotate would end a shape that is being drawn, so the page asks first */
  function chooseMode(to: ModeName, then: () => void = () => setMode(to)) {
    if (session.mode !== 'annotate' || to === 'annotate' || !shell.askShape || !shell.hook()?.trace?.info?.().drawing) return then();
    void shell.askShape().then((go) => {
      if (go) then();
      else byId('ng')?.focus(); // Enter and Esc go to the drawing again
    });
  }

  // strips without data and an unsure place: beside the sample in Explore, elsewhere in the panel with the settings
  const slabNotes = byId('evenrow');
  function placeNotes() {
    if (!slabNotes) return;
    if (session.mode === 'explore') explore.noteSlot.append(slabNotes);
    else displayPop.append(slabNotes);
  }

  function render() {
    document.body.dataset.hwMode = session.mode;
    closePop();
    placeNotes();
    if (info) (session.mode === 'workbench' ? aboutSec : explore.infoSlot).append(info);
    structures.setActive(session.mode === 'review');
    placeShared();
    placePlanes();
    explore.setActive(session.mode === 'explore'); // its catalog and thumbnails load only while its list is on screen
    checkRoom();
    regions.dataset.live = session.mode === 'annotate' ? '1' : '0'; // the list is drawn only while it is on screen
    for (const [m, b] of modeButtons) b.setAttribute('aria-pressed', String(m === session.mode));
  }

  function showData() {
    chooseMode('explore', () => {
      if (session.mode !== 'explore') setMode('explore');
      setListWidth('list');
      explore.show('browse');
      byId('hw-ex-sub')?.focus();
    });
  }

  // ------------------------------------------------------------ a window too small for Annotate
  // The page under the message stays as it is: the mode, the shapes, one that was begun. It is there again as soon as there is room.
  const IMAGE_MIN = { w: 480, h: 200 };
  const small = h(
    'div',
    { id: 'hw-small', role: 'status', hidden: true },
    h('p', {}, 'Annotate needs a larger window. Use a tablet or a computer, or make this window wider.'),
    h('p', { id: 'hw-small-kept', className: 'note', hidden: true }, 'Your shapes are kept while this page is open.'),
    h('button', { type: 'button', id: 'hw-small-explore', onclick: () => chooseMode('explore') }, 'Go to Explore'),
  );
  document.body.append(small);
  let covered = false;
  /** measured by the room that is left for the image, which is laid out under the message too; what the drawer with the code takes counts as room */
  function checkRoom() {
    const r = document.querySelector('main')!.getBoundingClientRect();
    const c = runs.drawer.parentElement!.getBoundingClientRect(); // empty while it is closed
    const under = c.top >= r.bottom;
    const [w, height] = [r.width + (under ? 0 : c.width), r.height + (under ? c.height : 0)];
    const on = session.mode === 'annotate' && (w < IMAGE_MIN.w || height < IMAGE_MIN.h);
    if (on) {
      small.style.top = `${app.getBoundingClientRect().top}px`; // under the question about code that came with the view, if there is one
      const t = shell.hook()?.trace;
      byId('hw-small-kept')!.hidden = !(t?.shapes?.().length || t?.info?.().drawing);
    }
    if (on === covered) return;
    covered = on;
    if (on) closePop();
    small.hidden = !on;
    app.inert = on;
  }
  const roomWatch = new ResizeObserver(() => checkRoom());
  roomWatch.observe(document.querySelector('main')!);
  roomWatch.observe(top);
  if (byId('rv-bar')) roomWatch.observe(byId('rv-bar')!);

  // ------------------------------------------------------------ Annotate actions
  let blindHidden: string[] = [];
  function classes(): number[] {
    const sel = byId<HTMLSelectElement>('trace-cls');
    return sel ? [...sel.options].map((x) => +x.value) : [];
  }
  function renderPalette() {
    const cur = +(byId<HTMLSelectElement>('trace-cls')?.value ?? NaN);
    palette.replaceChildren();
    for (const { cls, key } of paletteKeys(classes())) {
      const row = h(
        'button',
        {
          type: 'button',
          className: 'hw-cls',
          role: 'option',
          'aria-selected': String(cls === cur),
          dataset: { cls: String(cls) },
          onclick: () => setClass(cls),
        },
        h('i', { className: 'hw-swatch', style: `background:${CLASS_COLORS[cls] ?? '#999'}` }),
        h('span', {}, CLASS_NAMES[cls] ?? String(cls)),
        key ? h('kbd', {}, key) : null,
      );
      palette.append(row);
    }
    renderLabel();
  }
  /** the button of the label: its color and name */
  function labelNow(): string {
    return labelName(currentLabel());
  }
  function renderLabel() {
    labelSwatch.style.background = annots.colorOf(currentLabel());
    const name = labelNow();
    if (labelText.textContent === name) return;
    labelText.textContent = name;
    labelBtn.setAttribute('aria-label', `Label: ${name}`);
  }
  /** a label from the list of annotations, or its number key: what is drawn next. The tool stays as it is */
  function chooseLabel(l: Label) {
    // the class that its fill is stored with, when this label set has it
    if (l.source !== 'list' && l.class !== undefined) setControl('trace-cls', String(l.class));
    shell.chooseLabel?.(l);
    session.annotate.task = byId<HTMLSelectElement>('trace-task')?.value ?? session.annotate.task;
    session.annotate.cls = +(byId<HTMLSelectElement>('trace-cls')?.value ?? session.annotate.cls);
    renderPalette();
  }
  function setClass(cls: number) {
    shell.dropPicked?.();
    setControl('trace-cls', String(cls));
    session.annotate.cls = cls;
    renderPalette();
  }
  function setStroke(s: 'add' | 'subtract') {
    setControl('trace-mode', s);
    session.annotate.stroke = s;
    addBtn.setAttribute('aria-pressed', String(s === 'add'));
    subBtn.setAttribute('aria-pressed', String(s === 'subtract'));
  }
  /** closed and filled, or only the line. What cuts out is always filled */
  function setFill(on: boolean) {
    setControl('trace-fill', on);
    if (!on) setStroke('add');
    syncTool();
  }
  const drawsShape = () => currentTool === 'freehand' || currentTool === 'polygon';
  const chosenShape = () => {
    const t = shell.hook()?.trace;
    const id = t?.selection?.()?.id;
    return (id && t?.regions?.().find((x) => x.id === id)) || null;
  };
  function fillSelected() {
    const x = chosenShape();
    const run = x && shell.hook()?.trace?.edit?.(x.id, x.closed ? { op: 'fill', fill: !x.fill } : { op: 'close', fill: true });
    run?.catch(() => undefined); // the page says what went wrong (demo/trace-ui.js)
  }
  function setTool(t: string) {
    currentTool = t;
    setControl('trace-tool', t);
    if (session.mode === 'annotate') setControl('trace-on', true);
    syncTool();
  }
  /** the rail and the Edit block follow the tracing tool, whoever set it (the rail, a restored link, the shell) */
  function syncTool() {
    const tool = byId<HTMLSelectElement>('trace-tool')?.value ?? currentTool;
    if (toolButtons.has(tool)) currentTool = tool;
    for (const [k, b] of toolButtons) b.setAttribute('aria-pressed', String(k === currentTool));
    const shape = currentTool === 'edit' ? chosenShape() : null;
    editSec.hidden = !shape;
    if (ngLinesBtn && openPop?.pop.contains(ngLinesBtn)) ngLinesBtn.hidden = !shell.hook()?.trace?.ngLines?.();
    const fill = !!byId<HTMLInputElement>('trace-fill')?.checked;
    strokeGroup.hidden = !drawsShape();
    fillBtn.setAttribute('aria-pressed', String(fill));
    addBtn.hidden = subBtn.hidden = !fill;
    selGroup.hidden = !shape;
    if (shape) {
      say(selFill, 'fill', fillText(shape), lockedText(shape), !!lockedText(shape));
      const locked = shape.filling ? 'It is still being filled.' : outlineText(shape);
      const point = shell.hook()?.trace?.selection?.()?.vertex ?? null;
      const within = byId<HTMLSelectElement>('trace-edit-tol')?.selectedOptions[0]?.textContent ?? '';
      if (openBtn)
        if (shape.closed) say(openBtn, 'open', 'Open', locked || 'Make it a line, without a fill', !!locked);
        else say(openBtn, 'shut', 'Close', locked || 'Join its ends with a straight line', !!locked);
      if (simplifyBtn) say(simplifyBtn, 'simplify', 'Simplify', locked || `Fewer points, at most ${within} off`, !!locked);
      if (pointBtn)
        say(
          pointBtn,
          'point',
          'Delete point',
          locked || (point === null ? 'Click a point first' : 'Delete the point (Delete)'),
          !!locked || point === null,
        );
      if (delBtn) {
        const what = `Delete ${shownText(annots.nameOf(shape.id) ?? labelName(shape.label))}`;
        const kept = shape.keeps?.includes('delete') ? (shape.fixed ?? '') : '';
        delBtn.hidden = annots.removable(shape.id);
        delBtn.setAttribute('aria-label', what);
        say(delBtn, 'trash', '', kept || `${what} (Delete)`, !!kept || !!shape.filling);
      }
    }
    const cut = byId<HTMLSelectElement>('trace-mode')?.value === 'subtract';
    const said = chipText({
      tool: currentTool,
      label: labelNow(),
      fill,
      cut,
      selected: shape,
      name: shape ? annots.nameOf(shape.id) : undefined,
      touch: coarse.matches,
      blind: session.annotate.blind,
    });
    const key = JSON.stringify([said, labelSwatch.style.background, currentTool]);
    if (chip.dataset.key === key) return;
    chip.dataset.key = key;
    const dot = h('i', { className: 'hw-swatch', hidden: currentTool === 'edit' });
    dot.style.background = labelSwatch.style.background;
    chip.replaceChildren(dot, h('b', {}, said.title), h('span', {}, said.text));
  }
  // place, scale and zoom
  function placeNow(): { names: string[]; at: ArrayLike<number> } | null {
    const c = core();
    if (!c) return null;
    const m = (c.viewer as ZoomViewer).mouseState;
    return { names: Object.keys(c.state().dimensions ?? {}), at: m?.active && m.position?.length ? m.position : c.position() };
  }
  function updatePlace() {
    const c = core();
    if (!c) return;
    // the names of the axes stay as they are: reading the whole state for each move would be slow
    const names = planeNames.length ? planeNames : (planeNames = Object.keys(c.state().dimensions ?? {}));
    const m = (c.viewer as ZoomViewer).mouseState;
    const text = placeText(names, m?.active && m.position?.length ? m.position : c.position());
    if (posBtn.textContent !== text) posBtn.textContent = text;
    showScale();
  }
  /** An image has one scale bar at any time (#477): each view of a set has its own; else it is ours, or the viewer's where ours has no size */
  function showScale() {
    const v = viewer() as (ZoomViewer & { showScaleBar?: { value: boolean } }) | null;
    if (!v || session.mode !== 'annotate') return;
    const um = shell.viewSetOn ? null : umPerPixel(v);
    drawScale(scale, um);
    const own = shell.ownsLayout ? undefined : v.showScaleBar;
    if (own && own.value !== (um === null)) own.value = um === null;
  }
  let planeNames: string[] = [];
  async function copyPlace() {
    const p = placeNow();
    if (!p) return;
    const c = core()!.position(); // the pointer is on the button: the middle of the view
    const text = p.names.map((n, i) => `${n} ${Math.floor(c[i] ?? 0)}`).join(', ');
    await navigator.clipboard?.writeText(text).then(
      () => shell.tell?.(`Copied: ${text}`),
      () => shell.tell?.(text),
    );
  }
  function fitView() {
    const p = planeInfo();
    const v = viewer() as (NgLayoutViewerLike & ZoomViewer) | null;
    const cur = shell.current;
    const el = [...(v?.display?.panels ?? [])].find((q) => q.sliceView && q.element?.clientWidth)?.element;
    const um = umPerPixel(v);
    if (!v || !cur || !el) return;
    const axis = p?.axis ?? 'z';
    const names = Object.keys(core()!.state().dimensions ?? {});
    const pos = [...core()!.position()];
    const side = (n: string) => (cur.shape[SHAPE_INDEX[n]!] ?? 1) * (cur.sp[SHAPE_INDEX[n]!] ?? 1);
    const flat = ['x', 'y', 'z'].filter((n) => n !== axis);
    for (const n of flat) {
      const i = names.indexOf(n);
      const lo = cur.ids.length > 1 ? 0 : Math.round((cur.off[SHAPE_INDEX[n]!] ?? 0) / (cur.sp[SHAPE_INDEX[n]!] ?? 1));
      if (i >= 0) pos[i] = lo + (cur.shape[SHAPE_INDEX[n]!] ?? 1) / 2;
    }
    const across = axis === 'x' ? 'z' : 'x';
    const down = flat.find((n) => n !== across)!;
    setCamera(v, pos);
    const z = v.navigationState?.zoomFactor;
    const now = um ?? z?.value; // without a size of the pixels the sides are in pixels too
    if (z && now) z.value *= (1.04 * Math.max(side(across) / el.clientWidth, side(down) / el.clientHeight)) / now;
  }
  let stainKey = '';
  function renderStains() {
    const s = shell.stainButtons?.() ?? null;
    const key = JSON.stringify(s);
    if (key === stainKey) return;
    stainKey = key;
    const held = stainBtns.contains(document.activeElement) ? document.activeElement?.textContent : null;
    stainBtns.replaceChildren(
      ...(s && s.all.length > 1 ? s.all : []).map((n) => {
        const b = h('button', { type: 'button', title: `Show ${n} (F: next stain)`, onclick: () => shell.showStain?.(n) }, n);
        b.setAttribute('aria-pressed', String(!!s?.on.includes(n)));
        return b;
      }),
    );
    if (held) [...stainBtns.children].forEach((b) => b.textContent === held && (b as HTMLElement).focus());
  }
  /** a view that is turned goes back to straight */
  function straighten() {
    (viewer() as { navigationState?: { pose?: { orientation?: { reset(): void } } } } | null)?.navigationState?.pose?.orientation?.reset();
  }
  function setPlane(p: string) {
    const v = viewer();
    if (v && (PLANE_AXIS[p] || p === ALL_PLANES)) {
      straighten();
      setLayout(v, p);
    }
    updatePlane();
  }
  function refLayers(): LayerSpec[] {
    const c = core();
    return c ? c.layers().filter((l) => isResultLayer(l)) : [];
  }
  /** every result in the view with a box that says whether it is on the image; blind labeling names none of them */
  let refKey = '';
  function renderRef() {
    const blindNow = session.annotate.blind;
    const items = blindNow ? [] : refLayers().map((l) => ({ name: l.name, on: l.visible !== false }));
    const key = JSON.stringify([blindNow, items]);
    if (key === refKey) return;
    refKey = key;
    const focused = refList.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.layer : undefined;
    refList.replaceChildren(
      ...items.map(({ name, on }) => {
        const cb = h('input', { type: 'checkbox', checked: on, dataset: { layer: name }, onchange: () => setReference(name, cb.checked) });
        return h('label', { className: 'check', title: name }, cb, h('span', {}, name));
      }),
    );
    refList.append(
      items.length
        ? h('p', { className: 'note' }, h('kbd', {}, 'M'), ' hides and shows them.')
        : h('p', { className: 'note' }, blindNow ? 'Hidden while you label blind.' : 'No model result in this view.'),
    );
    if (focused !== undefined) [...refList.querySelectorAll('input')].find((x) => x.dataset.layer === focused)?.focus();
  }
  function setReference(name: string, on: boolean) {
    const v = viewer();
    if (!v || session.annotate.blind) return;
    setLayersVisible(v, [name], on);
    renderRef();
  }
  let flashed: string[] = []; // the results that M took off the image
  function flashReference() {
    const v = viewer();
    if (!v || session.annotate.blind) return;
    const all = refLayers();
    const on = all.filter((l) => l.visible !== false).map((l) => l.name);
    if (on.length) flashed = setLayersVisible(v, on, false);
    else {
      const back = all.map((l) => l.name).filter((n) => flashed.includes(n));
      setLayersVisible(v, back.length ? back : all.map((l) => l.name), true);
    }
    renderRef();
  }
  function setBlind(on: boolean) {
    session.annotate.blind = on;
    blind.checked = on;
    shell.hook()?.trace?.hideProposals?.(on);
    runs.render();
    const v = viewer();
    if (!v) return renderRef();
    if (on) {
      const c = core();
      blindHidden = [...new Set([...blindHidden, ...setLayersVisible(v, blindHides(c ? c.layers() : []), false)])];
    } else {
      setLayersVisible(v, blindHidden, true);
      blindHidden = [];
    }
    renderRef();
    syncTool();
  }
  /** `again`: the same mode, in a new viewer: a tool that was chosen since it is there stays */
  function enterAnnotate(again = false) {
    const a = session.annotate;
    const cls = a.cls; // a new label set resets the class (the task's change handler): the one asked for is put back
    if (byId<HTMLSelectElement>('trace-task') && [...byId<HTMLSelectElement>('trace-task')!.options].some((x) => x.value === a.task))
      setControl('trace-task', a.task);
    if (classes().includes(cls)) {
      session.annotate.cls = cls;
      setControl('trace-cls', String(cls));
    } else session.annotate.cls = classes()[0] ?? cls;
    setStroke(a.stroke);
    if (again && toolIn === core()) setTool(currentTool);
    else setTool('edit'); // Annotate never opens with a drawing tool on
    renderPalette();
    renderRef();
    if (a.blind) setBlind(true);
    backToReview.hidden = reviewReturn === null;
    // shapes lie on planes of the image: a view cut at an angle is made straight
    const now = core()?.state();
    if (now && cutAxis(now) === null) straighten();
    updatePlane();
  }
  function restoreAnnotate(ui: unknown) {
    session.annotate = decodeAnnotate(ui, session.annotate);
    if (session.mode !== 'annotate') return; // entering Annotate (or its next frame) applies them
    if (!session.annotate.blind && blind.checked) setBlind(false);
    enterAnnotate();
  }
  function leaveAnnotate() {
    partBox.hidden = true;
    coarseBox.hidden = true; // about drawing; checkThickness shows it again on return
    closePop();
    setControl('trace-on', false);
    if (blindHidden.length) {
      const v = viewer();
      if (v) setLayersVisible(v, blindHidden, true);
      blindHidden = [];
    }
  }

  // The first shape fixes how thick the label planes are, from the zoom (demo/trace-ui.js). Zoomed out, one of them takes in many
  // planes of the image, and shapes on planes nearby fall together: said on the image before the first shape, and while it is so.
  let coarseOk = 0; // the thickness the person has accepted, for this tab
  try {
    coarseOk = Number(sessionStorage.getItem('hw-thick-planes')) || 0;
  } catch {
    /* private mode */
  }
  async function checkThickness() {
    const t = shell.hook()?.trace;
    const drawing = currentTool !== 'edit' && !t?.info?.().drawing;
    const now = drawing && t?.thickness ? await t.thickness(planeInfo()?.axis ?? 'z').catch(() => null) : null;
    if (session.mode !== 'annotate' || !now || !now.coarse || now.planes <= coarseOk) {
      coarseBox.hidden = true;
      return;
    }
    const depth = `${now.planes} planes of the image${now.um === null ? '' : ` (${+(now.um / 1000).toPrecision(2)} mm)`}`;
    const [head, text] = !now.fixed
      ? [
          'Zoom in before you draw.',
          `At this zoom each shape fills ${depth}. The first shape decides this for all later ones, so shapes on planes nearby would lie on top of each other.`,
        ]
      : [
          `Each of your shapes fills ${depth}.`,
          'Shapes on planes nearby lie on top of each other. ' +
            (now.shapes
              ? 'To draw plane by plane: save your work, clear all shapes, zoom in, and draw again.'
              : 'To draw plane by plane, start again from a closer zoom.'),
        ];
    const key = `${head}${text}`;
    if (coarseBox.dataset.key !== key) {
      coarseBox.dataset.key = key;
      const button = (id: string, label: string, onclick: () => void) => h('button', { type: 'button', id, onclick }, label);
      const zoom = () => {
        const v = viewer();
        if (v) setCamera(v, undefined, now.scale);
      };
      coarseBox.replaceChildren(
        h('p', {}, h('b', {}, head), ' ', text),
        !now.fixed
          ? button('hw-coarse-zoom', 'Zoom in', zoom)
          : now.shapes
            ? button('hw-coarse-clear', 'Clear all shapes…', () => byId('trace-clear')?.click())
            : button('hw-coarse-again', 'Start again', () => {
                if (
                  now.history &&
                  !window.confirm('Start again with finer planes? Undo cannot bring back the shapes that you deleted then.')
                )
                  return;
                t?.clear?.();
                zoom();
              }),
        button('hw-coarse-ok', 'Keep thick planes', () => {
          coarseOk = now.planes;
          try {
            sessionStorage.setItem('hw-thick-planes', String(coarseOk));
          } catch {
            /* private mode */
          }
          coarseBox.hidden = true;
          byId('ng')?.focus();
        }),
      );
    }
    coarseBox.hidden = false;
  }

  // plane navigator: the axis normal to the panel, its range from the open volume
  function planeInfo() {
    const c = core();
    const cur = shell.current;
    if (!c || !cur) return null;
    const v = c.viewer;
    const lay = getLayout(v);
    const axis = cutAxis(c.state());
    if (!axis) return null;
    const names = Object.keys(c.state().dimensions ?? {});
    const d = names.indexOf(axis);
    const si = SHAPE_INDEX[axis]!;
    if (d < 0) return null;
    const slab = cur.ids.length > 1;
    const lo = slab ? 0 : Math.round((cur.off[si] ?? 0) / (cur.sp[si] ?? 1));
    return { axis, d, lay, lo, hi: lo + (cur.shape[si] ?? 1) - 1, pos: c.position() };
  }
  /** one control for the planes of every image (#374): in the bar above the image, off where the view shows no plane */
  function updatePlane() {
    const cur = shell.current;
    const apart = !!cur?.image && !document.body.classList.contains('hw-cut'); // sections are separate pictures: no other direction
    const p = planeInfo();
    const n = p ? p.hi - p.lo + 1 : (cur?.shape[0] ?? 0); // known before the image is there, so that the bar does not move it
    planeNav.hidden = track.hidden = !cur || structures.open || (n < 2 && apart);
    viewBar.hidden = session.mode === 'annotate' || !cur || (planeNav.hidden && setbar?.hidden !== false);
    document.body.classList.toggle('hw-bar', !viewBar.hidden);
    placeWarnings();
    document.body.style.setProperty('--hw-bar', `${viewBar.offsetHeight}px`); // what lies over the image starts below it
    if (!core() || planeNav.hidden) return;
    planeSel.disabled = !!shell.viewSetOn || apart; // the views of a set show the plane of the slab
    planeSel.title = apart
      ? 'Sections are separate pictures: they have one direction'
      : shell.viewSetOn
        ? 'Views beside each other show this direction only'
        : 'The direction of the planes; all: three directions and 3-D';
    for (const e of planeNav.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')) e.disabled = !p;
    planeSlider.disabled = !p;
    track.style.visibility = p ? '' : 'hidden';
    if (!p) {
      if (planeSel.value) planeSel.value = ''; // so that every direction can be chosen, the one before too
      planeLabel.textContent = 'at an angle';
      planeLabel.title = 'The view is cut at an angle. Choose a direction to go through planes';
      return;
    }
    if ((document.activeElement !== planeSel || !planeSel.value) && [...planeSel.options].some((q) => q.value === p.lay))
      // a turned view: the plane that it shows
      planeSel.value = PLANE_AXIS[String(p.lay)] ? Object.keys(PLANE_AXIS).find((k) => PLANE_AXIS[k] === p.axis)! : String(p.lay);
    const z = Math.max(p.lo, Math.min(p.hi, Math.floor(p.pos[p.d] ?? 0)));
    planeLabel.textContent = `${z} (${p.lo}–${p.hi})`; // the numbers of Neuroglancer: from 0
    planeLabel.title = `Plane ${z} along ${p.axis}, of the planes ${p.lo} to ${p.hi}`;
    midBtn.title = (p.axis === 'z' && shell.middleText?.()) || 'Go to the plane in the middle';
    const drawn = session.mode === 'annotate' ? (shell.hook()?.trace?.regions?.() ?? []) : [];
    shown = planeMarks(drawn, p.axis, p.lo, p.hi);
    drawMarks(marks, shown, p.axis, goPlane);
    planeSlider.min = String(p.lo);
    planeSlider.max = String(p.hi);
    if (document.activeElement !== planeSlider) planeSlider.value = String(z);
  }
  /** a slab is bent: its middle is that of the tissue at this place */
  async function goMiddle() {
    const p = planeInfo();
    if (!p) return;
    const z = p.axis === 'z' ? await shell.middle?.() : null;
    goPlane(z ?? Math.floor((p.lo + p.hi) / 2));
  }
  /** a key for the planes */
  function stepKey(key: string): boolean {
    if (!PLANE_KEYS[key] || planeNav.hidden || !planeInfo()) return false;
    stepPlane(PLANE_KEYS[key]!);
    return true;
  }
  function goPlane(z: number) {
    const p = planeInfo();
    const v = viewer();
    if (!p || !v) return;
    if (shell.hook()?.trace?.hold?.()) return updatePlane();
    const pos = [...p.pos];
    pos[p.d] = Math.max(p.lo, Math.min(p.hi, Math.floor(z))) + 0.5; // a voxel center: the displayed plane is floor(z)
    setCamera(v, pos);
    updatePlane();
  }
  const stepPlane = (dz: number) => {
    const p = planeInfo();
    if (p) goPlane(Math.floor(p.pos[p.d] ?? 0) + dz);
  };

  // ------------------------------------------------------------ Review actions
  const slabNow = (): ReviewSlab | null => {
    const cur = shell.current;
    if (!cur) return null;
    const {
      sub = '',
      stain = '',
      sample = '',
      session: ses = '',
      mode = cur.ids.length > 1 ? 'slab' : 'strip',
      name,
      local,
    } = cur.at ?? {};
    // a review file does not name the files of a person's computer
    const image = local ? `image on a computer (${cur.ids[0]?.slice(1, 9)})` : (name ?? '');
    if (mode === 'image') return { sub: image, stain, sample, session: ses, mode, strips: [...cur.ids] };
    return { sub, stain, sample, session: ses, mode, strips: [...cur.ids] };
  };
  /** The queue and its decisions belong to one slab (#249): they end when another one is on screen, and so does a link's queue. */
  function syncReview() {
    const now = slabNow();
    if (!now) return;
    if (review.slab) {
      if (!sameStrips(review.slab, now)) dropReview();
    } else if (session.review) {
      linkSlab ??= now;
      if (!sameStrips(linkSlab, now)) session.review = null;
    }
  }
  function dropReview() {
    review = emptyReview();
    session.review = null;
    reviewReturn = null;
    backToReview.hidden = true;
    note.value = '';
    chipOn.clear();
    for (const ch of chips.children) ch.setAttribute('aria-pressed', 'false');
    renderReview();
  }
  function queueSpec(seed: number) {
    const c = core();
    const cur = shell.current;
    if (!c || !cur) return null;
    const s = c.state();
    const names = Object.keys(s.dimensions ?? {});
    const slab = cur.ids.length > 1;
    const ranges: Record<number, [number, number]> = {};
    for (const ax of ['x', 'y']) {
      const d = names.indexOf(ax);
      const si = SHAPE_INDEX[ax]!;
      if (d < 0) continue;
      const lo = slab ? 0 : (cur.off[si] ?? 0) / (cur.sp[si] ?? 1);
      ranges[d] = [lo, lo + (cur.shape[si] ?? 1)];
    }
    // a field of view, not the whole slab: at most an eighth of the volume's width across the panel
    const panelPx = byId('ng')?.clientWidth || 800;
    const widthVox = cur.shape[SHAPE_INDEX.x!] ?? 1;
    const scale = Math.min(s.crossSectionScale ?? Infinity, widthVox / 8 / panelPx);
    return { seed, n: 20, base: [...(s.position ?? c.position())], ranges, crossSectionScale: Number.isFinite(scale) ? scale : undefined };
  }
  function newQueue(seed = Math.floor(Math.random() * 2 ** 31)) {
    const q = queueSpec(seed);
    const slab = slabNow();
    if (!q || !slab) return;
    review = { items: randomQueue(q), records: {}, i: 0, slab };
    session.review = { seed, i: 0 };
    goItem(0);
  }
  const unsavedReview = () => (review.records === exportedRecords ? 0 : progress(review).done);
  /** whether another queue may replace this one: nothing is lost, or the person goes on without it */
  const mayReplace = async () => {
    const n = unsavedReview();
    return !n || !shell.askReview || (await shell.askReview(n)) === true;
  };
  const askNewQueue = async () => {
    if (await mayReplace()) newQueue();
  };
  function addView() {
    syncReview();
    const c = core();
    const slab = slabNow();
    if (!c || !slab) return;
    const s = c.state();
    const it = {
      id: `view${review.items.length + 1}`,
      position: [...(s.position ?? [])],
      crossSectionScale: s.crossSectionScale,
      question: 'Added from the view',
    };
    review = { ...review, items: [...review.items, it], i: review.items.length, slab };
    session.review = null; // a hand-made queue is not rebuilt from a seed
    renderReview();
  }
  async function loadQueue() {
    const f = qFile.files?.[0];
    qFile.value = '';
    const c = core();
    if (!f || !c) return;
    try {
      const q = readQueue(await f.text(), Object.keys(c.state().dimensions ?? {}).length);
      const slab = slabNow();
      if (!slab) throw new Error('no slab is on screen');
      if (q.slab && !sameStrips(q.slab, slab))
        throw new Error(
          slabTitle(q.slab) === slabTitle(slab)
            ? `it is for other strips of ${slabTitle(slab)} than the ones on screen`
            : `it is for ${slabTitle(q.slab)}: open that slab first`,
        );
      if (!(await mayReplace())) return;
      review = { items: q.items, records: {}, i: 0, slab, ...(q.slab ? {} : { unnamed: true }) };
      session.review = null;
      goItem(0);
    } catch (e) {
      qProgress.textContent = 'Could not load the queue: ' + (e instanceof Error ? e.message : String(e));
    }
  }
  function goItem(i: number) {
    syncReview();
    review = { ...review, i: Math.max(0, Math.min(review.items.length - 1, i)) };
    if (session.review) session.review = { ...session.review, i: review.i };
    const it = review.items[review.i];
    const v = viewer();
    if (it && v) setCamera(v, it.position, it.crossSectionScale);
    chipOn.clear();
    for (const ch of chips.children) ch.setAttribute('aria-pressed', 'false');
    const rec = it ? review.records[it.id] : undefined;
    note.value = rec ? rec.note : '';
    if (rec) for (const r of rec.reasons) chipOn.add(r);
    for (const ch of chips.children) ch.setAttribute('aria-pressed', String(chipOn.has(ch.textContent ?? '')));
    renderReview();
  }
  const step_ = (d: number) => {
    review = step(review, d);
    goItem(review.i);
  };
  function decideNow(d: Decision) {
    syncReview();
    const c = core();
    if (!c || !review.items[review.i]) return;
    const s = c.state();
    const visible = (s.layers ?? []).filter((l) => l.visible !== false).map((l) => l.name);
    const view = {
      position: [...(s.position ?? [])],
      ...(s.crossSectionScale !== undefined ? { crossSectionScale: s.crossSectionScale } : {}),
      ...(shell.imageShown ? { image: shell.imageShown } : {}),
    };
    review = decide(review, {
      decision: d,
      reasons: [...chipOn],
      note: note.value.trim(),
      reviewer: reviewer.value.trim() || 'anonymous',
      time: new Date().toISOString(),
      view,
      layers: visible,
    });
    goItem(review.i);
  }
  function renderReview() {
    const pr = progress(review);
    qProgress.textContent = review.items.length
      ? `${pr.done} of ${pr.total} decided (accept ${pr.counts.accept}, reject ${pr.counts.reject}, unsure ${pr.counts.unsure})`
      : 'No queue yet.';
    qSlab.textContent = !review.slab
      ? ''
      : review.unnamed
        ? `Shown on ${slabTitle(review.slab)}. The file does not say which slab its queue is for: check that it is this one.`
        : `Queue of ${slabTitle(review.slab)}.`;
    qList.replaceChildren(
      ...review.items.map((it, k) => {
        const r = review.records[it.id];
        return h(
          'li',
          { className: k === review.i ? 'on' : '', dataset: { decision: r ? r.decision : '' } },
          h(
            'button',
            { type: 'button', onclick: () => goItem(k) },
            `${it.id}`,
            h('span', { className: 'hw-badge' }, r ? r.decision : 'open'),
          ),
        );
      }),
    );
    const it = review.items[review.i];
    itemTitle.textContent = it ? `Item ${review.i + 1} of ${review.items.length}: ${it.id}` : 'No item';
    itemQ.textContent = it?.question ?? '';
    const rec = it ? review.records[it.id] : undefined;
    for (const [d, b] of decisionBtns) b.setAttribute('aria-pressed', String(rec?.decision === d));
    qList.querySelector('li.on')?.scrollIntoView({ block: 'nearest' });
  }
  /** Entering Review does not move the view; only a link's queue (its seed and cursor) is rebuilt and opened at its item. */
  function enterReview() {
    syncReview();
    const link = session.review;
    if (!review.items.length && link) {
      newQueue(link.seed);
      goItem(link.i);
    } else renderReview();
  }
  function fixInAnnotate() {
    reviewReturn = review.i;
    setMode('annotate');
  }
  function returnToReview() {
    chooseMode('review', () => {
      const i = reviewReturn;
      reviewReturn = null;
      setMode('review');
      if (i !== null) goItem(i);
    });
  }
  function exportNow(kind: 'json' | 'csv') {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    if (kind === 'json') download(`review-${stamp}.json`, exportReview(review, { created: new Date().toISOString() }), 'application/json');
    else download(`review-${stamp}.csv`, reviewCsv(review), 'text/csv');
    exportedRecords = review.records;
  }

  // ------------------------------------------------------------ Workbench
  function renderWbLayers() {
    const c = core();
    const v = viewer();
    if (!c || !v) return;
    layerList.replaceChildren(
      ...c.layers().map((l) => {
        const cb = h('input', {
          type: 'checkbox',
          checked: l.visible !== false,
          onchange: () => setLayersVisible(v, [l.name], cb.checked),
        });
        return h('li', {}, h('label', { className: 'check' }, cb, `${l.name} (${l.type ?? 'layer'})`));
      }),
    );
  }

  // ------------------------------------------------------------ keys (also inside the Neuroglancer frame, before its own bindings)
  /** The name that is being typed (of a shape, or the person's own) belongs into the file. The person can type on. */
  function finishName() {
    const at = document.activeElement;
    if (!(at instanceof HTMLInputElement) || !at.matches('#hw-name, #trace-annotator')) return;
    at.blur();
    at.focus({ preventScroll: true });
  }
  byId('proj-save')?.addEventListener('click', finishName, true); // before it saves: the button of the top bar and Ctrl+S press it too
  // A dialog answered with the mouse gives the box the focus back, but no caret, and letters are lost until it has one. So the caret comes
  // with the answer. The browser reports a closed dialog only with its next frame, which can be a second later on a busy computer (#414):
  // that report is for the ways out that are no answer, such as Esc. A dialog that is removed, not closed, has no report: so each has its own.
  const answered = new WeakSet<EventTarget>();
  const onAnswer = (e: Event) => {
    const d = (e.target as Element).closest?.('dialog');
    if (!d || document.querySelector('dialog[open]')) return;
    answered.add(d);
    finishName();
  };
  document.addEventListener('click', onAnswer);
  document.addEventListener('submit', onAnswer);
  document.addEventListener(
    'close',
    (e) => {
      if (!e.target || !answered.delete(e.target)) finishName(); // else the person may be typing by now: the name is not done yet
    },
    true,
  );
  /** Undo, redo and save, wherever the last click was. A text field keeps its own undo. */
  function onCommand(e: KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    const x = shell.hook();
    const t = x?.views?.on && x.views.info().align ? null : x?.trace;
    const save = k === 's' && !e.shiftKey && (!!projPanel || structures.open);
    const undo = k === 'z' && !e.shiftKey;
    const redo = (k === 'y' && !e.shiftKey) || (k === 'z' && e.shiftKey);
    if (!save && !((undo || redo) && session.mode === 'annotate' && t && !isTextField(e.target))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (save) {
      if (session.mode === 'review' && structures.open) {
        if (!e.repeat) structures.save(); // the answers of the review, also while a comment is written
      } else if (!e.repeat && project.offsetParent) {
        // not where the page hides the project file
        byId<HTMLButtonElement>('proj-save')?.click();
      }
    } else if (undo) t!.undo?.();
    else t!.redo?.();
  }
  const inFrame = (e: Event) => (e.target as Node | null)?.ownerDocument !== document;
  const overImage = () => !!byId('ng')?.matches(':hover') && !shell.hook()?.views?.info?.().align;
  // a control reached by the keyboard keeps Space and Enter; after a click with the mouse the image has them
  // (:focus-visible does not tell the two apart here: a key makes it true for a control that was clicked)
  let clicked = false;
  document.addEventListener('pointerdown', () => (clicked = true), true);
  document.addEventListener('keydown', (e) => e.key === 'Tab' && (clicked = false), true);
  const onControl = (e: Event) => !clicked && !inFrame(e) && !!(e.target as HTMLElement).matches?.('button, a, input, summary');
  let handHeld = false;
  // the key may come up in another window; a click into the viewer's frame also blurs this one, but the page keeps the focus
  window.addEventListener('blur', () =>
    setTimeout(() => {
      if (handHeld && !document.hasFocus()) shell.hook()?.trace?.hand?.((handHeld = false));
    }),
  );
  document.addEventListener(
    'keyup',
    (e) => {
      if (e.key !== ' ' || !handHeld) return;
      shell.hook()?.trace?.hand?.((handHeld = false));
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  function onKey(e: KeyboardEvent) {
    if (covered) return; // nothing under the message hears a key: a shape that was begun stays
    onCommand(e);
    const typing = isTextField(e.target) || (e.target as HTMLElement).tagName === 'SELECT'; // a box or a color keeps the focus after a click
    if (e.ctrlKey || e.metaKey || e.altKey || typing || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    let used = false;
    if (session.mode !== 'annotate' && !structures.open && stepKey(e.key)) {
      used = true;
    } else if (session.mode === 'explore' && k === 't' && !e.shiftKey) {
      used = true;
      if (!e.repeat) setListWidth(nextListWidth(listWidth));
    } else if (session.mode === 'explore' && (k === 'j' || k === 'k') && !e.shiftKey) {
      used = true;
      if (!e.repeat) explore.go(k === 'j' ? 1 : -1);
    } else if (k === 'i' && shell.toggleEven) {
      used = true;
      if (!e.repeat) shell.toggleEven();
    } else if (k === 'h' && e.shiftKey && shell.toggleFill && !structures.open) {
      used = true;
      if (!e.repeat) shell.toggleFill();
    } else if (k === DISPLAY.key.toLowerCase() && !look.hidden) {
      used = true;
      if (e.repeat) return;
      if (e.shiftKey) byId<HTMLButtonElement>('ci-auto')?.click();
      else switchDisplay();
    } else if (e.key === 'Escape' && !inFrame(e) && leaveDisplay()) {
      used = true;
    } else if (session.mode === 'annotate') {
      const label = annots.labelForKey(e.key);
      const tool = TOOLS.find((t) => t.key === k && !e.shiftKey);
      const t = shell.hook()?.trace;
      const chosen = k === 'h' ? (t?.regions?.().find((x) => x.chosen) ?? null) : null;
      const draft = !inFrame(e) && !(e.key === 'Enter' && onControl(e)) && !(e.target as HTMLElement).closest?.('[role="dialog"]');
      used = true;
      if (e.key === 'Escape' && closePop(true)) {
        // what is open over the image closes first; the shape that is being drawn stays
      } else if (draft && t?.draftPress?.(e.key)) {
        // the shape that is being drawn has Enter, Backspace and Esc, also after a click in the panel
      } else if (e.key === 'Escape' && (draft || (inFrame(e) && !t?.info?.().drawing)) && currentTool !== 'edit') {
        setTool('edit');
      } else if (e.key === 'Escape' && draft && t?.selection?.()) {
        t.select?.(null);
      } else if (k === ' ' && (inFrame(e) || overImage()) && !onControl(e))
        t?.hand?.((handHeld = true)); // Neuroglancer would change its panels, and a button in focus would be pressed
      else if (e.key === '?') showKeys();
      else if (tool) {
        if (tool.id === currentTool || !t?.hold?.()) setTool(tool.id); // another tool would end a shape that is being drawn
      } else if (label) chooseLabel(label);
      else if ((k === 'a' || k === 's') && drawsShape()) {
        setFill(true);
        setStroke(k === 'a' ? 'add' : 'subtract');
        syncTool();
      } else if (k === 'h' && chosen) t?.setHidden?.(chosen.id, !chosen.hidden);
      else if ((e.key === 'Delete' || e.key === 'Backspace') && !inFrame(e) && t?.selection?.()) t.deleteKey?.(e);
      else if (stepKey(e.key)) used = true;
      else if (k === 'm') flashReference();
      else if (k === RUN_KEY.toLowerCase() && !e.shiftKey) switchRun();
      else used = false;
    } else if (session.mode === 'review' && structures.open) {
      used = structures.key(e);
    } else if (session.mode === 'review' && review.items.length) {
      const d = DECISION_KEYS[k];
      used = true;
      if (d) decideNow(d);
      else if (k === 'j' || k === 'k') step_(k === 'j' ? 1 : -1);
      else used = false;
    }
    if (used) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }
  document.addEventListener('keydown', onKey, true);

  // ------------------------------------------------------------ follow the frame and the shell
  byId('trace-task')?.addEventListener('change', () => {
    session.annotate.task = byId<HTMLSelectElement>('trace-task')!.value;
    session.annotate.cls = classes()[0] ?? session.annotate.cls;
    renderPalette();
  });
  byId('trace-cls')?.addEventListener('change', (e) => {
    session.annotate.cls = +(e.target as HTMLSelectElement).value;
    renderPalette();
  });
  byId('trace-tool')?.addEventListener('change', () => {
    toolIn = core();
    syncTool();
  });
  setInterval(() => {
    if (session.mode === 'annotate' && !covered) updatePlace();
  }, 120);
  /** a bar under the image, or names above the views, move what lies on the image */
  function placeFeet() {
    const m = document.querySelector('main')!;
    const ng = byId('ng')?.getBoundingClientRect();
    const r = m.getBoundingClientRect();
    if (ng) m.style.setProperty('--hw-foot', `${Math.max(0, Math.round(r.bottom - ng.bottom))}px`);
    // under the bars of the views, a slab's (#306) or those of compared images (#472), and under what an image that is no stain says about
    // itself (how sure its place is). They are in the page only while there are views; the bar of a single view is there, but has no height
    let head = 0;
    const doc = byId<HTMLIFrameElement>('ng')?.contentDocument;
    for (const e of doc?.querySelectorAll<HTMLElement>('.hwv-head, .hwv-what:not(.ask)') ?? []) {
      const b = e.getBoundingClientRect();
      if (b.height && b.top < 60) head = Math.max(head, Math.ceil(b.bottom) - (e.className === 'hwv-head' ? 0 : 4));
    }
    m.style.setProperty('--hw-head', `${head}px`);
  }
  let seenCore: CoreLike | null = null;
  const seenPy = new Set<string>();
  /** the line in the top bar that names the data on screen. What it says decides the rows of the bar in a small window (#367) */
  function renderDataLine() {
    const cur = shell.current;
    const strip = byId<HTMLSelectElement>('strip');
    const modeSel = byId<HTMLSelectElement>('mode');
    const val = (id: string) => byId<HTMLSelectElement>(id)?.value ?? '';
    // the slab on screen; while one is being opened, the one chosen, with an ellipsis
    const at = cur?.at ?? { sub: val('sub'), stain: val('stain'), sample: val('sample'), mode: modeSel?.value ?? '' };
    const where = at.mode === 'strip' ? (strip?.selectedOptions[0]?.textContent ?? 'one strip') : 'whole slab';
    const image = cur?.at?.mode === 'image' ? cur.at.name : undefined;
    const none = cur ? undefined : document.body.dataset.hwNone; // what is said while no slab is chosen (a link to other data)
    const full = `${at.sub} · ${at.stain} · sample ${at.sample} · ${where}`;
    dataLine.title = `${image ?? full}. Click for the samples (Explore)`;
    dataLine.textContent =
      session.mode === 'annotate' && !image && !none
        ? `${at.sub} · ${at.sample}${at.mode === 'strip' ? ` · ${where}` : ''}${cur ? '' : ' …'}`
        : (image ?? none ?? `${at.sub} · ${at.stain} · sample ${at.sample} · ${where}${cur ? '' : ' …'}`);
  }
  let tick = 0;
  setInterval(() => {
    const c = core();
    renderDataLine();
    syncReview();
    renderSave();
    look.hidden = !shell.current;
    if (!c) return;
    if (c !== seenCore) {
      planeNames = [];
      seenCore = c; // a new Neuroglancer frame (first load, other data, a link): put this mode's layout, chrome and keys into it
      byId<HTMLIFrameElement>('ng')?.contentWindow?.addEventListener('keydown', onKey, true);
      byId<HTMLIFrameElement>('ng')?.contentWindow?.addEventListener('pointerdown', () => closePop(), true);
      const page = byId<HTMLIFrameElement>('ng')?.contentDocument;
      const trace = shell.hook()?.trace;
      if (trace) trace.naming = { names: () => annots.names(), stain: () => shell.current?.at?.stain ?? '' };
      if (page)
        labelAtPointer(
          page,
          {
            region: (e) => shell.regions?.mark?.(e) ?? null,
            shapes: (x, y) => (shell.hook()?.trace?.at ? shell.hook()!.trace!.at!(x, y) : []),
            nameOf: (id) => annots.nameOf(id),
            did: () => shell.hook()?.trace?.did ?? '',
          },
          (f) => (c.viewer as unknown as OverlayViewer).display.updateFinished?.add(f),
        );
      blindHidden = [];
      // a link or project file brings the panels it was made with
      const own = shell.current?.layout;
      if (own !== undefined && !shell.ownsLayout) session.layouts[session.mode] = own;
      const plan = planSwitch(session, session.mode, undefined);
      // a review of structures looks along the axis of its structure, and has set that already
      applyViewer(session.mode === 'review' && structures.open ? { ...plan, layout: null } : plan);
      if (session.mode === 'annotate') enterAnnotate(true);
      if (session.mode === 'review') enterReview();
    }
    // a view carrying Python code (a link, a project file): it waits in the shell's review panel (#67), whose banner sits under
    // the top bar, and nothing runs until the person allows it there; meanwhile show Workbench with the Python pane open, where
    // its output appears once allowed. The code is not put in the editor: the panel shows it, and puts editor code there on request.
    const pending = (shell.hook() as { pendingPy?: { id: string }[] } | null | undefined)?.pendingPy ?? [];
    if (pending.some((p) => !seenPy.has(p.id))) {
      for (const p of pending) seenPy.add(p.id);
      showPythonPane();
    }
    sayPart();
    renderStains();
    placeFeet();
    placeDisplay();
    updatePlane();
    if (session.mode === 'annotate') {
      syncTool();
      renderLabel();
      // what was picked on the image is in the first tab
      const picked = pickedNow();
      if (picked && picked !== pickedBefore && runs.tab === 'run') runs.show('list');
      pickedBefore = picked;
      runs.render();
      if (tick % 2 === 0) renderRef();
      void checkThickness();
      const help = viewer()?.helpPanelState?.location;
      if (help?.visible) {
        help.visible = false; // Neuroglancer's list names keys that do other things here
        showKeys();
      }
    }
    structures.tick();
    renderNgPanel();
    if (session.mode === 'explore' && tick % 2 === 0) {
      explore.tick();
    }
    if (session.mode === 'workbench' && !layTab.hidden && tick % 5 === 0) renderWbLayers();
    tick++;
  }, 400);

  // a link to a view (or ?sample=, ?data=) opens on that view; otherwise Explore starts on the list (and only then loads its catalog).
  // The list's width and the rest are as the page was drawn from its first paint (first.ts, #367).
  const first = safeLayout(o.search, o.hash, o.again);
  listWidth = first.list;
  applyListWidth();
  explore.show(first.explore);
  render();
  // the line in the bar from the start, and at once when the shell says what it opens in place of a slab (a link to an image)
  renderDataLine();
  new MutationObserver(() => renderDataLine()).observe(document.body, { attributes: true, attributeFilter: ['data-hw-none'] });
  if (decoded.notice) status.append(h('span', { className: 'hw-notice', role: 'alert' }, decoded.notice));
  installStart({
    main: document.querySelector('main')!,
    mode: () => session.mode,
    data: async (what) => (await shell.dataPanel?.())?.open(what),
    project: (file) => shell.loadProject?.(file),
    kept: async () => (await shell.keptWork?.()) ?? [],
  });
  const api: ModesApi = {
    startsEmpty,
    updatePlane,
    compare(on) {
      if (on && !waiting.on) closePop();
      comparing = on;
      hold();
      placeFeet(); // the bar came or went: what lies on the image is above it at once
    },
    get mode() {
      return session.mode;
    },
    setMode,
    restoreAnnotate,
    follow: (dataset, { list = false, keep = false } = {}) => {
      if (!keep) explore.follow(dataset);
      explore.show(list ? 'browse' : 'view');
    },
    get listOf() {
      const { dataset, ...rest } = session.explore.filter;
      if (session.mode !== 'explore' || !dataset || dataset === BUILT_IN.id) return null;
      return { dataset, all: !Object.values(rest).some(Boolean) };
    },
    openFirst: explore.openFirst,
    showPythonPane,
    showCode,
    linkState: () => encodeModes(session),
    get session() {
      return session;
    },
    get review() {
      return review;
    },
    get unsentComments() {
      return talk.drafts();
    },
    get unsavedReview() {
      return unsavedReview();
    },
    scaleBar: showScale,
    panel: () => {
      if (regions.dataset.live === '1') annots.render();
    },
    lookAlong: (axis) => {
      const now = viewer() && getLayout(viewer()!);
      const to = Object.keys(PLANE_AXIS).find((p) => PLANE_AXIS[p] === axis);
      if (session.mode !== 'annotate' || shell.ownsLayout || !to || typeof now !== 'string' || !PLANE_AXIS[now] || now === to) return;
      planeSel.value = to;
      setPlane(to);
    },
    dropReview,
    openDisplay: () => showDisplay(true),
    beside: explore.beside,
    notice: decoded.notice,
    structures,
  };
  return api;
}
