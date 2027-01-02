// The first part of "Open an image" (#654): the datasets of the site as pictures, then a card for each sample of the chosen one. All of it
// comes from the lists that Explore and the front page read (datasets/collections, packages/app/site/catalog.json): a new dataset needs no code here.
import { showGallery } from './compare/gallery.js';
import type { OpenImage } from '@allineate/readers';
import { picture } from './front/cards.js';
import { readFeatured, type Dataset as Card } from './front/featured.js';
import { dandisetOf, parseEntries, parseIndex, type Dataset } from './entries.js';
import type { Facts } from './facts.js';
import type { SpecAsset } from './image-spec.js';
import { BUILT_IN, canOpen, channelsWith, openStain, parseCatalog, samplesOf, slabsOfEntries } from './modes/catalog.js';
import type { CatalogSlab, Sample } from './modes/catalog.js';
import { h } from './modes/dom.js';
import { isZarrPath, waysBar, type How } from './open-several.js';

export interface FoundSlab {
  dataset: string;
  sub: string;
  sample: string;
  stain: string;
  session: string | undefined;
  channels: string[];
  skip: string[];
}
export interface FoundImage {
  dataset: string;
  assets: readonly SpecAsset[];
  facts: readonly Facts[];
  /** the view of the dataset's card, which shows the same images */
  view?: unknown;
  /** several images: how they are seen together */
  how?: How;
}
export interface Openers {
  /** `opening`: called when the image on screen is about to go; not when the person stays with it */
  slab(o: FoundSlab & { opening: () => void }): Promise<unknown>;
  image(o: FoundImage & { opening: () => void }): Promise<unknown>;
}

/** the contrasts of a dataset in words, by their id: what the file in datasets/ says */
export type Meanings = ReadonlyMap<string, string>;
export function meaningsIn(index: unknown, dataset: string): Meanings {
  const sets = (index as { datasets?: unknown } | null)?.datasets;
  const set = Array.isArray(sets) ? (sets as ({ id?: unknown; contrasts?: unknown } | null)[]).find((d) => d?.id === dataset) : null;
  const l = Array.isArray(set?.contrasts) ? (set.contrasts as ({ id?: unknown; meaning?: unknown } | null)[]) : [];
  return new Map(l.flatMap((c) => (typeof c?.id === 'string' && typeof c.meaning === 'string' ? [[c.id, c.meaning] as const] : [])));
}
const inWords = (x: CatalogSlab, m: Meanings): string => (x.entry && m.get(x.stain)) || x.stain;

/** the same for one of the images of a card: where several have these words, with what the list says of this one, such as "chunk 2" */
export function partsInWords(x: CatalogSlab, all: readonly CatalogSlab[], m: Meanings): string {
  const words = inWords(x, m);
  const name = x.entry?.name ?? '';
  if (!name || all.filter((q) => q.entry && inWords(q, m) === words).length < 2) return words;
  const at = name.indexOf(', ');
  return `${words}, ${at < 0 ? name : name.slice(at + 2)}`;
}

/** what a card stands for, in words: its name, and the images that it has */
export function wordsOf(s: Sample): { name: string; has: string } {
  const e = s.stains[0]?.entry;
  const slab = s.stains.find((x) => !x.entry);
  const section = e?.facts.section && `Section ${e.facts.section}`;
  // a name such as "c19s73 BF, chunk 1" is that of one image of the card
  const name = slab ? `Slab ${s.sample}` : (s.stains.length > 1 && section) || e?.name || section || s.sample;
  return { name, has: [...new Set(s.stains.map((x) => x.stain))].join(' · ') };
}
/** whether an image can be chosen together with others: a slab is a view of its own, of all its stains, and a volume with others has one too */
export const canJoin = (x: CatalogSlab): boolean => !!x.entry && 'assets' in x.entry.open && x.entry.open.assets.length === 1;
/** the samples that a text finds: those with this very number or name first */
export function findSamples(samples: readonly Sample[], text: string, meanings: Meanings = new Map()): Sample[] {
  const words = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!words) return [...samples];
  const of = (s: Sample) =>
    [wordsOf(s).name, s.sub, wordsOf(s).has, ...s.stains.map((x) => meanings.get(x.stain) ?? '')].join(' ').toLowerCase();
  const own = (s: Sample) => Number([s.sample.toLowerCase(), wordsOf(s).name.toLowerCase()].includes(words));
  return samples.filter((s) => words.split(' ').every((w) => of(s).includes(w))).sort((a, b) => own(b) - own(a));
}
/** the samples of a list along the cut, where the list says it for all of them */
export function alongTheCut(samples: readonly Sample[]): Sample[] {
  const at = (s: Sample) => s.stains.map((x) => x.entry?.facts.order ?? x.entry?.facts.position).find((v) => v !== undefined);
  if (new Set(samples.map((s) => s.sub)).size > 1 || !samples.every((s) => at(s) !== undefined)) return [...samples];
  return [...samples].sort((a, b) => at(a)! - at(b)!);
}

export function installCards(o: {
  base: string;
  open: Openers;
  preview(asset: SpecAsset, signal: AbortSignal): Promise<OpenImage>;
  tell(text: string, bad?: boolean): void;
  /** the image on screen goes: the dialog closes */
  opening(): void;
  /** all files of a dandiset by name */
  files(dandiset: string): void;
}) {
  const get = async (file: string): Promise<unknown> => {
    const r = await fetch(new URL(file, o.base).href);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  const sets = h('ul', { className: 'od-cards', id: 'od-sets' });
  const one = h('section', { id: 'od-set', hidden: true });
  const root = h('section', { id: 'od-data', 'aria-label': 'Datasets' }, sets, one);
  let index: Dataset[] = [];
  let lists: unknown = null;
  let loading: Promise<void> | null = null;

  async function load(): Promise<void> {
    const json = await get('index.json');
    lists = json;
    index = parseIndex(json);
    const { datasets } = await readFeatured(json);
    const known = datasets.filter((d) => d.id === BUILT_IN.id || index.some((x) => x.id === d.id && x.entries));
    if (!known.length) throw new Error('no datasets');
    sets.replaceChildren(...known.map(setCard));
  }
  const setCard = (d: Card) =>
    h(
      'li',
      {},
      h(
        'button',
        { type: 'button', className: 'od-card', dataset: { dataset: d.id }, onclick: () => void choose(d) },
        h('span', { className: 'od-pic' }, picture({ ...d.picture, src: new URL(`../${d.picture.src}`, o.base).href }, 720, 450, true)),
        h('b', {}, d.name),
        h('small', {}, d.what),
      ),
    );

  /** which slabs have a small picture on the site */
  let small = new Set<string>();
  async function samplesIn(id: string): Promise<Sample[]> {
    const file = id === BUILT_IN.id ? BUILT_IN.entries : (index.find((x) => x.id === id)?.entries ?? '');
    if (id !== BUILT_IN.id) return alongTheCut(samplesOf(slabsOfEntries(parseEntries(await get(file), id).entries).filter(canOpen)));
    const [catalog, photos, names] = await Promise.all([
      get('../catalog.json').then(parseCatalog),
      get(file)
        .then((j) => parseEntries(j, id).entries)
        .catch(() => []),
      get(`${id}/slabs.json`).catch(() => null),
    ]);
    const l = (names as { slabs?: unknown } | null)?.slabs;
    small = new Set(Array.isArray(l) ? l.filter((n): n is string => typeof n === 'string') : []);
    return samplesOf([...catalog.slabs, ...slabsOfEntries(photos)]).filter((s) => s.stains.some((x) => !x.entry));
  }
  function pictureOf(s: Sample, x: CatalogSlab): string | null {
    const name = `${x.sub}_${x.sample}_${x.stain}`;
    if (!x.entry && small.has(name)) return `${BUILT_IN.id}/slabs/${encodeURIComponent(name)}.webp`;
    return x.entry?.thumb ?? s.stains.find((q) => q.entry?.thumb)?.entry?.thumb ?? null;
  }

  // several images of the dataset, chosen with the boxes under the pictures: they stay chosen while a search hides them
  interface Tick {
    x: CatalogSlab;
    box: HTMLInputElement;
    /** opens it as a press on its picture would */
    alone(): Promise<void>;
    name: string;
  }
  let ticks: Tick[] = [];
  let dataset = '';
  const ticked = () => ticks.filter((t) => t.box.checked);
  const several = waysBar({
    id: 'od-cards',
    gallery: () =>
      showGallery(
        ticked().map(({ x, name, alone }) => {
          const e = x.entry!;
          return {
            sample: name,
            image: e.path,
            open: alone,
            load: async (signal) => {
              if (!('assets' in e.open)) throw new Error('No image asset');
              return o.preview(e.open.assets[0]!, signal);
            },
          };
        }),
      ),
    open: (how) => {
      const l = ticked();
      void (l.length === 1 ? l[0]!.alone() : openSeveral(l, how));
    },
    clear: () => {
      const [first] = ticked();
      for (const t of ticks) t.box.checked = false;
      showTicked();
      // the button is gone: go on where the choice began
      if (first?.box.isConnected) first.box.focus();
      else one.querySelector<HTMLElement>('#od-find')?.focus();
    },
  });
  function showTicked(e?: Event): void {
    // the bar comes and goes above the cards: the box that was just ticked stays under the pointer
    const at = e?.target as HTMLElement | undefined;
    const was = at?.getBoundingClientRect().top ?? 0;
    for (const t of ticks) t.box.closest('li')?.classList.remove('on');
    for (const t of ticked()) t.box.closest('li')?.classList.add('on');
    several.show(ticked().map(({ x, name }) => ({ zarr: isZarrPath(x.entry!.path), section: x.entry!.facts.section, name })));
    const list = at?.closest('#od-samples');
    if (list) list.scrollTop += at!.getBoundingClientRect().top - was;
  }
  async function openSeveral(l: readonly Tick[], how: How): Promise<void> {
    const mine = ++turn;
    o.tell(`Opening ${l.length} images…`);
    try {
      await o.open.image({
        dataset,
        assets: l.flatMap(({ x }) => ('assets' in x.entry!.open ? x.entry!.open.assets : [])),
        facts: l.map(({ x }) => x.entry!.facts),
        how,
        opening: () => {
          o.tell('');
          o.opening();
        },
      });
      if (mine === turn) o.tell('');
    } catch (err) {
      if (mine === turn) o.tell(`These images could not be opened: ${(err as Error).message}`, true);
    }
  }

  let turn = 0;
  async function choose(d: Card): Promise<void> {
    const mine = ++turn;
    o.tell(`Reading the list of ${d.name}…`);
    let samples: Sample[];
    try {
      samples = await samplesIn(d.id);
    } catch (e) {
      if (mine === turn) o.tell(`The list of ${d.name} could not be read (${(e as Error).message}).`, true);
      return;
    }
    if (mine !== turn) return;
    o.tell('');
    if (samples.length === 1) return open(samples[0]!, d);
    const cards = h('div', { id: 'od-samples' });
    const meanings = meaningsIn(lists, d.id);
    dataset = d.id;
    const manySubjects = new Set(samples.map((s) => s.sub)).size > 1;
    const find = h('input', {
      type: 'search',
      id: 'od-find',
      placeholder: 'find by number, name or stain',
      'aria-label': 'Find by number, name or stain',
      oninput: () => draw(),
    });
    const made = new Map<string, HTMLElement>();
    const cardOf = (s: Sample) => {
      const c = made.get(s.key) ?? sampleCard(s, d, meanings);
      made.set(s.key, c);
      return c;
    };
    const draw = () => {
      const shown = findSamples(samples, find.value, meanings);
      // a search gives one list with the best first; without one the samples stand under their subject
      const groups = manySubjects && !find.value.trim() ? [...new Set(shown.map((s) => s.sub))] : [''];
      cards.replaceChildren(
        ...groups.flatMap((sub) => {
          const l = h('ul', { className: 'od-cards' }, ...shown.filter((s) => !sub || s.sub === sub).map(cardOf));
          return sub ? [h('h3', {}, sub), l] : [l];
        }),
        shown.length ? '' : h('p', { className: 'od-note' }, 'Nothing here has this number, name or stain.'),
      );
    };
    // all cards at once: what is chosen stands in the order of the dataset, also when it was found by a search
    ticks = [];
    samples.forEach(cardOf);
    showTicked();
    const dandiset = dandisetOf(d.id);
    one.replaceChildren(
      h(
        'div',
        { className: 'od-row' },
        h('button', { type: 'button', id: 'od-sets-back', onclick: () => start() }, '‹ Datasets'),
        h('b', {}, d.name),
        h('span', { className: 'od-note' }, `DANDI ${dandiset}, ${d.license.name}`),
        find,
        h(
          'button',
          {
            type: 'button',
            id: 'od-by-name',
            title: 'All files of the dandiset, also those without a picture here; their sections and contrasts can be corrected there',
            onclick: () => o.files(dandiset),
          },
          'Files by name',
        ),
      ),
      several.element, // before the cards: the keyboard gets to it without going through all of them
      cards,
    );
    draw();
    sets.hidden = true;
    one.hidden = false;
    find.focus();
  }

  function sampleCard(s: Sample, d: Card, meanings: Meanings): HTMLElement {
    const { name } = wordsOf(s);
    const first = openStain(s);
    const src = pictureOf(s, first);
    const none = () => h('span', { className: 'od-nopic' }, 'no picture');
    const pic = h('span', { className: 'od-pic' });
    if (src)
      pic.append(
        h('img', {
          src: new URL(src, o.base).href,
          alt: '',
          loading: 'lazy',
          decoding: 'async',
          onerror: () => pic.replaceChildren(none()),
        }),
      );
    else pic.append(none());
    // what the picture opens: an image, or all stains of a slab
    const opens = s.stains.filter((x) => x === first || !x.entry);
    const boxOf = (x: CatalogSlab) => {
      const words = partsInWords(x, s.stains, meanings);
      const box = h('input', { type: 'checkbox', 'aria-label': `Choose ${name}, ${words}`, onchange: showTicked });
      ticks.push({ x, box, alone: () => open(s, d, x), name: `${name}, ${words}` });
      return h('label', {}, box, words);
    };
    const alone = opens.some((x) => !canJoin(x));
    return h(
      'li',
      {},
      h(
        'button',
        { type: 'button', className: 'od-card', dataset: { sample: s.key }, onclick: () => void open(s, d) },
        pic,
        h('b', {}, name),
        h('small', {}, opens.map((x) => inWords(x, meanings)).join(' · ')),
      ),
      h(
        'div',
        { className: 'od-ticks', role: 'group', 'aria-label': `Choose images of ${name}` },
        alone
          ? h(
              'label',
              { className: 'od-off', title: `${name} cannot be open together with other images yet` },
              h('input', { type: 'checkbox', disabled: true, 'aria-label': `${name} opens alone, not together with other images` }),
              'opens alone',
            )
          : '',
        ...s.stains.filter(canJoin).map(boxOf),
      ),
    );
  }

  async function open(s: Sample, d: Card, x: CatalogSlab = openStain(s)): Promise<void> {
    const mine = ++turn;
    const { name } = wordsOf(s);
    const e = x.entry;
    const opening = () => {
      o.tell('');
      o.opening();
    };
    o.tell(`Opening ${name}, ${x.stain}…`);
    try {
      if (e && 'assets' in e.open) {
        const view = e.open.asCard ? index.find((q) => q.id === d.id)?.view : undefined;
        await o.open.image({ dataset: d.id, assets: e.open.assets, facts: e.open.assets.length === 1 ? [e.facts] : [], view, opening });
      } else
        await o.open.slab({
          ...{ dataset: d.id, sub: s.sub, sample: x.sample, stain: x.stain, session: x.sessions[0], opening },
          channels: channelsWith(s, x).map((q) => q.stain),
          skip: s.stains.flatMap((q) => q.broken),
        });
      if (mine === turn) o.tell(''); // also when the person stayed with the image on screen
    } catch (err) {
      if (mine === turn) o.tell(`${name} could not be opened: ${(err as Error).message}`, true);
    }
  }

  function start(): void {
    turn++;
    one.hidden = true;
    sets.hidden = false;
    o.tell('');
  }
  return {
    root,
    /** the pane is shown: its list is read once, and again after a failure */
    show(): void {
      loading ??= load().catch((e: Error) => {
        loading = null;
        o.tell(`The datasets could not be read (${e.message}). The other two ways work.`, true);
      });
    },
  };
}
