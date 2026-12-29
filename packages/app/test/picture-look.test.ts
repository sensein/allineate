import { describe, expect, it } from 'vitest';
import { colorLook, colorShader, grayShader, type LayerSpec } from '@allineate/core';
import { CHANNEL_SHADER, channelControls } from '../src/channels.js';
import { changedLook, photoAuto, pictureKind, pictureLook, pictureTrack, readLooks, withLook } from '../src/compare/picture-look.js';

const layer = (shader: string, shaderControls: unknown = {}) =>
  ({ type: 'image', name: 'x', source: 'x', shader, shaderControls }) as unknown as LayerSpec;
const mri = layer(grayShader(1), { value: { range: [0, 100], window: [0, 400] } });
const photo = layer(colorShader(false));
const stain = layer(
  CHANNEL_SHADER,
  channelControls({ color: '#ffffff', lut: 'color', lo: 4, hi: 9, contrast: 1, brightness: 0, gamma: 1, opacity: 1 }),
);

describe('how a picture beside the stains is shown (#547)', () => {
  it('knows the kind from the shader of the layer', () => {
    expect([mri, photo, stain, layer('void main() {}')].map(pictureKind)).toEqual(['gray', 'color', 'stain', null]);
  });
  it('leaves the photo as stored, also when its white matter is as gray as glass', () => {
    const runs: [number, number[]][] = [
      [9000, [225, 224, 226]],
      [6000, [170, 150, 160]],
    ];
    const pixels = [0, 1, 2].flatMap((c) => runs.flatMap(([n, rgb]) => Array<number>(n).fill(rgb[c]!)));
    expect(photoAuto(pixels, 15000, 0)!.of).toBe('stored');
    // as gray it has the rule of every gray image
    const ramp = Array.from({ length: 45000 }, (_, i) => 40 + (i % 15000) / 100);
    expect(photoAuto(ramp, 15000, 4)).toEqual(colorLook(ramp, 15000, 255, 4));
    expect(photoAuto(ramp, 15000, 4)!.of).not.toBe('stored');
  });
  it('has the settings and the slider ends of an opened image of its kind', () => {
    expect(pictureLook(mri)).toMatchObject({ black: 0, white: 100, gamma: 1, brightness: 0, contrast: 1, fire: false });
    expect(pictureTrack(mri)).toEqual([0, 400]);
    expect(pictureLook(photo)).toMatchObject({ black: 0, white: 1, gamma: 1, saturation: 1 });
    expect(pictureLook(stain)).toMatchObject({ black: 4, white: 9, gamma: 1, color: '#ffffff' });
  });
  it.each([
    [mri, { black: 10, white: 60, gamma: 1.5 }],
    [photo, { black: 0.1, white: 0.6, saturation: 0 }],
    [stain, { black: 5, white: 8, color: '#ff0000' }],
  ])('is drawn as it was set, and its image stays the same', (l, look) => {
    const now = withLook(l, look);
    expect(pictureLook(now)).toMatchObject(look);
    expect([now.source, now.type]).toEqual([l.source, l.type]);
    expect(withLook(l, undefined)).toBe(l);
  });
  it('keeps only what differs from the way it opened', () => {
    const one = changedLook(mri, undefined, { white: 60 })!;
    expect(one).toEqual({ white: 60 });
    expect(changedLook(mri, one, { gamma: 1.5 })).toEqual({ white: 60, gamma: 1.5 });
    expect(changedLook(mri, one, { white: 100 })).toBeUndefined();
    expect(changedLook(mri, one, null)).toBeUndefined();
    expect(changedLook(mri, undefined, { black: 0, white: 60 })).toEqual({ black: 0, white: 60 }); // the two points belong together
    expect(changedLook(photo, undefined, { fire: true })).toBeUndefined(); // a photo has no such setting
  });
  it('reads a link or a project file: numbers in their range, and nothing else', () => {
    expect(
      readLooks({
        mri: { black: 5, white: 60, gamma: 1.5, shader: 'void main() {}', color: 'url(x)' },
        photo: { black: -3, white: 7, saturation: 0 },
        'slab:MITU01/91/YO': { gamma: 2 },
        next: { black: 9, white: 4, color: '#ff0000', fire: true },
        other: { gamma: 2 },
        'slab:../YO': { gamma: 2 },
      }),
    ).toEqual({
      mri: { black: 5, white: 60, gamma: 1.5 },
      photo: { black: 0, white: 1, saturation: 0 },
      'slab:MITU01/91/YO': { gamma: 2 },
      next: { color: '#ff0000', fire: true },
    });
    for (const x of [null, 3, 'a', [], {}, { mri: 4 }, { mri: { gamma: 'x' } }, { mri: { white: Infinity, black: 0 } }])
      expect(readLooks(x)).toBeUndefined();
  });
});
