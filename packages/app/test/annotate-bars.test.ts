import { describe, expect, it } from 'vitest';
import {
  chipText,
  fillText,
  labelName,
  lockedText,
  placeText,
  markAt,
  planeMarks,
  umPerPixel,
  zoomBy,
  type Region,
} from '../src/modes/annotate-bars.js';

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
  it('cuts a long name or label, which would lie over the whole image', () => {
    const long = 'n'.repeat(256);
    expect(chipText({ ...base, tool: 'edit', selected: shape({}), name: long }).title).toBe(`${'n'.repeat(40)}... selected`);
    expect(chipText({ ...base, label: long, fill: true, cut: true }).title).toBe(`Freehand: ${'n'.repeat(40)}..., cut out`);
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

describe('markAt', () => {
  const marks = [100, 110, 500].map((plane) => ({ plane, at: plane / 10, colors: ['#fff'], n: 1 })); // 40, 44 and 200 px on a track of 400
  const at = (x: number, from = 0) => markAt(marks, x, 400, from)?.plane ?? null;
  it('takes the nearest mark that a finger can mean, and none far away', () => {
    expect([at(41), at(43), at(190), at(66), at(67), at(150)]).toEqual([100, 110, 500, 110, null, null]);
    expect(markAt([], 10, 400, 0)).toBeNull();
  });
  it('goes on to the next one in reach when the plane is already that of a mark there', () => {
    expect([at(41, 100), at(41, 110), at(200, 500), at(41, 500)]).toEqual([110, 100, 500, 100]);
  });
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

describe('the button for the fill', () => {
  const r = { id: 'a', axis: 'z', plane: 1, color: '#fff', label: { text: 'cortex' }, hidden: false, chosen: true };
  it('says what it will do, also for a cut-out', () => {
    expect(fillText(r)).toBe('Close and fill');
    expect(fillText({ ...r, closed: true })).toBe('Fill');
    expect(fillText({ ...r, closed: true, fill: true })).toBe('Remove fill');
    expect(fillText({ ...r, mode: 'subtract' })).toBe('Close and cut out');
    expect(fillText({ ...r, mode: 'subtract', closed: true })).toBe('Cut out');
    expect(fillText({ ...r, mode: 'subtract', closed: true, fill: true })).toBe('Remove cut');
  });
  it('says why a shape cannot be changed: a shape from a file can be, but for what its file needs (#254)', () => {
    const chip = (selected: Region) =>
      chipText({ tool: 'edit', label: '', fill: false, cut: false, selected, touch: false, blind: false }).text;
    expect(lockedText(r)).toBe('');
    expect(lockedText({ ...r, loaded: true })).toBe('');
    expect(chip({ ...r, loaded: true })).toMatch(/^Drag a point/);
    expect(lockedText({ ...r, filling: true })).toBe('It is still being filled.');
    const holes = { ...r, loaded: true, fixed: 'It has holes or more than one piece, so its outline and fill stay as loaded.' };
    expect(lockedText({ ...holes, keeps: ['outline', 'fill'] })).toBe(holes.fixed);
    expect(chip({ ...holes, keeps: ['outline', 'fill'] })).toBe(holes.fixed);
    // a line whose label set did not split into its shapes: it can be moved, not filled
    const line = {
      ...r,
      loaded: true,
      fixed: 'The voxels of label set regions are not its shapes painted in order, so it cannot be filled.',
    };
    expect(lockedText({ ...line, keeps: ['fill'] })).toBe(line.fixed);
    expect(chip({ ...line, keeps: ['fill'] })).toMatch(/^Drag a point/);
  });
});
