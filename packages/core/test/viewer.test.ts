// The viewer adapter against a fake Neuroglancer viewer that reproduces the parts that matter: the two-pass layer-list
// restore (create + add every layer, then initialize them) and the hover state that reads every layer's selection state
// whenever the mouse is active (LayerSelectedValues.update in neuroglancer/src/layer/index.ts).
import fs from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cloneState,
  createViewerCore,
  ensureSelectionStates,
  guardStateRestore,
  ngStateVirtual,
  permuteSpace,
  restampSegSources,
  segLayer,
  type LayerSpec,
  type ManagedLayerLike,
  type ViewState,
} from '../src/index.js';

class Signal {
  private readonly handlers = new Set<() => void>();
  add(cb: () => void) {
    this.handlers.add(cb);
    return () => this.handlers.delete(cb);
  }
  dispatch() {
    for (const h of [...this.handlers]) h();
  }
}

interface FakeLayer {
  selectionState?: Record<string, unknown>;
  initializeSelectionState(s: Record<string, unknown>): void;
  displayState: { selectedAlpha?: { value: number } };
  opacity?: { value: number };
}

function fakeViewer(initial: ViewState) {
  const st = cloneState(initial);
  const changed = new Signal();
  const layersChanged = new Signal();
  const managed: (ManagedLayerLike & { layer: FakeLayer; spec: LayerSpec })[] = [];
  const errors: string[] = [];
  const mouse = {
    active: false,
    position: [0, 0, 0] as number[],
    setActive(v: boolean) {
      this.active = v;
      hover();
    },
  };
  // what Neuroglancer does on a layer-list or mouse change while the mouse is active: reset every layer's selection state
  function hover() {
    if (!mouse.active) return;
    for (const ml of managed) {
      try {
        const s = ml.layer.selectionState as Record<string, unknown>;
        s.localPositionValid = false;
        s.generation = 1;
      } catch (e) {
        errors.push((e as Error).message);
        throw e;
      }
    }
  }
  layersChanged.add(hover); // registered at viewer construction, before anything the core adds
  // image layers carry the display trackables patchLayer edits in place; their values show in toJSON like Neuroglancer's
  const make = (spec: LayerSpec) => {
    const ml = {
      name: spec.name,
      spec,
      visible: spec.visible !== false,
      setVisible(v: boolean) {
        ml.visible = v;
        if (v) delete ml.spec.visible;
        else ml.spec.visible = false;
      },
      layer: {
        initializeSelectionState: (s: Record<string, unknown>) => void (s.generation = -1),
        displayState: spec.type === 'segmentation' ? { selectedAlpha: { value: 0.5 } } : {},
        ...(spec.type === 'image'
          ? {
              opacity: {
                set value(v: number) {
                  ml.spec.opacity = v;
                },
                get value() {
                  return Number(ml.spec.opacity ?? 0.5);
                },
              },
              blendMode: { restoreState: (x: unknown) => void (ml.spec.blend = x) },
              fragmentMain: {
                set value(v: string) {
                  ml.spec.shader = v;
                },
                get value() {
                  return String(ml.spec.shader ?? '');
                },
              },
              shaderControlState: { restoreState: (x: unknown) => void (ml.spec.shaderControls = x as Record<string, unknown>) },
            }
          : {}),
      } as FakeLayer,
    };
    return ml;
  };
  const viewer = {
    state: {
      toJSON: () => ({ ...cloneState(st), layers: managed.map((m) => cloneState(m.spec)) }),
      changed,
      restoreState: vi.fn(),
      reset: vi.fn(),
    },
    layerSpecification: {
      restoreState: vi.fn((specs: LayerSpec[]) => {
        managed.length = 0;
        layersChanged.dispatch();
        const added = specs.map(make);
        for (const ml of added) {
          managed.push(ml); // pass 1: added without a selection state
          layersChanged.dispatch();
        }
        for (const ml of added) {
          ml.layer.selectionState = {}; // pass 2: initializationDone()
          ml.layer.initializeSelectionState(ml.layer.selectionState);
        }
        changed.dispatch();
      }),
    },
    layerManager: { managedLayers: managed, layersChanged },
    mouseState: mouse,
    display: {
      panels: [{ element: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 600 }), dispatchEvent: vi.fn() } }],
    },
  };
  return {
    viewer,
    st,
    errors,
    mouse,
    move(pos: number[]) {
      st.position = pos;
      changed.dispatch();
    },
  };
}

const sp = [3.625, 2.56, 2.56];
const initial = () => ngStateVirtual(['a', 'b'], { sp }, { cx: 5000, cy: 4000, z: 30, p: 12 }, false, 'http://h/');

describe('layer list: never resets the view, survives an active mouse', () => {
  it('a raw layer-list restore with the mouse active hits the hover error (what the core prevents)', () => {
    const f = fakeViewer(initial());
    f.viewer.layerSpecification.restoreState(initial().layers);
    f.mouse.active = true;
    expect(() =>
      f.viewer.layerSpecification.restoreState([...initial().layers, segLayer('allineate s', 'precomputed://x', 0.5)]),
    ).toThrow();
    expect(f.errors[0]).toMatch(/undefined/);
  });
  it('setLayers deactivates the mouse for the restore and only restores the layer list', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    core.setLayers(initial().layers);
    const before = core.state();
    for (let i = 0; i < 20; i++) {
      f.mouse.active = true; // the person keeps hovering between writes
      core.addLayer(segLayer(`allineate s${i % 3}`, `precomputed://http://h/virtual/seg/X${i}`, 0.5));
      core.addLayer({ type: 'annotation', name: 'allineate detections', annotations: [] });
      if (i % 4 === 3) expect(core.removeLayer('allineate detections')).toBe(1);
    }
    expect(f.errors).toEqual([]);
    expect(f.viewer.state.restoreState).not.toHaveBeenCalled();
    expect(f.viewer.state.reset).not.toHaveBeenCalled();
    const after = core.state();
    for (const k of ['position', 'crossSectionScale', 'layout', 'displayDimensions', 'dimensions'] as const)
      expect(after[k]).toEqual(before[k]);
    expect(core.layers().map((l) => l.name)).toEqual(['slab (2 strips, stitched)', 'allineate s2', 'allineate s0', 'allineate s1']);
  });
  it('layer source URLs are read once per state change (they are asked per chunk request)', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    core.setLayers(initial().layers);
    const toJSON = vi.spyOn(f.viewer.state, 'toJSON');
    const urls = core.layerSourceUrls();
    expect(urls).toEqual(['precomputed://http://h/virtual/slab/a+b']);
    urls.push('changed by the caller');
    expect(core.layerSourceUrls()).toHaveLength(1);
    expect(toJSON).toHaveBeenCalledTimes(1);
    core.addLayer(segLayer('allineate s', 'precomputed://http://h/virtual/seg/X.k1', 0.5));
    expect(core.layerSourceUrls()).toContain('precomputed://http://h/virtual/seg/X.k1');
    f.viewer.layerSpecification.restoreState(initial().layers); // a change made in Neuroglancer itself
    expect(core.layerSourceUrls()).toHaveLength(1);
  });
  it('function form gets a copy (in-place edits are fine) and an unchanged list is not restored', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    core.setLayers(initial().layers);
    const n = f.viewer.layerSpecification.restoreState.mock.calls.length;
    expect(core.setLayers((cur) => cur)).toBe(false);
    expect(
      core.setLayers((cur) => {
        cur[0]!.shaderControls = { lo: 1 };
      }),
    ).toBe(true);
    expect(f.viewer.layerSpecification.restoreState.mock.calls.length).toBe(n + 1);
    expect(core.layers()[0]!.shaderControls).toEqual({ lo: 1 });
  });
  it('a new local annotation layer gets the viewer dimensions; existing layers are kept as they are', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    core.setLayers([...initial().layers, { type: 'annotation', name: 'mine', source: 'local://annotations' }]);
    expect(core.layers()[1]!.source).toEqual({ url: 'local://annotations', transform: { outputDimensions: initial().dimensions } });
    f.viewer.layerManager.managedLayers[1]!.spec.source = 'local://annotations'; // the person's own layer, as Neuroglancer has it
    core.addLayer({ type: 'annotation', name: 'allineate x', source: { url: 'local://annotations' } });
    expect(core.layers().map((l) => l.source)).toEqual([
      initial().layers[0]!.source,
      'local://annotations',
      { url: 'local://annotations', transform: { outputDimensions: initial().dimensions } },
    ]);
  });
  it("puts the view's display dimensions back once the coordinate space has them again (zarr strips: t, z, y, x)", () => {
    const zarr: ViewState = {
      ...initial(),
      dimensions: { t: [1, ''], z: [2.5e-6, 'm'], y: [3.6e-6, 'm'], x: [2.5e-6, 'm'] },
      displayDimensions: ['x', 'y', 'z'],
      position: [0, 10, 20, 30],
    };
    const f = fakeViewer(zarr);
    const cs = { value: { names: ['t', 'z', 'y', 'x'] as string[] }, changed: new Signal() };
    const pd = { restoreState: vi.fn((dd: string[]) => void (f.st.displayDimensions = dd)) };
    const restore = f.viewer.layerSpecification.restoreState.getMockImplementation()!;
    f.viewer.layerSpecification.restoreState.mockImplementation((specs: LayerSpec[]) => {
      cs.value.names = []; // Neuroglancer: the global coordinate space is empty while layers are re-created ...
      f.st.displayDimensions = ['t', 'z', 'y']; // ... and the display dimensions fall back to the first three
      restore(specs);
    });
    const core = createViewerCore({ ...f.viewer, coordinateSpace: cs, navigationState: { pose: { displayDimensions: pd } } });
    core.addLayer({ type: 'annotation', name: 'allineate a', source: 'local://annotations' });
    expect(core.state().displayDimensions).toEqual(['t', 'z', 'y']);
    cs.value.names = ['t', 'z', 'y', 'x'];
    cs.changed.dispatch();
    expect(core.state().displayDimensions).toEqual(['x', 'y', 'z']);
    expect(pd.restoreState).toHaveBeenCalledTimes(1);
    cs.changed.dispatch(); // the watch ended
    expect(pd.restoreState).toHaveBeenCalledTimes(1);
  });
  it('live position, dimension names, display dimensions and the 2-D panel under a pointer (for tracing)', () => {
    const f = fakeViewer(initial());
    const target = { id: 'canvas' };
    const pp = {
      logicalWidth: 400,
      logicalHeight: 300,
      invViewMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1],
      viewportNormalInGlobalCoordinates: [0, 0, 1],
    };
    const el = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }), contains: (t: unknown) => t === target };
    const v = {
      ...f.viewer,
      display: {
        panels: [
          { element: { getBoundingClientRect: el.getBoundingClientRect } },
          { element: el, sliceView: { projectionParameters: { value: pp } } },
        ],
      },
      coordinateSpace: { value: { names: ['x', 'y', 'z'] }, changed: new Signal() },
      navigationState: {
        position: { value: new Float32Array([1.5, 2.5, 3.5]) },
        pose: { displayDimensions: { restoreState: vi.fn(), value: { displayDimensionIndices: new Int32Array([0, 1, 2]) } } },
      },
    };
    const core = createViewerCore(v);
    expect(core.position()).toEqual([1.5, 2.5, 3.5]);
    expect(core.dimensionNames()).toEqual(['x', 'y', 'z']);
    expect(core.displayDimensionIndices()).toEqual([0, 1, 2]);
    // moveTo sets the named dimensions only (regions list, issue #149), and refuses an unknown name or a non-finite value
    expect(core.moveTo({ z: 9, x: 4 })).toBe(true);
    expect(core.position()).toEqual([4, 2.5, 9]);
    expect(core.moveTo({ w: 1 })).toBe(false);
    expect(core.moveTo({ y: NaN })).toBe(false);
    expect(core.position()).toEqual([4, 2.5, 9]);
    expect(core.slicePanelAt({ id: 'elsewhere' })).toBeNull();
    const p = core.slicePanelAt(target)!;
    expect(p.element).toBe(el);
    pp.logicalWidth = 800; // read at call time
    expect(p.projection()).toEqual({ logicalWidth: 800, logicalHeight: 300, invViewMatrix: pp.invViewMatrix, viewportNormal: [0, 0, 1] });
    // without those parts of the viewer: the state's position, and nothing else
    const bare = createViewerCore(f.viewer);
    expect(bare.position()).toEqual(initial().position);
    expect([bare.dimensionNames(), bare.displayDimensionIndices(), bare.slicePanelAt(target)]).toEqual([[], [], null]);
  });
  it('gives layers without a selection state an initial one', () => {
    const ml = [
      { name: 'a', layer: { initializeSelectionState: (s: Record<string, unknown>) => void (s.generation = -1) } as FakeLayer },
      { name: 'b', layer: null },
    ];
    expect(ensureSelectionStates(ml)).toBe(1);
    expect(ml[0]!.layer!.selectionState).toEqual({ generation: -1 });
    expect(ensureSelectionStates(ml)).toBe(0);
  });
  it('patchLayer edits the live layer: no layer-list restore, the view untouched', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    core.setLayers([...initial().layers, segLayer('allineate a', 'precomputed://a', 0.5)]);
    const restores = f.viewer.layerSpecification.restoreState.mock.calls.length;
    const name = initial().layers[0]!.name;
    const before = f.viewer.layerManager.managedLayers[0];
    const r = core.patchLayer(name, { opacity: 1.5, blend: 'additive', shader: 'S', shaderControls: { lo: 2 }, visible: false });
    expect(r).toBe('live');
    expect(core.patchLayer('allineate a', { selectedAlpha: 0.25, visible: false })).toBe('live');
    expect(f.viewer.layerSpecification.restoreState.mock.calls.length).toBe(restores);
    expect(f.viewer.layerManager.managedLayers[0]).toBe(before);
    expect(core.layers()[0]).toMatchObject({ name, opacity: 1, blend: 'additive', shader: 'S', shaderControls: { lo: 2 }, visible: false });
    expect((f.viewer.layerManager.managedLayers[1]!.layer as FakeLayer).displayState.selectedAlpha!.value).toBe(0.25);
    expect(core.patchLayer('no such layer', { visible: false })).toBe('none');
  });
  it('patchLayer leaves what already matches: the same shader is not recompiled, the same visibility not toggled', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    core.setLayers([...initial().layers]);
    const name = initial().layers[0]!.name;
    expect(core.patchLayer(name, { shader: 'S', visible: false })).toBe('live');
    const ml = f.viewer.layerManager.managedLayers[0]!;
    const setVisible = vi.spyOn(ml, 'setVisible');
    const fm = (ml.layer as unknown as { fragmentMain: { value: string } }).fragmentMain;
    const writes: string[] = [];
    Object.defineProperty(fm, 'value', {
      get: () => 'S',
      set: (v: string) => void writes.push(v),
    });
    // Neuroglancer recompiles on every fragmentMain write and resets the controls the patch sets right after
    expect(core.patchLayer(name, { shader: 'S', shaderControls: { lo: 3 }, visible: false })).toBe('live');
    expect(writes).toEqual([]);
    expect(setVisible).not.toHaveBeenCalled();
    expect(core.patchLayer(name, { opacity: 0.25 })).toBe('live');
    expect(setVisible).not.toHaveBeenCalled();
    expect(core.patchLayer(name, { shader: 'T', visible: true })).toBe('live');
    expect(writes).toEqual(['T']);
    expect(setVisible).toHaveBeenCalledWith(true);
  });
  it('patchLayer falls back to a layer-list rebuild when the live layer lacks a property', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    core.setLayers([...initial().layers, { type: 'annotation', name: 'notes', source: 'local://annotations', annotations: [] }]);
    const restores = f.viewer.layerSpecification.restoreState.mock.calls.length;
    expect(core.patchLayer('notes', { opacity: 0.3 })).toBe('rebuilt');
    expect(f.viewer.layerSpecification.restoreState.mock.calls.length).toBe(restores + 1);
    expect(core.layers()[1]).toMatchObject({ name: 'notes', opacity: 0.3 });
  });
  it('segment opacity goes to every segmentation layer', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    core.setLayers([...initial().layers, segLayer('allineate a', 'precomputed://a', 0.5), segLayer('allineate b', 'precomputed://b', 0.5)]);
    expect(core.setSelectedAlpha(1.7)).toBe(2);
    expect(f.viewer.layerManager.managedLayers.map((m) => (m.layer as FakeLayer).displayState.selectedAlpha?.value)).toEqual([
      undefined,
      1,
      1,
    ]);
  });
});

describe('field of view', () => {
  it('comes from the state and the first wide panel', async () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    const fov = await core.getFov();
    expect(fov.w).toBe(800);
    expect(fov.br[0]! - fov.tl[0]!).toBeCloseTo((12 / 2.56) * 800, 9);
    expect(f.viewer.display.panels[0]!.element.dispatchEvent).not.toHaveBeenCalled();
  });
  it('falls back to hover probes when the x-y plane is not the displayed one, then quiets the mouse', async () => {
    const f = fakeViewer({ ...initial(), displayDimensions: ['x', 'z', 'y'] });
    const core = createViewerCore(f.viewer);
    vi.stubGlobal(
      'MouseEvent',
      class {
        constructor(
          readonly type: string,
          readonly init: { clientX: number; clientY: number },
        ) {}
      },
    );
    f.viewer.display.panels[0]!.element.dispatchEvent.mockImplementation((ev: { init: { clientX: number; clientY: number } }) => {
      f.mouse.active = true;
      f.mouse.position = [ev.init.clientX, ev.init.clientY, 7];
      return true;
    });
    const fov = await core.getFov();
    vi.unstubAllGlobals();
    expect(fov.tl[0]).toBeCloseTo(10, 6);
    expect(fov.br[1]).toBeCloseTo(620, 6);
    expect(f.mouse.active).toBe(false);
  });
  it('throws without a usable panel', async () => {
    const f = fakeViewer(initial());
    f.viewer.display.panels = [];
    await expect(createViewerCore(f.viewer).getFov()).rejects.toThrow('no cross-section panel');
  });
});

describe('view settled', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('fires once after the view stops moving; result-layer writes do not count', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    core.setLayers(initial().layers);
    const cb = vi.fn();
    const onChange = vi.fn();
    core.onViewSettled(cb, { delayMs: 600, onChange });
    for (let i = 0; i < 5; i++) {
      f.move([5000 + i, 4000, 30]);
      vi.advanceTimersByTime(200);
    }
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0]![0].position).toEqual([5004, 4000, 30]);
    expect(onChange).toHaveBeenCalledTimes(5);
    core.addLayer(segLayer('allineate r', 'precomputed://r', 0.5));
    vi.advanceTimersByTime(2000);
    expect(cb).toHaveBeenCalledTimes(1);
    core.addLayer({ type: 'annotation', name: 'my notes' }); // the person's own layers do count
    vi.advanceTimersByTime(700);
    expect(cb).toHaveBeenCalledTimes(2);
  });
  it('enabled gate, rebase and dispose', () => {
    const f = fakeViewer(initial());
    const core = createViewerCore(f.viewer);
    let on = false;
    const cb = vi.fn();
    const h = core.onViewSettled(cb, { delayMs: 100, enabled: () => on });
    f.move([1, 2, 3]);
    vi.advanceTimersByTime(500);
    expect(cb).not.toHaveBeenCalled();
    on = true;
    h.rebase();
    f.viewer.state.changed.dispatch(); // nothing moved since the rebase
    vi.advanceTimersByTime(500);
    expect(cb).not.toHaveBeenCalled();
    f.move([1, 2, 4]);
    h.dispose();
    vi.advanceTimersByTime(500);
    expect(cb).not.toHaveBeenCalled();
  });
});

// A layer-list restore empties Neuroglancer's global coordinate space; it comes back in the layers' order (x, y, z) with the
// position kept by index and the default display dimensions. A dimension order the person chose in the position bar must
// survive it, with the position and display dimensions (issue #145: traced shapes follow their axis by name).
describe('layer list: keeps a reordered global coordinate space', () => {
  const space = (names: string[]) => ({
    names,
    rank: names.length,
    ids: names.map((n) => 'id-' + n),
    scales: Float64Array.from(names.map((n) => ({ x: 1, y: 2, z: 3 })[n] ?? 9)),
    units: names.map(() => 'm'),
    timestamps: names.map(() => 0),
    boundingBoxes: [
      {
        box: 'b',
        transform: Float64Array.from([
          ...names.flatMap((_n, i) => names.map((_, r): number => (r === i ? 1 : 0))),
          ...names.map((_, i) => i * 10),
        ]),
      },
    ],
    bounds: {
      lowerBounds: Float64Array.from(names.map((_, i) => -i)),
      upperBounds: Float64Array.from(names.map((_, i) => 100 + i)),
      voxelCenterAtIntegerCoordinates: names.map(() => false),
    },
  });
  it('permuteSpace permutes per-dimension fields, bounding-box rows and bounds, keeping ids', () => {
    const cs = space(['x', 'y', 'z']);
    const p = permuteSpace(cs, [2, 0, 1]);
    expect(p.names).toEqual(['z', 'x', 'y']);
    expect(p.ids).toEqual(['id-z', 'id-x', 'id-y']);
    expect(Array.from(p.scales!)).toEqual([3, 1, 2]);
    expect(Array.from((p.bounds as { upperBounds: Float64Array }).upperBounds)).toEqual([102, 100, 101]);
    // column-major 3 x 4: identity + translation (0, 10, 20) -> rows permuted
    expect(Array.from(p.boundingBoxes![0]!.transform)).toEqual([0, 1, 0, 0, 0, 1, 1, 0, 0, 20, 0, 10]);
  });
  it('setLayers puts back the dimension order, the position and the display dimensions after the rebuild', () => {
    const f = fakeViewer(initial());
    const changed = new Signal();
    const cs = { value: space(['z', 'x', 'y']), changed };
    const pos = { value: Float32Array.from([30, 5000, 4000]) as ArrayLike<number> };
    const dd = {
      names: ['x', 'y', 'z'],
      restoreState: vi.fn((n: string[]) => void (f.st.displayDimensions = n as never)),
      value: { displayDimensionIndices: [1, 2, 0] },
    };
    Object.assign(f.viewer, { coordinateSpace: cs, navigationState: { position: pos, pose: { displayDimensions: dd } } });
    // Neuroglancer's Position follows a permuted space by dimension id (registered before the core's handlers)
    let prev = cs.value;
    changed.add(() => {
      const now = cs.value;
      if (prev.names.length && now.names.length === prev.names.length && now.ids.every((id) => prev.ids.includes(id)))
        pos.value = Float32Array.from(now.ids.map((id) => pos.value[prev.ids.indexOf(id)]!));
      prev = now;
    });
    f.st.dimensions = { z: [3e-6, 'm'], x: [1e-6, 'm'], y: [2e-6, 'm'] };
    f.st.position = [30, 5000, 4000];
    f.st.displayDimensions = ['x', 'y', 'z'];
    // the rebuild: the space empties, then returns in the layers' order, with default display dimensions; the position keeps
    // its values by index
    const dims = f.st.dimensions;
    // (the layers of a restore bind their dimensions once their sources resolve; a newer restore disposes them first)
    const restore = f.viewer.layerSpecification.restoreState.getMockImplementation()!;
    let bind: ReturnType<typeof setTimeout> | undefined;
    f.viewer.layerSpecification.restoreState.mockImplementation((specs: LayerSpec[]) => {
      restore(specs);
      cs.value = space([]);
      f.st.dimensions = {};
      delete f.st.displayDimensions;
      changed.dispatch();
      clearTimeout(bind);
      bind = setTimeout(() => {
        cs.value = space(['x', 'y', 'z']);
        f.st.dimensions = { x: dims!.x!, y: dims!.y!, z: dims!.z! };
        changed.dispatch();
      }, 10);
    });
    vi.useFakeTimers();
    try {
      const core = createViewerCore(f.viewer);
      core.setLayers([...initial().layers, { type: 'annotation', name: 'trace outlines', annotations: [] }]);
      expect(cs.value.names).toEqual([]);
      // a second change before the space is back sees the transient view: the view from before the first one is kept
      core.setLayers([
        ...initial().layers,
        { type: 'annotation', name: 'trace outlines', annotations: [] },
        { type: 'annotation', name: 'b', annotations: [] },
      ]);
      vi.advanceTimersByTime(20);
      expect(f.st.displayDimensions).toEqual(['x', 'y', 'z']);
      expect(cs.value.names).toEqual(['z', 'x', 'y']);
      expect(cs.value.ids).toEqual(['id-z', 'id-x', 'id-y']);
      expect(Array.from(pos.value)).toEqual([30, 5000, 4000]);
      // the watch is over: a later change of the space (e.g. the person reorders again) is left alone
      cs.value = space(['y', 'x', 'z']);
      changed.dispatch();
      expect(cs.value.names).toEqual(['y', 'x', 'z']);
    } finally {
      vi.useRealTimers();
    }
  });

  // A fake viewer whose layer restore empties the space and binds `steps` one after another (names per step, 10 ms apart),
  // as layers whose sources resolve at different times do; the position keeps its values by index.
  function rebuilding(steps: string[][]) {
    const f = fakeViewer(initial());
    const changed = new Signal();
    const cs = { value: space(['z', 'x', 'y']), changed };
    const pos = { value: Float32Array.from([30, 5000, 4000]) as ArrayLike<number> };
    const dd = { names: ['x', 'y', 'z'], restoreState: vi.fn((n: string[]) => void (f.st.displayDimensions = n as never)) };
    Object.assign(f.viewer, { coordinateSpace: cs, navigationState: { position: pos, pose: { displayDimensions: dd } } });
    const unit: Record<string, [number, string]> = { z: [3e-6, 'm'], x: [1e-6, 'm'], y: [2e-6, 'm'], t: [1, 's'] };
    f.st.dimensions = { z: unit.z!, x: unit.x!, y: unit.y! };
    f.st.position = [30, 5000, 4000];
    f.st.displayDimensions = ['x', 'y', 'z'];
    const setSpace = (names: string[]) => {
      // a rebuilt space keeps the position's values by index (padded with 0 for a new dimension)
      cs.value = space(names);
      pos.value = Float32Array.from(names.map((_, i) => [30, 5000, 4000][i] ?? 0));
      f.st.dimensions = Object.fromEntries(names.map((n) => [n, unit[n]!]));
      f.st.position = Array.from(pos.value);
      // Neuroglancer's default display dimensions once the space has any: its first three
      if (names.length) f.st.displayDimensions = names.slice(0, 3) as never;
      else delete f.st.displayDimensions;
      changed.dispatch();
    };
    const restore = f.viewer.layerSpecification.restoreState.getMockImplementation()!;
    // the first restore empties the space; a restore while it is rebuilding keeps the layers it shares with the one before
    // (their sources go on binding), so the space stays half built
    let started = false;
    f.viewer.layerSpecification.restoreState.mockImplementation((specs: LayerSpec[]) => {
      restore(specs);
      if (started) return;
      started = true;
      setSpace([]);
      steps.forEach((names, i) => setTimeout(() => setSpace(names), 10 * (i + 1)));
    });
    const outlines = (n: number) => [
      ...initial().layers,
      ...Array.from({ length: n }, (_, i) => ({ type: 'annotation', name: 'a' + i, annotations: [] }) as LayerSpec),
    ];
    return { f, cs, pos, changed, outlines };
  }

  it('restoreView keeps the order of the axes and the place by name, when the space comes back in the order of the image', () => {
    const { f, cs, pos } = rebuilding([]);
    const st = structuredClone(f.st);
    (f.viewer as unknown as { state: { restoreState: (s: unknown) => void } }).state.restoreState = () => {
      cs.value = space([]);
      cs.changed.dispatch();
      setTimeout(() => {
        cs.value = space(['y', 'x', 'z']);
        cs.changed.dispatch();
      }, 10);
    };
    vi.useFakeTimers();
    try {
      createViewerCore(f.viewer).restoreView(st);
      vi.advanceTimersByTime(20);
      expect(cs.value.names).toEqual(['z', 'x', 'y']);
      expect(Array.from(pos.value)).toEqual([30, 5000, 4000]);
      expect(f.st.displayDimensions).toEqual(['x', 'y', 'z']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('setLayers keeps the first pending view when a second one comes with the space half rebuilt', () => {
    const { f, cs, pos, outlines } = rebuilding([
      ['x', 'y'],
      ['x', 'y', 'z'],
    ]);
    vi.useFakeTimers();
    try {
      const core = createViewerCore(f.viewer);
      core.setLayers(outlines(1));
      vi.advanceTimersByTime(10); // half rebuilt: x, y (position by index: x=30, y=5000)
      expect(cs.value.names).toEqual(['x', 'y']);
      core.setLayers(outlines(2)); // must not capture x, y and the scrambled position as the view to restore
      vi.advanceTimersByTime(30);
      expect(cs.value.names).toEqual(['z', 'x', 'y']);
      expect(Array.from(pos.value)).toEqual([30, 5000, 4000]);
      expect(f.st.displayDimensions).toEqual(['x', 'y', 'z']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('setLayers keeps the order of the shared dimensions when a rebuild adds one', () => {
    const { f, cs, pos, outlines } = rebuilding([['x', 'y', 'z', 't']]);
    vi.useFakeTimers();
    try {
      createViewerCore(f.viewer).setLayers(outlines(1));
      vi.advanceTimersByTime(20);
      expect(cs.value.names).toEqual(['z', 'x', 'y', 't']);
      expect(Array.from(pos.value)).toEqual([30, 5000, 4000, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('setLayers gives up after 30 s on dimensions that never come back, without waiting for another change', () => {
    const { f, cs, pos, changed, outlines } = rebuilding([['y', 'z']]);
    vi.useFakeTimers();
    try {
      createViewerCore(f.viewer).setLayers(outlines(1));
      vi.advanceTimersByTime(20);
      expect(cs.value.names).toEqual(['y', 'z']); // x is gone: still waiting
      vi.advanceTimersByTime(30_000); // no change of the space in between: the timer ends the watch
      expect(cs.value.names).toEqual(['z', 'y']); // the shared dimensions in the person's order, position by name
      expect(Array.from(pos.value)).toEqual([30, 4000]);
      cs.value = space(['y', 'z']);
      changed.dispatch();
      expect(cs.value.names).toEqual(['y', 'z']); // the watch is over
    } finally {
      vi.useRealTimers();
    }
  });

  // Neuroglancer's restore removes the layers one by one and the global space follows the layers left, unless its combiner
  // is retained. Over an emptied space, Position keeps its values only if the first layer to bind back has the same rank;
  // else it takes the centre of the new bounds (Position.handleCoordinateSpaceChanged in src/navigation_state.ts).
  it('setLayers holds the global space for the restore: segmentation layers last (no t) do not re-centre the view', () => {
    const f = fakeViewer(initial());
    const changed = new Signal();
    const cs = { value: space(['t', 'z', 'y', 'x']), changed };
    const pos = { value: Float32Array.from([0, 30, 4000, 5000]) as ArrayLike<number> };
    const dd = { names: ['x', 'y', 'z'], restoreState: vi.fn((n: string[]) => void (f.st.displayDimensions = n as never)) };
    Object.assign(f.viewer, { coordinateSpace: cs, navigationState: { position: pos, pose: { displayDimensions: dd } } });
    let held = 0;
    const retain = vi.fn(() => {
      held++;
      let done = false;
      return () => {
        if (!done) held--;
        done = true;
      };
    });
    Object.assign(f.viewer.layerSpecification, { coordinateSpaceCombiner: { retain } });
    f.st.dimensions = { t: [1, 's'], z: [3e-6, 'm'], y: [2e-6, 'm'], x: [1e-6, 'm'] };
    f.st.position = [0, 30, 4000, 5000];
    f.st.displayDimensions = ['x', 'y', 'z'];
    const setSpace = (names: string[]) => {
      if (held) return; // retained: the space keeps the dimensions it has
      const was = cs.value.names;
      cs.value = space(names);
      if (names.length && was.length) pos.value = Float32Array.from(names.map((n) => pos.value[was.indexOf(n)] ?? 0.5));
      else if (names.length && pos.value.length !== names.length) pos.value = Float32Array.from(names.map(() => 0.5));
      changed.dispatch();
    };
    const restore = f.viewer.layerSpecification.restoreState.getMockImplementation()!;
    let heldDuring = -1;
    f.viewer.layerSpecification.restoreState.mockImplementation((specs: LayerSpec[]) => {
      heldDuring = held;
      setSpace(['z', 'y', 'x']); // the image and annotation layers go first: the segmentation layers left have x, y, z
      setSpace([]);
      restore(specs);
      setTimeout(() => setSpace(['t', 'z', 'y', 'x']), 10); // the annotation layer binds back first, with t, z, y, x
    });
    vi.useFakeTimers();
    try {
      const core = createViewerCore(f.viewer);
      const layers = [...initial().layers, segLayer('py: probe', 'precomputed://http://h/virtual/seg/AAA', 0.5)];
      core.setLayers(layers);
      core.setLayers(restampSegSources(layers, 'k1').layers); // what regenSeg does
      vi.advanceTimersByTime(20);
      expect(cs.value.names).toEqual(['t', 'z', 'y', 'x']);
      expect(Array.from(pos.value)).toEqual([0, 30, 4000, 5000]); // before the hold: [0.5, 0.5, 0.5, 0.5]
      expect(retain).toHaveBeenCalledTimes(2);
      expect([heldDuring, held]).toEqual([1, 0]); // held during each restore, released after it
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('guardStateRestore and the hash gate (issue #69)', () => {
  const fakeState = () => {
    const calls: unknown[] = [];
    return { calls, state: { restoreState: (x: unknown) => void calls.push(x), reset: () => void calls.push('reset') } };
  };
  it('routes every whole-state restore through the check; the returned restore is unchecked', () => {
    const v = fakeState();
    const raw = guardStateRestore(v, (x) => ((x as { bad?: boolean }).bad ? null : { ...(x as object), checked: true }));
    v.state.restoreState({ a: 1 });
    v.state.restoreState({ bad: true });
    raw.restore({ b: 2 });
    raw.reset();
    expect(v.calls).toEqual([{ a: 1, checked: true }, { b: 2 }, 'reset']);
  });
  it('without a check nothing is routed', () => {
    const v = fakeState();
    const before = v.state.restoreState;
    guardStateRestore(v).restore({ c: 3 });
    expect(v.state.restoreState).toBe(before);
    expect(v.calls).toEqual([{ c: 3 }]);
  });
  it('ng-early.js keeps hash changes from Neuroglancer, whose listener comes later, and hands them to the hook', () => {
    type Gate = { hash: string | null; onHash: ((h: string) => void) | null };
    const location = { hash: '', href: 'https://site.example/ng/' };
    // opened without a link (hash-gate.test.ts: with one)
    const win = Object.assign(new EventTarget() as EventTarget & { __hwHashGate?: Gate }, { location, history: { state: null } });
    const src = fs.readFileSync(new URL('../../../packages/app/site/ng-early.js', import.meta.url), 'utf8');
    vm.runInNewContext(src, { window: win, URL, URLSearchParams, location }); // a plain script
    const ng = vi.fn(); // Neuroglancer's listener, added after the gate (window listeners run in the order they were added)
    win.addEventListener('hashchange', ng);
    const gate = win.__hwHashGate!;
    win.location.hash = '#!{"layers":[]}';
    win.dispatchEvent(new Event('hashchange'));
    expect(ng).not.toHaveBeenCalled();
    expect(gate.hash).toBe('#!{"layers":[]}'); // waits for the hook
    const seen: string[] = [];
    gate.onHash = (h) => void seen.push(h);
    win.location.hash = '#!+{"position":[1,2,3]}';
    win.dispatchEvent(new Event('hashchange'));
    expect(seen).toEqual(['#!+{"position":[1,2,3]}']);
    expect(ng).not.toHaveBeenCalled();
  });
});

describe('layers for the views (issue #306)', () => {
  const image = (name: string, extra: Partial<LayerSpec> = {}): LayerSpec => ({
    type: 'image',
    name,
    source: `precomputed://${name}`,
    opacity: 1,
    shaderControls: { lo: 4 },
    ...extra,
  });
  const cells = (name: string): LayerSpec => ({ type: 'segmentation', name, source: `precomputed://${name}` });
  const start = () => {
    const layers = [image('YO'), image('NN', { visible: false }), cells('cells')];
    const f = fakeViewer({ dimensions: {}, position: [0, 0, 0], layers } as unknown as ViewState);
    f.viewer.layerSpecification.restoreState(cloneState(layers));
    const core = createViewerCore(f.viewer as never);
    const before = core.layers();
    core.viewLayers = {
      make: (list) => list.filter((l) => l.type === 'image').map((l) => ({ ...l, name: `view: ${l.name}`, visible: true })),
      groups: (all) => [all.map((l) => l.name)],
    };
    core.refreshViews();
    const inViewer = () => (f.viewer.state.toJSON().layers as LayerSpec[]).map((l) => [l.name, l.visible !== false]);
    return { ...f, core, before, inViewer };
  };

  it('stand in for the images, and nobody else sees them', () => {
    const { core, before, inViewer } = start();
    expect(inViewer()).toEqual([
      ['YO', false],
      ['NN', false],
      ['view: YO', true],
      ['view: NN', true],
      ['cells', true],
    ]);
    expect(core.layers()).toEqual(before);
  });
  it('a layer of the page: over the images, seen by nobody else, its opacity in place, and left out while views are shown', () => {
    const { core, viewer, before, inViewer } = start();
    core.viewLayers = null;
    core.refreshViews();
    const areas = (selectedAlpha: number): LayerSpec => ({ ...cells('areas'), selectedAlpha });
    core.setPageLayer(areas(0.3));
    expect(inViewer().map(([n]) => n)).toEqual(['YO', 'NN', 'areas', 'cells']);
    expect(core.layers()).toEqual(before);
    const n = viewer.layerSpecification.restoreState.mock.calls.length;
    core.setPageLayer(areas(0.3));
    expect(viewer.layerSpecification.restoreState.mock.calls.length).toBe(n);
    core.addLayer(cells('more'));
    expect(inViewer().map(([q]) => q)).toEqual(['YO', 'NN', 'areas', 'cells', 'more']);
    core.setPageLayer(null);
    expect(inViewer().map(([q]) => q)).toEqual(['YO', 'NN', 'cells', 'more']);
  });
  it('are made again with the list, and go with the views', () => {
    const { core, before, inViewer } = start();
    core.addLayer(cells('more'));
    expect(inViewer().map(([n]) => n)).toEqual(['YO', 'NN', 'view: YO', 'view: NN', 'cells', 'more']);
    core.removeLayer('more');
    core.viewLayers = null;
    core.refreshViews();
    expect(inViewer()).toEqual([
      ['YO', true],
      ['NN', false],
      ['cells', true],
    ]);
    expect(core.layers()).toEqual(before);
  });
  it('follow a change of the image without a new layer list, and keep what the person wants to see for later', () => {
    const { core, viewer, inViewer } = start();
    const n = viewer.layerSpecification.restoreState.mock.calls.length;
    core.patchLayer('YO', { shaderControls: { lo: 6 } });
    core.refreshViews();
    const copy = (viewer.state.toJSON().layers as LayerSpec[]).find((l) => l.name === 'view: YO');
    expect(copy?.shaderControls).toEqual({ lo: 6 });
    core.patchLayer('NN', { visible: true });
    core.patchLayer('YO', { visible: false });
    expect(viewer.layerSpecification.restoreState.mock.calls.length).toBe(n);
    const originals = () =>
      inViewer()
        .slice(0, 2)
        .map(([, v]) => v);
    expect(originals()).toEqual([false, false]);
    expect(core.layers().map((l) => l.visible !== false)).toEqual([false, true, true]);
    core.viewLayers = null;
    core.refreshViews();
    expect(originals()).toEqual([false, true]);
  });
  it('hide what no view draws over the images, in place, and give it back', () => {
    const { core, viewer, before, inViewer } = start();
    let none: string[] = [];
    core.viewLayers = { ...core.viewLayers!, hides: () => none };
    const n = viewer.layerSpecification.restoreState.mock.calls.length;
    const cellsShown = () => inViewer().at(-1);
    none = ['cells'];
    core.refreshViews();
    expect([cellsShown(), core.layers()]).toEqual([['cells', false], before]);
    none = [];
    core.refreshViews();
    expect(cellsShown()).toEqual(['cells', true]);
    none = ['cells'];
    core.refreshViews();
    core.patchLayer('cells', { visible: false });
    none = [];
    core.refreshViews();
    expect(cellsShown()).toEqual(['cells', false]);
    expect(viewer.layerSpecification.restoreState.mock.calls.length).toBe(n);
  });
});
