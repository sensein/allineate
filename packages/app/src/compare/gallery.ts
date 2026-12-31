// A temporary Neuroglancer scene. Each panel has its own camera because
// neighboring sections need not be registered or have the same pixel size.
import {
  fileNgState,
  openFrame,
  fileVolumeAddress,
  zarrSourceUrl,
  pixelsIn,
  openParts,
  colorLook,
  grayAuto,
  valueWindow,
  withColorDisplay,
  withGrayDisplay,
  type ViewerCore,
  type ZarrAxis,
  type VolumeInfo,
} from '@allineate/core';
import type { OpenImage } from '@allineate/readers';
import { inParts } from '../side-files.js';
import { bestGrid } from './view-set.js';
import { h } from '../modes/dom.js';

export interface GalleryItem {
  sample: string;
  image: string;
  load(signal: AbortSignal): Promise<OpenImage>;
  open(): Promise<void>;
}
function axesOf(info: VolumeInfo): ZarrAxis[] {
  return info.zarr?.[0]?.axes ?? (info.channels.length > 1 ? ['x', 'y', 'z', 'c'] : ['x', 'y', 'z']);
}
export function galleryControls(info: VolumeInfo, initial: Record<string, unknown>, data: Float32Array, n: number, layer = 0) {
  if (info.rgb && !info.apart) {
    const look = colorLook(data, n, /16/.test(info.dtype) ? 65535 : 255, 0, { data, n });
    return look ? withColorDisplay(initial, look) : initial;
  }
  const channels = info.apart ? 1 : info.channels.length;
  let result = initial;
  for (let channel = 0; channel < channels; channel++) {
    const i = info.apart ? layer : channel;
    const values = data.subarray(i * n, (i + 1) * n);
    const w = info.channels.length > 1 ? valueWindow(values, 0.005, 0.998) : null;
    const look = w ? { black: w[0], white: w[1], gamma: 1 } : grayAuto(values, values);
    if (look) result = withGrayDisplay(result, look, { channel, channels }, info.dtype);
  }
  return result;
}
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

export function galleryScene(items: { sample: string; info: VolumeInfo }[], width: number, height: number) {
  const { columns, rows } = bestGrid(items.length, width, height, 1.5);
  const first = items[0]!.info;
  const dx = first.voxel[2] ?? 1,
    dy = first.voxel[1] ?? 1;
  const base = fileNgState(first, '', { width, height });
  const layers: typeof base.layers = [];
  const cells = items.map(({ info }, index) => {
    // Neuroglancer initializes unlinked panels from the parent position while
    // sources resolve. Give every section the same physical center, without
    // modifying the original source or rescaling its pixels.
    const axes = axesOf(info);
    // The reader serves ordinary files as x,y,z[,c] OME-Zarr (zarrface.ts).
    const parts = info.zarr ?? [
      {
        axes,
        names: axes,
        levels: [],
        zarr: info.id,
        url: zarrSourceUrl('vol', fileVolumeAddress(info.id, info.voxel), new URL('.', location.href).href).slice('zarr://'.length),
        shift: axes.map(() => 0),
      },
    ];
    const zarr = parts.map((part) => ({
      ...part,
      shift: part.shift.map(
        (v, i) =>
          v -
          (part.axes[i] === 'x'
            ? info.size[2] / 2
            : part.axes[i] === 'y'
              ? info.size[1] / 2
              : part.axes[i] === 'z'
                ? Math.floor(info.size[0] / 2)
                : 0),
      ),
    }));
    const state = fileNgState({ ...info, zarr }, '', { width, height });
    const names = state.layers.map((layer, i) => {
      const name = 'image-' + (index + 1) + (i ? '-' + i : '');
      layers.push({ ...layer, name });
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

// Use the same whole-plane measurements as Display, from the gallery's own live sources.
async function adjust(frame: HTMLIFrameElement, items: OpenImage[], active: () => boolean) {
  const pending = new Set(items.keys());
  const until = Date.now() + 15000;
  while (active() && pending.size && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (!active()) return 0;
    const hook = (frame.contentWindow as (Window & { __hwNg?: { ready: boolean; core: ViewerCore } }) | null)?.__hwNg;
    if (!hook?.ready) continue;
    const core = hook.core;
    for (const i of pending) {
      if (!active()) return 0;
      const name = 'image-' + (i + 1);
      const live = core.viewer.layerManager.managedLayers.find((l) => l.name === name);
      if (!openParts(live)) continue;
      const { info } = items[i]!;
      const [depth, h, w] = info.size;
      try {
        const { data, n } = await pixelsIn(live, [axesOf(info)], 0, info.channels.length, {
          x: [0, w],
          y: [0, h],
          z: Math.floor(depth / 2),
        });
        if (!active()) return 0;
        if (n)
          for (let j = 0; j < (info.apart ? info.channels.length : 1); j++) {
            const key = name + (j ? '-' + j : '');
            const original = (core.layers().find((l) => l.name === key)?.shaderControls as Record<string, unknown>) ?? {};
            const shaderControls = galleryControls(info, original, data, n, j);
            if (shaderControls !== original) core.patchLayer(key, { shaderControls });
          }
        pending.delete(i);
      } catch {
        /* A source may still be loading. Keep its original settings. */
      }
    }
  }
  return pending.size;
}

export function showGallery(series: GalleryItem[]) {
  if (!series.length) return;
  let index = 0,
    page = new AbortController();
  const auto = h('input', { type: 'checkbox', checked: document.querySelector<HTMLInputElement>('#ci-open')?.checked ?? true });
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
    { id: 'section-gallery', 'aria-label': 'Image gallery' },
    h(
      'div',
      { className: 'gallery-controls' },
      h('strong', {}, 'Gallery'),
      h('label', {}, 'Images per page ', count),
      h('label', {}, auto, ' Auto per image'),
      prev,
      next,
      status,
      h('button', { onclick: () => dialog.close() }, 'Close'),
    ),
    body,
  );
  dialog.addEventListener('close', () => {
    page.abort();
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
  const cache = new Map<GalleryItem, OpenImage>();
  async function render() {
    page.abort();
    page = new AbortController();
    const { signal } = page;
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
    const results = await inParts(selected, 4, async (s) => {
      if (signal.aborted) return null;
      try {
        const image = cache.get(s) ?? (await s.load(signal));
        if (signal.aborted) return null;
        cache.set(s, image);
        return { ...s, ...image };
      } catch {
        return null;
      }
    });
    if (signal.aborted) return;
    const items = results.filter((s) => s !== null);
    const missing = selected.filter((_, i) => !results[i]);
    status.textContent = range + (missing.length ? ' · Unable to load ' + missing.length : '');
    status.title = missing.map((s) => s.sample).join(', ');
    if (!items.length) return;
    const { columns, rows, state } = galleryScene(items, body.clientWidth, body.clientHeight);
    const frame = h('iframe', { title: 'Neuroglancer image gallery' });
    Object.assign(frame, {
      galleryImages: new Map(items.filter((i) => !i.info.zarr).map(({ info, files }) => [info.id, { info, files }])),
    });
    openFrame(frame, 'ng/index.html?embedded=1', JSON.stringify(state));
    body.append(frame);
    items.forEach((s, i) => {
      const b = h('button', { title: 'Open ' + s.image }, s.sample);
      const n = Math.min(columns, items.length - Math.floor(i / columns) * columns);
      b.style.left = (100 * (i % columns)) / n + '%';
      b.style.top = (100 * Math.floor(i / columns)) / rows + '%';
      b.style.maxWidth = 'calc(' + 100 / n + '% - 8px)';
      b.onclick = () => {
        dialog.close();
        void s.open();
      };
      body.append(b);
    });
    if (auto.checked) {
      const message = status.textContent;
      status.textContent = message + ' · Adjusting…';
      const failed = await adjust(frame, items, () => !signal.aborted && dialog.open);
      if (!signal.aborted) status.textContent = message + (failed ? ' · Auto unavailable for ' + failed : '');
    }
  }
  auto.onchange = count.onchange = () => void render();
  void render();
}
