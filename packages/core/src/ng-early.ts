// The first script of ng/index.html (built into packages/app/site/ng-early.js, a classic script without imports that scripts/assemble_pages.sh
// puts next to that page, before the page token's script and Neuroglancer's own): keeps the URL hash from Neuroglancer until the
// hook has checked it (hash-gate.ts; issues #69, #120). Without this script nothing would check a link, so it lies in the directory
// of Neuroglancer's scripts: an address that finds those finds this one too. When it fails, Neuroglancer does not start.
// It also keeps what a sandbox or a preview stores apart from the live site (nested-site.ts, #377), and lets Neuroglancer go on when its view
// is too long for an address (frame-view.ts, #366).
import { skipLongAddresses } from './frame-view.js';
import { installHashGate, openedByShell, resolvedAddress, withoutHash, type GateWindow } from './hash-gate.js';
import { keepStorageApart } from './nested-site.js';

keepStorageApart(window);
const w = window as unknown as GateWindow;
skipLongAddresses(window.history, openedByShell(w) ? withoutHash(w.location.href) : null);
const failed = () => {
  window.stop(); // the scripts after this one do not run
  const p = document.createElement('p');
  p.setAttribute('role', 'alert');
  p.textContent = 'The link in this address could not be checked, so nothing was loaded. Open it in the app page instead.';
  const body = document.body ?? document.documentElement.appendChild(document.createElement('body'));
  body.replaceChildren(p);
};
const plain = resolvedAddress(location.href);
const move = plain !== location.href && !openedByShell(w);
installHashGate(w, failed);
if (move) {
  window.stop(); // the hook is not found from here (resolvedAddress): the page opens again at its plain address
  location.replace(plain);
}
