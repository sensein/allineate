// One shape in several files (issue #469). When two people have the same shape in their files, because one got it from the other,
// a merge keeps both outlines, each in its person's set, as `<person>/<id>`. Both are copies of one shape: they hold the same comments,
// so that the shape has one thread; each keeps its own history. allineate.labels `join_same_shapes` does the same in Python
// (tests/fixtures/history/same.json holds the cases for both).
import { joinCopies } from './comments.js';

/** a shape as the page or a file has it: `same` is `properties.shape`, the id it had in the file it was drawn in */
export interface Copy {
  id: string;
  author?: unknown;
  created?: unknown;
  same?: unknown;
}

const filled = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** the id it had in the file it was drawn in: `same` when its id is that or ends with "/" and it (a merge writes `<person>/<id>`), else its id */
export const drawnId = (c: Copy): string => (filled(c.same) && (c.id === c.same || c.id.endsWith(`/${c.same}`)) ? c.same : c.id);

/** the shape that this is a copy of: the id it had, who drew it (none for a model's shape) and when. null without an id or a time */
export function shapeKey(c: Copy): string | null {
  const id = drawnId(c);
  const author = c.author || '';
  return filled(id) && typeof author === 'string' && filled(c.created) ? JSON.stringify([id, author, c.created]) : null;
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

interface Annotation {
  id: string;
  author?: unknown;
  created?: unknown;
  properties?: Record<string, unknown>;
}
/**
 * Copies of one shape in label annotations (as a file has them): each gets `properties.shape`, the id it had, and the comments of all
 * copies (`joinCopies`); each keeps its outline and history. A shape with one copy stays as it is. Gives new annotations; the order does not
 * matter, and a second call changes nothing
 */
export function joinSame<A extends Annotation>(annotations: readonly A[]): A[] {
  const copyOf = (a: A): Copy => ({ id: a.id, author: a.author, created: a.created, same: a.properties?.shape });
  const twins = sameShapes(annotations.map(copyOf));
  const byId = new Map(annotations.map((a) => [a.id, a]));
  const joined = new Map<string[], ReturnType<typeof joinCopies>>();
  return annotations.map((a) => {
    const ids = twins.get(a.id);
    if (!ids) return a;
    if (!joined.has(ids)) joined.set(ids, joinCopies(ids.map((id) => byId.get(id)?.properties?.records)));
    const got = joined.get(ids)!;
    const props: Record<string, unknown> = { ...a.properties, shape: drawnId(copyOf(a)) };
    if (got) {
      const records = got.lists[ids.indexOf(a.id)]!;
      delete props.records;
      if (records.length) props.records = structuredClone(records);
    }
    return { ...a, properties: props } as A;
  });
}
