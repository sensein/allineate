// What a stack of sections needs to know about each image (issue #269): which section it shows, in which contrast, and where along the
// cut. Read from names where they say it, from a pattern the person gives, or typed. Pure.
import type { PlaneInfo } from '@hwseg/core';
import { byName, stemOf } from './bids.js';

export interface Facts {
  section?: string | undefined;
  contrast?: string | undefined;
  /** um along the cut */
  position?: number | undefined;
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
export const contrastName = (word: string): string => CONTRASTS[word.toLowerCase()] ?? word;

/** What a path that is not a BIDS name says by itself: a known contrast as a word in the name or a folder, and "section 12" or "s012". */
export function guessFacts(path: string): Facts {
  const out: Facts = {};
  const parts = path.split('/').slice(0, -1);
  parts.push(stemOf(path));
  for (const p of parts.reverse()) {
    const text = p.replace(/(bright|dark)[ _-]field/gi, '$1field');
    const words = text.split(/[^A-Za-z0-9&]+/).filter(Boolean);
    if (out.contrast === undefined) {
      const hit = words.find((w) => Object.hasOwn(CONTRASTS, w.toLowerCase()));
      if (hit) out.contrast = contrastName(hit);
    }
    if (out.section === undefined) {
      const m = /(?:^|[^A-Za-z])(?:sections?|slices?|sec|s)[ _-]?(\d{1,5})(?![A-Za-z0-9])/i.exec(text);
      if (m) out.section = String(Number(m[1]));
    }
  }
  return out;
}

const PLACE = /\{(section|contrast|position)\}|\*/g;
/**
 * A pattern on names, such as `*_{section}_{contrast}`: `*` is any text. It is held against the name without its ending, or against the
 * whole path when it has a `/`. Throws, with words for the person, when it is not a pattern.
 */
export function namePattern(pattern: string): (path: string) => Facts | null {
  const p = pattern.trim();
  const keys: FactKey[] = [];
  let re = '';
  let at = 0;
  for (const m of p.matchAll(PLACE)) {
    re += p.slice(at, m.index).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    at = m.index + m[0].length;
    const key = m[1] as FactKey | undefined;
    if (!key) re += '.*?';
    else if (keys.includes(key)) throw new Error(`{${key}} stands twice in the pattern`);
    else {
      keys.push(key);
      re += key === 'position' ? '(\\d+(?:\\.\\d+)?)' : '([^/]+?)';
    }
  }
  const rest = p.slice(at);
  if (/[{}]/.test(p.replace(PLACE, ''))) throw new Error('the pattern knows {section}, {contrast}, {position} and *');
  if (!keys.length) throw new Error('put {section}, {contrast} or {position} where the name says it');
  const whole = p.includes('/');
  const x = new RegExp(`^${re}${rest.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}$`, 'i');
  return (path) => {
    const m = x.exec(whole ? path.slice(0, path.lastIndexOf('/') + 1) + stemOf(path) : stemOf(path));
    if (!m) return null;
    const out: Facts = {};
    keys.forEach((k, i) => {
      const v = m[i + 1]!;
      if (k === 'position') out.position = Number(v);
      else out[k] = k === 'contrast' ? contrastName(v) : v;
    });
    return out;
  };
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

/** Order for a stack: by position, section or contrast, and within the same one by the other two, then by path. */
const TIES: Record<string, readonly FactKey[]> = {
  position: ['position', 'section', 'contrast'],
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
  planes.map((p, i) => ({ ...p, ...facts[i] }) as PlaneInfo);
