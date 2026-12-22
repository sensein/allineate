// "Open data" (issue #269): a person names a public dandiset, an asset or a link, or picks from the images of a dandiset, puts several in
// an order, and says what the files do not say: the pixel size first, then the distance between planes. Built with createElement and
// textContent only, into demo/open-data.js. The page (demo/shell.js) shows the image.
import type { CollectionItem, FileRef, VolumeInfo } from '@hwseg/core';
import { Reader, type ImageHandle, type OpenedInfo } from '@hwseg/readers';
import { ordered } from './bids.js';
import { DandiCollection, getJson, openTarget, parseTarget, type DandiItem, type Get } from './dandi.js';
import { describe, filesOfSpec, readSpec, renamedPlanes } from './image-spec.js';
import { knownPixel, NOTHING_KNOWN, readKnown, type Known } from './known.js';
import { h } from './modes/dom.js';
import { positive, twoWays } from './numbers.js';
export { describe, planeText, readSpec, specOf, type ImageSpec } from './image-spec.js';

export interface ShownImage {
  info: VolumeInfo;
  files: FileRef[];
  windows: [number, number][];
  /** what the person should know about a link or project file that names the image */
  say?: string;
}
export interface OpenDataOptions {
  doc: Document;
  /** put the image on screen; resolves once it is there, null when the person stayed with the view before */
  show(image: ShownImage): Promise<unknown>;
  log(message: string, kind?: 'info' | 'error'): void;
  worker?: () => Worker;
  get?: Get;
  /** facts beside the archive (demo/open-data.json); by default read from the site */
  known?: () => Promise<unknown>;
}

const mb = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`
      : `${Math.max(1, Math.round(n / 1e3))} KB`;
const inputOf = (f: FileRef) => ({ name: f.name, size: f.size, url: f.url! });
const THUMB = { px: 96, bytes: 8e6, tiffBytes: 6e6 };

/** The answers of the panel about an image. */
export interface Said {
  voxel: VolumeInfo['voxel'];
  shape: VolumeInfo['shape'];
}

export function installOpenData(o: OpenDataOptions) {
  const { doc } = o;
  const get = o.get ?? getJson;
  const start = o.worker ?? (() => new Worker(new URL('reader-worker.js', import.meta.url), { type: 'module' }));
  const reader = new Reader(start);
  const thumbs = new Reader(start); // its own worker: a large image being opened does not hold up the list
  let handle: ImageHandle | null = null;
  // without the file the dialog works all the same: it asks for what the file would say
  const known: Promise<Known> = (o.known ?? (async () => (await fetch(new URL('open-data.json', import.meta.url))).json()))()
    .then(readKnown)
    .catch(() => NOTHING_KNOWN);

  // ------------------------------------------------------------ small images for the list
  function small(of: CanvasImageSource, nx: number, ny: number, px: number): Promise<Blob> {
    const f = Math.min(1, px / Math.max(nx, ny));
    const s = new OffscreenCanvas(Math.max(1, Math.round(nx * f)), Math.max(1, Math.round(ny * f)));
    const t = s.getContext('2d')!;
    t.imageSmoothingQuality = 'high';
    t.drawImage(of, 0, 0, s.width, s.height);
    return s.convertToBlob();
  }
  async function drawn(im: ImageHandle, px: number): Promise<Blob | null> {
    const l = im.levels.length - 1;
    const [, ny, nx] = im.levels[l]!.shape;
    const n = im.info.channels.length;
    const [data, win] = await Promise.all([im.read(l, [0, nx, 0, ny, 0, 1]), im.info.rgb ? null : im.window(0)]);
    const c = new OffscreenCanvas(nx, ny);
    const g = c.getContext('2d')!;
    const img = g.createImageData(nx, ny);
    const size = nx * ny;
    const max = im.info.dtype === 'uint16' ? 257 : 1;
    for (let i = 0; i < size; i++) {
      for (let k = 0; k < 3; k++) {
        const at = n >= 3 ? k : 0;
        const v = data[at * size + i]!;
        const w = win?.[at];
        img.data[4 * i + k] = w ? (255 * (v - w[0])) / (w[1] - w[0]) : v / max;
      }
      img.data[4 * i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return small(c, nx, ny, px);
  }
  const thumbnail = async (i: DandiItem, px: number, signal?: AbortSignal): Promise<Blob | null> => {
    const jpeg = i.props.format === 'JPEG';
    if (i.size > (jpeg || i.props.format === 'PNG' ? THUMB.bytes : THUMB.tiffBytes)) return null;
    if (jpeg) {
      // the browser's own decoder: exact values do not matter here, and it is many times faster. It turns photos as the camera noted
      const r = await fetch(i.url, signal ? { signal } : {});
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const m = await createImageBitmap(await r.blob());
      try {
        return await small(m, m.width, m.height, px);
      } finally {
        m.close();
      }
    }
    const im = await thumbs.open([{ name: i.name, size: i.size, url: i.url }], {
      known: [{ name: i.name, size: i.size, digest: `list:${i.id}` }],
    });
    try {
      return await drawn(im, px);
    } finally {
      im.close();
    }
  };

  // ------------------------------------------------------------ the dialog
  const say = h('p', { id: 'od-say', role: 'status' });
  const input = h('input', {
    id: 'od-input',
    type: 'text',
    placeholder: 'dandiset number, link or asset id',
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
  const listBox = h('section', { id: 'od-list', hidden: true });
  const about = h('section', { id: 'od-about', hidden: true });
  const close = h('button', { type: 'button', id: 'od-close', 'aria-label': 'Close' }, 'Close');
  const dlg = h('dialog', { id: 'opendata', 'aria-labelledby': 'od-title' });
  dlg.append(
    h('header', {}, h('h2', { id: 'od-title' }, 'Open data'), close),
    h('div', { className: 'od-body' }, form, examples, say, listBox, about),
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
    if (!about.hidden) leaveAbout();
  });
  form.onsubmit = (e) => {
    e.preventDefault();
    void look();
  };
  const tell = (text: string, bad = false) => {
    say.textContent = text;
    say.className = bad ? 'od-bad' : '';
  };

  // ------------------------------------------------------------ the list of a dandiset's images
  let collection: DandiCollection | null = null;
  let items: DandiItem[] = [];
  let picked: DandiItem[] = [];
  let sort: string | null = null;
  let reverse = false;
  let filter = '';
  const SHOW = 200;
  let more = SHOW;

  async function look() {
    const t = parseTarget(input.value);
    if (!t) return tell('This is not a dandiset number, a link to the DANDI archive or an asset id.', true);
    stop();
    const mine = (busy = new AbortController());
    listBox.hidden = about.hidden = true;
    search.value = filter = '';
    items = [];
    picked = [];
    forgetRows();
    more = SHOW;
    tell('Asking the archive…');
    try {
      const r = await openTarget(t, get, thumbnail);
      if (mine.signal.aborted) return;
      collection = r.collection;
      if (r.item) return void (await examine([r.item]));
      if (!collection) return;
      listBox.hidden = false;
      let total: number | undefined;
      for await (const part of collection.items(mine.signal)) {
        if (mine.signal.aborted) return;
        items.push(...part.items);
        total = part.total;
        if (part.items.length) renderList();
        tell(`${items.length}${total && total > items.length ? ` of about ${total}` : ''} images…`);
      }
      const { info } = collection;
      tell(
        `${items.length} image${items.length === 1 ? '' : 's'} in dandiset ${info.id} (${info.version}), ${info.title}` +
          (info.license ? `. License: ${info.license}` : ''),
      );
      if (!items.length)
        tell(
          `Dandiset ${info.id} has no TIFF, PNG or JPEG images${collection.under ? ` in ${collection.under}` : ''}. OME-Zarr and NIfTI come later.`,
          true,
        );
    } catch (e) {
      if (!mine.signal.aborted) tell(String((e as Error).message ?? e), true);
    }
  }

  const search = h('input', {
    type: 'search',
    id: 'od-filter',
    placeholder: 'filter by name',
    'aria-label': 'Filter by name',
    oninput: () => ((filter = search.value.trim().toLowerCase()), (more = SHOW), renderRows()),
  });
  const sorting = h('select', { id: 'od-sort', 'aria-label': 'Order', onchange: () => ((sort = sorting.value || null), renderRows()) });
  const back = h('input', { type: 'checkbox', id: 'od-reverse', onchange: () => ((reverse = back.checked), renderRows()) });
  const all = h(
    'button',
    { type: 'button', id: 'od-all', onclick: () => ((picked = picked.length ? [] : shownItems().slice(0, 500)), renderRows()) },
    'Pick all shown',
  );
  const openButton = h(
    'button',
    { type: 'button', id: 'od-open', className: 'od-primary', onclick: () => void examine(inListOrder(picked)) },
    'Open',
  );
  const rows = h('ol', { id: 'od-rows' });
  const moreButton = h(
    'button',
    { type: 'button', id: 'od-more', hidden: true, onclick: () => ((more += SHOW), renderRows()) },
    'Show more',
  );
  listBox.append(
    h('div', { className: 'od-row' }, search, sorting, h('label', { className: 'od-check' }, back, 'reversed'), all, openButton),
    h('p', { className: 'od-note' }, 'Pick one image, or several to open them as one stack in the order of the list.'),
    rows,
    moreButton,
  );

  const shownItems = () => {
    const l = ordered(filter ? items.filter((i) => i.path.toLowerCase().includes(filter)) : items, sort);
    return reverse ? l.reverse() : l;
  };
  const inListOrder = (p: readonly DandiItem[]) => {
    const l = ordered(p, sort);
    return reverse ? l.reverse() : l;
  };
  function renderList() {
    const have = (collection?.properties ?? []).filter((p) => new Set(items.map((i) => i.props[p.key])).size > 1);
    const was = sorting.value;
    sorting.replaceChildren(
      h('option', { value: '' }, 'order: name'),
      ...have.map((p) => h('option', { value: p.key }, `order: ${p.label.toLowerCase()}`)),
    );
    sorting.value = have.some((p) => p.key === was) ? was : '';
    renderRows();
  }
  /** the row of each image, made once: a list that arrives in parts, or is put in another order, keeps the rows and their pictures */
  const made = new Map<string, HTMLLIElement>();
  const box = (li: Element) => li.querySelector('input')!;
  // the rows on screen without a picture, in the order they came into view; one picture is made at a time
  const wanted = new Map<Element, DandiItem>();
  const waiting = new Map<Element, DandiItem>();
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
  async function pictures() {
    if (drawing) return;
    drawing = true;
    for (let e = wanted.entries().next().value; e; e = wanted.entries().next().value) {
      const [c, i] = e as [HTMLCanvasElement, DandiItem];
      wanted.delete(c);
      waiting.delete(c);
      watch.unobserve(c);
      await paint(c, i);
    }
    drawing = false;
  }
  function rowOf(i: DandiItem): HTMLLIElement {
    const c = h('canvas', { width: THUMB.px, height: THUMB.px, dataset: { id: i.id }, 'aria-hidden': 'true' });
    waiting.set(c, i);
    watch.observe(c);
    const facts = [
      i.props.contrast,
      i.props.sample !== undefined ? `sample ${i.props.sample}` : '',
      i.props.acquisition,
      i.props.format,
      mb(i.size),
    ]
      .filter(Boolean)
      .join(' · ');
    const tick: HTMLInputElement = h('input', {
      type: 'checkbox',
      'aria-label': `Pick ${i.name}`,
      onchange: () => pick(i, tick.checked),
    });
    return h('li', {}, h('label', {}, tick, c, h('span', { className: 'od-name', title: i.path }, i.name, h('small', {}, facts))));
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
        return li;
      }),
    );
    moreButton.hidden = list.length <= more;
    moreButton.textContent = `Show more (${list.length - more} left)`;
    count();
  }
  async function paint(c: HTMLCanvasElement, i: DandiItem) {
    const g = c.getContext('2d')!;
    let why = 'the file is too large for a small picture';
    try {
      const b = await collection?.thumbnail(i, THUMB.px);
      if (b) {
        const m = await createImageBitmap(b);
        g.drawImage(m, (THUMB.px - m.width) / 2, (THUMB.px - m.height) / 2);
        m.close();
        return;
      }
    } catch (e) {
      why = (e as Error).message;
    }
    c.dataset.none = c.title = `No preview: ${why}`;
    g.fillStyle = '#bbb';
    g.font = '13px sans-serif';
    g.textAlign = 'center';
    g.fillText('no preview', THUMB.px / 2, THUMB.px / 2 + 4);
  }
  function pick(i: DandiItem, on: boolean) {
    picked = on ? [...picked, i] : picked.filter((x) => x !== i);
    const li = made.get(i.id);
    if (li) li.className = on ? 'on' : '';
    count();
  }
  function count() {
    openButton.disabled = !picked.length;
    openButton.textContent = picked.length > 1 ? `Open ${picked.length} as one stack` : 'Open';
    all.textContent = picked.length ? 'Pick none' : 'Pick all shown';
  }

  // ------------------------------------------------------------ what the files say, and what the person is asked
  /** reads the headers of the picked images, asks what is missing, and shows the image */
  async function examine(list: readonly CollectionItem[]) {
    if (!list.length) return;
    stop();
    const mine = (busy = new AbortController());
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
      if (mine.signal.aborted) return;
      const im = await reader.open(r.files.map(inputOf), { known: r.files });
      if (mine.signal.aborted) return im.close();
      const { voxel: v } = im.info;
      // the file itself first, then its side file
      const voxel = [v[0] ?? r.voxel[0], v[1] ?? r.voxel[1], v[2] ?? r.voxel[2]] as VolumeInfo['voxel'];
      let from = v[2] !== null ? 'From the image file.' : 'voxelFrom' in r && r.voxelFrom ? `From ${r.voxelFrom}.` : '';
      if (voxel[2] === null && !c)
        from = 'Not in the image file. An asset id does not lead to its side files: a link to the dandiset does. ';
      else if (voxel[2] === null && 'sideFailed' in r && r.sideFailed) from = 'Not in the image file. Its side files could not be read. ';
      const assets = r.files.map((f) => f.dandi?.asset);
      const k = voxel[2] === null ? knownPixel(await known, assets, im.info.planes) : null;
      if (k && 'um' in k) {
        [voxel[1], voxel[2]] = k.um;
        from = `Not in the file: ${k.how}.`;
      } else if (k) from = `The images have different pixel sizes (${k.differ}): a stack has one. `;
      const info = describe(im.info, { voxel, planes: r.planes });
      if (k && 'um' in k) info.notes = [...info.notes, `Pixel size: ${k.how}.`];
      const thickness = 'thickness' in r ? r.thickness : undefined;
      const complete =
        voxel[1] !== null &&
        voxel[2] !== null &&
        (info.size[0] === 1 || (voxel[0] !== null && !im.opened.shapeUnknown)) &&
        !im.opened.series &&
        !im.opened.times;
      handle?.close();
      handle = im;
      if (complete) return void (await put(info, r.files));
      tell('');
      ask(info, { opened: im.opened, from, ...(thickness ? { thickness } : {}) }, async (said) => {
        await put(describe(info, said), r.files);
      });
    } catch (e) {
      if (!mine.signal.aborted) tell(String((e as Error).message ?? e), true);
    }
  }
  async function put(info: VolumeInfo, files: FileRef[]) {
    const im = handle!;
    const windows = info.rgb ? [] : await im.window(info.shape === 'volume' ? Math.floor(info.size[0] / 2) : 0);
    dlg.close();
    await o.show({ info, files, windows });
  }

  let answered: ((s: Said | null) => void) | null = null;
  function leaveAbout() {
    about.hidden = true;
    form.hidden = examples.hidden = false;
    dlg.classList.remove('od-asking');
    const a = answered;
    answered = null;
    a?.(null);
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
      open.textContent = known.again ? 'Use this' : known_ ? 'Open' : 'Open in pixels';
      state.textContent = known_
        ? ''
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
      void then({ voxel: [stack ? d : z0, y, x], shape: !stack ? 'plane' : aligned.checked ? 'volume' : 'sections' }).catch(
        (err: Error) => {
          open.disabled = false;
          tell(err.message, true);
        },
      );
    };
    label();
    listBox.hidden = true;
    form.hidden = examples.hidden = true;
    dlg.classList.add('od-asking');
    about.replaceChildren(f);
    about.hidden = false;
    px.focus();
    px.select();
  }

  return {
    dialog: dlg,
    /** the dialog, with `text` looked up when given */
    open(text = '') {
      if (!about.hidden) leaveAbout();
      if (!dlg.open) dlg.showModal();
      if (text) {
        input.value = text;
        void look();
      } else input.focus();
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
    /** an image as a link or a project file names it: its files from the archive again, read, and the same image */
    async fromSpec(x: unknown): Promise<ShownImage> {
      const s = readSpec(x);
      const files = await filesOfSpec(s, get);
      const im = await reader.open(files.map(inputOf), { ...s.options, known: files });
      if (im.info.id !== s.id) {
        im.close();
        throw new Error('the archive now holds other files than those the view was made with');
      }
      handle?.close();
      handle = im;
      const info = describe(im.info, { voxel: s.voxel, shape: s.shape, ...(s.planes ? { planes: s.planes } : {}) });
      const n = renamedPlanes(s, files);
      const say = n
        ? `The link or file gives ${n} plane${n === 1 ? '' : 's'} another section or contrast than the file name${n === 1 ? '' : 's'}.`
        : '';
      return {
        ...(say ? { say } : {}),
        info,
        files,
        windows: info.rgb ? [] : await im.window(info.shape === 'volume' ? Math.floor(info.size[0] / 2) : 0),
      };
    },
    /** for tests: the readers' answers without the dialog */
    examine,
    look,
  };
}
