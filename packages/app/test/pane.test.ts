// The Python pane beside the viewer (issue #218): stored state, size limits, keyboard resizing.
import { describe, expect, it } from 'vitest';
import {
  PANE_BIG_STEP,
  PANE_MIN_W,
  PANE_STEP,
  VIEWER_MIN,
  clampPane,
  defaultPane,
  nudgePane,
  parsePane,
  serializePane,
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
