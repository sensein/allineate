// What a person must know of the picture on screen, as one sign with a number and a list (issue #419). Each part of the page keeps its own
// warnings here: it says what holds now, and an empty list takes them back. A text from a file is cut and shown as text only; it stands
// below the page's own warnings and cannot replace one. No warning: no sign.
import { h } from './modes/dom.js';
import { shownName } from './share.js';

export interface Warning {
  text: string;
  /** the words are those of a file, not of this page */
  file?: boolean;
}
export interface MoreOn {
  /** the text of the link */
  text: string;
  go(): void;
}
/** as many from the files of one part, and as many signs of each */
export const MOST = { files: 8, signs: 300 };

/** the page's own warnings first, then those of files, cut in number and length */
export function inOrder(all: Iterable<readonly Warning[]>): Warning[] {
  const parts = [...all];
  const own = parts.flatMap((p) => p.filter((w) => !w.file));
  const files = parts.flatMap((p) => {
    const f = p.filter((w) => w.file).map((w) => ({ file: true, text: shownName(w.text.trim(), MOST.signs) }));
    const left = f.length - MOST.files;
    return left > 0 ? [...f.slice(0, MOST.files), { file: true, text: `and ${left} more` }] : f;
  });
  return [...own, ...files].filter((w) => w.text);
}
export const countText = (n: number) => `${n} warning${n === 1 ? '' : 's'}`;

/** the triangle, in amber */
function triangle(): SVGElement {
  const make = (tag: string, a: Record<string, string>) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(a)) e.setAttribute(k, v);
    return e;
  };
  const svg = make('svg', { viewBox: '0 0 24 24', width: '17', height: '17', 'aria-hidden': 'true' });
  svg.append(
    make('path', { d: 'M12 3 22.5 21h-21z', fill: '#ffc04d', stroke: '#ffc04d', 'stroke-width': '1.5', 'stroke-linejoin': 'round' }),
    make('path', { d: 'M12 9.5v5.5M12 17.4v1', stroke: '#201400', 'stroke-width': '2.2', 'stroke-linecap': 'round' }),
  );
  return svg;
}

export function installWarnings(o: {
  /** where the sign goes; the modes move it into the bar above the image */
  root: HTMLElement;
  /** the page of the viewer, whose clicks and keys do not reach this page */
  frame(): Document | null;
}) {
  const parts = new Map<string, { list: readonly Warning[]; more?: MoreOn }>();
  const number = h('b', {});
  const sign = h('button', { type: 'button', id: 'warn-sign', 'aria-expanded': 'false', 'aria-controls': 'warn-note' });
  sign.append(triangle());
  sign.append(number);
  const note = h('div', { id: 'warn-note', role: 'group', 'aria-label': 'Warnings', hidden: true });
  o.root.hidden = true;
  o.root.append(sign);
  document.body.append(note);
  document.head.append(
    h('style', {
      textContent: `
#hw-warn { flex:none; } #hw-warn[hidden], #warn-note[hidden] { display:none !important; }
main > #hw-warn { position:absolute; z-index:6; top:54px; left:34px; }
#warn-sign {
  display:flex; align-items:center; justify-content:center; gap:4px; box-sizing:border-box; width:auto; height:26px; margin:0;
  padding:0 7px; border:1px solid #c98a1a; border-radius:6px; background:#2b2618; color:#ffd48a;
  font:600 13px/1 system-ui,sans-serif; cursor:pointer;
}
#warn-sign svg { flex:none; fill:none; }
#warn-note {
  position:fixed; z-index:46; width:min(340px, calc(100vw - 16px)); max-height:60vh; overflow:auto; box-sizing:border-box;
  padding:8px 12px; border:1px solid #c98a1a; border-radius:8px; background:#1c1d21; color:#eee; font:13px/1.4 system-ui,sans-serif;
  box-shadow:0 8px 30px #000a; overflow-wrap:anywhere;
}
#warn-note ul { margin:0; padding:0 0 0 16px; } #warn-note li + li { margin-top:6px; } #warn-note small { color:#bbb; font-size:12px; }
#warn-note button {
  width:auto; margin:6px 12px 0 0; padding:2px 0; border:0; background:none; color:#8ab8ff; font:inherit; text-decoration:underline;
  cursor:pointer;
}
@media (pointer:coarse) { #warn-sign { min-width:44px; height:44px; } #warn-note button { min-height:44px; } }`,
    }),
  );

  /** stays open until it is closed: after a click or a tap, not after pointing at it */
  let kept = false;
  let quiet = false;
  let later = 0;
  let listening: Document | null = null;
  const inside = (e: Event) => o.root.contains(e.target as Node) || note.contains(e.target as Node);
  const away = (e: Event) => !inside(e) && close();
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || note.hidden) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // this one only closes the note
    const back = note.contains(document.activeElement);
    close();
    if (!back) return;
    quiet = true;
    sign.focus();
    quiet = false;
  };
  function place() {
    const r = sign.getBoundingClientRect();
    const below = r.bottom + 6 + note.offsetHeight <= innerHeight - 8;
    note.style.left = `${Math.max(8, Math.min(r.left, innerWidth - note.offsetWidth - 8))}px`;
    note.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - note.offsetHeight)}px`;
  }
  function open() {
    clearTimeout(later);
    if (!note.hidden) return;
    note.hidden = false;
    sign.setAttribute('aria-expanded', 'true');
    place();
    listening = o.frame();
    for (const d of [document, listening]) {
      d?.addEventListener('pointerdown', away, true);
      d?.defaultView?.addEventListener('keydown', key, true);
    }
  }
  function close() {
    clearTimeout(later);
    kept = false;
    if (note.hidden) return;
    note.hidden = true;
    sign.setAttribute('aria-expanded', 'false');
    for (const d of [document, listening]) {
      d?.removeEventListener('pointerdown', away, true);
      d?.defaultView?.removeEventListener('keydown', key, true);
    }
    listening = null;
  }
  const leave = () => {
    clearTimeout(later);
    if (!kept) later = window.setTimeout(close, 250);
  };
  for (const e of [o.root, note]) {
    e.addEventListener('pointerenter', (p) => p.pointerType === 'mouse' && open());
    e.addEventListener('pointerleave', (p) => p.pointerType === 'mouse' && leave());
    e.addEventListener('focusout', (f) => {
      const to = f.relatedTarget as Node | null;
      if (to && !o.root.contains(to) && !note.contains(to)) close();
    });
  }
  sign.addEventListener('focus', () => !quiet && sign.matches(':focus-visible') && open());
  sign.addEventListener('click', () => {
    if (kept) return close();
    open();
    kept = true;
  });
  window.addEventListener('resize', () => !note.hidden && place());

  let drawn = '';
  function show() {
    const all = inOrder([...parts.values()].map((p) => p.list));
    const more = [...parts.values()].filter((p) => p.list.length && p.more).map((p) => p.more!);
    const k = JSON.stringify([all, more.map((m) => m.text)]);
    if (k === drawn) return;
    drawn = k;
    o.root.hidden = !all.length;
    if (!all.length) close();
    number.textContent = String(all.length);
    sign.setAttribute('aria-label', `${countText(all.length)}: ${all.map((w) => w.text).join(' ')}`);
    note.replaceChildren(
      h('ul', {}, ...all.map((w) => h('li', {}, w.file ? h('small', {}, 'From the file: ') : null, w.text))),
      ...more.map((m) =>
        h(
          'button',
          {
            type: 'button',
            onclick: () => {
              close();
              m.go();
            },
          },
          m.text,
        ),
      ),
    );
    if (!note.hidden) place();
  }
  return {
    /** what holds now for one part of the page; an empty list: nothing */
    set(part: string, list: readonly Warning[], more?: MoreOn) {
      parts.set(part, { list, more });
      show();
    },
    get texts() {
      return inOrder([...parts.values()].map((p) => p.list)).map((w) => w.text);
    },
  };
}
export type Warnings = ReturnType<typeof installWarnings>;
