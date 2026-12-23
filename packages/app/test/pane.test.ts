// The Python pane beside the viewer (issue #218): stored state, size limits, keyboard resizing.
import { describe, expect, it } from 'vitest';
import {
  PANE_BIG_STEP,
  PANE_MIN_H,
  PANE_MIN_W,
  PANE_STEP,
  VIEWER_MIN,
  clampPane,
  defaultPane,
  nextListWidth,
  nudgePane,
  parseListWidth,
  parsePane,
  serializePane,
  stepListWidth,
} from '../src/modes/pane.js';

describe('pane state', () => {
  it('defaults to open at the default size', () => {
    expect(parsePane(null)).toEqual(defaultPane());
    expect(parsePane('')).toEqual({ open: true, w: 0, h: 0 });
  });
  it('round-trips through storage', () => {
    const s = { open: false, w: 512, h: 300 };
    expect(parsePane(serializePane(s))).toEqual(s);
  });
  it('ignores malformed values', () => {
    expect(parsePane('not json')).toEqual(defaultPane());
    expect(parsePane('null')).toEqual(defaultPane());
    expect(parsePane('[1]')).toEqual({ open: true, w: 0, h: 0 });
    expect(parsePane('{"open":"no","w":-4,"h":"big"}')).toEqual({ open: true, w: 0, h: 0 });
    expect(parsePane('{"open":false,"w":1e999}')).toEqual({ open: false, w: 0, h: 0 });
    expect(parsePane('{"w":420.6}')).toEqual({ open: true, w: 421, h: 0 });
    expect(parsePane('{"open":tru')).toEqual(defaultPane()); // a truncated write
    expect(parsePane('"open"')).toEqual(defaultPane());
  });
  it('raises stored sizes below the minimum to the minimum (a stored 5 px must not hide the pane)', () => {
    expect(parsePane('{"open":true,"w":5,"h":5}')).toEqual({ open: true, w: PANE_MIN_W, h: PANE_MIN_H });
    expect(parsePane(serializePane({ open: true, w: 1, h: 2 }))).toEqual({ open: true, w: PANE_MIN_W, h: PANE_MIN_H });
  });
  it('keeps a stored size above what the window allows (the grid caps it on screen, so a wider window gets it back)', () => {
    expect(parsePane('{"w":5000,"h":5000}')).toEqual({ open: true, w: 5000, h: 5000 });
  });
});

describe('pane size', () => {
  it('stays between the minimum and what leaves the viewer its minimum', () => {
    expect(clampPane(100, 1400, PANE_MIN_W)).toBe(PANE_MIN_W);
    expect(clampPane(5000, 1400, PANE_MIN_W)).toBe(1400 - VIEWER_MIN);
    expect(clampPane(500, 1400, PANE_MIN_W)).toBe(500);
  });
  it('keeps the minimum when the window is too small for both', () => {
    expect(clampPane(500, 400, PANE_MIN_W)).toBe(PANE_MIN_W);
  });
});

describe('arrow keys on the handle', () => {
  it('beside the viewer: Left widens, Right narrows, Shift takes big steps', () => {
    expect(nudgePane(400, 'ArrowLeft', false, false)).toBe(400 + PANE_STEP);
    expect(nudgePane(400, 'ArrowRight', false, false)).toBe(400 - PANE_STEP);
    expect(nudgePane(400, 'ArrowLeft', true, false)).toBe(400 + PANE_BIG_STEP);
    expect(nudgePane(400, 'ArrowUp', false, false)).toBeNull();
  });
  it('below the viewer: Up makes it taller, Down shorter', () => {
    expect(nudgePane(300, 'ArrowUp', false, true)).toBe(300 + PANE_STEP);
    expect(nudgePane(300, 'ArrowDown', true, true)).toBe(300 - PANE_BIG_STEP);
    expect(nudgePane(300, 'ArrowLeft', false, true)).toBeNull();
    expect(nudgePane(300, 'Enter', false, true)).toBeNull();
  });
});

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
