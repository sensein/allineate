// What a stack of sections needs to know about each image (issue #269): which section it shows, in which contrast, and where along the
// cut. Read from names where they say it, from a pattern the person gives, or typed. Pure.
import type { PlaneInfo } from '@allineate/core';
import { byName, stemOf } from './bids.js';

export interface Facts {
  section?: string | undefined;
  contrast?: string | undefined;
  /** um along the cut */
  position?: number | undefined;
  /** the place in the stack, 1 first, where the data state it: "by position" follows it, whatever the positions are */
  order?: number | undefined;
  /** `assumed`: from a guess or from section numbers */
  from?: PlaneInfo['from'] | undefined;
}
export type FactKey = 'section' | 'contrast' | 'position';

/** words that microscopes and people put into names, in small letters */
const CONTRASTS: Record<string, string> = {
  bf: 'brightfield',
  brightfield: 'brightfield',
  df: 'darkfield',
  darkfield: 'darkfield',
  nissl: 'Nissl',
  thionin: 'thionin',
  cresyl: 'cresyl violet',
  myelin: 'myelin',
  he: 'H&E',
  hande: 'H&E',
  dapi: 'DAPI',
  gfp: 'GFP',
};
/** "BF" -> "brightfield"; other words stay as they are */
export const contrastName = (word: string): string => CONTRASTS[word.toLowerCase().replace(/[ _-](?=field$)/, '')] ?? word;

/** dates, so that their numbers are not taken for sections */
const DATES = /(?<!\d)(?:(?:19|20)\d\d([-_. ]?)(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01])|\d{1,2}([-_.])\d{1,2}\2(?:19|20)\d\d)(?!\d)/g;
/** what may follow a number that stands for itself: no letter ("10x", "40um", "12a") and no other number ("5-8", "1.5") */
const ALONE = '(?![A-Za-z0-9µ]|[-.,]\\d)';
const SECTION = new RegExp(`(?<![A-Za-z])(?:section|slice|sec)[ _-]{0,3}(?:(?:no|nr)\\.?|#)?[ _-]{0,3}(\\d{1,5})${ALONE}`, 'gi');
const BARE = new RegExp(`(?<![A-Za-z0-9'’])s[ _-]?(\\d{1,5})${ALONE}`, 'gi');
/** a glass slide holds several sections: "section 2" then counts on that slide only */
const SLIDE = /(?<![A-Za-z])slides?[ _-]{0,3}(?:(?:no|nr)\.?|#)?[ _-]{0,3}\d/i;
/** the word with a number that says more or something else: "section 12a", "sections 5-8" */
const WORD = /(?<![A-Za-z])(?:section|slice|sec)s?[ _-]{0,3}(?:(?:no|nr)\.?|#)?[ _-]{0,3}\d/i;
/** numbers that name something else: the animal, a region, a channel, a magnification or a size */
const OTHERS = new RegExp(
  '(?<![A-Za-z])(?:sub|subject|mouse|mice|rat|monkey|animal|case|brain|id|region|roi|r|m|ch|channel|scene|series)[ _-]?\\d+(?![A-Za-z0-9])' +
    '|(?<![A-Za-z0-9])\\d+(?:\\.\\d+)?(?:x|um|µm|nm)(?![A-Za-z0-9])',
  'gi',
);
const only = (text: string, x: RegExp): string | undefined => {
  const all = Array.from(text.matchAll(x), (m) => String(Number(m[1])));
  return all.length === 1 ? all[0] : undefined; // twice the same number is no better: "S3-s3" stands beside "S3-s1"
};
/**
 * The section a path names, or undefined: a wrong guess is worse than none. The words section, slice and sec come first, in the name
 * and then in its folders. A bare "s012" counts in the name only, when it is the one such number and no other number could be the section.
 */
function guessSection(parts: readonly string[]): string | undefined {
  const texts = parts.map((p) => p.replace(DATES, '§'));
  if (texts.some((t) => SLIDE.test(t))) return undefined;
  for (const t of texts) if (WORD.test(t)) return only(t, SECTION);
  const name = texts[0]!;
  const rest = name.replace(OTHERS, '§').replace(BARE, '§');
  return /\d/.test(rest) ? undefined : only(name, BARE);
}
/** What a path that is not a BIDS name says by itself: a known contrast as a word in the name or a folder, and "section 12" or "s012". */
export function guessFacts(path: string): Facts {
  const parts = [stemOf(path), ...path.split('/').slice(0, -1).reverse()];
  const section = guessSection(parts);
  for (const p of parts) {
    const words = p
      .replace(/(bright|dark)[ _-]field/gi, '$1field')
      .split(/[^A-Za-z0-9&]+/)
      .filter(Boolean);
    const hit = words.find((w) => Object.hasOwn(CONTRASTS, w.toLowerCase()));
    if (hit) return { ...(section !== undefined ? { section } : {}), contrast: contrastName(hit) };
  }
  return section !== undefined ? { section } : {};
}

/**
 * What is said about an image with a change to it. `from` speaks of the position too: naming the section does not make an assumed
 * position a stated one.
 */
export const said = (was: Facts, change: Facts): Facts => ({
  ...was,
  ...('position' in change ? { order: undefined } : {}), // a person's place goes before the order of the data
  ...change,
  from: 'position' in change || was.position === undefined ? 'stated' : was.from,
});

const PLACE = /\{(section|contrast|position)\}|\*+/g;
const quoted = (t: string) => t.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** a section is a number, whole: "012", "12a", "3-2", with or without "s" or "section" before it; not a magnification ("10x") */
const FIELD_SECTION = '(?:(?<![A-Za-z])(?:section|slice|sec|s)[ _-]?)?(\\d+(?:[-.]\\d+)*(?:[a-z](?![A-Za-z]))?)(?!\\d)(?<!\\dx)';
/**
 * A pattern on names, such as `*_{section}_{contrast}`: `*` is any text, as much of it as fits. It is held against the name without its
 * ending, or against the whole path when it has a `/`. Throws, with words for the person, when it is not a pattern.
 */
export function namePattern(pattern: string): (path: string) => Facts | null {
  const p = pattern.trim();
  const keys: FactKey[] = [];
  let re = '';
  let at = 0;
  const places = [...p.matchAll(PLACE)];
  places.forEach((m, i) => {
    const before = p.slice(at, m.index);
    re += quoted(before);
    at = m.index + m[0].length;
    const key = m[1] as FactKey | undefined;
    if (!key) return void (re += '.*');
    if (keys.includes(key)) throw new Error(`{${key}} stands twice in the pattern`);
    keys.push(key);
    // beside `*` a field takes the whole number or word, not what `*` leaves of it
    const open = i > 0 && !before;
    const next = places[i + 1];
    const star = next?.index === at && next[0].startsWith('*');
    if (key === 'contrast') re += `${open ? '(?<![A-Za-z])' : ''}([^/]+?)${star ? '(?![A-Za-z0-9])' : ''}`;
    else if (key === 'position') re += `${open ? '(?<!\\d|\\d\\.)' : ''}(\\d+(?:\\.\\d+)?)(?!\\.?\\d)`;
    else re += `${open ? '(?<!\\d|\\d[-.])' : ''}${FIELD_SECTION}${star ? '(?![-.]\\d|[xµ]|um)' : ''}`;
  });
  if (/[{}]/.test(p.replace(PLACE, ''))) throw new Error('the pattern knows {section}, {contrast}, {position} and *');
  if (!keys.length) throw new Error('put {section}, {contrast} or {position} where the name says it');
  const whole = p.includes('/');
  const x = new RegExp(`^${re}${quoted(p.slice(at))}$`, 'i');
  return (path) => {
    const m = x.exec(whole ? path.slice(0, path.lastIndexOf('/') + 1) + stemOf(path) : stemOf(path));
    if (!m) return null;
    const out: Facts = {};
    keys.forEach((k, i) => {
      const v = m[i + 1]!;
      if (k === 'position') out.position = Number(v);
      else if (k === 'contrast') out.contrast = contrastName(v);
      else out.section = /^\d+$/.test(v) ? String(BigInt(v)) : v; // "012" is section 12, as in a guess
    });
    return out;
  };
}
/** The first, the middle and the last of the names a pattern reads, in words, so that a wrong reading is seen before it is used. */
export function patternSample(hits: readonly (readonly [name: string, facts: Facts])[]): string {
  const n = hits.length;
  const which: [string, number][] = [
    ['First', 0],
    ['Middle', n >> 1],
    ['Last', n - 1],
  ];
  return which
    .filter(([w]) => n > (w === 'First' ? 0 : w === 'Last' ? 1 : 2))
    .map(([w, i]) => {
      const [name, f] = hits[i]!;
      const what = (['section', 'contrast', 'position'] as const).filter((k) => f[k] !== undefined).map((k) => `${k} ${f[k]}`);
      return `${w}: ${name}: ${what.join(', ')}.`;
    })
    .join(' ');
}

/** Positions from the numbers of the sections: the first at 0, `um` from one number to the next. Null when a section has no number. */
export function positionsFrom(sections: readonly (string | undefined)[], um: number): number[] | null {
  const n = sections.map((s) => {
    const m = s === undefined ? null : /^\D*(\d+)\D*$/.exec(s);
    return m ? Number(m[1]) : NaN;
  });
  if (!n.length || n.some(Number.isNaN)) return null;
  const first = n.reduce((a, b) => Math.min(a, b));
  return n.map((v) => +((v - first) * um).toFixed(6));
}

/** Order for a stack: by position (where the data state an order: by that), section or contrast, and within the same one by the other two, then by path. */
const TIES: Record<string, readonly (FactKey | 'order')[]> = {
  position: ['order', 'position', 'section', 'contrast'],
  section: ['section', 'position', 'contrast'],
  contrast: ['contrast', 'position', 'section'],
};
export function inStackOrder<T extends { path: string; facts: Facts }>(items: readonly T[], key: string): T[] {
  const keys = TIES[key] ?? [];
  return [...items].sort((a, b) => {
    for (const k of keys) {
      const [x, y] = [a.facts[k], b.facts[k]];
      if (x === y) continue;
      if (x === undefined || y === undefined) return x === undefined ? 1 : -1;
      const d = typeof x === 'number' && typeof y === 'number' ? x - y : byName(String(x), String(y));
      if (d) return d;
    }
    return byName(a.path, b.path);
  });
}

/** The planes of a stack with what the person said about them; an empty answer takes away what a name said. */
export const withFacts = (planes: readonly PlaneInfo[], facts: readonly (Facts | undefined)[]): PlaneInfo[] =>
  planes.map((p, i) => {
    const f = { ...facts[i] };
    delete f.order; // the planes are in order by now
    return { ...p, ...f } as PlaneInfo;
  });
