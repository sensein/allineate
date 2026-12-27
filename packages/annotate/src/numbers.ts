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

/** the highest number of each label, as a file and a view keep it: by a short code of the label, so that the text of a label that went stays out */
export type MostNumbers = Record<string, number>;
const MOST = 2000; // labels in such a list
const CODE = /^[0-9a-f]{8}$/;

/** the short code of a label: FNV-1a, 32 bits, of its labelKey in UTF-8. Two labels with one code only skip numbers */
export function labelCode(label: ShapeLabel): string {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(labelKey(label))) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** The highest number that each label ever got on this image. Shapes that are there are given with each call. */
export class ShapeNumbers {
  private readonly used = new Map<string, number>();
  /** a number was given since the last clear(): a file that is written now has to say so */
  given = false;
  clear(): void {
    this.used.clear();
    this.given = false;
  }
  /** what a file or a view kept (untrusted: only codes and numbers are read) */
  take(kept: unknown): void {
    if (!kept || typeof kept !== 'object') return;
    for (const [k, v] of Object.entries(kept).slice(0, MOST)) if (CODE.test(k)) raise(this.used, k, v);
  }
  /** to keep with the shapes: the highest number of each label. `over`: only where the shapes that are there do not show it */
  most(shapes: Iterable<Pick<Numbered, 'label' | 'number'>>, over = false): MostNumbers {
    const there = new Map<string, number>();
    for (const s of shapes) keep(there, s.label, s.number);
    const all = new Map(this.used);
    if (!over) for (const [k, n] of there) raise(all, k, n);
    const out = [...all].filter(([k, n]) => !over || n > (there.get(k) ?? 0));
    return Object.fromEntries(out.sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, MOST));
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
  /** the number of the next shape with this label. It counts as given from now on, also when the drawing is undone */
  next(label: ShapeLabel, shapes: Iterable<Pick<Numbered, 'label' | 'number'>>): number {
    const k = labelKey(label);
    let n = this.used.get(labelCode(label)) ?? 0;
    for (const s of shapes) if ((s.number ?? 0) > n && labelKey(s.label) === k) n = s.number!;
    keep(this.used, label, n + 1);
    this.given = true;
    return n + 1;
  }
  /** numbers for the shapes that have none (older files and links), in the order of drawing, after those in use. Changes them in place */
  fill(shapes: readonly Numbered[], others: Iterable<Pick<Numbered, 'label' | 'number'>> = []): void {
    const none = inOrder(shapes.filter((s) => !shapeNumber(s.number)));
    if (!none.length) return;
    const most = new Map(this.used);
    for (const s of [...shapes, ...others]) keep(most, s.label, s.number);
    for (const s of none) keep(most, s.label, (s.number = (most.get(labelCode(s.label)) ?? 0) + 1));
  }
}
function keep(most: Map<string, number>, label: ShapeLabel, number: unknown): void {
  raise(most, labelCode(label), number);
}
function raise(most: Map<string, number>, k: string, number: unknown): void {
  const n = shapeNumber(number);
  if (n && n > (most.get(k) ?? 0)) most.set(k, n);
}
