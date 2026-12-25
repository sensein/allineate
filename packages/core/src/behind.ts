// The files that describe a stain are read behind all other reads while its layers are hidden. The browser can't move a read that waits, so
// once somebody wants the stain its reads are given up and asked again like any other (issue #371). This says when.

/** how the layers of a volume are now: one is on screen, all are hidden, or there is none */
export type Shown = 'shown' | 'hidden' | 'closed';

interface Waiting {
  key: string;
  now: AbortController;
  /** the hidden volumes that wait for it */
  ids: Set<string>;
}

/** Reads that stay behind all others until somebody wants them. */
export class Behind {
  /** more than one for a key when a volume is opened again while its first read waits */
  private readonly reads = new Set<Waiting>();
  private off: (() => unknown) | null = null;
  private due = false;
  /** `shown`: how a volume's layers are; `onLayers`: calls back when the layers change, until the function it returns is called */
  constructor(
    private readonly shown: (id: string) => Shown,
    private readonly onLayers: (changed: () => void) => () => unknown,
  ) {}

  /** runs `read`; its signal fires when the read is wanted now */
  async read<T>(key: string, read: (now: AbortSignal) => Promise<T>): Promise<T> {
    const r: Waiting = { key, now: new AbortController(), ids: new Set() };
    this.reads.add(r);
    try {
      return await read(r.now.signal);
    } finally {
      this.reads.delete(r);
      this.follow();
    }
  }

  /** what `key` reads is asked for: by the hidden volume `id`, which can wait until it is shown, or by somebody who wants it now */
  asked(key: string, id?: string): void {
    for (const r of this.reads) {
      if (r.key !== key) continue;
      if (id === undefined) r.now.abort();
      else r.ids.add(id);
    }
    this.follow();
  }

  /** follows the layers as long as a hidden volume waits */
  private follow(): void {
    const waits = [...this.reads].some((r) => r.ids.size && !r.now.signal.aborted);
    if (waits) this.off ??= this.onLayers(() => this.changed());
    else {
      this.off?.();
      this.off = null;
    }
  }

  /** looks once the change is over: while Neuroglancer builds its layer list again, the list is empty for a moment */
  private changed(): void {
    if (this.due) return;
    this.due = true;
    queueMicrotask(() => {
      this.due = false;
      for (const r of this.reads)
        for (const id of r.ids) {
          const s = this.shown(id);
          if (s === 'shown') r.now.abort();
          else if (s === 'closed') r.ids.delete(id);
        }
      this.follow();
    });
  }
}
