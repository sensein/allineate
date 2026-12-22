// The first script of ng/index.html (scripts/assemble_pages.sh puts it in the head, before Neuroglancer's own): keeps URL hash
// changes from Neuroglancer (issue #69). Neuroglancer restores a changed hash at once, unchecked, and a page that opened ours
// (window.open) may change our hash at any time. Listeners on the window run in the order they were added, so this one runs
// before Neuroglancer's, stops it, and keeps the hash for the hook (ng-hook.js), which checks the new state like a link and
// restores it. A plain script without imports: it must run before Neuroglancer's deferred scripts.
(() => {
  const gate = { hash: null, onHash: null };       // the latest changed hash; the hook's handler once it has started
  window.__hwHashGate = gate;
  window.addEventListener('hashchange', (e) => {
    e.stopImmediatePropagation();
    gate.hash = window.location.hash;
    if (gate.onHash) gate.onHash(gate.hash);
  }, true);
})();
