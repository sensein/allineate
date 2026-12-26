// Small made-up OME-Zarrs for tests: Zarr v2 and v3, with and without shards, several levels, any number of dimensions. Everything comes
// from a formula, so a test knows the value of every voxel. No files: a store is a Map from path to bytes, and serveZarrs() answers for the
// archive's storage in a browser context.
import zlib from 'zlib';

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1; return c >>> 0; });
export const crc32c = (b) => { let c = ~0; for (const v of b) c = (c >>> 8) ^ CRC[(c ^ v) & 255]; return ~c >>> 0; };
const ARRAYS = { uint8: Uint8Array, uint16: Uint16Array, float32: Float32Array, float64: Float64Array, uint64: BigUint64Array };
const V2 = { uint8: '|u1', uint16: '<u2', float32: '<f4', float64: '<f8', uint64: '<u8' };
const count = (s) => s.reduce((a, b) => a * b, 1);
/** every position of a grid, last dimension fastest */
function* grid(n) { const p = n.map(() => 0); for (let i = 0; i < count(n); i++) { yield [...p]; for (let d = n.length - 1; d >= 0 && ++p[d] === n[d]; d--) p[d] = 0; } }

/**
 * A store. `axes`: OME axes, one per dimension; `shape`: of the finest level; `value(position)`: the value there (position in the order of
 * the axes); `chunk`: the part that is read at once; `shard`: how many of them a shard holds per dimension (v3); `scale`, `place`: of the
 * finest level in the units of the axes (place: the center of the first voxel); `levels`; `halve`: which dimensions get coarser;
 * `gap`: the index of a shard stands at its start, and that many bytes that are never sent before its first part, as in a very large shard;
 * `into`: { name, affine } of another space that a 0.6 file puts the image into; `version`: of OME-Zarr; `codecName`: gzip, or blosc as in the archive's own scans (here without compression); `damage`: cut every chunk short.
 */
export function makeZarr({ v = 3, version = v === 2 ? '0.4' : '0.5', axes, shape, dtype = 'uint8', value, chunk, shard = null, scale, place = null, levels = 1, halve = axes.map((a) => a.type === 'space'), omero, gzip = true, damage = false, codecName = 'gzip', separator = '/', into = null, gap = null }) {
  const out = new Map(), put = (k, x) => out.set(k, Buffer.isBuffer(x) ? x : Buffer.from(JSON.stringify(x))), T = ARRAYS[dtype], as = dtype === 'uint64' ? BigInt : Number, six = /^0\.6/.test(version);
  const pack = (a) => { let b = Buffer.from(a.buffer, a.byteOffset, a.byteLength); if (codecName === 'blosc') { const n = Buffer.alloc(16); n.set([2, 1, 2, a.BYTES_PER_ELEMENT]); [b.length, b.length, b.length + 16].forEach((v_, i) => n.writeUInt32LE(v_, 4 + 4 * i)); b = Buffer.concat([n, b]); } else if (gzip) b = zlib.gzipSync(b); return damage ? b.subarray(0, b.length >> 1) : b; };
  let now = { shape, data: null }; const at = (s, p) => p.reduce((i, q, d) => i * s[d] + q, 0);
  now.data = new T(count(shape)); { let i = 0; for (const p of grid(shape)) now.data[i++] = as(value(p)); }
  const datasets = [];
  for (let l = 0; l < levels; l++) {
    if (l) {   // means of 2 voxels per halved dimension
      const was = now, s = was.shape.map((n, d) => (halve[d] ? Math.ceil(n / 2) : n)), data = new T(count(s)); let i = 0;
      for (const p of grid(s)) { let sum = 0, n = 0; for (const q of grid(s.map((_, d) => (halve[d] ? 2 : 1)))) { const r = p.map((x, d) => (halve[d] ? 2 * x : x) + q[d]); if (r.every((x, d) => x < was.shape[d])) { sum += Number(was.data[at(was.shape, r)]); n++; } } data[i++] = as(dtype.startsWith('float') ? sum / n : Math.round(sum / n)); }
      now = { shape: s, data };
    }
    const f = halve.map((h) => (h ? 2 ** l : 1)), S = scale.map((s, d) => s * f[d]), P = scale.map((s, d) => (place ? place[d] : 0) + (s * (f[d] - 1)) / 2), path = String(l);
    const steps = [{ type: 'scale', scale: S }, ...(place || six || l ? [{ type: 'translation', translation: P }] : [])];
    datasets.push({ path, coordinateTransformations: six ? [{ type: 'sequence', input: { path }, output: { name: 'physical' }, transformations: steps }] : steps });
    /** the bytes of one chunk; past the edge: 0 */
    const part = (c) => { const a = new T(count(chunk)); let i = 0, any = false; for (const p of grid(chunk)) { const q = p.map((x, d) => c[d] * chunk[d] + x); if (q.every((x, d) => x < now.shape[d])) { a[i] = now.data[at(now.shape, q)]; any = true; } i++; } return any ? pack(a) : null; };
    if (v === 2) {
      put(`${path}/.zarray`, { zarr_format: 2, shape: now.shape, chunks: chunk, dtype: V2[dtype], compressor: codecName === 'blosc' ? { id: 'blosc', cname: 'zstd', clevel: 5, shuffle: 1, blocksize: 0 } : gzip ? { id: codecName, level: 5 } : null, filters: null, fill_value: 0, order: 'C', dimension_separator: separator });
      for (const c of grid(now.shape.map((n, d) => Math.ceil(n / chunk[d])))) put(`${path}/${c.join(separator)}`, part(c));
    } else {
      const codecs = [{ name: 'bytes', configuration: { endian: 'little' } }, ...(gzip ? [{ name: codecName, configuration: { level: 5 } }] : [])], outer = shard ? chunk.map((n, d) => n * shard[d]) : chunk;
      put(`${path}/zarr.json`, { zarr_format: 3, node_type: 'array', shape: now.shape, data_type: dtype, chunk_grid: { name: 'regular', configuration: { chunk_shape: outer } }, chunk_key_encoding: { name: 'default', configuration: { separator: '/' } }, fill_value: 0,
        codecs: shard ? [{ name: 'sharding_indexed', configuration: { chunk_shape: chunk, codecs, index_codecs: [{ name: 'bytes', configuration: { endian: 'little' } }, { name: 'crc32c' }], index_location: gap === null ? 'end' : 'start' } }] : codecs, attributes: {}, dimension_names: axes.map((a) => a.name) });
      for (const c of grid(now.shape.map((n, d) => Math.ceil(n / outer[d])))) {
        const key = `${path}/c/${c.join('/')}`; if (!shard) { put(key, part(c)); continue; }
        const parts = [], index = []; let o = gap === null ? 0 : count(shard) * 16 + 4 + gap;
        for (const q of grid(shard)) { const b = part(q.map((x, d) => c[d] * shard[d] + x)); if (!b) { index.push(2n ** 64n - 1n, 2n ** 64n - 1n); continue; } parts.push(b); index.push(BigInt(o), BigInt(b.length)); o += b.length; }
        const i = Buffer.alloc(index.length * 8 + 4); index.forEach((n, k) => i.writeBigUInt64LE(n, 8 * k)); i.writeUInt32LE(crc32c(i.subarray(0, -4)), i.length - 4); if (gap === null) put(key, Buffer.concat([...parts, i])); else out.set(key, withGap(i, gap, Buffer.concat(parts)));
      }
    }
  }
  const multi = { name: 'made up', datasets, ...(six ? { coordinateSystems: ['physical', ...(into ? [into.name] : [])].map((name) => ({ name, axes })), ...(into ? { coordinateTransformations: [{ type: 'affine', affine: into.affine, input: { name: 'physical' }, output: { name: into.name } }] } : {}) } : { axes }) }, ome = { version, multiscales: [multi], ...(omero ? { omero } : {}) };
  if (v === 2) { put('.zgroup', { zarr_format: 2 }); put('.zattrs', { multiscales: [{ version, ...multi }], ...(omero ? { omero } : {}) }); }
  else put('zarr.json', { zarr_format: 3, node_type: 'group', attributes: { ome } });
  return out;
}

/** a file of an index, a gap and data, without memory for the gap: only parts of it can be asked for */
const withGap = (head, gap, data) => ({ length: head.length + gap + data.length, subarray: (a, b) => { if (b <= head.length) return head.subarray(a, b); const o = head.length + gap; if (a < o) throw new Error('the gap was asked for'); return data.subarray(a - o, b - o); } });

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' };
/** answers for the archive's Zarrs: `stores` maps an id to a store. Counts what was asked for in `log`, when given */
export const serveZarrs = (ctx, stores, log = null) => ctx.route('https://dandiarchive.s3.amazonaws.com/zarr/**', (r) => {
  const m = /\/zarr\/([0-9a-f-]{36})\/(.*)$/.exec(r.request().url()), b = m && stores.get(m[1])?.get(m[2]); if (log) log.push(m ? m[2] : '');
  if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
  if (!b) return r.fulfill({ status: 404, headers: cors, body: '' });
  if (!Buffer.isBuffer(b) && !r.request().headers().range) return r.fulfill({ status: 500, headers: cors, body: '' });   // never as a whole
  const q = r.request().headers().range || '', tail = /^bytes=-(\d+)$/.exec(q), part = /^bytes=(\d+)-(\d+)$/.exec(q); if (!tail && !part) return r.fulfill({ status: 200, headers: { ...cors, 'content-length': String(b.length) }, contentType: 'application/octet-stream', body: r.request().method() === 'HEAD' ? '' : b });
  const from = tail ? Math.max(0, b.length - +tail[1]) : +part[1], to = tail ? b.length : Math.min(b.length, +part[2] + 1);
  return r.fulfill({ status: 206, headers: { ...cors, 'content-range': `bytes ${from}-${to - 1}/${b.length}` }, contentType: 'application/octet-stream', body: b.subarray(from, to) });
});
