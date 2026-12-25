// The layout the app page starts in (issue #367): worked out from the address and what the browser keeps, before the modes code.
import { describe, expect, it } from 'vitest';
import { GUEST_KEY, OPEN_KEY, drawFirst, firstLayout, reviewAsked } from '../src/modes/first.js';
import { LIST_KEY, PANE_KEY } from '../src/modes/pane.js';

const store = (o: Record<string, string> = {}) => ({ getItem: (k: string) => o[k] ?? null });
const view = (v: unknown) => '#s=' + encodeURIComponent(JSON.stringify(v));
const at = (search: string, hash = '', local = store(), session = store()) => firstLayout(search, hash, local, session);

describe('the first layout', () => {
  it('opens Explore on the list without a link', () => {
    expect(at('?app=explore')).toEqual({ mode: 'explore', explore: 'browse', list: 'list', review: 'queue', guest: false, py: 'open' });
  });
  it('opens the mode a link names, in the view or the query', () => {
    expect(at('', view({ ui: { app: 'compare' } })).mode).toBe('compare');
    expect(at('?app=annotate').mode).toBe('annotate');
    expect(at('?app=workbench', view({ ui: { app: 'review' } })).mode).toBe('review'); // the view's own wins, as in decodeModes
  });
  it('opens Explore for a link without a mode, an unknown one, or one that cannot be read', () => {
    expect(at('', view({ ui: { image: 'x' } })).mode).toBe('explore');
    expect(at('?app=nope').mode).toBe('explore');
    expect(at('', '#s=%7Bnot%20json').mode).toBe('explore');
    expect(at('', view(null)).mode).toBe('explore');
  });
  it('shows a view for a link to one, else the list', () => {
    expect(at('', view({ ui: {} })).explore).toBe('view');
    for (const q of ['?sample=98', '?id=x', '?data=000108']) expect(at(q).explore).toBe('view');
    expect(at('?explore=%7B%7D').explore).toBe('browse');
  });
  it('keeps the width of the list as the person left it, unless a link says', () => {
    const kept = store({ [LIST_KEY]: 'closed' });
    expect(at('', '', kept).list).toBe('closed');
    expect(at('', view({ ui: {} }), kept).list).toBe('closed');
    expect(at('', view({ ui: { explore: { filter: { dataset: '000108' } } } }), kept).list).toBe('thumbs');
    expect(at('?explore=%7B%7D', '', kept).list).toBe('list');
    expect(at('', '', store({ [LIST_KEY]: 'wide' })).list).toBe('list');
  });
  it('opens Review for a review set: named, in the link, or the one this tab had open', () => {
    expect(at('?review=set-1')).toMatchObject({ mode: 'review', review: 'set', guest: true });
    expect(at('', '#r=AbC_1-x')).toMatchObject({ mode: 'review', review: 'set', guest: true });
    const again = store({ [OPEN_KEY]: 'abc' });
    expect(at('', '', store(), again)).toMatchObject({ mode: 'review', review: 'set', guest: false });
    expect(at('', '', store(), store({ [OPEN_KEY]: 'abc', [GUEST_KEY]: '1' })).guest).toBe(true);
    // a link to something else opens that, not the set
    expect(at('', view({ ui: {} }), store(), again)).toMatchObject({ mode: 'explore', review: 'queue' });
    expect(at('?sample=98', '', store(), again).mode).toBe('explore');
    expect(reviewAsked('?review=../x', '').named).toBeNull();
  });
  it('keeps the Python pane open or closed as the person left it', () => {
    expect(at('', '', store({ [PANE_KEY]: '{"open":false}' })).py).toBe('closed');
    expect(at('', '', store({ [PANE_KEY]: 'nope' })).py).toBe('open');
  });
  it('works without storage, or with storage that throws', () => {
    const throws = {
      getItem: () => {
        throw new Error('denied');
      },
    };
    expect(at('', '', throws, throws)).toEqual(at(''));
    expect(firstLayout('', '', null, null)).toEqual(at(''));
  });
  it('draws the layout on the body as the modes code does', () => {
    const cls = new Set<string>();
    const body = { classList: { add: (c: string) => cls.add(c) }, dataset: {} as Record<string, string> };
    drawFirst(body as unknown as HTMLElement, at('?review=set-1'));
    expect([...cls]).toEqual(['hw-modes']);
    expect(body.dataset).toEqual({ hwMode: 'review', hwExplore: 'browse', hwList: 'list', hwReview: 'set', hwPy: 'open', hwGuest: '1' });
  });
});
