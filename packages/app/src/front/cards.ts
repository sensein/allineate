// The cards of the featured datasets and the ways to open something else, for the front page (index.ts) and for the app while nothing is
// open in it (modes/start-panel.ts). Styles: packages/app/site/front.css.
import { h } from '../modes/dom.js';
import { handedOn } from '../pasted-link.js';
import type { Dataset, Picture } from './featured.js';
import { cover, scaleBar } from './scale.js';

const out = (href: string, ...kids: (string | Node)[]) => h('a', { href, target: '_blank', rel: 'noopener' }, ...kids);

// ------------------------------------------------------------ pictures, each with a scale bar that is true at the size it is shown
const placed = new WeakMap<Element, () => void>();
let watch: ResizeObserver | null = null;
export function picture(p: Picture, width: number, height: number, lazy: boolean, name = ''): HTMLElement {
  const img = h('img', { src: p.src, alt: p.alt, width, height, decoding: 'async', ...(lazy ? { loading: 'lazy' } : {}) });
  const line = h('i');
  const long = h('span');
  const marks = p.marks.map((m) => h('span', { className: 'f-mark' }, m.text));
  const box = h(
    'span',
    { className: 'f-shot' },
    img,
    ...marks,
    name ? h('span', { className: 'f-name' }, name) : '',
    h('span', { className: 'f-bar' }, long, line),
  );
  placed.set(box, () => {
    const room = { width: box.clientWidth, height: box.clientHeight };
    if (!room.width || !room.height) return;
    const { k, x, y } = cover(width, height, room);
    const bar = scaleBar(p.um / (width * k), room.width * 0.3);
    long.textContent = bar?.text ?? '';
    line.style.width = `${bar?.px ?? 0}px`;
    marks.forEach((m, i) => {
      m.style.left = `${Math.min(room.width - m.offsetWidth - 6, Math.max(6, x + p.marks[i]!.x * width * k + 6))}px`;
      m.style.top = `${Math.max(6, y + p.marks[i]!.y * height * k + 6)}px`;
    });
  });
  (watch ??= new ResizeObserver((l) => l.forEach((e) => placed.get(e.target)?.()))).observe(box);
  return box;
}

// ------------------------------------------------------------ datasets
const facts = (d: Dataset) => h('p', { className: 'f-facts' }, d.what, h('br'), d.amount);

function details(d: Dataset, id: string): HTMLDialogElement {
  const title = `${id}-more-${d.id}`;
  const box = h(
    'dialog',
    { className: 'f-more', 'aria-labelledby': title },
    h('h3', { id: title }, d.name),
    h('p', {}, d.text),
    facts(d),
    d.note ? h('p', {}, d.note) : '',
    h('p', {}, 'Data: ', out(d.archive.url, d.archive.name), '. License: ', out(d.license.url, d.license.name), '.'),
    d.browse ? h('p', {}, h('a', { href: d.browse.href }, d.browse.text), ' in Explore.') : '',
    h('h4', {}, 'How to cite'),
    ...d.citation.map((c) => h('p', { className: 'f-facts' }, c)),
    h('form', { method: 'dialog' }, h('button', { type: 'submit' }, 'Close')),
  );
  box.addEventListener('click', (e) => {
    if (e.target === box) box.close(); // beside the text
  });
  return box;
}

/** `id`: begins the ids of its elements: the front page and the app can both have the cards */
export function card(d: Dataset, id = 'f'): HTMLElement {
  const name = `${id}-${d.id}`;
  const open = h('a', { className: 'f-button', href: d.href }, 'Open in Explore');
  open.setAttribute('aria-describedby', name);
  const more = details(d, id);
  const show = h('button', { type: 'button', className: 'f-link', 'aria-haspopup': 'dialog', onclick: () => more.showModal() }, 'Details');
  show.setAttribute('aria-describedby', name);
  return h(
    'li',
    { className: 'f-card', dataset: { dataset: d.id } },
    // the picture opens the same view; it is not a second stop for the keyboard
    h('a', { className: 'f-pic', href: d.href, tabIndex: -1 }, picture(d.picture, 720, 450, false)),
    h('h3', { id: name }, d.name),
    h('p', { className: 'f-text' }, d.text),
    facts(d),
    h('p', { className: 'f-go' }, open, d.browse ? h('a', { className: 'f-browse', href: d.browse.href }, d.browse.text) : '', show),
    more,
  );
}

// ------------------------------------------------------------ the other ways in
export interface Ways {
  title: string;
  /** begins the ids of its elements */
  id: string;
  /** the dialog with the datasets and their images as pictures: its address, or what opens it */
  image: string | (() => unknown);
  /** a dandiset's number, or a link */
  data(what: string): unknown;
  folder(): unknown;
  project(file: File): unknown;
}
const OPEN = 'Open an image';
export function waysIn(w: Ways): HTMLElement {
  const field = `${w.id}-dandi`;
  const title = `${w.id}-ways`;
  const id = h('input', { type: 'text', id: field, autocomplete: 'off', placeholder: '000108, or a link', spellcheck: false });
  const form = h(
    'form',
    {
      onsubmit: (e: Event) => {
        e.preventDefault();
        const v = handedOn(id.value.trim());
        if (v) w.data(v);
        else id.focus();
      },
    },
    h('label', { htmlFor: field }, 'A dandiset: number or link'),
    h('span', { className: 'f-row' }, id, h('button', { type: 'submit' }, 'Open')),
  );
  const file = h('input', {
    type: 'file',
    id: `${w.id}-project`,
    accept: '.zip,application/zip',
    hidden: true, // the button below opens it: the browser's own control does not match the others
    onchange: () => {
      const f = file.files?.[0];
      file.value = ''; // the same file can be chosen again
      if (f) w.project(f);
    },
  });
  return h(
    'section',
    { className: 'f-ways', 'aria-labelledby': title },
    typeof w.image === 'string'
      ? h('a', { className: 'f-button f-open', id: `${w.id}-image`, href: w.image }, OPEN)
      : h('button', { type: 'button', className: 'f-button f-open', id: `${w.id}-image`, onclick: w.image }, OPEN),
    h('h2', { id: title }, w.title),
    form,
    h('p', {}, 'From your computer, where it stays:'),
    h(
      'span',
      { className: 'f-row' },
      h('button', { type: 'button', id: `${w.id}-folder`, onclick: () => w.folder() }, 'Folder…'),
      h('button', { type: 'button', id: `${w.id}-load`, onclick: () => file.click() }, 'Project file…'),
      file,
    ),
  );
}
