// One shape in several files (issue #469). When two people have the same shape in their files, because one got it from the other,
// a merge keeps both outlines, each in its person's set, as `<person>/<id>`. Both are copies of one shape: they hold the same records
// (comments and history), so that the shape has one thread and one history. hwseg.labels `join_same_shapes` does the same in Python
// (tests/fixtures/history/same.json holds the cases for both).
import { readRecords, type Rec } from './comments.js';

/** a shape as the page or a file has it: `same` is `properties.shape`, the id it had in its file before a merge */
export interface Copy {
  id: string;
  author?: unknown;
  created?: unknown;
  same?: unknown;
}

const filled = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** the shape that this is a copy of: the id it had in its file, who drew it and when. null when one of them is missing: it is only itself */
export function shapeKey(c: Copy): string | null {
  const key = [filled(c.same) ? c.same : c.id, c.author, c.created];
  return key.every(filled) ? JSON.stringify(key) : null;
}

/** the copies of each shape that is here more than once: id -> the ids of all its copies, in the order given */
export function sameShapes(copies: Iterable<Copy>): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const c of copies) {
    const key = shapeKey(c);
    if (key === null) continue;
    const ids = by.get(key);
    if (ids) ids.push(c.id);
    else by.set(key, [c.id]);
  }
  const out = new Map<string, string[]>();
  for (const ids of by.values()) if (ids.length > 1) for (const id of ids) out.set(id, ids);
  return out;
}

/** the records of several copies of one shape as one list: comments by their id and the rules of comments, the history by kind and id,
 *  read as readRecords reads them. The order of the lists does not matter, and joining the result again changes nothing */
export const joinCopies = (lists: readonly unknown[]): Rec[] =>
  readRecords(lists.flatMap((l) => (Array.isArray(l) ? (l as unknown[]) : []))).records;

interface Annotation {
  id: string;
  author?: unknown;
  created?: unknown;
  properties?: Record<string, unknown>;
}
/**
 * Copies of one shape in label annotations (as a file has them): each gets `properties.shape`, the id it had in its file, and the same
 * `properties.records`, those of all copies joined. A shape with one copy stays as it is. Gives new annotations; the order does not
 * matter, and a second call changes nothing
 */
export function joinSame<A extends Annotation>(annotations: readonly A[]): A[] {
  const twins = sameShapes(annotations.map((a) => ({ id: a.id, author: a.author, created: a.created, same: a.properties?.shape })));
  const byId = new Map(annotations.map((a) => [a.id, a]));
  const joined = new Map<string[], Rec[]>();
  return annotations.map((a) => {
    const ids = twins.get(a.id);
    if (!ids) return a;
    if (!joined.has(ids)) joined.set(ids, joinCopies(ids.map((id) => byId.get(id)?.properties?.records)));
    const records = joined.get(ids)!;
    const rest = { ...a.properties };
    delete rest.records;
    const shape = filled(rest.shape) ? rest.shape : a.id;
    return { ...a, properties: { ...rest, shape, ...(records.length ? { records: structuredClone(records) } : {}) } } as A;
  });
}
