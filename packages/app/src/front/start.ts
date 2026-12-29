// What the page starts with (issue #289): the front page for the bare address, else the app. A classic script in the head, so that the
// choice is made before anything is drawn. The app (viewer, models, Python) is not loaded with the front page.
import { readStart, type Start } from '../again.js';
import { drawFirst, modesCss, ownScript, safeLayout } from '../modes/first.js';
import { packedIn, unpackedHash } from '../../../core/src/shared-view.js';
import { FRONT_TITLE, leaveForFront, wantsFront } from './address.js';
import { keepStorageApart } from '../../../core/src/nested-site.js';
import { needSecureAddress } from './secure.js';
import { showSiteLabel } from './site-label.js';
import { DELETED_KEY, firstClaim } from '../drafts-pages.js';

needSecureAddress(window); // first of all: without https nothing below can work, and it throws (issue #405)

// before anything reads or keeps something: the sandbox and the previews do not share what the live site has kept (issue #377)
const site = keepStorageApart(window);
if (site) document.addEventListener('DOMContentLoaded', () => showSiteLabel(site));

const front = wantsFront(location);
try {
  // other tabs must not take the unsaved work of this one for left over while the app loads (issue #575)
  if (!front) firstClaim();
  else if (localStorage.getItem(DELETED_KEY)) void import('@legacy/share.js').then((m) => m.forgetDeleted());
} catch {
  /* a browser without storage keeps no work */
}
let unpacked: Promise<unknown> = Promise.resolve();
// first: nothing below may keep the page from loading
document.addEventListener(
  'DOMContentLoaded',
  () =>
    void unpacked.then(() =>
      front
        ? ownScript(import('@legacy/front.js'), () => document.getElementById('front'))
        : ownScript(import('@legacy/shell.js'), () => '__shell' in window),
    ),
);
document.documentElement.dataset.page = front ? 'front' : 'app';
if (front) document.title = FRONT_TITLE;
if (!front) {
  // an app that the front page opened on itself (front/index.ts) and that was loaded again: "back" then changes only the address
  const { search } = location;
  addEventListener('popstate', () => {
    if (location.search !== search && wantsFront(location)) leaveForFront();
  });
  const l = document.createElement('link');
  l.rel = 'modulepreload';
  l.href = 'shell.js';
  document.head.append(l);
  // the app is drawn in the mode it opens in from the first paint, not in its sidebar until the modes code is there (issue #367):
  // the page waits for the styles of the modes, and the body (not there yet) is laid out as soon as the parser makes it
  try {
    void modesCss();
    // before the app reads it (packages/app/site/shell.js)
    const from = ((window as unknown as { __hwStart: Start }).__hwStart = { ...readStart(), at: location.hash });
    const lay = () => {
      const first = safeLayout(from.search, from.hash, from.again?.explore);
      const draw = () => {
        try {
          drawFirst(document.body, first);
        } catch {
          /* the modes code lays the page out when it is there */
        }
      };
      if (document.body) return draw();
      new MutationObserver((_, seen) => {
        if (!document.body) return;
        seen.disconnect();
        draw();
      }).observe(document.documentElement, { childList: true });
    };
    let packed = false;
    try {
      packed = packedIn(from.hash) !== null;
    } catch {
      /* it stays as it is */
    }
    if (!packed) lay();
    else {
      // a copied link holds its view packed (#466). It is written out before anything reads it, and the page is not drawn before that
      const { dataset } = document.documentElement;
      dataset.hwLink = 'wait';
      unpacked = unpackedHash(from.hash)
        .then((r) => Object.assign(from, r))
        .catch(() => {}) // the link stays as it is, and the shell says that it cannot be read
        .then(lay)
        .catch(() => {})
        .then(() => delete dataset.hwLink);
    }
  } catch {
    /* as above */
  }
}
