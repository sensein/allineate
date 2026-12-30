// How images without colors of their own are shown (issue #374): the shader and the settings, without a viewer.
import { describe, expect, it } from 'vitest';
import {
  FILE_CHANNELS_MAX,
  fileNgState,
  GRAY_RANGE,
  grayDisplay,
  grayShader,
  grayTrack,
  isColorShader,
  isGrayShader,
  openedControls,
  ownFileShader,
  presetShader,
  sanitizeState,
  windowControl,
  withGrayDisplay,
  withGrayOpened,
  type VolumeInfo,
} from '../src/index.js';
import { SEE_THROUGH } from '../src/lightness.js';

const ONE = { channel: 0, channels: 1 };
const all = [grayShader(1), grayShader(1, true), ...Array.from({ length: 7 }, (_, i) => grayShader(i + 2))];
const controlsIn = (s: string) => [...s.matchAll(/^#uicontrol \w+ (\w+)/gm)].map((m) => m[1]!);

describe('the shader of a gray image', () => {
  it('is one that the page writes, and only as it writes it', () => {
    for (const s of all) {
      expect(isGrayShader(s)).toBe(true);
      expect(isColorShader(s)).toBe(false);
      expect(presetShader('image', s)).toBe(s);
      expect(presetShader('image', s.replace(/\n/g, '\n\n  '))).toBe(s);
      for (const [was, is] of [
        ['return; }', 'return; return; }'],
        ['* u;', '* u * u;'],
        ['void main() {', 'void main() { float a;'],
        ['v1', 'v2'],
      ] as const)
        if (s.includes(was)) expect(ownFileShader(s.replace(was, is))).toBeNull();
      // the tag alone is not enough
      expect(ownFileShader(`${s.split('\n')[0]}\nvoid main() { emitGrayscale(1.0); }`)).toBeNull();
    }
    expect(presetShader('segmentation', grayShader(1))).toBeNull();
  });
  it('is the one of today when a link brings that of before, which left empty places to a coarser level', () => {
    const now = grayShader(1, true);
    const before = now.replace(SEE_THROUGH, 'discard;');
    expect(before).toContain('== 0.0) discard;');
    expect(ownFileShader(before)).toBe(now);
  });
  it('has every control once, with its default, and the channel number behind it when there are several', () => {
    expect(controlsIn(grayShader(1))).toEqual(['value', 'color', 'fire', 'brightness', 'contrast', 'gamma']);
    const many = controlsIn(grayShader(20));
    expect(many).toHaveLength(FILE_CHANNELS_MAX * 7);
    expect(new Set(many).size).toBe(many.length);
    expect(many.slice(7, 14)).toEqual(['value1', 'color1', 'fire1', 'show1', 'brightness1', 'contrast1', 'gamma1']);
    for (const [lo, hi, , normal] of Object.values(GRAY_RANGE)) expect(normal >= lo && normal <= hi).toBe(true);
  });
  it('names no control where one is declared: a check box is `false` or `true` there', () => {
    for (const s of all)
      for (const k of controlsIn(s))
        expect(s.split('\n').filter((l) => !l.startsWith('#') && new RegExp(`(float|vec3|bool) ${k}\\b`).test(l))).toEqual([]);
  });
  it('a link may carry all settings of eight channels', () => {
    const at = (channel: number) => ({ channel, channels: 8 });
    let c: Record<string, unknown> = {};
    for (let i = 0; i < 8; i++)
      c = withGrayDisplay(
        c,
        { black: i, white: 90 + i, color: '#12345f', fire: true, show: false, brightness: 0.1, contrast: 2, gamma: 0.5 },
        at(i),
        'uint16',
      );
    expect(Object.keys(c)).toHaveLength(56);
    const id = 'aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
    const layer = {
      type: 'image',
      name: 'image',
      source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${id}/`,
      shader: grayShader(8),
      shaderControls: c,
    };
    const ctx = {
      site: 'https://here/',
      zarrIds: new Set<string>(),
      models: new Set<string>(),
      openZarrs: new Set([id]),
    };
    const r = sanitizeState({ layers: [layer] }, ctx);
    expect(r.ask).toEqual([]);
    expect(r.state.layers![0]).toMatchObject({ shader: grayShader(8), shaderControls: c });
    // the values of a 64-bit image are text: digits alone
    const value0 = (a: string) => ({ value0: { range: [a, '900'] } });
    const kept = (a: string) =>
      sanitizeState({ layers: [{ ...layer, shaderControls: value0(a) }] }, ctx).state.layers![0]!.shaderControls ?? {};
    expect(kept('100')).toEqual(value0('100'));
    for (const odd of ['-1', '1;', 'x', '18446744073709551616', '']) expect(kept(odd)).toEqual({});
  });
});

describe('the settings of a channel', () => {
  const opened = { value: windowControl([100, 900, 20, 1020]) };
  it('are read from the controls of its layer; what is missing or no setting is the default', () => {
    const plain = { show: true, color: '#ffffff', fire: false, brightness: 0, contrast: 1, gamma: 1 };
    expect(grayDisplay(opened, ONE, 'uint16')).toEqual({ ...plain, black: 100, white: 900 });
    expect(grayDisplay(undefined, ONE, 'uint8')).toEqual({ ...plain, black: 0, white: 255 });
    const odd = { value: { range: [1, 'x'] }, color: 'red', fire: 1, brightness: 9, contrast: NaN, gamma: '2' };
    expect(grayDisplay(odd, ONE, 'int16')).toEqual({ ...plain, black: -32768, white: 32767, brightness: 0.5 });
  });
  it('come back as they were written, and leave the other channels alone', () => {
    const at = { channel: 1, channels: 3 };
    const was = { value0: { range: [1, 2] }, value1: windowControl([10, 20, 0, 100]), color1: '#00ff00', gamma2: 2 };
    const c = withGrayDisplay(was, { black: 12.4, white: 80, gamma: 0.5, show: false }, at, 'uint16');
    expect(c).toEqual({
      value0: { range: [1, 2] },
      value1: { range: [12, 80], window: [0, 100] },
      color1: '#00ff00',
      gamma1: 0.5,
      show1: false,
      gamma2: 2,
    });
    expect(grayDisplay(c, at, 'uint16')).toMatchObject({ black: 12, white: 80, gamma: 0.5, show: false, color: '#00ff00' });
    // a default is left out, as Neuroglancer does
    expect(withGrayDisplay(c, { gamma: 1, show: true, color: '#ffffff' }, at, 'uint16')).toEqual({
      value0: { range: [1, 2] },
      value1: c.value1,
      gamma2: 2,
    });
    // of the image as it opened, this channel alone
    expect(withGrayOpened(c, was, at)).toEqual(was);
  });
  it('black and white never meet', () => {
    expect(withGrayDisplay(opened, { black: 500.2, white: 500.4 }, ONE, 'uint16').value).toMatchObject({ range: [500, 501] });
    const { range } = withGrayDisplay({ value: windowControl([0, 1, 0, 2]) }, { black: 0.5, white: 0.5 }, ONE, 'float32').value as {
      range: number[];
    };
    expect(range[1]).toBeGreaterThan(range[0]!);
  });
  it('whole numbers of 64 bits: Neuroglancer writes them as text', () => {
    const most = '18446744073709551615';
    const c = { value: { range: ['100', '900'], window: ['20', '1020'] } };
    expect(windowControl([100, 900, 20, 1020], 'uint64')).toEqual(c.value);
    expect(windowControl([-1, 2 ** 64], 'uint64')).toEqual({ range: ['0', most] });
    expect(grayDisplay(c, ONE, 'uint64')).toMatchObject({ black: 100, white: 900 });
    expect(grayTrack(c, ONE, 'uint64')).toEqual([20, 1020]);
    expect(withGrayDisplay(c, { white: 500.4 }, ONE, 'uint64').value).toEqual({ range: ['100', '500'], window: ['20', '1020'] });
    // numbers so large that one more is the same in JavaScript
    for (const at of [2 ** 60, 2 ** 64]) {
      const { range } = withGrayDisplay({}, { black: at, white: at }, ONE, 'uint64').value as { range: [string, string] };
      expect(BigInt(range[1])).toBeGreaterThan(BigInt(range[0]));
      expect(BigInt(range[1])).toBeLessThanOrEqual(BigInt(most));
    }
    for (const odd of ['-1', '1e3', '01', ' 1', '0x10', '18446744073709551616', '1'.repeat(400)])
      expect(grayDisplay({ value: { range: [odd, '5'] } }, ONE, 'uint64').white).toBe(2 ** 64);
  });
  it('the sliders go from the lowest to the highest value that was measured, or as far as the two points need', () => {
    expect(grayTrack(opened, ONE, 'uint16')).toEqual([20, 1020]);
    expect(grayTrack({ value: { range: [5, 2000], window: [20, 1020] } }, ONE, 'uint16')).toEqual([5, 2000]);
    expect(grayTrack({ value: { range: [100, 900] } }, ONE, 'uint16')).toEqual([0, 1100]);
    expect(grayTrack({ value: { range: [10, 250] } }, ONE, 'uint8')).toEqual([0, 255]);
    expect(grayTrack({ value: { range: [-3, 1], window: [4, 4] } }, ONE, 'float32')).toEqual([-3, 2]);
    expect(grayTrack({}, ONE, 'int8')).toEqual([-128, 127]);
  });
});

describe('how an image opens', () => {
  const image = (channels: { name: string; color?: string }[], more: Partial<VolumeInfo> = {}) =>
    ({ name: 'a', size: [1, 64, 64], voxel: [null, 1, 1], channels, rgb: false, shape: 'plane', dtype: 'uint16', ...more }) as VolumeInfo;
  const [a, b, c] = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
  it('one set of controls per layer', () => {
    const w = [[1, 9, 0, 10], null, [2, 8]] as const;
    expect(openedControls(image([a]), w)).toEqual([{ value: { range: [1, 9], window: [0, 10] } }]);
    expect(openedControls(image([a, b, c]), w)).toEqual([
      { value0: { range: [1, 9], window: [0, 10] }, color0: '#ff0000', color1: '#00ff00', value2: { range: [2, 8] }, color2: '#0000ff' },
    ]);
    expect(openedControls(image([{ ...a, color: '#123456' }, b], { apart: true }), w)).toEqual([
      { value: { range: [1, 9], window: [0, 10] }, color: '#123456' },
      { color: '#ff40ff' },
    ]);
    expect(openedControls(image([a, b, c], { rgb: true }), null)).toEqual([{}]);
    expect(openedControls(image([a, b, c], { rgb: true, apart: true }), null)[1]).toEqual({
      value: { range: [0, 255], window: [0, 255] },
      color: '#00ff00',
    });
  });
  it('and the layers have them, with a shader of the page', () => {
    for (const v of [image([a]), image([a, b]), image([a, b, c], { rgb: true })]) {
      const [l] = fileNgState(
        v,
        'zarr://x',
        { width: 900, height: 700 },
        v.rgb
          ? null
          : [
              [1, 9, 0, 10],
              [2, 8, 0, 9],
            ],
      ).layers as { shader: string; shaderControls?: object }[];
      expect(ownFileShader(l!.shader)).toBe(l!.shader);
      expect(l!.shaderControls ?? {}).toEqual(
        openedControls(v, [
          [1, 9, 0, 10],
          [2, 8, 0, 9],
        ])[0],
      );
    }
  });
});
