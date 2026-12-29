// A folder on the computer without a page (issue #269): reading names, sections and contrasts, side files, and finding a project's files again.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { FileRef, VolumeInfo } from '@allineate/core';
import { inOrder } from '../src/arrange.js';
import { guessFacts, namePattern, patternSample, positionsFrom, said, withFacts } from '../src/facts.js';
import {
  findAgain,
  FolderCollection,
  folderOfFiles,
  folderOfHandle,
  type DirHandle,
  type FileHandle,
  type FolderItem,
  goneText,
  renamedText,
  sameFiles,
} from '../src/folder.js';
import { localFiles, planeText, readSpec, renamedPlanes, specOf } from '../src/image-spec.js';

type Tree = { [name: string]: Tree | string };
/** a directory handle over a tree of texts, that counts the files it opens */
function dir(name: string, tree: Tree, opened: string[] = []): DirHandle {
  const file = (n: string, text: string): FileHandle => ({
    kind: 'file',
    name: n,
    getFile: async () => (opened.push(n), new File([text], n)),
  });
  const get = (n: string, kind: 'file' | 'directory') => {
    const v = tree[n];
    if (v === undefined || (typeof v === 'string') !== (kind === 'file')) throw new Error('NotFoundError');
    return v;
  };
  return {
    kind: 'directory',
    name,
    async *values() {
      for (const [n, v] of Object.entries(tree)) yield typeof v === 'string' ? file(n, v) : dir(n, v, opened);
    },
    getDirectoryHandle: async (n) => dir(n, get(n, 'directory') as Tree, opened),
    getFileHandle: async (n) => file(n, get(n, 'file') as string),
  };
}
const fingerprint = async (f: File): Promise<FileRef> => ({
  name: f.name,
  size: f.size,
  digest: 'sha256:' + createHash('sha256').update(new Uint8Array(await f.arrayBuffer())).digest('hex'), // prettier-ignore
});
const tools = { fingerprint, thumbnail: async () => null };
const all = async (c: FolderCollection) => {
  const out: FolderItem[] = [];
  for await (const p of c.items()) out.push(...p.items);
  return out;
};

describe('sections and contrasts', () => {
  it('are read from names and folders that say them', () => {
    expect(guessFacts('brain/s012_DF.tif')).toEqual({ section: '12', contrast: 'darkfield' });
    expect(guessFacts('Nissl/Section 7.tif')).toEqual({ section: '7', contrast: 'Nissl' });
    expect(guessFacts('dark field/slice-003.png')).toEqual({ section: '3', contrast: 'darkfield' });
    expect(guessFacts('constructor/mouse12_x3.tif')).toEqual({});
  });
  it('a guess is a section number, or there is none', () => {
    const section = (p: string) => guessFacts(p).section;
    // the words come before a bare "s": here S1 and S3 are animals or slides
    for (const n of [1, 2, 52]) expect(section(`S1_slice${String(n).padStart(3, '0')}_BF.jpg`)).toBe(String(n));
    expect(section('S3_section_7_NS.tif')).toBe('7');
    expect(section('slide_s1_sec_0101_DF.tif')).toBe('101');
    expect(section('section no. 12.tif')).toBe('12');
    // a bare one, when nothing else can be it
    expect(section('M23_s001_NS_10x.tif')).toBe('1');
    expect(section('Brain1-S12-DAPI.tif')).toBe('12');
    expect(section('sub-01_s012_2.5um.tif')).toBe('12');
    expect(section('2024-05-01_s2_he.jpg')).toBe('2');
    expect(section('Case5 S02 R1 GFP.tif')).toBe('2');
    expect(section('section 7/s2.tif')).toBe('7');
    for (const none of [
      'S3-s1-DAPI.png', // two of them
      'S3-s3-DAPI.png',
      'S1_001_BF.tif', // 001 may be the section
      'S1_img0012.tif',
      'Slide1-S3.tif', // counted anew on each slide
      'slide 4/section2.tif',
      'section_2024_05_01.tif',
      'IMG_0012.JPG',
      'slice_10x.tif',
      'slices 40um/brain_3.tif',
      'sections 5-8.tif',
      'S1_section012a.tif',
      'section 3 slice 2.tif',
      'mousebrain_12_DF.tif',
    ])
      expect([none, section(none)]).toEqual([none, undefined]);
  });
  it('a pattern says where they stand', () => {
    const f = namePattern('*_{section}_{contrast}');
    expect(f('a/brain_12_BF.tif')).toEqual({ section: '12', contrast: 'brightfield' });
    expect(f('a/brain12.tif')).toBeNull();
    expect(namePattern('{contrast}/x({section})@{position}')('nissl/x(3b)@120.5.tif')).toEqual({
      contrast: 'Nissl',
      section: '3b',
      position: 120.5,
    });
    // `*` takes what it can, a field takes the whole number
    expect(f('M23_brain_1_DF.tif')).toEqual({ section: '1', contrast: 'darkfield' });
    expect(f('M23_left_012_dark_field.tif')).toEqual({ section: '12', contrast: 'darkfield' });
    expect(f('mouse12_brain_DF.tif')).toBeNull();
    const g = namePattern('*slice{section}*');
    expect(['001', '010', '052', '012a'].map((n) => g(`S1_slice${n}_BF.jpg`)?.section)).toEqual(['1', '10', '52', '012a']);
    expect(namePattern('*-s{section}-*')('S3-s52-DAPI.png')).toEqual({ section: '52' });
    expect(namePattern('*_{section}_*')('M23_s045_10x_DF.tif')).toEqual({ section: '45' });
    expect(namePattern('*_{contrast}*')('M23_brain_DF.tif')).toEqual({ contrast: 'darkfield' });
    expect(namePattern('{section}-{position}')('12-600.5.tif')).toEqual({ section: '12', position: 600.5 });
    expect(namePattern('*{position}')('a120.5.tif')).toEqual({ position: 120.5 });
    for (const bad of ['', 'abc', '{sectoin}', '{section}{section}']) expect(() => namePattern(bad)).toThrow();
  });
  it('a pattern shows the first, the middle and the last name it reads', () => {
    const f = namePattern('*slice{section}*');
    const hits = Array.from({ length: 52 }, (_, i) => `S1_slice${String(i + 1).padStart(3, '0')}_BF.jpg`).map((n) => [n, f(n)!] as const);
    expect(patternSample(hits)).toBe(
      'First: S1_slice001_BF.jpg: section 1. Middle: S1_slice027_BF.jpg: section 27. Last: S1_slice052_BF.jpg: section 52.',
    );
    expect(patternSample(hits.slice(0, 1))).toBe('First: S1_slice001_BF.jpg: section 1.');
    expect(patternSample([])).toBe('');
  });
  it('an assumed position stays assumed when a section or contrast is named', () => {
    const was = { section: '3', position: 120, from: 'assumed' } as const;
    expect(said(was, namePattern('s{section}_{contrast}')('s4_DF.tif')!)).toEqual({
      section: '4',
      contrast: 'darkfield',
      position: 120,
      from: 'assumed',
    });
    expect(said(was, { position: 90 }).from).toBe('stated');
    expect(said({ section: '3', from: 'assumed' }, { section: '4' }).from).toBe('stated');
  });
  it('positions follow from section numbers, and an order keeps one section together', () => {
    expect(positionsFrom(['s3', '5', '3'], 60)).toEqual([0, 120, 0]);
    expect(positionsFrom(['3', undefined], 60)).toBeNull();
    expect(positionsFrom(['3', 'a1b2'], 60)).toBeNull();
    const l = [
      { path: 'a10', facts: { section: '10', contrast: 'Nissl' } },
      { path: 'b2', facts: { section: '2', contrast: 'Nissl' } },
      { path: 'c10', facts: { section: '10', contrast: 'darkfield' } },
      { path: 'd', facts: {} },
      { path: 'e2', facts: { section: '2', contrast: 'brightfield' } },
    ].map((x) => ({ ...x, id: x.path, props: {} }));
    expect(inOrder(l, ['section']).map((x) => x.path)).toEqual(['e2', 'b2', 'c10', 'a10', 'd']);
    expect(withFacts([{ name: 'a', section: '1' }], [{ section: undefined, position: 4 }])).toEqual([
      { name: 'a', section: undefined, position: 4 },
    ]);
  });
});

describe('a folder', () => {
  const tree: Tree = {
    '.DS_Store': 'x',
    'notes.txt': 'x',
    DF: { 's2.tif': 'two', 's1.tif': 'one', '._s1.tif': 'x' },
    'sub-1': { 'sub-1_sample-3_BF.png': 'three', 'sub-1_BF.json': '{"PixelSize":[0.5,0.5],"SliceThickness":40}' },
    'big.zarr': { '0.tif': 'x' },
  };
  it('gives its images by their names, without opening one', async () => {
    const opened: string[] = [];
    const c = new FolderCollection(folderOfHandle(dir('brain', tree, opened)), tools);
    const l = await all(c);
    expect(l.map((i) => i.path)).toEqual(['DF/s2.tif', 'DF/s1.tif', 'sub-1/sub-1_sample-3_BF.png']);
    expect([opened, c.more]).toEqual([[], false]);
    expect(l[0]!.props).toMatchObject({ section: '2', contrast: 'darkfield', format: 'TIFF' });
    const r = await c.resolve([l[1]!, l[0]!]);
    expect(r.local!.map((f) => f.name)).toEqual(['s1.tif', 's2.tif']);
    expect(r.files[0]).toMatchObject({ name: 's1.tif', size: 3, local: { folder: 'brain', path: 'DF/s1.tif' } });
    expect(r.planes[1]).toEqual({ name: 's2.tif', section: '2', contrast: 'darkfield', from: 'assumed' });
    expect(await c.resolve([l[2]!])).toMatchObject({ voxel: [null, 0.5, 0.5], thickness: 40, planes: [{ section: '3', from: 'stated' }] });
  });
  it('stops at a limit and goes on when asked', async () => {
    const c = new FolderCollection(folderOfHandle(dir('brain', tree)), tools, 3);
    expect((await all(c)).length).toBe(2);
    expect(c.more).toBe(true);
    expect((await all(c)).map((i) => i.path)).toEqual(['sub-1/sub-1_sample-3_BF.png']);
    expect(c.more).toBe(false);
  });
  it('counts the images of formats it does not read', async () => {
    const t = { 'a.czi': 'x', 'b.CZI': 'x', x: { 'c.svs': 'x', 'd.bmp': 'x' }, 'n.txt': 'x', 'z.tif': 'x' };
    const c = new FolderCollection(folderOfHandle(dir('brain', t)), tools);
    await all(c);
    expect(c.othersText()).toBe('4 files of other formats are not shown (CZI: 2, SVS: 1, BMP: 1).');
  });
  it('a folder that went away is said in plain words', () => {
    expect(goneText(new DOMException('x', 'NotFoundError'), 'brain')).toMatch(
      /^The folder "brain", or a file in it, is no longer where it was/,
    );
    expect(goneText(new Error('x'), 'brain')).toBeNull();
  });
  it('a folder input chosen again is the same folder when its files are', async () => {
    const f = (p: string, t: number) =>
      Object.defineProperty(new File(['one'], p.split('/').pop()!, { lastModified: t }), 'webkitRelativePath', { value: p });
    const l = [{ path: 's1.tif' }, { path: 's2.tif' }];
    const a = folderOfFiles([f('brain/s1.tif', 1), f('brain/s2.tif', 2)]);
    expect(await sameFiles(a, folderOfFiles([f('brain/s1.tif', 1), f('brain/s3.tif', 2)]), l)).toBe(true);
    expect(await sameFiles(a, folderOfFiles([f('brain/s1.tif', 7), f('brain/s2.tif', 8)]), l)).toBe(false); // another animal
    expect(await sameFiles(a, folderOfFiles([f('brain2/s1.tif', 1), f('brain2/s2.tif', 2)]), l)).toBe(false);
  });
  it('the files of a folder input are the same', async () => {
    const f = (p: string) => Object.defineProperty(new File(['one'], p.split('/').pop()!), 'webkitRelativePath', { value: p });
    const folder = folderOfFiles([f('brain/DF/s1.tif'), f('brain/.git/x.tif'), f('brain/top.png'), f('brain/a.zarr/0/0.tif')]);
    expect(folder.name).toBe('brain');
    expect((await all(new FolderCollection(folder, tools))).map((i) => [i.path, i.size])).toEqual([
      ['top.png', 3],
      ['DF/s1.tif', 3],
    ]);
  });
  it('files chosen one by one may have the same name: each keeps its own place and content', async () => {
    const f = (n: string, t: string) => new File([t], n);
    const c = new FolderCollection(
      folderOfFiles([f('image.tif', 'one'), f('image.tif', 'other'), f('b.tif', 'b'), f('my.zip', 'z')]),
      tools,
    );
    const l = await all(c);
    expect(l.map((i) => [i.name, i.path, i.size])).toEqual([
      ['image.tif', 'image.tif', 3],
      ['b.tif', 'b.tif', 1],
      ['image.tif', 'same name B/image.tif', 5],
    ]);
    expect(l.every((i) => i.props.section === undefined)).toBe(true);
    expect(await Promise.all((await c.resolve(l)).local!.map((x) => x.text()))).toEqual(['one', 'b', 'other']);
    expect(c.projects).toEqual(['my.zip']);
  });
  it('a side file that could belong to either of two files with one name says nothing about them', async () => {
    const f = (n: string, t: string) => new File([t], n);
    const pixels = async (...files: File[]) => {
      const c = new FolderCollection(folderOfFiles(files), tools);
      return (await c.resolve(await all(c))).planes.map((p) => p.pixel);
    };
    const size = '{"PixelSize":[0.5,0.5]}';
    expect(await pixels(f('scan.ome.tif', 'one'), f('scan.json', size))).toEqual([0.5]);
    expect(await pixels(f('scan.ome.tif', 'one'), f('scan.ome.tif', 'other'), f('scan.json', size))).toEqual([undefined, undefined]);
    const png = 'sub-1_sample-2_SEM.png';
    expect(await pixels(f(png, 'one'), f(png, 'other'), f('sub-1_SEM.json', size))).toEqual([undefined, undefined]);
    expect(await pixels(f('scan.tif', 'one'), f('scan.json', size), f('scan.json', '{"PixelSize":[2,2]}'))).toEqual([undefined]);
  });
  it('finds the files of a project again: same place, another folder above or below, never another content', async () => {
    const want = await Promise.all(
      [
        ['DF/s1.tif', 'one'],
        ['DF/s2.tif', 'two'],
      ].map(async ([p, t]) => ({ path: p!, size: 3, digest: (await fingerprint(new File([t!], 'x'))).digest })),
    );
    const names = async (t: Tree) => (await findAgain(want, folderOfHandle(dir('f', t)), tools)).files.map((f) => f.name);
    expect(await names(tree)).toEqual(['s1.tif', 's2.tif']);
    expect(await names(tree.DF as Tree)).toEqual(['s1.tif', 's2.tif']);
    expect(await names({ up: { old: { 's1.tif': 'eno' }, ...tree } })).toEqual(['s1.tif', 's2.tif']);
    // under other names too, and which
    const again = async (t: Tree) => {
      const r = await findAgain(want, folderOfHandle(dir('f', t)), tools);
      return [await Promise.all(r.files.map((f) => f.text())), r.paths, renamedText(r.renamed)];
    };
    expect(await again({ DF: { 's01.tif': 'one', 's2.tif': 'two' } })).toEqual([
      ['one', 'two'],
      ['DF/s01.tif', 'DF/s2.tif'],
      '1 file has another name than in the project, with the same content: s1.tif is now s01.tif.',
    ]);
    expect(await again({ DF: { 's1.tif': 'two', 's2.tif': 'one' } })).toEqual([
      ['one', 'two'],
      ['DF/s2.tif', 'DF/s1.tif'],
      '2 files have another name than in the project, with the same content: s1.tif is now s2.tif, s2.tif is now s1.tif.',
    ]);
    expect((await again(tree))[2]).toBe('');
    await expect(names({ DF: { 's1.tif': 'one', 's2.tif': 'owt' } })).rejects.toThrow(/1 of 2 files is not in "f".*DF\/s2\.tif/);
  });
});

describe('a project with images of a folder', () => {
  const digest = 'sha256:' + 'ab'.repeat(32);
  const info = {
    id: 'f' + 'ab'.repeat(32),
    name: 's1.tif',
    voxel: [null, 1, 1],
    shape: 'plane',
    options: {},
    files: [{ name: 's1.tif', size: 3, digest, local: { folder: 'brain', path: 'DF/s1.tif' } }],
  } as unknown as VolumeInfo;
  it('names them by path, size and digest', () => {
    const s = readSpec(JSON.parse(JSON.stringify(specOf(info))));
    expect(s.folder).toBe('brain');
    expect(localFiles(s)).toEqual([{ path: 'DF/s1.tif', size: 3, digest }]);
  });
  it('that give a section another number than its name are counted', () => {
    const planes = [{ section: '1', contrast: 'darkfield' }];
    expect(renamedPlanes(readSpec({ ...specOf(info), planes }), info.files)).toEqual([]);
    expect(renamedPlanes(readSpec({ ...specOf(info), planes: [{ section: '2', contrast: 'darkfield' }] }), info.files)).toEqual([0]);
  });
  it('planes from files with one name are told apart by their folders', () => {
    const file = (p: string) => ({ name: 's1.tif', size: 3, digest, local: { folder: 'brain', path: p } });
    const v = {
      ...info,
      size: [3, 1, 1],
      files: [file('A/s1.tif'), file('B/s1.tif'), { ...file('B/s2.tif'), name: 's2.tif' }],
    } as VolumeInfo;
    const w = {
      ...v,
      planes: [
        { name: 's1.tif', section: '1' },
        { name: 's1.tif', section: '1' },
        { name: 's2.tif', section: '2' },
      ],
    };
    expect([0, 1, 2].map((z) => planeText(w, z))).toEqual([
      'Plane 0 (0–2): section 1, A/s1.tif',
      'Plane 1 (0–2): section 1, B/s1.tif',
      'Plane 2 (0–2): section 2',
    ]);
  });
  it('is not trusted', () => {
    const s = specOf(info);
    for (const f of [
      { path: '../x', size: 3, digest },
      { path: '/etc/x', size: 3, digest },
      { path: 'x', size: -1, digest },
      { path: 'x', size: 3, digest: 'md5:1' },
    ])
      expect(() => readSpec({ ...s, files: [f] })).toThrow(/a file/);
    expect(() => readSpec({ ...s, files: [{ path: 'x', size: 3, digest }, { asset: 'x' }] })).toThrow(/a file/);
  });
});
