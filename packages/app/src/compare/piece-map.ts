// The map beside a piece (a section, a slab): a cut through its reference where each piece is a line, to choose another one. The places are
// those of slab-mri.ts, one matrix for each piece, so slabs and sections are drawn by the same code. Built into demo/piece-map.js.
import { h } from '../modes/dom.js';
import type { Point, StackSlabs } from './in-stack.js';
import { apply, inverse, type Affine, type SlabPlaces } from './slab-mri.js';

export { inSlab } from './in-stack.js';
export { goTo, until } from './go-to.js';

type MapOf = NonNullable<SlabPlaces['map']>;
/** from one place of the cut to another, um: across, up, across, up */
export type Line = [number, number, number, number];
export interface Piece {
  /** as in the list of places */
  key: string;
  series: string;
  /** null: it does not cross the cut, or has no place */
  line: Line | null;
  /** something about it is in question */
  doubt?: string;
  /** why it has no place here */
  no?: string;
}
/** the two axes that a cut shows, across and up */
const shownAxes = (axis: MapOf['axis']): [number, number] => (axis === 'x' ? [1, 2] : axis === 'y' ? [0, 2] : [0, 1]);

/** The line of a piece in the cut: its middle plane, as far as its tissue goes. `m`: um in the reference -> um in the piece. */
export function lineOf(m: Affine, box: readonly (readonly [number, number])[], cut: Pick<MapOf, 'axis' | 'at_um'>): Line | null {
  const back = inverse(m);
  const z = (box[2]![0] + box[2]![1]) / 2;
  const [[x0, x1], [y0, y1]] = box as [[number, number], [number, number]];
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => apply(back, [x!, y!, z])); // prettier-ignore
  const k = 'xyz'.indexOf(cut.axis);
  const [u, v] = shownAxes(cut.axis);
  const hits = corners.flatMap((p, i) => {
    const q = corners[(i + 1) % 4]!;
    const [a, b] = [p[k]! - cut.at_um, q[k]! - cut.at_um];
    if (a < 0 === b < 0) return [];
    const w = a / (a - b);
    return [[p[u]! + w * (q[u]! - p[u]!), p[v]! + w * (q[v]! - p[v]!)] as const];
  });
  return hits.length === 2 ? [...hits[0]!, ...hits[1]!] : null;
}
/** the pieces of a list of places (scripts/section_places.py) */
export function piecesOf(p: SlabPlaces, cut: Pick<MapOf, 'axis' | 'at_um'>): Piece[] {
  return Object.entries(p.slabs).map(([key, s]): Piece => {
    const first = Object.values(s.stains)[0];
    const m = first?.slab_from_mri_um;
    return {
      key,
      series: s.series ?? '',
      line: m && s.box_um ? lineOf(m, s.box_um, cut) : null,
      ...(s.doubt || s.warn ? { doubt: s.doubt ?? s.warn } : {}),
      ...(m ? {} : { no: first?.no ?? 'its place is not known' }),
    };
  });
}
/** the slabs of a stack (demo/stack-slabs.json), in the same map */
export const piecesOfStack = (s: StackSlabs, cut: Pick<MapOf, 'axis' | 'at_um'>): Piece[] =>
  Object.entries(s.slabs).map(([key, q]) => ({ key, series: '', line: lineOf(q.mri_to_slab_um, q.box_um, cut) }));

/** The piece whose line is nearest to a place of the cut, and the point of the reference on that line; null: none within `most` um. */
export function pieceNear(
  pieces: readonly Piece[],
  cut: Pick<MapOf, 'axis' | 'at_um'>,
  a: number,
  b: number,
  most: number,
): { piece: Piece; at: Point } | null {
  let best: { piece: Piece; far: number; on: [number, number] } | null = null;
  for (const piece of pieces) {
    if (!piece.line) continue;
    const [x0, y0, x1, y1] = piece.line;
    const [dx, dy] = [x1 - x0, y1 - y0];
    const t = Math.min(1, Math.max(0, ((a - x0) * dx + (b - y0) * dy) / (dx * dx + dy * dy || 1)));
    const on: [number, number] = [x0 + t * dx, y0 + t * dy];
    const far = Math.hypot(a - on[0], b - on[1]);
    if (far <= most && (!best || far < best.far)) best = { piece, far, on };
  }
  if (!best) return null;
  const at: Point = [0, 0, 0];
  at['xyz'.indexOf(cut.axis)] = cut.at_um;
  shownAxes(cut.axis).forEach((k, i) => (at[k] = best.on[i]!));
  return { piece: best.piece, at };
}

export interface PieceMapOptions {
  root: HTMLElement;
  places: SlabPlaces;
  /** the address of a file of the site */
  file(name: string): string;
  /** a person chose a piece; `at`: the point of the reference that was clicked */
  open(key: string, at: Point | null): Promise<void>;
}
/** how near a click must be to a line, pixels */
const NEAR = 14;
const COLORS = { now: '#ffffff', other: '#5ac86e', doubt: '#ffa028' };
const ENDS: Record<MapOf['axis'], [string, string]> = { x: ['back', 'front'], y: ['left', 'right'], z: ['left', 'right'] };

export function installPieceMap(o: PieceMapOptions) {
  const { places } = o;
  const map = places.map!;
  const what = places.piece ?? 'slab';
  const pieces = piecesOf(places, map);
  const series = [...new Set(pieces.map((p) => p.series))].filter(Boolean);
  const [[a0, a1], [b0, b1]] = map.picture?.um ?? [
    [
      Math.min(...pieces.flatMap((p) => (p.line ? [p.line[0], p.line[2]] : []))),
      Math.max(...pieces.flatMap((p) => (p.line ? [p.line[0], p.line[2]] : []))),
    ],
    [
      Math.min(...pieces.flatMap((p) => (p.line ? [p.line[1], p.line[3]] : []))),
      Math.max(...pieces.flatMap((p) => (p.line ? [p.line[1], p.line[3]] : []))),
    ],
  ];
  let now = '';
  let shown = '';
  let over = '';
  let busy = false;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = (tag: string, props: Record<string, string | number>) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(props)) e.setAttribute(k, String(v));
    return e;
  };
  // um across, and um down from the top
  const W = a1 - a0;
  const H = b1 - b0;
  const pic = svg('svg', { viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' }) as SVGSVGElement;
  if (map.picture) pic.append(svg('image', { href: o.file(map.picture.file), width: W, height: H, preserveAspectRatio: 'none' }));
  const lines = svg('g', { fill: 'none' });
  pic.append(lines);
  const said = h('p', { className: 'pm-said', role: 'status' });
  const pick = h('select', { id: 'pm-pick', 'aria-label': `Choose a ${what}`, onchange: () => void go(pick.value, null) });
  const step = (by: number, text: string) =>
    h(
      'button',
      {
        type: 'button',
        title: `${by < 0 ? 'Previous' : 'Next'} ${what}`,
        'aria-label': `${by < 0 ? 'Previous' : 'Next'} ${what}`,
        onclick: () => next(by),
      },
      text,
    );
  const [before, after] = [step(-1, '‹'), step(1, '›')];
  const kinds = h('span', { className: 'pm-series', role: 'group', 'aria-label': 'Series' });
  const mm = 10;
  const bar = h('div', { className: 'pm-bar' }, h('i', { style: `width:${(100 * mm * 1000) / W}%` }), `${mm} mm`);
  const out = h('details', { className: 'pm-out' });
  const key = (color: string, text: string, dashed = false) =>
    h('span', {}, h('i', { style: `border-top:3px ${dashed ? 'dashed' : 'solid'} ${color}` }), text);
  const box = h(
    'section',
    { id: 'piece-map', 'aria-label': 'Map', hidden: true },
    h('h2', {}, `Map: choose a ${what}`),
    kinds,
    h('div', { className: 'pm-pic' }, pic as unknown as HTMLElement),
    h('div', { className: 'pm-ends' }, h('span', {}, ENDS[map.axis][0]), h('span', {}, ENDS[map.axis][1])),
    bar,
    said,
    h('div', { className: 'pm-step' }, before, pick, after),
    h(
      'div',
      { className: 'pm-key' },
      key(COLORS.now, `this ${what}`),
      key(COLORS.other, `other ${what}s`),
      key(COLORS.doubt, 'order in question', true),
    ),
    h(
      'p',
      {},
      `${map.text}. Lines are the planes that stand for the ${what}s: an approximation. The places were found by software. Nobody has checked them.`,
    ),
    out,
  );
  o.root.append(box);

  const mine = () => pieces.filter((p) => p.series === shown);
  const say = (t = '') => {
    const p = pieces.find((q) => q.key === over);
    said.textContent = t || (p ? `${p.key}${p.doubt ? '. Order in question' : ''}` : now ? `${now} is open` : '');
  };
  function draw() {
    const all = mine();
    lines.replaceChildren(
      ...all
        .filter((p) => p.line)
        .sort((p, q) => +(p.key === now) - +(q.key === now) || +(p.key === over) - +(q.key === over))
        .map((p) => {
          const [x0, y0, x1, y1] = p.line!;
          const color = p.key === now ? COLORS.now : p.doubt ? COLORS.doubt : COLORS.other;
          const wide = p.key === now ? 4 : p.key === over ? 3 : 1.4;
          const l = svg('line', {
            x1: x0 - a0,
            y1: b1 - y0,
            x2: x1 - a0,
            y2: b1 - y1,
            stroke: color,
            'stroke-width': wide,
            'vector-effect': 'non-scaling-stroke',
          });
          if (p.doubt) l.setAttribute('stroke-dasharray', '5 3');
          l.setAttribute('data-piece', p.key);
          return l;
        }),
    );
    kinds.hidden = series.length < 2;
    kinds.replaceChildren(
      ...series.map((s) => h('button', { type: 'button', 'aria-pressed': String(s === shown), onclick: () => ((shown = s), draw()) }, s)),
    );
    const open = all.filter((p) => !p.no);
    pick.replaceChildren(
      ...(open.some((p) => p.key === now) ? [] : [h('option', { value: '' }, `Choose a ${what}`)]),
      ...open.map((p) => h('option', { value: p.key, selected: p.key === now }, `${p.key}${p.doubt ? ' (order in question)' : ''}`)),
    );
    const at = open.findIndex((p) => p.key === now);
    before.disabled = busy || at === 0;
    after.disabled = busy || at === open.length - 1;
    pick.disabled = busy;
    const none = all.filter((p) => p.no);
    const why = [...new Set(none.map((p) => p.no!))];
    out.hidden = !none.length;
    const wasOpen = out.open;
    out.replaceChildren(
      h('summary', {}, `Not on the map: ${none.length}`),
      ...why.map((w) => h('p', {}, `${none.filter((p) => p.no === w).map((p) => p.key).join(', ')}: ${w}.`)), // prettier-ignore
    );
    out.open = wasOpen;
    say();
  }
  async function go(k: string, at: Point | null) {
    if (!k || busy || (k === now && !at)) return;
    busy = true;
    draw();
    say(`Opening ${k}…`);
    let failed = '';
    try {
      await o.open(k, at);
    } catch (e) {
      failed = `${k} could not be opened: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      busy = false;
      draw();
      if (failed) say(failed);
    }
  }
  function next(by: number) {
    const open = mine().filter((p) => !p.no);
    const i = open.findIndex((p) => p.key === now);
    const to = i < 0 ? open[by > 0 ? 0 : open.length - 1] : open[i + by];
    if (to) void go(to.key, null);
  }
  const under = (e: MouseEvent) => {
    const r = pic.getBoundingClientRect();
    const um = W / r.width;
    return pieceNear(mine(), map, a0 + (e.clientX - r.left) * um, b1 - (e.clientY - r.top) * um, NEAR * um);
  };
  pic.addEventListener('mousemove', (e) => {
    const k = under(e)?.piece.key ?? '';
    pic.style.cursor = k ? 'pointer' : '';
    if (k === over || busy) return;
    over = k;
    draw();
  });
  pic.addEventListener('mouseleave', () => {
    if (!over || busy) return;
    over = '';
    draw();
  });
  pic.addEventListener('click', (e) => {
    const hit = under(e);
    if (hit) void go(hit.piece.key, hit.at);
  });
  return {
    /** `k`: the piece on screen */
    show(k: string) {
      box.hidden = false;
      if (k === now) return;
      now = k;
      shown = pieces.find((p) => p.key === k)?.series ?? series[0] ?? '';
      draw();
    },
    hide: () => void (box.hidden = true),
    remove: () => box.remove(),
  };
}
