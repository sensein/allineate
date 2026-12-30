// "Align two images" (issue #654): one button in the same words wherever images are on screen, however they are shown. It asks which image stays
// and which one moves, and who aligns them. The list of images comes from open-images.ts. Beside it stands the other way to see them: side by side
// when they lie on each other, and back to what was on screen before two images were opened on each other for this.
import { h } from '../modes/dom.js';
import type { OpenImages } from './open-images.js';

export interface AlignTwoOptions {
  images(): OpenImages;
  /** what is chosen to begin with */
  first(): { stays: number; moves: number };
  /** starts it; a text: why not */
  start(stays: number, moves: number, how: 'software' | 'hand'): Promise<string>;
  /** the other way to see these images, in words, or '' */
  back(): string;
  goBack(): void;
}
export function installAlignTwo(o: AlignTwoOptions) {
  const button = (text: string, id: string, onclick: () => void) => h('button', { type: 'button', id, onclick }, text);
  const open = button('Align two images', 'two-open', () => (pop ? close(true) : ask()));
  open.title = 'Lay one of the open images on another one';
  open.setAttribute('aria-expanded', 'false');
  const back = button('', 'two-back', () => o.goBack());
  const element = h('span', { id: 'two', role: 'group', 'aria-label': 'Align two images' }, back, open);
  let pop: HTMLElement | null = null;
  let off: () => void = () => {};
  function close(focus = false): void {
    off();
    pop?.remove();
    pop = null;
    open.setAttribute('aria-expanded', 'false');
    if (focus && open.isConnected) open.focus();
  }
  function ask(): void {
    const all = o.images();
    const say = h('p', { id: 'two-say', role: 'status' });
    const pick = (id: string, at: number) => {
      const s = h('select', { id, onchange: () => look() }, ...all.images.map((q) => h('option', { value: String(q.key) }, q.name)));
      s.value = String(at);
      return s;
    };
    const { stays, moves } = o.first();
    const [a, b] = [pick('two-stays', stays), pick('two-moves', moves)];
    const go = async (how: 'software' | 'hand') => {
      const at = [+a.value, +b.value] as const;
      close();
      const why = await o.start(...at, how);
      if (!why) return;
      ask();
      const p = document.getElementById('two-say');
      if (p) p.textContent = why;
    };
    const auto = button('Align automatically', 'two-auto', () => void go('software'));
    const hand = button('By hand…', 'two-hand', () => void go('hand'));
    auto.className = 'primary';
    const none = !!all.software && !!all.hand;
    const look = () => {
      const same = !none && a.value === b.value ? 'Choose two different images.' : '';
      auto.disabled = !!(same || all.software);
      hand.disabled = !!(same || all.hand);
      say.textContent = same || all.software || 'You see the images before and after, and then keep the result or drop it.';
    };
    pop = h(
      'div',
      { id: 'two-pop', role: 'dialog', 'aria-label': 'Align two images' },
      h('b', {}, 'Align two images'),
      ...(none ? [] : [h('label', {}, h('span', {}, 'Stays'), a), h('label', {}, h('span', {}, 'Moves'), b)]),
      say,
      h(
        'div',
        {},
        ...(none ? [] : [auto, hand]),
        button(none ? 'Close' : 'Cancel', 'two-close', () => close(true)),
      ),
    );
    look();
    document.body.append(pop);
    const r = open.getBoundingClientRect();
    pop.style.left = `${Math.max(6, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
    const low = r.bottom + 4 + pop.offsetHeight > innerHeight - 8;
    pop.style.top = `${Math.max(6, low ? r.top - pop.offsetHeight - 6 : r.bottom + 4)}px`;
    open.setAttribute('aria-expanded', 'true');
    const outside = (e: Event) => {
      if (!pop?.contains(e.target as Node) && !element.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(true);
      else if (!pop?.contains(e.target as Node)) return;
      e.stopImmediatePropagation(); // the keys of the page wait
    };
    addEventListener('pointerdown', outside, true);
    addEventListener('keydown', key, true);
    off = () => {
      removeEventListener('pointerdown', outside, true);
      removeEventListener('keydown', key, true);
      off = () => {};
    };
    pop.querySelector<HTMLElement>(none ? 'button' : 'select')?.focus();
  }
  return {
    element,
    /** another image, or the way back came or went */
    refresh(): void {
      const t = o.back();
      back.textContent = /^Back/.test(t) ? `‹ ${t}` : t;
      back.hidden = !t;
      if (pop && !element.isConnected) close();
    },
    close,
  };
}
