import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mriFor, type Beside, type SlabPlaces } from '../src/compare/slab-mri.js';
import { photoFor, type PhotoPlaces } from '../src/compare/slab-photo.js';

const places = JSON.parse(fs.readFileSync(new URL('../../../packages/app/site/photo-places.json', import.meta.url), 'utf8')) as PhotoPlaces;
const mri = JSON.parse(fs.readFileSync(new URL('../../../packages/app/site/slab-places.json', import.meta.url), 'utf8')) as SlabPlaces;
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
        'With “Strips where the files put them” off, they stand at their corrected places.',
    });
  });
  it('can be drawn on once it is open, as the image that the page opened', async () => {
    const id = `f${'0a'.repeat(32)}`;
    const b = photoFor(places, at('99', '20211008h20m03s57'), 500, async (a) => ({ ...(await open(a)), id })) as Beside;
    expect(b.drawOn).toBeUndefined();
    await b.load!();
    expect(b.drawOn).toEqual({
      src: { ids: [id], virtual: true, seams: false },
      from: `photo-places.json ${places.date}`,
      pixels: true,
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
    expect(say('108')).toEqual({ no: 'The photo cannot be shown for this image: it seems to have been imaged turned over.' });
  });
  it('is not shown for a stain that was imaged turned over, wherever the strips stand', () => {
    const of = (stain: string, corrected: boolean) =>
      photoFor(places, { ...at('179', '20210524h18m29s31', stain), corrected }, 500, open, mri);
    for (const stain of ['LEC', 'NPY'])
      for (const corrected of [true, false])
        expect(of(stain, corrected)).toEqual({
          no: 'The photo cannot be shown for this image: it seems to have been imaged turned over.',
        });
    const yo = (of('YO', true) as Beside).text; // the views can show all stains of the slab
    expect(yo).toContain('Fit: good, about 0.8 mm off in YO, found by software, not checked.');
    expect(yo).toContain('It does not fit LEC and NPY, which seem to have been imaged turned over.');
  });
  it('gives the error of the stain on screen, and asks first when that one does not fit', () => {
    const asked: string[] = [];
    let n = 0;
    for (const [key, { stains, page }] of Object.entries(places.slabs))
      for (const [stain, own] of Object.entries(stains)) {
        const [sample, session] = key.split(' ') as [string, string];
        const b = photoFor(places, { ...at(sample, session, stain), corrected: true }, 500, open);
        if (!page || !own.off_mm || !('text' in b)) continue;
        n++;
        expect(b.text).toContain(`about ${own.off_mm} mm off${stain === page.by ? ', ' : ` in ${stain}, `}found by software`);
        if (/does not fit this slab well/.test(b.ask ?? '')) asked.push(`${sample} ${stain}`);
      }
    expect(n).toBeGreaterThan(250);
    expect(asked.sort()).toEqual(['10 LEC', '8 YO', '92 LEC', '92 NN', '92 YO', '97 NN', '97 YO']);
    const b = photoFor(places, { ...at('25', '20220315h17m32s36', 'LEC'), corrected: true }, 500, open) as Beside;
    expect(b.text).toContain('Fit: doubtful, about 1.79 mm off in LEC, found by software for YO, not checked.');
  });
  it('asks first wherever the MRI does', () => {
    const asks: string[] = [];
    for (const [key, { stains }] of Object.entries(places.slabs))
      for (const stain of Object.keys(stains)) {
        const [sample, session] = key.split(' ') as [string, string];
        const here = { ...at(sample, session, stain), corrected: true };
        const [m, b] = [mriFor(mri, here), photoFor(places, here, 500, open, mri)];
        if (!m || !('ask' in m) || !('text' in b)) continue;
        expect(b.ask, key).toBeTruthy();
        if (!asks.includes(sample)) asks.push(sample);
      }
    expect(asks.sort()).toEqual(['150', '151', '158', '159', '165', '166', '57', '81']);
    const b = photoFor(places, { ...at('158', '20210706h23m08s14'), corrected: true }, 500, open, mri) as Beside;
    expect(b.ask).toBe(
      'This slab seems to show section 159, not 158. The photo numbered 158 fits this slab, so its number may be wrong too. ' +
        'The lab has not confirmed this.',
    );
  });
  it('says of strips at the places of the files what the MRI says', () => {
    const here = { ...at('110', '20210910h16m27s07', 'YO'), corrected: false };
    const [m, b] = [mriFor(mri, here) as Beside, photoFor(places, here, 500, open, mri) as Beside];
    const said = 'The files put strips 9, 10 and 11 at wrong places, 1.6 to 5.7 mm off.';
    expect([m.text.includes(said), b.text.includes(said)]).toEqual([true, true]);
    expect((photoFor(places, { ...here, corrected: true }, 500, open, mri) as Beside).text).not.toMatch(/strip/i);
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
