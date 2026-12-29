// Runs first in the Neuroglancer page (built into packages/app/site/ng-token.js, a classic script that assemble_pages.sh puts in
// ng/index.html before Neuroglancer's own scripts; issue #73). Picks this page's token and points the virtual volume URLs
// of the state in the URL hash at this site and this token, before Neuroglancer reads the hash: a shared link, made in
// another tab or before tokens existed, then asks for its volumes from this page only, from the first request on.
// ng-hook.js reads the token from window.__hwPageToken, and from window.__hwOpenedAt the address the page was opened with:
// while Neuroglancer starts, it writes the hash without the layers for a moment. ng-early.js ran before this script. On a page
// opened directly it has taken the hash away (#120) and has set __hwOpenedAt; the hook points that state at this token. In the app
// page's frame it has noted the hash that the app page checked (`passed`), which is the one read here: another page can change the
// address bar meanwhile.
import { withoutHash, type HashGate } from './hash-gate.js';
import { hashWithPageToken, newPageToken } from './volumes.js';

const w = window as unknown as { __hwPageToken?: string; __hwOpenedAt?: string; __hwHashGate?: Partial<HashGate> };
const token = newPageToken();
w.__hwPageToken = token;
const script = document.currentScript as HTMLScriptElement | null;
const site = new URL('./', script?.src || new URL('../', location.href).href).href; // this script lives in the site root
const gate = w.__hwHashGate;
const given = gate?.passed ?? location.hash; // no `passed`: a copy of ng-early.js from before it, still in the browser's cache
const hash = hashWithPageToken(given, site, token);
const address = withoutHash(location.href) + hash;
if (hash !== given) {
  history.replaceState(history.state, '', address);
  if (gate?.passed !== undefined) gate.passed = new URL(address).hash;
}
w.__hwOpenedAt ??= address;
