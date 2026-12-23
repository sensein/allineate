// Explore mode (issue #150): a browser for DANDI 000108. The list (subjects, samples, stains, key metadata, a thumbnail
// each) is listed live from the DANDI API (paged and bounded, no credentials or referrer, checked in catalog.ts, kept for
// the browser session), or from the snapshot demo/catalog.json when the API does not answer. A sample's sidecar and its
// zarr metadata are fetched from DANDI's S3 bucket when its card scrolls into view, and kept for the browser session
// (sessionStorage), so nothing is downloaded wholesale and a metadata request is made once. The thumbnail is the slab's
// coarsest pyramid level, its middle plane, rendered here.
// Nothing is fetched until the list is on screen: the catalog loads the first time Explore shows its list (not when the page
// opens from a link or in another mode), thumbnails are made one or two at a time when the page is idle, and they wait
// while the list is hidden (another mode, or the viewing layout), so they never compete with the viewer or a model run.
// The snapshot is listed at once; the live listing replaces it when it arrives.
// "Open" selects the slab in the shell's pickers and opens it with the other stains of its acquisition as channels; the
// mode then shows the viewing layout (the sample's details and channels beside a large view).
//
// DOM is built with createElement / textContent only (dom.ts): sample ids, stains and sidecar text are data.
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
  parseCatalog,
  samplesOf,
  sessionDate,
  sidecarRows,
  STAIN_NOTES,
  LISTING_MAX_PAGES,
  liveCatalog,
  listingUrl,
  parseListingPage,
  type Catalog,
  type CatalogSlab,
  type ListedAsset,
  type Filters,
  type Sample,
} from './catalog.js';
import { h } from './dom.js';
import type { ListWidth } from './pane.js';

export interface Channel {
  stain: string;
  layer: string;
}
export interface OpenedSample {
  channels?: Channel[];
  /** what is on screen, set together with its layers */
  at?: { sub: string; stain: string; sample: string; session: string };
}
export interface ExploreShell {
  openSample?(o: {
    sub: string;
    sample: string;
    stain: string;
    session?: string;
    channels?: string[];
    skip?: string[];
    /** called when the slab on screen is about to go; not called when the person stays with it (unsaved work) */
    opening?: () => void;
  }): Promise<OpenedSample | null>;
}
export interface ExploreDeps {
  shell: ExploreShell;
  /** show or hide image layers by name (the viewer's eye toggle) */
  setLayersVisible(names: string[], on: boolean): void;
  /** the layers in the view now, with their visibility */
  layers(): { name: string; visible?: boolean }[];
  /** the channels of what the shell opened last (also a link's view) */
  currentChannels(): Channel[];
  /** the slab on screen, or null while one is being opened */
  onScreen(): OpenedSample['at'] | null;
  /** called when the list or the viewing layout is shown, so the page can relayout */
  onState(state: ExploreState): void;
  /** switch to another mode ("Show all controls" opens Workbench) */
  goMode(mode: 'workbench' | 'annotate' | 'compare'): void;
  /** a status message (errors from opening a sample) */
  log(msg: string, kind?: 'info' | 'error'): void;
  catalogUrl: string;
}
export type ExploreState = 'browse' | 'view';
export interface ExploreApi {
  browse: HTMLElement;
  view: HTMLElement;
  /** where the viewing layout holds the channel manager (#18), below the channel boxes; the page moves it in */
  chanSlot: HTMLElement;
  readonly state: ExploreState;
  show(s: ExploreState): void;
  /** the samples in the list now (after the filters) */
  readonly shown: Sample[];
  readonly opened: Sample | null;
  /** settles once the catalog is listed (it starts loading the first time the list is shown) */
  ready: Promise<void>;
  /** keep the channel boxes in step with the viewer's own eye toggles */
  tick(): void;
  /** the width of the panel (#272): with thumbnails only, the list stays beside the opened sample */
  setWidth(w: ListWidth): void;
  /** whether Explore is the page's mode now: its list loads, and its thumbnails are made, only while it is shown */
  setActive(on: boolean): void;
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
  shape: number[];
}
/** the stain's slab ids for the shell's default acquisition (its first session), as the shell would open it */
/** every asset matching `glob`, paged from the DANDI API: at most LISTING_MAX_PAGES pages, each checked; `signal` ends it */
async function listAll(glob: string, signal: AbortSignal): Promise<ListedAsset[]> {
  const out: ListedAsset[] = [];
  let url: string | null = listingUrl(glob);
  for (let i = 0; i < LISTING_MAX_PAGES && url; i++) {
    const r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const page = parseListingPage(await r.json());
    out.push(...page.results);
    url = page.next;
  }
  if (url) throw new Error(`more than ${LISTING_MAX_PAGES} pages`);
  return out;
}

type AssetRow = { zarr: string; sub: string; sample: string; stain: string; session: string; chunk: number };
let assets: AssetRow[] | null = null;
const thumbs = new Map<string, Promise<Thumb | null>>();
// Thumbnails: at most THUMB_CONCURRENCY at a time, those in sight first, each started when the page is idle and only while the
// list is on screen (listShown); a hidden list pauses the queue (jobs already running finish), showing it again resumes it.
const THUMB_CONCURRENCY = 2;
let running = 0;
const queue: { key: string; run: () => Promise<void> }[] = [];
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
function pump(): void {
  // a slot takes its job once the page is idle: what is in sight may have changed by then
  for (let free = Math.min(THUMB_CONCURRENCY - running, queue.length); listShown && free > 0; free--) {
    running++;
    void idle()
      .then(() => {
        if (!listShown || !queue.length) return undefined;
        return queue
          .splice(
            Math.max(
              0,
              queue.findIndex((q) => inSight(q.key)),
            ),
            1,
          )[0]!
          .run();
      })
      .finally(() => {
        running--;
        pump();
      });
  }
}
const limited = <T>(key: string, f: () => Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    queue.push({ key, run: () => f().then(resolve, reject) });
    pump();
  });
function thumbnail(slab: CatalogSlab, card: HTMLElement): Promise<Thumb | null> {
  const key = `${slab.sub}/${slab.sample}/${slab.stain}`;
  cardOf.set(key, card);
  const hit = kept.get<Thumb>('thumb:' + key);
  if (hit && typeof hit.url === 'string' && hit.url.startsWith('data:image/')) return Promise.resolve(hit);
  let p = thumbs.get(key);
  if (!p) {
    p = limited(key, async () => {
      const ses = slab.sessions[0];
      const ids = (assets ?? [])
        .filter(
          (a) =>
            a.sub === slab.sub && a.sample === slab.sample && a.stain === slab.stain && a.session === ses && !slab.broken.includes(a.zarr),
        )
        .sort((a, b) => a.chunk - b.chunk)
        .map((a) => a.zarr);
      if (!ids.length) return null;
      const src = new Slab(ids);
      await src.init();
      const L = src.levels[src.top]!;
      const [nz, ny, nx] = L.shape as [number, number, number];
      if (ny * nx > 4e6) return null; // the coarsest level is still large: no thumbnail rather than a big download
      const z = Math.floor(nz / 2);
      const v = await src.crop(src.top, z, z + 1, 0, ny, 0, nx);
      const t = { url: render(v, nx, ny), shape: src.levels[0]!.shape.slice() };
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
/** log intensities -> a gray JPEG, windowed between the 2nd and the 99.7th percentile of the tissue */
function render(v: Float32Array, nx: number, ny: number): string {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(v.length / 20000));
  for (let i = 0; i < v.length; i += step) if (v[i]! > 0) sample.push(v[i]!);
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.02)] ?? 0;
  const hi = sample[Math.floor(sample.length * 0.997)] ?? 1;
  const c = h('canvas', { width: nx, height: ny });
  const g = c.getContext('2d')!;
  const im = g.createImageData(nx, ny);
  for (let i = 0; i < nx * ny; i++) {
    const u = Math.round(255 * Math.min(1, Math.max(0, (v[i]! - lo) / Math.max(hi - lo, 1e-6))));
    im.data[4 * i] = im.data[4 * i + 1] = im.data[4 * i + 2] = u;
    im.data[4 * i + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  const w = Math.min(nx, 320);
  const out = h('canvas', { width: w, height: Math.max(1, Math.round((ny * w) / nx)) });
  out.getContext('2d')!.drawImage(c, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.8);
}

const select = (id: string, label: string, onchange: () => void) => {
  const s = h('select', { id, onchange });
  return { s, wrap: h('label', { className: 'hw-ex-filter' }, h('span', {}, label), s) };
};

export function buildExplore(d: ExploreDeps): ExploreApi {
  let samples: Sample[] = [];
  let shown: Sample[] = [];
  let opened: Sample | null = null;
  let state: ExploreState = 'browse';
  const filters: Filters = {};

  // ------------------------------------------------------------ the list
  const intro = h('p', { className: 'note', id: 'hw-ex-intro' }, 'Loading the catalog of DANDI 000108…');
  const fSub = select('hw-ex-sub', 'Subject', () => setFilter('sub', fSub.s.value));
  const fStain = select('hw-ex-stain', 'Stain', () => setFilter('stain', fStain.s.value));
  const fRegion = select('hw-ex-region', 'Region', () => setFilter('region', fRegion.s.value));
  const fText = h('input', {
    type: 'search',
    id: 'hw-ex-text',
    placeholder: 'sample id',
    autocomplete: 'off',
    spellcheck: false,
    maxLength: 64,
    oninput: () => setFilter('text', fText.value),
  });
  const count = h('p', { className: 'note', id: 'hw-ex-count' });
  const clear = h('button', { type: 'button', id: 'hw-ex-clear', onclick: () => clearFilters() }, 'Clear filters');
  const list = h('ul', { id: 'hw-ex-list', 'aria-label': 'samples' });
  const none = h('p', { className: 'note', id: 'hw-ex-none', hidden: true }, 'No sample matches the filters. › shows them.'); // with thumbnails only
  const allControls = h(
    'button',
    {
      type: 'button',
      id: 'hw-ex-all',
      title: 'The full control panel (data pickers, models, display) is in Workbench',
      onclick: () => d.goMode('workbench'),
    },
    'Show all controls',
  );
  const browse = h(
    'div',
    { className: 'hw-panel', id: 'hw-explore', dataset: { for: 'explore', area: 'left', explore: 'browse' } },
    h('h3', {}, 'DANDI 000108: light-sheet human brain'),
    intro,
    h(
      'div',
      { className: 'hw-ex-filters' },
      fSub.wrap,
      fStain.wrap,
      fRegion.wrap,
      h('label', { className: 'hw-ex-filter' }, h('span', {}, 'Search'), fText),
    ),
    h('div', { className: 'hw-ex-bar' }, count, clear, allControls),
    none,
    list,
  );

  // ------------------------------------------------------------ the opened sample
  const back = h('button', { type: 'button', id: 'hw-ex-back', onclick: () => show('browse') }, '‹ All samples');
  const vTitle = h('h3', { id: 'hw-ex-title' });
  const chans = h('div', { id: 'hw-ex-channels', role: 'group', 'aria-label': 'channels' });
  const chanSlot = h('div', { id: 'hw-ex-chanslot', className: 'hw-chanslot' });
  const vMeta = h('dl', { id: 'hw-ex-meta', className: 'hw-ex-dl' });
  const vSide = h('dl', { id: 'hw-ex-sidecar', className: 'hw-ex-dl' });
  const view = h(
    'div',
    { className: 'hw-panel', id: 'hw-explore-view', dataset: { for: 'explore', area: 'left', explore: 'view' } },
    back,
    vTitle,
    h('h4', {}, 'Channels'),
    h(
      'p',
      { className: 'note' },
      'Stains imaged in the same acquisition, one image layer each: tick to show. Colors, windows and presets below.',
    ),
    chans,
    chanSlot,
    h('h4', {}, 'Sample'),
    vMeta,
    h('h4', {}, 'From the sidecar'),
    vSide,
    h(
      'div',
      { className: 'hw-row hw-ex-next' },
      h('button', { type: 'button', onclick: () => d.goMode('annotate') }, 'Annotate'),
      h('button', { type: 'button', onclick: () => d.goMode('compare') }, 'Compare'),
      h('button', { type: 'button', onclick: () => d.goMode('workbench') }, 'All controls'),
    ),
  );

  let active = false;
  let width: ListWidth = 'list';
  function show(s: ExploreState) {
    state = s;
    document.body.dataset.hwExplore = s;
    d.onState(s);
    if (s === 'view') renderChannels();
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
    const on = active && (width === 'thumbs' || (width === 'list' && state === 'browse'));
    setListShown(on);
    if (on) load();
  }

  function setFilter(k: keyof Filters, v: string) {
    if (v) filters[k] = v;
    else delete filters[k];
    renderList();
  }
  function clearFilters() {
    for (const k of Object.keys(filters) as (keyof Filters)[]) delete filters[k];
    fSub.s.value = fStain.s.value = fRegion.s.value = fText.value = '';
    renderList();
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

  function card(s: Sample): HTMLLIElement {
    const primary = openStain(s, filters.stain);
    const img = h(
      'button',
      {
        type: 'button',
        className: 'hw-ex-thumb',
        title: `Open ${s.sub} sample ${s.sample} (${primary.stain}). The picture is the coarsest level, middle plane.`,
        'aria-label': `Open ${s.sub} sample ${s.sample}, ${primary.stain}`,
        onclick: (e: MouseEvent) => {
          if (e.detail) (e.currentTarget as HTMLElement).blur(); // after a mouse click the keys belong to the viewer
          void openNow(s, primary);
        },
      },
      'loading…',
    );
    const stains = h(
      'div',
      { className: 'hw-ex-stains' },
      ...s.stains.map((x) =>
        h(
          'button',
          {
            type: 'button',
            className: 'hw-ex-stain',
            title: `Open with ${x.stain}${STAIN_NOTES[x.stain] ? ' (' + STAIN_NOTES[x.stain] + ')' : ''} as the main channel`,
            dataset: { stain: x.stain },
            'aria-pressed': String(x === primary),
            onclick: () => void openNow(s, x),
          },
          x.stain,
        ),
      ),
    );
    const meta = h(
      'p',
      { className: 'hw-ex-meta' },
      [
        `${s.stains.length} stain${s.stains.length > 1 ? 's' : ''}`,
        `${s.strips} strips`,
        formatVoxel(s.voxel) && `voxel ${formatVoxel(s.voxel)}`,
        formatBytes(s.bytes),
        `region: ${s.region ?? NO_REGION}`,
        s.date && `acquired ${s.date}`,
      ]
        .filter(Boolean)
        .join(' · '),
    );
    const side = h('p', { className: 'hw-ex-side note' });
    const broken = s.stains.reduce((n, x) => n + x.broken.length, 0);
    const warn = broken
      ? h(
          'p',
          { className: 'note hw-ex-warn' },
          `${broken} strip${broken > 1 ? 's have' : ' has'} no metadata on DANDI (an incomplete upload) and is left out.`,
        )
      : null;
    const li = h(
      'li',
      { className: 'hw-ex-card', dataset: { sub: s.sub, sample: s.sample } },
      img,
      h('div', { className: 'hw-ex-cap', 'aria-hidden': 'true' }, `${s.sub} · ${s.sample}`),
      h(
        'div',
        { className: 'hw-ex-body' },
        h('b', { className: 'hw-ex-name' }, `${s.sub} · sample ${s.sample}`),
        stains,
        meta,
        side,
        warn,
        h(
          'button',
          { type: 'button', className: 'hw-ex-open primary', onclick: () => void openNow(s, primary) },
          `Open (${primary.stain})`,
        ),
      ),
    ) as HTMLLIElement & { hwLoad?: () => void };
    li.hwLoad = () => {
      void sidecar(primary.sidecar).then((j) => {
        const rows = sidecarRows(j).filter(([k]) => ['Fixation', 'Embedding', 'Microscope', 'Pathology'].includes(k));
        side.textContent = rows.map(([k, v]) => `${k}: ${v}`).join(' · ');
        li.dataset.sidecar = j ? 'yes' : 'no';
      });
      void thumbnail(primary, li).then((t) => {
        if (!t) {
          img.textContent = 'no preview';
          li.dataset.thumb = 'none';
          return;
        }
        img.replaceChildren(h('img', { src: t.url, alt: '' }));
        li.dataset.thumb = 'yes';
        meta.append(` · grid ${t.shape.map((n) => n.toLocaleString('en-US')).join(' x ')} voxels`);
      });
    };
    if (io) io.observe(li);
    else li.hwLoad();
    return li;
  }

  function renderList() {
    shown = filterSamples(samples, filters);
    count.textContent = `${shown.length} of ${samples.length} samples`;
    clear.disabled = !Object.keys(filters).length;
    none.hidden = !samples.length || shown.length > 0;
    io?.disconnect(); // the cards being replaced (a filter keystroke, the live listing) stop being watched
    list.replaceChildren(...shown.map(card));
    marked = '';
    mark();
  }
  // the sample on screen is marked in the list; `reveal`: also scrolled to (when it changed, or the panel did)
  let marked = '';
  function mark(reveal = false) {
    const at = d.onScreen();
    const key = at ? `${at.sub}/${at.sample}` : '';
    if (key === marked && !reveal) return;
    const changed = key !== marked;
    marked = key;
    for (const li of list.children as HTMLCollectionOf<HTMLElement>) {
      const on = !!at && li.dataset.sub === at.sub && li.dataset.sample === at.sample;
      if (on) li.setAttribute('aria-current', 'true');
      else li.removeAttribute('aria-current');
      if (on && width === 'thumbs' && (reveal || changed)) li.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function fill(sel: HTMLSelectElement, all: string, values: string[], note: (v: string) => string = () => '') {
    sel.replaceChildren(h('option', { value: '' }, all), ...values.map((v) => h('option', { value: v }, v + note(v))));
  }

  // ------------------------------------------------------------ open
  let openings = 0;
  async function openNow(s: Sample, primary: CatalogSlab) {
    if (!d.shell.openSample) return d.log('this page cannot open a sample by name (an older shell)', 'error');
    const chans = channelsWith(s, primary).map((x) => x.stain);
    let n = 0;
    const opening = () => {
      n = ++openings; // only the latest choice may say what is open
      opened = s;
      document.body.dataset.hwExploreOpening = '1';
      renderOpened(primary, []);
      show('view');
    };
    try {
      const cur = await d.shell.openSample({
        sub: s.sub,
        sample: s.sample,
        stain: primary.stain,
        session: primary.sessions[0],
        channels: chans,
        skip: s.stains.flatMap((x) => x.broken),
        opening,
      });
      if (n === openings) renderOpened(primary, cur?.channels ?? []);
    } catch (e) {
      d.log(`Could not open ${s.sub} sample ${s.sample}: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      if (n === openings) delete document.body.dataset.hwExploreOpening;
    }
  }
  let channels: Channel[] = [];
  function renderOpened(primary: CatalogSlab, ch: Channel[]) {
    const s = opened;
    if (!s) return;
    channels = ch;
    vTitle.textContent = `${s.sub} · sample ${s.sample}`;
    const rows: [string, string][] = [
      ['Subject', s.sub],
      ['Sample', s.sample],
      ['Main stain', primary.stain + (STAIN_NOTES[primary.stain] ? ` (${STAIN_NOTES[primary.stain]})` : '')],
      ['All stains', s.stains.map((x) => x.stain).join(', ')],
      ['Acquired', primary.sessions.map(sessionDate).filter(Boolean).join(', ')],
      ['Strips', String(primary.strips)],
      ['Voxel', formatVoxel(primary.voxel)],
      ['Size (this stain)', formatBytes(primary.bytes)],
      ['Region', primary.region ?? NO_REGION],
    ];
    vMeta.replaceChildren(...rows.filter(([, v]) => v).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
    vSide.replaceChildren(h('dd', { className: 'note' }, 'Loading…'));
    void sidecar(primary.sidecar).then((j) => {
      if (opened !== s) return;
      const r = sidecarRows(j);
      vSide.replaceChildren(
        ...(r.length ? r.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]) : [h('dd', { className: 'note' }, 'No sidecar.')]),
      );
    });
    renderChannels();
  }
  let chanSig = '';
  function renderChannels() {
    const vis = new Map(d.layers().map((l) => [l.name, l.visible !== false]));
    const list = channels.length ? channels : d.currentChannels();
    if (!opened) vTitle.textContent = 'The view you opened';
    chanSig = JSON.stringify(list.map((c) => [c.stain, c.layer, vis.get(c.layer) ?? null]));
    chans.replaceChildren(
      ...list.map((c) => {
        const cb = h('input', {
          type: 'checkbox',
          checked: vis.get(c.layer) ?? false,
          dataset: { stain: c.stain },
          onchange: () => d.setLayersVisible([c.layer], cb.checked),
        });
        return h('label', { className: 'check', title: c.layer }, cb, c.stain + (STAIN_NOTES[c.stain] ? ` (${STAIN_NOTES[c.stain]})` : ''));
      }),
    );
    if (!list.length) chans.append(h('p', { className: 'note' }, 'Opening…'));
  }
  function tick() {
    mark();
    if (state !== 'view') return;
    // another slab was chosen elsewhere (the pickers, a project file): what is written here is not about it any more
    const at = d.onScreen();
    if (opened && at && (at.sub !== opened.sub || at.sample !== opened.sample)) {
      opened = null;
      channels = [];
      vMeta.replaceChildren();
      vSide.replaceChildren();
      renderChannels();
    }
    const vis = new Map(d.layers().map((l) => [l.name, l.visible !== false]));
    const list = channels.length ? channels : d.currentChannels();
    if (JSON.stringify(list.map((c) => [c.stain, c.layer, vis.get(c.layer) ?? null])) !== chanSig) renderChannels();
  }

  // ------------------------------------------------------------ load
  let settle!: () => void;
  const ready = new Promise<void>((r) => (settle = r));
  let loading = false;
  function showCatalog(cat: Catalog & { extra?: number }, snapshot: Catalog, why: string) {
    intro.dataset.source = cat.live ? 'live' : why === '' ? 'snapshot-pending' : 'snapshot';
    samples = samplesOf(cat.slabs);
    const o = filterOptions(samples);
    // a filter picked on the snapshot stays when the live list has that value too
    const sels = { sub: fSub.s, stain: fStain.s, region: fRegion.s } as const;
    const keep = { sub: fSub.s.value, stain: fStain.s.value, region: fRegion.s.value };
    fill(fSub.s, 'all subjects', o.subs);
    fill(fStain.s, 'all stains', o.stains, (v) => (STAIN_NOTES[v] ? ` (${STAIN_NOTES[v]})` : ''));
    fill(fRegion.s, 'all regions', o.regions);
    for (const k of ['sub', 'stain', 'region'] as const) {
      sels[k].value = keep[k];
      if (!sels[k].value) delete filters[k];
    }
    intro.textContent =
      `${samples.length} samples (slabs) from ${o.subs.length} subjects, ${o.stains.length} stains, streamed from DANDI ` +
      `${cat.dandiset}. Pick one to open it in the viewer with its channels. ` +
      (cat.live
        ? `Listed live from the DANDI API (${cat.built || 'today'})` +
          (cat.extra ? `; ${cat.extra} more slabs on DANDI are not in this page's data table yet.` : '.')
        : why === ''
          ? `The catalog snapshot of ${snapshot.built || 'unknown date'}; asking the DANDI API for the live listing…`
          : `The DANDI API did not answer (${why}): this is the catalog snapshot of ${snapshot.built || 'unknown date'}.`);
    renderList();
  }
  function load() {
    if (loading) return;
    loading = true;
    void (async () => {
      try {
        const [catJson, assetJson] = await Promise.all([
          fetch(d.catalogUrl).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`catalog: HTTP ${r.status}`)))),
          fetch(new URL('assets.json', d.catalogUrl).href).then((r) => (r.ok ? r.json() : [])),
        ]);
        assets = Array.isArray(assetJson) ? (assetJson as AssetRow[]) : [];
        const snapshot = parseCatalog(catJson);
        const keptLive = kept.get<unknown>('catalog:live');
        if (keptLive) {
          const extra = (keptLive as { extra?: unknown }).extra;
          const e = typeof extra === 'number' && extra >= 0 ? Math.round(extra) : 0;
          return showCatalog({ ...parseCatalog(keptLive), live: true, extra: e }, snapshot, '');
        }
        showCatalog(snapshot, snapshot, ''); // the snapshot at once; the live listing replaces it when it arrives
        let why = '';
        const stop = new AbortController(); // either listing failing stops the other
        const timer = setTimeout(() => stop.abort(new Error('timed out after 30 s')), 30000); // the whole listing: past it, the snapshot
        try {
          const one = (glob: string) =>
            listAll(glob, stop.signal).catch((e: unknown) => {
              stop.abort(e);
              throw e;
            });
          const [zarrs, side] = await Promise.all([one('*.ome.zarr'), one('*_SPIM.json')]);
          const live = liveCatalog(zarrs, side, snapshot, assets, new Date().toISOString().slice(0, 10));
          if (!live.slabs.length) throw new Error('no slab this page can open');
          kept.set('catalog:live', live);
          return showCatalog(live, snapshot, '');
        } catch (e) {
          const r = stop.signal.aborted && stop.signal.reason instanceof Error ? stop.signal.reason : e;
          why = (r instanceof Error ? r.message : String(r)) || 'unknown error';
        } finally {
          clearTimeout(timer);
        }
        showCatalog(snapshot, snapshot, why);
      } catch (e) {
        intro.textContent = `The catalog is unavailable (${e instanceof Error ? e.message : String(e)}); the data pickers are in Workbench.`;
      } finally {
        settle();
      }
    })();
  }

  return {
    browse,
    view,
    chanSlot,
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
    tick,
    setWidth,
    setActive,
  };
}
