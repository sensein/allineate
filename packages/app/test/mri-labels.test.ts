// The labels in the space of the MRI, read in parts and cut in the plane of a slab (issue #419).
import { describe, expect, it } from 'vitest';
import type { Affine } from '../src/compare/slab-mri.js';
import { framesOf, inverse, planeCut } from '../src/regions/cuts.js';
import { type Cut, LabelError, type LabelVolume, labelVolumes } from '../src/regions/zarr.js';

const enc = (x: unknown) => new TextEncoder().encode(JSON.stringify(x));
const axis = (name: string) => ({ name, type: 'space', unit: 'micrometer' });
/** 8 x 8 x 8 voxels in chunks of 4, two shards along z; a voxel holds 1 + x + 10 y + 100 z, those of the last chunk of a shard are not stored */
const SIZE = 8;
const value = (z: number, y: number, x: number) => (z % 4 >= 2 && y >= 6 && x >= 6 ? 0 : 1 + x + 10 * y + 100 * z);
function files(): Record<string, Uint8Array> {
  const bytes = { name: 'bytes', configuration: { endian: 'little' } };
  const out: Record<string, Uint8Array> = {
    'mri/labels/zarr.json': enc({ attributes: { ome: { labels: ['layers'] } } }),
    'mri/labels/layers/zarr.json': enc({
      attributes: {
        ome: {
          multiscales: [
            {
              coordinateSystems: [{ name: 'MRI', axes: ['z', 'y', 'x'].map(axis) }],
              datasets: [
                {
                  path: '0',
                  coordinateTransformations: [
                    {
                      type: 'sequence',
                      transformations: [
                        { type: 'scale', scale: [100, 100, 100] },
                        { type: 'translation', translation: [50, 50, 50] },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
          'image-label': { properties: [{ 'label-value': 1, name: 'one' }] },
        },
      },
    }),
    'mri/labels/layers/0/zarr.json': enc({
      zarr_format: 3,
      node_type: 'array',
      data_type: 'uint16',
      shape: [SIZE, SIZE, SIZE],
      chunk_grid: { name: 'regular', configuration: { chunk_shape: [4, 8, 8] } },
      chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
      fill_value: 0,
      codecs: [
        {
          name: 'sharding_indexed',
          configuration: { chunk_shape: [2, 2, 2], codecs: [bytes], index_codecs: [bytes], index_location: 'end' },
        },
      ],
    }),
  };
  for (const s of [0, 1]) {
    const parts: Uint8Array[] = [];
    const index = new DataView(new ArrayBuffer(2 * 4 * 4 * 16));
    let at = 0;
    for (let k = 0; k < 32; k++) {
      const [z, y, x] = [Math.floor(k / 16) * 2 + 4 * s, (Math.floor(k / 4) % 4) * 2, (k % 4) * 2];
      const v = Uint16Array.from({ length: 8 }, (_, i) => value(z + (i >> 2), y + ((i >> 1) & 1), x + (i & 1)));
      const none = v.every((q) => !q);
      index.setBigUint64(k * 16, none ? 0xffffffffffffffffn : BigInt(at), true);
      index.setBigUint64(k * 16 + 8, none ? 0xffffffffffffffffn : 16n, true);
      if (none) continue;
      parts.push(new Uint8Array(v.buffer));
      at += 16;
    }
    out[`mri/labels/layers/0/c/${s}/0/0`] = Uint8Array.from([...parts, new Uint8Array(index.buffer)].flatMap((p) => [...p]));
  }
  return out;
}
const url = 'https://a/z/';
const at = { url, group: 'mri', label: 'layers' };
function open(all = files()) {
  const asked: string[] = [];
  const read = async (u: string) => all[u.replace(url, '')] ?? null;
  const part = async (u: string, from: number, length: number) => {
    asked.push(`${from}+${length}`);
    const b = all[u.replace(url, '')];
    return b ? (from < 0 ? b.slice(from) : b.slice(from, from + length)) : null;
  };
  return { asked, volume: labelVolumes(at, read, part) };
}

describe('a label volume in shards', () => {
  it('gives the voxels of a cut, also a slanted one, and background outside', async () => {
    const { asked, volume } = open();
    const { levels, named } = await volume;
    expect(named.get(1)?.name).toBe('one');
    const cut = { width: 10, height: 9, first: [1, 0, -1], right: [0, 0, 1], down: [0.5, 1, 0] } as const;
    const got = await levels[0]!.cut({ ...cut, first: [1, 0, -1], right: [0, 0, 1], down: [0.5, 1, 0] });
    for (let v = 0; v < 9; v++)
      for (let u = 0; u < 10; u++) {
        const [z, y, x] = [Math.floor(1.5 + v / 2), v, u - 1];
        expect(got[v * 10 + u]).toBe(y > 7 || x < 0 || x > 7 ? 0 : value(z, y, x));
      }
    const n = asked.length;
    expect(await levels[0]!.cut({ ...cut, first: [1, 0, -1], right: [0, 0, 1], down: [0.5, 1, 0] })).toEqual(got);
    expect(asked.length).toBe(n); // kept
  });
  it('refuses a part that is cut off, and asks for it again the next time', async () => {
    const all = files();
    const whole = all['mri/labels/layers/0/c/0/0/0']!;
    all['mri/labels/layers/0/c/0/0/0'] = whole.slice(0, 100);
    const { volume } = open(all);
    const cut: Cut = { width: 8, height: 8, first: [0, 0, 0], right: [0, 0, 1], down: [0, 1, 0] };
    const [l] = (await volume).levels;
    await expect(l!.cut(cut)).rejects.toThrow(LabelError);
    all['mri/labels/layers/0/c/0/0/0'] = whole;
    expect((await l!.cut(cut))[9]).toBe(value(0, 1, 1));
    await expect(l!.cut({ ...cut, width: 1e5, height: 1e5 })).rejects.toThrow('too large');
  });
});

describe('the plane of a slab in the MRI', () => {
  // x of the slab is y of the MRI, y is z, depth is x; and a shift
  const place: Affine = [[0, 1, 0, 1000], [0, 0, 1, 2000], [1, 0, 0, 3000]]; // prettier-ignore
  const vol: Pick<LabelVolume, 'um' | 'first' | 'size'> = { um: [100, 100, 100], first: [50, 50, 50], size: [8, 8, 8] };
  it('turns a place around', () => {
    const skew: Affine = [[-0.03, -0.37, -0.99, 42933], [1.03, -0.05, -0.03, 26251], [0.04, 1.1, -0.4, -33021]]; // prettier-ignore
    const back = inverse(skew)!;
    const p = [1234, -500, 987];
    const q = skew.map((r) => r[0] * p[0]! + r[1] * p[1]! + r[2] * p[2]! + r[3]);
    back.forEach((r, i) => expect(r[0] * q[0]! + r[1] * q[1]! + r[2] * q[2]! + r[3]).toBeCloseTo(p[i]!, 6));
    expect(inverse([[1, 0, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0]])).toBeNull(); // prettier-ignore
  });
  it('covers all of the volume, and each pixel names its voxel', () => {
    const c = planeCut(place, vol, 3250)!; // x of the MRI = 250 um: the middle of voxel 2
    expect([c.left, c.top, c.step]).toEqual([1050, 2050, 100]);
    expect(c.cut.first.map((v) => +v.toFixed(6) + 0)).toEqual([0, 0, 2]);
    expect(c.cut.right.map((v) => +v.toFixed(6) + 0)).toEqual([0, 1, 0]);
    expect(c.cut.down.map((v) => +v.toFixed(6) + 0)).toEqual([1, 0, 0]);
    expect([c.cut.width, c.cut.height]).toEqual([8, 8]);
    expect(planeCut(place, vol, 9000)).toBeNull();
  });
});

describe('the planes of an image on screen', () => {
  // voxels of 120 um, z, y, x, with the edge of the first one at -1000, -2000 and -3000 um
  const matrix = [
    [120, 0, 0, -1000],
    [0, 120, 0, -2000],
    [0, 0, 120, -3000],
  ];
  const first: [number, number, number] = [-760, -1760, -2760]; // labels of 480 um
  const vol = { um: [480, 480, 480] as [number, number, number], first, size: [10, 20, 30] as [number, number, number] };
  it('cuts each axis through the middle of the voxels, right and down as the views show it', () => {
    const f = framesOf(matrix, [120, 120, 120], first)!;
    const at = { z: 2, y: 5, x: 7 }; // voxel of the labels
    const row = { z: 0, y: 1, x: 2 };
    for (const [axis, right, down] of [
      ['z', 'x', 'y'],
      ['y', 'x', 'z'],
      ['x', 'y', 'z'],
    ] as const) {
      // the middle of that voxel in the viewer: 4 voxels each
      const through = f[axis]!.off[2] + (at[axis] * 4 + 2) * f[axis]!.sp[2];
      expect(through / 480).toBeCloseTo(at[axis]);
      const c = planeCut(f[axis]!.place, vol, through)!;
      expect([c.cut.width, c.cut.height]).toEqual([vol.size[row[right]], vol.size[row[down]]]);
      const u = (f[axis]!.off[0] + (at[right] * 4 + 2) * f[axis]!.sp[0] - c.left) / c.step;
      const v = (f[axis]!.off[1] + (at[down] * 4 + 2) * f[axis]!.sp[1] - c.top) / c.step;
      expect([u, v].map(Math.round)).toEqual([at[right], at[down]]);
      const voxel = c.cut.first.map((o, i) => Math.round(o + u * c.cut.right[i]! + v * c.cut.down[i]!));
      expect(voxel).toEqual([2, 5, 7]);
    }
  });
  it('has none for an image without a place', () => expect(framesOf(matrix.map(() => [0, 0, 0, 0]), [120, 120, 120], first)).toBeNull()); // prettier-ignore
});
