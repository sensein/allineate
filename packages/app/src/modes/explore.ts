// Explore mode (issue #150): a browser for DANDI 000108. The list (subjects, samples, stains, key metadata, a thumbnail
// each) comes from DANDI's manifest of the dataset (../dandi-files.ts), or from the snapshot packages/app/site/catalog.json
// while the manifest is read and when it cannot be. A sample's zarr
// metadata are fetched from DANDI's S3 bucket when its row scrolls into view, its sidecar when its details are opened, and
// both are kept for the browser session
// (sessionStorage), so nothing is downloaded wholesale and a metadata request is made once. The thumbnail comes with the site
// (scripts/build_slab_pictures.mjs). For a slab that has none it is made in a worker (packages/readers/src/slab-picture.ts, issue #407) from
// the slab's coarsest pyramid level, its middle plane, once an image is open.
// Nothing is fetched until the list is on screen: the catalog loads the first time Explore shows its list (not when the page
// opens from a link or in another mode), thumbnails are made one or two at a time when the page is idle, and they wait
// while the list is hidden (another mode, or the viewing layout), so they never compete with the viewer or a model run.
// The snapshot is listed at once; DANDI's list replaces it when it is read.
// "Open" selects the slab in the shell's pickers and opens it with the other stains of its acquisition as channels; the
// mode then shows the viewing layout (the sample's details and channels beside a large view).
//
// DOM is built with createElement / textContent only (dom.ts): sample ids, stains and sidecar text are data.
import { Reader, SlabPictures } from '@allineate/readers';
import { Slab } from '@legacy/zarr.js';
import {
  blobUrl,
  channelsWith,
  filterOptions,
  filterSamples,
  formatBytes,
  formatVoxel,
  NO_REGION,
  openStain,
  BUILT_IN,
  canOpen,
  datasetOrder,
  parseCatalog,
  PHOTO,
  parsePositions,
  samplesOf,
  slabsOfEntries,
  acquisitionsOf,
  sessionDate,
  sidecarRows,
  STAIN_NOTES,
  stainOrder,
  stainsOf,
  subjectOrder,
  tissueOf,
  liveCatalog,
  type Catalog,
  type TableStrip,
  type CatalogSlab,
  type Positions,
  type Filters,
  type Sample,
} from './catalog.js';
import { h } from './dom.js';
import { rowsOf, type Row } from './places.js';
import { arrange, gapsOf, headingsOf, offeredFor, runningOf, sectionKey, sectionsOf, stepIn, type Gap, type Group } from '../arrange.js';
import { arrangedBy } from '../arranged-by.js';
import { gallery, type GalleryItem } from '../gallery/gallery.js';
import { canJoin, type Openers } from '../open-cards.js';
import { isZarrPath, waysBar, type How } from '../open-several.js';
import { tellApart } from '../compare/together.js';
import { siteFiles } from '@legacy/dandi-files.js';
import { dandisetOf, isOpen, parseEntries, parseIndex, type Dataset, type Entry } from '../entries.js';
import type { Facts } from '../facts.js';
import type { SpecAsset } from '../image-spec.js';
import { PictureTurn } from '../picture-turn.js';
import type { ListWidth } from './pane.js';
import { EXPLORE_BY, type ExploreList } from './state.js';

export interface Channel {
  stain: string;
  layer: string;
}
export interface OpenedSample {
  channels?: Channel[];
  /** what is on screen, set together with its layers */
  at?: {
    sub: string;
    stain: string;
    sample: string;
    session: string;
    /** of an opened image: its files in the archive */ files?: { asset: string; path: string }[];
  };
}
export interface ExploreShell {
  /** several images together, as "Open" does it (#703) */
  openers?: Openers;
  /** one more view with another slab, beside the one on screen (#306) */
  showBeside?(role: string): void;
  openSample?(o: {
    sub: string;
    sample: string;
    stain: string;
    session?: string;
    /** one strip (its Zarr) instead of the whole slab */
    strip?: string;
    channels?: string[];
    skip?: string[];
    /** called when the slab on screen is about to go; not called when the person stays with it (unsaved work) */
    opening?: () => void;
  }): Promise<OpenedSample | null>;
  /** an image of another dataset (entries.ts), by its assets */
  openEntry?(o: {
    assets: readonly SpecAsset[];
    facts: readonly Facts[];
    opening?: () => void;
    same?: boolean;
    /** the person chose this image, not a step along the list */
    choice?: boolean;
    say?: string;
    /** the view to open them with: that of the card of their dataset */
    view?: unknown;
  }): Promise<void>;
}
export interface ExploreDeps {
  shell: ExploreShell;
  /** how the list starts, and what it is told when the person changes it (it is part of a link) */
  arrangement: ExploreList;
  onArrange(a: ExploreList): void;
  /** the image on screen is being opened or loads what is in view */
  loading(): boolean;
  /** the slab on screen, or null while one is being opened */
  onScreen(): OpenedSample['at'] | null;
  /** a slab or image is on its way that was opened another way than from this list (a file, the menu); false again once it is on
   *  screen, or when it could not be opened */
  openingElsewhere(): boolean;
  /** called when the list or the viewing layout is shown, so the page can relayout */
  onState(state: ExploreState): void;
  /** go on to Annotate */
  toAnnotate(): void;
  /** a status message (errors from opening a sample) */
  log(msg: string, kind?: 'info' | 'error'): void;
  catalogUrl: string;
}
export type ExploreState = 'browse' | 'view';
/** a slab that can stand beside the one on screen; or why there is none */
export type OtherSlab = { sub: string; sample: string; stain: string; session: string; skip: string[] } | { no: string };
export interface ExploreApi {
  browse: HTMLElement;
  /** the images of the list as a matrix (#703); the page lays it over the viewer */
  gallery: HTMLElement;
  /** the gallery is on screen */
  readonly galleryShown: boolean;
  view: HTMLElement;
  /** where the viewing layout holds the panel with the settings of the image; the page moves it in */
  /** what the page says about the slab: strips without data, how sure its place is */
  noteSlot: HTMLElement;
  /** where the information about the open image stands (packages/app/site/shell.js, updateInfo) */
  infoSlot: HTMLElement;
  readonly state: ExploreState;
  show(s: ExploreState): void;
  /** the samples in the list now (after the filters) */
  readonly shown: Sample[];
  readonly opened: Sample | null;
  /** settles once the catalog is listed (it starts loading the first time the list is shown) */
  ready: Promise<void>;
  /** the first image of the list opens and the list stays; false when none did */
  openFirst(say?: string): Promise<boolean>;
  /** open the next (1) or the previous (-1) sample of the list */
  go(by: number): void;
  /** the slab that a view of another sample shows: `next` or `before` in the list, or `slab:<subject>/<sample>/<stain>` */
  beside(role: string, stain: string): Promise<OtherSlab>;
  /** keep the channel boxes in step with the viewer's own eye toggles */
  tick(): void;
  /** the width of the panel (#272): with thumbnails only, the list stays beside the opened sample */
  setWidth(w: ListWidth): void;
  /** whether Explore is the page's mode now: its list loads, and its thumbnails are made, only while it is shown */
  setActive(on: boolean): void;
  /** an image, or a whole dataset, came from elsewhere (a link, Open data, a folder: null): the list is that of its dataset */
  follow(dataset: string | null): void;
}

const CACHE = 'hw-explore-v1:';
const kept = {
  get<T>(k: string): T | null {
    try {
      const v = sessionStorage.getItem(CACHE + k);
      return v ? (JSON.parse(v) as T) : null;
    } catch {
      return null;
    }
  },
  set(k: string, v: unknown): void {
    try {
      sessionStorage.setItem(CACHE + k, JSON.stringify(v));
    } catch {
      /* private mode or full: the page still works, it only asks again */
    }
  },
};

/** one request per sidecar per session: the promise is shared while in flight, the JSON kept once it arrives */
const sidecars = new Map<string, Promise<unknown>>();
function sidecar(id: string | null): Promise<unknown> {
  const url = blobUrl(id);
  if (!url || !id) return Promise.resolve(null);
  const hit = kept.get<unknown>('sidecar:' + id);
  if (hit) return Promise.resolve(hit);
  let p = sidecars.get(id);
  if (!p) {
    p = fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`sidecar: HTTP ${r.status}`))))
      .then((t) => {
        const j: unknown = t.length < 65536 ? JSON.parse(t) : null;
        kept.set('sidecar:' + id, j);
        return j;
      })
      .catch(() => {
        sidecars.delete(id); // a later card may try again
        return null;
      });
    sidecars.set(id, p);
  }
  return p;
}

interface Thumb {
  url: string;
}
/** the strips of the built-in dataset, as far as they are read (packages/app/src/dandi-files.ts) */
let builtInStrips: () => readonly TableStrip[] = () => [];
/** reads them, once: the list of all datasets is drawn without, and asks the archive nothing */
let readStrips: () => void = () => {};
const thumbs = new Map<string, Promise<Thumb | null>>();
// Thumbnails: at most THUMB_CONCURRENCY at a time, those in sight first, each started when the page is idle and only while the
// list is on screen (listShown); a hidden list pauses the queue (jobs already running finish), showing it again resumes it.
// They also wait for the image on screen. One that failed for lack of memory comes again later, after those not yet tried
// (picture-turn.ts).
const THUMB_CONCURRENCY = 2;
const turn = new PictureTurn();
let look: ReturnType<typeof setTimeout> | undefined;
let running = 0;
/** `from`: when a job that failed for lack of memory may run again */
const queue: { key: string; run: () => Promise<void>; drop: () => void; from?: number }[] = [];
/** who waits for a thumbnail: a card of the list (null), or a tile of the gallery by its signal */
const waiting = new Map<string, Set<AbortSignal | null>>();
const wanted = (key: string): boolean => [...(waiting.get(key) ?? [null])].some((s) => !s?.aborted);
/** a tile left the screen: what only it waited for is not made */
function letGo(key: string): void {
  if (wanted(key)) return;
  const at = queue.findIndex((q) => q.key === key);
  if (at < 0) return; // running: it finishes
  thumbs.delete(key);
  queue.splice(at, 1)[0]!.drop();
}
/** the slabs whose small picture comes with the site (scripts/build_slab_pictures.mjs), as `<subject>_<sample>_<stain>` */
let withPicture = new Set<string>();
const pictureName = (s: CatalogSlab): string => `${s.sub}_${s.sample}_${s.stain}`;
const cardOf = new Map<string, HTMLElement>(); // the card that shows a thumbnail now
let listShown = false;
function setListShown(on: boolean): void {
  listShown = on;
  pump();
}
const idle = (): Promise<void> =>
  new Promise((r) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => r(), { timeout: 2000 }) : setTimeout(r, 50)));
function inSight(key: string): boolean {
  const li = cardOf.get(key);
  const r = li?.getBoundingClientRect();
  const l = li?.parentElement?.getBoundingClientRect();
  if (!r || !l || !r.width) return false;
  return (
    r.bottom > Math.max(0, l.top) &&
    r.top < Math.min(window.innerHeight, l.bottom) &&
    r.right > Math.max(0, l.left) &&
    r.left < Math.min(window.innerWidth, l.right)
  );
}
/** the place in the queue of the job that runs next, -1 when none may run now */
function nextJob(): number {
  const sight = queue.findIndex((q) => !q.from && inSight(q.key));
  if (sight >= 0) return sight;
  const fresh = queue.findIndex((q) => !q.from);
  return fresh >= 0 ? fresh : queue.findIndex((q) => q.from! <= Date.now());
}
function pump(): void {
  if (listShown && queue.length && (turn.waits() || nextJob() < 0)) {
    clearTimeout(look);
    look = setTimeout(pump, 300);
    return;
  }
  // a slot takes its job once the page is idle: what is in sight may have changed by then
  for (let free = Math.min((turn.lacked ? 1 : THUMB_CONCURRENCY) - running, queue.length); listShown && free > 0; free--) {
    running++;
    void idle()
      .then(() => {
        const at = listShown && !turn.waits() ? nextJob() : -1;
        return at < 0 ? undefined : queue.splice(at, 1)[0]!.run();
      })
      .finally(() => {
        running--;
        pump();
      });
  }
}
const limited = <T>(key: string, f: () => Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const job: (typeof queue)[number] = {
      key,
      drop: () => reject(new Error('not wanted')),
      run: () =>
        f().then(resolve, (e: unknown) => {
          const ms = turn.tryLater(e, job);
          if (ms === null) return reject(e);
          if (!wanted(key)) return reject(e);
          job.from = Date.now() + ms;
          queue.push(job);
        }),
    };
    queue.push(job);
    pump();
  });
const pictures = new SlabPictures(new Reader(() => new Worker(new URL('reader-worker.js', import.meta.url), { type: 'module' })));
/** the strips of a slab as the shell would open it (its first acquisition) that the archive holds, in their order */
const stripsOf = (slab: CatalogSlab): string[] =>
  builtInStrips()
    .filter(
      (a) =>
        a.sub === slab.sub &&
        a.sample === slab.sample &&
        a.stain === slab.stain &&
        a.session === slab.sessions[0] &&
        !slab.broken.includes(a.zarr),
    )
    .sort((a, b) => a.chunk - b.chunk)
    .map((a) => a.zarr);
/** the voxels of a slab at its finest level (z, y, x) */
async function gridOf(slab: CatalogSlab): Promise<number[]> {
  const s = new Slab(stripsOf(slab), false);
  await s.init(true);
  return s.levels[0]!.shape;
}
function thumbnail(slab: CatalogSlab, card: HTMLElement, signal: AbortSignal | null = null): Promise<Thumb | null> {
  const key = `${slab.sub}/${slab.sample}/${slab.stain}`;
  cardOf.set(key, card);
  waiting.set(key, (waiting.get(key) ?? new Set()).add(signal));
  signal?.addEventListener('abort', () => letGo(key), { once: true });
  const hit = kept.get<Thumb>('thumb:' + key);
  if (hit && typeof hit.url === 'string' && hit.url.startsWith('data:image/')) return Promise.resolve(hit);
  let p = thumbs.get(key);
  if (!p) {
    p = limited(key, async () => {
      const strips = stripsOf(slab);
      const url = strips.length ? await pictures.of(strips) : null;
      if (!url) return null;
      const t = { url };
      kept.set('thumb:' + key, t);
      return t;
    }).catch(() => null);
    thumbs.set(key, p);
    // a failed or empty thumbnail is not kept: it is asked for again the next time (a transient read failure then heals)
    void p.then((t) => {
      if (t === null && thumbs.get(key) === p) thumbs.delete(key);
    });
  }
  return p;
}

const select = (id: string, label: string, onchange: () => void) => {
  const s = h('select', { id, onchange });
  return { s, wrap: h('label', { className: 'hw-ex-filter' }, h('span', {}, label), s) };
};

const BY_TEXT: Record<(typeof EXPLORE_BY)[number], string> = {
  dataset: 'Dataset',
  subject: 'Subject',
  contrast: 'Stain',
  region: 'Region',
  position: 'Along the brain',
  date: 'Date',
  section: 'Number',
};
const monthOf = (month: string): string => {
  const d = new Date(`${month}-01T00:00:00Z`);
  return Number.isNaN(+d) ? month : d.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};
/** a line that is cut at the end, and in full after a click */
const foldedLine = (id: string): HTMLButtonElement => {
  const line = h('button', {
    type: 'button',
    id,
    className: 'hw-ex-fold',
    'aria-expanded': 'false',
    title: 'Show all of it',
    onclick: () => line.setAttribute('aria-expanded', String(line.getAttribute('aria-expanded') !== 'true')),
  });
  return line;
};
const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const gapText = (g: Gap): string =>
  g.by === 'position'
    ? `Gap: about ${g.missing} section${g.missing === 1 ? '' : 's'} missing`
    : `${g.missing} number${g.missing === 1 ? '' : 's'} missing`;

export function buildExplore(d: ExploreDeps): ExploreApi {
  // a list beside no image reads nothing from the archive: a picture that does not come with the site waits until one is open
  turn.loading = () => document.body.dataset.hwStart === '1' || d.loading();
  let samples: Sample[] = [];
  let shown: Sample[] = [];
  let opened: Sample | null = null;
  let state: ExploreState = 'browse';
  const { dataset, subject, contrast, region, text } = d.arrangement.filter;
  const filters: Filters = Object.fromEntries(
    Object.entries({ dataset, sub: subject, stain: contrast, region, text }).filter(([, v]) => v !== undefined),
  );
  let arrangement: ExploreList = d.arrangement;
  /** the built-in dataset, and those of datasets/collections/index.json with their entries */
  let datasets: Dataset[] = [BUILT_IN];
  let own: Sample[] = [];
  let others: CatalogSlab[] = [];
  let othersThere = false;
  let slabs: CatalogSlab[] = [];
  let pictures: CatalogSlab[] = [];
  /** one list: the slabs with the photos of the same samples, then the other datasets */
  function joinLists() {
    const here_ = new Set(own.map((x) => x.key));
    // a photo alone, before its slabs are listed, is no sample
    samples = [...samplesOf([...slabs, ...pictures]).filter((x) => here_.has(x.key)), ...samplesOf(others)];
  }
  const nameOfSet = (id: string) => datasets.find((x) => x.id === id)?.name ?? id;
  function keepList() {
    const f = { dataset: filters.dataset, subject: filters.sub, contrast: filters.stain, region: filters.region, text: filters.text };
    arrangement = { ...arrangement, filter: Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) };
    d.onArrange(arrangement);
  }
  let positions: Positions = {};
  const collectionsUrl = new URL('collections/', d.catalogUrl).href;

  // ------------------------------------------------------------ the list
  const intro = h('p', { className: 'note', id: 'hw-ex-intro' }, 'Loading the catalog of DANDI 000108…');
  const title = h('h3', { id: 'hw-ex-heading' });
  const whole = h('button', {
    type: 'button',
    id: 'hw-ex-whole',
    hidden: true,
    title: 'Opens all images of this dataset at their places in one volume',
    onclick: () => {
      const s = stackHere();
      if (s) void openNow(s, s.stains[0]!);
    },
  });
  const about = foldedLine('hw-ex-dataset'); // people cite from here
  const fSet = select('hw-ex-set', 'Dataset', () => setFilter('dataset', fSet.s.value));
  const fSub = select('hw-ex-sub', 'Subject', () => setFilter('sub', fSub.s.value));
  const fStain = select('hw-ex-stain', 'Stain', () => setFilter('stain', fStain.s.value));
  const fRegion = select('hw-ex-region', 'Region', () => setFilter('region', fRegion.s.value));
  const fText = h('input', {
    type: 'search',
    id: 'hw-ex-text',
    placeholder: 'Find a sample',
    'aria-label': 'Find a sample by its number or subject',
    autocomplete: 'off',
    spellcheck: false,
    maxLength: 64,
    oninput: () => setFilter('text', fText.value),
  });
  fText.value = filters.text ?? '';
  const orderNote = foldedLine('hw-ex-order-note');
  let numbersAre = BY_TEXT.section;
  const order = arrangedBy({
    id: 'hw-ex-by',
    label: (k) => (k === 'section' ? numbersAre : BY_TEXT[k as keyof typeof BY_TEXT]),
    onChange(by) {
      arrangement = { ...arrangement, by };
      d.onArrange(arrangement);
      renderList();
    },
  });
  order.show(arrangement.by, []);
  /** a sample stands under each of its stains */
  const underStains = () => headingsOf(arrangement.by).includes('contrast');
  const count = h('p', { className: 'note', id: 'hw-ex-count' });
  const clear = h('button', { type: 'button', id: 'hw-ex-clear', onclick: () => clearFilters(), title: 'Show every sample' }, 'Clear');
  const list = h('ul', { id: 'hw-ex-list', 'aria-label': 'samples' });
  const none = h('p', { className: 'note', id: 'hw-ex-none', hidden: true }, 'No sample matches the filters. › shows them.'); // with thumbnails only
  // the choices behind one button; what is chosen stays in words beside the count
  const chosenText = h('span', { id: 'hw-ex-active' });
  const filterButton = h(
    'button',
    { type: 'button', id: 'hw-ex-filter', 'aria-expanded': 'false', 'aria-controls': 'hw-ex-filters', onclick: () => openFilters() },
    'Filter',
  );
  const filterPanel = h(
    'div',
    { id: 'hw-ex-filters', hidden: true },
    h('div', { className: 'hw-ex-filters' }, fSet.wrap, fSub.wrap, fStain.wrap, fRegion.wrap),
  );
  function openFilters() {
    filterPanel.hidden = !filterPanel.hidden;
    filterButton.setAttribute('aria-expanded', String(!filterPanel.hidden));
  }
  // ------------------------------------------------------------ list or gallery (#703); the choice holds while the page is open
  let asGallery = false;
  let galleryShown = false;
  const asButton = (gal: boolean, text: string) =>
    h(
      'button',
      {
        type: 'button',
        id: gal ? 'hw-ex-as-gallery' : 'hw-ex-as-list',
        'aria-pressed': String(!gal),
        onclick: () => showAs(gal),
      },
      text,
    );
  const asList_ = asButton(false, 'List');
  const asGallery_ = asButton(true, 'Gallery');
  function showAs(gal: boolean) {
    asGallery = gal;
    asList_.setAttribute('aria-pressed', String(!gal));
    asGallery_.setAttribute('aria-pressed', String(gal));
    update();
    // on a narrow screen the gallery stands above the list
    if (gal) gal_.element.scrollIntoView({ block: 'nearest' });
    else mark(true);
  }

  const browse = h(
    'div',
    { className: 'hw-panel', id: 'hw-explore', dataset: { for: 'explore', area: 'left', explore: 'browse' } },
    h('div', { className: 'hw-ex-as', role: 'group', 'aria-label': 'Show as' }, asList_, asGallery_),
    title,
    about,
    whole,
    intro,
    h('div', { className: 'hw-ex-top' }, fText, filterButton),
    filterPanel,
    order.element,
    orderNote,
    h('div', { className: 'hw-ex-bar' }, count, chosenText, clear),
    none,
    list,
  );

  // ------------------------------------------------------------ the opened sample
  const back = h('button', { type: 'button', id: 'hw-ex-back', onclick: () => show('browse') }, '‹ All samples');
  const vTitle = h('h3', { id: 'hw-ex-title' });
  const noteSlot = h('div', { id: 'hw-ex-noteslot' });
  const vImages = h('div', { id: 'hw-ex-images', className: 'hw-ex-stains', role: 'group', 'aria-label': 'images of this sample' });
  const vNote = h('p', { id: 'hw-ex-note', className: 'note hw-ex-warn' });
  const metaHead = h('h4', {});
  const vMeta = h('dl', { id: 'hw-ex-meta', className: 'hw-ex-dl' });
  const infoSlot = h('div', { id: 'hw-ex-info' }); // what the page knows about any open image, a file of the person's own too (#450)
  const sideHead = h('h4', {}, 'From the sidecar');
  const vSide = h('dl', { id: 'hw-ex-sidecar', className: 'hw-ex-dl' });
  const view = h(
    'div',
    { className: 'hw-panel', id: 'hw-explore-view', dataset: { for: 'explore', area: 'left', explore: 'view' } },
    back,
    h(
      'div',
      { className: 'hw-row' },
      h(
        'button',
        { type: 'button', id: 'hw-ex-prev', title: 'The previous sample of the list (key K)', onclick: () => go(-1) },
        '‹ Previous',
      ),
      h('button', { type: 'button', id: 'hw-ex-next', title: 'The next sample of the list (key J)', onclick: () => go(1) }, 'Next ›'),
    ),
    vTitle,
    vImages,
    vNote,
    noteSlot,
    metaHead,
    vMeta,
    infoSlot,
    sideHead,
    vSide,
    h('div', { className: 'hw-row hw-ex-next' }, h('button', { type: 'button', onclick: () => d.toAnnotate() }, 'Annotate')),
  );

  let active = false;
  let width: ListWidth = 'list';
  function show(s: ExploreState) {
    state = s;
    if (s === 'view' && asGallery) showAs(false); // what was opened is to be seen
    document.body.dataset.hwExplore = s;
    d.onState(s);
    if (s === 'view') nameOpened();
    update();
  }
  function setWidth(w: ListWidth) {
    width = w;
    update();
    mark(true);
  }
  function setActive(on: boolean) {
    active = on;
    update();
  }
  /** the list is on screen: load the catalog (once) and let the thumbnails run; otherwise they wait */
  function update() {
    // a closed panel gives the gallery the whole width
    const gal = asGallery && active && (width === 'closed' || (width === 'list' && state === 'browse'));
    const on = gal || (active && (width === 'thumbs' || (width === 'list' && state === 'browse')));
    if (gal !== galleryShown) {
      galleryShown = gal;
      gal_.element.hidden = !gal;
      document.body.toggleAttribute('data-hw-gallery', gal);
      if (gal) drawGallery();
      else gal_.hide();
    }
    setListShown(on);
    if (on) load();
  }
  /** the slabs of the built-in dataset are listed only when the list is to show them */
  const builtInWanted = () => !filters.dataset || filters.dataset === BUILT_IN.id;
  function follow(dataset: string | null) {
    for (const k of Object.keys(filters) as (keyof Filters)[]) delete filters[k];
    if (dataset) filters.dataset = dataset;
    fText.value = '';
    fillFilters();
    keepList();
    if (loading) renderList();
    update();
  }

  function setFilter(k: keyof Filters, v: string) {
    if (v) filters[k] = v;
    else delete filters[k];
    if (k === 'dataset') fillFilters(); // the subjects, stains and regions of that dataset
    keepList();
    renderList();
    update();
  }
  function clearFilters() {
    for (const k of Object.keys(filters) as (keyof Filters)[]) delete filters[k];
    fText.value = '';
    fillFilters();
    keepList();
    renderList();
    update();
  }

  const io =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(
          (es) => {
            for (const e of es) {
              if (!e.isIntersecting) continue;
              io!.unobserve(e.target);
              (e.target as HTMLElement & { hwLoad?: () => void }).hwLoad?.();
            }
          },
          // the viewport, not the list: on a narrow screen the list is not a scroller (the page is), and the list's own
          // clipping still counts where it is one, so only the cards on screen load
          { rootMargin: '200px' },
        )
      : null;

  const nameOf = (s: Sample) => s.stains[0]?.entry?.name || `${s.sub} · sample ${s.sample}`;
  /** a link for what this page cannot open yet */
  const notesOf = (s: Sample) => [...new Set(s.stains.flatMap((x) => x.entry?.note || []))].join(' ');
  const elsewhere = (e: Entry | undefined, content: string) =>
    e && 'neuroglancer' in e.open
      ? h('a', { href: e.open.neuroglancer, target: '_blank', rel: 'noopener noreferrer', title: e.open.why }, content)
      : null;
  /** the stain, and what tells the image from another one of the sample in the same stain: a part or a run */
  const named = (s: Sample, x: CatalogSlab): string => {
    const twins = s.stains.filter((q) => q.stain === x.stain).map((q) => q.entry?.path.split('/').pop() ?? '');
    return twins.length > 1 && x.entry ? `${x.stain} ${tellApart(x.entry.path.split('/').pop()!, twins)}`.trim() : x.stain;
  };
  /** a button for each image of the sample */
  const chips = (s: Sample, primary: CatalogSlab): HTMLElement[] =>
    s.stains
      .filter((x) => x.stain)
      .map(
        (x) =>
          elsewhere(x.entry, `${x.stain} ↗`) ??
          h(
            'button',
            {
              type: 'button',
              className: 'hw-ex-stain',
              title:
                x.stain === PHOTO
                  ? 'Open the photo of the section'
                  : `Open with ${x.stain}${STAIN_NOTES[x.stain] ? ' (' + STAIN_NOTES[x.stain] + ')' : ''} as the main channel`,
              dataset: { stain: x.stain },
              'aria-pressed': String(x === primary),
              onclick: () => void openNow(s, x),
            },
            named(s, x),
          ),
      );
  function card({ s, primary, gap }: Shown): HTMLLIElement {
    const entry = primary.entry;
    const out = elsewhere(entry, 'loading…');
    if (out) {
      out.className = 'hw-ex-thumb';
      out.setAttribute('aria-label', `${nameOf(s)} ${primary.stain}: opens in Neuroglancer`);
    }
    const img: HTMLElement =
      out ??
      h(
        'button',
        {
          type: 'button',
          className: 'hw-ex-thumb',
          title: entry
            ? `Open ${nameOf(s)}${primary.stain ? ` (${primary.stain})` : ''}`
            : `Open ${s.sub} sample ${s.sample} (${primary.stain}). The picture is the coarsest level, middle plane.`,
          'aria-label': entry ? `Open ${nameOf(s)} ${primary.stain}`.trim() : `Open ${s.sub} sample ${s.sample}, ${primary.stain}`,
          onclick: (e: MouseEvent) => {
            if (e.detail) (e.currentTarget as HTMLElement).blur(); // after a mouse click the keys belong to the viewer
            void openNow(s, primary);
          },
        },
        'loading…',
      );
    const stains = h('div', { className: 'hw-ex-stains' }, ...chips(s, primary));
    const meta = h(
      'p',
      { className: 'hw-ex-meta' },
      [
        entry && nameOf(s),
        datasets.length > 1 && !filters.dataset && nameOfSet(s.dataset),
        stainsOf(s).some((x) => x.stain) && `${stainsOf(s).length} stain${stainsOf(s).length > 1 ? 's' : ''}`,
        stainsOf(s).length < s.stains.length && 'photo',
        !entry && `${s.strips} strips`,
        formatVoxel(s.voxel) && `voxel ${formatVoxel(s.voxel)}`,
        formatBytes(s.bytes),
        (!entry || s.region) && `region: ${s.region ?? NO_REGION}`,
        s.date && `acquired ${s.date}`,
        placeText(s),
      ]
        .filter(Boolean)
        .join(' · '),
    );
    const side = h('p', { className: 'hw-ex-side note' });
    const broken = s.stains.reduce((n, x) => n + x.broken.length, 0);
    const lost = `${broken} strip${broken > 1 ? 's have' : ' has'} no metadata on DANDI (an incomplete upload) and ${broken > 1 ? 'are' : 'is'} left out.`;
    const parts = h('div', { className: 'hw-ex-parts' });
    /** which acquisition, when there are several, and single strips; read when one asks for the details */
    const sayParts = () => {
      const all = acquisitionsOf(builtInStrips(), primary, primary.broken);
      const first = all.find((a) => a.session === primary.sessions[0]) ?? all[0];
      const many = all.length > 1;
      const strips = all.flatMap((a) => [
        many ? h('span', { className: 'note' }, a.when) : null,
        h(
          'span',
          { className: 'hw-ex-strips' },
          ...a.strips.map((r) =>
            h(
              'button',
              {
                type: 'button',
                className: 'hw-ex-strip',
                title: `Open strip ${r.chunk} alone`,
                'aria-label': `Open strip ${r.chunk} alone${many ? `, ${a.when}` : ''}`,
                onclick: () => void openNow(s, primary, true, { session: a.session, strip: r.zarr }),
              },
              String(r.chunk),
            ),
          ),
        ),
      ]);
      parts.replaceChildren(
        ...(many
          ? [
              h(
                'p',
                { className: 'note' },
                `${primary.stain} was acquired ${all.length} times. A click on the sample opens ${first!.when}.`,
              ),
              h(
                'div',
                { className: 'hw-ex-acqs' },
                ...all.map((a) =>
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'hw-ex-acq',
                      title: 'Open this acquisition',
                      dataset: { session: a.session },
                      onclick: () => void openNow(s, primary, true, { session: a.session }),
                    },
                    `${a.when} · ${a.count} strip${a.count === 1 ? '' : 's'}`,
                  ),
                ),
              ),
            ]
          : []),
        ...(all.length ? [h('details', {}, h('summary', {}, 'Strips'), ...strips)] : []),
      );
    };
    const more = h(
      'div',
      { className: 'hw-ex-more', hidden: true },
      meta,
      side,
      broken ? h('p', { className: 'note hw-ex-warn' }, lost) : null,
      notesOf(s) ? h('p', { className: 'note hw-ex-warn' }, notesOf(s)) : null,
      !entry && d.shell.showBeside
        ? h(
            'button',
            {
              type: 'button',
              className: 'hw-ex-beside',
              onclick: () => d.shell.showBeside!(`slab:${primary.sub}/${primary.sample}/${primary.stain}`),
            },
            'Show beside the sample on screen',
          )
        : null,
      parts,
      canOpen(primary)
        ? null
        : h(
            'p',
            { className: 'hw-ex-out' },
            elsewhere(entry, 'Opens in Neuroglancer ↗'),
            entry && 'neuroglancer' in entry.open && entry.open.why ? ` ${entry.open.why}` : '',
          ),
    );
    /** a few fields of the sidecar, read when one asks for the details */
    const sayFile = () =>
      void sidecar(primary.sidecar).then((j) => {
        const rows = sidecarRows(j).filter(([k]) => ['Fixation', 'Embedding', 'Microscope', 'Pathology'].includes(k));
        side.textContent = rows.map(([k, v]) => `${k}: ${v}`).join(' · ');
        li.dataset.sidecar = j ? 'yes' : 'no';
      });
    /** its size in voxels: the finest level is looked at for this only */
    let grid = false;
    const sayGrid = () => {
      if (grid) return;
      grid = true;
      gridOf(primary).then(
        (n) => meta.append(` · grid ${n.map((v) => v.toLocaleString('en-US')).join(' x ')} voxels`),
        () => (grid = false), // asked again the next time
      );
    };
    const details = h(
      'button',
      {
        type: 'button',
        className: 'hw-ex-details',
        title: 'Details',
        'aria-label': `Details of ${nameOf(s)}`,
        'aria-expanded': 'false',
        onclick: () => {
          more.hidden = !more.hidden;
          details.setAttribute('aria-expanded', String(!more.hidden));
          if (more.hidden || entry) return;
          sayFile();
          sayParts();
          sayGrid();
        },
      },
      '▾',
    );
    const li = h(
      'li',
      { className: 'hw-ex-card', dataset: { key: s.key, set: s.dataset, sub: s.sub, sample: s.sample, stain: primary.stain } },
      gap && h('div', { className: 'hw-ex-gap note' }, gapText(gap)),
      img,
      h('div', { className: 'hw-ex-cap', 'aria-hidden': 'true' }, entry?.name || `${s.sub} · ${s.sample}`),
      h(
        'div',
        { className: 'hw-ex-body' },
        h(
          'div',
          { className: 'hw-ex-line' },
          canOpen(primary)
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'hw-ex-name hw-ex-open',
                  title: `Open ${nameOf(s)}${primary.stain ? ` (${primary.stain})` : ''}`,
                  onclick: () => void openNow(s, primary),
                },
                nameOf(s),
              )
            : h('b', { className: 'hw-ex-name' }, nameOf(s)),
          broken ? h('span', { className: 'hw-ex-mark', title: lost }, 'incomplete') : null,
          notesOf(s) ? h('span', { className: 'hw-ex-mark', title: notesOf(s) }, 'note') : null,
        ),
        stains,
      ),
      details,
      more,
    ) as HTMLLIElement & { hwLoad?: () => void };
    li.hwLoad = () => {
      if (entry) {
        const nothing = () => {
          img.textContent = 'no preview';
          li.dataset.thumb = 'none';
        };
        if (!entry.thumb) return nothing();
        li.dataset.thumb = 'yes';
        img.replaceChildren(h('img', { src: new URL(entry.thumb, collectionsUrl).href, alt: '', onerror: nothing }));
        return;
      }
      const own = pictureName(primary);
      if (withPicture.has(own)) {
        const src = sitePicture(primary);
        li.dataset.thumb = 'yes';
        const lost = () => {
          withPicture.delete(own);
          delete li.dataset.thumb;
          img.textContent = 'loading…';
          li.hwLoad!();
        };
        img.replaceChildren(h('img', { src, alt: '', onerror: lost }));
        return;
      }
      void thumbnail(primary, li).then((t) => {
        if (!t) {
          img.textContent = 'no preview';
          li.dataset.thumb = 'none';
          return;
        }
        img.replaceChildren(h('img', { src: t.url, alt: '' }));
        li.dataset.thumb = 'yes';
      });
    };
    if (io) io.observe(li);
    else li.hwLoad();
    return li;
  }

  const placed = (s: Sample): Facts['from'] =>
    s.stains[0]?.entry ? s.stains.find((x) => x.entry?.facts.position !== undefined)?.entry?.facts.from : positions[s.sub]?.[s.sample]?.[1];
  /** how its place along the brain is known */
  function placeText(s: Sample): string {
    const how = placed(s);
    if (how === 'measured') return 'place along the brain: measured';
    if (how === 'assumed') return 'place along the brain: from the samples beside it, not measured';
    return `place along the brain: ${how === 'stated' ? 'as the data state it' : 'not known'}`;
  }
  /** which places along the brain are measured, from the data at hand */
  function sayOrder() {
    const of = samples.filter((s) => !filters.dataset || s.dataset === filters.dataset);
    const subs = new Map<string, Sample[]>();
    for (const s of of) subs.set(`${s.dataset}/${s.sub}`, [...(subs.get(`${s.dataset}/${s.sub}`) ?? []), s]);
    const all = [...subs.values()];
    const measured = all.filter((l) => l.some((s) => placed(s) === 'measured'));
    const stated = all.filter((l) => !measured.includes(l) && l.some((s) => placed(s) === 'stated'));
    const counted = (n: number) => `${NUMBERS[n] ?? n} sample${n === 1 ? '' : 's'}`;
    const names = (l: Sample[][]) => (l.length > 4 ? `${l.length} subjects` : l.map((x) => x[0]!.sub).join(', '));
    const but = [...measured, ...stated]
      .map((l) => [l[0]!.sub, l.filter((s) => !placed(s)).length] as const)
      .filter(([, n]) => n)
      .map(([x, n]) => `${counted(n)} of ${x}`)
      .join(' and ');
    const rest = [measured.length + stated.length < all.length ? 'other subjects' : '', but].filter(Boolean);
    const numbered = of.some((s) => /\d/.test(s.stains[0]?.entry ? (s.stains[0].entry.facts.section ?? '') : s.sample));
    const tail = rest.length === 2 ? `${rest[0]}, and ${rest[1]},` : (rest[0] ?? '');
    // placed only by the samples beside them
    const beside = measured
      .map((l) => [l[0]!.sub, l.filter((s) => placed(s) === 'assumed').length] as const)
      .filter(([, n]) => n)
      .map(([x, n]) => `${counted(n)} of ${x} ${n === 1 ? 'is' : 'are'} placed by the samples beside ${n === 1 ? 'it' : 'them'}.`)
      .join(' ');
    const known = [
      measured.length ? `Measured for ${names(measured)}.` : '',
      beside && `${beside[0]!.toUpperCase()}${beside.slice(1)}`,
      stated.length ? `As the data state it for ${names(stated)}.` : '',
      tail && `${tail[0]!.toUpperCase()}${tail.slice(1)} stand by their number.`,
    ];
    orderNote.hidden = runningOf(arrangement.by) !== 'position' || !of.length;
    orderNote.textContent =
      measured.length || stated.length
        ? known.filter(Boolean).join(' ')
        : `The place along the brain is not known: samples stand by their ${numbered ? 'number' : 'name'}.`;
  }
  /** the stack of all images of the dataset that the list is filtered to: a dataset of its own, `001762-template` of 001762 */
  const stackHere = () =>
    filters.dataset ? samples.find((s) => s.dataset?.startsWith(`${filters.dataset}-`) && canOpen(s.stains[0]!)) : undefined;
  /** the dataset that the list is filtered to: its name, license and citation */
  function sayDataset() {
    const stack = stackHere();
    whole.hidden = !stack;
    whole.textContent = stack ? `All in one view: ${nameOfSet(stack.dataset!)}` : '';
    const one = datasets.find((x) => x.id === (filters.dataset ?? (datasets.length === 1 ? BUILT_IN.id : '')));
    const unlisted = othersThere && !one ? filters.dataset : undefined;
    title.textContent = one ? `DANDI ${dandisetOf(one.id)}: ${one.name}` : unlisted ? `DANDI ${unlisted}` : 'Samples of all datasets';
    const cite = one?.citations.length ? `Cite: ${one.citations.join(' And: ')}` : '';
    about.textContent = one
      ? [one.license && `License: ${one.license}.`, cite].filter(Boolean).join(' ')
      : unlisted
        ? 'Explore has no list of this dataset. "Clear" shows the samples of the others.'
        : '';
    about.hidden = !about.textContent;
    intro.hidden = !!filters.dataset && filters.dataset !== BUILT_IN.id; // it speaks of the built-in list
  }
  function renderList() {
    if (filters.dataset === BUILT_IN.id) readStrips(); // that dataset is opened
    sayDataset();
    sayOrder();
    shown = filterSamples(samples, filters);
    count.textContent = `${shown.length} of ${samples.length} samples`;
    const { dataset: set, sub, stain: st, region: reg } = filters;
    chosenText.textContent = [set && nameOfSet(set), sub, st, reg].filter(Boolean).join(' · ');
    clear.disabled = !Object.keys(filters).length;
    none.hidden = !samples.length || shown.length > 0;
    io?.disconnect(); // the cards being replaced (a filter keystroke, the live listing) stop being watched
    cards = [];
    list.replaceChildren(...rows());
    marked = '';
    mark();
    if (galleryShown) drawGallery();
  }
  interface Place {
    key: string;
    stain: string;
  }
  /** the sample on screen; null while one opens, an empty key for an image that the list does not have */
  function here(): Place | null {
    const at = d.onScreen();
    if (!at) return null;
    const { files } = at;
    if (!files) return { key: at.sub ? `${at.sub}/${tissueOf(at.sample, at.stain)}` : '', stain: at.stain };
    for (const x of samples) {
      const slab = x.stains.find((q) => isOpen(q.entry, files));
      if (slab) return { key: x.key, stain: slab.stain };
    }
    return { key: '', stain: '' };
  }
  // the sample on screen is marked in the list; `reveal`: also scrolled to (when it changed, or the panel did)
  let marked = '';
  function mark(reveal = false) {
    const at = here();
    const key = at ? `${at.key}/${at.stain}` : '';
    const byStain = underStains();
    if (key === marked && !reveal) return;
    const changed = key !== marked;
    marked = key;
    for (const li of list.children as HTMLCollectionOf<HTMLElement>) {
      const on = !!at && li.dataset.key === at.key && (!byStain || li.dataset.stain === at.stain);
      if (on) li.setAttribute('aria-current', 'true');
      else li.removeAttribute('aria-current');
      if (on && width === 'thumbs' && (reveal || changed)) li.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  // ------------------------------------------------------------ groups, order, gaps (arrange.ts)
  interface Shown {
    s: Sample;
    /** the stain its picture shows, and it opens with */
    primary: CatalogSlab;
    gap?: Gap | undefined;
  }
  /** the cards of the list from top to bottom */
  let cards: Shown[] = [];
  const COMPARE = { dataset: datasetOrder, subject: subjectOrder, contrast: stainOrder };
  /** the rows that the list is arranged from: one for a sample, or, under headings of stains, one for each of its images */
  function rowsFor(stain: string | undefined) {
    const { slabs: ofSlabs, photos, photoSections } = rowsOf(samples, positions);
    // photos stand at their own places, and only where photos are asked for: the other lists follow the slabs
    const all = underStains()
      ? [...ofSlabs, ...photos.filter((x) => !ofSlabs.some((y) => y.id === x.id))]
      : stain === PHOTO
        ? photos
        : ofSlabs;
    return { ofSlabs, photoSections, all };
  }
  /** what the heading of a group says */
  function headingOf(g: Group<Row>): string {
    const twice = g.key === 'subject' && new Set(samples.filter((x) => x.sub === g.value).map((x) => x.dataset)).size > 1;
    if (twice) return `${g.value} (${nameOfSet(g.items[0]!.s.dataset)})`;
    if (g.key === 'dataset' && g.value !== undefined) return nameOfSet(g.value);
    if (g.value === undefined) return NO_REGION;
    if (g.key === 'contrast' && STAIN_NOTES[g.value]) return `${g.value} (${STAIN_NOTES[g.value]})`;
    return g.key === 'date' ? monthOf(g.value) : g.value;
  }
  function rows(): Node[] {
    const { ofSlabs, photoSections, all } = rowsFor(filters.stain);
    // a gap is one in the tissue, not in what the filters leave: it shows where the section before it stands before it
    const along = (l: readonly Row[]) => {
      const sections = sectionsOf(l, COMPARE);
      return {
        gaps: runningOf(arrangement.by) === 'position' ? gapsOf(sections) : new Map<string, Gap>(),
        before: new Map(sections.slice(1).map((x, i) => [x.key, sections[i]!.key])),
      };
    };
    const [slabsAlong, photosAlong] = [along(ofSlabs), along(photoSections)];
    const byStain = underStains();
    const keep = new Set(shown);
    const kept = ofSlabs.filter((x) => keep.has(x.s));
    numbersAre = kept.length && kept.every((x) => x.slab.entry) ? 'Section' : BY_TEXT.section;
    order.show(arrangement.by, offeredFor(kept, EXPLORE_BY));
    const items = all.filter((x) => keep.has(x.s) && (!byStain || !filters.stain || x.slab.stain === filters.stain));
    const leaf = (g: Group<Row>, stain?: string): Node[] => {
      const seen = new Set<Sample>();
      const { gaps, before } = (stain ?? filters.stain) === PHOTO ? photosAlong : slabsAlong;
      let last = '';
      return g.items.flatMap((x) => {
        if (seen.has(x.s)) return [];
        seen.add(x.s);
        const key = sectionKey(x);
        const c: Shown = {
          s: x.s,
          primary: stain ? x.slab : openStain(x.s, filters.stain),
          gap: last ? gaps.get(before.get(key) === last ? key : before.get(last) === key ? last : '') : undefined,
        };
        last = key;
        cards.push(c);
        return [card(c)];
      });
    };
    const walk = (g: Group<Row>, depth: number, stain?: string): Node[] => {
      const st = g.key === 'contrast' ? g.value : stain;
      const inner = g.groups.length ? g.groups.flatMap((x) => walk(x, depth + 1, st)) : leaf(g, st);
      if (!g.key) return inner;
      const n = new Set(g.items.map((x) => x.s)).size;
      return [
        h(
          'li',
          { className: 'hw-ex-group', dataset: { depth: String(depth) } },
          h('b', {}, headingOf(g)),
          h('span', { className: 'note' }, ` ${n} sample${n === 1 ? '' : 's'}`),
        ),
        ...inner,
      ];
    };
    return arrange(items, arrangement.by, COMPARE).flatMap((g) => walk(g, 0));
  }

  // ------------------------------------------------------------ the gallery: one tile for each image, in the order of the list
  interface Image {
    s: Sample;
    x: CatalogSlab;
  }
  const images = new Map<string, Image>();
  const idOf = (s: Sample, x: CatalogSlab) => JSON.stringify([s.dataset, x.sub, x.sample, x.stain, x.entry?.path ?? '']);
  function tilesOf(keep: ReadonlySet<Sample>, only: string | undefined): GalleryItem[] {
    const byStain = underStains();
    const items = rowsFor(only).all.filter((x) => keep.has(x.s) && (!byStain || !only || x.slab.stain === only));
    const out = new Map<string, GalleryItem>();
    const walk = (g: Group<Row>, path: string[], stain?: string): void => {
      const st = g.key === 'contrast' ? g.value : stain;
      const under = g.key ? [...path, headingOf(g)] : path;
      if (g.groups.length) return g.groups.forEach((x) => walk(x, under, st));
      for (const s of new Set(g.items.map((x) => x.s)))
        for (const x of s.stains) {
          if (byStain && st !== undefined ? x.stain !== st : only && x.stain !== only) continue;
          const id = idOf(s, x);
          if (!out.has(id)) out.set(id, tileOf(id, s, x, under.join(' · ')));
        }
    };
    arrange(items, arrangement.by, COMPARE).forEach((g) => walk(g, []));
    return [...out.values()];
  }
  function tileOf(id: string, s: Sample, x: CatalogSlab, group: string): GalleryItem {
    images.set(id, { s, x });
    const e = x.entry;
    return {
      id,
      name: e?.name || nameOf(s),
      caption: named(s, x),
      group,
      picture: (signal, tile) => pictureFor(x, signal, tile),
      open: () => void openNow(s, x),
      link: e && 'neuroglancer' in e.open ? { url: e.open.neuroglancer, title: e.open.why } : undefined,
    };
  }
  const sitePicture = (x: CatalogSlab) => new URL(`${BUILT_IN.id}/slabs/${encodeURIComponent(pictureName(x))}.webp`, collectionsUrl).href;
  /** the pictures of the list, as far as they can be had now */
  function pictureFor(x: CatalogSlab, signal: AbortSignal, tile: HTMLElement): Promise<string | null> | string | null {
    if (x.entry) return x.entry.thumb ? new URL(x.entry.thumb, collectionsUrl).href : null;
    if (withPicture.has(pictureName(x))) return sitePicture(x);
    const hit = kept.get<Thumb>(`thumb:${x.sub}/${x.sample}/${x.stain}`);
    if (hit?.url.startsWith('data:image/')) return hit.url;
    // nothing is read from the archive while no image is open, and the gallery does not wait for that
    if (document.body.dataset.hwStart === '1') return null;
    return thumbnail(x, tile, signal).then((t) => t?.url ?? null);
  }

  // what can be done with the chosen images
  const ways = waysBar({ id: 'hw-ex-gal', open: (how) => openChosen(how) });
  const away = h('a', { target: '_blank', rel: 'noopener noreferrer', hidden: true }, 'Opens in Neuroglancer ↗');
  const alone = h('p', { className: 'note hw-ex-warn' });
  const acts = h('div', { className: 'hw-gal-acts' }, ways.element, away, alone);
  const gal_ = gallery({ id: 'hw-ex-gallery', word: { one: 'image', many: 'images' }, actions: acts });
  gal_.element.hidden = true;
  const chosenImages = (): Image[] => gal_.chosen().flatMap((i) => images.get(i.id) ?? []);
  /** several chosen: those that can be open with others; one chosen: that one, if this page opens it */
  const together = (l: readonly Image[]) => l.filter(({ x }) => (l.length > 1 ? canJoin(x) : canOpen(x)));
  // what opens together is of one dandiset and version: the page names all of its files by those of the first
  const setsOf = ({ x }: Image) =>
    x.entry && 'assets' in x.entry.open ? x.entry.open.assets.map((a) => `${a.dandiset}/${a.version}`) : [];
  const mixed = (l: readonly Image[]) => l.length > 1 && new Set(l.flatMap(setsOf)).size > 1;
  const describe = ({ s, x }: Image) => [x.entry?.name || nameOf(s), named(s, x)].filter(Boolean).join(', ');
  gal_.onChange(() => {
    const l = chosenImages();
    const joinable = together(l);
    const apart = mixed(joinable);
    const can = apart ? [] : joinable;
    ways.element.hidden = !can.length;
    ways.show(
      can.map((i) => ({
        zarr: !!i.x.entry && isZarrPath(i.x.entry.path),
        section: i.x.entry?.facts.section,
        name: describe(i),
      })),
    );
    const e = l.length === 1 ? l[0]!.x.entry : undefined;
    away.hidden = !(e && 'neuroglancer' in e.open);
    if (e && 'neuroglancer' in e.open) away.href = e.open.neuroglancer;
    const rest = l.length > 1 ? l.filter((i) => !joinable.includes(i)) : [];
    alone.hidden = !rest.length && !apart;
    const named_ = rest.slice(0, 3).map(describe).join('; ') + (rest.length > 3 ? `; and ${rest.length - 3} more` : '');
    alone.textContent = apart
      ? 'Images of different datasets cannot be open together yet.'
      : !rest.length
        ? ''
        : can.length
          ? `${rest.length} of the chosen ${rest.length === 1 ? 'opens' : 'open'} alone and ${rest.length === 1 ? 'is' : 'are'} left out here: ${named_}.`
          : `The chosen images open alone: choose one of them to open it.`;
  });
  function openChosen(how: How) {
    const can = together(chosenImages());
    if (mixed(can)) return;
    if (can.length === 1) void openNow(can[0]!.s, can[0]!.x);
    else if (can.length) void openSeveral(can, how);
  }
  function drawGallery() {
    gal_.show(tilesOf(new Set(shown), filters.stain), tilesOf(new Set(samples), undefined));
  }

  // ------------------------------------------------------------ next and previous
  // Steps go from the sample last asked for: the one on screen can be on its way, or it could not be shown. Several quick presses
  // move on at once and open only where they end. The stain stays the one the person chose, also past samples without it.
  const LIST_LIMIT_MS = 10000; // for each file of the other datasets: a server that does not answer holds up nothing
  const PRESSES = 250; // ms from the last press until the sample opens
  let asked: Place | null = null;
  let chosen = '';
  let failedAt = ''; // what stayed on screen when a step could not open its image: the next step goes on from there
  let serial = 0;
  let stepping = 0; // the step that has not opened yet, or 0
  let timer: ReturnType<typeof setTimeout> | undefined;
  let early = 0; // presses before the list is there
  const said = h('div', { id: 'hw-ex-said', role: 'status', hidden: true });
  document.body.append(said);
  let saidTimer: ReturnType<typeof setTimeout> | undefined;
  /** `stays`: until the next message */
  function tell(text: string, stays = false) {
    clearTimeout(saidTimer);
    said.textContent = text;
    said.hidden = !text;
    if (text && !stays) saidTimer = setTimeout(() => (said.hidden = true), 6000);
  }
  function go(by: number) {
    if ((builtInWanted() && !own.length) || !othersThere) {
      // a page opened from a link has no list yet
      if (!early) {
        tell('Loading the list of samples…');
        void (builtInWanted() ? listed : others_).then(() => {
          const n = early;
          early = 0;
          tell('');
          if (n) go(n);
        });
      }
      early += by;
      load();
      return;
    }
    const now = here();
    if (now && !stepping && !(failedAt && failedAt === now.key)) {
      if (asked && (now.key !== asked.key || now.stain !== asked.stain)) chosen = ''; // opened in another way
      asked = now;
    }
    const from = asked;
    if (!from?.key) return tell('The image on screen is not one of the samples of the list.');
    chosen ||= from.stain;
    const byStain = underStains();
    const is = (c: Shown) => c.s.key === from.key && (!byStain || c.primary.stain === from.stain);
    // what only Neuroglancer opens is passed over
    const to = stepIn(
      cards.filter((c) => canOpen(c.primary) || is(c)),
      is,
      by,
    );
    const was = samples.find((x) => x.key === from.key);
    if (!to)
      return tell(
        `${was ? nameOf(was) : 'The sample on screen'} is not in the list${Object.keys(filters).length ? ': the filters leave it out' : ''}.`,
      );
    if (is(to)) return tell(`This is the ${by > 0 ? 'last' : 'first'} sample of the list.`);
    const primary = byStain ? to.primary : openStain(to.s, chosen);
    const newSet = was && to.s.dataset !== was.dataset ? `Now dataset ${nameOfSet(to.s.dataset)}. ` : '';
    const newSub = !newSet && was && to.s.sub !== was.sub ? `Now subject ${to.s.sub}. ` : '';
    const other = newSet || newSub;
    const lacks =
      !byStain && chosen && primary.stain !== chosen
        ? `Sample ${to.s.sample} has no ${chosen}: ${primary.stain || 'its image'} is shown.`
        : '';
    tell((other + lacks).trim());
    asked = { key: to.s.key, stain: primary.stain };
    const mine = (stepping = ++serial);
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        void openNow(to.s, primary, false).finally(() => {
          if (stepping === mine) stepping = 0;
        }),
      PRESSES,
    );
  }

  async function beside(role: string, stain: string): Promise<OtherSlab> {
    load();
    await listed;
    const found = (s: Sample, p: CatalogSlab): OtherSlab => ({
      sub: s.sub,
      sample: p.sample,
      stain: p.stain,
      session: p.sessions[0] ?? '',
      skip: s.stains.flatMap((x) => x.broken),
    });
    if (role.startsWith('slab:')) {
      const [sub, sample, st] = role.slice(5).split('/');
      const s = samples.find((x) => x.sub === sub && stainsOf(x).some((q) => !q.entry && q.sample === sample));
      const p = s && (stainsOf(s).find((q) => q.stain === st) ?? stainsOf(s)[0]);
      return s && p ? found(s, p) : { no: `${sub} ${sample} is not in the list.` };
    }
    const at = here();
    const by = role === 'next' ? 1 : -1;
    const is = (c: Shown) => c.s.key === at?.key;
    // each sample once, also in a list by stain
    const slabs_ = cards.filter((c, i) => stainsOf(c.s).some((q) => !q.entry) && cards.findIndex((q) => q.s === c.s) === i);
    const to = stepIn(slabs_, is, by);
    if (!to) return { no: `This sample is not in the list${Object.keys(filters).length ? ': the filters leave it out' : ''}.` };
    if (is(to)) return { no: `This is the ${by > 0 ? 'last' : 'first'} sample of the list.` };
    return found(to.s, stainsOf(to.s).find((q) => q.stain === stain) ?? openStain(to.s, stain));
  }

  /** the values to choose from: those of the chosen dataset. A value that the list does not have stays, says so, and can be taken off. */
  function fillFilters() {
    const o = filterOptions(filterSamples(samples, filters.dataset ? { dataset: filters.dataset } : {}));
    type Say = (v: string) => string;
    const put = (sel: HTMLSelectElement, k: keyof Filters, all: string, values: string[], note: Say = () => '', name?: Say) => {
      const v = filters[k];
      const gone = v && !values.includes(v) ? [v] : [];
      fill(
        sel,
        all,
        [...gone, ...values],
        (x) => (gone.includes(x) ? (othersThere ? ' (not in this list)' : ' (loading…)') : note(x)),
        name,
      );
      sel.value = v ?? '';
    };
    const sets = datasets.map((x) => x.id);
    put(fSet.s, 'dataset', 'all datasets', sets, (v) => `: ${nameOfSet(v)}`, dandisetOf);
    fSet.wrap.hidden = sets.length < 2 && !filters.dataset;
    put(fSub.s, 'sub', 'all subjects', o.subs);
    put(fStain.s, 'stain', 'all stains', o.stains, (v) => (STAIN_NOTES[v] ? ` (${STAIN_NOTES[v]})` : ''));
    put(fRegion.s, 'region', 'all regions', o.regions);
  }
  const get = async (file: string): Promise<unknown> => {
    const res = await fetch(new URL(file, collectionsUrl).href, { signal: AbortSignal.timeout(LIST_LIMIT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  /** the datasets of datasets/collections/index.json; one that cannot be read is left out, and the page says so */
  async function loadCollections(): Promise<void> {
    const index = parseIndex(await get('index.json').catch(() => null));
    const more = index.filter((x) => x.id !== BUILT_IN.id && x.entries);
    const got = await Promise.all(
      more.map((x) =>
        get(x.entries)
          .then((j) => parseEntries(j, x.id))
          .catch((e: unknown) => {
            tell(`The list of ${x.name} could not be read (${e instanceof Error ? e.message : String(e)}).`);
            return null;
          }),
      ),
    );
    const line = index.find((x) => x.id === BUILT_IN.id);
    datasets = [line?.citations.length ? { ...BUILT_IN, license: line.license || BUILT_IN.license, citations: line.citations } : BUILT_IN];
    datasets.push(...more.filter((_, i) => got[i]));
    others = slabsOfEntries(got.flatMap((g) => g?.entries ?? []));
    othersThere = true;
    joinLists();
    fillFilters();
    renderList();
  }

  function fill(sel: HTMLSelectElement, all: string, values: string[], note: (v: string) => string = () => '', name = (v: string) => v) {
    sel.replaceChildren(h('option', { value: '' }, all), ...values.map((v) => h('option', { value: v }, name(v) + note(v))));
  }

  // ------------------------------------------------------------ open
  let openings = 0;
  /** `choice`: the person chose this stain (a card, a stain's button), not a step along the list. `leavesList`: the full list closes.
   *  Resolves to the number of this opening (see `openings`), 0 when it did not start */
  async function openNow(
    s: Sample,
    primary: CatalogSlab,
    choice = true,
    part?: { session: string; strip?: string },
    leavesList = true,
    say = '',
  ): Promise<number> {
    if (choice) {
      clearTimeout(timer);
      stepping = 0;
      tell('');
    }
    if (!d.shell.openSample) {
      d.log('this page cannot open a sample by name (an older shell)', 'error');
      return 0;
    }
    const e = primary.entry;
    if (e && (!('assets' in e.open) || !d.shell.openEntry)) {
      d.log('this page cannot open this image yet', 'error');
      return 0;
    }
    const chans = e || part?.strip ? [] : channelsWith(s, primary).map((x) => x.stain);
    let n = 0;
    // an image of the same subject in the same dataset: the place stays, when both have the same voxels
    const at = here();
    const now = samples.find((x) => x.key === at?.key);
    const same = !!e && now?.sub === s.sub && now.stains[0]?.entry?.dataset === e.dataset;
    const opening = () => {
      n = ++openings; // only the latest choice may say what is open
      failedAt = '';
      if (e && leavesList) tell('');
      opened = s;
      openedPart = part;
      asked = { key: s.key, stain: primary.stain };
      if (choice) chosen = primary.stain;
      document.body.dataset.hwExploreOpening = '1';
      renderOpened(primary);
      if (leavesList) show('view');
    };
    try {
      if (e && 'assets' in e.open) {
        if (leavesList) tell(`Opening ${nameOf(s)}…`, true); // else the view says it, and the list may have to say something
        const view = e.open.asCard ? datasets.find((x) => x.id === e.dataset)?.view : undefined;
        await d.shell.openEntry!({
          assets: e.open.assets,
          facts: e.open.assets.length === 1 ? [e.facts] : [],
          opening,
          same,
          choice,
          say,
          view,
        });
        if (n && n === openings) renderOpened(primary);
        else if (!n && said.textContent === `Opening ${nameOf(s)}…`) tell('');
        return n;
      }
      await d.shell.openSample({
        sub: s.sub,
        sample: primary.sample,
        stain: primary.stain,
        session: part?.session ?? primary.sessions[0],
        ...(part?.strip ? { strip: part.strip } : {}),
        channels: chans,
        skip: s.stains.flatMap((x) => x.broken),
        opening,
      });
      if (n === openings) renderOpened(primary);
    } catch (err) {
      const why = `Could not open ${nameOf(s)}: ${err instanceof Error ? err.message : String(err)}`;
      d.log(why, 'error');
      if (e) {
        failedAt = here()?.key ?? '';
        tell(why);
      }
    } finally {
      if (n === openings) delete document.body.dataset.hwExploreOpening;
    }
    return n;
  }
  /** the images of the gallery together, opened as "Open" opens them; the filters of the list stay */
  async function openSeveral(l: readonly Image[], how: How) {
    const openers = d.shell.openers;
    if (!openers) return d.log('this page cannot open several images (an older shell)', 'error');
    clearTimeout(timer);
    stepping = 0;
    const said_ = `Opening ${l.length} images…`;
    tell(said_, true);
    let n = 0;
    try {
      await openers.image({
        dataset: l[0]!.s.dataset,
        assets: l.flatMap(({ x }) => (x.entry && 'assets' in x.entry.open ? x.entry.open.assets : [])),
        facts: l.map(({ x }) => x.entry!.facts),
        how,
        keep: true,
        opening: () => {
          n = ++openings;
          failedAt = '';
          asked = null;
          tell('');
          document.body.dataset.hwExploreOpening = '1';
          forget();
          show('view');
        },
      });
      if (!n && said.textContent === said_) tell('');
    } catch (err) {
      const why = `These images could not be opened: ${err instanceof Error ? err.message : String(err)}`;
      d.log(why, 'error');
      tell(why);
    } finally {
      if (n && n === openings) delete document.body.dataset.hwExploreOpening;
    }
  }
  function stripsText(p: CatalogSlab): string {
    if (!openedPart) return String(p.strips);
    const { session, strip } = openedPart;
    const a = acquisitionsOf(builtInStrips(), p, p.broken).find((x) => x.session === session);
    return strip ? `strip ${a?.strips.find((r) => r.zarr === strip)?.chunk ?? ''} of ${a?.count ?? ''}` : String(a?.count ?? '');
  }
  /** the page starts on the list of one of the other datasets: its first image opens beside it, and says `say`. False when nothing is
   *  on screen or on its way. What the person opens meanwhile wins (#379): from the list, or a slab or image from a file or the menu,
   *  also when the first image was on its way already. The first image waits while that opens, and opens when it could not be opened */
  async function openFirst(say = ''): Promise<boolean> {
    load();
    await others_;
    let mine = 0; // the opening of the first image (see `openings`)
    for (let tried = false; ; tried = true) {
      let waited = false;
      for (; d.openingElsewhere(); waited = true) await new Promise((r) => setTimeout(r, 200));
      if (openings > mine || d.onScreen()) return true; // the person chose in the list, or something is on screen
      if (tried && !waited) return false; // the first image could not be opened
      const first = cards.find((c) => c.s.dataset === filters.dataset && canOpen(c.primary));
      if (!first) return false;
      const before = openings;
      mine = (await openNow(first.s, first.primary, false, undefined, false, say)) || before;
    }
  }
  /** what was asked for of the sample, when not the usual */
  let openedPart: { session: string; strip?: string } | undefined;
  function renderOpened(primary: CatalogSlab) {
    const s = opened;
    if (!s) return;
    vTitle.textContent = nameOf(s);
    metaHead.textContent = 'Sample';
    vImages.replaceChildren(...(s.stains.length > 1 ? chips(s, primary) : []));
    vNote.textContent = notesOf(s);
    vNote.hidden = !vNote.textContent;
    const rows: [string, string][] = [
      ['Dataset', datasets.length > 1 ? nameOfSet(s.dataset) : ''],
      ['Subject', s.sub],
      ['Sample', s.sample],
      ['Main stain', primary.stain === PHOTO ? '' : primary.stain + (STAIN_NOTES[primary.stain] ? ` (${STAIN_NOTES[primary.stain]})` : '')],
      [
        'All stains',
        stainsOf(s)
          .map((x) => x.stain)
          .join(', '),
      ],
      [
        'Acquired',
        primary.entry?.date ?? (openedPart ? [openedPart.session] : primary.sessions).map(sessionDate).filter(Boolean).join(', '),
      ],
      ['Strips', primary.entry ? '' : stripsText(primary)],
      ['Voxel', formatVoxel(primary.voxel)],
      ['Size (this stain)', formatBytes(primary.bytes)],
      ['Region', primary.region ?? (primary.entry ? '' : NO_REGION)],
      ['File', primary.entry?.path ?? ''],
    ];
    vMeta.replaceChildren(...rows.filter(([, v]) => v).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
    sideHead.hidden = vSide.hidden = !!primary.entry;
    if (primary.entry) return;
    vSide.replaceChildren(h('dd', { className: 'note' }, 'Loading…'));
    void sidecar(primary.sidecar).then((j) => {
      if (opened !== s) return;
      const r = sidecarRows(j);
      vSide.replaceChildren(
        ...(r.length ? r.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]) : [h('dd', { className: 'note' }, 'No sidecar.')]),
      );
    });
  }
  /** a view that did not come from the list has no sample to name */
  function nameOpened() {
    if (opened) return;
    vTitle.textContent = 'The view you opened';
    metaHead.textContent = 'Image';
    sideHead.hidden = true;
  }
  function tick() {
    mark();
    if (state !== 'view') return;
    // another slab was chosen elsewhere (the pickers, a project file): what is written here is not about it any more
    const at = here();
    if (opened && at && at.key !== opened.key) forget();
  }
  function forget() {
    opened = null;
    vMeta.replaceChildren();
    vSide.replaceChildren();
    vImages.replaceChildren();
    vNote.hidden = true;
    nameOpened();
  }

  // ------------------------------------------------------------ load
  let settle!: () => void;
  let list_!: () => void;
  let othersDone!: () => void;
  // samples are there: the built-in ones (the snapshot, or the live listing), and those of the other datasets
  const others_ = new Promise<void>((r) => (othersDone = r));
  const listed = Promise.all([new Promise<void>((r) => (list_ = r)), others_]);
  const ready = new Promise<void>((r) => (settle = r));
  let loading = false;
  let builtIn = false;
  function showCatalog(cat: Catalog, snapshot: Catalog, why: string, reading = true) {
    intro.dataset.source = cat.live ? 'live' : why === '' ? 'snapshot-pending' : 'snapshot';
    slabs = cat.slabs;
    own = samplesOf(slabs);
    joinLists();
    const o = filterOptions(own);
    fillFilters();
    intro.textContent =
      `${own.length} samples (slabs) from ${o.subs.length} subjects, ${o.stains.length} stains, streamed from DANDI ` +
      `${cat.dandiset}. Pick one to open it in the viewer with its channels. ` +
      (cat.live
        ? [
            `Listed from the list of files that DANDI wrote on ${cat.built || 'an unknown date'}.`,
            siteFiles(new URL('./', d.catalogUrl).href).note,
          ]
            .filter(Boolean)
            .join(' ')
        : why === ''
          ? `The catalog snapshot of ${snapshot.built || 'unknown date'}${reading ? "; reading DANDI's list of files…" : '.'}`
          : `${why}. This is the catalog snapshot of ${snapshot.built || 'unknown date'}.`);
    if (why) {
      const again = h('button', { type: 'button', id: 'hw-ex-again' }, 'Try again');
      again.onclick = () =>
        void siteFiles(new URL('./', d.catalogUrl).href)
          .load()
          .catch(() => {});
      intro.append(' ', again);
    }
    // where the list is from stands with the filters; that DANDI did not answer stays in sight
    if (why) about.after(intro);
    else filterPanel.append(intro);
    renderList();
    list_();
  }
  function load() {
    if (!loading) {
      loading = true;
      void loadCollections().finally(() => {
        othersDone();
        if (!builtInWanted()) settle();
      });
    }
    if (builtIn || !builtInWanted()) return;
    builtIn = true;
    void (async () => {
      try {
        const files = siteFiles(new URL('./', d.catalogUrl).href);
        const [catJson, placeJson, photos, small] = await Promise.all([
          fetch(d.catalogUrl).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`catalog: HTTP ${r.status}`)))),
          fetch(new URL('positions.json', d.catalogUrl).href)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null), // the order is then that of the numbers
          get(BUILT_IN.entries)
            .then((j) => parseEntries(j, BUILT_IN.id).entries)
            .catch(() => []), // the slabs stand without them
          get(`${BUILT_IN.id}/slabs.json`).catch(() => null), // their pictures are then made from the archive
        ]);
        pictures = slabsOfEntries(photos);
        const names = (small as { slabs?: unknown } | null)?.slabs;
        withPicture = new Set(Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : []);
        positions = parsePositions(placeJson);
        builtInStrips = () => files.stripsOfDataset(BUILT_IN.id);
        const snapshot = parseCatalog(catJson);
        const list = async (reading: Promise<unknown>) => {
          showCatalog(snapshot, snapshot, ''); // the snapshot at once; DANDI's list replaces it when it is read
          try {
            await reading;
            const listed = files.files(BUILT_IN.id);
            const written = files.written(BUILT_IN.id);
            const live = liveCatalog(
              listed.filter((a) => a.zarr),
              listed.filter((a) => a.blob),
              snapshot,
              builtInStrips(),
              written ? new Date(written).toISOString().slice(0, 10) : '',
            );
            if (!live.slabs.length) throw new Error('DANDI lists no slab that this page can open');
            showCatalog(live, snapshot, '');
          } catch (e) {
            showCatalog(snapshot, snapshot, (e as Error).message || 'unknown error');
          }
        };
        showCatalog(snapshot, snapshot, '', false);
        let listing: Promise<void> | undefined;
        files.whenRead((reading) => (listing = list(reading)));
        let asked = false;
        readStrips = () => {
          if (asked) return;
          asked = true;
          files.load().catch(() => {}); // said by `list`
        };
        if (filters.dataset === BUILT_IN.id) readStrips();
        await listing;
      } catch (e) {
        intro.textContent = `The catalog is unavailable (${e instanceof Error ? e.message : String(e)}); reload the page to try again.`;
      } finally {
        settle();
      }
    })();
  }

  return {
    browse,
    gallery: gal_.element,
    get galleryShown() {
      return galleryShown;
    },
    view,
    noteSlot,
    infoSlot,
    get state() {
      return state;
    },
    show,
    get shown() {
      return shown;
    },
    get opened() {
      return opened;
    },
    ready,
    openFirst,
    go,
    beside,
    tick,
    setWidth,
    setActive,
    follow,
  };
}
