// The controls for comparing images of a stack (issue #280), in the bar under the image: how many views, the next stain, outlines, and
// the panel that aligns two images by hand. They drive views.ts in the Neuroglancer page. createElement and textContent only.
import { h, isTyping } from '../modes/dom.js';
import { twoWays } from '../numbers.js';
import type { AlignInfo, ViewsApi, ViewsInfo } from './views.js';

export interface CompareBarOptions {
  /** the bar under the image; the controls are added to it, and the panel below it */
  bar: HTMLElement;
  views(): ViewsApi | null;
}
const LINKED = 'Views are linked: they move and zoom together. "Let go" on a view moves it alone.';
const um = (v: number) => (v >= 1000 ? `${+(v / 1000).toPrecision(3)} mm` : `${+v.toPrecision(2)} µm`);

export function installCompareBar(o: CompareBarOptions) {
  const api = () => {
    const v = o.views();
    return v?.on ? v : null;
  };
  const button = (text: string, id: string, title: string, onclick: () => void) =>
    h('button', { type: 'button', id, title, onclick }, text);
  const counts = [1, 2, 3, 4].map((n) => {
    const b = button(String(n), `cmp-${n}`, n === 1 ? 'One image' : `${n} images side by side`, () => api()?.setCount(n));
    b.setAttribute('aria-label', n === 1 ? 'One view' : `${n} views`);
    return b;
  });
  const flip = button('Next stain (F)', 'cmp-flip', '', () => void api()?.flip(1));
  const alignButton = button('Align…', 'cmp-align-open', 'Lay the image of the active view on another one', () => openAlign());
  const outlines = h('input', {
    type: 'checkbox',
    id: 'cmp-outlines',
    checked: true,
    onchange: () => api()?.setOutlines(outlines.checked),
  });
  const group = h(
    'div',
    { id: 'cmp-bar', role: 'group', 'aria-label': 'Compare images' },
    h('span', { id: 'cmp-counts', role: 'group', 'aria-label': 'Views' }, 'Views ', ...counts),
    flip,
    alignButton,
    h(
      'label',
      { className: 'check', title: 'Shapes of the other images, dashed, where they lie on this one' },
      outlines,
      'Outlines of other images',
    ),
  );

  // ------------------------------------------------------------ the panel that aligns
  const what = h('b', { id: 'cmp-what' });
  const say = h('span', { id: 'cmp-say', role: 'status' });
  const way = (k: 'move' | 'points', text: string) => {
    const r = h('input', { type: 'radio', name: 'cmp-way', id: `cmp-way-${k}`, onchange: () => api()?.align.way(k) });
    return { r, label: h('label', { className: 'check' }, r, text) };
  };
  const move = way('move', 'Drag and turn');
  const points = way('points', 'Match points');
  const turn = h('input', { type: 'text', inputMode: 'decimal', id: 'cmp-turn', 'aria-label': 'Turned by, in degrees' });
  const turnNow = () => {
    const t = turn.value.trim().replace(',', '.').replace('−', '-');
    const v = Number(t);
    if (!t || !Number.isFinite(v) || twoWays(turn.value)) return void (say.textContent = 'The turn is not a number of degrees.');
    api()?.align.turnTo(v);
  };
  turn.onchange = turnNow;
  const by = (deg: number) =>
    button(`${deg > 0 ? '+' : '−'}${Math.abs(deg)}°`, `cmp-turn${deg}`, `Turn ${deg > 0 ? 'right' : 'left'}`, () => api()?.align.turn(deg));
  const byHand = h(
    'span',
    { id: 'cmp-hand', className: 'cmp-row' },
    'Turned ',
    turn,
    '° ',
    by(-90),
    by(-1),
    by(1),
    by(90),
    button('Mirror', 'cmp-mirror', 'Mirror left to right', () => api()?.align.mirror()),
  );
  const stretch = h('input', { type: 'checkbox', id: 'cmp-stretch', onchange: () => api()?.align.stretch(stretch.checked) });
  const use = button('Use these points', 'cmp-use', '', () => {
    const f = api()?.align.usePoints();
    if (f)
      used = `Aligned. The points fit within ${um(f.worst)}${f.scale !== 1 ? `, size x ${+f.scale.toPrecision(4)}` : ''}${f.mirror ? ', mirrored' : ''}.`;
    refresh();
  });
  use.className = 'primary';
  const byPoints = h(
    'span',
    { id: 'cmp-points', className: 'cmp-row' },
    use,
    button('Clear points', 'cmp-clear', '', () => api()?.align.clearPoints()),
    h('label', { className: 'check', title: 'Off: the image is only moved and turned' }, stretch, 'Also change the size'),
  );
  const undo = button('Undo', 'cmp-undo', '', () => api()?.align.undo());
  const reset = button('Remove alignment', 'cmp-reset', 'Link this image by center and size again', () => api()?.align.reset());
  const panel = h(
    'div',
    { id: 'cmp-align', hidden: true, role: 'group', 'aria-label': 'Align by hand' },
    h(
      'span',
      { className: 'cmp-row' },
      what,
      move.label,
      points.label,
      byHand,
      byPoints,
      undo,
      reset,
      button('Done', 'cmp-done', 'Esc', () => api()?.align.stop()),
    ),
    say,
  );
  o.bar.append(group, panel);

  let note = '';
  let used = '';
  function openAlign(): void {
    const v = api();
    if (!v) return;
    note = '';
    let i = v.info();
    if (i.align) return v.align.stop();
    if (i.views.length < 2) {
      v.setCount(2);
      i = v.info();
    }
    // the first view stays; the active one is laid on it, or the second when the first is active
    const own = i.active === 0 ? 1 : i.active;
    if (!v.align.start(own, 0)) note = 'Both views show the same image. Choose another one in one of them.';
    refresh();
  }
  const STEPS = (n: [number, number]) => {
    const pairs = Math.min(...n);
    const half = n[0] !== n[1];
    if (half) return 'Now click the same place in the other image.';
    if (!pairs) return 'Click a place in one image, then the same place in the other. Two or three pairs, far apart.';
    if (pairs === 1) return 'One pair. Click the next place.';
    return '';
  };
  function refresh(i: ViewsInfo | undefined = api()?.info()): void {
    group.hidden = !i;
    panel.hidden = !i?.align && !note;
    if (!i) return;
    counts.forEach((b, k) => b.setAttribute('aria-pressed', String(i.views.length === k + 1)));
    flip.disabled = i.stains < 2;
    flip.title =
      i.stains < 2
        ? 'No other image of this section is known. Give the sections under the pixel size.'
        : 'The next stain of this section, at the same place. Shift+F: the one before';
    outlines.checked = i.outlines;
    counts[1]!.title = `2 images side by side. ${LINKED}`;
    alignButton.setAttribute('aria-pressed', String(!!i.align));
    const a = i.align;
    for (const e of [move.label, points.label, byHand, byPoints, undo, reset]) e.hidden = !a;
    if (!a) return void ([what.textContent, say.textContent] = ['', note]);
    note = '';
    what.textContent = `${i.views[a.view]!.name} on ${i.views[a.on]!.name}`;
    move.r.checked = a.way === 'move';
    points.r.checked = a.way === 'points';
    byHand.hidden = a.way !== 'move';
    byPoints.hidden = a.way !== 'points';
    if (turn.ownerDocument.activeElement !== turn) turn.value = String(+a.turn.toFixed(2));
    stretch.checked = a.stretch;
    use.disabled = !a.fit;
    undo.disabled = !a.canUndo;
    reset.disabled = !a.together;
    if (a.way === 'move' || a.points[0] || a.points[1]) used = '';
    const image = i.views[a.view]!.name;
    if (a.way === 'move')
      say.textContent =
        `Drag the image "${image}". It turns about the middle of the view. The other image stays; drag it to move both.` +
        (a.mirror ? ' Mirrored.' : '');
    else
      say.textContent =
        used || STEPS(a.points) || (a.fit ? fits(a.fit, a) : 'These points do not say how the image lies. Take places far apart.');
  }
  const fits = (f: NonNullable<AlignInfo['fit']>, a: AlignInfo) =>
    `The points fit within ${um(f.worst)}${f.mirror ? ', with this image mirrored' : ''}` +
    `${a.stretch ? `, size x ${+f.scale.toPrecision(4)}` : ''}.` +
    (a.points[0] > 2 ? '' : ' A third pair shows better how good that is.');
  /** F and Shift+F, and Esc for the panel; also bound inside the Neuroglancer page */
  function onKey(e: KeyboardEvent): void {
    const v = api();
    const t = e.target as HTMLElement | null;
    if (!v || e.ctrlKey || e.metaKey || e.altKey || o.bar.ownerDocument.querySelector('dialog[open]')) return;
    if (isTyping(t) && !/^(checkbox|radio|range)$/.test((t as HTMLInputElement).type)) return;
    if (e.key.toLowerCase() === 'f') {
      if (!e.repeat) void v.flip(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape' && v.info().align) v.align.stop();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  o.bar.ownerDocument.addEventListener('keydown', onKey, true);
  refresh();
  return { refresh: () => refresh(), onKey, openAlign };
}
