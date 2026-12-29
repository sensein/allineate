// A small menu under a button, for the view sets (issue #306): in the app page and in the Neuroglancer page. createElement and textContent only.
import { h } from '../modes/dom.js';

const CSS = `
.vs-pop { position:fixed; z-index:60; display:grid; gap:3px; min-width:230px; max-width:350px; max-height:80vh; overflow:auto; padding:8px; }
.vs-pop { box-sizing:border-box; background:#2d3136; color:#eef0f2; border:1px solid #59616a; border-radius:8px; }
.vs-pop { box-shadow:0 8px 30px #000a; font:13px/1.35 system-ui, sans-serif; }
.vs-pop h3 { margin:3px 6px 1px; font-size:12px; font-weight:600; color:#b3bac2; } .vs-pop p { margin:2px 6px; font-size:12px; color:#b3bac2; }
.vs-pop .r { display:flex; align-items:center; gap:4px; } .vs-pop .r input { width:18px; height:18px; margin:0 6px; flex:none; }
.vs-pop .r button { flex:1; display:flex; gap:8px; align-items:center; min-height:30px; margin:0; padding:0 9px; }
.vs-pop .r button { text-align:left; font:inherit; color:inherit; background:none; border:1px solid transparent; border-radius:6px; cursor:pointer; }
.vs-pop .r button:hover { border-color:#7d8791; } .vs-pop .r button[aria-pressed=true] { background:#1f5fc4; color:#fff; }
.vs-pop :focus-visible { outline:2px solid #6aa9ff; outline-offset:1px; } .vs-pop i { width:9px; height:9px; border-radius:9px; flex:none; }
.vs-pop small { margin-left:auto; font-size:12px; color:#b3bac2; } .vs-pop [aria-pressed=true] small { color:#fff; }
@media (pointer:coarse) { .vs-pop .r button { min-height:44px; } .vs-pop .r input { width:24px; height:24px; } }`;

export interface MenuRow {
  text: string;
  /** a heading over this row and those after it */
  head?: string;
  note?: string;
  on?: boolean;
  /** the color of a stain */
  dot?: string;
  onclick(): void;
  /** a box beside the name */
  tick?: { label: string; checked: boolean; set(on: boolean): void };
}
let close: ((back: boolean) => void) | null = null;
export const closeMenu = (): void => close?.(false);

/** Opens a menu under `at`; a second click on `at` closes it. */
export function openMenu(at: HTMLElement, title: string, rows: readonly MenuRow[], foot = ''): void {
  const again = at.getAttribute('aria-expanded') === 'true';
  closeMenu();
  if (again) return;
  const doc = at.ownerDocument;
  if (!doc.getElementById('vs-pop-css')) doc.head.append(h('style', { id: 'vs-pop-css', textContent: CSS }));
  const row = (r: MenuRow) => {
    const b = h('button', { type: 'button', 'aria-pressed': String(!!r.on), onclick: () => (close?.(true), r.onclick()) }, r.text);
    if (r.dot) {
      const dot = h('i');
      dot.style.background = r.dot;
      b.prepend(dot);
    }
    if (r.note) b.append(h('small', {}, r.note));
    const { tick } = r;
    const box =
      tick &&
      h('input', {
        type: 'checkbox',
        checked: tick.checked,
        'aria-label': tick.label,
        onchange: (e: Event) => tick.set((e.target as HTMLInputElement).checked),
      });
    const line = h('div', { className: 'r' }, box, b);
    return r.head ? [h('h3', {}, r.head), line] : [line];
  };
  const pop = h(
    'div',
    { className: 'vs-pop', role: 'group', 'aria-label': title },
    h('h3', {}, title),
    ...rows.flatMap(row),
    foot && h('p', {}, foot),
  );
  doc.body.append(pop);
  const a = at.getBoundingClientRect();
  const view = doc.defaultView!;
  pop.style.left = `${Math.max(6, Math.min(a.left, view.innerWidth - pop.offsetWidth - 8))}px`;
  // over its button where there is no room under it
  const low = a.bottom + 4 + pop.offsetHeight > view.innerHeight - 8;
  pop.style.top = `${Math.max(6, low ? a.top - pop.offsetHeight - 6 : a.bottom + 4)}px`;
  at.setAttribute('aria-expanded', 'true');
  const outside = (e: Event) => {
    if (!pop.contains(e.target as Node) && !at.contains(e.target as Node)) close?.(false);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close?.(true);
    else if (!pop.contains(e.target as Node)) return;
    if (e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') e.preventDefault();
    e.stopImmediatePropagation(); // the keys of the page wait while a menu is open
  };
  const away = () => close?.(false); // a click in another frame
  close = (back) => {
    close = null;
    pop.remove();
    at.setAttribute('aria-expanded', 'false');
    view.removeEventListener('pointerdown', outside, true);
    view.removeEventListener('keydown', key, true);
    view.removeEventListener('blur', away);
    if (back && at.isConnected) at.focus();
  };
  view.addEventListener('pointerdown', outside, true);
  view.addEventListener('keydown', key, true);
  view.addEventListener('blur', away);
  pop.querySelector<HTMLElement>('button, input')?.focus();
}
