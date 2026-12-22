// The table where a person sees and corrects which section each image shows, in which contrast and where along the cut (issue #269):
// typed per image, read from the names by a pattern, or positions from the numbers of the sections.
import { contrastName, namePattern, positionsFrom, type Facts } from './facts.js';
import { h } from './modes/dom.js';
import { positive, twoWays } from './numbers.js';

export interface FactsRow {
  key: string;
  name: string;
  /** what a pattern is held against */
  path: string;
}
export interface FactsOptions {
  /** how the ids of its elements start: the dialog can hold two tables */
  id: string;
  /** the images of the table, in the order they stand in */
  rows(): readonly FactsRow[];
  get(key: string): Facts;
  /** what changed, by key; the caller keeps it and calls refresh() */
  set(changes: Map<string, Facts>): void;
}
const SHOW = 200;

export function factsEditor(o: FactsOptions): { element: HTMLDetailsElement; refresh(): void } {
  const say = h('span', { className: 'od-note', id: `${o.id}-facts-say`, role: 'status' });
  const tell = (t: string, bad = false) => {
    say.textContent = t;
    say.className = bad ? 'od-bad' : 'od-note';
  };
  const pattern = h('input', {
    id: `${o.id}-pattern`,
    type: 'text',
    placeholder: '*_{section}_{contrast}',
    spellcheck: false,
    autocomplete: 'off',
  });
  const read = () => {
    const rows = o.rows();
    const f = namePattern(pattern.value);
    const hits = rows.map((r) => [r.key, f(r.path)] as const).filter((x): x is readonly [string, Facts] => !!x[1]);
    return { rows, hits };
  };
  pattern.oninput = () => {
    if (!pattern.value.trim()) return tell('');
    try {
      const { rows, hits } = read();
      const one = hits[0]?.[1];
      const first = one ? Object.entries(one).map(([k, v]) => `${k} ${v}`) : [];
      tell(`Fits ${hits.length} of ${rows.length} names${one ? `. The first: ${first.join(', ')}` : ''}`, !hits.length);
    } catch (e) {
      tell((e as Error).message, true);
    }
  };
  const use = h(
    'button',
    {
      type: 'button',
      id: `${o.id}-pattern-use`,
      onclick: () => {
        try {
          const { rows, hits } = read();
          if (hits.length) o.set(new Map(hits.map(([k, f]) => [k, { ...o.get(k), ...f, from: 'stated' }])));
          tell(`Read from ${hits.length} of ${rows.length} names.`, !hits.length);
        } catch (e) {
          tell((e as Error).message, true);
        }
      },
    },
    'Read the names',
  );
  const apart = h('input', { id: `${o.id}-apart`, type: 'text', inputMode: 'decimal', 'aria-label': 'Distance between sections in µm' });
  const fill = h(
    'button',
    {
      type: 'button',
      id: `${o.id}-apart-use`,
      onclick: () => {
        const two = twoWays(apart.value);
        const um = positive(apart.value);
        if (two) return tell(`${apart.value.trim()} can be read as ${two.join(' or ')}. Write one of these.`, true);
        if (um === null) return tell('The distance is not a number above 0.', true);
        const rows = o.rows();
        const at = positionsFrom(
          rows.map((r) => o.get(r.key).section),
          um,
        );
        if (!at) return tell('Not every image has a section with a number.', true);
        o.set(new Map(rows.map((r, i) => [r.key, { ...o.get(r.key), position: at[i]!, from: 'assumed' }])));
        tell('The positions follow from the numbers of the sections. The page calls them assumed.');
      },
    },
    'Fill in positions',
  );
  const body = h('tbody', {});
  const left = h('p', { className: 'od-note' });
  const element = h(
    'details',
    { id: `${o.id}-factsbox`, className: 'od-factsbox' },
    h('summary', {}, 'Sections and contrasts'),
    h('p', { className: 'od-note' }, 'Images with the same section show the same tissue. Correct here what the names do not say.'),
    h('div', { className: 'od-row' }, h('label', { htmlFor: `${o.id}-pattern` }, 'Names look like'), pattern, use),
    h('div', { className: 'od-row' }, h('label', { htmlFor: `${o.id}-apart` }, 'From one section number to the next'), apart, ' µm', fill),
    say,
    h(
      'div',
      { className: 'od-table' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, ...['Image', 'Section', 'Contrast', 'Position (µm)'].map((t) => h('th', { scope: 'col' }, t)))),
        body,
      ),
    ),
    left,
    h(
      'datalist',
      { id: `${o.id}-contrasts` },
      ...['brightfield', 'darkfield', 'Nissl', 'myelin', 'fluorescence'].map((v) => h('option', { value: v })),
    ),
  );
  element.ontoggle = () => refresh();
  function field(r: FactsRow, key: 'section' | 'contrast' | 'position'): HTMLTableCellElement {
    const v = o.get(r.key)[key];
    const x = h('input', {
      type: 'text',
      value: v === undefined ? '' : String(v),
      'aria-label': `${key} of ${r.name}`,
      dataset: { key: r.key, fact: key },
      ...(key === 'position' ? { inputMode: 'decimal' } : {}),
    });
    if (key === 'contrast') x.setAttribute('list', `${o.id}-contrasts`);
    x.onchange = () => {
      const t = x.value.trim().slice(0, 80);
      const was = o.get(r.key);
      // `from` speaks of the position too: naming the section does not make an assumed position a stated one
      const from = key !== 'position' && was.position !== undefined ? was.from : ('stated' as const);
      const f = { ...was, from };
      if (key !== 'position') o.set(new Map([[r.key, { ...f, [key]: t ? (key === 'contrast' ? contrastName(t) : t) : undefined }]]));
      else {
        const n = t === '0' ? 0 : positive(t);
        if (t && (n === null || twoWays(t))) return tell(`The position of ${r.name} is not a number of µm from 0.`, true);
        o.set(new Map([[r.key, { ...f, position: n ?? undefined }]]));
      }
      tell('');
    };
    return h('td', {}, x);
  }
  function refresh() {
    if (!element.open) return;
    const rows = o.rows();
    const at = element.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : null;
    const [k, f] = [at?.key, at?.fact];
    body.replaceChildren(
      ...rows
        .slice(0, SHOW)
        .map((r) =>
          h('tr', {}, h('th', { scope: 'row', title: r.path }, r.name), field(r, 'section'), field(r, 'contrast'), field(r, 'position')),
        ),
    );
    if (k !== undefined) [...body.querySelectorAll('input')].find((x) => x.dataset.key === k && x.dataset.fact === f)?.focus();
    left.textContent = rows.length > SHOW ? `The first ${SHOW} of ${rows.length} are listed. The buttons above work on all of them.` : '';
  }
  return { element, refresh };
}
