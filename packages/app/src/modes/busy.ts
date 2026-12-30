// While Python code runs in the page (issue #450), what would change its input or lose work waits: other images and planes, the shapes, the
// tools, the code, Save. Looking around stays free. The parts of the page are made inert, so they look and act as disabled, and a press on one
// says why. Everything comes back when the run ends, however it ends.
export const BUSY = 'Python is running. This waits until it ends.';
/** the same for two views of an alignment that software made (#654): nothing is drawn on them */
export const COMPARE = 'Keep or drop the alignment first.';

const FREE = new Set([
  'Tab',
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'Escape',
  'Enter',
  ' ',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  '+',
  '-',
  '=',
]);
/** a key that waits: all but those that move and zoom the image, the panel Display and what a text box needs */
export function keyWaits(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, typing: boolean): boolean {
  const k = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) return ['s', 'z', 'y', 'o'].includes(k);
  if (e.shiftKey && !typing && k.startsWith('arrow')) return true; // it tilts the view, and code reads the plane
  return !typing && !e.altKey && !FREE.has(e.key) && k !== 'd';
}

export interface BusyDeps {
  /** the parts of the page that wait */
  parts(): (HTMLElement | null | undefined)[];
  /** the image: no drawing, no change of a shape, no other plane; keys that wait do nothing there. null: free again */
  image(waits: ((e: KeyboardEvent, typing: boolean) => boolean) | null, why: string): void;
  tell(text: string): void;
}
export interface Busy {
  readonly on: boolean;
  /** `why`: what the page says about a press that waits */
  set(on: boolean, why?: string): void;
}
export function busy(d: BusyDeps, win: Window = window): Busy {
  let held: HTMLElement[] = [];
  let on = false;
  let why = BUSY;
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const key = (e: KeyboardEvent) => {
    const typing = !!(e.target as HTMLElement | null)?.matches?.('input, textarea, select');
    if (!keyWaits(e, typing)) return;
    stop(e);
    if (!e.repeat) d.tell(why);
  };
  // an inert part takes no press: it goes to what is behind it, so the place tells
  const press = (e: MouseEvent) => {
    const t = e.target as Node;
    const over = (r: DOMRect) => e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
    // a part that only groups buttons has no box of its own
    if (held.some((x) => t.contains(x) && [x, ...x.children].some((y) => over(y.getBoundingClientRect())))) d.tell(why);
  };
  // what the page says over the image can hold a button that changes the shapes: Undo
  const undo = (e: Event) => {
    if (!(e.target as HTMLElement).closest?.('#told button')) return;
    stop(e);
    d.tell(why);
  };
  const file = (e: Event) => {
    stop(e);
    if (e.type === 'drop') d.tell(why);
  };
  function set(next: boolean, reason = BUSY) {
    if (next === on && reason === why) return;
    const was = on;
    why = reason;
    on = next;
    d.image(on ? keyWaits : null, why);
    if (on === was) return;
    const listen = on ? win.addEventListener.bind(win) : win.removeEventListener.bind(win);
    listen('keydown', key as EventListener, true);
    listen('pointerdown', press as EventListener, true);
    listen('click', undo, true);
    listen('dragover', file, true);
    listen('drop', file, true);
    if (on) {
      held = d.parts().filter((x): x is HTMLElement => !!x && !x.inert);
      for (const x of held) x.inert = true;
    } else {
      for (const x of held) x.inert = false;
      held = [];
    }
    win.document.body.classList.toggle('hw-busy', on);
  }
  return {
    get on() {
      return on;
    },
    set,
  };
}
