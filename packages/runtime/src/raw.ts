// A raw volume (one pyramid level): a little-endian float32 array of log(I+1), (z, y, x), fetched once from the site. For fixed
// inputs that do not come from DANDI: the browser parity test of exported networks feeds the patches its PyTorch reference ran on
// (tests/browser/onnx_parity_test.mjs), and benchmarks can use fixed data. Only same-origin URLs are read, so a shared link cannot
// make the page fetch from another host through this source.

export interface RawSpec {
  /** URL of the float32 file (relative to the runtime's own location, same origin only) */
  url: string;
  /** (z, y, x) */
  shape: [number, number, number];
  /** voxel spacing (um, z y x) */
  sp: [number, number, number];
}

/** A raw spec with a usable shape and spacing, or null. */
export function rawSpec(v: unknown): RawSpec | null {
  const r = v as Partial<RawSpec> | null;
  if (!r || typeof r !== 'object' || typeof r.url !== 'string') return null;
  const ok = (a: unknown) => Array.isArray(a) && a.length === 3 && a.every((x) => typeof x === 'number' && x > 0);
  return ok(r.shape) && ok(r.sp) ? { url: r.url, shape: r.shape!, sp: r.sp! } : null;
}

export class RawVolume {
  readonly levels: { sp: number[]; shape: number[] }[];
  readonly top = 0;
  private data: Promise<Float32Array> | null = null;

  constructor(
    readonly spec: RawSpec,
    private readonly base: string,
    private readonly fetchFn: (url: string) => Promise<Response> = (u) => fetch(u),
  ) {
    this.levels = [{ sp: [...spec.sp], shape: [...spec.shape] }];
  }

  private load(): Promise<Float32Array> {
    return (this.data ??= (async () => {
      const url = new URL(this.spec.url, this.base);
      if (url.origin !== new URL(this.base).origin) throw new Error(`raw volume ${url.href}: only same-origin files are read`);
      const r = await this.fetchFn(url.href);
      if (!r.ok) throw new Error(`raw volume ${url.href}: HTTP ${r.status}`);
      const buf = await r.arrayBuffer();
      const [Z, Y, X] = this.spec.shape;
      if (buf.byteLength !== 4 * Z * Y * X) throw new Error(`raw volume ${url.href}: ${buf.byteLength} bytes, expected ${4 * Z * Y * X}`);
      return new Float32Array(buf);
    })());
  }

  async crop(l: number, z0: number, z1: number, y0: number, y1: number, x0: number, x1: number): Promise<Float32Array> {
    const [Z, Y, X] = this.spec.shape;
    if (l !== 0 || z0 < 0 || y0 < 0 || x0 < 0 || z1 > Z || y1 > Y || x1 > X)
      throw new RangeError(`raw volume: crop outside ${Z} x ${Y} x ${X}`);
    const d = await this.load();
    const out = new Float32Array((z1 - z0) * (y1 - y0) * (x1 - x0));
    let o = 0;
    for (let z = z0; z < z1; z++) {
      for (let y = y0; y < y1; y++) {
        const s = (z * Y + y) * X;
        out.set(d.subarray(s + x0, s + x1), o);
        o += x1 - x0;
      }
    }
    return out;
  }
}
