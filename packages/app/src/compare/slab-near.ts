// Another slab beside the one on screen (issue #306): laid so that both show the same place of the brain, as far as their places in the MRI
// (demo/slab-places.json) tell; else middle on middle. Only turned and moved: its shape and its scale stay true. Pure.
import type { LayerSpec } from '@hwseg/core';
import { placeOf, sourceTransform, type Affine, type Beside, type SlabGrid, type SlabPlaces } from './slab-mri.js';

export interface NearSlab extends SlabGrid {
  sub: string;
  /** voxels z, y, x */
  shape: readonly number[];
  /**
   * Depth of the plane it opens on, um. That plane is inside the tissue. The middle of the box need not be: the files put some strips
   * far from the others.
   */
  plane: number;
}

/** the middle of the slab in its plane, on the plane it opens on: x, y, z */
const middle = (s: NearSlab): [number, number, number] => {
  const mid = (a: number) => s.off[a]! + ((s.shape[a]! - 1) / 2) * s.sp[a]!;
  return [mid(2), mid(1), s.plane];
};
const apply = (m: Affine, p: readonly number[]) => m.map((r) => r[0] * p[0]! + r[1] * p[1]! + r[2] * p[2]! + r[3]);
function inverse(m: Affine): Affine {
  const [a, b, c] = m;
  const cross = (u: readonly number[], v: readonly number[]) => [
    u[1]! * v[2]! - u[2]! * v[1]!,
    u[2]! * v[0]! - u[0]! * v[2]!,
    u[0]! * v[1]! - u[1]! * v[0]!,
  ];
  const [p, q, r] = [cross(b, c), cross(c, a), cross(a, b)];
  const det = a[0] * p[0]! + a[1] * p[1]! + a[2] * p[2]!;
  return [0, 1, 2].map((i) => {
    const l = [p[i]! / det, q[i]! / det, r[i]! / det] as const;
    return [...l, -(l[0] * a[3] + l[1] * b[3] + l[2] * c[3])];
  }) as unknown as Affine;
}

/**
 * um of the other slab -> um of the slab on screen, in the plane of the slabs: the turn that is nearest to what the MRI says, and the middle
 * of the other slab at its place. In depth the planes on which the two open lie on each other. `placed` is false when the MRI does not tell.
 */
export function besideMatrix(p: SlabPlaces | null, here: NearSlab, there: NearSlab): { matrix: Affine; placed: boolean } {
  const [a, b] = [middle(here), middle(there)];
  const [A, B] = [here, there].map((s) => (p && s.sub === 'MITU01' ? placeOf(p, s) : null));
  let [cos, sin, x, y] = [1, 0, a[0], a[1]];
  if (A && B) {
    const back = inverse(B);
    const to = (q: readonly number[]) => apply(A, apply(back, q));
    const [o, u, v] = [to(b), to([b[0] + 1000, b[1], b[2]]), to([b[0], b[1] + 1000, b[2]])];
    // of a matrix 2 x 2 the nearest turn
    const [c, s] = [u[0]! - o[0]! + (v[1]! - o[1]!), u[1]! - o[1]! - (v[0]! - o[0]!)];
    const n = Math.hypot(c, s);
    [cos, sin, x, y] = [c / n, s / n, o[0]!, o[1]!];
  }
  return {
    matrix: [
      [cos, -sin, 0, x - cos * b[0] + sin * b[1]],
      [sin, cos, 0, y - sin * b[0] - cos * b[1]],
      [0, 0, 1, a[2] - b[2]],
    ],
    placed: !!(A && B),
  };
}

/** `layer`: how the other slab looks; `url`: its stitched volume, whose voxels are counted from their edges */
export function slabBeside(p: SlabPlaces | null, here: NearSlab, there: NearSlab, role: string, layer: LayerSpec, url: string): Beside {
  const { matrix, placed } = besideMatrix(p, here, there);
  const edge = (a: number) => there.off[a]! - there.sp[a]! / 2;
  const warn = p && there.sub === 'MITU01' ? p.slabs[`${there.sample} ${there.session}`]?.warn : '';
  return {
    role,
    name: `${there.sub === here.sub ? '' : `${there.sub} `}${there.sample} · ${there.stain}`,
    layer: {
      ...layer,
      source: { url, transform: sourceTransform(matrix, 'xyz', { x: edge(2), y: edge(1), z: edge(0) }, here) },
    } as LayerSpec,
    text: [
      `Another slab: ${there.sub} ${there.sample}.`,
      placed
        ? 'Turned and moved to the same place by its fit to the MRI. Approximate, not checked.'
        : 'Laid middle on middle, not aligned.',
      warn ?? '',
    ]
      .filter(Boolean)
      .join(' '),
  };
}
