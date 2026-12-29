// The history of a shape (issue #451): what made its first draft, and each edit since, with who made it, when and of what kind. It is
// kept as records of records.ts, in the shape's `properties.records` beside its comments. A record writes down only what the edit would
// otherwise lose: the shape's own `author`, `created` and `prov` stay, and no record repeats them.
//   shape.outline, shape.class                 { from }: the provenance record that the edit replaced, written out
//   shape.name, shape.color                    nothing more
//   shape.join, shape.split, shape.delete      { of, author, created, from }: what the old shape had
// The records of a shape that is no longer in a document stay in the document's own `records` (label schema 1.5.0), with its
// `shape.delete`. The page has no tool that joins or splits shapes yet; their records are read and kept like the others.
// Nothing here decides how much a shape counts: whoever trains or makes a benchmark chooses from the history (docs/labels/QA.md).
import type { ShapeLabel } from './trace.js';
import { inTime, joinRecs, newId, NO_NAME, timeAfter, type Rec } from './records.js';

export const HISTORY_KINDS = [
  'shape.outline',
  'shape.class',
  'shape.name',
  'shape.color',
  'shape.join',
  'shape.split',
  'shape.delete',
] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];
const HISTORY_SET: ReadonlySet<string> = new Set(HISTORY_KINDS);
export const isHistory = (r: Rec): boolean => HISTORY_SET.has(r.kind);

/** who or what made voxels, and when: the fields of a provenance record that say it */
export interface Made {
  source: string;
  annotator?: string;
  tool?: string;
  tool_version?: string;
  date?: string;
}
const MADE_FIELDS = ['annotator', 'tool', 'tool_version', 'date'] as const;
const isMadeObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** at most `n` characters, never half of one: a record with half a character is not read (records.ts isText) */
const cut = (s: string, n: number): string =>
  Array.from(s)
    .slice(0, n)
    .join('')
    .replace(/\p{Cs}/gu, '');
/**
 * A provenance record written out, as `from` keeps it: not its id, which a merge numbers again; null when it is not one. After a merge
 * (allineate.merge) a person's record names the key of the input, and the name it had is in `params.identity.annotator`: that one is taken
 */
export function madeOf(p: unknown): Made | null {
  if (!isMadeObj(p) || typeof p.source !== 'string' || !p.source) return null;
  const out: Made = { source: cut(p.source, 40) };
  for (const k of MADE_FIELDS) if (typeof p[k] === 'string' && p[k]) out[k] = cut(p[k] as string, 200);
  const was = isMadeObj(p.params) && isMadeObj(p.params.identity) ? p.params.identity.annotator : undefined;
  if (p.source === 'human' && typeof was === 'string' && was) out.annotator = cut(was, 200);
  return out;
}

/** what an edit records beside its kind */
export interface HistoryEdit {
  shape: string;
  by: string;
  kind: HistoryKind;
  /** shape.outline and shape.class: what made the voxels that the edit replaces */
  from?: Made | null;
  /** shape.join, shape.split and shape.delete: the old shape */
  of?: { id: string; author?: string; created?: string; from?: Made | null };
  /** shape.delete and shape.class: the label and number that the shape had, so that the number is not given again (numbers.ts) */
  had?: { label: ShapeLabel; number?: number };
}
/**
 * The records of a shape after an edit. `fresh`: the ids of the records written on this page since the file was opened. One kind of edit
 * by one person is one record there: the first, with what it replaced. Gives back the list, and the id of a new record (null: none)
 */
export function edited(
  list: readonly Rec[],
  e: HistoryEdit,
  fresh: ReadonlySet<string>,
  now: number = Date.now(),
): { records: Rec[]; id: string | null } {
  if (e.kind !== 'shape.delete' && list.some((r) => fresh.has(r.id) && r.kind === e.kind && r.by === e.by))
    return { records: [...list], id: null };
  const r: Rec = { id: newId(), shape: e.shape, by: e.by || NO_NAME, at: timeAfter(list, now), kind: e.kind };
  if (e.from) r.from = e.from;
  if (e.of) {
    r.of = e.of.id;
    if (e.of.author) r.author = e.of.author;
    if (e.of.created) r.created = e.of.created;
    if (e.of.from) r.from = e.of.from;
  }
  if (e.had?.number) [r.label, r.number] = [{ ...e.had.label }, e.had.number];
  return { records: [...list, r].sort(inTime), id: r.id };
}

/** the records of two copies of a document's own list (shapes that are gone): each once, in the order of time */
export const joinGone = (a: readonly Rec[], b: readonly Rec[]): Rec[] => joinRecs([...a, ...b]);

/** without `name` (or without any name): `by`, and the names of the old shape (`author`, `from.annotator`) */
export function historyWithoutName(list: readonly Rec[], name?: string): Rec[] {
  const off = (v: unknown): boolean => typeof v === 'string' && v !== NO_NAME && (name === undefined || v === name);
  return list.map((r) => {
    if (!off(r.by) && !off(r.author) && !(isMadeObj(r.from) && off(r.from.annotator))) return r;
    const out: Rec = { ...r };
    if (off(r.by)) out.by = NO_NAME;
    if (off(r.author)) out.author = NO_NAME;
    if (isMadeObj(r.from) && off(r.from.annotator)) out.from = { ...r.from, annotator: NO_NAME };
    return out;
  });
}

/** an edit written before records (#254): `properties.edited_by` and `edited`, read as one edit of a kind that is not known */
export interface Earlier {
  by: string;
  at: string;
}

/** what made the first draft: the `from` of the earliest change of the outline or the class, else the shape's own record */
export function firstDraft(list: readonly Rec[], own: Made | null): Made | null {
  const first = [...list].sort(inTime).find((r) => (r.kind === 'shape.outline' || r.kind === 'shape.class') && isMadeObj(r.from));
  return first ? madeOf(first.from) : own;
}

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const countText = (n: number, one: string, many: string): string =>
  `${n < NUMBER_WORDS.length ? NUMBER_WORDS[n] : n} ${n === 1 ? one : many}`;
const madeToolText = (m: Made, name: (s: string) => string): string =>
  m.tool
    ? ` (${[m.tool, m.tool_version]
        .filter((t): t is string => !!t)
        .map((t) => name(t)) // not name(t, index): shownText takes a length
        .join(' ')})`
    : '';
/** "a model (cellpose 3.0.10)", "Ana", "a person": who or what a record names. `name` shows a text of a file (a name, a tool) */
export function madeText(m: Made, name: (s: string) => string = (s) => s): string {
  // code that a person ran in the Run tab (#450): `runProvenance` names it so
  if (m.source === 'pseudo')
    return (m.tool === 'allineate.run' && /^python(@|$)/.test(m.tool_version ?? '') ? 'Python code' : 'a model') + madeToolText(m, name);
  if (m.source === 'program') return 'a program' + madeToolText(m, name);
  if (m.source === 'consensus') return 'a consensus';
  if (m.source === 'human') return m.annotator && m.annotator !== NO_NAME ? name(m.annotator) : 'a person';
  return `a record of kind “${name(m.source)}”`;
}
/**
 * the people (names as stored) who edited the shape: each `by` once; all without a name count as one. A deletion in another file is no
 * edit of this shape: the steps say it (#573)
 */
const historyEditors = (list: readonly Rec[], earlier: Earlier | null): string[] => [
  ...new Set([
    ...(earlier ? [earlier.by || NO_NAME] : []),
    ...list.filter((r) => isHistory(r) && r.kind !== 'shape.delete').map((r) => r.by),
  ]),
];

/**
 * "Drafted by a model, edited by two people.", "Drafted by Ana, edited by Ben.", "It is not known who drafted it." `author`: the shape's
 * own, who drew it; it names a draft by a person before the record does, which can be the name of a later editor (a file of #254, or one
 * saved under another name) or the key of a merge's input
 */
export function historyLine(
  list: readonly Rec[],
  own: Made | null,
  earlier: Earlier | null = null,
  name: (s: string) => string = (s) => s,
  author?: string,
  kept?: Kept,
): string {
  const who = historyEditors(list, earlier);
  const one =
    who.length === 1 ? (who[0] === NO_NAME ? 'a person without a name' : name(who[0]!)) : countText(who.length, 'person', 'people');
  const keeper = kept && (kept.by && kept.by !== NO_NAME ? name(kept.by) : 'a person without a name');
  const edits = [...(keeper ? [`kept by ${keeper}`] : []), ...(who.length ? [`edited by ${one}`] : [])].join(', ');
  const d = firstDraft(list, own);
  if (!d) return edits ? `It is not known who drafted it; it was ${edits}.` : 'It is not known who drafted it.';
  const by = d.source === 'human' && author && author !== NO_NAME ? name(author) : madeText(d, name);
  return `Drafted by ${by}${edits ? `, ${edits}` : ''}.`;
}

const STEP_WHAT: Record<HistoryKind, string> = {
  'shape.outline': 'changed the outline or fill',
  'shape.class': 'changed the label',
  'shape.name': 'changed the name',
  'shape.color': 'changed the color',
  'shape.join': 'joined another shape into it',
  'shape.split': 'split it from another shape',
  'shape.delete': 'deleted it in another file', // a shape that is here: a merge kept it, as the other file had it
};
/** who kept a shape that a model found (#450), and when: the `author` and `created` of the shape, whose record names the model */
export interface Kept {
  by: string;
  at: string;
}
/** one step of the history, as the page lists it */
export interface Step {
  at: string;
  by: string;
  what: string;
}
/** the steps of a shape's history, oldest first: its edits, and an earlier edit of an unknown kind */
export function historySteps(list: readonly Rec[], earlier: Earlier | null = null, kept?: Kept): Step[] {
  const steps = list.filter(isHistory).map((r) => ({ at: r.at, by: r.by, what: STEP_WHAT[r.kind as HistoryKind] }));
  if (earlier) steps.push({ at: earlier.at, by: earlier.by || NO_NAME, what: 'edited it' });
  if (kept) steps.unshift({ at: kept.at, by: kept.by || NO_NAME, what: 'kept what was found' });
  return steps.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}
