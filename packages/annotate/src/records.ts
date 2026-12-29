// What people say and do on a shape, as small records (issues #462 and #451): a comment, an edit of it, "resolved", an edit of the shape.
// A record is never changed. Two copies are joined by taking the records of both, each once, so the order of joining does not matter
// and joining twice changes nothing: a project file and a live room (#24) can hold the same records. In a file they are in the shape's
// `properties.records`. This module holds what all kinds share; what a kind means is in comments.ts.

/** the name on what was written without one, or saved without names */
export const NO_NAME = 'anonymous';

export interface Rec {
  id: string;
  /** the id of the shape when the record was written: it stays when a merge gives the shape another one (#469) */
  shape: string;
  /** a name as typed, or "anonymous". Nobody checks it */
  by: string;
  /** UTC with milliseconds, always 24 characters: the order of the texts is the order in time */
  at: string;
  kind: string;
  [more: string]: unknown;
}

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const KIND = /^[a-z]{1,20}\.[a-z_]{1,30}$/;
const FIELD = /^[a-z][a-z0-9_]{0,39}$/;
/** the most a record may hold, counted in characters and values */
const SIZE = 10_000;
const FIELDS = 20;
const DEEP = 4;
const FIRST = Date.UTC(2000, 0, 1);
const LAST = Date.UTC(2100, 0, 1) - 1;

/** characters as Python counts them, not the halves of a pair */
export const lengthOf = (s: string): number => s.length - (s.match(/[\ud800-\udbff][\udc00-\udfff]/g)?.length ?? 0);
/** text of 1 to `max` characters, without half a character: Python cannot write one */
export const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v !== '' && v.length <= 2 * max && lengthOf(v) <= max && !/\p{Cs}/u.test(v);
export const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const isTime = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length !== 24) return false;
  const t = Date.parse(v);
  return t >= FIRST && t <= LAST && new Date(t).toISOString() === v;
};
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** how much a value holds; Infinity for one that a record cannot have: only texts, whole numbers, true, false, null, and lists and objects of them */
function sizeOf(v: unknown, deep = 0): number {
  if (typeof v === 'string') return /\p{Cs}/u.test(v) ? Infinity : lengthOf(v);
  if (v === null || typeof v === 'boolean' || Number.isSafeInteger(v)) return 1;
  if (typeof v !== 'object' || deep >= DEEP) return Infinity;
  let n = 0;
  for (const [k, x] of Object.entries(v!)) n += (Array.isArray(v) ? 1 : sizeOf(k)) + sizeOf(x, deep + 1);
  return n;
}
/** the rules that every record has to keep. One that breaks a rule is left out whole, never repaired: every reader then has the same */
export function isRec(v: unknown): v is Rec {
  if (!isPlain(v) || !isId(v.id) || !isText(v.shape, 300) || !isText(v.by, 200) || !isTime(v.at)) return false;
  const keys = Object.keys(v);
  return typeof v.kind === 'string' && KIND.test(v.kind) && keys.length <= FIELDS && keys.every((k) => FIELD.test(k)) && sizeOf(v) <= SIZE;
}

/** by code points, as Python compares: JavaScript's own order puts the halves of a pair before the last characters of the basic plane */
function cmp(a: string, b: string): number {
  const place = (u: number) => (u >= 0xe000 ? u - 0x800 : u >= 0xd800 ? u + 0x2000 : u);
  for (let i = 0; i < a.length && i < b.length; i++) {
    const [x, y] = [a.charCodeAt(i), b.charCodeAt(i)];
    if (x !== y) return place(x) - place(y);
  }
  return a.length - b.length;
}
/** a value as one text, whatever the order of its keys */
function textOf(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(textOf).join()}]`;
  if (!isPlain(v)) return JSON.stringify(v);
  const keys = Object.keys(v).sort(cmp);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${textOf(v[k])}`).join()}}`;
}
/** the order in which records are read, the same on every computer */
export const inTime = (a: Rec, b: Rec): number => cmp(a.at, b.at) || cmp(a.id, b.id) || cmp(a.kind, b.kind);

/** the fields that hold a name: who wrote a record (`by`), and of an edit, who drew the old shape and who made its voxels (#451) */
const NAMED = new Set(['by', 'author', 'annotator']);
/** field by field: a value before none, a name before "anonymous", and else the larger one; `from` (#451) the same way inside */
function joinFields(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, y] of Object.entries(b)) {
    const x = Object.hasOwn(out, k) ? out[k] : undefined; // not what every object has: a field can be named "constructor"
    if (x === undefined) out[k] = y;
    else if (k === 'from' && isPlain(x) && isPlain(y)) out[k] = joinFields(x, y);
    else if (NAMED.has(k) && (x === NO_NAME) !== (y === NO_NAME)) out[k] = x === NO_NAME ? y : x;
    else if ((typeof x === 'string' && typeof y === 'string' ? cmp(y, x) : cmp(textOf(y), textOf(x))) > 0) out[k] = y;
  }
  return out;
}
/**
 * One record from two copies of it. They differ when one was saved without names, or lost the text that no longer stands: then, field by
 * field, a name goes before "anonymous" (`by`, `author`, `from.annotator`), a value before none, and else the larger one, whatever the order.
 * If even their times differ, the earlier one is taken whole. allineate.labels join_records does the same (tests/fixtures/history/join.json)
 */
export function sameRec(a: Rec, b: Rec): Rec {
  if (a.at !== b.at) return cmp(a.at, b.at) < 0 ? a : b;
  return joinFields(a, b) as Rec;
}
/** the records of a list, each once, in their order. `also`: what else has to be the same in two copies of one record */
export function joinRecs(list: readonly Rec[], also: (r: Rec) => string = () => ''): Rec[] {
  const all = new Map<string, Rec>();
  for (const r of list) {
    const key = `${r.kind} ${r.id} ${also(r)}`;
    const old = all.get(key);
    all.set(key, old ? sameRec(old, r) : r);
  }
  return [...all.values()].sort(inTime);
}

/** the time of a new record: now, or just after the last one its writer has seen when a clock was ahead. So a later act counts as later */
export function timeAfter(seen: readonly Rec[], now: number = Date.now()): string {
  let t = Math.min(LAST, Math.max(FIRST, now));
  for (const r of seen) t = Math.max(t, Date.parse(r.at) + 1);
  return new Date(Math.min(t, LAST)).toISOString();
}
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[x & 63]).join('');
}
/** without `name`, or without any name: for a copy that leaves the page. Joined with a copy that has the names, they are there again */
export const withoutName = (list: readonly Rec[], name?: string): Rec[] =>
  list.map((r) => (r.by !== NO_NAME && (name === undefined || r.by === name) ? { ...r, by: NO_NAME } : r));
