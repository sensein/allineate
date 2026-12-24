import { expect, it } from 'vitest';
import { TraceStore, type Edit } from '../src/trace.js';

it('a rewrite changes every step of the history and keeps what it does not change', () => {
  const e = (id: number): Edit => ({ id, task: 'regions', box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null });
  const s = new TraceStore();
  const [a, b] = [e(1), e(2)];
  s.add(a);
  s.add(b);
  s.undo();
  s.rewrite((x) => (x.id === 1 ? { ...x, task: 'layers' } : x));
  expect(s.edits.map((x) => x.task)).toEqual(['layers']);
  const first = s.edits[0];
  s.redo();
  expect(s.edits[0]).toBe(first);
  expect(s.edits[1]).toBe(b);
});
