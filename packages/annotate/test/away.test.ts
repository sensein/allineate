import { describe, expect, it } from 'vitest';
import { awayKinds, awayText, fileHere, noneAway, readTalk, stillAway, withoutTalk, type Away, type Rec } from '../src/index.js';

// what a reload could not bring back, with the shapes and labels of a file (#254, with #506)
const none = { comments: [], earlier: [], sets: 0 };
describe('a file after a reload', () => {
  const both: Away = { ...none, comments: ['c1', 'c2'], shapes: ['s1', 's2'] };
  it('names its shapes, its labels and its comments, in short words when only one kind is missing', () => {
    expect(awayText(both)).toBe('The saved file has 2 shapes and 2 comments that the reload could not bring back');
    expect(awayText({ ...none, shapes: ['s1'] })).toBe('The saved file has 1 shape that the reload could not bring back');
    expect(awayText({ ...none, labels: true })).toBe('The saved file has labels that no shape holds. The reload could not bring them back');
    expect(awayText({ ...none, comments: ['c1'], earlier: ['w c1'], shapes: ['s1', 's2', 's3'], labels: true })).toBe(
      'The saved file has 3 shapes, 1 comment, 1 earlier text of comments and labels that no shape holds. The reload could not bring them back',
    );
    expect(awayText({ ...none, shapes: ['s1'], sets: 1 })).toBe(
      'The saved file has 1 shape and 1 other label set that the reload could not bring back',
    );
    expect(awayText({ ...none, comments: ['c1', 'c2', 'c3'] })).toBe('The saved file has 3 comments that the reload could not bring back');
    expect(awayKinds(both)).toBe('shapes and comments');
    expect(awayKinds({ ...none, earlier: ['w c1'], shapes: ['s1'], labels: true })).toBe('shapes, labels and comments');
    expect(awayKinds({ ...none, shapes: ['s1'] })).toBe('shapes');
  });
  it('counts as away without comments, too', () => {
    expect(noneAway({ ...none, shapes: ['s1'] })).toBe(false);
    expect(noneAway({ ...none, labels: true })).toBe(false);
    expect(noneAway({ ...none, shapes: [] })).toBe(true);
  });
  it('is here again only with the shapes of the file, and its labels when a file brought some', () => {
    expect(fileHere({ ...none, shapes: ['s1', 's2'] }, ['s1', 's2'], false)).toBeNull();
    expect(fileHere(both, ['s2', 'other'], false)).toEqual({ ...none, comments: ['c1', 'c2'], shapes: ['s1'] }); // the comments are stillAway's
    expect(fileHere({ ...none, shapes: ['s1'], labels: true }, ['s1'], false)).toEqual({ ...none, labels: true });
    expect(fileHere({ ...none, shapes: ['s1'], labels: true }, ['s1'], true)).toBeNull();
    expect(fileHere(null, ['s1'], true)).toBeNull();
    const talk: Away = { ...none, comments: ['c1'] };
    expect(fileHere(talk, ['s1'], true)).toBe(talk);
  });
  it('keeps its shapes and labels away when only its comments come back', () => {
    const add = { id: 'c1', shape: 's1', by: 'Ana', at: '2026-12-25T21:18:13.123Z', kind: 'comment.add', text: 'x' } as Rec;
    expect(stillAway({ ...none, comments: ['c1'], shapes: ['s1'], labels: true }, [[add]])).toEqual({
      ...none,
      shapes: ['s1'],
      labels: true,
    });
  });
  it('is kept in the tab as checked ids, and stays when there is no room for the comments', () => {
    const kept = { asset: null, of: [], changed: [], mine: [], away: { ...none, comments: ['c1'], shapes: ['s1', 's2'], labels: true } };
    expect(readTalk(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(readTalk({ ...kept, away: { ...none, shapes: ['s1', 3, null, 's1'], labels: 'yes' } })!.away).toEqual({
      ...none,
      shapes: ['s1'],
      labels: true,
    });
    expect(readTalk({ ...kept, away: { ...none, shapes: 's1' } })!.away).toBeNull();
    expect(withoutTalk(kept)!.away).toEqual(kept.away);
  });
});
