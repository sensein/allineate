// A link or project file names an image and holds a view with layers (issues #247, #269). The two are stored side by side, so they can
// disagree: the image that is named is the one that shows. Pure.

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const layersOf = (s: Obj): Obj[] => (Array.isArray(s.layers) ? s.layers.filter(isObj) : []);
/** the part of a virtual volume's address after the page token: which volume, and with which voxel size */
const volume = (source: unknown): string | null => {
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
  const base = layersOf(own as Obj).find((l) => l.type === 'image')!;
  const want = volume(base.source);
  let out = 0;
  state.layers = layersOf(state).flatMap((l) => {
    if (l.type !== 'image') return [l];
    // the name and the whole source are the page's own: a link gives only how the image is shown
    if (volume(l.source) === want) return [{ ...l, name: base.name, source: base.source }];
    out++;
    return [];
  });
  if (state.dimensions !== undefined && !sameAxes(state.dimensions, (own as Obj).dimensions)) {
    for (const k of ['dimensions', 'displayDimensions', 'position', 'crossSectionScale', 'projectionScale']) delete state[k];
    if (!out) out = 1;
  }
  const n = layersOf(state).filter((l) => l.type === 'image');
  if (n.length > 1) state.layers = layersOf(state).filter((l) => l.type !== 'image' || l === n[0]);
  return {
    state,
    say: out ? 'The view in the link or file does not fit the image it names. The named image is shown.' : '',
  };
}
