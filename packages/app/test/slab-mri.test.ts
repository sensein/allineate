import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mriFor, sourceTransform, type Affine, type Beside, type SlabPlaces } from '../src/compare/slab-mri.js';
import { defaultSets, fitTo, nextImage, readViewSet } from '../src/compare/view-set.js';

const read = (p: string) => JSON.parse(fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8')) as unknown;
const places = read('packages/app/site/slab-places.json') as SlabPlaces;
const fit = read('docs/models/runs/stack/slabs.json') as {
  slabs: Record<string, { session: string; stains: Record<string, { scanner_um_from_file_um: Affine }> }>;
};
const moves = (read('docs/models/runs/stack/moves.json') as { slabs: Record<string, Affine> }).slabs;
const grid = { sp: [2.564, 3.625, 2.564], off: [-228.13, 1000, 20000] };
/** a slab as the page draws it: with the voxel height that its files state */
const at = (sample: string, stain: string, session = fit.slabs[sample]!.session) => {
  const high = places.slabs[`${sample} ${session}`]?.stains[stain]?.voxel_height_um ?? grid.sp[1]!;
  return { sample, stain, session, ...grid, sp: [grid.sp[0]!, high, grid.sp[2]!] };
};

/** where Neuroglancer puts the middle of a voxel of the file (its position in the viewer), from a transform it is given */
function placed(t: ReturnType<typeof sourceTransform>, axes: string, voxel: Record<string, number>, step: Record<string, number>) {
  const out = Object.values(t.outputDimensions).map((d) => d[0] * 1e6);
  // the columns of the matrix multiply lengths: input voxels times their size, over the size of an output voxel; the last column counts output voxels
  return t.matrix
    .slice(0, 3)
    .map((r, i) => [...axes].reduce((s, a, k) => s + (r[k]! * voxel[a]! * (step[a] ?? 1)) / out[i]!, r[axes.length]!));
}

describe('the MRI in the space of a slab', () => {
  it('stands where the fit says, at known points', () => {
    for (const [sample, stain] of [
      ['99', 'NN'],
      ['60', 'YO'],
      ['128', 'LEC'],
      ['120', 'NN'],
    ] as const) {
      const g = at(sample, stain);
      const b = mriFor(places, g) as Beside;
      const t = (b.layer!.source as unknown as { transform: ReturnType<typeof sourceTransform> }).transform;
      const A = fit.slabs[sample]!.stains[stain]!.scanner_um_from_file_um;
      const o = places.mri.origin_um;
      for (const v of [
        [0, 0, 0],
        [300, 700, 650],
        [41, 1200, 90],
      ] as const) {
        const [x, y, z] = placed(t, 'tczyx', { t: 0, c: 0, x: v[0], y: v[1], z: v[2] }, { x: 120, y: 120, z: 120 }) as [
          number,
          number,
          number,
        ];
        // back from the position in the viewer (the middle of a slab voxel is half a voxel further) to um of the file, then with the fit's own matrix
        const um = [(x - 0.5) * 2.564 + 20000, (y - 0.5) * g.sp[1]! + 1000, (z - 0.5) * 2.564 - 228.13];
        const fitted = A.map((r) => r[0] * um[0]! + r[1] * um[1]! + r[2] * um[2]! + r[3]);
        const move = moves[`${sample} ${g.session}`];
        const scanner = move ? move.map((r) => r[0] * fitted[0]! + r[1] * fitted[1]! + r[2] * fitted[2]! + r[3]) : fitted;
        [o.x + 120 * v[0], o.y + 120 * v[1], o.z + 120 * v[2]].forEach((q, i) => expect(Math.abs(scanner[i]! - q)).toBeLessThan(2));
      }
    }
  });
  it('uses the translation of the file, which the matrix replaces', () => {
    const one: Affine = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
    ];
    const t = sourceTransform(one, 'zyx', { x: 100, y: 200, z: 300 }, { sp: [10, 10, 10], off: [0, 0, 0] });
    expect(t.matrix).toEqual([
      [0, 0, 1, 10.5],
      [0, 1, 0, 20.5],
      [1, 0, 0, 30.5],
    ]);
    expect(Object.keys(sourceTransform(one, 'tczyx', { x: 0, y: 0, z: 0 }, grid).outputDimensions)).toEqual(['x', 'y', 'z', 't^', 'c^']);
  });
  it('says how sure its place is', () => {
    expect((mriFor(places, at('99', 'NN')) as Beside).text).toMatch(
      /^MRI, cut in this plane\. Approximate: fitted by software, about [\d.]+ mm off, not checked\.$/,
    );
    expect((mriFor(places, at('32', 'NN')) as Beside).text).toContain('This slab may be section 31.');
    expect((mriFor(places, at('100', 'LEC')) as Beside).text).toContain('Strip 11 lies elsewhere.');
    expect((mriFor(places, at('28', 'NN')) as Beside).text).toMatch(/The files put strip 10 at a wrong place, 1 mm off\./);
    expect((mriFor(places, at('97', 'NN')) as Beside).text).toContain('This slab may be one section off: the MRI fits better');
    expect((mriFor(places, at('76', 'YO')) as Beside).text).toContain('This slab has three strips, 10 to 12, whose place is not known.');
  });
  it('shows none for a stain that its files put at wrong places, and says so beside the others', () => {
    for (const s of ['64', '69', '110']) {
      expect(mriFor(places, at(s, 'NN'))).toEqual({ no: expect.stringMatching(/the files put the strips of NN at wrong places/) });
      expect((mriFor(places, at(s, 'YO')) as Beside).text).toMatch(
        /The files put the strips of NN at wrong places: it does not fit the MRI\.$/,
      );
    }
  });
  it('at the corrected places all stains use the matrix of one, moved down with the slab', () => {
    const key = `110 ${fit.slabs['110']!.session}`;
    const p = structuredClone(places);
    p.slabs[key]!.page = {
      by: 'LEC',
      down_um: 250,
    };
    const matrix = (b: unknown) => ((b as Beside).layer!.source as unknown as { transform: { matrix: number[][] } }).transform.matrix;
    const nn = mriFor(p, { ...at('110', 'NN'), corrected: true }) as Beside;
    const lec = matrix(mriFor(p, at('110', 'LEC')));
    matrix(nn).forEach((row, i) => row.forEach((v, k) => expect(v).toBeCloseTo(lec[i]![k]! + (i === 1 && k === 5 ? 250 / 3.625 : 0), 9)));
    expect(nn.text).toMatch(/fitted by software for LEC, about [\d.]+ mm off(?: in NN)?, not checked/);
    expect(nn.text).not.toMatch(/wrong|elsewhere/);
    expect(mriFor(p, at('110', 'NN'))).toEqual({ no: expect.stringMatching(/With “Strips where the files put them” off/) });
    delete p.slabs[key]!.page;
    expect(mriFor(p, { ...at('110', 'LEC'), corrected: true })).toEqual({
      no: expect.stringMatching(/With “Strips where the files put them” on/),
    });
  });
  it('names the strips that the files put at wrong places, with the size of the shift, unless they are corrected', () => {
    const p = structuredClone(places);
    const key = Object.keys(p.slabs).find((k) => k.startsWith('162 '))!;
    const said = (moved: [number, number][], corrected = false) => {
      p.slabs[key]!.stains.NN!.moved_mm = moved;
      return (mriFor(p, { ...at('162', 'NN'), corrected }) as Beside).text;
    };
    expect(
      said([
        [6, 4.5],
        [7, 8.4],
      ]),
    ).toMatch(
      /The files put strips 6 and 7 at wrong places, 4\.5 to 8\.4 mm off\. With “Strips where the files put them” off, they stand at their corrected places\.$/,
    );
    expect(said([[6, 1]])).toMatch(
      /The files put strip 6 at a wrong place, 1 mm off\. With “Strips where the files put them” off, it stands at its corrected place\.$/,
    );
    expect(said([[6, 4.5]], true)).not.toMatch(/wrong/);
    expect((mriFor(p, at('162', 'NN')) as Beside).trust).toMatch(/placed automatically.*more than 4 mm/);
  });
  it('gives the error of the stain on screen, also at the places of another one', () => {
    const lec = (corrected: boolean) => mriFor(places, { ...at('72', 'LEC'), corrected }) as Beside;
    expect(lec(false).text).toContain('fitted by software, about 3.8 mm off, not checked');
    expect(lec(true).text).toContain('fitted by software for NN, about 3.8 mm off in LEC, not checked');
    expect(lec(true).trust).toMatch(/For LEC of this slab the error is about 3\.8 mm\. That number counts here\./);
    expect(lec(true).trust).toMatch(/at the corrected places, half of the outline lies within 0\.7 to 1\.9 mm/);
  });
  it('names every strip that lies elsewhere, also one that states another voxel size', () => {
    expect((mriFor(places, at('154', 'NN')) as Beside).text).toContain('Strips 1, 2, 3 and 10 lie elsewhere.');
  });
  it('shows none where the slab is drawn with another voxel size than the fit has', () => {
    expect(mriFor(places, { ...at('99', 'NN'), sp: [1, 1, 1] })).toEqual({
      no: expect.stringMatching(/drawn 1 µm high, and the fit has 3\.6/),
    });
    // strip 1 of these states 1 um; the page gives it the size of the others, and it is where it belongs
    expect((mriFor(places, at('110', 'LEC')) as Beside).text).not.toMatch(/elsewhere/);
  });
  it('asks first where a slab seems to be another section, and shows none where its place is not known', () => {
    for (const s of ['57', '81', '150', '151', '165', '166'])
      expect((mriFor(places, at(s, 'NN')) as Beside).ask).toMatch(/seems to show section \d+, not \d+\. .*not confirmed/);
    for (const s of ['57', '158', '159'])
      expect((mriFor(places, at(s, 'NN')) as Beside).text).toMatch(/seems to show section \d+, not \d+\. The lab has not confirmed this\./);
    expect(mriFor(places, at('108', 'NN', '20210917h20m34s56'))).toEqual({ no: expect.stringMatching(/turned over.*not known/) });
    expect(mriFor(places, at('73', 'NN', '20210815h19m09s40'))).toEqual({ no: expect.stringMatching(/section 81, not 73.*not known/) });
    expect(mriFor(places, at('67', 'NN'))).toEqual({ no: expect.stringMatching(/wrong places/) });
    expect(mriFor(places, at('99', 'NN', 'another'))).toBeNull();
  });
  it('holds nothing of the slabs that are held out', () => {
    expect(Object.keys(places.slabs).filter((k) => /^15[567] /.test(k))).toEqual([]);
  });
});

describe('a set with the MRI', () => {
  const has = { stains: ['YO', 'NN'], others: ['mri' as const] };
  const shows = (h: Parameters<typeof defaultSets>[0]) =>
    defaultSets(h).map((s) => [s.set, s.views.map((v) => v.show.join('+')).join(' | ')]);
  it('is offered where the place is known, also for one stain', () => {
    expect(shows(has).at(-1)).toEqual(['mri', 'mri | stains']);
    expect(shows({ ...has, stains: ['YO'] })).toEqual([
      ['flip', 'stain:YO'],
      ['mri', 'mri | stain:YO'],
    ]);
    expect(shows({ stains: ['YO', 'NN'] }).map((s) => s[0])).toEqual(['flip', 'stains']);
  });
  it('is a step of its own when one goes through the images', () => {
    expect(nextImage(has, ['stain:NN'], 1)).toEqual(['mri']);
    expect(nextImage(has, ['mri'], 1)).toEqual(['stain:YO']);
  });
  it('says why it is not there, and comes back', () => {
    const chosen = defaultSets(has).at(-1)!;
    const f = fitTo(chosen, { stains: ['YO', 'NN'], missing: { mri: 'Turned over.' } });
    expect(f.set).toBeNull();
    expect(f.note).toBe('Turned over. The set comes back with the next slab that has one of them.');
    expect(fitTo(chosen, has).set).toBe(chosen);
    const mixed = { ...chosen, set: 'stains' as const, changed: true as const };
    expect(fitTo(mixed, { stains: ['YO', 'NN'] })).toMatchObject({
      set: { views: [{ show: ['stains'] }] },
      note: expect.stringContaining('no MRI'),
    });
  });
  it('is read from a link, never mixed with a stain', () => {
    expect(readViewSet({ set: 'mri', views: [{ show: ['stain:YO', 'mri'] }, { show: ['stains'] }] })?.views).toEqual([
      { show: ['mri'] },
      { show: ['stains'] },
    ]);
  });
});
