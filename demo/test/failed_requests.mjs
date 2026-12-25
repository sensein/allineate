// Which answers to the requests of a page fail a browser test (#414). An answer of 400 or more does, whoever gave it, with one exception: the
// data archive now and then answers one block with a server error (5xx), and the page reads that block again. When the archive then gives the
// whole block, the test prints it and goes on. A server error that stays, one of our own site, and any 4xx fail the test.
//   const problems = []; failedRequests(page, problems);  ...  check('no page errors or failed requests', !problems.length, problems.join(' ; '));
// `target` is a page or a context. `tag` goes in front of each line; `why` adds the reason that our own service worker gives; `skip(response)`
// is for answers that a test expects.
export const ARCHIVE = 'https://dandiarchive.s3.amazonaws.com/';

export function failedRequests(target, problems, { tag = '', why = false, skip = () => false } = {}) {
  const errors = new Map();                                   // request to the archive -> its lines in `problems`, until it is read again
  target.on('response', async (r) => {
    const url = r.url(), status = r.status(), q = r.request(), key = [q.method(), url, q.headers().range ?? ''].join(' ');
    if (status >= 400) {
      if (/favicon|\.map$/.test(url) || skip(r)) return;
      const reason = why ? r.headers()['x-reason'] : '', line = `${tag}http ${status}: ${url.slice(0, 120)}${reason ? ` (${reason})` : ''}`;
      problems.push(line);
      if (status >= 500 && url.startsWith(ARCHIVE)) errors.set(key, [...(errors.get(key) ?? []), line]);
    } else if (errors.has(key) && (await r.finished().catch((e) => e)) === null) {   // null: all of it has come
      for (const line of errors.get(key) ?? []) { const i = problems.indexOf(line); if (i >= 0) problems.splice(i, 1); console.log(`  read again with success: ${line}`); }
      errors.delete(key);
    }
  });
}
