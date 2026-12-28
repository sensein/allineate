"""Write a NIfTI volume as OME-Zarr in scanner axes, without loss, and check it (issue #239).

    python scripts/nifti_to_omezarr.py IN.nii.gz OUT.ome.zarr --settings settings/000108.json --sidecar SIDE.json --source-json SOURCE.json
    python scripts/nifti_to_omezarr.py IN.nii.gz OUT.ome.zarr --source-json SOURCE.json --check-only

Scanner, subject, license and channel come from the settings file of the dataset (settings/README.md). If one is missing, nothing is written.

Format: the one DANDI:000108 is moving to: OME-Zarr 0.6, Zarr 3, one shard per level (under 5 GB), chunks of 64 with blosc and zstd, axes
t c z y x in micrometers, one coordinate system "physical", per level a scale and then a translation.

The affine: where the NIfTI affine is a permutation of the axes with flips (no rotation, no shear), the array is stored in the order S, A, R
with every axis increasing. Scale and translation then hold the affine exactly: x = R, y = A, z = S, so "physical" is the scanner frame. No voxel
is interpolated, and readers that ignore affine transforms are right too. Any other affine is refused. OME-Zarr places a voxel by its center, as
NIfTI does, so every level has its own translation. The original affine is also written into the attributes and the side file.

Levels: means of 2 x 2 x 2 voxels; at an odd end, of the voxels that exist.

Needs nibabel, which is not a dependency of the package: uv run --with nibabel."""
import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dataset_settings import load

NEEDED = ["channel", "license", "source.dandiset", "source.path", "source.original_subject", "source.license",
          *(f"sidecar.{k}" for k in ("Manufacturer", "ManufacturersModelName", "MagneticFieldStrength", "Description"))]
CHUNK = 64
MAX_SHARD = 5e9              # the released DANDI client refuses larger files


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while b := f.read(1 << 24):
            h.update(b)
    return h.hexdigest()


def reorder(affine, shape):
    """(axis order, flips, voxel size mm, center of the first voxel mm) for the array in the order S, A, R, all increasing."""
    m = np.asarray(affine, float)[:3, :3]
    main = np.abs(m).argmax(0)                                    # scanner axis of each array axis
    rest = np.abs(m).sum() - np.abs(m).max(0).sum()
    if sorted(main) != [0, 1, 2] or rest > 1e-6 * np.abs(m).max():
        raise SystemExit("the affine has a rotation or shear: not supported here")
    order = [int(np.nonzero(main == s)[0][0]) for s in (2, 1, 0)]
    size = np.array([abs(m[s, a]) for s, a in zip((2, 1, 0), order)])
    flip = [bool(m[s, a] < 0) for s, a in zip((2, 1, 0), order)]
    first = [affine[s][3] + (m[s, a] * (shape[a] - 1) if f else 0.0) for s, a, f in zip((2, 1, 0), order, flip)]
    return order, flip, size, np.array(first, float)


def half(v):
    """Mean of 2 x 2 x 2 blocks; the last block of an odd axis holds one layer."""
    for ax in range(3):
        n = v.shape[ax]
        s = np.add.reduceat(v, np.arange(0, n, 2), axis=ax, dtype=np.float32)
        c = np.full((n + 1) // 2, 2.0, np.float32)
        c[-1] -= n % 2
        v = s / c.reshape([-1 if a == ax else 1 for a in range(3)])
    return v


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("nifti")
    p.add_argument("zarr")
    p.add_argument("--settings", help="settings file of the dataset, part nifti; needed to write")
    p.add_argument("--sidecar", help="side file to write; needed to write")
    p.add_argument("--source-json", required=True, help="DANDI metadata of the source asset")
    p.add_argument("--levels", type=int, default=5)
    p.add_argument("--check-only", action="store_true")
    a = p.parse_args()
    if not a.check_only:
        if not (a.settings and a.sidecar):
            p.error("--settings and --sidecar are needed: scanner, subject and license are not guessed")
        say = load(a.settings, "nifti", NEEDED)
        if not (say["channel"] and say["license"] and all(say["source"][k] for k in ("dandiset", "path", "original_subject", "license"))):
            p.error("channel, license and source cannot be null")
    import nibabel as nib
    import zarr
    import zarr.codecs

    src = json.load(open(a.source_json))
    if not a.check_only:                                              # all that can go wrong with the texts, before anything is written
        gone = [k for k in ("digest", "identifier", "path", "dateModified", "contentSize") if k not in src]
        if gone:
            raise SystemExit(f"{a.source_json} does not say: {', '.join(gone)}. Nothing was written.")
        if src["path"] != say["source"]["path"]:
            raise SystemExit(f"the settings are for {say['source']['path']}, but the source is {src['path']}. Nothing was written.")
        if not Path(a.sidecar).resolve().parent.is_dir():
            raise SystemExit(f"the folder of {a.sidecar} does not exist. Nothing was written.")
    digest = sha256(a.nifti)
    want = src["digest"]["dandi:sha2-256"]
    if digest != want:
        raise SystemExit(f"sha256 of the NIfTI is {digest}, DANDI says {want}")
    im = nib.load(a.nifti)
    raw = np.asanyarray(im.dataobj)
    raw = raw.reshape(raw.shape[:3])
    order, flip, size, first = reorder(im.affine, raw.shape)
    v = raw.transpose(order)[tuple(slice(None, None, -1 if f else 1) for f in flip)]
    um, t0 = size * 1000, first * 1000
    if not a.check_only:
        if os.path.exists(a.zarr):
            raise SystemExit(f"{a.zarr} exists")
        g = zarr.open_group(Path(a.zarr), mode="w", zarr_format=3)
        w, ds = np.ascontiguousarray(v), []
        for lv in range(a.levels):
            up = tuple(-(-n // CHUNK) * CHUNK for n in w.shape)
            z = g.create_array(str(lv), shape=(1, 1, *w.shape), chunks=(1, 1, CHUNK, CHUNK, CHUNK), shards=(1, 1, *up), dtype="float32",
                               fill_value=0, compressors=zarr.codecs.BloscCodec(cname="zstd", clevel=5, shuffle="shuffle", typesize=4),
                               dimension_names=["t", "c", "z", "y", "x"])
            z[0, 0] = w
            f = 2 ** lv
            ds.append({"path": str(lv), "coordinateTransformations": [{"type": "sequence", "input": {"path": str(lv)},
                                                                       "output": {"name": "physical"}, "transformations": [
                {"type": "scale", "scale": [1.0, 1.0, *(float(q * f) for q in um)]},
                {"type": "translation", "translation": [0.0, 0.0, *(float(t + q * (f - 1) / 2) for t, q in zip(t0, um))]}]}]})
            print("level", lv, w.shape, flush=True)
            if lv + 1 < a.levels:
                w = half(w)
        axes = [{"name": "t", "type": "time", "unit": "second"}, {"name": "c", "type": "channel"},
                *({"name": n, "type": "space", "unit": "micrometer"} for n in "zyx")]
        lo, hi = (float(q) for q in np.percentile(raw[::8, ::8, ::8], [1, 99.8]))
        g.attrs["ome"] = {"version": "0.6", "multiscales": [{
            "name": os.path.basename(a.zarr).split(".")[0], "coordinateSystems": [{"name": "physical", "axes": axes}], "datasets": ds,
            "type": "mean", "metadata": {"description": "means of 2 x 2 x 2 voxels"}}],
            "omero": {"channels": [{"label": say["channel"], "color": "FFFFFF", "active": True,
                                    "window": {"min": 0.0, "max": float(raw.max()), "start": round(lo, 1), "end": round(hi, 1)}}]}}
        g.attrs["source"] = {"nifti_affine_mm": im.affine.tolist(), "axes": "z = S, y = A, x = R of the NIfTI affine (scanner)",
                             "array_order": order, "flipped": flip, "asset": src["identifier"], "sha256": digest}
        side = {**{k: q for k, q in say["sidecar"].items() if q is not None},
                "Sources": [f"https://api.dandiarchive.org/api/assets/{src['identifier']}/download/"],
                "SourceDataset": {"dandiset": say["source"]["dandiset"], "path": src["path"],
                                  "original_subject": say["source"]["original_subject"],
                                  "asset_id": src["identifier"], "asset_modified": src["dateModified"], "sha256": digest,
                                  "size_bytes": src["contentSize"], "license": say["source"]["license"]},
                "License": say["license"],
                "Affine": {"nifti_voxel_to_scanner_RAS_mm": im.affine.tolist(), "nifti_shape": list(raw.shape),
                           "zarr_axes": "z = S, y = A, x = R, micrometers, all increasing; translation = center of the first voxel",
                           "zarr_index_from_nifti_index": f"z = {raw.shape[1] - 1} - j, y = i, x = k" if order == [1, 0, 2] and flip == [True, False, False]
                           else f"order {order}, flipped {flip}"},
                "Conversion": {"script": "scripts/nifti_to_omezarr.py in https://github.com/sensein/allineate",
                               "command": f"python scripts/nifti_to_omezarr.py {os.path.basename(a.nifti)} {os.path.basename(a.zarr)} "
                                          f"--settings {os.path.basename(a.settings)} --sidecar {os.path.basename(a.sidecar)} --source-json {os.path.basename(a.source_json)}",
                               "software": {"python": sys.version.split()[0], "numpy": np.__version__, "nibabel": nib.__version__,
                                            "zarr": zarr.__version__},
                               "format": "OME-Zarr 0.6, Zarr 3, float32, one shard per level, chunks 64, blosc zstd level 5 with shuffle"}}
        json.dump(side, open(a.sidecar, "w"), indent=2)

    # ------------------------------------------------------------------------------------------------------------ check
    g = zarr.open_group(Path(a.zarr), mode="r")
    same = bad = 0
    z0 = g["0"]
    for k in range(0, v.shape[0], CHUNK):
        q = np.asarray(z0[0, 0, k:k + CHUNK])
        e = np.array_equal(q, v[k:k + CHUNK], equal_nan=True)
        same += e
        bad += not e
    print("level 0 identical to the NIfTI:", bad == 0, f"({same} blocks of {CHUNK} planes)")
    d = g.attrs["ome"]["multiscales"][0]["datasets"]

    def place(lv):
        t = d[lv]["coordinateTransformations"][0]["transformations"]
        return np.array(t[0]["scale"][2:]), np.array(t[1]["translation"][2:])
    s, t = place(0)
    rng = np.random.default_rng(0)
    i = np.stack([rng.integers(0, n, 20000) for n in raw.shape], 1)
    ras = i @ im.affine[:3, :3].T + im.affine[:3, 3]
    idx = np.stack([v.shape[ax] - 1 - i[:, o] if f else i[:, o] for ax, (o, f) in enumerate(zip(order, flip))], 1)
    world = (idx * s + t)[:, ::-1] / 1000
    err = np.abs(world - ras).max()
    val = np.asarray(z0.get_coordinate_selection((0, 0, idx[:2000, 0], idx[:2000, 1], idx[:2000, 2])))
    ok = np.array_equal(val, raw[tuple(i[:2000].T)], equal_nan=True)
    print(f"20,000 random voxels: largest difference of world coordinates {err:.2e} mm; 2,000 values equal: {ok}")
    prev = np.asarray(z0[0, 0])
    big = 0
    for lv in range(len(d)):
        q = prev if lv == 0 else np.asarray(g[str(lv)][0, 0])
        prev = prev if lv == 0 else half(prev)
        sl, tl = place(lv)
        # world coordinates of this level against the mean place of the NIfTI voxels under it, through the NIfTI affine
        f = 2 ** lv
        n = np.array(v.shape) // f
        k = np.stack([rng.integers(0, m, 3000) for m in n], 1)
        inner = k * f + (f - 1) / 2                                       # center of the block, in level-0 voxels
        nii = np.empty_like(inner)
        for ax, (o, fl) in enumerate(zip(order, flip)):
            nii[:, o] = v.shape[ax] - 1 - inner[:, ax] if fl else inner[:, ax]
        e = np.abs((k * sl + tl)[:, ::-1] / 1000 - (nii @ im.affine[:3, :3].T + im.affine[:3, 3])).max()
        eq = bool(np.allclose(q, prev, rtol=1e-6))
        size_gb = sum(os.path.getsize(os.path.join(r, x)) for r, _, fs in os.walk(os.path.join(a.zarr, str(lv))) for x in fs) / 1e9
        shards = sum(len(fs) for _, _, fs in os.walk(os.path.join(a.zarr, str(lv), "c")))
        print(f"level {lv} {q.shape}: values as computed {eq}; world coordinates off by at most {e:.1e} mm; {shards} shard, {size_gb:.3f} GB")
        ok &= eq and e < 1e-4 and shards == 1
        big = max(big, size_gb)
    ok &= big * 1e9 < MAX_SHARD
    if bad or not ok or err > 1e-4:
        raise SystemExit("CHECK FAILED")
    print("ALL CHECKS PASSED")


if __name__ == "__main__":
    main()
