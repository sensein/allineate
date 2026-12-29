// What the page shows in place of the viewer while no image is open: how to open something, unsaved work that this browser kept, and the
// featured datasets as on the front page (front/cards.ts, demo/collections/index.json). Nothing here reads image data. The shell says when
// (`data-hw-start` on the body, demo/shell.js); the panel is made the first time it is needed.
import { card, waysIn } from '../front/cards.js';
import { readFeatured } from '../front/featured.js';
import { draftTime } from '../draft-time.js';
import { h } from './dom.js';
import type { ModeName } from './state.js';

/** unsaved work on an image that is not open */
export interface Kept {
  id: string;
  name: string;
  at: number;
  count: number;
  /** opens its image; not there when the page cannot open it by itself (a folder of the person's computer) */
  open?(): unknown;
}
export interface StartDeps {
  main: HTMLElement;
  mode(): ModeName;
  data(what?: string, way?: 'here'): unknown;
  project(file: File): unknown;
  kept(): Promise<Kept[]>;
}

const TITLE: Record<ModeName, string> = {
  explore: 'Choose what to open',
  annotate: 'Nothing to annotate yet',
  review: 'Nothing to review yet',
  workbench: 'Nothing is open yet',
};
const TEXT: Record<ModeName, string> = {
  explore: 'Take a sample from the list, one of the examples below, or data of your own.',
  annotate: 'Open an image first: one of the examples below, or data of your own. All samples are in Explore.',
  review: 'Open a project with annotations, or an image. All samples are in Explore.',
  workbench: 'Models and Python work on the image on screen. Open one first. All samples are in Explore.',
};

export function installStart(d: StartDeps): void {
  const { body } = document;
  let panel: HTMLElement | null = null;
  const title = h('h2', { id: 'hw-start-title' });
  const text = h('p', {});
  const work = h('section', { className: 'hw-start-work', 'aria-label': 'Unsaved work', hidden: true });

  async function cards(into: HTMLElement): Promise<void> {
    try {
      const r = await fetch('collections/index.json');
      if (!r.ok) throw new Error(String(r.status));
      const { datasets } = await readFeatured(await r.json());
      if (!datasets.length) throw new Error('no datasets');
      into.append(h('h2', {}, 'Examples'), h('ul', { className: 'f-cards' }, ...datasets.map((q) => card(q, 'start'))));
    } catch {
      into.append(h('p', { role: 'status' }, 'The examples could not be loaded. The other ways to open an image work.'));
    }
  }
  function make(): HTMLElement {
    const examples = h('section', { className: 'hw-start-data', 'aria-label': 'Examples' });
    void cards(examples);
    return h(
      'section',
      { id: 'hw-start', 'aria-labelledby': 'hw-start-title' },
      h(
        'div',
        { className: 'hw-start-top' },
        h('div', {}, title, text, work),
        waysIn({
          title: 'Open something else',
          id: 'start',
          data: (v) => d.data(v),
          folder: () => d.data('', 'here'),
          project: (f) => d.project(f),
        }),
      ),
      examples,
    );
  }
  async function lookForWork(): Promise<void> {
    const kept = await d.kept().catch(() => []);
    work.hidden = !kept.length;
    work.replaceChildren(
      h('h3', {}, 'Work you have not saved'),
      h('p', {}, 'This browser kept it. Open the image, and the page brings it back.'),
      h(
        'ul',
        {},
        ...kept.map((k) =>
          h(
            'li',
            {},
            h('span', {}, `${k.name}: ${k.count} changed shape${k.count === 1 ? '' : 's'}, ${draftTime(k.at)}`),
            k.open
              ? h('button', { type: 'button', dataset: { draft: k.id }, onclick: () => k.open!() }, 'Open')
              : h('span', { className: 'f-facts' }, 'Open its folder again'),
          ),
        ),
      ),
    );
  }
  // Save and Share have nothing to work on: off, and they say why
  const idle = ['hw-save-project', 'copy']
    .map((id) => document.getElementById(id) as HTMLButtonElement | null)
    .filter((b) => b && !b.disabled);
  const says = idle.map((b) => b!.title);
  let shown = false;
  function look(): void {
    const on = body.dataset.hwStart === '1';
    if (on) {
      title.textContent = TITLE[d.mode()];
      text.textContent = TEXT[d.mode()];
    }
    if (on === shown) return;
    shown = on;
    idle.forEach((b, i) => {
      b!.disabled = on;
      if (on) says[i] = b!.title;
      b!.title = on ? 'Open an image first' : says[i]!;
    });
    if (on && !panel) d.main.append((panel = make()));
    if (panel) panel.hidden = !on;
    if (on) void lookForWork();
  }
  new MutationObserver(look).observe(body, { attributes: true, attributeFilter: ['data-hw-start', 'data-hw-mode'] });
  look();
}
