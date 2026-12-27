// The number of a shape: "Cortex 2" is the second shape that was drawn with the label Cortex. The shape keeps it, whatever happens to
// others, so a comment or a message that names a shape stays true. It is for people only: the id says which shape it is, and two files
// that are joined can both hold a Cortex 2.
import { labelKey } from './labels.js';
import { isRec } from './records.js';
import { sanitizeLabel, shapeNumber, type ShapeLabel } from './trace.js';

export interface Numbered {
  id: string;
  label: ShapeLabel;
  number?: number;
  created?: string;
}

/** the order of drawing. One without a time comes first; at the same time the ids decide */
export function inOrder<T extends { id: string; created?: string }>(shapes: readonly T[]): T[] {
  return shapes
    .map((s) => ({ s, t: Date.parse(s.created ?? '') || 0 }))
    .sort((a, b) => a.t - b.t || (a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : 0))
    .map((x) => x.s);
}

/** The highest number that each label used. It holds those of shapes that are gone; those of shapes that are there are given with each call. */
export class ShapeNumbers {
  private readonly used = new Map<string, number>();
  clear(): void {
    this.used.clear();
  }
  /** a shape goes, or gets another label: its number is not given again */
  gone(label: ShapeLabel, number: unknown): void {
    keep(this.used, label, number);
  }
  /** what the records of a file say about shapes that went, or had another label */
  read(records: unknown): void {
    for (const r of Array.isArray(records) ? records : []) {
      if (!isRec(r)) continue;
      const label = r.kind === 'shape.delete' || r.kind === 'shape.class' ? sanitizeLabel(r.label) : null;
      if (label) this.gone(label, r.number);
    }
  }
  /** the number of the next shape with this label */
  next(label: ShapeLabel, shapes: Iterable<Pick<Numbered, 'label' | 'number'>>): number {
    const k = labelKey(label);
    let n = this.used.get(k) ?? 0;
    for (const s of shapes) if ((s.number ?? 0) > n && labelKey(s.label) === k) n = s.number!;
    return n + 1;
  }
  /** numbers for the shapes that have none (older files and links), in the order of drawing, after those in use. Changes them in place */
  fill(shapes: readonly Numbered[], others: Iterable<Pick<Numbered, 'label' | 'number'>> = []): void {
    const none = inOrder(shapes.filter((s) => !shapeNumber(s.number)));
    if (!none.length) return;
    const most = new Map(this.used);
    for (const s of [...shapes, ...others]) keep(most, s.label, s.number);
    for (const s of none) keep(most, s.label, (s.number = (most.get(labelKey(s.label)) ?? 0) + 1));
  }
}
function keep(most: Map<string, number>, label: ShapeLabel, number: unknown): void {
  const k = labelKey(label);
  const n = shapeNumber(number);
  if (n && n > (most.get(k) ?? 0)) most.set(k, n);
}
