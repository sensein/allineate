// The map of the pieces (packages/app/src/compare/piece-map.ts): the same lines from the slabs of a brain and from sections with a template.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inMri, inSlab, type StackSlabs } from '../src/compare/in-stack.js';
import { lineOf, pieceNear, piecesOf, piecesOfStack, stepFrom } from '../src/compare/piece-map.js';
import { apply, mriFor, pieceOf, type Affine, type Beside, type SlabGrid, type SlabPlaces } from '../src/compare/slab-mri.js';
import { defaultSets, fitTo, setName } from '../src/compare/view-set.js';

const file = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../site/${f}`, import.meta.url), 'utf8')) as T;
const sections = file<SlabPlaces>('section-places.json');
const stack = file<StackSlabs>('stack-slabs.json');
const cut = sections.map!;
const grid = (path: string): SlabGrid => ({
  ...pieceOf(sections, path)!,
  session: '',
  sp: [1, 0.4397, 0.4397],
  off: [0, 0, 0],
  flat: true,
});
const first = Object.entries(sections.slabs).find(([, s]) => Object.values(s.stains)[0]!.slab_from_mri_um)!;
const image = Object.values(first[1].stains)[0]!.image!;

describe('the line of a piece in a cut through its reference', () => {
  it('lies on the plane of the piece and in the cut, inside of its tissue', () => {
    for (const [m, box] of [
      ...Object.values(stack.slabs).map((s) => [s.mri_to_slab_um, s.box_um] as const),
      ...Object.values(sections.slabs).flatMap((s) => {
        const m = Object.values(s.stains)[0]!.slab_from_mri_um;
        return m ? [[m, s.box_um!] as const] : [];
      }),
    ]) {
      const at_um = apply(m, [0, 0, 0]).every(Number.isFinite) ? cut.at_um : 0;
      const l = lineOf(m, box, { axis: 'x', at_um });
      if (!l) continue;
      for (const [y, z] of [l.slice(0, 2), l.slice(2)] as [number, number][]) {
        const p = apply(m, [at_um, y, z]);
        [0, 1].forEach((i) => {
          expect(p[i]!).toBeGreaterThan(box[i]![0] - 1);
          expect(p[i]!).toBeLessThan(box[i]![1] + 1);
        });
        expect(Math.abs(p[2]! - (box[2]![0] + box[2]![1]) / 2)).toBeLessThan(1);
      }
    }
  });
  it('is drawn for the slabs of a stack and for sections alike', () => {
    const x = Object.values(stack.slabs).map((s) => lineOf(s.mri_to_slab_um, s.box_um, { axis: 'x', at_um: 0 }));
    expect(x.filter(Boolean).length / x.length).toBeGreaterThan(0.9);
    expect(piecesOfStack(stack, { axis: 'x', at_um: 0 }).filter((p) => p.line).length).toBe(x.filter(Boolean).length);
    const all = piecesOf(sections, cut);
    expect(all.filter((p) => p.line).length).toBeGreaterThan(130);
    for (const p of all) expect([p.key, !!p.no]).toEqual([p.key, !Object.values(sections.slabs[p.key]!.stains)[0]!.slab_from_mri_um]);
  });
  it('a click finds the nearest one, and the point on it', () => {
    const m: Affine = [
      [1, 0, 0, 0],
      [0, 0, 1, 0],
      [0, 1, 0, -500],
    ];
    const box: [number, number][] = [[-1000, 1000], [0, 3000], [0, 0]]; // prettier-ignore
    const at = { axis: 'x', at_um: 200 } as const;
    const pieces = [{ key: 'a', name: 'a', series: '', line: lineOf(m, box, at) }];
    expect(pieceNear(pieces, at, 540, 1000, 100)).toEqual({ piece: pieces[0], at: [200, 500, 1000] });
    expect(pieceNear(pieces, at, 700, 1000, 100)).toBeNull();
  });
});

describe('the row of the pieces', () => {
  it('two series take turns, by the order that the list states; one can step in one of them', () => {
    const all = piecesOf(sections, cut);
    expect(all.slice(0, 5).map((p) => p.name)).toEqual(['c09s01', 'c19s01', 'c09s02', 'c19s02', 'c09s03']);
    expect(new Set(all.map((p) => p.series)).size).toBe(2);
    const next = (k: string, by: number, may = (p: { no?: string; series: string }) => !p.no) => stepFrom(all, k, by, may)?.name;
    expect(next('c19s30', 1)).toBe('c09s31');
    expect(next('c19s30', -1)).toBe('c09s30');
    expect(next('c19s30', 1, (p) => !p.no && p.series === 'Nissl')).toBe('c09s31');
    expect(next('c09s31', 1, (p) => !p.no && p.series === 'Nissl')).toBe('c09s32');
    expect(next('c19s28', 1)).toBe('c09s29');
    expect(next('c09s29', 1)).toBe('c09s30'); // tracer 29 is left out
    expect(next('c09s01', -1)).toBeUndefined();
  });
  it('slabs follow each other along the brain, as in the list of Explore, and each with a place has a line', () => {
    const slabs = file<SlabPlaces>('slab-places.json');
    const all = piecesOf(slabs, slabs.map!);
    const at = file<{ subjects: Record<string, Record<string, [number]>> }>('positions.json').subjects.MITU01!;
    const um = all.map((p) => at[p.key.split(' ')[0]!]?.[0]).filter((v) => v !== undefined);
    expect(um).toEqual([...um].sort((a, b) => a - b));
    expect(all.filter((p) => !p.no && !p.line).length).toBeLessThan(3);
    expect(all.filter((p) => p.name.includes('(')).map((p) => p.name)).toEqual(
      expect.arrayContaining(['73 (2021-08-15)', '73 (2021-11-19)']),
    );
    // the same line as from the matrix of the stack, to a few mm
    const other = new Map(piecesOfStack(stack, slabs.map!).map((p) => [p.key, p.line]));
    const far = all.flatMap((p) => (p.line && other.get(p.key) ? p.line.map((v, i) => Math.abs(v - other.get(p.key)![i]!)) : []));
    expect(far.sort((a, b) => a - b)[Math.floor(far.length / 2)]).toBeLessThan(300);
    expect(far.at(-1)).toBeLessThan(6000);
  });
});

describe('a section beside its template', () => {
  it('has a place as a slab has: there and back', () => {
    const at = grid(`rawbids/x/${image}`);
    const p = inSlab(sections, at, [1000, 2000, 3000])!;
    inMri(sections, at, p)!.forEach((v, i) => expect(Math.abs(v - [1000, 2000, 3000][i]!)).toBeLessThan(0.1));
  });
  it('says what the place is, in the words of its file', () => {
    const b = mriFor(sections, grid(image)) as Beside;
    expect(b.role).toBe('mri');
    expect(b.called).toBe('template');
    // a person can draw on it: its grid, with the middle of the first voxel (the list has the edge, as the viewer counts a NIfTI)
    const { volume, dims } = b.drawOn!.cut!;
    expect([volume.shape, volume.voxel_size_um]).toEqual([
      [192, 320, 256],
      [250, 250, 250],
    ]);
    expect(volume.origin_um).toEqual([-7500, -30000, -31875]);
    expect(volume.asset).toBe(b.drawOn!.src.ids[0]);
    expect(dims.z).toEqual([1, '']); // as the layer counts: planes, not meters
    expect(b.drawOn!.from).toMatch(/^section-places\.json, /);
    expect(b.text).toMatch(
      /^Template, not of this brain, cut in this plane\. Approximate: fitted by software, one flat plane about [\d.]+ mm off .*, not checked\./,
    );
  });
  it('counts planes along z, where the image has no size', () => {
    const t = (
      (mriFor(sections, grid(image)) as Beside).layer!.source as unknown as { transform: { outputDimensions: Record<string, unknown> } }
    ).transform;
    expect(t.outputDimensions.z).toEqual([1, '']);
  });
  it('without a place: the reason; an image that is not in the list: nothing', () => {
    const [, none] = Object.entries(sections.slabs).find(([, s]) => Object.values(s.stains)[0]!.no)!;
    const { image: name, no } = Object.values(none.stains)[0]!;
    expect(mriFor(sections, grid(name!))).toEqual({ no: `The template cannot be shown for this section: ${no}.` });
    expect(pieceOf(sections, 'rawbids/other.ome.zarr')).toBeNull();
  });
  it('is the same set of views, by the name of the reference', () => {
    const has = { stains: ['Image'], others: ['mri'] as const, reference: 'Template', piece: 'section' };
    expect(defaultSets(has).map((s) => setName(s.set, has))).toEqual(['Flip', 'Template']);
    const none = { stains: ['Image'], others: [], reference: 'Template', piece: 'section', missing: { mri: 'It has no place.' } };
    expect(fitTo(defaultSets(has)[1]!, none)).toEqual({
      set: null,
      note: 'It has no place. The set comes back with the next section that has one of them.',
    });
  });
});
