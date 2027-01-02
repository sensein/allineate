#!/usr/bin/env python3
"""Where a template of the brain lies in the space of each section -> a table for the page, in the form of packages/app/site/slab-places.json, and a cut
through the template for its map. All values of the dataset come from a settings file (part "reference", settings/README.md).

  python scripts/section_places.py --settings settings/001762.json --out packages/app/site/section-places.json --picture packages/app/site/section-map.webp

The dataset stores for each section a map of points: for a point of the section the point of the template. Lining up with a template is
approximate anyway, so the page uses one flat plane in place of the map: a matrix per section, fitted by least squares. Each matrix says how
far it is from the map (`off_mm`, median). That is not the error of the map itself, which nobody has checked. Reads public files only.
"""
import argparse
import csv
import datetime
import gzip
import hashlib
import io
import json
import struct
import sys
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dataset_settings import load

API = "https://api.dandiarchive.org/api"
S3 = "https://dandiarchive.s3.amazonaws.com"
NEEDS = ["store", "sections", "field", "image", "called", "words", "error", "trust", "range", "map", "leave_out", "no_place"]


def get(url):
    """The bytes at an address; None: nothing is there"""
    try:
        with urllib.request.urlopen(url, timeout=120) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code in (403, 404):
            return None
        raise


def asset(where):
    """The address of a file of a dandiset"""
    q = urllib.parse.urlencode({"path": where["path"], "page_size": 20})
    rows = json.loads(get(f"{API}/dandisets/{where['dandiset']}/versions/{where['version']}/assets/?{q}"))["results"]
    row = next((r for r in rows if r["path"] == where["path"]), None)
    if row is None:
        raise SystemExit(f"DANDI:{where['dandiset']} has no {where['path']}")
    address = f"{S3}/zarr/{row['zarr']}" if row.get("zarr") else f"{S3}/blobs/{row['blob'][:3]}/{row['blob'][3:6]}/{row['blob']}"
    return address, row["asset_id"]


def orders(where):
    """name of a section -> its number in the row of all sections, from the table of the dataset"""
    rows = csv.DictReader(io.StringIO(get(asset(where)[0]).decode()), delimiter="\t")
    return {r["sample_id"].removeprefix("sample-"): int(r["order"]) for r in rows}


def whole(sample):
    """the section of a part: 75a -> 75"""
    return sample.rstrip("abcdefghijklmnopqrstuvwxyz")


def order_of(at, sample):
    """a section in two parts stands where its number does, the first part first"""
    n = whole(sample)
    return at[n] + ((ord(sample[len(n)]) - ord("a")) / 10 if sample != n else 0)


def points(base):
    """(points of the section as x y, their points in the template as x y z), um, where the section has a place; None: nowhere"""
    from numcodecs import Blosc

    chunk = get(f"{base}/0/c/0/0/0")
    if chunk is None:  # a part that is not stored is empty: NaN
        return None
    a = json.loads(get(f"{base}/0/zarr.json"))
    if a["data_type"] != "float32" or a["chunk_grid"]["configuration"]["chunk_shape"] != a["shape"] or a["shape"][0] != 3:
        raise SystemExit(f"{base}: this form of a map of points is not known here")
    data = json.loads(get(f"{base}/zarr.json"))["attributes"]["ome"]["multiscales"][0]["datasets"][0]
    steps = [q for t in data["coordinateTransformations"] for q in t.get("transformations", [t])]
    um = next(q["scale"] for q in steps if q["type"] == "scale")[1:]
    first = next((q["translation"] for q in steps if q["type"] == "translation"), [0, 0, 0])[1:]
    f = np.frombuffer(Blosc().decode(chunk), "<f4").reshape(a["shape"])
    ok = np.isfinite(f).all(0)
    y, x = np.nonzero(ok)
    return np.c_[x * um[1] + first[1], y * um[0] + first[0]], f[:, ok].T.astype(float)


def plane(xy, at):
    """The matrix 3 x 4 from um in the section (x, y, and z square to it) to um in the template, and its distances from the points, um"""
    m = np.linalg.lstsq(np.c_[xy, np.ones(len(xy))], at, rcond=None)[0].T
    n = np.cross(m[:, 0], m[:, 1])
    out = np.c_[m[:, :2], n / np.linalg.norm(n), m[:, 2]]
    return out, np.linalg.norm(xy @ m[:, :2].T + m[:, 2] - at, axis=1)


def inverse(m):
    r = np.linalg.inv(m[:, :3])
    return np.c_[r, -r @ m[:, 3]]


def after(a, b):
    """First b, then a"""
    return np.c_[a[:, :3] @ b[:, :3], a[:, :3] @ b[:, 3] + a[:, 3]]


def matrix(m):
    return [[float(f"{v:.8g}") for v in r] for r in m]


def scene_affines(own):
    """name of a space -> matrix from the section to it (x, y, z), from a scene that writes them as y, x"""
    out = {}
    for t in own["ome"]["scene"]["coordinateTransformations"]:
        if t["type"] == "affine":
            (a, b, c), (d, e, f) = t["affine"]
            out[t["output"]["name"]] = np.array([[e, d, 0, f], [b, a, 0, c], [0, 0, 1, 0]], float)
    return out


def nifti(raw):
    """(values x y z, matrix voxel -> um) of a NIfTI-1 with an axis for each of x, y and z"""
    if struct.unpack("<i", raw[:4])[0] != 348 or raw[344:347] != b"n+1":
        raise SystemExit("the template is not a NIfTI-1 file")
    n = struct.unpack("<8h", raw[40:56])
    kind = {2: "<u1", 4: "<i2", 16: "<f4", 512: "<u2"}[struct.unpack("<h", raw[70:72])[0]]
    m = np.array(struct.unpack("<12f", raw[280:328]), float).reshape(3, 4) * 1000
    # Neuroglancer reads the quaternion of the header, not this matrix: the page is only right where both are the same
    b, c, d, *q0 = struct.unpack("<6f", raw[256:280])
    step = np.array(struct.unpack("<8f", raw[76:108]), float)
    a = np.sqrt(max(0, 1 - b * b - c * c - d * d))
    r = np.array([[a * a + b * b - c * c - d * d, 2 * (b * c - a * d), 2 * (b * d + a * c)],
                  [2 * (b * c + a * d), a * a + c * c - b * b - d * d, 2 * (c * d - a * b)],
                  [2 * (b * d - a * c), 2 * (c * d + a * b), a * a + d * d - b * b - c * c]])  # fmt: skip
    quat = np.c_[r * step[1:4] * [1, 1, -1 if step[0] == -1 else 1], q0] * 1000
    if n[0] != 3 or raw[123] & 7 != 2 or np.abs(quat - m).max() > 1 or np.abs(m[:, :3] - np.diag(np.diag(m[:, :3]))).max() > 1e-3:
        raise SystemExit("the template is not a volume in mm along x, y and z, or its header states two places")
    v = np.frombuffer(raw, kind, n[1] * n[2] * n[3], int(struct.unpack("<f", raw[108:112])[0])).reshape(n[1:4], order="F")
    return v, m


def cut(v, m, how, limits, out):
    """The cut through the template for the map, up is up: a small picture. Returns where it lies, um"""
    from PIL import Image

    k = "xyz".index(how["axis"])
    i = int(round((how["at_um"] - m[k, 3]) / m[k, k]))
    p = np.take(v, i, axis=k).astype(float).T[::-1]  # rows go down
    p = np.clip((p - limits[0]) / (limits[1] - limits[0]), 0, 1)
    Image.fromarray(np.uint8(p * 255)).save(out, quality=80)
    a, b = [q for q in range(3) if q != k]
    edge = [[float(m[q, 3] - m[q, q] / 2), float(m[q, 3] + m[q, q] * (v.shape[q] - 0.5))] for q in (a, b)]
    return {"file": Path(out).name, "um": edge}


def called(stain):
    """a short name for one of several images of a section, from its file: FS_run-1_BF -> BF-run-1"""
    _, *parts = stain.split("_")
    return "-".join(parts[-1:] + parts[:-1])


def one(store, s, r):
    """A section for the table"""
    base = f"{store}/{s['path']}"
    own = json.loads(get(f"{base}/zarr.json"))["attributes"]
    aff = scene_affines(own)
    names = [(i["path"].split("/")[-1], i["space"]) for i in s["images"]]
    row = {"order": order_of(r["at"], s["sample"]), "series": s["series"], "stains": {}}
    if "order_group" in s:
        row["doubt"] = f"has an order in question. {r['order_groups'][s['order_group']]['text'].rstrip('.')}"
    no = r["left_out"].get(s["sample"])
    got = None if no else points(f"{base}/{r['field']}")
    if got:
        m, far = plane(*got)
        back = inverse(m)
        lo, hi = got[0].min(0), got[0].max(0)
        row["box_um"] = [[round(float(lo[0])), round(float(hi[0]))], [round(float(lo[1])), round(float(hi[1]))], [0, 0]]
    names.sort(key=lambda q: q[1] != "section")  # the image that the map of points was made on comes first
    first = names[0][1]
    for name, space in names:
        stain = name.split("_stain-")[1].split(".")[0]
        row["stains"][stain] = {"image": name}
        if len(names) > 1:
            row["stains"][stain]["name"] = called(stain)
        if space != first and first == "section" and space in aff:  # images of the same section: from the first one to this one
            row["stains"][stain]["from_first_um"] = matrix(aff[space])
        if not got:
            row["stains"][stain]["no"] = no or r["no_place"]
        elif space == "section" or space in aff:
            fit = back if space == "section" else after(aff[space], back)
            row["stains"][stain] |= {"slab_from_mri_um": matrix(fit), "off_mm": round(float(np.median(far)) / 1000, 1)}
        else:
            row["stains"][stain]["no"] = "the file does not say how this image lies on the section"
    return s["sample"], row


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--settings", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--picture", required=True)
    a = p.parse_args()
    s = load(a.settings, "reference", NEEDS)
    (store, _), (image, image_id) = asset(s["store"]), asset(s["image"])
    raw = get(image)
    if hashlib.sha256(raw).hexdigest() != s["image"]["sha256"]:  # a file of a draft can change
        raise SystemExit("the image of the reference is another file than the settings say (sha256). The places were made for that one. Nothing was written.")
    root = json.loads(get(f"{store}/zarr.json"))["attributes"]["allineate"]
    r = {**root, "field": s["field"], "left_out": s["leave_out"], "no_place": s["no_place"], "at": orders(s["sections"])}
    unknown = set(s["leave_out"]) - {q["sample"] for q in root["samples"]}
    if unknown:
        raise SystemExit(f"leave_out names sections that the store does not have: {', '.join(sorted(unknown))}")
    with ThreadPoolExecutor(6) as e:
        rows = dict(e.map(lambda q: one(store, q, r), root["samples"]))
    v, m = nifti(gzip.decompress(raw))
    where = {k: s["image"][k] for k in ("dandiset", "version", "path", "sha256")} | {"asset": image_id}
    out = {
        "about": "Where the template lies in the space of each section: one flat plane, fitted to the map of points that the dataset stores. Made by software, not checked by a person",
        "made_by": f"scripts/section_places.py --settings {Path(a.settings).parent.name}/{Path(a.settings).name}",
        "date": datetime.date.today().isoformat(),
        "source": {"places": s["store"], "order": s["sections"], "image": where, "license": s["image"]["license"]},
        "piece": "section",
        "mri": {
            "name": s["image"]["name"],
            "called": s["called"],
            "url": f"nifti://{image}",
            "bytes": len(raw),  # the page asks for the size before it shows the file
            "axes": "xyz",
            # its grid, z, y and x, for the shapes that a person draws on it
            "shape": list(v.shape[::-1]),
            "voxel_um": [float(m[i, i]) for i in (2, 1, 0)],
            "dandiset": s["image"]["dandiset"],
            # the edge of the first voxel: Neuroglancer counts a NIfTI from there
            "origin_um": {k: float(m[i, 3] - m[i, i] / 2) for i, k in enumerate("xyz")},
            "range": s["range"],
            **{k: s[k] for k in ("words", "error", "trust")},
        },
        "map": {**s["map"], "picture": cut(v, m, s["map"], s["range"], a.picture)},
        "slabs": rows,
    }  # fmt: skip
    head = json.dumps({k: q for k, q in out.items() if k != "slabs"}, indent=1)
    body = ",\n".join(f"  {json.dumps(k)}: {json.dumps(q, separators=(',', ':'))}" for k, q in rows.items())
    Path(a.out).write_text(f'{head[:-2]},\n "slabs": {{\n{body}\n }}\n}}\n')
    off = [t["off_mm"] for q in rows.values() for t in list(q["stains"].values())[:1] if "off_mm" in t]
    print(f"{len(off)} of {len(rows)} sections have a plane, {np.median(off):.1f} mm off their map of points (median), {max(off)} mm at most")


if __name__ == "__main__":
    main()
