// Comments on a shape, with one level of replies (issue #462), kept as the records of records.ts:
//   comment.add     { text, to? }   its id is the id of the comment; `to`: the comment that it answers
//   comment.edit    { of, text }    the last one counts
//   comment.delete  { of }          always wins, whatever the times, and holds no name
//   thread.resolve, thread.open     { of }: the first comment of the thread; the last one counts
// A list keeps only what still stands: a text that was edited or deleted goes, and of several edits the last one stays. That follows from
// the records alone, so it does not depend on the order in which copies are joined. Kinds that are not known here stay as they are.
import { inTime, isId, isRec, isText, joinRecs, newId, NO_NAME, timeAfter, type Rec } from './records.js';
export { NO_NAME, type Rec } from './records.js';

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

const KINDS = new Set(['comment.add', 'comment.edit', 'comment.delete', 'thread.resolve', 'thread.open']);
/** the rules of each kind; a text that no longer stands is missing */
function isKnown(r: Rec, max: number): boolean {
  if (!KINDS.has(r.kind)) return true;
  if (r.kind === 'comment.add') return (r.text === undefined || isText(r.text, max)) && (r.to === undefined || isId(r.to));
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
  joinRecs(list, (r) =>
    !KINDS.has(r.kind) || r.kind === 'comment.add' ? '' : `${r.of as string} ${r.kind === 'comment.delete' ? '' : r.at}`,
  );
const later = (a: Rec | undefined, b: Rec): Rec => (!a || inTime(a, b) < 0 ? b : a);
const earlier = (a: Rec | undefined, b: Rec): Rec => (!a || inTime(b, a) < 0 ? b : a);
/** what stands of each comment. A record about a comment that is not there is left out */
function byComment(list: readonly Rec[]): Map<string, Said> {
  const all = new Map<string, Said>();
  for (const add of list) if (add.kind === 'comment.add') all.set(add.id, { add });
  for (const r of list) {
    const c = KINDS.has(r.kind) && r.kind !== 'comment.add' && all.get(r.of as string);
    if (!c) continue;
    if (r.kind === 'comment.edit') c.edit = later(c.edit, r);
    else if (r.kind === 'comment.delete') c.gone = earlier(c.gone, r);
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
    const { id, shape, at, kind, to } = add;
    if (gone) out.push({ id, shape, by: NO_NAME, at, kind, ...(to === undefined ? {} : { to }) });
    else if (edit) out.push(without(add, 'text'), edit);
    else out.push(add);
    if (gone) out.push({ id: gone.id, shape: gone.shape, by: NO_NAME, at: gone.at, kind: gone.kind, of: id });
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
  /** null: it was deleted, and has replies */
  text: string | null;
  /** when and by whom, if it was edited */
  edited?: { by: string; at: string };
}
export interface Thread {
  head: Comment;
  replies: Comment[];
  resolved: { by: string; at: string } | null;
}
/** the threads of a shape in the order of time. A deleted comment is there only while it has replies */
export function threadsOf(list: readonly Rec[]): Thread[] {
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
    };
    // it answers one that was there before it; else it stands alone
    const head = typeof add.to === 'string' ? heads.get(add.to) : undefined;
    heads.set(add.id, head ?? add.id);
    if (head) {
      if (!gone) threads.get(head)!.replies.push(c);
    } else
      threads.set(add.id, { head: c, replies: [], resolved: state?.kind === 'thread.resolve' ? { by: state.by, at: state.at } : null });
  }
  return [...threads.values()].filter((t) => t.head.text !== null || t.replies.length);
}
/** how many comments a shape has, and how many of its threads are open */
export function countComments(list: readonly Rec[]): { comments: number; open: number } {
  const all = threadsOf(list);
  return {
    comments: all.reduce((n, t) => n + (t.head.text === null ? 0 : 1) + t.replies.length, 0),
    open: all.filter((t) => !t.resolved).length,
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
/** "3 comments on 2 shapes" */
export const commentsText = ({ comments, shapes }: { comments: number; shapes: number }): string =>
  `${comments} comment${comments === 1 ? '' : 's'} on ${shapes} shape${shapes === 1 ? '' : 's'}`;

/** the records `ids` get the name `to` in place of `from`; one that says that something was deleted holds no name, and stays so */
export function rename(list: readonly Rec[], ids: ReadonlySet<string>, from: string, to: string): Rec[] {
  const gone = new Set(list.filter((r) => r.kind === 'comment.delete').flatMap((r) => [r.id, r.of as string]));
  return list.map((r) => (ids.has(r.id) && r.by === from && !gone.has(r.id) ? { ...r, by: to } : r));
}

// ------------------------------------------------------------ what a person does
export type CommentAct =
  { op: 'add'; text: string; to?: string } | { op: 'edit'; of: string; text: string } | { op: 'delete' | 'resolve' | 'open'; of: string };
const KIND_OF = {
  add: 'comment.add',
  edit: 'comment.edit',
  delete: 'comment.delete',
  resolve: 'thread.resolve',
  open: 'thread.open',
} as const;

/** the records of a shape after one act of a person. Throws with a sentence for the person when it cannot be done */
export function act(
  list: readonly Rec[],
  shape: string,
  by: string,
  a: CommentAct,
  { now = Date.now(), id = newId(), lim = COMMENT_LIMITS as Limits } = {},
): Rec[] {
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
  const who = a.op === 'delete' ? NO_NAME : [...by].slice(0, 200).join('') || NO_NAME;
  const r: Rec = { id, shape, by: who, at: timeAfter(list, now), kind: KIND_OF[a.op], ...more };
  if (!isRec(r)) throw new Error('This comment cannot be kept.');
  return standing([...list, r], lim);
}
