// Answer the registry's Hugging Face weight downloads from a local directory holding the same files (matched by file name),
// for test and benchmark runs (issue #15): the files are often already on disk, and headless Chromium on a cluster node may
// not reach the Hub. The runtime still checks each file's size and sha256 against the registry, so a wrong local file fails
// the run exactly as a wrong download would. Playwright routes a context's dedicated workers too, so this covers the
// runtime worker's fetches. Without a directory, nothing is routed and the files come from the Hub.
import fs from 'fs';
import path from 'path';

export const WEIGHTS_HOST = 'https://huggingface.co/**';

/** Route WEIGHTS_HOST requests of `context` (a Playwright BrowserContext) to files in `dir`; others pass through. */
export async function routeWeights(context, dir) {
  if (!dir) return false;
  const root = path.resolve(dir);
  await context.route(WEIGHTS_HOST, (route) => {
    const f = path.join(root, path.basename(new URL(route.request().url()).pathname));
    if (!fs.existsSync(f)) return route.continue();
    return route.fulfill({ body: fs.readFileSync(f), headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' } });
  });
  return true;
}
