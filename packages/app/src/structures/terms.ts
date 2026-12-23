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
const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
/** how well a name fits: 5 the same, 4 starts with it, 3 every word starts a word of it, 2 holds it, 0 not */
export function fit(name: string, q: string): number {
  const n = norm(name);
  if (!q || !n) return 0;
  if (n === q) return 5;
  if (n.startsWith(q + ' ') || (q.length > 2 && n.startsWith(q))) return 4;
  const words = n.split(' ');
  if (q.split(' ').every((w) => words.some((v) => v.startsWith(w)))) return 3;
  return q.length > 3 && n.includes(q) ? 2 : 0;
}
export function searchTerms(lists: readonly TermList[], query: string, max = 12): TermHit[] {
  const q = norm(query);
  if (q.length < 2) return [];
  const found: { hit: TermHit; s: number; n: number }[] = [];
  for (const l of lists)
    for (const [id, name, abbr, syn, up] of l.terms) {
      let s = fit(name, q) * 2;
      let by = '';
      if (norm(abbr) === q && s < 9.5) [s, by] = [9.5, abbr];
      for (const y of syn) {
        const k = fit(y, q) * 2 - 1;
        if (k > s) [s, by] = [k, y];
      }
      if (s <= 0) continue;
      const parent = up >= 0 ? (l.terms[up]?.[1] ?? '') : '';
      const label: ShapeLabel = {
        source: 'ontology',
        text: name,
        term: `${l.prefix}:${id}`,
        iri: l.iri + id,
        ontology: l.id,
        version: l.version,
      };
      found.push({ hit: { label, abbreviation: abbr, parent, by }, s, n: name.length });
    }
  return found
    .sort((a, b) => b.s - a.s || a.n - b.n)
    .slice(0, max)
    .map((f) => f.hit);
}
