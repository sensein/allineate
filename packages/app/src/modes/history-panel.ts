// The history of the selected shape (issue #451), in its box in the right panel of Annotate: one plain line, such as "Drafted by a model,
// edited by two people", and under it each step, oldest first. What the records are is in packages/annotate/src/history.ts; names come
// from files and are shown as text only, cut and with their invisible characters shown (shownText).
import { historyLine, historySteps, type Earlier, type Kept, type Made } from '../../../annotate/src/history.js';
import type { Rec } from '../../../annotate/src/records.js';
import { shownText } from '../../../annotate/src/project.js';
import { timeText, writerText } from './comments-panel.js';
import { h } from './dom.js';

/** what the panel gets of a shape of a file: its history records, the record of its voxels, an edit of an older file (#254), who drew it */
export interface ShapeHistory {
  records: readonly Rec[];
  was: Made | null;
  earlier: Earlier | null;
  author?: string;
  /** a model found it, and this person kept it (#450) */
  kept?: Kept;
  /** in a merged file (#469): whose labels have copies of this shape, with the same comments */
  also?: readonly string[];
  /** of those, whose copy has another outline */
  otherOutline?: readonly string[];
  /** the picture beside the first image that it was drawn on, such as "photo" (#461) */
  on?: string;
}

const listText = (n: readonly string[]): string => (n.length === 1 ? n[0]! : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`);
/**
 * "Also in the labels of Ben, with the same comments.", for the copies of a shape in a merged file (#469), and whose copy has another
 * outline; '' when there are none
 */
export function alsoText(names: readonly string[] = [], other: readonly string[] = []): string {
  const n = names.map((x) => shownText(x));
  const o = other.map((x) => shownText(x));
  if (!n.length) return '';
  if (o.length && o.length === n.length) return `Also in the labels of ${listText(n)}, with the same comments and another outline.`;
  const theirs = o.length ? ` ${listText(o)} ${o.length === 1 ? 'has' : 'have'} another outline.` : '';
  return `Also in the labels of ${listText(n)}, with the same comments.${theirs}`;
}

/** what the box says of a shape's history: the line, then each step, oldest first */
export function historyTexts(hist: ShapeHistory, now: Date = new Date()): { line: string; steps: string[]; also?: string } {
  return {
    line:
      historyLine(hist.records, hist.was, hist.earlier, shownText, hist.author, hist.kept) + (hist.on ? ` Drawn on the ${hist.on}.` : ''),
    steps: historySteps(hist.records, hist.earlier, hist.kept).map(
      (s) => `${s.at ? timeText(s.at, now) + ' · ' : ''}${writerText(shownText(s.by))} ${s.what}`,
    ),
    ...(hist.also?.length ? { also: alsoText(hist.also, hist.otherOutline) } : {}),
  };
}
/** the line above the steps; null for a shape drawn here, whose author the box names */
export function historyBox(hist: ShapeHistory | undefined, now: Date = new Date()): HTMLElement | null {
  if (!hist) return null;
  const { line, steps, also } = historyTexts(hist, now);
  return h(
    'div',
    { id: 'hw-history' },
    h('p', {}, line),
    ...(also ? [h('p', { className: 'hw-history-also' }, also)] : []),
    ...(steps.length ? [h('ol', {}, ...steps.map((s) => h('li', {}, s)))] : []),
  );
}
