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
  liveCatalog,
  listingUrl,
  nextListingUrl,
  NO_REGION,
  openStain,
  parseCatalog,
  parseListingPage,
  parseStripPath,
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

describe('packages/app/site/catalog.json', () => {
  it('parses whole and covers every slab in packages/app/site/assets.json', () => {
    const root = new URL('../../../', import.meta.url);
    const cat = parseCatalog(JSON.parse(fs.readFileSync(new URL('packages/app/site/catalog.json', root), 'utf8')));
    const assets = JSON.parse(fs.readFileSync(new URL('packages/app/site/assets.json', root), 'utf8')) as {
      sub: string;
      sample: string;
      stain: string;
    }[];
    expect(cat.dropped).toBe(0);
    const have = new Set(cat.slabs.map((s) => `${s.sub}/${s.sample}/${s.stain}`));
    for (const a of assets) expect(have.has(`${a.sub}/${a.sample}/${a.stain}`)).toBe(true);
  });
});

describe('the live listing (DANDI API)', () => {
  const Z1 = '4d19a07b-60b1-44e6-9904-7d5cb10f7963';
  const Z2 = 'bf47be1a-4fed-4105-bcb4-c52534a45b82';
  const Z3 = 'f7e3a560-c4a6-4652-b8c8-66afe580e4cb';
  const strip = (ses: string, stain: string, chunk: number, sample = '90') =>
    `sub-MITU01/ses-${ses}/micr/sub-MITU01_ses-${ses}_sample-${sample}_stain-${stain}_run-1_chunk-${chunk}_SPIM.ome.zarr`;
  it('asks for 1000 assets a page, the glob escaped', () => {
    expect(listingUrl('*_SPIM.json')).toBe(
      'https://api.dandiarchive.org/api/dandisets/000108/versions/draft/assets/?page_size=1000&glob=*_SPIM.json',
    );
    expect(listingUrl('a&b=c')).toContain('glob=a%26b%3Dc');
  });
  it('follows next links only on the DANDI API host, over https', () => {
    expect(nextListingUrl(null)).toBeNull();
    expect(nextListingUrl(undefined)).toBeNull();
    const ok = 'https://api.dandiarchive.org/api/dandisets/000108/versions/draft/assets/?page=2&page_size=1000';
    expect(nextListingUrl(ok)).toBe(ok);
    for (const bad of [
      'http://api.dandiarchive.org/api/x',
      'https://evil.example/api/x',
      'https://api.dandiarchive.org.evil.example/x',
      'https://user@api.dandiarchive.org/x',
      'https://api.dandiarchive.org:8443/x',
      'javascript:alert(1)',
      42,
    ])
      expect(() => nextListingUrl(bad), String(bad)).toThrow('refusing');
  });
  it('checks each asset of a page and drops the rest', () => {
    const p = parseListingPage({
      next: null,
      results: [
        { path: strip('20210919h18m20s55', 'YO', 1), zarr: Z1, blob: null, size: 10 },
        { path: '../etc/passwd', zarr: Z2, size: 1 },
        { path: 'sub-x/<script>', zarr: Z2, size: 1 },
        { path: strip('20210919h18m20s55', 'YO', 2), zarr: 'nope', size: -5 },
        null,
      ],
    });
    expect(p.results).toEqual([
      { path: strip('20210919h18m20s55', 'YO', 1), zarr: Z1, blob: null, size: 10 },
      { path: strip('20210919h18m20s55', 'YO', 2), zarr: null, blob: null, size: 0 },
    ]);
    expect(() => parseListingPage({ detail: 'Not found.' })).toThrow('not a DANDI asset page');
    expect(() => parseListingPage({ results: [], next: 'https://evil.example/' })).toThrow('refusing');
  });
  it('reads a strip path', () => {
    expect(parseStripPath(strip('20210919h18m20s55', 'NN', 7, '112O6R2'))).toEqual({
      sub: 'MITU01',
      session: '20210919h18m20s55',
      sample: '112O6R2',
      stain: 'NN',
      chunk: 7,
    });
    expect(parseStripPath('sub-MITU01/ses-1/micr/sub-OTHER_ses-1_sample-1_stain-YO_run-1_chunk-1_SPIM.ome.zarr')).toBeNull();
    expect(parseStripPath(strip('1', 'YO', 1).replace('.ome.zarr', '.json'))).toBeNull();
  });
  it("joins the listing into the slabs of the page's table (by zarr id), keeping what only the snapshot knows", () => {
    const snap = parseCatalog({ built: '2026-12-20', slabs: [row({ broken: [Z2, Z3], strips: 99, bytes: 1 })] });
    const zarrs = [
      { path: strip('20220101h00m00s00', 'YO', 1), zarr: Z1, blob: null, size: 5 },
      { path: strip('20210919h18m20s55', 'YO', 2), zarr: Z2, blob: null, size: 7 },
      { path: strip('20210919h18m20s55', 'YO', 1, '91'), zarr: Z3, blob: null, size: 1 },
      { path: strip('20210919h18m20s55', 'LEC', 1), zarr: null, blob: null, size: 1 },
    ];
    const sidecars = [{ path: strip('20210919h18m20s55', 'YO', 2).replace('.ome.zarr', '.json'), zarr: null, blob: U, size: 1 }];
    const table = [
      { zarr: Z1, sub: 'MITU01', sample: '90', stain: 'YO', session: '20220101h00m00s00', chunk: 1 },
      { zarr: Z2, sub: 'MITU01', sample: '90', stain: 'YO', session: '20210919h18m20s55', chunk: 2 },
    ];
    const c = liveCatalog(zarrs, sidecars, snap, table, '2026-12-21');
    expect(c.live).toBe(true);
    expect(c.built).toBe('2026-12-21');
    expect(c.extra).toBe(1); // sample 91 is listed but not in the table; the LEC strip has no zarr id
    expect(c.slabs).toEqual([
      {
        sub: 'MITU01',
        sample: '90',
        stain: 'YO',
        sessions: ['20210919h18m20s55', '20220101h00m00s00'],
        strips: 2,
        bytes: 12,
        sidecar: U, // next to the first strip (earliest session, lowest chunk)
        voxel: [2.564, 3.625, 2.564],
        region: 'Entire brain',
        broken: [Z2], // Z3 is not a strip of this slab on DANDI now
      },
    ]);
    // a catalog kept for the session reads back through the same checks
    expect(parseCatalog(JSON.parse(JSON.stringify(c))).slabs).toEqual(c.slabs);
  });
  it("keeps the table's labels where they differ from the BIDS path", () => {
    const path = strip('20220808h22m40s52', 'ABETA', 1, 'mEhm11206x15R2');
    const c = liveCatalog(
      [{ path, zarr: Z1, blob: null, size: 3 }],
      [],
      parseCatalog({ slabs: [] }),
      [{ zarr: Z1, sub: 'MITU01', sample: 'mEhm11206x15R2_ABETA', stain: 'ABETA', session: '20220808h22m40s52', chunk: 1 }],
      'x',
    );
    expect(c.slabs.map((s) => [s.sample, s.bytes, s.voxel])).toEqual([['mEhm11206x15R2_ABETA', 3, null]]);
    expect([c.built, c.extra]).toEqual(['', 0]);
  });
});
