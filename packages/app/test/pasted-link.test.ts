import { describe, expect, it } from 'vitest';
import { acquisitionsOf } from '../src/modes/catalog.js';
import { parseTarget } from '../src/dandi.js';
import { packedHash } from '../../core/src/shared-view.js';
import { handedOn, leftText, MOST, readLink, readPasted, tooLong } from '../src/pasted-link.js';

const A = '0bda7c93-58c4-4b4e-b1b8-1de2ff0bbd1f';
const B = '1bda7c93-58c4-4b4e-b1b8-1de2ff0bbd1f';
const zarr = (id: string) => `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${id}/`;
const link = (state: unknown) => `https://neuroglancer-demo.appspot.com/#!${encodeURIComponent(JSON.stringify(state))}`;

describe('a pasted link of Neuroglancer', () => {
  it('names its images once, in order, in every form a source has', () => {
    const l = link({ layers: [{ source: zarr(B) }, { source: { url: zarr(A) } }, { source: [zarr(A), { url: zarr(B) }] }] });
    expect(readLink(l)).toEqual({ zarrs: [B, A], others: 0 });
    expect(parseTarget(l)).toBeNull(); // so it is read as a link, not as an address of the archive
  });
  it('counts what is not in the archive, but not drawn layers', () => {
    const l = link({
      layers: [{ source: zarr(A) }, { source: 'precomputed://gs://x/y' }, { source: { url: 'local://annotations' } }, null],
    });
    expect(readLink(l)).toEqual({ zarrs: [A], others: 1 });
    expect(readLink(link({ layers: [{ source: 'precomputed://gs://x/y' }] }))).toEqual({ zarrs: [], others: 1 });
  });
  it('reads one that is not encoded, and a dashboard that has the addresses in its own way', () => {
    expect(readLink(`https://x.org/#!{"layers":[{"source":"${zarr(A)}"}]}`)?.zarrs).toEqual([A]);
    expect(readLink(`https://x.org/?a=${encodeURIComponent(zarr(A))}&b=${encodeURIComponent(zarr(B))}`)?.zarrs).toEqual([A, B]);
  });
  it('says when the view is on another server, and is null for other text', () => {
    expect(readLink('https://x.org/#!https://y.org/state.json')?.elsewhere).toBe(true);
    for (const t of ['', '000108', 'https://example.org/', 'https://x.org/#!%', 'javascript:alert(1)', link({ layers: 3 }), link(null)])
      expect(readLink(t)).toBeNull();
  });
  it('reads a link copied from this page, whose view is packed (#466), as it reads the one written out', async () => {
    const view = JSON.stringify({ v: 1, ui: { mode: 'strip' }, ng: { layers: [{ source: zarr(A) }] } });
    const at = 'https://x.org/index.html';
    const packed = at + (await packedHash(view));
    const is = { link: { zarrs: [A], others: 0 }, say: '' };
    expect(readLink(packed)).toBeNull();
    expect(await readPasted(` ${packed} `)).toEqual(is);
    expect(await readPasted(`${at}#s=${encodeURIComponent(view)}`)).toEqual(is);
    expect((await readPasted(link({ layers: [{ source: zarr(B) }] }))).link?.zarrs).toEqual([B]);
    // cut: said
    expect(await readPasted(packed.slice(0, -9))).toEqual({
      link: null,
      say: 'The link could not be read: it is not complete, or not a link of this page.',
    });
    expect(await readPasted('000108')).toEqual({ link: null, say: '' });
    expect(await readPasted('https://x.org/#top')).toEqual({ link: null, say: '' });
  });
  it('says where a link to a whole slab goes: its source is this page, not an image of the archive', async () => {
    const view = JSON.stringify({ v: 1, ui: { mode: 'slab' }, ng: { layers: [{ source: `precomputed://https://x.org/slab/${A}+${B}` }] } });
    const say = { link: null, say: 'Open this link in the address bar.' };
    expect(await readPasted(`https://x.org/index.html${await packedHash(view)}`)).toEqual(say);
    expect(await readPasted(`https://x.org/index.html#s=${encodeURIComponent(view)}`)).toEqual(say);
  });
  it('says that a text is too long to be looked at', () => {
    expect(tooLong(` ${'x'.repeat(MOST.text)} `)).toBe('');
    const long = 'x'.repeat(MOST.text + 1);
    for (const t of [`https://x.org/#!${long}`, `#s=${long}`])
      expect(tooLong(t)).toMatch(/^This link is too long: .* 2,000,000 characters\. Copy it again with fewer/);
    expect(tooLong(long)).toMatch(/^This text is too long: .* 2,000,000 characters\. Type the number of a dandiset, or paste a link\.$/);
  });
  it('is handed on whole; of one that is too long, enough to say so, and never half a sign', () => {
    for (const t of ['000108', 'https://x.org/#\u{1f9e0}', 'x'.repeat(MOST.text)]) expect(handedOn(t)).toBe(t);
    const cut = handedOn(`${'x'.repeat(MOST.text - 1)}\u{1f9e0} and more`); // the cut is in the middle of the last sign
    expect(tooLong(cut)).toMatch(/too long/);
    expect(cut).toHaveLength(MOST.text + 1);
    expect(encodeURIComponent(cut.slice(-3))).toBe('x%EF%BF%BD%E2%80%A6');
    expect(handedOn('a\ud83e#b')).toBe('a\ufffd#b');
  });
  it('reads the `url` of a source only when it is a text, however deep the object is', async () => {
    const deep = `{"layers":[{"source":${'{"url":'.repeat(200_000)}"${zarr(A)}"${'}'.repeat(200_000)}}]}`;
    expect(readLink(`https://x.org/#!${deep}`)).toEqual({ zarrs: [], others: 0 });
    const view = `{"v":1,"ng":${deep}}`;
    for (const hash of [`#s=${encodeURIComponent(view)}`, await packedHash(view)])
      expect((await readPasted(`https://x.org/index.html${hash}`)).link?.zarrs ?? []).toEqual([]);
  });
  it('says how many images stay out', () => {
    expect(leftText(0)).toBe('');
    expect(leftText(1)).toContain('1 image more, which is');
    expect(leftText(3)).toContain('3 images more, which are');
  });
});

describe('acquisitions of a slab', () => {
  const row = (session: string, chunk: number, more = {}) => ({
    zarr: `${session}-${chunk}`,
    sub: 'S',
    sample: '1',
    stain: 'YO',
    session,
    chunk,
    ...more,
  });
  const rows = [
    row('20210101', 2),
    row('20210101', 1),
    row('20220101', 1),
    row('20220101', 2),
    row('20230101', 1),
    row('20210101', 1, { stain: 'NN' }),
  ];
  it('has the whole ones first, the newest of them first, strips in order', () => {
    const got = acquisitionsOf(rows, { sub: 'S', sample: '1', stain: 'YO' });
    expect(got.map((a) => a.session)).toEqual(['20220101', '20210101', '20230101']);
    expect(got[1]!.strips.map((r) => r.chunk)).toEqual([1, 2]);
  });
  it('has the time too when two are of one day, and counts a strip that was imaged twice once', () => {
    const two = [row('20220112h22m50s21', 1), row('20220112h22m50s21', 1), row('20220112h23m46s43', 1)];
    const got = acquisitionsOf(two, { sub: 'S', sample: '1', stain: 'YO' });
    expect(got.map((a) => [a.when, a.count])).toEqual([
      ['2022-01-12 23:46', 1],
      ['2022-01-12 22:50', 1],
    ]);
  });
  it('leaves out incomplete strips', () => {
    expect(acquisitionsOf(rows, { sub: 'S', sample: '1', stain: 'YO' }, ['20220101-2'])[0]!.session).toBe('20210101');
  });
});
