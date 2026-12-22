// Where the pages of a TIFF are: the chain of page offsets, walked here with a limit, because a damaged file can lead it in a circle.
import { READ_LIMITS, ReadError, type Readable } from './types.js';

export interface Pages {
  offsets: number[];
  littleEndian: boolean;
}
export async function pagesOf(f: Readable): Promise<Pages> {
  const get = async (at: number, n: number) => {
    if (at < 0 || at + n > f.size) throw new ReadError(`${f.name} is cut short or damaged: a page lies outside the file`);
    return new DataView(await f.slice(at, at + n).arrayBuffer());
  };
  const h = await get(0, 8);
  const le = h.getUint16(0) === 0x4949;
  const big = h.getUint16(2, le) === 43;
  const u64 = (v: DataView, at: number) => Number(v.getBigUint64(at, le));
  let at = big ? u64(await get(8, 8), 0) : h.getUint32(4, le);
  const offsets: number[] = [];
  const seen = new Set<number>();
  while (at) {
    if (seen.has(at)) throw new ReadError(`${f.name} is damaged: its list of pages goes in a circle`);
    if (offsets.length >= READ_LIMITS.pages)
      throw new ReadError(`${f.name} has more than ${READ_LIMITS.pages} pages, which this page does not read`);
    seen.add(at);
    offsets.push(at);
    const c = await get(at, big ? 8 : 2);
    const n = big ? u64(c, 0) : c.getUint16(0, le);
    if (!n || n > 4096) throw new ReadError(`${f.name} is damaged: a page has ${n} entries`);
    const end = at + (big ? 8 + 20 * n : 2 + 12 * n);
    at = big ? u64(await get(end, 8), 0) : (await get(end, 4)).getUint32(0, le);
  }
  if (!offsets.length) throw new ReadError(`${f.name} has no pages`);
  return { offsets, littleEndian: le };
}
