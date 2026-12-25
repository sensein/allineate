"""The slab rules (hwseg.train.context) on whole slabs of DANDI:000108, and what the MRI says about them (issue #80).

    python scripts/slab_context.py run --out DIR --key "MITU01|NN|164|20210702h17m19s06" [--key ...]
    python scripts/slab_context.py check --out DIR [--figure slabs.jpg [--show KEY ...]]

``run`` streams a slab at a coarse level (a few MB to 100 MB, no download of whole files), with its strips at the measured
places (demo/joins.json, docs/models/STRIPS.md), and writes one .npz per slab: labels, log volume and what the rules decided.

``check`` compares cortex and white matter with the MRI of the same brain (DANDI:000026), placed in each slab by
demo/slab-places.json. In that MRI gray matter is bright and white matter dark, so it does not depend on how bright the
slab is. The MRI is split by software too, and the places are good to 0.5 to 2 mm, so only voxels at least 1 mm from the
border between the two MRI classes count. Only MITU01 has an MRI. The first time, one level of it is read (466 MB) and kept
in DIR. Per slab:

- p_white: chance that a voxel of white matter is brighter than one of cortex. 0.5: no contrast; below: white matter is darker
- agree: share of the MRI's cortex and white matter that a rule calls the same, mean of the two. 0.5: chance"""
import argparse
import dataclasses
import json
import os
import sys
import urllib.request

import numpy as np
from scipy import ndimage as ndi

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))
from hwseg import snapshot as S  # noqa: E402
from hwseg.data import StreamedSlab, StreamedZarr  # noqa: E402
from hwseg.places import StripPlaces  # noqa: E402
from hwseg.train import context as X  # noqa: E402

BASE = "https://dandiarchive.s3.amazonaws.com/zarr/"
MRI_LEVEL = 1                                 # 240 um


def table(name):
    with open(os.path.join(ROOT, "demo", name)) as f:
        return json.load(f)


# ----------------------------------------------------------------------------------------------------------- slabs


def open_slab(acq, joins, base=BASE):
    """(slab, places): the strips of an acquisition at their measured places and voxel height. Strips that the table does not
    have, or that lack a level, are left out."""
    strips = {}
    for chunk, zarr in zip(acq["chunks"], acq["zarrs"]):
        try:
            strips[chunk] = (zarr, StreamedZarr(base + zarr))
        except (KeyError, ValueError, FileNotFoundError) as e:      # a level or the whole strip is not in the archive
            print(f"{acq['key']}: strip {chunk} cannot be read ({type(e).__name__}), left out", file=sys.stderr)
    name = f"{acq['sub']}/{acq['session']}/{acq['sample']}"
    first = {c: z.levels[0] for c, (_, z) in strips.items()}
    places = StripPlaces(joins, name, acq["stain_raw"], {c: (v.tr, v.spacing_um, v.shape[-3:]) for c, v in first.items()})
    ids, members = [], []
    for chunk in places.order:
        zarr, m = strips[chunk]
        size, tr = np.array(first[chunk].spacing_um), np.array(first[chunk].tr)
        k = np.array([places.sp[0], places.height[chunk], places.sp[2]]) / size
        m.levels = [dataclasses.replace(v, tr=tuple(places.place[chunk] + (np.array(v.tr) - tr) * k),
                                        spacing_um=tuple(np.array(v.spacing_um) * k)) for v in m.levels]
        ids.append(zarr)
        members.append(m)
    return StreamedSlab(ids, members=members), places


def run(key, out):
    acq = S.acquisitions(table("assets.json"))[key]
    joins = table("joins.json")
    slab, places = open_slab(acq, joins)
    lv = X.context_level(slab.levels, X.CONTEXT_DEFAULTS["target_um"], X.CONTEXT_DEFAULTS["max_voxels"])
    L = slab.levels[lv]
    v = slab.crop(lv, *((0, n) for n in L.shape))
    labels, stats = X.context_maps(v, L.spacing_um, acq["stain"])
    # per row, true place - the place that the MRI's matrix knows (um; z, y, x): the page's correction, and how far down it moved
    down = joins["slabs"][f"{acq['sub']}/{acq['session']}/{acq['sample']}"].get("down", 0)
    rows = L.tr[1] + (np.arange(L.shape[1]) + 0.5) * L.spacing_um[1]
    off = [(places.warp(places._page_y(y)) + [0, down, 0]).round(1).tolist() for y in rows]
    meta = dict(key=key, stain=acq["stain"], level=lv, tr=[float(x) for x in L.tr], spacing_um=[float(x) for x in L.spacing_um],
                strips=len(slab.members), of=len(acq["zarrs"]), places=places.version, stats=stats, provenance=S.provenance())
    np.savez_compressed(os.path.join(out, key.replace("|", "_") + ".npz"), labels=labels, v=v.astype(np.float16),
                        meta=json.dumps(dict(meta, off_um=off)))
    print(json.dumps({k: meta[k] for k in ("key", "level", "strips", "of", "stats")}), flush=True)


# -------------------------------------------------------------------------------------------------------- reference


def read_mri(copy, level=MRI_LEVEL):
    """(volume, voxel size, origin; um, z y x). The level is one sharded Zarr v3 object of 466 MB, decoded here because zarr 2
    cannot. It is read once and kept as ``copy``."""
    from numcodecs import Blosc
    if os.path.exists(copy):
        with np.load(copy) as d:
            return d["v"], d["scale"], d["tr"]
    url = table("slab-places.json")["mri"]["url"].split("|")[0]

    def get(path, tries=3):
        for i in range(tries):
            try:
                with urllib.request.urlopen(url + path, timeout=60) as r:
                    return r.read()
            except OSError:                                              # a connection that hangs or breaks
                if i == tries - 1:
                    raise
    m = json.loads(get(f"{level}/zarr.json"))
    shape, shard = m["shape"][2:], m["chunk_grid"]["configuration"]["chunk_shape"][2:]
    if any(a > b for a, b in zip(shape, shard)):
        raise ValueError(f"level {level} of the MRI has more than one shard")
    raw = get(f"{level}/c/0/0/0/0/0")
    n = [s // 64 for s in shard]
    index = np.frombuffer(raw[-4 - 16 * int(np.prod(n)):-4], "<u8").reshape(*n, 2)
    v = np.zeros(shard, np.float32)
    for i in np.ndindex(*n):
        at, size = (int(x) for x in index[i])
        if at != 2 ** 64 - 1:
            v[tuple(slice(64 * a, 64 * a + 64) for a in i)] = np.frombuffer(Blosc().decode(raw[at:at + size]), "<f4").reshape(64, 64, 64)
    data = json.loads(get("zarr.json"))["attributes"]["ome"]["multiscales"][0]["datasets"][level]
    scale, move = data["coordinateTransformations"][0]["transformations"]
    v = v[tuple(slice(0, s) for s in shape)]
    with open(copy + ".tmp", "wb") as f:
        np.savez(f, v=v, scale=scale["scale"][2:], tr=move["translation"][2:])
    os.replace(copy + ".tmp", copy)
    return v, np.array(scale["scale"][2:]), np.array(move["translation"][2:])


def mri_planes(mri, place, meta, shape, zs):
    """The MRI on planes ``zs`` of a slab's grid. ``place``: the slab's entry in slab-places.json."""
    v, size, origin = mri
    stain = place.get("page", {}).get("by", meta["stain"])
    if stain not in place["stains"]:                             # stains of one session are stated within 20 um of each other
        stain = sorted(place["stains"])[0]
    m = np.array(place["stains"][stain]["slab_from_mri_um"])
    back, off, tr, sp = np.linalg.inv(m[:, :3]), np.array(meta["off_um"]), meta["tr"], meta["spacing_um"]
    y, x = (tr[a] + (np.arange(shape[a]) + 0.5) * sp[a] for a in (1, 2))
    out = []
    for z in zs:
        yy, xx = np.meshgrid(y - off[:, 1], x, indexing="ij")
        zz = np.broadcast_to((tr[0] + (z + 0.5) * sp[0] - off[:, 0])[:, None], xx.shape)
        q = (np.stack([xx - off[:, 2][:, None], yy, zz], -1) - m[:, 3]) @ back.T
        out.append(ndi.map_coordinates(v, [(q[..., 2 - a] - origin[a]) / size[a] for a in range(3)], order=1))
    return np.stack(out)


def mri_classes(m, sp):
    """0 outside, 1 gray, 2 white in one MRI plane with pixel size ``sp`` (y, x). The brightness of the coil changes over the
    brain, so the border is a smooth field: first the middle between the darkest and the brightest tissue within 6 mm, then
    shading and the two class means in turn, down to 4 mm."""
    tissue = ndi.binary_opening(m > 18.5, iterations=2)
    lab, n = ndi.label(tissue)
    if not n:
        return np.zeros(m.shape, np.uint8)
    s = np.bincount(lab.ravel())
    s[0] = 0
    tissue = s[lab] > 0.02 * s.sum()
    inner = ndi.distance_transform_edt(tissue, sampling=sp) > 500         # the rim is part tissue, part outside
    u = np.log(np.maximum(ndi.median_filter(m, 5) - 15.9, 0.5))           # 15.9: the MRI's background
    f = 3
    us, ins = u[::f, ::f], inner[::f, ::f]

    def smooth(q, um):
        return ndi.gaussian_filter(q, [um / (f * p) for p in sp])
    size = [int(2 * 6000 / (f * p)) | 1 for p in sp]
    lo, hi = ndi.minimum_filter(np.where(ins, us, 9), size), ndi.maximum_filter(np.where(ins, us, -9), size)
    w = np.clip(hi - lo - 0.35, 0, None) * ins                            # only where both classes are near
    sw = smooth(w, 2000)
    mid = smooth(w * (lo + hi) / 2, 2000) / np.maximum(sw, 1e-9)
    mid = mid[tuple(ndi.distance_transform_edt(sw <= 0.02, return_distances=False, return_indices=True))]
    for um in (8000, 8000, 6000, 6000, 5000, 5000, 4000, 4000, 4000, 4000):
        white = ins & (us < mid)
        half = (np.median((us - mid)[ins & ~white]) - np.median((us - mid)[white])) / 2
        mid = smooth((us + np.where(white, half, -half)) * ins, um) / np.maximum(smooth(ins.astype(float), um), 1e-3)
    mid = mid[tuple(ndi.distance_transform_edt(~ins, return_distances=False, return_indices=True))]
    mid = mid.repeat(f, 0).repeat(f, 1)[:m.shape[0], :m.shape[1]]
    c = np.where(u < mid, 2, 1)
    c = c[tuple(ndi.distance_transform_edt(~inner, return_distances=False, return_indices=True))]      # the rim: as the tissue inside it
    return np.where(tissue, ndi.median_filter(np.where(tissue, c, 0), 5), 0).astype(np.uint8)


def clear(classes, sp, um=1000.0):
    """The classes, only at least ``um`` from any other class."""
    out = np.zeros_like(classes)
    for k in (1, 2):
        m = classes == k
        if m.any() and not m.all():
            out[ndi.distance_transform_edt(m, sampling=sp) > um] = k
    return out


# ------------------------------------------------------------------------------------------------------------ check


def p_above(a, b):
    """Chance that a value of ``a`` is above one of ``b`` (ties count one half)."""
    from scipy.stats import rankdata
    r = rankdata(np.r_[a, b])
    return float((r[:len(a)].sum() - len(a) * (len(a) + 1) / 2) / (len(a) * len(b)))


def agreement(cortex, white, ref):
    """Mean share of the reference's gray (1) and white (2) voxels with the same class, among those the rule gives a class."""
    g, w = (cortex | white) & (ref == 1), (cortex | white) & (ref == 2)
    return float((cortex[g].mean() + white[w].mean()) / 2) if g.any() and w.any() else None


def check(path, mri, places):
    """(numbers, picture data) of one slab, or None when it has no place in the MRI."""
    with np.load(path) as d:
        meta, v, lab = json.loads(str(d["meta"])), d["v"].astype(np.float32), d["labels"]
    _, stain, sample, session = meta["key"].split("|")
    place = places.get(f"{sample} {session}")
    if not place or not place["stains"] or not meta["key"].startswith("MITU01|"):
        return None
    sp, core = np.array(meta["spacing_um"]), meta["stats"]["core_planes"]
    zs = [core[len(core) * i // 4] for i in (1, 2, 3)]
    m = mri_planes(mri, place, meta, v.shape, zs)
    classes = np.stack([mri_classes(p, sp[1:]) for p in m])
    outside = (lab == X.EXTERIOR) | (lab == X.ENCLOSED)
    inside = (lab[zs] >= X.CORTEX) & (X.plane_distance(outside[zs], sp) > 300)
    ref = np.stack([clear(c, sp[1:]) for c in classes]) * inside
    bank = S.tissue_masks(v, sp)
    st = meta["stats"]
    row = dict(key=meta["key"], strips=f"{meta['strips']} of {meta['of']}", off_mm=min(e["off_mm"] for e in place["stains"].values()),
               p_white=p_above(v[zs][ref == 2], v[zs][ref == 1]), rules={1: "brighter", -1: "darker"}.get(st.get("polarity")),
               passes=st["regions"], pial=st.get("pial_cortex_fraction"),
               agree_rules=agreement((lab == X.CORTEX)[zs], (lab == X.WM)[zs], ref),
               agree_bank=agreement(bank["cortex"][zs], bank["white_matter"][zs], ref))
    return row, (v[zs[1]], lab[zs[1]], m[1], classes[1], sp)


def figure(shown, path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import ListedColormap
    from matplotlib.patches import Patch
    seen = {k for _, (_, lab, *_) in shown for k in np.unique(lab)}
    names = {0: ("black", None), 1: ("#30304a", "outside"), 2: ("#3b8bd0", "sulcus or hole"), 3: ("#f0a030", "cortex"),
             4: ("#e8e8f0", "white matter"), 5: ("#60c080", "tissue without a class")}
    cmap = ListedColormap([c for c, _ in names.values()])
    fig, ax = plt.subplots(len(shown), 4, figsize=(16, 3.4 * len(shown) + 0.4), squeeze=False)
    for i, (row, (v, lab, m, c, sp)) in enumerate(shown):
        t, a = lab >= X.CORTEX, sp[1] / sp[2]
        _, stain, sample, _ = row["key"].split("|")
        ax[i, 0].imshow(v, cmap="gray", vmin=np.percentile(v[t], 1), vmax=np.percentile(v[t], 99.5), aspect=a)
        ax[i, 0].set_title(f"Slab {sample}, {stain}. White matter brighter: {row['p_white']:.2f}")
        ax[i, 1].imshow(lab, cmap=cmap, vmin=0, vmax=5, interpolation="nearest", aspect=a)
        ax[i, 1].set_title(f"The rules: cortex is {row['rules']}. Agreement {row['agree_rules']:.2f}")
        q = np.log(np.maximum(m - 15.9, 0.5))
        ax[i, 2].imshow(q, cmap="gray", vmin=1, vmax=np.percentile(q[c > 0], 99), aspect=a)
        ax[i, 2].set_title("MRI at the same place")
        ax[i, 3].imshow(np.where(c > 0, c + 2, 0), cmap=cmap, vmin=0, vmax=5, interpolation="nearest", aspect=a)
        ax[i, 3].set_title("The MRI, split")
    for x in ax.ravel():
        x.set_xticks([])
        x.set_yticks([])
    parts = [Patch(facecolor=c, edgecolor="gray", label=n) for k, (c, n) in names.items() if n and k in seen]
    fig.legend(handles=parts, loc="lower center", ncol=5, frameon=False)
    fig.tight_layout(rect=(0, 0.4 / fig.get_figheight(), 1, 1))
    fig.savefig(path, dpi=70, **({"pil_kwargs": {"quality": 85}} if path.endswith((".jpg", ".jpeg")) else {}))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("run")
    p.add_argument("--out", required=True)
    p.add_argument("--key", action="append", required=True, help="subject|stain|sample|session, as in the snapshot bank")
    p = sub.add_parser("check")
    p.add_argument("--out", required=True)
    p.add_argument("--figure")
    p.add_argument("--show", action="append", help="keys to draw (default: all)")
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)
    if a.cmd == "run":
        for key in a.key:
            run(key, a.out)
        return
    mri, places, shown = read_mri(os.path.join(a.out, "mri.cache")), table("slab-places.json")["slabs"], {}
    for name in sorted(n for n in os.listdir(a.out) if n.endswith(".npz")):
        got = check(os.path.join(a.out, name), mri, places)
        if got is None:
            print(json.dumps({"file": name, "mri": None}))
            continue
        print(json.dumps({k: round(v, 3) if isinstance(v, float) else v for k, v in got[0].items()}), flush=True)
        if a.figure and (not a.show or got[0]["key"] in a.show):
            shown[got[0]["key"]] = got
    if shown:
        figure([shown[k] for k in (a.show or shown) if k in shown], a.figure)


if __name__ == "__main__":
    main()
