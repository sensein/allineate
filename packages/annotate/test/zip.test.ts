import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { crc32, listZip, readZip, safeEntryName, streamInflate, writeZip, ZipError, DEFAULT_ZIP_LIMITS } from '../src/index.js';

const enc = new TextEncoder();
/** bytes <-> a string of one char per byte (to find and patch header fields by their text) */
const toStr = (b: Uint8Array): string => Array.from(b, (c) => String.fromCharCode(c)).join('');
const fromStr = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
const entries = () => [
  { name: 'project.json', data: enc.encode('{"a": 1}') },
  { name: 'labels/trace/chunks/regions/labels/0.0.1', data: new Uint8Array([120, 156, 1, 2, 3, 0, 255]) },
  { name: 'empty.txt', data: new Uint8Array(0) },
];

/** A ZIP whose entries are deflated (as `zip` or Python's ZIP_DEFLATED write them), built here with node's zlib. */
function deflatedZip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const cd: Uint8Array[] = [];
  let off = 0;
  for (const f of files) {
    const comp = deflateRawSync(f.data);
    const name = enc.encode(f.name);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(8, 8, true);
    lh.setUint32(14, crc32(f.data), true);
    lh.setUint32(18, comp.length, true);
    lh.setUint32(22, f.data.length, true);
    lh.setUint16(26, name.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(10, 8, true);
    ch.setUint32(16, crc32(f.data), true);
    ch.setUint32(20, comp.length, true);
    ch.setUint32(24, f.data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, off, true);
    parts.push(new Uint8Array(lh.buffer), name, comp);
    cd.push(new Uint8Array(ch.buffer), name);
    off += 30 + name.length + comp.length;
  }
  const cdSize = cd.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, off, true);
  const all = [...parts, ...cd, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const p of all) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe('zip', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
  it('round-trips stored entries in order, byte for byte, and writes the same bytes for the same input', async () => {
    const t = new Date('2026-12-16T12:00:00Z');
    const z = writeZip(entries(), t);
    const back = await readZip(z);
    expect([...back.keys()]).toEqual(entries().map((e) => e.name));
    for (const e of entries()) expect(back.get(e.name)).toEqual(e.data);
    expect(writeZip(entries(), t)).toEqual(z);
    expect(listZip(z).every((e) => e.method === 0)).toBe(true);
  });
  it('reads deflated entries made by other tools', async () => {
    const big = new Uint8Array(100000).map((_, i) => (i * 7) % 13);
    const back = await readZip(
      deflatedZip([
        { name: 'a.json', data: enc.encode('{"x": [1, 2, 3]}') },
        { name: 'b/c', data: big },
      ]),
    );
    expect(new TextDecoder().decode(back.get('a.json'))).toBe('{"x": [1, 2, 3]}');
    expect(back.get('b/c')).toEqual(big);
  });
  it('accepts only safe relative names', () => {
    for (const ok of ['project.json', 'labels/trace/chunks/regions/prov/0.0.1', 'code/editor.py']) expect(safeEntryName(ok)).toBe(true);
    for (const bad of ['', '/abs', 'a/../b', '../x', './x', 'a//b', 'a\\b', 'dir/', 'a b', 'ü']) expect(safeEntryName(bad)).toBe(false);
    expect(() => writeZip([{ name: '../evil', data: new Uint8Array(1) }])).toThrow(ZipError);
    expect(() => writeZip([...entries(), entries()[0]!])).toThrow(/duplicate/);
  });
  it('refuses unsafe names, duplicates, encryption and unknown methods in files it reads', async () => {
    const patchName = (z: Uint8Array, from: string, to: string) => fromStr(toStr(z).split(from).join(to));
    const z = writeZip([{ name: 'aa/bb', data: enc.encode('x') }]);
    await expect(readZip(patchName(z, 'aa/bb', '../bb'))).rejects.toThrow(/unsafe entry name/);
    const two = writeZip([
      { name: 'x1', data: enc.encode('1') },
      { name: 'x2', data: enc.encode('2') },
    ]);
    await expect(readZip(patchName(two, 'x2', 'x1'))).rejects.toThrow(/duplicate/);
    const cd = listZip(z)[0]!;
    const cdAt = toStr(z).lastIndexOf('PK\x01\x02');
    const enc1 = z.slice();
    new DataView(enc1.buffer).setUint16(cdAt + 8, 0x0801, true);
    await expect(readZip(enc1)).rejects.toThrow(/encrypted/);
    const bz = z.slice();
    new DataView(bz.buffer).setUint16(cdAt + 10, 12, true);
    await expect(readZip(bz)).rejects.toThrow(/method 12/);
    expect(cd.size).toBe(1);
  });
  it('detects corruption: CRC, truncation, overlap, zip64 markers and non-ZIP input', async () => {
    const z = writeZip(entries());
    const bad = z.slice();
    bad[30 + 'project.json'.length + 2]! ^= 0xff;
    await expect(readZip(bad)).rejects.toThrow(/CRC mismatch/);
    await expect(readZip(z.subarray(0, z.length - 10))).rejects.toThrow(ZipError);
    await expect(readZip(enc.encode('{"schema": "x"}'))).rejects.toThrow(/not a ZIP/);
    // the second entry's directory record points at the first entry's data
    const two = writeZip([
      { name: 'x1', data: enc.encode('aaaa') },
      { name: 'x2', data: enc.encode('aaaa') },
    ]);
    const cd2 = toStr(two).lastIndexOf('PK\x01\x02');
    const ov = two.slice();
    new DataView(ov.buffer).setUint32(cd2 + 42, 0, true);
    await expect(readZip(ov)).rejects.toThrow(/overlaps|duplicate|local header/);
    const z64 = z.slice();
    new DataView(z64.buffer).setUint32(z64.length - 6, 0xffffffff, true);
    await expect(readZip(z64)).rejects.toThrow(/zip64/);
  });
  it('enforces entry count, entry size, total size and compression ratio before decompressing', async () => {
    const z = writeZip(entries());
    await expect(readZip(z, { ...DEFAULT_ZIP_LIMITS, maxEntries: 2 })).rejects.toThrow(/3 entries/);
    await expect(readZip(z, { ...DEFAULT_ZIP_LIMITS, maxEntryBytes: 7 })).rejects.toThrow(/limit 7/);
    await expect(readZip(z, { ...DEFAULT_ZIP_LIMITS, maxTotalBytes: 10 })).rejects.toThrow(/in total/);
    const bomb = deflatedZip([{ name: 'zeros', data: new Uint8Array(4 << 20) }]);
    await expect(readZip(bomb, { ...DEFAULT_ZIP_LIMITS, maxRatio: 100 })).rejects.toThrow(/ratio/);
    await expect(readZip(bomb)).rejects.toThrow(/ratio above 1000/); // 4 MiB of zeros deflate about 1000:1
    expect((await readZip(bomb, { ...DEFAULT_ZIP_LIMITS, maxRatio: 5000 })).get('zeros')!.length).toBe(4 << 20);
  });
  it('stops decompressing as soon as the output passes its limit', async () => {
    const z = deflateRawSync(new Uint8Array(1 << 20));
    await expect(streamInflate('deflate-raw', z, 1000)).rejects.toThrow(/exceeds 1000/);
    expect((await streamInflate('deflate-raw', z, 1 << 20)).length).toBe(1 << 20);
    await expect(streamInflate('deflate-raw', new Uint8Array([1, 2, 3, 4]), 100)).rejects.toThrow(ZipError);
  });
});
