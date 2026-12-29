# /// script
# requires-python = ">=3.11"
# dependencies = ["imagecodecs==2026.11.11", "numpy>=2"]
# ///
"""Small made-up Zarr v3 stores with JPEG XL chunks for tests/browser/jpegxl_test.mjs (#242), written to tests/browser/jpegxl/.

    uv run scripts/make_jpegxl_fixture.py

The image is a formula, red = 3x + y, green = 5y, blue = x xor y (each modulo 256), so the test computes what each pixel must be.
  sharded  OME-Zarr 0.5, color first, two levels; codec `jpegxl` after a transpose, inside shards with the index at the start
  plain    one array, color first, no shards; codec `imagecodecs_jpegxl`, as imagecodecs-zarr names it
  end      as `sharded`, one level, the shard index at the end
  lossy    one array, color last, a smooth image (red = x, green = 2y, blue = 128) at distance 0.5
  gray     one array without a color axis, the red channel
  axes5    five axes (t, c, z, y, x), one time and one plane, codec `jpegxl` after a transpose
  crc      one array, color last, with a crc32c checksum after the image; the first chunk was cut in half after that
  wrong    one array of seven chunks side by side, color last; the images of the first six are not what the array says: 32 x 128
           pixels, gray, with alpha, 16 bits, two frames, and an image that declares 16,000 x 16,000 pixels; the last is right
  wronggray  one array without a color axis: an RGB image, then a right one
Arrays are 96 x 160 pixels in chunks of 64 x 64, so the last chunk of each axis is padded; shards hold 2 x 2 chunks.
"""

import json
import shutil
from pathlib import Path

import imagecodecs
import numpy as np

OUT = Path(__file__).resolve().parents[1] / "tests/browser/jpegxl"
H, W, C, S = 96, 160, 64, 128
LOSSLESS = {"lossless": True, "distance": 0, "effort": 7, "decodingspeed": 0, "photometric": "rgb", "primaries": "srgb",
            "transfer": "srgb", "bitspersample": 8, "usecontainer": False}
INDEX = [{"name": "bytes", "configuration": {"endian": "little"}}, {"name": "crc32c"}]


def crc32c(data):
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = (crc >> 1) ^ (0x82F63B78 & -(crc & 1))
    return crc ^ 0xFFFFFFFF


def pattern(h, w):
    y, x = np.mgrid[:h, :w]
    return np.stack([3 * x + y, 5 * y, x ^ y], 2).astype(np.uint8)


def encode(chunk, distance):
    if distance:
        return bytes(imagecodecs.jpegxl_encode(chunk, distance=distance, effort=7, usecontainer=False))
    return bytes(imagecodecs.jpegxl_encode(chunk, lossless=True, effort=7, usecontainer=False))


def array(path, img, name, *, color_first=False, shard=None, distance=0, configuration=None):
    """Write `img` [h, w] or [h, w, 3] as one array; `shard`: None, "start" or "end" (the place of the shard index)."""
    h, w = img.shape[:2]
    color = img.shape[2:]
    codec = {"name": name} if configuration is None else {"name": name, "configuration": configuration}
    inner = ([{"name": "transpose", "configuration": {"order": [1, 2, 0]}}] if color_first else []) + [codec]
    def shape(a, b):
        return [*color, a, b] if color_first else [a, b, *color]
    step = S if shard else C
    codecs = inner if not shard else [{"name": "sharding_indexed", "configuration": {
        "chunk_shape": shape(C, C), "codecs": inner, "index_codecs": INDEX, "index_location": shard}}]
    path.mkdir(parents=True)
    (path / "zarr.json").write_text(json.dumps({
        "zarr_format": 3, "node_type": "array", "shape": shape(h, w), "data_type": "uint8",
        "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": shape(step, step)}},
        "chunk_key_encoding": {"name": "default", "configuration": {"separator": "/"}}, "fill_value": 0, "codecs": codecs,
        "dimension_names": [*("c" * len(color)), "y", "x"] if color_first else ["y", "x", *("c" * len(color))],
        "attributes": {}, "storage_transformers": []}, indent=1) + "\n")
    padded = np.zeros((-(-h // step) * step, -(-w // step) * step, *color), np.uint8)
    padded[:h, :w] = img
    for r in range(0, padded.shape[0], step):
        for c in range(0, padded.shape[1], step):
            if not shard:
                data = encode(np.ascontiguousarray(padded[r:r + C, c:c + C]), distance)
            else:
                parts, index, at = [], [], 4 * 16 + 4 if shard == "start" else 0
                for i in range(4):
                    y, x = r + i // 2 * C, c + i % 2 * C
                    if y >= h or x >= w:   # a chunk outside the array is not stored
                        index.append((2**64 - 1, 2**64 - 1))
                        continue
                    parts.append(encode(np.ascontiguousarray(padded[y:y + C, x:x + C]), distance))
                    index.append((at, len(parts[-1])))
                    at += len(parts[-1])
                head = np.array(index, "<u8").tobytes()
                head += crc32c(head).to_bytes(4, "little")
                data = head + b"".join(parts) if shard == "start" else b"".join(parts) + head
            key = [str(r // step), str(c // step)]
            key = [*("0" * len(color)), *key] if color_first else [*key, *("0" * len(color))]
            f = path.joinpath("c", *key)
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(data)


def by_hand(path, chunks, *, gray=False, crc=False):
    """One row of 64 x 64 chunks with the given bytes."""
    color = [] if gray else [3]
    path.mkdir(parents=True)
    (path / "zarr.json").write_text(json.dumps({
        "zarr_format": 3, "node_type": "array", "shape": [C, C * len(chunks), *color], "data_type": "uint8",
        "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": [C, C, *color]}},
        "chunk_key_encoding": {"name": "default", "configuration": {"separator": "/"}}, "fill_value": 0,
        "codecs": [{"name": "jpegxl", "configuration": LOSSLESS}, *([{"name": "crc32c"}] if crc else [])],
        "dimension_names": ["y", "x", *("c" * len(color))], "attributes": {}, "storage_transformers": []}, indent=1) + "\n")
    for i, data in enumerate(chunks):
        f = path.joinpath("c", "0", str(i), *("0" * len(color)))
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(data)


def declared(size):
    """The start of an image of size x size pixels, 8-bit RGB with every other field at its default, and nothing after it."""
    fields = [(0, 1), (1, 2), (size - 1, 13), (1, 3), (1, 1)]   # not small, 13 bits + 1, the height, as wide as high, all default
    if size > 2**13:
        fields[1:3] = [(2, 2), (size - 1, 18)]
    value, at = 0, 0
    for v, n in fields:
        value |= v << at
        at += n
    return b"\xff\x0a" + value.to_bytes(-(-at // 8), "little") + bytes(64)


def main():
    shutil.rmtree(OUT, ignore_errors=True)
    for name, levels in (("sharded", 2), ("end", 1)):
        for level in range(levels):
            array(OUT / name / str(level), pattern(H, W)[::1 << level, ::1 << level], "jpegxl", color_first=True,
                  shard="start" if name == "sharded" else "end", configuration=LOSSLESS)
        axes = [{"name": "c", "type": "channel"}, *({"name": a, "type": "space", "unit": "micrometer"} for a in "yx")]
        data = [{"path": str(n), "coordinateTransformations": [{"type": "scale", "scale": [1, 0.5 * 2**n, 0.5 * 2**n]}]}
                for n in range(levels)]
        (OUT / name / "zarr.json").write_text(json.dumps({"zarr_format": 3, "node_type": "group", "attributes": {
            "ome": {"version": "0.5", "multiscales": [{"name": "pattern", "axes": axes, "datasets": data}]}}}, indent=1) + "\n")
    array(OUT / "plain", pattern(H, W), "imagecodecs_jpegxl", color_first=True)
    y, x = np.mgrid[:H, :W]
    array(OUT / "lossy", np.stack([x, 2 * y, np.full_like(x, 128)], 2).astype(np.uint8), "jpegxl", distance=0.5,
          configuration=LOSSLESS | {"lossless": False, "distance": 0.5})
    five = OUT / "axes5"
    array(five, pattern(H, W), "jpegxl", color_first=True, configuration=LOSSLESS)
    meta = json.loads((five / "zarr.json").read_text())   # the same chunks with a time and a plane axis of length 1
    meta["shape"], meta["dimension_names"] = [1, 3, 1, H, W], list("tczyx")
    meta["chunk_grid"]["configuration"]["chunk_shape"] = [1, 3, 1, C, C]
    meta["codecs"][0]["configuration"]["order"] = [0, 2, 3, 4, 1]
    (five / "zarr.json").write_text(json.dumps(meta, indent=1) + "\n")
    (five / "c" / "0").rename(five / "c" / "yx")
    (five / "c" / "0" / "0").mkdir(parents=True)
    (five / "c" / "yx").rename(five / "c" / "0" / "0" / "0")
    p = pattern(C, 7 * C)

    def part(i):
        return np.ascontiguousarray(p[:, i * C:(i + 1) * C])

    def seal(data):
        return data + crc32c(data).to_bytes(4, "little")

    cut = seal(encode(part(0), 0))
    by_hand(OUT / "crc", [cut[:len(cut) // 2], seal(encode(part(1), 0))], crc=True)
    lossless = {"lossless": True, "effort": 7, "usecontainer": False}
    by_hand(OUT / "wrong", [
        encode(part(0).reshape(C // 2, C * 2, 3), 0), encode(part(1)[..., 0].copy(), 0),
        bytes(imagecodecs.jpegxl_encode(np.dstack([part(2), part(2)[..., 0]]), **lossless)),
        bytes(imagecodecs.jpegxl_encode(part(3).astype(np.uint16) * 257, **lossless)),
        bytes(imagecodecs.jpegxl_encode(np.stack([part(4), part(4)]), **lossless)), declared(16000), encode(part(6), 0)])
    by_hand(OUT / "wronggray", [encode(part(0), 0), encode(part(1)[..., 0].copy(), 0)], gray=True)
    array(OUT / "gray", pattern(H, W)[..., 0], "jpegxl", configuration=LOSSLESS | {"photometric": "gray"})


if __name__ == "__main__":
    main()
