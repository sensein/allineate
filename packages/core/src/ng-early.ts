// The first script of ng/index.html (built into demo/ng-early.js, a classic script without imports that scripts/assemble_pages.sh
// puts before the page token's script and Neuroglancer's own): keeps the URL hash from Neuroglancer until the hook has checked it
// (hash-gate.ts; issues #69, #120).
import { installHashGate, type GateWindow } from './hash-gate.js';

installHashGate(window as unknown as GateWindow);
