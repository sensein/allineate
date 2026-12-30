// A temporary Neuroglancer scene. Each panel has its own camera because
// neighboring sections need not be registered or have the same pixel size.
import { fileNgState, openFrame, type VolumeInfo } from '@allineate/core';
import { pieceOf, type SlabPlaces } from './slab-mri.js';
import { bestGrid } from './view-set.js';
import { h } from '../modes/dom.js';

export function seriesOf(list: SlabPlaces, path: string) {
  const at = pieceOf(list, path);
  if (!at) return [];
  const series = list.slabs[at.sample]!.series;
  if (!series) return [];
  return Object.entries(list.slabs)
    .flatMap(([sample, s]) => {
      const image = s.stains[at.stain]?.image;
      return s.series === series && image
        ? [{ sample, image, stain: at.stain, order: s.order ?? Infinity, current: sample === at.sample, doubt: !!s.doubt }]
        : [];
    })
    .sort((a, b) => a.order - b.order);
}
type Section = ReturnType<typeof seriesOf>[number];
export function pageOf(length: number, index: number, count: number) {
  const start = Math.floor(index / count) * count;
  return { start, end: Math.min(start + count, length) };
}
export function gridLayout(cells: unknown[], columns: number) {
  const group = (type: string, children: unknown[]) => (children.length === 1 ? children[0] : { type, children });
  const lines = [];
  for (let i = 0; i < cells.length; i += columns) lines.push(group('row', cells.slice(i, i + columns)));
  return group('column', lines);
}

export function galleryScene(
  items: { sample: string; info: VolumeInfo }[],
  width: number,
  height: number,
  controls?: Record<string, unknown>,
) {
  const { columns, rows } = bestGrid(items.length, width, height, 1.5);
  const first = items[0]!.info;
  const dx = first.voxel[2] ?? 1,
    dy = first.voxel[1] ?? 1;
  const base = fileNgState(first, '', { width, height });
  const layers: typeof base.layers = [];
  const cells = items.map(({ sample, info }) => {
    // Neuroglancer initializes unlinked panels from the parent position while
    // sources resolve. Give every section the same physical center, without
    // modifying the original source or rescaling its pixels.
    const zarr = info.zarr!.map((part) => ({
      ...part,
      shift: part.shift.map((v, i) => v - (part.axes[i] === 'x' ? info.size[2] / 2 : part.axes[i] === 'y' ? info.size[1] / 2 : 0)),
    }));
    const state = fileNgState({ ...info, zarr }, '', { width, height });
    const names = state.layers.map((layer, i) => {
      const name = sample + (i ? ' ' + i : '');
      layers.push({ ...layer, name, ...(controls && info.rgb && !info.apart ? { shaderControls: controls } : {}) });
      return name;
    });
    const w = info.size[2] * (info.voxel[2] ?? 1),
      h = info.size[1] * (info.voxel[1] ?? 1);
    const zoom = (1.16 * Math.max((w * columns) / width, (h * rows) / height)) / Math.min(dx, dy);
    return {
      type: 'viewer',
      layers: names,
      layout: 'xy',
      position: { link: 'unlinked', value: [0, 0, 0.5] },
      crossSectionScale: { link: 'unlinked', value: zoom },
    };
  });
  return {
    columns,
    rows,
    state: {
      ...base,
      position: [0, 0, 0.5],
      layers,
      layout: gridLayout(cells, columns),
      showAxisLines: false,
      showScaleBar: true,
      uiControlVisibility: { showLayerPanel: false, showTopBar: false },
    },
  };
}

export function showGallery(
  series: Section[],
  load: (s: Section) => Promise<VolumeInfo>,
  open: (s: Section) => Promise<void>,
  controls?: Record<string, unknown>,
) {
  let index = series.findIndex((s) => s.current),
    turn = 0;
  const status = h('span', { role: 'status' });
  const count = h(
    'select',
    { 'aria-label': 'Images per page' },
    ...[4, 9, 16, 25].map((n) => h('option', { value: String(n), selected: n === 9 }, String(n))),
  );
  const body = h('div', { className: 'gallery-body' });
  const prev = h('button', {}, 'Previous'),
    next = h('button', {}, 'Next');
  const dialog = h(
    'dialog',
    { id: 'section-gallery', 'aria-label': 'Section gallery' },
    h(
      'div',
      { className: 'gallery-controls' },
      h('strong', {}, series[index]!.stain),
      h('label', {}, 'Images per page ', count),
      prev,
      next,
      status,
      h('button', { onclick: () => dialog.close() }, 'Close'),
    ),
    body,
  );
  dialog.addEventListener('close', () => {
    turn++;
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
  const cache = new Map<string, Promise<VolumeInfo>>();
  async function render() {
    const here = ++turn;
    const { start, end } = pageOf(series.length, index, Number(count.value));
    prev.disabled = start === 0;
    next.disabled = end === series.length;
    prev.onclick = () => {
      index = start - 1;
      void render();
    };
    next.onclick = () => {
      index = end;
      void render();
    };
    body.replaceChildren();
    const range = start + 1 + '–' + end + ' of ' + series.length;
    status.textContent = 'Loading ' + range + '…';
    const selected = series.slice(start, end);
    const results = await Promise.allSettled(
      selected.map(async (s) => {
        let promise = cache.get(s.image);
        if (!promise) {
          promise = load(s);
          cache.set(s.image, promise);
        }
        const info = await promise;
        if (info.zarr?.length !== 1 || info.size[0] !== 1) throw new Error('Expected one flat OME-Zarr image');
        return { ...s, info };
      }),
    );
    if (here !== turn) return;
    const items = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const missing = selected.filter((_, i) => results[i]?.status === 'rejected');
    for (const s of missing) cache.delete(s.image);
    status.textContent =
      range +
      (missing.length ? ' · Unable to load ' + missing.map((s) => s.sample).join(', ') : '') +
      (items.some((s) => s.doubt) ? ' · ? Order uncertain' : '');
    if (!items.length) return;
    const { columns, rows, state } = galleryScene(items, body.clientWidth, body.clientHeight, controls);
    const frame = h('iframe', { title: 'Neuroglancer section gallery' });
    openFrame(frame, 'ng/index.html?embedded=1', JSON.stringify(state));
    body.append(frame);
    items.forEach((s, i) => {
      const b = h('button', { title: 'Open ' + s.image }, s.sample + (s.doubt ? ' ?' : ''));
      const n = Math.min(columns, items.length - Math.floor(i / columns) * columns);
      b.style.left = (100 * (i % columns)) / n + '%';
      b.style.top = (100 * Math.floor(i / columns)) / rows + '%';
      if (s.current) b.setAttribute('aria-current', 'true');
      b.onclick = () => {
        dialog.close();
        void open(s);
      };
      body.append(b);
    });
  }
  count.onchange = () => void render();
  void render();
}
