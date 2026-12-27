// Types for the About panel demo/about.js (issue #444), so tests can check its grouping, its search and its address.
export type Piece = string | { href: string; text: string } | { name: string };
export interface Entry {
  src: unknown;
  long?: boolean;
  parts: Piece[];
  license?: string;
  lines: Piece[][];
  sub?: Entry[];
  cls?: string;
}
export interface Section {
  key: string;
  title?: string;
  minor?: boolean;
  intro?: string;
  note?: string;
  long?: boolean;
  bare?: boolean;
  entries: Entry[];
  after?: Piece[];
}
export interface Category {
  key: string;
  name: string;
  sections: Section[];
}
export const CATEGORIES: { key: string; name: string }[];
export const PLACES: Record<string, string>;
export function unplaced(c: Record<string, unknown>): string[];
export function grouped(c: unknown, site?: { commit?: string }): Category[];
export function words(q: string): string[];
export function entryText(e: Entry): string;
export function matches(e: Entry, w: string[]): boolean;
export function counts(cats: Category[], w: string[]): Record<string, number>;
export function aboutIn(search: string): string | null;
export function withAbout(href: string, key: string | null): string;
export function siteCommit(v: unknown, path: string): string;
