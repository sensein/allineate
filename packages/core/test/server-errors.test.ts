// Neuroglancer asks again after a server error of another site (issue #445), and only once for what this page computes itself.
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';

const PAGE = 'https://h/allineate/';
const patch = fs.readFileSync(new URL('../../../scripts/neuroglancer/server-error-retry.patch', import.meta.url), 'utf8');

/** the function that the patch adds to Neuroglancer, run with `fetch` and without its pauses */
function inWorker(fetch: (url: string) => Promise<unknown>) {
  const added = patch.split('\n').filter((l) => /^\+(?!\+\+)/.test(l)).map((l) => l.slice(1)); // prettier-ignore
  const from = added.findIndex((l) => l.startsWith('async function fetchRetryingServerErrors('));
  const limit = added.find((l) => l.startsWith('const maxServerErrorAttempts'));
  const code = [limit, ...added.slice(from, added.indexOf('}', from) + 1), 'ask = fetchRetryingServerErrors;'].join('\n');
  const box = { fetch, location: new URL(PAGE), pickDelay: () => 0, setTimeout, ask: undefined as unknown };
  vm.runInNewContext(transformSync(code, { loader: 'ts' }).code, box);
  return box.ask as (url: string, init?: RequestInit) => Promise<{ status: number }>;
}

/** asks for `url`, which answers with `statuses` in turn and then with the last one: what came, and how often it was asked for */
async function asked(url: string, ...statuses: number[]) {
  const fetch = vi.fn(async () => ({ status: statuses.length > 1 ? statuses.shift()! : statuses[0]!, url }));
  const { status } = await inWorker(fetch)(url);
  return [status, fetch.mock.calls.length];
}

describe('a server error', () => {
  const ARCHIVE = 'https://archive.example/image.ome.zarr/0/1.2.3';

  it('of the archive is asked again, five times in all', async () => {
    expect(await asked(ARCHIVE, 500, 502, 200)).toEqual([200, 3]);
    expect(await asked(ARCHIVE, 500)).toEqual([500, 5]);
    expect(await asked(ARCHIVE, 502)).toEqual([502, 5]);
  });

  it('of a volume that this page computes is not: it would fail again', async () => {
    const own = `${PAGE}virtual/${'a'.repeat(32)}/model/x/0/1.2.3`;
    expect(await asked(own, 500, 200)).toEqual([500, 1]);
    expect(await asked(own, 502, 200)).toEqual([502, 1]);
    expect(await asked('https://h.example/image.ome.zarr/0/1.2.3', 500, 200)).toEqual([200, 2]); // another site, whose name begins the same
  });

  it('and nothing else is asked again here', async () => {
    for (const status of [200, 206, 403, 404, 501, 503]) expect(await asked(ARCHIVE, status, 200)).toEqual([status, 1]);
  });

  it('is not asked again once the part is not needed any more', async () => {
    const gone = new AbortController();
    const fetch = vi.fn(async () => (gone.abort(), { status: 500, url: ARCHIVE }));
    await expect(inWorker(fetch)(ARCHIVE, { signal: gone.signal })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledOnce();
  });
});
