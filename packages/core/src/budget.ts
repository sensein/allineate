// Work a shared link (or project file) may start without a click (security review #26, L2; issue #69). A page regenerates
// the segmentation layers of a link from their run parameters on the first chunk request. RunBudget decides which of
// those runs start on their own and which wait for the person: at most a few per page, never one that downloads model
// weights (reference models, and exported networks, #15: see runWeights in runschema.ts), and traced outlines only in small
// numbers (their fill loads Python). Python runs are not counted here: they always wait for the person's review
// (ng-hook.js). Runs the page computed itself, or the person approved, always start.
// Pure: the page asks `check` from a claim (no side effect) and `take` when a run really starts.
import type { RunWeights } from './runschema.js';

export const RUN_BUDGET = {
  /** runs that start without asking, per page (a page is one opened link or project file) */
  autoRuns: 3,
  /** traced outlines a link may redraw without asking */
  traceOutlines: 20,
  /** their bounding boxes in label voxels, all together */
  traceVoxels: 8_000_000,
} as const;
export type RunBudgetLimits = { [K in keyof typeof RUN_BUDGET]: number };

/** A run a request wants to start. */
export interface RunRequest {
  kind: string;
  /** what it would download first: model weights (reference models, exported networks) or Python (Pyodide) */
  download?: 'weights' | 'pyodide' | null;
  /** the weights (download 'weights'): which model, at which precision, how large (runWeights) */
  weights?: RunWeights | null;
  /** traced labels: outlines to fill and their bounding-box voxels */
  outlines?: number;
  voxels?: number;
}

/** Why a run waits for the person: over the automatic budget, model weights to download, too many traced outlines. */
export type RunWait = 'budget' | 'weights' | 'outlines';

export class RunBudget {
  private readonly approved = new Set<string>();
  private readonly auto = new Set<string>();
  readonly limits: RunBudgetLimits;

  constructor(limits: Partial<RunBudgetLimits> = {}) {
    this.limits = { ...RUN_BUDGET, ...limits };
  }

  /** Runs that start whatever the budget: computed on this page, or approved by the person. Ids without their stamp. */
  approve(...ids: string[]): void {
    for (const id of ids) this.approved.add(id);
  }

  isApproved(id: string): boolean {
    return this.approved.has(id);
  }

  /** How many runs started without asking. */
  get used(): number {
    return this.auto.size;
  }

  /** Would this run start now? null: yes; otherwise why it waits for the person. No side effect. */
  check(id: string, r: RunRequest): RunWait | null {
    if (this.approved.has(id) || this.auto.has(id)) return null;
    if (r.download === 'weights') return 'weights';
    if ((r.outlines ?? 0) > this.limits.traceOutlines || (r.voxels ?? 0) > this.limits.traceVoxels) return 'outlines';
    return this.auto.size >= this.limits.autoRuns ? 'budget' : null;
  }

  /** A run starts: counted against the budget unless it was approved. Returns `check`'s answer (a waiting run is not counted). */
  take(id: string, r: RunRequest): RunWait | null {
    const why = this.check(id, r);
    if (!why && !this.approved.has(id)) this.auto.add(id);
    return why;
  }
}

/** One sentence for the person on why a run waits (for the prompt and the 403 reply). */
export function runWaitText(why: RunWait, r: RunRequest, limits: RunBudgetLimits = RUN_BUDGET): string {
  const w = r.weights;
  if (why === 'weights' && w && w.what === 'onnx') {
    const mb = (b: number) => `${(b / 1e6).toFixed(1)} MB`;
    const size = w.bytes ? mb(w.bytes) : 'size not given';
    // the location may come from the page's ?weights= base: shown as text, shortened
    const from = w.from ? (w.from.length > 160 ? w.from.slice(0, 157) + '...' : w.from) : "this site's weights location";
    const fallback = w.fallbackBytes ? `; ${mb(w.fallbackBytes)} of fp32 weights instead on a device without fp16 support` : '';
    return `it downloads the ${w.precision ?? 'fp32'} weights of the exported network ${w.model} (${size}, from ${from}${fallback}) before it runs`;
  }
  if (why === 'weights') return 'it downloads reference-model weights (tens of MB, from Hugging Face) before it runs';
  if (why === 'outlines') {
    const v = ((r.voxels ?? 0) / 1e6).toFixed(1);
    return (
      `it redraws ${r.outlines ?? '?'} traced outlines (${v}M voxels), more than the ${limits.traceOutlines} outlines and ` +
      `${limits.traceVoxels / 1e6}M voxels drawn without asking; drawing loads Python (Pyodide)`
    );
  }
  return `a link starts at most ${limits.autoRuns} layers without asking`;
}
