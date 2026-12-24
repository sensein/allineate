// View sets (issue #306): which images stand in which view. This is the arrangement of arrangement.ts, as a link and a project file keep
// it under `views`, with what a view shows named by its role ("the YO stain", "all stains") in place of its number in a stack. A role is
// never a layer or a file, so the same set fits the next sample. Used in Explore and Annotate alike. Pure.
import { MAX_VIEWS, readPlace, type Place } from './arrangement.js';

/** What a view can show: `stain:YO`; `stains`: all stains of the sample, laid over each other in colors; `mri`: the MRI of the same brain. */
export type Role = string;
export interface SetView {
  /** one role, or several stains combined in colors; other pictures stand alone */
  show: Role[];
  /** the views do not move together: this one looks here */
  own?: Place;
}
/** `flip`: one view, and one steps through the images; `stains`: every stain, and all of them combined; `mri`: the MRI, and the stains combined */
export type SetId = 'flip' | 'stains' | 'mri';
/** pictures that are no stains */
export type Other = 'mri';
const OTHERS: readonly Other[] = ['mri'];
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
  /** pictures beside the stains */
  others?: readonly Other[];
  /** why another picture is not there */
  missing?: Partial<Record<Other, string>>;
}
export const SET_NAMES: Record<SetId, string> = { flip: 'Flip', stains: 'Stains', mri: 'MRI' };
export const ALL: Role = 'stains';
export const stainRole = (stain: string): Role => `stain:${stain}`;
const stainIn = (role: Role): string | null => (role.startsWith('stain:') ? role.slice(6) : null);

/** The stains a view shows on this sample. */
export const stainsIn = (show: readonly Role[], has: Has): string[] =>
  show.includes(ALL) ? [...has.stains] : has.stains.filter((s) => show.includes(stainRole(s)));
/** The other picture a view shows on this sample. */
export const otherIn = (show: readonly Role[], has: Has): Other | null => has.others?.find((k) => show.includes(k)) ?? null;
const nameOf = (r: Role) => stainIn(r) ?? (r === 'mri' ? 'MRI' : r);
export const sameImages = (a: readonly Role[], b: readonly Role[]): boolean => a.join() === b.join();
/** what a person reads */
export function viewText(show: readonly Role[]): string {
  return show.map((r) => (r === ALL ? 'All stains combined' : nameOf(r))).join(' + ');
}

const set = (id: SetId, shows: Role[][]): ViewSet => ({ set: id, views: shows.map((show) => ({ show })), active: 0 });
/** The sets a sample can fill. `first`: the stain that is on screen now. */
export function defaultSets(has: Has, first?: string): ViewSet[] {
  const n = has.stains.length;
  const others = has.others ?? [];
  if (!n || n + others.length < 2) return [];
  const one = first && has.stains.includes(first) ? first : has.stains[0]!;
  return [
    set('flip', [[stainRole(one)]]),
    ...(n > 1 ? [set('stains', [...has.stains.slice(0, MAX_VIEWS - 1).map((s) => [stainRole(s)]), [ALL]])] : []), // the combined view is always there
    ...(others.length ? [set('mri', [...others.map((k) => [k]), [n > 1 ? ALL : stainRole(one)]])] : []),
  ];
}
/** The image `by` steps further: one stain at a time, then the other pictures; from a combined view the first. */
export function nextImage(has: Has, show: readonly Role[], by: 1 | -1): Role[] {
  const all: Role[] = [...has.stains.map(stainRole), ...(has.others ?? [])];
  const i = show.length === 1 ? all.indexOf(show[0]!) : -1;
  return all.length ? [all[i < 0 ? 0 : (i + by + all.length) % all.length]!] : [...show];
}

const list = (words: string[], last: string) =>
  words.length > 1 ? `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}` : words.join();
/** The set as this sample can show it (null: one view, there is nothing to compare), and what is said when it is not as it was chosen. */
export function fitTo(chosen: ViewSet, has: Has, first?: string): { set: ViewSet | null; note: string } {
  const offered = defaultSets(has, first);
  const own = offered.find((s) => s.set === chosen.set);
  const others = OTHERS.filter((k) => chosen.views.some((v) => v.show.includes(k)));
  if (!own) {
    const why =
      chosen.set === 'mri'
        ? (has.missing?.mri ?? 'The place of this slab in the MRI is not known.')
        : 'This slab has one stain here, so one view is shown.';
    return {
      set: null,
      note: `${why} ${SET_NAMES[chosen.set]} comes back with the next slab that has ${chosen.set === 'mri' ? 'it' : 'more'}.`,
    };
  }
  const layout = chosen.layout ? { layout: chosen.layout } : {};
  const roles = (s: ViewSet) => s.views.map((v) => v.show.join('+')).join();
  if (!chosen.changed && chosen.set === 'stains') {
    const out = has.stains.slice(MAX_VIEWS - 1);
    const note = out.length ? `${list(out, 'and')}: only in the combined view, four views at most.` : '';
    return { set: roles(own) === roles(chosen) ? chosen : { ...own, ...layout }, note };
  }
  if (!chosen.changed && chosen.set === 'mri') return { set: roles(own) === roles(chosen) ? chosen : { ...own, ...layout }, note: '' };
  const there = (r: Role) => r === ALL || has.stains.includes(stainIn(r) ?? '') || !!has.others?.includes(r as Other);
  const missing = [...new Set(chosen.views.flatMap((v) => v.show))].filter((r) => !there(r)).map(nameOf);
  if (!missing.length) return { set: chosen, note: '' };
  const why = others.map((k) => has.missing?.[k]).find(Boolean);
  const no = missing.length === 1 && why ? why : `This slab has no ${list(missing, 'or')}.`;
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
  const id = (['flip', 'stains', 'mri'] as const).find((k) => k === o.set);
  const views = (Array.isArray(o.views) ? o.views : []).slice(0, MAX_VIEWS).flatMap((v): SetView[] => {
    const { show, own } = obj(v);
    const roles = (Array.isArray(show) ? show : []).filter(
      (r): r is Role => typeof r === 'string' && /^(stain:[\w-]{1,24}|stains|mri)$/.test(r),
    );
    const other = OTHERS.find((k) => roles.includes(k));
    const p = readPlace(own);
    return roles.length ? [{ show: other ? [other] : [...new Set(roles)].slice(0, 8), ...(p ? { own: p } : {}) }] : [];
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
