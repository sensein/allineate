// A synthetic image pyramid (pure): a deterministic log-intensity field (a lattice of blob-like bumps on a background, with
// hashed noise) that any tile reads identically. For benchmarks and tests that must not depend on the network or on data:
// the runtime reads it like a zarr strip when a job's source has `synthetic` instead of DANDI ids.

export interface SyntheticSpec {
  /** level-0 shape (z, y, x) */
  shape: [number, number, number];
  /** level-0 voxel spacing (um, z y x) */
  sp: [number, number, number];
  /** pyramid levels (each halves y and x; z too, as in the DANDI strips) */
  levels?: number;
  seed?: number;
}

const hash = (a: number, b: number, c: number, d: number): number => {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647 + d * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

export class SyntheticVolume {
  readonly levels: { sp: number[]; shape: number[]; tr: number[]; path: string; chunks: number[] }[];
  readonly top: number;
  constructor(readonly spec: SyntheticSpec) {
    const n = Math.max(1, spec.levels ?? 3);
    this.levels = Array.from({ length: n }, (_, l) => {
      const f = 2 ** l;
      return {
        path: String(l),
        sp: spec.sp.map((s) => s * f),
        shape: spec.shape.map((s) => Math.max(1, Math.ceil(s / f))),
        tr: [0, 0, 0],
        chunks: [1, 256, 256],
      };
    });
    this.top = n - 1;
  }

  /** log(I + 1) at level `l`, voxel (z, y, x): bumps of ~6 um every ~40 um on a background of 5, noise +-0.1 */
  value(l: number, z: number, y: number, x: number): number {
    const L = this.levels[l]!;
    const py = (y * L.sp[1]!) % 40;
    const px = (x * L.sp[2]!) % 40;
    const pz = (z * L.sp[0]!) % 40;
    const d2 = (py - 20) ** 2 + (px - 20) ** 2 + 0.25 * (pz - 20) ** 2;
    return 5 + 2 * Math.exp(-d2 / 72) + 0.2 * (hash(l, z, y, x + (this.spec.seed ?? 0)) - 0.5);
  }

  async crop(l: number, z0: number, z1: number, y0: number, y1: number, x0: number, x1: number): Promise<Float32Array> {
    const out = new Float32Array((z1 - z0) * (y1 - y0) * (x1 - x0));
    let i = 0;
    for (let z = z0; z < z1; z++) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out[i++] = this.value(l, z, y, x);
    return out;
  }
}
