// View sets (issue #306): which images stand in which view. This is the arrangement of arrangement.ts, as a link and a project file keep
// it under `views`, with what a view shows named by its role ("the YO stain", "all stains") in place of its number in a stack. A role is
// never a layer or a file, so the same set fits the next sample. Used in Explore and Annotate alike. Pure.
import { MAX_VIEWS, readPlace, type Place } from './arrangement.js';

/** What a view can show: `stain:YO`; `stains`: all stains of the sample, laid over each other in colors. */
export type Role = string;
export interface SetView {
  /** one role, or several stains combined in colors */
  show: Role[];
  /** the views do not move together: this one looks here */
  own?: Place;
}
/** `flip`: one view, and one steps through the images; `stains`: every stain, and all of them combined */
export type SetId = 'flip' | 'stains';
export type SetLayout = 'auto' | 'row' | 'column' | 'single';
export interface ViewSet {
  set: SetId;
  views: SetView[];
  active: number;
  /** left out: automatic, the grid that draws the images largest */
  layout?: Exclude<SetLayout, 'auto'>;
  /** a person changed what the views show: the set is not made new for the next sample */
  changed?: true;
}
/** What a sample has. */
export interface Has {
  /** in the order in which they are shown */
  stains: readonly string[];
}
export const SET_NAMES: Record<SetId, string> = { flip: 'Flip', stains: 'Stains' };
export const ALL: Role = 'stains';
export const stainRole = (stain: string): Role => `stain:${stain}`;
const stainIn = (role: Role): string | null => (role.startsWith('stain:') ? role.slice(6) : null);

/** The stains a view shows on this sample. */
export const stainsIn = (show: readonly Role[], has: Has): string[] =>
  show.includes(ALL) ? [...has.stains] : has.stains.filter((s) => show.includes(stainRole(s)));
export const sameImages = (a: readonly Role[], b: readonly Role[]): boolean => a.join() === b.join();
/** what a person reads */
export function viewText(show: readonly Role[]): string {
  return show.map((r) => (r === ALL ? 'All stains combined' : (stainIn(r) ?? r))).join(' + ');
}

const set = (id: SetId, shows: Role[][]): ViewSet => ({ set: id, views: shows.map((show) => ({ show })), active: 0 });
/** The sets a sample can fill. `first`: the stain that is on screen now. */
export function defaultSets(has: Has, first?: string): ViewSet[] {
  if (has.stains.length < 2) return [];
  const one = first && has.stains.includes(first) ? first : has.stains[0]!;
  return [
    set('flip', [[stainRole(one)]]),
    set('stains', [...has.stains.slice(0, MAX_VIEWS - 1).map((s) => [stainRole(s)]), [ALL]]), // the combined view is always there
  ];
}
/** The image `by` steps further, one stain at a time; from a combined view the first. */
export function nextImage(has: Has, show: readonly Role[], by: 1 | -1): Role[] {
  const n = has.stains.length;
  const i = show.length === 1 ? has.stains.findIndex((s) => stainRole(s) === show[0]) : -1;
  return n ? [stainRole(has.stains[i < 0 ? 0 : (i + by + n) % n]!)] : [...show];
}

const list = (words: string[], last: string) =>
  words.length > 1 ? `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}` : words.join();
/** The set as this sample can show it (null: one view, there is nothing to compare), and what is said when it is not as it was chosen. */
export function fitTo(chosen: ViewSet, has: Has, first?: string): { set: ViewSet | null; note: string } {
  const offered = defaultSets(has, first);
  const own = offered.find((s) => s.set === chosen.set);
  if (!own)
    return {
      set: null,
      note: `This slab has one stain here, so one view is shown. ${SET_NAMES[chosen.set]} comes back with the next slab that has more.`,
    };
  const layout = chosen.layout ? { layout: chosen.layout } : {};
  const roles = (s: ViewSet) => s.views.map((v) => v.show.join('+')).join();
  if (!chosen.changed && chosen.set === 'stains') {
    const out = has.stains.slice(MAX_VIEWS - 1);
    const note = out.length ? `${list(out, 'and')}: only in the combined view, four views at most.` : '';
    return { set: roles(own) === roles(chosen) ? chosen : { ...own, ...layout }, note };
  }
  const there = (r: Role) => r === ALL || has.stains.includes(stainIn(r) ?? '');
  const missing = [...new Set(chosen.views.flatMap((v) => v.show))].filter((r) => !there(r)).map((r) => stainIn(r) ?? r);
  if (!missing.length) return { set: chosen, note: '' };
  const no = `This slab has no ${list(missing, 'or')}.`;
  const views = chosen.views.map((v) => ({ ...v, show: v.show.filter(there) })).filter((v) => v.show.length);
  if (!views.length) return { set: { ...own, ...layout }, note: `${no} ${viewText(own.views[0]!.show)} is shown.` };
  return {
    set: { ...chosen, views, active: Math.min(chosen.active, views.length - 1) },
    note: `${no} The views stay as chosen for the next one.`,
  };
}

/** Rows and columns that draw `n` images of this shape (width / height) largest, and how wide each image is then. */
export function bestGrid(n: number, width: number, height: number, shape: number, layout: SetLayout = 'auto', head = 0) {
  const of = (columns: number, rows: number) => ({ columns, rows, width: Math.min(width / columns, (height / rows - head) * shape) });
  if (layout === 'row') return of(n, 1);
  if (layout === 'column') return of(1, n);
  let best = of(1, n);
  for (let c = 2; c <= n; c++) {
    const g = of(c, Math.ceil(n / c));
    if (g.width > best.width + 1) best = g;
  }
  return best;
}

const obj = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
/** A set from a link or a project file; null when it is not one (an arrangement of a stack, say). */
export function readViewSet(x: unknown): ViewSet | null {
  const o = obj(x);
  const id = (['flip', 'stains'] as const).find((k) => k === o.set);
  const views = (Array.isArray(o.views) ? o.views : []).slice(0, MAX_VIEWS).flatMap((v): SetView[] => {
    const { show, own } = obj(v);
    const roles = (Array.isArray(show) ? show : []).filter(
      (r): r is Role => typeof r === 'string' && /^(stain:[\w-]{1,24}|stains)$/.test(r),
    );
    const p = readPlace(own);
    return roles.length ? [{ show: [...new Set(roles)].slice(0, 8), ...(p ? { own: p } : {}) }] : [];
  });
  if (!id || !views.length) return null;
  const active = Number.isInteger(o.active) && (o.active as number) >= 0 && (o.active as number) < views.length ? (o.active as number) : 0;
  const layout = (['row', 'column', 'single'] as const).find((k) => k === o.layout);
  return {
    set: id,
    views,
    active,
    ...(layout ? { layout } : {}),
    ...(o.changed === true || (id === 'flip' && views.length > 1) ? { changed: true } : {}),
  };
}
