// The parts of the images on screen that could not be read (issue #445). Neuroglancer asks a few times for a part that a server does not
// give (scripts/neuroglancer/server-error-retry.patch), and then never again: its place stays black, or blurred where a coarser part is.
import { FAILED, partCount, VISIBLE, type ChunkQueueLike, type SourceLike } from './memory.js';
import { volumeIdOf } from './volumes.js';

const [DOWNLOADING, QUEUED] = [3, 4];

/** a part of an image, not a list of its sizes, a mesh or a result of a model: those have messages of their own */
function isImage(source: SourceLike): boolean {
  const { spec, parameters } = source;
  return !!spec && volumeIdOf(parameters?.url ?? '')?.which !== 'seg';
}

export class MissingParts {
  /** how many parts in view were given up, and how many are still on their way */
  failed = 0;
  waiting = 0;
  private asked = 0;
  constructor(private readonly queue: ChunkQueueLike) {}
  async look(): Promise<void> {
    const { asked } = this;
    const all = [...(await this.queue.getStatistics())].filter(([source]) => isImage(source));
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
