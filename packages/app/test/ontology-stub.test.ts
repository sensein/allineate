// tests/browser/ontology_stub.mjs (issue #414): the ontology service, answered from a record in the browser tests. The page's own code reads the
// recorded answers here; ontology_answers_test.mjs compares them with the real service every night.
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { olsOntologyUrl, olsSearchUrl, olsVersion, ONTOLOGIES, parseOlsSearch } from '@allineate/annotate';

type Route = { request: () => { url: () => string }; fulfill: (a: { status: number; body: string }) => Promise<void> };
const file = fileURLToPath(new URL('../../../tests/browser/ontology_stub.mjs', import.meta.url));
const { stubOntology } = (await import(/* @vite-ignore */ file)) as { stubOntology: (ctx: object) => Promise<void> };

it('every search gets terms, each ontology its release, and anything else 404', async () => {
  const routes: ((r: Route) => unknown)[] = [];
  const ctx = { route: async (_: string, fn: (r: Route) => unknown) => void routes.push(fn) };
  await stubOntology(ctx);
  await stubOntology(ctx); // once for each context
  expect(routes.length).toBe(1);
  const ask = async (url: string) => {
    let a = { status: 0, body: '' };
    await routes[0]!({ request: () => ({ url: () => url }), fulfill: async (x) => void (a = x) });
    return { status: a.status, json: JSON.parse(a.body) as unknown };
  };
  const onts = Object.keys(ONTOLOGIES);
  for (const q of ['hilus', 'something else']) {
    const { status, json } = await ask(olsSearchUrl(q, onts));
    expect([status, parseOlsSearch(json).map((h) => h.term)[0]]).toEqual([200, 'UBERON:0002136']);
  }
  for (const o of onts) expect(olsVersion((await ask(olsOntologyUrl(o))).json)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect((await ask('https://www.ebi.ac.uk/ols4/api/other')).status).toBe(404);
});
