// Types for the tracing module packages/app/site/trace-ui.js, as far as the tests drive it (packages/app/test/saved-shapes.test.ts, #539).
import type { SavedTrace } from '../../packages/app/src/saved-shapes.js';
import type { KeptTalk, Rec } from '../../packages/annotate/src/comments.js';

export interface TraceState {
  sets?: number;
}
export interface TraceApi extends SavedTrace<TraceState> {
  readonly rev: number;
  readonly asLoaded: boolean;
  readonly waiting: number;
  readonly coming: number;
  readonly touched: boolean;
  readonly did: string;
  info(): { grid: unknown; edits: number; doc: string };
  clear(): void;
  loadJson(text: string, replace?: boolean): Promise<{ blocks: number; outlines: number }>;
  loadFile(f: File): Promise<{ blocks: number; outlines: number }>;
  /** what is picked in the panel */
  set(o: { annotator?: string }): unknown;
  isOf(asset: string | null, used?: boolean): Promise<boolean>;
  exportJson(o?: { anonymous?: boolean }): Promise<string>;
  exportAll(o?: { anonymous?: boolean; names?: boolean }): Promise<{ asset: string | null; role: string | null; text: string }[]>;
  trace(points: number[][], axis: string, spec?: object, o?: object): Promise<unknown>;
  edit(id: string, op: object): Promise<unknown>;
  shapes(): { id: string; vertices: number[][] }[];
  records(id: string): readonly Rec[];
  settled(): Promise<void>;
  unsaved(): { count: number } | null;
  mark(): unknown;
  saved(m: unknown, first?: boolean): void;
  away(all?: boolean): string | null;
  /** outlines in the view whose shapes are not in the list (#580) */
  readonly notListed: { shapes: number; how: 'ask' | 'soon' | 'lost' | 'stay' };
  draft(): { asset: string; count: number; state: TraceState } | null;
  savedTalk(): KeptTalk;
  savedOutlines(layers: readonly object[]): { name: string; ids: Set<string>; outlines: { id: string }[] } | null;
}
export function installTrace(deps: Record<string, unknown>): {
  api: TraceApi;
  /** looks for outlines whose shapes are not in the list, and redraws them (#580) */
  wake(agreed?: boolean): Promise<void>;
  serve(P: unknown, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, vo: number[], id: string): Promise<unknown>;
};
