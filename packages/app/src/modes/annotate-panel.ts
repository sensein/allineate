// The right panel of Annotate (docs/design/UI-MODES.md): only the annotations. The list is grouped by label, one plain row for each
// shape, and the selected shape has a box under the list. Built with createElement and textContent only: labels, names and authors can
// come from links and files. What a shape is stays in packages/app/site/trace-ui.js; this file shows it and passes on what the person does.
import { inOrder, labelKey as key } from '../../../annotate/src/labels.js';
import { shownText } from '../../../annotate/src/project.js';
import { NEW } from '../../../annotate/src/trace.js';
import { icon, labelName, type Region } from './annotate-bars.js';
import { historyBox } from './history-panel.js';
import { h } from './dom.js';

export interface Label {
  text: string;
  source?: string;
  list?: string;
  term?: string;
  class?: number;
}
/** a shape as `regions()` of packages/app/site/trace-ui.js gives it */
export interface PanelRegion extends Region {
  label: Label;
  /** typed by a person for this one shape */
  name?: string;
  /** its number within its label, given when it was drawn */
  number?: number;
  cls: number;
  /** the list of its label set */
  task: string;
  /** in a merged file (#453): whose labels it is one of, '' for those that the merge computed */
  of?: string;
  kind: string;
  mode: string;
  /** the planes of the image that it fills, first and last */
  planes: [number, number];
  here: boolean;
  drawnHere: boolean;
  saved: boolean;
  /** it came with a file */
  loaded?: boolean;
  author?: string;
  /** a model found it, and a person kept it (#450) */
  run?: boolean;
  /** when it was drawn (ISO time), as stored; a file may not say it */
  created?: string;
  area?: number;
  length?: number;
  unit?: 'mm' | 'px';
}
/** many small objects as one entry (#681), as `groups()` of packages/app/site/trace-ui.js gives them */
export interface PanelCells {
  id: string;
  /** "Nuclei: 1,234" */
  name: string;
  n: number;
  /** the source of its provenance record, and the model when one found them */
  source: string;
  model?: string;
  /** mm2 of the image that the model looked at */
  area?: number;
  planes?: [number, number];
  here: boolean;
  hidden: boolean;
  saved: boolean;
  loaded?: boolean;
}
/** where a group is from and where it lies: short for the row, and in full */
export function cellsFacts(g: PanelCells, from: string): { short: string; full: string } {
  const who = g.model ? from : g.source === 'human' ? 'marked by a person' : 'from a file';
  const size = g.area === undefined ? '' : `in ${sizeText({ area: g.area, unit: 'mm' })}`;
  const [a, b] = g.planes ?? [];
  const where = a === undefined ? '' : a === b ? `plane ${a}` : `planes ${a} to ${b}`;
  const full = [
    who,
    size && `${size} of the image`,
    where,
    g.model ? 'found by software, kept as a whole' : '',
    g.loaded ? 'from a file' : '',
  ];
  return { short: [who, size].filter(Boolean).join(' · '), full: [...new Set(full.filter(Boolean))].join(', ') };
}
const labelKey = (l: Label): string => key(l as Parameters<typeof key>[0]);
export type Filter = 'all' | 'here' | 'new' | 'open';

/**
 * The name of each shape: its own, or its label with its number. One that has none yet (a file being read) is counted in the order given.
 * Two people can each have a Cortex 1, as when one opens the file of the other: those say whose they are, and shapes that nothing else
 * tells apart say which came with the file. Names that nobody shares stay short.
 */
export function nameShapes(regions: readonly PanelRegion[]): Map<string, string> {
  const n = new Map<string, number>();
  const out = new Map<string, string>();
  for (const r of regions) {
    const k = labelKey(r.label);
    n.set(k, (n.get(k) ?? 0) + 1);
    out.set(r.id, r.name ?? `${labelName(r.label)} ${r.number ?? n.get(k)}`);
  }
  const same = new Map<string, PanelRegion[]>();
  for (const r of regions) if (!r.name) same.set(out.get(r.id)!, [...(same.get(out.get(r.id)!) ?? []), r]);
  const by = (r: PanelRegion) => (r.author && r.author !== 'anonymous' ? shownText(r.author) : '');
  for (const [name, l] of same) {
    if (l.length < 2) continue;
    const people = new Set(l.map(by)).size > 1;
    for (const r of l) {
      const whose = people ? by(r) || 'no name' : r.loaded && l.some((q) => !q.loaded) ? 'from the file' : '';
      if (whose) out.set(r.id, `${name} · ${whose}`);
    }
  }
  return out;
}

export interface Group {
  key: string;
  label: Label;
  color: string;
  /** the number key that makes it current */
  digit: string | null;
  current: boolean;
  /** every shape with this label is hidden */
  hidden: boolean;
  /** all its shapes, whatever the filter leaves */
  ids: string[];
  rows: PanelRegion[];
}
export interface GroupInput {
  regions: readonly PanelRegion[];
  current: Label;
  /** labels that the person added in this tab: they stay without shapes */
  added: readonly Label[];
  /** the labels of the label set, in the order of their number keys */
  classes: readonly Label[];
  filter: Filter;
  query: string;
  /** the color of a label that no shape gives one */
  colorOf: (l: Label) => string;
}
/** in a merged file (#453): whose labels the shape is one of, in words. NEW is nobody's name */
const whose = (r: PanelRegion): string => (r.of === NEW ? 'after the merge' : r.of ? shownText(r.of) : '');
/** the list: labels of the label set first, then the others as they came. A label without shapes is there when it is current or was added */
export function groupShapes(o: GroupInput): Group[] {
  const names = nameShapes(o.regions);
  const by = new Map<string, Group>();
  const digits = new Map(o.classes.slice(0, 9).map((l, i) => [labelKey(l), String(i + 1)]));
  const group = (l: Label): Group => {
    const key = labelKey(l);
    let g = by.get(key);
    if (!g) {
      g = { key, label: l, color: o.colorOf(l), digit: null, current: key === labelKey(o.current), hidden: false, ids: [], rows: [] };
      by.set(key, g);
    }
    return g;
  };
  const q = o.query.trim().toLowerCase();
  const hit = (r: PanelRegion) =>
    (o.filter === 'all' || (o.filter === 'here' ? r.here : o.filter === 'open' ? !!r.open : !r.saved)) &&
    (!q ||
      `${names.get(r.id)} ${labelName(r.label)} ${r.label.term ?? ''} ${r.on ?? `${r.plane} ${planeShort(r)}`} ${whose(r)}`
        .toLowerCase()
        .includes(q));
  // one pass over the shapes: a file can have thousands of them, each with a label of its own
  for (const r of o.regions) {
    const g = group(r.label);
    if (!g.ids.length) [g.color, g.hidden] = [r.color, true];
    g.ids.push(r.id);
    if (!r.hidden) g.hidden = false;
    if (hit(r)) g.rows.push(r);
  }
  for (const l of [...o.added, o.current]) group(l);
  const places = new Map(o.classes.map((l, i) => [labelKey(l), i]));
  const place = (g: Group) => places.get(g.key) ?? places.size;
  const all = [...by.values()].sort((a, b) => place(a) - place(b)); // sort is stable: labels outside the set keep their order
  let next = digits.size;
  for (const g of all) g.digit = digits.get(g.key) ?? (next < 9 ? String(++next) : null);
  return q || o.filter !== 'all' ? all.filter((g) => g.rows.length) : all;
}

const nice = (v: number): string => (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v >= 0.01 ? v.toFixed(2) : v.toPrecision(2));
/** 13.4 mm², 850 µm², 2.1 mm, 4200 px² */
export function sizeText(r: Pick<PanelRegion, 'area' | 'length' | 'unit'>): string {
  const [v, p] = r.area !== undefined ? [r.area, '²'] : [r.length, ''];
  if (v === undefined || !Number.isFinite(v)) return '';
  if (r.unit === 'px') return `${Math.round(v)} px${p}`;
  const um = p ? v * 1e6 : v * 1e3;
  return (p ? v < 0.01 : v < 1) ? `${um >= 10 ? Math.round(um) : nice(um)} µm${p}` : `${nice(v)} mm${p}`;
}
/** a shape that is still being filled says no `fill` yet; a cut-out without its fill cuts nothing */
const fills = (r: PanelRegion): boolean => !!(r.fill || r.filling);
export const kindText = (r: PanelRegion): string =>
  fills(r) ? (r.mode === 'subtract' ? 'cuts out' : 'filled') : r.closed ? 'closed outline' : 'open line';
export const iconOf = (r: PanelRegion): string => (fills(r) ? 'full' : r.closed ? 'shut' : 'open');
/** plane 1181, or plane x 340 of a cut; with the planes that it fills when it is thick, or these alone */
export function planeText(r: PanelRegion): string {
  if (r.on) return `on the ${r.on}`;
  const [a, b] = r.planes;
  const axis = r.axis === 'z' ? '' : `${r.axis} `;
  if (rangeOnly(r)) return `planes ${axis}${a} to ${b}`;
  return `plane ${axis}${r.plane}${b - a > 6 ? ` (fills ${a} to ${b})` : ''}`;
}
/** a thick shape from a link or a file: nobody knows on which of its planes it was drawn, so no single one is named */
const rangeOnly = (r: PanelRegion): boolean => !r.drawnHere && r.planes[1] > r.planes[0];
/** "z 1181" in the list; "z 1120–1151" when only the planes that it fills are known */
export const planeShort = (r: PanelRegion): string => `${r.axis} ${rangeOnly(r) ? r.planes.join('–') : r.plane}`;
/**
 * what is known of a shape, in two short lines. Who drew it is said as it is stored: a name in a file is not checked. It is cut when it
 * is long, and its invisible characters are shown, so that it cannot turn around the words after it, such as "from a file"
 */
export function factLines(r: PanelRegion, stain: string): [string, string] {
  const by = r.drawnHere ? 'by you' : r.author && r.author !== 'anonymous' ? `by ${shownText(r.author)}` : 'no name given';
  const who = r.run ? `found by a model, ${by.startsWith('by') ? `kept ${by}` : by}` : by;
  const from = !r.loaded
    ? ''
    : r.of === undefined
      ? 'from a file'
      : r.of === NEW
        ? `drawn ${whose(r)}`
        : r.of
          ? `from the labels of ${whose(r)}`
          : 'made by the merge';
  return [
    [kindText(r), r.on ? `drawn on the ${r.on}` : planeText(r), r.on ? '' : stain, sizeText(r)].filter(Boolean).join(' · '),
    [r.label.term && shownText(r.label.term), who, from, r.edited_by ? `edited by ${shownText(r.edited_by)}` : '']
      .filter(Boolean)
      .join(' · '),
  ];
}

/** "3 comments, 1 open" */
export const talkText = (r: Pick<PanelRegion, 'comments' | 'open'>): string =>
  `${r.comments} comment${r.comments === 1 ? '' : 's'}, ${r.open ? `${r.open} open` : 'all resolved'}`;

export interface PanelDeps {
  regions(): PanelRegion[] | null;
  /** the groups of many small objects, each one row */
  cells?(): PanelCells[];
  /** the model of a group, in words */
  fromModel?(id: string): string;
  goCells?(g: PanelCells): void;
  /** how many shapes, as last saved, wait for the person's approval of their layer, after a reload (#531) */
  waiting?(): number;
  current(): Label;
  classes(): Label[];
  classColor(l: Label): string;
  stain(r: PanelRegion): string;
  /** the shape whose box is open; null: none */
  selected(): string | null;
  /** make a label the one that is drawn next */
  choose(l: Label): void;
  go(r: PanelRegion): void;
  /** what else the box of the selected shape holds: its points, and how far Simplify may go */
  more: HTMLElement;
  close(): void;
  edit(id: string, op: Record<string, unknown>): Promise<unknown>;
  hide(ids: string[], on: boolean): void;
  showOnly(ids: string[] | null): void;
  /** the shape whose box is on screen now; null: none */
  shown?(id: string | null): void;
}
export interface AnnotatePanel {
  list: HTMLElement;
  box: HTMLElement;
  /** draw what changed; `force` also when nothing seems to have */
  render(force?: boolean): void;
  /** the label of a number key, or null */
  labelForKey(key: string): Label | null;
  /** a label the person chose or typed: it stays in the list, also without shapes */
  add(l: Label): void;
  colorOf(l: Label): string;
  /** delete a shape; the page says so, with Undo */
  remove(id: string): Promise<void>;
  /** can the person delete it in the list now? Not when the list is closed, filtered or behind something else */
  removable(id: string): boolean;
  /** the name of a shape, as the list has it */
  nameOf(id: string): string | undefined;
  /** the names of all shapes, by id */
  names(): Map<string, string>;
  dispose(): void;
}

export function annotatePanel(d: PanelDeps, addButton: HTMLElement): AnnotatePanel {
  let filter: Filter = 'all';
  let query = '';
  let sig = '';
  let boxSig = '';
  let chosen = '';
  let groups: Group[] = [];
  let known: Set<string> | null = null; // shapes seen before: a new one flashes once
  const added: Label[] = [];

  const find = h('input', {
    type: 'search',
    id: 'regions-filter',
    autocomplete: 'off',
    spellcheck: false,
    placeholder: 'Find',
    'aria-label': 'Find an annotation by name, label or plane',
    oninput: () => {
      query = find.value;
      render();
    },
  });
  const filters = h('div', { id: 'regions-show', role: 'group', 'aria-label': 'Which annotations' });
  const FILTERS: [Filter, string][] = [
    ['all', 'All'],
    ['here', 'This plane'],
    ['new', 'Not saved'],
    ['open', ''],
  ];
  const buttons = FILTERS.map(([k, text]) =>
    h(
      'button',
      {
        type: 'button',
        dataset: { show: k },
        onclick: () => {
          filter = k;
          render();
        },
      },
      text,
    ),
  );
  filters.append(...buttons);
  const ul = h('ul', { id: 'regions-list', 'aria-label': 'Annotations by label' });
  const empty = h('p', { id: 'regions-count', className: 'note', role: 'status' });
  const list = h('section', { id: 'regionspanel' }, h('header', {}, h('h2', {}, 'Annotations'), find, addButton), filters, ul, empty);
  const inBox = h('div', { className: 'hw-shape-in' });
  // `more` always stays in the page: the shell writes into it
  const box = h('section', { id: 'hw-shape', 'aria-label': 'The selected shape', hidden: true }, inBox, d.more);

  const colorOf = (l: Label): string => groups.find((g) => g.key === labelKey(l))?.color ?? d.classColor(l);
  const eye = (off: boolean, what: string, title: string, click: (alt: boolean) => void) => {
    const b = h(
      'button',
      {
        type: 'button',
        className: 'region-shown',
        title,
        'aria-label': `Show ${what}`,
        'aria-pressed': String(!off),
        onclick: (e: MouseEvent) => click(e.altKey),
      },
      icon(off ? 'eyeoff' : 'eye'),
    );
    return b;
  };
  const lineOf = (id: string) => [...ul.children].find((x) => (x as HTMLElement).dataset.id === id) as HTMLElement | undefined;
  const allNames = () => nameShapes(inOrder(d.regions() ?? []));
  const nameOf = (id: string) => allNames().get(id);
  // the next row moves up under the pointer: a second click of a double click must not delete that one too
  let removing = false;
  let removed = 0;
  async function remove(id: string) {
    if (removing || Date.now() - removed < 500) return;
    removing = true;
    const li = lineOf(id);
    const beside = [li?.nextElementSibling, li?.previousElementSibling].map((x) => (x as HTMLElement | null | undefined)?.dataset.id);
    const next = li?.contains(document.activeElement) ? beside.find((x) => x) : undefined;
    try {
      await d.edit(id, { op: 'remove', called: nameOf(id) }); // a group too
    } catch {
      return; // the page says what went wrong (packages/app/site/trace-ui.js)
    } finally {
      removing = false;
      removed = Date.now();
    }
    render(true);
    // the keyboard goes to the row beside it, not to its trash: Enter once more must not delete that one
    if (next && document.activeElement === document.body)
      lineOf(next)?.querySelector<HTMLElement>('.region-go')?.focus({ preventScroll: true });
  }
  /** the rows on screen and what they were drawn from: with thousands of shapes, a click must not draw them all again */
  let drawn = new Map<string, { from: string; li: HTMLLIElement }>();
  /** `rows`: for each row its key, what it is drawn from, and how to draw it */
  function drawRows(rows: { key: string; from: string; draw: () => HTMLLIElement }[]) {
    const next = new Map<string, { from: string; li: HTMLLIElement }>();
    for (const r of rows) {
      const old = drawn.get(r.key);
      next.set(r.key, old?.from === r.from ? old : { from: r.from, li: r.draw() });
    }
    for (const [k, old] of drawn) if (next.get(k) !== old) old.li.remove();
    drawn = next;
    let at = ul.firstElementChild;
    for (const { li } of next.values()) {
      if (li === at) at = at.nextElementSibling;
      else ul.insertBefore(li, at); // a row that stays is not taken out: it keeps the keyboard, and its place on the screen
    }
  }
  function headOf(g: Group): HTMLLIElement {
    const name = labelName(g.label);
    const li = h('li', { className: 'region-group', dataset: { label: g.key, hidden: g.hidden ? '1' : '0' } });
    if (g.current) li.dataset.current = '1';
    const swatch = h('i', { className: 'hw-swatch' });
    swatch.style.background = g.color;
    const pick = h(
      'button',
      {
        type: 'button',
        className: 'region-head',
        title: g.current ? 'What you draw next gets this label' : `Draw with this label next${g.digit ? ` (${g.digit})` : ''}`,
        'aria-pressed': String(g.current),
        onclick: () => {
          d.choose(g.label);
          render(true);
        },
      },
      swatch,
      h('span', { className: 'region-label' }, name),
      g.current ? h('span', { className: 'region-next' }, 'draws next') : null,
      g.digit ? h('kbd', {}, g.digit) : null,
    );
    li.append(pick);
    if (g.ids.length)
      li.append(
        eye(g.hidden, name, 'Hide or show. With Alt: only this one', (alt) => {
          if (alt) d.showOnly(g.ids);
          else d.hide(g.ids, !g.hidden);
        }),
      );
    return li;
  }
  function rowOf(r: PanelRegion, name: string, fresh: boolean): HTMLLIElement {
    const stain = d.stain(r);
    const li = h('li', { dataset: { id: r.id, hidden: r.hidden ? '1' : '0' } });
    if (r.chosen) li.setAttribute('aria-current', 'true');
    if (r.filling) li.dataset.filling = '1';
    if (fresh) {
      li.classList.add('new');
      li.addEventListener('animationend', () => li.classList.remove('new')); // the row stays, and must not flash again
    }
    const kind = icon(iconOf(r));
    kind.style.color = r.color;
    const full = [whose(r), kindText(r), r.on ? `drawn on the ${r.on}` : planeText(r), r.on ? '' : stain];
    const go = h(
      'button',
      {
        type: 'button',
        className: 'region-go',
        title: `${shownText(name)}: ${full.filter(Boolean).join(', ')}. Go to it`,
        onclick: () => d.go(r),
      },
      kind,
      h('span', { className: 'region-label' }, name),
    );
    if (r.comments) {
      const said = h('span', {
        className: `region-talk${r.open ? ' open' : ''}`,
        role: 'img',
        title: talkText(r),
        'aria-label': talkText(r),
      });
      said.append(icon('bub'), String(r.comments));
      go.append(said);
    }
    if (!r.saved) go.append(h('i', { className: 'region-saved', role: 'img', title: 'Not saved yet', 'aria-label': 'Not saved yet' }));
    // short, as the names on the dashed outlines, so that the name has room; the title has it all
    const facts = [whose(r), r.on || planeShort(r), r.filling ? 'filling …' : r.on ? '' : stain].filter(Boolean).join(' · ');
    go.append(h('span', { className: 'region-meta' }, facts));
    const shown = eye(r.hidden, name, 'Hide or show in this view (H). Files keep it', () => d.hide([r.id], !r.hidden));
    const kept = r.keeps?.includes('delete') ? (r.fixed ?? '') : '';
    const what = `Delete ${shownText(name)}`;
    const del = h(
      'button',
      { type: 'button', className: 'region-del', title: kept || what, 'aria-label': what, onclick: () => void remove(r.id) },
      icon('trash'),
    );
    go.disabled = shown.disabled = !!r.filling;
    del.disabled = !!r.filling || !!kept;
    li.append(go, shown, del);
    return li;
  }
  function cellsRow(g: PanelCells, fresh: boolean): HTMLLIElement {
    const facts = cellsFacts(g, g.model ? (d.fromModel?.(g.model) ?? g.model) : '');
    const li = h('li', { className: 'region-cells', dataset: { id: g.id, hidden: g.hidden ? '1' : '0' } });
    if (fresh) {
      li.classList.add('new');
      li.addEventListener('animationend', () => li.classList.remove('new'));
    }
    const go = h(
      'button',
      { type: 'button', className: 'region-go', title: `${g.name}: ${facts.full}. Go to them`, onclick: () => d.goCells?.(g) },
      icon('dots'),
      h('span', { className: 'region-label' }, g.name),
    );
    if (!g.saved) go.append(h('i', { className: 'region-saved', role: 'img', title: 'Not saved yet', 'aria-label': 'Not saved yet' }));
    go.append(h('span', { className: 'region-meta' }, facts.short));
    const what = `Delete ${g.name}`;
    li.append(
      go,
      eye(g.hidden, g.name, 'Hide or show in this view. Files keep them', () => d.hide([g.id], !g.hidden)),
      h(
        'button',
        { type: 'button', className: 'region-del', title: what, 'aria-label': what, onclick: () => void remove(g.id) },
        icon('trash'),
      ),
    );
    return li;
  }
  /** what the person has typed into the name and not finished is kept, also when the box is for another shape next */
  function commitName() {
    const at = document.activeElement;
    if (at instanceof HTMLInputElement && at.id === 'hw-name' && box.contains(at)) at.blur();
  }
  function renderBox(all: PanelRegion[], names: Map<string, string>) {
    const id = d.selected();
    const r = (id && all.find((x) => x.id === id && !x.filling)) || null;
    if (!r) {
      if (!box.hidden) commitName();
      box.hidden = true;
      boxSig = '';
      inBox.replaceChildren();
      return;
    }
    const name = names.get(r.id)!;
    const stain = d.stain(r);
    const others = all.some((x) => x.id !== r.id && !x.hidden);
    // the labels to choose from: those of the list, those of its label set, and its own
    const labels = new Map<string, Label>();
    for (const l of [...groups.map((g) => g.label), ...d.classes(), r.label])
      if (l.source !== 'list' || l.list === r.task) labels.set(labelKey(l), l);
    const now = JSON.stringify([{ ...r, here: 0, chosen: 0, comments: 0, open: 0 }, name, stain, others, [...labels.keys()]]);
    if (now === boxSig) return;
    const at = document.activeElement;
    const typing = at instanceof HTMLInputElement && at.id === 'hw-name' && box.contains(at);
    // drawn again when the name is done, or the page's question is answered: the keyboard goes back to the name then
    if ((typing || document.querySelector('dialog[open]')) && box.dataset.id === r.id) return;
    if (typing) commitName();
    const held = box.dataset.id === r.id && at && box.contains(at) ? at.id : '';
    boxSig = now;
    box.dataset.id = r.id;
    const edit = (op: Record<string, unknown>) => {
      // the box is drawn again also when nothing changed: a name that was cleared is the one after the label again. When it failed
      // the page says what went wrong, and the box shows what is
      const after = () => {
        boxSig = '';
        render(true);
      };
      d.edit(r.id, op).then(after, after);
    };
    const input = h('input', {
      type: 'text',
      id: 'hw-name',
      value: name,
      maxLength: 256,
      autocomplete: 'off',
      spellcheck: false,
      'aria-label': 'Name',
      title: 'The name of this shape. Leave it empty to name it after its label',
    });
    let last = name; // what the page has of this box: a name that is taken again changes nothing
    const done = () => {
      const v = input.value.trim();
      if (v === last) {
        boxSig = '';
        return;
      }
      last = v;
      edit({ op: 'name', name: v || null });
    };
    input.addEventListener('blur', done);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      if (e.key === 'Escape') input.value = last;
      e.stopPropagation();
      input.blur();
      render(true);
    });
    const select = h('select', { id: 'hw-shape-label', 'aria-label': 'Label', title: 'The label of this shape' });
    const keys = [...labels.keys()];
    for (const k of keys) select.append(h('option', { value: k }, labelName(labels.get(k)!)));
    select.value = labelKey(r.label);
    select.addEventListener('change', () => edit({ op: 'label', label: labels.get(select.value) }));
    const color = h('input', {
      type: 'color',
      id: 'hw-shape-color',
      value: r.color,
      'aria-label': `Color of ${labelName(r.label)}`,
      title: 'Color of the label, for all its shapes',
    });
    color.addEventListener('change', () => edit({ op: 'color', color: color.value }));
    // a shape loaded from a file keeps what its file needs (packages/app/site/trace-ui.js `held`): the panel says why
    if (r.fixed && r.keeps?.includes('class')) {
      select.disabled = true;
      select.title = r.fixed;
    }
    const [what, who] = factLines(r, stain);
    const hist = historyBox(r.history);
    inBox.replaceChildren(
      h(
        'div',
        { className: 'hw-line' },
        input,
        h('button', { type: 'button', id: 'hw-shape-close', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => d.close() }, '✕'),
      ),
      h('div', { className: 'hw-line' }, select, color),
      h('p', { id: 'hw-facts' }, what, h('br'), `${who} · `, r.saved ? 'saved' : h('span', { className: 'hw-warn' }, 'not saved')),
      h('p', { id: 'hw-fixed', hidden: !r.fixed }, r.fixed ?? ''),
      ...(hist ? [hist] : []),
      h(
        'div',
        { className: 'hw-line' },
        h(
          'button',
          { type: 'button', id: 'hw-shape-hide', title: 'In this view (H)', onclick: () => d.hide([r.id], !r.hidden) },
          r.hidden ? 'Show' : 'Hide',
        ),
        h(
          'button',
          {
            type: 'button',
            id: 'hw-shape-only',
            title: others ? 'Hide all others' : 'Show all shapes again',
            onclick: () => d.showOnly(others ? [r.id] : null),
          },
          others ? 'Only this' : 'Show all',
        ),
      ),
    );
    box.hidden = false;
    if (held) document.getElementById(held)?.focus({ preventScroll: true });
  }
  function render(force = false) {
    const found = d.regions(); // null: no view yet, or another one is being opened
    if (!found) known = null;
    const all = inOrder(found ?? []);
    const names = nameShapes(all);
    const shown = groupShapes({
      regions: all,
      current: d.current(),
      added,
      classes: d.classes(),
      filter,
      query,
      colorOf: d.classColor,
    });
    const cells = (found && d.cells?.()) || [];
    const q = query.trim().toLowerCase();
    const seen = cells.filter(
      (g) =>
        (filter === 'all' || (filter === 'here' ? g.here : filter === 'new' && !g.saved)) &&
        (!q || `${g.name} ${g.model ? (d.fromModel?.(g.model) ?? g.model) : ''}`.toLowerCase().includes(q)),
    );
    const total = all.length + cells.length;
    const unsaved = [...all, ...cells].filter((r) => !r.saved).length;
    const shapeLines = shown.flatMap((g) => [
      { key: `label ${g.key}`, from: JSON.stringify([g.label, g.color, g.digit, g.current, g.hidden, g.ids]), draw: () => headOf(g) },
      ...g.rows.map((r) => {
        const name = names.get(r.id)!;
        return {
          key: `shape ${r.id}`,
          from: JSON.stringify([{ ...r, here: 0 }, name, d.stain(r)]),
          draw: () => rowOf(r, name, r.id === fresh),
        };
      }),
    ]);
    const lines = [
      // above the labels: under one of them, it would look like one of its shapes
      ...seen.map((g) => ({ key: `cells ${g.id}`, from: JSON.stringify({ ...g, here: 0 }), draw: () => cellsRow(g, g.id === fresh) })),
      ...shapeLines,
    ];
    const waits = d.waiting?.() ?? 0;
    const now = [...lines.map((l) => l.from), total, unsaved, filter, waits].join('\n');
    let fresh = ''; // one that was just drawn, not many of a link or a file
    if (force || now !== sig) {
      sig = now;
      // the labels of the whole list, for the keys and the colors, whatever the filter leaves
      groups =
        filter === 'all' && !query.trim()
          ? shown
          : groupShapes({
              regions: all,
              current: d.current(),
              added,
              classes: d.classes(),
              filter: 'all',
              query: '',
              colorOf: d.classColor,
            });
      buttons.forEach((b, i) => {
        const [k, text] = FILTERS[i]!;
        b.setAttribute('aria-pressed', String(filter === k));
        if (k === 'open') {
          // only where people talk: it is not there for those who never do
          const open = all.filter((r) => r.open).length;
          b.hidden = filter !== k && !all.some((r) => r.comments);
          b.title = 'Only shapes with open comments';
          b.setAttribute('aria-label', `With open comments: ${open}`);
          b.replaceChildren(icon('bub'), String(open));
          return;
        }
        const n = k === 'all' ? total : k === 'new' ? unsaved : 0;
        b.textContent = n || k === 'all' ? `${text} ${n}` : text;
      });
      const at = document.activeElement as HTMLElement | null;
      const li = at && ul.contains(at) ? at.closest('li') : null;
      const held = li ? { id: li.dataset.id, label: li.dataset.label, cls: at!.classList[0]! } : null; // the control that has the keyboard keeps it
      const news = known ? [...all, ...cells].filter((r) => !known!.has(r.id)) : [];
      if (news.length === 1) fresh = news[0]!.id;
      const top = ul.scrollTop;
      drawRows(lines);
      ul.scrollTop = top;
      if (held && !ul.contains(document.activeElement)) {
        const same = [...ul.children].find((x) => {
          const s = (x as HTMLElement).dataset;
          return held.id ? s.id === held.id : s.label === held.label;
        });
        same?.querySelector<HTMLElement>(`.${held.cls}`)?.focus({ preventScroll: true });
      }
      empty.textContent = !total
        ? waits
          ? `${waits} shape${waits === 1 ? '' : 's'} wait${waits === 1 ? 's' : ''} for your approval in the bar above.`
          : 'Nothing here yet. Pick Freehand or Polygon and draw on the image.'
        : seen.length || shown.some((g) => g.rows.length)
          ? ''
          : 'Nothing here.';
      if (found) known = new Set([...all, ...cells].map((r) => r.id));
      const id = all.find((r) => r.chosen)?.id ?? '';
      if (id !== chosen) {
        chosen = id;
        keepSeen();
      }
    }
    renderBox(all, names);
    d.shown?.(box.hidden ? null : box.dataset.id!);
  }
  const keepSeen = () => ul.querySelector('li[aria-current]')?.scrollIntoView({ block: 'nearest' });
  const resized = new ResizeObserver(keepSeen); // the marked row stays on screen when the list gets lower
  resized.observe(ul);

  return {
    list,
    box,
    render,
    labelForKey: (key) => groups.find((g) => g.digit === key)?.label ?? d.classes()[+key - 1] ?? null,
    add(l) {
      if (!added.some((x) => labelKey(x) === labelKey(l))) added.push(l);
      render(true);
    },
    colorOf,
    remove,
    removable: (id) => !!lineOf(id)?.offsetParent,
    nameOf,
    names: allNames,
    dispose: () => resized.disconnect(),
  };
}
