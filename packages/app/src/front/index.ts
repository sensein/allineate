// The front page (issue #289): what allineate is for, the featured datasets, and the other ways in. It is shown for the bare address
// (start.ts) and loads its own text, a small list (demo/collections/index.json) and small pictures. Datasets are links, so the browser's own
// keys, new tabs and "back" work. A folder or a project file needs the app on this page: it is loaded then (enter).
import { h } from '../modes/dom.js';
import { wantsFront } from './address.js';
import { readFeatured, type Dataset, type Featured } from './featured.js';

const SOURCE = 'https://github.com/sensein/allineate';
const ISSUES = `${SOURCE}/issues`;

interface App {
  __shell?: { dataPanel(): Promise<{ open(what?: string): unknown }> };
  __project?: { load(file: File): Promise<unknown> };
  __about?: { open(): unknown };
}
const app = window as unknown as App;

const out = (href: string, ...kids: (string | Node)[]) => h('a', { href, target: '_blank', rel: 'noopener' }, ...kids);

function card(d: Dataset): HTMLElement {
  const here = d.open.in === 'allineate';
  const name = `f-${d.id}`;
  const label = here ? 'Open in Explore' : 'Open in Neuroglancer';
  const open = h('a', { className: 'f-button', href: d.open.href, ...(here ? {} : { target: '_blank', rel: 'noopener' }) }, label);
  open.setAttribute('aria-describedby', name);
  // the picture opens the same view; it is not a second stop for the keyboard
  const pic = h(
    'a',
    { className: 'f-pic', href: d.open.href, tabIndex: -1, ...(here ? {} : { target: '_blank', rel: 'noopener' }) },
    h('img', { src: d.picture.src, alt: d.picture.alt, width: 720, height: 450, loading: 'lazy', decoding: 'async' }),
  );
  return h(
    'li',
    { className: 'f-card', dataset: { dataset: d.id } },
    pic,
    h('h3', { id: name }, d.name),
    h('p', {}, d.text),
    h('p', { className: 'f-facts' }, d.what, h('br'), d.amount),
    h('p', { className: 'f-facts' }, out(d.archive.url, d.archive.name), ' · ', out(d.license.url, d.license.name)),
    h('p', { className: 'f-can' }, d.can, here ? '' : ' Opens in Neuroglancer, another site, for now.'),
    h('p', { className: 'f-go' }, open, d.browse ? h('a', { href: d.browse.href }, d.browse.text) : ''),
    h('details', {}, h('summary', {}, 'How to cite'), ...d.citation.map((c) => h('p', {}, c))),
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
      { href: d.open.href },
      ...f.zoom.steps.map((s) =>
        h(
          'span',
          {},
          h('img', { src: s.src, alt: '', width: 560, height: 420, decoding: 'async' }),
          h('span', { className: 'f-width' }, h('b', {}, s.width), ` ${s.text}`),
        ),
      ),
    ),
    h('figcaption', {}, f.zoom.caption),
  );
}

/** show the app on this page; the address changes, so that "back" leads here */
let entered: Promise<App> | null = null;
function enter(): Promise<App> {
  return (entered ??= (async () => {
    history.pushState(null, '', '?app=explore');
    document.documentElement.dataset.page = 'app';
    await import('@legacy/shell.js');
    return app;
  })());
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
        const v = id.value.trim();
        if (v) location.assign(`?data=${encodeURIComponent(v)}`);
        else id.focus();
      },
    },
    h('label', { htmlFor: 'f-dandi' }, 'Dandiset number or link'),
    h('span', { className: 'f-row' }, id, h('button', { type: 'submit' }, 'Open')),
    h('p', { className: 'f-facts' }, 'TIFF, PNG and JPEG images of any public dandiset. Large TIFF files are slow.'),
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
    'Choose a folder',
  );
  return h(
    'section',
    { className: 'f-ways', 'aria-labelledby': 'f-ways' },
    h('h2', { id: 'f-ways' }, 'Open something else'),
    h(
      'ul',
      {},
      h('li', {}, h('h3', {}, 'Images on DANDI'), form),
      h('li', {}, h('h3', {}, 'A folder'), h('p', {}, 'Images on your computer. They stay there.'), folder),
      h(
        'li',
        {},
        h('h3', {}, 'Your project'),
        h('p', {}, 'Go on with a project file that you saved.'),
        h('button', { type: 'button', id: 'f-load', onclick: () => file.click() }, 'Choose a file'),
        file,
      ),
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
      h('nav', { 'aria-label': 'Site' }, h('a', { href: '?app=explore' }, 'Explore'), about, out(SOURCE, 'GitHub')),
    ),
    h(
      'main',
      {},
      h(
        'section',
        { className: 'f-lead' },
        h('h1', {}, 'Look closely at whole brains'),
        h(
          'p',
          {},
          'allineate opens very large brain images in your browser, from a whole hemisphere down to cells. It is made to compare and ' +
            'align images of different stains and methods, to label structures by hand or with models, and to let experts review the ' +
            'labels. Nothing to install.',
        ),
        h(
          'ul',
          { className: 'f-state' },
          h('li', {}, h('b', {}, 'Works today: '), 'zooming, comparing stains, aligning two images by hand, outlining, saving a project.'),
          h(
            'li',
            {},
            h('b', {}, 'Being built: '),
            'expert review, automatic alignment, trained models. The models now in the app are experimental.',
          ),
        ),
      ),
      f ? zoom(f) : '',
      h(
        'section',
        { 'aria-labelledby': 'f-data' },
        h('h2', { id: 'f-data' }, 'Featured datasets'),
        f?.datasets.length
          ? h('ul', { className: 'f-cards' }, ...f.datasets.map(card))
          : h('p', { role: 'status' }, 'The list could not be loaded. ', h('a', { href: '?app=explore' }, 'Explore'), ' works without it.'),
      ),
      waysIn(),
    ),
    h(
      'footer',
      {},
      h(
        'p',
        {},
        'The pictures on this page were made from these datasets and have the same license. ',
        out(ISSUES, 'Tell us what is missing.'),
      ),
    ),
  );
}

async function show(): Promise<void> {
  let f: Featured | null = null;
  try {
    const r = await fetch('collections/index.json');
    if (r.ok) f = readFeatured(await r.json());
  } catch {
    /* the page says so, and its other ways in work */
  }
  document.body.append(page(f));
  // an address with a view typed or pasted here, and "back" from the app: what it names is opened by a fresh page
  const follow = () => {
    if (wantsFront(location) === (document.documentElement.dataset.page === 'front')) return;
    if (!entered) return location.reload();
    // from the app: a person with unsaved work may stay, so the app gets its address back before the page is left
    history.pushState(null, '', '?app=explore');
    location.replace('./');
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
