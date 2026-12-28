// The layout the app page starts in (issue #367): worked out from the address and what the browser keeps, before the modes code.
import { describe, expect, it, vi } from 'vitest';
import { VIEW_DEPTH } from '../../core/src/shared-view.js';
import { GUEST_KEY, OPEN_KEY, PLAIN, drawFirst, firstLayout, reviewAsked, safeLayout, startsEmpty } from '../src/modes/first.js';
import { LIST_KEY, PANE_KEY } from '../src/modes/pane.js';
import { MODES, SHOWN_MODES } from '../src/modes/state.js';

vi.mock('../src/modes/loading.js', () => ({ showLoading: () => {} })); // it needs a page: demo/test/loading_text_test.mjs

const store = (o: Record<string, string> = {}) => ({ getItem: (k: string) => o[k] ?? null });
const view = (v: unknown) => '#s=' + encodeURIComponent(JSON.stringify(v));
const at = (search: string, hash = '', local = store(), session = store()) => firstLayout(search, hash, local, session);

describe('the first layout', () => {
  it('opens Explore on the list without a link', () => {
    expect(at('?app=explore')).toEqual({
      mode: 'explore',
      explore: 'browse',
      list: 'list',
      review: 'queue',
      guest: false,
      py: 'open',
      image: false,
    });
  });
  it('opens the mode a link names, in the view or the query', () => {
    expect(at('', view({ ui: { app: 'annotate' } })).mode).toBe('annotate');
    expect(at('?app=annotate').mode).toBe('annotate');
    expect(at('?app=explore', view({ ui: { app: 'review' } })).mode).toBe('review'); // the view's own wins, as in decodeModes
  });
  it('opens Workbench only when the address asks for it, not for a link that was made there (#450)', () => {
    const made = view({ ui: { app: 'workbench' } });
    expect(at('?app=workbench').mode).toBe('workbench');
    expect(at('?app=workbench', made).mode).toBe('workbench');
    expect(at('?app=workbench', view({ ui: { app: 'annotate' } })).mode).toBe('workbench'); // no button leads there
    expect(at('', made).mode).toBe('explore');
    expect(at('?app=annotate', made).mode).toBe('annotate');
  });
  it('opens Explore for a link without a mode, an unknown one, or one that cannot be read', () => {
    expect(at('', view({ ui: { image: 'x' } })).mode).toBe('explore');
    expect(at('?app=nope').mode).toBe('explore');
    expect(at('', view({ ui: { app: 'compare' } })).mode).toBe('explore'); // a mode that is gone, in an old link
    expect(at('?app=compare').mode).toBe('explore');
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
  it('reads any value in a link without failing, and opens the mode it names (#369)', () => {
    const odd: unknown[] = [
      null,
      true,
      0,
      -1,
      Infinity,
      'x',
      '',
      [],
      [1],
      {},
      { a: 1 },
      { toString: 1 },
      { toString: 1, valueOf: 1 },
      [{ toString: 1 }],
      [null],
      [[[]]],
      { length: 5 },
    ];
    const keys = ['app', ...MODES, 'filter', 'group', 'order', 'a', 'b', 'link', 'task', 'cls', 'stroke', 'blind', 'seed', 'i', 'items'];
    for (const v of odd)
      for (const k of keys) {
        expect(at('', view({ ui: { [k]: v } })).mode).toBe('explore');
        for (const app of SHOWN_MODES) {
          expect(at('', view({ ui: { app, [k]: k === 'app' ? app : v } })).mode).toBe(app); // what else the link holds does not matter
          for (const k2 of keys) expect(at('', view({ ui: { app, [app]: { [k2]: v }, explore: { [k2]: v } } })).mode).toBe(app);
        }
      }
    const long = 'x'.repeat(1e5);
    for (const k of keys) expect(at('', view({ ui: { app: 'annotate', [k]: long } })).mode).toBe(k === 'app' ? 'explore' : 'annotate');
    for (const h of [
      '#s=%',
      '#s=%E0%A4%A',
      '#s={"ui":',
      '#s=null',
      '#s=5',
      '#s="x"',
      '#s=[]',
      view({ ui: { app: 'nope' } }),
      '#',
      '#r=%%%',
      '#s=' + '['.repeat(2e5),
    ])
      expect(at('', h).mode).toBe('explore');
    for (const q of ['?app=%', '?app=__proto__', '?review=%%', '?app=constructor', '?app[]=x']) expect(at(q).mode).toBe('explore');
  });
  it('reads a link as the shell does: a choice that cannot be read is left out, and a view too deep is not read (#356)', () => {
    const filtered = { explore: { filter: { dataset: '000108' } } };
    expect(at('', view({ ui: { app: 'annotate', ...filtered } }))).toMatchObject({ mode: 'annotate', list: 'thumbs' });
    expect(at('', view({ ui: { app: { toString: 1 }, ...filtered } }))).toMatchObject({ mode: 'explore', list: 'thumbs' });
    let deep: unknown = 1;
    for (let i = 0; i <= VIEW_DEPTH; i++) deep = [deep];
    expect(at('', view({ ui: { app: 'annotate', ...filtered, deep } }))).toMatchObject({ mode: 'explore', explore: 'view', list: 'list' });
  });
  it('finds the view at the end of a very long link, and a bare "#s" is no view (#369)', () => {
    expect(at('', '#' + 'x&'.repeat(950_000) + view({ ui: { app: 'annotate' } }).slice(1))).toMatchObject({
      mode: 'annotate',
      explore: 'view',
    });
    expect(at('', '#s')).toEqual(at(''));
  });
  it('falls back to plain Explore when the layout cannot be worked out (#369)', () => {
    expect(safeLayout('?app=annotate', '').mode).toBe('annotate');
    const get = vi.spyOn(URLSearchParams.prototype, 'get').mockImplementation(() => {
      throw new Error('test');
    });
    try {
      expect(() => firstLayout('?app=annotate', '', null, null)).toThrow('test');
      expect(safeLayout('?app=annotate', '')).toEqual(PLAIN);
    } finally {
      get.mockRestore();
    }
    expect(PLAIN).toEqual(at('?app=explore'));
  });
  it('knows when no image opens: ?data= lists a dandiset, unless a review set or a link opens one first (#426)', () => {
    expect(at('?data=000108').image).toBe(false);
    expect(at('?data=000108', view({ ui: { image: 'x' } })).image).toBeUndefined();
    expect(at('?data=000108', view({ ui: {} })).image).toBe(false);
    expect(at('?data=000108&review=set-1').image).toBeUndefined();
    expect(at('?sample=98').image).toBeUndefined();
    const body = { classList: { add: () => {} }, dataset: {} as Record<string, string> };
    drawFirst(body as unknown as HTMLElement, at('?data=000108'));
    expect(body.dataset.hwImage).toBe('none');
  });
  it('loads no image for an address that names nothing to open (#267)', () => {
    const empty = (search: string, hash = '', session = store()) => {
      const is = startsEmpty(search, hash, session);
      if (is) expect(at(search, hash, store(), session).image).toBe(false);
      return is;
    };
    for (const a of [
      '',
      '?app=explore',
      '?app=annotate',
      '?app=review',
      '?app=workbench',
      '?even=0',
      '?about=credits',
      '?data=',
      '?explore=',
      '?utm_source=x',
    ])
      expect([a, empty(a)]).toEqual([a, true]);
    const named = [
      'sub=S1',
      'sample=98',
      'stain=A',
      'channels=A,B',
      'data=000108',
      'views=mri',
      'regions=x',
      'review=set-1',
      'explore={"filter":{"dataset":"x"}}',
    ];
    for (const a of named) expect([a, empty(`?app=explore&${a}`)]).toEqual([a, false]);
    expect(empty('?app=explore&explore={"group":["contrast"]}')).toBe(true); // an order of the list, not a choice in it
    for (const a of ['#s=%7B%7D', '#s=x', '#id=abc', '#r=abc']) expect([a, empty('', a)]).toEqual([a, false]);
    expect(empty('?app=review', '', store({ [OPEN_KEY]: 'set-1' }))).toBe(false); // the review set this tab had open
  });
  it('draws the layout on the body as the modes code does', () => {
    const cls = new Set<string>();
    const body = { classList: { add: (c: string) => cls.add(c) }, dataset: {} as Record<string, string> };
    drawFirst(body as unknown as HTMLElement, at('?review=set-1'));
    expect([...cls]).toEqual(['hw-modes']);
    expect(body.dataset).toEqual({ hwMode: 'review', hwExplore: 'browse', hwList: 'list', hwReview: 'set', hwPy: 'open', hwGuest: '1' });
  });
});
