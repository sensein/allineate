// Grouping, order and neighbors in a collection of images (issue #272): which images show the same section, where along the cut a
// section lies, what is missing between two of them, and which one is next. Works on any list with properties and facts (a dandiset,
// a folder, Explore's catalog); knows nothing of a panel, so that views that step through sections (#280) use it too. Pure.
import type { Properties } from '@allineate/core';
import { byName } from './bids.js';
import type { Facts } from './facts.js';

export interface Placed {
  id: string;
  path: string;
  props: Properties;
  facts: Facts;
}
/** Properties, the first counts most; one with "-" before it runs the other way. */
export type Arrangement = readonly string[];
export interface Group<T> {
  /** the property and its value; the value is undefined for the items that do not have it */
  key: string;
  value: string | undefined;
  /** all of them, in order */
  items: T[];
  groups: Group<T>[];
}
export type Compare = (a: string, b: string) => number;

const FACTS = ['section', 'contrast', 'position'] as const;
/** few values: each gives a heading. All others run on, and only sort; a date gives a heading for each month. */
const HEADS: readonly string[] = ['dataset', 'subject', 'contrast', 'region'];
export const keyOf = (property: string): string => property.replace(/^-/, '');
const firstRunning = (by: Arrangement): number => {
  const i = by.findIndex((p) => !HEADS.includes(keyOf(p)));
  return i < 0 ? by.length : i;
};
/** The properties that give headings: those before the first one that runs on. */
export const headingsOf = (by: Arrangement): string[] => {
  const n = firstRunning(by);
  return by.slice(0, keyOf(by[n] ?? '') === 'date' ? n + 1 : n).map(keyOf);
};
/** What the images follow under a heading: along the cut, when nothing else is said. */
export const runningOf = (by: Arrangement): string => keyOf(by[firstRunning(by)] ?? 'position');
/** a copy of a list with `count` items from `at` on taken out, and others put there */
export const spliced = <T>(l: readonly T[], at: number, count: number, ...put: T[]): T[] => [
  ...l.slice(0, at),
  ...put,
  ...l.slice(at + count),
];
/** With one more property: before the first one that runs on, since after it nothing would change. */
export const withProperty = (by: Arrangement, key: string): string[] => spliced(by, firstRunning(by), 0, key);
/** Which of these properties can arrange the items: the ones that tell them apart. The place along the cut is always one. */
export const offeredFor = (items: readonly Placed[], keys: readonly string[]): string[] =>
  keys.filter((k) => k === 'position' || new Set(items.map((t) => valueOf(t, k))).size > 1);
/** a fact that a person or a name gave, else the property of that name; `path`: the name itself */
export function valueOf(t: Placed, key: string): string | number | undefined {
  if (key === 'path') return t.path;
  const f = (FACTS as readonly string[]).includes(key) ? t.facts[key as (typeof FACTS)[number]] : undefined;
  const v = f ?? t.props[key];
  if (key !== 'position' || typeof v !== 'string') return v;
  return v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined; // a position given as text
}
/** positions count along one block of tissue, a subject of a dataset; those of two have nothing to do with each other */
export const blockOf = (t: Placed): string => `${t.props.dataset === undefined ? '' : `${t.props.dataset}:`}${t.props.subject ?? ''}`;
const datasetsFirst = (a: Placed, b: Placed, compare: Record<string, Compare>): number =>
  (compare.dataset ?? byName)(String(a.props.dataset ?? ''), String(b.props.dataset ?? ''));
const blockOrder = (a: Placed, b: Placed, compare: Record<string, Compare>): number =>
  datasetsFirst(a, b, compare) || (compare.subject ?? byName)(String(a.props.subject ?? ''), String(b.props.subject ?? ''));
/** The number that a section's name stands for: 150 for "150", "150R2" and "slab 150". A name such as "112O6R2" is no number. */
const numberOf = (section: string | number | undefined): number | undefined => {
  const m = /^(?:(?:section|slice|slab|sample|sec|s)[ _-]*)?(\d+)(?:[a-z]\d*)?$/i.exec(String(section ?? '').trim());
  return m ? Number(m[1]) : undefined;
};
const by = <T, K>(items: readonly T[], key: (t: T) => K): Map<K, T[]> => {
  const out = new Map<K, T[]>();
  for (const t of items) {
    const k = key(t);
    const l = out.get(k);
    if (l) l.push(t);
    else out.set(k, [t]);
  }
  return out;
};

/**
 * A place for sections without one, where others of their block have one: between those with the next lower and the next higher
 * number, marked as assumed. Blocks without any position stay as they are; their order is that of the numbers.
 */
export function withAssumedPositions<T extends Placed>(items: readonly T[]): T[] {
  const known = new Map<string, [number, number][]>();
  for (const [block, list] of by(items, blockOf)) {
    const at = new Map<number, number>();
    for (const t of list) {
      const n = numberOf(valueOf(t, 'section'));
      const p = valueOf(t, 'position');
      if (n !== undefined && typeof p === 'number') at.set(n, p);
    }
    known.set(
      block,
      [...at].sort((a, b) => a[0] - b[0]),
    );
  }
  return items.map((t) => {
    const at = known.get(blockOf(t))!;
    const n = numberOf(valueOf(t, 'section'));
    if (valueOf(t, 'position') !== undefined || n === undefined || at.length < 2) return t;
    let i = at.findIndex(([m]) => m >= n);
    i = i < 0 ? at.length - 1 : Math.max(1, i);
    const [a, b] = [at[i - 1]!, at[i]!];
    return { ...t, facts: { ...t.facts, position: a[1] + ((n - a[0]) / (b[0] - a[0])) * (b[1] - a[1]), from: 'assumed' } };
  });
}

/**
 * Items in order: by each property in turn, then along the cut. What has no value comes last, in both directions. Positions and numbers
 * count within a block, so the blocks stay one after the other, also when the direction is turned around.
 */
export function inOrder<T extends Placed>(items: readonly T[], arrangement: Arrangement, compare: Record<string, Compare> = {}): T[] {
  const terms = [...arrangement, 'position', 'contrast', 'path'].map((p) => {
    const key = keyOf(p);
    const way = key === p ? 1 : -1;
    const cmp = compare[key] ?? byName;
    const outer = key === 'position' || key === 'section' ? blockOrder : key === 'subject' ? datasetsFirst : () => 0;
    // a stated order goes before positions, and numbers stand in for positions that are not known
    const values = (t: T) => (key === 'position' ? [t.facts.order, valueOf(t, key), valueOf(t, 'section')] : [valueOf(t, key)]);
    return (a: T, b: T): number => {
      const apart = outer(a, b, compare);
      if (apart) return apart;
      const theirs = values(b);
      for (const [i, x] of values(a).entries()) {
        const y = theirs[i];
        if (x === y) continue;
        if (x === undefined || y === undefined) return x === undefined ? 1 : -1;
        const d = typeof x === 'number' && typeof y === 'number' ? x - y : cmp(String(x), String(y));
        if (d) return way * d;
      }
      return 0;
    };
  });
  return [...items].sort((a, b) => {
    for (const term of terms) {
      const d = term(a, b);
      if (d) return d;
    }
    return 0;
  });
}

/** Items under their headings, in order. Without headings: one group of all, with an empty key. */
export function arrange<T extends Placed>(
  items: readonly T[],
  arrangement: Arrangement,
  compare: Record<string, Compare> = {},
): Group<T>[] {
  const split = (list: T[], [key, ...rest]: readonly string[]): Group<T>[] => {
    if (key === undefined) return [];
    const value = (t: Placed) => {
      const v = valueOf(t, key)?.toString();
      return key === 'date' ? v?.slice(0, 7) : v;
    };
    // a subject belongs to its dataset: the same name in two datasets makes two groups
    return [...by(list, key === 'subject' ? blockOf : value).values()].map((l) => ({
      key,
      value: value(l[0]!),
      items: l,
      groups: split(l, rest),
    }));
  };
  const all = inOrder(items, arrangement, compare);
  const keys = headingsOf(arrangement);
  return keys.length ? split(all, keys) : [{ key: '', value: '', items: all, groups: [] }];
}

export interface Section<T> {
  /** block and section: the same for all images of one piece of tissue */
  key: string;
  block: string;
  section: string | undefined;
  position: number | undefined;
  /** its place in the stack, where the data state it */
  order: number | undefined;
  from: Facts['from'];
  /** its images: the stains, and repeats */
  items: T[];
}
export const sectionKey = (t: Placed): string => {
  const s = valueOf(t, 'section');
  return s === undefined ? `?${t.id}` : `${blockOf(t)}/${s}`; // an image of an unknown section stands alone
};
/** The sections along the cut, block after block. */
export function sectionsOf<T extends Placed>(items: readonly T[], compare: Record<string, Compare> = {}): Section<T>[] {
  return [...by(inOrder(items, ['position'], compare), sectionKey)].map(([key, list]) => {
    const at = list.find((t) => valueOf(t, 'position') !== undefined);
    return {
      key,
      block: blockOf(list[0]!),
      section: valueOf(list[0]!, 'section')?.toString(),
      position: at && (valueOf(at, 'position') as number),
      order: list.find((t) => t.facts.order !== undefined)?.facts.order,
      from: at?.facts.from,
      items: list,
    };
  });
}

export interface Gap {
  /** how many sections would fit between the one before and this one */
  missing: number;
  /** `position`: from the distance along the cut; `number`: only numbers are missing, which need not mean tissue */
  by: 'position' | 'number';
}
/**
 * What is missing before a section, by its key. `sections` in the order of the cut. Sections in a stated order can lie closer or farther
 * than their positions say, so nothing is said to be missing between them.
 */
export function gapsOf<T>(sections: readonly Section<T>[]): Map<string, Gap> {
  const out = new Map<string, Gap>();
  for (const [, list] of by(sections, (s) => s.block)) {
    const pairs = list.slice(1).map((s, i) => [list[i]!, s] as const);
    const steps = pairs
      .map(([a, b]) => (a.position !== undefined && b.position !== undefined ? b.position - a.position : 0))
      .filter((d) => d > 0)
      .sort((a, b) => a - b);
    const usual = steps[steps.length >> 1];
    for (const [a, b] of pairs) {
      if (a.order !== undefined || b.order !== undefined) continue;
      let gap: Gap | undefined;
      if (usual !== undefined) {
        if (a.position !== undefined && b.position !== undefined)
          gap = { missing: Math.round((b.position - a.position) / usual) - 1, by: 'position' };
      } else {
        const [x, y] = [numberOf(a.section), numberOf(b.section)];
        if (x !== undefined && y !== undefined) gap = { missing: y - x - 1, by: 'number' };
      }
      if (gap && gap.missing > 0) out.set(b.key, gap);
    }
  }
  return out;
}

/** `by` steps from an item of a list, at most to its end; undefined when the item is not in it. */
export const stepIn = <T>(list: readonly T[], is: (t: T) => boolean, by_: number): T | undefined => {
  const i = list.findIndex(is);
  return i < 0 ? undefined : list[Math.max(0, Math.min(list.length - 1, i + by_))];
};
/** The image of a section in this contrast, else undefined: the section was not imaged so. */
export const inContrast = <T extends Placed>(s: Section<T>, contrast: string): T | undefined =>
  s.items.find((t) => valueOf(t, 'contrast') === contrast);
