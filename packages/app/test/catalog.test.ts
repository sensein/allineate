// Explore mode (issue #150): the catalog's pure helpers.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  blobUrl,
  channelsWith,
  filterOptions,
  filterSamples,
  formatBytes,
  formatVoxel,
  NO_REGION,
  openStain,
  parseCatalog,
  samplesOf,
  sessionDate,
  sidecarRows,
} from '../src/modes/catalog.js';

const U = '5886e559-eff0-4a39-abad-76b8ace3b01e';
const row = (o: Record<string, unknown>) => ({
  sub: 'MITU01',
  sample: '90',
  stain: 'YO',
  sessions: ['20210919h18m20s55'],
  strips: 12,
  bytes: 3e11,
  sidecar: U,
  voxel: [2.564, 3.625, 2.564],
  region: 'Entire brain',
  ...o,
});

describe('parseCatalog', () => {
  it('keeps valid rows and drops malformed ones', () => {
    const c = parseCatalog({
      dandiset: '000108',
      built: '2026-12-20',
      slabs: [
        row({}),
        row({ stain: 'NN', sidecar: 'not-a-uuid', voxel: [1, 2], region: '' }),
        row({ sub: '<img src=x>' }),
        row({ sample: 7 }),
        null,
      ],
    });
    expect(c.slabs).toHaveLength(2);
    expect(c.dropped).toBe(3);
    expect(c.slabs[1]).toMatchObject({ stain: 'NN', sidecar: null, voxel: null, region: null });
    expect(c.built).toBe('2026-12-20');
    expect(c.slabs[0]!.broken).toEqual([]);
    expect(parseCatalog({ slabs: [row({ broken: [U, '../x', 3] })] }).slabs[0]!.broken).toEqual([U]);
  });
  it('survives a non-object', () => {
    expect(parseCatalog('x').slabs).toEqual([]);
    expect(parseCatalog(null).dandiset).toBe('000108');
  });
});

describe('samples', () => {
  const slabs = parseCatalog({
    slabs: [
      row({ stain: 'LEC' }),
      row({ stain: 'YO' }),
      row({ stain: 'NN', sessions: ['20220101h00m00s00'] }),
      row({ sub: 'mEhm', sample: '112O6R2', stain: 'ABETA', region: null, sessions: ['20220807h18m51s02'] }),
      row({ sample: '10', stain: 'YO' }),
      row({ sample: '127', stain: 'NPY', region: 'entire pons' }),
    ],
  }).slabs;
  const samples = samplesOf(slabs);
  it('groups by subject and sample, MITU01 first, samples in numeric order, primary stains first', () => {
    expect(samples.map((s) => s.key)).toEqual(['MITU01/10', 'MITU01/90', 'MITU01/127', 'mEhm/112O6R2']);
    expect(samples[1]!.stains.map((s) => s.stain)).toEqual(['YO', 'NN', 'LEC']);
    expect(samples[1]!.date).toBe('2021-09-19');
    expect(samples[1]!.bytes).toBe(9e11);
  });
  it('lists the filter values, "not stated" last', () => {
    const o = filterOptions(samples);
    expect(o.subs).toEqual(['MITU01', 'mEhm']);
    expect(o.stains).toEqual(['YO', 'NN', 'LEC', 'ABETA', 'NPY']);
    expect(o.regions).toEqual(['Entire brain', 'entire pons', NO_REGION]);
  });
  it('filters by subject, stain, region and text', () => {
    expect(filterSamples(samples, { sub: 'mEhm' }).map((s) => s.key)).toEqual(['mEhm/112O6R2']);
    expect(filterSamples(samples, { stain: 'NN' }).map((s) => s.key)).toEqual(['MITU01/90']);
    expect(filterSamples(samples, { region: NO_REGION }).map((s) => s.key)).toEqual(['mEhm/112O6R2']);
    expect(filterSamples(samples, { region: 'entire pons' }).map((s) => s.key)).toEqual(['MITU01/127']);
    expect(filterSamples(samples, { text: '112o' }).map((s) => s.key)).toEqual(['mEhm/112O6R2']);
    expect(filterSamples(samples, {})).toHaveLength(4);
  });
  it('opens with the filtered stain, else the first primary; channels share the acquisition', () => {
    const s = samples[1]!;
    expect(openStain(s).stain).toBe('YO');
    expect(openStain(s, 'LEC').stain).toBe('LEC');
    expect(openStain(s, 'GFAP').stain).toBe('YO');
    expect(channelsWith(s, openStain(s)).map((x) => x.stain)).toEqual(['LEC']); // NN was imaged in another session
  });
});

describe('formatting and sidecars', () => {
  it('formats sizes and voxels', () => {
    expect(formatBytes(0)).toBe('');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(3.38e11)).toBe('338 GB');
    expect(formatBytes(1.234e12)).toBe('1.2 TB');
    expect(formatVoxel([2.564, 3.625, 2.564])).toBe('2.564 x 3.625 x 2.564 µm');
    expect(formatVoxel(null)).toBe('');
    expect(sessionDate('20210919h18m20s55')).toBe('2021-09-19');
    expect(sessionDate('x')).toBe('');
  });
  it('builds S3 blob URLs from UUIDs only', () => {
    expect(blobUrl(U)).toBe(`https://dandiarchive.s3.amazonaws.com/blobs/588/6e5/${U}`);
    expect(blobUrl('../x')).toBeNull();
    expect(blobUrl(null)).toBeNull();
  });
  it('reads known sidecar fields as text only', () => {
    const rows = sidecarRows({
      PixelSize: [2.564, 3.625, 2.564],
      PixelSizeUnits: 'um',
      BodyPartDetails: 'Entire brain',
      SampleFixation: 'PFA',
      StationName: { nested: true },
      SliceThickness: 1000,
      Unknown: 'ignored',
    });
    expect(rows).toEqual([
      ['Voxel (sidecar)', '2.564 x 3.625 x 2.564 µm'],
      ['Region', 'Entire brain'],
      ['Fixation', 'PFA'],
      ['Slab thickness', '1000 µm'],
    ]);
    expect(sidecarRows([1, 2])).toEqual([]);
    expect(sidecarRows(null)).toEqual([]);
  });
});

describe('demo/catalog.json', () => {
  it('parses whole and covers every slab in demo/assets.json', () => {
    const root = new URL('../../../', import.meta.url);
    const cat = parseCatalog(JSON.parse(fs.readFileSync(new URL('demo/catalog.json', root), 'utf8')));
    const assets = JSON.parse(fs.readFileSync(new URL('demo/assets.json', root), 'utf8')) as {
      sub: string;
      sample: string;
      stain: string;
    }[];
    expect(cat.dropped).toBe(0);
    const have = new Set(cat.slabs.map((s) => `${s.sub}/${s.sample}/${s.stain}`));
    for (const a of assets) expect(have.has(`${a.sub}/${a.sample}/${a.stain}`)).toBe(true);
  });
});
