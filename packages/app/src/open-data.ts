// "Open data" (issue #269): a person names a public dandiset, an asset or a link, or picks from the images of a dandiset, puts several in
// an order, and says what the files do not say: the pixel size first, then the distance between planes. Built with createElement and
// textContent only, into demo/open-data.js. The page (demo/shell.js) shows the image.
import type { CollectionItem, FileRef, VolumeInfo } from '@hwseg/core';
import { Reader, type ImageHandle, type OpenedInfo } from '@hwseg/readers';
import { ordered } from './bids.js';
import { DandiCollection, getJson, openTarget, parseTarget, type DandiItem, type Get } from './dandi.js';
import { describe, filesOfSpec, readSpec, type ImageSpec } from './image-spec.js';
import { h } from './modes/dom.js';
export { describe, planeText, readSpec, specOf, type ImageSpec } from './image-spec.js';

/** Public images to try, each with its license (CC-BY-4.0). No dataset gets code of its own: this is a list of things to paste. */
const EXAMPLES: [string, string][] = [
  ['Photos of brain slabs (JPEG)', 'https://dandiarchive.org/dandiset/000108/draft/files?location=sub-MITU01/ses-20211016h18m33s42/micr/'],
  [
    'Fluorescence sections of mouse brain (TIFF)',
    'https://dandiarchive.org/dandiset/001345/0.250521.2344/files?location=sub-HK220615/micr/',
  ],
  ['Bright-field nerve sections (TIFF)', 'https://dandiarchive.org/dandiset/001630/0.251127.1424'],
  ['Electron microscopy (PNG)', 'https://dandiarchive.org/dandiset/001442/0.250512.1626'],
];
export interface ShownImage {
  info: VolumeInfo;
  files: FileRef[];
  windows: [number, number][];
}
export interface OpenDataOptions {
  doc: Document;
  /** put the image on screen; resolves once it is there, null when the person stayed with the view before */
  show(image: ShownImage): Promise<unknown>;
  log(message: string, kind?: 'info' | 'error'): void;
  worker?: () => Worker;
  get?: Get;
}

const mb = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`
      : `${Math.max(1, Math.round(n / 1e3))} KB`;
const inputOf = (f: FileRef) => ({ name: f.name, size: f.size, url: f.url! });
const positive = (t: string): number | null => {
  const v = Number(t.trim().replace(',', '.'));
  return t.trim() && Number.isFinite(v) && v > 0 && v <= 1e6 ? v : null;
};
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

  // ------------------------------------------------------------ small images for the list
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
    const f = Math.min(1, px / Math.max(nx, ny));
    const s = new OffscreenCanvas(Math.max(1, Math.round(nx * f)), Math.max(1, Math.round(ny * f)));
    const t = s.getContext('2d')!;
    t.imageSmoothingQuality = 'high';
    t.drawImage(c, 0, 0, s.width, s.height);
    return s.convertToBlob();
  }
  let queue: Promise<unknown> = Promise.resolve();
  const thumbnail = (i: DandiItem, px: number, signal?: AbortSignal): Promise<Blob | null> => {
    if (i.size > (i.props.format === 'PNG' || i.props.format === 'JPEG' ? THUMB.bytes : THUMB.tiffBytes)) return Promise.resolve(null);
    const p = queue.then(async () => {
      if (signal?.aborted) return null;
      const im = await thumbs.open([{ name: i.name, size: i.size, url: i.url }], {
        known: [{ name: i.name, size: i.size, digest: `list:${i.id}` }],
      });
      try {
        return await drawn(im, px);
      } finally {
        im.close();
      }
    });
    queue = p.catch(() => null);
    return p;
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
  EXAMPLES.forEach(([name, url], i) => {
    const b = h('button', { type: 'button', className: 'od-link', onclick: () => ((input.value = url), void look()) }, name);
    examples.append(i ? ' · ' : '', b);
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
  let watch: IntersectionObserver | null = null;

  async function look() {
    const t = parseTarget(input.value);
    if (!t) return tell('This is not a dandiset number, a link to the DANDI archive or an asset id.', true);
    stop();
    const mine = (busy = new AbortController());
    listBox.hidden = about.hidden = true;
    search.value = filter = '';
    items = [];
    picked = [];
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
        renderList();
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
  const kept = new Map<string, Blob | null>();
  function renderRows() {
    watch?.disconnect();
    const list = shownItems();
    const mine = busy?.signal;
    watch = new IntersectionObserver(
      (seen) => {
        for (const e of seen) {
          if (!e.isIntersecting) continue;
          watch?.unobserve(e.target);
          const c = e.target as HTMLCanvasElement;
          const i = list.find((x) => x.id === c.dataset.id);
          if (i) void paint(c, i, mine);
        }
      },
      { root: rows, rootMargin: '100px' },
    );
    rows.replaceChildren(
      ...list.slice(0, more).map((i) => {
        const c = h('canvas', { width: THUMB.px, height: THUMB.px, dataset: { id: i.id }, 'aria-hidden': 'true' });
        const n = picked.indexOf(i);
        const box = h('input', { type: 'checkbox', checked: n >= 0, 'aria-label': `Pick ${i.name}`, onchange: () => pick(i, box.checked) });
        watch!.observe(c);
        const facts = [
          i.props.contrast,
          i.props.sample !== undefined ? `sample ${i.props.sample}` : '',
          i.props.acquisition,
          i.props.format,
          mb(i.size),
        ]
          .filter(Boolean)
          .join(' · ');
        return h(
          'li',
          { className: n >= 0 ? 'on' : '' },
          h('label', {}, box, c, h('span', { className: 'od-name', title: i.path }, i.name, h('small', {}, facts))),
        );
      }),
    );
    moreButton.hidden = list.length <= more;
    moreButton.textContent = `Show more (${list.length - more} left)`;
    count();
  }
  async function paint(c: HTMLCanvasElement, i: DandiItem, signal?: AbortSignal) {
    try {
      if (!kept.has(i.id)) kept.set(i.id, (await collection?.thumbnail(i, THUMB.px, signal)) ?? null);
      const b = kept.get(i.id);
      if (!b) return void (c.dataset.none = 'no preview');
      const m = await createImageBitmap(b);
      c.getContext('2d')!.drawImage(m, (THUMB.px - m.width) / 2, (THUMB.px - m.height) / 2);
      m.close();
    } catch (e) {
      c.dataset.none = 'no preview';
      c.title = `no preview: ${(e as Error).message}`;
    }
  }
  function pick(i: DandiItem, on: boolean) {
    picked = on ? [...picked, i] : picked.filter((x) => x !== i);
    for (const li of rows.children) li.className = li.querySelector('input')?.checked ? 'on' : '';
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
            files: await filesOfSpec({ files: list.map((i) => ({ asset: i.id, dandiset: '', version: '' })) } as ImageSpec, get),
            planes: [],
            voxel: [null, null, null] as VolumeInfo['voxel'],
          };
      if (mine.signal.aborted) return;
      const im = await reader.open(r.files.map(inputOf), { known: r.files });
      if (mine.signal.aborted) return im.close();
      const { voxel: v } = im.info;
      // the file itself first, then its side file
      const voxel = [v[0] ?? r.voxel[0], v[1] ?? r.voxel[1], v[2] ?? r.voxel[2]] as VolumeInfo['voxel'];
      const from = v[2] !== null ? 'the image file' : ((r as { voxelFrom?: string }).voxelFrom ?? '');
      const info = describe(im.info, { voxel, planes: r.planes });
      const thickness = (r as { thickness?: number }).thickness;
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
          x0 !== null && known.from ? `From ${known.from}.` : '',
          x0 === null && !known.again ? 'The files do not say it. ' : '',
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
      if (px.value.trim() && x === null) return tell('The pixel size is not a number above 0.', true);
      if (dz.value.trim() && d === null) return tell('The distance between planes is not a number above 0.', true);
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
      const info = describe(im.info, { voxel: s.voxel, shape: s.shape, name: s.name, ...(s.planes ? { planes: s.planes } : {}) });
      return { info, files, windows: info.rgb ? [] : await im.window(info.shape === 'volume' ? Math.floor(info.size[0] / 2) : 0) };
    },
    /** for tests: the readers' answers without the dialog */
    examine,
    look,
  };
}
