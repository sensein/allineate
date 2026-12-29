// The parts of Annotate's bars that need no other state of the page: the icons, what the line at the upper left says, the planes with
// annotations on the track, and place, scale and zoom at the lower right (docs/design/UI-MODES.md). Built with createElement only.
import { shownText } from '../../../annotate/src/project.js';
import { scaleBar } from '../compare/arrangement.js';
import { h } from './dom.js';
import type { ShapeHistory } from './history-panel.js';

const PATHS: Record<string, readonly string[]> = {
  edit: ['M5 3l12 9-6 1-3 6z'],
  freehand: ['M2 14c1-9 5-11 7-7s-3 9 1 9 5-8 8-8'],
  polygon: ['M10 2l8 6-3 9H5L2 8z'],
  open: ['M2 14c2-8 5-10 8-6s5 5 8-3'],
  shut: ['M4 13c-3-7 6-11 10-8s6 9 0 11-8-1-10-3z'],
  full: ['', 'M4 13c-3-7 6-11 10-8s6 9 0 11-8-1-10-3z'],
  eye: ['M1 10c4-7 14-7 18 0-4 7-14 7-18 0z', '', 'M10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
  eyeoff: ['M1 10c4-7 14-7 18 0-4 7-14 7-18 0z', '', 'M10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M3 17L17 3'],
  bub: ['M3 4h14v9.5H9.5L5.5 17v-3.5H3z'],
  ok: ['M3.5 10.5l4 4 9-9'],
  run: ['M6 3.5l10 6.5-10 6.5z'],
  sliders: ['M2 4.5h16M2 10h16M2 15.5h16', 'M13 2.3a2.2 2.2 0 1 0 .01 0zM7 7.8a2.2 2.2 0 1 0 .01 0zM12 13.3a2.2 2.2 0 1 0 .01 0z'],
  trash: ['M3 5.5h14M7.5 5.5V3h5v2.5M5 5.5l.8 11.5h8.4L15 5.5M8.3 8.5v5.5M11.7 8.5v5.5'],
  // fewer points, and one point less
  simplify: ['M3 14.5L9.5 5l7.5 8', 'M3 12.5a2 2 0 1 0 .01 0zM9.5 3a2 2 0 1 0 .01 0zM17 11a2 2 0 1 0 .01 0z'],
  point: ['M2 17l8-7 8 7M7.5 2.5l5 5M12.5 2.5l-5 5', 'M10 8a2.2 2.2 0 1 0 .01 0z'],
  // many small objects
  dots: [
    'M5 5.5a1.8 1.8 0 1 0 .01 0zM13.5 4a1.8 1.8 0 1 0 .01 0zM9 10a1.8 1.8 0 1 0 .01 0zM15.5 11.5a1.8 1.8 0 1 0 .01 0zM5 14a1.8 1.8 0 1 0 .01 0z',
  ],
  add: ['M10 4v12M4 10h12'],
  cut: ['M4 10h12'],
  fill: ['M4 13c-3-7 6-11 10-8s6 9 0 11-8-1-10-3z', 'M4 13c-1-2-1-4 0-6l13 5c0 2-1 3-3 4-6 2-8-1-10-3z'],
};
const NS = 'http://www.w3.org/2000/svg';
export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  for (const [i, d] of (PATHS[name] ?? []).entries()) {
    if (!d) continue;
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    if (i === 1) p.setAttribute('class', 'solid');
    svg.append(p);
  }
  return svg;
}

/** a shape as the page's list has it (packages/app/site/trace-ui.js `regions()`) */
export interface Region {
  id: string;
  axis: string;
  /** it is drawn on an image that stands beside the first one (#461): what that is ("photo") */
  on?: string;
  plane: number;
  color: string;
  label: { text: string; source?: string };
  closed?: boolean;
  fill?: boolean;
  hidden: boolean;
  chosen: boolean;
  loaded?: boolean;
  /** what of a shape loaded from a file cannot change, and why (packages/app/site/trace-ui.js `held`); its name and color always can */
  fixed?: string;
  keeps?: ('outline' | 'fill' | 'class' | 'delete')[];
  /** who changed a shape loaded from a file last, as a file older than records says (#254) */
  edited_by?: string;
  /** a shape of a file: its history (#451) */
  history?: ShapeHistory;
  /** subtract: it cuts out of the other shapes */
  mode?: string;
  /** what people said about it: how many comments, and how many threads are open */
  comments?: number;
  open?: number;
  /** still being filled */
  filling?: boolean;
}
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];
export const labelName = (l: { text: string; source?: string }): string => {
  const t = l.source === 'list' ? l.text.replace(/^(layer)_([1-6])$/, (_, w, n) => `${w} ${ROMAN[+n]}`).replace(/_/g, ' ') : l.text;
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** why the fill of a shape cannot be changed, or '' */
export const lockedText = (r: Region): string =>
  r.filling ? 'It is still being filled.' : r.keeps?.includes('fill') ? (r.fixed ?? '') : '';
/** why the outline of a shape cannot be changed, or '' */
export const outlineText = (r: Region): string => (r.keeps?.includes('outline') ? (r.fixed ?? '') : '');
/** what the button for the fill of the selected shape says */
export function fillText(r: Region): string {
  const cut = r.mode === 'subtract';
  if (!r.closed) return cut ? 'Close and cut out' : 'Close and fill';
  return r.fill ? (cut ? 'Remove cut' : 'Remove fill') : cut ? 'Cut out' : 'Fill';
}

export interface ChipState {
  tool: string;
  label: string;
  fill: boolean;
  cut: boolean;
  selected: Region | null;
  /** the name of the selected shape, as the list has it */
  name?: string;
  touch: boolean;
  /** results of software are hidden, for labeling that they cannot steer */
  blind?: boolean;
}
/** the line at the upper left of the image: what the tool is, and what to do with it */
export function chipText(s: ChipState): { title: string; text: string } {
  const said = toolText(s);
  return s.blind ? { ...said, text: `${said.text} Blind: results of software are hidden.` } : said;
}
function toolText(s: ChipState): { title: string; text: string } {
  const short = (name: string) => shownText(name, 40); // a name or label of a file can be long; the line lies over the image
  if (s.tool === 'edit')
    return s.selected
      ? {
          title: `${short(s.name ?? labelName(s.selected.label))} selected`,
          text: outlineText(s.selected) || 'Drag a point. Double-click a point to remove it. Drag the outline to add one.',
        }
      : { title: 'Select', text: 'Click a shape to select it. Drag to move the image.' };
  const how =
    s.tool === 'polygon'
      ? s.fill
        ? 'Click the corners. Enter closes and fills.'
        : 'Click the corners. Enter ends, the first corner closes.'
      : s.fill
        ? 'Drag around a region. It is closed and filled.'
        : 'Drag to draw a line. End where you started to close it.';
  const tap = s.touch
    ? how
        .replace('Click', 'Tap')
        .replace(/Enter (ends|closes and fills), ?/, 'Finish $1, ')
        .replace('Enter', 'Finish')
    : how;
  return {
    title: `${s.tool === 'polygon' ? 'Polygon' : 'Freehand'}: ${short(s.label)}${s.fill && s.cut ? ', cut out' : ''}`,
    text: `${tap} ${s.touch ? 'Two fingers move the image.' : 'Hold Space to move the image.'}`,
  };
}

export interface Mark {
  plane: number;
  /** along the track, 0 to 100 */
  at: number;
  colors: string[];
  n: number;
}
/** the planes of an axis that have annotations; planes that would lie on each other on the track are one mark */
export function planeMarks(regions: readonly Region[], axis: string, lo: number, hi: number): Mark[] {
  const marks = new Map<number, Mark>();
  for (const r of regions) {
    if (r.on || r.axis !== axis || r.plane < lo || r.plane > hi) continue;
    const at = hi > lo ? (100 * (r.plane - lo)) / (hi - lo) : 0;
    const k = Math.round(at * 2);
    const m = marks.get(k);
    if (!m) marks.set(k, { plane: r.plane, at, colors: [r.color], n: 1 });
    else {
      m.n++;
      if (!m.colors.includes(r.color) && m.colors.length < 5) m.colors.push(r.color);
    }
  }
  return [...marks.values()].sort((a, b) => a.plane - b.plane);
}
export function drawMarks(into: HTMLElement, marks: readonly Mark[], axis: string, go: (plane: number) => void): void {
  const key = JSON.stringify([axis, marks]);
  if (into.dataset.key === key) return;
  into.dataset.key = key;
  into.replaceChildren(
    ...marks.map((m) => {
      const what = `Plane ${axis} ${m.plane}: ${m.n} annotation${m.n === 1 ? '' : 's'}`;
      const b = h('button', { type: 'button', title: what, 'aria-label': what, tabIndex: -1, onclick: () => go(m.plane) });
      b.style.left = `${m.at}%`;
      const part = 100 / m.colors.length;
      b.style.background = `linear-gradient(${m.colors.map((c, i) => `${c} ${i * part}% ${(i + 1) * part}%`).join()})`;
      return b;
    }),
  );
}

/** how far from a mark a finger may tap, in px: 44 px wide in all, as every button there */
export const MARK_REACH = 22;
/** The mark that a tap on the track means: the nearest one in reach. Tapping again goes on to the next one in reach, so that marks which lie
 *  close together can all be opened. x: px from the left end; width: of the track, px; from: the plane before the tap */
export function markAt(marks: readonly Mark[], x: number, width: number, from: number, reach = MARK_REACH): Mark | null {
  const far = (m: Mark) => Math.abs((m.at / 100) * width - x);
  const near = marks.filter((m) => far(m) <= reach);
  const k = near.findIndex((m) => m.plane === from);
  if (k >= 0) return near[(k + 1) % near.length]!;
  return near.reduce<Mark | null>((best, m) => (!best || far(m) < far(best) ? m : best), null);
}

/** the parts of the viewer that place, scale and zoom need; all may be missing while it starts */
export interface ZoomViewer {
  mouseState?: { active?: boolean; position?: ArrayLike<number> };
  navigationState?: {
    zoomFactor?: { value: number };
    displayDimensionRenderInfo?: { value: { canonicalVoxelPhysicalSize?: number; displayDimensionUnits?: readonly string[] } };
  };
  display?: { panels: Iterable<{ element?: HTMLElement; sliceView?: unknown }> };
}
/** micrometers of one screen pixel in the views across the volume; null when the image gives no size */
export function umPerPixel(v: ZoomViewer | null): number | null {
  const n = v?.navigationState;
  const info = n?.displayDimensionRenderInfo?.value;
  const zoom = n?.zoomFactor?.value;
  if (!info?.canonicalVoxelPhysicalSize || !zoom || info.displayDimensionUnits?.[0] !== 'm') return null;
  return zoom * info.canonicalVoxelPhysicalSize * 1e6;
}
export function drawScale(bar: HTMLElement, um: number | null): void {
  bar.hidden = um === null;
  if (um === null) return;
  const s = scaleBar(um, 110);
  bar.style.width = `${s.px}px`;
  if (bar.textContent !== s.text) bar.textContent = s.text;
}
export function zoomBy(v: ZoomViewer | null, by: number): void {
  const z = v?.navigationState?.zoomFactor;
  if (z && Number.isFinite(z.value)) z.value *= by;
}
const thousands = (n: number) => Math.floor(n).toLocaleString('en-US');
/** the place under the pointer, else the middle of the view */
export function placeText(names: readonly string[], at: ArrayLike<number>): string {
  return names
    .map((n, i) => [n, at[i]] as const)
    .filter(([n, x]) => (n === 'x' || n === 'y') && x !== undefined && Number.isFinite(x))
    .map(([n, x]) => `${n} ${thousands(x!)}`)
    .join('  ');
}
