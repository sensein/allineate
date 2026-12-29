import { describe, expect, it } from 'vitest';
import { NG_SHADER, ngStateVirtual, type ImageLayerSpec, type LayerSpec } from '@allineate/core';
import {
  CHANNEL_SHADER,
  CHANNEL_TAG,
  acquisitionStains,
  applyChannelState,
  distinctColors,
  DISTINCT_COLORS,
  isDistinct,
  isOriginal,
  originalColors,
  backToLook,
  backToRange,
  isLook,
  openedAs,
  rangeSet,
  rangesKept,
  isReset,
  resetChannel,
  resetStain,
  isStainReset,
  setShown,
  showOnly,
  asChannelLayer,
  autoWindow,
  tissueWindow,
  channelVolume,
  channelFromLayer,
  channelKind,
  channelLayerName,
  channelState,
  controlDefaults,
  isShown,
  layerPatches,
  memoryOf,
  normColor,
  offsetTransform,
  paletteColor,
  parseChannelState,
  parseStainList,
  sameSpacing,
  gapText,
  statedGap,
  sampleBox,
  serializeChannelState,
  setBlend,
  setDisplay,
  setMuted,
  setOverlay,
  setSolo,
  stainFromName,
  zarrIdsOf,
  type AssetRow,
  type ChannelState,
} from '../src/index.js';

const YO = ['0b4c1d8a-1111-4222-8333-944455556666', '1c5d2e9b-aaaa-4bbb-8ccc-dddeeeefff00'];
const NN = ['2d6e3fac-bbbb-4ccc-8ddd-eeeffff00011', '3e7f40bd-cccc-4ddd-8eee-fff000011122'];
const STAIN: Record<string, string> = Object.fromEntries([...YO.map((z) => [z, 'YO']), ...NN.map((z) => [z, 'NN'])]);
const stainOf = (l: LayerSpec) => STAIN[zarrIdsOf(l)[0] ?? ''];
const sp = [3.625, 2.56, 2.56];

/** the single-stain view the shell opens (packages/app/site/ng-state.js), then an NN channel next to it */
const single = () => ngStateVirtual(YO, { sp }, { cx: 5000, cy: 4000, z: 30, p: 12 }, false, 'http://h/').layers[0]!;
const nnLayer = (): ImageLayerSpec => ({
  type: 'image',
  name: 'NN slab (2 strips, stitched)',
  source: `precomputed://http://h/virtual/slab/${NN.join('+')}`,
  shader: CHANNEL_SHADER,
  shaderControls: { color: '#ff00ff', lo: 3.5, hi: 8 },
  opacity: 1,
  blend: 'additive',
});
const seg: LayerSpec = {
  type: 'segmentation',
  name: 'allineate cell segmentation',
  source: 'precomputed://http://h/virtual/seg/abc',
  selectedAlpha: 0.55,
};
const two = (): LayerSpec[] => [asChannelLayer(single(), 'YO', paletteColor(0)), nnLayer(), seg];

/** what Neuroglancer does with patches: apply them to the layer specs (the live path ends in the same JSON) */
const viewer = (layers: LayerSpec[]) => {
  let cur = layers;
  return {
    get layers() {
      return cur;
    },
    apply(prev: ChannelState | null, next: ChannelState) {
      cur = applyChannelState(cur, next);
      return layerPatches(prev, next);
    },
  };
};

describe('channel shader', () => {
  it('starts with the tag and declares every control the sidebar edits, with defaults', () => {
    expect(CHANNEL_SHADER.split('\n')[0]!.startsWith(CHANNEL_TAG)).toBe(true);
    expect(controlDefaults(CHANNEL_SHADER)).toEqual({ color: '#ffffff', fire: false, lo: 4, hi: 9, contrast: 1, brightness: 0, gamma: 1 });
    expect(CHANNEL_SHADER.split('\n').every((l) => l.length <= 160)).toBe(true);
  });
  it('reads the defaults of the single-stain shader too (same window controls)', () => {
    expect(controlDefaults(NG_SHADER)).toEqual({ lo: 4, hi: 9, contrast: 1, brightness: 0, gamma: 1 });
    expect(controlDefaults('void main(){}')).toEqual({});
  });
  it('kinds: channel, plain (single-stain shader), custom', () => {
    expect(channelKind(nnLayer())).toBe('channel');
    expect(channelKind(single())).toBe('plain');
    expect(channelKind({ type: 'image', name: 'x', shader: 'void main() { emitGrayscale(1.0); }' })).toBe('custom');
    expect(channelKind({ type: 'image', name: 'x' })).toBe('custom');
  });
  it('colors: hex, short hex and a few names; anything else is not a color', () => {
    expect(normColor('#FF00aa')).toBe('#ff00aa');
    expect(normColor('#f0a')).toBe('#ff00aa');
    expect(normColor('red')).toBe('#ff0000');
    expect(normColor('rgb(1,2,3)')).toBeNull();
    expect(normColor(3)).toBeNull();
  });
});

describe('reading channels from layers', () => {
  it('a channel layer: controls over shader defaults (Neuroglancer leaves defaults out of its JSON)', () => {
    const c = channelFromLayer({ ...nnLayer(), opacity: undefined }, stainOf);
    expect(c).toEqual({
      layer: 'NN slab (2 strips, stitched)',
      stain: 'NN',
      kind: 'channel',
      color: '#ff00ff',
      lut: 'color',
      lo: 3.5,
      hi: 8,
      contrast: 1,
      brightness: 0,
      gamma: 1,
      opacity: 0.5, // Neuroglancer's default opacity of an image layer
      visible: true,
    });
    expect(channelFromLayer({ ...nnLayer(), shaderControls: { fire: true, gamma: 99 } }).lut).toBe('fire');
    expect(channelFromLayer({ ...nnLayer(), shaderControls: { gamma: 99, color: 'nope' } })).toMatchObject({ gamma: 3, color: '#ffffff' });
  });
  it('the single-stain layer: white, opaque, its window kept', () => {
    const l = { ...single(), shaderControls: { lo: 5, hi: 10.5, gamma: 0.8 } };
    expect(channelFromLayer(l, stainOf)).toMatchObject({
      kind: 'plain',
      stain: 'YO',
      color: '#ffffff',
      opacity: 1,
      lo: 5,
      hi: 10.5,
      gamma: 0.8,
    });
  });
  it('state: image layers are channels in layer order, segmentation layers overlays', () => {
    const s = channelState(two(), { stainOf });
    expect(s.channels.map((c) => [c.stain, c.kind, c.color])).toEqual([
      ['YO', 'channel', paletteColor(0)],
      ['NN', 'channel', '#ff00ff'],
    ]);
    expect(s.overlays).toEqual([{ layer: 'allineate cell segmentation', visible: true, opacity: 0.55 }]);
    expect(s.blend).toBe('additive');
    expect(s.solo).toBeNull();
  });
  it('stain names and layer names', () => {
    expect(stainFromName('NN slab (8 strips, stitched)')).toBe('NN');
    expect(stainFromName('YO strip')).toBe('YO');
    expect(stainFromName('slab (8 strips, stitched)')).toBe('');
    expect(channelLayerName('NN', 'slab (8 strips, stitched)')).toBe('NN slab (8 strips, stitched)');
    expect(channelLayerName('NN', 'NN slab (8 strips, stitched)')).toBe('NN slab (8 strips, stitched)');
    expect(zarrIdsOf(nnLayer())).toEqual(NN);
    expect(zarrIdsOf(seg)).toEqual([]);
  });
});

describe('edits', () => {
  const s0 = () => channelState(two(), { stainOf });
  const [yo, nn] = ['YO slab (2 strips, stitched)', 'NN slab (2 strips, stitched)'];
  it('display edits are clamped and only touch one channel', () => {
    const s = setDisplay(s0(), nn, { lo: -3, hi: 7.25, gamma: 0.5, color: '#00F', lut: 'fire', opacity: 2 });
    expect(s.channels[1]).toMatchObject({ lo: 0, hi: 7.25, gamma: 0.5, color: '#0000ff', lut: 'fire', opacity: 1 });
    expect(s.channels[0]).toEqual(s0().channels[0]);
    expect(setDisplay(s0(), nn, { color: 'not a color' }).channels[1]!.color).toBe('#ff00ff');
  });
  it('a plain channel becomes a channel at its first display edit; a custom one only takes opacity', () => {
    const s = channelState([single(), { type: 'image', name: 'mine', shader: 'void main(){emitGrayscale(1.0);}' }], { stainOf });
    const e = setDisplay(setDisplay(s, s.channels[0]!.layer, { color: '#ff0000' }), 'mine', { color: '#ff0000', lo: 2, opacity: 0.3 });
    expect(e.channels.map((c) => [c.kind, c.color, c.lo, c.opacity])).toEqual([
      ['channel', '#ff0000', 4, 1],
      ['custom', '#ffffff', 4, 0.3],
    ]);
  });
  it('solo shows one channel; the others keep their own visibility for when solo ends', () => {
    let s = setMuted(s0(), yo, true);
    s = setSolo(s, nn);
    expect(s.channels.map((c) => isShown(s, c))).toEqual([false, true]);
    s = setSolo(s, yo);
    expect(s.channels.map((c) => isShown(s, c))).toEqual([true, false]);
    s = setSolo(s, yo); // again: ends solo
    expect(s.solo).toBeNull();
    expect(s.channels.map((c) => isShown(s, c))).toEqual([false, true]);
    expect(setSolo(s0(), 'no such layer').solo).toBeNull();
  });
  it('muting the soloed channel ends solo', () => {
    const s = setMuted(setSolo(s0(), nn), nn, true);
    expect(s.solo).toBeNull();
    expect(s.channels.map((c) => isShown(s, c))).toEqual([true, false]);
  });
  it('blend and overlays', () => {
    expect(setBlend(s0(), 'default').blend).toBe('default');
    const s = setOverlay(s0(), 'allineate cell segmentation', { visible: false, opacity: 1.4 });
    expect(s.overlays[0]).toEqual({ layer: 'allineate cell segmentation', visible: false, opacity: 1 });
  });
});

describe('colors never show or hide a stain (#549)', () => {
  const names = ['YO slab', 'NN slab', 'LEC slab', 'DAPI slab'];
  const four = (n = 4) =>
    channelState(
      names.slice(0, n).map((name, i) => ({ ...single(), name, ...(i ? { visible: false } : {}) })),
      { placeOf: (stain) => ['LEC', 'YO', 'NN', 'DAPI'].indexOf(stain) },
    );
  const shown = (s: ChannelState) => s.channels.map((c) => isShown(s, c));
  const looks = (s: ChannelState) => s.channels.map((c) => (c.lut === 'fire' ? 'fire' : c.color));
  it('distinct colors, for one to four that are shown; Original takes them back', () => {
    for (let n = 1; n <= 4; n++) {
      const open = setShown(
        four(n),
        names.slice(0, n).map(() => true),
      );
      const all = distinctColors(
        open,
        open.channels.map((c) => c.layer),
      );
      expect(shown(all)).toEqual(shown(open));
      expect(looks(all)).toEqual(DISTINCT_COLORS.slice(0, n));
      expect(isDistinct(all.channels.map((c) => ({ color: c.color, fire: false })))).toBe(n > 1);
      expect(all.channels.map((c) => c.lo)).toEqual(open.channels.map((c) => c.lo));
      expect(originalColors(open, all)).toEqual(open);
    }
  });
  it('a hidden one keeps its color, and one that is the only one shown too', () => {
    const open = scene();
    const one = distinctColors(setShown(open, [true, false]), [YO_SLAB]);
    expect([looks(one), shown(one)]).toEqual([
      [DISTINCT_COLORS[0], '#ffbf33'],
      [true, false],
    ]);
  });
  it('a stain without a color gets one beside others, by its place in the dataset and not in the list', () => {
    const s = setShown(four(), [true, true, false, false]);
    expect(looks(s)).toEqual([paletteColor(1), paletteColor(2), '#ffffff', '#ffffff']);
    expect(s.blend).toBe('additive');
  });
  it('alone again it keeps that color; Original gives the gray of the opening, and the layer it opened with', () => {
    const open = four(2);
    const alone = setShown(setShown(open, [true, true]), [true, false]);
    expect([looks(alone)[0], shown(alone)]).toEqual([paletteColor(1), [true, false]]);
    expect([isOriginal(open, open), isOriginal(open, alone)]).toEqual([true, false]);
    expect(originalColors(open, alone)).toEqual(open);
  });
  it('one that a person made gray stays gray beside others, also from a link; another color ends that', () => {
    const open = four(2);
    const gray = setDisplay(open, names[0]!, { color: '#ffffff', lut: 'color' });
    expect(isOriginal(open, gray)).toBe(false);
    const both = setShown(gray, [true, true]);
    expect(looks(both)).toEqual(['#ffffff', paletteColor(2)]);
    const read = parseChannelState(JSON.parse(JSON.stringify(serializeChannelState(both))))!;
    expect(read.channels.map((c) => c.gray)).toEqual([true, undefined]);
    const layers = applyChannelState(
      names.slice(0, 2).map((name) => ({ ...single(), name })),
      both,
    );
    expect(channelState(layers, { memory: memoryOf(read) }).channels.map((c) => c.gray)).toEqual([true, undefined]);
    expect(setDisplay(both, names[0]!, { lut: 'fire' }).channels[0]).not.toHaveProperty('gray');
    expect(originalColors(open, both).channels.map((c) => c.gray)).toEqual([undefined, undefined]);
  });
  it('a preset in an old link says nothing any more', () => {
    const auto = scene();
    auto.channels[0]!.auto = true;
    expect(parseChannelState(JSON.parse(JSON.stringify(serializeChannelState(auto))))!.channels.map((c) => c.auto)).toEqual(
      auto.channels.map((_, i) => (i ? undefined : true)),
    );
    const old = { ...serializeChannelState(scene()), preset: 'fire' };
    expect(parseChannelState(old)).toEqual(serializeChannelState(scene()));
  });

  describe('the range of a stain beside others in Channels (#549)', () => {
    const FIT = { lo: 6, hi: 8.5 };
    const range = (s: ChannelState) => s.channels.map((c) => [c.lo, c.hi]);
    const WIDE = [4, 9];
    const [A, B] = [names[0]!, names[1]!];
    /** two stains, the first one shown; the page measured both */
    const open = () => ({ ...four(2), channels: four(2).channels.map((c) => ({ ...c, fit: FIT })) });
    it('alone it keeps the range of the opening; beside others it has the measured one, and keeps it when it is alone again', () => {
      const s = open();
      expect(range(setShown(s, [true, false]))).toEqual([WIDE, WIDE]);
      const both = setShown(s, [true, true]);
      expect(range(both)).toEqual([
        [6, 8.5],
        [6, 8.5],
      ]);
      const alone = setShown(both, [true, false]);
      expect([range(alone)[0], looks(alone)[0]]).toEqual([[6, 8.5], paletteColor(1)]);
      expect(range(showOnly(both, A))).toEqual([
        [6, 8.5],
        [6, 8.5],
      ]);
    });
    it('without a measured range, as in a link, nothing changes', () => {
      expect(range(setShown(four(2), [true, true]))).toEqual([WIDE, WIDE]);
    });
    it('is no change of a person: nothing to reset, and Original of a stain alone is the opening', () => {
      const s = open();
      const both = setShown(s, [true, true]);
      expect([isOriginal(s, both), rangesKept(s, both), rangeSet(s, both, A), isStainReset(s, both, A)]).toEqual([
        true,
        false,
        false,
        true,
      ]);
      const alone = setShown(both, [true, false]);
      expect(isOriginal(s, alone)).toBe(false);
      expect(originalColors(s, alone)).toEqual(s);
    });
    it('a range that a person set stays, and Reset gives the measured one', () => {
      const s = open();
      const mine = setDisplay(s, A, { lo: 5 });
      const both = setShown(mine, [true, true]);
      expect(range(both)).toEqual([
        [5, 9],
        [6, 8.5],
      ]);
      expect([rangesKept(s, both), rangeSet(s, both, A), rangeSet(s, both, B)]).toEqual([true, true, false]);
      expect(range(originalColors(s, both))[0]).toEqual([5, 9]);
      expect(range(resetStain(s, both, A))).toEqual([
        [6, 8.5],
        [6, 8.5],
      ]);
    });
    it('goes along in a link, and is read with care', () => {
      const both = setShown(open(), [true, true]);
      const json = JSON.parse(JSON.stringify(serializeChannelState(both)));
      expect(parseChannelState(json)!.channels.map((c) => c.fit)).toEqual([FIT, FIT]);
      for (const fit of [3, { lo: 8, hi: 6 }, { lo: 'x', hi: null }, []])
        expect(parseChannelState({ ...json, channels: [{ ...json.channels[0], fit }] })!.channels[0]).not.toHaveProperty('fit');
      expect(parseChannelState({ ...json, channels: [{ ...json.channels[0], fit: { lo: -4, hi: 99 } }] })!.channels[0]!.fit).toEqual({
        lo: 0,
        hi: 12,
      });
    });
  });
});

const [YO_SLAB, NN_SLAB] = ['YO slab (2 strips, stitched)', 'NN slab (2 strips, stitched)'] as const;
/** a scene as the home page has it: every stain in a color and a range of its own */
const scene = () => {
  let s = channelState(two(), { stainOf });
  s = setDisplay(s, YO_SLAB, { color: '#1a5aff', lo: 5.7, hi: 7.5 });
  return setDisplay(s, NN_SLAB, { color: '#ffbf33', gamma: 1.2 });
};
/** other colors for all, as a person can give them */
const fires = (s: ChannelState) => s.channels.reduce((t, c) => setDisplay(t, c.layer, { lut: 'fire' }), s);

describe('the way back to what was on screen (issue #482)', () => {
  const [YO, NN] = [YO_SLAB, NN_SLAB];
  it('Original: the colors of the opening, also from a link; what is shown and the ranges stay', () => {
    const open = scene();
    for (const other of [
      fires(open),
      distinctColors(open, [YO, NN]),
      setBlend(open, 'default'),
      setMuted(setSolo(fires(open), NN), YO, true),
    ]) {
      expect(isOriginal(open, other)).toBe(false);
      const { start, ...now } = parseChannelState(JSON.parse(JSON.stringify(serializeChannelState(other, open))))!;
      const back = originalColors(start!, now);
      expect(back.channels).toEqual(open.channels.map((c, i) => ({ ...c, visible: other.channels[i]!.visible })));
      expect([back.blend, back.solo]).toEqual([open.blend, other.solo]);
      expect(rangesKept(open, back)).toBe(false);
    }
  });
  it('back to a slab in gray: the layers are again as it opened, and the window is kept', () => {
    const yo = { ...single(), name: YO };
    const nn = { ...single(), name: NN, visible: false };
    const open = channelState([yo, nn], { stainOf });
    for (const colored of [fires(open), setDisplay(open, YO, { color: '#ff0000' })]) {
      const layers = applyChannelState([yo, nn], setDisplay(colored, YO, { gamma: 0.6 }));
      const back = originalColors(open, channelState(layers, { stainOf })); // read from the layers alone, as after a reload
      expect([isOriginal(open, back), rangesKept(open, back)]).toEqual([true, true]);
      const now = applyChannelState(layers, back);
      expect(now.map((l) => [l.shader, l.visible !== false, l.blend ?? 'default'])).toEqual([
        [yo.shader, true, 'default'],
        [yo.shader, false, 'default'],
      ]);
      expect(now[0]!.shaderControls).toMatchObject({ lo: 4, hi: 9, gamma: 0.6 });
      expect(now[0]!.shaderControls).not.toHaveProperty('color');
      // the live edit: a stain that was colored gets its first shader back
      const patch = layerPatches(channelState(layers, { stainOf }), back).find((q) => q.layer === YO)!.patch;
      expect(patch).toMatchObject({ shader: NG_SHADER });
    }
  });
  it('a range set by hand after the change stays', () => {
    const open = scene();
    const back = originalColors(open, setDisplay(fires(open), YO, { lo: 6 }));
    expect(back.channels[0]).toMatchObject({ color: '#1a5aff', lut: 'color', lo: 6, hi: 7.5 });
    expect(rangesKept(open, back)).toBe(true);
  });
  it('a start in a link is read as carefully as the state, and holds no other one', () => {
    const s = serializeChannelState(scene());
    expect(parseChannelState({ ...s, start: { v: 2, channels: [] } })).not.toHaveProperty('start');
    expect(parseChannelState({ ...s, start: { ...s, start: s } })!.start).toEqual(s);
  });
  it('a stain that is added after the change is there after the way back, in the colors that adding gives', () => {
    const open = channelState([single()], { stainOf });
    const now = {
      ...channelState(two(), { stainOf }),
      channels: [{ ...fires(open).channels[0]!, layer: YO }, channelFromLayer(two()[1]!, stainOf)],
    };
    const o = openedAs(now, openedAs(open, null), new Set([NN]));
    const back = originalColors(o, now);
    expect(back.channels.map((c) => [c.layer, c.kind, c.color, c.lut, c.visible])).toEqual([
      [YO, 'channel', paletteColor(0), 'color', true],
      [NN, 'channel', paletteColor(1), 'color', true],
    ]);
    expect(back.blend).toBe('additive');
    // taken out of the view again: one stain, as it opened
    expect(originalColors(o, { ...now, channels: [now.channels[0]!] }).channels).toEqual([{ ...open.channels[0]!, layer: YO }]);
  });
  it('Reset takes one channel back with its range and gamma, and leaves the others', () => {
    const open = scene();
    const now = setDisplay(setDisplay(distinctColors(open, [YO, NN]), YO, { lo: 6, gamma: 2, opacity: 0.4 }), NN, { hi: 8 });
    expect(isReset(open, open, YO)).toBe(true);
    expect(isReset(now, open, YO)).toBe(false);
    const one = resetChannel(now, open, YO);
    expect(one.channels[0]).toEqual({ ...open.channels[0], visible: true });
    expect(one.channels[1]).toEqual(now.channels[1]);
    expect([one.blend, isReset(one, open, YO), isReset(one, open, NN)]).toEqual(['additive', true, false]);
    // it is shown, also next to one that is shown alone
    const hidden = resetChannel(setSolo(setMuted(now, YO, true), NN), open, YO);
    expect([hidden.solo, ...hidden.channels.map((c) => c.visible)]).toEqual([null, true, true]);
  });
  it('one stain alone: Reset and Original give the layer it opened with, and gray is as bright as that', () => {
    const open = channelState([single()], { stainOf });
    const layer = open.channels[0]!.layer;
    const gray = setDisplay(open, layer, { color: '#ffffff', lut: 'color' });
    expect(layerPatches(open, gray)[0]!.patch).toMatchObject({ opacity: 1, shader: CHANNEL_SHADER });
    for (const back of [originalColors(open, gray), resetChannel(setDisplay(gray, layer, { lo: 6 }), open, layer)]) {
      expect(back.channels).toEqual(open.channels);
      expect(back.blend).toBe('default');
      // Neuroglancer's own opacity, as the layer had
      expect(layerPatches(gray, back)[0]!.patch).toMatchObject({ opacity: 0.5, shader: NG_SHADER });
    }
  });
  it('a range set before the change does not move the start', () => {
    const open = scene();
    const moved = setDisplay(open, YO, { lo: 6 });
    expect(originalColors(openedAs(moved, openedAs(open, null)), moved)).toEqual(moved);
    const plain = channelState([single()], { stainOf });
    const dark = setDisplay(plain, plain.channels[0]!.layer, { lo: 6 });
    expect(dark.channels[0]!.kind).toBe('channel');
    expect(originalColors(openedAs(dark, openedAs(plain, null)), dark).channels[0]!.kind).toBe('plain');
  });
  it('in views side by side, the settings of a stain have a way back that shows and hides nothing', () => {
    const open = channelState([single(), { ...single(), name: 'NN slab', visible: false }], { stainOf });
    const o = openedAs(open, null);
    const layer = 'NN slab';
    expect([rangeSet(o, open, layer), isLook(o, open, layer)]).toEqual([false, true]);
    const set = setDisplay(open, layer, { lo: 5, color: '#ff0000' });
    expect([rangeSet(o, set, layer), isLook(o, set, layer), rangeSet(o, set, open.channels[0]!.layer)]).toEqual([true, false, false]);
    expect(rangeSet(o, setDisplay(open, layer, { color: '#ff0000' }), layer)).toBe(false); // a color is no range
    const range = backToRange(o, set, layer); // Auto: the range as it opened, the color stays
    expect(rangeSet(o, range, layer)).toBe(false);
    expect(range.channels[1]).toMatchObject({ color: '#ff0000' });
    const back = backToLook(o, set, layer);
    expect([rangeSet(o, back, layer), isLook(o, back, layer)]).toEqual([false, true]);
    expect(back.channels.map((c) => c.visible)).toEqual(open.channels.map((c) => c.visible));
  });
  describe('Reset of a stain that was hidden when the view opened', () => {
    const LEC = 'LEC slab';
    const open = channelState([single(), { ...single(), name: 'NN slab', visible: false }, { ...single(), name: LEC, visible: false }], {
      stainOf,
    });
    const first = open.channels[0]!.layer;
    const o = openedAs(open, null);
    const colors = (s: ChannelState) => s.channels.filter((c) => isShown(s, c)).map((c) => c.color);
    it('shown with the others it keeps the color that it has beside them', () => {
      const all = setShown(open, [true, true, true]);
      expect(isStainReset(o, all, 'NN slab')).toBe(true);
      const moved = resetStain(o, setDisplay(all, 'NN slab', { color: '#123456', lo: 6 }), 'NN slab');
      expect([colors(moved), moved.blend]).toEqual([[0, 1, 2].map(paletteColor), 'additive']);
      expect(isStainReset(o, moved, 'NN slab')).toBe(true);
    });
    it('right after opening it comes up in a color, and both add up', () => {
      const two = resetStain(o, open, 'NN slab');
      expect([colors(two), two.blend]).toEqual([[0, 1].map(paletteColor), 'additive']);
      const shown = layerPatches(open, two).filter((q) => q.patch.shader);
      expect(shown.map((q) => [q.patch.shader === CHANNEL_SHADER, q.patch.blend])).toEqual([
        [true, 'additive'],
        [true, 'additive'],
      ]);
      // beside a stain in a color of its own, or in fire, too
      const fire = resetStain(o, setBlend(setDisplay(open, first, { lut: 'fire' }), 'default'), 'NN slab');
      expect([fire.channels[0]!.lut, fire.channels[1]!.color, fire.blend]).toEqual(['fire', paletteColor(1), 'additive']);
    });
    it('alone it is gray, as every stain that opened gray', () => {
      expect(colors(resetStain(o, setShown(setDisplay(open, 'NN slab', { lut: 'fire' }), [false, true, false]), 'NN slab'))).toEqual([
        '#ffffff',
      ]);
    });
    it('no order of all buttons leaves a white stain beside another, and the way back is the opening', () => {
      let seed = 5;
      const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
      const own = setShown(setDisplay(open, 'NN slab', { color: '#1a5aff' }), [true, true, false]);
      for (const from of [open, own])
        for (let run = 0; run < 150; run++) {
          let s = from;
          const log: string[] = [];
          for (let k = 0; k < 9; k++) {
            const i = random(3);
            const layer = s.channels[i]!.layer;
            const b = random(8);
            const before = s.channels.map((c) => isShown(s, c));
            log.push(`${b}:${i}`);
            if (b < 2)
              s = setShown(
                s,
                before.map((on, n) => (n === i) !== on),
              );
            else if (b === 2) s = showOnly(s, layer);
            else if (b < 7) {
              if (b === 3) s = setDisplay(s, layer, { lut: 'fire' });
              else if (b === 4) s = setDisplay(s, layer, { color: '#123456', lut: 'color' });
              else if (b === 5)
                s = distinctColors(
                  s,
                  s.channels.filter((_, n) => before[n]).map((c) => c.layer),
                );
              else s = originalColors(from, s);
              expect(
                s.channels.map((c) => isShown(s, c)),
                log.join(' '),
              ).toEqual(before);
            } else {
              s = resetStain(from, s, layer);
              expect(isStainReset(from, s, layer), log.join(' ')).toBe(true);
            }
            const seen = s.channels.filter((c) => isShown(s, c));
            if (seen.length > 1) expect(seen.every((c) => c.kind === 'channel')).toBe(true);
            if (seen.length > 1) expect(seen.some((c) => c.color === '#ffffff' && c.lut === 'color') && b !== 4, log.join(' ')).toBe(false);
          }
          s = originalColors(
            from,
            setShown(
              s,
              from.channels.map((c) => c.visible),
            ),
          );
          expect(
            s.channels.map((c) => [c.color, c.lut, c.visible]),
            log.join(' '),
          ).toEqual(from.channels.map((c) => [c.color, c.lut, c.visible]));
          for (const c of from.channels) if (c.visible) s = resetStain(from, s, c.layer);
          expect(colors(s), log.join(' ')).toEqual(colors(from));
        }
    });
  });
  it('a second stain gives both a color, and they add up; one of its own stays', () => {
    const plain = channelState([single(), { ...single(), name: 'NN slab', visible: false }], { stainOf });
    const two = setShown(plain, [true, true]);
    expect(two.channels.map((c) => [c.color, c.kind, c.visible])).toEqual([
      [paletteColor(0), 'channel', true],
      [paletteColor(1), 'channel', true],
    ]);
    expect(two.blend).toBe('additive');
    expect(setShown(plain, [false, true]).channels.map((c) => c.kind)).toEqual(['plain', 'plain']);
    const own = setDisplay(plain, 'NN slab', { color: '#ff8000' });
    expect(setShown(own, [true, true]).channels[1]!.color).toBe('#ff8000');
  });
  it('Only: one alone, what was shown before when pressed again, and all when it was alone already', () => {
    const open = scene();
    const shown = (s: ChannelState) => s.channels.map((c) => isShown(s, c));
    const one = showOnly(open, NN);
    expect(shown(one)).toEqual([false, true]);
    expect(shown(showOnly(one, NN))).toEqual(shown(open));
    expect(shown(showOnly(setShown(open, [true, false]), YO))).toEqual([true, true]);
  });
});

describe('viewer edits', () => {
  it('only what changed is patched; shader controls as a whole map', () => {
    const s = channelState(two(), { stainOf });
    const n = setDisplay(s, 'NN slab (2 strips, stitched)', { gamma: 0.6 });
    expect(layerPatches(s, n)).toEqual([
      {
        layer: 'NN slab (2 strips, stitched)',
        patch: { shaderControls: { color: '#ff00ff', fire: false, lo: 3.5, hi: 8, contrast: 1, brightness: 0, gamma: 0.6 } },
      },
    ]);
    expect(layerPatches(s, setSolo(s, 'YO slab (2 strips, stitched)'))).toEqual([
      { layer: 'NN slab (2 strips, stitched)', patch: { visible: false } },
    ]);
    expect(layerPatches(s, setOverlay(s, 'allineate cell segmentation', { opacity: 0.2 }))).toEqual([
      { layer: 'allineate cell segmentation', patch: { selectedAlpha: 0.2 } },
    ]);
    expect(layerPatches(s, s)).toEqual([]);
  });
  it('a plain layer gets the channel shader when it becomes a channel; untouched it keeps its own', () => {
    const s = channelState([single()], { stainOf });
    expect(layerPatches(null, s)).toEqual([{ layer: s.channels[0]!.layer, patch: { visible: true, opacity: 1 } }]);
    const p = layerPatches(s, setDisplay(s, s.channels[0]!.layer, { lut: 'fire' }))[0]!.patch;
    expect(p).toMatchObject({ blend: 'default', shader: CHANNEL_SHADER, shaderControls: { fire: true, lo: 4, hi: 9 } });
  });
  it('round trip: edits applied to the layers read back as the same state (solo through the memory)', () => {
    const v = viewer(two());
    let s = channelState(v.layers, { stainOf });
    const steps: ((x: ChannelState) => ChannelState)[] = [
      (x) => distinctColors(x, [YO_SLAB, NN_SLAB]),
      (x) => setDisplay(x, 'YO slab (2 strips, stitched)', { lo: 5.2, hi: 10, gamma: 0.8, opacity: 0.7 }),
      (x) => setMuted(x, 'YO slab (2 strips, stitched)', true),
      (x) => setSolo(x, 'NN slab (2 strips, stitched)'),
      (x) => setOverlay(x, 'allineate cell segmentation', { visible: false, opacity: 0.3 }),
      (x) => setDisplay(x, NN_SLAB, { lut: 'fire' }),
      (x) => setSolo(x, null),
      (x) => setDisplay(x, YO_SLAB, { color: '#ffffff', lut: 'color' }),
    ];
    for (const f of steps) {
      const n = f(s);
      v.apply(s, n);
      const back = channelState(v.layers, { stainOf, memory: memoryOf(n) });
      expect(back).toEqual(n);
      s = back;
    }
  });
  it('a solo the person undid in Neuroglancer is dropped on the next read', () => {
    const v = viewer(two());
    const s = channelState(v.layers, { stainOf });
    const solo = setSolo(s, 'NN slab (2 strips, stitched)');
    v.apply(s, solo);
    const shownBoth = v.layers.map((l) => (l.type === 'image' ? { ...l, visible: undefined } : l)); // visible again in Neuroglancer
    const back = channelState(shownBoth, { stainOf, memory: memoryOf(solo) });
    expect(back.solo).toBeNull();
    expect(back.channels.every((c) => c.visible)).toBe(true);
  });
  it('asChannelLayer keeps the window, sets color, opacity 1, additive, and names the layer after its stain', () => {
    const l = asChannelLayer({ ...single(), shaderControls: { lo: 5, hi: 11, contrast: 1.2, gamma: 0.9 } }, 'YO', '#00ff00');
    expect(l).toMatchObject({ name: 'YO slab (2 strips, stitched)', shader: CHANNEL_SHADER, opacity: 1, blend: 'additive' });
    expect(l.shaderControls).toEqual({ color: '#00ff00', fire: false, lo: 5, hi: 11, contrast: 1.2, brightness: 0, gamma: 0.9 });
    expect(l.source).toEqual(single().source);
  });
});

describe('JSON form (links, project file)', () => {
  it('serialize -> JSON -> parse gives the same state', () => {
    let s = channelState(two(), { stainOf });
    s = setSolo(setMuted(distinctColors(s, [YO_SLAB, NN_SLAB]), 'YO slab (2 strips, stitched)', true), 'NN slab (2 strips, stitched)');
    s = setDisplay(s, 'NN slab (2 strips, stitched)', { lo: 3.14159, gamma: 0.66666 });
    const back = parseChannelState(JSON.parse(JSON.stringify(serializeChannelState(s))));
    expect(back).toEqual(serializeChannelState(s));
    expect(back!.channels[1]).toMatchObject({ lo: 3.142, gamma: 0.667 });
    expect(back!.solo).toBe('NN slab (2 strips, stitched)');
  });
  it('rejects what is not a channel state, drops bad entries and clamps numbers', () => {
    expect(parseChannelState(null)).toBeNull();
    expect(parseChannelState({ v: 2, channels: [] })).toBeNull();
    expect(parseChannelState({ v: 1 })).toBeNull();
    const p = parseChannelState({
      v: 1,
      blend: 'weird',
      solo: 'gone',
      preset: 'neon',
      channels: [
        { layer: 'a', color: 'red', lo: -5, hi: 99, gamma: 'x', opacity: 3, lut: 'fire', extra: 1 },
        { layer: 'a' },
        { color: '#fff' },
        7,
        { layer: 'x'.repeat(301) },
      ],
      overlays: [{ layer: 'o', visible: false, opacity: -1 }, { nope: 1 }],
    })!;
    expect(p.blend).toBe('default');
    expect(p.solo).toBeNull();
    expect(p.channels).toEqual([
      {
        layer: 'a',
        stain: '',
        kind: 'channel',
        color: '#ff0000',
        lut: 'fire',
        lo: 0,
        hi: 12,
        contrast: 1,
        brightness: 0,
        gamma: 1,
        opacity: 1,
        visible: true,
      },
    ]);
    expect(p.overlays).toEqual([{ layer: 'o', visible: false, opacity: 0 }]);
  });
  it('a link without its Neuroglancer layers can still be applied to a fresh view of the same stains', () => {
    const saved = serializeChannelState(setMuted(setDisplay(channelState(two(), { stainOf }), YO_SLAB, { lut: 'fire' }), NN_SLAB, true));
    const fresh = two();
    const out = applyChannelState(fresh, parseChannelState(JSON.parse(JSON.stringify(saved)))!);
    const s = channelState(out, { stainOf, memory: memoryOf(saved) });
    expect(s.channels.map((c) => [c.lut, isShown(s, c)])).toEqual([
      ['fire', true],
      ['color', false],
    ]);
  });
});

describe('grids and acquisitions', () => {
  it('same spacing within tolerance', () => {
    expect(sameSpacing([3.625, 2.564, 2.564], [3.625, 2.564, 2.564])).toBe(true);
    expect(sameSpacing([3.625, 2.564, 2.564], [3.625, 2.564, 2.5641])).toBe(false);
    expect(sameSpacing([1, 2], [1, 2, 3])).toBe(false);
  });
  it('says how many strips of a stain are apart', () => {
    const t = (over: number, shared: number) => gapText('YO', { um: 3760, over, shared });
    expect(t(1, 1)).toBe('YO is 3.8 mm');
    expect(t(8, 8)).toBe('YO is up to 3.8 mm');
    expect(t(1, 9)).toBe('one strip of YO is 3.8 mm');
    expect(t(4, 9)).toBe('some strips of YO are up to 3.8 mm');
    expect(t(7, 8)).toBe('most strips of YO are up to 3.8 mm');
  });
  it('finds how far apart the archive states two stains, by strip number', () => {
    const a = new Map([
      [1, [0, 0, 0]],
      [2, [0, 5000, 0]],
    ]);
    const b = new Map([
      [2, [70, 1300, 50]],
      [3, [0, 90000, 0]],
    ]);
    expect(statedGap(a, b)).toEqual({ axis: 'y', um: 3700, over: 1, shared: 1 });
    expect(statedGap(a, a)).toEqual({ axis: 'z', um: 0, over: 0, shared: 2 });
    b.set(1, [0, 100, 0]);
    expect(statedGap(a, b, 200)).toEqual({ axis: 'y', um: 3700, over: 1, shared: 2 });
    expect(statedGap(a, new Map([[3, [0, 0, 0]]]))).toBeNull();
  });
  it('offset transform of a channel whose slab starts elsewhere (voxels, x y z order)', () => {
    expect(offsetTransform([0, 100, 50], [0, 100, 50], sp)).toBeNull();
    const t = offsetTransform([0, 0, 0], [3.625, -25.6, 5.12], sp)!;
    expect(t.outputDimensions).toEqual({ x: [2.56e-6, 'm'], y: [2.56e-6, 'm'], z: [3.625e-6, 'm'] });
    expect(t.matrix).toEqual([
      [1, 0, 0, 2],
      [0, 1, 0, -10],
      [0, 0, 1, 1],
    ]);
  });
  it('stains of one acquisition, first stain first, strips in chunk order', () => {
    const row = (stain: string, chunk: number, session = 's1', sample = '90'): AssetRow => ({
      zarr: `${stain}-${chunk}-${session}`,
      sub: 'MITU01',
      session,
      sample,
      stain,
      chunk,
    });
    const assets = [row('YO', 2), row('LEC', 1), row('YO', 1), row('NN', 1), row('NN', 2), row('YO', 1, 's2'), row('CR', 1, 's1', '91')];
    const got = acquisitionStains(assets, { sub: 'MITU01', sample: '90', session: 's1' }, 'NN', ['YO', 'NN', 'LEC']);
    expect(got.map((g) => [g.stain, g.rows.map((r) => r.chunk)])).toEqual([
      ['NN', [1, 2]],
      ['YO', [1, 2]],
      ['LEC', [1]],
    ]);
  });
  it('stain lists from a deep link: known names only, no repeats', () => {
    expect(parseStainList('NN,LEC,NN,bogus', ['YO', 'NN', 'LEC'])).toEqual(['NN', 'LEC']);
    expect(parseStainList(null, ['YO'])).toEqual([]);
  });
});

describe('automatic window', () => {
  it('comes from the counts above the noise, and says so; none for one value or few', () => {
    const v = Float32Array.from({ length: 20000 }, (_, i) => (i < 5000 ? 0 : 5 + (4 * (i - 5000)) / 15000)); // a quarter outside the data, then 5..9
    const w = autoWindow(v)!;
    expect(w.lo).toBeCloseTo(5, 0);
    expect(w.hi).toBeCloseTo(9, 0);
    expect(w.gamma).toBeCloseTo(1, 0);
    expect(w.of).toBe('view');
    expect(autoWindow(new Float32Array(50).fill(6))).toBeNull();
    const narrow = autoWindow(Float32Array.from({ length: 5000 }, (_, i) => 6 + i / 50000));
    expect(narrow === null || narrow.hi - narrow.lo >= 0.5).toBe(true);
  });
  it('samples the field of view at the finest level that keeps it small, clipped to the volume', () => {
    const levels = [0, 1, 2, 3].map((l) => ({ factor: 2 ** l, size: [8000 >> l, 3000 >> l] as [number, number] }));
    expect(sampleBox([100, 400], [50, 250], levels)).toEqual({ level: 0, box: [100, 400, 50, 250] });
    // 4000 x 1000 voxels at level 0: level 2 (875 x 250 inside the volume) is the finest under 512 x 512
    expect(sampleBox([-500, 3500], [1000, 0], levels)).toEqual({ level: 2, box: [0, 875, 0, 250] });
    expect(sampleBox([0, 1e6], [0, 1e6], levels, 100)).toEqual({ level: 3, box: [0, 1000, 0, 375] }); // nothing fits: the coarsest
    expect(sampleBox([9000, 9500], [0, 10], levels)).toBeNull();
  });
  it('the volume of a channel: virtual slab with its grid offset, or zarr ids', () => {
    const t = {
      outputDimensions: {},
      matrix: [
        [1, 0, 0, 2],
        [0, 1, 0, -10],
        [0, 0, 1, 0],
      ],
    };
    expect(channelVolume({ ...nnLayer(), source: { url: 'precomputed://http://h/virtual/slab/a+b', transform: t } })).toEqual({
      kind: 'virtual',
      url: 'http://h/virtual/slab/a+b',
      offset: [2, -10, 0],
    });
    expect(channelVolume(nnLayer())).toMatchObject({ kind: 'virtual', offset: [0, 0, 0] });
    // with a page token (#73; review of #52, #134): still the stitched slab with its offset, not a fallback to the first strip
    const T = 'ab'.repeat(16);
    const url = `http://h/virtual/${T}/slab/${NN[0]}+${NN[1]}`;
    expect(channelVolume({ ...nnLayer(), source: { url: 'precomputed://' + url, transform: t } })).toEqual({
      kind: 'virtual',
      url,
      offset: [2, -10, 0],
    });
    expect(channelVolume({ ...nnLayer(), source: 'precomputed://' + url + '~s' })).toEqual({
      kind: 'virtual',
      url: url + '~s',
      offset: [0, 0, 0],
    });
    expect(channelVolume({ ...nnLayer(), source: `precomputed://http://h/virtual/${T}/seg/AAAA` })).toBeNull();
    expect(channelVolume({ type: 'image', name: 's', source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${YO[0]}/` })).toEqual({
      kind: 'zarr',
      ids: [YO[0]],
    });
    expect(channelVolume(seg)).toBeNull();
  });
});

// Branches the cases above leave out (found with v8 coverage): controls without defaults, a custom shader that must survive
// every patch, layers and overlays the state does not know, missing or bad entries in links, and acquisition ordering.
describe('edge cases', () => {
  const custom = (): ImageLayerSpec => ({
    type: 'image',
    name: 'mine',
    shader: '#uicontrol float lo slider(min=0, max=12)\nvoid main() { emitGrayscale(1.0); }',
    shaderControls: { lo: 2 },
    opacity: 0.4,
  });
  it('control defaults: quoted strings, true and false, numbers; controls without a default are left out', () => {
    const sh = [
      '#uicontrol vec3 tint color(default="#00ff00")',
      '#uicontrol bool on checkbox(default=true)',
      '#uicontrol bool off checkbox(default=false)',
      '#uicontrol float w slider(min=0, max=1, default=0.25)',
      '#uicontrol float nodef slider(min=0, max=1)',
      '#uicontrol invlerp range',
      'void main() {}',
    ].join('\n');
    expect(controlDefaults(sh)).toEqual({ tint: '#00ff00', on: true, off: false, w: 0.25 });
  });
  it('a layer without a shader is a custom channel with the default window', () => {
    expect(channelFromLayer({ type: 'image', name: 'raw', opacity: 0.8 })).toMatchObject({
      kind: 'custom',
      color: '#ffffff',
      lo: 4,
      hi: 9,
      opacity: 0.8,
    });
  });
  it('a custom-shader channel keeps its shader and controls through every patch and preset', () => {
    const s = channelState([nnLayer(), custom()], { stainOf });
    expect(s.channels[1]).toMatchObject({ kind: 'custom', lo: 2, opacity: 0.4 });
    const full = layerPatches(null, s).find((p) => p.layer === 'mine')!.patch;
    expect(full).toEqual({ visible: true, opacity: 0.4, blend: 'additive' });
    for (const next of [distinctColors(s, ['mine']), fires(s), originalColors(s, setSolo(s, 'mine'))]) {
      const mine = layerPatches(s, next).find((q) => q.layer === 'mine')?.patch ?? {};
      expect(Object.keys(mine).filter((k) => k.startsWith('shader'))).toEqual([]);
      expect(applyChannelState([nnLayer(), custom()], next)[1]).toMatchObject({ shader: custom().shader, shaderControls: { lo: 2 } });
    }
  });
  it('layers that are not channels or overlays are left as they are', () => {
    const notes: LayerSpec = { type: 'annotation', name: 'allineate notes', source: 'local://annotations' };
    const layers = [...two(), notes];
    const s = setBlend(channelState(layers, { stainOf }), 'default');
    const out = applyChannelState(layers, s);
    expect(out[3]).toBe(notes);
    expect(out[0]).toMatchObject({ blend: 'default' });
    expect(setBlend(s, 'additive' as const).blend).toBe('additive');
    expect(setBlend(s, 'screen' as never).blend).toBe('default');
  });
  it('overlays: Neuroglancer opacity when the layer has none; an edit touches only its overlay and ignores bad numbers', () => {
    const segB: LayerSpec = { type: 'segmentation', name: 'allineate b', source: 'precomputed://http://h/virtual/seg/b', visible: false };
    const s = channelState([...two(), segB], { stainOf });
    expect(s.overlays[1]).toEqual({ layer: 'allineate b', visible: false, opacity: 0.5 });
    const e = setOverlay(s, 'allineate b', { visible: true });
    expect(e.overlays).toEqual([s.overlays[0], { layer: 'allineate b', visible: true, opacity: 0.5 }]);
    expect(setOverlay(s, 'allineate b', { opacity: Number.NaN }).overlays[1]!.opacity).toBe(0.5);
    expect(setOverlay(s, 'no such overlay', { visible: true })).toEqual(s);
  });
  it('memory: none for no state; a channel the memory does not know comes back shown', () => {
    expect(memoryOf(null)).toBeNull();
    expect(memoryOf(undefined)).toBeNull();
    const v = viewer(two());
    const s = channelState(v.layers, { stainOf });
    const solo = setSolo(setMuted(s, 'YO slab (2 strips, stitched)', true), 'NN slab (2 strips, stitched)');
    v.apply(s, solo);
    const back = channelState(v.layers, { stainOf, memory: { solo: solo.solo, visible: {} } });
    expect(back.solo).toBe('NN slab (2 strips, stitched)');
    expect(back.channels.map((c) => c.visible)).toEqual([true, true]);
  });
  it('asChannelLayer: a channel layer keeps its LUT and opacity, a bad color becomes white, no stain keeps the name', () => {
    const fire = { ...nnLayer(), name: 'slab (2 strips, stitched)', shaderControls: { fire: true, lo: 3 }, opacity: 0.6 };
    const l = asChannelLayer(fire, '', 'not a color');
    expect(l).toMatchObject({ name: 'slab (2 strips, stitched)', opacity: 0.6, blend: 'additive' });
    expect(l.shaderControls).toMatchObject({ color: '#ffffff', fire: true, lo: 3 });
    expect(asChannelLayer(fire, 'NN', '#0f0')).toMatchObject({
      name: 'NN slab (2 strips, stitched)',
      shaderControls: { color: '#00ff00' },
    });
  });
  it('links: plain and custom kinds are kept, overlays must be a list of named, distinct layers', () => {
    const p = parseChannelState({
      v: 1,
      blend: 'additive',
      solo: 'b',
      preset: 'fire',
      channels: [
        { layer: 'a', kind: 'plain', stain: 'YO' },
        { layer: 'b', kind: 'custom', stain: 'x'.repeat(41) },
      ],
      overlays: [null, { layer: 'o' }, { layer: 'o', visible: false }, { layer: 7 }],
    })!;
    expect(p.channels.map((c) => [c.layer, c.kind, c.stain])).toEqual([
      ['a', 'plain', 'YO'],
      ['b', 'custom', ''],
    ]);
    expect(p).toMatchObject({ blend: 'additive', solo: 'b' });
    expect(p.overlays).toEqual([{ layer: 'o', visible: true, opacity: 0.5 }]);
    expect(parseChannelState({ v: 1, channels: [], overlays: { layer: 'o' } })!.overlays).toEqual([]);
    expect(parseChannelState('{"v":1,"channels":[]}')).toBeNull();
    const many = Array.from({ length: 20 }, (_, i) => ({ layer: `c${i}` }));
    expect(parseChannelState({ v: 1, channels: many })!.channels).toHaveLength(16);
  });
  it('acquisitions: stains outside the order come last, by name; at most 16 channel stains from a link', () => {
    const row = (stain: string, chunk = 1): AssetRow => ({
      zarr: `${stain}-${chunk}`,
      sub: 'MITU01',
      session: 's1',
      sample: '90',
      stain,
      chunk,
    });
    const got = acquisitionStains(
      [row('NN'), row('CR'), row('LEC'), row('AB'), row('YO')],
      { sub: 'MITU01', sample: '90', session: 's1' },
      'LEC',
      ['YO', 'NN'],
    );
    expect(got.map((g) => g.stain)).toEqual(['LEC', 'YO', 'NN', 'AB', 'CR']);
    expect(acquisitionStains([row('NN')], { sub: 'MITU02', sample: '90', session: 's1' }, 'NN')).toEqual([]);
    const known = Array.from({ length: 20 }, (_, i) => `S${i}`);
    expect(parseStainList(known.join('+'), known)).toEqual(known.slice(0, 16));
    expect(parseStainList(' NN  YO ', ['YO', 'NN'])).toEqual(['NN', 'YO']);
  });
  it('automatic window: values that are not numbers are outside the data', () => {
    const v = new Float32Array(4000);
    for (let i = 0; i < v.length; i++) v[i] = 5 + (4 * i) / v.length;
    const withNaN = Float32Array.from([...v, ...new Float32Array(4000).fill(Number.NaN)]);
    expect(autoWindow(withNaN)).toEqual(autoWindow(v));
    expect(autoWindow(new Float32Array(4000).fill(1))).toBeNull(); // counts under 10
  });
});

describe('the range of a stain where several are combined (issue #306)', () => {
  it('spans the tissue, not the dark around it', () => {
    const v = Float32Array.from({ length: 4000 }, (_, i) => (i < 2000 ? 3 + (i % 10) / 20 : 6 + (i % 200) / 200));
    const w = tissueWindow(v)!;
    expect(w.lo).toBeCloseTo(6.25, 1);
    expect(w.hi).toBeCloseTo(7, 1);
    expect(w.gamma).toBe(1);
  });
  it('leaves out what has no tissue', () => {
    expect(tissueWindow(new Float32Array(5000))).toBeNull();
    expect(tissueWindow([])).toBeNull();
  });
});
