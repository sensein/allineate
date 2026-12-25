// UI modes (issue #19): mode state, the mode in links, switching plans, the Compare layout, the Annotate keys, Review.
import { describe, expect, it } from 'vitest';
import { isValidLayout, setLayersVisible, setLayout, setUiVisibility, type NgLayoutViewerLike } from '../../core/src/layout.js';
import {
  MODES,
  blindHides,
  classForKey,
  compareLayout,
  decodeAnnotate,
  decodeModes,
  defaultPairing,
  encodeModes,
  newSession,
  opensOnStains,
  pairingFor,
  pairingOf,
  paletteKeys,
  planSwitch,
  parkedLayers,
  unpark,
  type ModeName,
} from '../src/modes/state.js';
import {
  decide,
  emptyReview,
  exportReview,
  progress,
  randomQueue,
  readQueue,
  readReview,
  reviewCsv,
  sameStrips,
  step,
  type ReviewState,
} from '../src/modes/review.js';

const LAYERS = [
  { name: 'slab (10 strips, stitched)', type: 'image' },
  { name: 'allineate hier_regions', type: 'segmentation' },
  { name: 'python blobs', type: 'segmentation' },
  { name: 'trace: regions', type: 'segmentation' },
  { name: 'trace outlines', type: 'annotation' },
  { name: 'allineate cells', type: 'annotation', visible: false },
];

describe('the mode in links', () => {
  it('opens older links and links without a mode in Explore', () => {
    expect(decodeModes({ sub: 'MITU01', mode: 'slab' }, '?stain=YO')).toMatchObject({ notice: '', session: { mode: 'explore' } });
    expect(decodeModes(undefined, '').session.mode).toBe('explore');
    expect(decodeModes({}, '?ui=modes').session.mode).toBe('explore'); // the old flag is harmless
  });
  it('opens the mode a link names (the short form or ui.app)', () => {
    expect(decodeModes({}, '?app=compare').session.mode).toBe('compare');
    expect(decodeModes({ app: 'review' }, '').session.mode).toBe('review');
  });
  it('opens an unknown mode in Explore with a notice', () => {
    const d = decodeModes({ app: 'paint' }, '');
    expect(d.session.mode).toBe('explore');
    expect(d.notice).toMatch(/unknown mode/);
  });
  it('round-trips every mode and its per-mode state', () => {
    for (const m of MODES) {
      const s = newSession(m);
      s.annotate = { task: 'layers', cls: 9, stroke: 'subtract', blind: true };
      s.compare = { a: ['x'], b: ['y', 'z'], link: ['position', 'plane'] };
      s.review = { seed: 1234, i: 6 };
      const back = decodeModes(JSON.parse(JSON.stringify({ sub: 'MITU01', mode: 'slab', ...encodeModes(s) })), '').session;
      expect(back.mode).toBe(m);
      expect(back.annotate).toEqual(s.annotate);
      expect(back.compare).toEqual(s.compare);
      expect(back.review).toEqual(s.review);
    }
  });
  it('drops malformed per-mode state instead of trusting it', () => {
    const d = decodeModes(
      {
        app: 'annotate',
        annotate: { task: 7, cls: 999, stroke: 'paint', blind: 'yes' },
        compare: { a: 'one', b: [1, 'two'], link: ['zoom', 'nope'] },
        review: { seed: -1 },
      },
      '',
    );
    expect(d.session.annotate).toEqual(newSession().annotate);
    expect(d.session.compare).toEqual({ a: ['one'], b: ['two'], link: ['zoom'] });
    expect(d.session.review).toBeNull();
  });
  it("restores Annotate's choices from a project file over the current ones, field by field (#253)", () => {
    const now = { task: 'layers', cls: 9, stroke: 'subtract' as const, blind: true };
    expect(decodeAnnotate({ task: 'tissue', cls: 4, stroke: 'add', blind: false, tool: 'polygon' }, now)).toEqual({
      task: 'tissue',
      cls: 4,
      stroke: 'add',
      blind: false,
    });
    expect(decodeAnnotate({ cls: 999, stroke: 'paint' }, now)).toEqual(now); // a broken field keeps the current value
    expect(decodeAnnotate(undefined)).toEqual(newSession().annotate);
  });
  it('keeps the link small', () => {
    expect(JSON.stringify(encodeModes(newSession('compare'))).length).toBeLessThan(1024);
  });
});

describe('switching', () => {
  const cmp = compareLayout(['a'], ['b'], ['position', 'zoom', 'plane'], {});
  it('remembers the layout of the mode it leaves and restores it on return', () => {
    let s = newSession('explore');
    let p = planSwitch(s, 'annotate', '4panel', cmp);
    expect(p.layout).toBe('xy');
    expect(p.ui.showLayerPanel).toBe(false);
    s = p.session;
    p = planSwitch(s, 'explore', 'xz', cmp);
    expect(p.layout).toBe('4panel');
    expect(p.session.layouts.annotate).toBe('xz');
    p = planSwitch(p.session, 'annotate', '4panel', cmp);
    expect(p.layout).toBe('xz');
  });
  it("Explore and Workbench keep the current layout, but never Compare's groups", () => {
    expect(planSwitch(newSession('annotate'), 'workbench', 'xy-3d', cmp).layout).toBeNull();
    const fromCompare = planSwitch(newSession('compare'), 'explore', cmp, cmp);
    expect(fromCompare.layout).toBe('xy');
  });
  it('is idempotent', () => {
    for (const m of MODES as readonly ModeName[]) {
      const a = planSwitch(newSession(m), m, 'xy', cmp);
      const b = planSwitch(a.session, m, 'xy', cmp);
      expect(b).toEqual(a);
    }
  });
  it('Review hides the chrome, the others follow the embedder', () => {
    expect(planSwitch(newSession(), 'review', 'xy', cmp).ui).toEqual({ showTopBar: false, showLayerPanel: false });
    expect(planSwitch(newSession('review'), 'explore', 'xy', cmp).ui).toEqual({ showTopBar: null, showLayerPanel: null });
  });
});

describe('Compare', () => {
  it('builds a row of two linked layer groups', () => {
    const l = compareLayout(['A1'], ['B1', 'B2'], ['position', 'zoom', 'plane'], { position: [1, 2, 3], crossSectionScale: 4 });
    expect(l).toEqual({
      type: 'row',
      children: [
        { type: 'viewer', layers: ['A1'], layout: 'xy' },
        { type: 'viewer', layers: ['B1', 'B2'], layout: 'xy' },
      ],
    });
    expect(isValidLayout(l)).toBe(true);
    expect(pairingOf(l)).toEqual({ a: ['A1'], b: ['B1', 'B2'] });
  });
  it('unlinks a key with the current value', () => {
    const l = compareLayout(['A'], ['B'], ['plane'], { position: [1, 2, 3], crossSectionScale: 4 }) as {
      children: Record<string, unknown>[];
    };
    expect(l.children[0]!.position).toEqual({ link: 'unlinked', value: [1, 2, 3] });
    expect(l.children[1]!.crossSectionScale).toEqual({ link: 'unlinked', value: 4 });
    expect(l.children[0]!.crossSectionOrientation).toBeUndefined();
  });
  it('pairs A = image and labels, B = image and model results by default, and only names layers that exist', () => {
    expect(defaultPairing(LAYERS)).toEqual({
      a: ['slab (10 strips, stitched)', 'trace: regions', 'trace outlines'],
      b: ['slab (10 strips, stitched)', 'allineate hier_regions', 'python blobs'], // the cells are hidden
    });
    expect(pairingFor({ a: ['gone', 'python blobs'], b: ['trace outlines'], link: [] }, LAYERS)).toEqual({
      a: ['python blobs'],
      b: ['trace outlines'],
    });
    expect(pairingFor({ a: ['gone'], b: [], link: [] }, LAYERS)).toEqual(defaultPairing(LAYERS));
  });
});

describe('Compare opens on two stains', () => {
  const YO = { name: 'YO slab', type: 'image' };
  const NN = { name: 'NN slab', type: 'image', visible: false };
  const CH = [
    { stain: 'YO', layer: 'YO slab' },
    { stain: 'NN', layer: 'NN slab' },
  ];
  it('when there are two, and no result to compare', () => {
    expect(opensOnStains([YO, NN], CH)).toBe(true);
    expect(opensOnStains([YO, NN, { name: 'trace: regions', type: 'segmentation' }], CH)).toBe(true);
    expect(opensOnStains([YO], CH.slice(0, 1))).toBe(false);
    expect(opensOnStains([YO, NN, { name: 'allineate cells', type: 'segmentation' }], CH)).toBe(false);
  });
  it('and a hidden stain is on neither side of the plain pairing', () => {
    expect(defaultPairing([YO, NN])).toEqual({ a: ['YO slab'], b: ['YO slab'] });
  });
});

describe('result layers of links made before the rename (#177)', () => {
  const OLD = [
    { name: 'slab (10 strips, stitched)', type: 'image' },
    { name: 'hwseg regions (hierarchical): depth bands / white matter', type: 'segmentation' },
    { name: 'hwseg detections', type: 'annotation' },
    { name: 'trace outlines', type: 'annotation' },
  ];
  it('pairs and hides `hwseg ...` layers as model results, like `allineate ...` ones', () => {
    expect(defaultPairing(OLD)).toEqual({
      a: ['slab (10 strips, stitched)', 'trace outlines'],
      b: ['slab (10 strips, stitched)', 'hwseg regions (hierarchical): depth bands / white matter', 'hwseg detections'],
    });
    expect(blindHides(OLD)).toEqual(['hwseg regions (hierarchical): depth bands / white matter', 'hwseg detections']);
  });
});

describe('Compare keeps every layer', () => {
  const layers = [{ name: 'img', type: 'image' }, { name: 'NN', type: 'image' }, { name: 'trace: regions' }, { name: 'allineate cells' }];
  it('parks the layers neither group lists (Neuroglancer would drop them)', () => {
    expect(parkedLayers(layers, ['img'], ['img', 'allineate cells'])).toEqual(['NN', 'trace: regions']);
    expect(parkedLayers(layers, ['img', 'NN', 'trace: regions'], ['allineate cells'])).toEqual([]);
  });
  it("reads the person's A list back without the parked layers", () => {
    expect(unpark({ a: ['img', 'NN', 'trace: regions'], b: ['img'] }, ['NN', 'trace: regions'])).toEqual({ a: ['img'], b: ['img'] });
  });
});

describe('Annotate', () => {
  const regions = [5, 6, 1, 254, 255];
  it('gives classes number keys 1-9 in the label set order', () => {
    expect(paletteKeys(regions).map((p) => p.key)).toEqual(['1', '2', '3', '4', '5']);
    expect(paletteKeys([7, 8, 9, 10, 11, 12, 6, 1, 254, 255]).at(-1)).toEqual({ cls: 255, key: null });
    expect(classForKey('2', regions)).toBe(6);
    expect(classForKey('7', regions)).toBeNull();
    expect(classForKey('a', regions)).toBeNull();
  });
  it("blind mode hides visible model, Python and other layers, never the image or this page's tracing", () => {
    expect(blindHides(LAYERS)).toEqual(['allineate hier_regions', 'python blobs']);
  });
});

describe('Review', () => {
  const id = (c: string) => `${c.repeat(8)}-0000-4000-8000-${c.repeat(12)}`;
  const slab = { sub: 'MITU01', stain: 'YO', sample: '90', session: '20200101', mode: 'slab', strips: [id('a'), id('b')] };
  const spec = {
    seed: 7,
    n: 20,
    base: [100.5, 200.5, 1129.5],
    ranges: { 0: [0, 1000] as [number, number], 1: [0, 500] as [number, number] },
    crossSectionScale: 8,
  };
  it('builds the same random queue from the same seed, inside the volume, on the current plane', () => {
    const q = randomQueue(spec);
    expect(q).toHaveLength(20);
    expect(randomQueue(spec)).toEqual(q);
    expect(randomQueue({ ...spec, seed: 8 })).not.toEqual(q);
    for (const it of q) {
      expect(it.position[2]).toBe(1129.5);
      expect(it.position[0]).toBeGreaterThanOrEqual(150);
      expect(it.position[0]).toBeLessThanOrEqual(851);
      expect(it.crossSectionScale).toBe(8);
    }
  });
  it('records decisions, moves to the next open item, exports JSON and CSV', () => {
    let s: ReviewState = { ...emptyReview(), items: randomQueue({ ...spec, n: 3 }), slab };
    const rec = { reasons: ['boundary off'], note: '=SUM(A1)', reviewer: 'me', time: 't', view: { position: [1, 2, 3] }, layers: ['x'] };
    s = decide(s, { ...rec, decision: 'reject' });
    expect(s.i).toBe(1);
    s = decide(s, { ...rec, decision: 'accept' });
    s = step(s, -5);
    expect(s.i).toBe(0);
    s = decide(s, { ...rec, decision: 'unsure' }); // re-deciding item 1 moves to the only open item
    expect(s.i).toBe(2);
    expect(progress(s)).toEqual({ done: 2, total: 3, counts: { accept: 1, reject: 0, unsure: 1 } });
    const j = JSON.parse(exportReview(s));
    expect(j.records.map((r: { decision: string }) => r.decision)).toEqual(['unsure', 'accept']);
    expect(j.note).toMatch(/self-asserted/);
    const csv = reviewCsv(s).trim().split('\n');
    expect(csv).toHaveLength(3);
    expect(csv[1]).toContain("'=SUM(A1)"); // never a formula in a spreadsheet
    // every export says which slab the positions are on (#249)
    expect(j.slab).toEqual(slab);
    expect(j).not.toHaveProperty('queue_without_slab');
    expect(csv[0]).toMatch(/,subject,stain,sample,session,strips,queue_without_slab,image$/);
    expect(csv[1]).toMatch(new RegExp(`,MITU01,YO,90,20200101,${slab.strips.join(' ')},,$`));
    const old = { ...s, unnamed: true };
    expect(JSON.parse(exportReview(old)).queue_without_slab).toBe(true);
    expect(reviewCsv(old).trim().split('\n')[1]).toMatch(/,yes,$/);
    // and is read back as a queue of that slab
    expect(readQueue(exportReview(s), 3)).toEqual({ items: s.items, slab });
  });
  it('reads the slab of a queue file; a file without one stays readable', () => {
    const items = [{ position: [1, 2, 3] }];
    expect(readQueue(JSON.stringify(items), 3).slab).toBeNull();
    expect(readQueue(JSON.stringify({ schema: 'allineate.review/0', items, records: [] }), 3).slab).toBeNull();
    expect(() => readQueue(JSON.stringify({ items, slab: { ...slab, strips: ['x'] } }), 3)).toThrow(/slab/);
    expect(() => readQueue(JSON.stringify({ items, slab: 'MITU01' }), 3)).toThrow(/slab/);
    expect(sameStrips(slab, { ...slab, strips: [...slab.strips].reverse() })).toBe(true);
    expect(sameStrips(slab, { ...slab, strips: slab.strips.slice(1) })).toBe(false);
  });
  it('reads a review saved in a project file back to the same queue and decisions, at the first open item (#253)', () => {
    let s: ReviewState = { ...emptyReview(), items: randomQueue({ ...spec, n: 3 }), slab };
    const rec = {
      reasons: ['boundary off'],
      note: 'n',
      reviewer: 'me',
      time: '2026-12-16T11:30:00.000Z',
      view: { position: [1, 2, 3] },
      layers: ['x'],
    };
    s = decide(s, { ...rec, decision: 'reject' });
    s = decide(s, { ...rec, decision: 'accept', view: { position: [1, 2, 3], crossSectionScale: 4, image: 'even' } });
    const saved = JSON.parse(exportReview(s)) as Record<string, unknown>;
    expect(readReview(saved, 3)).toEqual({ ...s, i: 2 });
    expect(readReview({ ...saved, records: [] }, 3).i).toBe(0);
    expect(readReview({ ...saved, queue_without_slab: true }, 3).unnamed).toBe(true);
    const bad = (over: Record<string, unknown>, why: RegExp) => expect(() => readReview({ ...saved, ...over }, 3)).toThrow(why);
    const r0 = (saved.records as Record<string, unknown>[])[0]!;
    bad({ schema: 'allineate.review/0' }, /not a review/);
    bad({ slab: null }, /which slab/);
    bad({ slab: { ...slab, strips: ['x'] } }, /slab/);
    bad({ items: [{ position: [1, 2] }] }, /3 numbers/);
    bad({ records: [{ ...r0, item: 'nope' }] }, /record 1: an item of the queue/);
    bad({ records: [r0, r0] }, /record 2: an item of the queue/);
    bad({ records: [{ ...r0, decision: 'maybe' }] }, /decision/);
    bad({ records: [{ ...r0, note: 'x'.repeat(2001) }] }, /note/);
    bad({ records: [{ ...r0, reviewer: 7 }] }, /reviewer/);
    bad({ records: [{ ...r0, view: { position: [1, 2] } }] }, /view.position/);
    bad({ records: [{ ...r0, view: { position: [1, 2, 3], image: 'bright' } }] }, /view.image/);
    bad({ records: [{ ...r0, layers: 'x' }] }, /layers/);
    bad({ records: 'all' }, /records/);
  });
  it('validates queue files', () => {
    expect(
      readQueue(
        JSON.stringify({
          items: [
            { position: [1, 2, 3], id: 'a' },
            { position: [4, 5, 6], id: 'a' },
          ],
        }),
        3,
      ).items.map((x) => x.id),
    ).toEqual(['a', "a'"]);
    expect(() => readQueue('{"items": []}', 3)).toThrow(/no items/);
    expect(() => readQueue(JSON.stringify([{ position: [1, 'x', 3] }]), 3)).toThrow(/position/);
    expect(() => readQueue(JSON.stringify([{ position: [1, 2] }]), 3)).toThrow(/3 numbers/);
  });
});

describe('Neuroglancer layout helpers', () => {
  const fake = () => {
    const st = { layout: 'xy' as unknown, top: undefined as boolean | undefined, panel: undefined as boolean | undefined, restores: 0 };
    const layers = [
      {
        name: 'a',
        visible: true,
        setVisible(v: boolean) {
          this.visible = v;
        },
      },
      {
        name: 'b',
        visible: true,
        setVisible(v: boolean) {
          this.visible = v;
        },
      },
    ];
    const v: NgLayoutViewerLike = {
      layout: { restoreState: (x) => ((st.layout = x), st.restores++), toJSON: () => st.layout },
      uiControlVisibilityState: {
        showTopBar: {
          get value() {
            return st.top;
          },
          set value(x) {
            st.top = x;
          },
        },
        showLayerPanel: {
          get value() {
            return st.panel;
          },
          set value(x) {
            st.panel = x;
          },
        },
      },
      layerManager: { managedLayers: layers },
    };
    return { v, st, layers };
  };
  it('restores only valid, changed layouts', () => {
    const { v, st } = fake();
    expect(setLayout(v, 'side-by-side')).toBe(false); // the pinned build would silently show xy
    expect(setLayout(v, 'xy')).toBe(false);
    expect(setLayout(v, '4panel')).toBe(true);
    expect(setLayout(v, { type: 'row', children: [{ type: 'viewer', layers: [], layout: 'nope' }] })).toBe(false);
    expect(st.restores).toBe(1);
  });
  it('sets and clears the chrome overrides', () => {
    const { v, st } = fake();
    setUiVisibility(v, { showTopBar: false, showLayerPanel: false });
    expect([st.top, st.panel]).toEqual([false, false]);
    setUiVisibility(v, { showTopBar: null });
    expect([st.top, st.panel]).toEqual([undefined, false]);
  });
  it('shows and hides layers by name and reports what changed', () => {
    const { v, layers } = fake();
    expect(setLayersVisible(v, ['b', 'missing'], false)).toEqual(['b']);
    expect(setLayersVisible(v, ['b'], false)).toEqual([]);
    expect(layers.map((l) => l.visible)).toEqual([true, false]);
  });
});

describe("Explore's groups and order in a link (issue #272)", () => {
  it('are carried when they are not the default, and anything unknown is dropped', () => {
    expect(encodeModes(newSession())).not.toHaveProperty('explore');
    const s = { ...newSession(), explore: { group: ['contrast', 'region'], order: 'date', filter: { dataset: '001278', text: 'zoom 1' } } };
    expect(decodeModes(encodeModes(s), '').session.explore).toEqual(s.explore);
    const odd = { explore: { group: ['contrast', 'contrast', '__proto__', 7, 'subject', 'region'], order: 'size' } };
    expect(decodeModes(odd, '').session.explore).toEqual({ group: ['contrast', 'subject'], order: 'position', filter: {} });
  });
  it('come from an address too, with filters; a link with a view has priority', () => {
    const q =
      '?explore=' + encodeURIComponent('{"group":["dataset"],"filter":{"dataset":"001278","subject":" M1 ","contrast":7,"zoom":"x"}}');
    expect(decodeModes(undefined, q).session.explore).toEqual({
      group: ['dataset'],
      order: 'position',
      filter: { dataset: '001278', subject: 'M1' },
    });
    expect(decodeModes({ explore: { order: 'date' } }, q).session.explore).toEqual({ group: [], order: 'date', filter: {} });
    expect(decodeModes(undefined, '?explore={broken').session.explore.filter).toEqual({});
  });
});
