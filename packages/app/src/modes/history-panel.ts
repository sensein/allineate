// The history of the selected shape (issue #451), in its box in the right panel of Annotate: one plain line, such as "Drafted by a model,
// edited by two people", and under it each step, oldest first. What the records are is in packages/annotate/src/history.ts; names come
// from files and are shown as text only, cut and with their invisible characters shown (shownText).
import { historyLine, historySteps, type Earlier, type Made } from '../../../annotate/src/history.js';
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
}

/** what the box says of a shape's history: the line, then each step, oldest first */
export function historyTexts(hist: ShapeHistory, now: Date = new Date()): { line: string; steps: string[] } {
  return {
    line: historyLine(hist.records, hist.was, hist.earlier, shownText, hist.author),
    steps: historySteps(hist.records, hist.earlier).map(
      (s) => `${s.at ? timeText(s.at, now) + ' · ' : ''}${writerText(shownText(s.by))} ${s.what}`,
    ),
  };
}
/** the line above the steps; null for a shape drawn here, whose author the box names */
export function historyBox(hist: ShapeHistory | undefined, now: Date = new Date()): HTMLElement | null {
  if (!hist) return null;
  const { line, steps } = historyTexts(hist, now);
  return h('div', { id: 'hw-history' }, h('p', {}, line), ...(steps.length ? [h('ol', {}, ...steps.map((s) => h('li', {}, s)))] : []));
}
