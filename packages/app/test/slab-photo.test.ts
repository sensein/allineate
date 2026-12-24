import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Beside } from '../src/compare/slab-mri.js';
import { photoFor, type PhotoPlaces } from '../src/compare/slab-photo.js';

const places = JSON.parse(fs.readFileSync(new URL('../../../demo/photo-places.json', import.meta.url), 'utf8')) as PhotoPlaces;
const grid = { sp: [2.564, 3.625, 2.564], off: [-200, 1000, 20000] };
const at = (sample: string, session: string, stain = 'NN') => ({ sample, session, stain, ...grid });
const open = (asset: string) => {
  const p = Object.values(places.photos).find((q) => q.asset === asset)!;
  return Promise.resolve({ url: 'precomputed://photo', size: [1, p.size[1], p.size[0]], rgb: true });
};
type Transform = { outputDimensions: Record<string, [number, string]>; matrix: number[][] };
/** where Neuroglancer puts column and row of the photo, in um of the files (the source has voxels of 1 um) */
async function placed(b: Beside, u: number, v: number, z: number) {
  const { transform: t } = (await b.load!()).source as unknown as { transform: Transform };
  const [x, y, d] = t.matrix.slice(0, 3).map((r, i) => {
    const step = Object.values(t.outputDimensions)[i]![0] * 1e6;
    return (r[0]! * u + r[1]! * v + r[2]! * z) / step + r[4]!;
  }) as [number, number, number];
  return [(x - 0.5) * 2.564 + 20000, (y - 0.5) * 3.625 + 1000, d];
}

describe('the photo in the space of a slab', () => {
  // Worked out apart from scripts/photo_places.py: a voxel of a strip at its corrected place, the fit, the pixel of the stored picture, and
  // where a browser shows that pixel. The three ways in which the camera was held (EXIF 6, 1 and 8).
  it.each([
    ['99', '20211008h20m03s57', [1010, 3336], [22935, 15129]],
    ['99', '20211008h20m03s57', [2240, 3322], [22576, 55091]],
    ['60', '20220104h20m30s15', [1183, 2712], [23047, 18079]],
    ['60', '20220104h20m30s15', [2435, 2654], [23043, 50780]],
    ['38', '20211104h16m15s36', [3082, 2122], [23059, 13860]],
    ['38', '20211104h16m15s36', [3042, 909], [23076, 44230]],
    ['33', '20211005h21m12s47', [2093, 1098], [22936, 15133]],
    ['33', '20211005h21m12s47', [1042, 1075], [22721, 41774]],
  ] as const)('lies at the known points of %s', async (sample, session, [u, v], [x, y]) => {
    const [gx, gy] = await placed(photoFor(places, at(sample, session), 500, open) as Beside, u, v, 0);
    expect(Math.hypot(gx! - x, gy! - y)).toBeLessThan(200); // the strips lie up to that far beside the places of the files
  });
  it.each([
    ['69', '20211214h18m26s20', [940, 3218], [20600, 12874]],
    ['69', '20211214h18m26s20', [1935, 3295], [20491, 40328]],
    ['162', '20210703h16m32s10', [1795, 1485], [23075, 8473]],
    ['162', '20210703h16m32s10', [806, 1256], [18936, 33522]],
    ['110', '20210910h16m27s07', [1224, 3196], [23066, 15118]],
    ['110', '20210910h16m27s07', [2439, 2928], [21533, 54779]],
  ] as const)('lies at the known points of %s with the strips at their corrected places', async (sample, session, [u, v], [x, y]) => {
    const [gx, gy] = await placed(photoFor(places, { ...at(sample, session), corrected: true }, 500, open) as Beside, u, v, 0);
    expect(Math.hypot(gx! - x, gy! - y)).toBeLessThan(200);
  });
  it('is not shown where the files put the strips at wrong places, and says what helps', () => {
    expect(photoFor(places, at('69', '20211214h18m26s20'), 500, open)).toEqual({
      no:
        'The photo cannot be shown for this image: the files put the strips of NN at wrong places. ' +
        'With even illumination on, they stand at their corrected places.',
    });
  });
  it('is drawn through the whole depth', async () => {
    const b = photoFor(places, at('99', '20211008h20m03s57'), 500, open) as Beside;
    const [top, bottom] = [await placed(b, 9, 9, 0), await placed(b, 9, 9, 1)];
    expect([top[2]!, bottom[2]!].map((q) => Math.round(q * 1e6) / 1e6 + 0)).toEqual([0, 500]);
  });
  it('says what it is and how well it fits', () => {
    const say = (sample: string, stain = 'NN') => {
      const key = Object.keys(places.slabs).find((k) => k.startsWith(`${sample} `));
      return photoFor(places, at(sample, key?.split(' ')[1] ?? 'x', stain), 500, open);
    };
    expect((say('99') as Beside).text).toMatch(
      /^Photo of the cut face: one plane, it does not follow the depth\. Fit: good, about 0\.\d+ mm off, found by software, not checked\.$/,
    );
    expect(say('99')).not.toHaveProperty('ask');
    expect((say('150') as Beside).ask).toContain('The photo of section 151 fits this slab better than that of 150');
    expect((say('92') as Beside).ask).toContain('does not fit this slab well');
    expect(say('58')).toEqual({ no: 'There is no photo of this slab.' });
    expect(say('108')).toEqual({ no: 'The photo cannot be shown for this slab: it seems to have been imaged turned over.' });
  });
  it('is not drawn when it is another file than the one that was fitted', async () => {
    const b = photoFor(places, at('99', '20211008h20m03s57'), 500, () =>
      Promise.resolve({ url: '', size: [1, 10, 10], rgb: true }),
    ) as Beside;
    await expect(b.load!()).rejects.toThrow('size');
  });
  it('holds no slab that is held out', () => {
    expect(Object.keys(places.slabs).filter((k) => /^15[567] /.test(k))).toEqual([]);
  });
});
