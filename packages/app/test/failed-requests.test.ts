// demo/test/failed_requests.mjs (issue #414): which answers to the requests of a page fail a browser test. An error of the data archive's
// server that the page read again does not; everything else of 400 or more does.
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Watch = (
  target: EventEmitter,
  problems: string[],
  options?: { tag?: string; why?: boolean; skip?: (r: { url(): string }) => boolean },
) => void;
const file = fileURLToPath(new URL('../../../demo/test/failed_requests.mjs', import.meta.url));
const { failedRequests, ARCHIVE } = (await import(/* @vite-ignore */ file)) as { failedRequests: Watch; ARCHIVE: string };

const BLOCK = `${ARCHIVE}zarr/one/6/0/0/0/0/1`;
let page: EventEmitter;
let problems: string[];
let said: string[];
beforeEach(() => {
  [page, problems, said] = [new EventEmitter(), [], []];
  vi.spyOn(console, 'log').mockImplementation((s: string) => void said.push(s));
});
afterEach(() => vi.restoreAllMocks());
/** an answer, as Playwright tells it; `broken`: its bytes do not all come */
const answer = async (
  status: number,
  url: string,
  { range, broken, reason }: { range?: string; broken?: boolean; reason?: string } = {},
) => {
  const request = { method: () => 'GET', headers: () => (range ? { range } : {}) };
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
  failedRequests(page, problems, { why: true });
  await answer(503, own, { reason: 'could not read the block' });
  await answer(200, own);
  await answer(500, `http://localhost:8000/?from=${ARCHIVE}`);
  expect(problems).toEqual([`http 503: ${own} (could not read the block)`, `http 500: http://localhost:8000/?from=${ARCHIVE}`]);
});
it('leaves out what a test expects, the icon and source maps', async () => {
  failedRequests(page, problems, { skip: (r) => r.url().endsWith('.zarray') });
  for (const url of [`${ARCHIVE}zarr/one/.zarray`, 'http://localhost:8000/favicon.ico', 'http://localhost:8000/a.js.map'])
    await answer(404, url);
  expect(problems).toEqual([]);
});
