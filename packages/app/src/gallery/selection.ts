// The choice of a gallery (issue #703): which items are shown, and which are chosen. Pure, no DOM.
// The chosen set survives paging, filters (the host shows a shorter list), and re-ordering. It is given in the order shown, and what the
// filters hide follows in list order.

export type SelectMode = 'many' | 'one' | 'none';
export type Point = readonly [number, number];

export class Selection {
  /** what the host shows now, in its order */
  private shown: readonly string[] = [];
  /** the order of everything, the filtered ones too */
  private order: readonly string[] = [];
  private readonly picked = new Set<string>();
  /** removed from view in the gallery */
  private readonly removed = new Set<string>();
  /** "show only chosen": what was chosen when it was asked for, so that taking one off does not make the others move */
  private only: ReadonlySet<string> | null = null;
  /** the last one touched: where a range starts */
  private anchor: string | null = null;

  constructor(readonly mode: SelectMode = 'many') {}

  /** `all`: everything in its order, also what the filters leave out */
  setItems(shown: readonly string[], all: readonly string[] = shown): void {
    this.shown = shown;
    this.order = all;
  }
  /** what the gallery shows, over all its pages */
  view(): string[] {
    return this.shown.filter((id) => !this.removed.has(id) && (!this.only || this.only.has(id)));
  }
  has(id: string): boolean {
    return this.picked.has(id);
  }
  /** in the order shown, then what the filters hide in list order; one that the host no longer lists comes last */
  chosen(): string[] {
    // a filtered list can have an order of its own
    return [...new Set([...this.shown, ...this.order, ...this.picked])].filter((id) => this.picked.has(id));
  }
  /** chosen, and left out by the host's filters */
  outOfSight(): number {
    const shown = new Set(this.shown);
    return [...this.picked].filter((id) => !shown.has(id)).length;
  }
  get removedCount(): number {
    return this.removed.size;
  }
  get onlyChosen(): boolean {
    return !!this.only;
  }

  add(ids: readonly string[]): void {
    if (this.mode === 'none' || !ids.length) return;
    if (this.mode === 'one') {
      this.picked.clear();
      this.picked.add(ids.at(-1)!);
    } else for (const id of ids) this.picked.add(id);
  }
  drop(ids: readonly string[]): void {
    for (const id of ids) this.picked.delete(id);
  }
  toggle(id: string): void {
    this.anchor = id;
    if (this.picked.has(id)) this.drop([id]);
    else this.add([id]);
  }
  /** from the last one touched to this one, across pages; without a start it is a toggle */
  range(id: string): void {
    const view = this.view();
    const a = this.anchor === null ? -1 : view.indexOf(this.anchor);
    const b = view.indexOf(id);
    if (this.mode !== 'many' || a < 0 || b < 0) return this.toggle(id);
    this.add(view.slice(Math.min(a, b), Math.max(a, b) + 1));
    this.anchor = id;
  }
  /** all that the filters leave, on every page */
  all(): void {
    if (this.mode === 'many') this.add(this.view());
  }
  none(): void {
    this.picked.clear();
  }
  invert(): void {
    if (this.mode !== 'many') return;
    for (const id of this.view()) if (!this.picked.delete(id)) this.picked.add(id);
  }
  /** the chosen ones in view leave the view, and are chosen no more */
  removeChosen(): void {
    for (const id of this.view()) if (this.picked.delete(id)) this.removed.add(id);
  }
  bringBack(): void {
    this.removed.clear();
    this.only = null;
  }
  showOnlyChosen(on: boolean): void {
    this.only = on ? new Set(this.picked) : null;
  }
}

export const PAGE_SIZES = [12, 24, 48, 96] as const;
export const pageCount = (n: number, size: number): number => Math.max(1, Math.ceil(n / size));
export const clampPage = (page: number, n: number, size: number): number => Math.max(0, Math.min(page, pageCount(n, size) - 1));
export const pageItems = <T>(items: readonly T[], page: number, size: number): T[] => items.slice(page * size, (page + 1) * size);

/** even-odd rule; the polygon closes itself */
export function inPolygon([x, y]: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
