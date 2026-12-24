"""Write fixtures/png-kinds.json: small PNGs of every color type, depth and interlace, with their values (run once; the file is committed).

uv run --no-project --with pillow --with numpy packages/readers/test/make_png_fixture.py [out.json] [images per kind]
Each row of a PNG has a random filter; the sizes are small and mostly odd, some palettes and images have transparency, some data are cut
into many parts. The files are written here byte by byte. Pillow reads each one again and must find the same values (it gives 16-bit color
as 8 bit, and gray of 1 to 4 bit stretched to 0 to 255: both are compared as such).
"""
import base64
import io
import json
import struct
import sys
import zlib
from pathlib import Path

import numpy as np
from PIL import Image

SAMPLES = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
DEPTHS = {0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16]}
ADAM7 = ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2))
rng = np.random.default_rng(1)


def chunk(t, d):
    return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))


def pack(row, depth):
    if depth == 16:
        return row.astype(">u2").tobytes()
    if depth == 8:
        return row.astype("u1").tobytes()
    return np.packbits(((row[:, None] >> np.arange(depth - 1, -1, -1)) & 1).astype("u1").ravel()).tobytes()


def paeth(a, b, c):
    pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
    return a if pa <= pb and pa <= pc else b if pb <= pc else c


def filtered(f, cur, prev, bpp):
    out = bytearray([f])
    for i, x in enumerate(cur):
        a, c = (cur[i - bpp], prev[i - bpp]) if i >= bpp else (0, 0)
        out.append((x - (0, a, prev[i], (a + prev[i]) >> 1, paeth(a, prev[i], c))[f]) & 255)
    return bytes(out)


def png(img, kind, depth, interlaced, palette, clear, parts):
    h, w, s = img.shape
    raw = b""
    for x0, y0, dx, dy in ADAM7 if interlaced else ((0, 0, 1, 1),):
        q = img[y0::dy, x0::dx]
        prev = None
        for r in q if q.size else ():
            cur = pack(r.ravel(), depth)
            raw += filtered(int(rng.integers(5)), cur, prev or bytes(len(cur)), max(1, s * depth // 8))
            prev = cur
    z = zlib.compress(raw)
    step = 7 if parts else len(z)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, depth, kind, 0, 0, interlaced))
            + (chunk(b"PLTE", palette.astype("u1").tobytes()) if palette is not None else b"")
            + (chunk(b"tRNS", clear) if clear else b"")
            + b"".join(chunk(b"IDAT", z[i:i + step]) for i in range(0, len(z), step)) + chunk(b"IEND", b""))


def main(out, each):
    files = []
    for kind, depth, interlaced, k in ((a, d, i, k) for a in DEPTHS for d in DEPTHS[a] for i in (0, 1) for k in range(each)):
        w, h = (int(v) for v in rng.integers(1, 14, 2))
        img = rng.integers(0, 2 ** depth, (h, w, SAMPLES[kind]))
        palette = clear = None
        if kind == 3:
            n = int(rng.integers(1, 2 ** depth + 1))
            img %= n
            palette = rng.integers(0, 256, (n, 3))
            clear = rng.integers(0, 256, n).astype("u1").tobytes() if k % 2 == 0 else None
        elif kind in (0, 2) and k % 2:
            clear = np.asarray(img[0, 0], ">u2").tobytes()
        b = png(img, kind, depth, interlaced, palette, clear, k % 2)
        true = palette[img[..., 0]] if kind == 3 else img[..., :1] if kind in (0, 4) else img[..., :3]
        im = Image.open(io.BytesIO(b))
        im.load()
        a = np.asarray(im.convert("RGBA") if im.mode == "P" else im).astype(int).reshape(h, w, -1)[..., :true.shape[2]]
        want = true >> 8 if depth == 16 and kind else true * (255 // (2 ** depth - 1)) if kind == 0 and 1 < depth < 8 else true
        assert np.array_equal(a, want), (kind, depth, interlaced, k)
        v = np.moveaxis(true, 2, 0)
        files.append({"name": f"type{kind}-{depth}bit{'-interlaced' if interlaced else ''}-{k}", "clear": bool(clear) or kind in (4, 6), "shape": v.shape,
                      "png": base64.b64encode(b).decode(), "values": base64.b64encode(v.astype("<u2" if depth == 16 else "u1").tobytes()).decode()})
    Path(out).write_text("[\n" + ",\n".join(json.dumps(f) for f in files) + "\n]\n")
    print(len(files), "files, Pillow agrees on each")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent / "fixtures" / "png-kinds.json", int(sys.argv[2]) if len(sys.argv) > 2 else 2)
