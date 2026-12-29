// "Arranged by [Subject ↓] [Along the brain ↓] [+]" (issue #269): one line that says how a list of images is arranged, and changes it.
// The name of a property opens a menu (another one in its place, its place in the line, remove); its arrow turns the direction around.
// Knows nothing of the list: Explore and Open give it the properties and hear of the change. What an arrangement means: arrange.ts.
import { keyOf, spliced, withProperty, type Arrangement } from './arrange.js';
import { h } from './modes/dom.js';

export interface ArrangedBy {
  element: HTMLElement;
  /** the arrangement of the list, and the properties that its images have */
  show(by: Arrangement, offered: readonly string[]): void;
}
export function arrangedBy(o: { id: string; label(key: string): string; onChange(by: string[]): void }): ArrangedBy {
  let by: Arrangement = [];
  let offered: readonly string[] = [];
  let drawn = '';
  let opener: HTMLElement | null = null;
  const line = h('span', { className: 'arr-line' });
  const menu = h('div', { className: 'arr-menu', role: 'menu', hidden: true });
  const add = h('button', { type: 'button', className: 'arr-add', title: 'Add a property', 'aria-label': 'Add a property' }, '+');
  const element = h('div', { id: o.id, className: 'arr', role: 'group', 'aria-label': 'Arranged by' }, 'Arranged by', line, add, menu);

  function close(refocus = false) {
    if (refocus) opener?.focus();
    opener?.setAttribute('aria-expanded', 'false');
    opener = null;
    menu.hidden = true;
  }
  function change(to: string[], focus: string, part = '.arr-name') {
    close();
    o.onChange(to); // shows the new line
    [...line.children]
      .find((e) => (e as HTMLElement).dataset.key === focus)
      ?.querySelector<HTMLElement>(part)
      ?.focus();
  }
  const free = () => offered.filter((k) => !by.some((p) => keyOf(p) === k));
  function opens(button: HTMLElement, items: () => (readonly [string, () => void])[]) {
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.onclick = () => {
      if (opener === button) return close();
      close();
      const buttons = items().map(([text, onclick]) => h('button', { type: 'button', role: 'menuitem', tabIndex: -1, onclick }, text));
      if (!buttons.length) return;
      menu.replaceChildren(...buttons);
      menu.hidden = false;
      opener = button;
      button.setAttribute('aria-expanded', 'true');
      const at = button.getBoundingClientRect().left - element.getBoundingClientRect().left;
      menu.style.left = `${Math.max(0, Math.min(at, element.clientWidth - menu.offsetWidth))}px`;
      buttons[0]!.focus();
    };
  }
  opens(add, () => free().map((k) => [o.label(k), () => change(withProperty(by, k), k)] as const));

  menu.addEventListener('keydown', (e) => {
    const all = [...menu.children] as HTMLElement[];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: -1 }[e.key];
    if (e.key === 'Tab') return close(true); // and on from the button
    if (e.key === 'Escape') close(true);
    else if (to !== undefined) all.at(to % all.length)!.focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.addEventListener(
    'pointerdown',
    (e) => opener && !menu.contains(e.target as Node) && !opener.contains(e.target as Node) && close(),
  );
  window.addEventListener('blur', () => close()); // a click into the viewer, which is a frame

  const chip = (p: string, i: number) => {
    const key = keyOf(p);
    const name = h('button', { type: 'button', className: 'arr-name', title: 'Change, move, or remove' }, o.label(key));
    const moved = (to: number) => change(spliced(spliced(by, i, 1), to, 0, p), key);
    opens(name, () => [
      ...free().map((k) => [`Change to: ${o.label(k)}`, () => change(spliced(by, i, 1, k), k)] as const),
      ...(i > 0 ? [['Move left: counts more', () => moved(i - 1)] as const] : []),
      ...(i < by.length - 1 ? [['Move right: counts less', () => moved(i + 1)] as const] : []),
      ...(by.length > 1 ? [['Remove', () => change(spliced(by, i, 1), keyOf(by[i ? i - 1 : 1]!))] as const] : []),
    ]);
    const turned = p !== key;
    const way = h(
      'button',
      {
        type: 'button',
        className: 'arr-way',
        title: turned ? 'From last to first. Turn it around' : 'From first to last. Turn it around',
        'aria-label': `${o.label(key)}: turned around`,
        'aria-pressed': String(turned),
        onclick: () => change(spliced(by, i, 1, turned ? key : `-${key}`), key, '.arr-way'),
      },
      turned ? '↑' : '↓',
    );
    return h('span', { className: 'arr-one', dataset: { key } }, name, way);
  };
  return {
    element,
    show(to, of) {
      by = to;
      offered = of;
      add.hidden = !free().length;
      const now = by.map((p) => `${p} ${o.label(keyOf(p))}`).join();
      if (now === drawn) return; // an open menu stays while the list is being loaded
      drawn = now;
      close();
      line.replaceChildren(...by.map(chip));
    },
  };
}
