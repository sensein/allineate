// The small bar over the stack of all slabs (issue #267): which slab is at the cross, or where the person clicked, and a button that opens
// it at the same point. Over one of these slabs it leads back to the stack. packages/app/site/shell.js says what is on screen and opens things.
import { besideName, type ViewerCore } from '@allineate/core';
import { h } from '../modes/dom.js';
import { inMri, inSlab, known, mriPoint, mriPosition, slabAt, type Point, type Scan, type StackSlabs } from './in-stack.js';
import type { SlabGrid, SlabPlaces } from './slab-mri.js';

export interface OnScreen {
  /** an opened image: the paths of its files, and um per voxel, x, y, z; `corrected`: a slab opens with its strips at the corrected places */
  image?: { paths: string[]; voxel: Point; corrected: boolean };
  slab?: SlabGrid & { sub: string };
}
export interface StackChipOptions {
  root: HTMLElement;
  /** null: nothing is on screen, or it still opens */
  now(): OnScreen | null;
  core(): ViewerCore | null;
  places(): Promise<SlabPlaces | null>;
  /** opens the scan that the stack shows; false when it did not */
  openSlab(o: Scan & { sub: string }): Promise<boolean>;
  /** opens the stack; `at` gives the position to show, from the um per voxel of its first image */
  openStack(at: (voxel: Point) => Point): Promise<unknown>;
  /** it could not be opened; what was on screen stays */
  failed(why: string): void;
}
/** how often the list of the slabs is asked for, when it does not come */
const TRIES = 3;
const XYZ = ['x', 'y', 'z'];
const stainOf = (path: string) => /_stain-([A-Za-z0-9]+)/.exec(path)?.[1] ?? '';

export function installStackChip(o: StackChipOptions): { refresh(): void } {
  const text = h('span', {});
  const go = h('button', { type: 'button', onclick: () => void act?.() });
  const box = h('div', { id: 'hw-stackchip', role: 'group', 'aria-label': 'Slab and stack', hidden: true }, text, go);
  o.root.append(box);
  let act: (() => Promise<void>) | null = null;
  let list: StackSlabs | null = null;
  let asked = false;
  let tries = 0;
  let busy = false;
  let key = '';
  /** where the person clicked, as long as the view has not gone elsewhere */
  let clicked: { at: Point; cross: string } | null = null;
  let heard: EventTarget | null = null;

  const read = () => {
    if (asked || tries >= TRIES) return;
    asked = true;
    tries++;
    fetch('stack-slabs.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: StackSlabs) => (list = j))
      .catch(() => (asked = false));
  };
  const xyz = (c: ViewerCore, p: ArrayLike<number>): Point | null => {
    const names = c.dimensionNames();
    const at = XYZ.map((n) => p[names.indexOf(n)]);
    return at.every((v) => Number.isFinite(v)) ? (at as Point) : null;
  };
  /** the page that the viewer draws in */
  const pageOf = (c: ViewerCore) => {
    const [panel] = c.viewer.display.panels;
    return (panel?.element as HTMLElement | undefined)?.ownerDocument;
  };
  /** a click that is no drag marks the point under it */
  function hear(c: ViewerCore) {
    const to = pageOf(c);
    if (!to || heard === to) return;
    heard = to;
    let from: [number, number] | null = null;
    to.addEventListener('pointerdown', (e: PointerEvent) => (from = e.button === 0 ? [e.clientX, e.clientY] : null), true);
    to.addEventListener(
      'pointerup',
      (e: PointerEvent) => {
        if (!from || Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 4) return;
        const m = c.viewer.mouseState;
        const at = m?.active ? xyz(c, m.position) : null;
        if (at) clicked = { at, cross: String(c.position()) };
        refresh();
      },
      true,
    );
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
      key = '?';
      refresh();
    }
  };
  /** what a function that can wait gives as soon as it does not wait any more: the image on screen, and its viewer */
  async function until<T>(f: () => T | null | false): Promise<T | null> {
    for (let i = 0; i < 600; i++) {
      const got = f();
      if (got) return got;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }

  function refresh() {
    if (busy) return;
    const s = o.now();
    const c = o.core();
    if (!s || !c) return show('', '', '', null);
    if (s.image) {
      if (s.image.paths.length > 1) read();
      if (!list || !s.image.paths.some((p) => list!.images.includes(p) && stainOf(p))) return show('', '', '', null);
      box.classList.remove('one');
      return overStack(list, s.image, c);
    }
    if (s.slab && list === null && !asked) read();
    if (!s.slab || s.slab.sub !== list?.subject || !list.slabs[`${s.slab.sample} ${s.slab.session}`]) return show('', '', '', null);
    const { slab } = s;
    void o.places().then((p) => {
      if (busy || o.core() !== c) return;
      const at = xyz(c, c.position());
      const back = p && at && inMri(p, slab, at);
      if (back) show('slab', '', 'Show in the stack', once(toStack));
      else if (p && at) show('lost', 'It is not known exactly where this slab lies in the stack.', '', null);
      else show('', '', '', null);
      box.classList.toggle('one', !!back);
    });
  }
  function overStack(l: StackSlabs, image: NonNullable<OnScreen['image']>, c: ViewerCore) {
    hear(c);
    const point = () => {
      if (clicked && clicked.cross !== String(c.position())) clicked = null;
      return clicked?.at ?? xyz(c, c.position());
    };
    const at = point();
    void o.places().then((p) => {
      if (!p || !at || busy || o.core() !== c) return;
      const um = mriPoint(at, image.voxel, p.mri.origin_um);
      const names = new Set(c.layers().flatMap((q) => (q.visible === false ? [] : [q.name])));
      // the first image is the MRI
      const on = image.paths.flatMap((q, i) => (i && names.has(besideName(i - 1)) ? [stainOf(q)] : []));
      const slab = slabAt(l, um, on);
      const where = clicked ? 'where you clicked' : 'at the cross';
      if (!slab) return show('none', `No slab ${where}`, '', null);
      const warn = p.slabs[`${slab.sample} ${slab.session}`]?.warn ?? '';
      const lost = known(p, slab, image.corrected) ? '' : 'The same point is not known in this slab: it opens in the middle.';
      const other = on.length && !on.includes(slab.stain) ? ` in ${slab.stain}` : '';
      show(
        [slab.sample, slab.session, slab.stain, where, lost].join('|'),
        [`Slab ${slab.sample} ${where}.`, warn, lost].filter(Boolean).join(' '),
        `Open slab ${slab.sample}${other}`,
        once(async () => {
          // the cross can have moved since the bar last looked: in the same slab, its place now is the one to open
          const last = point();
          const now = last && mriPoint(last, image.voxel, p.mri.origin_um);
          const there = now && slabAt(l, now, on);
          const goal = there && there.session === slab.session && there.sample === slab.sample ? now : um;
          if (!(await o.openSlab({ sub: l.subject, ...slab }))) return;
          const its = await until(() => o.now()?.slab?.session === slab.session && o.core());
          const here = o.now()?.slab;
          const to = its && here && inSlab(p, here, goal);
          if (!to) return;
          // the viewer sets its own first place late, once it knows the image: ours holds when it stays for a while
          let held = 0;
          let moved = false; // the person goes on by themselves
          const theirs = pageOf(its);
          const stop = () => (moved = true);
          const how = ['pointerdown', 'wheel', 'keydown'];
          for (const e of how) theirs?.addEventListener(e, stop, { capture: true, passive: true });
          await until(() => {
            if (moved) return true;
            const c2 = o.core();
            const now = c2 && xyz(c2, c2.position());
            if (now?.every((v, i) => Math.abs(v - to[i]!) < 1)) return ++held > 10;
            held = 0;
            c2?.moveTo({ x: to[0], y: to[1], z: to[2] });
            return false;
          });
          for (const e of how) theirs?.removeEventListener(e, stop, { capture: true });
        }),
      );
    });
  }
  async function toStack() {
    const [here, c, p] = [o.now()?.slab, o.core(), await o.places()];
    const at = c && xyz(c, c.position());
    const um = here && p && at && inMri(p, here, at);
    if (!p || !um) return;
    await o.openStack((voxel) => mriPosition(um, voxel, p.mri.origin_um));
  }
  return { refresh };
}
