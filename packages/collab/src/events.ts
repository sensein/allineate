// A set of handlers with subscribe / emit.

export type Unsubscribe = () => void;

export class Handlers<A extends unknown[]> {
  private readonly hs = new Set<(...args: A) => void>();
  add(h: (...args: A) => void): Unsubscribe {
    this.hs.add(h);
    return () => {
      this.hs.delete(h);
    };
  }
  emit(...args: A): void {
    for (const h of [...this.hs]) h(...args);
  }
  clear(): void {
    this.hs.clear();
  }
}
