import { describe, expect, it } from 'vitest';
import { cutAxis, type ViewState } from '../src/view.js';

const at = (s: Partial<ViewState>) => cutAxis(s as ViewState);
const r = Math.SQRT1_2;

describe('the axis a plane is square to', () => {
  it('follows the layout', () => {
    expect([at({}), at({ layout: 'xz' }), at({ layout: 'yz' }), at({ layout: '4panel' })]).toEqual(['z', 'y', 'x', 'z']);
  });
  it('follows quarter turns', () => {
    expect(at({ crossSectionOrientation: [r, 0, 0, r] })).toBe('y');
    expect(at({ crossSectionOrientation: [0, r, 0, r] })).toBe('x');
    expect(at({ crossSectionOrientation: [0, 0, r, r] })).toBe('z');
    expect(at({ crossSectionOrientation: [0.5, -0.5, 0.5, 0.5] })).toBe('y');
  });
  it('is none for a plane cut at an angle', () => {
    expect(at({ crossSectionOrientation: [0.42616, 0.37883, -0.53357, 0.62465] })).toBeNull();
  });
  it('is named after the axes on display', () => {
    expect(at({ displayDimensions: ['z', 'y', 'x'] })).toBe('x');
  });
});
