// Search for an anatomical name in the lists of terms that scripts/build_terms.py puts next to the site (terms/<id>.json). Nothing is
// sent anywhere: a list is loaded once and searched here. Pure but for `loadTerms`.
import type { ShapeLabel } from '../../../annotate/src/trace.js';

export interface TermList {
  id: string;
  title: string;
  prefix: string;
  /** the address of a term is this and its local id */
  iri: string;
  version: string;
  license: string;
  credit: string;
  /** local id, name, abbreviation, synonyms, index of its parent or -1 */
  terms: [string, string, string, string[], number][];
}
export const TERM_LISTS = ['homba', 'uberon'] as const;

export function readTerms(x: unknown): TermList {
  const j = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const text = (k: string) => (typeof j[k] === 'string' ? (j[k] as string).slice(0, 400) : '');
  const rows = Array.isArray(j.terms) ? j.terms : [];
  if (j.v !== 1 || !/^[A-Za-z]+$/.test(text('prefix')) || !/^https?:\/\//.test(text('iri')) || !rows.length)
    throw new Error('not a list of terms');
  return {
    id: text('id'),
    title: text('title'),
    prefix: text('prefix'),
    iri: text('iri'),
    version: text('version'),
    license: text('license'),
    credit: text('credit'),
    terms: rows as TermList['terms'],
  };
}
/** The lists that this site has; a list that is missing is left out. */
export async function loadTerms(base: string): Promise<TermList[]> {
  const got = await Promise.all(
    TERM_LISTS.map(async (id) => {
      try {
        const r = await fetch(new URL(`terms/${id}.json`, base));
        return r.ok ? readTerms(await r.json()) : null;
      } catch {
        return null;
      }
    }),
  );
  return got.filter((t): t is TermList => !!t);
}

export interface TermHit {
  label: ShapeLabel;
  abbreviation: string;
  /** what the term is part of */
  parent: string;
  /** the synonym or abbreviation that matched, when the name did not */
  by: string;
}
const ROMAN: Record<string, string> = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6' };
/** lower case, without accents and signs; the number of a layer in one way of writing (IVCb and 4Cb are the same) */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/α/g, 'a')
    .replace(/β/g, 'b')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\b(iii|ii|iv|vi|i|v)([abc][ab]?)?\b/g, (_, r: string, part = '') => ROMAN[r]! + part);
/** other ways to say a name, as people write them; only those that the lists do not hold themselves */
const ALSO: readonly (readonly [RegExp, string])[] = [
  [/^d?lgn$/, 'lateral geniculate nucleus'],
  [/^mgn$/, 'medial geniculate'],
  [/^stn$/, 'subthalamic nucleus'],
  [/^(nbm|nucleus basalis( of meynert)?)$/, 'basal nucleus of meynert'],
  [/^snc|snpc$/, 'substantia nigra compact'],
  [/^snr|snpr$/, 'substantia nigra reticular'],
  [/^gpi$/, 'globus pallidus internal'],
  [/^gpe$/, 'globus pallidus external'],
  [/^nacc$/, 'nucleus accumbens'],
  [/^lc$/, 'locus coeruleus'],
  [/^pag$/, 'periaqueductal gray'],
  [/^(wm|gm)$/, 'white matter'],
  [/^granule (cell )?layer$/, 'dentate gyrus granule cell layer'],
];
/** a few letters wrong: insertions, losses, changes and swaps of neighbors, counted up to `most` */
export function typos(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let [before, last]: number[][] = [[], Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let k = 1; k <= b.length; k++) {
      row[k] = Math.min(last![k]! + 1, row[k - 1]! + 1, last![k - 1]! + (a[i - 1] === b[k - 1] ? 0 : 1));
      if (i > 1 && k > 1 && a[i - 1] === b[k - 2] && a[i - 2] === b[k - 1]) row[k] = Math.min(row[k]!, before![k - 2]! + 1);
    }
    [before, last] = [last!, row];
  }
  return last![b.length]!;
}
/** every word of the query is a word of the name, with a letter or two wrong */
function near(name: string, q: string): boolean {
  const words = norm(name).split(' ');
  return q.split(' ').every((w) => {
    const most = w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0;
    return words.some((v) => v.startsWith(w) || (most > 0 && (typos(w, v, most) <= most || typos(w, v.slice(0, w.length), most) <= most)));
  });
}
const CORTEX = /\b(ncx|neocortex|cortical layer|cerebral cortex)\b/;
/** how well a name fits: 5 the same, 4 starts with it, 3 every word starts a word of it, 2 holds it, 0 not */
export function fit(name: string, q: string): number {
  const n = norm(name);
  if (!q || !n) return 0;
  if (n === q) return 5;
  if (n.startsWith(q + ' ')) return 4.2;
  if (q.length > 2 && n.startsWith(q)) return 4;
  const words = n.split(' ');
  if (q.split(' ').every((w) => words.some((v) => v.startsWith(w)))) return 3;
  return q.length > 3 && n.includes(q) ? 2 : 0;
}
export function searchTerms(lists: readonly TermList[], query: string, max = 12): TermHit[] {
  const typed = norm(query);
  if (typed.length < 2) return [];
  const asks = [typed, ...ALSO.filter(([r]) => r.test(typed)).map(([, t]) => norm(t))];
  // "layer 4" means the cortex first, not the layers of other structures
  const layer = /\blayers? \d/.test(typed);
  const found: { hit: TermHit; s: number; n: number }[] = [];
  const pass = (q: string, bend: boolean) => {
    for (const l of lists)
      for (const [id, name, abbr, syn, up] of l.terms) {
        const how = (n: string) => (bend ? (near(n, q) ? 1 : 0) : fit(n, q));
        let s = how(name) * 2;
        let by = '';
        if (!bend && norm(abbr) === q && s < 9.5) [s, by] = [9.5, abbr];
        for (const y of syn) {
          const k = how(y) * 2 - 1;
          if (k > s) [s, by] = [k, y];
        }
        if (s <= 0) continue;
        if (layer && CORTEX.test(norm([name, ...syn].join(' | ')))) s += 4;
        const parent = up >= 0 ? (l.terms[up]?.[1] ?? '') : '';
        const label: ShapeLabel = {
          source: 'ontology',
          text: name,
          term: `${l.prefix}:${id}`,
          iri: l.iri + id,
          ontology: l.id,
          version: l.version,
        };
        if (!found.some((f) => f.hit.label.term === label.term))
          found.push({ hit: { label, abbreviation: abbr, parent, by }, s, n: name.length });
      }
  };
  for (const q of asks) pass(q, false);
  if (!found.length) pass(typed, true);
  return found
    .sort((a, b) => b.s - a.s || a.n - b.n)
    .slice(0, max)
    .map((f) => f.hit);
}
