// tests/browser/failed_requests.mjs (issue #414): which answers to the requests of a page fail a browser test. An error of the data archive's
// server that the page read again does not; everything else of 400 or more does.
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Watch = (target: EventEmitter, problems: string[], options?: { tag?: string; skip?: (r: { url(): string }) => boolean }) => void;
const file = fileURLToPath(new URL('../../../tests/browser/failed_requests.mjs', import.meta.url));
const { failedRequests, listProblems, ARCHIVE } = (await import(/* @vite-ignore */ file)) as {
  failedRequests: Watch;
  listProblems: (problems: string[]) => string;
  ARCHIVE: string;
};

const BLOCK = `${ARCHIVE}zarr/one/6/0/0/0/0/1`;
let page: EventEmitter;
let problems: string[];
let said: string[];
beforeEach(() => {
  [page, problems, said] = [new EventEmitter(), [], []];
  vi.spyOn(console, 'log').mockImplementation((s: string) => void said.push(s));
});
afterEach(() => vi.restoreAllMocks());
/** an answer, as Playwright tells it; `broken`: its bytes do not all come; `page`: it is a page or a frame that opens */
const answer = async (
  status: number,
  url: string,
  {
    range,
    broken,
    reason,
    method = 'GET',
    page: leaves = false,
  }: Partial<Record<'range' | 'reason' | 'method', string>> & { broken?: boolean; page?: boolean } = {},
) => {
  const request = { method: () => method, headers: () => (range ? { range } : {}), isNavigationRequest: () => leaves };
  const finished = async () => (broken ? new Error('the line broke') : null);
  page.emit('response', {
    url: () => url,
    status: () => status,
    request: () => request,
    headers: () => (reason ? { 'x-reason': reason } : {}),
    finished,
  });
  await new Promise((r) => setTimeout(r));
};

it('prints a server error of the archive that was read again, and does not count it', async () => {
  failedRequests(page, problems, { tag: 'A: ' });
  await answer(500, BLOCK);
  await answer(503, BLOCK);
  expect(problems).toEqual([`A: http 500: ${BLOCK}`, `A: http 503: ${BLOCK}`]);
  await answer(200, BLOCK);
  expect(problems).toEqual([]);
  expect(said).toEqual([`  read again with success: A: http 500: ${BLOCK}`, `  read again with success: A: http 503: ${BLOCK}`]);
});
it('counts a server error of the archive that stays', async () => {
  failedRequests(page, problems);
  await answer(200, BLOCK); // read before the error, not again
  await answer(500, BLOCK);
  await answer(200, `${BLOCK}0`); // another block
  await answer(206, BLOCK, { range: 'bytes=0-9' }); // a part of it
  await answer(200, BLOCK, { broken: true });
  await answer(200, BLOCK, { method: 'HEAD' }); // only whether it is there
  expect(problems).toEqual([`http 500: ${BLOCK}`]);
  expect(said).toEqual([]);
});
it('counts an answer of 4xx, from the archive too, whatever comes after it', async () => {
  failedRequests(page, problems);
  await answer(403, BLOCK);
  await answer(200, BLOCK);
  expect(problems).toEqual([`http 403: ${BLOCK}`]);
});
it('counts a server error of our own site, also when it was read again', async () => {
  const own = 'http://localhost:8000/virtual/slab/1';
  failedRequests(page, problems);
  await answer(503, own, { reason: 'could not read the block' });
  await answer(200, own);
  await answer(500, `http://localhost:8000/?from=${ARCHIVE}`);
  await answer(200, `http://localhost:8000/?from=${ARCHIVE}`);
  expect(problems).toEqual([`http 503: ${own} (could not read the block)`, `http 500: http://localhost:8000/?from=${ARCHIVE}`]);
});
it('takes out only the block that was read again', async () => {
  failedRequests(page, problems);
  await answer(500, BLOCK);
  await answer(500, `${BLOCK}0`);
  await answer(404, `${BLOCK}1`);
  await answer(200, BLOCK);
  expect(problems).toEqual([`http 500: ${BLOCK}0`, `http 404: ${BLOCK}1`]);
});
it('counts a server error that was read again only after the page was loaded again', async () => {
  failedRequests(page, problems);
  await answer(500, BLOCK);
  await answer(200, 'http://localhost:8000/', { page: true });
  await answer(200, BLOCK);
  expect(problems).toEqual([`http 500: ${BLOCK}`]);
  await answer(500, `${BLOCK}0`); // in the page that is open now
  await answer(200, `${BLOCK}0`);
  expect(problems).toEqual([`http 500: ${BLOCK}`]);
});
it('takes only the block itself for success: no redirect, no empty answer, no whole file for a part', async () => {
  failedRequests(page, problems);
  const range = 'bytes=0-9';
  await answer(500, BLOCK);
  for (const status of [204, 206, 304, 307]) await answer(status, BLOCK);
  await answer(503, BLOCK, { range });
  for (const status of [200, 204, 304, 307]) await answer(status, BLOCK, { range });
  expect(problems).toEqual([`http 500: ${BLOCK}`, `http 503: ${BLOCK}`]);
  await answer(206, BLOCK, { range });
  expect(problems).toEqual([`http 500: ${BLOCK}`]);
});
it('treats a block that our reader could not read in time like an error of the archive, and no other error of our own site', async () => {
  failedRequests(page, problems);
  const part = 'http://localhost:8000/virtual/1/slab/2/3/0-64_0-64_0-1';
  const reason = `could not read 5 chunks (zarr: could not read chunk 6/0/0/7 of ${ARCHIVE}zarr/one (Failed to fetch)); try again`;
  await answer(503, part, { reason });
  await answer(503, `${part}0`, { reason: reason.slice(25) }); // one block alone
  await answer(200, `${part}0`);
  expect(problems).toEqual([`http 503: ${part} (${reason})`]); // the other one has not come
  await answer(200, part, { broken: true });
  expect(problems).toHaveLength(1);
  await answer(200, part);
  expect(problems).toEqual([]);
  await answer(503, part, { reason: 'too many virtual volume requests at once (512); try again' });
  await answer(200, part);
  await answer(500, `${part}1`, { reason });
  await answer(200, `${part}1`);
  await answer(503, `${part}2`, { reason });
  await answer(200, 'http://localhost:8000/ng/', { page: true });
  await answer(200, `${part}2`);
  expect(problems.map((q) => q.slice(0, 8))).toEqual(['http 503', 'http 500', 'http 503']);
});
it('does not count a request that the page answered with "ask again" after four minutes, when it was asked again with success (#442)', async () => {
  failedRequests(page, problems);
  const part = 'http://localhost:8000/virtual/1/slab/2/3/0-64_0-64_0-1';
  const reason = 'not ready in time: ask again';
  await answer(503, part, { reason });
  expect(problems).toEqual([`http 503: ${part} (${reason})`]);
  await answer(200, part);
  expect(problems).toEqual([]);
  await answer(500, part, { reason });
  await answer(200, part);
  expect(problems).toHaveLength(1);
});
it('counts a block that came and could not be used, also when it was good later', async () => {
  failedRequests(page, problems);
  const part = 'http://localhost:8000/virtual/1/slab/2/3/0-64_0-64_0-1';
  const unread = (why: string) => `zarr: could not read chunk 6/0/0/7 of ${ARCHIVE}zarr/one (${why})`;
  for (const why of ['HTTP 500', 'HTTP 503', 'Failed to fetch', 'network error']) {
    await answer(503, part, { reason: `could not read 1 chunk (${unread(why)}); try again` });
    await answer(200, part);
  }
  expect(problems).toEqual([]);
  const others = [
    `could not read 2 chunks (${unread('chunk has 0 values, expected 1048576')}); try again`, // our own code, or a damaged block
    unread('a fault of our own code'),
    unread('HTTP 403'),
    `even illumination: ${unread('Failed to fetch')}`, // the reason stands later in the text
    `the page failed (could not read 1 chunk (${unread('HTTP 500')}); try again)`,
  ];
  for (const reason of others) {
    await answer(503, part, { reason });
    await answer(200, part);
  }
  expect(problems).toEqual(others.map((reason) => `http 503: ${part} (${reason})`));
});
it('lists how many problems there are, and one of each kind', () => {
  const own = (n: number, why: string) => `http 503: http://localhost:8000/virtual/${n}/slab (${why})`;
  expect(listProblems([])).toBe('');
  const all = [1, 2, 3, 4, 5, 6].map((n) => own(n, `could not read ${n} chunks`));
  expect(listProblems([...all, `http 500: ${BLOCK}`, `http 503: ${BLOCK}`, own(7, 'too many')])).toBe(
    `9 in all: 6 x ${all[0]} ; 1 x http 500: ${BLOCK} ; 1 x http 503: ${BLOCK} ; 1 x ${own(7, 'too many')}`,
  );
});
it('leaves out what a test expects, the icon and source maps', async () => {
  failedRequests(page, problems, { skip: (r) => r.url().endsWith('.zarray') });
  for (const url of [`${ARCHIVE}zarr/one/.zarray`, 'http://localhost:8000/favicon.ico', 'http://localhost:8000/a.js.map'])
    await answer(404, url);
  expect(problems).toEqual([]);
});
