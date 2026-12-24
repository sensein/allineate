import { describe, expect, it } from 'vitest';
import { chipText, labelName, placeText, planeMarks, umPerPixel, zoomBy, type Region } from '../src/modes/annotate-bars.js';

const shape = (o: Partial<Region>): Region => ({
  id: 'a',
  axis: 'z',
  plane: 10,
  color: '#ffa028',
  label: { text: 'white_matter', source: 'list' },
  hidden: false,
  chosen: false,
  ...o,
});

describe('chipText', () => {
  const base = { tool: 'freehand', label: 'Cortex', fill: false, cut: false, selected: null, touch: false };
  it('says what the tool does, with and without a fill', () => {
    expect(chipText({ ...base, tool: 'edit' }).title).toBe('Select');
    expect(chipText(base).text).toMatch(/^Drag to draw a line\./);
    expect(chipText({ ...base, fill: true, cut: true })).toMatchObject({
      title: 'Freehand: Cortex, cut out',
      text: expect.stringMatching(/closed and filled/),
    });
    expect(chipText({ ...base, cut: true }).title).toBe('Freehand: Cortex'); // nothing is cut without a fill
  });
  it('names the selected shape', () => {
    expect(chipText({ ...base, tool: 'edit', selected: shape({}) }).title).toBe('White matter selected');
  });
  it('speaks of fingers where there is no keyboard', () => {
    const t = chipText({ ...base, tool: 'polygon', touch: true }).text;
    expect(t).toMatch(/^Tap the corners\./);
    expect(t).not.toMatch(/Enter|Space|Click/);
  });
  it('says that one labels blind', () => {
    expect(chipText({ ...base, blind: true }).text).toMatch(/results of software are hidden/);
  });
});

it('labelName writes a list label as words and leaves typed text as it is', () => {
  expect(labelName({ text: 'white_matter', source: 'list' })).toBe('White matter');
  expect(labelName({ text: 'layer_x', source: 'text' })).toBe('Layer_x');
});

describe('planeMarks', () => {
  it('has one mark for each plane with shapes, in the colors of the labels', () => {
    const m = planeMarks(
      [shape({}), shape({ color: '#3c8cff' }), shape({ plane: 90 }), shape({ axis: 'y' }), shape({ plane: 200 })],
      'z',
      0,
      100,
    );
    expect(m).toEqual([
      { plane: 10, at: 10, colors: ['#ffa028', '#3c8cff'], n: 2 },
      { plane: 90, at: 90, colors: ['#ffa028'], n: 1 },
    ]);
  });
  it('joins planes that lie on each other on the track, and takes a volume of one plane', () => {
    expect(planeMarks([shape({ plane: 500 }), shape({ plane: 501 })], 'z', 0, 9999)).toMatchObject([{ n: 2 }]);
    expect(planeMarks([shape({ plane: 0 })], 'z', 0, 0)).toMatchObject([{ at: 0 }]);
  });
});

describe('place, scale and zoom', () => {
  const v = (unit: string, zoom = 2) => ({
    navigationState: {
      zoomFactor: { value: zoom },
      displayDimensionRenderInfo: { value: { canonicalVoxelPhysicalSize: 5e-6, displayDimensionUnits: [unit, unit, unit] } },
    },
  });
  it('gives micrometers of a pixel, and nothing for an image without a size', () => {
    expect(umPerPixel(v('m'))).toBeCloseTo(10);
    expect(umPerPixel(v(''))).toBeNull();
    expect(umPerPixel(null)).toBeNull();
  });
  it('zooms', () => {
    const a = v('m');
    zoomBy(a, 0.5);
    expect(a.navigationState.zoomFactor.value).toBe(1);
    expect(() => zoomBy(null, 2)).not.toThrow();
  });
  it('writes x and y of the place, whatever the order of the axes', () => {
    expect(placeText(['z', 'y', 'x'], [1, 5817.9, 42428.2])).toBe('y 5,817  x 42,428');
    expect(placeText(['x', 'y'], [Number.NaN, 3])).toBe('y 3');
  });
});
