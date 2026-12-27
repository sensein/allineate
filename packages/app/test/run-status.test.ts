import { describe, expect, it } from 'vitest';
import { keyWaits } from '../src/modes/busy.js';
import { doneText, partDone, stepText, timeText } from '../src/modes/run-status.js';

const key = (k: string, o: Partial<KeyboardEvent> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...o,
});

describe('what a run says about itself (#450)', () => {
  it('gives a part only when it is known', () => {
    expect(partDone({ step: 'compute' })).toBeNull();
    expect(partDone({ step: 'read', done: 0, total: 0 })).toBeNull();
    expect(partDone({ done: NaN, total: 4 })).toBeNull();
    expect(partDone({ done: 1, total: 4 })).toBe(0.25);
    expect(partDone({ done: 9, total: 4 })).toBe(1);
  });
  it('names the step', () => {
    expect(stepText({})).toBe('Running …');
    expect(stepText({ step: 'python' })).toBe('Loading Python …');
    expect(stepText({ step: 'read' })).toBe('Reading the image …');
    expect(stepText({ step: 'read', done: 3, total: 12 })).toBe('Reading the image: 3 of 12 files');
    expect(stepText({ step: 'tile', done: 3, total: 12 })).toBe('Part 4 of 12');
    expect(stepText({ step: 'code', done: 0.4, total: 1, text: 'smoothing' })).toBe('smoothing: 40 %');
    expect(stepText({ step: 'code', done: 0.4, total: 1, text: ' ' })).toBe('Computing: 40 %');
    expect(stepText({ step: 'code', done: 0.4, total: 1, text: 'x'.repeat(500) }).length).toBeLessThan(100);
  });
  it('says how long it took', () => {
    expect([doneText(0.4), doneText(12.4), doneText(75)]).toEqual(['Done in under a second.', 'Done in 12 s.', 'Done in 1 min 15 s.']);
    expect(timeText(59.9)).toBe('59 s');
  });
});
describe('keys while Python runs', () => {
  it('lets the image move and zoom, and text be copied', () => {
    for (const k of ['ArrowLeft', '+', '-', ' ', 'Tab', 'Escape', 'd']) expect(keyWaits(key(k), false)).toBe(false);
    expect(keyWaits(key('c', { ctrlKey: true }), false)).toBe(false);
    expect(keyWaits(key('5'), true)).toBe(false);
  });
  it('holds what changes shapes, planes, tools or saves', () => {
    for (const k of ['Delete', 'Backspace', 'r', 'f', '1', 'PageUp', ',', '.']) expect(keyWaits(key(k), false)).toBe(true);
    expect(keyWaits(key('ArrowLeft', { shiftKey: true }), false)).toBe(true);
    expect(keyWaits(key('ArrowLeft', { shiftKey: true }), true)).toBe(false);
    for (const k of ['s', 'z', 'Z', 'y']) expect(keyWaits(key(k, { metaKey: true }), true)).toBe(true);
  });
});
