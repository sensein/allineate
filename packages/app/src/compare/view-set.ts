// View sets (issue #306): which images stand in which view. This is the arrangement of arrangement.ts, as a link and a project file keep
// it under `views`, with what a view shows named by its role ("the YO stain", "all stains") in place of its number in a stack. A role is
// never a layer or a file, so the same set fits the next sample. Used in Explore and Annotate alike. Pure.
import { PART_OF_VIEW } from '../../../core/src/layers.js';
import { MAX_VIEWS, readPlace, type Place } from './arrangement.js';
import { readLooks, type Looks } from './picture-look.js';

/**
 * What a view can show: `stain:YO`; `stains`: all stains of the sample, laid over each other in colors; `mri`: the MRI of the same
 * brain, or the reference that the piece has a place in (Has.reference); `photo`: that of the section;
 * `next` and `before`: the samples beside this one in the list; `slab:MITU01/91/YO`: that sample, whichever one is on screen.
 */
export type Role = string;
export interface SetView {
  /** one role, or several stains combined in colors; other pictures stand alone */
  show: Role[];
  /** what is drawn over it: `labels` (what was drawn by hand) and `result:<name of its layer>`; left out: all of it */
  over?: string[];
  /** the views do not move together: this one looks here */
  own?: Place;
  /**
   * how a stain is drawn that is alone in it. True: as beside others, because the person came from such a view; false: gray, as links from
   * before #549 have it; left out: in the color that was given to it, or gray
   */
  color?: boolean;
}
/**
 * `flip`: one view, and one steps through the images; `stains`: every stain, and all of them combined; `mri`: the MRI, the photo, and
 * the stains combined; `samples`: this sample and the next one; `results`: labels and what each model found, over the same image
 */
export type SetId = 'flip' | 'stains' | 'mri' | 'samples' | 'results';
/** pictures that are no stains */
export type Other = 'mri' | 'photo';
export type SetLayout = 'auto' | 'row' | 'column' | 'single';
export interface ViewSet {
  set: SetId;
  views: SetView[];
  active: number;
  /** left out: automatic, the grid that draws the images largest */
  layout?: Exclude<SetLayout, 'auto'>;
  /** a person changed what the views show: the set is not made new for the next sample */
  changed?: true;
  /** how a person set the pictures beside the stains; left out: as they open */
  looks?: Looks;
}
/** What a sample has. */
export interface Has {
  /** in the order in which they are shown */
  stains: readonly string[];
  /** pictures beside the stains */
  others?: readonly Other[];
  /** what the picture `mri` is called here, when it is not the MRI of the same brain: `Template` */
  reference?: string;
  /** what a sample is called here, when it is not a slab: `section` */
  piece?: string;
  /** why another picture is not there */
  missing?: Partial<Record<Role, string>>;
  /** other samples that a view can show */
  near?: readonly Role[];
  /** something was drawn by hand */
  labels?: boolean;
  /** layers of model and Python results */
  results?: readonly string[];
}
export const SET_NAMES: Record<SetId, string> = { flip: 'Flip', stains: 'Stains', mri: 'MRI', samples: 'Samples', results: 'Results' };
/** the name of a set on this sample: the MRI and the photo are there or not */
export function setName(id: SetId, has?: Has | null): string {
  const photo = has?.others?.includes('photo');
  if (id === 'mri' && has?.reference && has.others?.includes('mri')) return has.reference;
  return id === 'mri' && photo ? (has!.others!.includes('mri') ? 'MRI and photo' : 'Photo') : SET_NAMES[id];
}
export const LABELS = 'labels';
/** a result as a view names it: the same whether its run covered the whole view or a part, so the next run stays in its view (#421) */
export const resultOver = (layer: string): string =>
  `result:${layer.endsWith(PART_OF_VIEW) ? layer.slice(0, -PART_OF_VIEW.length) : layer}`;
/** another sample, which has its own place and its own labels */
export const isNear = (role: Role): boolean => role === 'next' || role === 'before' || role.startsWith('slab:');
export const ALL: Role = 'stains';
export const stainRole = (stain: string): Role => `stain:${stain}`;
const stainIn = (role: Role): string | null => (role.startsWith('stain:') ? role.slice(6) : null);

/** The stains a view shows on this sample. */
export const stainsIn = (show: readonly Role[], has: Has): string[] =>
  show.includes(ALL) ? [...has.stains] : has.stains.filter((s) => show.includes(stainRole(s)));
/** The picture that is no stain of this sample, which a view shows alone. */
export const otherIn = (show: readonly Role[], has: Has): Role | null =>
  [...(has.others ?? []), ...(has.near ?? [])].find((k) => show.includes(k)) ?? null;
const NAMES: Record<Role, string> = { mri: 'MRI', photo: 'photo', next: 'the next sample', before: 'the sample before' };
const nameOf = (r: Role) => stainIn(r) ?? NAMES[r] ?? (isNear(r) ? r.slice(5).split('/').join(' ') : r);
export const sameImages = (a: readonly Role[], b: readonly Role[]): boolean => a.join() === b.join();
/** what a person reads */
export function viewText(show: readonly Role[]): string {
  return show.map((r) => (r === ALL ? 'All stains combined' : nameOf(r))).join(' + ');
}

const isStain = (show: readonly Role[]) => show.length === 1 && stainIn(show[0]!) !== null;
/** The set with each stain that is alone in a view drawn as beside others. */
export const inColors = (s: ViewSet): ViewSet => ({ ...s, views: s.views.map((v) => (isStain(v.show) ? { ...v, color: true } : v)) });
/** ... if `from` has it so */
const colorsAs = (s: ViewSet, from: ViewSet): ViewSet => (from.views.some((v) => v.color) ? inColors(s) : s);

const set = (id: SetId, shows: Role[][]): ViewSet => ({ set: id, views: shows.map((show) => ({ show })), active: 0 });
/** The sets a sample can fill. `first`: the stain that is on screen now. */
export function defaultSets(has: Has, first?: string): ViewSet[] {
  const n = has.stains.length;
  const others = has.others ?? [];
  if (!n) return [];
  const one = first && has.stains.includes(first) ? first : has.stains[0]!;
  const near = has.near?.[0];
  const results = has.results ?? [];
  // each result over the image; beside the labels, or beside the image alone when there is one result and no labels
  const over = [...(has.labels ? [[LABELS]] : results.length === 1 ? [[]] : []), ...results.map((r) => [resultOver(r)])].slice(
    0,
    MAX_VIEWS,
  );
  return [
    ...(n + others.length > 1 ? [set('flip', [[stainRole(one)]])] : []),
    ...(n > 1 ? [set('stains', [...has.stains.slice(0, MAX_VIEWS - 1).map((s) => [stainRole(s)]), [ALL]])] : []), // the combined view is always there
    ...(others.length ? [set('mri', [...others.map((k) => [k]), [n > 1 ? ALL : stainRole(one)]])] : []),
    ...(near ? [set('samples', [[stainRole(one)], [near]])] : []),
    ...(results.length ? [{ ...set('results', []), views: over.map((o) => ({ show: [stainRole(one)], over: o })) }] : []),
  ];
}
/** What each view shows and draws, to tell whether two sets are the same. */
const roles = (s: ViewSet) => s.views.map((v) => [v.show.join('+'), ...(v.over ?? [])].join('|')).join();
/** Results, made again when labels or a result came or went; null: it is right as it is, or a person changed it. */
export function resultsAgain(now: ViewSet, has: Has, first?: string): ViewSet | null {
  if (now.set !== 'results' || now.changed) return null;
  const found = defaultSets(has, first).find((s) => s.set === 'results');
  if (!found || roles(found) === roles(now)) return null;
  const next = colorsAs(found, now);
  const key = (v?: SetView) => v?.over?.join();
  const active = next.views.findIndex((v) => key(v) === key(now.views[now.active]));
  return {
    ...next,
    active: Math.max(0, active),
    ...(now.layout ? { layout: now.layout } : {}),
    ...(now.looks ? { looks: now.looks } : {}),
  };
}
/** The image `by` steps further: one stain at a time, then the other pictures; from a combined view the first. */
export function nextImage(has: Has, show: readonly Role[], by: 1 | -1): Role[] {
  const all: Role[] = [...has.stains.map(stainRole), ...(has.others ?? [])];
  const i = show.length === 1 ? all.indexOf(show[0]!) : -1;
  return all.length ? [all[i < 0 ? 0 : (i + by + all.length) % all.length]!] : [...show];
}

/** why this slab has neither the MRI nor the photo; empty: it has one, or nothing is known */
export const noPicture = (has: Has | null) =>
  has?.others?.length ? '' : [has?.missing?.mri, has?.missing?.photo].filter(Boolean).join(' ');

const list = (words: string[], last: string) =>
  words.length > 1 ? `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}` : words.join();
/** The set as this sample can show it (null: one view, there is nothing to compare), and what is said when it is not as it was chosen. */
export function fitTo(chosen: ViewSet, has: Has, first?: string): { set: ViewSet | null; note: string } {
  const offered = defaultSets(has, first);
  const own = offered.find((s) => s.set === chosen.set);
  const asked = [...new Set(chosen.views.flatMap((v) => v.show))];
  const reason = asked.map((r) => has.missing?.[r]).find(Boolean);
  // a sample that a person or a link chose, which is not there: the next slab does not bring it
  if (!own && chosen.set === 'samples' && chosen.changed && reason && !asked.some((r) => has.near?.includes(r)))
    return { set: null, note: reason };
  if (!own && !(chosen.changed && chosen.views.some((v) => v.show.some((r) => has.near?.includes(r))))) {
    const [why, what] = {
      mri: [noPicture(has) || 'The place of this slab in the MRI is not known.', 'one of them'],
      samples: [has.missing?.next ?? 'There is no other sample in the list.', 'one beside it'],
      results: ['There is no model result on this image.', 'one'],
      flip: ['This slab has one stain here, so one view is shown.', 'more'],
      stains: ['This slab has one stain here, so one view is shown.', 'more'],
    }[chosen.set];
    return {
      set: null,
      note: `${why} ${chosen.set === 'mri' ? 'The set' : SET_NAMES[chosen.set]} comes back with the next ${has.piece ?? 'slab'} that has ${what}.`,
    };
  }
  const layout = { ...(chosen.layout ? { layout: chosen.layout } : {}), ...(chosen.looks ? { looks: chosen.looks } : {}) }; // what stays
  const fresh = own && (roles(own) === roles(chosen) ? chosen : { ...colorsAs(own, chosen), ...layout });
  if (fresh && !chosen.changed && chosen.set === 'stains') {
    const out = has.stains.slice(MAX_VIEWS - 1);
    const note = out.length ? `${list(out, 'and')}: only in the combined view, four views at most.` : '';
    return { set: fresh, note };
  }
  if (fresh && !chosen.changed && chosen.set !== 'flip')
    return { set: fresh, note: { samples: has.missing?.next, mri: has.missing?.mri ?? has.missing?.photo }[chosen.set as string] ?? '' };
  const there = (r: Role) =>
    r === ALL || has.stains.includes(stainIn(r) ?? '') || !!(has.others as Role[])?.includes(r) || !!has.near?.includes(r);
  const missing = asked.filter((r) => !there(r));
  if (!missing.length) return { set: chosen, note: '' };
  const why = missing.map((k) => has.missing?.[k]).find(Boolean);
  const no = missing.length === 1 && why ? why : `This slab has no ${list(missing.map(nameOf), 'or')}.`;
  const views = chosen.views.map((v) => ({ ...v, show: v.show.filter(there) })).filter((v) => v.show.length);
  if (!views.length) {
    const alone = own ?? set('flip', [[stainRole(first && has.stains.includes(first) ? first : has.stains[0]!)]]);
    return { set: { ...colorsAs(alone, chosen), ...layout }, note: `${no} ${viewText(alone.views[0]!.show)} is shown.` };
  }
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
const ROLE = /^(stain:[\w-]{1,24}|stains|mri|photo|next|before|slab:[\w-]{1,40}\/[\w-]{1,60}\/[\w-]{1,24})$/;
/** A set from a link or a project file (`v: 2`; one without it is from before #549); null when it is not one (an arrangement of a stack, say). */
export function readViewSet(x: unknown): ViewSet | null {
  const o = obj(x);
  const id = (Object.keys(SET_NAMES) as SetId[]).find((k) => k === o.set);
  const views = (Array.isArray(o.views) ? o.views : []).slice(0, MAX_VIEWS).flatMap((v): SetView[] => {
    const { show, own, over, color } = obj(v);
    const roles = (Array.isArray(show) ? show : []).filter((r): r is Role => typeof r === 'string' && ROLE.test(r));
    const other = roles.find((r) => !stainIn(r) && r !== ALL);
    const p = readPlace(own);
    const drawn = Array.isArray(over)
      ? over.filter((s): s is string => typeof s === 'string' && /^(labels|result:.{1,200})$/.test(s))
      : null;
    if (!roles.length) return [];
    return [
      {
        show: other ? [other] : [...new Set(roles)].slice(0, 8),
        ...(drawn ? { over: [...new Set(drawn)].slice(0, 16) } : {}),
        ...(p ? { own: p } : {}),
        ...(typeof color === 'boolean' ? { color } : o.v !== 2 && isStain(roles) ? { color: false } : {}),
      },
    ];
  });
  if (!id || !views.length) return null;
  const active = Number.isInteger(o.active) && (o.active as number) >= 0 && (o.active as number) < views.length ? (o.active as number) : 0;
  const layout = (['row', 'column', 'single'] as const).find((k) => k === o.layout);
  const looks = readLooks(o.looks);
  return {
    set: id,
    views,
    active,
    ...(layout ? { layout } : {}),
    ...(looks ? { looks } : {}),
    ...(o.changed === true || (id === 'flip' && views.length > 1) ? { changed: true } : {}),
  };
}
