// What the app page says while its modes load (issue #422). The page is drawn in its mode as soon as the styles are there (first.ts), and on a
// slow connection the column beside the viewer was empty for up to half a minute after that. Until the mode's own content comes, it names
// the mode that loads, and after a while it says that the connection is slow. Part of start.js, so it needs no file of its own.
import { MODE_SPECS, type ModeName } from './state.js';

/** how long after the page's start it says that the connection is slow */
export const SLOW = 10000;
export const SLOW_TEXT = 'The connection is slow. The page is still loading.';
/** how long the page waits before it says that it loads: on a usual connection the content is there by then, and a text would only flash */
const WAIT = 1000;
const DEMO = 'py/demos/03_blobs.py'; // the first visit only: after that the browser keeps the Python code (shell.js, hw-py-code)
/**
 * What the page asks for only once shell.js runs, one file after the other: together they are asked for as soon as the page is drawn, so the
 * top bar comes earlier. In the order in which they are needed; the browser test compares this list with what the page asks for.
 */
export const NEXT = [
  'assets.json',
  'models/fov_labels.json',
  'models/registry.json',
  'models/registry.schema.json',
  'models/index.json',
  'py/demos/index.json',
  DEMO,
  'modes.js',
];

const keepsCode = (): boolean => {
  try {
    return !!localStorage.getItem('hw-py-code');
  } catch {
    return false; // private mode
  }
};

/** `failed`: says that a part of the page did not load */
export function showLoading(at: { mode: ModeName; list: string; review: string }, failed: () => void): void {
  const root = document.documentElement;
  const text = Object.assign(document.createElement('div'), { id: 'hw-loading', className: 'hw-panel' });
  // a panel as the mode's own, in the column that gets them (modes.css). A set in Review has panels of its own
  Object.assign(text.dataset, { for: at.mode, area: at.mode === 'annotate' ? 'right' : 'left' });
  if (at.mode === 'review' && at.review === 'set') text.classList.add('hw-set');
  // Explore without its list has no column: over the viewer, in front of it, and without a box until it has a line
  if (at.mode === 'explore' && at.list === 'closed')
    Object.assign(text.style, { gridArea: 'main', placeSelf: 'start', zIndex: '1', padding: '0' });
  // a screen reader says each line once, and only what is added to an element that is there already
  text.setAttribute('role', 'status');
  text.setAttribute('aria-atomic', 'false');
  const add = (line: string) => {
    text.style.padding = '';
    text.append(Object.assign(document.createElement('p'), { className: 'note', textContent: line }));
  };
  const start = performance.now();
  const timers: ReturnType<typeof setTimeout>[] = [];

  const look = () => {
    if (document.getElementById('hw-top')) return end(); // the modes are there, and their content with them
    const app = document.getElementById('app');
    if (text.isConnected || root.dataset.hwCss !== 'ok' || !app?.querySelector(':scope > main')) return;
    app.append(text); // the last one: on a narrow window the viewer keeps its place
    timers.push(setTimeout(() => add(`Loading ${MODE_SPECS[at.mode].label}`), WAIT));
    timers.push(setTimeout(() => add(SLOW_TEXT), Math.max(WAIT + 100, start + SLOW - performance.now())));
    for (const href of NEXT.filter((f) => f !== DEMO || !keepsCode())) {
      const l = Object.assign(document.createElement('link'), { href });
      if (href.endsWith('.js')) l.rel = 'modulepreload';
      else Object.assign(l, { rel: 'preload', as: 'fetch', crossOrigin: 'anonymous' });
      document.head.append(l);
    }
  };
  const seen = new MutationObserver(look);
  let over = false;
  const end = () => {
    over = true;
    seen.disconnect();
    document.removeEventListener('hw-css', look);
    timers.forEach(clearTimeout);
    text.remove();
  };
  seen.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('hw-css', look);
  look();

  // the page's own import of the same module (front/start.ts, front/index.ts): when it ends without the modes, or cannot be loaded
  const load = () =>
    void import('@legacy/shell.js').then(end, () => {
      if (!over) failed(); // after that, what went wrong is not the loading, and has its own message
      end();
    });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
}
