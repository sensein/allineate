// When the small pictures of a list may be made: they wait while the image on screen loads (#329: the archive gives a browser six
// connections, and the image needs them), and after one of them failed because the device is out of memory (#407).
import { outOfMemory } from '@legacy/zarr.js';

/** how long they wait for the image at most: one that never comes to an end must not leave a list without pictures */
const IMAGE_MS = 60_000;
/** how long they wait for memory: three times as long after each time, up to the second value */
const MEMORY_MS = [10_000, 300_000] as const;

export class PictureTurn {
  private since = 0;
  private notBefore = 0;
  private memoryMs: number = MEMORY_MS[0];
  /** the device was out of memory: they are made one at a time from then on */
  lacked = false;
  constructor(
    /** whether the image on screen is still loading */
    public loading: () => boolean = () => false,
  ) {}
  /** none may start now; look again a little later */
  waits(): boolean {
    if (Date.now() < this.notBefore) return true;
    if (!this.loading()) {
      this.since = 0;
      return false;
    }
    this.since ||= Date.now();
    return Date.now() - this.since < IMAGE_MS;
  }
  /** whether a picture failed for lack of memory. Then all of them wait, and this one is to be made again */
  tryLater(e: unknown): boolean {
    if (!outOfMemory(e)) return false;
    this.lacked = true;
    if (Date.now() < this.notBefore) return true; // two that failed together count once
    this.notBefore = Date.now() + this.memoryMs;
    this.memoryMs = Math.min(3 * this.memoryMs, MEMORY_MS[1]);
    return true;
  }
}
