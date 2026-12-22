"""Write the small images in fixtures/ that the reader tests open (run once; the files are committed).

uv run --no-project --with tifffile --with imagecodecs --with pillow --with numpy packages/readers/test/make_fixtures.py
Every pixel is x + 3 y + 50 z + 20 c (times `step`), so a test can tell a wrong place, plane or channel.
"""
import base64
import json
import struct
import zlib
from pathlib import Path

import numpy as np
import tifffile as tf
from PIL import Image

OUT = Path(__file__).parent / "fixtures"
W, H = 37, 23


def img(dtype, z=1, c=1, step=1, off=0, w=W, h=H):
    zz, cc, yy, xx = np.meshgrid(np.arange(z), np.arange(c), np.arange(h), np.arange(w), indexing="ij")
    return ((xx + 3 * yy + 50 * zz + 20 * cc) * step + off).astype(dtype)  # z c y x


p = dict(metadata=None)
tf.imwrite(OUT / "u8_stack_lzw.tif", img("u1", z=3)[:, 0], photometric="minisblack", compression="lzw", predictor=True, **p)
tf.imwrite(OUT / "u16_big_endian.tif", img("u2", step=200)[0, 0], byteorder=">", bigtiff=True, **p)
tf.imwrite(OUT / "i16_zstd_tiled.tif", img("i2", step=100, off=-9000, w=70, h=50)[0, 0], tile=(16, 32), compression="zstd", **p)
tf.imwrite(OUT / "f32.tif", img("f4", step=0.25)[0, 0], compression="deflate", predictor=True, **p)
tf.imwrite(OUT / "f64.tif", img("f8", step=0.25)[0, 0], **p)
tf.imwrite(OUT / "rgb_300dpi.tif", np.moveaxis(img("u1", c=3)[0], 0, -1), photometric="rgb", resolution=(300, 300), resolutionunit=2, **p)
tf.imwrite(OUT / "rgb_jpeg.tif", np.moveaxis(img("u1", c=3, w=64, h=48)[0], 0, -1), photometric="rgb", compression="jpeg", compressionargs={"level": 95}, **p)
tf.imwrite(OUT / "imagej.tif", img("u2", z=3, c=2, step=10), imagej=True, resolution=(2.0, 2.0), metadata={"axes": "ZCYX", "unit": "um", "spacing": 5.0})
tf.imwrite(OUT / "ome.ome.tif", np.moveaxis(img("u2", z=3, c=2, step=10), 1, 0), metadata={
    "axes": "CZYX", "PhysicalSizeX": 250, "PhysicalSizeXUnit": "nm", "PhysicalSizeY": 0.25, "PhysicalSizeZ": 2, "Channel": {"Name": ["DAPI & co", "GFP"]}})
with tf.TiffWriter(OUT / "with_thumbnail.tif") as t:
    t.write(img("u1", z=2)[:, 0], metadata=None)
    t.write(img("u1", w=9, h=5)[0, 0], metadata=None)

# a predictor in both byte orders: the differences are of whole numbers, or of the bytes of floats
for bo, e in ((">", "be"), ("<", "le")):
    tf.imwrite(OUT / f"pred_u16_{e}.tif", img("u2", step=200)[0, 0], byteorder=bo, compression="zlib", predictor=2, **p)
    tf.imwrite(OUT / f"pred_u32_{e}.tif", img("u4", step=100000)[0, 0], byteorder=bo, compression="zstd", predictor=2, tile=(16, 16), **p)
    tf.imwrite(OUT / f"pred_f32_{e}.tif", img("f4", step=0.37)[0, 0], byteorder=bo, compression="lzw", predictor=3, **p)
    tf.imwrite(OUT / f"pred_rgb16_{e}.tif", np.moveaxis(img("u2", c=3, step=200)[0], 0, -1), photometric="rgb", byteorder=bo, compression="zlib", predictor=2, tile=(16, 16), **p)


def chunk(t, d):
    return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))


def interlaced(a):  # Adam7, no filter
    raw = b""
    for x0, y0, dx, dy in ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)):
        q = a[y0::dy, x0::dx]
        raw += b"".join(b"\0" + r.tobytes() for r in q) if q.size else b""
    head = struct.pack(">IIBBBBB", a.shape[1], a.shape[0], 8, 0, 0, 0, 1)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


(OUT / "interlaced.png").write_bytes(interlaced(img("u1")[0, 0]))
Image.fromarray(img("u1")[0, 0]).save(OUT / "gray8.png", dpi=(25400 / 3.2, 25400 / 3.2))
Image.fromarray(img("u2", step=300)[0, 0]).save(OUT / "gray16.png")
rgb = np.moveaxis(img("u1", c=3)[0], 0, -1)
Image.fromarray(rgb).save(OUT / "rgb8.png")
Image.fromarray(np.dstack([rgb, np.full((H, W), 128, "u1")])).save(OUT / "rgba8.png")
pal = Image.fromarray((img("u1")[0, 0] % 4).astype("u1"), "P")
pal.putpalette([0, 0, 0, 10, 20, 30, 40, 50, 60, 70, 80, 90])
pal.save(OUT / "palette2bit.png", bits=2)
Image.fromarray(img("u1", w=30, h=20)[0, 0]).save(OUT / "gray8_small.png")

y, x = np.mgrid[0:48, 0:64]
photo = np.dstack([x * 3, y * 4, 255 - x * 2]).astype("u1")
ex = Image.Exif()
ex[0x112] = 6
Image.fromarray(photo).save(OUT / "turned.jpg", quality=95, subsampling=0, exif=ex)
Image.fromarray(photo[..., 0]).save(OUT / "gray.jpg", quality=95)
Image.fromarray(photo).save(OUT / "progressive.jpg", quality=95, progressive=True, subsampling=0)
seen = {n: np.asarray(Image.open(OUT / n)) for n in ["turned.jpg", "gray.jpg", "progressive.jpg"]}
j = {k: {"shape": list(v.shape), "data": base64.b64encode(v.tobytes()).decode()} for k, v in seen.items()}
(OUT / "jpeg-expected.json").write_text(json.dumps(j))
