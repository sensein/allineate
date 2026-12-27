// Annotation labels from a list, an ontology or free text (issue #148): the pure parts. No DOM, no network.
//
// - Lists: the class palettes of the label sets (tissue, regions, layers) are named lists; a list label links to its class.
// - Ontology: terms from UBERON (anatomy) and CL (cell types), looked up through the EBI Ontology Lookup Service (OLS4). This
//   module only parses OLS answers and builds label records; the page fetches and caches them. Nothing of an ontology is
//   vendored: a label stores the term's CURIE, IRI, label text, ontology id and version, so a reload needs no network.
// - Free text: anything typed (the fallback when nothing matches); it can be mapped to a term later.
// The label record itself (ShapeLabel) and its checks (sanitizeLabel) are in trace.ts.

import { CURIE_RE, IRI_RE, type ShapeLabel, sanitizeLabel } from './trace.js';
export * from './numbers.js';

/** The ontologies the label picker searches, with the CURIE prefix of the terms each one defines. */
export const ONTOLOGIES: Readonly<Record<string, { prefix: string; title: string }>> = {
  uberon: { prefix: 'UBERON', title: 'Uberon (anatomy)' },
  cl: { prefix: 'CL', title: 'Cell Ontology (cell types)' },
};
export const OLS_BASE = 'https://www.ebi.ac.uk/ols4/api';

/** One item of a named list: what a person sees and the segmentation class it stands for. */
export interface ListItem {
  text: string;
  class: number;
}
/** A named list of labels (a label set's class palette, or a project's own list). */
export interface LabelList {
  id: string;
  name: string;
  items: ListItem[];
}

/** The class palettes of the label sets as named lists (ids = label set names); `names` gives each class's display text. */
export function paletteLists(tasks: Record<string, readonly number[]>, names: (cls: number) => string): LabelList[] {
  return Object.entries(tasks).map(([id, classes]) => ({ id, name: id, items: classes.map((c) => ({ text: names(c), class: c })) }));
}

/** The label of one list item. */
export const itemLabel = (list: string, it: ListItem): ShapeLabel => ({ source: 'list', list, text: it.text, class: it.class });

/** A free-text label (trimmed, whitespace collapsed, at most 256 characters), or null when nothing is left. */
export function textLabel(text: string, cls?: number): ShapeLabel | null {
  const t = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 256);
  if (!t) return null;
  return { source: 'text', text: t, ...(cls !== undefined ? { class: cls } : {}) };
}

/** The ontology release of an OLS4 ontology record (GET /ontologies/{id}): its version, else the date in its version IRI. */
export function olsVersion(rec: unknown): string | null {
  if (!rec || typeof rec !== 'object') return null;
  const r = rec as Record<string, unknown>;
  const cfg = (r.config && typeof r.config === 'object' ? r.config : {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' && v.trim() && v.length <= 256 ? v.trim() : null);
  const v = s(cfg.version) ?? s(r.version);
  if (v) return v;
  const iri = s(cfg.versionIri);
  const m = iri && /(\d{4}-\d{2}-\d{2})/.exec(iri);
  return m ? m[1]! : iri;
}

/** One term found in an ontology. */
export interface OntologyHit {
  term: string;
  iri: string;
  text: string;
  ontology: string;
}

/**
 * The docs of an OLS4 search answer (GET /search) -> terms defined by the searched ontologies: each CURIE once (OLS lists a
 * term again for every ontology that imports it), only terms whose CURIE prefix is one of `ontologies`' own (so a UBERON
 * search does not offer terms of other ontologies imported into it), with a CURIE, an http(s) IRI and a label.
 */
export function parseOlsSearch(answer: unknown, ontologies: readonly string[] = Object.keys(ONTOLOGIES)): OntologyHit[] {
  const docs = (answer as { response?: { docs?: unknown } } | null)?.response?.docs;
  if (!Array.isArray(docs)) return [];
  const prefixes = new Map(ontologies.flatMap((o) => (ONTOLOGIES[o] ? [[ONTOLOGIES[o]!.prefix.toUpperCase(), o] as const] : [])));
  const out: OntologyHit[] = [];
  const seen = new Set<string>();
  for (const d of docs) {
    if (!d || typeof d !== 'object') continue;
    const r = d as Record<string, unknown>;
    const term = typeof r.obo_id === 'string' ? r.obo_id : '';
    const iri = typeof r.iri === 'string' ? r.iri : '';
    const text = typeof r.label === 'string' ? r.label.replace(/\s+/g, ' ').trim().slice(0, 256) : '';
    if (!CURIE_RE.test(term) || !IRI_RE.test(iri) || !text || seen.has(term)) continue;
    const ont = prefixes.get(term.split(':')[0]!.toUpperCase());
    if (!ont) continue;
    seen.add(term);
    out.push({ term, iri, text, ontology: ont });
  }
  return out;
}

/** The label of an ontology term (version: the ontology release, when known). */
export const termLabel = (h: OntologyHit, version?: string | null, cls?: number): ShapeLabel => ({
  source: 'ontology',
  text: h.text,
  term: h.term,
  iri: h.iri,
  ontology: h.ontology,
  ...(version ? { version } : {}),
  ...(cls !== undefined ? { class: cls } : {}),
});

/** The URL of an OLS4 term search (classes only, in the given ontologies). */
export function olsSearchUrl(q: string, ontologies: readonly string[], rows = 15): string {
  const p = new URLSearchParams({
    q: q.trim().slice(0, 128),
    ontology: ontologies.filter((o) => ONTOLOGIES[o]).join(','),
    type: 'class',
    rows: String(rows),
    fieldList: 'iri,label,obo_id,ontology_name,is_defining_ontology',
  });
  return `${OLS_BASE}/search?${p}`;
}
/** The URL of an ontology's OLS4 record (its version). */
export const olsOntologyUrl = (id: string): string => `${OLS_BASE}/ontologies/${encodeURIComponent(id)}`;

/** A key that identifies a label for recent lists and merges: the term when there is one, else source, list and text. */
export function labelKey(l: Pick<ShapeLabel, 'source' | 'text' | 'term' | 'list'>): string {
  if (l.term) return 'term:' + l.term;
  return l.source === 'list' ? `list:${l.list ?? ''}:${l.text}` : 'text:' + l.text.toLowerCase();
}

/** The labels of a stored list (recent labels from localStorage, say) that the schema accepts; anything else is dropped. */
export const cleanLabels = (xs: unknown): ShapeLabel[] =>
  Array.isArray(xs) ? xs.map((x) => sanitizeLabel(x)).filter((x): x is ShapeLabel => !!x) : [];

/** Recent labels: `l` first, without its earlier copy (labelKey), at most `max`; only labels the schema accepts are kept. */
export function pushRecent(recent: readonly unknown[], l: ShapeLabel, max = 20): ShapeLabel[] {
  const k = labelKey(l);
  return [l, ...cleanLabels(recent).filter((r) => labelKey(r) !== k)].slice(0, max);
}

/** One suggestion of the label picker. `kind` says where it came from (the badge a person sees). */
export interface Suggestion {
  kind: 'recent' | 'list' | 'ontology' | 'text';
  label: ShapeLabel;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[_\s]+/g, ' ')
    .trim();
/** How well `text` matches query `q` (0 = no match): whole text, then a prefix, then a word prefix, then a substring. */
export function matchScore(text: string, q: string): number {
  const t = norm(text);
  const n = norm(q);
  if (!n) return 1;
  if (t === n) return 4;
  if (t.startsWith(n)) return 3;
  if (t.split(' ').some((w) => w.startsWith(n))) return 2;
  return t.includes(n) ? 1 : 0;
}

/**
 * The picker's suggestions for query `q`: matching recent labels, then the active list's matching items, then ontology hits
 * (as OLS ranked them), each label once (labelKey); a free-text suggestion of the query itself comes last unless something
 * already has exactly that text. An empty query lists the recent labels and the whole active list.
 */
export function suggestLabels(
  q: string,
  {
    recent = [],
    list = null,
    hits = [],
    versions = {},
    max = 30,
  }: {
    recent?: readonly ShapeLabel[];
    list?: LabelList | null;
    hits?: readonly OntologyHit[];
    versions?: Record<string, string>;
    max?: number;
  },
): Suggestion[] {
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  const add = (kind: Suggestion['kind'], label: ShapeLabel) => {
    const k = labelKey(label);
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ kind, label });
  };
  const rank = <T>(xs: readonly T[], text: (x: T) => string) =>
    xs
      .map((x, i) => ({ x, i, s: matchScore(text(x), q) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map((r) => r.x);
  for (const r of rank(recent, (x) => x.text)) add('recent', r);
  if (list) for (const it of rank(list.items, (x) => x.text)) add('list', itemLabel(list.id, it));
  for (const h of hits) add('ontology', termLabel(h, versions[h.ontology]));
  const typed = textLabel(q);
  if (typed && !out.some((s) => norm(s.label.text) === norm(typed.text))) add('text', typed);
  return out.slice(0, max);
}

/** The badge text of a label's source: the list id, the ontology prefix, or "text". */
export function sourceBadge(l: ShapeLabel): string {
  if (l.source === 'ontology') return (l.term ?? '').split(':')[0] || l.ontology || 'ontology';
  if (l.source === 'list') return l.list ?? 'list';
  return 'text';
}
