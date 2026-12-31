// Several images chosen under "Open" (#654): in which ways they can be seen, and why one of them cannot
import { ZARR_LIMITS } from '@allineate/readers';
import { MAX_VIEWS } from './compare/arrangement.js';
import { h } from './modes/dom.js';

export interface Ways {
  /** the words on the button that lets the files decide: sections of different numbers become a stack */
  asStack: string;
  /** what that button asks for: what it says it does */
  opens: '' | 'stack';
  /** why they cannot lie on each other, or '' */
  notOn: string;
  /** why they cannot stand side by side, or '' */
  notBeside: string;
}
export interface Chosen {
  zarr: boolean;
  section?: string | undefined;
  /** said in the bar, where what is chosen may be out of sight */
  name?: string;
}
export const isZarrPath = (path: string): boolean => /\.zarr$/i.test(path);
/**
 * '': as the files say; `stack`: one after the other, also where the files name one space; `layers`: on each other, also different sections;
 * `beside`: a stack with its first images side by side
 */
export type How = '' | 'stack' | 'layers' | 'beside';
export function waysToSee(images: readonly Chosen[]): Ways {
  const sections = images.map((i) => i.section);
  const different = sections.every((s) => s !== undefined) && new Set(sections).size > 1;
  const stack = different || images.some((i) => !i.zarr);
  return {
    asStack: stack ? 'One after the other, as a stack' : 'Together, as their files say',
    opens: stack ? 'stack' : '',
    notOn: !images.every((i) => i.zarr)
      ? 'Only OME-Zarr images can lie on each other.'
      : images.length > ZARR_LIMITS.layers
        ? `Up to ${ZARR_LIMITS.layers} images can lie on each other.`
        : '',
    notBeside: images.length > MAX_VIEWS ? `Up to ${MAX_VIEWS} images can stand side by side.` : '',
  };
}

/** the names of what is chosen, a few of them */
export function namesOf(images: readonly Chosen[], most = 4): string {
  const names = images.flatMap((i) => i.name ?? []);
  return names.slice(0, most).join(' · ') + (names.length > most ? ` · and ${names.length - most} more` : '');
}

/**
 * The bar beside a list where images are chosen: how many, and the ways to see them. `id` begins the ids of its buttons. With `clear` it is
 * there only while something is chosen; its count stays in the page, so that a screen reader reads it out from the first one on.
 */
export function waysBar(o: { id: string; open(how: How): void; gallery(): void; clear?(): void }): {
  element: HTMLElement;
  show(images: readonly Chosen[]): void;
} {
  const button = (name: string, text: string, how: How) =>
    h('button', { type: 'button', id: `${o.id}-${name}`, onclick: () => o.open(how) }, text);
  const on = button('on', 'On each other, to align them', 'layers');
  let opens: How = '';
  const open = h('button', { type: 'button', id: `${o.id}-open`, onclick: () => o.open(opens) }, 'Open');
  const beside = button('beside', 'Side by side', 'beside');
  const gallery = h(
    'button',
    { type: 'button', id: o.id + '-gallery', onclick: o.gallery, title: 'Browse the chosen images in list order' },
    'Gallery',
  );
  const many = h('b', { role: 'status' });
  const names = h('small', { className: 'od-note od-names' });
  const asked = h('span', { className: 'od-asked' });
  const why = h('small', { className: 'od-note' });
  const clear = o.clear ? h('button', { type: 'button', id: `${o.id}-clear`, onclick: o.clear }, 'Clear') : '';
  const element = h('div', { id: `${o.id}-how`, className: 'od-row od-how' }, many, names, asked, on, open, beside, gallery, clear, why);
  return {
    element,
    show(images) {
      const n = images.length;
      const ways = waysToSee(images);
      element.classList.toggle('od-none', !!o.clear && !n);
      many.textContent = n ? `${n} chosen.` : o.clear ? '' : 'Nothing is chosen.';
      names.title = names.textContent = namesOf(images);
      opens = n > 1 ? ways.opens : '';
      open.disabled = !n;
      open.textContent = n > 1 ? ways.asStack : 'Open';
      asked.textContent = n > 1 ? 'How do you want to see them?' : '';
      gallery.hidden = on.hidden = beside.hidden = n < 2;
      on.disabled = !!ways.notOn;
      beside.disabled = !!ways.notBeside;
      on.title = ways.notOn;
      beside.title = ways.notBeside;
      why.textContent = n > 1 ? [ways.notOn, ways.notBeside].filter(Boolean).join(' ') : '';
      on.classList.toggle('od-primary', n > 1 && !ways.notOn);
      open.classList.toggle('od-primary', n < 2 || !!ways.notOn);
    },
  };
}
