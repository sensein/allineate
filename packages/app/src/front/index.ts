// The front page (issue #289): what allineate is for, the featured datasets, and the other ways in. It is shown for the bare address
// (start.ts) and loads its own text, a small list (datasets/collections/index.json) and small pictures. Datasets are links, so the browser's
// own keys, new tabs and "back" work. A folder or a project file needs the app on this page: it is loaded then (enter).
// On a computer or a tablet all of it fits on one screen: the pictures take the room that the text leaves, and front.css drops text in a
// set order when a window is low. What is dropped is behind "Details" of each dataset.
import { keepStart, type Start } from '../again.js';
import { h } from '../modes/dom.js';
import { drawFirst, modesCss, ownScript, safeLayout } from '../modes/first.js';
import { FRONT_TITLE, leaveForFront, wantsFront } from './address.js';
import { card, picture, waysIn } from './cards.js';
import { readFeatured, type Featured, type Step } from './featured.js';

const SOURCE = 'https://github.com/sensein/allineate';
const ISSUES = `${SOURCE}/issues`;

interface App {
  __shell?: {
    dataPanel(): Promise<{ open(what?: string, way?: 'here'): unknown; drop(files: File[], folder?: Promise<unknown> | null): unknown }>;
  };
  __project?: { load(file: File): Promise<unknown> };
  __about?: { open(): unknown };
  __hwStart?: Start;
}
const app = window as unknown as App;
const APP_TITLE = 'Allineate: See, Annotate, Share'; // as in index.html

const out = (href: string, ...kids: (string | Node)[]) => h('a', { href, target: '_blank', rel: 'noopener' }, ...kids);

/** one place at four sizes: each picture opens the view it shows */
function zoom(f: Featured): HTMLElement | '' {
  if (!f.zoom) return '';
  const step = (s: Step) =>
    h(
      'a',
      { href: s.href, 'aria-label': `${s.text}: opens this place in Explore` },
      picture({ src: s.src, alt: '', um: s.um, marks: [] }, 560, 420, false, s.text),
    );
  return h('figure', { className: 'f-zoom' }, h('div', {}, ...f.zoom.steps.map(step)), h('figcaption', {}, f.zoom.caption));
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

/** as packages/app/site/project-ui.js does in the app: what a drop holds is read at once, before anything waits */
async function dropped(d: DataTransfer): Promise<void> {
  type Item = DataTransferItem & { getAsFileSystemHandle?(): Promise<unknown> };
  const items = ([...d.items] as Item[]).filter((i) => i.kind === 'file');
  const files = [...d.files];
  const dir = items.some((i) => i.webkitGetAsEntry?.()?.isDirectory);
  const one = items.length === 1 ? items[0]!.getAsFileSystemHandle?.() : null;
  if (!dir && files.every((f) => /\.(json|zip)$/i.test(f.name))) return loadProject(files[0]);
  (await (await enter()).__shell?.dataPanel())?.drop(files, dir ? (one ?? null) : undefined);
}

/** what is typed in the dandiset field: an address of its own, or, when a server would refuse or not see all of it, the app on this page */
const openData = (v: string) => (v.includes('#') || v.length > 1000 ? void enter(v) : location.assign(`?data=${encodeURIComponent(v)}`));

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
            'Open and compare brain images, from a whole hemisphere down to cells. Label structures, and line up images of the same brain. ',
            h('span', { className: 'f-second' }, 'It all happens in your browser, with nothing to install.'),
          ),
          h(
            'ul',
            { className: 'f-state' },
            h(
              'li',
              {},
              h('b', {}, 'Works today: '),
              'See, Annotate, and Share. Zoom, compare stains, align two images by hand, outline and name structures, ' +
                'save a project, share a link, and ask an expert to review labeled structures.',
            ),
            h('li', {}, h('b', {}, 'Still to come: '), 'Robust models and training. The models in the app now are experimental.'),
          ),
        ),
        waysIn({
          title: 'Open something else',
          id: 'f',
          image: '?app=explore&open=image',
          data: openData,
          folder: async () => void (await (await enter()).__shell?.dataPanel())?.open('', 'here'),
          project: loadProject,
        }),
      ),
      f ? zoom(f) : '',
      h(
        'section',
        { className: 'f-data', 'aria-labelledby': 'f-data' },
        h('h2', { id: 'f-data' }, 'Featured datasets'),
        f?.datasets.length
          ? h('ul', { className: 'f-cards' }, ...f.datasets.map((d) => card(d)))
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
  // a project file, images, or a folder dropped on the front page; once the app is here, it takes them itself
  const files = (e: DragEvent) => !entered && !!e.dataTransfer?.types.includes('Files');
  addEventListener('dragover', (e) => {
    if (files(e)) e.preventDefault();
  });
  addEventListener('drop', (e) => {
    if (!files(e)) return;
    e.preventDefault();
    void dropped(e.dataTransfer!);
  });
}
void show();
