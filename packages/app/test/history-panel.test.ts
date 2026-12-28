import { describe, expect, it } from 'vitest';
import type { Rec } from '../../annotate/src/records.js';
import { historyTexts } from '../src/modes/history-panel.js';

const MODEL = { source: 'pseudo', tool: 'cellpose', tool_version: '3.0.10' };
const at = (h: number, m = 0) => new Date(2026, 11, 26, h, m).toISOString();
const rec = (n: number, by: string, kind: string, when: string, more: Record<string, unknown> = {}): Rec =>
  ({ id: `hist${n}0000`, shape: 's1', by, at: when, kind, ...more }) as Rec;
const NOW = new Date(2026, 11, 27);

describe('the history of a shape in the panel (#451)', () => {
  it('one plain line, then each step, oldest first', () => {
    const records = [
      rec(2, 'Ben', 'shape.name', at(11, 5)),
      rec(1, 'Ana', 'shape.outline', at(9, 30), { from: MODEL }),
      rec(3, 'Ben', 'comment.add', at(11, 6), { text: 'Is this the edge?' }), // a comment is not a step of the history
    ];
    expect(historyTexts({ records, was: { source: 'human', annotator: 'Ana' }, earlier: null }, NOW)).toEqual({
      line: 'Drafted by a model (cellpose 3.0.10), edited by two people.',
      steps: ['Dec 26, 09:30 · Ana changed the outline or fill', 'Dec 26, 11:05 · Ben changed the name'],
    });
  });
  it('a shape on a picture beside the image says so (#461)', () => {
    const line = (on?: string) =>
      historyTexts({ records: [], was: { source: 'human', annotator: 'Ana' }, earlier: null, ...(on ? { on } : {}) }, NOW).line;
    expect(line('photo')).toBe(`${line()} Drawn on the photo.`);
  });
  it('a shape nobody edited: the line alone, from its own record', () => {
    expect(historyTexts({ records: [], was: MODEL, earlier: null }, NOW)).toEqual({
      line: 'Drafted by a model (cellpose 3.0.10).',
      steps: [],
    });
    expect(historyTexts({ records: [], was: { source: 'human', annotator: 'anonymous' }, earlier: null }, NOW).line).toBe(
      'Drafted by a person.',
    );
  });
  it('a shape that is in the labels of others too (#469) says whose, that they share the comments, and whose outline is another', () => {
    const t = historyTexts({ records: [], was: MODEL, earlier: null, also: ['ben'] }, NOW);
    expect(t.also).toBe('Also in the labels of ben, with the same comments.');
    expect(historyTexts({ records: [], was: MODEL, earlier: null, also: ['ben', 'cara', 'dan\u202e'] }, NOW).also).toBe(
      'Also in the labels of ben, cara and dan?, with the same comments.',
    );
    expect(historyTexts({ records: [], was: MODEL, earlier: null, also: ['ben'], otherOutline: ['ben'] }, NOW).also).toBe(
      'Also in the labels of ben, with the same comments and another outline.',
    );
    expect(historyTexts({ records: [], was: MODEL, earlier: null, also: ['ben', 'cara'], otherOutline: ['cara'] }, NOW).also).toBe(
      'Also in the labels of ben and cara, with the same comments. cara has another outline.',
    );
    expect(historyTexts({ records: [], was: MODEL, earlier: null, also: [] }, NOW)).not.toHaveProperty('also');
  });
  it('an edit of an older file (edited_by, #254) is one step of a kind that is not known', () => {
    const t = historyTexts({ records: [rec(1, 'Cy', 'shape.color', at(12))], was: MODEL, earlier: { by: 'Dee', at: at(8) } }, NOW);
    expect(t).toEqual({
      line: 'Drafted by a model (cellpose 3.0.10), edited by two people.',
      steps: ['Dec 26, 08:00 · Dee edited it', 'Dec 26, 12:00 · Cy changed the color'],
    });
  });
  it('names from a file are text: cut, with signs that turn the line around shown as "?"', () => {
    const long = { source: 'human', annotator: 'x'.repeat(300) };
    const t = historyTexts({ records: [rec(1, 'ab\u202eba', 'shape.class', at(10), { from: long })], was: null, earlier: null }, NOW);
    expect(t.line).toBe(`Drafted by ${'x'.repeat(80)}..., edited by ab?ba.`);
    expect(t.steps).toEqual(['Dec 26, 10:00 · ab?ba changed the label']);
    // the name and version of a model too
    const tool = { source: 'pseudo', tool: 'cell\u202epose', tool_version: 'v'.repeat(300) };
    expect(historyTexts({ records: [], was: tool, earlier: null }, NOW).line).toBe(`Drafted by a model (cell?pose ${'v'.repeat(80)}...).`);
  });
  it("a draft by a person names the shape's author, who drew it, before its record", () => {
    const was = { source: 'human', annotator: 'p1' }; // after a merge without the name it had, or an older file with its editor's
    expect(historyTexts({ records: [], was, earlier: null, author: 'Ana' }, NOW).line).toBe('Drafted by Ana.');
    expect(historyTexts({ records: [], was: null, earlier: null }, NOW).line).toBe('It is not known who drafted it.');
  });
});
