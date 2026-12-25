// What the page starts with (issue #289): the front page for the bare address, else the app. A classic script in the head, so that the
// choice is made before anything is drawn. The app (viewer, models, Python) is not loaded with the front page.
import { drawFirst, firstLayout, modesCss } from '../modes/first.js';
import { FRONT_TITLE, wantsFront } from './address.js';

const front = wantsFront(location);
document.documentElement.dataset.page = front ? 'front' : 'app';
if (front) document.title = FRONT_TITLE;
if (!front) {
  const l = document.createElement('link');
  l.rel = 'modulepreload';
  l.href = 'shell.js';
  document.head.append(l);
  // the app is drawn in the mode it opens in from the first paint, not in its sidebar until the modes code is there (issue #367):
  // the page waits for the styles of the modes, and the body (not there yet) is laid out as soon as the parser makes it
  void modesCss();
  const first = firstLayout(location.search, location.hash);
  new MutationObserver((_, seen) => {
    if (!document.body) return;
    seen.disconnect();
    drawFirst(document.body, first);
  }).observe(document.documentElement, { childList: true });
}
document.addEventListener('DOMContentLoaded', () => void (front ? import('@legacy/front.js') : import('@legacy/shell.js')));
