// Runs first in the Neuroglancer page (built into demo/ng-token.js, a classic script that assemble_pages.sh puts in
// ng/index.html before Neuroglancer's own scripts; issue #73). Picks this page's token and points the virtual volume URLs
// of the state in the URL hash at this site and this token, before Neuroglancer reads the hash: a shared link, made in
// another tab or before tokens existed, then asks for its volumes from this page only, from the first request on.
// ng-hook.js reads the token from window.__hwPageToken, and from window.__hwOpenedAt the address the page was opened with:
// while Neuroglancer starts, it writes the hash without the layers for a moment. On a page opened directly, ng-early.js ran before
// this script, has taken the hash away (#120) and has set __hwOpenedAt; the hook points that state at this token.
import { hashWithPageToken, newPageToken } from './volumes.js';

const w = window as unknown as { __hwPageToken?: string; __hwOpenedAt?: string };
const token = newPageToken();
w.__hwPageToken = token;
const script = document.currentScript as HTMLScriptElement | null;
const site = new URL('./', script?.src || new URL('../', location.href).href).href; // this script lives in the site root
const hash = hashWithPageToken(location.hash, site, token);
if (hash !== location.hash) history.replaceState(history.state, '', location.pathname + location.search + hash);
w.__hwOpenedAt ??= location.href;
