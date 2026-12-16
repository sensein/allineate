// Result cache keyed by run parameters, with a byte budget (memory guard). The tile cache keeps finished tiles under a key
// made of the job's parameters (canonical JSON, minus the box) and the tile's read box: re-running a job after a cancel
// resumes it (finished tiles are not computed again), and with lattice tiling a pan reuses the tiles it still shows.

export interface CacheStats {
  entries: number;
  bytes: number;
  hits: number;
  misses: number;
  evictions: number;
}

/** Least-recently-used map bounded by a total byte size (and an entry count). */
export class ByteLru<V> {
  private readonly m = new Map<string, { v: V; bytes: number }>();
  private total = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(
    readonly maxBytes: number,
    readonly maxEntries = Infinity,
  ) {}

  get(key: string): V | undefined {
    const e = this.m.get(key);
    if (!e) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    this.m.delete(key);
    this.m.set(key, e);
    return e.v;
  }

  has(key: string): boolean {
    return this.m.has(key);
  }

  /** keep a value; one larger than the whole budget is not kept (returns false) */
  set(key: string, v: V, bytes: number): boolean {
    this.delete(key);
    if (bytes > this.maxBytes) return false;
    this.m.set(key, { v, bytes });
    this.total += bytes;
    while ((this.total > this.maxBytes || this.m.size > this.maxEntries) && this.m.size) {
      const [k, e] = this.m.entries().next().value as [string, { v: V; bytes: number }];
      this.m.delete(k);
      this.total -= e.bytes;
      this.evictions++;
    }
    return true;
  }

  delete(key: string): boolean {
    const e = this.m.get(key);
    if (!e) return false;
    this.m.delete(key);
    this.total -= e.bytes;
    return true;
  }

  /** drop entries whose key starts with `prefix` (all when omitted) */
  clear(prefix = ''): number {
    let n = 0;
    for (const k of [...this.m.keys()]) if (k.startsWith(prefix) && this.delete(k)) n++;
    return n;
  }

  keys(): string[] {
    return [...this.m.keys()];
  }

  get stats(): CacheStats {
    return { entries: this.m.size, bytes: this.total, hits: this.hits, misses: this.misses, evictions: this.evictions };
  }
}

/** JSON with object keys sorted at every level: the same parameters give the same text whatever their key order. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return '[' + v.map((x) => (x === undefined ? 'null' : canonicalJson(x))).join(',') + ']';
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k])).join(',') + '}';
}

/** Byte size of a typed array (or 0). */
export const bytesOf = (a: unknown): number => (ArrayBuffer.isView(a) ? a.byteLength : 0);
