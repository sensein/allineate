// Comments on a shape, with one level of replies (issue #462), kept as the records of records.ts:
//   comment.add     { text, to? }   its id is the id of the comment; `to`: the comment that it answers
//   comment.edit    { of, text }    the last one counts
//   comment.delete  { of, own? }    always wins, whatever the times. `own`: by the writer of the comment. Then no text of it stays, here or in any copy
//                                   that takes this in, and `takeIn` lets no file bring one back
//   thread.resolve, thread.open     { of }: the first comment of the thread; the last one counts
//   comment.was     { of, text }    a text that a file replaced or deleted here (takeIn): the record of that text, under its own id, name and time
// A list keeps only what still stands: a text that was edited or deleted goes, and of several edits the last one stays. That follows from
// the records alone, so it does not depend on the order in which copies are joined. Kinds that are not known here stay as they are.
import { inTime, isId, isRec, isText, joinRecs, newId, NO_NAME, timeAfter, type Rec } from './records.js';
export { NO_NAME, type Rec } from './records.js';
export * from './history.js'; // the history of a shape (#451): its records sit beside the comments
export * from './same.js'; // one shape in several files (#469): its copies hold the same records

export const COMMENT_LIMITS = {
  /** characters of one text */
  text: 4000,
  /** comments on one shape, replies and deleted ones included */
  shape: 200,
  file: 20_000,
  /** records of other kinds on one shape */
  others: 1000,
} as const;
type Limits = { readonly [K in keyof typeof COMMENT_LIMITS]: number };

const WAS = 'comment.was'; // it stays like the kinds that are not known here
const KINDS = new Set(['comment.add', 'comment.edit', 'comment.delete', 'thread.resolve', 'thread.open']);
/** the rules of each kind; a text that no longer stands is missing */
function isKnown(r: Rec, max: number): boolean {
  if (r.kind === WAS) return isId(r.of) && isText(r.text, max);
  if (!KINDS.has(r.kind)) return true;
  if (r.kind === 'comment.add') return (r.text === undefined || isText(r.text, max)) && (r.to === undefined || isId(r.to));
  if (r.kind === 'comment.delete' && r.own !== undefined && r.own !== true) return false;
  return isId(r.of) && (r.kind !== 'comment.edit' || isText(r.text, max));
}

interface Said {
  add: Rec;
  edit?: Rec;
  gone?: Rec;
  state?: Rec;
}
/** each record once. One about a comment is the same only when it is about the same one, and where the last one counts, of the same time */
const once = (list: readonly Rec[]): Rec[] =>
  silent(
    joinRecs(list, (r) =>
      r.kind === WAS
        ? `${r.of as string} ${r.text as string}`
        : !KINDS.has(r.kind) || r.kind === 'comment.add'
          ? ''
          : `${r.of as string} ${r.kind === 'comment.delete' ? '' : r.at}`,
    ),
  );
const later = (a: Rec | undefined, b: Rec): Rec => (!a || inTime(a, b) < 0 ? b : a);
/** the writer of the comment deleted it. Names are not checked, but a deletion under another name is not the writer's, whatever it says */
const byWriter = (add: Rec, r: Rec): boolean => r.own === true && (r.by === add.by || r.by === NO_NAME || add.by === NO_NAME);
/** the deletion that counts: the writer's goes before that of somebody else, then the earlier one */
function deletion(add: Rec, a: Rec | undefined, b: Rec): Rec {
  if (!a) return b;
  const [x, y] = [byWriter(add, a), byWriter(add, b)];
  return x === y ? (inTime(b, a) < 0 ? b : a) : y ? b : a;
}
const wiped = (c: Said | undefined): boolean => !!c?.gone && byWriter(c.add, c.gone);
/** without the earlier texts of comments that their writers deleted */
function silent(list: readonly Rec[]): Rec[] {
  const said = byComment(list);
  return list.filter((r) => r.kind !== WAS || !wiped(said.get(r.of as string)));
}
/** what stands of each comment. A record about a comment that is not there is left out */
function byComment(list: readonly Rec[]): Map<string, Said> {
  const all = new Map<string, Said>();
  for (const add of list) if (add.kind === 'comment.add') all.set(add.id, { add });
  for (const r of list) {
    const c = KINDS.has(r.kind) && r.kind !== 'comment.add' && all.get(r.of as string);
    if (!c) continue;
    if (r.kind === 'comment.edit') c.edit = later(c.edit, r);
    else if (r.kind === 'comment.delete') c.gone = deletion(c.add, c.gone, r);
    else c.state = later(c.state, r);
  }
  return all;
}
/**
 * The list that is kept: what stands, the earliest comments up to the limit, in the order of time. One case depends on the order of joining:
 * a file in which somebody changed the time of a comment by hand, on a shape with more comments than the limit. An edit or a deletion of
 * that comment can then be lost
 */
function standing(list: readonly Rec[], lim: Limits): Rec[] {
  const out: Rec[] = [];
  const said = [...byComment(list).values()].sort((a, b) => inTime(a.add, b.add)).slice(0, lim.shape);
  for (const { add, edit, gone, state } of said) {
    if (gone) out.push(without(add, 'text'));
    else if (edit) out.push(without(add, 'text'), edit);
    else out.push(add);
    if (gone) out.push(gone);
    if (state) out.push(state);
  }
  return [...out, ...list.filter((r) => !KINDS.has(r.kind)).slice(0, lim.others)].sort(inTime);
}
function without(r: Rec, key: string): Rec {
  const rest = { ...r };
  delete rest[key];
  return rest;
}

/**
 * The records of one shape as a file has them, cleaned: what breaks a rule or is over the limit is left out. It looks at this list alone, so
 * every computer keeps the same, and lists cleaned this way can be joined in any order. `leftOut`: how many records went, beyond those that no longer stand
 */
export function readRecords(v: unknown, lim: Limits = COMMENT_LIMITS): { records: Rec[]; leftOut: number } {
  if (v === undefined) return { records: [], leftOut: 0 };
  if (!Array.isArray(v)) return { records: [], leftOut: 1 };
  const good = v.filter((r): r is Rec => isRec(r) && isKnown(r, lim.text));
  const list = once(good);
  const said = byComment(list);
  // a comment without a text that nothing took away is not one
  const fine = list.filter((r) => {
    const c = r.kind === 'comment.add' ? said.get(r.id)! : KINDS.has(r.kind) ? said.get(r.of as string) : null;
    return c === null || (!!c && (c.add.text !== undefined || !!c.edit || !!c.gone));
  });
  const records = standing(fine, lim);
  const over = Math.max(0, fine.filter((r) => r.kind === 'comment.add').length - lim.shape);
  const others = Math.max(0, fine.filter((r) => !KINDS.has(r.kind)).length - lim.others);
  return { records, leftOut: v.length - good.length + (list.length - fine.length) + over + others };
}
/** the records of two copies of a shape. Both were read with `readRecords`, or written here */
export const joinRecords = (a: readonly Rec[], b: readonly Rec[], lim: Limits = COMMENT_LIMITS): Rec[] => standing(once([...a, ...b]), lim);

const NO_CUT: Limits = { text: Infinity, shape: Infinity, file: Infinity, others: Infinity };
/** the same without a limit, for lists that `takeIn` gets */
export const joinAll = (a: readonly Rec[], b: readonly Rec[]): Rec[] => joinRecords(a, b, NO_CUT);

/** what a file does to the comments of a shape: the names of the writers of the comments, one for each comment */
export interface News {
  added: string[];
  /** the text is another one now, or the name */
  changed: string[];
  /** by their writers: the text goes here, too */
  deleted: string[];
  /** by somebody else: the text that is here stays as an earlier one */
  deletedByOther: string[];
  /** threads that were resolved or opened again */
  threads: number;
}
/** id, shape, by, at, kind, of: a record that opens or resolves a thread has no other field */
const STATE_FIELDS = 6;
const textNow = (c: Said): string | null => (c.gone ? null : ((c.edit ?? c.add).text as string));
/**
 * The records of a file (`joinAll`) onto those that are here, and what that changes. Nothing is dropped without a word: a text that was here and
 * is replaced, or deleted by somebody other than its writer, stays as `comment.was`, and `over` says that there would be more than a shape can
 * have. Then nothing is to be taken
 */
export function takeIn(
  here: readonly Rec[],
  file: readonly Rec[],
  lim: Limits = COMMENT_LIMITS,
): { records: Rec[]; news: News; over: boolean } {
  const before = byComment(here);
  // What the writer deleted here stays deleted, whatever the file says, also one that somebody changed by hand: of such a comment only
  // "resolved" and "open" come in
  const shut = (r: Rec) => wiped(before.get((r.kind === 'comment.add' ? r.id : r.of) as string));
  const all = once([...here, ...file.filter((r) => !shut(r) || (r.kind.startsWith('thread.') && Object.keys(r).length === STATE_FIELDS))]);
  const after = byComment(all);
  const news: News = { added: [], changed: [], deleted: [], deletedByOther: [], threads: 0 };
  const kept = new Set(here.filter((r) => r.kind === WAS).map((r) => r.of));
  const was: Rec[] = [];
  for (const [id, c] of after) {
    const old = before.get(id);
    const [text, had] = [textNow(c), old ? textNow(old) : null];
    if (!old) {
      if (text !== null) news.added.push(c.add.by);
      continue;
    }
    if ((old.state?.kind === 'thread.resolve') !== (c.state?.kind === 'thread.resolve')) news.threads++;
    if (had === null) {
      if (kept.has(id) && wiped(c) && !wiped(old)) news.deleted.push(old.add.by); // its earlier text goes now
      continue;
    }
    const other = old.add.by !== NO_NAME && old.add.by !== c.add.by;
    if (text === had && !other) continue;
    news[wiped(c) ? 'deleted' : text === null ? 'deletedByOther' : 'changed'].push(old.add.by);
    if (wiped(c)) continue;
    const r = old.edit ?? old.add;
    was.push({ id: r.id, shape: r.shape, by: r.by, at: r.at, kind: WAS, of: id, text: had });
  }
  const list = once([...all, ...was]);
  const over = after.size > lim.shape || list.filter((r) => !KINDS.has(r.kind)).length > lim.others;
  return { records: standing(list, lim), news, over };
}

/** what the copies of a shape share (#469): its comments. The history and kinds that are not known are each copy's own */
export const isTalk = (r: Rec): boolean => KINDS.has(r.kind) || r.kind === WAS;
/** the own records of a copy with the comments of all: what the page writes to each copy after a comment */
export const withTalk = (own: readonly Rec[], talk: readonly Rec[]): Rec[] =>
  [...own.filter((r) => !isTalk(r)), ...talk.filter(isTalk)].sort(inTime);
const UNCUT: Limits = { ...NO_CUT, text: COMMENT_LIMITS.text };
/** what took the text of a comment away or replaced it is not by its writer */
function byAnother(c: Said): boolean {
  if (c.gone) return !byWriter(c.add, c.gone);
  return !!c.edit && c.edit.by !== c.add.by && c.edit.by !== NO_NAME && c.add.by !== NO_NAME;
}
/**
 * The records of the copies of one shape (#469; allineate.labels `join_copies`): each keeps its own history, and all get the comments of all,
 * read as one list is read. A text that one copy has and somebody other than its writer took away or replaced in another stays as
 * `comment.was`, as in `takeIn`. Records that break a rule stay where they were, at the end of their copy. Gives the new list of each copy and
 * how many records of each were left out (comments without a text); null when together they would be more than a shape can have: then each
 * copy keeps its own. The order of the lists does not matter, and joining the result again changes nothing
 */
export function joinCopies(lists: readonly unknown[], lim: Limits = COMMENT_LIMITS): { lists: unknown[][]; leftOut: number[] } | null {
  const read = lists.map((l) => readRecords(l, UNCUT));
  const own = read.map((x) => x.records.filter((r) => !isTalk(r)));
  let talk = readRecords(
    read.flatMap((x) => x.records.filter(isTalk)),
    UNCUT,
  ).records;
  const said = byComment(talk);
  const was: Rec[] = [];
  for (const x of read)
    for (const [id, old] of byComment(x.records)) {
      const had = textNow(old);
      const c = said.get(id);
      if (typeof had !== 'string' || !c || textNow(c) === had || !byAnother(c)) continue;
      const r = old.edit ?? old.add;
      was.push({ id: r.id, shape: r.shape, by: r.by, at: r.at, kind: WAS, of: id, text: had });
    }
  talk = readRecords([...talk, ...was], UNCUT).records;
  const others = talk.filter((r) => !KINDS.has(r.kind)).length;
  if (talk.filter((r) => r.kind === 'comment.add').length > lim.shape || own.some((o) => o.length + others > lim.others)) return null;
  const aside = lists.map((l) => (Array.isArray(l) ? (l as unknown[]).filter((r) => !(isRec(r) && isKnown(r, lim.text))) : []));
  return {
    lists: own.map((o, i) => [...[...o, ...talk].sort(inTime), ...aside[i]!]),
    leftOut: read.map((x, i) => x.leftOut - aside[i]!.length),
  };
}

/** the limit for a whole file: the earliest comments of all its shapes stay. Gives back the lists, in the same order, and how many went */
export function limitFile(lists: readonly (readonly Rec[])[], lim: Limits = COMMENT_LIMITS): { lists: Rec[][]; leftOut: number } {
  const adds = lists.flatMap((l, i) => l.filter((r) => r.kind === 'comment.add').map((r) => ({ r, i })));
  if (adds.length <= lim.file) return { lists: lists.map((l) => [...l]), leftOut: 0 };
  adds.sort((a, b) => inTime(a.r, b.r) || a.i - b.i);
  const over = lists.map(() => new Set<string>());
  for (const { r, i } of adds.slice(lim.file)) over[i]!.add(r.id);
  return {
    lists: lists.map((l, i) => l.filter((r) => !KINDS.has(r.kind) || !over[i]!.has(r.kind === 'comment.add' ? r.id : (r.of as string)))),
    leftOut: adds.length - lim.file,
  };
}

// ------------------------------------------------------------ what is shown
export interface Comment {
  id: string;
  by: string;
  at: string;
  /** null: it was deleted */
  text: string | null;
  /** when and by whom, if it was deleted */
  gone?: { id: string; by: string; at: string };
  /** when and by whom, if it was edited */
  edited?: { by: string; at: string };
  /** texts that it had before a file replaced or deleted them */
  was?: { by: string; at: string; text: string }[];
}
export interface Thread {
  head: Comment;
  replies: Comment[];
  resolved: { by: string; at: string } | null;
}
/** the threads of a shape in the order of time. A deleted comment keeps its place: who deleted it, and when */
export function threadsOf(list: readonly Rec[]): Thread[] {
  const earlierTexts = new Map<string, NonNullable<Comment['was']>>();
  for (const r of list)
    if (r.kind === WAS) {
      const of = r.of as string;
      earlierTexts.set(of, [...(earlierTexts.get(of) ?? []), { by: r.by, at: r.at, text: r.text as string }]);
    }
  const said = byComment(list);
  const all = [...said.values()].sort((a, b) => inTime(a.add, b.add));
  const heads = new Map<string, string>(); // comment -> the first one of its thread: a reply to a reply answers the thread
  const threads = new Map<string, Thread>();
  for (const { add, edit, gone, state } of all) {
    const c: Comment = {
      id: add.id,
      by: add.by,
      at: add.at,
      text: gone ? null : ((edit ?? add).text as string),
      ...(edit && !gone ? { edited: { by: edit.by, at: edit.at } } : {}),
      ...(gone ? { gone: { id: gone.id, by: gone.by, at: gone.at } } : {}),
      ...(earlierTexts.has(add.id) ? { was: earlierTexts.get(add.id)! } : {}),
    };
    // it answers one that was there before it; else it stands alone
    const head = typeof add.to === 'string' ? heads.get(add.to) : undefined;
    heads.set(add.id, head ?? add.id);
    if (head) threads.get(head)!.replies.push(c);
    else threads.set(add.id, { head: c, replies: [], resolved: state?.kind === 'thread.resolve' ? { by: state.by, at: state.at } : null });
  }
  return [...threads.values()];
}
/** the comments of a thread that were not deleted */
export const standingIn = (t: Thread): Comment[] => [t.head, ...t.replies].filter((c) => c.text !== null);
/** how many comments a shape has, and how many of its threads are open */
export function countComments(list: readonly Rec[]): { comments: number; open: number } {
  const all = threadsOf(list);
  return {
    comments: all.reduce((n, t) => n + standingIn(t).length, 0),
    open: all.filter((t) => !t.resolved && standingIn(t).length).length,
  };
}

/** the comments of a label document, from its `annotations`: how many, and on how many shapes */
export function commentsIn(annotations: readonly unknown[] = []): { comments: number; shapes: number } {
  let [comments, shapes] = [0, 0];
  for (const a of annotations) {
    const list = (a as { properties?: { records?: unknown } | null } | null)?.properties?.records;
    const n = list === undefined ? 0 : countComments(readRecords(list).records).comments;
    comments += n;
    if (n) shapes++;
  }
  return { comments, shapes };
}
/** how many earlier texts of changed or deleted comments a label document has */
export const earlierIn = (annotations: readonly unknown[] = []): number =>
  annotations.reduce<number>((n, a) => {
    const list = (a as { properties?: { records?: unknown } | null } | null)?.properties?.records;
    return n + (list === undefined ? 0 : readRecords(list).records.filter((r) => r.kind === WAS).length);
  }, 0);
/** "2 earlier texts of comments" */
export const earlierText = (n: number): string => `${n} earlier text${n === 1 ? '' : 's'} of comments`;
/** "3 comments on 2 shapes" */
export const commentsText = ({ comments, shapes }: { comments: number; shapes: number }): string =>
  `${comments} comment${comments === 1 ? '' : 's'} on ${shapes} shape${shapes === 1 ? '' : 's'}`;

// ------------------------------------------------------------ over a reload (issue #506)
/** what a file has and this page does not since it was loaded again: ids only, no text */
export interface Away {
  comments: string[];
  /** earlier texts of comments (`earlierId`) */
  earlier: string[];
  /** other label sets of the project file */
  sets: number;
  /** there may be more: the view was kept by a page that did not keep comments, or a part of it could not be read */
  unknown?: boolean;
  /** saved shapes that are not on screen, by id, whatever the cause: those of a file (a reload brings back none, as a link has none; #254),
   *  and those drawn here that did not come back (#531). withMissing adds to it, fileHere takes out those that are here again */
  shapes?: string[];
  /** the files (their doc_id) that have labels that no shape holds */
  labels?: string[];
  /** how many shapes drawn here, as last saved, wait for the person's approval of their layer: they come back then, with their comments (#531). Not kept */
  waiting?: number;
}
/** the comments that a tab keeps beside its view, for a reload */
export interface KeptTalk {
  /** the image; null: not known */
  asset: string | null;
  /** shapes are on that image, or their undo steps, or were saved on it, also when another image layer is on top (#521) */
  held?: boolean;
  /** the records of each shape, as last saved, without the text of any deleted comment */
  of: [string, Rec[]][];
  /** shapes with a deletion that no file has yet */
  changed: string[];
  /** the records that were written on this page (`rename`) */
  mine: string[];
  /** the shapes drawn here, as last saved: the reload brings them back from the view, and those it does not are away (#531) */
  own?: string[];
  away: Away | null;
}
export const NONE_AWAY: Away = { comments: [], earlier: [], sets: 0 };
const earlierId = (r: Rec): string => `${r.id} ${r.of as string}`;
const isWas = (r: Rec): boolean => r.kind === WAS;
/** The records of a shape for that view: as they were saved, and with the deletions since then, so that no text that was deleted or removed is kept.
 *  `earlier`: the earlier texts that went with that, saved or not; `changed`: a deletion is in it that was not saved */
export function recordsForView(
  saved: readonly Rec[],
  now: readonly Rec[] = saved,
): { records: Rec[]; earlier: string[]; changed: boolean } {
  const [was, is] = [byComment(saved), byComment(now)];
  const news = [...is].filter(([id, c]) => c.gone && was.has(id) && was.get(id)!.gone?.id !== c.gone.id).map(([, c]) => c.gone!);
  const all = joinAll(saved, news);
  const gone = new Set([...byComment(all)].filter(([, c]) => c.gone).map(([id]) => id));
  const lost = (r: Rec) => isWas(r) && gone.has(r.of as string);
  const here = new Set(now.filter(isWas).map(earlierId));
  const records = all.filter((r) => !lost(r) && (!isWas(r) || here.has(earlierId(r)))); // an earlier text that the person removed goes, too
  const removed = saved.some((r) => isWas(r) && !here.has(earlierId(r)));
  return { records, earlier: joinAll(saved, now).filter(lost).map(earlierId), changed: news.length > 0 || removed };
}
/** the text of a label document, with these records on its shapes: a deleted text that a saved file no longer has is then not kept here either */
export function withRecordsIn(text: string, of: ReadonlyMap<string, readonly Rec[]>): string {
  const doc = JSON.parse(text) as { schema?: unknown; labels?: unknown; annotations?: unknown };
  const lab = (doc.schema === 'allineate.project' ? doc.labels : doc) as { annotations?: unknown };
  for (const a of (Array.isArray(lab.annotations) ? lab.annotations : []) as { id?: unknown; properties?: Record<string, unknown> }[]) {
    const l = typeof a?.id === 'string' ? of.get(a.id) : undefined;
    if (!l) continue;
    a.properties = { ...a.properties, records: l };
    if (!l.length) delete a.properties.records;
  }
  return JSON.stringify(doc);
}
/** what a tab kept, checked as a file is; null: there is nothing */
export function readTalk(v: unknown): KeptTalk | null {
  if (!v || typeof v !== 'object') return null;
  const k = v as { [K in keyof KeptTalk]?: unknown };
  const ids = (l: unknown) => (Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string') : []);
  const a = k.away as { [K in keyof Away]?: unknown } | null | undefined;
  let bad = 0;
  const of = (Array.isArray(k.of) ? k.of : [])
    .filter((e): e is [string, unknown] => Array.isArray(e) && typeof e[0] === 'string')
    .map(([id, list]): [string, Rec[]] => {
      const r = readRecords(list);
      bad += r.leftOut;
      return [id, r.records];
    });
  const away: Away = {
    comments: ids(a?.comments),
    earlier: ids(a?.earlier),
    sets: Number.isSafeInteger(a?.sets) ? Math.max(0, a!.sets as number) : 0,
    ...(bad || a?.unknown ? { unknown: true } : {}),
    ...(ids(a?.shapes).length ? { shapes: [...new Set(ids(a?.shapes))] } : {}),
    ...(ids(a?.labels).length ? { labels: [...new Set(ids(a?.labels))] } : {}),
  };
  const asset = typeof k.asset === 'string' ? k.asset : null,
    own = [...new Set(ids(k.own))];
  return {
    asset,
    ...(asset && k.held === true ? { held: true } : {}),
    of,
    changed: ids(k.changed),
    mine: ids(k.mine),
    ...(own.length ? { own } : {}),
    away: noneAway(away) ? null : away,
  };
}
/** `a`, and the comments of this list are not here either */
export const alsoAway = (a: Away | null, l: readonly Rec[]): Away => ({
  ...NONE_AWAY,
  ...a,
  comments: [
    ...new Set([
      ...(a?.comments ?? []),
      ...threadsOf(l)
        .flatMap(standingIn)
        .map((c) => c.id),
    ]),
  ],
  earlier: [...new Set([...(a?.earlier ?? []), ...l.filter(isWas).map(earlierId)])],
});
/** what is away in one of the two, once (#539). Other label sets have no ids: the larger number */
export function bothAway(a: Away | null, b: Away | null): Away | null {
  if (!a || !b) return a ?? b;
  const all = (x: readonly string[] = [], y: readonly string[] = []) => [...new Set([...x, ...y])];
  const [shapes, labels] = [all(a.shapes, b.shapes), all(a.labels, b.labels)];
  return {
    comments: all(a.comments, b.comments),
    earlier: all(a.earlier, b.earlier),
    sets: Math.max(a.sets, b.sets),
    ...(a.unknown || b.unknown ? { unknown: true } : {}),
    ...(shapes.length ? { shapes } : {}),
    ...(labels.length ? { labels } : {}),
  };
}
/** what of `a` is still not here, when the shapes have these records. A file that brings something else changes nothing */
export function stillAway(a: Away | null, lists: readonly (readonly Rec[])[]): Away | null {
  if (!a) return null;
  const all = lists.flat();
  const [adds, was] = [new Set(all.filter((r) => r.kind === 'comment.add').map((r) => r.id)), new Set(all.filter(isWas).map(earlierId))];
  const rest = { ...a, comments: a.comments.filter((id) => !adds.has(id)), earlier: a.earlier.filter((id) => !was.has(id)) };
  return noneAway(rest) ? null : rest;
}
/** `a` with the saved shapes `ids` as not on screen: the one place that adds to `shapes` (#531) */
export function withMissing(a: Away | null, ids: readonly string[]): Away | null {
  return ids.length ? { ...NONE_AWAY, ...a, shapes: [...new Set([...(a?.shapes ?? []), ...ids])] } : a;
}
/** the same for a tab with too little room, or without the shapes: which comments there were. The shapes drawn here stay: the next page names
 *  those that do not come (#531) */
export function withoutTalk(v: unknown): KeptTalk | null {
  const k = readTalk(v);
  if (!k) return null;
  const away = k.of.reduce((a, [, l]) => alsoAway(a, l), k.away);
  return {
    asset: k.asset,
    ...(k.held ? { held: true } : {}),
    of: [],
    changed: [],
    mine: [],
    ...(k.own ? { own: k.own } : {}),
    away: noneAway(away) ? null : away,
  };
}
export const noneAway = (a: Away | null): boolean =>
  !a || !(a.comments.length || a.earlier.length || a.sets || a.unknown || a.shapes?.length || a.labels?.length || a.waiting);
export const and = (l: readonly string[]): string => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}` : (l[0] ?? ''));
/** "The saved file has 2 shapes and 3 comments that the reload could not bring back"; with labels that no shape holds: "The saved file has
 *  1 shape and labels that no shape holds. The reload could not bring them back" */
export function awayText(a: Away): string {
  const w = a.waiting ?? 0,
    wait = w ? `${w} shape${w === 1 ? '' : 's'} wait${w === 1 ? 's' : ''} for your approval in the bar above` : '';
  return [wait, noneAway({ ...a, waiting: 0 }) ? '' : lostText(a)].filter(Boolean).join('. ');
}
/** how many shapes, comments and label sets these are, one entry each: "2 shapes", "3 comments" */
export function awayCounts(a: Away): string[] {
  const k = a.shapes?.length ?? 0;
  return [
    k ? `${k} shape${k === 1 ? '' : 's'}` : '',
    a.comments.length ? `${a.comments.length} comment${a.comments.length === 1 ? '' : 's'}` : '',
    a.earlier.length ? earlierText(a.earlier.length) : '',
    a.sets ? `${a.sets} other label set${a.sets === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
}
function lostText(a: Away): string {
  const some = awayCounts(a);
  const more = a.unknown ? ', and may have more' : '';
  if (a.labels?.length)
    return `The saved file has ${and([...some, 'labels that no shape holds'])}${more}. The reload could not bring them back`;
  if (!some.length) return 'The reload could not bring back all comments. If the saved file has more, they are not here';
  return `The saved file has ${and(some)} that the reload could not bring back${more}`;
}
/** what is away, in short: "shapes and comments". Not the shapes that wait: awayText says them */
export function awayKinds(a: Away): string {
  return and(
    [
      a.shapes?.length ? 'shapes' : '',
      a.labels?.length ? 'labels' : '',
      a.comments.length || a.earlier.length || a.unknown ? 'comments' : '',
      a.sets ? 'other label sets' : '',
    ].filter(Boolean),
  );
}
/** what of `a` is still not here, when these shapes of a file are here (or were removed here: the file is), and these files (doc_id), with
 *  their labels. The comments are for stillAway */
export function fileHere(a: Away | null, shapes: Iterable<string>, files: Iterable<string>): Away | null {
  if (!a || !(a.shapes?.length || a.labels?.length)) return a;
  const [here, opened] = [new Set(shapes), new Set(files)];
  const { shapes: was, labels: had, ...rest } = a;
  const left = (was ?? []).filter((id) => !here.has(id)),
    still = (had ?? []).filter((id) => !opened.has(id));
  const b: Away = { ...rest, ...(left.length ? { shapes: left } : {}), ...(still.length ? { labels: still } : {}) };
  return noneAway(b) ? null : b;
}
/** what a reload says when it did not draw all shapes again, '' when it did: "10 shapes did not come back: over the limit of 500 outlines.".
 *  skipped: how many, by why, as a link says it; custom: some were filled with ng.trace.fill. What came from a file is said by awayText */
export function notBackText(skipped: Readonly<Record<string, number>>, custom = false): string {
  const why = (w: string) => w.replace(/ per link$/, '').replace(/^over the link limit/, 'over the limit');
  return [
    ...Object.entries(skipped)
      .filter(([, n]) => n > 0)
      .map(([w, n]) => `${n} shape${n === 1 ? '' : 's'} did not come back: ${why(w)}.`),
    custom ? 'Shapes filled with ng.trace.fill come back with the usual fill.' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** the records `ids` get the name `to` in place of `from` */
export function rename(list: readonly Rec[], ids: ReadonlySet<string>, from: string, to: string): Rec[] {
  return list.map((r) => (ids.has(r.id) && r.by === from ? { ...r, by: to } : r));
}

// ------------------------------------------------------------ what a person does
export type CommentAct =
  | { op: 'add'; text: string; to?: string }
  | { op: 'edit'; of: string; text: string }
  | { op: 'delete' | 'resolve' | 'open' | 'forget'; of: string };
const KIND_OF = {
  add: 'comment.add',
  edit: 'comment.edit',
  delete: 'comment.delete',
  resolve: 'thread.resolve',
  open: 'thread.open',
} as const;

/** how far a clock can be ahead, and the next record still goes after it */
const NEAR = 24 * 3600 * 1000;

/** the records of a shape after one act of a person. Throws with a sentence for the person when it cannot be done */
export function act(
  list: readonly Rec[],
  shape: string,
  by: string,
  a: CommentAct,
  // `wrote`: it is known that this person wrote the comment, also when the name is another one now
  { now = Date.now(), id = newId(), lim = COMMENT_LIMITS as Limits, wrote = false } = {},
): Rec[] {
  // the person takes earlier texts away: with the comment, or alone
  const rest = a.op === 'delete' || a.op === 'forget' ? list.filter((r) => r.kind !== WAS || r.of !== a.of) : list;
  if (a.op === 'forget') return [...rest];
  const said = byComment(list);
  const target = a.op === 'add' ? a.to : a.of;
  const there = target === undefined ? undefined : said.get(target);
  if (target !== undefined && (!there || (there.gone && (a.op === 'edit' || a.op === 'delete'))))
    throw new Error('This comment is no longer there.');
  const more: Record<string, unknown> = a.op === 'add' ? (a.to === undefined ? {} : { to: a.to }) : { of: a.of };
  if (a.op === 'add' || a.op === 'edit') {
    const text = a.text
      .replace(/\r\n?/g, '\n')
      .replace(/\p{Cs}/gu, '\ufffd')
      .trim();
    if (!text) throw new Error('A comment needs a text.');
    if (!isText(text, lim.text)) throw new Error(`A comment can have up to ${lim.text.toLocaleString('en-US')} characters.`);
    if (a.op === 'add' && said.size >= lim.shape) throw new Error(`This shape has ${lim.shape} comments, and cannot have more.`);
    more.text = text;
  }
  const me = [...by].slice(0, 200).join('') || NO_NAME;
  const own = a.op === 'delete' && (wrote || (me !== NO_NAME && me === there!.add.by));
  if (own) more.own = true;
  const who = own && there!.add.by !== NO_NAME ? there!.add.by : me; // under the name that the comment has
  // Later than what it is about, whatever the clocks say. Of the others only what is near counts: one wrong clock does not date all that follow
  const about = list.filter((x) => target !== undefined && (x.id === target || x.of === target));
  const at = timeAfter([...about, ...list.filter((x) => Date.parse(x.at) < now + NEAR)], now);
  if (a.op !== 'delete' && about.some((x) => x.at >= at))
    throw new Error('This comment is dated at the end of 2099, so nothing can follow it. Write a new one.');
  const r: Rec = { id, shape, by: who, at, kind: KIND_OF[a.op], ...more };
  if (!isRec(r)) throw new Error('This comment cannot be kept.');
  return standing([...rest, r], lim);
}
