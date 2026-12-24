// The row above a slab that says which images stand in which view (view-set.ts, issue #306), in the app page. createElement and textContent
// only. Built into demo/view-sets.js. The names, menus and arrows on each view are drawn in the Neuroglancer page (set-views.ts).
import { h, isTyping } from '../modes/dom.js';
import { MAX_VIEWS } from './arrangement.js';
import { openMenu, type MenuRow } from './popup.js';
import type { SetViewsApi } from './set-views.js';
import {
  ALL,
  defaultSets,
  setName,
  stainRole,
  viewText,
  type Has,
  type Role,
  type SetId,
  type SetLayout,
  type ViewSet,
} from './view-set.js';

export { mriFor } from './slab-mri.js';
export { photoFor } from './slab-photo.js';
export { slabBeside } from './slab-near.js';
export { COMPARE_GONE, isResultLayer, isTraceLayer } from '../modes/state.js';
export { fitTo, isNear, readViewSet, resultsAgain } from './view-set.js';

export interface SetBarOptions {
  bar: HTMLElement;
  /** what the slab on screen has, and the stain it was opened with; null: no slab, or a mode without sets */
  has(): (Has & { first: string }) | null;
  views(): SetViewsApi | null;
  /** all sets in a row (Explore), or behind one button (Annotate) */
  wide(): boolean;
  /** a person picked a set; null: one view, with the channels as they are set */
  pick(set: ViewSet | null): void;
  /** one more view with another sample */
  near(role: Role): void;
}
const CHANNELS = 'Channels';
const TIPS: Record<SetId | '', string> = {
  '': 'One view, with the channels as they are set',
  flip: 'One view: step through the stains with F',
  stains: 'Each stain in a view, and all of them combined',
  mri: 'The MRI of the same brain, cut in the plane of the slab, and the photo of the section, beside the stains',
  samples: 'This sample and the next one of the list',
  results: 'What each model found, and your labels, side by side over the same image',
};
/** below this width the sets stand behind one button */
const ROOM = 760;

export function installSetBar(o: SetBarOptions) {
  const doc = o.bar.ownerDocument;
  let text = '';
  let drawn = '';
  const api = () => {
    const v = o.views();
    return v?.on ? v : null;
  };
  const choose = (id: SetId | '') => {
    text = '';
    const has = o.has();
    o.pick((has && defaultSets(has, has.first).find((s) => s.set === id)) || null);
  };
  const button = (label: string, id: string, title: string, onclick: (e: Event) => void) =>
    h('button', { type: 'button', id, title, onclick }, label);
  function layoutMenu(at: HTMLElement): void {
    const v = api();
    if (!v) return;
    const now = v.info().set?.layout ?? 'auto';
    const row = (id: SetLayout, name: string, note = ''): MenuRow => ({ text: name, note, on: now === id, onclick: () => v.setLayout(id) });
    const { linked } = v.info();
    openMenu(at, 'Layout', [
      row('auto', 'Automatic', 'largest images'),
      row('row', 'Side by side'),
      row('column', 'One above the other'),
      row('single', 'One at a time', 'F steps'),
      // in Annotate they always do: tools, models and the plane bar work at one place
      ...(o.wide() ? [{ text: 'Views move together', on: linked, note: linked ? 'on' : 'off', onclick: () => v.setLinked(!linked) }] : []),
    ]);
  }
  function addMenu(at: HTMLElement, has: Has): void {
    openMenu(at, 'New view with', [
      ...has.stains.map((s) => ({ text: s, onclick: () => api()?.add([stainRole(s)]) })),
      ...(has.stains.length > 1 ? [{ text: 'All stains combined', onclick: () => api()?.add([ALL]) }] : []),
      ...(has.others ?? []).map((k) => ({ text: viewText([k]), onclick: () => api()?.add([k]) })),
      ...(has.near ?? []).map((k) => ({ text: viewText([k]).replace(/^./, (c) => c.toUpperCase()), onclick: () => o.near(k) })),
    ]);
  }
  function refresh(): void {
    const has = o.has();
    const offered = has ? defaultSets(has) : [];
    const i = api()?.info();
    const set = i?.set ?? null;
    const now = set?.set ?? '';
    o.bar.hidden = !offered.length && !text;
    const wide = o.wide() && (o.bar.parentElement?.clientWidth ?? 0) > ROOM;
    const key = JSON.stringify([offered.map((s) => s.set), now, !!set?.changed, set?.views.length, text, wide, has?.stains, has?.others]);
    if (key === drawn) return;
    drawn = key;
    const ids: (SetId | '')[] = offered.length ? ['', ...offered.map((s) => s.set)] : [];
    const name = (id: SetId | '') => (id ? setName(id, has) : CHANNELS);
    const sets = wide
      ? h(
          'span',
          { className: 'vs-seg', role: 'group', 'aria-label': 'Views' },
          ...ids.map((id) => {
            const b = button(name(id), `set-${id || 'channels'}`, TIPS[id], () => choose(id));
            b.setAttribute('aria-pressed', String(id === now));
            return b;
          }),
        )
      : button(`Views: ${name(now)} ▾`, 'set-menu', '', (e) =>
          openMenu(
            e.currentTarget as HTMLElement,
            'Views',
            ids.map((id) => ({ text: name(id), on: id === now, onclick: () => choose(id) })),
          ),
        );
    const add = button('+ View', 'set-add', 'One more view', (e) => has && addMenu(e.currentTarget as HTMLElement, has));
    add.disabled = (set?.views.length ?? 0) >= MAX_VIEWS;
    if (add.disabled) add.title = 'Four views at most';
    o.bar.replaceChildren(
      ...(ids.length ? [sets] : []),
      ...(set?.changed
        ? [h('span', { className: 'vs-changed' }, 'changed'), button(`Back to ${name(now)}`, 'set-back', '', () => choose(now))]
        : []),
      ...(set ? [button('Layout ▾', 'set-layout', '', (e) => layoutMenu(e.currentTarget as HTMLElement)), add] : []),
      h('span', { id: 'set-note', role: 'status' }, text),
      ...(text ? [button('OK', 'set-ok', 'Hide this note', () => say(''))] : []),
    );
  }
  /** F and Shift+F step, Enter enlarges, Escape goes back; also bound inside the Neuroglancer page */
  function onKey(e: KeyboardEvent): void {
    const v = api();
    const t = e.target as HTMLElement | null;
    if (!v || e.ctrlKey || e.metaKey || e.altKey || doc.querySelector('dialog[open]')) return;
    if (isTyping(t) && !/^(checkbox|radio|range)$/.test((t as HTMLInputElement).type)) return;
    const { single, seen } = v.info();
    if (e.key.toLowerCase() === 'f') {
      if (!e.repeat) void v.flip(e.shiftKey ? -1 : 1);
    } else if (o.wide() && e.key === 'Enter' && !t?.closest('button, a, input, select, summary') && single !== 'room')
      v.enlarge(single ? null : (v.info().set?.active ?? seen[0]!)); // in Annotate, Enter and Escape belong to the shapes
    else if (o.wide() && e.key === 'Escape' && single === 'enlarged') v.enlarge(null);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function say(t: string): void {
    text = t;
    refresh();
  }
  doc.addEventListener('keydown', onKey, true);
  doc.defaultView!.addEventListener('resize', refresh);
  refresh();
  return { refresh, onKey, say };
}
