// Labels and brain regions as a layer over an image (issue #419): off until a person or a link switches it on. The files are those of the
// dataset (find.ts); they are read whole (zarr.ts), drawn over the viewer (layer.ts), and said to be what they are (facts.ts). Its controls
// stand in the Display panel. A region that is wrong is marked with the tools of Annotate, like anything else on the image.
import { slabWarp, textUpTo, type JoinTable, type KnotRow, type LayerSpec } from '@allineate/core';
import { getJson } from '../dandi.js';
import type { PointerAt } from '../modes/at-pointer.js';
import { h } from '../modes/dom.js';
import type { SlabPlaces } from '../compare/slab-mri.js';
import type { OverlayViewer } from '../structures/overlay.js';
import type { Axis } from '../structures/set.js';
import { loadTerms, type TermList } from '../structures/terms.js';
import type { Warning, Warnings } from '../warnings.js';
import { regionsOf, rowsOf, setFacts, UNCHECKED, type Region, type SetFacts } from './facts.js';
import { addressOf, findLabels, imageOf, labelPlace, type Affine, type LabeledImage, type LabelPlace, type LabelSet } from './find.js';
import { createRegionLayer, FILL, type DrawnRegion, type RegionLayer, type ViewPlane } from './layer.js';
import { framesOf, labelCuts, type LabelCuts } from './cuts.js';
import { mriLabels } from './mri.js';
import { inSteps, outlines, type PlaneRegion } from './outline.js';
import { LabelError, readLabels, type LabelImage, type LabelVolumes, type ReadBytes, type ReadPart } from './zarr.js';

export * from './facts.js';
export * from './find.js';
export * from './outline.js';
export * from './zarr.js';

/** what is on screen, as the shell knows it */
export interface OnScreen {
  /** another one: another image or slab, or the same slab with its strips at other places */
  key: string;
  /** a file of the archive */
  file?: { dandiset: string; path: string };
  /** where the voxels of that image lie by its file: z, y, x in um from a place in them (z, y, x), and um per voxel of the viewer */
  place?: { matrix: readonly (readonly number[])[]; voxel: readonly number[] };
  /** a slab: um per voxel and um of the first voxel (z, y, x) */
  slab?: { sub: string; session: string; sample: string; sp: readonly number[]; off: readonly number[] };
  /** why its regions cannot be drawn as it is shown now */
  no?: string;
}
export interface RegionsChoice {
  on: boolean;
  /** which label file, by its key */
  set?: string;
  fill?: boolean;
  /** 0 to 100 */
  alpha?: number;
}
export function readChoice(x: unknown): RegionsChoice | null {
  const o = (x && typeof x === 'object' && !Array.isArray(x) ? x : {}) as Record<string, unknown>;
  if (o.on !== true) return null;
  const alpha = typeof o.alpha === 'number' && o.alpha >= 0 && o.alpha <= 100 ? Math.round(o.alpha) : undefined;
  return {
    on: true,
    ...(typeof o.set === 'string' && /^[A-Za-z0-9]{1,80}$/.test(o.set) ? { set: o.set } : {}),
    ...(o.fill === true ? { fill: true } : {}),
    ...(alpha === undefined ? {} : { alpha }),
  };
}

export interface RegionsOptions {
  /** the Display panel */
  root: HTMLElement;
  /** the address of the site */
  base: string;
  shown(): OnScreen | null;
  /** the viewer and its page; null while it starts */
  viewer(): { viewer: OverlayViewer; doc: Document } | null;
  /** a layer that the viewer draws itself; null: none */
  layer(spec: LayerSpec | null): void;
  /** the stain of an image layer, by its name; '' when it is not known */
  stainOf(layer: string): string;
  /** the sign with the warnings above the image */
  warnings: Warnings;
  /** opens the Display panel */
  openDisplay(): void;
  log(message: string, kind?: string): void;
}

const bytes: ReadBytes = (url, most) => ask(url, most);
const part: ReadPart = (url, from, length) => ask(url, length, from < 0 ? `bytes=${from}` : `bytes=${from}-${from + length - 1}`);
async function ask(url: string, most: number, range?: string): Promise<Uint8Array | null> {
  for (let t = 0; ; t++) {
    let r: Response;
    try {
      r = await fetch(url, { signal: AbortSignal.timeout(60_000), ...(range ? { headers: { range } } : {}) });
    } catch (e) {
      if (t < 2) continue;
      throw e;
    }
    // the storage of the archive says 404, or 403, for a part that is not there
    if (r.status === 404 || r.status === 403) return null;
    if (!r.ok) {
      if (t < 2 && r.status >= 500) continue;
      throw new Error(`the archive answered ${r.status}`);
    }
    if (+(r.headers.get('content-length') ?? 0) > most) throw new LabelError('a part of it is too large for this page');
    const from = r.body!.getReader();
    const parts: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await from.read();
      if (done) break;
      n += value.length;
      if (n > most) {
        await from.cancel().catch(() => {});
        throw new LabelError('a part of it is too large for this page');
      }
      parts.push(value);
    }
    const all = new Uint8Array(n);
    n = 0;
    for (const p of parts) {
      all.set(p, n);
      n += p.length;
    }
    return all;
  }
}

/** a label file that is open, and how its voxels lie in the viewer */
interface Open {
  image: LabelImage;
  certain: LabelImage | null;
  toImage: Affine | null;
  regions: Map<number, Region>;
  facts: SetFacts;
}
interface Placed extends Open {
  /** plane of the labels at a plane of the viewer; -1: none */
  plane(z: number): number;
  /** um in the space of the labels at a place of the viewer, and back (x, y) */
  um(x: number, y: number): [number, number];
  back(x: number, y: number): [number, number];
  drawn: Map<number, { regions: DrawnRegion[]; list: PlaneRegion[] }>;
  /** the size of a pixel (y, x) of an opened image: the viewer itself can draw the areas. Null: a slab, whose strips are moved one by one */
  um2: readonly [number, number] | null;
}

/** labels that fill the volume of the image on screen */
interface Whole {
  cuts: LabelCuts;
  matrix: readonly (readonly number[])[];
  voxel: readonly number[];
}

/** at most this many voxels between two places of a border over a slab */
const STEP = 4;
const KEPT = 6;
/** the MRI beside a slab lies so far off it (docs/models/STRIPS.md) */
const MRI_OFF =
  'The MRI lies about 1 mm off the slab (median of all slabs), so the two views do not point at exactly the same place. Each has its own labels.';
/** the slabs over that MRI, as images beside it */
const STACK_OFF =
  'The slabs lie about 1 mm off the MRI (median of all slabs), and the regions are those of the MRI. So over a stain they can be off by that much.';
/** measured over the MRI beside slab 33 */
const OUTSIDE = 'The outlines often run outside the brain: by 0.6 mm (median), and up to 1.4 mm at some places, where it was measured.';
const WHERE =
  'Outlines and names show in the xy, xz and yz views. Slanted cuts and the sections in the 3-D view show regions with Fill only, without names.';
/** the page names the images that lie on the first one so */
const BESIDE = /^image \d+$/;
const cssColor = (c: string) => (/^#[0-9a-f]{6}$/.test(c) ? c : '#ffffff');

export function installRegions(o: RegionsOptions) {
  let choice: RegionsChoice = { on: false };
  let key = '';
  let sets: LabelSet[] = [];
  let now: { set: LabelSet; facts: SetFacts; placed: Placed | null; mri: LabelCuts | null; whole: Whole | null } | null = null;
  let layer: { of: OverlayViewer; o: RegionLayer } | null = null;
  let busy: AbortController | null = null;
  let listed = '';
  /** why there is nothing to draw; '' while it is read, and when it is drawn */
  let none = '';
  /** the label images that were read, by store, group and name: one store holds those of all slabs */
  const opened = new Map<string, Promise<Open>>();
  const once = <T>(f: () => Promise<T>) => {
    let p: Promise<T> | null = null;
    return () => (p ??= f().catch((e: unknown) => { p = null; throw e; })); // prettier-ignore
  };
  const site = async (path: string): Promise<unknown> => {
    const r = await fetch(new URL(path, o.base));
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json();
  };
  const datasets = once(() => site('collections/index.json'));
  const joins = once(() => site('joins.json') as Promise<JoinTable>);
  const places = once(() => site('slab-places.json') as Promise<SlabPlaces>);
  const terms = once<TermList[]>(() => loadTerms(o.base));

  // ---- the controls
  const box = h('input', { type: 'checkbox', id: 'regions-on' });
  const which = h('select', { id: 'regions-set', 'aria-label': 'Which regions', hidden: true });
  const fill = h('input', { type: 'checkbox', id: 'regions-fill' });
  const alpha = h('input', {
    type: 'range',
    id: 'regions-alpha',
    min: '10',
    max: '100',
    value: '100',
    'aria-label': 'Opacity of the regions',
  });
  const from = h('p', { className: 'note', id: 'regions-from' });
  const status = h('p', { className: 'note', id: 'regions-status', role: 'status' });
  const warn = h('div', { id: 'regions-warn' });
  const said = h('div', {});
  const names = h('ul', { id: 'regions-list' });
  const count = h('summary', {});
  const inPlane = h('details', {}, count, names);
  const where = h('p', { className: 'note', id: 'regions-where', hidden: true }, WHERE);
  const more = h('details', { id: 'regions-more' }, h('summary', {}, 'How sure is it?'), said);
  const rest = h(
    'div',
    { hidden: true },
    h('div', { className: 'ci-bar' }, h('label', {}, 'Opacity ', alpha), h('label', {}, fill, 'Fill')),
    where,
    warn,
    more,
    inPlane,
    h('p', { className: 'note' }, 'Something wrong? Mark it in Annotate and add a comment.'),
  );
  const own = h(
    'div',
    { id: 'regions', hidden: true },
    h('div', { className: 'ci-bar' }, h('label', {}, box, h('b', {}, 'Regions')), which),
    from,
    status,
    rest,
  );
  o.root.append(own);
  document.head.append(
    h('style', {
      textContent: `
#regions { margin-top:8px; padding-top:6px; border-top:1px solid var(--line, #8884); }
#regions input[type=range] { width:110px; margin:0; vertical-align:middle; }
#regions summary { cursor:pointer; font-size:12.5px; margin-top:4px; }
#regions ul { list-style:none; margin:4px 0 0; padding:0; max-height:180px; overflow:auto; font-size:12.5px; }
#regions li { display:flex; gap:6px; align-items:baseline; } #regions li i { flex:none; width:10px; height:10px; border:1px solid #8888; }
#regions li small { color:var(--muted); }
#regions-warn p { margin:4px 0 0; padding:4px 8px; border-left:3px solid #e0a040; font-size:12.5px; }
#regions [hidden], #regions-from:empty { display:none; }
@media (pointer:coarse) { #regions .ci-bar label, #regions summary { min-height:44px; line-height:44px; } }`,
    }),
  );
  const note = (t: string) => h('p', { className: 'note' }, t);
  const say = (t: string) => {
    status.textContent = t;
  };
  const cannot = (t: string) => {
    none = t;
    say(t);
    warnNow();
  };

  // ---- reading
  async function open(place: LabelPlace, s: LabelSet, signal: AbortSignal): Promise<Open> {
    const table = async (): Promise<Record<string, string>[]> => {
      const url = s.table && (await addressOf(place, s.table, getJson, signal));
      const r = url ? await fetch(url, { signal }) : null;
      return r?.ok ? rowsOf((await textUpTo(r, 1e6)) ?? '') : [];
    };
    // names and certainty add to the regions; the regions show without them
    const [image, certain, rows, words] = await Promise.all([
      readLabels(s, bytes),
      s.certain ? readLabels(s.certain, bytes).catch(() => null) : null,
      table().catch(() => []),
      terms().catch(() => []),
    ]);
    const same =
      certain?.size.join() === image.size.join() && certain.first.join() === image.first.join() && certain.um.join() === image.um.join();
    return {
      image,
      certain: same ? certain : null,
      toImage: s.toImage ?? null,
      regions: regionsOf(image.named, s.side, rows, words),
      facts: setFacts(s.side),
    };
  }
  /** where the labels lie in the viewer: over an opened image by its um, over a slab with its strips at the places of joins.json */
  function put(f: Open, at: OnScreen, knots: readonly KnotRow[] | null, scale: readonly [number, number]): Placed {
    const { image } = f;
    const s = at.slab;
    const [sz, sy, sx] = s ? (s.sp as [number, number, number]) : [1, ...scale];
    const [oz, oy, ox] = s ? (s.off as [number, number, number]) : [0, 0, 0];
    const A = f.toImage;
    const det = A ? A[0][0] * A[1][1] - A[0][1] * A[1][0] : 1;
    const warp = (y: number) => (knots ? slabWarp(knots, y) : [0, 0, 0]);
    // the labels are thicker than the slab is bent: one plane of them for a plane of the viewer
    const middle = warp(image.first[1] + (image.size[1] / 2) * image.um[1])[0]!;
    return {
      ...f,
      plane(z) {
        if (image.flat) return 0;
        const i = Math.round((oz + z * sz + middle - image.first[0]) / image.um[0]);
        return i >= 0 && i < image.size[0] ? i : -1;
      },
      um(x, y) {
        const [px, py] = [ox + x * sx, oy + y * sy];
        if (A) {
          const [dy, dx] = [py - A[0][2], px - A[1][2]];
          return [(A[0][0] * dx - A[1][0] * dy) / det, (A[1][1] * dy - A[0][1] * dx) / det];
        }
        const w = warp(py);
        return [px + w[2]!, py + w[1]!];
      },
      back(x, y) {
        if (A) return [(A[1][0] * y + A[1][1] * x + A[1][2]) / sx, (A[0][0] * y + A[0][1] * x + A[0][2]) / sy];
        let py = y - warp(y)[1]!;
        for (let k = 0; k < 8; k++) py = y - warp(py)[1]!;
        return [(x - warp(py)[2]! - ox) / sx, (py - oy) / sy];
      },
      drawn: new Map(),
      um2: s ? null : scale,
    };
  }
  function planeOf(p: Placed, z: number) {
    const i = p.plane(z);
    if (i < 0) return { regions: [], list: [] };
    let d = p.drawn.get(i);
    if (!d) {
      const { values, size, um, first } = p.image;
      const list = outlines(values, size[2], size[1], i * size[1] * size[2]);
      const regions = list.flatMap((r): DrawnRegion[] => {
        const of = p.regions.get(r.id);
        if (of?.none) return [];
        const path = new Path2D();
        const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
        for (const ring of r.rings) {
          // the strips of a slab are bent against the labels: a long straight border needs places on the way
          const all = p.um2 ? ring : inSteps(ring, STEP);
          for (let k = 0; k < all.length; k += 2) {
            const [x, y] = p.back(first[2] + (all[k]! - 0.5) * um[2], first[1] + (all[k + 1]! - 0.5) * um[1]);
            if (k) path.lineTo(x, y);
            else path.moveTo(x, y);
            box[0] = Math.min(box[0], x);
            box[1] = Math.min(box[1], y);
            box[2] = Math.max(box[2], x);
            box[3] = Math.max(box[3], y);
          }
          path.closePath();
        }
        return [{ id: r.id, color: cssColor(of?.color ?? ''), broken: !!of?.unused, path, box }];
      });
      p.drawn.set(i, (d = { regions, list }));
    }
    return d;
  }
  const named = (p: Placed, id: number): Region =>
    p.regions.get(id) ?? {
      id,
      name: `label ${id}, without a name`,
      inFile: '',
      color: '#ffffff',
      above: [],
      trust: '',
      unused: '',
      none: false,
    };
  const certainAt = (p: Placed, at: number): string => {
    const v = p.certain?.values[at];
    if (!v) return '';
    if (!now?.set.certain?.words) return v === 2 ? 'Less certain here.' : '';
    const t = p.certain!.named.get(v)?.name;
    return t ? `At this place: ${t}.` : '';
  };
  const current = () => (o.shown()?.key ?? '') === key;
  /** the MRI's own labels, for a view that shows it; null: there are none, and it has those of the slab */
  const mriOf = (is: boolean) => (is && now?.mri && !now.mri.failed ? now.mri : null);
  const textOf = (g: Region, from: string, unsure = '') => {
    const above = g.above.length > 4 ? [...g.above.slice(0, 3), '…', g.above.at(-1)!] : g.above;
    const said = [g.unused ? `Do not use this region: ${g.unused}.` : '', unsure];
    const [up, inFile] = [above.length ? `in: ${above.join(' › ')}` : '', g.inFile ? `In the file: ${g.inFile}` : ''];
    return {
      brief: [g.name, ...said, from].filter(Boolean),
      lines: [g.name, up, ...said, g.trust, inFile, from].filter(Boolean),
    };
  };
  function tell(x: number, y: number, { axis, at: z, mri }: ViewPlane) {
    if (!now || !current()) return null;
    const own = now.whole?.cuts ?? mriOf(mri);
    if (own) {
      const g = own.tell(x, y, z, axis);
      return g && { id: g.id, ...textOf(g, now.facts.from) };
    }
    const p = axis === 'z' ? now.placed : null;
    const i = p ? p.plane(z) : -1;
    if (!p || i < 0) return null;
    const { size, um, first, values } = p.image;
    const [ux, uy] = p.um(x, y);
    const [c, r] = [Math.round((ux - first[2]) / um[2]), Math.round((uy - first[1]) / um[1])];
    if (c < 0 || r < 0 || c >= size[2] || r >= size[1]) return null;
    const at = (i * size[1] + r) * size[2] + c;
    const id = values[at]!;
    if (!id) return null;
    const g = named(p, id);
    return { id, ...textOf(g, p.facts.from, certainAt(p, at)) };
  }

  // ---- showing
  function clear() {
    now = null;
    none = '';
    listed = '';
    layer?.o.set(null, { alpha: 1, fill: false });
    o.layer(null);
    rest.hidden = true;
    from.textContent = '';
  }
  function draw() {
    const v = o.viewer();
    if (!now || !v) return;
    if (layer?.of !== v.viewer) {
      layer?.o.dispose();
      layer = {
        of: v.viewer,
        o: createRegionLayer(v.viewer, v.doc, tell, `Regions: ${UNCHECKED.replace(/^./, (c) => c.toLowerCase())}`),
      };
    }
    const { placed, set, whole } = now;
    const [alpha, fill] = [(choice.alpha ?? 100) / 100, !!choice.fill];
    const volumes = whole?.cuts.volumes;
    if (!fill) o.layer(null);
    else if (volumes) o.layer(volumeLayer(volumes, volumes.regions, set.key, whole!, alpha * FILL));
    else o.layer(placed?.um2 ? segmentationLayer(placed.image, placed.regions, set.key, placed.um2, alpha * FILL, placed.toImage) : null);
    // another slab can be on screen before the clock below sees it
    const at = ({ axis, at: z, zoom, mri }: ViewPlane) => {
      if (!current()) return [];
      if (whole) return whole.cuts.at(z, axis, zoom * Math.min(...whole.voxel));
      return axis !== 'z' ? [] : (mriOf(mri)?.at(z) ?? planeOf(placed!, z).regions);
    };
    layer.o.set(at, { alpha, fill: fill && !!placed && !placed.um2 });
  }
  /** the regions of the plane on screen, by name */
  function list() {
    const v = o.viewer();
    if (!now || !v) return;
    if (now.whole) return listWhole(now.whole.cuts, now.set);
    const { set } = now;
    const placed = now.placed!;
    const z = v.viewer.coordinateSpace.value.names.indexOf('z');
    const at = placed.plane(z < 0 ? 0 : v.viewer.navigationState.position.value[z]!);
    const k = `${set.path}|${at}`;
    if (k === listed) return;
    listed = k;
    const { list } = planeOf(placed, z < 0 ? 0 : v.viewer.navigationState.position.value[z]!);
    showNames(
      list.map((r) => named(placed, r.id)),
      'this plane',
    );
  }
  /** the same for a volume: of all planes that are on screen */
  function listWhole(cuts: LabelCuts, set: LabelSet) {
    const ids = [...new Set((layer?.o.seen().axes ?? []).flatMap((a) => cuts.ids(placeOn(a), a)))];
    const k = `${set.path}|${ids.join()}`;
    if (k === listed) return;
    listed = k;
    showNames(
      ids.flatMap((id) => cuts.volumes?.regions.get(id) ?? []),
      'the planes on screen',
    );
  }
  function showNames(regions: Region[], where: string) {
    const all = regions.sort((a, b) => a.name.localeCompare(b.name));
    count.textContent = all.length ? `In ${where} (${all.length})` : `No regions in ${where}`;
    names.replaceChildren(
      ...all.map((g) => {
        const color = h('i', {});
        color.style.background = cssColor(g.color);
        return h(
          'li',
          { title: [...g.above, g.trust, g.inFile && `in the file: ${g.inFile}`].filter(Boolean).join(' · ') },
          color,
          h('span', {}, g.name, g.unused ? h('small', {}, ' do not use') : null),
        );
      }),
    );
  }
  function details(f: SetFacts) {
    say(f.status);
    from.textContent = f.from;
    const all = [
      ...f.warn,
      { text: now?.whole ? outside() : now?.mri ? f.photo : f.beside, file: false },
      ...f.blind.map((b) => ({ text: b.text, file: false })),
    ].filter((w) => w.text);
    warn.replaceChildren(...all.map((w) => h('p', {}, w.file ? 'From the file: ' : '', w.text)));
    said.replaceChildren(...[...f.trust, f.source].filter(Boolean).map(note));
    if (!said.childNodes.length) said.append(note('The file does not say.'));
    where.hidden = !now?.whole;
    rest.hidden = false;
  }
  const placeOn = (a: Axis) => {
    const v = o.viewer()?.viewer;
    return v?.navigationState.position.value[v.coordinateSpace.value.names.indexOf(a)] ?? 0;
  };
  const outside = () => (now?.whole && now.set.key === 'regions' ? OUTSIDE : '');
  /** the warnings that hold for the regions on screen, in the views that are open now */
  function warnings(): Warning[] {
    if (!choice.on) return [];
    if (none) return [{ text: `No regions here. ${none}` }];
    const v = o.viewer();
    if (!now || !v || !layer) return [];
    const { axes, slanted, layers } = layer.o.seen();
    if (now.whole) return ofWhole(now.whole.cuts, now.facts, axes, slanted, layers);
    const placed = now.placed!;
    const flat = axes.includes('z');
    const areas = !!choice.fill && !!placed.um2; // the viewer draws them on every cut
    if (!flat && !areas) return [{ text: 'No regions here. The outlines show in views of the xy plane only.' }];
    const z = v.viewer.coordinateSpace.value.names.indexOf('z');
    const at = z < 0 ? 0 : v.viewer.navigationState.position.value[z]!;
    if (placed.plane(at) < 0) return [{ text: 'No regions here. The labels do not reach this plane.' }];
    if (!planeOf(placed, at).regions.length)
      return [{ text: 'No regions here. The labels have none in this plane.' }, ...placed.facts.warn.filter((w) => !w.stain)];
    const f = placed.facts;
    const [mri, photo] = ['mri', 'photo'].map((k) => layers.some((l) => new RegExp(`^view: ${k}\\b`).test(l)));
    const own = mriOf(true);
    const over = mri && !own ? f.beside : photo ? (own ? f.photo : f.beside) : '';
    const stains = new Set(layers.map((l) => /^view: ([A-Za-z0-9]+)( in color)?$/.exec(l)?.[1] ?? o.stainOf(l)));
    return [
      { text: UNCHECKED },
      ...(over ? [{ text: over }] : []),
      ...(mri && own ? [{ text: MRI_OFF }] : []),
      ...(mri && own && own.drawn(at) === null ? [{ text: 'The regions of the MRI are loading. This can take a minute or more.' }] : []),
      ...(mri && now.mri?.failed ? [{ text: 'The labels of the MRI could not be read, so it shows those of the slab.' }] : []),
      ...f.blind.filter((b) => stains.has(b.stain)).map((b) => ({ text: b.text })),
      ...f.warn.filter((w) => !w.stain || stains.has(w.stain)),
    ];
  }
  /** the same for labels that fill the volume on screen */
  function ofWhole(cuts: LabelCuts, f: SetFacts, axes: Axis[], slanted: boolean, layers: string[]): Warning[] {
    const fill = !!choice.fill;
    if (!axes.length && !fill)
      return [
        {
          text: `No regions here. The outlines do not show ${slanted ? 'on a slanted cut' : 'in the 3-D view'}: switch Fill on in Display.`,
        },
      ];
    const wait = axes.some((a) => cuts.drawn(placeOn(a), a) === null);
    const out = outside();
    return [
      { text: UNCHECKED },
      ...(wait ? [{ text: 'The regions are loading.' }] : []),
      ...(out ? [{ text: out }] : []),
      ...(layers.some((l) => BESIDE.test(l)) ? [{ text: STACK_OFF }] : []),
      ...(slanted
        ? [{ text: `A slanted cut shows ${fill ? 'the regions without outlines and names' : 'no regions: switch Fill on in Display'}.` }]
        : []),
      ...f.warn,
    ];
  }
  function warnNow() {
    const all = warnings();
    const sure = !!now && all.length > 0;
    o.warnings.set('regions', all, {
      text: sure ? 'How sure is it?' : 'Open Display',
      go() {
        o.openDisplay();
        if (sure) more.open = true;
        (sure ? more : own).scrollIntoView({ block: 'nearest' });
        (sure ? more.querySelector('summary')! : box).focus({ preventScroll: true });
      },
    });
  }
  function render() {
    box.checked = choice.on;
    fill.checked = !!choice.fill;
    alpha.value = String(choice.alpha ?? 100);
    which.replaceChildren(...sets.map((s) => h('option', { value: s.key }, s.name)));
    which.hidden = !choice.on || sets.length < 2;
    if (now) which.value = now.set.key;
  }

  const imageOn = (at: OnScreen): LabeledImage | null =>
    at.slab ? { sub: at.slab.sub, session: at.slab.session, sample: at.slab.sample } : at.file ? imageOf(at.file.path) : null;
  /** labels that fill the volume of the image on screen: nothing of them is read whole */
  async function showWhole(at: OnScreen, set: LabelSet, old: () => boolean) {
    if (!at.place) throw new LabelError('the file of the image does not say where it lies');
    const { matrix, voxel } = at.place;
    while (!o.viewer()?.viewer.coordinateSpace.value.names.includes('x')) {
      await new Promise((r) => setTimeout(r, 200));
      if (old()) return;
    }
    const cuts = labelCuts({
      at: set,
      side: set.side,
      frames(levels) {
        const f = framesOf(matrix, voxel, levels[0]!.first);
        if (!f) throw new LabelError('the place of the image is not known');
        return f;
      },
      terms,
      bytes,
      part,
      changed() {
        if (now?.whole?.cuts !== cuts) return;
        if (cuts.failed) {
          clear();
          return cannot(`The regions could not be read (${cuts.failed}). Switch them off and on to try again.`);
        }
        if (choice.fill) draw(); // the volumes are open now
        layer?.o.redraw();
        list();
        warnNow();
      },
      log: o.log,
    });
    now = { set, facts: setFacts(set.side), placed: null, mri: null, whole: { cuts, matrix, voxel } };
    details(now.facts);
    render();
    draw();
    warnNow();
  }
  async function show(at: OnScreen) {
    busy?.abort();
    const ctl = (busy = new AbortController());
    const old = () => ctl.signal.aborted;
    clear();
    const image = imageOn(at);
    const place = image && labelPlace(await datasets().catch(() => null), at.file?.dandiset ?? null);
    if (old()) return;
    own.hidden = !place || !(image.sample || place.store);
    sets = [];
    say('');
    render();
    warnNow();
    if (own.hidden || !place || !choice.on) return;
    if (at.no) return cannot(at.no);
    say('Looking for regions…');
    try {
      const found = await findLabels(place, image, getJson, ctl.signal);
      if (old()) return;
      sets = found;
      const set = found.find((s) => s.key === choice.set) ?? found[0];
      if (!set) return cannot('There are no regions for this image yet.');
      render();
      which.value = set.key;
      say(`Reading ${set.name}…`);
      if (set.volume) return await showWhole(at, set, old);
      const id = JSON.stringify([set.url, set.group, set.label]);
      let f = opened.get(id);
      if (!f) {
        // not stopped with the view: a person who comes back finds it read
        opened.set(id, (f = open(place, set, new AbortController().signal)));
        f.catch(() => opened.delete(id));
        for (const k of [...opened.keys()].slice(0, -KEPT)) opened.delete(k);
      }
      const knots = at.slab ? (await joins()).slabs[`${at.slab.sub}/${at.slab.session}/${at.slab.sample}`]?.knots : null;
      const got = await f;
      if (at.slab && !knots) throw new LabelError('it is not known where the strips of this slab lie');
      for (let v = o.viewer(); !v?.viewer.coordinateSpace.value.names.includes('x'); v = o.viewer()) {
        await new Promise((r) => setTimeout(r, 200));
        if (old()) return;
      }
      if (old()) return;
      const cs = o.viewer()!.viewer.coordinateSpace.value as {
        names: readonly string[];
        scales?: ArrayLike<number>;
        units?: readonly string[];
      };
      const um = (a: string) => (cs.units?.[cs.names.indexOf(a)] === 'm' ? cs.scales![cs.names.indexOf(a)]! * 1e6 : NaN);
      if (!(um('x') > 0 && um('y') > 0)) throw new LabelError('the size of a pixel of this image is not known');
      const mri =
        set.mri && at.slab
          ? mriLabels({
              at: set.mri,
              side: set.side,
              slab: at.slab,
              places,
              terms,
              bytes,
              part,
              changed: () => (layer?.o.redraw(), warnNow()),
              log: o.log,
            })
          : null;
      now = { set, facts: got.facts, placed: put(got, at, knots ?? null, [um('y'), um('x')]), mri, whole: null };
      details(got.facts);
      render();
      draw();
      list();
      warnNow();
    } catch (e) {
      if (old()) return;
      const why = (e as Error).message;
      cannot(
        e instanceof LabelError
          ? `The regions cannot be shown: ${why}.`
          : `The regions could not be read (${why}). Switch them off and on to try again.`,
      );
      o.log(`regions: ${why}`, 'error');
    }
  }
  const again = () => {
    const at = o.shown();
    key = at?.key ?? '';
    if (at) void show(at);
    else {
      busy?.abort();
      clear();
      own.hidden = true;
      warnNow();
    }
  };
  box.onchange = () => {
    choice = { ...choice, on: box.checked };
    again();
  };
  which.onchange = () => {
    // how sure the regions are is a matter of areas, not of lines
    choice = { ...choice, set: which.value, ...(which.value.startsWith('certainty') ? { fill: true } : {}) };
    again();
  };
  fill.onchange = () => {
    choice = { ...choice, fill: fill.checked };
    draw();
    warnNow();
  };
  alpha.oninput = () => {
    choice = { ...choice, alpha: +alpha.value };
    draw();
  };
  setInterval(() => {
    if ((o.shown()?.key ?? '') !== key) again();
    else if (now) {
      if (layer?.of !== o.viewer()?.viewer) draw(); // the viewer was loaded again
      list();
      warnNow();
    }
  }, 400);
  return {
    /** for links and project files; nothing when it is off */
    state: (): RegionsChoice | undefined => (choice.on ? { ...choice, ...(now ? { set: now.set.key } : {}) } : undefined),
    /** of a link or a project file; one without it leaves the regions off */
    restore(x: unknown) {
      choice = readChoice(x) ?? { on: false };
      key = '';
    },
    /** for tests */
    get info() {
      return {
        on: choice.on,
        shown: !!now,
        set: now?.set.key ?? null,
        sets: sets.map((s) => s.key),
        status: status.textContent,
        /** um per voxel of the MRI's own labels that are drawn now; null: none */
        mri: now?.mri?.drawn(o.viewer()?.viewer.navigationState.position.value[2] ?? 0) ?? null,
        /** of a volume: um per voxel of what is drawn on each plane on screen */
        planes: Object.fromEntries((now?.whole && layer ? layer.o.seen().axes : []).map((a) => [a, now!.whole!.cuts.drawn(placeOn(a), a)])),
        names: now ? [...((now.placed ?? now.whole?.cuts.volumes)?.regions.values() ?? [])].map((r) => r.name) : [],
      };
    },
    /** at a place of a plane: right, down, and through it */
    tell: (x: number, y: number, at: number, mri = false, axis: Axis = 'z') => tell(x, y, { axis, at, zoom: 1, mri }),
    /** for the label at the pointer (modes/at-pointer.ts) */
    mark: (e: PointerAt | null) => layer?.o.mark(e) ?? null,
  };
}
export { UNCHECKED };

/**
 * The areas of the regions as a segmentation layer of the viewer, over an opened image with pixels of `um` (y, x): the form that also an
 * unchanged Neuroglancer draws. It holds the names' colors, since the viewer does not read them from the file (yet).
 */
export function segmentationLayer(
  l: LabelImage,
  regions: ReadonlyMap<number, Region>,
  key: string,
  um: readonly [number, number],
  alpha: number,
  toImage: Affine | null = null,
): LayerSpec {
  const m = (v: number): [number, string] => [v * 1e-6, 'm'];
  // the viewer counts from the middle of the first voxel; up to 0.5 it has added the place in the file already
  const [ay, ax] = toImage ?? [[1, 0, 0], [0, 1, 0]]; // prettier-ignore
  const place = l.old ? [0, 0] : [l.first[1], l.first[2]];
  const at = (r: readonly [number, number, number], k: 0 | 1) => (r[0] * place[0]! + r[1] * place[1]! + r[2]) / um[k];
  return areas(l.url, regions, key, alpha, {
    matrix: [
      [ay[0], ay[1], at(ay, 0)],
      [ax[0], ax[1], at(ax, 1)],
    ],
    inputDimensions: { y: m(l.um[1]), x: m(l.um[2]) },
    outputDimensions: { y: m(um[0]), x: m(um[1]) },
  });
}

/** The same for labels that fill the volume of the image on screen: `matrix` and `voxel` say where that image lies. */
export function volumeLayer(
  l: Pick<LabelVolumes, 'levels' | 'url' | 'old'>,
  regions: ReadonlyMap<number, Region>,
  key: string,
  image: { matrix: readonly (readonly number[])[]; voxel: readonly number[] },
  alpha: number,
): LayerSpec {
  const { um, first } = l.levels[0]!;
  const axes = ['z', 'y', 'x'] as const;
  const f = framesOf(image.matrix, image.voxel, first)!;
  // um in the volume (z, y, x) -> voxels of the viewer
  const rows = axes.map((a, r) => {
    const [x, y, z, t] = f[a]!.place[2];
    const v = image.voxel[r]!;
    // the place of the first voxel is in the file already up to 0.5, see above
    const own = l.old ? 0 : x * first[2] + y * first[1] + z * first[0];
    return [z, y, x, (own + t - f[a]!.off[2]) / v];
  });
  const m = (v: number): [number, string] => [v * 1e-6, 'm'];
  const dims = (v: readonly number[]) => Object.fromEntries(axes.map((a, i) => [a, m(v[i]!)]));
  return areas(l.url, regions, key, alpha, { matrix: rows, inputDimensions: dims(um), outputDimensions: dims(image.voxel) });
}
function areas(url: string, regions: ReadonlyMap<number, Region>, key: string, alpha: number, transform: object): LayerSpec {
  const drawn = [...regions.values()].filter((r) => !r.none);
  return {
    type: 'segmentation',
    name: `regions: ${key}`,
    source: {
      url: `zarr://${url}`,
      transform,
      enableDefaultSubsources: false,
      subsources: { default: true },
    },
    pick: false,
    tab: 'rendering',
    selectedAlpha: alpha,
    notSelectedAlpha: 0,
    hoverHighlight: false,
    segments: drawn.map((r) => String(r.id)),
    segmentColors: Object.fromEntries(drawn.map((r) => [String(r.id), cssColor(r.color)])),
  } as LayerSpec;
}
