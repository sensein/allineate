// What the page starts with (issue #289): the front page for the bare address, else the app. A classic script in the head, so that the
// choice is made before anything is drawn. The app (viewer, models, Python) is not loaded with the front page.
import { readStart, type Start } from '../again.js';
import { drawFirst, modesCss, safeLayout } from '../modes/first.js';
import { FRONT_TITLE, wantsFront } from './address.js';
import { keepStorageApart } from '../../../core/src/nested-site.js';
import { needSecureAddress } from './secure.js';
import { showSiteLabel } from './site-label.js';

needSecureAddress(window); // first of all: without https nothing below can work, and it throws (issue #405)

// before anything reads or keeps something: the sandbox and the previews do not share what the live site has kept (issue #377)
const site = keepStorageApart(window);
if (site) document.addEventListener('DOMContentLoaded', () => showSiteLabel(site));

const front = wantsFront(location);
// first: nothing below may keep the page from loading
document.addEventListener('DOMContentLoaded', () => void (front ? import('@legacy/front.js') : import('@legacy/shell.js')));
document.documentElement.dataset.page = front ? 'front' : 'app';
if (front) document.title = FRONT_TITLE;
if (!front) {
  const l = document.createElement('link');
  l.rel = 'modulepreload';
  l.href = 'shell.js';
  document.head.append(l);
  // the app is drawn in the mode it opens in from the first paint, not in its sidebar until the modes code is there (issue #367):
  // the page waits for the styles of the modes, and the body (not there yet) is laid out as soon as the parser makes it
  try {
    void modesCss();
    const from = ((window as unknown as { __hwStart: Start }).__hwStart = { ...readStart(), at: location.hash }); // before the app reads it (demo/shell.js)
    const first = safeLayout(from.search, from.hash, from.again?.explore);
    new MutationObserver((_, seen) => {
      if (!document.body) return;
      seen.disconnect();
      try {
        drawFirst(document.body, first);
      } catch {
        /* the modes code lays the page out when it is there */
      }
    }).observe(document.documentElement, { childList: true });
  } catch {
    /* as above */
  }
}
