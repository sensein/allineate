"""Where each section lies in the stacked volumes of a brain: packages/app/site/stack-sections.json,
for the page to name the section under the pointer.

    python scripts/stack_sections.py <folder with the stacked volumes> <template.ome.zarr> [--places packages/app/site/section-places.json]
        [--out packages/app/site/stack-sections.json]

The matrix of a section is that of the places file: um in the reference -> um in the section, z across it. The sections are flat in these
volumes, each in that plane (docs/dev/STACK-VOLUME.md). The box of the tissue is that of the voxels that `labels/sections` of the volume gives
this section. Bright field and dark field are two images of the same sections, so one place serves both.
"""

import argparse
import datetime
import json
import pathlib

import numpy as np

HALF_UM = 500  # a section is as thick as a line, and still has to be hit with the pointer
FOLDER = "derivatives/allineate/sub-MR243/micr/"
BASE = "derivatives/allineate/template/template_res-250um_desc-MSME_T2w.ome.zarr"
SERIES = [("sub-MR243_stain-FS_space-LINC_desc-stacked_DF.ome.zarr", "FS_DF"), ("sub-MR243_stain-nissl_space-LINC_desc-stacked_BF.ome.zarr", "nissl_BF")]
# the volumes in the order of the page, and the series that each one shows
IMAGES = [SERIES[0], ("sub-MR243_stain-FS_space-LINC_desc-stacked_BF.ome.zarr", "FS_DF"), SERIES[1]]


def box(q: np.ndarray) -> dict:
    """of points in a section's own space: the box of the tissue"""
    (x0, y0), (x1, y1) = q[:, :2].min(0), q[:, :2].max(0)
    return {"box_um": [[round(float(x0)), round(float(x1))], [round(float(y0)), round(float(y1))], [-HALF_UM, HALF_UM]]}


def far(q: np.ndarray, s: dict) -> np.ndarray:
    """how far points are from a section, um; beside its tissue: endless"""
    b = np.array(s["box_um"][:2], float)
    d = np.abs(q[:, 2])
    d[np.any((q[:, :2] < b[:, 0] - 1000) | (q[:, :2] > b[:, 1] + 1000), 1)] = np.inf
    return d


def voxels(path: pathlib.Path, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray, dict]:
    """points of a stacked volume (um, x y z), the section of each, and the names"""
    import zarr

    g = zarr.open_group(path, mode="r")["labels/sections"]
    ome = dict(g.attrs)["ome"]
    t = ome["multiscales"][0]["datasets"][0]["coordinateTransformations"][0]["transformations"]
    scale, first = np.array(t[0]["scale"][-3:]), np.array(t[1]["translation"][-3:])
    v = np.asarray(g["0"][:])
    v = v.reshape(v.shape[-3:])
    at = np.argwhere(v)
    at = at[rng.permutation(len(at))]
    return (at * scale + first)[:, ::-1], v[tuple(at.T)], {p["label-value"]: p["name"] for p in ome["image-label"]["properties"]}


def origin(path: pathlib.Path) -> dict[str, float]:
    """the middle of the first voxel of the reference, as its file gives it"""
    t = json.loads((path / "zarr.json").read_text())["attributes"]["ome"]["multiscales"][0]["datasets"][0]["coordinateTransformations"][0]["transformations"]
    return dict(zip("zyx", t[1]["translation"][-3:]))


def series(path: pathlib.Path, stain: str, places: dict, rng: np.random.Generator) -> tuple[dict, dict]:
    um, label, names = voxels(path, rng)
    held, out = len(um) - 20000, {}
    for value, name in names.items():
        m = places["slabs"].get(name, {}).get("stains", {}).get(stain, {}).get("slab_from_mri_um")
        mine = um[:held][label[:held] == value][:20000]
        if m is None or len(mine) < 100:
            continue
        a = np.array(m)
        out[name] = {"stains": [stain], "mri_to_slab_um": m, **box(mine @ a[:, :3].T + a[:, 3])}
    test, want, keys = um[held:], np.array([names.get(int(v), "") for v in label[held:]]), np.array(list(out))
    ways = [np.array(s["mri_to_slab_um"]) for s in out.values()]
    d = np.stack([far(test @ a[:, :3].T + a[:, 3], s) for a, s in zip(ways, out.values())])
    there = np.isin(want, keys)
    right = float((keys[d.argmin(0)] == want)[there].mean())
    off = np.concatenate([np.abs(test[want == k] @ a[2, :3] + a[2, 3]) for k, a in zip(keys, ways)])
    print(stain, "sections", len(out), "left out", sorted(set(names.values()) - set(out)), "right", round(right, 4), "um off the plane, median and most", np.median(off).round(), off.max().round(), flush=True)
    return out, {"right": right}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("folder", type=pathlib.Path)
    p.add_argument("base", type=pathlib.Path, help="the template, as OME-Zarr")
    p.add_argument("--places", type=pathlib.Path, default=pathlib.Path("packages/app/site/section-places.json"))
    p.add_argument("--out", type=pathlib.Path, default=pathlib.Path("packages/app/site/stack-sections.json"))
    o = p.parse_args()
    places, rng, slabs, checked = json.loads(o.places.read_text()), np.random.default_rng(1), {}, {}
    for file, stain in SERIES:
        got, checked[stain] = series(o.folder / file, stain, places, rng)
        slabs.update(got)
    say = "; ".join(f"{k}: {v['right']:.1%}" for k, v in checked.items())
    out = {
        "about": "Where each section lies in the stacked volumes of MR243: um in the template (x right, y front, z up) -> um in the section, z across it, and the box of its tissue. For naming the section at a point. Each section is flat. Placed by software, not checked by a person.",
        "made_by": "scripts/stack_sections.py",
        "made_from": "labels/sections of the stacked volumes, and packages/app/site/section-places.json",
        "date": datetime.date.today().isoformat(),
        "license": "CC-BY-4.0",
        "subject": "MR243",
        "piece": "section",
        "only_shown": True,
        "checked": f"20,000 voxels of each volume, those of the sections listed here, get their own section: {say}",
        "origin_um": origin(o.base),
        "images": [BASE, *(FOLDER + f for f, _ in IMAGES)],
        "image_stains": ["", *(s for _, s in IMAGES)],
        "slabs": slabs,
    }
    head = json.dumps({**out, "slabs": {}}, indent=1)
    rows = ",\n".join(f"  {json.dumps(k)}: {json.dumps(v)}" for k, v in slabs.items())
    o.out.write_text(head.replace('"slabs": {}', '"slabs": {\n' + rows + "\n }") + "\n")
    print(out["checked"], o.out.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
