// The images that are open together (issue #242), as a small list on the view: each on or off, how much of it is seen, its brightness, and
// whether it is known where it lies. The page (demo/shell.js) installs it; the list reads and changes the layers through the viewer core.
import { apartName, besideName, laidText, type BesideImage, type LayerSpec, type VolumeInfo } from '@hwseg/core';
import { h } from './modes/dom.js';

/** One layer of the opened images. */
export interface LayerItem {
  /** stays the same when the images are opened again: the Zarr, and its channel when channels are layers */
  id: string;
  name: string;
  /** Neuroglancer's name of the layer */
  layer: string;
  /** false: it is not known where it lies on the first image */
  aligned: boolean;
  /** true: placed by a space that both files name, but the two are of different subjects */
  unchecked?: true;
  /** true: a person laid it there */
  hand?: true;
  /** the first layer of an image beside the first one: which of them it is */
  beside?: number;
}
const subject = (path: string): string | undefined => /(?:^|[/_])((?:sub|tpl)-[A-Za-z0-9+]+)(?=[/_])/.exec(path)?.[1];
type Shown = Pick<VolumeInfo, 'name' | 'files' | 'zarr' | 'channels' | 'apart' | 'rgb' | 'beside'>;
/** The layers of an opened image and of those beside it, in the order they are drawn. */
export function besideLayers(v: Shown): LayerItem[] {
  const whose = (f: VolumeInfo['files'][number] | undefined) => subject(f?.dandi?.path ?? f?.name ?? '');
  const mine = whose(v.files[0]);
  const other = (b: BesideImage) => b.how === 'space' && !!mine && !!whose(b.file) && whose(b.file) !== mine;
  const of = (
    x: Pick<VolumeInfo, 'name' | 'channels' | 'apart'>,
    zarr: string,
    aligned: boolean,
    layer: (c: number) => string,
    unchecked = false,
    hand = false,
    beside = -1,
  ): LayerItem[] =>
    (x.apart ? x.channels : x.channels.slice(0, 1)).map((c, i) => ({
      id: x.apart ? `${zarr}:${i}` : zarr,
      name: x.apart ? `${x.name}, ${c.name}` : x.name,
      layer: layer(i),
      aligned,
      ...(unchecked ? { unchecked } : {}),
      ...(hand ? { hand } : {}),
      ...(beside >= 0 && i === 0 ? { beside } : {}),
    }));
  return [
    ...of(v, v.zarr?.[0]?.zarr ?? '', true, apartName),
    ...(v.beside ?? []).flatMap((b, i) =>
      of(b, b.zarr.zarr, b.how === 'space' || b.how === 'hand', (c) => besideName(i, c), other(b), b.how === 'hand', i),
    ),
  ];
}
/** the part of each name that differs: names of one dataset begin and end alike */
export function shortNames(names: readonly string[]): string[] {
  const words = names.map((n) => n.replace(/\.ome\.zarr\b/, '').split('_'));
  const all = (w: string) => words.every((q) => q.includes(w));
  return words.map((q, i) => {
    const own = q.filter((w) => !all(w));
    return names.length > 1 && own.length ? own.join('_') : names[i]!;
  });
}

interface Core {
  layers(): LayerSpec[];
  patchLayer(name: string, patch: Partial<LayerSpec>): void;
}
export interface LayerListOptions {
  root: HTMLElement;
  core(): Core | null;
  /** opens the viewer's own controls of a layer: brightness, colors */
  adjust(layer: string): void;
  /** why a layer cannot be shown, or '' */
  problem(layer: string): string;
  /** aligning by hand: starts it for an image beside the first one, puts it back where its file says, and gives the result as a file */
  hand?: { start(beside: number, names: { own: string; other: string }): void; back(beside: number): void; save(beside: number): void };
}
export function installLayerList(o: LayerListOptions) {
  let items: LayerItem[] = [];
  let sig = '';
  const rows = h('ul', {});
  const note = h('p', { className: 'll-note' });
  const count = h('span', {});
  const box = h('details', { open: true }, h('summary', {}, 'Images ', count), rows, note);
  o.root.replaceChildren(box);
  const made = new Map<string, { li: HTMLLIElement; on: HTMLInputElement; opacity: HTMLInputElement; bad: HTMLElement }>();
  /** reads the layers of the view; called again and again, it changes the page only when they changed */
  function refresh() {
    const c = items.length > 1 ? o.core() : null;
    if (!c) return;
    const layers = new Map(c.layers().map((l) => [l.name, l]));
    const now = items.map((i) => {
      const l = layers.get(i.layer);
      return {
        there: !!l,
        on: !!l && l.visible !== false,
        opacity: typeof l?.opacity === 'number' ? l.opacity : 0.5,
        bad: o.problem(i.layer),
      };
    });
    // before the first of them is there, the view is still being built
    const up = now.some((q) => q.there);
    const s = JSON.stringify(now);
    if (s === sig) return;
    sig = s;
    items.forEach((i, k) => {
      const r = made.get(i.layer)!;
      const { there, on, opacity, bad } = now[k]!;
      r.on.checked = on;
      r.on.disabled = r.opacity.disabled = !there;
      if (r.opacity.ownerDocument.activeElement !== r.opacity) r.opacity.value = String(opacity);
      r.li.classList.toggle('off', !on);
      r.bad.textContent = up && !there ? 'removed from the view' : bad ? `Cannot be shown: ${bad}` : '';
      r.bad.hidden = !r.bad.textContent;
    });
  }
  return {
    /** the list of an opened image; hidden for one image alone */
    show(v: Shown | null) {
      items = v?.beside?.length ? besideLayers(v) : [];
      o.root.hidden = !items.length;
      sig = '';
      made.clear();
      if (!v || !items.length) return void rows.replaceChildren();
      const names = shortNames(items.map((i) => i.name));
      count.textContent = `(${items.length})`;
      rows.replaceChildren(
        ...items.map((i, k) => {
          const edit = (patch: Partial<LayerSpec>) => {
            o.core()?.patchLayer(i.layer, patch);
            refresh();
          };
          const on: HTMLInputElement = h('input', { type: 'checkbox', checked: true, onchange: () => edit({ visible: on.checked }) });
          const opacity: HTMLInputElement = h('input', {
            type: 'range',
            min: '0',
            max: '1',
            step: '0.05',
            title: 'How much of it is seen',
            'aria-label': `How much of ${names[k]} is seen`,
            oninput: () => edit({ opacity: Number(opacity.value) }),
          });
          const bad = h('p', { className: 'll-bad', hidden: true });
          const state = !i.aligned
            ? ['not aligned', 'It is not known where this image lies on the first one']
            : i.unchecked
              ? ['not checked', 'Both files name the same space, but they are of different subjects: look whether they fit']
              : i.hand
                ? ['aligned by hand', 'A person laid it there. Nobody else checked it']
                : null;
          const tool = (text: string, title: string, onclick: () => void) => h('button', { type: 'button', title, onclick }, text);
          const at = i.beside;
          const place = [
            state ? h('span', { className: i.hand ? 'll-hand' : 'll-loose', title: state[1]! }, state[0]!) : null,
            ...(o.hand && at !== undefined
              ? [
                  tool('Align…', 'Mark the same places in this image and in the first one', () =>
                    o.hand!.start(at, { own: names[k]!, other: names[0]! }),
                  ),
                  ...(i.hand
                    ? [
                        tool("Back to the file's place", 'Removes the alignment', () => o.hand!.back(at)),
                        tool('Save as a file', 'The alignment as OME-Zarr writes it (JSON)', () => o.hand!.save(at)),
                      ]
                    : []),
                ]
              : []),
          ].filter((q) => q !== null);
          const li = h(
            'li',
            { dataset: { layer: i.layer } },
            h('label', { title: i.name }, on, h('span', { className: 'll-name' }, names[k]!)),
            opacity,
            h(
              'button',
              {
                type: 'button',
                title: 'Brightness and colors',
                'aria-label': `Brightness and colors of ${names[k]}`,
                onclick: () => o.adjust(i.layer),
              },
              'Adjust',
            ),
            place.length ? h('div', { className: 'll-place' }, ...place) : null,
            bad,
          );
          made.set(i.layer, { li, on, opacity, bad });
          return li;
        }),
      );
      note.textContent = `${laidText(v.beside, 'the first image')} Labels and outlines belong to ${names[0]}.`;
      refresh();
    },
    refresh,
  };
}
