// The row above a slab that says which images stand in which view (view-set.ts, issue #306), in the app page. createElement and textContent
// only. Built into packages/app/site/view-sets.js. The names, menus and arrows on each view are drawn in the Neuroglancer page (set-views.ts).
import { h, isTyping } from '../modes/dom.js';
import { MAX_VIEWS } from './arrangement.js';
import { openMenu, type MenuRow } from './popup.js';
import type { SetViewsApi } from './set-views.js';
import {
  ALL,
  choicesOf,
  defaultSets,
  nextImage,
  imageRole,
  setName,
  SET_NAMES,
  stainRole,
  noPicture,
  pressed,
  stainsIn,
  isImage,
  viewText,
  type Has,
  type Role,
  type SetId,
  type SetLayout,
  type ViewSet,
} from './view-set.js';

export { mriFor, pieceOf } from './slab-mri.js';
export { photoFor } from './slab-photo.js';
export { imageBeside, imagesOf, neighborBeside, neighborOf, sameTissue } from './section-images.js';
export { slabBeside } from './slab-near.js';
export { installStackChip } from './stack-chip.js';
export { isResultLayer, isTraceLayer } from '../modes/state.js';
export { fitTo, inColors, isNear, onImages, readViewSet, resultOver, resultsAgain } from './view-set.js';
export { readLooks } from './picture-look.js';

export interface SetBarOptions {
  bar: HTMLElement;
  /** what the slab on screen has, and the stain it was opened with; null: no slab, or a mode without sets */
  has(): (Has & { first: string }) | null;
  views(): SetViewsApi | null;
  /** all sets in a row (Explore), or behind one button (Annotate) */
  wide(): boolean;
  /** the stains on screen while no set is on */
  shown(): string[];
  /** a person picked a set; null: one view, with the channels as they are set */
  pick(set: ViewSet | null): void;
  /** one more view with another sample */
  near(role: Role): void;
  /** the map of all pieces beside the views; null: there is none now. `opens`: there is one, and it comes with the views beside the reference */
  gallery?: () => (() => void) | null;
  map?: { on(): boolean | null; press(on?: boolean): void; opens?(): boolean };
}
const CHANNELS = 'Channels';
const TIPS: Record<SetId | '', string> = {
  '': 'One view, with the channels as they are set',
  flip: 'One view: step through the stains with F',
  stains: 'Each stain in a view, and all of them combined',
  mri: 'The MRI of the same brain, cut in the plane of the slab, and the photo of the section, beside the stains, with a map of all slabs',
  samples: 'This sample and the next one of the list',
  results: 'What each model found, and your labels, side by side over the same image',
};
const IMAGE_TIPS: Partial<Record<SetId | '', string>> = {
  flip: 'One view: step through the images with F',
  stains: 'Each of these images in a view',
};
const referenceTip = (name: string, piece = 'slab') =>
  `${name}, not of this brain, cut in the plane of the ${piece}, beside the image, with a map of all ${piece}s`;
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
  const lacks = (b: HTMLElement) => {
    b.className = 'vs-no';
    b.setAttribute('aria-disabled', 'true');
    return b;
  };
  function layoutRows(): MenuRow[] {
    const v = api();
    if (!v) return [];
    const now = v.info().set?.layout ?? 'auto';
    const row = (id: SetLayout, name: string, note = ''): MenuRow => ({ text: name, note, on: now === id, onclick: () => v.setLayout(id) });
    const { linked } = v.info();
    return [
      row('auto', 'Automatic', 'largest images'),
      row('row', 'Side by side'),
      row('column', 'One above the other'),
      row('single', 'One at a time', 'F steps'),
      // in Annotate they always do: tools, models and the plane bar work at one place
      ...(o.wide() ? [{ text: 'Views move together', on: linked, note: linked ? 'on' : 'off', onclick: () => v.setLinked(!linked) }] : []),
    ];
  }
  const addRows = (has: Has): MenuRow[] => [
    ...(has.images ?? has.stains).map((s) => ({ text: s, onclick: () => api()?.add([imageRole(has, s)]) })),
    ...(has.stains.length > 1 ? [{ text: 'All stains combined', onclick: () => api()?.add([ALL]) }] : []),
    ...(has.others ?? [])
      .filter((k) => !isImage(k))
      .map((k) => ({
        text: k === 'mri' && has.reference ? has.reference : viewText([k]),
        onclick: () => api()?.add([k]),
      })),
    ...(has.near ?? []).map((k) => ({ text: viewText([k]).replace(/^./, (c) => c.toUpperCase()), onclick: () => o.near(k) })),
  ];
  const headed = (head: string, rows: MenuRow[]): MenuRow[] => rows.map((r, i) => (i ? r : { ...r, head }));
  /** what the buttons on the image are about */
  interface Buttons {
    all: string[];
    on: string[];
    tips?: Record<string, string>;
    /** each is on or off by itself; else a press shows that one in place of the other */
    each?: true;
  }
  /**
   * The images one can step through where one view shows them, and those that are on screen. Where images of a section stand side by side:
   * all that can stand there. Null: other views, or one stain only.
   */
  function stains(): Buttons | null {
    const has = o.has();
    const set = api()?.info().set;
    const each = choicesOf(has, set ?? null);
    if (each)
      return {
        all: each.map((c) => c.name),
        on: each.filter((c) => set!.views.some((v) => v.show.includes(c.role))).map((c) => c.name),
        tips: Object.fromEntries(each.map((c) => [c.name, c.tip ?? ''])),
        each: true,
      };
    if (!has || (set && set.views.length > 1)) return null;
    if (has.images) {
      const show = set?.views[0]!.show ?? [stainRole(has.first)];
      return {
        all: [...has.images],
        on: has.images.filter((s) => show.includes(imageRole(has, s))),
        ...(has.tips ? { tips: has.tips } : {}),
      };
    }
    return { all: [...has.stains], on: set ? stainsIn(set.views[0]!.show, has) : o.shown().filter((s) => has.stains.includes(s)) };
  }
  /** puts one stain on screen, in the one view; side by side, the view of an image comes or goes */
  function showStain(stain: string): void {
    const v = api();
    const has = o.has();
    const set = v?.info().set ?? null;
    const each = choicesOf(has, set);
    const one = each?.find((c) => c.name === stain);
    if (v && set && one) {
      const to = pressed(each!, set, one.role);
      if ('off' in to) for (const i of to.off) v.remove(i);
      else if ('at' in to) v.add([one.role], to.at);
      return say('no' in to ? to.no : '');
    }
    if (v && has) void v.show(v.info().set!.active, [imageRole(has, stain)]);
    else if (has) o.pick(defaultSets(has, stain).find((s) => s.set === 'flip') ?? null);
  }
  function refresh(): void {
    const has = o.has();
    const offered = has ? defaultSets(has) : [];
    const i = api()?.info();
    const set = i?.set ?? null;
    const now = set?.set ?? '';
    // the button stays where the slab has no MRI, and says why
    const no = offered.some((s) => s.set === 'mri') ? '' : noPicture(has);
    const gallery = o.gallery?.();
    o.bar.hidden = !offered.length && !text && !no && !gallery;
    const wide = o.wide() && (o.bar.closest('main')?.clientWidth ?? 0) > ROOM;
    const key = JSON.stringify([
      offered.map((s) => s.set),
      now,
      !!set?.changed,
      set?.views.length,
      text,
      wide,
      has?.stains,
      has?.images,
      has?.others,
      no,
      !!gallery,
      o.map?.on(),
      o.map?.opens?.(),
    ]);
    if (key === drawn) return;
    drawn = key;
    const ids: (SetId | '')[] = offered.length || no ? ['', ...offered.map((s) => s.set)] : [];
    const name = (id: SetId | '') => (id ? setName(id, has) : CHANNELS);
    const sets = wide
      ? h(
          'span',
          { className: 'vs-seg', role: 'group', 'aria-label': 'Views' },
          ...ids.map((id) => {
            const b = button(
              name(id),
              `set-${id || 'channels'}`,
              id === 'mri' && has?.reference ? referenceTip(has.reference, has.piece) : (has?.images && IMAGE_TIPS[id]) || TIPS[id],
              () => choose(id),
            );
            b.setAttribute('aria-pressed', String(id === now));
            return b;
          }),
          ...(no ? [lacks(button(has?.reference ?? SET_NAMES.mri, 'set-no-mri', no, () => say(no)))] : []),
        )
      : button(`Views: ${name(now)}${set?.changed ? ' *' : ''} ▾`, 'set-menu', '', (e) =>
          openMenu(e.currentTarget as HTMLElement, 'Views', [
            ...ids.map((id) => ({ text: name(id), on: id === now, onclick: () => choose(id) })),
            ...(no
              ? [{ text: has?.reference ?? SET_NAMES.mri, note: `not for this ${has?.piece ?? 'slab'}: why`, onclick: () => say(no) }]
              : []),
            ...(set && has && set.views.length < MAX_VIEWS ? headed('Add a view', addRows(has)) : []),
            ...(set && set.views.length > 1 ? headed('Layout', layoutRows()) : []),
            ...(set?.changed ? headed('Changed', [{ text: `Back to ${name(now)}`, onclick: () => choose(now) }]) : []),
          ]),
        );
    const add = button(
      '+ View',
      'set-add',
      'One more view',
      (e) => has && openMenu(e.currentTarget as HTMLElement, 'New view with', addRows(has)),
    );
    add.disabled = (set?.views.length ?? 0) >= MAX_VIEWS;
    if (add.disabled) add.title = 'Four views at most';
    /** a changed view must not move the images: the place of these two is kept while nothing is changed, so the row stays as high as it is */
    const changed = () => {
      if (set?.changed)
        return [h('span', { className: 'vs-changed' }, 'changed'), button('Back', 'set-back', `Back to ${name(now)}`, () => choose(now))];
      return ['span', 'button'].map((t, i) => h(t as 'span', { className: 'vs-kept', ariaHidden: 'true' }, ['changed', 'Back'][i]!));
    };
    const mapButton = () => {
      const on = o.map?.on() ?? null;
      const piece = has?.piece ?? 'slab';
      // before the reference is shown, and by its long name, only for sections: the row of a slab has no room to spare
      const early = wide && !!has?.reference;
      if (on === null && !(early && offered.some((s) => s.set === 'mri') && o.map?.opens?.())) return [];
      const beside = on === null ? `, beside the ${has?.reference?.toLowerCase() ?? 'MRI'}` : '';
      const b = button(early ? `Map of ${piece}s` : 'Map', 'set-map', `A map of all ${piece}s, to choose another one${beside}`, () => {
        if (on === null) choose('mri');
        o.map!.press(on === null ? true : undefined);
      });
      b.setAttribute('aria-pressed', String(on === true));
      return [b];
    };
    o.bar.replaceChildren(
      ...(ids.length ? [sets] : []),
      ...(wide && set
        ? [button('Layout ▾', 'set-layout', '', (e) => openMenu(e.currentTarget as HTMLElement, 'Layout', layoutRows())), add]
        : []),
      ...mapButton(),
      ...(gallery ? [button('Gallery', 'set-gallery', 'Browse sections with the same stain and contrast', () => o.gallery?.()?.())] : []),
      ...(wide && set ? changed() : []),
      h('span', { id: 'set-note', role: 'status' }, text),
      ...(text ? [button('OK', 'set-ok', 'Hide this note', () => say(''))] : []),
    );
  }
  /** F and Shift+F step, Enter enlarges, Escape goes back; also bound inside the Neuroglancer page */
  function onKey(e: KeyboardEvent): void {
    const v = api();
    const t = e.target as HTMLElement | null;
    if ((!v && o.wide()) || e.ctrlKey || e.metaKey || e.altKey || doc.querySelector('dialog[open]')) return;
    if (isTyping(t) && !/^(checkbox|radio|range)$/.test((t as HTMLInputElement).type)) return;
    if (!v) {
      const s = stains(); // no set yet: F puts the next stain on screen
      if (!s || s.all.length < 2 || e.key.toLowerCase() !== 'f') return;
      const next = nextImage({ stains: s.all }, s.on.length === 1 ? [stainRole(s.on[0]!)] : [], e.shiftKey ? -1 : 1)[0];
      if (!e.repeat) showStain(s.all.find((x) => stainRole(x) === next)!);
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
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
  return { refresh, onKey, say, stains, showStain };
}

export { seriesOf, showGallery } from './gallery.js';
