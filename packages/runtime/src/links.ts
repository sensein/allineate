// Regenerations from a link, by segmentation id (core SegmentationStore.idOf; issue #110). A layer's job is cancelled when the
// layer leaves the layer list (sync), and when the layer is given a new source (cancel: the hook's regenSeg), so no stale job
// runs to its end. A job whose volume no layer of this page showed (asked for by another tab) is left alone.
import type { JobHandle } from './scheduler.js';

export const LAYER_REMOVED = 'its layer was removed';
export const LAYER_REGENERATED = 'its layer was regenerated';

interface LinkJob {
  handle: JobHandle<unknown>;
  /** its layer has been in the layer list */
  shown: boolean;
}

export class LinkJobs {
  private readonly jobs = new Map<string, LinkJob>();

  /** keep the job of segmentation `id` until it settles; `shown`: its layer is in the layer list now */
  track(id: string, handle: JobHandle<unknown>, shown: boolean): void {
    const j: LinkJob = { handle, shown };
    this.jobs.set(id, j);
    void handle.promise
      .catch(() => {})
      .finally(() => {
        if (this.jobs.get(id) === j) this.jobs.delete(id);
      });
  }

  /** jobs not settled yet */
  get size(): number {
    return this.jobs.size;
  }

  /** the segmentation ids of the jobs not settled yet */
  ids(): string[] {
    return [...this.jobs.keys()];
  }

  /** the scheduler's id of the job of segmentation `id`, if it has not settled */
  jobOf(id: string): number | undefined {
    return this.jobs.get(id)?.handle.id;
  }

  /** the layer list changed (`shown`: the segmentation ids it has): cancel the jobs whose layer left it; returns their ids */
  sync(shown: ReadonlySet<string>, reason = LAYER_REMOVED): string[] {
    const gone: string[] = [];
    for (const [id, j] of this.jobs) {
      if (shown.has(id)) j.shown = true;
      else if (j.shown) gone.push(id);
    }
    for (const id of gone) this.drop(id, reason);
    return gone;
  }

  /** cancel the job of one segmentation id, or every job (`only` null); returns their ids */
  cancel(only: string | null, reason = LAYER_REGENERATED): string[] {
    const ids = only === null ? this.ids() : this.jobs.has(only) ? [only] : [];
    for (const id of ids) this.drop(id, reason);
    return ids;
  }

  private drop(id: string, reason: string): void {
    const j = this.jobs.get(id);
    if (!j) return;
    this.jobs.delete(id);
    j.handle.cancel(reason);
  }
}
