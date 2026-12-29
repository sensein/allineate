// The recorded answers of the ontology service (ontology_answers.json) against the service itself, without a browser (#414). The browser tests
// get them from the record (ontology_stub.mjs), so this test is what tells us when the form of the real answers has changed.
//   node tests/browser/ontology_answers_test.mjs            compare: one search and the two ontologies, 3 requests
//   node tests/browser/ontology_answers_test.mjs --write    write the record again: when the nightly check names a difference, and a person agrees
//                                                       that the service has changed
// The terms and the releases may change; what the page reads out of them may not. It runs every night in .github/workflows/live-check.yml, whose
// tests are those that name process.env.LIVE; a failure goes into its issue.
// Env: RESULT_JSON
import fs from 'node:fs';
import { ONTOLOGIES, olsOntologyUrl, olsSearchUrl, olsVersion, parseOlsSearch } from '../../packages/app/site/labels.js';
import { answers, recordedAnswer } from './ontology_stub.mjs';

const FOR = 'hilus', TERM = 'UBERON:0002136', KEEP = 5, WAITS = [0, 10000, 30000], LIMIT = 30000;   // the first terms of one search are enough; ms before each try, and for one
const onts = Object.keys(ONTOLOGIES), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(url) {                                                           // as the page asks: { json, open: whether a page may read it }, or { why }
  let why = '';
  for (const wait of WAITS) {
    await sleep(wait);
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(LIMIT) });
      if (r.ok) return { json: await r.json(), open: r.headers.get('access-control-allow-origin') === '*' };
      why = `status ${r.status}`;
    } catch (e) { why = e.message; }
  }
  return { why };
}
const search = await ask(olsSearchUrl(FOR, onts)), about = Object.fromEntries(await Promise.all(onts.map(async (o) => [o, await ask(olsOntologyUrl(o))])));
const all = [['search', search], ...Object.entries(about)], silent = all.filter(([, a]) => a.why).map(([n, a]) => `${n}: ${a.why}`);

if (process.argv.includes('--write')) {
  if (silent.length) { console.error(`no answer, nothing is written: ${silent.join(' ; ')}`); process.exit(1); }
  const { response } = search.json;
  fs.writeFileSync(new URL('./ontology_answers.json', import.meta.url), `${JSON.stringify({
    what: `Answers of the EBI Ontology Lookup Service (OLS4): the first ${KEEP} terms for "${FOR}" (Uberon and Cell Ontology, CC BY), and the release of each ontology. Written by ontology_answers_test.mjs --write, which says when.`,
    search: { response: { ...response, docs: response.docs.slice(0, KEEP) } },
    ontologies: Object.fromEntries(onts.map((o) => { const { id, version, versionIri } = about[o].json.config; return [o, { config: { id, version, versionIri } }]; })),
  }, null, 1)}\n`);
  console.log('written'); process.exit(0);
}

const checks = [], check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
check('the ontology service answers, and a page may read it', !silent.length && all.every(([, a]) => a.open), silent.join(' ; ') || JSON.stringify(all.map(([n, a]) => [n, a.open])));
const hits = parseOlsSearch(search.json, onts), was = parseOlsSearch(recordedAnswer(olsSearchUrl(FOR, onts)), onts);
check('the page reads terms out of a real search, as out of the recorded one', hits.length >= KEEP && was.length === KEEP && [hits, was].every((l) => l.some((h) => h.term === TERM)), `${hits.length} terms, ${was.length} recorded; ${JSON.stringify(hits[0] ?? null)}`);
const form = (d) => Object.entries(d ?? {}).map(([k, v]) => `${k}: ${typeof v}`).sort().join(', '), doc = (a) => form(a?.response?.docs?.[0]);
check('a term of a real search has the form of a recorded one', doc(answers.search) && doc(search.json) === doc(answers.search), `${doc(search.json)}${doc(search.json) === doc(answers.search) ? '' : `; recorded: ${doc(answers.search)}`}`);
const releases = onts.map((o) => [o, olsVersion(about[o].json), olsVersion(recordedAnswer(olsOntologyUrl(o)))]);
check('the page reads the release of each ontology', releases.every(([, now, then]) => [now, then].every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v ?? ''))), releases.map(([o, now, then]) => `${o} ${now}, recorded ${then}`).join(' ; '));
if (process.env.RESULT_JSON) fs.writeFileSync(process.env.RESULT_JSON, JSON.stringify({ checks }));
const bad = checks.filter((c) => !c.ok).length;
console.log(`${checks.length - bad} of ${checks.length} passed`);
process.exit(bad ? 1 : 0);
