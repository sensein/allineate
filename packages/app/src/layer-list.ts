// The images that are open together (issue #242), as a small list on the view: each on or off, how much of it is seen, its brightness, and
// whether it is known where it lies. The page (packages/app/site/shell.js) installs it; the list reads and changes the layers through the viewer core.
import {
  apartName,
  applied,
  besideName,
  inverse,
  laidText,
  reshaped,
  type BesideImage,
  type LayerSpec,
  type VolumeInfo,
} from '@allineate/core';
import { h } from './modes/dom.js';
import { SETTINGS } from './scene.js';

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
  /** true: software laid it there */
  auto?: true;
  /** for an image beside the first one: what says where it lies */
  how?: BesideImage['how'];
  /** true: other files of the dataset say it, those of the images do not */
  toldBeside?: true;
  /** the first layer of an image beside the first one: which of them it is */
  beside?: number;
}
const subject = (path: string): string | undefined => /(?:^|[/_])((?:sub|tpl)-[A-Za-z0-9+]+)(?=[/_])/.exec(path)?.[1];
type Shown = Pick<VolumeInfo, 'name' | 'files' | 'zarr' | 'channels' | 'apart' | 'rgb' | 'beside' | 'scene'> &
  Partial<Pick<VolumeInfo, 'voxel' | 'system'>>;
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
    hand: BesideImage['hand'] | null = null,
    beside = -1,
    how?: BesideImage['how'],
    toldBeside?: true,
  ): LayerItem[] =>
    (x.apart ? x.channels : x.channels.slice(0, 1)).map((c, i) => ({
      id: x.apart ? `${zarr}:${i}` : zarr,
      name: x.apart ? `${x.name}, ${c.name}` : x.name,
      layer: layer(i),
      aligned,
      ...(unchecked ? { unchecked } : {}),
      ...(hand ? { hand: true as const } : {}),
      ...(hand?.by === 'software' ? { auto: true as const } : {}),
      ...(beside >= 0 && i === 0 ? { beside } : {}),
      ...(how ? { how } : {}),
      ...(toldBeside ? { toldBeside } : {}),
    }));
  return [
    ...of(v, v.zarr?.[0]?.zarr ?? '', true, apartName),
    ...(v.beside ?? []).flatMap((b, i) =>
      of(
        b,
        b.zarr.zarr,
        ['space', 'hand', 'scene'].includes(b.how) && b.hand?.on !== i + 1,
        (c) => besideName(i, c),
        other(b),
        b.how === 'hand' ? b.hand : null,
        i,
        b.how,
        b.toldBeside,
      ),
    ),
  ];
}
/** which of the images that are open together a view of the page shows, the first one is 0: all but those whose layers it switches off */
export function seenIn(view: unknown, v: Pick<VolumeInfo, 'channels' | 'apart' | 'beside'>): (i: number) => boolean {
  const layers = (view as { layers?: unknown } | null | undefined)?.layers;
  const off = (name: string) => {
    const l: (LayerSpec | null)[] = Array.isArray(layers) ? layers.filter((q: LayerSpec | null) => q?.name === name) : [];
    return l.length > 0 && l.every((q) => q!.visible === false);
  };
  return (i) => {
    const x = i ? v.beside![i - 1]! : v;
    return (x.apart ? x.channels : x.channels.slice(0, 1)).some((_, c) => !off(i ? besideName(i - 1, c) : apartName(c)));
  };
}
/** the part of each name that differs: names of one dataset begin and end alike */
export function shortNames(names: readonly string[]): string[] {
  const words = names.map((n) => n.replace(/\.ome\.zarr\b/, '').split('_'));
  const all = (w: string) => words.every((q) => q.includes(w));
  return words.map((q, i) => {
    // what no other name has, if there is something; else all that is not in every name
    const alone = q.filter((w) => words.filter((o) => o.includes(w)).length === 1);
    const own = alone.length ? alone : q.filter((w) => !all(w));
    return names.length > 1 && own.length ? own.join('_') : names[i]!;
  });
}

/** what a dataset says of its stains and contrasts */
export type Contrasts = readonly { id: string; meaning?: string }[];
/**
 * An image of a stack in words, from its path: the stain if the dataset knows it, else the contrast (`DF (dark field)`), else the reference
 * that the stack lies in. '' when the path says none of them.
 */
export function stackName(path: string, contrasts: Contrasts): string {
  const file = path.split('/').pop()!.replace(/\..*$/, '');
  const stain = /_stain-([A-Za-z0-9]+)/.exec(file)?.[1];
  const last = file.split('_').pop()!;
  const is = (w: string | undefined) => contrasts.find((c) => c.id.toLowerCase() === w?.toLowerCase());
  const c = is(stain) ?? (stain ? is(last) : undefined);
  if (c) return c.meaning ? `${c.id} (${c.meaning})` : c.id;
  if (stain) return stain;
  return /^(tpl|template)([-_]|$)/.test(file) ? 'Template (MRI)' : /_ses-MRI(_|$)|_(T1w|T2w|PDw|T2starw|FLAIR)$/.test(file) ? 'MRI' : '';
}
/** what the list calls the layers: by the scene file's names, else by what differs in the names of the files */
export function namesOf(v: Shown, items: readonly LayerItem[] = besideLayers(v), words?: (name: string) => string): string[] {
  const said = words && !v.scene ? items.map((i) => words(i.name)) : [];
  // a name for each of them, and no two alike
  if (said.length && said.every(Boolean) && new Set(said).size === said.length) return said;
  const short = shortNames(items.map((i) => i.name));
  return items.map((i, k) => v.scene?.names[i.id] ?? short[k]!);
}
/**
 * Of images that are open together: the first one, whose pixels the view counts, and the finest one that is on and holds the place `at`
 * (z, y, x in voxels of the first), with the um of a pixel as it is shown. Null for one image alone.
 */
export function pixelsAt(
  v: Shown & Pick<VolumeInfo, 'voxel' | 'size' | 'system'>,
  at: readonly number[],
  on: (layer: string) => boolean,
): {
  first: { name: string; um: number | null };
  /** `file`: what its file says, when the scene shows it in another size */
  finest: { name: string; um: number; beside: number; file?: number } | null;
} | null {
  if (!v.beside?.length) return null;
  const items = besideLayers(v);
  const names = namesOf(v, items);
  const holds = (p: readonly number[], size: readonly number[]) => p.every((q, k) => q >= 0 && q <= size[k]!);
  const here = items.flatMap((i, k) => {
    const b = i.beside === undefined ? null : v.beside![i.beside]!;
    if ((!b && k > 0) || !on(i.layer)) return [];
    const back = b && inverse(b.matrix);
    const file = (b ?? v).voxel[2];
    const um = b ? reshaped(b, v, '').um[2] : file;
    return um !== null && file !== null && (b ? back && holds(applied(back, at), b.size) : holds(at, v.size))
      ? [{ name: names[k]!, um, beside: i.beside ?? -1, ...(um !== file ? { file } : {}) }]
      : [];
  });
  return {
    first: { name: names[0]!, um: v.voxel[2] },
    finest: here.length ? here.reduce((a, b) => (b.um < a.um ? b : a)) : null,
  };
}

interface Core {
  layers(): LayerSpec[];
  patchLayer(name: string, patch: Partial<LayerSpec>): void;
}
export interface LayerListOptions {
  root: HTMLElement;
  core(): Core | null;
  /** an image of a dataset in words, from the name of its file; '' when nobody knows it */
  words?(name: string): string;
  /** opens the viewer's own controls of a layer: brightness, colors */
  adjust(layer: string): void;
  /** why a layer cannot be shown, or '' */
  problem(layer: string): string;
  /** aligning by hand: starts it for an image beside the first one, puts it back where its file says, and gives the result as a file */
  /** moves the view to a place in the voxels of the first image (z, y, x) */
  go?(at: readonly number[]): void;
  hand?: {
    start(beside: number, names: { own: string; other: string }): void;
    /** software lays it (issue #654) */
    auto?(beside: number, names: { own: string; other: string }): void;
    back(beside: number): void;
    save(beside: number): void;
  };
}
export function installLayerList(o: LayerListOptions) {
  let items: LayerItem[] = [];
  /** the names of the items, where all of them are said in words */
  let said: string[] | null = null;
  let sig = '';
  const rows = h('ul', {});
  const note = h('p', { className: 'll-note' });
  const count = h('span', {});
  const places = h('div', { className: 'll-scene', hidden: true });
  const box = h('details', { open: true }, h('summary', {}, 'Images ', count), rows, places, note);
  o.root.replaceChildren(box);
  const none = h('p', { id: 'hw-alloff', role: 'status', hidden: true }, 'All images are off. Press one of their names to see it.');
  o.root.after(none);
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
    none.hidden = !up || now.some((q) => q.there && q.on);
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
    /** the images of a stack for the buttons on the view, as the stains of a slab; null: no stack, or images without names in words */
    buttons(): { all: string[]; on: string[]; each: true } | null {
      const c = items.length > 1 && said ? o.core() : null;
      if (!c) return null;
      const on = new Set(c.layers().flatMap((l) => (l.visible === false ? [] : [l.name])));
      return { all: said!, on: said!.filter((_, k) => on.has(items[k]!.layer)), each: true };
    },
    /** switches one of them on or off, and leaves the others */
    press(name: string): void {
      const i = items[said?.indexOf(name) ?? -1];
      const l =
        i &&
        o
          .core()
          ?.layers()
          .find((q) => q.name === i.layer);
      if (!l) return;
      o.core()!.patchLayer(i.layer, { visible: l.visible === false });
      refresh();
    },
    /** the list of an opened image; hidden for one image alone */
    show(v: Shown | null) {
      items = v?.beside?.length ? besideLayers(v) : [];
      said = null;
      o.root.hidden = !items.length;
      sig = '';
      none.hidden = true;
      made.clear();
      if (!v || !items.length) return void rows.replaceChildren();
      const names = namesOf(v, items, o.words);
      said = o.words && !v.scene && items.every((i, k) => names[k] === o.words!(i.name)) ? names : null;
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
              : i.auto
                ? ['fitted by software, not checked', 'Software laid it there. Look whether it fits']
                : i.hand
                  ? ['aligned by hand', 'A person laid it there. Nobody else checked it']
                  : i.how === 'scene'
                    ? ['placed by the scene file', 'A scene file of the dataset says where it lies. The page does not check it']
                    : i.how === 'space'
                      ? i.toldBeside
                        ? ['placed by its dataset', 'Other files of the dataset name one space for both. The page does not check it']
                        : ['placed by its file', 'Both files name the same space. The page does not check it']
                      : null;
          const tool = (text: string, title: string, onclick: () => void) => h('button', { type: 'button', title, onclick }, text);
          const at = i.beside;
          // that it is mirrored or stretched is said beside where it is from
          const { tags, text } =
            at !== undefined && v.voxel ? reshaped(v.beside![at]!, { ...v, voxel: v.voxel }, names[0]!) : { tags: [], text: '' };
          const place = [
            state ? h('span', { className: i.aligned && !i.unchecked ? 'll-hand' : 'll-loose', title: state[1]! }, state[0]!) : null,
            ...tags.map((t) => h('span', { className: 'll-loose ll-shape', title: text }, t)),
            ...(o.hand && at !== undefined
              ? [
                  tool('Align by hand…', 'Mark the same places in this image and in the first one', () =>
                    o.hand!.start(at, { own: names[k]!, other: names[0]! }),
                  ),
                  ...(o.hand.auto
                    ? [
                        tool(
                          'Align automatically',
                          'Software lays this image on the first one, from where it lies now. You see it before you keep it',
                          () => o.hand!.auto!(at, { own: names[k]!, other: names[0]! }),
                        ),
                      ]
                    : []),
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
      const { points = [], file, title } = v.scene ?? {};
      places.hidden = !v.scene;
      places.replaceChildren(
        h('p', { title: file?.dandi?.path ?? '' }, `Scene: ${title || file?.name || ''}`),
        ...points.map((p) => h('button', { type: 'button', title: 'Moves the view there', onclick: () => o.go?.(p.at) }, p.name)),
      );
      note.textContent = `${laidText(v.beside, 'the first image')} Labels and outlines belong to ${names[0]}.${v.scene ? ` ${SETTINGS}` : ''}`;
      refresh();
    },
    refresh,
  };
}
