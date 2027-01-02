// The ontology service (OLS4 of EBI, where the label picker of Annotate looks for terms), answered from a record in the browser tests (#414).
// watchCsp (csp_watch.mjs) calls stubOntology on every context a test opens: every search gets the recorded answer to one search, and the two
// ontologies say the recorded release. A test that needs other answers (label_sources_test) adds its own route: the one added last comes first.
// The record is ontology_answers.json; ontology_answers_test.mjs compares its form with the real service every night.
import fs from 'node:fs';

export const answers = JSON.parse(fs.readFileSync(new URL('./ontology_answers.json', import.meta.url), 'utf8'));
/** the recorded answer for an address of the service, or null */
export function recordedAnswer(url) {
  const [, id] = /^\/ols4\/api\/ontologies\/([a-z]+)$/.exec(new URL(url).pathname) || [];
  return new URL(url).pathname === '/ols4/api/search' ? answers.search : answers.ontologies[id] || null;
}
const has = new WeakSet();
export async function stubOntology(ctx) {
  if (has.has(ctx)) return;
  has.add(ctx);
  await ctx.route('https://www.ebi.ac.uk/**', (route) => {
    const a = recordedAnswer(route.request().url());
    return route.fulfill({ status: a ? 200 : 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(a || {}) }).catch(() => {});   // the page may have gone
  });
}
