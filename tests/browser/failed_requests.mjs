// Which answers to the requests of a page fail a browser test (#414). An answer of 400 or more does, whoever gave it, with one exception: the
// data archive now and then answers a block with a server error (5xx), or the line to it breaks, and the page reads the block again. When all of it
// has come then, the test prints that and goes on. This holds for
//   - a server error of the archive itself (our own reader reads again after any 5xx, Neuroglancer only after 503 and 504), and
//   - the 503 of our own service worker with the reason that our reader could not read a block of the archive, also after its tries: a server
//     error or a broken line, and not a block that came and could not be used, and
//   - its 503 "not ready in time: ask again", which a request gets after four minutes (#442).
// A server error that stays, any other error of our own site, and any 4xx fail the test. A read after the page or a frame was loaded again does not
// count: the person saw the image without that block until then.
//   const problems = []; failedRequests(page, problems);  ...  check('no page errors or failed requests', !problems.length, listProblems(problems));
// `target` is a page or a context. `tag` goes in front of each line; `skip(response)` is for answers that a test expects. The reason that our own
// service worker gives for an error (x-reason) is part of the line.
export const ARCHIVE = 'https://dandiarchive.s3.amazonaws.com/';
// what zarr.js says when the tries for a block are used up. "Failed to fetch" and "network error" are Chromium's words for a broken line, and
// these tests run in Chromium only; Firefox and Safari have others
const UNREAD = /^(could not read \d+ chunks? \()?zarr: could not read chunk \S+ of \S+ \((HTTP 5\d\d|Failed to fetch|network error)\)|^not ready in time: ask again$/;

export function failedRequests(target, problems, { tag = '', skip = () => false } = {}) {
  const errors = new Map();                                   // request -> its lines in `problems`, until it is read again
  target.on('response', async (r) => {
    const url = r.url(), status = r.status(), q = r.request(), range = q.headers().range ?? '', key = [q.method(), url, range].join(' ');
    if (q.isNavigationRequest()) errors.clear();              // the page or a frame was left: what it had not read again by then stays
    if (status >= 400) {
      if (/favicon|\.map$/.test(url) || skip(r)) return;
      const reason = r.headers()['x-reason'] ?? '', line = `${tag}http ${status}: ${url.slice(0, 120)}${reason ? ` (${reason})` : ''}`;
      problems.push(line);
      if (url.startsWith(ARCHIVE) ? status >= 500 : status === 503 && UNREAD.test(reason)) errors.set(key, [...(errors.get(key) ?? []), line]);
    } else if (status === (range ? 206 : 200) && errors.has(key) && (await r.finished().catch((e) => e)) === null) {   // null: all of it has come
      for (const line of errors.get(key) ?? []) { const i = problems.indexOf(line); if (i >= 0) problems.splice(i, 1); console.log(`  read again with success: ${line}`); }
      errors.delete(key);
    }
  });
}

/** for the message of the check: how many problems there are, and the first of each kind (the same but for its numbers and its path) */
export function listProblems(problems) {
  const kinds = new Map();
  for (const line of problems) {
    const kind = line.replace(/(https?:\/\/[^/\s]+)[^\s)]*/g, '$1').replace(/\d+/g, '#').replace(/^(\S+ )?http #/, `$&${line.match(/http (\d+)/)?.[1]}`);
    kinds.set(kind, [(kinds.get(kind)?.[0] ?? 0) + 1, kinds.get(kind)?.[1] ?? line]);
  }
  return problems.length ? `${problems.length} in all: ${[...kinds.values()].map(([n, first]) => `${n} x ${first}`).join(' ; ')}` : '';
}
