// Segmentations as virtual volumes, regenerated from a link. A segmentation layer's source URL carries the run parameters
// (model, level, box, z slab, exposure, image source, or Python code and view) as its volume id, so whoever opens a shared
// link recomputes it on demand and nothing has to be uploaded. This is the stable interface for that: the page supplies
// how to compute a run (SegBackend), the store keeps results (cache policy in volumes.ts), names volumes and serves them.
import { VolumeError, type VolumeClaim, type VolumeProvider } from './host.js';
import { CLAIM } from './protocol.js';
import {
  CACHE_POLICY,
  Lru,
  assembleLabels,
  decodeParams,
  encodeParams,
  segInfo,
  sourceUrlsHave,
  splitSegId,
  volumeIdOf,
  volumeSourceUrl,
  type Box3,
  type LabelBlock,
  type SegGeometry,
} from './volumes.js';

/** Run parameters: a JSON object with a `kind` (model family, reference model, `py`, ...). */
export interface SegParams {
  kind: string;
  [k: string]: unknown;
}

/** How the page computes a segmentation run. */
export interface SegBackend<P extends SegParams = SegParams> {
  /** size, resolution and voxel offset of the result (from the image source's pyramid; no model run) */
  geometry(params: P): Promise<SegGeometry>;
  /** run the model (on the first request of a volume this page did not compute itself) */
  compute(params: P): Promise<LabelBlock[]>;
  /** false: do not run it yet (a link carrying Python code waits for the person's approval) -> 403 */
  allowed?(id: string, params: P): boolean;
  /** called when a request was refused because `allowed` said no (e.g. to ask for approval) */
  onBlocked?(id: string, params: P): void;
  /** called when a run starts because a request needs it (regeneration from a link) */
  onRegenerate?(id: string, params: P): void;
  /**
   * kinds whose voxels the page renders itself (painted labels from an edit list): the labels of `box` (global voxels,
   * x fastest), or null for a kind that is computed and kept as blocks
   */
  render?(params: P, box: Box3, geometry: SegGeometry): Promise<Uint32Array | null> | Uint32Array | null;
  /**
   * source URLs (or volume ids) of the layers in the page's view: their results are kept whatever `maxResults` says (a
   * view with more segmentation layers than that would otherwise recompute them, and re-run Python, on every pan)
   */
  displayed?(): Iterable<string>;
  /**
   * kinds whose labels live in the page session (painted labels, see `render`): whether this page holds the labels of
   * `params`, or null for a kind that is computed from its parameters. A volume of such a kind is claimed only for the exact
   * stamped URL in the page's layer list (a stamp names one page's revision), so two pages painting the same document
   * never answer for each other.
   */
  sessionLabels?(params: P): boolean | null;
}

export class SegmentationStore<P extends SegParams = SegParams> {
  /** volume id -> result (or the run computing it); a failed run stays until invalidated, so it is not retried per chunk */
  readonly results: Lru<string, Promise<LabelBlock[]>>;
  private readonly geom = new Lru<string, Promise<SegGeometry>>(64);

  constructor(
    readonly backend: SegBackend<P>,
    /** site root, the directory that serves sw.js (virtual volumes live under `<base>virtual/seg/`) */
    readonly base: string,
    maxResults: number = CACHE_POLICY.MAX_SEG_RESULTS,
  ) {
    this.results = new Lru(maxResults, () => this.displayedIds());
  }

  /** Volume ids (without stamps) of the segmentation layers in the view. */
  displayedIds(): Set<string> {
    const out = new Set<string>();
    for (const s of this.backend.displayed?.() ?? []) {
      const v = volumeIdOf(s);
      if (v && v.which !== 'seg') continue;
      out.add(splitSegId(v ? v.id : s).id);
    }
    return out;
  }

  /** The volume id of a run. */
  static idOf(params: SegParams): string {
    return encodeParams(params);
  }

  /** The run parameters of a volume id (with or without its stamp); throws when it is not a segmentation id. */
  static paramsOf<T extends SegParams = SegParams>(idFull: string): T {
    const p = decodeParams<T>(splitSegId(idFull).id);
    if (!p || typeof p !== 'object' || typeof p.kind !== 'string') throw new Error('not segmentation parameters');
    return p;
  }

  /** Layer source URL of a volume id. */
  sourceUrl(id: string): string {
    return volumeSourceUrl('seg', id, this.base);
  }

  /** Keep a result this page computed and return the layer source URL that serves it. */
  put(params: P, blocks: LabelBlock[]): string {
    const id = SegmentationStore.idOf(params);
    this.results.set(id, Promise.resolve(blocks));
    return this.sourceUrl(id);
  }

  /** Whether the result (or the run computing it) is in memory. */
  holds(idFull: string): boolean {
    return this.results.has(splitSegId(idFull).id);
  }

  /** Whether this page may not compute the volume yet (`allowed` says no) and does not hold it. */
  blocked(idFull: string): boolean {
    if (this.holds(idFull) || !this.backend.allowed) return false;
    try {
      return !this.backend.allowed(splitSegId(idFull).id, SegmentationStore.paramsOf<P>(idFull));
    } catch {
      return false;
    }
  }

  /**
   * A request for this volume was refused for want of approval (here, or in another page that shows it): if this page may
   * not compute it either, ask its person too (`onBlocked`, which asks once). Returns whether it did.
   */
  noteRefused(idFull: string): boolean {
    if (!this.blocked(idFull)) return false;
    this.backend.onBlocked?.(splitSegId(idFull).id, SegmentationStore.paramsOf<P>(idFull));
    return true;
  }

  /**
   * This page's claim on a segmentation volume, given the source URLs of its layers. Computed kinds: holds the result >
   * shows it (any stamp; blocked while it waits for approval) > none. Painted kinds (`sessionLabels`): only the exact
   * stamped URL counts: holds when this page holds those labels, in its layers when it would rebuild them from the link.
   */
  claim(idFull: string, urls: readonly string[]): VolumeClaim {
    let P: P;
    try {
      P = SegmentationStore.paramsOf<P>(idFull);
    } catch {
      return { rank: CLAIM.none };
    }
    const own = this.backend.sessionLabels?.(P) ?? null;
    if (own !== null) return { rank: sourceUrlsHave(urls, 'seg', idFull, true) ? (own ? CLAIM.holds : CLAIM.inLayers) : CLAIM.none };
    if (this.holds(idFull)) return { rank: CLAIM.holds };
    if (!sourceUrlsHave(urls, 'seg', idFull)) return { rank: CLAIM.none };
    return this.blocked(idFull) ? { rank: CLAIM.inLayers, blocked: true } : { rank: CLAIM.inLayers };
  }

  /**
   * 421 (not here) when this page neither holds nor shows the volume: the worker then asks the other pages again. Only when
   * the page lists its layers (`displayed`). Painted kinds only while the exact stamped URL is in the layers: an older
   * revision may be shown by another tab that opened a link to it (and rebuilds it from there), never answered with this
   * page's newer labels.
   */
  private checkHere(idFull: string, P: P): void {
    if (!this.backend.displayed) return;
    const painted = (this.backend.sessionLabels?.(P) ?? null) !== null;
    const here = painted
      ? sourceUrlsHave([...this.backend.displayed()], 'seg', idFull, true)
      : this.holds(idFull) || this.displayedIds().has(splitSegId(idFull).id);
    if (!here) throw new VolumeError(421, 'this page neither holds nor shows this segmentation volume');
  }

  /** Drop results (all, or one volume id) so the next request recomputes them. Returns the ids dropped. */
  invalidate(only: string | null = null): string[] {
    const ids = this.results.keys().filter((id) => !only || id === only);
    for (const id of ids) {
      this.results.delete(id);
      this.geom.delete(id);
    }
    return ids;
  }

  private params(id: string): P {
    try {
      return SegmentationStore.paramsOf<P>(id);
    } catch {
      throw new VolumeError(404, 'not a segmentation volume id');
    }
  }

  private geometry(id: string, P: P): Promise<SegGeometry> {
    let g = this.geom.get(id);
    if (!g) {
      g = this.backend.geometry(P);
      this.geom.set(id, g);
      g.catch(() => this.geom.delete(id));
    }
    return g;
  }

  /** The blocks of a volume: the kept result, or a run started now from the parameters in its id. */
  blocks(id: string, P: P): Promise<LabelBlock[]> {
    let r = this.results.get(id);
    if (!r) {
      if (this.backend.allowed && !this.backend.allowed(id, P)) {
        this.backend.onBlocked?.(id, P);
        throw new VolumeError(403, 'this segmentation layer comes from a link that carries Python code: review and approve it to run it');
      }
      this.backend.onRegenerate?.(id, P);
      r = this.backend.compute(P);
      this.results.set(id, r);
    }
    return r;
  }

  /** The virtual volume of a segmentation id (`<params>[.<stamp>]`), for VolumeHost. */
  provider(idFull: string): VolumeProvider {
    const { id } = splitSegId(idFull);
    return {
      info: async () => {
        const P = this.params(id);
        this.checkHere(idFull, P);
        return segInfo(await this.geometry(id, P));
      },
      chunk: async (_scale, box) => {
        const P = this.params(id);
        this.checkHere(idFull, P);
        const g = await this.geometry(id, P);
        const own = this.backend.render ? await this.backend.render(P, box, g) : null;
        if (own) return own;
        return assembleLabels(await this.blocks(id, P), box, g.vo);
      },
    };
  }
}
