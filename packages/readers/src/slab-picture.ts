// The small picture of a slab in Explore's list (issue #407): the middle plane of its coarsest level, and nothing finer. The reader
// worker makes it and hands back the packed picture only. A page whose browser has no canvas in workers (Safari before 16.4) gets the
// pixels and packs them itself, and where no worker starts it does all of it. What is read for a picture is not kept.
import type { Reader } from './index.js';

/** pixels as a canvas takes them (RGBA) */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}
/** widest picture, and the most pixels the coarsest level may have: more is a big download for a small picture */
const WIDEST = 320;
const MOST = 4e6;

/** log intensities as gray, windowed between the 2nd and the 99.7th percentile of the tissue */
export function gray(v: Float32Array, width: number, height: number): Pixels {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(v.length / 20000));
  for (let i = 0; i < v.length; i += step) if (v[i]! > 0) sample.push(v[i]!);
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.02)] ?? 0;
  const hi = sample[Math.floor(sample.length * 0.997)] ?? 1;
  const data = new Uint8ClampedArray(4 * width * height);
  for (let i = 0; i < width * height; i++) {
    const u = Math.round(255 * Math.min(1, Math.max(0, (v[i]! - lo) / Math.max(hi - lo, 1e-6))));
    data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = u;
    data[4 * i + 3] = 255;
  }
  return { width, height, data };
}

/** the pixels of a slab's picture, from its strips (ids of their Zarrs); null when its coarsest level is still large */
export async function slabPixels(strips: string[]): Promise<Pixels | null> {
  const { Slab } = await import('@legacy/zarr.js');
  const s = new Slab(strips, false);
  await s.init('top');
  const [nz, ny, nx] = s.levels[s.top]!.shape as [number, number, number];
  if (ny * nx > MOST) return null;
  const z = Math.floor(nz / 2);
  return gray(await s.crop(s.top, z, z + 1, 0, ny, 0, nx), nx, ny);
}

/** the pixels on a small canvas; `make`: an empty one of this size */
export function drawSmall<C extends HTMLCanvasElement | OffscreenCanvas>(p: Pixels, make: (width: number, height: number) => C): C {
  const pen = (c: C) => c.getContext('2d') as CanvasRenderingContext2D;
  const full = make(p.width, p.height);
  pen(full).putImageData(new ImageData(p.data, p.width, p.height), 0, 0);
  const w = Math.min(p.width, WIDEST);
  const small = make(w, Math.max(1, Math.round((p.height * w) / p.width)));
  pen(small).drawImage(full, 0, 0, small.width, small.height);
  return small;
}
/** how a picture is packed */
export const JPEG = { type: 'image/jpeg', quality: 0.8 };

// ------------------------------------------------------------ the page's side
const onPage = (p: Pixels): string =>
  drawSmall(p, (width, height) => Object.assign(document.createElement('canvas'), { width, height })).toDataURL(JPEG.type, JPEG.quality);

/** Makes the pictures of slabs for a list, in one worker while any is wanted. */
export class SlabPictures {
  private busy = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stops = 0;
  /** its worker had too little memory: it ends with the last picture in work, and the next one gets a new worker */
  private spent = false;
  /** no worker starts here */
  private off = false;
  /**
   * `reader`: for the pictures only. Its worker ends when none was asked for in `idleMs`, and its memory is free again.
   * `here`: makes a picture on the page, where no worker starts
   */
  constructor(
    private readonly reader: Reader,
    private readonly idleMs = 3000,
    private readonly here: (strips: string[]) => Promise<string | null> = async (strips) => {
      const p = await slabPixels(strips);
      return p && onPage(p);
    },
  ) {
    reader.onStop = () => void this.stops++;
  }
  /** the picture of a slab as a data URL, or null when it has none. A worker that ends while it works counts as out of memory. */
  async of(strips: string[]): Promise<string | null> {
    if (this.off) return this.here(strips);
    clearTimeout(this.timer);
    this.busy++;
    const { stops } = this;
    try {
      const got = await this.reader.call({ op: 'slab', strips });
      return got && typeof got !== 'string' ? onPage(got) : got;
    } catch (e) {
      if (this.stops === stops && this.reader.running) {
        const { outOfMemory } = await import('@legacy/zarr.js');
        this.spent ||= outOfMemory(e);
        throw e; // its answer
      }
      if (this.reader.answered) throw new Error('the worker of the small pictures ended, as one does that is out of memory', { cause: e });
      this.off = true;
    } finally {
      if (!--this.busy) {
        if (this.spent) this.reader.stop();
        else this.timer = setTimeout(() => this.reader.stop(), this.idleMs);
        this.spent = false;
      }
    }
    return this.here(strips);
  }
}
