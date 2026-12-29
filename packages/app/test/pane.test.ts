import { describe, expect, it } from 'vitest';
import { nextListWidth, parseListWidth, stepListWidth } from '../src/modes/pane.js';

describe("Explore's left panel (issue #272)", () => {
  it('starts as the full list, also with an unknown stored value', () => {
    expect([null, '', 'wide', 'thumbs', 'closed'].map(parseListWidth)).toEqual(['list', 'list', 'list', 'thumbs', 'closed']);
  });
  it('the handle steps through the widths and stops at the ends; the key goes round', () => {
    expect([stepListWidth('list', 1), stepListWidth('thumbs', 1), stepListWidth('closed', 1)]).toEqual(['thumbs', 'closed', 'closed']);
    expect([stepListWidth('closed', -1), stepListWidth('thumbs', -1), stepListWidth('list', -1)]).toEqual(['thumbs', 'list', 'list']);
    expect([nextListWidth('list'), nextListWidth('thumbs'), nextListWidth('closed')]).toEqual(['thumbs', 'closed', 'list']);
  });
});
