// Run in Annotate (issue #450): the second tab of the column on the right. A person picks a model, the image it reads and its settings, and
// goes on drawing while it runs. The controls are drawn from what the registry entry declares (`run`, packages/models/src/registry.ts), not
// written for each model. What a run finds is only proposed: the shapes stand in the first tab until the person keeps or removes them
// (demo/trace-ui.js `proposals`). Built with createElement and textContent only: names of layers can come from links and files.
import { labelKey as key } from '../../../annotate/src/labels.js';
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
import { h } from './dom.js';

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
  found?: number;
  /** more than are taken at once: the largest are */
  more?: number;
  small?: number;
  holes?: number;
  plane?: number;
  partial?: { used: number; tiles: number } | null;
  error?: string;
  stopped?: boolean;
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
}
/** what demo/ng-hook.js gives */
export interface RunHook {
  ready?: boolean;
  shapeModels?(): RunModel[];
  shapeInputs?(): Promise<ImageInput[]>;
  runShapes?(
    choice: RunChoice & { model: string },
    o: { spec: RunLabel; leaveOut: number; onProgress(p: { done: number; total: number }): void },
  ): Promise<RunResult>;
  stopShapes?(): unknown;
  trace?: {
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
}
export type Tab = 'list' | 'run';
export interface RunPanel {
  tabs: HTMLElement;
  panel: HTMLElement;
  /** what software found, above the list of annotations */
  found: HTMLElement;
  readonly tab: Tab;
  show(tab: Tab): void;
  render(): void;
}

/** "Tissue: 3-D U-Net draft": what stands in brackets is on the model's card */
export const modelName = (m: Pick<RunModel, 'label'>): string => m.label.replace(/ \(.*$/, '');
/** what a person must know before they use it */
export function warnText(m: Pick<RunModel, 'status' | 'training_data'>): string {
  const rules = /no human labels/i.test(m.training_data) ? ' It learned from labels made by rules, not by people.' : '';
  return `${m.status === 'experimental' ? 'Experimental.' : ''}${rules} Check every result.`.trim();
}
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
  if (r.stopped) return ['Stopped. Nothing was added.'];
  if (r.error) return [r.error];
  const out = [r.found ? `${s(r.found, 'shape')} found on plane ${r.plane}.` : `Nothing found on plane ${r.plane}.`];
  if (r.more) out.push(`${r.more} more were left out. These are the largest.`);
  if (r.small) out.push(`${s(r.small, 'smaller piece')} left out.`);
  if (r.holes) out.push(`An outline cannot have holes: ${s(r.holes, 'hole')} not shown.`);
  if (r.partial) out.push(`Only part of the view was run: ${r.partial.used} of ${r.partial.tiles} tiles. Zoom in, then run again.`);
  return out;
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
  let running: { done: number; total: number } | null = null;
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
  const planes = h('input', { type: 'number', id: 'hw-run-planes', step: '1', oninput: () => render() });
  const planesText = h('span', { className: 'note' });
  const planesRow = h('div', { className: 'hw-run-row' }, h('label', { htmlFor: 'hw-run-planes' }, 'Planes'), planes, planesText);
  const inputHead = h('label', { htmlFor: 'hw-run-image', className: 'hw-run-head' });
  const settingsBox = h('div', { id: 'hw-run-settings' });
  const leaveOut = h('input', { type: 'number', id: 'hw-run-leave', min: '0', step: 'any', value: '1', oninput: () => render() });
  const labelSel = h('select', { id: 'hw-run-label' });
  const problem = h('p', { id: 'hw-run-problem', className: 'hw-warn', role: 'status' });
  const go = h('button', { type: 'button', id: 'hw-run-go', className: 'primary', onclick: () => void run() }, 'Run on this view');
  const bar = h('progress', { id: 'hw-run-bar', 'aria-label': 'Progress' });
  const barText = h('span', {});
  const stop = h('button', { type: 'button', id: 'hw-run-stop', onclick: () => d.hook()?.stopShapes?.() }, 'Stop');
  const progress = h(
    'div',
    { id: 'hw-run-progress', hidden: true },
    bar,
    h('div', { className: 'hw-run-row' }, barText, stop),
    h('p', { className: 'note' }, 'You can go on drawing, and move the image.'),
  );
  const resultText = h('div', { role: 'status' });
  const seeBtn = h('button', { type: 'button', id: 'hw-run-see', onclick: () => show('list') }, 'See them in Annotations');
  const resultBox = h('div', { id: 'hw-run-result', hidden: true }, resultText, seeBtn);
  const controls = h(
    'div',
    {},
    modelSel,
    warn,
    about,
    h('section', {}, inputHead, imageSel, formBox, planesRow),
    h(
      'section',
      {},
      h('h3', {}, 'Settings'),
      settingsBox,
      h(
        'div',
        { className: 'hw-run-row' },
        h('label', { htmlFor: 'hw-run-leave' }, 'Leave out'),
        leaveOut,
        h('span', { className: 'note' }, 'mm² and smaller'),
      ),
    ),
    h('section', {}, h('label', { htmlFor: 'hw-run-label', className: 'hw-run-head' }, 'Label of the outlines'), labelSel),
    problem,
    go,
  );
  const none = h('p', { className: 'note', id: 'hw-run-none' });
  const panel = h('section', { id: 'hw-run-panel', role: 'tabpanel', 'aria-label': 'Run a model' }, none, controls, progress, resultBox);

  // ---- what a run found, in the first tab
  const rows = h('ul', {});
  const foundHead = h('strong', {});
  const all = (what: string, title: string, id: string, f: () => unknown) =>
    h('button', { type: 'button', id, title, onclick: () => void Promise.resolve(f()).then(() => render()) }, what);
  const found = h(
    'section',
    { id: 'hw-found', 'aria-label': 'Found by a model', hidden: true },
    h('p', {}, foundHead, h('br'), 'Not saved until you keep them.'),
    h(
      'div',
      { className: 'hw-found-all' },
      all('Keep all', 'They become annotations: outlines without a fill', 'hw-found-keep', () => d.hook()?.trace?.keep?.()),
      all('Remove all', 'Run again to get them back', 'hw-found-drop', () => d.hook()?.trace?.discard?.()),
    ),
    rows,
  );
  function renderFound() {
    const t = d.hook()?.trace;
    const list = d.blind() ? [] : (t?.proposals?.() ?? []);
    const sig = JSON.stringify(list);
    if (sig === foundSig) return;
    foundSig = sig;
    found.hidden = !list.length;
    foundHead.textContent = `${s(list.length, 'shape')} found by a model`;
    const at = document.activeElement as HTMLElement | null;
    const held = at && rows.contains(at) ? [at.closest('li')?.dataset.id, at.className] : null;
    const top = rows.scrollTop;
    rows.replaceChildren(
      ...list.map((p, i) => {
        const name = `${labelName(p.label)} ${i + 1}`;
        const size = sizeText({ area: p.area, unit: 'mm' });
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
          { dataset: { id: p.id } },
          h(
            'button',
            {
              type: 'button',
              className: 'hw-found-go',
              title: [`${name}, plane ${p.plane}, ${size}`, ...notes, 'Go to it'].join('. '),
              onclick: () => {
                t?.goToProposal?.(p.id);
                render();
              },
            },
            swatch,
            h('span', {}, name),
            h('span', { className: 'region-meta' }, `z ${p.plane} · ${size}`),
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
  function choose(id: string): void {
    model = models.find((m) => m.id === id) ?? models[0] ?? null;
    values = {};
    result = null;
    labelSig = '';
    if (!model) return render();
    modelSel.value = model.id;
    warn.textContent = warnText(model);
    aboutText.replaceChildren(
      ...[model.label, `Learned from: ${model.training_data}`, `License: ${model.licence}`, ...model.limits].map((t) => h('p', {}, t)),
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
    settingsBox.replaceChildren(...(model.run!.settings ?? []).map(settingRow));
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
  function why(): string {
    if (!images.length) return asking ? 'Looking at the images …' : NONE;
    if (d.plane() === null) return 'A model reads the xy plane. Show that plane to run it.';
    const out = runProblems(model!, choice(), { layers: images.map((i) => i.layer), dims: 0 });
    if (!(typed(leaveOut) >= 0)) out.push('Leave out: a number from 0 up.');
    return out.join(' ');
  }
  async function run() {
    const hook = d.hook();
    const spec = labelNow();
    if (!hook?.runShapes || !model || running || !spec || d.blind() || why()) return render();
    running = { done: 0, total: 0 };
    ranAt = d.at();
    result = null;
    news = false;
    render();
    const own = running;
    const r = await hook
      .runShapes(choice(), {
        spec,
        leaveOut: typed(leaveOut),
        onProgress: (p) => {
          Object.assign(own, p);
          if (running === own) render();
        },
      })
      .catch((e: unknown): RunResult => ({ error: String((e as Error)?.message ?? e) }));
    if (running !== own) return; // another image was opened: the run went with it
    running = null;
    result = r;
    news = tab !== 'run' && !r.stopped;
    render();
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
      models = hook.shapeModels?.() ?? [];
      modelSel.replaceChildren(...models.map((m) => h('option', { value: m.id }, modelName(m))));
      if (models.length) return choose(models[0]!.id);
    }
    buttons.forEach((b, i) => {
      const on = (i === 0) === (tab === 'list');
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    const part = running?.total ? Math.round((100 * running.done) / running.total) : null;
    mark.hidden = !running && !news;
    mark.textContent = running ? (part === null ? '…' : `${part} %`) : result?.error ? '!' : 'done';
    renderFound();
    if (tab !== 'run') return;
    if (hook?.ready) askImages(hook);
    const blind = d.blind();
    const closed = document.body.dataset.hwStart ? 'No image is open.' : 'The image is loading …';
    none.textContent = blind ? BLIND : model ? '' : hook?.ready ? 'No model for outlines is in the list.' : closed;
    none.hidden = !none.textContent;
    controls.hidden = !model || blind;
    progress.hidden = !running;
    resultBox.hidden = !result || !!running || blind;
    if (!model) return;
    renderLabels();
    for (const b of formBox.children) b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.form === form));
    planesRow.hidden = form === 'shown' || !input().planes;
    const at = d.plane();
    planesText.textContent = at === null ? '' : `in all, around plane ${at}`;
    for (const q of model.run!.settings ?? []) {
      const e = settingsBox.querySelector(`#hw-run-set-${CSS.escape(q.name)}`);
      e?.setAttribute('aria-invalid', String(Object.hasOwn(values, q.name) && !settingFits(q, values[q.name])));
    }
    const no = why();
    problem.textContent = no;
    problem.hidden = !no;
    go.disabled = !!running || !!no;
    if (running) {
      if (running.total) {
        bar.max = running.total;
        bar.value = running.done;
      } else bar.removeAttribute('value');
      barText.textContent = running.total ? `Part ${Math.min(running.done + 1, running.total)} of ${running.total}` : 'Loading the model …';
    }
    if (result) {
      const lines = resultLines(result);
      const sig = lines.join('\n');
      if (resultText.dataset.text !== sig) {
        resultText.dataset.text = sig;
        resultText.replaceChildren(...lines.map((t, i) => h('p', { className: i ? 'note' : '' }, t)));
      }
      resultText.classList.toggle('hw-warn', !!result.error);
      seeBtn.hidden = !d.hook()?.trace?.proposals?.().length;
    }
  }
  return {
    tabs,
    panel,
    found,
    get tab() {
      return tab;
    },
    show,
    render,
  };
}
