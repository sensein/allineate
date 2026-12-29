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
const length = (v: number, sized: boolean) =>
  !sized ? `${+v.toPrecision(2)} pixels` : v >= 1000 ? `${+(v / 1000).toPrecision(3)} mm` : `${+v.toPrecision(2)} µm`;
const SCROLL = 'Scroll or Space and drag moves an image, pinch or Ctrl and scroll zooms.';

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
  const alignButton = button('Align…', 'cmp-align-open', 'Lay the image of the active view on another one', () => void openAlign());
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
  const how = h('span', { id: 'cmp-how' });
  const way = (k: 'move' | 'points', text: string) => {
    const r = h('input', { type: 'radio', name: 'cmp-way', id: `cmp-way-${k}`, onchange: () => api()?.align.way(k) });
    return { r, label: h('label', { className: 'check' }, r, text) };
  };
  const points = way('points', 'Match points');
  const move = way('move', 'Drag and turn');
  const rough = button(
    'Rough fit',
    'cmp-rough',
    'Lays the outline of the tissue on that of the other image, as a start',
    () => void guess(),
  );
  async function guess(): Promise<void> {
    rough.disabled = true;
    told = '';
    try {
      if (!(await api()?.align.rough()))
        told = 'No rough fit: the outlines of the tissue are not alike, or the tissue is cut off. Match points instead.';
    } catch (e) {
      told = `No rough fit: ${(e as Error).message}.`;
    }
    rough.disabled = false;
    refresh();
  }
  const turn = h('input', { type: 'text', inputMode: 'decimal', id: 'cmp-turn', 'aria-label': 'Turned by, in degrees' });
  turn.onchange = () => {
    const t = turn.value.trim().replace(',', '.').replace('−', '-');
    const v = Number(t);
    if (!t || !Number.isFinite(v) || twoWays(turn.value)) return void (say.textContent = 'The turn is not a number of degrees.');
    api()?.align.turnTo(v);
  };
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
    const v = api();
    const a = v?.info().align;
    const f = v?.align.usePoints();
    if (f && a) told = `Aligned, and linked again. ${fits(f, a)} Look around. Undo brings the points back.`;
    refresh();
  });
  use.className = 'primary';
  const drop = button('Remove point', 'cmp-remove', 'The chosen point and its partner (Delete)', () => api()?.align.removePoint());
  const byPoints = h(
    'span',
    { id: 'cmp-points', className: 'cmp-row' },
    use,
    drop,
    h('label', { className: 'check', title: 'Off: the image is only moved and turned' }, stretch, 'Also change the size'),
  );
  const undo = button('Undo', 'cmp-undo', 'The last point, or the last change (Ctrl+Z)', () => {
    told = '';
    api()?.align.undo();
  });
  const reset = button('Remove alignment', 'cmp-reset', 'Link this image by center and size again', () => api()?.align.reset());
  const cancel = button('Cancel', 'cmp-cancel', 'The alignment as it was before', () => api()?.align.cancel());
  const done = button('Done', 'cmp-done', 'Keep the alignment', () => api()?.align.stop());
  const yes = button('Drop the points', 'cmp-drop', '', () => api()?.align.answer(true));
  const no = button('Go on matching', 'cmp-keep', 'Esc', () => api()?.align.answer(false));
  no.className = 'primary';
  const question = h('span', { id: 'cmp-question', className: 'cmp-row' }, yes, no);
  const tools = h('span', { className: 'cmp-row' }, points.label, move.label, rough, byPoints, byHand, undo, reset, cancel, done);
  const panel = h(
    'div',
    { id: 'cmp-align', hidden: true, role: 'group', 'aria-label': 'Align by hand' },
    h('div', { className: 'cmp-line' }, say, question),
    tools,
    h('div', { className: 'cmp-line' }, what, how),
  );
  o.bar.append(group, panel);

  /** why the panel did not open, as long as the same views are there */
  let note = { text: '', views: '' };
  /** what the last button did */
  let told = '';
  const shown = (i: ViewsInfo) => i.views.map((v) => v.plane).join();
  /** `two`: the image that moves and the one that stays, by their planes. Left out: those of the views */
  async function openAlign(two?: { moves: number; stays: number }): Promise<void> {
    const v = api();
    if (!v) return;
    note = { text: '', views: '' };
    told = '';
    let i = v.info();
    if (two) {
      if (i.views.length < 2) v.setCount(2);
      await v.show(0, two.stays);
      await v.show(1, two.moves);
      v.setActive(1);
      i = v.info();
    }
    if (i.views.length < 2) {
      v.setCount(2);
      i = v.info();
      if (i.views.length < 2) return refresh(); // a shape is being drawn
    }
    // the first view stays; the active one is laid on it, or the second when the first is active
    const own = i.active === 0 ? 1 : i.active;
    if (!v.align.start(own, 0) && i.views[own]!.plane === i.views[0]!.plane)
      note = { text: 'Both views show the same image. Choose another one in one of them.', views: shown(i) };
    refresh();
  }
  const fits = (f: NonNullable<AlignInfo['fit']>, a: AlignInfo) =>
    `The points fit within ${length(f.worst, a.sized)}${f.mirror ? ', with the image mirrored' : ''}` +
    `${a.stretch ? `, size x ${+f.scale.toPrecision(4)}` : ''}.`;
  /** the next step in plain words */
  function step(a: AlignInfo): string {
    const { view, number, full } = a.next;
    if (view !== null) return `Point ${number}: now click the same place in the ${a.where[view === a.view ? 0 : 1]} image.`;
    if (number === 1) return 'Point 1: click a place that you find in both images. Then click the same place in the other image.';
    if (number === 2) return 'One pair is placed. Point 2: click another place, far from the first.';
    if (!a.fit) return 'These points do not say how the image lies. Take places far apart.';
    const more = full ? '' : number === 3 ? ' A third pair shows how good that is.' : ' You can add another pair.';
    return `${fits(a.fit, a)} Press "Use these points".${more}`;
  }
  function refresh(i: ViewsInfo | undefined = api()?.info()): void {
    group.hidden = !i;
    if (i && note.views !== shown(i)) note = { text: '', views: '' };
    const a = i?.align;
    panel.hidden = !a && !note.text;
    o.bar.classList.toggle('aligning', !!a);
    if (!i) return;
    counts.forEach((b, k) => b.setAttribute('aria-pressed', String(i.views.length === k + 1)));
    flip.disabled = i.stains < 2;
    flip.title =
      i.stains < 2
        ? 'No other image of this section is known. Give the sections under the pixel size.'
        : 'The next stain of this section, at the same place. Shift+F: the one before';
    outlines.checked = i.outlines;
    counts[1]!.title = `2 images side by side. ${LINKED}`;
    tools.hidden = !a;
    question.hidden = !a?.asks;
    if (!a) return void ([what.textContent, how.textContent, say.textContent] = ['', '', note.text]);
    what.textContent = `${i.views[a.view]!.name} (${a.where[0]}) on ${i.views[a.on]!.name} (${a.where[1]})`;
    move.r.checked = a.way === 'move';
    points.r.checked = a.way === 'points';
    byHand.hidden = a.way === 'points';
    byPoints.hidden = a.way !== 'points';
    if (turn.ownerDocument.activeElement !== turn) turn.value = String(+a.turn.toFixed(2));
    stretch.checked = a.stretch;
    use.disabled = !a.fit;
    drop.disabled = a.picked === null;
    undo.disabled = !a.canUndo;
    reset.disabled = !a.together;
    if (a.way === 'points' && a.points[0] + a.points[1]) told = '';
    const placed = Math.max(...a.points);
    const hint = api()?.hint();
    if (a.asks)
      say.textContent = `${placed === 1 ? 'A point is' : `${placed} points are`} placed but not used. End without ${placed === 1 ? 'it' : 'them'}?`;
    else if (hint || told) say.textContent = hint || told;
    else if (a.way === 'points') say.textContent = step(a);
    else
      say.textContent = `Drag the ${a.where[0]} image to move it alone. The other one stays; drag it to move both.${a.mirror ? ' Mirrored.' : ''}`;
    how.textContent =
      a.way === 'points'
        ? `${SCROLL} Z zooms in at the mouse and back. Drag a point to correct it.`
        : `${SCROLL} The image turns about the middle of the view.`;
  }
  /** F and Shift+F, and the keys of the panel; also bound inside the Neuroglancer page */
  function onKey(e: KeyboardEvent): void {
    const v = api();
    const t = e.target as HTMLElement | null;
    if (!v || o.bar.ownerDocument.querySelector('dialog[open]')) return;
    if (isTyping(t) && !/^(checkbox|radio|range)$/.test((t as HTMLInputElement).type)) return;
    if (v.alignKey(e)) refresh();
    else if (e.type === 'keydown' && e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!e.repeat) void v.flip(e.shiftKey ? -1 : 1);
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  for (const type of ['keydown', 'keyup'] as const) o.bar.ownerDocument.addEventListener(type, onKey, true);
  refresh();
  return { refresh: () => refresh(), onKey, openAlign };
}
