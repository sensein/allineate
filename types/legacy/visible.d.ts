// Types for demo/visible.js (issue #158, field-of-view visibility), imported by tests as '@legacy/visible.js'.
export interface FovLabel {
  id: string;
  group: string;
  text: string;
  term: string | null;
  ontology: string | null;
  iri: string | null;
  max_um_per_px: number | null;
  min_fov_um: number;
  content: string;
  feature: string;
  needs_region: boolean;
}
export interface FovRules {
  schema: string;
  version: number;
  labels: FovLabel[];
}
export interface Content {
  tissue?: number;
  wm?: number;
  cortex?: number;
  cells?: number;
  vessels?: number;
  level?: number;
  checked?: string[];
}
export interface Visible {
  labels: { id: string; text: string; term: string | null }[];
  basis: 'scale' | 'scale+model';
  checked?: string[];
  scaleOnly?: string[];
  unchecked?: string[];
  stale?: boolean;
}
export interface ViewScale {
  umPerPx: number;
  fovUm: number;
  center: { x: number; y: number; z: number } | null;
}
export function scaleVisible(label: FovLabel, umPerPx: number, fovUm: number): boolean;
export function viewScale(
  state: { dimensions?: Record<string, [number, string]>; crossSectionScale?: number; position?: number[] } | null,
  panel: { width: number; height: number } | null,
): ViewScale | null;
export function runMatchesView(last: unknown, view: ViewScale | null): boolean;
export function contentFromRun(last: unknown): Content | null;
export function visibleLabels(
  rules: FovRules,
  opts: { umPerPx: number; fovUm: number; content?: Content | null; stale?: boolean },
): Visible;
export function visibleText(res: Visible): string;
