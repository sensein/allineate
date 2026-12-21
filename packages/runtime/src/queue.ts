// A stable binary-heap priority queue (smallest priority first; equal priorities come out in insertion order). The tile
// scheduler uses it to run the tiles nearest the view centre first, and the job scheduler to order jobs across lanes.

interface Entry<T> {
  item: T;
  priority: number;
  seq: number;
}

export class PriorityQueue<T> {
  private heap: Entry<T>[] = [];
  private seq = 0;

  get size(): number {
    return this.heap.length;
  }

  /**
   * Add an item. `seq` orders equal priorities (default: after everything pushed so far); an item pushed back with the `seq`
   * it first had keeps its place among them. A caller that passes `seq` passes it for every item.
   */
  push(item: T, priority: number, seq: number = this.seq++): void {
    if (Number.isNaN(priority)) throw new RangeError('priority is NaN');
    this.heap.push({ item, priority, seq });
    this.up(this.heap.length - 1);
  }

  /** the next item without removing it */
  peek(): T | undefined {
    return this.heap[0]?.item;
  }

  pop(): T | undefined {
    const h = this.heap;
    const top = h[0];
    if (!top) return undefined;
    const last = h.pop() as Entry<T>;
    if (h.length) {
      h[0] = last;
      this.down(0);
    }
    return top.item;
  }

  /** remove every item for which `pred` is true; returns the removed items (in priority order) */
  remove(pred: (item: T) => boolean): T[] {
    const gone = this.heap.filter((e) => pred(e.item)).sort((a, b) => this.cmp(a, b));
    if (!gone.length) return [];
    this.heap = this.heap.filter((e) => !pred(e.item));
    for (let i = (this.heap.length >> 1) - 1; i >= 0; i--) this.down(i);
    return gone.map((e) => e.item);
  }

  clear(): T[] {
    return this.remove(() => true);
  }

  /** the items in priority order (does not change the queue) */
  toArray(): T[] {
    return [...this.heap].sort((a, b) => this.cmp(a, b)).map((e) => e.item);
  }

  private cmp(a: Entry<T>, b: Entry<T>): number {
    return a.priority - b.priority || a.seq - b.seq;
  }

  private up(i: number): void {
    const h = this.heap;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.cmp(h[i]!, h[p]!) >= 0) break;
      [h[i], h[p]] = [h[p]!, h[i]!];
      i = p;
    }
  }

  private down(i: number): void {
    const h = this.heap;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < h.length && this.cmp(h[l]!, h[m]!) < 0) m = l;
      if (r < h.length && this.cmp(h[r]!, h[m]!) < 0) m = r;
      if (m === i) break;
      [h[i], h[m]] = [h[m]!, h[i]!];
      i = m;
    }
  }
}
