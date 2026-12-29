// How much memory the images of a page may take, and what the viewer gives back when the device has no more (issue #406).
//
// There is one budget for the whole page. The app page, the viewer in it and the worker of the models each run packages/app/site/zarr.js, so each has
// a cache of its own for the parts read from the archive (4 MB each). Neuroglancer keeps what it was given in memory, and what it draws on
// the graphics card too. On a tablet all of it is the same memory.

/** bytes that each store may hold */
export interface MemoryLimits {
  /** parts of images that the app page keeps: thumbnails and the first look at a slab */
  app: number;
  /** parts of images that the viewer's page keeps */
  viewer: number;
  /** parts of images that the worker of the models keeps */
  models: number;
  /** Neuroglancer: all that it holds, also what is on the graphics card */
  system: number;
  /** Neuroglancer: on the graphics card */
  graphics: number;
}
const MB = 1e6;
// How the numbers were found (issue #406): sample 98 of MITU01, NN, the whole slab with even illumination and the MRI beside it, in
// Chromium with 1210 x 760 points at two pixels each and a touch screen, and 51 steps of moving and zooming. What one view shows took up
// to 230 MB, so a tablet's Neuroglancer gets more than twice that. With 150 MB of parts for the viewer instead of 1 GB the
// archive was asked 3% more often. No iPad was measured: how much Safari lets one page have is not documented.
export const MEMORY_LIMITS: Readonly<Record<'computer' | 'tablet', MemoryLimits>> = {
  computer: { app: 100 * MB, viewer: 300 * MB, models: 500 * MB, system: 2000 * MB, graphics: 1000 * MB }, // the last two are Neuroglancer's own
  tablet: { app: 50 * MB, viewer: 150 * MB, models: 150 * MB, system: 600 * MB, graphics: 400 * MB },
};
/**
 * How far Neuroglancer's limits may grow for a view that needs more (`fit()`). On a tablet, one strip at the full size of the screen takes
 * 412 to 424 MB on the graphics card, more than the limit above. What is over the limit is read but never drawn.
 */
export const VIEW_LIMITS: Readonly<Record<'computer' | 'tablet', Pick<MemoryLimits, 'system' | 'graphics'>>> = {
  computer: { system: 3000 * MB, graphics: 2000 * MB },
  tablet: { system: 1000 * MB, graphics: 800 * MB },
};
/** Neuroglancer's limits never go below this */
const LEAST = 200 * MB;
/** the limits grow and shrink in steps of this, so that they do not change with every part that comes */
const STEP = 50 * MB;

interface PageLike {
  navigator: { maxTouchPoints?: number; platform?: string };
  matchMedia(query: string): { matches: boolean };
}
/**
 * Whether the page is on a tablet or a phone. Safari on an iPad says that it is a Mac, and no Mac has a touch screen. A laptop with a touch
 * screen is a computer: its first pointer is the mouse or the touch pad.
 */
export function isTablet(page: PageLike): boolean {
  const { maxTouchPoints, platform } = page.navigator;
  if (!maxTouchPoints) return false;
  return /^(Mac|iP)/.test(platform ?? '') || page.matchMedia('(pointer: coarse)').matches;
}
export const memoryLimits = (page: PageLike): MemoryLimits => MEMORY_LIMITS[isTablet(page) ? 'tablet' : 'computer'];
export const viewLimits = (page: PageLike) => VIEW_LIMITS[isTablet(page) ? 'tablet' : 'computer'];

/** bytes in use, and how many there may be */
export interface Use {
  used: number;
  limit: number;
}
interface LimitLike {
  sizeLimit: { value: number; defaultValue: number };
}
export interface SourceLike {
  invalidateCache(): void;
  /** only the parts of an image have one */
  spec?: object;
  parameters?: { url?: string };
}
/** the parts of Neuroglancer's ChunkQueueManager that are used here */
export interface ChunkQueueLike {
  capacities: { systemMemory: LimitLike; gpuMemory: LimitLike };
  getStatistics(): Promise<Map<SourceLike, ArrayLike<number>>>;
}
// Neuroglancer's counts of a source: for each state of a chunk and each priority its number, bytes in memory and bytes on the graphics card
const [ON_CARD, HELD, DOWNLOADING] = [0, 2, 3] as const; // a state holds what those before it hold too
export const FAILED = 6;
export const VISIBLE = 0;
const [PREFETCH, RECENT] = [1, 2] as const;
const count = (s: ArrayLike<number>, state: number, tier: number, what: 0 | 1 | 2) => s[(state * 3 + tier) * 3 + what] ?? 0;
/** how many parts of a source are in this state, at this priority */
export const partCount = (s: ArrayLike<number>, state: number, tier: number): number => count(s, state, tier, 0);
const sum = (s: ArrayLike<number>, last: number, tiers: readonly number[], what: 0 | 1 | 2) =>
  Array.from({ length: last + 1 }, (_, st) => tiers.reduce((a, t) => a + count(s, st, t, what), 0)).reduce((a, b) => a + b, 0);

/** Neuroglancer's memory: its limits, what it holds, and what it can give back */
export class ViewerMemory {
  private left = 4;
  private base: Pick<MemoryLimits, 'system' | 'graphics'>;
  /** the images on screen need more than the page may take, so parts of them stay blurred or empty */
  tooMuch = false;
  constructor(
    private readonly queue: ChunkQueueLike,
    limits: Pick<MemoryLimits, 'system' | 'graphics'>,
    /** the limits of a view that needs more */
    private readonly most: Pick<MemoryLimits, 'system' | 'graphics'> = limits,
    /** ms until what failed meanwhile is asked for again */
    private readonly againMs = 15_000,
  ) {
    this.base = { system: limits.system, graphics: limits.graphics };
    this.limit(limits.system, limits.graphics);
  }
  /** as the viewer's default too: so that no link carries the limits of one device to another, and a link that is opened does not reset them */
  private limit(system: number, graphics: number): void {
    const { systemMemory, gpuMemory } = this.queue.capacities;
    for (const [{ sizeLimit: s }, n] of [
      [systemMemory, system],
      [gpuMemory, graphics],
    ] as const)
      if (s.value !== n || s.defaultValue !== n) s.value = s.defaultValue = n;
  }
  /**
   * The limits follow what the images on screen need, and a quarter more, up to `most`. They go back when a view needs less. Parts that have
   * not come yet are not counted: Neuroglancer does not know their size. So this is called again and again, while they come.
   */
  async fit(): Promise<void> {
    const all = [...(await this.queue.getStatistics()).values()];
    const need = (what: 1 | 2) => all.reduce((a, s) => a + sum(s, HELD, [VISIBLE], what), 0);
    const room = (k: 'system' | 'graphics', n: number) =>
      Math.max(this.base[k], Math.min(this.most[k], Math.ceil((1.25 * n) / STEP) * STEP));
    const graphics = need(2);
    this.limit(room('system', need(1)), room('graphics', graphics));
    this.tooMuch = graphics > Math.max(this.base.graphics, this.most.graphics);
  }
  async use(): Promise<{ system: Use; graphics: Use }> {
    const { systemMemory, gpuMemory } = this.queue.capacities;
    const all = [...(await this.queue.getStatistics()).values()];
    const held = (last: number, what: 1 | 2) => all.reduce((a, s) => a + sum(s, last, [VISIBLE, PREFETCH, RECENT], what), 0);
    return {
      system: { used: held(DOWNLOADING, 1), limit: systemMemory.sizeLimit.value },
      graphics: { used: held(ON_CARD, 2), limit: gpuMemory.sizeLimit.value },
    };
  }
  /**
   * The device has no more memory: the viewer keeps half as much (more only for a view that needs it), lets go of the images that no view
   * shows, and asks again for those that failed, now and a little later. Only a few times for a page, so that a device with too little
   * memory does not ask for ever.
   */
  async giveBack(): Promise<void> {
    if (!this.left) return;
    this.left--;
    const half = (n: number) => Math.min(n, Math.max(LEAST, n / 2));
    this.base = { system: half(this.base.system), graphics: half(this.base.graphics) };
    await this.fit();
    await this.drop((s) => !sum(s, FAILED, [VISIBLE, PREFETCH], 0));
    await this.again();
    setTimeout(() => void this.again(), this.againMs);
  }
  private again(): Promise<void> {
    return this.drop((s) => [VISIBLE, PREFETCH, RECENT].some((t) => count(s, FAILED, t, 0)));
  }
  private async drop(which: (s: ArrayLike<number>) => boolean): Promise<void> {
    for (const [source, s] of await this.queue.getStatistics()) if (which(s)) source.invalidateCache();
  }
}
