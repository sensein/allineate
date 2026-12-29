// A link or project file names an image and holds a view with layers (issues #247, #269). The two are stored side by side, so they can
// disagree: the image that is named is the one that shows. Pure.
import { zarrIdsOf } from '@allineate/core';

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const layersOf = (s: Obj): Obj[] => (Array.isArray(s.layers) ? s.layers.filter(isObj) : []);
/** which image a source reads: the part of a virtual volume's address after the page token, or the Zarrs of the archive */
const volume = (source: unknown): string | null => {
  const zarrs = zarrIdsOf(source);
  if (zarrs) return `zarr/${zarrs.join('+')}`;
  const url = typeof source === 'string' ? source : isObj(source) ? source.url : null;
  const m = typeof url === 'string' ? /^zarr:\/\/https?:\/\/[^?#]*\/virtual\/(?:[0-9a-f]{32}\/)?(vol\/[^/?#]+)\/?$/.exec(url) : null;
  return m ? m[1]! : null;
};
const AXES = ['x', 'y', 'z'] as const;
const sameAxes = (a: unknown, b: unknown): boolean =>
  isObj(a) &&
  isObj(b) &&
  AXES.every((k) => {
    const [p, q] = [a[k], b[k]] as [number, string][];
    return Array.isArray(p) && Array.isArray(q) && p[1] === q[1] && Math.abs(p[0] - q[0]) <= 1e-6 * Math.abs(q[0]);
  });

/**
 * The view `ng` of a link or project file for the page's own view `own` of an image (fileNgState): image layers that read anything but this
 * image with this voxel size are left out (the caller then adds the page's own), and so is a place given in other units. `say`: what the
 * person is told, empty when all fits.
 */
export function ownImage(ng: unknown, own: unknown): { state: Obj; say: string } {
  const state = isObj(ng) ? { ...ng } : {};
  // one layer, or one per channel (VolumeInfo.apart)
  const base = layersOf(own as Obj).filter((l) => l.type === 'image');
  const want = new Set(base.map((l) => volume(l.source)));
  const left = new Set(base);
  let out = 0;
  const alone = layersOf(state).filter((l) => l.type === 'image').length === 1;
  state.layers = layersOf(state).flatMap((l) => {
    if (l.type !== 'image') return [l];
    const which = volume(l.source);
    // a link leaves the address out: the name says which layer it is
    const bare = l.source === undefined;
    const same = [...left].filter((q) => bare || volume(q.source) === which);
    const b = same.find((q) => q.name === l.name) ?? (base.length === 1 && (alone || !bare) ? same[0] : undefined);
    // the name and the whole source are the page's own: a link gives only how the image is shown
    if (b) {
      left.delete(b);
      const { localDimensions, localPosition } = b;
      return [{ ...l, name: b.name, source: b.source, ...(localPosition ? { localDimensions, localPosition } : {}) }];
    }
    // a second layer of the same image is dropped without a word, as before
    if (!bare && !want.has(which)) out++;
    return [];
  });
  // a channel that the link left out is there, but not shown
  if (left.size && left.size < base.length) (state.layers as Obj[]).push(...[...left].map((b) => ({ ...b, visible: false })));
  if (state.dimensions !== undefined && !sameAxes(state.dimensions, (own as Obj).dimensions)) {
    for (const k of ['dimensions', 'displayDimensions', 'position', 'crossSectionScale', 'projectionScale']) delete state[k];
    if (!out) out = 1;
  }
  return {
    state,
    say: out ? 'The view in the link or file does not fit the image it names. The named image is shown.' : '',
  };
}
