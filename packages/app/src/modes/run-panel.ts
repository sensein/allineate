// Run in Annotate (issue #450): the second tab of the column on the right. A person picks a model, the image it reads and its settings, and
// goes on drawing while it runs. The controls are drawn from what the registry entry declares (`run`, packages/models/src/registry.ts), not
// written for each model. What a run finds is only proposed: the shapes stand in the first tab until the person keeps or removes them
// (packages/app/site/trace-ui.js `proposals`). Built with createElement and textContent only: names of layers can come from links and files.
import type { OpenImages } from '../compare/open-images.js';
import { labelKey as key } from '../../../annotate/src/labels.js';
import { codeLines, PYTHON_EXAMPLE, pythonSettings } from '../../../annotate/src/python-run.js';
import { shownText } from '../../../annotate/src/project.js';
import {
  runProblems,
  settingFits,
  type InputForm,
  type ModelEntry,
  type RunChoice,
  type RunInput,
  type RunSetting,
} from '../../../models/src/registry.js';
import { labelName } from './annotate-bars.js';
import { sizeText, type Label } from './annotate-panel.js';
import { byId, h } from './dom.js';
import { doneText, partDone, runStatus, type RunStep } from './run-status.js';

/** the fields of a registry entry that this file reads */
export interface RunModel extends ModelEntry {
  label: string;
  training_data: string;
  licence: string;
  limits: string[];
  outputs: { type: string; classes: string[] };
}
/** the label that the shapes get */
export interface RunLabel {
  task: string;
  cls: number;
  label: Label;
}
export interface RunResult {
  /** the result is on the image as these layers, not as shapes */
  layers?: string[];
  /** how many objects are in it, and on how many planes: of a model. group: they are one entry of the list too (#681); false: they are too many for it */
  group?: boolean;
  objects?: number;
  planes?: number;
  found?: number;
  /** more than are taken at once: the largest are */
  more?: number;
  small?: number;
  holes?: number;
  plane?: number;
  partial?: { used: number; tiles: number } | null;
  error?: string;
  stopped?: boolean;
  /** Python: what it printed; it never called ng.segmentation; points it gave, which are not shapes */
  out?: string;
  unmarked?: boolean;
  points?: number;
  code_sha256?: string;
  /** how long it took */
  seconds?: number;
  /** what it says in its own words, in place of the above */
  lines?: string[];
}
export interface ImageInput {
  layer: string;
  stain: string;
  shown: boolean;
}
export interface Proposal {
  id: string;
  label: Label;
  color: string;
  /** mm2 */
  area: number;
  holes: number;
  cut: boolean;
  plane: number;
  here: boolean;
  chosen: boolean;
  /** many small objects as one (#681): how many, what the list calls them, and the model; `area` is that of the image that was looked at */
  objects?: number;
  name?: string;
  model?: string;
}
/** what packages/app/site/ng-hook.js gives */
export interface RunHook {
  ready?: boolean;
  shapeModels?(): RunModel[];
  shapeInputs?(): Promise<ImageInput[]>;
  runShapes?(
    choice: RunChoice & { model: string },
    o: { spec: RunLabel; leaveOut: number; onProgress(p: RunStep): void },
  ): Promise<RunResult>;
  runShapesPython?(
    code: string,
    choice: { layer: string; settings: Record<string, unknown>; result: 'shapes' | 'layers' },
    o: { spec: RunLabel; leaveOut: number; onProgress(p: RunStep): void },
  ): Promise<RunResult>;
  stopShapes?(): unknown;
  /** results that are layers; id: one that can be computed again */
  resultLayers?(): { name: string; id: string | null }[];
  removeResult?(name: string): void;
  approveRuns?(ids: string[]): Promise<number>;
  trace?: {
    info?(): { drawing?: boolean };
    proposals?(): Proposal[];
    keep?(ids?: string[] | null): Promise<number>;
    discard?(ids?: string[] | null): number;
    goToProposal?(id: string): void;
  };
}
export interface RunDeps {
  hook(): RunHook | null | undefined;
  /** the labels of the label set in use, and the one that is drawn next */
  labels(): RunLabel[];
  /** the plane on screen, or null: another cut, or no image yet */
  plane(): number | null;
  /** which data is on screen */
  at(): string;
  /** results of software are hidden */
  blind(): boolean;
  /** another tab is on screen */
  shown(tab: Tab): void;
  /** the person's own code: the one editor of the page, which a project file can hold */
  code: {
    get(): string;
    set(code: string): void;
    /** whose it was, if it came with a file or link */ from(): string;
    /** the person wrote or chose it */ own(): boolean;
    /** the examples of this site, and to take one as the person's code */
    examples(): Promise<{ file: string; title: string }[]>;
    example(file: string): Promise<void>;
  };
  /** the code that drafted shapes, for the project file */
  keepCode(sha256: string, code: string): void;
  /** what is not saved goes to the browser now; false: it did not take it */
  keepWork(): Promise<boolean>;
  /** Python runs: what would change its input or lose work waits */
  busy(on: boolean): void;
  /** aligning two images that are open together (issue #654) */
  align: {
    /** the images that are open, however they are shown, and why they cannot be aligned */
    images(): OpenImages;
    /** the two that are chosen to begin with */
    first(): { stays: number; moves: number };
    run(stays: number, moves: number, onProgress: (p: RunStep) => void): Promise<RunResult>;
    stop(): void;
  };
  /** the drawer with the code opened or closed, or changed its size */
  drawer(state: '' | 'open' | 'larger'): void;
}
export type Tab = 'list' | 'run';
export interface RunPanel {
  tabs: HTMLElement;
  panel: HTMLElement;
  /** what software found, above the list of annotations */
  found: HTMLElement;
  /** Python code, beside the image */
  drawer: HTMLElement;
  readonly tab: Tab;
  /** open the drawer with the person's own code */
  showCode(): void;
  show(tab: Tab): void;
  render(): void;
}

/** "Tissue: 3-D U-Net draft": what stands in brackets is on the model's card */
export const modelName = (m: Pick<RunModel, 'label'>): string => m.label.replace(/ \(.*$/, '');
/** "from synthetic-data 2-D detector": what found a group of objects, by its id; one that this site does not list is named by the id */
export function fromModel(id: string, models: readonly Pick<RunModel, 'id' | 'label'>[]): string {
  const m = models.find((x) => x.id === id);
  return `from ${m ? modelName(m).replace(/^[^:]*: /, '') : shownText(id, 60)}`;
}
/** what a person must know before they use it */
export function warnText(m: Pick<RunModel, 'status' | 'training_data'>): string {
  const rules = /no human labels/i.test(m.training_data) ? ' It learned from labels made by rules, not by people.' : '';
  return `${m.status === 'experimental' ? 'Experimental.' : ''}${rules} Check every result.`.trim();
}
// Python stands in the list of models. Its settings are those that the code names (python-run.ts)
export const EXAMPLE = 'python:example';
export const OWN_CODE = 'python:own';
export const isPython = (id: string): boolean => id === EXAMPLE || id === OWN_CODE;
export const pythonModel = (id: string, code: string): RunModel =>
  ({
    id,
    label: id === EXAMPLE ? 'Python: tissue, an example' : 'Python: your code',
    status: 'supported',
    training_data: '',
    licence: '',
    limits: [],
    input: { stains: [] },
    outputs: { type: 'semantic', classes: ['tissue'] },
    run: {
      inputs: [{ name: 'image', label: 'Image', forms: ['planes'] }],
      settings: pythonSettings(code).settings,
      result: { kind: 'annotation' },
    },
  }) as unknown as RunModel;
/** The tool that aligns two images: it reads two, and what comes out is a place, not shapes. */
export const ALIGN = 'align:images';
const ALIGN_MODEL = {
  id: ALIGN,
  label: 'Align two images',
  status: 'supported',
  training_data: '',
  licence: '',
  limits: [],
  input: { stains: [] },
  outputs: { type: 'transform', classes: [] },
  run: {
    inputs: [
      { name: 'fixed', label: 'Stays', forms: ['shown'] },
      { name: 'moving', label: 'Moves', forms: ['shown'] },
    ],
    result: { kind: 'transform' },
  },
} as unknown as RunModel;
const ALIGN_ABOUT = [
  'Turns, moves, and stretches one image until it fits the other, in the plane on the screen, from where they lie now. It does not bend.',
  'It runs in this browser, with WebGPU where there is one. No image is sent anywhere.',
  'Our own code, after the method of FireANTs (Jena, Chaudhari, Gee, Nat Commun 2026, doi 10.1038/s41467-026-72508-3).',
];

/** a model that finds single objects finds thousands: one entry of the list holds them all, and a layer shows them until the person keeps them */
export const givesLayer = (m: Pick<RunModel, 'outputs'>): boolean => m.outputs.type === 'instance';
/** the label that a class of a model has in our own lists; the model brings no label of its own */
const OWN: Record<string, RunLabel> = {
  tissue: { task: 'tissue', cls: 4, label: { source: 'list', list: 'tissue', text: 'tissue', class: 4 } },
};
export function runLabels(m: Pick<RunModel, 'outputs'>, labels: readonly RunLabel[]): RunLabel[] {
  const name = m.outputs.classes[0] ?? '';
  const own = Object.hasOwn(OWN, name) ? [OWN[name]!] : [];
  const seen = new Set<string>();
  return [...own, ...labels].filter((l) => {
    const k = key(l.label as Parameters<typeof key>[0]);
    return !seen.has(k) && !!seen.add(k);
  });
}
/** the images to choose from, with the stain where the name of the layer does not say it */
export const inputName = (i: ImageInput): string => {
  const name = shownText(i.layer, 60);
  return !i.stain || name.split(/\W+/).includes(i.stain) ? name : `${i.stain}, ${name}`;
};
const s = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
/** what a run gave, in short lines */
export function resultLines(r: RunResult): string[] {
  if (r.lines) return r.lines;
  if (r.stopped) return ['Stopped. Nothing was added.'];
  if (r.error) return [r.error];
  const points = r.points ? [`${s(r.points, 'point')} not shown: only ng.segmentation gives shapes here.`] : [];
  const took = r.seconds === undefined ? '' : ` ${doneText(r.seconds)}`;
  const part = r.partial ? [`Only part of the view was run: ${r.partial.used} of ${r.partial.tiles} tiles. Zoom in, then run again.`] : [];
  if (r.layers) {
    if (!r.layers.length) return [`The code added no layer.${took}`];
    const where = r.layers.length === 1 ? 'It is a layer over the image.' : 'They are layers over the image.';
    const n = r.objects?.toLocaleString('en-US');
    if (n === undefined)
      return [`${s(r.layers.length, 'result')} added.${took}`, `${where} Nobody has checked ${r.layers.length === 1 ? 'it' : 'them'}.`];
    const first = `${n} object${n === '1' ? '' : 's'} found on ${s(r.planes ?? 1, 'plane')}.${took}`;
    if (r.group) return [first, 'They are one entry in Annotations: keep or remove them there. Nobody has checked them.', ...part];
    const many = r.objects ? ['They are too many for one entry in Annotations. Zoom in, then run again.'] : [];
    return [first, `${where} Nobody has checked it.`, ...many, ...part];
  }
  if (r.unmarked) return [`Nothing found: the code did not call ng.segmentation.${took}`, ...points];
  const out = [(r.found ? `${s(r.found, 'shape')} found on plane ${r.plane}.` : `Nothing found on plane ${r.plane}.`) + took];
  if (r.more) out.push(`${r.more} more were left out. These are the largest.`);
  if (r.small) out.push(`${s(r.small, 'smaller piece')} left out.`);
  if (r.holes) out.push(`An outline cannot have holes: ${s(r.holes, 'hole')} not shown.`);
  return [...out, ...part, ...points];
}
const FORMS: [InputForm, string, string][] = [
  ['shown', 'As shown', 'the view as it is on the screen'],
  ['mip', 'MIP', 'the brightest value through some planes'],
  ['planes', 'Planes', 'the planes around the one on the screen'],
];
const NONE = 'No image here that a model can read.';
const BLIND = 'Results of software are hidden (blind). Turn that off under ••• to run a model.';

/** a number that the person typed, or NaN: an empty box is no zero */
const typed = (e: HTMLInputElement): number => (e.value.trim() === '' ? NaN : Number(e.value));

export function runPanel(d: RunDeps): RunPanel {
  let tab: Tab = 'list';
  let hookIn: RunHook | null = null;
  let models: RunModel[] = [];
  let model: RunModel | null = null;
  let images: ImageInput[] = [];
  let asking = false;
  let running: (RunStep & { py: boolean }) | null = null;
  let result: RunResult | null = null;
  /** the data that it was found on */
  let ranAt = '';
  /** a run ended while the other tab was on screen */
  let news = false;
  // what the person chose, for the model on screen
  let form: InputForm = 'planes';
  let values: Record<string, unknown> = {};
  let labels: RunLabel[] = [];
  let labelSig = '';
  let imageSig = '';
  let foundSig = '';
  let codeSig = '';
  /** the drawer: '' is closed */
  let wide: '' | 'open' | 'larger' = '';
  let sentWide = '';

  // ---- the two tabs
  const mark = h('span', { className: 'hw-runmark', hidden: true });
  const tabBtn = (t: Tab, name: string, controls: string, ...kids: Node[]) =>
    h('button', { type: 'button', role: 'tab', dataset: { side: t }, 'aria-controls': controls, onclick: () => show(t) }, name, ...kids);
  const buttons = [tabBtn('list', 'Annotations', 'regionspanel'), tabBtn('run', 'Run', 'hw-run-panel', mark)];
  const tabs = h('div', { id: 'hw-sidetabs', role: 'tablist', 'aria-label': 'Annotations, or run a model' }, ...buttons);
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    show(tab === 'list' ? 'run' : 'list');
    buttons[tab === 'list' ? 0 : 1]!.focus();
    e.preventDefault();
    e.stopPropagation();
  });

  // ---- the controls
  const modelSel = h('select', { id: 'hw-run-model', 'aria-label': 'Model', onchange: () => choose(modelSel.value) });
  const warn = h('p', { className: 'hw-warn', id: 'hw-run-warn' });
  const aboutText = h('div', { className: 'note' });
  const about = h('details', { id: 'hw-run-about' }, h('summary', {}, 'About this model'), aboutText);
  const imageSel = h('select', { id: 'hw-run-image', onchange: () => render() });
  const formBox = h('div', { className: 'hw-run-forms', role: 'group', 'aria-label': 'How the image goes in' });
  // Python: what is in the drawer
  const codeText = h('span', { className: 'note' });
  const codeBtn = h('button', { type: 'button', id: 'hw-run-code', 'aria-controls': 'hw-code', onclick: () => openCode(!wide) });
  const codeRow = h('div', { className: 'hw-run-row', id: 'hw-run-coderow' }, codeText, codeBtn);
  const planes = h('input', { type: 'number', id: 'hw-run-planes', step: '1', oninput: () => render() });
  const planesText = h('span', { className: 'note' });
  const planesRow = h('div', { className: 'hw-run-row' }, h('label', { htmlFor: 'hw-run-planes' }, 'Planes'), planes, planesText);
  const inputHead = h('label', { htmlFor: 'hw-run-image', className: 'hw-run-head' });
  const settingsBox = h('div', { id: 'hw-run-settings' });
  const leaveOut = h('input', { type: 'number', id: 'hw-run-leave', min: '0', step: 'any', value: '1', oninput: () => render() });
  const labelSel = h('select', { id: 'hw-run-label' });
  const labelBox = h('section', {}, h('label', { htmlFor: 'hw-run-label', className: 'hw-run-head' }, 'Label of the outlines'), labelSel);
  /** what a person's own code gives */
  const asSel = h(
    'select',
    { id: 'hw-run-as', onchange: () => render() },
    h('option', { value: 'shapes' }, 'Shapes that you can keep'),
    h('option', { value: 'layers' }, 'Layers over the image'),
  );
  const asBox = h('section', {}, h('label', { htmlFor: 'hw-run-as', className: 'hw-run-head' }, 'Result'), asSel);
  const layerNote = h(
    'p',
    { className: 'note', id: 'hw-run-aslayer' },
    'It finds many small objects. They come as one annotation, which you keep or remove as a whole.',
  );
  const problem = h('p', { id: 'hw-run-problem', className: 'hw-warn', role: 'status' });
  const go = h('button', { type: 'button', id: 'hw-run-go', className: 'primary', onclick: () => void run() }, 'Run on this view');
  const status = runStatus(() => (aligns() ? d.align.stop() : d.hook()?.stopShapes?.()));
  const resultText = h('div', { role: 'status' });
  const seeBtn = h('button', { type: 'button', id: 'hw-run-see', onclick: () => show('list') }, 'See them in Annotations');
  const resultBox = h('div', { id: 'hw-run-result', hidden: true }, resultText, seeBtn);
  // aligning: two images, nothing to set, and no shapes
  const aligns = () => model?.id === ALIGN;
  const staysSel = h('select', { id: 'hw-run-stays', onchange: () => render() });
  const movesSel = h('select', { id: 'hw-run-moves', onchange: () => render() });
  const alignBox = h(
    'section',
    { id: 'hw-run-align', hidden: true },
    h('label', { htmlFor: 'hw-run-stays', className: 'hw-run-head' }, 'Stays'),
    staysSel,
    h('label', { htmlFor: 'hw-run-moves', className: 'hw-run-head' }, 'Moves'),
    movesSel,
  );
  let alignSig = '';
  const leaveRow = h(
    'div',
    { className: 'hw-run-row' },
    h('label', { htmlFor: 'hw-run-leave' }, 'Leave out'),
    leaveOut,
    h('span', { className: 'note' }, 'mm² and smaller'),
  );
  const settingsAll = h('section', {}, h('h3', {}, 'Settings'), settingsBox, leaveRow);
  const controls = h(
    'div',
    {},
    modelSel,
    warn,
    about,
    codeRow,
    alignBox,
    h('section', { dataset: { shapes: '' } }, inputHead, imageSel, formBox, planesRow),
    asBox,
    settingsAll,
    labelBox,
    layerNote,
    problem,
    h('div', { className: 'runrow' }, go, byId('epbadge')), // the badge: whether a model runs on the graphics card (the shell fills it)
  );
  const none = h('p', { className: 'note', id: 'hw-run-none' });
  // the results that are layers, also those that came with a link or a file
  const layerRows = h('ul', {});
  const layerBox = h(
    'section',
    { id: 'hw-run-layers', hidden: true },
    h('h3', {}, 'Results over the image'),
    layerRows,
    h('p', { className: 'note' }, 'Show, hide, and opacity are in Display. Nobody has checked these results.'),
  );
  const panel = h(
    'section',
    { id: 'hw-run-panel', role: 'tabpanel', 'aria-label': 'Run a model' },
    none,
    controls,
    status.box,
    resultBox,
    layerBox,
  );

  // ---- the drawer with the code
  const text = h('textarea', {
    id: 'hw-code-text',
    spellcheck: false,
    'aria-label': 'Python code',
    autocomplete: 'off',
    oninput: () => {
      d.code.set(text.value);
      render();
    },
  });
  text.setAttribute('autocapitalize', 'off');
  text.setAttribute('autocorrect', 'off');
  const fromText = h('p', { id: 'hw-code-from', className: 'note' });
  const codeGo = h('button', { type: 'button', id: 'hw-code-go', className: 'primary', onclick: () => void run() }, 'Run');
  const closeBtn = h(
    'button',
    {
      type: 'button',
      id: 'hw-code-close',
      title: 'Close (keeps the code)',
      'aria-label': 'Close the code',
      onclick: () => openCode(false),
    },
    '✕',
  );
  const larger = h('button', {
    type: 'button',
    id: 'hw-code-larger',
    onclick: () => {
      wide = wide === 'larger' ? 'open' : 'larger';
      render();
    },
  });
  const copyBtn = h(
    'button',
    { type: 'button', id: 'hw-code-copy', title: 'Puts it in "Python: your code"', onclick: copy },
    'Change this code',
  );
  // the examples of this site, by title: one is taken as the person's code, and shows its result as layers
  const examplesSel = h(
    'select',
    { id: 'hw-code-examples', 'aria-label': 'Examples', onchange: () => void takeExample() },
    h('option', { value: '' }, 'Examples …'),
  );
  let askedExamples = false;
  function askExamples() {
    if (askedExamples) return;
    askedExamples = true;
    d.code.examples().then(
      (list) => examplesSel.append(...list.map((e) => h('option', { value: e.file }, e.title))),
      () => (askedExamples = false), // asked again when the drawer opens again
    );
  }
  async function takeExample() {
    const file = examplesSel.value;
    examplesSel.value = '';
    if (!file || running?.py) return;
    if (d.code.own() && !confirm('This takes the place of the code you have in "Python: your code". Go on?')) return;
    try {
      await d.code.example(file);
    } catch {
      outBox.textContent = 'The example could not be loaded.';
      return;
    }
    asSel.value = 'layers';
    choose(OWN_CODE);
  }
  const outBox = h('pre', { id: 'hw-code-out', tabIndex: 0, 'aria-label': 'Output' });
  const drawer = h(
    'section',
    { id: 'hw-code', 'aria-label': 'Python code' },
    h('div', { className: 'hw-code-bar' }, h('strong', {}, 'Python code'), codeGo, larger, closeBtn),
    examplesSel,
    fromText,
    text,
    copyBtn,
    h('p', { className: 'note' }, 'Output'),
    outBox,
    h(
      'p',
      { className: 'note' },
      'The code runs in this page: it can read and change what the page can, such as your shapes. ' +
        'The page can stand still while it computes, and it cannot be stopped. Closing keeps the code.',
    ),
  );
  drawer.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    openCode(false);
  });
  const python = () => !!model && isPython(model.id);
  const code = () => (model?.id === EXAMPLE ? PYTHON_EXAMPLE : d.code.get());
  function openCode(on: boolean) {
    if (running?.py) return;
    wide = on ? 'open' : '';
    render();
    if (on) text.focus({ preventScroll: true });
    else if (tab === 'run') codeBtn.focus({ preventScroll: true });
  }
  /** the example becomes the person's own code, which is then changed */
  function copy() {
    if (d.code.own() && !confirm('This takes the place of the code you have in "Python: your code". Go on?')) return;
    d.code.set(''); // what is said about the code before goes with it
    d.code.set(PYTHON_EXAMPLE);
    choose(OWN_CODE);
    text.focus({ preventScroll: true });
  }
  function showCode() {
    if (!models.length) wanted = OWN_CODE;
    else choose(OWN_CODE);
    wide = wide || 'open';
    show('run');
  }
  let wanted = '';
  /** the drawer and the settings follow the code */
  function renderCode() {
    const on = python() && tab === 'run' && !d.blind();
    const now = on ? wide : '';
    if (now !== sentWide) d.drawer((sentWide = now) as typeof wide);
    if (now) askExamples();
    examplesSel.disabled = !!running?.py;
    if (!python()) return;
    const src = code();
    if (text.value !== src) text.value = src;
    if (model!.id === OWN_CODE && src !== codeSig) {
      codeSig = src;
      const next = pythonModel(OWN_CODE, src);
      if (JSON.stringify(next.run) !== JSON.stringify(model!.run)) {
        model = next;
        values = Object.fromEntries(
          Object.entries(values).filter(([n, v]) => next.run!.settings!.some((q) => q.name === n && settingFits(q, v))),
        );
        drawSettings();
      }
    }
    const ours = model!.id === EXAMPLE;
    text.readOnly = ours || !!running?.py;
    copyBtn.hidden = !ours;
    copyBtn.disabled = closeBtn.disabled = !!running?.py;
    const from = ours ? '' : shownText(d.code.from(), 120);
    fromText.hidden = !from;
    fromText.textContent = `From ${from}. Read it before you run it: it can read and change what this page can, such as your shapes.`;
    codeText.textContent = `${s(codeLines(src), 'line')}${ours ? ', by this site' : from ? `, from ${from}` : ''}`;
    codeBtn.textContent = wide ? 'Close code' : ours ? 'Read code' : 'Open code';
    codeBtn.setAttribute('aria-expanded', String(!!wide));
    larger.textContent = wide === 'larger' ? 'Smaller' : 'Larger';
  }

  // ---- what a run found, in the first tab
  const rows = h('ul', {});
  const foundHead = h('strong', {});
  const all = (what: string, title: string, id: string, f: () => unknown) =>
    h('button', { type: 'button', id, title, onclick: () => void Promise.resolve(f()).then(() => render()) }, what);
  const foundAll = h(
    'div',
    { className: 'hw-found-all' },
    all('Keep all', 'They become annotations: outlines without a fill', 'hw-found-keep', () => d.hook()?.trace?.keep?.()),
    all('Remove all', 'Run again to get them back', 'hw-found-drop', () => d.hook()?.trace?.discard?.()),
  );
  const found = h(
    'section',
    { id: 'hw-found', 'aria-label': 'Found by a model', hidden: true },
    h('p', {}, foundHead, h('br'), 'Not saved until you keep them.'),
    foundAll,
    rows,
  );
  function renderFound() {
    const t = d.hook()?.trace;
    const list = d.blind() ? [] : (t?.proposals?.() ?? []);
    const sig = JSON.stringify(list);
    if (sig === foundSig) return;
    foundSig = sig;
    found.hidden = !list.length;
    const shapes = list.filter((p) => p.objects === undefined).length;
    foundAll.hidden = !shapes; // the row of a group has the same two buttons
    foundHead.textContent = `${shapes ? s(shapes, 'shape') : list[0]?.name} found by a model`;
    const at = document.activeElement as HTMLElement | null;
    const held = at && rows.contains(at) ? [at.closest('li')?.dataset.id, at.className] : null;
    const top = rows.scrollTop;
    rows.replaceChildren(
      ...list.map((p, i) => {
        const name = p.name ?? `${labelName(p.label)} ${i + 1}`;
        const size = sizeText({ area: p.area, unit: 'mm' });
        const from = p.model ? fromModel(p.model, models) : '';
        const swatch = h('i', { className: 'hw-swatch' });
        swatch.style.background = p.color;
        const notes = [p.holes ? `${s(p.holes, 'hole')} not shown` : '', p.cut ? 'reaches the edge of what was run' : ''].filter(Boolean);
        const act = (cls: string, text: string, what: string, f: () => unknown) =>
          h(
            'button',
            {
              type: 'button',
              className: cls,
              title: what,
              'aria-label': `${what}: ${name}`,
              onclick: () => void Promise.resolve(f()).then(render),
            },
            text,
          );
        const li = h(
          'li',
          { className: p.objects === undefined ? '' : 'hw-found-cells', dataset: { id: p.id } },
          h(
            'button',
            {
              type: 'button',
              className: 'hw-found-go',
              title: [
                p.model ? `${name}, ${from}, in ${size} of the image` : `${name}, plane ${p.plane}, ${size}`,
                ...notes,
                p.model ? 'Go to them' : 'Go to it',
              ].join('. '),
              onclick: () => {
                t?.goToProposal?.(p.id);
                render();
              },
            },
            swatch,
            h('span', {}, name),
            h('span', { className: 'region-meta' }, p.model ? `${from} · in ${size}` : `z ${p.plane} · ${size}`),
          ),
          act('hw-found-keep', 'Keep', 'Keep', () => t?.keep?.([p.id])),
          act('hw-found-drop', '✕', 'Remove', () => t?.discard?.([p.id])),
        );
        if (p.chosen) li.setAttribute('aria-current', 'true');
        return li;
      }),
    );
    rows.scrollTop = top;
    if (held)
      ([...rows.children] as HTMLElement[])
        .find((x) => x.dataset.id === held[0])
        ?.querySelector<HTMLElement>(`.${held[1]}`)
        ?.focus({ preventScroll: true });
    rows.querySelector('li[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }

  let layerSig = '';
  function renderLayers() {
    const hook = d.hook();
    const list = d.blind() ? [] : (hook?.resultLayers?.() ?? []);
    layerBox.hidden = !list.length;
    layerBox.inert = !!running;
    const sig = JSON.stringify(list);
    if (sig === layerSig) return;
    layerSig = sig;
    layerRows.replaceChildren(
      ...list.map((l) => {
        const name = shownText(l.name, 100).replace(/^(py: |allineate )/, '');
        const act = (text: string, title: string, f: () => unknown) =>
          h(
            'button',
            { type: 'button', title, 'aria-label': `${text}: ${name}`, onclick: () => void Promise.resolve(f()).then(render) },
            text,
          );
        return h(
          'li',
          {},
          h('span', { title: name }, name),
          l.id ? act('Run again', 'Computes it again, with the settings that it was made with', () => hook?.approveRuns?.([l.id!])) : null,
          act('Remove', 'Takes this result off the image', () => hook?.removeResult?.(l.name)),
        );
      }),
    );
  }

  // ---- a model's own controls
  const input = (): RunInput => model!.run!.inputs[0]!;
  function settingRow(q: RunSetting): HTMLElement {
    const id = `hw-run-set-${q.name}`;
    const label = h('label', { htmlFor: id }, q.label);
    if (q.type === 'boolean') {
      const e = h('input', { type: 'checkbox', id, checked: !!q.default, onchange: () => take(e.checked) });
      return h('div', { className: 'hw-run-row' }, label, e);
    }
    if (q.type === 'choice') {
      const e = h('select', { id, onchange: () => take(e.value) }, ...(q.choices ?? []).map((c) => h('option', { value: c }, c)));
      e.value = String(q.default);
      return h('div', { className: 'hw-run-row' }, label, e);
    }
    const [lo, hi] = q.range ?? [0, 1];
    const step = q.type === 'integer' ? '1' : 'any';
    const e = h('input', {
      type: 'number',
      id,
      min: String(lo),
      max: String(hi),
      step,
      value: String(q.default),
      oninput: () => take(typed(e)),
    });
    return h('div', { className: 'hw-run-row' }, label, e, h('span', { className: 'note' }, `${lo} to ${hi}${q.unit ? ` ${q.unit}` : ''}`));
    function take(v: unknown) {
      values[q.name] = v;
      render();
    }
  }
  /** the result is a layer, not shapes */
  const asLayer = () => (python() ? model!.id === OWN_CODE && asSel.value === 'layers' : !!model && givesLayer(model));
  function drawSettings() {
    // a layer is computed again from what its link says, and a link has no place for other settings of a model
    const list = givesLayer(model!) ? [] : (model!.run!.settings ?? []);
    settingsBox.replaceChildren(...list.map(settingRow));
    for (const q of list) {
      const e = settingsBox.querySelector<HTMLInputElement>(`#hw-run-set-${CSS.escape(q.name)}`);
      if (e && Object.hasOwn(values, q.name) && e.type === 'number') e.value = String(values[q.name]);
    }
  }
  function choose(id: string): void {
    model = models.find((m) => m.id === id) ?? models[0] ?? null;
    if (model?.id === OWN_CODE) model = pythonModel(OWN_CODE, (codeSig = d.code.get()));
    outBox.textContent = '';
    values = {};
    result = null;
    labelSig = '';
    if (!model) return render();
    modelSel.value = model.id;
    alignBox.hidden = !aligns();
    for (const e of controls.querySelectorAll<HTMLElement>('[data-shapes]')) e.hidden = aligns();
    warn.textContent = python() ? 'Check every result.' : aligns() ? 'Look whether it fits before you keep it.' : warnText(model);
    about.hidden = python();
    codeRow.hidden = !python();
    aboutText.replaceChildren(
      ...(aligns() ? ALIGN_ABOUT : [model.label, `Learned from: ${model.training_data}`, `License: ${model.licence}`, ...model.limits]).map(
        (t) => h('p', {}, t),
      ),
    );
    const i = input();
    inputHead.textContent = i.label;
    form = i.forms[0]!;
    formBox.replaceChildren(
      ...FORMS.map(([f, name, what]) => {
        const can = i.forms.includes(f);
        const title = can ? what : `${what}: not with this model`;
        return h('button', { type: 'button', title, disabled: !can, dataset: { form: f }, onclick: () => ((form = f), render()) }, name);
      }),
    );
    if (i.planes) {
      [planes.min, planes.max] = [String(i.planes[0]), String(i.planes[1])];
      planes.value = String(i.planes[0]);
    }
    formBox.hidden = python();
    drawSettings();
    render();
  }
  const choice = (): RunChoice & { model: string } => {
    const image = images.find((i) => i.layer === imageSel.value);
    const i = input();
    const stains = i.stains ?? model!.input.stains;
    return {
      model: model!.id,
      inputs: image
        ? [
            {
              name: i.name,
              layer: image.layer,
              form,
              ...(form !== 'shown' ? { planes: typed(planes) } : {}),
              ...(image.stain && stains.length ? { stain: image.stain } : {}),
            },
          ]
        : [],
      settings: { ...values },
    };
  };
  const labelNow = (): RunLabel | undefined => labels[+labelSel.value];
  /** why it cannot run now, or '' */
  const closed = () => (document.body.dataset.hwStart ? 'No image is open.' : '');
  function why(): string {
    if (closed()) return closed();
    if (aligns())
      return (
        d.align.images().software ||
        (staysSel.value === movesSel.value ? 'Choose two different images.' : '') ||
        (d.plane() === null ? 'It aligns images in the xy plane. Show that plane to run it.' : '')
      );
    if (!images.length) return asking ? 'Looking at the images …' : NONE;
    if (d.plane() === null) return `${python() ? 'Python' : 'A model'} reads the xy plane. Show that plane to run it.`;
    const out = python()
      ? [
          ...(code().trim() ? [] : ['There is no code to run.']),
          ...pythonSettings(code()).problems,
          ...(model!.run!.settings ?? [])
            .filter((q) => Object.hasOwn(values, q.name) && !settingFits(q, values[q.name]))
            .map((q) => `${q.label}: a number from ${q.range![0]} to ${q.range![1]}.`),
        ]
      : runProblems(model!, choice(), { layers: images.map((i) => i.layer), dims: 0 });
    if (!asLayer() && !(typed(leaveOut) >= 0)) out.push('Leave out: a number from 0 up.');
    return out.join(' ');
  }
  async function run() {
    if (aligns()) return void align();
    const hook = d.hook();
    const spec = labelNow();
    if (!hook?.runShapes || !hook.runShapesPython || !model || running || !spec || d.blind() || why()) return render();
    if (python() && hook.trace?.info?.().drawing) {
      result = { error: 'Finish the shape that you draw first (Enter), or cancel it (Esc).' };
      return render();
    }
    running = { py: python() };
    ranAt = d.at();
    result = null;
    news = false;
    const own = running;
    const py = own.py;
    outBox.textContent = '';
    status.start(
      py
        ? 'The page can stand still while the code computes. You can move the image. Shapes, tools, planes, other images and Save wait until it ends.'
        : 'You can go on drawing, and move the image.',
      !py,
    );
    render(); // from here on the page waits, if it is Python
    status.box.scrollIntoView({ block: 'nearest' });
    const onProgress = (p: RunStep) => {
      if (running !== own) return;
      Object.assign(own, { done: undefined, total: undefined, text: undefined }, p);
      status.set(own);
      renderMark();
    };
    try {
      await start(hook, spec, own, py, onProgress);
    } finally {
      const seconds = status.end();
      if (running === own) running = null; // another image was opened: the run went with it
      const r = result as RunResult | null;
      if (r?.found !== undefined || r?.layers) r!.seconds = seconds;
      render();
    }
  }
  async function align() {
    if (running || d.blind() || why()) return render();
    const own = (running = { py: false });
    ranAt = d.at();
    [result, news] = [null, false];
    status.start('You can move the image.', true);
    render();
    const r = await d.align
      .run(+staysSel.value, +movesSel.value, (p) => {
        if (running !== own) return;
        status.set(p);
        Object.assign(own, { done: undefined, total: undefined }, p);
        renderMark();
      })
      .catch((e: unknown): RunResult => ({ error: String((e as Error)?.message ?? e) }));
    status.end();
    if (running !== own) return;
    running = null;
    ranAt = d.at(); // the two may have been opened on each other for it
    result = r;
    news = tab !== 'run' && !r.stopped;
    render();
  }
  function renderAlign() {
    const at = d.align.images();
    const sig = JSON.stringify(at);
    if (sig === alignSig) return;
    alignSig = sig;
    const first = d.align.first();
    for (const [s, k] of [
      [staysSel, first.stays],
      [movesSel, first.moves],
    ] as const) {
      // prettier-ignore
      s.replaceChildren(...at.images.map((q) => h('option', { value: String(q.key) }, shownText(q.name, 80))));
      s.disabled = !at.images.length;
      s.value = String(k);
    }
  }
  async function start(hook: RunHook, spec: RunLabel, own: typeof running, py: boolean, onProgress: (p: RunStep) => void) {
    const src = code();
    if (py) {
      // Python can hold the page for good: what is not saved is in the browser first, and what is on screen now is drawn
      const safe = await d.keepWork().catch(() => false);
      if (!safe && !confirm('This browser could not keep what you have not saved. If the code does not end, it is lost. Run anyway?')) {
        return;
      }
      await new Promise((ok) => {
        requestAnimationFrame(() => setTimeout(ok, 0));
        setTimeout(ok, 200); // a page that is not on screen draws nothing
      });
      if (running !== own) return;
    }
    const job = py
      ? hook.runShapesPython!(
          src,
          { layer: imageSel.value, settings: { ...values }, result: asLayer() ? 'layers' : 'shapes' },
          { spec, leaveOut: typed(leaveOut), onProgress },
        )
      : hook.runShapes!(choice(), { spec, leaveOut: typed(leaveOut), onProgress });
    const r = await job.catch((e: unknown): RunResult => ({ error: String((e as Error)?.message ?? e) }));
    if (py && r.code_sha256) d.keepCode(r.code_sha256, src);
    if (running !== own) return; // another image was opened: the run went with it
    result = r;
    news = tab !== 'run' && !r.stopped;
    if (py) outBox.textContent = r.out?.trim() || (r.error ? r.error : 'The code printed nothing.');
    outBox.classList.toggle('hw-warn', py && !!r.error);
    if (py && r.error && r.out) wide = wide || 'open'; // where the code stopped is in its output
  }

  // ---- what is on screen
  function show(t: Tab) {
    tab = t;
    if (t === 'run') news = false;
    d.shown(t);
    render();
  }
  function askImages(hook: RunHook) {
    if (asking || !hook.shapeInputs) return;
    asking = true;
    hook
      .shapeInputs()
      .catch(() => [])
      .then((list) => {
        asking = false;
        if (hook !== d.hook()) return;
        const sig = JSON.stringify(list.map((i) => [i.layer, i.stain]));
        images = list;
        if (sig === imageSig) return;
        imageSig = sig;
        const was = imageSel.value;
        imageSel.replaceChildren(...list.map((i) => h('option', { value: i.layer }, inputName(i))));
        imageSel.value = (list.find((i) => i.layer === was) ?? list.find((i) => i.shown) ?? list[0])?.layer ?? '';
        render();
      });
  }
  function renderLabels() {
    const next = runLabels(model!, d.labels());
    const sig = JSON.stringify(next);
    if (sig === labelSig) return;
    const was = labelSig ? labelNow() : undefined;
    labelSig = sig;
    labels = next;
    labelSel.replaceChildren(...next.map((l, i) => h('option', { value: String(i) }, labelName(l.label))));
    const same = was ? next.findIndex((l) => JSON.stringify(l) === JSON.stringify(was)) : 0;
    labelSel.value = String(Math.max(0, same));
  }
  function renderMark() {
    const part = running && partDone(running);
    mark.hidden = !running && !news;
    mark.textContent = running ? (part === null ? '…' : `${Math.round(100 * part)} %`) : result?.error ? '!' : 'done';
  }
  function render(): void {
    const hook = d.hook() ?? null;
    if (hook !== hookIn) {
      // a new viewer: what ran there is gone
      hookIn = hook;
      [running, result, news, images, imageSig] = [null, null, false, [], ''];
      imageSel.replaceChildren();
    }
    if (result && !running && ranAt !== d.at()) [result, news] = [null, false]; // another slab: what was said is about the one before
    if (!models.length && hook?.ready) {
      models = [...(hook.shapeModels?.() ?? []), ALIGN_MODEL, pythonModel(EXAMPLE, PYTHON_EXAMPLE), pythonModel(OWN_CODE, '')];
      modelSel.replaceChildren(...models.map((m) => h('option', { value: m.id }, modelName(m))));
      return choose(wanted || (d.align.images().shown === 'on' ? ALIGN : models[0]!.id));
    }
    buttons.forEach((b, i) => {
      const on = (i === 0) === (tab === 'list');
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    renderMark();
    d.busy(!!running?.py);
    renderFound();
    renderCode();
    if (tab !== 'run') return;
    renderLayers();
    if (hook?.ready) askImages(hook);
    const blind = d.blind();
    none.textContent = blind ? BLIND : model ? '' : closed() || 'The image is loading …';
    none.hidden = !none.textContent;
    controls.hidden = !model || blind;
    controls.inert = !!running?.py;
    resultBox.hidden = !result || !!running || blind;
    if (!model) return;
    if (aligns()) renderAlign();
    else renderLabels();
    go.textContent = aligns() ? 'Align' : 'Run on this view';
    asBox.hidden = model.id !== OWN_CODE;
    layerNote.hidden = !givesLayer(model);
    leaveRow.hidden = asLayer();
    labelBox.hidden = asLayer() || aligns();
    settingsAll.hidden = aligns() || (asLayer() && !settingsBox.children.length);
    for (const b of formBox.children) b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.form === form));
    planesRow.hidden = form === 'shown' || !input().planes;
    const at = d.plane();
    if (!planesRow.hidden) planesText.textContent = at === null ? '' : `in all, around plane ${at}`;
    for (const q of model.run!.settings ?? []) {
      const e = settingsBox.querySelector(`#hw-run-set-${CSS.escape(q.name)}`);
      e?.setAttribute('aria-invalid', String(Object.hasOwn(values, q.name) && !settingFits(q, values[q.name])));
    }
    const no = why();
    problem.textContent = no;
    problem.hidden = !no;
    go.disabled = codeGo.disabled = !!running || !!no;
    if (result) {
      const lines = resultLines(result);
      const sig = lines.join('\n');
      if (resultText.dataset.text !== sig) {
        resultText.dataset.text = sig;
        resultText.replaceChildren(...lines.map((t, i) => h('p', { className: i ? 'note' : '' }, t)));
      }
      resultText.classList.toggle('hw-warn', !!result.error);
      seeBtn.hidden = aligns() || (!!result.layers && !result.group) || !d.hook()?.trace?.proposals?.().length;
    }
  }
  return {
    tabs,
    panel,
    found,
    drawer,
    showCode,
    get tab() {
      return tab;
    },
    show,
    render,
  };
}
