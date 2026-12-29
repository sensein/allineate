// The parts of the images on screen that could not be read (issue #445). Neuroglancer asks a few times for a part that a server does not
// give (scripts/neuroglancer/server-error-retry.patch), and then never again: its place stays black, or blurred where a coarser part is.
import { FAILED, partCount, VISIBLE, type ChunkQueueLike, type SourceLike } from './memory.js';
import { volumeIdOf } from './volumes.js';

const [HELD, DOWNLOADING, QUEUED] = [2, 3, 4];

/** a part of an image, not a list of its sizes, a mesh or a result of a model: those have messages of their own */
function isImage(source: SourceLike): boolean {
  const { spec, parameters } = source;
  return !!spec && volumeIdOf(parameters?.url ?? '')?.which !== 'seg';
}

export class MissingParts {
  /** how many parts in view were given up, and how many are still on their way */
  failed = 0;
  waiting = 0;
  /**
   * how often parts were found that have come since the look before, of images that Neuroglancer reads itself, such as the MRI. The page does
   * not see these reads, but its own can wait for a connection behind them (#442)
   */
  came = 0;
  /** how many parts of those images are on their way. Neuroglancer takes each one whole, so nothing is heard of them before (#438) */
  coming = 0;
  private readonly held = new WeakMap<SourceLike, number>();
  private asked = 0;
  constructor(private readonly queue: ChunkQueueLike) {}
  async look(): Promise<void> {
    const { asked } = this;
    const all = [...(await this.queue.getStatistics())].filter(([source]) => isImage(source));
    let more = false;
    let coming = 0;
    for (const [source, s] of all) {
      if (volumeIdOf(source.parameters?.url ?? '')) continue; // the page reads these
      let n = 0;
      for (let tier = 0; tier < 3; tier++) coming += partCount(s, DOWNLOADING, tier);
      for (let i = 0; i < 3 * (HELD + 1); i++) n += partCount(s, Math.floor(i / 3), i % 3);
      more ||= n > (this.held.get(source) ?? 0);
      this.held.set(source, n);
    }
    if (more) this.came++;
    this.coming = coming;
    if (asked !== this.asked) return;
    const inView = (state: number) => all.reduce((a, [, s]) => a + partCount(s, state, VISIBLE), 0);
    this.failed = inView(FAILED);
    this.waiting = inView(DOWNLOADING) + inView(QUEUED);
  }
  /** Asks again for what is missing. Neuroglancer can only forget all parts of the same level, so those come again too. */
  async again(): Promise<void> {
    this.asked++; // here and at the end: a count that began before all of them were asked for again does not tell what is missing now
    this.waiting += this.failed;
    this.failed = 0;
    for (const [source, s] of await this.queue.getStatistics())
      if (isImage(source) && partCount(s, FAILED, VISIBLE)) source.invalidateCache();
    this.asked++;
  }
}
