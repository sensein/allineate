import { describe, expect, it } from 'vitest';
import {
  axisIndex,
  imageSource,
  inViewerSpace,
  isHwLayer,
  layerSourceUrl,
  markPart,
  patchLayerSpec,
  removeLayers,
  replaceLayers,
  restampSegSources,
  segLayer,
  sourceUrls,
  upsertLayer,
  viewKey,
  withExposure,
  type LayerSpec,
  type ViewState,
} from '../src/index.js';

const Z1 = '0b4c1d8a-1111-4222-8333-944455556666';
const Z2 = '1c5d2e9b-aaaa-4bbb-8ccc-dddeeeefff00';
const image: LayerSpec = {
  type: 'image',
  name: 'strip',
  source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${Z1}/`,
  shader: '#uicontrol float lo slider\nvoid main(){}',
};
const det: LayerSpec = { type: 'annotation', name: 'allineate detections', annotations: [] };
const mine: LayerSpec = { type: 'annotation', name: 'my notes', annotations: [] };

describe('view state', () => {
  it('finds x, y, z in either dimension order', () => {
    expect(axisIndex({ t: [1, 's'], z: [1, 'm'], y: [1, 'm'], x: [1, 'm'] })).toEqual({ x: 3, y: 2, z: 1 });
    expect(axisIndex({ x: [1, 'm'], y: [1, 'm'], z: [1, 'm'] })).toEqual({ x: 0, y: 1, z: 2 });
    expect(axisIndex(undefined)).toEqual({ x: -1, y: -1, z: -1 });
  });
  it('view key ignores the app result layers and changes with position, zoom, layout and the other layers', () => {
    const s: ViewState = { position: [1, 2, 3], crossSectionScale: 2, layout: 'xy', layers: [image, det] };
    const k = viewKey(s, isHwLayer);
    expect(viewKey({ ...s, layers: [image] }, isHwLayer)).toBe(k);
    expect(viewKey({ ...s, layers: [image, mine] }, isHwLayer)).not.toBe(k);
    expect(viewKey({ ...s, position: [1, 2, 4] }, isHwLayer)).not.toBe(k);
    expect(viewKey({ ...s, crossSectionScale: 3 }, isHwLayer)).not.toBe(k);
    expect(viewKey({ ...s, layout: '4panel' }, isHwLayer)).not.toBe(k);
  });
});

describe('layer list edits', () => {
  it('replace drops the selected layers, keeps order, appends and never mutates the input', () => {
    const cur = [image, det, mine];
    const frozen = JSON.stringify(cur);
    const out = replaceLayers(cur, (l) => isHwLayer(l.name), [{ type: 'segmentation', name: 'allineate cells' }]);
    expect(out.map((l) => l.name)).toEqual(['strip', 'my notes', 'allineate cells']);
    expect(JSON.stringify(cur)).toBe(frozen);
  });
  it('an old link: `hwseg ...` result layers are still the app layers, and a new run replaces them with `allineate ...`', () => {
    const old: LayerSpec = { type: 'segmentation', name: 'hwseg tissue / white-matter segmentation' };
    expect(isHwLayer(old.name)).toBe(true);
    expect(isHwLayer('hwseg detections')).toBe(true);
    expect(isHwLayer('hwsegment notes')).toBe(false);
    expect(isHwLayer('my allineate notes')).toBe(false);
    const s: ViewState = { position: [1, 2, 3], crossSectionScale: 2, layout: 'xy', layers: [image, old, mine] };
    expect(viewKey(s, isHwLayer)).toBe(viewKey({ ...s, layers: [image, mine] }, isHwLayer));
    const out = replaceLayers(s.layers!, (l) => isHwLayer(l.name), [
      { type: 'segmentation', name: 'allineate tissue / white-matter segmentation' },
    ]);
    expect(out.map((l) => l.name)).toEqual(['strip', 'my notes', 'allineate tissue / white-matter segmentation']);
  });
  it('the name of a result that covers only part of the view says so, once, and stops saying it when a run covered all (#421)', () => {
    const cells: LayerSpec = { type: 'segmentation', name: 'allineate cell segmentation' };
    const marked = markPart([image, cells], (l) => (l === cells ? true : null));
    expect(marked.map((l) => l.name)).toEqual(['strip', 'allineate cell segmentation (part of the view)']);
    expect(marked[0]).toBe(image);
    expect(isHwLayer(marked[1]!.name)).toBe(true);
    expect(markPart(marked, (l) => l.type === 'segmentation')).toEqual([image, marked[1]]);
    expect(markPart(marked, () => null)).toEqual(marked);
    expect(markPart(marked, () => false)).toEqual([image, cells]);
  });
  it('upsert replaces a layer of the same name and puts it last; remove by name or predicate', () => {
    const out = upsertLayer([image, mine, det], { ...mine, annotationColor: '#fff' });
    expect(out.map((l) => l.name)).toEqual(['strip', 'allineate detections', 'my notes']);
    expect(out[2]!.annotationColor).toBe('#fff');
    expect(removeLayers(out, 'my notes').map((l) => l.name)).toEqual(['strip', 'allineate detections']);
    expect(removeLayers(out, (l) => l.type === 'annotation').map((l) => l.name)).toEqual(['strip']);
  });
  it('exposure goes on the first image layer, only when its shader has our sliders', () => {
    const rec = { lo: 4.12345, hi: 8.98765, gamma: 0.7777 };
    const out = withExposure([image, { ...image, name: 'second' }], rec);
    expect(out[0]!.shaderControls).toEqual({ lo: 4.12, hi: 8.99, gamma: 0.78 });
    expect(out[1]!.shaderControls).toBeUndefined();
    expect(withExposure([{ ...image, shader: 'void main(){}' }], rec)[0]!.shaderControls).toBeUndefined();
    expect(withExposure([image], null)).toEqual([image]);
    expect(image.shaderControls).toBeUndefined();
  });
  it('segmentation layer defaults', () => {
    expect(segLayer('allineate x', 'precomputed://u', 0.4, { segmentColors: { 1: '#fff' } })).toEqual({
      type: 'segmentation',
      name: 'allineate x',
      source: 'precomputed://u',
      selectedAlpha: 0.4,
      notSelectedAlpha: 0,
      tab: 'rendering',
      segmentColors: { 1: '#fff' },
    });
  });
  it('source URLs of string, object and multi-source layers', () => {
    expect(layerSourceUrl(image)).toMatch(/^zarr:/);
    expect(layerSourceUrl({ type: 'annotation', name: 'a', source: { url: 'local://annotations' } })).toBe('local://annotations');
    expect(layerSourceUrl({ type: 'image', name: 'a', source: ['a://1', { url: 'b://2' }] })).toBe('a://1');
    expect(sourceUrls([image, { type: 'image', name: 'm', source: ['a://1', { url: 'b://2' }] }, det])).toEqual([
      image.source,
      'a://1',
      'b://2',
    ]);
  });
  it('restamp gives virtual segmentation sources a new stamp (string and object sources), optionally for one id', () => {
    const a = segLayer('allineate a', 'precomputed://http://h/virtual/seg/AAA', 0.5);
    const b = segLayer('allineate b', { url: 'precomputed://http://h/virtual/seg/BBB.old1' }, 0.5);
    const c = segLayer('other', 'precomputed://http://h/elsewhere/CCC', 0.5);
    const { layers, n } = restampSegSources([image, a, b, c], 'k2');
    expect(n).toBe(2);
    expect(layerSourceUrl(layers[1]!)).toBe('precomputed://http://h/virtual/seg/AAA.k2');
    expect(layerSourceUrl(layers[2]!)).toBe('precomputed://http://h/virtual/seg/BBB.k2');
    expect(layers[3]).toBe(c);
    const one = restampSegSources([a, b], 'k3', 'BBB');
    expect(one.n).toBe(1);
    expect(one.layers[0]).toBe(a);
    const multi: LayerSpec = {
      type: 'segmentation',
      name: 'two sources',
      source: ['precomputed://http://h/virtual/seg/CCC.k1', 'precomputed://x'],
    };
    const m = restampSegSources([multi, a], 'k4');
    expect([m.n, m.layers[0]]).toEqual([1, multi]); // left alone, and not counted as restamped
    const T = 'f'.repeat(32); // URLs with a page token (issue #73)
    const t = segLayer('hwseg t', `precomputed://http://h/virtual/${T}/seg/TTT.s1`, 0.5);
    expect(layerSourceUrl(restampSegSources([t], 'k5', 'TTT').layers[0]!)).toBe(`precomputed://http://h/virtual/${T}/seg/TTT.k5`);
  });
});

describe('annotation layers in the viewer space', () => {
  const dims = { x: [2.5e-6, 'm'], y: [3.6e-6, 'm'], z: [2.5e-6, 'm'] } as ViewState['dimensions'];
  it('local annotations without a transform get the viewer dimensions; anything else is left alone', () => {
    expect(inViewerSpace({ type: 'annotation', name: 'a', source: 'local://annotations' }, dims).source).toEqual({
      url: 'local://annotations',
      transform: { outputDimensions: dims },
    });
    const own = { type: 'annotation', name: 'a', source: { url: 'local://annotations', transform: { outputDimensions: { x: [1, 'm'] } } } };
    expect(inViewerSpace(own, dims)).toBe(own);
    expect(inViewerSpace(image, dims)).toBe(image);
    const remote = { type: 'annotation', name: 'r', source: 'precomputed://gs://b/ann' };
    expect(inViewerSpace(remote, dims)).toBe(remote);
    expect(inViewerSpace({ type: 'annotation', name: 'a', source: 'local://annotations' }, undefined).source).toBe('local://annotations');
  });
});

describe('image source of a view', () => {
  it('DANDI zarr ids, deduplicated, from a single or multi-source image layer', () => {
    expect(imageSource([det, image])).toEqual({ ids: [Z1], virtual: false, seams: false });
    const multi = { ...image, source: [Z1, Z2, Z1].map((z) => `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${z}/`) };
    expect(imageSource([multi])).toEqual({ ids: [Z1, Z2], virtual: false, seams: false });
  });
  it('the virtual stitched slab, with and without seam correction; keys in the order the volume ids encode', () => {
    const v = (s: string) => [{ ...image, source: `precomputed://http://h/virtual/slab/${s}` }];
    expect(imageSource(v(`${Z1}+${Z2}`))).toEqual({ ids: [Z1, Z2], virtual: true, seams: false });
    expect(Object.keys(imageSource(v(`${Z1}+${Z2}~s`)))).toEqual(['ids', 'virtual', 'seams']);
    expect(imageSource(v(`${Z1}+${Z2}~s`)).seams).toBe(true);
    const tok = [{ ...image, source: `precomputed://http://h/virtual/${'e'.repeat(32)}/slab/${Z1}+${Z2}~s` }];
    expect(imageSource(tok)).toEqual({ ids: [Z1, Z2], virtual: true, seams: true }); // with a page token (issue #73)
    // a channel added at runtime: a source object with the stitched offset, both URL forms read through the core parser
    const t = {
      matrix: [
        [1, 0, 0, 12],
        [0, 1, 0, -40],
        [0, 0, 1, 0],
      ],
    };
    for (const url of [
      `precomputed://http://h/virtual/${'e'.repeat(32)}/slab/${Z2}+${Z1}`,
      `precomputed://http://h/virtual/slab/${Z2}+${Z1}`,
    ])
      expect(imageSource([{ ...image, source: { url, transform: t } }])).toEqual({ ids: [Z2, Z1], virtual: true, seams: false });
  });
  it('throws a readable error for no image layer or a foreign source', () => {
    expect(() => imageSource([det])).toThrow('no image layer');
    expect(() => imageSource([{ ...image, source: 'precomputed://gs://bucket/x' }])).toThrow('not a DANDI zarr source');
  });
});

describe('layer patches', () => {
  it('patchLayerSpec sets the named properties; visible only appears when false', () => {
    const l = { ...image, visible: false };
    expect(patchLayerSpec(l, { visible: true, opacity: 0.7, blend: 'additive', shaderControls: { lo: 3 } })).toEqual({
      ...image,
      opacity: 0.7,
      blend: 'additive',
      shaderControls: { lo: 3 },
    });
    expect(patchLayerSpec(image, { visible: false, selectedAlpha: 0.2 })).toEqual({ ...image, visible: false, selectedAlpha: 0.2 });
    expect(patchLayerSpec(image, {})).toEqual(image);
  });
});
