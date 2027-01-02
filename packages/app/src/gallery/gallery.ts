// A gallery (issue #703): pictures in a matrix, page by page, with a choice of several of them. It knows nothing about what the items
// are: the host gives them in their order, the words for one of them, and what can be done with the chosen ones. Several can stand on
// one page (`id` begins their ids), and the layout follows the width of the container. All texts of items are data: textContent only.
import { h } from '../modes/dom.js';
import { clampPage, inPolygon, pageCount, PAGE_SIZES, pageItems, Selection, type Point, type SelectMode } from './selection.js';

export interface GalleryItem {
  id: string;
  name: string;
  caption: string;
  /** the heading it stands under */
  group?: string | undefined;
  /** a short word on the tile, such as a state, read out with the name */
  mark?: string | undefined;
  /** the address of its picture, or null when it has none. Asked for only while its page is on screen; `signal` aborts when it leaves */
  picture(signal: AbortSignal, tile: HTMLElement): Promise<string | null> | string | null;
  /** open it alone */
  open(): void;
  /** it opens elsewhere: the button on the tile is this link */
  link?: { url: string; title?: string | undefined } | undefined;
}
export interface GalleryOptions {
  /** begins the ids inside */
  id: string;
  /** what one item is, and several */
  word?: { one: string; many: string };
  select?: SelectMode;
  /** what the host can do with the chosen ones: it stands under the buttons */
  actions?: HTMLElement;
}
export interface Gallery {
  element: HTMLElement;
  /** `items`: what the host's filters leave, in order. `all`: everything in order, so that the chosen stay known while filtered out */
  show(items: readonly GalleryItem[], all?: readonly GalleryItem[]): void;
  /** the gallery is off screen: waiting pictures are not waited for, the choice stays */
  hide(): void;
  chosen(): GalleryItem[];
  /** told after the chosen items, or what is known of them, changed; the returned function stops it */
  onChange(listener: (chosen: GalleryItem[]) => void): () => void;
  destroy(): void;
}

/** a pointer that moves farther than this draws a lasso, and is no click */
const DRAG = 8;
const SVG = 'http://www.w3.org/2000/svg';

interface Tile {
  cell: HTMLElement;
  button: HTMLButtonElement;
  pic: HTMLElement;
  stop: AbortController;
  item: GalleryItem;
}

export function gallery(o: GalleryOptions): Gallery {
  const word = o.word ?? { one: 'item', many: 'items' };
  const pick = new Selection(o.select ?? 'many');
  const known = new Map<string, GalleryItem>();
  const tiles = new Map<string, Tile>();
  const listeners = new Set<(chosen: GalleryItem[]) => void>();
  let page = 0;
  let size: number = 24;
  let onScreen = false;

  const button = (name: string, onclick: () => void, text = '') => h('button', { type: 'button', id: `${o.id}-${name}`, onclick }, text);
  const act = (f: () => void) => () => {
    f();
    update();
  };
  const redo = (f: () => void) => () => {
    f();
    render();
    changed();
  };
  const all = button(
    'all',
    act(() => pick.all()),
  );
  const thisPage = button(
    'page',
    act(() => pick.add(pageItems(pick.view(), page, size))),
    'This page',
  );
  const none = button(
    'none',
    act(() => pick.none()),
    'None',
  );
  const invert = button(
    'invert',
    act(() => pick.invert()),
    'Invert',
  );
  const only = button(
    'only',
    redo(() => pick.showOnlyChosen(!pick.onlyChosen)),
    'Show only chosen',
  );
  const remove = button(
    'remove',
    redo(() => pick.removeChosen()),
    'Remove chosen from view',
  );
  const back = button(
    'back',
    redo(() => pick.bringBack()),
    'Bring all back',
  );
  const turn = (by: number) => () => {
    page = clampPage(page + by, pick.view().length, size);
    render();
    matrix.scrollTop = 0;
  };
  const prev = button('prev', turn(-1), '‹ Previous page');
  const next = button('next', turn(1), 'Next page ›');
  const where = h('span', { id: `${o.id}-where` });
  const per = h(
    'select',
    {
      id: `${o.id}-size`,
      onchange: () => {
        const first = page * size;
        size = Number(per.value);
        page = Math.floor(first / size);
        render();
      },
    },
    ...PAGE_SIZES.map((n) => h('option', { value: String(n), selected: n === size }, `${n} per page`)),
  );
  const count = h('p', { id: `${o.id}-count`, className: 'hw-gal-count', role: 'status' });
  const empty = h('p', { className: 'note', hidden: true }, `No ${word.one} to show.`);
  const chooses = (o.select ?? 'many') !== 'none';
  const bar = h(
    'div',
    { className: 'hw-gal-bar', role: 'toolbar', 'aria-label': `Choose ${word.many}` },
    ...(o.select === undefined || o.select === 'many' ? [all, thisPage, none, invert, only, remove, back] : chooses ? [none] : []),
    h('span', { className: 'hw-gal-pages' }, prev, where, next, per),
  );
  const head = h('div', { className: 'hw-gal-head' }, bar, chooses ? count : null, o.actions);
  const matrix = h('div', { id: `${o.id}-matrix`, className: 'hw-gal-matrix' });
  const element = h('div', { id: o.id, className: 'hw-gal' }, head, matrix);

  // ---------------------------------------------------------- tiles
  function picture(t: Tile): void {
    const { signal } = t.stop;
    const none_ = () => t.pic.replaceChildren(h('span', { className: 'hw-gal-nopic' }, t.item.name));
    const put = (src: string | null) => {
      if (signal.aborted) return;
      if (!src) return none_();
      t.pic.replaceChildren(h('img', { src, alt: '', draggable: false, onerror: none_ }));
    };
    const got = t.item.picture(signal, t.cell);
    if (typeof got === 'string' || got === null) return put(got);
    t.pic.textContent = 'loading…';
    got.then(put, () => put(null));
  }
  function write(t: Tile): void {
    const { item } = t;
    t.button.setAttribute('aria-label', [item.name, item.caption, item.mark].filter(Boolean).join(', '));
    t.button.title = [item.name, item.caption].filter(Boolean).join(' · ');
    t.button.replaceChildren(
      t.pic,
      h('span', { className: 'hw-gal-name' }, item.name),
      h('span', { className: 'hw-gal-caption' }, item.caption),
      item.mark ? h('span', { className: 'hw-gal-mark' }, item.mark) : '',
    );
  }
  function tile(item: GalleryItem): Tile {
    const id = item.id;
    const openIt = () => known.get(id)?.open();
    const press = h('button', {
      type: 'button',
      className: 'hw-gal-tile',
      dataset: { id },
      onclick: (e: MouseEvent) => {
        if (!chooses) return openIt();
        if (e.shiftKey) pick.range(id);
        else pick.toggle(id);
        update();
      },
      ondblclick: () => {
        if (chooses && !item.link) openIt();
      },
    });
    const name = `Open ${[item.name, item.caption].filter(Boolean).join(', ')}`;
    const open = item.link
      ? h(
          'a',
          {
            className: 'hw-gal-open',
            href: item.link.url,
            target: '_blank',
            rel: 'noopener noreferrer',
            title: item.link.title ?? '',
            'aria-label': name,
          },
          'Open ↗',
        )
      : h('button', { type: 'button', className: 'hw-gal-open', title: name, 'aria-label': name, onclick: openIt }, 'Open');
    const cell = h('div', { className: 'hw-gal-cell' }, press, open);
    const t: Tile = { cell, button: press, pic: h('span', { className: 'hw-gal-pic' }), stop: new AbortController(), item };
    write(t);
    return t;
  }
  function drop(id: string): void {
    tiles.get(id)?.stop.abort();
    tiles.delete(id);
  }

  function render(): void {
    if (!onScreen) return;
    endLasso();
    const view = pick.view();
    page = clampPage(page, view.length, size);
    const ids = pageItems(view, page, size);
    for (const id of [...tiles.keys()]) if (!ids.includes(id)) drop(id);
    const focused = document.activeElement as HTMLElement | null;
    const nodes: HTMLElement[] = [];
    const fresh: Tile[] = [];
    let group: string | undefined;
    ids.forEach((id, i) => {
      const item = known.get(id)!;
      if (item.group && (i === 0 || item.group !== group)) nodes.push(heading(view, page * size + i));
      group = item.group;
      let t = tiles.get(id);
      if (!t) {
        tiles.set(id, (t = tile(item)));
        fresh.push(t);
      } else if (t.item !== item) {
        const changed_ = t.item.name !== item.name || t.item.caption !== item.caption || t.item.mark !== item.mark;
        t.item = item;
        if (changed_) write(t);
      }
      nodes.push(t.cell);
    });
    matrix.replaceChildren(...nodes, empty);
    empty.hidden = !!ids.length;
    // a tile that was moved lost the focus
    if (focused && focused !== document.activeElement && matrix.contains(focused)) focused.focus({ preventScroll: true });
    for (const t of fresh) picture(t);
    where.textContent = `Page ${page + 1} of ${pageCount(view.length, size)}`;
    prev.disabled = page === 0;
    next.disabled = page >= pageCount(view.length, size) - 1;
    states();
  }
  /** the heading over the item at `from` of the view, with all of its group from the group's start */
  function heading(view: readonly string[], from: number): HTMLElement {
    const group = known.get(view[from]!)!.group!;
    const same = (id: string | undefined) => !!id && known.get(id)?.group === group;
    let a = from;
    let b = from;
    while (same(view[a - 1])) a--;
    while (same(view[b + 1])) b++;
    const ids = view.slice(a, b + 1);
    return h(
      'div',
      { className: 'hw-gal-group' },
      h('b', {}, group),
      o.select === undefined || o.select === 'many'
        ? h(
            'button',
            {
              type: 'button',
              'aria-label': `Select all ${ids.length} in ${group}`,
              onclick: () => {
                pick.add(ids);
                update();
              },
            },
            `Select all ${ids.length}`,
          )
        : '',
    );
  }
  /** what is chosen, on the tiles and in words; no tile is built again */
  function states(): void {
    for (const [id, t] of tiles) {
      const on = pick.has(id);
      if (chooses) t.button.setAttribute('aria-pressed', String(on));
      t.cell.classList.toggle('hw-gal-on', on);
    }
    const chosen = pick.chosen().length;
    const view = pick.view().length;
    const out = pick.outOfSight();
    all.textContent = `All ${view}`;
    all.disabled = !view;
    thisPage.disabled = invert.disabled = !view;
    none.disabled = !chosen;
    only.setAttribute('aria-pressed', String(pick.onlyChosen));
    only.disabled = !chosen && !pick.onlyChosen;
    remove.disabled = !chosen;
    back.disabled = !pick.removedCount && !pick.onlyChosen;
    const said = [
      `${chosen} ${chosen === 1 ? word.one : word.many} chosen`,
      out ? `${out} of them not shown because of the filters` : '',
      pick.removedCount ? `${pick.removedCount} removed from view` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    // written only when it differs: the region is read out at every change
    if (count.textContent !== said) count.textContent = said;
  }
  const chosenItems = (): GalleryItem[] => pick.chosen().flatMap((id) => known.get(id) ?? []);
  function changed(): void {
    const l = chosenItems();
    for (const f of listeners) f(l);
  }
  function update(): void {
    states();
    changed();
  }

  // ---------------------------------------------------------- keys
  matrix.addEventListener('keydown', (e) => {
    const at = e.target as HTMLElement;
    if (!at.classList.contains('hw-gal-tile') || e.ctrlKey || e.metaKey || e.altKey) return;
    const l = [...matrix.querySelectorAll<HTMLElement>('.hw-gal-tile')];
    const i = l.indexOf(at);
    let to: HTMLElement | undefined;
    if (e.key === 'ArrowLeft') to = l[i - 1];
    else if (e.key === 'ArrowRight') to = l[i + 1];
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const down = e.key === 'ArrowDown';
      const here = at.getBoundingClientRect();
      const beyond = l
        .map((x) => [x, x.getBoundingClientRect()] as const)
        .filter(([, r]) => (down ? r.top > here.top + 1 : r.top < here.top - 1));
      // the nearest row, and in it the nearest column
      const rows = beyond.map(([, r]) => r.top);
      const row = down ? Math.min(...rows) : Math.max(...rows);
      to = beyond
        .filter(([, r]) => Math.abs(r.top - row) < 1)
        .sort((a, b) => Math.abs(a[1].left - here.left) - Math.abs(b[1].left - here.left))[0]?.[0];
    } else return;
    e.preventDefault();
    to?.focus();
  });

  // ---------------------------------------------------------- lasso
  let drag: { pointer: number; from: Point; points: Point[]; line: SVGSVGElement | null; cancelled: boolean } | null = null;
  let swallow = false;
  /** in the coordinates of the matrix's content: they stay when it scrolls */
  const at = (x: number, y: number): Point => {
    const r = matrix.getBoundingClientRect();
    return [x - r.left + matrix.scrollLeft, y - r.top + matrix.scrollTop];
  };
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !drag) return;
    e.preventDefault();
    e.stopPropagation();
    drag.cancelled = true;
    drag.line?.remove();
    drag.line = null;
  };
  function endLasso(): void {
    drag?.line?.remove();
    drag = null;
    window.removeEventListener('keydown', onEscape, true);
  }
  function draw(): void {
    if (!drag) return;
    if (!drag.line) {
      drag.line = document.createElementNS(SVG, 'svg');
      drag.line.setAttribute('class', 'hw-gal-lasso');
      drag.line.setAttribute('aria-hidden', 'true');
      drag.line.append(document.createElementNS(SVG, 'polygon'));
      // the size of the content as it is without the line
      drag.line.style.width = `${matrix.scrollWidth}px`;
      drag.line.style.height = `${matrix.scrollHeight}px`;
      matrix.append(drag.line);
      matrix.setPointerCapture(drag.pointer);
      window.addEventListener('keydown', onEscape, true);
    }
    drag.line.firstElementChild!.setAttribute('points', drag.points.map((p) => p.join(',')).join(' '));
  }
  if (o.select === undefined || o.select === 'many') {
    matrix.classList.add('hw-gal-lassoes');
    matrix.addEventListener('pointerdown', (e) => {
      swallow = false;
      if (e.pointerType === 'touch' || e.button !== 0) return; // a finger scrolls
      const box = matrix.getBoundingClientRect();
      if (e.clientX - box.left > matrix.clientWidth) return; // the scroll bar
      endLasso();
      const from = at(e.clientX, e.clientY);
      drag = { pointer: e.pointerId, from, points: [from], line: null, cancelled: false };
    });
    matrix.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      if (!(e.buttons & 1)) return endLasso(); // released outside
      if (drag.cancelled) return;
      const p = at(e.clientX, e.clientY);
      drag.points.push(p);
      if (drag.line || Math.hypot(p[0] - drag.from[0], p[1] - drag.from[1]) > DRAG) draw();
    });
    matrix.addEventListener('pointerup', (e) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      const { line, points, cancelled } = drag;
      endLasso();
      if (!line && !cancelled) return;
      // the click that follows a drag chooses nothing
      swallow = true;
      setTimeout(() => (swallow = false));
      if (cancelled) return;
      const inside = [...tiles]
        .filter(([, t]) => {
          const r = t.button.getBoundingClientRect();
          return inPolygon(at(r.left + r.width / 2, r.top + r.height / 2), points);
        })
        .map(([id]) => id);
      // in the order of the page, not that in which the tiles were made
      const order = pick.view().filter((id) => inside.includes(id));
      if (e.altKey) pick.drop(order);
      else pick.add(order);
      update();
    });
    matrix.addEventListener('pointercancel', endLasso);
    // a pen draws: it does not scroll as a finger does
    matrix.addEventListener('touchmove', (e) => drag && e.preventDefault(), { passive: false });
    matrix.addEventListener('dragstart', (e) => e.preventDefault());
    element.addEventListener(
      'click',
      (e) => {
        if (!swallow) return;
        swallow = false;
        e.preventDefault();
        e.stopPropagation();
      },
      true,
    );
  }

  function hide(): void {
    onScreen = false;
    endLasso();
    for (const id of [...tiles.keys()]) drop(id);
    matrix.replaceChildren();
  }

  return {
    element,
    show(items, everything = items) {
      for (const i of everything) known.set(i.id, i);
      for (const i of items) known.set(i.id, i);
      // the page stays with its first item; when that one is gone, the first page is shown
      const first = pick.view()[page * size];
      pick.setItems(
        items.map((i) => i.id),
        everything.map((i) => i.id),
      );
      const now = first === undefined ? -1 : pick.view().indexOf(first);
      page = now < 0 ? 0 : Math.floor(now / size);
      onScreen = true;
      render();
      changed();
    },
    hide,
    chosen: chosenItems,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    destroy() {
      hide();
      listeners.clear();
      element.remove();
    },
  };
}
