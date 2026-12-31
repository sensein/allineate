// "Open data" (issue #269): a person names a public dandiset, an asset or a link, or chooses a folder on the computer, picks from its
// images, puts several in an order, and says what the files do not say: the pixel size first, then the distance between planes. Built with createElement and
// textContent only, into packages/app/site/open-data.js. The page (packages/app/site/shell.js) shows the image.
import {
  contentChange,
  filesIn,
  inverse,
  reshaped,
  zarrIdOf,
  type Collection,
  type CollectionItem,
  type FileRef,
  type Affine,
  type PlaneInfo,
  type ValueWindow,
  type VolumeInfo,
} from '@allineate/core';
import {
  archiveJson,
  openOmeZarrs,
  Reader,
  ReadError,
  wholeFile,
  type ImageHandle,
  type Input,
  type OpenedInfo,
  type OpenedZarr,
} from '@allineate/readers';
import { showGallery } from './compare/gallery.js';
import { inOrder, keyOf } from './arrange.js';
import { arrangedBy } from './arranged-by.js';
import {
  cutPath,
  DandiCollection,
  dandisetInfo,
  filesOfScene,
  getJson,
  openTarget,
  parseTarget,
  type DandiItem,
  type Get,
} from './dandi.js';
import { withFacts, type Facts } from './facts.js';
import { factsEditor } from './facts-ui.js';
import {
  CHOSEN,
  FolderCollection,
  isProject,
  findAgain,
  folderOfFiles,
  folderOfHandle,
  goneText,
  renamedText,
  sameFiles,
  type DirHandle,
  type Folder,
} from './folder.js';
import { forgetFolder, forgetSame, keepFolder, keptAs, keptFolders, type KeptFolder } from './folder-store.js';
import {
  describe,
  filesOfSpec,
  itemsOfSpec,
  localFiles,
  planePath,
  readSpec,
  renamedPlanes,
  renamedPlanesText,
  type ImageSpec,
  type SpecAsset,
} from './image-spec.js';
import { entryIn, listedFacts, siteEntries, type Entry } from './entries.js';
import { inKnownSpace, knownPixel, NOTHING_KNOWN, readKnown, type Known } from './known.js';
import { h } from './modes/dom.js';
import { installCards, meaningsIn, type Meanings, type Openers } from './open-cards.js';
import { isZarrPath, waysBar, type How } from './open-several.js';
import { leftText as leftOfLink, ONLY_IMAGES, readPasted, tooLong, type PastedLink } from './pasted-link.js';
import { seenIn } from './layer-list.js';
import { positive, twoWays } from './numbers.js';
import { outOfMemory } from '@legacy/zarr.js';
import { NO_MEMORY, PictureTurn } from './picture-turn.js';
import { brightnessOf, dressed, leftText, placesAgain, placesOf, readScene, SCENE, sceneOf, spacesText, type Scene } from './scene.js';
export { describe, planePath, planeText, readSpec, specOf, type ImageSpec } from './image-spec.js';
export { filesIn };
export { besideLayers, installLayerList, namesOf, pixelsAt, stackName } from './layer-list.js';
export { rescaled } from './compare/align.js';
export { leftText, ONLY_IMAGES } from './pasted-link.js';
export { installCompareBar } from './compare/bar.js';
export { installAlign3dBar } from './compare/align3d-bar.js';
export { installAutoBar } from './compare/auto-bar.js';
export { installAlignTwo } from './compare/align-two.js';
export {
  APART,
  backTo,
  broughtBack,
  firstTwo,
  inPlace,
  laidApart,
  laidAsBefore,
  lookOf,
  looksBack,
  notApart,
  openImages,
  placedNow,
  takenBack,
  twoOf,
  viewMoved,
  withLook,
} from './compare/open-images.js';
export { alignFile } from './align-file.js';

export interface ShownImage {
  info: VolumeInfo;
  files: FileRef[];
  windows: ValueWindow[];
  /** the files themselves, when they are on the computer */
  local?: readonly File[];
  /** the view that a scene file shows, put into the page's own first state of the image */
  dress?: (state: Parameters<typeof dressed>[0]) => void;
  /** the named places of the scene file, put into the view of a link or project file in place of those it holds; says what else it held there */
  places?: (state: Parameters<typeof placesAgain>[0]) => string;
  /** what the person should know about a link or project file that names the image */
  say?: string;
  /** a stack whose first images the person asked to see side by side */
  beside?: boolean;
}
export interface OpenDataOptions {
  /** opens a project or label file that was chosen or dropped here */
  project?(file: File): unknown;
  doc: Document;
  /** put the image on screen; resolves once it is there, null when the person stayed with the view before */
  show(image: ShownImage): Promise<unknown>;
  log(message: string, kind?: 'info' | 'error'): void;
  /** asked when an opening starts; the answer says later whether it is still the newest one of the page (a slab, a link and a project count too) */
  turn?(): () => boolean;
  /** asks before what the person typed is dropped; true: go on */
  ask?(why: string, what: string[]): Promise<boolean | null>;
  /** opens the slab of this page's own list that a pasted link names; false when it names none */
  slabOf?(link: PastedLink): Promise<boolean>;
  /** opens what a card of the site's own datasets stands for (open-cards.ts); without it there are no cards */
  open?: Openers;
  /** whether the image on screen is still loading: the small pictures of a list wait for it */
  loading?(): boolean;
  worker?: () => Worker;
  get?: Get;
  /** reads the metadata of an OME-Zarr */
  fetch?: typeof fetch;
  /** facts beside the archive (packages/app/site/open-data.json); by default read from the site */
  known?: () => Promise<unknown>;
}

/** an OME-Zarr that was changed in the archive since a link or project file was made: its pixels stand where they were, but may be others */
const changedText = (files: number, together = false): string =>
  `${files > 1 ? (together ? 'One of these images' : 'An image of this stack') : 'This image'} has changed on DANDI since the view was ` +
  'saved. Check that the outlines still fit.';

const unknownText = (files: number, together = false): string => {
  const which = files === 1 ? 'this image is' : together ? 'all these images are' : 'all images of this stack are';
  return (
    `This page cannot tell whether ${which} still as when the view was saved: ` +
    `DANDI has, or had, no checksum for ${files > 1 ? 'some of them' : 'it'}.`
  );
};

const mb = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`
      : `${Math.max(1, Math.round(n / 1e3))} KB`;
const inputOf = (f: FileRef) => ({ name: f.name, size: f.size, url: f.url! });
/** largest files that get a small picture: from the archive (they are loaded for it), and from the computer */
const THUMB = { px: 96, bytes: 8e6, tiffBytes: 6e6, localBytes: 200e6 };
const isZarr = (f: FileRef): boolean => f.url !== undefined && zarrIdOf(f.url) !== null;
/** files of the archive that are loaded whole: from this many bytes on the page says what it costs before it starts, and above the other it refuses */
const WHOLE = { say: 20e6, most: 500e6 };
const ZARR_LOADS = 'OME-Zarr loads only what is on the screen.';
/** what loading these files of the archive costs, in words; empty when that is little */
export function costText(files: readonly FileRef[]): string {
  const whole = files.filter((f) => !f.local && !isZarr(f));
  const n = whole.reduce((s, f) => s + f.size, 0);
  if (n < WHOLE.say) return '';
  return whole.length === 1
    ? `This file is ${mb(n)} and is loaded as a whole. ${ZARR_LOADS}`
    : `These ${whole.length} files are ${mb(n)} together. Each is loaded as a whole when it is shown. ${ZARR_LOADS}`;
}
function refuseTooLarge(files: readonly FileRef[]): void {
  const large = files.find((f) => !isZarr(f) && f.size > WHOLE.most);
  if (large)
    throw new ReadError(
      `${large.name} is ${mb(large.size)}. TIFF, PNG and JPEG images are loaded as a whole, and more than ${mb(WHOLE.most)} is too much for ` +
        `a normal laptop. ${ZARR_LOADS}`,
    );
}
type Item = CollectionItem & { size?: number };
/** an opened image, as the dialog uses it */
type Opened = Pick<ImageHandle, 'info' | 'opened' | 'window' | 'close'> & {
  /** what looking at it costs, in words, when that is much; throws when it is too much */
  cost?: OpenedZarr['cost'];
  /** where the first image lies in the scene */
  inScene?: Affine;
  spaces?: OpenedZarr['spaces'];
};

/** The answers of the panel about an image. */
export interface Said {
  voxel: VolumeInfo['voxel'];
  shape: VolumeInfo['shape'];
  planes?: PlaneInfo[];
}

/** how the files are opened for what the person asked for */
const SEEN = { '': undefined, layers: 'together', stack: 'apart', beside: 'apart' } as const;

export function installOpenData(o: OpenDataOptions) {
  const { doc } = o;
  const get = o.get ?? getJson;
  const start = o.worker ?? (() => new Worker(new URL('reader-worker.js', import.meta.url), { type: 'module' }));
  const reader = new Reader(start);
  const thumbs = new Reader(start); // its own worker: a large image being opened does not hold up the list
  const checker = new Reader(start);
  let handle: Opened | null = null;
  const zarrJson = archiveJson(o.fetch);
  /** opens the files of the archive: images are read here, OME-Zarrs by the viewer (only their metadata are read here) */
  async function openFiles(
    files: FileRef[],
    options: ImageSpec['options'] = {},
    how?: Parameters<typeof openOmeZarrs>[3],
  ): Promise<Opened> {
    const zarrs = files.filter(isZarr).length;
    refuseTooLarge(files);
    if (!zarrs && typeof how !== 'object') return reader.open(files.map(inputOf), { ...options, known: files });
    if (zarrs < files.length) throw new ReadError('OME-Zarrs and other files cannot be open together yet: open them apart');
    const z = await openOmeZarrs(files, zarrJson, undefined, how ?? (options.apart && 'apart'));
    const info = inKnownSpace(await known, z.opened.info);
    return {
      info,
      opened: z.opened,
      window: async () => [],
      close: () => {},
      cost: z.cost,
      ...(z.inScene ? { inScene: z.inScene, spaces: z.spaces } : {}),
    };
  }
  // without the file the dialog works all the same: it asks for what the file would say
  const known: Promise<Known> = (o.known ?? (async () => (await fetch(new URL('open-data.json', import.meta.url))).json()))()
    .then(readKnown)
    .catch(() => NOTHING_KNOWN);

  // ------------------------------------------------------------ small images for the list
  /** the small picture of a file, made in a worker (issue #407); `key`: what stands for its digest, which the list does not need */
  async function picture(f: Input, format: unknown, key: string, px: number): Promise<Blob | null> {
    const jpeg = format === 'JPEG';
    if (f.size > (!('url' in f) ? THUMB.localBytes : jpeg || format === 'PNG' ? THUMB.bytes : THUMB.tiffBytes)) return null;
    return thumbs.call({ op: 'picture', file: f, jpeg, key, px });
  }
  const thumbnail = async (i: DandiItem, px: number) => {
    if (i.kind === 'zarr') throw new Error('OME-Zarr images have no small picture yet');
    return picture({ name: i.name, size: i.size, url: i.url }, i.props.format, i.id, px);
  };
  let checking: (text: string) => void = () => {};
  const tools = {
    fingerprint: (f: File) => checker.fingerprint(f),
    thumbnail: (f: File, format: unknown, px: number) => picture(f, format, f.name, px),
    progress: (n: number, of: number) => checking(`Checking the files: ${n} of ${of}…`),
  };

  // ------------------------------------------------------------ the dialog
  const say = h('p', { id: 'od-say', role: 'status' });
  const input = h('input', {
    id: 'od-input',
    type: 'text',
    placeholder: 'dandiset number, link (also of Neuroglancer) or asset id',
    autocomplete: 'off',
    spellcheck: false,
  });
  const go = h('button', { type: 'submit', className: 'od-primary' }, 'Look up');
  const form = h(
    'form',
    { id: 'od-form' },
    h('label', { htmlFor: 'od-input' }, 'A public dandiset, or an image in it'),
    h('div', { className: 'od-row' }, input, go),
  );
  const examples = h('p', { className: 'od-note', id: 'od-examples' }, 'Try: ');
  void known.then((k) => {
    examples.hidden ||= !k.examples.length;
    k.examples.forEach(({ name, open }, i) => {
      const b = h('button', { type: 'button', className: 'od-link', onclick: () => ((input.value = open), void look()) }, name);
      examples.append(i ? ' · ' : '', b);
    });
  });
  const kept = h('span', { id: 'od-kept' });
  const canKeep = typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
  const folderBox = h(
    'section',
    { id: 'od-folder' },
    h(
      'div',
      { className: 'od-row' },
      h('b', {}, 'Drop images or a folder here'),
      h('button', { type: 'button', id: 'od-pick-files', className: 'od-primary', onclick: () => pickFiles() }, 'Choose files…'),
      h('button', { type: 'button', id: 'od-pick', onclick: () => void pickFolder(readFolder) }, 'Choose a folder…'),
      kept,
    ),
    h(
      'p',
      { className: 'od-note' },
      `TIFF, PNG, and JPEG${o.project ? ', or a project file that you saved' : ''}. OME-Zarr and NIfTI on this computer come later.`,
    ),
    h(
      'p',
      { className: 'od-note' },
      'The files stay on this computer. Nothing is uploaded.' +
        (canKeep
          ? ''
          : ' Your browser may call it an upload: that only lets this page read the files, and you choose the folder again next time.'),
    ),
  );
  const listBox = h('section', { id: 'od-list', hidden: true });
  const about = h('section', { id: 'od-about', hidden: true });
  const close = h('button', { type: 'button', id: 'od-close', 'aria-label': 'Close' }, 'Close');
  const dlg = h('dialog', { id: 'opendata', 'aria-labelledby': 'od-title' });
  // three ways in, one at a time: `data-way` on the dialog says which (the styles hide the others)
  const WAYS = { data: 'Datasets', link: 'From a link or number', here: 'From this computer' };
  type Way = keyof typeof WAYS;
  const ways = h(
    'div',
    { id: 'od-ways', role: 'group', 'aria-label': 'Where the image is' },
    ...(Object.keys(WAYS) as Way[])
      .filter((w) => w !== 'data' || o.open)
      .map((w) => h('button', { type: 'button', id: `od-way-${w}`, onclick: () => (tell(''), go_(w)) }, WAYS[w])),
  );
  function go_(way: Way) {
    dlg.dataset.way = way;
    for (const b of ways.children) b.setAttribute('aria-pressed', String(b.id === `od-way-${way}`));
    if (way === 'data') cards?.show();
    else if (way === 'link') input.focus();
  }
  dlg.append(
    h('header', {}, h('h2', { id: 'od-title' }, 'Open an image'), close),
    h('div', { className: 'od-body' }, ways, form, examples, folderBox, say, listBox, about),
  );
  doc.body.append(dlg);
  close.onclick = () => dlg.close();
  let busy: AbortController | null = null;
  const stop = () => {
    busy?.abort();
    busy = null;
  };
  dlg.addEventListener('close', () => {
    stop();
    closed?.();
    if (!about.hidden) leaveAbout();
  });
  form.onsubmit = (e) => {
    e.preventDefault();
    void look();
  };
  /** a project waits for its folder: called when the person closes the dialog */
  let closed: (() => void) | null = null;
  /** and with what the person drops meanwhile: it is the answer, not another image */
  let answer: Chosen | null = null;
  const tell = (text: string, bad = false) => {
    say.textContent = text;
    say.className = bad ? 'od-bad' : '';
  };

  // ------------------------------------------------------------ the list of a dandiset's images
  let collection: DandiCollection | FolderCollection | null = null;
  let items: Item[] = [];
  /** its scene files */
  let scenes: DandiItem[] = [];
  let picked: Item[] = [];
  /** what the person said about an image, by its id; the rest comes from its name */
  let said = new Map<string, Facts>();
  /** what the site's own list of the dandiset says (datasets/collections), by the image's id */
  let listed = new Map<string, Entry>();
  let siteEntry: ReturnType<typeof entryIn> | null = null;
  /** the contrasts of the dandiset in words */
  let meanings: Meanings = new Map();
  /** images of the dandiset that this list does not have, such as maps made from the others: shown on request */
  let others: Item[] = [];
  /** the images for which it is held in the list only: not in a remembered folder or a project file */
  let unkept = new Set<string>();
  /** stands for the list: another folder or dandiset is another one, the same folder chosen again is the same */
  let listKey = {};
  /** which images of which list an opened image was made of, by its id */
  const madeOf = new Map<string, { list: object; ids: string[] }>();
  /** names that several images of the list have: these are shown with their folder */
  let twice = new Set<string>();
  const label = (i: Item) => (twice.has(i.name) ? i.path : i.name);
  let keptKey: number | null = null;
  let dir: DirHandle | null = null;
  /** how the list is arranged (arrange.ts): at first by name */
  let by = ['path'];
  let filter = '';
  const SHOW = 200;
  const PICK = 500;
  let more = SHOW;

  const factsOf = (i: Item): Facts => {
    const { section, sample, contrast, position } = i.props;
    const s = section ?? sample;
    return {
      ...(s !== undefined ? { section: String(s) } : {}),
      ...(contrast !== undefined ? { contrast: String(contrast) } : {}),
      ...(typeof position === 'number' ? { position } : {}),
      ...listed.get(i.id)?.facts,
      ...said.get(i.id),
    };
  };
  const COLLECTIONS = new URL('collections/', import.meta.url).href;
  async function previewAsset(asset: SpecAsset, signal: AbortSignal) {
    const files = await filesOfSpec({ files: [asset] }, (url, _, most) => get(url, signal, most));
    return preview(signal, files);
  }
  async function preview(signal: AbortSignal, files: FileRef[], local?: readonly File[]) {
    signal.throwIfAborted();
    if (!local) refuseTooLarge(files);
    const cost = costText(files);
    if (cost && !window.confirm(cost)) throw new Error('Loading cancelled');
    const im: Opened = local ? await reader.open([...local], { known: files }) : await openFiles(files);
    try {
      signal.throwIfAborted();
      const warning = im.cost?.();
      if (warning && !window.confirm(warning)) throw new Error('Loading cancelled');
      return { info: im.info, files: local ?? files.map(inputOf) };
    } finally {
      im.close();
    }
  }
  const cards = o.open
    ? installCards({
        base: COLLECTIONS,
        preview: previewAsset,
        open: o.open,
        tell,
        opening: () => dlg.close(),
        files: (dandiset) => {
          go_('link');
          input.value = dandiset;
          void look();
        },
      })
    : null;
  if (cards) say.before(cards.root);
  go_(cards ? 'data' : 'link');
  /** notes what the site's list says about images */
  function lookIn(l: readonly { id: string; path: string }[]): void {
    for (const i of l) {
      const e = siteEntry?.(i);
      if (e) listed.set(i.id, e);
    }
  }
  /** what would be lost with the list, in words */
  const lost = (): string[] =>
    unkept.size
      ? [
          `sections, contrasts or positions that you gave ${imagesText(unkept.size)} under "Open" (keep with ` +
            `${dir ? '"Remember this folder", or ' : ''}"Save project" once the images are open)`,
        ]
      : [];
  /** another list replaces this one: asks first when the person would lose what they typed */
  const mayReplace = async () => !unkept.size || !o.ask || !!(await o.ask('Another list replaces this one. Not saved:', lost()));
  function begin(): AbortController {
    stop();
    busy = new AbortController();
    listBox.hidden = about.hidden = true;
    search.value = filter = '';
    items = [];
    scenes = [];
    picked = [];
    said = new Map();
    listed = new Map();
    siteEntry = null;
    meanings = new Map();
    others = [];
    unkept = new Set();
    listKey = {};
    collection = dir = keptKey = null;
    forgetRows();
    more = SHOW;
    return busy;
  }
  /** the images of the collection as they are found; false when something else was asked for meanwhile */
  async function list(c: Collection, mine: AbortController): Promise<boolean> {
    listBox.hidden = false;
    listBox.dataset.way = c instanceof FolderCollection ? 'here' : 'link';
    go_(listBox.dataset.way as Way);
    renderList();
    for await (const part of c.items(mine.signal)) {
      if (mine.signal.aborted) return false;
      lookIn(part.items);
      // a list of the site shows its images; a folder that the person named shows all it holds
      const whole = !siteEntry || (c instanceof DandiCollection && !!c.under);
      items.push(...(whole ? part.items : part.items.filter((i) => listed.has(i.id))));
      if (!whole) others.push(...part.items.filter((i) => !listed.has(i.id)));
      const { total } = part;
      if (part.items.length) renderList();
      tell(`${items.length}${total && total > items.length ? ` of about ${total}` : ''} images…`);
    }
    return !mine.signal.aborted;
  }
  const imagesText = (n: number) => `${n} image${n === 1 ? '' : 's'}`;

  async function look() {
    const long = tooLong(input.value);
    if (long) return tell(long, true);
    let t = parseTarget(input.value);
    const pasted = t ? null : await readPasted(input.value);
    const link = pasted?.link;
    if (link?.elsewhere)
      return tell(
        'This link keeps its view on another server, and this page reads only what is in the link itself. Open it, and copy the long link.',
        true,
      );
    if (link && !link.zarrs.length)
      return tell('None of the images in this link is in the DANDI archive, and this page opens images from there.', true);
    if (link) t = { zarr: link.zarrs[0]! };
    if (!t)
      return tell(pasted?.say || 'This is not a dandiset number, a link to the DANDI archive or to Neuroglancer, or an asset id.', true);
    if (!(await mayReplace())) return;
    if (link && (await o.slabOf?.(link))) return void dlg.close();
    const mine = begin();
    keepBox.hidden = furtherButton.hidden = othersButton.hidden = true;
    tell('Asking the archive…');
    try {
      const r = await openTarget(t, get, thumbnail);
      if (mine.signal.aborted) return;
      const c = r.collection;
      collection = c;
      const own = c ? await siteEntries(COLLECTIONS, c.info.id) : [];
      if (mine.signal.aborted) return;
      if (own.length) {
        siteEntry = entryIn(own);
        meanings = await fetch(new URL('index.json', COLLECTIONS).href)
          .then((x) => x.json())
          .then((x) => meaningsIn(x, c!.info.id))
          .catch(() => new Map<string, string>());
        if (mine.signal.aborted) return;
      }
      if (r.item) lookIn([r.item]);
      if (r.item) {
        await examine([r.item], undefined, link ? leftOfLink(link.zarrs.length - 1 + link.others) : '');
        if (link && say.className !== 'od-bad') o.log(ONLY_IMAGES);
        return;
      }
      if (!c || !(await list(c, mine))) return;
      // a scene is made of OME-Zarrs; a list without them needs no question to the archive
      let missing = '';
      if (c.under || [...items, ...others].some((i) => i.kind === 'zarr'))
        scenes = await c.scenes(mine.signal).catch((e: Error) => {
          missing = `. Its scene files could not be listed: ${e.message}`;
          return [];
        });
      if (mine.signal.aborted) return;
      renderScenes();
      if (items.some((i) => listed.get(i.id)?.facts.position !== undefined)) {
        by = ['position'];
        renderList();
      }
      if (!items.length) showOthers();
      othersButton.hidden = !others.length;
      othersButton.textContent = `Show the ${others.length} other images too`;
      const { info } = c;
      tell(
        `${imagesText(items.length)} in dandiset ${info.id} (${info.version}), ${info.title}` +
          (info.license ? `. License: ${info.license}` : '') +
          missing,
      );
      if (!items.length && scenes.length)
        tell(`No images in ${cutPath(c.under)}, but ${scenes.length === 1 ? 'a scene' : 'scenes'} of dandiset ${info.id}.`);
      else if (!items.length)
        tell(
          `Dandiset ${info.id} has no TIFF, PNG, JPEG or OME-Zarr images${c.under ? ` in ${cutPath(c.under)}` : ''}. NIfTI comes later.`,
          true,
        );
    } catch (e) {
      if (!mine.signal.aborted) tell(String((e as Error).message ?? e), true);
    }
  }

  // ------------------------------------------------------------ a folder on the computer
  type Chosen = (folder: Folder, handle: DirHandle | null, before?: KeptFolder) => Promise<void>;
  const filesInput = h('input', { type: 'file', id: 'od-files', hidden: true, multiple: true });
  filesInput.webkitdirectory = true;
  dlg.append(filesInput);
  /** the browser's own dialog; every call comes from a click, as the browser asks */
  async function pickFolder(then: Chosen) {
    if (!canKeep) {
      filesInput.value = '';
      filesInput.onchange = () => {
        const f = [...(filesInput.files ?? [])];
        if (f.length) void then(folderOfFiles(f), null);
        else tell('The folder has no files.', true);
      };
      return filesInput.click();
    }
    const pick = (window as unknown as { showDirectoryPicker(o: object): Promise<DirHandle> }).showDirectoryPicker;
    try {
      const d = await pick.call(window, { id: 'images', mode: 'read' });
      await then(folderOfHandle(d), d);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') tell(`The folder cannot be opened: ${(e as Error).message}`, true);
    }
  }
  // one or several files: no folder has to be chosen for a single image
  const someInput = h('input', { type: 'file', id: 'od-some-files', hidden: true, multiple: true });
  dlg.append(someInput);
  function pickFiles(then: (files: File[]) => void = (f) => void readFiles(f)) {
    someInput.value = '';
    someInput.onchange = () => {
      const f = [...(someInput.files ?? [])];
      if (f.length) then(f);
    };
    someInput.click();
  }
  async function readFiles(files: readonly File[]) {
    if (files.length === 1 && isProject(files[0]!.name) && o.project) {
      dlg.close();
      return void o.project(files[0]!);
    }
    await readFolder(folderOfFiles(files), null);
  }
  async function openKept(k: KeptFolder, then: Chosen) {
    try {
      const ok = (await k.handle.queryPermission?.({ mode: 'read' })) ?? 'granted';
      if (ok !== 'granted' && (await k.handle.requestPermission?.({ mode: 'read' })) !== 'granted')
        return tell(`The browser does not let this page read "${k.name}".`, true);
      await then(folderOfHandle(k.handle), k.handle, k);
    } catch (e) {
      tell(goneText(e, k.name) ?? `"${k.name}" cannot be opened: ${(e as Error).message}`, true);
    }
  }
  /** buttons for the folders of earlier visits; `only`: those with this name */
  async function showKept(into: HTMLElement, then: Chosen, only?: string) {
    const l = canKeep ? (await keptFolders()).filter((k) => only === undefined || k.name === only) : [];
    into.replaceChildren(
      ...l.flatMap((k) => [
        h('button', { type: 'button', className: 'od-again', onclick: () => void openKept(k, then) }, `Open "${k.name}" again`),
        h(
          'button',
          {
            type: 'button',
            className: 'od-link',
            'aria-label': `Forget the folder ${k.name}`,
            onclick: () => {
              const drop = () => {
                if (k.key !== keptKey) return;
                keptKey = null;
                keepTick.checked = false;
                unkept = new Set(said.keys());
              };
              drop();
              void inTurn('forget', async () => {
                drop(); // a keep before this one may have found this folder meanwhile
                await forgetFolder(k.key);
                await showKept(into, then, only);
              });
            },
          },
          'forget',
        ),
      ]),
    );
  }
  /** the folder of the list chosen again (a folder input gives no handle to compare: then most of its files have to be the same) */
  async function isSame(folder: Folder, handle_: DirHandle | null): Promise<boolean> {
    if (!(collection instanceof FolderCollection)) return false;
    if (handle_ && dir) return (await dir.isSameEntry?.(handle_).catch(() => false)) ?? false;
    return !handle_ && !dir && sameFiles(collection.folder, folder, items);
  }
  const readFolder: Chosen = async (folder, handle_, given) => {
    const again = await isSame(folder, handle_);
    if (!again && !(await mayReplace())) return;
    // whether it is remembered. What the person does meanwhile (untick, "forget") comes first: then it looks again, so their last wish wins
    let before: KeptFolder | undefined;
    let after: Promise<void>;
    do {
      after = keeping;
      await after;
      before = given ? (await keptFolders()).find((k) => k.key === given.key) : handle_ ? await keptAs(handle_) : undefined;
    } while (after !== keeping);
    const held = again ? { said, unkept, listKey } : null; // what was said stays, by path
    const mine = begin();
    const c = new FolderCollection(folder, tools);
    collection = c;
    dir = handle_;
    keptKey = before?.key ?? null;
    said = new Map([...(before?.facts ?? []), ...(held?.said ?? [])]);
    if (held) ({ unkept, listKey } = held);
    keepTick.checked = !!before;
    keepBox.hidden = !handle_;
    if (before && held) void keep();
    await readOn(c, mine);
  };
  void showKept(kept, readFolder);
  async function readOn(c: FolderCollection, mine: AbortController) {
    furtherButton.hidden = othersButton.hidden = true;
    const chosen = c.title === CHOSEN;
    const where = chosen ? 'the chosen files' : `the folder "${c.title}"`;
    tell(`Reading the names in ${where}…`);
    try {
      if (!(await list(c, mine))) return;
      furtherButton.hidden = !c.more;
      const others = [
        c.othersText(),
        chosen && c.projects.length ? `Not opened: ${c.projects.join(', ')}. To open a project file, choose or drop it by itself.` : '',
      ]
        .filter(Boolean)
        .join(' ');
      const rest = others ? ` ${others}` : '';
      const looked = c.more ? ` The first ${c.seen} files were looked at.` : '';
      if (items.length) tell(`${imagesText(items.length)} in ${where}.${rest}${looked}`);
      else tell(`There are no TIFF, PNG or JPEG images in ${where}. OME-Zarr and NIfTI come later.${rest}${looked}`, true);
      // files chosen one by one are the ones that the person wants
      if (chosen && items.length) {
        picked = items.slice(0, PICK);
        renderRows();
        if (items.length === 1) await examine(picked, undefined, others);
      }
    } catch (e) {
      if (!mine.signal.aborted) tell(goneText(e, c.title) ?? `The folder cannot be read: ${(e as Error).message}`, true);
    }
  }
  const furtherButton = h(
    'button',
    {
      type: 'button',
      id: 'od-further',
      hidden: true,
      onclick: () => {
        stop();
        if (collection instanceof FolderCollection) void readOn(collection, (busy = new AbortController()));
      },
    },
    'Look at more files',
  );
  function showOthers() {
    items.push(...others);
    others = [];
    othersButton.hidden = true;
    renderList();
  }
  const othersButton = h('button', { type: 'button', id: 'od-others', hidden: true, onclick: showOthers });
  const keepTick: HTMLInputElement = h('input', { type: 'checkbox', id: 'od-keep', onchange: () => void keep(true) });
  const keepBox = h(
    'div',
    { id: 'od-keepbox', hidden: true },
    h('label', { className: 'od-check' }, keepTick, 'Remember this folder and its sections in this browser'),
    h(
      'p',
      { className: 'od-note' },
      'Other pages on sensein.group, including test versions of this site, could then read this folder. Do not tick it for confidential data.',
    ),
  );
  // Keeping and forgetting take several steps in the browser's store. They run one after another, so the last wish of the person wins:
  // a folder that is still being stored when they untick the box is forgotten after that
  let keeping: Promise<void> = Promise.resolve();
  const inTurn = (what: 'remember' | 'forget', f: () => Promise<void>): Promise<void> =>
    (keeping = keeping.then(f).catch((e: unknown) => {
      keepTick.checked = false;
      tell(`This browser cannot ${what} the folder (${(e as Error).message}).`, true);
    }));
  /** keeps the folder with what was said about its images, when the person asked for it; `changed`: they just ticked or unticked the box */
  function keep(changed = false): Promise<void> {
    const [d, list, was] = [dir, listKey, keptKey]; // the folder this is about: another one may be open when it is its turn
    if (!d || (!changed && !keepTick.checked)) return keeping;
    const forget = changed && !keepTick.checked;
    return inTurn(forget ? 'forget' : 'remember', async () => {
      if (forget) {
        await forgetSame(d, list === listKey ? keptKey : was);
        if (list === listKey) {
          keptKey = null;
          unkept = new Set(said.keys());
        }
      } else {
        const key = (list === listKey ? keptKey : null) ?? (await keptAs(d))?.key ?? Date.now();
        if (list !== listKey || !keepTick.checked) return; // another list, or unticked meanwhile
        keptKey = key;
        const now = [...said];
        await keepFolder({ key, name: d.name, handle: d, facts: now });
        if (list === listKey) for (const [k, f] of now) if (said.get(k) === f) unkept.delete(k);
      }
      if (changed) await showKept(kept, readFolder);
    });
  }

  const search = h('input', {
    type: 'search',
    id: 'od-filter',
    placeholder: 'filter by name',
    'aria-label': 'Filter by name',
    oninput: () => ((filter = search.value.trim().toLowerCase()), (more = SHOW), renderRows()),
  });
  const order = arrangedBy({
    id: 'od-by',
    label: (k) => (k === 'path' ? 'Name' : (collection?.properties.find((p) => p.key === k)?.label ?? k)),
    onChange(to) {
      by = to;
      renderList();
    },
  });
  const all = h(
    'button',
    {
      type: 'button',
      id: 'od-all',
      onclick: () => {
        const list = shownItems();
        const none = picked.length > 0;
        picked = none ? [] : list.slice(0, PICK);
        renderRows();
        if (!none && list.length > PICK) tell(`The first ${PICK} of ${list.length} images are picked: "Pick all shown" stops there.`);
      },
    },
    'Pick all shown',
  );
  // several chosen: what the person wants to see, instead of what the files would make of them
  const ways_ = waysBar({
    id: 'od',
    gallery: () => {
      const c = collection;
      showGallery(
        inListOrder(picked).map((i) => ({
          sample: label(i),
          image: i.path,
          open: () => examine([i]),
          load: async (signal) => {
            if (!c) return previewAsset({ asset: i.id, dandiset: '', version: '' }, signal);
            const r = await c.resolve([i], signal);
            return preview(signal, r.files, r.local);
          },
        })),
      );
    },
    open: (how) => void examine(inListOrder(picked), undefined, '', how),
  });
  const facts = factsEditor({
    id: 'od',
    rows: () => (picked.length ? inListOrder(picked) : shownItems()).map((i) => ({ key: i.id, name: label(i), path: i.path })),
    get: (k) => {
      const i = items.find((x) => x.id === k);
      return i ? factsOf(i) : {};
    },
    set(changes) {
      for (const [k, f] of changes) {
        said.set(k, f);
        unkept.add(k);
      }
      // a stack is put together by section or position once these are known
      if (by.join() === 'path')
        by = [[...changes.values()].every((f) => f.position !== undefined) ? 'position' : changes.size > 1 ? 'section' : 'path'];
      renderList();
      void keep();
    },
  });
  const sceneBox = h('details', { id: 'od-scenes', hidden: true });
  function renderScenes() {
    sceneBox.hidden = !scenes.length;
    sceneBox.replaceChildren(
      h('summary', {}, `Scenes (${scenes.length}): images that the makers of the dataset put together`),
      ...scenes.map((i) =>
        h(
          'button',
          { type: 'button', className: 'od-link', title: i.path, onclick: () => void openScene(i) },
          i.name.replace(/(_neuroglancer)?_scene\.json$/i, ''),
        ),
      ),
    );
  }
  const rows = h('ol', { id: 'od-rows' });
  const moreButton = h(
    'button',
    { type: 'button', id: 'od-more', hidden: true, onclick: () => ((more += SHOW), renderRows()) },
    'Show more',
  );
  listBox.append(
    h('div', { className: 'od-row' }, search, all),
    order.element,
    h('p', { className: 'od-note' }, 'Pick one image, or several to see them together.'),
    sceneBox,
    facts.element,
    rows,
    h('div', { className: 'od-row' }, moreButton, furtherButton, othersButton),
    ways_.element,
    keepBox,
  );

  const inListOrder = (l: readonly Item[]): Item[] =>
    inOrder(
      l.map((i) => ({ id: i.id, path: i.path, props: i.props, facts: factsOf(i), i })),
      by,
    ).map((x) => x.i);
  const shownItems = () => inListOrder(filter ? items.filter((i) => i.path.toLowerCase().includes(filter)) : items);
  function renderList() {
    const names = new Set<string>();
    twice = new Set(items.filter((i) => names.has(i.name) || !names.add(i.name)).map((i) => i.name));
    const f = items.map(factsOf);
    const value = (n: number, key: string) =>
      key === 'section' || key === 'position' || key === 'contrast' ? f[n]![key] : items[n]!.props[key];
    // sections that are only the samples under another name are offered once
    const own = items.some((i) => i.props.section !== undefined || said.has(i.id) || listed.has(i.id));
    const have = (collection?.properties ?? []).filter(
      (p) => (p.key !== 'section' || own) && new Set(items.map((_, n) => value(n, p.key))).size > 1,
    );
    const can = ['path', ...have.map((p) => p.key)];
    by = by.filter((p) => can.includes(keyOf(p)));
    if (!by.length) by = ['path'];
    order.show(by, can);
    renderRows();
  }
  /** the row of each image, made once: a list that arrives in parts, or is put in another order, keeps the rows and their pictures */
  const made = new Map<string, HTMLLIElement>();
  const box = (li: Element) => li.querySelector('input')!;
  // the rows on screen without a picture, in the order they came into view; one picture is made at a time
  const wanted = new Map<Element, Item>();
  const waiting = new Map<Element, Item>();
  const watch = new IntersectionObserver(
    (seen) => {
      for (const { target, isIntersecting } of seen) {
        const i = waiting.get(target);
        if (i && isIntersecting) wanted.set(target, i);
        else wanted.delete(target);
      }
      void pictures();
    },
    { root: rows, rootMargin: '100px' },
  );
  let drawing = false;
  const turn = new PictureTurn(o.loading);
  async function pictures() {
    if (drawing) return;
    drawing = true;
    while (wanted.size) {
      if (turn.waits()) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      const [c, i] = wanted.entries().next().value as [HTMLCanvasElement, Item];
      wanted.delete(c);
      waiting.delete(c);
      watch.unobserve(c);
      await paint(c, i);
    }
    drawing = false;
  }
  const factText = (i: Item) => {
    const f = factsOf(i);
    return [
      f.section !== undefined ? `section ${f.section}` : '',
      f.contrast,
      f.position !== undefined ? `at ${f.position} µm${f.from === 'assumed' ? ' (assumed)' : ''}` : '',
      i.props.acquisition,
      i.props.format,
      i.size ? mb(i.size) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  };
  /** the image in words, where the site's list has it; its file name stands below */
  const inWords = (i: Item): string => {
    const f = listed.get(i.id)?.facts;
    if (!f?.section) return '';
    return [`Section ${f.section}`, f.contrast && (meanings.get(f.contrast) ?? f.contrast)].filter(Boolean).join(', ');
  };
  function rowOf(i: Item): HTMLLIElement {
    const c = h('canvas', { width: THUMB.px, height: THUMB.px, dataset: { id: i.id }, 'aria-hidden': 'true' });
    waiting.set(c, i);
    watch.observe(c);
    const tick: HTMLInputElement = h('input', {
      type: 'checkbox',
      'aria-label': `Pick ${i.name}`,
      onchange: () => pick(i, tick.checked),
    });
    return h(
      'li',
      {},
      h('label', {}, tick, c, h('span', { className: 'od-name', title: i.path }, h('b', {}), h('span', {}, i.name), h('small', {}))),
    );
  }
  function forgetRows() {
    watch.disconnect();
    for (const m of [made, wanted, waiting]) m.clear();
    rows.replaceChildren();
  }
  function renderRows() {
    const list = shownItems();
    const on = new Set(picked);
    rows.replaceChildren(
      ...list.slice(0, more).map((i) => {
        let li = made.get(i.id);
        if (!li) made.set(i.id, (li = rowOf(i)));
        box(li).checked = on.has(i);
        li.className = on.has(i) ? 'on' : '';
        li.querySelector('small')!.textContent = factText(i);
        li.querySelector('.od-name b')!.textContent = inWords(i);
        li.querySelector('.od-name span')!.textContent = label(i);
        return li;
      }),
    );
    moreButton.hidden = list.length <= more;
    moreButton.textContent = `Show more (${list.length - more} left)`;
    facts.refresh();
    count();
  }
  async function paint(c: HTMLCanvasElement, i: Item) {
    const g = c.getContext('2d')!;
    let why = 'the file is too large for a small picture';
    try {
      const small = listed.get(i.id)?.thumb;
      const own = small && (await fetch(new URL(small, COLLECTIONS).href).then((r) => (r.ok ? r.blob() : null)));
      const b = own || (await collection?.thumbnail(i, THUMB.px));
      if (b) {
        let m = await createImageBitmap(b);
        const k = THUMB.px / Math.max(m.width, m.height);
        if (own && k < 1) {
          const whole = m;
          m = await createImageBitmap(whole, {
            resizeWidth: Math.max(1, Math.round(whole.width * k)),
            resizeHeight: Math.max(1, Math.round(whole.height * k)),
            resizeQuality: 'high',
          });
          whole.close();
        }
        g.clearRect(0, 0, THUMB.px, THUMB.px); // what an earlier try left
        delete c.dataset.none;
        c.title = '';
        g.drawImage(m, (THUMB.px - m.width) / 2, (THUMB.px - m.height) / 2);
        m.close();
        return;
      }
    } catch (e) {
      why = (e as Error).message;
      if (outOfMemory(e)) {
        thumbs.stop(); // its memory is free again
        why = NO_MEMORY;
        const ms = turn.tryLater(e, c);
        if (ms !== null)
          setTimeout(() => {
            if (!made.get(i.id)?.contains(c)) return; // another list meanwhile
            waiting.set(c, i);
            watch.observe(c);
          }, ms);
      }
    }
    if (c.dataset.none) return; // it says so already
    c.dataset.none = c.title = `No preview: ${why}`;
    g.fillStyle = '#bbb';
    g.font = '13px sans-serif';
    g.textAlign = 'center';
    g.fillText('no preview', THUMB.px / 2, THUMB.px / 2 + 4);
  }
  function pick(i: Item, on: boolean) {
    picked = on ? [...picked, i] : picked.filter((x) => x !== i);
    const li = made.get(i.id);
    if (li) li.className = on ? 'on' : '';
    facts.refresh();
    count();
  }
  function count() {
    ways_.show(picked.map((i) => ({ zarr: isZarrPath(i.name), section: factsOf(i).section })));
    all.textContent = picked.length ? 'Pick none' : 'Pick all shown';
  }

  // ------------------------------------------------------------ what the files say, and what the person is asked
  /** reads the headers of the picked images, asks what is missing, and shows the image */
  /** `note`: said with the image once it is on screen; `how`: sections, too, open on each other (`layers`), or as a stack with its first
   * images side by side (`beside`) */
  async function examine(list: readonly CollectionItem[], newest: () => boolean = o.turn?.() ?? (() => true), note = '', how: How = '') {
    if (!list.length) return;
    stop();
    const mine = (busy = new AbortController());
    // what the person opened in the meantime stays: an image that comes late is dropped
    const late = () => mine.signal.aborted || !newest();
    checking = (t) => !late() && tell(t);
    tell(list.length > 1 ? `Reading the headers of ${list.length} files…` : `Reading ${list[0]!.name}…`);
    try {
      const c = collection;
      const r = c
        ? await c.resolve(list, mine.signal)
        : {
            files: await filesOfSpec({ files: list.map((i) => ({ asset: i.id, dandiset: '', version: '' })) }, get),
            planes: [],
            voxel: [null, null, null] as VolumeInfo['voxel'],
          };
      if (late()) return;
      const local = 'local' in r ? r.local : undefined;
      if (!local) refuseTooLarge(r.files);
      const cost = local ? '' : costText(r.files);
      if (cost && !(await agreed(cost))) return tell('');
      if (late()) return;
      if (cost) tell('Loading…');
      const im: Opened = await (local ? reader.open([...local], { known: r.files }) : openFiles(r.files, {}, SEEN[how]));
      if (late()) return im.close();
      const cost_ = im.cost?.();
      if (cost_ && !(await agreed(cost_, 'Open anyway'))) return tell('');
      if (late()) return;
      const { voxel: v } = im.info;
      // images open together: what is asked, and what the lists say, is about the first of them
      const at = im.info.beside ? r.files.findIndex((f) => f.url === im.info.files[0]!.url) : -1;
      const only = <T>(l: readonly T[]): readonly T[] => (at < 0 ? l : l.slice(at, at + 1));
      const items_ = only(list);
      // the file itself first, then its side file
      const voxel = (im.info.beside ? [...v] : [v[0] ?? r.voxel[0], v[1] ?? r.voxel[1], v[2] ?? r.voxel[2]]) as VolumeInfo['voxel'];
      let from = v[2] !== null ? 'From the image file.' : 'voxelFrom' in r && r.voxelFrom ? `From ${r.voxelFrom}.` : '';
      if (voxel[2] === null && !c)
        from = 'Not in the image file. An asset id does not lead to its side files: a link to the dandiset does. ';
      else if (voxel[2] === null && 'sideFailed' in r && r.sideFailed) from = 'Not in the image file. Its side files could not be read. ';
      const assets = only(r.files).map((f) => f.dandi?.asset);
      const sides = only(r.planes);
      const k = voxel[2] === null ? knownPixel(await known, assets, im.info.planes) : null;
      if (k && 'um' in k) {
        [voxel[1], voxel[2]] = k.um;
        from = `Not in the file: ${k.how}.`;
      }
      const each = k && 'each' in k ? k.each : [];
      const planes = withFacts(
        items_.map((_, i): PlaneInfo => {
          const pixel = im.info.planes?.[i]?.pixel ?? sides[i]?.pixel ?? each[i]?.pixel;
          return { ...sides[i], ...(pixel !== undefined ? { pixel } : {}) };
        }),
        items_.map((i) => ({ ...listed.get(i.id)?.facts, ...said.get(i.id) })),
      );
      const sizes = voxel[2] === null && items_.length > 1 ? planes.flatMap((p) => p.pixel ?? []) : [];
      if (sizes.length) {
        const [lo, hi] = [Math.min(...sizes), Math.max(...sizes)].map((v) => +v.toPrecision(3));
        const few =
          sizes.length < items_.length
            ? `${sizes.length} of the ${items_.length} images give their pixel size`
            : 'The images have their own pixel sizes';
        from = `${few} (${lo === hi ? lo : `${lo} to ${hi}`} µm). Leave this empty to keep them: views side by side are then matched by size. `;
      }
      const info = describe(im.info, { voxel, planes });
      const { beside, say } = sideBySide(info, how);
      note = [note, say].filter(Boolean).join(' ');
      if (k && 'um' in k) info.notes = [...info.notes, `Pixel size: ${k.how}.`];
      const thickness = 'thickness' in r ? r.thickness : undefined;
      const sized = (voxel[1] !== null && voxel[2] !== null) || (!!info.planes?.length && info.planes.every((p) => p.pixel !== undefined));
      // slides that say their pixel size open at once, as separate sections: the distance between them can be given later
      const slides = !!info.zarr && info.shape === 'sections';
      const complete =
        sized &&
        (info.size[0] === 1 || slides || (voxel[1] !== null && voxel[2] !== null && voxel[0] !== null && !im.opened.shapeUnknown)) &&
        !im.opened.series &&
        !im.opened.times;
      handle?.close();
      handle = im;
      if (c) madeOf.set(info.id, { list: listKey, ids: items_.map((i) => i.id) });
      if (complete) return void (await put(info, r.files, local, late, note, beside));
      tell('');
      ask(info, { opened: im.opened, from, ...(thickness ? { thickness } : {}) }, async (answer) => {
        await put(describe(info, answer), r.files, local, late, note, beside);
      });
    } catch (e) {
      const c = collection;
      if (!late()) tell((c instanceof FolderCollection && goneText(e, c.title)) || String((e as Error).message ?? e), true);
    }
  }
  /** whether the images stand side by side, and what to say when that was asked for and cannot be */
  function sideBySide(info: VolumeInfo, how: How): { beside: boolean; say: string } {
    const beside = how === 'beside' && info.shape === 'sections' && info.size[0] > 1;
    // how they were placed is said with the image (laidText): here only why they do not stand side by side
    const say =
      'Only flat images of one kind can stand side by side, so these are open on each other. Switch one off and on in the list of images.';
    return { beside, say: how === 'beside' && !beside && info.beside?.length ? say : '' };
  }
  async function sceneIn(f: { name: string; size?: number; url?: string }, signal?: AbortSignal): Promise<Scene> {
    if ((f.size ?? 0) > SCENE.bytes) throw new ReadError(`${f.name} is ${mb(f.size!)}. That is too large for a scene file`);
    // the archive may not state the size, or a wrong one
    return readScene(await get(f.url!, signal, SCENE.bytes));
  }
  /** the opened images of a scene, with the places it names; `dress` shows them as it does; `say`: what is left out, with what `left` says */
  function inScene(
    im: Opened,
    info: VolumeInfo,
    s: Scene,
    file: FileRef,
    left: readonly string[],
  ): { info: VolumeInfo; dress: NonNullable<ShownImage['dress']>; say: string } {
    const back = im.inScene && inverse(im.inScene);
    if (!back) throw new ReadError('the scene has fewer than two images that this page can show');
    const all = { ...info, scene: sceneOf(s, back, file) };
    const out = [...left, ...brightnessOf(s, all).left];
    const nameOf = (zarr: string | undefined, name: string) => all.scene.names[zarr ?? ''] ?? name;
    // when it is the first image that the scene changes, all others have the same to say
    const shapes = new Map<string, string[]>();
    for (const b of all.beside ?? []) {
      const { text } = reshaped(b, all, nameOf(all.zarr?.[0]?.zarr, all.name));
      if (text) shapes.set(text, [...(shapes.get(text) ?? []), `"${nameOf(b.zarr.zarr, b.name)}"`]);
    }
    const unclear = [...(im.spaces ?? [])].map(([zarr, names]) => `"${nameOf(zarr, all.name)}": ${spacesText(names)}`);
    const say = [...[...shapes].map(([text, names]) => `${names.join(', ')}: ${text}`), ...unclear, leftText(out)]
      .filter(Boolean)
      .join(' ');
    // the note is short, the log has all of it
    if (leftText(out) !== leftText(out, Infinity)) o.log(leftText(out, Infinity));
    return { info: all, dress: (state) => dressed(state, s, back, all), say };
  }
  /** opens the images of a scene file together, each where the scene puts it */
  async function openScene(i: DandiItem, newest: () => boolean = o.turn?.() ?? (() => true)) {
    const c = collection;
    if (!(c instanceof DandiCollection)) return;
    stop();
    const mine = (busy = new AbortController());
    const late = () => mine.signal.aborted || !newest();
    tell(`Reading ${i.name}…`);
    let left: string[] = [];
    try {
      const s = await sceneIn(i, mine.signal);
      const of = new Map([...items, ...others].map((x) => [zarrIdOf((x as DandiItem).url ?? '') ?? '', x as DandiItem]));
      left = [...s.left];
      const leave = (name: string, why: string) => void left.push(`"${name}": ${why}`);
      const names = new Map(s.images.map((q) => [q.zarr, q.name]));
      const [files, own] = await Promise.all([filesOfScene(s.images, c, of, get, leave, mine.signal), c.resolve([i], mine.signal)]);
      if (late()) return;
      const im = await openFiles(
        files,
        {},
        {
          scene: placesOf(s),
          leave: (f, why) => leave(names.get(zarrIdOf(f.url ?? '') ?? '') ?? f.name, why),
        },
      );
      if (late()) return;
      const cost = im.cost?.();
      if (cost && !(await agreed(cost, 'Open anyway'))) return tell('');
      if (late()) return;
      const { info, dress, say } = inScene(im, describe(im.info, {}), s, own.files[0]!, left);
      handle?.close();
      handle = im;
      dlg.close();
      await o.show({ info, files: filesIn(info), windows: [], dress, ...(say ? { say } : {}) });
    } catch (e) {
      const why = left.length ? `. ${left.slice(0, 3).join('; ')}` : '';
      if (!late()) tell(`The scene cannot be opened: ${(e as Error).message}${why}`, true);
    }
  }
  async function put(
    info: VolumeInfo,
    files: FileRef[],
    local: readonly File[] | undefined,
    late: () => boolean,
    note = '',
    beside = false,
  ) {
    const im = handle!;
    const windows = info.rgb ? [] : await im.window(info.shape === 'volume' ? Math.floor(info.size[0] / 2) : 0);
    if (late()) return;
    dlg.close();
    await o.show({ info, files, windows, ...(local ? { local } : {}), ...(note ? { say: note } : {}), ...(beside ? { beside } : {}) });
  }

  let answered: ((s: Said | null) => void) | null = null;
  function leaveAbout() {
    about.hidden = true;
    form.hidden = examples.hidden = folderBox.hidden = false;
    if (items.length) listBox.hidden = false;
    dlg.classList.remove('od-asking');
    const a = answered;
    answered = null;
    a?.(null);
  }
  /** says what the images cost to load; true: go on */
  function agreed(cost: string, go = 'Load'): Promise<boolean> {
    return new Promise((res) => {
      tell('');
      const ok = h('button', { type: 'button', id: 'od-load', className: 'od-primary' }, go);
      ok.onclick = () => {
        answered = null;
        leaveAbout();
        res(true);
      };
      listBox.hidden = form.hidden = examples.hidden = folderBox.hidden = true;
      about.replaceChildren(
        h('p', { id: 'od-cost' }, cost),
        h('div', { className: 'od-row' }, ok, h('button', { type: 'button', id: 'od-back', onclick: () => leaveAbout() }, 'Back')),
      );
      dlg.classList.add('od-asking');
      about.hidden = false;
      answered = () => res(false);
      if (!dlg.open) dlg.showModal();
      ok.focus();
    });
  }
  /** The panel about an image: the pixel size first. `known`: what the panel is filled with. */
  function ask(
    info: VolumeInfo,
    known: { opened?: OpenedInfo; from?: string; thickness?: number; again?: boolean },
    then: (s: Said) => Promise<void>,
  ) {
    const [z0, y0, x0] = info.voxel;
    const stack = info.size[0] > 1;
    const hint = known.opened?.hint;
    const show = (v: number | null) => (v === null ? '' : String(+v.toPrecision(7)));
    const px = h('input', { id: 'od-px', type: 'text', inputMode: 'decimal', value: show(x0), placeholder: 'not known' });
    const py = h('input', { id: 'od-py', type: 'text', inputMode: 'decimal', value: show(y0), placeholder: 'same' });
    const uneven = x0 !== null && y0 !== null && x0 !== y0;
    const pyRow = h('span', { hidden: !uneven }, ' height ', py, ' µm');
    const dz = h('input', { id: 'od-dz', type: 'text', inputMode: 'decimal', value: show(z0), placeholder: 'not known' });
    const aligned = h('input', { type: 'radio', name: 'od-shape', value: 'volume', checked: info.shape === 'volume' });
    const loose = h('input', { type: 'radio', name: 'od-shape', value: 'sections', checked: info.shape !== 'volume' });
    const open = h('button', { type: 'submit', id: 'od-ok', className: 'od-primary' });
    const label = () => {
      const known_ = positive(px.value) !== null;
      const own = info.planes?.some((p) => p.pixel !== undefined);
      open.textContent = known.again ? 'Use this' : known_ || own ? 'Open' : 'Open in pixels';
      state.textContent = known_
        ? own
          ? 'This replaces the size of each image.'
          : ''
        : own
          ? 'Lengths in label files count pixels, because the images differ. The project file holds the size of each.'
          : 'Without it the image opens in pixels: no lengths or areas in micrometers. You can give it later; what you draw stays where it is.';
    };
    const state = h('p', { className: 'od-note', id: 'od-pxstate' });
    px.oninput = label;
    const facts = [
      `${info.size[2]} x ${info.size[1]} pixels`,
      stack ? `${info.size[0]} planes` : 'one plane',
      info.rgb ? 'color' : info.channels.length > 1 ? `${info.channels.length} channels` : 'gray',
      info.dtype,
      info.format,
    ].join(', ');
    const use = (to: HTMLInputElement, v: number, text: string) =>
      h('button', { type: 'button', className: 'od-link', onclick: () => ((to.value = show(v)), label()) }, text);
    const f = h(
      'form',
      { id: 'od-ask' },
      h('h3', {}, info.name),
      h('p', { className: 'od-note', id: 'od-facts' }, facts),
      h(
        'fieldset',
        { className: 'od-first' },
        h('legend', {}, 'Pixel size'),
        h('label', { htmlFor: 'od-px' }, 'One pixel is '),
        px,
        ' µm wide',
        pyRow,
        h(
          'p',
          { className: 'od-note' },
          known.from ?? '',
          x0 === null && !known.again && !known.from ? 'The files do not say it. ' : '',
          hint && x0 === null ? use(px, hint.um, `Use ${hint.um} µm`) : '',
          hint && x0 === null ? ` (${hint.why})` : '',
        ),
        state,
      ),
    );
    if (stack)
      f.append(
        h(
          'fieldset',
          {},
          h('legend', {}, 'Planes'),
          h('label', { htmlFor: 'od-dz' }, 'From one plane to the next: '),
          dz,
          ' µm ',
          known.thickness && z0 === null ? use(dz, known.thickness, `Use ${known.thickness} µm`) : '',
          known.thickness && z0 === null
            ? h('span', { className: 'od-note' }, ' (the thickness of a section in the side files; right only if no section is missing)')
            : '',
          h('label', { className: 'od-check' }, loose, 'separate sections: shown and annotated one at a time'),
          h('label', { className: 'od-check' }, aligned, 'one aligned volume: it can also be cut across'),
        ),
      );
    // sections and contrasts can be corrected on the image on screen too; the order of the planes is part of the image and stays
    let planes: PlaneInfo[] | null = null;
    if (stack && known.again) {
      const now = Array.from({ length: info.size[0] }, (_, z): PlaneInfo => ({ ...info.planes?.[z] }));
      const same = new Set(now.map((p) => p.name)).size < now.length;
      const list = now.map((p, z) => {
        const path = planePath(info, z) ?? p.name ?? '';
        return { key: String(z), name: `${z}. ${(same && path) || p.name || 'plane'}`, path };
      });
      const editor = factsEditor({
        id: 'od-this',
        rows: () => list,
        get: (k) => now[Number(k)]!,
        set(changes) {
          for (const [k, v] of changes) now[Number(k)] = { ...now[Number(k)], ...v } as PlaneInfo;
          planes = now;
          editor.refresh();
        },
      });
      f.append(editor.element);
    }
    if (info.notes.length) f.append(h('ul', { className: 'od-note' }, ...info.notes.map((n) => h('li', {}, n))));
    f.append(
      h(
        'div',
        { className: 'od-row' },
        open,
        h(
          'button',
          { type: 'button', id: 'od-back', onclick: () => (known.again ? dlg.close() : leaveAbout()) },
          known.again ? 'Cancel' : 'Back',
        ),
      ),
    );
    f.onsubmit = (e) => {
      e.preventDefault();
      const x = positive(px.value);
      const d = positive(dz.value);
      for (const [box, what] of [
        [px, 'The pixel size'],
        [py, 'The height of a pixel'],
        [dz, 'The distance between planes'],
      ] as const) {
        const t = box.value.trim();
        const two = twoWays(t);
        if (two) return tell(`${what}: ${t} can be read as ${two.join(' or ')}. Write one of these.`, true);
        if (t && positive(t) === null) return tell(`${what} is not a number above 0.`, true);
      }
      const y = uneven ? (positive(py.value) ?? x) : x;
      open.disabled = true;
      answered = null;
      void then({
        voxel: [stack ? d : z0, y, x],
        shape: !stack ? 'plane' : aligned.checked ? 'volume' : 'sections',
        ...(planes ? { planes } : {}),
      }).catch((err: Error) => {
        open.disabled = false;
        tell(err.message, true);
      });
    };
    label();
    listBox.hidden = true;
    form.hidden = examples.hidden = folderBox.hidden = true;
    dlg.classList.add('od-asking');
    about.replaceChildren(f);
    about.hidden = false;
    px.focus();
    px.select();
  }

  /** `view`: the layers that the link or project file has */
  async function shownFrom(s: ImageSpec, all: FileRef[], view?: unknown, local?: readonly File[], note = ''): Promise<ShownImage> {
    const files = s.beside ? all.slice(0, 1) : all;
    const sceneFile = s.scene && !local ? (await filesOfSpec({ files: [s.scene] }, get))[0]! : null;
    // a scene speaks for the images of its own dataset only: a link could name one of another
    if (sceneFile && !(sceneFile.dandi?.dandiset && all.every((f) => f.dandi?.dandiset === sceneFile.dandi!.dandiset)))
      throw new Error('the scene file is not of the same dataset as the images');
    const scene = sceneFile && (await sceneIn(sceneFile));
    const im: Opened = await (local
      ? reader.open([...local], { ...s.options, known: files })
      : openFiles(all, s.options, scene ? { scene: placesOf(scene), first: 0 } : s.beside && 'together'));
    // an id from before ids were lasting: one that this image had
    const old = s.v === 1 && !!im.info.former?.includes(s.id);
    if (im.info.id !== s.id && !old) {
      im.close();
      if (s.v === 1)
        throw new Error(
          'it was saved by an earlier version of this page, which cannot tell whether the image is still the same. ' +
            'Open the image again with "Open" and save the view again',
        );
      throw new Error(`the ${local ? 'folder' : 'archive'} now holds other files than those the view was made with`);
    }
    let info = describe(im.info, {
      voxel: s.voxel,
      shape: s.shape,
      ...(s.planes ? { planes: s.planes } : {}),
      ...(s.hand ? { hand: s.hand } : {}),
    });
    let left = '';
    if (scene) {
      const has = new Set(all.map((f) => zarrIdOf(f.url ?? '')));
      const without = scene.images.filter((i) => !has.has(i.zarr)).map((i) => `"${i.name}": the view was saved without it`);
      ({ info, say: left } = inScene(im, info, scene, sceneFile!, [...scene.left, ...without]));
    }
    // as the link has it: the size of a pixel, the places that a person marked, and which of the images are on
    const cost = im.cost?.(info, seenIn(view, info)) ?? '';
    if (cost) {
      const go = await agreed(cost, 'Open anyway');
      dlg.close();
      if (!go) throw new Error('you chose not to open it');
    }
    handle?.close();
    handle = im;
    const from = local ? 'project file' : 'link or file';
    let renamed = renamedPlanes(s, files);
    if (renamed.length && !local) {
      const asked = files.map((f) => ({ id: f.dandi?.asset ?? '', path: f.dandi?.path ?? '', dandiset: f.dandi?.dandiset || 'none' }));
      renamed = renamedPlanes(s, files, await listedFacts(COLLECTIONS, asked));
    }
    const other = renamedPlanesText(s, files, renamed, from);
    // a corrected pixel size is part of a link; when the file states another one, the person hears of both
    const [was, now] = [im.info.voxel[2], info.voxel[2]];
    const sized =
      was !== null && now !== null && Math.abs(was - now) > 1e-6 * was
        ? `The ${local ? 'project' : 'link or'} file gives ${+now.toPrecision(4)} \u00b5m per pixel; the image itself says ${+was.toPrecision(4)} \u00b5m.`
        : '';
    const change = contentChange(s.content, im.info.content);
    const changed =
      change === 'same' ? '' : change === 'changed' ? changedText(all.length, !!s.beside) : unknownText(all.length, !!s.beside);
    const moved =
      sceneFile && s.scene!.digest && s.scene!.digest !== sceneFile.digest
        ? 'The scene file has changed on DANDI since the view was saved. The images can lie in other places now.'
        : '';
    const text = [note, changed, moved, left, other, sized, cost].filter(Boolean).join(' ');
    const windows = info.rgb ? [] : await im.window(info.shape === 'volume' ? Math.floor(info.size[0] / 2) : 0);
    return {
      info,
      files,
      windows,
      ...(local ? { local } : {}),
      ...(info.scene ? { places: (state) => placesAgain(state, info.scene!.points, !moved) } : {}),
      ...(text ? { say: text } : {}),
    };
  }
  /** a project with images of a folder on the computer: asks for the folder and checks that they are the same files */
  function askFolder(s: ImageSpec, view?: unknown): Promise<ShownImage | null> {
    stop(); // an image on its way gives way to the question
    const want = localFiles(s)!;
    const name = s.folder ?? 'folder';
    return new Promise((res) => {
      const end = (im: ShownImage | null) => {
        closed = answer = null;
        res(im);
        if (dlg.open) dlg.close(); // its close event puts the dialog back
      };
      closed = () => end(null);
      const then: Chosen = async (folder) => {
        checking = (t) => closed && tell(t);
        tell('Looking for the files…');
        try {
          const found = await findAgain(want, folder, tools);
          const local = found.files;
          const files = want.map((w, i): FileRef => ({
            name: local[i]!.name,
            size: w.size,
            digest: w.digest,
            local: { folder: folder.name, path: found.paths[i]! },
          }));
          const im = await shownFrom(s, files, view, local, renamedText(found.renamed));
          if (closed) end(im);
        } catch (e) {
          tell(goneText(e, folder.name) ?? `${(e as Error).message}. Choose another folder, or close this.`, true);
        }
      };
      answer = then;
      const again = h('span', {});
      void showKept(again, then, name);
      listBox.hidden = form.hidden = examples.hidden = folderBox.hidden = true;
      about.replaceChildren(
        h('h3', {}, name === CHOSEN ? 'Where are the images?' : `Where is the folder "${name}"?`),
        h(
          'p',
          {},
          `The project shows ${imagesText(want.length)} from a computer, such as ${want[0]!.path}. The images are not in the project file. ` +
            'Choose their folder or the files, and the page checks that they are the same files.',
        ),
        h(
          'div',
          { className: 'od-row' },
          again,
          h(
            'button',
            { type: 'button', id: 'od-pick-again', className: 'od-primary', onclick: () => void pickFolder(then) },
            'Choose the folder…',
          ),
          h(
            'button',
            { type: 'button', id: 'od-files-again', onclick: () => pickFiles((f) => void then(folderOfFiles(f), null)) },
            'Choose the files…',
          ),
        ),
      );
      dlg.classList.add('od-asking');
      about.hidden = false;
      tell('');
      if (!dlg.open) dlg.showModal();
    });
  }

  return {
    dialog: dlg,
    /** images, or one folder, dropped on the page. `folder`: its handle, null when the browser gives none, undefined when no folder was dropped */
    async drop(files: readonly File[], folder?: Promise<DirHandle | null> | null) {
      const read = answer ?? readFolder;
      if (!answer) {
        if (!about.hidden) leaveAbout();
        if (!dlg.open) dlg.showModal();
        go_('here');
      }
      if (folder === undefined) return answer ? answer(folderOfFiles(files), null) : readFiles(files);
      const d = await folder?.catch(() => null);
      if (d) await read(folderOfHandle(d), d);
      else tell('This drop holds a folder that cannot be read. Press "Choose a folder…", or drop only files.', true);
    },
    /** the dialog, with `text` looked up when given, else at one of its ways in, or as it was */
    open(text = '', way?: Way) {
      if (!about.hidden) leaveAbout();
      if (!dlg.open) dlg.showModal();
      if (text) {
        go_('link');
        input.value = text;
        void look();
      } else go_(way ?? (dlg.dataset.way as Way));
    },
    /** the panel again for the image on screen: resolves to what the person says now, null when nothing changes */
    correct(info: VolumeInfo): Promise<Said | null> {
      return new Promise((res) => {
        tell('');
        if (!dlg.open) dlg.showModal();
        answered = res;
        ask(info, { again: true }, async (s) => {
          res(s);
          dlg.close();
        });
        answered = res;
      });
    },
    /**
     * An image as a link or a project file names it, the same files again: from the archive, or (only for a project file) from the folder on
     * the computer, which the person is asked for. Null when they close the dialog instead. `view`: the layers it is shown with.
     */
    async fromSpec(x: unknown, from: 'link' | 'project file' = 'link', view?: unknown): Promise<ShownImage | null> {
      const s = readSpec(x);
      if (localFiles(s)) {
        if (from === 'link') throw new Error('it is on the computer of the person who made the link, and a link cannot carry it');
        return askFolder(s, view);
      }
      return shownFrom(s, await filesOfSpec({ files: [...(s.files as SpecAsset[]), ...(s.beside ?? [])] }, get), view);
    },
    /**
     * One image of the archive that the page draws beside another, read whole and not shown: the page hands the file to the viewer. In
     * pixels; the page says where it lies. `part` hears how much of it has come (0 to 1).
     */
    async readAsset(
      a: SpecAsset,
      more: { stop?: AbortSignal; part?: (part: number) => void } = {},
    ): Promise<{ info: VolumeInfo; file: File }> {
      let sha256: string | undefined;
      const files = await filesOfSpec({ files: [a] }, async (url, _, most) => {
        const d = await get(url, more.stop, most);
        sha256 ??= (d as { metadata?: { digest?: Record<string, string> } } | null)?.metadata?.digest?.['dandi:sha2-256'];
        return d;
      });
      refuseTooLarge(files);
      const file = await wholeFile(inputOf(files[0]!), { ...more, sha256 });
      const im = await reader.open([file], { known: files });
      try {
        return { info: describe(im.info, { voxel: [1, 1, 1] }), file };
      } finally {
        im.close();
      }
    },
    /** What an OME-Zarr of the archive says of itself, for a view beside the image on screen: its parts are read by the viewer. */
    async describeAsset(a: SpecAsset): Promise<VolumeInfo> {
      const files = await filesOfSpec({ files: [a] }, get);
      const im = await openFiles(files);
      try {
        return describe(im.info, { voxel: im.info.voxel });
      } finally {
        im.close();
      }
    },
    /**
     * Images named by their assets (an entry of Explore's list), one or several as a stack in this order. `facts`: what is known about
     * each, and `how` they are seen together (open-several.ts). Without a pixel size the image opens in pixels, and the bar under it says
     * so. The dialog appears only to ask about an image that costs much. What is opened in the meantime stays: an image that comes late is
     * dropped. Throws when it cannot be opened.
     */
    async openAssets(assets: readonly SpecAsset[], facts: readonly (Facts | undefined)[] = [], how: How = ''): Promise<void> {
      const newest = o.turn?.() ?? (() => true);
      stop();
      const mine = (busy = new AbortController());
      const late = () => mine.signal.aborted || !newest();
      const may = async (cost: string | undefined, go?: string) => {
        if (!cost || (await agreed(cost, go))) return true;
        dlg.close();
        return false;
      };
      try {
        const { dandiset, version } = assets[0]!;
        const found = await itemsOfSpec(assets, get);
        const set = dandiset ? await dandisetInfo(dandiset, version || undefined, get) : null;
        const r = set
          ? await new DandiCollection(set, '', get).resolve(found.map((x) => x.item))
          : { files: found.map((x) => x.file), planes: [], voxel: [null, null, null] as VolumeInfo['voxel'] };
        if (late()) return;
        refuseTooLarge(r.files);
        if (!(await may(costText(r.files))) || late()) return;
        const im = await openFiles(r.files, {}, SEEN[how]);
        if (late()) return im.close();
        if (!(await may(im.cost?.(), 'Open anyway')) || late()) return;
        handle?.close();
        handle = im;
        const { voxel: v, beside } = im.info;
        const at = beside ? r.files.findIndex((f) => f.url === im.info.files[0]!.url) : -1;
        const only = <T>(l: readonly T[]): readonly T[] => (at < 0 ? l : l.slice(at, at + 1));
        const voxel = (beside ? [...v] : [v[0] ?? r.voxel[0], v[1] ?? r.voxel[1], v[2] ?? r.voxel[2]]) as VolumeInfo['voxel'];
        // measured sizes that the file does not say (open-data.json), such as the scale of the photos of the slabs
        const ids = only(r.files).map((f) => f.dandi?.asset);
        const k = voxel[2] === null ? knownPixel(await known, ids, im.info.planes) : null;
        if (k && 'um' in k) [voxel[1], voxel[2]] = k.um;
        if (late()) return;
        const info = describe(im.info, { voxel, planes: withFacts(only(r.planes), only(facts)) });
        if (k && 'um' in k) info.notes = [...info.notes, `Pixel size: ${k.how}.`];
        const { beside: side, say: note } = sideBySide(info, how);
        await put(info, r.files, undefined, late, note, side);
      } catch (e) {
        if (!late()) throw e;
      }
    },
    /** what the person typed in the list and is kept nowhere else, in words; empty: nothing */
    lost,
    /** takes corrections made on the image on screen into the list it was opened from; false: that list is gone */
    take(was: VolumeInfo, now: VolumeInfo): boolean {
      const from = madeOf.get(now.id);
      if (!from || from.list !== listKey || from.ids.length !== now.size[0]) return false;
      from.ids.forEach((id, z) => {
        const [a, b] = [was.planes?.[z], now.planes?.[z]];
        if ((['section', 'contrast', 'position', 'from'] as const).every((k) => a?.[k] === b?.[k])) return;
        said.set(id, { section: b?.section, contrast: b?.contrast, position: b?.position, from: b?.from });
        unkept.add(id);
      });
      renderList();
      void keep();
      return true;
    },
    /** a project file holds this image now, with what was said about its planes */
    projectSaved(info: VolumeInfo): void {
      const from = madeOf.get(info.id);
      if (from?.list !== listKey) return;
      from.ids.forEach((id, z) => {
        const i = items.find((x) => x.id === id);
        const f = i ? factsOf(i) : {};
        const p = info.planes?.[from.ids.length === info.size[0] ? z : 0];
        if (f.section === p?.section && f.contrast === p?.contrast && f.position === p?.position) unkept.delete(id);
      });
    },
    /** for tests: the readers' answers without the dialog */
    examine,
    look,
  };
}
