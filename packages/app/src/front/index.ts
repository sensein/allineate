// The front page (issue #289): what allineate is for, the featured datasets, and the other ways in. It is shown for the bare address
// (start.ts) and loads its own text, a small list (demo/collections/index.json) and small pictures. Datasets are links, so the browser's
// own keys, new tabs and "back" work. A folder or a project file needs the app on this page: it is loaded then (enter).
// On a computer or a tablet all of it fits on one screen: the pictures take the room that the text leaves, and front.css drops text in a
// set order when a window is low. What is dropped is behind "Details" of each dataset.
import { keepStart, type Start } from '../again.js';
import { h } from '../modes/dom.js';
import { drawFirst, modesCss, ownScript, safeLayout } from '../modes/first.js';
import { handedOn } from '../pasted-link.js';
import { FRONT_TITLE, leaveForFront, wantsFront } from './address.js';
import { readFeatured, type Dataset, type Featured, type Picture } from './featured.js';
import { cover, scaleBar } from './scale.js';

const SOURCE = 'https://github.com/sensein/allineate';
const ISSUES = `${SOURCE}/issues`;

interface App {
  __shell?: { dataPanel(): Promise<{ open(what?: string): unknown }> };
  __project?: { load(file: File): Promise<unknown> };
  __about?: { open(): unknown };
  __hwStart?: Start;
}
const app = window as unknown as App;
const APP_TITLE = 'allineate: annotate and segment light-sheet brain images'; // as in index.html

const out = (href: string, ...kids: (string | Node)[]) => h('a', { href, target: '_blank', rel: 'noopener' }, ...kids);

// ------------------------------------------------------------ pictures, each with a scale bar that is true at the size it is shown
const placed = new WeakMap<Element, () => void>();
const watch = new ResizeObserver((l) => l.forEach((e) => placed.get(e.target)?.()));
function picture(p: Picture, width: number, height: number, lazy: boolean, name = ''): HTMLElement {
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
  watch.observe(box);
  return box;
}

// ------------------------------------------------------------ datasets
const facts = (d: Dataset) => h('p', { className: 'f-facts' }, d.what, h('br'), d.amount);

function details(d: Dataset): HTMLDialogElement {
  const title = `f-more-${d.id}`;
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

function card(d: Dataset): HTMLElement {
  const name = `f-${d.id}`;
  const open = h('a', { className: 'f-button', href: d.href }, 'Open in Explore');
  open.setAttribute('aria-describedby', name);
  const more = details(d);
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

function zoom(f: Featured): HTMLElement | '' {
  const d = f.zoom && f.datasets.find((q) => q.id === f.zoom!.dataset);
  if (!f.zoom || !d) return '';
  return h(
    'figure',
    { className: 'f-zoom' },
    h(
      'a',
      { href: d.href, 'aria-label': `${f.zoom.caption} Opens it in Explore.` },
      ...f.zoom.steps.map((s) => picture({ src: s.src, alt: '', um: s.um, marks: [] }, 560, 420, false, s.text)),
    ),
    h('figcaption', {}, f.zoom.caption),
  );
}

// ------------------------------------------------------------ the other ways in
/**
 * Show the app on this page; the address changes, so that "back" leads here. `data`: a text that the app reads as it reads `?data=<text>`,
 * and keeps for a reload as it keeps that. The address does not have it: a server refuses a long one (#532), and the browser would send it
 * what stands after the # of the text.
 */
let entered: Promise<App> | null = null;
function enter(data = ''): Promise<App> {
  if (entered) return entered;
  const start = (async () => {
    const at = '?app=explore';
    const from: Start = { search: at + (data && `&data=${encodeURIComponent(data)}`), hash: '' };
    await modesCss(); // the front page stays until the app can be drawn in Explore (#367)
    history.pushState(null, '', at);
    app.__hwStart = from;
    keepStart(data ? from : null); // for a reload before the app keeps its view; what an earlier visit kept is forgotten
    try {
      drawFirst(document.body, safeLayout(from.search, from.hash));
    } catch {
      /* the modes code lays the page out when it is there */
    }
    document.documentElement.dataset.page = 'app';
    document.title = APP_TITLE;
    // a new start has the text again, from the tab. A file or a folder has to be chosen again: that is done on the front page
    await ownScript(import('@legacy/shell.js'), () => app.__shell, data ? undefined : () => history.back());
    return app;
  })();
  entered = start;
  start.catch(() => (entered = null)); // "back" then opens the front page anew
  return start;
}
const loadProject = async (f: File | undefined) => {
  if (f) await (await enter()).__project?.load(f);
};

function waysIn(): HTMLElement {
  const id = h('input', { type: 'text', id: 'f-dandi', autocomplete: 'off', placeholder: '000108, or a link', spellcheck: false });
  const form = h(
    'form',
    {
      onsubmit: (e: Event) => {
        e.preventDefault();
        const v = handedOn(id.value.trim());
        if (!v) id.focus();
        else if (v.includes('#') || v.length > 1000) void enter(v);
        else location.assign(`?data=${encodeURIComponent(v)}`);
      },
    },
    h('label', { htmlFor: 'f-dandi' }, 'A dandiset: number or link'),
    h('span', { className: 'f-row' }, id, h('button', { type: 'submit' }, 'Open')),
  );
  const file = h('input', {
    type: 'file',
    id: 'f-project',
    accept: '.zip,application/zip',
    hidden: true, // the button below opens it: the browser's own control does not match the others
    onchange: () => void loadProject(file.files?.[0]),
  });
  const folder = h(
    'button',
    { type: 'button', id: 'f-folder', onclick: async () => void (await (await enter()).__shell?.dataPanel())?.open() },
    'Folder…',
  );
  return h(
    'section',
    { className: 'f-ways', 'aria-labelledby': 'f-ways' },
    h('h2', { id: 'f-ways' }, 'Open something else'),
    form,
    h('p', {}, 'From your computer, where it stays:'),
    h(
      'span',
      { className: 'f-row' },
      folder,
      h('button', { type: 'button', id: 'f-load', onclick: () => file.click() }, 'Project file…'),
      file,
    ),
  );
}

function page(f: Featured | null): HTMLElement {
  const about = h('button', { type: 'button', className: 'f-link', onclick: () => app.__about?.open() }, 'About and credits');
  return h(
    'div',
    { id: 'front' },
    h(
      'header',
      { className: 'f-top' },
      h('a', { className: 'f-brand', href: './', 'aria-current': 'page' }, 'allineate'),
      h(
        'nav',
        { 'aria-label': 'Site' },
        h('a', { href: '?app=explore' }, 'Explore'),
        about,
        out(SOURCE, 'GitHub'),
        out(ISSUES, 'Tell us what is missing'),
      ),
    ),
    h(
      'main',
      {},
      h(
        'section',
        { className: 'f-lead' },
        h(
          'div',
          {},
          h('h1', {}, FRONT_TITLE),
          h(
            'p',
            {},
            'Open and compare brain images, from a whole hemisphere down to cells. Label structures, and line up images of the same brain. ' +
              'Then train models from the labels. ',
            h('span', { className: 'f-second' }, 'It all happens in your browser, with nothing to install.'),
          ),
          h(
            'ul',
            { className: 'f-state' },
            h(
              'li',
              {},
              h('b', {}, 'Works today: '),
              'See and Annotate. Zoom, compare stains, align two images by hand, outline and name structures, save a project.',
            ),
            h(
              'li',
              {},
              h('b', {}, 'Still to come: '),
              'Train. Also automatic alignment and expert review. The models in the app now are experimental.',
            ),
          ),
        ),
        waysIn(),
      ),
      f ? zoom(f) : '',
      h(
        'section',
        { className: 'f-data', 'aria-labelledby': 'f-data' },
        h('h2', { id: 'f-data' }, 'Featured datasets'),
        f?.datasets.length
          ? h('ul', { className: 'f-cards' }, ...f.datasets.map(card))
          : h('p', { role: 'status' }, 'The list could not be loaded. ', h('a', { href: '?app=explore' }, 'Explore'), ' works without it.'),
      ),
    ),
  );
}

async function show(): Promise<void> {
  let f: Featured | null = null;
  try {
    const r = await fetch('collections/index.json');
    if (r.ok) f = await readFeatured(await r.json());
  } catch {
    /* the page says so, and its other ways in work */
  }
  document.body.append(page(f));
  // an address with a view typed or pasted here, and "back" from the app: what it names is opened by a fresh page
  const follow = () => {
    if (wantsFront(location) === (document.documentElement.dataset.page === 'front')) return;
    if (entered) leaveForFront();
    else location.reload();
  };
  addEventListener('hashchange', follow);
  addEventListener('popstate', follow);
  // a project file dropped on the front page; once the app is here, it takes them itself
  const files = (e: DragEvent) => !entered && !!e.dataTransfer?.types.includes('Files');
  addEventListener('dragover', (e) => {
    if (files(e)) e.preventDefault();
  });
  addEventListener('drop', (e) => {
    if (!files(e)) return;
    e.preventDefault();
    void loadProject(e.dataTransfer!.files[0]);
  });
}
void show();
