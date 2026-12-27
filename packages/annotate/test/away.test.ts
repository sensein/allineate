import { describe, expect, it } from 'vitest';
import {
  alsoAway,
  awayKinds,
  awayText,
  bothAway,
  fileHere,
  noneAway,
  notBackText,
  readTalk,
  stillAway,
  withMissing,
  withoutTalk,
  type Away,
  type Rec,
} from '../src/index.js';

// what a reload could not bring back, with the shapes and labels of a file (#254, with #506)
const none = { comments: [], earlier: [], sets: 0 };
describe('a file after a reload', () => {
  const both: Away = { ...none, comments: ['c1', 'c2'], shapes: ['s1', 's2'] };
  it('names its shapes, its labels and its comments, in short words when only one kind is missing', () => {
    expect(awayText(both)).toBe('The saved file has 2 shapes and 2 comments that the reload could not bring back');
    expect(awayText({ ...none, shapes: ['s1'] })).toBe('The saved file has 1 shape that the reload could not bring back');
    expect(awayText({ ...none, labels: ['d1'] })).toBe(
      'The saved file has labels that no shape holds. The reload could not bring them back',
    );
    expect(awayText({ ...none, comments: ['c1'], earlier: ['w c1'], shapes: ['s1', 's2', 's3'], labels: ['d1', 'd2'] })).toBe(
      'The saved file has 3 shapes, 1 comment, 1 earlier text of comments and labels that no shape holds. The reload could not bring them back',
    );
    expect(awayText({ ...none, shapes: ['s1'], sets: 1 })).toBe(
      'The saved file has 1 shape and 1 other label set that the reload could not bring back',
    );
    expect(awayText({ ...none, comments: ['c1', 'c2', 'c3'] })).toBe('The saved file has 3 comments that the reload could not bring back');
    expect(awayKinds(both)).toBe('shapes and comments');
    expect(awayKinds({ ...none, earlier: ['w c1'], shapes: ['s1'], labels: ['d1'] })).toBe('shapes, labels and comments');
    expect(awayKinds({ ...none, shapes: ['s1'] })).toBe('shapes');
  });
  it('joins what is missing for two reasons, each once (#539)', () => {
    expect(bothAway(null, both)).toBe(both);
    expect(bothAway(both, null)).toBe(both);
    expect(bothAway(null, null)).toBeNull();
    expect(
      bothAway({ ...both, sets: 2 }, { ...none, comments: ['c2', 'c3'], shapes: ['s2'], labels: ['d1'], sets: 1, unknown: true }),
    ).toEqual({
      comments: ['c1', 'c2', 'c3'],
      earlier: [],
      sets: 2,
      unknown: true,
      shapes: ['s1', 's2'],
      labels: ['d1'],
    });
    expect(bothAway(none, { ...none, comments: ['c1'] })).toEqual({ ...none, comments: ['c1'] });
  });
  it('counts as away without comments, too', () => {
    expect(noneAway({ ...none, shapes: ['s1'] })).toBe(false);
    expect(noneAway({ ...none, labels: ['d1'] })).toBe(false);
    expect(noneAway({ ...none, shapes: [], labels: [] })).toBe(true);
  });
  it('is here again only with the shapes of the file, and its labels only with that file (its doc_id)', () => {
    expect(fileHere({ ...none, shapes: ['s1', 's2'] }, ['s1', 's2'], [])).toBeNull();
    expect(fileHere(both, ['s2', 'other'], [])).toEqual({ ...none, comments: ['c1', 'c2'], shapes: ['s1'] }); // the comments are stillAway's
    expect(fileHere({ ...none, shapes: ['s1'], labels: ['d1'] }, ['s1'], [])).toEqual({ ...none, labels: ['d1'] });
    expect(fileHere({ ...none, shapes: ['s1'], labels: ['d1'] }, ['s1'], ['other'])).toEqual({ ...none, labels: ['d1'] }); // another file
    expect(fileHere({ ...none, shapes: ['s1'], labels: ['d1'] }, ['s1'], ['d1'])).toBeNull();
    expect(fileHere({ ...none, labels: ['d1', 'd2'] }, [], ['d2', 'd2'])).toEqual({ ...none, labels: ['d1'] });
    expect(fileHere(null, ['s1'], ['d1'])).toBeNull();
    const talk: Away = { ...none, comments: ['c1'] };
    expect(fileHere(talk, ['s1'], ['d1'])).toBe(talk);
  });
  it('says which shapes did not come back, in words for a reload, and nothing when all did', () => {
    expect(notBackText({})).toBe('');
    expect(notBackText({ 'too few points': 0 })).toBe('');
    expect(notBackText({ 'over the limit of 500 outlines per link': 10 })).toBe(
      '10 shapes did not come back: over the limit of 500 outlines.',
    );
    expect(notBackText({ 'over the link limit of 64M voxels': 1, 'too few points': 2 })).toBe(
      '1 shape did not come back: over the limit of 64M voxels. 2 shapes did not come back: too few points.',
    );
    expect(notBackText({}, true)).toBe('Shapes filled with ng.trace.fill come back with the usual fill.');
  });
  it('says which shapes wait for approval, and what else is not here (#531)', () => {
    expect(awayText({ ...none, waiting: 60 })).toBe('60 shapes wait for your approval in the bar above');
    expect(awayText({ ...none, waiting: 1, comments: ['c1'] })).toBe(
      '1 shape waits for your approval in the bar above. The saved file has 1 comment that the reload could not bring back',
    );
    expect(noneAway({ ...none, waiting: 2 })).toBe(false);
    expect(awayKinds({ ...none, waiting: 2 })).toBe(''); // said apart
    expect(awayKinds({ ...none, waiting: 2, shapes: ['s1'] })).toBe('shapes');
  });
  it('keeps the shapes drawn here for the reload, also without the comments (#531)', () => {
    const kept = { asset: null, of: [], changed: [], mine: [], own: ['d1', 'd2'], away: null };
    expect(readTalk(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(readTalk({ ...kept, own: ['d1', 4, 'd1'] })!.own).toEqual(['d1']);
    expect(readTalk({ ...kept, own: [] })).toEqual({ asset: null, of: [], changed: [], mine: [], away: null });
    expect(withoutTalk(kept)).toEqual(kept); // too little room, or a view without the shapes: the next page names those that do not come
  });
  it('adds saved shapes that are not on screen in one place, whatever the cause, and they are here again with fileHere (#531)', () => {
    expect(withMissing(null, [])).toBeNull();
    const a = { ...none, comments: ['c1'] };
    expect(withMissing(a, [])).toBe(a);
    expect(withMissing(null, ['d1', 'd1'])).toEqual({ ...none, shapes: ['d1'] });
    expect(withMissing({ ...a, shapes: ['f1'] }, ['d1', 'f1'])).toEqual({ ...a, shapes: ['f1', 'd1'] });
    expect(fileHere(withMissing(null, ['d1', 'd2']), ['d1'], [])).toEqual({ ...none, shapes: ['d2'] });
  });
  it('counts each comment once when the same file comes twice', () => {
    const add = { id: 'c1', shape: 's1', by: 'Ana', at: '2026-12-25T21:18:13.123Z', kind: 'comment.add', text: 'x' } as Rec;
    expect(alsoAway(alsoAway(null, [add]), [add]).comments).toEqual(['c1']);
  });
  it('keeps its shapes and labels away when only its comments come back', () => {
    const add = { id: 'c1', shape: 's1', by: 'Ana', at: '2026-12-25T21:18:13.123Z', kind: 'comment.add', text: 'x' } as Rec;
    expect(stillAway({ ...none, comments: ['c1'], shapes: ['s1'], labels: ['d1'] }, [[add]])).toEqual({
      ...none,
      shapes: ['s1'],
      labels: ['d1'],
    });
  });
  it('is kept in the tab as checked ids, and stays when there is no room for the comments', () => {
    const kept = { asset: null, of: [], changed: [], mine: [], away: { ...none, comments: ['c1'], shapes: ['s1', 's2'], labels: ['d1'] } };
    expect(readTalk(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(readTalk({ ...kept, away: { ...none, shapes: ['s1', 3, null, 's1'], labels: ['d1', 7, 'd1'] } })!.away).toEqual({
      ...none,
      shapes: ['s1'],
      labels: ['d1'],
    });
    expect(readTalk({ ...kept, away: { ...none, labels: true } })!.away).toBeNull();
    expect(readTalk({ ...kept, away: { ...none, shapes: 's1' } })!.away).toBeNull();
    expect(withoutTalk(kept)!.away).toEqual(kept.away);
  });
});
