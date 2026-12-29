"""Labels of the MRI carried onto the slabs of the same brain, and the bend that puts them there. Everything is made by software and says so.

    python scripts/scenes/labels.py STEP WORK --settings settings/000108.json --runs runs.json --decisions decisions.json [--slabs 33,105] [--part I/N]

Steps, in this order: sources (gets the labels), field (even brightness of the MRI), brain (labels in the space of the MRI), bends (FireANTs; a GPU helps),
slabs (labels, certainty, matrix and bend of each slab), report. WORK needs inputs.json (pieces.py inputs) and cache/mri_x10.npy (mri.py).

Some labels are held out for testing (`held_out` in the settings): never train or tune with them, never fit or change the place of a slab with them.
Missing images are not repaired: labels stay empty there, and the side file says where."""
import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402
import pieces  # noqa: E402
import strips as ST  # noqa: E402
from allineate import illumination as IL  # noqa: E402

HERE = Path(__file__).resolve().parent
NEEDED = ("assets", "dandiset", "license", "mri", "names_file", "names", "white", "gray", "colors", "main", "sets", "bend_stains", "held_out")
SAID = "carried over from the MRI by software, not checked by a person"
VOXEL = (250.0, 200.0, 200.0)                                                          # um (z, y, x) in the slab: fine in the plane, so that outlines are not stepped
LEFT_OUT = "left out: the table of missing images is not public"                        # see --list-missing-images
PX = 100.0                                                                             # um, pictures and the check of borders


def use(path, **files):
    global CFG, SETS, NAMES, MRI, SHOW
    ST.use(path, **files)
    CFG = lib.dataset_settings.load(path, "slab_labels", NEEDED)
    for k in ("tissue_above", "fluid_below"):
        if k not in lib.SETTINGS["mri"]:
            sys.exit(f"{path} does not say: slab_fit.mri.{k}. See settings/README.md. Nothing was written.")
    SETS, NAMES, MRI, SHOW = CFG["sets"], {int(i): n for i, n in CFG["names"].items()}, CFG["mri"], {int(i): c for i, c in CFG["colors"].items()}


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while b := f.read(1 << 24):
            h.update(b)
    return h.hexdigest()


def fetch(url):
    with urllib.request.urlopen(url, timeout=300) as r:
        return r.read()


def asset(path):
    return next((r for r in json.loads(fetch(f"{CFG['assets']}?path={path}&metadata=true"))["results"] if r["path"] == path), None)


# ---------------------------------------------------------------------------------------------------------------- sources
def sources(a):
    """Labels as arrays on the voxels of the MRI, after a check that they do lie on them"""
    rec = {}
    for k, path in [("names", CFG["names_file"])] + [(k, v["path"]) for k, v in SETS.items()]:
        r = asset(path)
        rec[k] = dict(dandiset=CFG["dandiset"], version="draft", path=path, asset=r["asset_id"], modified=r["modified"], size=r["size"], sha256=r["metadata"]["digest"]["dandi:sha2-256"], license=CFG["license"])
        f = a.work / "src" / Path(path).name
        f.parent.mkdir(exist_ok=True)
        if not f.exists() or sha(f) != rec[k]["sha256"]:
            f.write_bytes(fetch(f"https://api.dandiarchive.org/api/assets/{r['asset_id']}/download/"))
        if sha(f) != rec[k]["sha256"]:
            raise SystemExit(f"{path}: the download does not have the checksum of the archive")
    rows = [v.split("\t") for v in (a.work / "src" / Path(CFG["names_file"]).name).read_text().strip().splitlines()[1:]]
    if {int(i): n for i, n, _ in rows} != NAMES:
        raise SystemExit(f"the names of the labels have changed: {rows}")
    rec["colors"] = {i: c for i, _, c in rows}
    for k, s in SETS.items():
        out = a.work / "cache" / f"{k}_grid.npy"
        stamp = out.with_suffix(".json")
        if not stamp.exists() or lib.read(stamp).get("sha256") != rec[k]["sha256"]:
            import nibabel as nib
            im = nib.as_closest_canonical(nib.load(a.work / "src" / Path(s["path"]).name))
            A = im.affine
            at = (A[:3, 3][::-1] * 1000 - lib.ORIGIN) / lib.STEP
            if abs(A[:3, :3] * 1000 - np.eye(3) * lib.STEP).max() > 1e-3 or abs(at - at.round()).max() > .01:
                raise SystemExit(f"{k}: not on the voxels of the MRI: {A.tolist()}")
            v, at = np.asanyarray(im.dataobj).transpose(2, 1, 0), at.round().astype(int)
            odd = {str(i): int(c) for i, c in zip(*np.unique(v, return_counts=True)) if i not in (0, *NAMES)}
            V = np.zeros(lib.GRID, np.uint8)
            V[tuple(slice(i, i + n) for i, n in zip(at, v.shape))] = np.where(np.isin(v, list(NAMES)), v, 0)
            np.save(out, V)
            lib.write(stamp, dict(sha256=rec[k]["sha256"], first_voxel_zyx=at.tolist(), shape_zyx=v.shape, ids_without_a_name_left_out=odd))
        rec[k].update(lib.read(stamp))
    lib.write(a.work / "sources.json", rec, indent=1)
    print("sources:", {k: (rec[k]["sha256"][:12], rec[k]["ids_without_a_name_left_out"]) for k in SETS})


def program(a):
    """what made a file: code, settings and tables, by their checksums"""
    files = [*sorted(HERE.glob("*.py")), lib.ROOT / "src/allineate/illumination.py", a.settings, *filter(None, (a.runs, a.decisions))]
    files += [lib.ROOT / p for p in (lib.SETTINGS["fit"], ST.SETTINGS["joins"], ST.SETTINGS["moves"]) if p]
    commit = subprocess.run(["git", "-C", str(lib.ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    return dict(Name="allineate scripts/scenes/labels.py", CodeURL="https://github.com/sensein/allineate", Commit=commit, files={f.name: sha(f) for f in files})


def about(k, src):
    s = {q: src[k][q] for q in ("dandiset", "version", "path", "asset", "modified", "sha256", "license")}
    return dict(Description=f"{SETS[k]['what']}, {SAID}.", SpatialReference=f"bids:raw:{MRI}",
                Sources=[f"https://api.dandiarchive.org/api/assets/{src[k]['asset']}/download/"], License=CFG["license"], origin="labels of the MRI", status=SAID, checked_by_person=False, held_out=CFG["held_out"], label_set=k, labels={str(i): dict(name=n, color=src["colors"][str(i)]) for i, n in NAMES.items()},
                source_label=s, how_the_source_was_made=SETS[k]["made"], what_the_labels_are="tissue and cortical layers, not named brain regions; 0 = no label",
                ids_without_a_name_left_out=src[k]["ids_without_a_name_left_out"])


def coarser(v):
    """half the size: the label most voxels of 2 x 2 x 2 have; where it is a tie, that of the first voxel if it is among them"""
    v = np.pad(v, [(0, n % 2) for n in v.shape], mode="edge")
    b = v.reshape(v.shape[0] // 2, 2, v.shape[1] // 2, 2, v.shape[2] // 2, 2)
    ids = np.unique(v)
    n = np.stack([2 * (b == i).sum((1, 3, 5), dtype=np.uint8) + (b[:, 0, :, 0, :, 0] == i) for i in ids])
    return ids[n.argmax(0)].astype(v.dtype)


def save(out, v, origin, voxel, space, name, extra, labels, levels=1):
    """OME-Zarr 0.6 label image. ``origin``: center of the first voxel, um (z, y, x); ``labels``: {id: dict(name, color)}"""
    import zarr
    import zarr.codecs
    shutil.rmtree(out, ignore_errors=True)
    g, ds, origin, voxel = zarr.open_group(out, mode="w", zarr_format=3), [], np.array(origin, float), np.array(voxel, float)
    for lv in range(levels):
        if lv:
            v = np.concatenate([coarser(v[i:i + 128]) for i in range(0, v.shape[0], 128)])
        big = dict(shards=tuple(-(-n // 64) * 64 for n in v.shape)) if v.size > 64 ** 3 * 8 else {}
        z = g.create_array(str(lv), shape=v.shape, chunks=(64, 64, 64), dtype=v.dtype, fill_value=0, dimension_names=["z", "y", "x"],
                           compressors=zarr.codecs.BloscCodec(cname="zstd", clevel=7, shuffle="shuffle", typesize=v.dtype.itemsize), **big)
        z[...] = v
        ds.append(dict(path=str(lv), coordinateTransformations=[dict(type="sequence", input=dict(path=str(lv)), output=dict(name=space), transformations=[
            dict(type="scale", scale=(voxel * 2 ** lv).tolist()), dict(type="translation", translation=(origin + voxel * (2 ** lv - 1) / 2).tolist())])]))
    rgba = [{"label-value": int(i), "rgba": [int(q["color"][j:j + 2], 16) for j in (1, 3, 5)] + [255]} for i, q in labels.items()]
    g.attrs["ome"] = {"version": "0.6", "multiscales": [dict(name=name, type="most frequent label" if levels > 1 else "nearest", coordinateSystems=[dict(name=space, axes=[dict(name=q, type="space", unit="micrometer") for q in "zyx"])], datasets=ds)],
                      "image-label": {"colors": rgba, "properties": [{"label-value": int(i), "name": q["name"]} for i, q in labels.items()]}}
    g.attrs["allineate"] = extra


def slab_name(key, k):
    return f"sub-{lib.SUBJECT}_ses-{key[1]}_sample-{key[0]}_desc-{SETS[k]['desc'] if k in SETS else k}_SPIM"


def brain_name(k):
    return f"sub-{lib.SUBJECT}_sample-hemisphere_space-individual_desc-{SETS[k]['desc']}_SPIM"      # BIDS has a name for an OME-Zarr only in micr, with this suffix


def xfm_name(key):
    return f"sub-{lib.SUBJECT}_ses-{key[1]}_sample-{key[0]}_from-slab_to-MRI_mode-image_xfm.json"


def brain(a, src):
    for k in SETS:
        name, extra = brain_name(k), dict(about(k, src), transform="none: the labels lie on the voxels of the MRI", space="scanner space of the MRI, um: x right, y front, z up", generated_by=program(a))
        done = a.out / f"{name}.json"
        if done.exists() and lib.read(done)["source_label"]["sha256"] == src[k]["sha256"] and not a.force:
            continue
        save(a.out / f"{name}.ome.zarr", np.load(a.work / "cache" / f"{k}_grid.npy", mmap_mode="r"), lib.ORIGIN, [lib.STEP] * 3, "physical", name, extra, extra["labels"], 5)
        lib.write(done, extra, indent=1)
        print(name, flush=True)


# ---------------------------------------------------------------------------------------------------------------- a slab
class Slab:
    """A slab with its faces, and the way from a point in it to the MRI. As in pieces.py: the part between the two faces
    of the slab, which may be bent, is one section of the MRI, flat and ST.SPACING thick."""

    def __init__(self, inputs, key, cache):
        self.key, self.inputs = key, inputs
        self.stains, self.M, _ = pieces.slab(inputs, key, cache)
        if self.M is None:
            raise ValueError("its place in the MRI is not known")
        own = [st for st in lib.STAINS if "field" in self.stains.get(st, {})]
        if not own:
            raise ValueError("no stain shows its two faces")
        self.face_stain = ([st for st in own if "faces_from" not in self.stains[st]] or own)[0]
        self.f, (self.n, self.p) = self.stains[self.face_stain]["field"], lib.plane(key[0])
        self.o = np.array(self.f.origin_um)
        if self.n @ self.M[:, 2] >= 0:
            raise ValueError("the slab is turned over against the plane of the joint fit")
        self.has = {st: [(o["S"].place[n], o["S"].true_size * ST.K, (v > 0).any(0)) for n, v in o.get("vols", [])] for st, o in self.stains.items()}

    def faces(self, x, y):
        sp = self.f.spacing_um
        q = [(y - self.o[1]) / sp[1] - .5, (x - self.o[2]) / sp[2] - .5]
        return tuple(ndi.map_coordinates(g, q, order=1, mode="nearest") + self.o[0] for g in (self.f.top_um, self.f.bottom_um))

    def to_mri(self, x, y, r):
        """x, y in um of the slab; r: 0 at the first face, 1 at the second -> right, front, up in um"""
        M = self.M
        q = np.stack([x, y], -1) @ M[:, :2].T + M[:, 3]
        q = q - (((q - self.p) @ self.n) / (self.n @ M[:, 2]))[..., None] * M[:, 2]
        return q + ((.5 - r) * ST.SPACING)[..., None] * self.n

    def from_plane(self, e):
        """points in the middle plane of the slab in the MRI -> x, y in um of the slab"""
        u = (e - self.M[:, 3]) @ np.linalg.inv(self.M[:, :3]).T
        return u[..., 0], u[..., 1]

    def imaged(self, x, y, stains=None):
        """is there an image here (a value above 0 at any depth), in any of the stains? Missing strips and missing images inside a strip are not"""
        w = np.zeros(np.shape(x), bool)
        for st in stains or self.has:
            for p, s, m in self.has[st]:
                i, j = np.floor((y - p[1]) / s[1]).astype(int), np.floor((x - p[2]) / s[2]).astype(int)
                ok = (i >= 0) & (j >= 0) & (i < m.shape[0]) & (j < m.shape[1])
                w |= ok & m[np.where(ok, i, 0), np.where(ok, j, 0)]
        return w

    def missing(self, x, y, labeled):
        """where images are missing, by stain; ``labeled``: places that would have a label"""
        out, every = {}, sorted({n for o in self.stains.values() for n in o["S"].paths})
        cm2 = (x[0, 1] - x[0, 0]) * (y[1, 0] - y[0, 0]) / 1e8
        for st, o in self.stains.items():
            S, no = o["S"], labeled & ~self.imaged(x, y, [st])
            have = [n for n, _ in o.get("vols", [])]
            out[st] = dict(strips_without_image=[n for n in every if n not in have], strips_with_missing_images=sorted(S.runs),
                           labeled_area_without_image_cm2=round(float(no.sum() * cm2), 1), share_of_labeled_area=round(float(no.sum() / max(labeled.sum(), 1)), 3))
            if "error" in o:
                out[st]["not_used"] = o["error"]
            if no.sum() * cm2 > .05:
                l, n = ndi.label(no)
                size = ndi.sum(no, l, range(1, n + 1)) * cm2
                out[st]["where_um"] = [dict(cm2=round(float(s), 2), x=[float(x[0, b[1].start]), float(x[0, b[1].stop - 1])], y=[float(y[b[0].start, 0]), float(y[b[0].stop - 1, 0])])
                                       for b, s in sorted(zip(ndi.find_objects(l), size), key=lambda q: -q[1]) if s > .05][:20]
        return out


def linear(V, i):
    """the label with the largest linear weight at the places ``i`` (..., 3; index in V): outlines without the steps of the voxels"""
    lo = np.clip(np.floor(i.min(tuple(range(i.ndim - 1)))).astype(int) - 1, 0, None)
    hi = np.ceil(i.max(tuple(range(i.ndim - 1)))).astype(int) + 2
    c = np.asarray(V[tuple(map(slice, lo, np.maximum(hi, lo + 1)))])
    if not c.size:
        return np.zeros(i.shape[:-1], V.dtype)
    q, best, out = np.moveaxis(i - lo, -1, 0), np.zeros(i.shape[:-1], np.float32), np.zeros(i.shape[:-1], V.dtype)
    for k in np.unique(c):
        w = ndi.map_coordinates((c == k).astype(np.float32), q, order=1, cval=float(k == 0))
        out, best = np.where(w > best, k, out).astype(V.dtype), np.maximum(w, best)
    return out


def index(e):
    return (e[..., ::-1] - lib.ORIGIN) / lib.STEP


def grid(S):
    """voxels of the slab's label image: center of the first one, and for each voxel its x, y, depth between the faces, and whether it is in the slab"""
    vx, (H, W) = np.array(VOXEL), S.f.tissue.shape
    t, b = S.f.top_um[S.f.tissue].min() + S.o[0], S.f.bottom_um[S.f.tissue].max() + S.o[0]
    lo = np.floor(np.array([t, S.o[1], S.o[2]]) / vx) * vx
    n = np.ceil((np.array([b, S.o[1] + H * S.f.spacing_um[1], S.o[2] + W * S.f.spacing_um[2]]) - lo) / vx).astype(int)
    z, y, x = (lo[i] + (np.arange(n[i]) + .5) * vx[i] for i in range(3))
    Y, X = np.meshgrid(y, x, indexing="ij")
    top, bot = S.faces(X, Y)
    r = (z[:, None, None] - top) / (bot - top)
    return lo + vx / 2, X, Y, z, r, (r >= 0) & (r <= 1) & S.imaged(X, Y)


def way(S, X, Y, z, r, inside):
    """how a point of the slab gets into the MRI, for the sidecar"""
    info = lib.TABLES["slabs"][S.key[0]]
    x, y, r = np.broadcast_arrays(X, Y, r)
    flat = np.stack([x, y, np.broadcast_to(z[:, None, None], r.shape)], -1) @ S.M[:, :3].T + S.M[:, 3]
    d = np.linalg.norm(S.to_mri(x, y, r) - flat, axis=-1)[inside]
    return dict(matrix=S.M.tolist(), axes="x, y, z in um of the slab (corrected places of its strips) -> x (right), y (front), z (up) of the MRI, um", faces_from=S.face_stain,
                note=f"Before the matrix, the slab is made flat: the part between its two faces is one section of the MRI, {ST.SPACING:.0f} um thick. With the matrix alone, places would differ by {np.median(d):.0f} um (median; 95 %: {np.percentile(d, 95):.0f}).",
                sampling="linear for each label, the largest one wins", plane=dict(normal=S.n.tolist(), point_um=S.p.tolist()),
                place_of_slab=dict(placed_by=info["placed_by"], note=info.get("note"), off_in_plane_mm_by_software={st: v.get("error_in_plane_mm") for st, v in info["stains"].items()}))


CERTAIN = {1: dict(name="usual", color="#3cb44b"), 2: dict(name="less certain", color="#f5d742"), 3: dict(name="slab tissue without a counterpart in the MRI plane, no label", color="#4363d8")}


class Bend:
    """the bend of one slab as made by bend.py, on the grid of `view`"""

    def __init__(self, a, S):
        import bend
        d = np.load(a.work / "warps" / f"{S.key[0]}_{S.key[1]}_view.npz")
        self.u, self.K, self.T, self.kept, self.h, self.n, self.e0 = d["u"], d["K"], d["T"], d["kept"], d["h"], d["n"], view(S)
        self.o, self.right, self.down = self.e0[0, 0], (self.e0[0, 1] - self.e0[0, 0]) / PX, (self.e0[1, 0] - self.e0[0, 0]) / PX
        if self.e0.shape[:2] != self.T.shape:
            raise ValueError("the bend was made for another place of the slab: run the step `bends` again")
        J, bad = bend.area(self.u), np.isin(self.K, (2, 3, 5, 6, 7))
        self.sure = np.where(self.K == 3, 3, np.where(bend.near(bad, 2.0) | (J < .7) | (J > 1.4) | self.kept | (d["back"] > .6), 2, 1)).astype(np.uint8)

    def at(self, e):
        """points in the middle plane -> (um to add in the MRI, is there slab tissue, certainty)"""
        q = [(e - self.o) @ self.down / PX, (e - self.o) @ self.right / PX]
        u = [ndi.map_coordinates(self.u[..., i], q, order=1, mode="nearest") * 1000 for i in (0, 1)]
        h = ndi.map_coordinates(self.h, q, order=1, mode="nearest") * 1000
        return u[0][..., None] * self.right + u[1][..., None] * self.down + h[..., None] * self.n, ndi.map_coordinates(self.T.astype(np.float32), q, order=1) > .5, ndi.map_coordinates(self.sure, q, order=0)


def slab_files(inputs, key):
    return {p: inputs[p]["checksum"] for st in ST.slabs_of(inputs)[key].values() for p in st.values()}


def bends(a, inputs, keys):
    """the smooth bend of the MRI onto each slab, with a map of missing tissue; see bend.py"""
    import bend
    made = program(a)
    for key in keys:
        now = json.loads(json.dumps(dict(settings=bend.SETTINGS, code=made["files"], field=sha(a.work / "cache/field.npy"), images=slab_files(inputs, key))))
        f = a.work / "warps" / f"{key[0]}_{key[1]}_facts.json"
        if f.exists() and lib.read(f).get("made_from") == now and not a.force:
            continue
        try:
            S = Slab(inputs, key, a.work / "cache")
        except ValueError as e:
            print(*key, "left out:", e)
            continue
        d = bend.images(S, a.work)
        b = bend.bend(d)
        np.savez_compressed(a.work / "warps" / f"{key[0]}_{key[1]}_view.npz", u=b["u"], K=b["K"], T=d["T"], kept=b["kept"], back=b["back"].astype(np.float32), h=b["h"].astype(np.float32), n=d["n"])
        lib.write(f, dict(sample=key[0], session=key[1], matrix=S.M.tolist(), **bend.facts(d, b), program=bend.version(), made_from=now), indent=1)
        print("bend", *key, f"{b['seconds']:.0f} s", flush=True)


def save_bend(a, S, B, facts):
    """the affine and the bend as two files. A point of the slab goes through the affine (after the slab is made flat), then the bend is added"""
    import zarr
    sp = np.array([500., 500.])
    H, W = (np.array(S.f.tissue.shape) * S.f.spacing_um[1:] / sp).astype(int) + 1
    y, x = S.o[1] + np.arange(H) * sp[0], S.o[2] + np.arange(W) * sp[1]
    X, Y = np.meshgrid(x, y)
    d = np.moveaxis(B.at(S.to_mri(X, Y, np.full(X.shape, .5)))[0], -1, 0).astype(np.float32)
    name = slab_name(S.key, "bend")
    shutil.rmtree(a.out / f"{name}.ome.zarr", ignore_errors=True)
    g = zarr.open_group(a.out / f"{name}.ome.zarr", mode="w", zarr_format=3)
    z = g.create_array("0", shape=d.shape, chunks=(3, 256, 256), dtype="float32", dimension_names=["c", "y", "x"])
    z[...] = d
    g.attrs["ome"] = {"version": "0.6", "multiscales": [dict(name=name, coordinateSystems=[dict(name="slab", axes=[dict(name="c", type="displacement"), dict(name="y", type="space", unit="micrometer"), dict(name="x", type="space", unit="micrometer")])],
                      datasets=[dict(path="0", coordinateTransformations=[dict(type="sequence", input=dict(path="0"), output=dict(name="slab"), transformations=[dict(type="scale", scale=[1., *sp]), dict(type="translation", translation=[0., float(y[0]), float(x[0])])])])])]}
    rec = dict(Description="Bend of the MRI onto one slab, made by software (FireANTs), not checked by a person: um to add to right, front, up of the MRI after the affine.", SpatialReference=f"bids:raw:{MRI}", Sources=[f"bids:raw:{MRI}"], License=CFG["license"],
               space="the slab, um: corrected places of its strips; same bend at all depths. It holds a small tilt and depth of the plane, an affine change in the plane, and the smooth bend, which lies in the plane", affine=xfm_name(S.key), checked_by_person=False, labels_used_for_the_fit=False, settings=facts["made_from"]["settings"], program=facts["program"],
               facts={k: v for k, v in facts.items() if k not in ("made_from", "program", "sample", "session", "matrix")}, generated_by=program(a))
    lib.write(a.out / f"{name}.json", rec, indent=1)
    return name


def same_place(M, N):
    """do two matrices put a slab of 10 cm in the same place, within 1 um? The last digits differ from one processor to another"""
    c = np.array([[x, y, z, 1] for x in (0, 1e5) for y in (0, 1e5) for z in (0, 1e4)])
    return bool(np.abs(c @ (np.asarray(M) - np.asarray(N)).T).max() < 1)


def slabs(a, src, inputs, keys):
    made = program(a)
    for key in keys:
        files, f = slab_files(inputs, key), a.work / "warps" / f"{key[0]}_{key[1]}_facts.json"
        if not f.exists():
            print(*key, "has no bend, left out: run the step bends")
            continue
        now = json.loads(json.dumps(dict(images=files, labels={k: src[k]["sha256"] for k in SETS}, bend=sha(f), code=made["files"], list_missing_images=a.list_missing_images)))
        stamp = a.work / "stamps" / f"{key[0]}_{key[1]}.json"
        if stamp.exists() and lib.read(stamp) == now and not a.force:
            print(*key, "is up to date")
            continue
        S = Slab(inputs, key, a.work / "cache")
        facts = lib.read(f)
        if "matrix" not in facts or not same_place(facts["matrix"], S.M):
            print(*key, "left out: its bend was made for another place, or does not say for which. Run the step bends with --force")
            continue
        first, X, Y, z, r, inside = grid(S)
        B = Bend(a, S)
        T, mid = way(S, X, Y, z, r, inside), S.to_mri(X, Y, np.full(X.shape, .5))
        T["bend"] = save_bend(a, S, B, facts)
        T["order"] = "flat, matrix, then the bend is added"
        lib.write(a.out / xfm_name(key), dict(T, Description="Affine place of the slab in the MRI, made by software, not checked by a person", sample=key[0], session=key[1], generated_by=made), indent=1)
        d, tissue, sure = B.at(mid)
        e, put = S.to_mri(*np.broadcast_arrays(X, Y, r)) + d, inside & tissue & (sure < 3)
        common = dict(space="the slab, um: corrected places of its strips", sample=key[0], session=key[1], voxel_um_zyx=VOXEL, transform=T, images_shown=files, generated_by=made)
        rule = "nothing is filled in: a voxel has no label where no stain has an image, where the slab has no tissue, or where its tissue has no counterpart in the MRI"
        looks = {k: (lambda q, V=np.load(a.work / "cache" / f"{k}_grid.npy", mmap_mode="r"): linear(V, index(q))) for k in SETS}
        for k, at in looks.items():
            v, name = np.zeros(r.shape, np.uint8), slab_name(key, k)
            v[put] = at(e[put][None])[0]
            if not v.any():                                       # labels of one area do not reach every slab
                print(*key, k, "no label here")
                shutil.rmtree(a.out / f"{name}.ome.zarr", ignore_errors=True)      # nothing stays from an earlier run
                (a.out / f"{name}.json").unlink(missing_ok=True)
                continue
            extra = dict(about(k, src), **common, certainty=slab_name(key, "certainty"), missing=dict(rule=rule, images_by_stain=S.missing(X, Y, at(mid + d) > 0) if a.list_missing_images else LEFT_OUT, tissue_mm2=facts["mm2"], regions=facts["regions"]))
            save(a.out / f"{name}.ome.zarr", v, first, VOXEL, "slab", name, extra, {i: q for i, q in extra["labels"].items() if (v == int(i)).any()})
            lib.write(a.out / f"{name}.json", extra, indent=1)
        c, name = np.where(inside & tissue, sure, 0).astype(np.uint8), slab_name(key, "certainty")
        extra = dict(Description="How far the labels of this slab can be trusted, from the images alone, made by software, not checked by a person", SpatialReference=f"bids:raw:{MRI}", Sources=[f"bids:raw:{MRI}"], License=CFG["license"], checked_by_person=False,
                     labels={str(i): q for i, q in CERTAIN.items()}, less_certain="within 2 mm of missing or unsure tissue, a cut, a tear or an opened sulcus; or the bend changes the area below 0.7 or above 1.4 times; or the bends made in both directions differ by more than 0.6 mm", **common)
        save(a.out / f"{name}.ome.zarr", c, first, VOXEL, "slab", name, extra, extra["labels"])
        lib.write(a.out / f"{name}.json", extra, indent=1)
        add_fit(a, S, report_slab(a, S, B, looks[CFG["main"]]))
        lib.write(stamp, now)
        print(*key, "done", flush=True)


# ---------------------------------------------------------------------------------------------------------------- pictures and borders
def view(S):
    """A grid in the middle plane of the slab in the MRI: up is up, right is right. Returns points (row, column, 3)"""
    n = S.n
    up = np.array([0, 0, 1.]) - n[2] * n
    up /= np.linalg.norm(up)
    right = np.cross(up, n) * np.sign(np.cross(up, n)[0])
    i = (np.argwhere(S.f.tissue) + .5) * np.array(S.f.spacing_um[1:]) + S.o[1:]
    q = S.to_mri(i[:, 1], i[:, 0], np.full(len(i), .5)) - S.p
    u, v = q @ right, q @ up
    U, V = np.meshgrid(np.arange(u.min() - 3000, u.max() + 3000, PX), np.arange(v.max() + 3000, v.min() - 7000, -PX))
    return S.p + U[..., None] * right + V[..., None] * up


def mri_at(work, e):
    m = lib.mri(work)
    q = (e[..., ::-1] - lib.ORIGIN) / lib.STEP
    lo = np.maximum(np.floor(q.min((0, 1))).astype(int) - 1, 0)
    hi = np.ceil(q.max((0, 1))).astype(int) + 2
    return ndi.map_coordinates(np.asarray(m[tuple(map(slice, lo, hi))], np.float32), np.moveaxis(q - lo, -1, 0), order=1) / lib.SETTINGS["mri"]["times"]


def stain_image(S, st, x, y):
    """the stain halfway between the faces, evenly lit, 1 = typical tissue, 0 = no image"""
    o, f = S.stains[st], S.stains[st]["field"]
    sp = np.array(f.spacing_um)
    m = IL.stitch([f.apply(i, v, sp) for i, (_, v) in enumerate(o["vols"])], [o["S"].place[n] for n, _ in o["vols"]], sp)
    q = [(y - f.origin_um[1]) / sp[1] - .5, (x - f.origin_um[2]) / sp[2] - .5]
    v = ndi.map_coordinates(IL.sheet(m, f, sp), q, order=1)
    return np.where(S.imaged(x, y, [st]) & (v > 0), np.maximum((v - f.background) / f.record["signal"], 1e-3), 0)


REACH, SIDE, TIE = 3.0, 1.2, 2.5                               # mm: how far an edge is looked for; length averaged on each side of it; length averaged along the border


def border(L):
    """points and normals (into the gray) along the border of white matter and cortex, every 0.5 mm, line by line"""
    import contourpy
    g, lines = np.where(L == 0, np.nan, (L == CFG["white"]).astype(float)), []
    for c in contourpy.contour_generator(z=np.ma.masked_invalid(g)).lines(.5):
        s = np.r_[0, np.cumsum(np.hypot(*np.diff(c, axis=0).T))] * PX / 1000
        if s[-1] < 5:
            continue
        t = np.arange(0, s[-1], .5)
        c = ndi.gaussian_filter1d(c, max(1., .5 / (s[-1] / len(s))), axis=0, mode="nearest")               # smooths the steps of the voxels
        q = np.stack([np.interp(t, s, c[:, i]) for i in (0, 1)], -1)
        d = np.gradient(q, axis=0)
        n = np.stack([-d[:, 1], d[:, 0]], -1) / np.maximum(np.linalg.norm(d, axis=1), 1e-6)[:, None]
        w = [ndi.map_coordinates((L == CFG["white"]).astype(float), (q + e * n * 5)[:, ::-1].T, order=1).mean() for e in (-1, 1)]
        lines.append((q, n if w[0] > w[1] else -n))
    return lines


def edges(I, tissue, lines, sign, shift=(0, 0)):
    """distance (mm, positive into the gray) from the border of the labels to the strongest edge in the image, for each point. Only edges with tissue on
    both sides count, so that the outer face of the cortex is not taken for its inner one"""
    s, out = np.arange(-REACH - SIDE, REACH + SIDE + .01, .1), []
    m, w = int(round(SIDE / .1)), int(round(TIE / .5 / 2))
    for q, n in lines:
        p = (q + np.array(shift))[:, None] + s[None, :, None] * n[:, None] * 1000 / PX
        at = [p[..., 1], p[..., 0]]
        ok = ndi.map_coordinates(tissue.astype(float), at, order=0) > 0
        v, k = (np.cumsum(np.pad(ndi.uniform_filter1d(z, 2 * w + 1, axis=0, mode="nearest"), ((0, 0), (1, 0))), 1) for z in (np.where(ok, ndi.map_coordinates(I, at, order=1), 0), ok.astype(float)))
        (vw, kw), (vg, kg) = ((v[:, i + m:v.shape[1] - m + i] - v[:, i:v.shape[1] - 2 * m + i], k[:, i + m:k.shape[1] - m + i] - k[:, i:k.shape[1] - 2 * m + i]) for i in (0, m))
        step = np.where((kw > .8 * m) & (kg > .8 * m), sign * (vg / np.maximum(kg, 1e-6) - vw / np.maximum(kw, 1e-6)), -np.inf)
        d = np.linspace(-REACH, REACH, step.shape[1])[step.argmax(1)]
        out.append(np.where(np.isfinite(step[:, step.shape[1] // 2]) & (np.isfinite(step).mean(1) > .5), d, np.nan))
    return np.concatenate(out) if out else np.zeros(0)


def numbers(d):
    d = d[np.isfinite(d)]
    if len(d) < 40:
        return dict(points=len(d))
    x = abs(d)
    return dict(points=len(d), median_mm=round(float(np.median(x)), 2), p90_mm=round(float(np.percentile(x, 90)), 2), within_1_mm=round(float((x <= 1).mean()), 2), middle_signed_mm=round(float(np.median(d)), 2))


def agreement(L, ims, tissue):
    """for each image, how far the visible border lies from the border of the labels, and the same with the labels moved 8 mm away"""
    lines, out = border(L), {}
    deep = {i: ndi.binary_erosion(np.isin(L, w), iterations=8) & tissue for i, w in (("white", [CFG["white"]]), ("gray", CFG["gray"]))}
    for st, I in ims.items():
        usual = np.median(I[tissue & (I > 0)])
        T = ndi.binary_erosion(ndi.gaussian_filter(I, 1) > .4 * usual, iterations=2)                   # 0.2 mm away from air
        g, w = (float(np.median(I[deep[k] & (I > 0)])) for k in ("gray", "white"))
        sign, J = 1 if g > w else -1, np.log(np.maximum(I, .1 * usual) / usual)
        moved = np.concatenate([edges(J, T, lines, sign, 8000 / PX * np.array([np.cos(t), np.sin(t)])) for t in np.arange(8) * np.pi / 4])
        out[st] = dict(brighter="gray" if sign > 0 else "white", gray_over_white=round(g / w, 2), **numbers(edges(J, T, lines, sign)), labels_moved_8_mm=numbers(moved))
    return out


def used(S):
    """stains the bend and the check of borders look at: `bend_stains` of the settings; others only where the slab has none of these"""
    has = [st for st in lib.STAINS if "field" in S.stains.get(st, {})]
    return [st for st in has if st in CFG["bend_stains"]] or has


def tag(S):
    """name of a slab in the pictures; with its session where two slabs have the same number"""
    return S.key[0] + (f"_{S.key[1]}" if sum(k[0] == S.key[0] for k in ST.slabs_of(S.inputs)) > 1 else "")


FIT = ("How well the borders of the labels fit the visible border of gray and white matter in each stain, after the bend, in mm. Agreement found by software, not accuracy, and not a check by a person. "
       "labels_moved_8_mm is what labels at a wrong place would get: a median close to it says nothing for the labels.")


def fit_of(rep):
    q = lambda v: {st: {k: x for k, x in o.items() if k != "brighter"} for st, o in v.items() if st != "MRI"}
    return dict(what=FIT, affine_place=q(rep["affine"]), after_the_bend=q(rep["bend"]), after_the_bend_where_certain=q(rep["bend_where_certain"]),
                less_certain_share_of_tissue=rep["less_certain_share_of_tissue"], tissue_without_label=rep["tissue_without_label"])


def add_fit(a, S, rep):
    """the fit of the borders goes into the sidecars and the label files of the slab"""
    import zarr
    for k in SETS:
        f = a.out / f"{slab_name(S.key, k)}.json"
        if f.exists():
            v = dict(lib.read(f), border_fit=fit_of(rep))
            lib.write(f, v, indent=1)
            zarr.open_group(f.with_suffix(".ome.zarr"), mode="r+").attrs["allineate"] = v


def report_slab(a, S, B, at):
    import bend
    e = B.e0
    x, y = S.from_plane(e)
    d = B.at(e)[0]
    A_, C, here, tissue = at(e), at(e + d), S.imaged(x, y), B.T
    m0, m1 = mri_at(a.work, e), mri_at(a.work, e + d)
    plain = {st: stain_image(S, st, x, y) for st in used(S)}
    ims = {st: np.where(here & (I > 0), bend.flat(I, tissue), 0) for st, I in plain.items()}      # brightness evened over 5 mm, for the affine place and the bend alike
    cm2, put = (PX / 1e4) ** 2, tissue & here & (B.sure < 3)
    see = lambda m: np.where(here, np.maximum(m, 1e-3), 0)
    rep = dict(sample=S.key[0], session=S.key[1], what="agreement of label borders with the visible border of gray and white matter; not accuracy", held_out=CFG["held_out"], stains="brightness evened over 5 mm",
               tissue_cm2=round(float(tissue.sum() * cm2), 1), tissue_without_label=round(float((tissue & (C == 0)).sum() / tissue.sum()), 3),
               less_certain_share_of_tissue=round(float((tissue & (B.sure > 1)).sum() / tissue.sum()), 3), affine=agreement(np.where(put, A_, 0), {**ims, "MRI": see(m0)}, tissue), bend=agreement(np.where(put, C, 0), {**ims, "MRI": see(m1)}, tissue),
               bend_where_certain=agreement(np.where(put & (B.sure == 1), C, 0), ims, tissue))
    lib.write(a.work / "report" / f"{S.key[0]}_{S.key[1]}.json", rep, indent=1)
    picture(a, S, plain, (m0, m1), A_, C, np.where(put, A_, 0), x, y)
    return rep


def on_view(a, S, k, x, y):
    """the label file itself, halfway between the faces, so that a picture shows what is delivered"""
    import zarr
    g = zarr.open_group(a.out / f"{slab_name(S.key, k)}.ome.zarr", mode="r")
    t = g.attrs["ome"]["multiscales"][0]["datasets"][0]["coordinateTransformations"][0]["transformations"]
    vx, o, F = np.array(t[0]["scale"]), np.array(t[1]["translation"]), np.asarray(g["0"][...])
    top, bot = S.faces(x, y)
    i = np.rint((np.stack([(top + bot) / 2, y, x], -1) - o) / vx).astype(int)
    ok = ((i >= 0) & (i < F.shape)).all(-1)
    return np.where(ok, F[tuple(np.moveaxis(np.where(ok[..., None], i, 0), -1, 0))], 0)


def footer():
    return f"{', '.join(NAMES.values())}   |   no labels where the slab has no tissue   |   {SAID}\n{CFG['held_out']}"


def picture(a, S, ims, mri, A_, L, A_put, x, y):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    C = on_view(a, S, CFG["main"], x, y)
    show = {st: [(I / np.percentile(I[I > 0], 98.5)) ** .8] * 3 for st, I in ims.items()}
    low = .75 * lib.SETTINGS["mri"]["tissue_above"] / lib.SETTINGS["mri"]["times"]
    m = [np.clip((v - low) / (np.percentile(mri[0][A_ > 0], 97) - low), 0, 1) for v in mri]
    show["MRI"] = [m[0], m[0], m[1]]
    f, ax = plt.subplots(3, len(show), figsize=(6.2 * len(show), 18.6 * L.shape[0] / L.shape[1] + 1), facecolor="#111", squeeze=False)
    for c, (st, I) in enumerate(show.items()):
        for r, t in enumerate(("", " + labels, affine place", " + labels, after the bend")):
            q, h, n = ax[r, c], L.shape[0], 10000 / PX
            q.imshow(np.clip(I[r], 0, 1), cmap="gray", interpolation="nearest")
            l = ((A_, L) if st == "MRI" else (A_put, C))[r - 1] if r else None
            for v, col in SHOW.items() if r else ():
                if (l == v).any():
                    q.contour(l == v, [.5], colors=col, linewidths=.8)
            q.plot([20, 20 + n], [h - 20] * 2, "w", lw=3, solid_capstyle="butt")
            q.text(20 + n / 2, h - 30, "10 mm", color="w", ha="center", va="bottom", fontsize=9)
            q.set_title(f"slab {S.key[0]}, {st}" + (" at the place of the slab" if st == "MRI" and not r else "") + (t.replace("after", "bent like in").replace("in the bend", "the slab") if st == "MRI" and r == 2 else t), color="w", fontsize=11)
            q.axis("off")
    f.text(.5, .004, footer(), color="w", ha="center", fontsize=9)
    f.tight_layout(pad=.5, rect=(0, .02, 1, 1))
    f.savefig(a.work / "fig" / f"slab{tag(S)}_labels.png", dpi=100, facecolor="#111")
    plt.close(f)


# ---------------------------------------------------------------------------------------------------------------- the rest
def report(a):
    rows = [lib.read(f) for f in sorted((a.work / "report").glob("[0-9]*.json"), key=lambda f: int(f.name.split("_")[0].split("R")[0]))]
    out = ["| Slab | Image | Affine: median | 90 % | Within 1 mm | Bend: median | 90 % | Within 1 mm | Bend, labels moved 8 mm: median |", "|---|---|---|---|---|---|---|---|---|"]
    for r in rows:
        for st, e in r["bend"].items():
            q = r["affine"][st]
            if "median_mm" in e and "median_mm" in q:
                out.append(f"| {r['sample']} | {st} | {q['median_mm']} mm | {q['p90_mm']} mm | {q['within_1_mm']:.0%} | {e['median_mm']} mm | {e['p90_mm']} mm | {e['within_1_mm']:.0%} | {e['labels_moved_8_mm'].get('median_mm')} mm |")
    (a.work / "report" / "table.md").write_text("\n".join([CFG["held_out"], "", *out]) + "\n")
    print("\n".join(out))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("step", choices=["sources", "field", "brain", "bends", "slabs", "report"])
    p.add_argument("work", type=Path)
    p.add_argument("--settings", type=Path, required=True)
    p.add_argument("--runs", type=Path, help="table of missing images")
    p.add_argument("--decisions", type=Path, help="table of what was decided by looking")
    p.add_argument("--slabs", help="only these samples, with commas")
    p.add_argument("--part", default="0/1", help="one share of the slabs, for a cluster")
    p.add_argument("--list-missing-images", action="store_true", help="write which strips miss images into the label files and side files (not for sharing)")
    p.add_argument("--force", action="store_true", help="make again what is there")
    a = p.parse_args()
    use(a.settings, runs=a.runs, decisions=a.decisions)
    a.out = a.work / "labels"
    for d in ("cache", "labels", "fig", "report", "stamps", "warps"):
        (a.work / d).mkdir(parents=True, exist_ok=True)
    if a.step == "sources":
        return sources(a)
    if a.step == "field":
        import even
        return even.make(a.work)
    if a.step == "report":
        return report(a)
    src, inputs, (i, n) = lib.read(a.work / "sources.json"), lib.read(a.work / "inputs.json"), map(int, a.part.split("/"))
    if a.step == "brain":
        return brain(a, src)
    keys = pieces.wanted(inputs, a.slabs)[i::n]
    if a.step == "bends":
        return bends(a, inputs, keys)
    slabs(a, src, inputs, keys)


if __name__ == "__main__":
    import labels                                            # bend.py uses this module by its name, so there must be only one
    labels.main()
