// Views side by side in one Neuroglancer viewer (issue #280).
import { describe, expect, it } from 'vitest';
import { cameraOf, imageReady, lookFrom, refillGroups, viewsLayout, type NavigationLike } from '../src/panels.js';
import { isValidLayout } from '../src/layout.js';

const nav = (p: number[], names = ['x', 'y', 'z']) => {
  const set: string[] = [];
  const n = {
    pose: {
      orientation: {
        orientation: [0, 0, 0, 1],
        restoreState: (q: number[]) => void (set.push('turn'), (n.pose.orientation.orientation = q)),
      },
    },
    zoomFactor: {
      z: 1,
      get value() {
        return this.z;
      },
      set value(v) {
        set.push('zoom');
        this.z = v;
      },
    },
    position: {
      p,
      coordinateSpace: { value: { names } },
      get value() {
        return this.p;
      },
      set value(v) {
        set.push('place');
        this.p = Array.from(v);
      },
    },
  };
  return { set, n: n as unknown as NavigationLike };
};

describe('panels', () => {
  it('sets only what changed, and takes a turned-round quaternion for the same turn', () => {
    const { n, set } = nav([1, 2, 3.5]);
    lookFrom(n, { position: [1, 2, 3.5], orientation: [0, 0, 0, -1], zoom: 1 });
    expect(set).toEqual([]);
    lookFrom(n, { position: [1, 2, 4.5], orientation: [0, 0, 1, 0], zoom: 2 });
    expect(set).toEqual(['turn', 'zoom', 'place']);
    expect(cameraOf(n)).toEqual({ position: [1, 2, 4.5], orientation: [0, 0, 1, 0], zoom: 2 });
  });
  it('has no place while the axes are being built again', () => {
    expect(cameraOf(nav([1, 2, 3], []).n)).toBeNull();
    expect(cameraOf(nav([]).n)).toBeNull();
  });
  it('gives the groups the new layers, also when they have the names of the ones before', () => {
    const layer = (name: string) => ({ name });
    const list = [layer('image'), layer('trace')];
    const group = (managedLayers: { name: string }[]) => {
      const g = { layerManager: { managedLayers }, got: null as null | string[], restoreState: (n: string[]) => void (g.got = n) };
      return g;
    };
    const [old, same, less] = [group([layer('image'), layer('trace')]), group([...list]), group([list[0]!])];
    refillGroups({ subsets: new Set([old, same, less]) }, list);
    expect([old.got, same.got, less.got]).toEqual([['image', 'trace'], null, ['image', 'trace']]);
    refillGroups({}, list);
  });
  it('waits for the image alone: labels that are still coming do not hold up a flip', () => {
    const [image, labels] = [{ visibleSources: [{ done: true }] }, { visibleSources: [{ done: false }] }];
    const slice = {
      projectionParameters: { value: { logicalWidth: 100, pixelSize: 1 } },
      visibleLayers: new Map<unknown, typeof image>([
        ['image', image],
        ['labels', labels],
      ]),
      isReady() {
        return [...this.visibleLayers.values()].every((l) => l.visibleSources.every((q) => q.done)); // as Neuroglancer asks
      },
    };
    const ready = () => imageReady(slice as unknown as Parameters<typeof imageReady>[0], (l) => l === 'image');
    expect([ready(), slice.isReady(), slice.visibleLayers.size]).toEqual([true, false, 2]);
    image.visibleSources[0]!.done = false;
    expect(ready()).toBe(false);
    image.visibleSources = []; // not taken up yet: it asks for nothing
    expect(ready()).toBe(false);
  });
  it('can wait for a coarse level only: the finer ones may still be on their way', () => {
    const level = (um: number, done: boolean) => ({ effectiveVoxelSize: [um, um, um], done });
    const asks = (levels: ReturnType<typeof level>[], coarse: boolean) => {
      const slice = {
        projectionParameters: { value: { logicalWidth: 1280, pixelSize: 1 } },
        visibleLayers: new Map([['image', { visibleSources: levels }]]),
        isReady() {
          return [...this.visibleLayers.values()].every((l) => l.visibleSources.every((q) => q.done));
        },
      };
      const got = imageReady(slice as unknown as Parameters<typeof imageReady>[0], () => true, coarse);
      expect(slice.visibleLayers.get('image')!.visibleSources).toBe(levels);
      return got;
    };
    const levels = [level(1, false), level(8, true), level(64, true)]; // 1280, 160 and 20 voxels over the view
    expect([asks(levels, false), asks(levels, true)]).toEqual([false, true]);
    levels[1]!.done = false; // 20 voxels are too few
    expect(asks(levels, true)).toBe(false);
    expect([asks([level(64, true)], true), asks([level(64, false)], true)]).toEqual([true, false]); // there is no other
  });
  it('asks only when the lists of sources are right: one that is worked out during the question would be lost', () => {
    const [fine, coarse] = [1, 8].map((um) => ({ effectiveVoxelSize: [um, um, um] })) as [object, object];
    const image = { visibleSources: [fine, coarse] };
    let asked = 0;
    const slice = {
      projectionParameters: { value: { logicalWidth: 1280, pixelSize: 1 } },
      visibleLayers: new Map([['image', image]]),
      visibleSourcesStale: false,
      isReady() {
        if (this.visibleSourcesStale) image.visibleSources.splice(0, 9, coarse); // zoomed out: the coarse level is enough
        this.visibleSourcesStale = ++asked === 1; // the first question moved the view
        return true;
      },
    };
    expect(imageReady(slice as unknown as Parameters<typeof imageReady>[0], () => true, true)).toBe(true);
    expect(image.visibleSources).toEqual([coarse]);
  });
  it('keeps what Neuroglancer brings up to date during the question', () => {
    const at = (name: string) => ({ name, effectiveVoxelSize: [1, 1, 1] });
    const record = (name: string) => ({ allSources: name, visibleSources: [at(`${name} fine`), at(`${name} coarse`)] });
    const [image, labels] = [record('old'), record('labels')];
    let asked = 0;
    const slice = {
      projectionParameters: { value: { logicalWidth: 1280, pixelSize: 1 } },
      visibleLayers: new Map([
        ['image', image],
        ['labels', labels],
      ]),
      visibleSourcesStale: false,
      isReady() {
        this.visibleSourcesStale = false;
        if (++asked !== 2) return true;
        const l = this.visibleLayers.get('image')!; // its place changed: new sources, and a layer that came
        l.allSources = 'new';
        l.visibleSources.length = 0;
        l.visibleSources.push(at('new fine'), at('new coarse'));
        this.visibleLayers.set('added', record('added'));
        return true;
      },
    };
    const ready = () => imageReady(slice as unknown as Parameters<typeof imageReady>[0], (l) => l === 'image', true);
    expect(ready()).toBe(false); // the answer was about other sources
    expect(slice.visibleSourcesStale).toBe(true);
    expect(slice.visibleLayers.get('image')).toBe(image);
    expect([image.allSources, image.visibleSources.map((q) => q.name)]).toEqual(['new', ['new fine', 'new coarse']]);
    expect(labels.visibleSources).toHaveLength(2);
    expect([...slice.visibleLayers.keys()]).toEqual(['image', 'labels', 'added']);
    expect(ready()).toBe(true);
  });
  it('lays out one to four views in ways the build restores', () => {
    expect(viewsLayout(1, ['image'])).toBe('xy');
    for (const n of [2, 3, 4]) expect(isValidLayout(viewsLayout(n, ['image'], n === 3))).toBe(true);
    expect((viewsLayout(4, ['a']) as { children: { children: unknown[] }[] }).children.map((c) => c.children.length)).toEqual([2, 2]);
  });
});
