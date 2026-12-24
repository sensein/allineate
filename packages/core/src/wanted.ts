// Neuroglancer keeps loading the chunks it once asked for, also after the view has moved to a coarser level: it gives one up only when it
// needs its place. For a slab that is hundreds of megabytes that nobody looks at. So the page stops reading a chunk whose voxels are far
// smaller than a pixel of every view, and reads on when a view needs it again.
import { VolumeError } from './host.js';

/** a level is put aside when its voxels are this many times smaller than a pixel: two levels finer than the viewer asks for */
const FINER = 4;

interface SliceLike {
  projectionParameters?: {
    value?: { invViewMatrix: ArrayLike<number>; displayDimensionRenderInfo?: { displayDimensionScales?: ArrayLike<number> } };
  };
}
interface PanelLike {
  sliceView?: SliceLike;
  /** of a 3-D panel: the cross-sections it draws, those of the flat panels and any with a zoom of their own */
  sliceViews?: Iterable<readonly [SliceLike, unknown]>;
}
interface ViewerLike {
  display: { panels: Iterable<unknown> };
  layerManager?: { managedLayers: Iterable<unknown> };
}
/**
 * The size of a pixel (um) in the most enlarged cross-section on screen, or null when that cannot be told. A 3-D panel that renders a volume
 * asks for levels by its own zoom, so then it is null too.
 */
export function pixelSize(viewer: ViewerLike | null | undefined): number | null {
  let least: number | null = null;
  const panels = [...((viewer?.display.panels ?? []) as Iterable<PanelLike>)];
  const layers = [
    ...((viewer?.layerManager?.managedLayers ?? []) as Iterable<{ layer?: { volumeRenderingMode?: { value?: unknown } } | null }>),
  ];
  if (panels.some((p) => p.sliceViews) && layers.some((m) => m.layer?.volumeRenderingMode?.value)) return null;
  for (const slice of panels.flatMap((p) => [...(p.sliceView ? [p.sliceView] : []), ...[...(p.sliceViews ?? [])].map(([s]) => s)])) {
    const p = slice.projectionParameters?.value;
    const scale = p?.displayDimensionRenderInfo?.displayDimensionScales;
    if (!p || !scale) return null;
    const um = Math.hypot(...[0, 1, 2].map((i) => (p.invViewMatrix[i] ?? 0) * (scale[i] ?? 0))) * 1e6;
    if (!(um > 0) || !Number.isFinite(um)) return null;
    least = least === null ? um : Math.min(least, um);
  }
  return least;
}

/** The reading of chunks, put aside while no view needs their level. */
export class Wanted {
  private readonly looks = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | undefined;
  /**
   * `pixel`: the size of a pixel now (um), null when not known, and then nothing is put aside. `holdMs`: how long a chunk waits before it is
   * answered with 503, which Neuroglancer asks again (the service worker waits no longer than 290 s).
   */
  constructor(
    private readonly pixel: () => number | null,
    private readonly holdMs = 240_000,
    private readonly everyMs = 150,
  ) {}
  needs(voxel: number): boolean {
    const px = this.pixel();
    return px === null || voxel * FINER > px;
  }
  /** calls `look` again and again until the returned function is called */
  private watch(look: () => void): () => void {
    this.looks.add(look);
    this.timer ??= setInterval(() => [...this.looks].forEach((f) => f()), this.everyMs);
    return () => {
      this.looks.delete(look);
      if (this.looks.size) return;
      clearInterval(this.timer);
      this.timer = undefined;
    };
  }
  /**
   * `run` reads a chunk whose voxels are `voxel` um wide; its signal fires when the chunk is put aside or given up. Only a chunk that a view
   * needed since it was asked for is put aside: one that no view needed was asked for by somebody else, and is read.
   */
  async read<T>(voxel: number, run: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    let needed = this.needs(voxel);
    for (;;) {
      if (needed) await this.back(voxel, signal);
      const stop = new AbortController();
      const off = this.watch(() => {
        const now = this.needs(voxel);
        if (signal?.aborted || (needed && !now)) stop.abort();
        needed ||= now;
      });
      try {
        return await run(stop.signal);
      } catch (e) {
        if (signal?.aborted || !stop.signal.aborted) throw e;
      } finally {
        off();
      }
    }
  }
  private back(voxel: number, signal?: AbortSignal): Promise<void> {
    if (!signal?.aborted && this.needs(voxel)) return Promise.resolve();
    const since = Date.now();
    return new Promise((go, no) => {
      const off = this.watch(() => {
        const late = Date.now() - since > this.holdMs;
        if (signal?.aborted || late) {
          off();
          no(new VolumeError(503, 'no view needs this level now', true));
        } else if (this.needs(voxel)) {
          off();
          go();
        }
      });
    });
  }
}
