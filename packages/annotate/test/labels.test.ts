import { describe, expect, it } from 'vitest';
import {
  CURIE_RE,
  labelKey,
  matchScore,
  olsOntologyUrl,
  olsSearchUrl,
  olsVersion,
  paletteLists,
  parseOlsSearch,
  pushRecent,
  sanitizeLabel,
  sourceBadge,
  suggestLabels,
  termLabel,
  textLabel,
} from '../src/index.js';

// labels from a list, an ontology or free text (issue #148)
const OLS = {
  response: {
    docs: [
      {
        iri: 'http://purl.obolibrary.org/obo/UBERON_0000956',
        ontology_name: 'uberon',
        label: 'cerebral cortex',
        obo_id: 'UBERON:0000956',
        is_defining_ontology: true,
      },
      // the same term again, as imported into CL
      { iri: 'http://purl.obolibrary.org/obo/UBERON_0000956', ontology_name: 'cl', label: 'cerebral cortex', obo_id: 'UBERON:0000956' },
      // a term of another ontology imported into CL: not offered
      { iri: 'https://purl.brain-bican.org/ontology/mbao/MBA_688', ontology_name: 'cl', label: 'Cerebral cortex', obo_id: 'MBA:688' },
      { iri: 'http://purl.obolibrary.org/obo/CL_0000598', ontology_name: 'cl', label: 'pyramidal  neuron', obo_id: 'CL:0000598' },
      // malformed answers are dropped
      { iri: 'javascript:alert(1)', label: 'x', obo_id: 'CL:1' },
      { iri: 'http://purl.obolibrary.org/obo/CL_2', label: '', obo_id: 'CL:2' },
      { iri: 'http://purl.obolibrary.org/obo/CL_3', label: 'no curie', obo_id: 'CL 3' },
      null,
    ],
  },
};

describe('ontology lookup (OLS4 answers)', () => {
  it('parses a search: each term once, only terms the searched ontologies define, well formed', () => {
    const hits = parseOlsSearch(OLS);
    expect(hits).toEqual([
      { term: 'UBERON:0000956', iri: 'http://purl.obolibrary.org/obo/UBERON_0000956', text: 'cerebral cortex', ontology: 'uberon' },
      { term: 'CL:0000598', iri: 'http://purl.obolibrary.org/obo/CL_0000598', text: 'pyramidal neuron', ontology: 'cl' },
    ]);
    expect(parseOlsSearch(OLS, ['cl']).map((h) => h.term)).toEqual(['CL:0000598']);
    expect(parseOlsSearch({})).toEqual([]);
    expect(parseOlsSearch(null)).toEqual([]);
  });
  it('reads the ontology release: its version, else the date in its version IRI', () => {
    expect(olsVersion({ config: { version: '2026-11-05' } })).toBe('2026-11-05');
    expect(
      olsVersion({ config: { version: null, versionIri: 'http://purl.obolibrary.org/obo/uberon/releases/2026-11-05/uberon.owl' } }),
    ).toBe('2026-11-05');
    expect(olsVersion({ config: { versionIri: 'http://example.org/v7' } })).toBe('http://example.org/v7');
    expect(olsVersion({})).toBeNull();
    expect(olsVersion('x')).toBeNull();
  });
  it('builds the request URLs (classes in the chosen ontologies; the query is encoded)', () => {
    const u = new URL(olsSearchUrl(' cortex & "layer" ', ['uberon', 'cl', 'nope']));
    expect(u.origin + u.pathname).toBe('https://www.ebi.ac.uk/ols4/api/search');
    expect(u.searchParams.get('q')).toBe('cortex & "layer"');
    expect(u.searchParams.get('ontology')).toBe('uberon,cl');
    expect(u.searchParams.get('type')).toBe('class');
    expect(olsOntologyUrl('cl')).toBe('https://www.ebi.ac.uk/ols4/api/ontologies/cl');
  });
  it('a term label carries CURIE, IRI, ontology and version, and the schema accepts it', () => {
    const [h] = parseOlsSearch(OLS);
    const l = termLabel(h!, '2026-11-05', 5);
    expect(l).toEqual({
      source: 'ontology',
      text: 'cerebral cortex',
      term: 'UBERON:0000956',
      iri: 'http://purl.obolibrary.org/obo/UBERON_0000956',
      ontology: 'uberon',
      version: '2026-11-05',
      class: 5,
    });
    expect(sanitizeLabel(l)).toEqual(l);
    expect(termLabel(h!, null)).not.toHaveProperty('version');
    expect(CURIE_RE.test('UBERON:0000956') && !CURIE_RE.test('UBERON:') && !CURIE_RE.test(':1')).toBe(true);
  });
});

describe('lists, free text, recent labels', () => {
  const lists = paletteLists({ regions: [5, 6, 1] }, (c) => ({ 5: 'cortex', 6: 'white_matter', 1: 'background' })[c] ?? String(c));
  it('the class palettes are named lists', () => {
    expect(lists).toEqual([
      {
        id: 'regions',
        name: 'regions',
        items: [
          { text: 'cortex', class: 5 },
          { text: 'white_matter', class: 6 },
          { text: 'background', class: 1 },
        ],
      },
    ]);
  });
  it('free text is trimmed and capped; empty text is no label', () => {
    expect(textLabel('  my   odd\tregion ')).toEqual({ source: 'text', text: 'my odd region' });
    expect(textLabel('x'.repeat(300), 5)!.text).toHaveLength(256);
    expect(textLabel('   ')).toBeNull();
  });
  it('keys: the term when there is one, else the list item or the text', () => {
    expect(labelKey({ source: 'ontology', text: 'a', term: 'CL:1' })).toBe('term:CL:1');
    expect(labelKey({ source: 'text', text: 'Cortex', term: 'UBERON:1' })).toBe('term:UBERON:1');
    expect(labelKey({ source: 'list', list: 'regions', text: 'cortex' })).toBe('list:regions:cortex');
    expect(labelKey({ source: 'text', text: 'Cortex' })).toBe('text:cortex');
  });
  it('recent labels: newest first, each once, invalid ones dropped, bounded', () => {
    const a = textLabel('a')!;
    const b = textLabel('b')!;
    const r = pushRecent([b, a, { source: 'bad' }, 'junk'], a, 2);
    expect(r).toEqual([a, b]);
    expect(
      pushRecent(
        Array.from({ length: 30 }, (_, i) => textLabel('t' + i)),
        b,
      ),
    ).toHaveLength(20);
  });
  it('source badges', () => {
    expect(sourceBadge({ source: 'ontology', text: 'x', term: 'CL:1', iri: 'http://x', ontology: 'cl' })).toBe('CL');
    expect(sourceBadge({ source: 'list', text: 'x', list: 'regions' })).toBe('regions');
    expect(sourceBadge({ source: 'text', text: 'x' })).toBe('text');
  });
});

describe('the picker: recent, list, ontology, then free text', () => {
  const list = paletteLists({ regions: [5, 6] }, (c) => (c === 5 ? 'cortex' : 'white_matter'))[0]!;
  const hits = parseOlsSearch(OLS);
  it('ranks whole-text, prefix, word-prefix, substring matches', () => {
    expect([
      matchScore('cortex', 'cortex'),
      matchScore('cortex', 'cor'),
      matchScore('cerebral cortex', 'cor'),
      matchScore('neocortex', 'cor'),
      matchScore('x', 'cor'),
    ]).toEqual([4, 3, 2, 1, 0]);
    expect(matchScore('white_matter', 'white m')).toBe(3);
  });
  it('merges the sources, each label once, free text last', () => {
    const recent = [termLabel(hits[0]!, '2026-11-05'), textLabel('cortex blob')!];
    const s = suggestLabels('cort', { recent, list, hits });
    expect(s.map((x) => [x.kind, x.label.text])).toEqual([
      ['recent', 'cortex blob'], // a prefix match ranks above a word-prefix match
      ['recent', 'cerebral cortex'],
      ['list', 'cortex'],
      ['ontology', 'pyramidal neuron'], // OLS ranked its own hits for the query: kept as they are
      ['text', 'cort'],
    ]);
    // the ontology hit was already a recent label (same term): listed once
    expect(s.filter((x) => x.label.term === 'UBERON:0000956')).toHaveLength(1);
    // a query that matches a suggestion exactly offers no free-text duplicate
    expect(suggestLabels('Cortex', { list }).map((x) => x.kind)).toEqual(['list']);
    // an empty query lists recent labels and the whole list
    expect(suggestLabels('', { recent, list }).map((x) => x.label.text)).toEqual([
      'cerebral cortex',
      'cortex blob',
      'cortex',
      'white_matter',
    ]);
    // ontology hits get their ontology's version
    const cl = suggestLabels('pyr', { hits, versions: { cl: 'v1' } }).find((x) => x.label.term === 'CL:0000598');
    expect(cl!.label).toMatchObject({ source: 'ontology', ontology: 'cl', version: 'v1' });
  });
});
