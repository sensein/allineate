import { describe, expect, it } from 'vitest';
import { awayKinds, awayText, commentsBack, fileBack, noneAway, readTalk, withoutTalk, type Away } from '../src/index.js';

// what a reload could not bring back, with the shapes and labels of a file (#254, with #506)
describe('a file after a reload', () => {
  const both: Away = { comments: 2, earlier: 0, shapes: ['s1', 's2'] };
  it('names its shapes, its labels and its comments, in short words when only one kind is missing', () => {
    expect(awayText(both)).toBe('The saved file has 2 shapes and 2 comments that the reload could not bring back');
    expect(awayText({ comments: 0, earlier: 0, shapes: ['s1'] })).toBe('The saved file has 1 shape that the reload could not bring back');
    expect(awayText({ comments: 0, earlier: 0, labels: true })).toBe(
      'The saved file has labels that no shape holds. The reload could not bring them back',
    );
    expect(awayText({ comments: 1, earlier: 1, shapes: ['s1', 's2', 's3'], labels: true })).toBe(
      'The saved file has 3 shapes, 1 comment, 1 earlier text of comments and labels that no shape holds. The reload could not bring them back',
    );
    expect(awayText({ comments: 3, earlier: 0 })).toBe('The saved file has 3 comments that the reload could not bring back');
    expect(awayKinds(both)).toBe('shapes and comments');
    expect(awayKinds({ comments: 0, earlier: 1, shapes: ['s1'], labels: true })).toBe('shapes, labels and comments');
    expect(awayKinds({ comments: 0, earlier: 0, shapes: ['s1'] })).toBe('shapes');
  });
  it('counts as away without comments, too', () => {
    expect(noneAway({ comments: 0, earlier: 0, shapes: ['s1'] })).toBe(false);
    expect(noneAway({ comments: 0, earlier: 0, labels: true })).toBe(false);
    expect(noneAway({ comments: 0, earlier: 0, shapes: [] })).toBe(true);
  });
  it('is back when the file is opened again, and only what that file has', () => {
    expect(fileBack(both, ['s1', 's2'], false)).toBeNull();
    expect(fileBack(both, ['s2', 'other'], false)).toEqual({ comments: 2, earlier: 0, shapes: ['s1'] }); // another file: its comments stay away
    expect(fileBack({ ...both, labels: true }, ['s1', 's2'], false)).toEqual({ comments: 2, earlier: 0, labels: true });
    expect(fileBack({ comments: 2, earlier: 1 }, [], false)).toBeNull(); // comments only: as #506 has it
    expect(fileBack({ ...both, labels: true }, ['s1', 's2'], true)).toBeNull();
    expect(fileBack(null, ['s1'], true)).toBeNull();
  });
  it('keeps its shapes and labels away when only its comments come back', () => {
    expect(commentsBack(both)).toEqual({ comments: 0, earlier: 0, shapes: ['s1', 's2'] });
    expect(commentsBack({ comments: 2, earlier: 1 })).toBeNull();
    expect(commentsBack({ comments: 0, earlier: 0, labels: true })).toEqual({ comments: 0, earlier: 0, labels: true });
  });
  it('is kept in the tab as checked ids, and stays when there is no room for the comments', () => {
    const kept = { of: [], changed: [], mine: [], away: { comments: 1, earlier: 0, shapes: ['s1', 's2'], labels: true } };
    expect(readTalk(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(readTalk({ ...kept, away: { comments: 0, earlier: 0, shapes: ['s1', 3, null, 's1'], labels: 'yes' } })!.away).toEqual({
      comments: 0,
      earlier: 0,
      shapes: ['s1'],
      labels: true,
    });
    expect(readTalk({ ...kept, away: { comments: 0, earlier: 0, shapes: 's1' } })!.away).toEqual({ comments: 0, earlier: 0 });
    expect(withoutTalk(kept)!.away).toEqual(kept.away);
  });
});
