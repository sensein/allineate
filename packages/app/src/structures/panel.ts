// Reviewing labeled structures (issue #288): the list, the question, the bar under the image, and the first screen. It is a part of
// Review mode (modes/ui.ts), shown while a review set is open. For somebody who has never used the page: open, look, answer, next.
// All text of a set is put in as text. Nothing is sent anywhere; the answers are in this browser until the person saves the file.
import type { ShapeLabel } from '../../../annotate/src/trace.js';
import { setCamera, setLayersVisible, setLayout, type NgLayoutViewerLike } from '../../../core/src/layout.js';
import { copyInClick } from '../clipboard.js';
import { byId, download, h } from '../modes/dom.js';
import { GUEST_KEY, OPEN_KEY, reviewAsked } from '../modes/first.js';
import { blocksAround, type Box3, type SliceViewLike } from './around.js';
import { boxOf, createOverlay, onPlane, thickness, type DrawnShape, type Overlay, type OverlayViewer } from './overlay.js';
import {
  AXES,
  IN_PLANE,
  answer,
  exportAnswers,
  isDone,
  mergeAnswers,
  nameQuestion,
  newAnswers,
  nextOpen,
  outlineQuestion,
  outlineRule,
  packSet,
  progress,
  readAnswers,
  readReviewSet,
  samePerson,
  sha256Of,
  shownVersion,
  unpackSet,
  type Answer,
  type AnswerPatch,
  type Answers,
  type Axis,
  type NameAnswer,
  otherPlaces,
  type OpenedSlab,
  type OutlineAnswer,
  type PageFacts,
  type Pair,
  type Place,
  type ReviewImage,
  type ReviewSet,
  type SeenView,
  type Structure,
  upTurn,
  wrongSlab,
} from './set.js';
import {
  dropReview,
  keepReview,
  keepSet,
  keptReview,
  keptReviews,
  keptSet,
  lastReview,
  reviewKey,
  setOf,
  storeIsSlow,
  StoreSlow,
  tidyReviews,
  type KeptReview,
} from './store.js';
import { loadTerms, searchTerms, type TermList } from './terms.js';
import { FIT_NOTE, isMirrored, readFrames, sidesOf, whereText, type Frames, type SlabFrame } from './where.js';

interface CurrentLike {
  ids: string[];
  sp: number[];
  shape: number[];
  channels?: { stain: string; layer: string }[];
  at?: { sub: string; stain: string; sample: string; session: string; mode: string };
  image?: { id: string } | null;
}
export interface ReviewShell {
  hook(): { ready?: boolean } | null | undefined;
  openSample?(o: { sub: string; stain: string; sample: string; session: string; channels: string[] }): Promise<unknown>;
  /** open an image that a link or file names (image-spec.ts) */
  openImage?(spec: unknown): Promise<unknown>;
  readonly current: CurrentLike | null;
  readonly imageShown?: string | null;
  /** where the strips of the slab on screen lie (set.ts, otherPlaces); null while that is not known */
  readonly stripPlaces?: string | null;
  toggleEven?(): void;
  /** the slab on screen as a set names one; null while it is not there */
  readonly openedSlab?: OpenedSlab | null;
  /** a dropped file that is a label or project file: loaded as on the other pages (#357); false: it is not one */
  takeFile?(f: File): Promise<boolean>;
}
interface CoreLike {
  viewer: NgLayoutViewerLike & OverlayViewer;
  position(): number[];
  dimensionNames(): string[];
  patchLayer?(name: string, patch: { shaderControls?: Record<string, unknown> }): unknown;
}
export interface StructuresOptions {
  shell: ReviewShell;
  core(): CoreLike | null;
  /** the keys of the page in the frame of the viewer, which takes the focus when it starts */
  keysInFrame(): void;
  /** the address of the site */
  base: string;
  search: string;
  hash: string;
  /** a set opened or closed: the page shows its panels, or the queue */
  onChange(open: boolean): void;
}
export interface StructuresApi {
  readonly left: HTMLElement;
  readonly right: HTMLElement;
  readonly below: HTMLElement;
  readonly card: HTMLElement;
  /** over the image while there is nothing to judge yet */
  readonly sign: HTMLElement;
  /** what Review shows above its queue while no set is open */
  readonly entry: HTMLElement;
  readonly open: boolean;
  /** the address, or the reload of a page with an open set, asks for a set */
  readonly pending: boolean;
  /** opened with a review link: the page shows the review and nothing else */
  readonly guest: boolean;
  /** show the whole page; the review stays open */
  whole(): void;
  start(): Promise<void>;
  openText(text: string, sha256?: string): Promise<boolean>;
  setActive(on: boolean): void;
  key(e: KeyboardEvent): boolean;
  /** save the answers to a file (Ctrl + S) */
  save(): void;
  tick(): void;
  /** for tests */
  readonly state: { set: ReviewSet | null; sha256: string; answers: Answers | null; chosen: string | null; ready: boolean };
}

/** whose answers this tab holds (reviewKey): a reload goes on with them, also when somebody else answered in another tab since */
const WHO_KEY = 'hw-review-who';
const LAYOUT_OF: Record<Axis, string> = { z: 'xy', y: 'xz', x: 'yz' };
/** the axis that runs down the screen in each cut (Neuroglancer: x-y has y, x-z has z, y-z has y) */
const DOWN: Record<Axis, Axis> = { z: 'y', y: 'z', x: 'y' };
const STAIN_NAMES: Record<string, string> = { YO: 'nuclei', NN: 'neurons', LEC: 'vessels', NPY: 'NPY', SST: 'SST', CR: 'calretinin' };
const NAME_TEXT: Record<NameAnswer, string> = {
  right: 'Yes',
  some: 'Some of them',
  wrong: 'No, something else',
  'not there': 'Not there',
  "can't tell": "Can't tell",
};
const OUTLINE_TEXT: Record<OutlineAnswer, string> = { right: 'Yes', some: 'Some of them', off: 'No, off', "can't tell": "Can't tell" };
const ORIGIN_TEXT = { drawn: 'drawn', tool: 'made with a tool', atlas: 'carried over from an atlas', model: 'made by a model' } as const;
const MAKER_TEXT = { person: 'a person', software: 'software', atlas: 'an atlas' } as const;

/** whether the page can show an image of this kind. OME-Zarr images of other dandisets come with #242: add them here and in `openImage`. */
export const canShow = (im: ReviewImage): boolean => im.kind !== 'zarr';
/** Put an image on screen: the one place that knows the kinds. Resolves to null when it could not be opened. */
async function openImage(im: ReviewImage, stain: string | undefined, shell: ReviewShell): Promise<unknown> {
  if (im.kind === 'slab') {
    const main = stain && im.stains[stain] ? stain : Object.keys(im.stains)[0]!;
    const { subject: sub, sample, session } = im;
    return shell.openSample?.({ sub, sample, session, stain: main, channels: Object.keys(im.stains).filter((s) => s !== main) });
  }
  if (im.kind === 'files') return shell.openImage?.(im.spec);
  throw new Error('This page can not show this kind of image yet.');
}
/** whether the image on screen is this one */
function isShown(im: ReviewImage, cur: CurrentLike | null): boolean {
  if (!cur) return false;
  if (im.kind === 'slab')
    return !!cur.at && cur.at.mode === 'slab' && cur.at.sub === im.subject && cur.at.sample === im.sample && cur.at.session === im.session;
  return im.kind === 'files' && cur.image?.id === im.spec.id;
}
const mm = (um: number) => `${(um / 1000).toFixed(2)} mm`;

export function installStructures(o: StructuresOptions): StructuresApi {
  const { shell } = o;
  let set: ReviewSet | null = null;
  let setText = '';
  let sha = '';
  let answers: Answers | null = null;
  let chosen: string | null = null;
  let active = false;
  let started = false; // the first screen was left
  let ready = false; // the image of the chosen structure is on screen, at its place
  let picture = false; // and a first picture of it is there: only then can it be judged
  let late = false; // it took too long: the person can answer all the same
  let goes = 0; // only the latest choice may move the view
  let saved = true; // the answers are in a file
  let kept = true; // this browser keeps them
  let slow = false; // if not: only because its store did not answer in time
  let outlinesOn = true;
  const switchedOff = new Set<string>();
  let others = true;
  let clock = 0; // milliseconds spent on the chosen structure since its last answer
  let clockAt = 0;
  let lists: TermList[] | null = null;
  let overlay: { of: unknown; o: Overlay } | null = null;
  let windowsOf = ''; // the image whose brightness was set from the file
  /** images that are not what the set says, and why: their structures are left out */
  const refused = new Map<ReviewImage, string>();
  const showing = (im: ReviewImage) => canShow(im) && !refused.has(im);
  const facts: PageFacts = { app: 'allineate', images: {} };
  let frames: Record<string, Frames> = {};
  /** why the outlines do not lie on the tissue on screen; empty while that is not known */
  const beside = (): string | null => {
    const s = byIdOf(chosen);
    return s ? otherPlaces(imageOf(s), shell.stripPlaces ?? null) : null;
  };
  /** the picture was waited for with the strips at other places: the switch for even illumination moved them */
  let placesWere = '';
  let looking = false; // on the way to a structure: its picture is waited for at the end
  const moved = () => !!shell.stripPlaces && shell.stripPlaces !== placesWere;
  const canAnswer = () => ready && picture && !moved() && beside() === null;

  const placeOf = (s: Structure): Place => set!.places.find((p) => p.id === s.place)!;
  const imageOf = (s: Structure): ReviewImage => set!.images[placeOf(s).image]!;
  const byIdOf = (id: string | null) => set?.structures.find((s) => s.id === id) ?? null;
  const showable = () => set!.structures.filter((s) => showing(imageOf(s))).map((s) => s.id);
  const now = () => new Date().toISOString();

  // ------------------------------------------------------------ the entry in Review
  const file = h('input', { type: 'file', id: 'hw-set-file', accept: '.json,application/json', hidden: true });
  file.onchange = () => {
    const f = file.files?.[0];
    file.value = '';
    if (f) void openFile(f);
  };
  const entrySay = h('p', { className: 'note', id: 'hw-set-say', role: 'status' });
  const keptList = h('div', { className: 'hw-set-kept' });
  const entry = h(
    'div',
    { className: 'hw-set-entry' },
    h('h3', {}, 'Labeled structures'),
    h('p', { className: 'note' }, 'Judge names and outlines of structures in the full image.'),
    h('button', { type: 'button', id: 'hw-set-open', onclick: () => file.click() }, 'Open a review set'),
    h('button', { type: 'button', id: 'hw-set-example', onclick: () => void openNamed('example') }, 'Try the example (2 minutes)'),
    file,
    keptList,
    entrySay,
  );
  async function renderKept() {
    const all = await keptReviews();
    keptList.replaceChildren(
      ...(all.length ? [h('p', { className: 'note' }, 'Go on with:')] : []),
      ...all
        .slice(0, 5)
        .map((r) =>
          h(
            'button',
            { type: 'button', className: 'hw-set-again', dataset: { sha: setOf(r) }, onclick: () => void openKept(setOf(r), r.sha256) },
            r.reviewer ? `${r.title}, ${r.reviewer}` : r.title,
            h('span', { className: 'hw-badge' }, `${r.done} of ${r.total}`),
          ),
        ),
    );
  }

  // ------------------------------------------------------------ left: the list
  const title = h('h3', { id: 'hw-set-title' });
  const count = h('p', { className: 'note', id: 'hw-set-count' });
  const bar = h('progress', { id: 'hw-set-bar', max: 1, value: 0 });
  const save = h('button', { type: 'button', id: 'hw-set-save', onclick: () => void saveFile() }, 'Save my answers');
  const saveNote = h('p', { className: 'note', id: 'hw-set-kept' });
  const list = h('div', { id: 'hw-set-list' });
  /** the answer to a button of "More": the note about the answers is written again at any time, and would take its place */
  const moreSay = h('p', { className: 'note', id: 'hw-set-more-say', role: 'status' });
  const more = h(
    'details',
    { className: 'hw-sec' },
    h('summary', {}, 'More'),
    h('button', { type: 'button', id: 'hw-set-about', onclick: () => showCard('start') }, 'About this review'),
    h('button', { type: 'button', id: 'hw-set-link', onclick: () => void copySet() }, 'Copy a link to this set'),
    h('button', { type: 'button', id: 'hw-set-load', onclick: () => answersFile.click() }, 'Load answers from a file'),
    h('button', { type: 'button', id: 'hw-set-close', onclick: () => void close() }, 'Close this review'),
    moreSay,
  );
  let answersSaid = '';
  const answersFile = h('input', { type: 'file', accept: '.json,application/json', hidden: true, id: 'hw-set-answers' });
  answersFile.onchange = async () => {
    const f = answersFile.files?.[0];
    answersFile.value = '';
    if (!f || !set) return;
    moreSay.textContent = '';
    try {
      const a = readAnswers(await f.text(), set, sha);
      await settleName();
      const [mine, theirs] = [answers?.reviewer ?? '', a.reviewer.trim()];
      const has = Object.keys(answers?.by ?? {}).length > 0;
      let how: string | null = 'mine';
      if (!samePerson(mine, theirs) && (mine || has)) {
        const whose = theirs ? `of ${theirs}` : 'of somebody who gave no name';
        how = await ask(`This file holds the answers ${whose}. The answers here are ${mine ? `of ${mine}` : 'without a name'}.`, [
          ...(theirs ? [['theirs', `Go on as ${theirs}`]] : [['mine', 'They are mine']]),
          ...(has ? [['mix', `Add them here, marked as ${theirs ? `those of ${theirs}` : 'not named'}`]] : []),
          ['no', 'Do not load them'],
        ] as [string, string][]);
      }
      if (!answers || how === null || how === 'no') return;
      if (how === 'theirs' && !(await become(theirs))) return;
      const before = Object.keys(answers.by).length;
      const NONE = 'not named';
      answers =
        how === 'mix'
          ? { ...mergeAnswers({ ...answers, reviewer: mine || NONE }, { ...a, reviewer: theirs || NONE }), reviewer: mine }
          : mergeAnswers(answers, { ...a, reviewer: answers.reviewer || theirs });
      saved = false;
      reviewer.value = answers.reviewer;
      const fresh = Object.keys(answers.by).length - before;
      answersSaid = `${Object.keys(a.by).length} answers were read, ${fresh} of them new. The later answer counts; the other one stays in the file.`;
      await keep();
      render();
    } catch (e) {
      moreSay.textContent = `The answers could not be loaded: ${e instanceof Error ? e.message : e}.`;
    }
  };
  const left = h(
    'div',
    { className: 'hw-panel hw-set', dataset: { for: 'review', area: 'left' } },
    title,
    count,
    bar,
    save,
    saveNote,
    list,
    more,
    answersFile,
  );

  // ------------------------------------------------------------ right: the question
  const where = h('p', { className: 'note', id: 'hw-set-where' });
  const fitNote = h('p', { className: 'note', id: 'hw-set-fit', textContent: FIT_NOTE, hidden: true });
  const swatch = h('i', { className: 'hw-swatch' });
  const q1 = h('h2', { id: 'hw-q-name' });
  const term = h('p', { className: 'note', id: 'hw-set-term' });
  const nameBtns = new Map<NameAnswer, HTMLButtonElement>();
  const nameRow = h('div', { className: 'hw-answers', role: 'group', 'aria-labelledby': 'hw-q-name' });
  for (const [k, key] of [
    ['right', 'Y'],
    ['some', 'M'],
    ['wrong', 'W'],
    ['not there', 'N'],
    ["can't tell", 'T'],
  ] as [NameAnswer, string][]) {
    const b = h(
      'button',
      { type: 'button', dataset: { name: k }, onclick: () => say({ name: k }) },
      h('span', {}, NAME_TEXT[k]),
      key ? h('kbd', {}, key) : null,
    );
    nameBtns.set(k, b);
    nameRow.append(b);
  }
  const q2 = h('h2', { id: 'hw-q-outline' });
  const outlineBtns = new Map<OutlineAnswer, HTMLButtonElement>();
  const outlineRow = h('div', { className: 'hw-answers', role: 'group', 'aria-labelledby': 'hw-q-outline' });
  for (const [k, key] of [
    ['right', 'G'],
    ['some', 'H'],
    ['off', 'O'],
    ["can't tell", 'L'],
  ] as [OutlineAnswer, string][]) {
    const b = h(
      'button',
      { type: 'button', dataset: { outline: k }, onclick: () => say({ outline: k }) },
      h('span', {}, OUTLINE_TEXT[k]),
      key ? h('kbd', {}, key) : null,
    );
    outlineBtns.set(k, b);
    outlineRow.append(b);
  }
  const both = h(
    'button',
    { type: 'button', id: 'hw-set-right', onclick: () => sayRight() },
    h('span', {}, 'Name and outline are right, next'),
    h('kbd', {}, 'R'),
  );
  const unsure = h(
    'button',
    { type: 'button', id: 'hw-set-unsure', onclick: () => sayUnsure() },
    h('span', {}, "I can't tell, next"),
    h('kbd', {}, 'U'),
  );
  const search = h('input', {
    type: 'text',
    id: 'hw-term-q',
    placeholder: 'Type a name',
    maxLength: 200,
    autocomplete: 'off',
    'aria-label': 'The right name',
  });
  const results = h('ul', { id: 'hw-term-list' });
  const termSay = h('p', { className: 'note', id: 'hw-term-say' });
  const corrected = h('p', { id: 'hw-term-chosen', tabIndex: -1 });
  const nameBox = h(
    'div',
    { id: 'hw-term', hidden: true },
    h('label', { htmlFor: 'hw-term-q' }, 'What is it?'),
    corrected,
    search,
    results,
    termSay,
  );
  const comment = h('textarea', {
    id: 'hw-set-comment',
    rows: 3,
    maxLength: 4000,
    placeholder: 'For example: more likely the putamen, because ...',
  });
  const commentLabel = h('label', { htmlFor: 'hw-set-comment' });
  const back = h('button', { type: 'button', id: 'hw-set-prev', onclick: () => step(-1) }, '‹ Back ', h('kbd', {}, 'K'));
  const next = h('button', { type: 'button', id: 'hw-set-next', onclick: () => goNext() }, 'Next › ', h('kbd', {}, '⏎'));
  const maker = h('p', { className: 'note', id: 'hw-set-maker' });
  const rule = h('p', { className: 'note', id: 'hw-set-rule' });
  const notesText = h('div', {});
  const notes = h('details', { id: 'hw-set-notes', hidden: true }, h('summary', {}, "The maker's notes"), notesText);
  notes.addEventListener('toggle', () => {
    if (!notes.open || !answers || !chosen || chosen in answers.notesSeen) return;
    answers = { ...answers, notesSeen: { ...answers.notesSeen, [chosen]: now() } };
    void keep();
  });
  const right = h(
    'div',
    { className: 'hw-panel hw-set', dataset: { for: 'review', area: 'right' } },
    where,
    fitNote,
    h('div', { className: 'hw-q' }, swatch, q1),
    term,
    maker,
    both,
    h('p', { className: 'note hw-or' }, 'or answer each question:'),
    nameRow,
    nameBox,
    q2,
    rule,
    outlineRow,
    unsure,
    commentLabel,
    comment,
    h('div', { className: 'hw-row' }, back, next),
    notes,
  );

  // ------------------------------------------------------------ below: moving in the image
  const stains = h('div', { className: 'hw-seg', id: 'hw-set-stains', role: 'group', 'aria-label': 'Stain' });
  const slider = (id: string, label: string, min: string, max: string, value: string, hint: string, f: (v: number) => void) => {
    const i = h('input', { type: 'range', id, min, max, step: '0.01', value, title: hint, 'aria-label': label });
    i.oninput = () => f(+i.value);
    return h('label', { className: 'hw-slide', title: hint }, label, i);
  };
  const look = { brightness: 0, contrast: 1 };
  const applyLook = () => {
    for (const c of shell.current?.channels ?? []) o.core()?.patchLayer?.(c.layer, { shaderControls: { ...controlsOf(c.layer), ...look } });
  };
  const controlsOf = (name: string): Record<string, unknown> => {
    const l = (
      o.core()?.viewer.layerManager?.managedLayers.find((m) => m.name === name) as
        { layer?: { shaderControlState?: { toJSON(): unknown } } } | undefined
    )?.layer;
    return (l?.shaderControlState?.toJSON() as Record<string, unknown> | undefined) ?? {};
  };
  const lookRow = h(
    'details',
    { id: 'hw-set-look' },
    h('summary', {}, 'Brightness'),
    slider('hw-set-bright', 'Bright', '-0.5', '0.5', '0', 'Brightness of the image', (v) => ((look.brightness = v), applyLook())),
    slider('hw-set-contrast', 'Contrast', '0.3', '3', '1', 'Contrast of the image', (v) => ((look.contrast = v), applyLook())),
  );
  const planeText = h('span', { id: 'hw-set-plane', className: 'hw-num' });
  const planeAt = h('input', { type: 'range', id: 'hw-set-plane-at', step: '1', 'aria-label': 'Plane' });
  planeAt.oninput = () => toPlane(+planeAt.value + 0.5);
  const toMade = h('button', { type: 'button', id: 'hw-set-made', hidden: true, onclick: () => goMade() }, 'To the outlined plane');
  const levelText = h('span', { className: 'hw-num', id: 'hw-set-level' });
  const levels = h(
    'span',
    { className: 'hw-group2', id: 'hw-set-levels', title: 'This structure is outlined on several planes (Page Up, Page Down)' },
    h('button', { type: 'button', 'aria-label': 'Previous outlined plane', onclick: () => stepOutlined(-1) }, '‹'),
    levelText,
    h('button', { type: 'button', 'aria-label': 'Next outlined plane', onclick: () => stepOutlined(1) }, '›'),
  );
  const planes = h(
    'div',
    { className: 'hw-group2' },
    h(
      'button',
      { type: 'button', title: 'Previous plane (or turn the wheel)', 'aria-label': 'Previous plane', onclick: () => stepPlane(-1) },
      '‹',
    ),
    planeAt,
    h('button', { type: 'button', title: 'Next plane (or turn the wheel)', 'aria-label': 'Next plane', onclick: () => stepPlane(1) }, '›'),
    planeText,
    toMade,
    levels,
  );
  const zoomBtn = (id: string, text: string, hint: string, f: () => void, key = '') =>
    h('button', { type: 'button', id, title: hint, onclick: f }, text, key ? ' ' : null, key ? h('kbd', {}, key) : null);
  const zooms = h(
    'div',
    { className: 'hw-seg', role: 'group', 'aria-label': 'Zoom' },
    zoomBtn('hw-zoom-out', '−', 'Zoom out (or Ctrl and the wheel)', () => zoom(1.6)),
    zoomBtn('hw-zoom-in', '+', 'Zoom in (or Ctrl and the wheel)', () => zoom(1 / 1.6)),
    zoomBtn('hw-zoom-structure', 'Structure', 'Back to the structure', () => void lookAt('structure'), 'B'),
    zoomBtn('hw-zoom-place', 'Surroundings', 'The structure with what is around it', () => void lookAt('place')),
    zoomBtn('hw-zoom-all', 'Whole image', 'The whole image, to see where you are', () => void lookAt('all'), 'Z'),
  );
  const cuts = h('div', { className: 'hw-seg', id: 'hw-set-cuts', role: 'group', 'aria-label': 'Cut' });
  const cutBtns = new Map<string, HTMLButtonElement>();
  for (const [lay, text, hint] of [
    ['xy', 'x-y', 'Cut x-y'],
    ['xz', 'x-z', 'Cut x-z'],
    ['yz', 'y-z', 'Cut y-z'],
    ['4panel-alt', 'All', 'The three cuts together'],
  ] as const) {
    const b = h('button', { type: 'button', title: hint, dataset: { cut: lay }, onclick: () => cut(lay) }, text);
    cutBtns.set(lay, b);
    cuts.append(b);
  }
  const outlines = h('button', { type: 'button', id: 'hw-set-outlines', 'aria-pressed': 'true', onclick: () => toggleOutlines() });
  const othersBox = h('input', { type: 'checkbox', id: 'hw-set-others', checked: true });
  othersBox.onchange = () => {
    others = othersBox.checked;
    drawOutlines();
  };
  const loading = h('span', { id: 'hw-set-loading', className: 'note', role: 'status' });
  const below = h(
    'div',
    { className: 'hw-panel hw-set', id: 'hw-set-below', dataset: { for: 'review', area: 'below' } },
    stains,
    outlines,
    h('label', { className: 'check', title: 'Also show the outlines of the other structures at this place' }, othersBox, 'the others too'),
    zooms,
    planes,
    cuts,
    lookRow,
    loading,
  );

  // ------------------------------------------------------------ the first screen, and the last one
  const reviewer = h('input', { type: 'text', id: 'hw-set-name', placeholder: 'Your name', maxLength: 200, autocomplete: 'name' });
  try {
    reviewer.value = localStorage.getItem('hw-reviewer') ?? '';
  } catch {
    /* private mode */
  }
  reviewer.onchange = () => void settleName();
  /** a question with its answers as buttons; null: the person closed it */
  function ask(text: string, options: [string, string][]): Promise<string | null> {
    return new Promise((res) => {
      const d = h('dialog', { id: 'hw-set-ask', 'aria-label': 'Question' }, h('p', {}, text));
      const done = (v: string | null) => {
        d.remove();
        res(v);
      };
      for (const [v, t] of options) d.append(h('button', { type: 'button', dataset: { say: v }, onclick: () => done(v) }, t));
      d.addEventListener('cancel', () => done(null));
      document.body.append(d);
      d.showModal();
    });
  }
  let settling: Promise<boolean> | null = null;
  /**
   * The name in the field against the one the answers have. Answers of one person never become those of another without a question. True: the
   * page went on to another person.
   */
  const settleName = (): Promise<boolean> => (settling ??= settle().finally(() => (settling = null)));
  async function settle(): Promise<boolean> {
    const to = reviewer.value.trim();
    let moved_ = false;
    if (set && answers && answers.reviewer !== to) {
      const was = answers.reviewer;
      const n = Object.keys(answers.by).length;
      const theirs = samePerson(was, to) || !to ? undefined : await keptReview(reviewKey(sha, to));
      if (samePerson(was, to) || (!was && !theirs)) await rename(to);
      else if (!n) moved_ = await become(to);
      else {
        const how = !to
          ? 'stay'
          : await ask(
              `${n === 1 ? 'The answer' : `The ${n} answers`} here ${n === 1 ? 'is' : 'are'} ${was ? `of ${was}` : 'without a name'}.`,
              [
                ['stay', was ? `Go on as ${was}` : 'Go on without a name'],
                ['new', theirs ? `Go on as ${to} (${theirs.done} of ${theirs.total} answered)` : `Start new as ${to}`],
                ['same', was ? `Same person: change the name to ${to}` : `They are of ${to}`],
              ],
            );
        if (how === 'new') moved_ = await become(to);
        else if (how === 'same') await rename(to);
        else reviewer.value = answers?.reviewer ?? was;
      }
    }
    try {
      localStorage.setItem('hw-reviewer', reviewer.value.trim());
    } catch {
      /* private mode */
    }
    return moved_;
  }
  /** another name for the same person: what was kept under the old one is kept under the new one */
  async function rename(to: string) {
    if (!set || !answers) return;
    await writing;
    const old = reviewKey(sha, answers.reviewer);
    answers = { ...answers, reviewer: to };
    await keep();
    if (kept && old !== reviewKey(sha, to)) await dropReview(old).catch(() => {});
  }
  /** On to the answers of another person; those of this one stay in this browser. False: the person did not want to lose what is not kept. */
  async function become(to: string): Promise<boolean> {
    if (!set || !answers) return false;
    flush();
    await keep();
    if (!mayDrop()) {
      reviewer.value = answers.reviewer;
      return false;
    }
    const old = await keptReview(reviewKey(sha, to));
    let next_ = newAnswers(now(), to);
    let saved_ = true;
    if (old)
      try {
        [next_, saved_] = [{ ...readAnswers(old.answers, set, sha), reviewer: to }, old.saved];
      } catch {
        /* nothing usable was kept */
      }
    clearTerm();
    pendingIds.clear();
    dropNote(`${NOTE}${sha}:${tab}`);
    [answers, saved, answersSaid, reviewer.value] = [next_, saved_, '', to];
    [clock, clockAt] = [0, 0];
    await keep();
    if (card.hidden || cardKind !== 'start') {
      started = false;
      showCard('start');
    } else startText();
    render();
    void choose(firstId());
    return true;
  }
  const cardBody = h('div', { className: 'hw-card-body' });
  const card = h('div', { id: 'hw-set-card', hidden: true, role: 'dialog', 'aria-label': 'About this review' }, cardBody);
  type CardKind = 'start' | 'end' | 'wrong';
  let cardKind: CardKind = 'start';
  let startText = () => {};
  function showCard(kind: CardKind, problems: string[] = []) {
    card.hidden = false;
    cardKind = kind;
    const nameField = () =>
      h('p', { className: 'hw-card-name' }, h('label', { htmlFor: 'hw-set-name' }, 'Your name (it goes into the file)'), reviewer);
    if (kind === 'wrong') {
      cardBody.replaceChildren(
        h('h1', {}, 'This review set can not be opened'),
        h('p', {}, 'Please send this text to the person who gave you the set.'),
        h('ul', { id: 'hw-set-problems' }, ...problems.slice(0, 12).map((p) => h('li', {}, p))),
        h('button', { type: 'button', id: 'hw-card-shut', onclick: () => (card.hidden = true) }, 'Close'),
      );
      return;
    }
    if (!set || !answers) return;
    const p = progress(set, answers, showing);
    if (kind === 'end') {
      cardBody.replaceChildren(
        h('h1', {}, `All ${p.total} structures are answered. Thank you!`),
        h('p', {}, 'Save the file and send it to the person who asked you. The page does not send it.'),
        nameField(),
        h(
          'div',
          { className: 'hw-row' },
          h('button', { type: 'button', id: 'hw-card-save', className: 'hw-main', onclick: () => void saveFile() }, 'Save my answers'),
          h('button', { type: 'button', id: 'hw-card-shut', onclick: () => (card.hidden = true) }, 'Look at them again'),
        ),
      );
      return;
    }
    const n = set.structures.length;
    const makers = [...new Set(set.structures.map((s) => s.maker))].map((m) => set!.makers[m]!);
    const go = h('button', { type: 'button', id: 'hw-card-start', className: 'hw-main', onclick: () => void begin() });
    startText = () => {
      const q = progress(set!, answers!, showing);
      go.textContent = !q.done ? 'Start' : q.done < q.total ? `Go on (${q.done} of ${q.total} answered)` : 'Look at my answers';
    };
    startText();
    cardBody.replaceChildren(
      h('h1', {}, set.title),
      h(
        'p',
        { className: 'hw-lead' },
        `${n} structure${n === 1 ? ' was' : 's were'} named and outlined ` +
          (set.places.length === 1 ? 'in an image.' : `in images, at ${set.places.length} places.`),
      ),
      h(
        'p',
        { className: 'hw-lead' },
        'For each one, look at it in the full image and say two things: is the name right, and is the outline right?',
      ),
      h('p', { className: 'hw-lead' }, 'Your answers stay in this browser until you save them as one file and send it back.'),
      nameField(),
      go,
      h(
        'dl',
        { className: 'hw-keys' },
        ...(window.matchMedia('(pointer: coarse)').matches
          ? ([
              ['One finger', 'moves the image'],
              ['Two fingers', 'zoom, down to single cells'],
              ['Under the image', 'the planes, stains, outlines and zoom'],
            ] as const)
          : ([
              ['Drag', 'move the image'],
              ['Wheel', 'go through the planes'],
              ['Ctrl + wheel', 'zoom, down to single cells'],
              ['F', 'next stain'],
              ['Space', 'hide and show the outlines'],
              ['R', 'name and outline are right, next'],
            ] as const)
        ).flatMap(([k, t]) => [h('dt', {}, h('kbd', {}, k)), h('dd', {}, t)]),
      ),
      h(
        'p',
        { className: 'note' },
        [
          `Made by: ${makers.map((m) => `${m.name}${m.version ? ` ${m.version}` : ''} (${MAKER_TEXT[m.kind]})${m.note ? `. ${m.note}` : ''}`).join('; ')}.`,
          set.note ?? '',
          p.blocked
            ? `${p.blocked} structure${p.blocked === 1 ? ' is' : 's are'} in images that this page can not show. You can leave them out.`
            : '',
          'The file also records when you answered, how long you looked at each structure, and what was on the screen.',
          set.license ? `License: ${set.license}.` : '',
        ]
          .filter(Boolean)
          .join(' '),
      ),
    );
    if (active) go.focus();
  }
  async function begin() {
    await settleName();
    if (!set || card.hidden) return;
    started = true;
    card.hidden = true;
    void keep();
    (document.activeElement as HTMLElement | null)?.blur();
    if (!chosen) firstOne();
  }

  const firstId = () => nextOpen(showable(), answers!, null) ?? showable()[0] ?? null;
  const firstOne = () => void choose(firstId());

  // ------------------------------------------------------------ opening and keeping
  const complain = (problems: string[]) => {
    showCard('wrong', problems);
    entrySay.textContent = problems[0] ?? '';
  };
  /** the address says what a reload opens: a set of this site by its name, a link as it is; for a file, the browser knows which one it was */
  function address(name: string | null) {
    const u = new URL(location.href);
    u.search = name ? `?review=${name}` : '?app=review';
    u.hash = '';
    history.replaceState(history.state, '', u);
  }
  /** answers that nothing keeps are not dropped without a question */
  const mayDrop = (): boolean => {
    const all = set && answers && !kept && !saved ? Object.keys(answers.by) : [];
    const last = all.filter((id) => pendingIds.has(id)); // the others were kept before
    const what =
      last.length && last.length < all.length
        ? `This browser did not keep your last answers (${last.map((id) => byIdOf(id)?.label.text ?? id).join(', ')}), and they`
        : `This browser keeps nothing, and ${all.length} answers`;
    return (
      !all.length ||
      window.confirm(`${what} are not in a file yet. Go on without them?\n\nCancel, and press "Save my answers" to keep them.`)
    );
  };
  window.addEventListener('beforeunload', (e) => {
    flush();
    if (!set || !answers || saved || !Object.keys(answers.by).length) return;
    if (kept && (noted || !pendingIds.size)) return;
    e.preventDefault();
    e.returnValue = true;
  });
  async function openFile(f: File) {
    if (f.size > 25e6) return complain(['The file is larger than 25 MB.']);
    const bytes = await f.arrayBuffer();
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const sum = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (await openText(new TextDecoder().decode(bytes), sum)) address(null);
  }
  async function openNamed(name: string) {
    try {
      const r = await fetch(new URL(`reviews/${name}.json`, o.base));
      if (!r.ok) throw new Error(`this site has no review set "${name}"`);
      if (await openText(await r.text())) address(name);
    } catch (e) {
      complain([e instanceof Error ? e.message : String(e)]);
    }
  }
  const SLOW = 'This browser is slow to find the review. Load the page again in a moment, before you start over.';
  async function openKept(sum: string, who: string) {
    const text = await keptSet(sum);
    if (text === undefined)
      return complain([
        storeIsSlow() ? SLOW : 'This browser does not hold the set any more. Open its file again: your answers are still here.',
      ]);
    if (await openText(text, sum, who)) address(null);
  }
  async function openText(text: string, sum?: string, who?: string): Promise<boolean> {
    const { set: read, problems } = readReviewSet(text);
    if (!read) {
      complain(problems);
      return false;
    }
    flush();
    clearTerm();
    await writing; // the browser may have become full just now
    if (!mayDrop()) return false;
    const hash = sum ?? (await sha256Of(text));
    let mine = who;
    try {
      const here = sessionStorage.getItem(WHO_KEY);
      if (here?.startsWith(reviewKey(hash, ''))) mine ??= here;
    } catch {
      /* private mode */
    }
    const old = (mine ? await keptReview(mine) : undefined) ?? (who ? undefined : await lastReview(hash));
    goes++;
    card.hidden = true; // the first screen of the set before must not start this one
    [set, sha] = [read, hash];
    setText = text;
    answers = newAnswers(now(), reviewer.value.trim());
    saved = true;
    facts.images = {};
    refused.clear();
    if (old) {
      try {
        answers = readAnswers(old.answers, read, hash);
        saved = old.saved;
        facts.images = (JSON.parse(old.answers) as { images?: PageFacts['images'] }).images ?? {};
        reviewer.value = answers.reviewer;
      } catch {
        /* nothing usable was kept */
      }
    }
    const notes_ = noteKeys(hash);
    const others_: Answers[] = [];
    for (const k of notes_)
      try {
        const a = readAnswers(localStorage.getItem(k) ?? '', read, hash);
        if (!Object.keys(a.by).length) continue;
        if (!old && !Object.keys(answers.by).length) answers = { ...answers, reviewer: a.reviewer };
        if (!samePerson(a.reviewer, answers.reviewer)) {
          others_.push(a);
          continue;
        }
        answers = mergeAnswers(answers, a);
        saved = false;
      } catch {
        /* not a note that can be read */
      }
    reviewer.value = answers.reviewer;
    pendingIds.clear();
    chosen = null;
    started = false;
    ready = picture = false;
    windowsOf = '';
    answersSaid = moreSay.textContent = '';
    switchedOff.clear();
    entrySay.textContent = '';
    try {
      sessionStorage.setItem(OPEN_KEY, hash);
    } catch {
      /* private mode */
    }
    kept = await keepSet(hash, text).then(
      () => true,
      () => false,
    );
    await keep();
    if (old && kept && old.sha256 !== reviewKey(hash, answers.reviewer)) await dropReview(old.sha256).catch(() => {});
    // a note of somebody else goes to what is kept of that person
    for (const a of others_)
      await keepReview(reviewKey(hash, a.reviewer), (now_) => {
        let all = a;
        if (now_)
          try {
            all = mergeAnswers(readAnswers(now_.answers, read, hash), a);
          } catch {
            /* not readable: written over */
          }
        return keptAs(hash, read, all, false, now_?.at ?? 0);
      }).catch(() => (kept = false));
    // what the notes held is in the store now
    if (kept) notes_.forEach(dropNote);
    void tidyReviews().catch(() => {});
    o.onChange(true);
    render();
    showCard('start');
    // the image loads while the person reads; a folder on the computer is asked for at Start
    const first = firstId();
    const im = first && imageOf(byIdOf(first)!);
    if (!(im && im.kind === 'files' && !('asset' in im.spec.files[0]!))) firstOne();
    return true;
  }
  // The store writes a moment later, and a busy page can be reloaded before that. So each change also goes into a small note that is written
  // at once (localStorage), with the answers that the store does not hold yet. Opening the set reads the notes of all tabs.
  const NOTE = 'hw-review-note:';
  const tab = Math.random().toString(36).slice(2, 10);
  const pendingIds = new Set<string>();
  let noted = true; // the last note was written: a page that goes now loses nothing
  function note() {
    if (!set || !answers) return;
    const by = Object.fromEntries([...pendingIds].filter((id) => answers!.by[id]).map((id) => [id, answers!.by[id]!]));
    try {
      localStorage.setItem(`${NOTE}${sha}:${tab}`, exportAnswers(set, sha, { ...answers, by }, now()));
      noted = true;
    } catch {
      noted = false; // private mode or full: the store is still there
    }
  }
  const dropNote = (k: string) => {
    try {
      localStorage.removeItem(k);
    } catch {
      /* private mode */
    }
  };
  const noteKeys = (id: string): string[] => {
    try {
      return Object.keys(localStorage).filter((k) => k.startsWith(`${NOTE}${id}:`));
    } catch {
      return [];
    }
  };
  const noteAt = (k: string): string => {
    try {
      return localStorage.getItem(k) ?? '';
    } catch {
      return '';
    }
  };
  /** What other tabs of this person noted and did not bring into the store: a tab that is closed right after a letter has no time for that. */
  function takeNotes(): [string, string][] {
    const read: [string, string][] = [];
    for (const k of noteKeys(sha)) {
      if (k === `${NOTE}${sha}:${tab}`) continue;
      try {
        const text = noteAt(k);
        const a = readAnswers(text, set!, sha);
        if (!answers || !samePerson(a.reviewer, answers.reviewer)) continue;
        answers = mergeAnswers(answers, a);
        read.push([k, text]);
      } catch {
        /* not a note that can be read */
      }
    }
    return read;
  }
  const keptAs = (id: string, of: ReviewSet, a: Answers, saved_: boolean, at: number): KeptReview => {
    const p = progress(of, a, showing);
    return {
      sha256: reviewKey(id, a.reviewer),
      of: id,
      reviewer: a.reviewer,
      title: of.title,
      answers: exportAnswers(of, id, a, now(), facts),
      total: p.total,
      done: p.done,
      saved: saved_,
      at,
    };
  };
  let writing: Promise<unknown> = Promise.resolve();
  let busy = false;
  let more_ = false;
  /**
   * Keep the answers in this browser. What another tab wrote in the meantime is joined, structure by structure, and shown here too. Calls
   * that come while one is written are one more write.
   */
  function keep(): Promise<unknown> {
    if (busy) {
      more_ = true;
      return writing;
    }
    if (!set || !answers) return writing;
    const [id, of, who] = [sha, set, reviewKey(sha, answers.reviewer)];
    const same = () => sha === id && !!answers && reviewKey(sha, answers.reviewer) === who;
    try {
      sessionStorage.setItem(WHO_KEY, who);
    } catch {
      /* private mode */
    }
    busy = true;
    const write = async () => {
      do {
        more_ = false;
        if (!same()) break;
        const goingIn = new Map<string, Answer | undefined>();
        const written = () => {
          if (goingIn.size) windows_?.postMessage(id);
          for (const [q, a] of goingIn) if (same() && answers?.by[q] === a) pendingIds.delete(q);
          if (same() && !pendingIds.size) dropNote(`${NOTE}${id}:${tab}`);
        };
        try {
          await keepReview(who, (now_): KeptReview | null => {
            if (!same()) return null;
            let all = answers!;
            if (now_)
              try {
                all = mergeAnswers(answers!, readAnswers(now_.answers, of, id));
              } catch {
                /* not readable: written over */
              }
            const news = JSON.stringify(all.by) !== JSON.stringify(answers!.by);
            if (news) {
              answers = all;
              saved = false;
              renderList();
              if (document.activeElement !== comment && document.activeElement !== search) renderRight();
            }
            goingIn.clear(); // a write that is tried again
            for (const q of pendingIds) goingIn.set(q, answers!.by[q]);
            return keptAs(id, of, all, saved, Date.now());
          });
          kept = true;
          written();
        } catch (e) {
          kept = false;
          slow = e instanceof StoreSlow;
          const late = () => {
            written();
            if (!same() || pendingIds.size) return;
            kept = true;
            renderSaved();
            startText(); // earlier answers may have come with it
          };
          if (e instanceof StoreSlow) e.done.then(late, () => {});
        }
      } while (more_);
      busy = false;
      renderSaved();
      if (set && answers && !same()) await keep(); // another set or person came in the meantime
    };
    writing = write();
    return writing;
  }
  // another window may go on with this review: it says so, and this one reads what is new (and says nothing itself, having nothing new)
  const windows_ = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('allineate-review');
  windows_?.addEventListener('message', (e) => {
    if (set && e.data === sha) void keep();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && set) void keep();
  });
  async function close() {
    flush();
    clearTerm();
    const it = set;
    if (pendingIds.size) {
      saveNote.textContent = 'One moment: your last answers are being kept.';
      await writing;
    }
    if (!set || set !== it || !mayDrop()) return;
    goes++;
    quiet(false);
    set = null;
    answers = null;
    chosen = null;
    card.hidden = true;
    overlay?.o.dispose();
    overlay = null;
    try {
      sessionStorage.removeItem(OPEN_KEY);
      sessionStorage.removeItem(WHO_KEY);
      sessionStorage.removeItem(GUEST_KEY);
    } catch {
      /* private mode */
    }
    guest = false;
    address(null);
    sign.hidden = true;
    o.onChange(false);
    void writing.then(renderKept);
  }
  async function saveFile() {
    if (await settleName()) return; // another person: there is nothing of theirs to save yet
    if (!set || !answers) return;
    flush();
    const read = takeNotes();
    await keep(); // with what another tab answered
    if (!set || !answers) return;
    if (kept) for (const [k, text] of read) if (noteAt(k) === text) dropNote(k);
    if (read.length) render();
    const who = (answers.reviewer || 'answers').replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40);
    download(`review-${set.id}-${who}-${now().slice(0, 10)}.json`, exportAnswers(set, sha, answers, now(), facts), 'application/json');
    saved = true;
    void keep();
  }
  async function copySet() {
    moreSay.textContent = ''; // the same words again are news too
    const of = sha;
    const copy = copyInClick(); // now, in the click, before the set is packed
    const link = packSet(setText).then((word) =>
      word ? `${new URL('.', o.base).href}#r=${word}` : Promise.reject(new Error('too large')),
    );
    const copied = copy(link);
    const url = await link.catch(() => '');
    let said = 'This set is too large for a link. Send the file.';
    if (url) {
      try {
        await copied;
        said = `The link is copied (without your answers).${url.length > 8000 ? ' It is long: some mail and chat programs cut it.' : ''}`;
      } catch {
        said = 'The link could not be copied.';
      }
    }
    if (set && sha === of) moreSay.textContent = said;
  }

  // ------------------------------------------------------------ the image
  const signText = h('p', { role: 'status' });
  const signBtn = h('button', { type: 'button', id: 'hw-sign-again', onclick: () => tryAgain() }, 'Try again');
  const skipBtn = h('button', { type: 'button', id: 'hw-sign-skip', onclick: () => goNext() }, 'Skip');
  const evenBtn = h('button', { type: 'button', id: 'hw-sign-even', onclick: () => shell.toggleEven?.() }, 'Switch even illumination');
  const sign = h('div', { id: 'hw-set-wait', hidden: true }, signText, evenBtn, signBtn, skipBtn);
  let nothing = false; // no picture for a long time
  let failed = '';
  function tryAgain() {
    const s = byIdOf(chosen);
    if (!s) return;
    refused.delete(imageOf(s));
    ready = false;
    failed = '';
    void choose(s.id, true);
  }
  function renderSign() {
    const s = byIdOf(chosen);
    const why = s && refused.get(imageOf(s));
    const text =
      !s || !active || !card.hidden || canAnswer() || !canShow(imageOf(s))
        ? ''
        : why
          ? `This is not the image of the set: ${why}. Its structures are left out.`
          : failed || (ready && beside()) || (nothing ? 'There is no picture yet. The connection may be slow.' : 'Loading the picture...');
    sign.hidden = !text;
    evenBtn.hidden = !ready || !/ Switch /.test(beside() ?? '');
    signBtn.hidden = !why && !failed && !nothing;
    skipBtn.hidden = !failed && !nothing;
    if (signText.textContent !== text) signText.textContent = text;
  }
  const PATIENCE = 30_000;
  /** the counts of loaded chunks that Neuroglancer makes for each level when it draws a layer */
  interface LevelCounts {
    frameNumber: number;
    numBins: number;
    spatialScales: Map<number, number>;
    value: ArrayLike<number>;
  }
  interface DrawnLayer {
    renderScaleHistogram?: LevelCounts;
  }
  const drawnLayers = (): { layer: DrawnLayer; counts: LevelCounts }[] => {
    const on = new Set((shell.current?.channels ?? []).map((c) => c.layer));
    const all = (o.core()?.viewer.layerManager?.managedLayers ?? []) as unknown as {
      name: string;
      visible: boolean;
      layer?: { renderLayers?: DrawnLayer[] } | null;
    }[];
    return all
      .filter((m) => m.visible && on.has(m.name))
      .flatMap((m) => m.layer?.renderLayers ?? [])
      .flatMap((layer) => (layer.renderScaleHistogram ? [{ layer, counts: layer.renderScaleHistogram }] : []));
  };
  const framesDrawn = (): Map<LevelCounts, number> => {
    try {
      return new Map(drawnLayers().map(({ counts: q }) => [q, q.frameNumber]));
    } catch {
      return new Map();
    }
  };
  /** null when this Neuroglancer does not tell which blocks are in view: then its counts for the whole view decide */
  const aroundOrNull = (...a: Parameters<typeof blocksAround>) => {
    try {
      return blocksAround(...a);
    } catch {
      return null;
    }
  };
  /** the chosen structure on its outlined plane, with some room around it, along the axes on display */
  function aroundIt(): Box3 | null {
    const s = byIdOf(chosen);
    const c = o.core();
    if (!s || !c) return null;
    const m = madeShape(s);
    const b = boxOf(outlinesWith(s, m));
    const names = c.dimensionNames();
    const min = [-Infinity, -Infinity, -Infinity];
    const max = [Infinity, Infinity, Infinity];
    const shown = c.viewer.navigationState?.pose.displayDimensions.value?.displayDimensionIndices ?? [];
    for (let i = 0; i < 3; i++) {
      const k = IN_PLANE[m.axis].indexOf(names[shown[i] ?? -1] as Axis);
      if (k !== 0 && k !== 1) continue;
      const room = (b.max[k] - b.min[k]) * 0.15;
      [min[i], max[i]] = [b.min[k] - room, b.max[k] + room];
    }
    return { min, max };
  }
  /**
   * How sharp the picture is: the voxel size (in the viewer's unit) of the finest level that is there all around the structure, or all over
   * the view when the structure is not in it; null when none is.
   * With `before`, only what was drawn after that counts: the frame before belongs to another view.
   */
  function pictureNow(before?: Map<LevelCounts, number>): { voxel: number | null; good(need: number): boolean } {
    const layers: { have: number; asked: number }[] = [];
    try {
      const box = aroundIt();
      const views = [...(o.core()?.viewer.display.panels ?? [])].flatMap((p) =>
        p.sliceView ? [p.sliceView as unknown as SliceViewLike] : [],
      );
      for (const { layer, counts: q } of drawnLayers()) {
        if (!q.spatialScales.size && q.frameNumber < 0) continue; // a layer that draws nothing in a cross-section
        let [have, asked] = [Infinity, Infinity];
        if (before?.get(q) !== q.frameNumber) {
          const near = box ? aroundOrNull(views, layer, box) : null;
          for (const [voxel, n] of near ?? []) if (n.here && !n.missing) have = Math.min(have, voxel);
          for (const [voxel, row] of q.spatialScales) {
            let [here, missing] = [0, 0];
            for (let k = 0; k < q.numBins; k++) {
              here += q.value[row * q.numBins * 2 + k]!;
              missing += q.value[row * q.numBins * 2 + q.numBins + k]!;
            }
            if (!near?.size && here && !missing) have = Math.min(have, voxel);
            asked = Math.min(asked, voxel);
          }
        }
        layers.push({ have, asked });
      }
    } catch {
      /* the frame is starting */
    }
    const worst = layers.length ? Math.max(...layers.map((l) => l.have)) : Infinity;
    return {
      voxel: Number.isFinite(worst) ? worst : null,
      // the viewer asks for no finer level than the screen can show
      good: (need) => layers.length > 0 && layers.every((l) => l.have < Infinity && l.have <= Math.max(need, l.asked) * 1.01),
    };
  }
  /** the size of a voxel of the image along an axis, in the viewer's unit */
  const scaleOf = (k: Axis): number => {
    const space = o.core()?.viewer.coordinateSpace.value as { names: readonly string[]; scales?: ArrayLike<number> } | undefined;
    return space?.scales?.[space.names.indexOf(k)] ?? 0;
  };
  /** the voxel size at which the structure can be judged: a quarter of its thickness, and at most four pixels of the screen */
  const voxelFor = (s: Structure): number => {
    const m = madeShape(s);
    const [a, b] = IN_PLANE[m.axis].map(scaleOf) as Pair;
    const v = overlay?.o.view();
    const pixel = v ? Math.hypot(...AXES.map((k) => v.right[k] * scaleOf(k))) : Infinity;
    const rings = m.rings.map((r) => r.map(([p, q]): Pair => [p * a, q * b]));
    return Math.min(thickness(rings, m.closed) / 4, pixel * 4);
  };
  /** where the slab on screen lies in the brain, when that is known */
  const frameNow = (): { f: SlabFrame; all: Frames } | null => {
    const s = byIdOf(chosen);
    const im = s && imageOf(s);
    if (!im || im.kind !== 'slab') return null;
    const all = Object.hasOwn(frames, im.subject) ? frames[im.subject]! : null;
    const f = all && Object.hasOwn(all.slabs, im.sample) ? all.slabs[im.sample]! : null;
    return all && f && f.session === im.session ? { f, all } : null;
  };
  const applySides = () => {
    const w = active && ready ? frameNow() : null;
    overlay?.o.sides(w ? (v) => sidesOf(v, w.f, shell.current?.sp ?? [1, 1, 1]) : null);
  };
  const unitOf = (a: Axis): number => {
    const im = byIdOf(chosen) && imageOf(byIdOf(chosen)!);
    return im && im.unit === 'um' ? (shell.current?.sp[AXES.indexOf(a)] ?? 1) : 1;
  };
  const depthOf = (d: { position?: number; plane?: number }, a: Axis) =>
    d.plane !== undefined ? d.plane + 0.5 : (d.position ?? 0) / unitOf(a);
  const shapesOf = (s: Structure): DrawnShape[] =>
    shownVersion(s).shapes.map((q) => {
      const [u, v] = IN_PLANE[q.axis].map(unitOf) as Pair;
      return {
        structure: s.id,
        name: [s.label.text, twinOf(s)].filter(Boolean).join(', '),
        color: s.color,
        axis: q.axis,
        at: depthOf(q, q.axis),
        shown: q.shown ? [q.shown[0] / unitOf(q.axis), q.shown[1] / unitOf(q.axis)] : null,
        closed: q.closed,
        rings: q.rings.map((r) => r.map((p): Pair => [p[0] / u, p[1] / v])),
      };
    });
  function drawOutlines() {
    const s = byIdOf(chosen);
    const c = o.core();
    if (!overlay || !s || !c || !ready) return;
    const shown = set!.structures.filter((q) => !switchedOff.has(q.id) && (q.id === s.id || (others && q.place === s.place)));
    overlay.o.set(beside() ? [] : shown.flatMap(shapesOf), s.id);
    overlay.o.show(active && outlinesOn);
    applySides();
  }
  /** the viewer without its own panel of controls and without the cross at its middle, while a review is on screen */
  let hushed: { of: unknown; panel: boolean; lines: boolean } | null = null;
  function quiet(on: boolean) {
    const v = o.core()?.viewer as unknown as { selectedLayer?: { visible: boolean }; showAxisLines?: { value: boolean } } | undefined;
    if (!v?.selectedLayer || !v.showAxisLines) return;
    try {
      if (!on) {
        if (hushed?.of === v) [v.selectedLayer.visible, v.showAxisLines.value] = [hushed.panel, hushed.lines];
        hushed = null;
        return;
      }
      if (hushed?.of !== v) hushed = { of: v, panel: v.selectedLayer.visible, lines: v.showAxisLines.value };
      if (v.selectedLayer.visible) v.selectedLayer.visible = false;
      if (v.showAxisLines.value) v.showAxisLines.value = false;
    } catch {
      /* the frame is starting */
    }
  }
  /** the picture is complete at this zoom */
  const sharp = (): boolean => {
    try {
      return (o.core()?.viewer as unknown as { isReady?(): boolean } | undefined)?.isReady?.() ?? true;
    } catch {
      return false;
    }
  };
  /** the view was moved or changed, and the viewer has not drawn it yet: what is on the screen is still the view before */
  const stale = (): boolean => {
    try {
      const panels = [...(o.core()?.viewer.display.panels ?? [])] as unknown as { sliceView?: { renderingStale?: boolean } }[];
      return panels.some((p) => p.sliceView?.renderingStale === true);
    } catch {
      return true; // the frame is starting
    }
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function choose(id: string | null, again = false) {
    const s = byIdOf(id);
    if (!s || !set) return;
    flush();
    answered = null;
    const me = ++goes;
    const was = byIdOf(chosen);
    if (chosen !== id) {
      clearTerm(); // what was typed is about the one before
      [clock, clockAt] = [0, 0];
      picture = false;
    }
    late = nothing = false;
    failed = '';
    chosen = s.id;
    if (was !== s) comment.value = answers?.by[s.id]?.comment ?? ''; // also when the cursor is still in it
    const im = imageOf(s);
    ready = ready && !again && !!was && imageOf(was) === im && isShown(im, shell.current);
    if (!ready) picture = false; // opened again: what was on screen before says nothing
    notes.open = false;
    drawNow(); // whatever is pressed: the question names the structure that the answers go to
    (list.querySelector('[aria-current]') as HTMLElement | null)?.scrollIntoView({ block: 'nearest' });
    if (!showing(im)) return;
    const fail = (e: unknown) => {
      if (me !== goes) return;
      failed = `The image could not be opened: ${e instanceof Error ? e.message : e}.`;
      renderSign();
    };
    if (again || !isShown(im, shell.current)) {
      try {
        const got = await openImage(im, placeOf(s).stain, shell);
        if (me !== goes) return;
        if (!got) throw new Error('it was not opened');
      } catch (e) {
        return fail(e);
      }
    }
    for (let k = 0; k < 1200; k++) {
      const c = o.core();
      if (me !== goes) return;
      if (shell.hook()?.ready && c && shell.current && c.dimensionNames().includes('x')) break;
      await wait(100);
    }
    const c = o.core();
    if (me !== goes) return;
    if (!c) return fail('the viewer did not start');
    if (im.kind === 'slab') {
      // the slab that opened must be the one of the set: the outlines count from its corner
      const got = shell.openedSlab;
      const why = got ? wrongSlab(im, got) : 'the page can not say which slab is on the screen';
      if (why) {
        refused.set(im, why);
        ready = false;
        render();
        void keep();
        return;
      }
      facts.images[placeOf(s).image] = {
        strips: Object.fromEntries(Object.entries(got!.strips).filter(([st]) => Object.hasOwn(im.stains, st))),
        voxel: got!.voxel,
      };
    } else facts.images[placeOf(s).image] = { voxel: [...im.voxel] };
    o.keysInFrame();
    if (overlay?.of !== c.viewer) {
      overlay?.o.dispose();
      overlay = { of: c.viewer, o: createOverlay(c.viewer, (byId<HTMLIFrameElement>('ng')?.contentDocument ?? document) as Document) };
      windowsOf = '';
    }
    // each structure starts in the stain of its place, whatever the last one was looked at in
    const st = placeOf(s).stain;
    if (st && im.kind === 'slab' && was !== s) showStain(st);
    if (windowsOf !== placeOf(s).id + sha) {
      windowsOf = placeOf(s).id + sha;
      for (const [stain, [lo, hi]] of Object.entries(placeOf(s).windows)) {
        const l = shell.current?.channels?.find((q) => q.stain === stain)?.layer;
        // the shader of a slab works on log(value + 1)
        if (l && im.kind === 'slab')
          c.patchLayer?.(l, { shaderControls: { ...controlsOf(l), lo: +Math.log(lo + 1).toFixed(3), hi: +Math.log(hi + 1).toFixed(3) } });
      }
    }
    ready = looking = true;
    await lookAt('structure');
    if (me !== goes) return;
    looking = false;
    placesWere = shell.stripPlaces ?? '';
    drawOutlines();
    render();
    await waitPicture(s, me);
  }
  let looks = 0;
  /**
   * No answer before the picture is sharp enough for this structure. After half a minute with a coarse one that one will do, and the page
   * and the file say so; without any picture there is no answer.
   */
  async function waitPicture(s: Structure, me: number) {
    const mine = ++looks;
    picture = false;
    const [before, start, need] = [framesDrawn(), performance.now(), voxelFor(s)];
    let coarse = 0; // since when there is any picture
    for (;;) {
      await wait(100);
      if (me !== goes || mine !== looks) return;
      const waited = performance.now() - start;
      if (waited > 300 && !right.classList.contains('hw-wait')) render();
      // a view that is the one before is not drawn again
      const now_ = pictureNow(!stale() && (sharp() || waited > 5000) ? undefined : before);
      if (now_.good(need)) break;
      if (now_.voxel !== null) coarse ||= performance.now();
      late = !!coarse && performance.now() - coarse > PATIENCE;
      if (late) break;
      const none = !coarse && waited > PATIENCE;
      if (nothing !== none) {
        nothing = none;
        renderSign();
      }
    }
    nothing = false;
    picture = true;
    render();
    // who sees the next one for a second or longer writes about that one
    if (answered) setTimeout(() => me === goes && (answered = null), 1000);
  }
  /** move so that `field` (height and width, in voxels of the two axes of the plane) fits into the first panel */
  function frame(axis: Axis, at: number | null, center: Pair, field: Pair) {
    const c = o.core();
    if (!c) return;
    const names = c.dimensionNames();
    const pos = c.position();
    const [a, b] = IN_PLANE[axis];
    const put = (k: Axis, v: number) => {
      const i = names.indexOf(k);
      if (i >= 0) pos[i] = v;
    };
    put(a, center[0]);
    put(b, center[1]);
    if (at !== null) put(axis, at);
    const sp = (k: Axis) => shell.current?.sp[AXES.indexOf(k)] ?? 1;
    const box = byId('ng')!.getBoundingClientRect();
    const [tall, wide] = DOWN[axis] === a ? [field[0] * sp(a), field[1] * sp(b)] : [field[1] * sp(b), field[0] * sp(a)];
    const perPx = Math.max(tall / Math.max(box.height - 60, 100), wide / Math.max(box.width - 40, 100));
    // Neuroglancer's zoom counts the smallest voxel side on screen per pixel
    const flat = names.includes('z') && !isFlat();
    setCamera(c.viewer, pos, perPx / Math.min(...(flat ? AXES : (['y', 'x'] as const)).map(sp)));
  }
  /** which way is up: an axis that grows upward is seen from the other side, so that left and right stay */
  function turn(p: Place) {
    const v = o.core()?.viewer as unknown as { crossSectionOrientation?: { restoreState(q: number[]): void } } | undefined;
    v?.crossSectionOrientation?.restoreState(upTurn(p));
  }
  /** sections shown one at a time: there is no cut across them */
  const isFlat = () => {
    const im = byIdOf(chosen) && imageOf(byIdOf(chosen)!);
    return !!im && im.kind === 'files' && im.spec.shape !== 'volume';
  };
  const madeShape = (s: Structure): DrawnShape => {
    const p = placeOf(s);
    const at = depthOf(p, p.axis);
    const all = shapesOf(s);
    const same = all.filter((q) => q.axis === p.axis);
    const points = (q: DrawnShape) => q.rings.reduce((n, r) => n + r.length, 0);
    const most = Math.max(...all.map(points));
    // the plane of the place, but not a last corner of a structure that is drawn in full on another plane
    const good = (same.length ? same : all).filter((q) => points(q) * 4 >= most || q.axis !== p.axis);
    return (good.length ? good : all).reduce((best, q) => (Math.abs(q.at - at) < Math.abs(best.at - at) ? q : best));
  };
  /** all outlines of a structure on the plane of this one */
  const outlinesWith = (s: Structure, m: DrawnShape) =>
    shapesOf(s).flatMap((q) => (q.axis === m.axis && Math.abs(q.at - m.at) < 0.5 ? q.rings : []));
  async function lookAt(what: 'structure' | 'place' | 'all') {
    const s = byIdOf(chosen);
    const c = o.core();
    if (!s || !c || !ready) return;
    const p = placeOf(s);
    const m = madeShape(s);
    if (what === 'all') {
      const axis = viewAxis() ?? p.axis;
      const [a, b] = IN_PLANE[axis].map((k) => shell.current?.shape[AXES.indexOf(k)] ?? 1) as Pair;
      return frame(axis, null, [a / 2, b / 2], [a * 1.05, b * 1.05]);
    }
    // the panels are built a moment after the layout is set, and a viewer that has just started may still set its own
    for (let k = 0; k < 50 && viewAxis() !== m.axis; k++) {
      setLayout(c.viewer, LAYOUT_OF[m.axis]);
      await wait(60);
    }
    if (!byIdOf(chosen) || chosen !== s.id) return;
    turn(p);
    const [u, v] = IN_PLANE[p.axis].map(unitOf) as Pair;
    const place = { center: [p.center[0] / u, p.center[1] / v] as Pair, field: [p.field[0] / u, p.field[1] / v] as Pair };
    if (what === 'place' && m.axis === p.axis) return frame(p.axis, m.at, place.center, [place.field[0] * 1.6, place.field[1] * 1.6]);
    // several outlines of one structure can lie on this plane: all of them
    const box = boxOf(outlinesWith(s, m));
    const size: Pair = [box.max[0] - box.min[0], box.max[1] - box.min[1]];
    const mid: Pair = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2];
    // room around it, so that the border can be judged; a small thing keeps a part of its surroundings
    const least = (k: 0 | 1) => (m.axis === p.axis ? place.field[k] * 0.2 : 0);
    const f: Pair = [Math.max(size[0] * 1.8, least(0)), Math.max(size[1] * 1.8, least(1))];
    frame(m.axis, m.at, mid, f);
  }
  const viewAxis = (): Axis | null => overlay?.o.view()?.normal ?? null;
  const toPlane = (v: number) => {
    const c = o.core();
    const a = viewAxis();
    if (!c || !a) return;
    const pos = c.position();
    const i = c.dimensionNames().indexOf(a);
    const n = shell.current?.shape[AXES.indexOf(a)] ?? 1;
    if (i < 0) return;
    pos[i] = Math.max(0.5, Math.min(n - 0.5, v));
    setCamera(c.viewer, pos);
    setTimeout(renderBelow, 60); // the panel follows with its next picture
  };
  /** one plane; from far away as many as a pixel is wide, so that the picture changes */
  const stepPlane = (d: number) => {
    const v = overlay?.o.view();
    if (!v?.normal) return;
    const perPx = Math.hypot(...AXES.map((k) => v.right[k] * unitOf(k)));
    const n = isFlat() ? 1 : Math.max(1, Math.round(perPx / unitOf(v.normal)));
    toPlane(Math.floor(v.mid[v.normal]) + d * n + 0.5);
  };
  /** the planes on which the structure is outlined, in order */
  const outlinedPlanes = (s: Structure): number[] => {
    const axis = madeShape(s).axis;
    const all = shapesOf(s)
      .filter((q) => q.axis === axis)
      .map((q) => q.at)
      .sort((a, b) => a - b);
    return all.filter((z, i) => !i || z - all[i - 1]! > 0.5);
  };
  function stepOutlined(d: number) {
    const s = byIdOf(chosen);
    const v = overlay?.o.view();
    if (!s || !v?.normal || !ready) return;
    const all = outlinedPlanes(s);
    if (v.normal !== madeShape(s).axis || all.length < 2) return stepPlane(d);
    const now = v.mid[v.normal];
    const to = d > 0 ? all.find((z) => z > now + 0.5) : all.filter((z) => z < now - 0.5).pop();
    if (to !== undefined) toPlane(to);
  }
  const goMade = () => {
    const s = byIdOf(chosen);
    if (s) toPlane(madeShape(s).at);
  };
  function zoom(f: number) {
    const v = o.core()?.viewer.crossSectionScale as unknown as { value: number } | undefined;
    if (v) v.value *= f;
  }
  function cut(lay: string) {
    const c = o.core();
    if (c) setLayout(c.viewer, lay);
    setTimeout(renderBelow, 80);
  }
  function showStain(st: string) {
    const c = o.core();
    const all = shell.current?.channels ?? [];
    const it = all.find((q) => q.stain === st);
    if (!c || !it) return;
    setLayersVisible(c.viewer, [it.layer], true);
    setLayersVisible(
      c.viewer,
      all.filter((q) => q !== it).map((q) => q.layer),
      false,
    );
    renderBelow();
  }
  const stainsOn = (): string[] => {
    const v = o.core()?.viewer.layerManager?.managedLayers ?? [];
    return (shell.current?.channels ?? []).filter((q) => v.find((l) => l.name === q.layer)?.visible).map((q) => q.stain);
  };
  /** a stain the person asks for: its picture has to come before an answer counts */
  function toStain(st: string) {
    const s = byIdOf(chosen);
    if (!s || stainsOn().join() === st) return;
    showStain(st);
    if (ready) void waitPicture(s, goes);
  }
  /** the stains of the image in the order of the set, whichever was opened first */
  const stainList = () => {
    const s = byIdOf(chosen);
    const im = s && imageOf(s);
    const order = im?.kind === 'slab' ? Object.keys(im.stains) : [];
    return [...(shell.current?.channels ?? [])].sort((a, b) => order.indexOf(a.stain) - order.indexOf(b.stain));
  };
  function nextStain(d: number) {
    const all = stainList().map((q) => q.stain);
    if (all.length > 1) toStain(all[(Math.max(0, all.indexOf(stainsOn()[0] ?? '')) + d + all.length) % all.length]!);
  }
  function toggleOutlines() {
    outlinesOn = !outlinesOn;
    overlay?.o.show(active && outlinesOn);
    renderBelow();
  }

  // ------------------------------------------------------------ answers
  function seen(): SeenView | null {
    const s = byIdOf(chosen);
    const v = overlay?.o.view();
    const cur = shell.current;
    if (!s || !v || !v.normal || !cur || !canAnswer()) return null;
    const a = v.normal;
    const [p, q] = IN_PLANE[a];
    const im = imageOf(s);
    const r = (x: number, n = 1) => +x.toFixed(n);
    const perPx = Math.hypot(...AXES.map((k) => v.right[k] * unitOf(k)));
    const at_ = pictureNow().voxel;
    const metre = scaleOf(q);
    const flat = im.voxel[AXES.indexOf(a)] === null || im.unit === 'pixel';
    return {
      image: placeOf(s).image,
      axis: a,
      ...(flat ? { plane: Math.floor(v.mid[a]) } : { position: r(v.mid[a] * unitOf(a)) }),
      center: [r(v.mid[p] * unitOf(p)), r(v.mid[q] * unitOf(q))],
      unit_per_pixel: +perPx.toPrecision(4),
      stains: im.kind === 'slab' ? stainsOn() : [],
      ...(shell.imageShown ? { values: shell.imageShown } : {}),
      ...(im.kind === 'slab' && shell.stripPlaces ? { strip_places: shell.stripPlaces } : {}),
      loaded: sharp(),
      picture_voxel: at_ !== null && metre ? +((at_ / metre) * unitOf(q)).toPrecision(4) : null,
      outlines: outlinesOn && !switchedOff.has(s.id),
    };
  }
  const tickClock = () => {
    const t = performance.now();
    if (active && started && canAnswer() && card.hidden && document.visibilityState === 'visible' && clockAt)
      clock += Math.min(t - clockAt, 2000);
    clockAt = t;
  };
  function put(patch: AnswerPatch, typing = false) {
    const s = byIdOf(chosen);
    if (!s || !answers || !showing(imageOf(s))) return;
    if (asked !== s) {
      // the question is about another structure: it is drawn anew. A judgment was about that other one; letters are still in the field
      drawNow();
      if (patch.comment === undefined) return;
    }
    tickClock();
    const before = patch.comment === undefined ? undefined : commentWas;
    answered = null; // the person is with this one now
    answers = answer(answers, s, patch, { now: now(), view: seen(), seconds: clock / 1000, window: tab, typing, before });
    clock = 0;
    saved = false;
    pendingIds.add(s.id);
    note();
    void keep();
  }
  function say(patch: AnswerPatch) {
    // a name that was picked is about the judgment, not about the picture: it also counts while the next stain loads
    if (!canAnswer() && (patch.name !== undefined || patch.outline !== undefined)) return;
    put(patch);
    if (!takesName(answers?.by[chosen ?? ''])) clearTerm();
    render();
    if (patch.name === 'wrong') search.focus();
  }
  function goNext() {
    flush();
    const ids = showable();
    const to = nextOpen(ids, answers!, chosen);
    if (to && to !== chosen) return void choose(to);
    if (to) return void where.scrollIntoView();
    showCard('end');
  }
  function sayRight() {
    if (!canAnswer()) return;
    say({ name: 'right', outline: 'right' });
    soon();
  }
  /** what is answered already stays */
  function sayUnsure() {
    const s = byIdOf(chosen);
    if (!s || !canAnswer()) return;
    const a = answers!.by[s.id];
    const none = isDone(a);
    say({
      ...(none || !a?.name ? { name: "can't tell" as const } : {}),
      ...(none || !a?.outline ? { outline: "can't tell" as const } : {}),
    });
    soon();
  }
  /**
   * To the next one, after the person has seen the answer appear. Not in the middle of a press, which is about this one, and not when the person
   * has begun to write about this one.
   */
  function soon() {
    const at = chosen;
    // a button that was pressed keeps no focus: Space or Enter on the next structure would press it again
    (right.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null)?.blur();
    const go = () => {
      if (chosen !== at) return;
      if (pressed) return void setTimeout(go, 50);
      if (document.activeElement === comment || document.activeElement === search) return;
      goNext();
      if (chosen !== at) answered = at;
    };
    setTimeout(go, 260);
  }
  function step(d: number) {
    const ids = showable();
    const i = ids.indexOf(chosen ?? '');
    const to = ids[i + d];
    if (to) void choose(to);
  }
  let guest = false;
  // A comment is kept with each letter, so that a reload loses nothing. It is finished when the person leaves the field or pauses: only a
  // finished one is kept among the earlier ones when another window writes over it.
  const PAUSE = 2000;
  /**
   * The structure that the page has just left by itself, until the next one is really there. Who clicks the comment by then wants to say something
   * about this one and was a moment too late: the page goes back to it (#436).
   */
  let answered: string | null = null;
  comment.onfocus = () => {
    if (answered && !nothing && !failed) void choose(answered);
  };
  let commentFor: string | null = null;
  let commentWas: Answer | undefined; // what was there before the first of these letters
  let pausing = 0;
  comment.oninput = () => {
    if (commentFor !== chosen) commentWas = answers?.by[chosen ?? ''];
    commentFor = chosen;
    takeComment(true);
    clearTimeout(pausing);
    pausing = window.setTimeout(flushComment, PAUSE);
  };
  const flushComment = () => takeComment(false);
  function takeComment(typing: boolean) {
    if (commentFor === null || commentFor !== chosen || !answers) return;
    if (!typing) {
      clearTimeout(pausing);
      commentFor = null;
    }
    const text = comment.value.trim();
    const was = answers.by[chosen];
    if (text !== (was?.comment ?? '') || (!typing && was?.comment_open)) put({ comment: text }, typing);
  }
  /** what is typed and not taken over yet: the comment, and a name that was not picked in the list */
  function flush() {
    flushComment();
    flushTerm();
  }
  window.addEventListener('pagehide', flush);
  comment.onkeydown = (e) => {
    if (e.key === 'Escape' && !e.isComposing) comment.blur(); // back to the keys of the page
  };
  comment.onblur = () => {
    flushComment();
    render();
  };

  // ------------------------------------------------------------ the right name
  let termFor: string | null = null; // the structure that the text in the field is about
  function clearTerm() {
    termFor = null;
    search.value = '';
    results.replaceChildren();
  }
  /** a name that was typed and not picked counts as typed */
  function flushTerm() {
    const text = search.value.trim().replace(/\s+/g, ' ').slice(0, 256);
    const a = chosen === null ? undefined : answers?.by[chosen];
    if (termFor === null || termFor !== chosen || text.length < 2 || !a || !takesName(a)) return;
    if (a.correct_label?.text !== text) put({ correct_label: { source: 'text', text } });
  }
  const takesName = (a: Answer | undefined) => a?.name === 'wrong' || a?.name === 'not there';
  function renderTerms() {
    const q = search.value.trim();
    if (!lists) {
      termSay.textContent = 'Loading the lists of terms...';
      void loadTerms(o.base).then((l) => {
        lists = l;
        renderTerms();
      });
      if (!q) return;
    }
    const hits = searchTerms(lists ?? [], q);
    const pick = (l: ShapeLabel) => (e: MouseEvent) => {
      clearTerm();
      say({ correct_label: l });
      // who typed may type on: those letters are a comment and no answers. After a click, and after Escape, the keys are answers again.
      if (e.detail > 0) corrected.focus({ preventScroll: true });
      else comment.focus();
    };
    const row = (main: string, sub: string, l: ShapeLabel) =>
      h('li', {}, h('button', { type: 'button', dataset: { term: l.term ?? '' }, onclick: pick(l) }, h('b', {}, main), h('span', {}, sub)));
    results.replaceChildren(
      ...hits.map((t) =>
        row(
          t.label.text,
          [t.label.term!, t.by && t.by !== t.abbreviation ? `also "${t.by}"` : t.abbreviation, t.parent && `in ${t.parent}`]
            .filter(Boolean)
            .join(' · '),
          t.label,
        ),
      ),
      ...(q.length > 1 ? [row(`Use "${q}"`, 'as you typed it', { source: 'text', text: q.replace(/\s+/g, ' ').slice(0, 256) })] : []),
    );
    if (lists)
      termSay.textContent = lists.length
        ? `Names from ${lists.map((l) => `${l.prefix} ${l.version} (${l.credit}, ${l.license})`).join(' and ')}, or your own words.`
        : 'This site has no list of terms. Type the name in your own words.';
  }
  search.onfocus = renderTerms;
  search.oninput = () => {
    termFor = chosen;
    renderTerms();
  };
  search.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      results.querySelector('button')?.click();
    } else if (e.key === 'Escape') {
      clearTerm();
      search.blur();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      results.querySelector('button')?.focus();
    }
  };
  results.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...results.querySelectorAll('button')];
    const to = all[all.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1)];
    (to ?? search).focus();
  });

  // ------------------------------------------------------------ drawing the page
  // a click with the mouse leaves the keys to the image: Space and Enter must not press the button again
  for (const box of [left, right, below, card, sign])
    box.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (b && e.detail > 0 && document.activeElement === b) b.blur();
    });
  const badge = (a: Answer | undefined): [string, string] => {
    if (!a || (!a.name && !a.outline)) return a?.comment ? ['comment', 'part'] : ['', ''];
    if (!isDone(a)) return ['half answered', 'part'];
    if (a.name === 'not there') return ['not there', 'no'];
    const parts = [
      a.name === 'wrong' ? 'other name' : a.name === 'some' ? 'some' : a.name === "can't tell" ? 'name ?' : '',
      a.outline === 'off' ? 'outline off' : a.outline === 'some' ? 'some outlines' : a.outline === "can't tell" ? 'outline ?' : '',
    ].filter(Boolean);
    return parts.length ? [parts.join(', '), a.name === 'wrong' || a.outline === 'off' ? 'no' : 'unsure'] : ['right', 'yes'];
  };
  // Nothing is drawn while a button is pressed: the press also leaves the field the person typed in, and if that moved what is under the
  // pointer, the click would go nowhere, and the next text to the structure before. What is owed is drawn after the click.
  // The press ends where it is let go. Over the image that is another frame, and the page would not hear of it: until then the frame gets no
  // part of the mouse (hw-pressing in modes.css).
  let [pressed, owed] = [false, false];
  const press = (on: boolean) => document.body.classList.toggle('hw-pressing', (pressed = on));
  const held = (): boolean => pressed && (owed = true);
  /** the structure that the question names, and what it named when the last press began: answers are only about that one */
  let asked: Structure | null = null;
  let begunOn: { asked: Structure | null; on: Element | null; till: number } | null = null;
  /** no more waiting for the press: a key, or another structure */
  const drawNow = () => {
    press(false);
    owed = false;
    render();
  };
  const letGo = () => {
    if (!pressed) return;
    press(false);
    // the click comes right after this, and may choose another structure
    if (owed) setTimeout(() => !pressed && ((owed = false), set && render()));
  };
  // (not while a slider is dragged: what it shows follows it; and not for the right button, which no click follows and whose release a menu can keep)
  document.addEventListener(
    'pointerdown',
    (e) => {
      const at = e.target as HTMLElement;
      const own = [left, right, below, card, sign].some((box) => box.contains(at));
      begunOn = set && { asked, on: own ? at.closest('button') : null, till: Infinity };
      press(!!set && e.button === 0 && !at.matches('input[type="range"]'));
    },
    true,
  );
  for (const k of ['pointerup', 'pointercancel', 'contextmenu'])
    window.addEventListener(
      k,
      (e) => {
        letGo();
        if (!begunOn) return;
        const { on } = begunOn;
        begunOn.till = e.timeStamp + 500; // the click comes right after it
        // let go beside the button: it keeps no focus, or Space would press it (see the clicks above)
        setTimeout(() => on && document.activeElement === on && (on as HTMLElement).blur());
      },
      true,
    );
  // a press that began on the structure before (a key was pressed in between) says nothing about this one
  right.addEventListener(
    'click',
    (e) => {
      if (!e.detail || !begunOn || e.timeStamp > begunOn.till || begunOn.asked === asked) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  window.addEventListener('pointermove', (e) => !e.buttons && letGo(), true); // the button was let go outside of the window
  window.addEventListener('blur', letGo);
  function renderSaved() {
    if (!answers || held()) return;
    save.classList.toggle('hw-main', !saved);
    saveNote.textContent = kept
      ? saved
        ? Object.keys(answers.by).length
          ? 'Your answers are in the saved file, and in this browser.'
          : 'Your answers will be kept in this browser.'
        : 'Your answers are kept in this browser. Save the file to send them.'
      : slow
        ? 'This browser is slow to keep your answers, and earlier ones may still come. Save the file before you close the page.'
        : 'This browser keeps nothing. Save the file before you close the page.';
    if (answersSaid) saveNote.textContent = `${answersSaid} ${saveNote.textContent}`;
    saveNote.classList.toggle('hw-warn', !kept);
  }
  /** the rows of the list, built once per set: a row that is replaced under the pointer would lose the click */
  let rows: { of: string; by: Map<string, { go: HTMLButtonElement; badge: HTMLElement; on: HTMLInputElement }> } = {
    of: '',
    by: new Map(),
  };
  function buildList() {
    const by: typeof rows.by = new Map();
    const groups = set!.places.map((pl) => {
      const mine = set!.structures.filter((s) => s.place === pl.id);
      if (!mine.length) return null;
      const im = set!.images[pl.image]!;
      const ok = showing(im);
      const why = refused.get(im);
      return h(
        'section',
        {},
        h('h4', {}, pl.title, h('small', {}, im.title)),
        ok ? null : h('p', { className: 'note' }, why ? `Not the image of the set: ${why}.` : 'This image can not be shown yet.'),
        h(
          'ul',
          {},
          ...mine.map((s) => {
            const twin = twinOf(s);
            const on = h('input', {
              type: 'checkbox',
              title: 'Show its outline',
              'aria-label': `Show the outline of ${s.label.text}${twin ? `, ${twin}` : ''}`,
              disabled: !ok,
            });
            on.onchange = () => {
              if (on.checked) switchedOff.delete(s.id);
              else switchedOff.add(s.id);
              drawOutlines();
            };
            const mark = h('span', { className: 'hw-badge' });
            const go = h(
              'button',
              { type: 'button', dataset: { id: s.id }, disabled: !ok, onclick: () => (begun(), void choose(s.id)) },
              h('i', { className: 'hw-swatch', style: `background:${s.color}` }),
              h('span', {}, s.label.text, twin ? h('small', {}, ` ${twin}`) : null),
              mark,
            );
            by.set(s.id, { go, badge: mark, on });
            return h('li', {}, on, go);
          }),
        ),
      );
    });
    list.replaceChildren(...groups.filter((g) => g !== null));
    list.scrollTop = 0;
    rows = { of: `${sha} ${refused.size}`, by };
  }
  function renderList() {
    if (!set || !answers || held()) return;
    if (rows.of !== `${sha} ${refused.size}`) buildList();
    const p = progress(set, answers, showing);
    title.textContent = set.title;
    count.textContent = `${p.done} of ${p.total} answered`;
    [bar.max, bar.value] = [Math.max(1, p.total), p.done];
    for (const [id, { go, badge: mark, on }] of rows.by) {
      const [text, kind] = badge(answers.by[id]);
      if (mark.textContent !== text) mark.textContent = text;
      mark.title = [text, answers.by[id]?.from && `answered by ${answers.by[id].from}`].filter(Boolean).join(', ');
      go.dataset.answer = kind;
      if (id === chosen) go.setAttribute('aria-current', 'true');
      else go.removeAttribute('aria-current');
      on.checked = !switchedOff.has(id);
    }
    renderSaved();
  }
  const begun = () => {
    if (!started) {
      started = true;
      card.hidden = true;
    }
  };
  /** "1 of 2" when a place has several structures with one name */
  function twinOf(s: Structure): string {
    const all = set!.structures.filter((q) => q.place === s.place && q.label.text === s.label.text);
    return all.length > 1 ? `${all.indexOf(s) + 1} of ${all.length}` : '';
  }
  const coverageText = (s: Structure) =>
    s.coverage === 'sample' ? `Only some are outlined${s.coverage_note ? `: ${s.coverage_note}` : ''}` : (s.coverage_note ?? '');
  function renderRight() {
    if (held()) return;
    renderSign();
    const can = canAnswer();
    const s = byIdOf(chosen);
    right.classList.toggle('hw-wait', !can);
    asked = s;
    if (!s || !set || !answers) {
      right.classList.add('hw-none');
      return;
    }
    right.classList.remove('hw-none');
    const p = placeOf(s);
    const ids = showable();
    const a = answers.by[s.id];
    const im = imageOf(s);
    const w = frameNow();
    const lies = w
      ? ` · ${w.f.measured ? '' : 'about '}${Math.round(w.f.mm)} of ${Math.round(w.all.length)} mm from the front of the brain` +
        (isMirrored(w.f) ? ', a mirror image' : '')
      : '';
    where.textContent = canShow(im)
      ? `${ids.includes(s.id) ? `${ids.indexOf(s.id) + 1} of ${ids.length} · ` : ''}${p.title}, ${im.title}${lies}`
      : `${im.title}: this image can not be shown yet.`;
    where.title = w ? whereText(im.title, w.f, w.all) : '';
    fitNote.hidden = !w || !canShow(im);
    swatch.style.background = s.color;
    q1.textContent = nameQuestion(s);
    const twin = twinOf(s);
    term.textContent = [s.label.term, twin && `${twin} with this name here`, coverageText(s), p.look_at].filter(Boolean).join(' · ');
    q2.textContent = outlineQuestion(s);
    rule.textContent = outlineRule(s);
    const group = s.coverage === 'sample';
    for (const b of [nameBtns.get('some')!, outlineBtns.get('some')!]) b.hidden = !group;
    comment.placeholder = group ? 'For example: about a third are not nuclei' : 'For example: more likely the putamen, because ...';
    const m = set.makers[s.maker]!;
    maker.textContent = `By ${MAKER_TEXT[m.kind]}: ${m.name}${m.version ? ` ${m.version}` : ''}, ${ORIGIN_TEXT[s.origin]}.`;
    for (const [k, b] of nameBtns) b.setAttribute('aria-pressed', String(a?.name === k));
    for (const [k, b] of outlineBtns) {
      b.setAttribute('aria-pressed', String(a?.outline === k));
      b.disabled = !can || a?.name === 'not there';
    }
    q2.classList.toggle('hw-off', a?.name === 'not there');
    for (const b of [both, unsure, ...nameBtns.values()]) b.disabled = !can;
    both.setAttribute('aria-pressed', String(a?.name === 'right' && a.outline === 'right'));
    nameBox.hidden = !takesName(a);
    (nameBox.querySelector('label') as HTMLElement).textContent =
      a?.name === 'not there' ? 'What is there instead? (optional)' : 'What is it?';
    const c = a?.correct_label;
    corrected.replaceChildren(
      ...(c
        ? [
            h('b', {}, c.text),
            c.term ? ` ${c.term} ` : ' ',
            h(
              'button',
              {
                type: 'button',
                id: 'hw-term-clear',
                title: 'Take this name away',
                onclick: () => (say({ correct_label: null }), search.focus()),
              },
              'Change',
            ),
          ]
        : []),
    );
    search.hidden = !!c;
    termSay.hidden = !!c;
    if (document.activeElement !== comment) comment.value = a?.comment ?? '';
    commentLabel.textContent = `Comment on "${s.label.text}"${twin ? `, ${twin}` : ''} (optional; Esc leaves it)`;
    // on also while the picture loads: the letters after a click that does nothing would be answers
    comment.disabled = !showing(im) && document.activeElement !== comment;
    back.disabled = ids.indexOf(s.id) <= 0;
    // what the maker thought stays away until both questions are answered
    const hid = set.hidden[s.id];
    notes.hidden = !hid || !isDone(a);
    if (hid && isDone(a))
      notesText.replaceChildren(
        ...[
          hid.confidence !== undefined ? `How sure the maker was: ${Math.round(hid.confidence * 100)} of 100.` : '',
          hid.evidence ? `Why: ${hid.evidence}` : '',
          hid.doubts ? `Doubts: ${hid.doubts}` : '',
          hid.other_names.length ? `It could also be: ${hid.other_names.join(', ')}.` : '',
        ]
          .filter(Boolean)
          .map((t) => h('p', {}, t)),
      );
    else notesText.replaceChildren();
  }
  let belowKey = '';
  function renderBelow() {
    if (held()) return;
    const s = byIdOf(chosen);
    const v = ready ? overlay?.o.view() : null;
    if (!s || !v) return;
    const all = stainList();
    const on = stainsOn();
    const slab = imageOf(s).kind === 'slab';
    const a = v.normal;
    const n = a ? (shell.current?.shape[AXES.indexOf(a)] ?? 1) : 1;
    const z = a ? Math.floor(v.mid[a]) : 0;
    const m = madeShape(s);
    const place = a === m.axis ? onPlane(m, v.mid[a]) : 'on';
    const away = a === m.axis ? Math.abs(v.mid[a] - m.at) * unitOf(a) : 0;
    const lay = o.core()?.viewer.layout.toJSON();
    const key = JSON.stringify([s.id, shell.current?.at?.sample, all, on, a, n, z, place, lay, outlinesOn, isFlat()]);
    if (key === belowKey) return;
    belowKey = key;
    stains.hidden = !slab || all.length < 2;
    stains.replaceChildren(
      ...all.map((q) =>
        h(
          'button',
          {
            type: 'button',
            dataset: { stain: q.stain },
            title: 'Show this stain (F: the next one)',
            'aria-pressed': String(on.includes(q.stain)),
            onclick: () => toStain(q.stain),
          },
          STAIN_NAMES[q.stain] && STAIN_NAMES[q.stain] !== q.stain ? `${q.stain} (${STAIN_NAMES[q.stain]})` : q.stain,
        ),
      ),
    );
    lookRow.hidden = !slab;
    cuts.hidden = isFlat();
    for (const [k, b] of cutBtns) b.setAttribute('aria-pressed', String(k === lay));
    planes.hidden = n < 2 || !a;
    [planeAt.max, planeAt.min] = [String(n - 1), '0'];
    if (document.activeElement !== planeAt) planeAt.value = String(z);
    const um = a && !isFlat() && imageOf(s).unit === 'um';
    planeText.textContent = um ? `${mm((z + 0.5) * unitOf(a))} of ${mm(n * unitOf(a))}` : `plane ${z + 1} of ${n}`;
    const level = a === m.axis ? outlinedPlanes(s) : [];
    levels.hidden = level.length < 2;
    const near = level.reduce((best, q, k) => (Math.abs(q - v.mid[m.axis]) < Math.abs(level[best]! - v.mid[m.axis]) ? k : best), 0);
    levelText.textContent = `outlined plane ${near + 1} of ${level.length}`;
    toMade.hidden = place === 'on' || level.length > 1;
    toMade.textContent =
      place === 'near'
        ? `Outlined ${um ? mm(away) : `${Math.round(away)} planes`} from here: go there`
        : `The outline is ${um ? mm(away) : `${Math.round(away)} planes`} away: go there`;
    outlines.replaceChildren(outlinesOn ? 'Outlines on ' : 'Outlines off ', h('kbd', {}, 'Space'));
    outlines.setAttribute('aria-pressed', String(outlinesOn));
  }
  function render() {
    renderList();
    renderRight();
    belowKey = '';
    renderBelow();
  }

  function key(e: KeyboardEvent): boolean {
    if (!set) return false;
    if (!card.hidden || settling) return false;
    if (pressed && (e.key.length === 1 || e.key === 'Enter')) drawNow();
    const k = e.key.toLowerCase();
    // Space and Enter press a button only for a person who went to it with the keyboard
    const at = e.target as HTMLElement | null;
    const onButton = !!at && /^(BUTTON|SUMMARY)$/.test(at.tagName) && at.matches(':focus-visible');
    const s = byIdOf(chosen);
    const group = s?.coverage === 'sample';
    if (e.repeat && !['j', 'k'].includes(k))
      return ['r', 'u', 'y', 'm', 'w', 'n', 't', 'g', 'h', 'o', 'l', 'f', 'z', 'b', ' ', 'enter'].includes(k);
    if (k === 'r') sayRight();
    else if (k === 'u') sayUnsure();
    else if (k === 'y') say({ name: 'right' });
    else if (k === 'w') say({ name: 'wrong' });
    else if (k === 'n') say({ name: 'not there' });
    else if (k === 't') say({ name: "can't tell" });
    else if (k === 'm') {
      if (group) say({ name: 'some' });
    } else if (k === 'g' || k === 'h' || k === 'o' || k === 'l') {
      // "not there" has no outline to judge
      const what = ({ g: 'right', h: 'some', o: 'off', l: "can't tell" } as const)[k];
      if ((k !== 'h' || group) && (!s || answers?.by[s.id]?.name !== 'not there')) say({ outline: what });
    } else if (k === 'f') nextStain(e.shiftKey ? -1 : 1);
    else if (k === 'z') void lookAt('all');
    else if (k === 'b') void lookAt('structure');
    else if (k === 'j') step(1);
    else if (k === 'k') step(-1);
    else if (k === ' ' && !onButton) toggleOutlines();
    else if (k === 'pagedown' || k === 'pageup') stepOutlined(k === 'pagedown' ? 1 : -1);
    else if (k === 'enter' && !onButton) goNext();
    else return false;
    return true;
  }

  // ------------------------------------------------------------ what the address asks for
  // the same as the page was drawn from its first paint (modes/first.ts, #367)
  const { named, word, again, pending, guest: byAddress } = reviewAsked(o.search, o.hash);
  guest = byAddress;
  try {
    if (named || word) sessionStorage.setItem(GUEST_KEY, '1');
  } catch {
    /* private mode */
  }
  // a set dropped on the page: before the handler of project files sees it. A label or project file goes to that loading (#357)
  const drop = (e: DragEvent) => {
    const f = e.dataTransfer?.files?.[0];
    if (!active || !f || !/\.json$/i.test(f.name)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    document.body.classList.remove('proj-drop');
    void (async () => {
      if (!(await o.shell.takeFile?.(f))) await openFile(f);
    })();
  };
  document.addEventListener('drop', drop, true);
  void renderKept();
  void fetch(new URL('version.json', o.base))
    .then((q) => (q.ok ? q.json() : null))
    .then((v: { commit?: unknown } | null) => {
      if (v && typeof v.commit === 'string' && /^[0-9a-f]{7,40}$/.test(v.commit)) facts.app = `allineate ${v.commit.slice(0, 12)}`;
    })
    .catch(() => {});
  void fetch(new URL('slab-frames.json', o.base))
    .then((q) => (q.ok ? q.json() : null))
    .then((v) => {
      frames = readFrames(v);
      if (set && chosen) {
        applySides();
        renderRight();
      }
    })
    .catch(() => {});

  return {
    left,
    right,
    below,
    card,
    sign,
    entry,
    get open() {
      return !!set;
    },
    pending,
    get guest() {
      return guest;
    },
    whole() {
      guest = false;
      try {
        sessionStorage.removeItem(GUEST_KEY);
      } catch {
        /* private mode */
      }
      if (named) address(null); // a reload keeps the whole page, and the browser knows the set
    },
    async start() {
      if (named) return openNamed(named);
      if (word) {
        try {
          await openText(await unpackSet(word));
        } catch (e) {
          complain([e instanceof Error ? e.message : String(e)]);
        }
        return;
      }
      const text = again ? await keptSet(again) : undefined;
      if (text !== undefined) return void (await openText(text, again!));
      o.onChange(false); // the list of reviews, not an empty one
      entrySay.textContent = storeIsSlow()
        ? SLOW
        : 'This browser does not hold the review any more. Open its file again: the answers that the browser kept come back with it.';
    },
    openText,
    setActive(v) {
      if (v === active) return;
      active = v;
      overlay?.o.show(active && outlinesOn);
      applySides();
      const s = byIdOf(chosen);
      if (active && set && started && s) {
        if (!isShown(imageOf(s), shell.current)) void choose(chosen);
        else if (ready) void waitPicture(s, goes); // it may have been moved, or show another stain
      }
      if (active) return;
      flush();
      quiet(false);
    },
    key,
    save: () => void saveFile(),
    tick() {
      if (!set) return;
      tickClock();
      if (active) {
        quiet(true);
        const s = byIdOf(chosen);
        if (ready && !looking && s && moved()) {
          placesWere = shell.stripPlaces!;
          drawOutlines();
          void waitPicture(s, goes);
          render();
        }
        renderBelow();
        renderSign();
        const text =
          !ready || sharp()
            ? ''
            : late
              ? 'The picture is slow to come. The file says that you answered without all of it.'
              : 'The image is getting sharper...';
        if (loading.textContent !== text) loading.textContent = text;
      }
    },
    get state() {
      return { set, sha256: sha, answers, chosen, ready: canAnswer() };
    },
  };
}
