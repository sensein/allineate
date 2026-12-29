// Minimal Blosc1 decoder (zstd / memcpy codecs, byte-shuffle and bit-shuffle) for zarr chunks. No dependencies except a
// zstd decompressor function (fzstd.decompress) passed in. `from`, `to`: the bytes that are needed; only the blocks with some of them
// are unpacked, and the rest may stay 0.
export function bloscDecode(buf, zstd, from = 0, to = Infinity) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const flags = buf[2], typesize = buf[3];
  const nbytes = dv.getUint32(4, true), blocksize = dv.getUint32(8, true);
  const out = new Uint8Array(nbytes);
  if (flags & 0x2) { out.set(buf.subarray(16, 16 + nbytes)); return out; }       // memcpyed
  const codec = flags >> 5;                                                        // 4 = zstd
  if (codec !== 4) throw new Error('blosc codec ' + codec + ' unsupported');
  const shuffle = (flags & 0x1) !== 0, dontSplit = (flags & 0x10) !== 0;
  const bits = (flags & 0x4) !== 0;
  const nblocks = Math.ceil(nbytes / blocksize), leftover = nbytes % blocksize;
  for (let i = 0; i < nblocks; i++) {
    if (i * blocksize >= to || (i + 1) * blocksize <= from) continue;
    let pos = dv.getUint32(16 + 4 * i, true);
    const isLeft = i === nblocks - 1 && leftover !== 0;
    const bsize = isLeft ? leftover : blocksize;
    const nsplits = (!dontSplit && !isLeft && typesize <= 16 && bsize / typesize >= 128) ? typesize : 1;
    const neblock = Math.floor(bsize / nsplits);
    const tmp = new Uint8Array(bsize);
    let o = 0;
    for (let j = 0; j < nsplits; j++) {
      const cb = dv.getUint32(pos, true); pos += 4;
      const src = buf.subarray(pos, pos + cb); pos += cb;
      if (cb === neblock) tmp.set(src, o); else tmp.set(zstd(src, new Uint8Array(neblock)), o);
      o += neblock;
    }
    const dst = i * blocksize;
    if (bits) unshuffleBits(tmp, out, dst, bsize, typesize);
    else if (shuffle && typesize > 1) {
      const n = Math.floor(bsize / typesize);
      for (let k = 0; k < n; k++) for (let b = 0; b < typesize; b++) out[dst + k * typesize + b] = tmp[b * n + k];
      for (let r = n * typesize; r < bsize; r++) out[dst + r] = tmp[r];
    } else out.set(tmp, dst);
  }
  return out;
}
/** the values of a block whose bits stand in planes: for each byte of a value and each of its bits, that bit of all values, lowest first */
function unshuffleBits(tmp, out, dst, bsize, typesize) {
  const n = Math.floor(bsize / typesize), row = n >> 3;
  if (n % 8) { out.set(tmp, dst); return; }                                      // Blosc leaves such a block as it is
  for (let b = 0; b < typesize; b++) for (let k = 0; k < 8; k++) {
    const from = (b * 8 + k) * row, bit = 1 << k;
    for (let i = 0; i < row; i++) {
      const v = tmp[from + i]; if (!v) continue;
      for (let j = 0; j < 8; j++) if (v & (1 << j)) out[dst + (i * 8 + j) * typesize + b] |= bit;
    }
  }
  out.set(tmp.subarray(n * typesize, bsize), dst + n * typesize);
}
