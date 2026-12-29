// The small bar over the stack of all slabs of a brain (issue #267), or of all sections in a template: which one is under the pointer or at the
// cross. A click on it opens it, at the same point and beside its reference; so does the button. Over one slab or section, a button leads back.
// packages/app/site/shell.js says what is on screen and opens things.
import { besideName, type ViewerCore } from '@allineate/core';
import { h } from '../modes/dom.js';
import { inMri, inSlab, known, mriPoint, mriPosition, onBent, slabAt, type Point, type Scan, type StackSlabs } from './in-stack.js';
import { goTo, pageOf, until, xyz } from './go-to.js';
import type { SlabGrid, SlabPlaces } from './slab-mri.js';

/** the stack of one brain, and what leads to its pieces and back */
export interface Stack {
  /** the list of its pieces (StackSlabs), on the site */
  file: string;
  places(): Promise<SlabPlaces | null>;
  /** opens a piece beside its reference; false when it did not */
  open(o: Scan & { sub: string }): Promise<boolean>;
  /** opens the stack; `at` gives the position to show, from the um per voxel of its first image; left out: where it opens by itself */
  show(at?: (voxel: Point) => Point): Promise<unknown>;
}
export interface OnScreen {
  /** an opened image: the paths of its files, and um per voxel, x, y, z; `corrected`: a slab opens with its strips at the corrected places */
  image?: { paths: string[]; voxel: Point; corrected: boolean };
  /** one piece, and the file of the stack that it is in */
  slab?: SlabGrid & { sub: string; stack: string };
}
export interface StackChipOptions {
  root: HTMLElement;
  /** null: nothing is on screen, or it still opens */
  now(): OnScreen | null;
  core(): ViewerCore | null;
  /** those that the site has, as far as it knows them */
  stacks(): Stack[];
  /** a click opens what is under it: not in every mode, and not while images are laid on each other */
  opens(): boolean;
  /** it could not be opened; what was on screen stays */
  failed(why: string): void;
}
/** how often the list of the slabs is asked for, when it does not come */
const TRIES = 3;
const stainOf = (path: string) => /_stain-([A-Za-z0-9]+)/.exec(path)?.[1] ?? '';
const stainIn = (l: StackSlabs, path: string) => l.image_stains?.[l.images.indexOf(path)] ?? stainOf(path);
const pieceIn = (l: StackSlabs) => l.piece ?? 'slab';
/** a press that moved further than this is a drag, px */
const STILL = 4;

export function installStackChip(o: StackChipOptions): { refresh(): void } {
  const text = h('span', {});
  const go = h('button', { type: 'button', onclick: () => void act?.() });
  const box = h('div', { id: 'hw-stackchip', role: 'group', 'aria-label': 'Slab and stack', hidden: true }, text, go);
  o.root.append(box);
  let act: (() => Promise<void>) | null = null;
  /** by file: the list, or how often it was asked for */
  const lists = new Map<string, { list: StackSlabs | null; tries: number; asked: boolean }>();
  let busy = false;
  let key = '';
  /** what is under the pointer; null: it is not over the stack */
  let under: Point | null = null;
  /** looks for it again: the viewer finds the point a moment after the pointer moved */
  let look: (() => void) | null = null;
  let heard: EventTarget | null = null;

  function listOf(file: string): StackSlabs | null {
    let e = lists.get(file);
    if (!e) lists.set(file, (e = { list: null, tries: 0, asked: false }));
    const it = e;
    if (!it.asked && it.tries < TRIES) {
      it.asked = true;
      it.tries++;
      fetch(file)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((j: StackSlabs) => (it.list = j))
        .catch(() => (it.asked = false));
    }
    return it.list;
  }
  /** the stack on screen, with one of its stains or without */
  function stackOf(paths: readonly string[]): { stack: Stack; list: StackSlabs } | null {
    if (paths.length < 2) return null;
    for (const stack of o.stacks()) {
      const list = listOf(stack.file);
      if (list && paths.some((p) => list.images.includes(p) && stainIn(list, p))) return { stack, list };
    }
    return null;
  }
  /** follows the pointer over the stack; a click that is no drag opens what is under it */
  function hear(c: ViewerCore) {
    const to = pageOf(c);
    if (!to || heard === to) return;
    heard = to;
    let from: [number, number] | null = null;
    const moved = (e: MouseEvent) => !!from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > STILL;
    // moved away once, it stays a drag when it comes back
    to.addEventListener('pointermove', (e: PointerEvent) => void (moved(e) && (from = null)), { capture: true, passive: true });
    to.addEventListener('pointercancel', () => void (from = null), true);
    const over = (atOnce = false) => {
      const now = o.core();
      const m = now?.viewer.mouseState;
      if (atOnce) m?.updateUnconditionally?.();
      if (!now || !m?.active) return null;
      const exact = m.unsnappedPosition;
      return xyz(now, exact?.length === m.position.length ? exact : m.position);
    };
    let rest = 0;
    const follow = () => {
      look = () => (under = over());
      requestAnimationFrame(refresh);
      // the viewer tells the place late: once the pointer rests, it is asked again
      clearTimeout(rest);
      rest = window.setTimeout(() => {
        if (look && !from) over(true);
        refresh();
      }, 150);
    };
    to.addEventListener('pointermove', follow, { capture: true, passive: true });
    to.documentElement.addEventListener('pointerleave', () => ((look = under = null), refresh()));
    to.addEventListener(
      'pointerdown',
      (e: PointerEvent) => {
        // a second finger: the two of them move the view
        const plain = e.isPrimary && e.button === 0 && !(e.shiftKey || e.ctrlKey || e.altKey || e.metaKey);
        // the views themselves, not the buttons and lists over them
        from = plain && (e.target as Element | null)?.closest?.('.neuroglancer-rendered-data-panel') ? [e.clientX, e.clientY] : null;
        if ((e.target as Element | null)?.closest?.('button, input, select, a, label')) from = null;
      },
      true,
    );
    const press = (e: MouseEvent) => {
      const still = from && !moved(e);
      from = null;
      const s = still && !busy && o.opens() ? o.now() : null;
      const at = s?.image && over(true);
      const it = s?.image && stackOf(s.image.paths);
      const core = o.core();
      if (at && it && core) void openAt(it.stack, it.list, s.image!, core, at);
    };
    // a mouse: after the viewer heard of its last move. A finger or a pen: the viewer lets no click through, and forgets the place when it lifts
    to.addEventListener('click', press, true);
    to.addEventListener('pointerup', (e: PointerEvent) => void (e.pointerType !== 'mouse' && press(e)), true);
  }
  function show(k: string, said: string, button: string, f: (() => Promise<void>) | null) {
    act = f;
    if (k === key) return;
    key = k;
    text.textContent = said;
    go.textContent = button;
    go.hidden = !f;
    box.hidden = !k;
  }
  const once = (f: () => Promise<void>) => async () => {
    if (busy) return;
    busy = true;
    try {
      await f();
    } catch (e) {
      o.failed(e instanceof Error ? e.message : String(e));
    } finally {
      busy = false;
      look = under = null;
      key = '?';
      refresh();
    }
  };
  function refresh() {
    if (busy) return;
    const s = o.now();
    const c = o.core();
    if (!s || !c) return show('', '', '', null);
    if (s.image) {
      const it = stackOf(s.image.paths);
      if (!it) return show('', '', '', null);
      box.classList.remove('one');
      return overStack(it.stack, it.list, s.image, c);
    }
    const { slab } = s;
    const stack = slab && o.stacks().find((q) => q.file === slab.stack);
    const list = stack && listOf(stack.file);
    if (!slab || !list || slab.sub !== list.subject || !list.slabs[`${slab.sample} ${slab.session}`.trim()]) return show('', '', '', null);
    const back = `\u2039 All ${pieceIn(list)}s`;
    void stack.places().then((p) => {
      if (busy || o.core() !== c) return;
      const at = xyz(c, c.position());
      const um = p && at && inMri(p, slab, at);
      if (um)
        show(
          `slab ${stack.file}`,
          '',
          back,
          once(() => toStack(stack, list)),
        );
      else if (p && at)
        show(
          `lost ${stack.file}`,
          `It is not known exactly where this ${pieceIn(list)} lies in the stack.`,
          back,
          once(async () => void (await stack.show())),
        );
      else show('', '', '', null);
      box.classList.toggle('one', !!(um || (p && at)));
    });
  }
  /** the piece at a point of the stack, in the stains on screen */
  function pieceAt(l: StackSlabs, image: NonNullable<OnScreen['image']>, c: ViewerCore, p: SlabPlaces, at: Point) {
    const um = mriPoint(at, image.voxel, l.origin_um ?? p.mri.origin_um);
    const names = new Set(c.layers().flatMap((q) => (q.visible === false ? [] : [q.name])));
    // the first image is the reference
    const on = image.paths.flatMap((q, i) => (i && names.has(besideName(i - 1)) ? [stainIn(l, q)] : []));
    return { um, on, scan: slabAt(l, um, on) };
  }
  async function openAt(stack: Stack, l: StackSlabs, image: NonNullable<OnScreen['image']>, c: ViewerCore, at: Point) {
    const p = await stack.places();
    const it = p && o.core() === c && pieceAt(l, image, c, p, at);
    if (!it || !it.scan) return;
    const { scan, um } = it;
    await once(async () => {
      show('opens', `Opening ${pieceIn(l)} ${scan.sample}…`, '', null);
      if (!(await stack.open({ sub: l.subject, ...scan }))) return;
      const its = await until(() => o.now()?.slab?.sample === scan.sample && o.now()?.slab?.session === scan.session && o.core());
      const here = o.now()?.slab;
      const found = its && here && inSlab(p, here, um);
      // a section has one plane, and is bent: the point stays in it
      const to: Point | null = found && here?.flat ? [found[0], found[1], 0.5] : found || null;
      if (its && to) await goTo(its, o.core, to);
    })();
  }
  function overStack(stack: Stack, l: StackSlabs, image: NonNullable<OnScreen['image']>, c: ViewerCore) {
    hear(c);
    look?.();
    const cross = xyz(c, c.position());
    const over = o.opens() ? under : null;
    void stack.places().then((p) => {
      if (!p || !cross || busy || o.core() !== c) return;
      // beside the tissue the bar goes on to name what is at the cross
      const pointed = !!over && !!pieceAt(l, image, c, p, over).scan;
      const { scan, on } = pieceAt(l, image, c, p, pointed ? over : cross);
      const piece = pieceIn(l);
      const Piece = piece[0]!.toUpperCase() + piece.slice(1);
      if (!scan) return show('none', `No ${piece} at the cross`, '', null);
      const warn = p.slabs[`${scan.sample} ${scan.session}`.trim()]?.warn ?? '';
      const lost =
        l.only_shown || known(p, scan, image.corrected) ? '' : `The same point is not known in this ${piece}: it opens in the middle.`;
      const other = on.length && !on.includes(scan.stain) ? ` in ${scan.stain}` : '';
      const first = pointed ? `${Piece} ${scan.sample}: click to open it${other}.` : `${Piece} ${scan.sample} at the cross.`;
      show(
        [scan.sample, scan.session, scan.stain, pointed, lost].join('|'),
        [first, warn, lost].filter(Boolean).join(' '),
        `Open ${piece} ${scan.sample}${other}`,
        // the cross can have moved since the bar last looked: its place now is the one to open
        pointed ? null : async () => openAt(stack, l, image, c, xyz(c, c.position()) ?? cross),
      );
    });
  }
  async function toStack(stack: Stack, l: StackSlabs) {
    const [here, c, p] = [o.now()?.slab, o.core(), await stack.places()];
    const at = c && xyz(c, c.position());
    const flat = here && p && at && inMri(p, here, at);
    if (!p || !flat) return;
    const um = onBent(l, `${here.sample} ${here.session}`.trim(), flat);
    await stack.show((voxel) => mriPosition(um, voxel, l.origin_um ?? p.mri.origin_um));
  }
  return { refresh };
}
