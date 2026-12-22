// A folder on the computer without a page (issue #269): reading names, sections and contrasts, side files, and finding a project's files again.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { FileRef, VolumeInfo } from '@hwseg/core';
import { guessFacts, inStackOrder, namePattern, positionsFrom, withFacts } from '../src/facts.js';
import {
  findAgain,
  FolderCollection,
  folderOfFiles,
  folderOfHandle,
  type DirHandle,
  type FileHandle,
  type FolderItem,
} from '../src/folder.js';
import { localFiles, readSpec, specOf } from '../src/image-spec.js';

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
  it('a pattern says where they stand', () => {
    const f = namePattern('*_{section}_{contrast}');
    expect(f('a/brain_12_BF.tif')).toEqual({ section: '12', contrast: 'brightfield' });
    expect(f('a/brain12.tif')).toBeNull();
    expect(namePattern('{contrast}/x({section})@{position}')('nissl/x(3b)@120.5.tif')).toEqual({
      contrast: 'Nissl',
      section: '3b',
      position: 120.5,
    });
    for (const bad of ['', 'abc', '{sectoin}', '{section}{section}']) expect(() => namePattern(bad)).toThrow();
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
    ];
    expect(inStackOrder(l, 'section').map((x) => x.path)).toEqual(['e2', 'b2', 'c10', 'a10', 'd']);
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
  it('the files of a folder input are the same', async () => {
    const f = (p: string) => Object.defineProperty(new File(['one'], p.split('/').pop()!), 'webkitRelativePath', { value: p });
    const folder = folderOfFiles([f('brain/DF/s1.tif'), f('brain/.git/x.tif'), f('brain/top.png'), f('brain/a.zarr/0/0.tif')]);
    expect(folder.name).toBe('brain');
    expect((await all(new FolderCollection(folder, tools))).map((i) => [i.path, i.size])).toEqual([
      ['top.png', 3],
      ['DF/s1.tif', 3],
    ]);
  });
  it('finds the files of a project again: same place, another folder above or below, never another content', async () => {
    const want = await Promise.all(
      [
        ['DF/s1.tif', 'one'],
        ['DF/s2.tif', 'two'],
      ].map(async ([p, t]) => ({ path: p!, size: 3, digest: (await fingerprint(new File([t!], 'x'))).digest })),
    );
    const names = async (t: Tree) => (await findAgain(want, folderOfHandle(dir('f', t)), tools)).map((f) => f.name);
    expect(await names(tree)).toEqual(['s1.tif', 's2.tif']);
    expect(await names(tree.DF as Tree)).toEqual(['s1.tif', 's2.tif']);
    expect(await names({ up: { old: { 's1.tif': 'eno' }, ...tree } })).toEqual(['s1.tif', 's2.tif']);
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
