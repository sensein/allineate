// The bar for aligning two images by software (issue #654): how far it is, with Stop; then what was found, with Keep and Drop. It drives
// auto-views.ts in the Neuroglancer page. "Align automatically" in the list of images and the tool in Run both come here.
import type { HandAlign, VolumeInfo } from '@allineate/core';
import { h } from '../modes/dom.js';
import type { AutoEnd, AutoStep, installAutoAlign } from './auto-views.js';

type Views = ReturnType<typeof installAutoAlign>;
export interface AutoBarOptions {
  bar: HTMLElement;
  views(): Views | null;
  /** the image that is open now; a job of another one ends */
  image(): VolumeInfo | null;
  /** lays the image where the fit puts it */
  apply(beside: number, hand: HandAlign): Promise<void>;
  /** `on`: before and after are on screen, and the page hides what does not belong there; `bar`: the page makes room for the bar */
  busy(on: boolean, bar: boolean): void;
  /** the button that shows the images in another way, when there is one: it is away until the person decided */
  next?(): string;
  /** opens the brightness and colors of a layer */
  adjust(layer: string): void;
}
export interface AutoJob {
  info: VolumeInfo;
  beside: number;
  layers: { own: readonly string[]; other: readonly string[] };
  names: { own: string; other: string };
}
/** a press while the images still load waits this long, in ms */
export const WAIT = 120_000;
export const NOT_CHECKED = 'Fitted by software, not checked.';
export const stepWords = (p: AutoStep): string =>
  p.step === 'read' ? `Reading the images: ${p.done} of ${p.total} files` : `Aligning: ${Math.round(100 * p.done)} %`;

export function installAutoBar(o: AutoBarOptions) {
  const button = (text: string, id: string, title: string, onclick: () => void) =>
    h('button', { type: 'button', id, title, onclick }, text);
  const say = h('p', { id: 'ala-say', role: 'status' });
  const more = h('p', { id: 'ala-more', className: 'al3-how' });
  const part = h('progress', { id: 'ala-part', max: 1, 'aria-label': 'Progress' });
  const stop = button('Stop', 'ala-stop', 'The images stay as they are', () => end());
  const drop = button('Drop it', 'ala-drop', 'The images stay as they were', () => end());
  const keep = button(
    'Keep it',
    'ala-keep',
    'Lay the image there. "Back to the file\'s place" in the list takes it back',
    () => void take(),
  );
  const close = button('Close', 'ala-close', '', () => end());
  // the brightness of each image while one looks at the result: the settings are those of the list of images
  const own = h('input', { type: 'checkbox', id: 'ala-colors', onchange: () => (views?.colors(own.checked), tell()) });
  const looks = h('span', { id: 'ala-looks', className: 'al3-row' });
  const next = h('span', { id: 'ala-next' });
  o.bar.replaceChildren(say, h('div', { className: 'al3-row' }, part, stop, drop, keep, close, looks, next), more);
  keep.classList.add('primary');
  /** the viewer that the work is in: another image has another one */
  let views: Views | null = null;
  let found: { beside: number; hand: HandAlign; job: AutoJob } | null = null;
  /** the job that waits or runs; null: none */
  let job: AutoJob | null = null;
  function look(state: '' | 'runs' | 'found' | 'no', text = '', lines: readonly string[] = []): void {
    o.bar.hidden = !state;
    part.hidden = stop.hidden = state !== 'runs';
    drop.hidden = keep.hidden = state !== 'found';
    close.hidden = state !== 'no';
    next.hidden = looks.hidden = state !== 'found';
    say.textContent = text;
    more.textContent = lines.join(' ');
    more.hidden = !lines.length;
    o.busy(state === 'found', !!state);
  }
  look('');
  /** what the colors in the two views stand for */
  function tell(): void {
    const n = found?.job.names;
    if (!n) return;
    say.textContent = own.checked
      ? `${NOT_CHECKED} Compare before and after: "${n.own}" lies over "${n.other}".`
      : `${NOT_CHECKED} Compare before and after: "${n.other}" is green, "${n.own}" is magenta, both together are gray.`;
  }
  function end(): void {
    views?.close();
    views = found = job = null;
    look('');
  }
  /** The viewer once the images can be read: a press right after opening is kept. null: stopped, or another image; a text: why not */
  async function opened(j: AutoJob): Promise<Views | null | string> {
    for (const from = Date.now(); job === j; await new Promise((r) => setTimeout(r, 100))) {
      if (o.image() !== j.info) return null;
      const v = o.views();
      if (v && v.loaded(j.layers.own) && v.loaded(j.layers.other)) return v;
      if (Date.now() - from > WAIT) return 'The images have not loaded. Look whether they are on the screen, then try again.';
    }
    return null;
  }
  async function take(): Promise<void> {
    const f = found;
    end();
    if (f) await o.apply(f.beside, f.hand);
  }
  return {
    /** the bar of an image that is gone goes too */
    refresh(): void {
      if (job && o.image() !== job.info) return end();
      if (!views || o.views() === views) return;
      const ran = !!job;
      views = found = job = null;
      look(ran ? 'no' : '', ran ? 'The view was loaded again, and nothing was changed. Press "Align automatically" again.' : '');
    },
    end,
    /** a job waits or runs, or its result is on screen */
    get on() {
      return !!(job || found);
    },
    /** says why nothing is aligned */
    refuse(text: string): void {
      if (!job && !found) look('no', text);
    },
    /** Aligns, and says what came of it. */
    async start(j: AutoJob, told: (p: AutoStep) => void = () => {}): Promise<AutoEnd> {
      // what it does stands in the bar already
      if (job || found) return { error: 'Two images are being aligned already.' };
      job = j;
      part.removeAttribute('value');
      look('runs', 'Waiting until the images are loaded. Then it starts.');
      const v = await opened(j);
      if (job !== j) return { stopped: true };
      if (!v || typeof v === 'string') {
        job = null;
        look(v ? 'no' : '', v ?? '');
        return v ? { error: v } : { stopped: true };
      }
      views = v;
      say.textContent = `Aligning "${j.names.own}" with "${j.names.other}" …`;
      const r = await v.start({ info: j.info, beside: j.beside, layers: j.layers }, (p) => {
        if (job !== j) return;
        part.value = p.step === 'read' ? (0.5 * p.done) / Math.max(1, p.total) : 0.5 + 0.5 * p.done;
        say.textContent = stepWords(p);
        told(p);
      });
      if (job !== j) return { stopped: true };
      job = null;
      if ('stopped' in r) look('');
      else if ('error' in r) look('no', r.error);
      else if (r.no || !r.hand) look('no', `${r.no ?? 'No fit was found.'} Nothing was changed.`, r.say);
      else {
        found = { beside: j.beside, hand: r.hand, job: j };
        own.checked = false;
        looks.replaceChildren(
          h('label', { title: 'As in the view before, and not in green and magenta' }, own, 'Own colors'),
          ...(['other', 'own'] as const).map((side) => {
            return button(`Adjust ${j.names[side]}`, `ala-look-${side}`, 'Brightness and colors of this image', () =>
              o.adjust(j.layers[side][0]!),
            );
          }),
        );
        look('found', '', r.say);
        const way = o.next?.();
        next.textContent = way ? `Keep it or drop it first. Then "${way}" is here.` : '';
        tell();
      }
      return r;
    },
  };
}
