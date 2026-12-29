// tests/browser/archive_lists.mjs (issue #414): the archive's lists of files, answered from a record in the browser tests. The page's own check
// (`held` in packages/app/site/zarr.js) reads these answers here; archive_lists_test.mjs compares the record with the archive once a day.
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { Zarr } from '@legacy/zarr.js';

type Levels = Record<string, (number | string)[]>;
type Route = { request: () => { url: () => string }; fulfill: (a: { body: string }) => Promise<void>; fallback: () => void };
const file = fileURLToPath(new URL('../../../tests/browser/archive_lists.mjs', import.meta.url));
const { strips, recordedFiles, listOf, listsOf } = (await import(/* @vite-ignore */ file)) as {
  strips: Record<string, Levels>;
  recordedFiles: (url: string, record?: Record<string, Levels>) => string[] | null;
  listOf: (files: string[]) => { status: number; body: string };
  listsOf: (ctx: object) => Promise<object>;
};
const ID = '00000000-0000-0000-0000-00000000000a';
const WHOLE: Levels = { 4: [2, 2, 3], 5: [1, 1, 2], 6: [1, 1, 1] };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
/** what the page says about a strip of this grid, when the archive answers as `answer` does; and the lists it asked for */
async function page(id: string, grid: Levels, answer: (url: string) => string[] | null) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    return new Response(listOf(answer(url)!).body);
  });
  const z = new Zarr(id);
  const one = [1, 1, 1];
  z.levels = ['0', '1', '2', '3', '4', '5', '6'].map((path) => ({
    path,
    shape: (grid[path] ?? one) as number[],
    chunks: one,
    sp: one,
    tr: [0, 0, 0],
  }));
  return { said: await z.held(), asked };
}

it('the page reads a recorded strip as whole, from one list', async () => {
  const { said, asked } = await page(ID, WHOLE, (u) => recordedFiles(u, { [ID]: WHOLE }));
  expect([said, asked.length]).toEqual(['all', 1]);
});

it('... and one that lacks a piece, or has only the finest level, or no image at all, as such', async () => {
  const lacks: [Levels, string][] = [
    [{ ...WHOLE, 5: ['0/0/1'] }, 'part'],
    [{ 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] }, 'part'],
    [{ 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] }, 'none'],
  ];
  for (const [levels, says] of lacks) expect((await page(ID, WHOLE, (u) => recordedFiles(u, { [ID]: levels }))).said).toBe(says);
});

it('the page gets a clear answer for every strip of the record, and finds the one that holds only its finest level', async () => {
  const said: Record<string, string[]> = {};
  for (const [id, levels] of Object.entries(strips)) {
    const grid = Object.fromEntries(Object.entries(levels).filter(([, g]) => typeof g[0] === 'number'));
    (said[String((await page(id, grid, (u) => recordedFiles(u))).said)] ??= []).push(id);
  }
  expect(said.all!.length).toBeGreaterThan(400);
  expect(said.part).toContain('924410ea-f204-4559-930c-d77677b82a92');
  expect(said.null).toBeUndefined();
});

it('a strip that is not in the record, and a level that it does not say, are asked of the archive', async () => {
  const archive = 'https://dandiarchive.s3.amazonaws.com/?';
  const list = (id: string, from: number) =>
    archive + new URLSearchParams({ 'list-type': '2', prefix: `zarr/${id}/`, 'start-after': `zarr/${id}/${from}/` });
  const known = Object.keys(strips)[0]!;
  expect([list(ID, 4), list(known, 3), archive].map((u) => recordedFiles(u))).toEqual([null, null, null]);

  const routes: ((r: Route) => unknown)[] = [];
  const ctx = { route: async (_: RegExp, fn: (r: Route) => unknown) => void routes.push(fn) };
  await listsOf(ctx);
  await listsOf(ctx); // once for each context
  const went = async (id: string) => {
    let how = '';
    await routes[0]!({
      request: () => ({ url: () => list(id, 4) }),
      fulfill: async ({ body }) => void (how = body.includes('</ListBucketResult>') ? 'record' : body),
      fallback: () => void (how = 'archive'),
    });
    return how;
  };
  expect([routes.length, await went(ID), await went(known)]).toEqual([1, 'archive', 'record']);
});

it('the nightly check of the deployed site gets no recorded list', async () => {
  vi.stubEnv('LIVE', 'https://example.org/');
  const route = vi.fn();
  await listsOf({ route });
  expect(route).not.toHaveBeenCalled();
});
