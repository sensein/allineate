// What the page starts with (issue #289): the front page for the bare address, else the app. A classic script in the head, so that the
// choice is made before anything is drawn. The app (viewer, models, Python) is not loaded with the front page.
import { FRONT_TITLE, wantsFront } from './address.js';
import { keepStorageApart } from '../../../core/src/nested-site.js';
import { needSecureAddress } from './secure.js';
import { showSiteLabel } from './site-label.js';

needSecureAddress(window); // first of all: without https nothing below can work, and it throws (issue #405)

// before anything reads or keeps something: the sandbox and the previews do not share what the live site has kept (issue #377)
const site = keepStorageApart(window);
if (site) document.addEventListener('DOMContentLoaded', () => showSiteLabel(site));

const front = wantsFront(location);
document.documentElement.dataset.page = front ? 'front' : 'app';
if (front) document.title = FRONT_TITLE;
if (!front) {
  const l = document.createElement('link');
  l.rel = 'modulepreload';
  l.href = 'shell.js';
  document.head.append(l);
}
document.addEventListener('DOMContentLoaded', () => void (front ? import('@legacy/front.js') : import('@legacy/shell.js')));
