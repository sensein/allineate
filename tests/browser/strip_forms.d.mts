type Vec3 = [number, number, number];
type Form = 'old' | 'new';
type Store = Map<string, Uint8Array<ArrayBuffer>>;
export interface StripChange {
  shape?: readonly number[];
  value?: (z: number, y: number, x: number) => number;
  fix?: { scale: number[]; shift: number[] } | null;
  filled?: boolean;
  was?: string | null;
  earlier?: string[] | null;
}
export function strip(form: Form, i: number, was?: string | null, change?: StripChange): Store;
export function filledStrip(i: number, was?: string | null): Store;
export const BEFORE: number;
export function listOf(id: string, store: Store, q: URLSearchParams): string;
export const SHAPE: Vec3;
export const SP: Vec3;
export const H: number;
export const STATED: Vec3[];
export const TRUE: Vec3[];
export const FIX: { scale: number[]; shift: number[] }[];
export const JOIN: {
  knots: [number, number, number, number][];
  stains: { NN: { h: number; strips: [number, number, number, number][]; seams: [number, number, number, 0 | 1 | 2, number, number][] } };
};
