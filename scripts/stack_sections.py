"""Where each section lies in the stacked volumes of a brain: packages/app/site/stack-sections.json,
for the page to name the section under the pointer.

    python scripts/stack_sections.py <folder with the stacked volumes> [--places packages/app/site/section-places.json]
        [--out packages/app/site/stack-sections.json] [--check]

The matrix of a section is that of the places file: um in the reference -> um in the section, z across it. A section is bent in the
reference, so `bend` says how far it lies from that flat plane: a polynomial of the fourth degree in x and y, fitted to the voxels
that `labels/sections` of the volume gives this section. Only for naming: a point is taken to the section by the flat plane alone.
"""

import argparse
import datetime
import json
import pathlib

import numpy as np

DEGREE = 4  # degrees 0 to 4 name 80, 80, 88, 93, and 96 % of the tracer points right, and 77 to 91 % of the Nissl points (--check)
UNIT = 1e4  # um: x and y are counted in cm, so that the numbers of the file stay near 1
HALF_UM = 500  # a section is as thick as a line, and still has to be hit with the pointer
FOLDER = "derivatives/allineate/sub-MR243/micr/"
BASE = "derivatives/allineate/template/template_res-250um_desc-MSME_T2w.ome.zarr"
SERIES = [("sub-MR243_stain-FS_space-LINC_desc-stacked_DF.ome.zarr", "FS_DF"), ("sub-MR243_stain-nissl_space-LINC_desc-stacked_BF.ome.zarr", "nissl_BF")]


def terms(xy: np.ndarray, degree: int = DEGREE) -> np.ndarray:
    """x^i y^j with i + j <= degree, i first, as packages/app/src/compare/in-stack.ts reads them"""
    x, y = xy[:, 0] / UNIT, xy[:, 1] / UNIT
    return np.stack([x**i * y**j for i in range(degree + 1) for j in range(degree + 1 - i)], 1)


def fit(q: np.ndarray, degree: int = DEGREE) -> dict:
    """of points in a section's own space: the bend, and the box of the tissue"""
    c = np.linalg.lstsq(terms(q, degree), q[:, 2], rcond=None)[0]
    (x0, y0), (x1, y1) = q[:, :2].min(0), q[:, :2].max(0)
    return {"box_um": [[round(float(x0)), round(float(x1))], [round(float(y0)), round(float(y1))], [-HALF_UM, HALF_UM]], "bend": [float(f"{v:.5g}") for v in c]}


def far(q: np.ndarray, s: dict, degree: int = DEGREE) -> np.ndarray:
    """how far points are from a section, um; beside its tissue: endless"""
    b = np.array(s["box_um"][:2], float)
    d = np.abs(q[:, 2] - terms(np.clip(q[:, :2], b[:, 0], b[:, 1]), degree) @ np.array(s["bend"]))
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


def series(path: pathlib.Path, stain: str, places: dict, check: bool, rng: np.random.Generator) -> tuple[dict, dict]:
    um, label, names = voxels(path, rng)
    held, out, own = len(um) - 20000, {}, {}
    test, want = um[held:], np.array([names.get(int(v), "") for v in label[held:]])
    for degree in range(5) if check else [DEGREE]:
        got: dict = {}
        for value, name in names.items():
            m = places["slabs"].get(name, {}).get("stains", {}).get(stain, {}).get("slab_from_mri_um")
            mine = um[:held][label[:held] == value][:20000]
            if m is None or len(mine) < 100:
                continue
            a = np.array(m)
            got[name] = {"stains": [stain], "mri_to_slab_um": m, **fit(mine @ a[:, :3].T + a[:, 3], degree)}
        d = np.stack([far(test @ np.array(s["mri_to_slab_um"])[:, :3].T + np.array(s["mri_to_slab_um"])[:, 3], s, degree) for s in got.values()])
        keys = list(got)
        near = d.argmin(0)
        named = np.array(keys)[near]
        i = {k: n for n, k in enumerate(keys)}
        side = np.array([abs(i.get(a, -9) - i.get(b, -99)) <= 1 for a, b in zip(named, want)])
        right = {"right": round(float((named == want).mean()), 3), "right_or_neighbor": round(float(side.mean()), 3), "reached": round(float((d.min(0) < 1.2 * HALF_UM).mean()), 3)}
        if check:
            print(stain, "degree", degree, right, "sections", len(got), "left out", sorted(set(names.values()) - set(got)), flush=True)
        if degree == DEGREE:
            out, own = got, right
    return out, own


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("folder", type=pathlib.Path)
    p.add_argument("--places", type=pathlib.Path, default=pathlib.Path("packages/app/site/section-places.json"))
    p.add_argument("--out", type=pathlib.Path, default=pathlib.Path("packages/app/site/stack-sections.json"))
    p.add_argument("--check", action="store_true", help="compare degrees of the polynomial")
    o = p.parse_args()
    places, rng, slabs, checked = json.loads(o.places.read_text()), np.random.default_rng(1), {}, {}
    for file, stain in SERIES:
        got, checked[stain] = series(o.folder / file, stain, places, o.check, rng)
        slabs.update(got)
    say = "; ".join(f"{k}: {v['right']:.1%} get their own section, {v['right_or_neighbor']:.1%} that one or a neighbor" for k, v in checked.items())
    out = {
        "about": "Where each section lies in the stacked volumes of MR243: um in the template (x right, y front, z up) -> um in the section, z across it, how far it is bent from that plane, and the box of its tissue. For naming the section at a point. Placed by software, not checked by a person.",
        "made_by": "scripts/stack_sections.py",
        "made_from": "labels/sections of the stacked volumes, and packages/app/site/section-places.json",
        "date": datetime.date.today().isoformat(),
        "license": "CC-BY-4.0",
        "subject": "MR243",
        "piece": "section",
        "only_shown": True,
        "checked": f"20,000 voxels of each volume that were not used for the bend. {say}",
        "origin_um": origin(o.folder / BASE.rsplit("/", 1)[1]),
        "images": [BASE, *(FOLDER + f for f, _ in SERIES)],
        "image_stains": ["", *(s for _, s in SERIES)],
        "slabs": slabs,
    }
    head = json.dumps({**out, "slabs": {}}, indent=1)
    rows = ",\n".join(f"  {json.dumps(k)}: {json.dumps(v)}" for k, v in slabs.items())
    o.out.write_text(head.replace('"slabs": {}', '"slabs": {\n' + rows + "\n }") + "\n")
    print(out["checked"], o.out.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
