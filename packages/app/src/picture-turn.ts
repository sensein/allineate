// When the small pictures of a list may be made: they wait while the image on screen loads (#329: the archive gives a browser six
// connections, and the image needs them). One that failed because the device is out of memory is made again a little later, twice at
// most, and the others do not wait for it (#407).
import { outOfMemory } from '@legacy/zarr.js';

/** how long they wait for the image at most: one that never comes to an end must not leave a list without pictures */
const IMAGE_MS = 60_000;
/** how long a picture waits for memory after its first and its second try; there is no fourth */
const MEMORY_MS = [10_000, 30_000] as const;
/** what a list says about a picture that got no memory */
export const NO_MEMORY = 'the device has too little free memory';

export class PictureTurn {
  private since = 0;
  private readonly tries = new WeakMap<object, number>();
  /** the device was out of memory: they are made one at a time from then on */
  lacked = false;
  constructor(
    /** whether the image on screen is still loading */
    public loading: () => boolean = () => false,
  ) {}
  /** none may start now; look again a little later */
  waits(): boolean {
    if (!this.loading()) {
      this.since = 0;
      return false;
    }
    this.since ||= Date.now();
    return Date.now() - this.since < IMAGE_MS;
  }
  /** picture `of` failed: in how many ms it is to be made again, or null when it is not (no lack of memory, or tried often enough) */
  tryLater(e: unknown, of: object): number | null {
    if (!outOfMemory(e)) return null;
    this.lacked = true;
    const n = this.tries.get(of) ?? 0;
    this.tries.set(of, n + 1);
    return MEMORY_MS[n] ?? null;
  }
}
