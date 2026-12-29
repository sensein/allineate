// The controls for aligning two images that are open together (issue #242): one line that says the next step, the tools, and the pairs with
// how far each is off. They drive align3d-views.ts in the Neuroglancer page. createElement and textContent only.
import type { FitKind, HandAlign, HandFit, VolumeInfo } from '@allineate/core';
import { h, isTyping } from '../modes/dom.js';
import type { Align3dInfo, Align3dStart, installAlign3d } from './align3d-views.js';

type Views = ReturnType<typeof installAlign3d>;
export interface Align3dBarOptions {
  /** the bar under the views */
  bar: HTMLElement;
  views(): Views | null;
  /** lays the image where the person marked it, and shows it there */
  apply(beside: number, hand: HandAlign): Promise<void>;
  /** the page shows, or no longer shows, what it hides while two images are aligned */
  busy(on: boolean): void;
}
const KINDS: [FitKind, string, string][] = [
  ['rigid', 'Turn and move', 'Keeps shape and size'],
  ['similar', 'Also change the size', 'One stretch for all directions'],
  ['affine', 'Stretch each way', 'Every direction by itself, with shear (affine). A volume needs 4 pairs, not all in one plane'],
];
/** a length in words */
export const offText = (v: number, um: boolean): string =>
  v < 0.01
    ? `0 ${um ? 'µm' : 'voxels'}`
    : !um
      ? `${+v.toPrecision(2)} voxels`
      : v >= 1000
        ? `${+(v / 1000).toPrecision(3)} mm`
        : `${+v.toPrecision(2)} µm`;
/** how good a fit is, in plain words */
export function fitText(f: HandFit, pairs: number): string {
  const s = f.stretch;
  const same = Math.max(...s) - Math.min(...s) < 1e-3;
  const size = s.every((v) => Math.abs(v - 1) < 1e-3)
    ? ''
    : ` Size x ${same ? +s[0].toPrecision(3) : `${s.map((v) => +v.toPrecision(3)).join(', ')} (z, y, x)`}.`;
  const good = f.spare
    ? `The ${pairs} pairs are ${offText(f.rms, f.um)} off on average.`
    : 'These pairs are just enough for a fit. One more pair shows how good it is.';
  return `${good}${size}${f.mirrored ? ' The image looks mirrored.' : ''}`;
}
/** the next step in plain words */
export function stepText(a: Align3dInfo): string {
  if (a.joined) return `Both views show the same place. ${typeof a.fit === 'string' ? '' : fitText(a.fit, a.pairs)}`.trim();
  const { side, number } = a.next;
  if (side) return `Point ${number}: now click the same place in ${a.names[side]}.`;
  if (!a.pairs)
    return 'Click a place that you find in both images. Then click the same place in the other image. Nothing moves when you click.';
  return typeof a.fit === 'string' ? a.fit : fitText(a.fit, a.pairs);
}

export function installAlign3dBar(o: Align3dBarOptions) {
  const doc = o.bar.ownerDocument;
  const button = (text: string, id: string, title: string, onclick: () => void) =>
    h('button', { type: 'button', id, title, onclick }, text);
  const now = () => {
    const v = o.views();
    return v?.on ? v : null;
  };
  let target = -1;
  const say = h('p', { id: 'al3-say', role: 'status' });
  const kinds = KINDS.map(([k, text, title]) => {
    const r = h('input', { type: 'radio', name: 'al3-kind', id: `al3-${k}`, onchange: () => now()?.set({ kind: k }) });
    return { k, r, label: h('label', { className: 'check', title }, r, text) };
  });
  const mirror: HTMLInputElement = h('input', {
    type: 'checkbox',
    id: 'al3-mirror',
    onchange: () => now()?.set({ mirror: mirror.checked }),
  });
  const mirrored = h(
    'label',
    { className: 'check', title: 'The image shows the other side: left and right are swapped' },
    mirror,
    'Mirrored',
  );
  const see = button('See the fit', 'al3-see', 'Both views show the same place, and move together', () => {
    const v = now();
    if (v) v.join(!v.info()!.joined);
  });
  const drop = button('Remove pair', 'al3-remove', 'The chosen pair (Delete)', () => now()?.remove());
  const undo = button('Undo', 'al3-undo', 'The last step (Ctrl+Z)', () => now()?.undo());
  const cancel = button('Cancel', 'al3-cancel', 'The images lie as before', () => stop());
  const done = button('Done', 'al3-done', 'Lay the image as the pairs say', () => void finish());
  const pairs = h('div', { id: 'al3-pairs', className: 'al3-row', role: 'group', 'aria-label': 'Pairs' });
  o.bar.replaceChildren(
    say,
    h('div', { className: 'al3-row' }, ...kinds.map((q) => q.label), mirrored, see, drop, undo, cancel, done),
    pairs,
    h(
      'p',
      { className: 'al3-how' },
      'Space and drag moves a view. Scroll goes through the planes, Ctrl and scroll zooms. Drag a point to correct it. ' +
        'On a touch screen two fingers move and zoom a view.',
    ),
  );

  let sig = '';
  function refresh(): void {
    const v = now();
    const a = v?.info() ?? null;
    if (o.bar.hidden !== !a) {
      o.bar.hidden = !a;
      o.busy(!!a);
    }
    const s = JSON.stringify(a);
    if (s === sig) return;
    sig = s;
    if (!a) return;
    const fit = typeof a.fit === 'string' ? null : a.fit;
    say.textContent = stepText(a);
    for (const { k, r } of kinds) r.checked = k === a.kind;
    mirrored.hidden = a.kind === 'affine';
    mirror.checked = a.mirror;
    see.textContent = a.joined ? 'Back to the points' : 'See the fit';
    see.disabled = !a.joined && !fit;
    drop.disabled = a.picked === null;
    undo.disabled = !a.canUndo;
    done.disabled = !fit || !!a.next.side;
    done.classList.toggle('primary', !done.disabled);
    pairs.replaceChildren(
      ...Array.from({ length: a.pairs }, (_, k) => {
        const off = fit?.spare ? offText(fit.off[k]!, fit.um) : '';
        const b = button(
          `${k + 1}${off && `: ${off}`}`,
          `al3-pair-${k + 1}`,
          `Show pair ${k + 1} in both views${off && `. It is ${off} off`}`,
          () => now()?.goTo(k),
        );
        b.setAttribute('aria-pressed', String(a.picked === k));
        return b;
      }),
    );
  }
  function stop(): void {
    now()?.stop();
    refresh();
  }
  async function finish(): Promise<void> {
    const v = now();
    const hand = v?.result();
    if (!hand) return;
    const { changed } = v!.info()!;
    const i = target;
    stop();
    // the image lies there already: laid again, it would count as work that is not saved
    if (changed) await o.apply(i, hand);
  }
  for (const type of ['keydown', 'keyup'] as const)
    doc.defaultView!.addEventListener(
      type,
      (e) => {
        const t = e.target as HTMLElement | null;
        const v = now();
        if (!v || doc.querySelector('dialog[open]') || (isTyping(t) && !/^(checkbox|radio)$/.test((t as HTMLInputElement).type))) return;
        // the space bar presses the button that has the focus
        if (e.key === ' ' && t && /^(BUTTON|INPUT|SUMMARY)$/.test(t.tagName)) return;
        if (!v.key(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      true,
    );
  return {
    refresh,
    /** starts, or says why not */
    start(info: VolumeInfo, s: Omit<Align3dStart, 'info'>): string {
      const v = o.views();
      if (!v) return 'The view is still being built.';
      v.onChange(refresh);
      const why = v.start({ info, ...s });
      if (!why) target = s.beside;
      refresh();
      return why;
    },
    stop,
  };
}
