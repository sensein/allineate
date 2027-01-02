"""Sections or slabs of a brain as one volume in the space of a template or an MRI (issues #267, #632). All values come from a settings file.

    python scripts/stack_volume.py SETTINGS.json VOLUME pieces    each section laid into the grid: one .npz each
    python scripts/stack_volume.py SETTINGS.json VOLUME volume    the pieces as one OME-Zarr 0.6, with a pyramid and the number of the section per voxel
    python scripts/stack_volume.py SETTINGS.json VOLUME base    a NIfTI (template) as OME-Zarr 0.6, atlases as its labels
    python scripts/stack_volume.py SETTINGS.json VOLUME check    points section -> volume -> section, and the voxels against the pieces
    python scripts/stack_volume.py SETTINGS.json VOLUME pictures    some sections against the template, with a scale bar

What goes in and out, how long it takes and what failed: docs/dev/STACK-VOLUME.md. The settings: part "stack" of settings/*.json.
A piece is an .npz with i (voxel numbers in the grid, z y x), v (uint16, or uint8 with the three colors as rows; 0 = no data) and rim (bool: may only fill voxels that are empty).
Any other program may write the pieces; `volume` is then the only step to run. Nothing is filled between the sections."""
import hashlib
import importlib
import json
import os
import shutil
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dataset_settings import load

CHUNK = 64
AXES = [dict(name=a, type="space", unit="micrometer") for a in "zyx"]


def filled(x):
    """$NAMES of the environment put in"""
    if isinstance(x, str):
        x = os.path.expandvars(x)
        if "$" in x:
            raise SystemExit(f"not set in the environment: {x[x.index('$'):].split('/')[0]}")
        return x
    if isinstance(x, dict):
        return {k: filled(v) for k, v in x.items()}
    return [filled(v) for v in x] if isinstance(x, list) else x


def settings(path, key):
    """What the settings file says of one volume: the values of all, and over them its own"""
    s = load(path, "stack", ["volumes", "out", "grid", "levels", "mean_needs"])
    if key not in s["volumes"]:
        raise SystemExit(f"{path} has no volume {key}: {', '.join(s['volumes'])}")
    out = {k: v for k, v in s.items() if k != "volumes"}
    for k, v in s["volumes"][key].items():
        out[k] = {**out[k], **v} if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return filled(out)


def fresh(path):
    """An empty folder beside the result: the old result stays until the new one is complete"""
    part = path.with_name(path.name + ".part")
    shutil.rmtree(part, ignore_errors=True)
    part.mkdir(parents=True)
    return part


def swap(part, path):
    old = path.with_name(path.name + ".old")
    if old.exists():
        raise SystemExit(f"{old.name} is there from a run that was stopped. Look at it first. The new result is in {part.name}.")
    if path.exists():
        path.rename(old)
    part.rename(path)
    shutil.rmtree(old, ignore_errors=True)


def grid_of(s):
    g = s["grid"]
    return float(g["voxel_um"]), np.array(g["first_um_zyx"], float), tuple(g["shape_zyx"])


# ------------------------------------------------------------------------------------------------------------------- sections -> pieces
def fetched(base, path, folder):
    """A file of a Zarr on the web, kept in the folder for temporary files. None: it is not there."""
    f = folder / path
    if not f.exists():
        f.parent.mkdir(parents=True, exist_ok=True)
        try:
            with urllib.request.urlopen(f"{base}/{path}", timeout=300) as r, open(f"{f}.part", "wb") as h:
                shutil.copyfileobj(r, h, 1 << 22)
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return None
            raise
        os.replace(f"{f}.part", f)
    return f


def image(s, row, z):
    """(gray values, or the colors c y x for the value "color", um of the middle of the first pixel, um per pixel) of one image at one level; the
    image has the axes c y x"""
    import zarr
    q = s["image"]
    if q.get("codecs"):
        importlib.import_module(q["codecs"])
    folder, base = Path(s["work"]) / "images" / z, f"{q['zarrs']}/{z}"
    about = json.loads(fetched(base, "zarr.json", folder).read_text())
    sets = about["attributes"]["ome"]["multiscales"][0]["datasets"]
    scale = [t for d in sets for t in d["coordinateTransformations"]]
    if any(t["type"] != "scale" for t in scale):
        raise SystemExit(f"{row['sample']}: the image has more than a scale")
    level = min(q["level"], len(sets) - 1)
    lv, px, px0 = sets[level]["path"], np.array(scale[level]["scale"][1:]), np.array(scale[0]["scale"][1:])
    m = json.loads(fetched(base, f"{lv}/zarr.json", folder).read_text())
    n, c = m["shape"], m["chunk_grid"]["configuration"]["chunk_shape"]
    for i in range(-(-n[1] // c[1])):
        for j in range(-(-n[2] // c[2])):
            fetched(base, f"{lv}/c/0/{i}/{j}", folder)
    v = np.asarray(zarr.open_array(folder / lv, mode="r")[:]).astype(np.float32)
    # the levels are means of 2 x 2 pixels, and the middle of the first pixel of level 0 is at 0
    if q["value"] != "color":
        v = 255 - v.mean(0) if q["value"] == "dark" else v.mean(0)
    return v, (px - px0) / 2, px


def not_glass(im, below):
    """1 where a color image in bright field has tissue. Outside of the scanned part such an image is filled with white; the glass is what lies along that
    white, or else the most frequent bright color. Tissue is darker than the glass by `below` in one color at least."""
    white = (im >= 250).all(0)
    glass = im[:, ndi.binary_dilation(white, iterations=6) & ~ndi.binary_dilation(white, iterations=2)]
    if glass.shape[1] >= 1000:
        glass = np.median(glass, 1)
    else:
        glass = np.array([np.bincount(c.astype(int).ravel(), minlength=256)[150:].argmax() + 150 for c in im])
    return (im < glass[:, None, None] - below).any(0).astype(np.float32)


def in_plane(first, um, F):
    """The field without what leads out of the plane of the section: the plane fitted to it by least squares, as scripts/section_places.py does, and each
    point moved square to the plane until it lies in it. Also how far each point was moved, um, and the direction square to the plane."""
    ok = np.isfinite(F).all(0)
    y, x = np.nonzero(ok)
    P = F[:, ok]
    A = np.stack([first[0] + y * um[0], first[1] + x * um[1], np.ones(len(y))], 1)
    m = np.linalg.lstsq(A, P.T, rcond=None)[0]
    n = np.cross(m[0], m[1])
    n /= np.linalg.norm(n)
    off = n @ (P - m[2][:, None])
    G = F.copy()
    G[:, ok] = P - n[:, None] * off
    return G, off, n


def field(s, row):
    """um in the section (y, x) of the points of its field, and um in the template (z, y, x) of each; NaN: no tissue. With the setting `flat` the
    section keeps its plane, and is bent only within it."""
    first, um, F = stored_field(s, row)
    return first, um, in_plane(first, um, F)[0] if s["sections"].get("flat") and np.isfinite(F).any() else F


def stored_field(s, row):
    import zarr
    g = zarr.open_group(s["sections"]["store"], mode="r")[f"{row['path']}/{s['sections']['field']}"]
    m = g.attrs["ome"]["multiscales"][0]["datasets"][0]
    t = [q for k in m["coordinateTransformations"] for q in k.get("transformations", [k])]
    um = np.array(next(q["scale"] for q in t if q["type"] == "scale")[-2:])
    first = np.array(next((q["translation"] for q in t if q["type"] == "translation"), [0, 0])[-2:])
    return first, um, np.asarray(g[m["path"]][:])[::-1].astype(np.float64)


def finer(F, n, jump):
    """n points for each step of the field, between its points along straight lines. A cell with a corner that has no value, or with a jump
    (two loose pieces side by side), gives none."""
    ok = np.isfinite(F).all(0)
    G = np.where(ok, F, 0)
    cell = ok[:-1, :-1] & ok[1:, :-1] & ok[:-1, 1:] & ok[1:, 1:]
    for a, b in ((G[:, 1:, :-1], G[:, :-1, :-1]), (G[:, :-1, 1:], G[:, :-1, :-1]), (G[:, 1:, 1:], G[:, :-1, 1:]), (G[:, 1:, 1:], G[:, 1:, :-1])):
        cell &= np.sqrt(((a - b) ** 2).sum(0)) <= jump
    y, x = np.nonzero(cell)
    f = (np.arange(n) + 0.5) / n
    P, Q = [], []
    for u in f:
        for w in f:
            P.append(G[:, y, x] * (1 - u) * (1 - w) + G[:, y + 1, x] * u * (1 - w) + G[:, y, x + 1] * (1 - u) * w + G[:, y + 1, x + 1] * u * w)
            Q.append(np.stack([y + u, x + w]))
    return np.concatenate(P, 1), np.concatenate(Q, 1)


def to_image(own, space):
    """the matrix from um in the section (y, x) to um in an image of it that has a space of its own; None: the file states none"""
    if space == "section":
        return np.eye(2, 3)
    t = [t for t in own["ome"].get("scene", {}).get("coordinateTransformations", []) if t["type"] == "affine" and t["output"]["name"] == space]
    return np.array(t[0]["affine"], float) if t else None


def rows_of(s):
    """the sections in the order of their numbers, with their number in the volume, and those left out with the reason"""
    import zarr
    q, have, out = s["sections"], [], []
    root = zarr.open_group(q["store"], mode="r").attrs["allineate"]
    zarrs = {x["path"]: x["zarr"] for x in json.loads(Path(s["image"]["list"]).read_text()) if x.get("zarr")}
    for r in sorted((r for r in root["samples"] if r["series"] == q["series"] and r["sample"] in q.get("only", [r["sample"]])), key=lambda r: (r["section"], r["path"])):
        own = zarr.open_group(q["store"], mode="r")[r["path"]]
        a = own.attrs["allineate"]
        # an image in another space than the section needs the ending of its name, too: FS_BF has parts and repeats, FS_run-1_BF
        stain, end = q.get("take", {}).get(r["sample"], q["stain"]), q.get("ending")
        its = [i for i in r["images"] if f"_stain-{stain}" in i["path"] and (i["path"].endswith(end) if end else i["space"] == "section")]
        its = [(i["path"], to_image(own.attrs, i["space"])) for i in its]
        its = [(p, m.tolist()) for p, m in its if m is not None][: None if end else 1]
        im = its[0][0] if its else None
        row = dict(sample=r["sample"], path=r["path"], section=r["section"], image=im)
        if a.get("warning"):
            row["warning"] = a["warning"]
        placed = q["field"] in own and np.isfinite(field(s, r)[2]).any()       # a section without a place has a field without values
        why = (None if placed else "no place in the template") or (None if im else f"no {q['stain']} image")
        if why:
            out.append(dict(row, left_out=why))
            continue
        z = []
        for p, m in its:
            name = p.split(":")[-1]
            its_zarr = [v for k, v in zarrs.items() if k.endswith("/" + name)]
            if len(its_zarr) != 1:
                raise SystemExit(f"{name}: {len(its_zarr)} files in the list")
            z.append(dict(image=p, zarr=its_zarr[0], from_section=m))
        have.append(dict(row, value=len(have) + 1, zarr=z[0]["zarr"], **({"images": z} if end else {})))
    return have, out


def images_of(row):
    return row.get("images", [dict(zarr=row["zarr"], from_section=np.eye(2, 3))])


def bent(s, row, p0, pum, F):
    """The voxels of a section that is bent in 3-D: fine points of it are put into the grid, and a voxel gets the mean of its points."""
    step, first, shape = grid_of(s)
    P, Q = finer(F, int(np.ceil(np.max(pum) / (0.4 * step))), s["sections"]["jump_um"])
    im, i0, ipx = image(s, row, row["zarr"])
    at = (p0[:, None] + Q * pum[:, None] - i0[:, None]) / ipx[:, None]
    v = ndi.map_coordinates(im, at, order=1, mode="nearest")
    k = np.floor((P - first[:, None]) / step + 0.5).astype(int)
    i, inv, n = np.unique(np.ravel_multi_index(inside(row, k, shape), shape), return_inverse=True, return_counts=True)
    return i, (np.bincount(inv.ravel(), v) / n)[None]


def inside(row, k, shape):
    if (k < 0).any() or (k >= np.array(shape)[:, None]).any():
        raise SystemExit(f"{row['sample']} does not fit into the grid")
    return tuple(k)


def flat(s, row, p0, pum, F):
    """The voxels of a section that keeps its plane: every voxel that the plane goes through, and from its middle back to the point of the section.
    So no voxel between others is missed. The image is smoothed to the size of a voxel first."""
    from scipy.spatial import cKDTree
    step, first, shape = grid_of(s)
    P, Q = finer(F, int(np.ceil(np.max(pum) / (0.4 * step))), s["sections"]["jump_um"])
    _, _, n = in_plane(p0, pum, F)
    here = np.unique(np.ravel_multi_index(inside(row, np.floor((P - first[:, None]) / step + 0.5).astype(int), shape), shape))
    for size, jump in zip(shape, (shape[1] * shape[2], shape[2], 1)):         # and the voxels around them
        at = here // jump % size
        here = np.unique(np.concatenate([here, here[at > 0] - jump, here[at < size - 1] + jump]))
    k = np.stack(np.unravel_index(here, shape))
    X = first[:, None] + k * step
    high = n @ (X - P[:, :1])
    k, X = (q[:, np.abs(high) <= step / 2 * np.abs(n).sum()] for q in (k, X))
    X = X - n[:, None] * (n @ (X - P[:, :1]))
    far, j = cKDTree(P.T).query(X.T)
    k, X, j = k[:, far <= 0.4 * step], X[:, far <= 0.4 * step], j[far <= 0.4 * step]
    # from the nearest fine point a step within its cell of the field
    y, x = np.clip(np.floor(Q[:, j]).astype(int), 0, np.array(F.shape[1:])[:, None] - 2)
    a, b, d = F[:, y + 1, x] - F[:, y, x], F[:, y, x + 1] - F[:, y, x], X - P[:, j]
    aa, ab, bb, da, db = (a * a).sum(0), (a * b).sum(0), (b * b).sum(0), (d * a).sum(0), (d * b).sum(0)
    det = np.maximum(aa * bb - ab * ab, 1e-9)
    um = p0[:, None] + (Q[:, j] + np.clip(np.stack([da * bb - db * ab, db * aa - da * ab]) / det, -0.5, 0.5)) * pum[:, None]
    wide = 0.3 * step * pum / np.sqrt([np.median(aa), np.median(bb)])          # um in the section
    color, v, seen = s["image"]["value"] == "color", 0, np.zeros(len(j), bool)
    for one in images_of(row):
        im, i0, ipx = image(s, row, one["zarr"])
        m = np.array(one["from_section"])
        at = (m[:, :2] @ um + m[:, 2:] - i0[:, None]) / ipx[:, None]
        im = im if color else im[None]
        put = lambda q, how: ndi.map_coordinates(ndi.gaussian_filter(q.astype(np.float32), wide / ipx), at, order=1, mode=how)
        # glass is no data: a voxel needs tissue in half of what it covers. A later image only fills what those before it do not show
        w = not_glass(im, s["image"]["glass_below"]) if color else np.ones(im.shape[1:], np.float32)
        part = put(w, "constant" if color else "nearest")
        new = ~seen & (part > 0.5)
        v = v + np.where(new, np.stack([put(c * w, "nearest") for c in im]) / np.maximum(part, 0.5), 0)
        seen |= new
    return np.ravel_multi_index(tuple(k[:, seen]), shape), v[:, seen]


def piece(s, row, folder):
    p0, pum, F = field(s, row)
    color = s["image"]["value"] == "color"
    if color and not s["sections"].get("flat"):
        raise SystemExit("a color volume needs sections that keep their plane (`flat`)")
    i, v = (flat if s["sections"].get("flat") else bent)(s, row, p0, pum, F)
    v = np.clip(np.rint(v * s["image"]["times"]), 1, 255 if color else 65535).astype(np.uint8 if color else np.uint16)
    np.savez_compressed(folder / f"{row['value']:04d}_{row['sample']}.npz", i=i, v=v if color else v[0], rim=np.zeros(len(i), bool))
    P = np.stack(np.unravel_index(i, grid_of(s)[2])) * grid_of(s)[0] + grid_of(s)[1][:, None]
    return dict(row, voxels=len(i), edge_um=[round(float(q), 1) for q in P.min(1)] + [round(float(q), 1) for q in P.max(1)])


def pieces(s):
    d = Path(s["pieces"])
    if "sections" not in s or "image" not in s:
        raise SystemExit("the settings name no sections and images: the pieces of this volume come from another program. Nothing was changed.")
    if d.exists():
        made = d / "sections.json"
        own = {"sections.json"} | ({f"{r['value']:04d}_{r['sample']}.npz" for r in json.loads(made.read_text())["sections"]} if made.exists() else set())
        if any(f.name not in own for f in d.iterdir()):
            raise SystemExit("the folder for the pieces holds files that this script did not make. Nothing was changed.")
    have, out = rows_of(s)
    if not have:
        raise SystemExit("no section has a place and an image. Nothing was changed.")
    part = fresh(d)
    with ThreadPoolExecutor(s.get("threads", 8)) as e:
        have = list(e.map(lambda r: piece(s, r, part), have))
    (part / "sections.json").write_text(json.dumps(dict(sections=have, left_out=out), indent=1))
    swap(part, d)
    print(len(have), "sections;", "left out:", *(f"{r['sample']} ({r['left_out']})" for r in out))


# -------------------------------------------------------------------------------------------------------------------- pieces -> volume
def merge(files, shape, which=False):
    """All pieces in one grid, with the colors first where they have some. Where two claim a voxel, the brighter one stays, and of colors the darker
    one: more stain. A rim only fills voxels that are still empty. ``which``: also the number of the piece in each voxel."""
    with np.load(files[0]) as d:
        rows, kind = (len(d["v"]) if d["v"].ndim == 2 else 0), d["v"].dtype
    C = np.zeros((rows, int(np.prod(shape))), kind) if rows else None
    V = np.zeros(shape, np.uint16).ravel()
    W = np.zeros(shape, np.uint16).ravel() if which else None
    for part in (False, True):
        free = V == 0
        for n, f in enumerate(files, 1):
            with np.load(f) as d:
                w = d["rim"] == part
                i, v = d["i"][w], d["v"][..., w]
            own = v if not rows else (256 * 3 - v.astype(np.uint16).sum(0)).astype(np.uint16)
            k = (own > V[i]) & free[i]
            V[i[k]] = own[k]
            if rows:
                C[:, i[k]] = v[:, k]
            if which:
                W[i[k]] = n
    return C.reshape(rows, *shape) if rows else V.reshape(shape), W.reshape(shape) if which else None


def blocks(v, mode):
    shape = [n % 2 for n in v.shape]
    v = np.pad(v, [(0, n) for n in shape], mode=mode)
    a, b, c = (n // 2 for n in v.shape)
    return v.reshape(a, 2, b, 2, c, 2)


def mean_of_data(v, least=1):
    """Mean over 2 x 2 x 2 voxels without those that are 0. ``least``: so many must have data."""
    r = blocks(v, "constant")
    n = (r > 0).sum((1, 3, 5), dtype=np.uint8)
    return np.where(n >= least, np.rint(r.sum((1, 3, 5), dtype=np.float64) / np.maximum(n, 1)), 0).astype(v.dtype)


def mean(v):
    m = blocks(v, "edge").mean((1, 3, 5), dtype=np.float64)
    return m.astype(v.dtype) if v.dtype.kind == "f" else np.rint(m).astype(v.dtype)


def most(v):
    """The label that most of the 2 x 2 x 2 voxels have; 0 counts only where all are 0. Of equals the smaller number."""
    r = blocks(v, "constant").transpose(0, 2, 4, 1, 3, 5)
    r = r.reshape(*r.shape[:3], 8)
    some = r.any(-1)
    q = np.sort(r[some], -1)
    n = (q[:, :, None] == q[:, None, :]).sum(-1) * (q > 0)
    out = np.zeros(r.shape[:3], v.dtype)
    out[some] = q[np.arange(len(q)), n.argmax(-1)]
    return out


def write(g, v, levels, half, step, first, name, kind, about, lead=True, empty=False):
    """The levels of one volume in the group g, one file each, and their places; v: z y x, or c z y x"""
    import zarr.codecs
    v = np.asarray(v)
    v = v if v.ndim == 4 else v[None]
    extra, ds = (1, len(v)) if lead else (), []                               # the colors of a voxel are in one chunk
    names = (["t", "c"] if lead else []) + ["z", "y", "x"]
    for lv in range(levels):
        up = tuple(-(-n // CHUNK) * CHUNK for n in v.shape[1:])
        a = g.create_array(str(lv), shape=(*extra, *v.shape[1:]), chunks=(*extra, *[CHUNK] * 3), shards=(*extra, *up), dtype=v.dtype, fill_value=0,
                           compressors=zarr.codecs.BloscCodec(cname="zstd", clevel=5, shuffle="shuffle", typesize=v.dtype.itemsize), dimension_names=names)
        a[...] = v[None] if lead else v[0]
        if empty:
            a.attrs["_FillValue"] = 0                                          # the usual word for the value of a voxel without data
        f, one, none = 2 ** lv, [1.0] * len(extra), [0.0] * len(extra)
        ds.append(dict(path=str(lv), coordinateTransformations=[dict(type="sequence", input=dict(path=str(lv)), output=dict(name="physical"), transformations=[
            dict(type="scale", scale=one + [float(q * f) for q in np.broadcast_to(step, 3)]),
            dict(type="translation", translation=none + [float(q + p * (f - 1) / 2) for q, p in zip(first, np.broadcast_to(step, 3))])])]))
        if lv + 1 < levels:
            n = 128                                                            # in slices, to keep the memory small
            v = np.stack([np.concatenate([half(c[i:i + n]) for i in range(0, len(c), n)]) for c in v])
    axes = ([dict(name="t", type="time", unit="second"), dict(name="c", type="channel")] if lead else []) + AXES
    return dict(name=name, type=kind, metadata=dict(description=about, method="scripts/stack_volume.py"), coordinateSystems=[dict(name="physical", axes=axes)], datasets=ds)


def channel(c, top=65535):
    a, b = c["window"]
    named = c.get("channels", [c])                                            # a color image: red, green, and blue
    return dict(channels=[dict(label=q["label"], color=q["color"], active=True, window=dict(start=a, end=b, min=0, max=top)) for q in named])


def colors(n):
    """n colors that differ between neighbors"""
    import colorsys
    return [[round(255 * q) for q in colorsys.hsv_to_rgb(i * 0.381966 % 1, 0.65, 0.95)] + [255] for i in range(n)]


def volume(s):
    import zarr
    step, first, shape = grid_of(s)
    d, out, name = Path(s["pieces"]), Path(s["out"]) / f"{s['name']}.ome.zarr", s["name"]
    files = sorted(d.glob(s.get("piece_files", "*.npz")))
    about = json.loads((d / "sections.json").read_text()) if s.get("sections") else None
    if about and [f.stem[5:] for f in files] != [r["sample"] for r in about["sections"]]:
        raise SystemExit("the pieces are not those of sections.json: run `pieces` again")
    if not files:
        raise SystemExit("there are no pieces for this volume in the folder. Nothing was changed.")
    V, W = merge(files, shape, bool(about))
    if not V.any():
        raise SystemExit("the pieces hold no data. Nothing was changed.")
    part = fresh(out)
    g = zarr.open_group(part, mode="w", zarr_format=3)
    g.attrs["ome"] = dict(version="0.6", multiscales=[write(g, V, s["levels"], lambda v: mean_of_data(v, s["mean_needs"]), step, first, name, "mean of voxels with data",
                                                            f"mean over 2 x 2 x 2 voxels; zeros are left out for the sections or slabs; at least {s['mean_needs']} of 8 voxels must have data", empty=True)], omero=channel(s["channel"], np.iinfo(V.dtype).max))
    if about:
        for r in about["sections"]:                                           # what the store does not say about a section
            if r["sample"] in s["sections"].get("warnings", {}):
                r["warning"] = " ".join(filter(None, [r.get("warning"), s["sections"]["warnings"][r["sample"]]]))
        text = {k: s[k] for k in ("space", "description") if k in s}
        g.attrs["allineate"] = dict(text, no_data=0, sections=len(files), left_out=about["left_out"])
        L = g.create_group("labels")
        L.attrs["ome"] = dict(version="0.6", labels=["sections"])
        q = L.create_group("sections")
        named = [{"label-value": r["value"], "name": r["sample"], **{k: r[k] for k in ("path", "section", "image", "warning") if k in r}} for r in about["sections"]]
        q.attrs["ome"] = {"version": "0.6", "multiscales": [write(q, W, s["levels"], most, step, first, "sections", "most frequent label", "most frequent of 2 x 2 x 2 voxels; no data only where all have none", False)],
                          "image-label": {"source": {"image": "../../"}, "properties": named,
                                          "colors": [{"label-value": i + 1, "rgba": c} for i, c in enumerate(colors(len(named)))]}}
        used = dict(field_use="points moved square to the plane fitted to them, onto that plane") if s["sections"].get("flat") else {}
        q.attrs["allineate"] = dict(store=s["sections"].get("store_name"), field=s["sections"]["field"], **used)
    swap(part, out)
    if s.get("spatial_reference"):                                            # the BIDS sidecar: a space that BIDS does not list has to be named
        side = dict(Description=s["description"], SpatialReference=s["spatial_reference"])
        (out.parent / f"{name}.json").write_text(json.dumps(side, indent=1) + "\n")
    one = V[0] if V.ndim == 4 else V
    print(name, "voxels with data:", int((one > 0).sum()), "of", one.size, "bytes:", sum(f.stat().st_size for f in out.rglob("*") if f.is_file()))


# ---------------------------------------------------------------------------------------------------------------------- the template
def nifti(path):
    """(values in the order z y x, um of the middle of the first voxel, um per voxel) of a NIfTI without rotation"""
    import nibabel as nib
    from nifti_to_omezarr import reorder
    im = nib.load(path)
    raw = np.asanyarray(im.dataobj)
    raw = raw.reshape(raw.shape[:3])
    order, flip, size, first = reorder(im.affine, raw.shape)
    return np.ascontiguousarray(raw.transpose(order)[tuple(slice(None, None, -1 if f else 1) for f in flip)]), np.round(first * 1000, 6), np.round(size * 1000, 6)


def atlas_of(a):
    """nifti() of an atlas; where the table numbers the right side by itself, that number is added right of the middle (x > 0)"""
    w, first, step = nifti(a["nifti"])
    if a.get("right_adds"):
        x = first[2] + np.arange(w.shape[2]) * step[2]
        w = np.where((x > 0) & (w > 0) & (w < a["right_below"]), w + a["right_adds"], w).astype(w.dtype)
    return w, first, step


def names_of(path):
    """number -> (name, color) from a BIDS table of labels"""
    import csv
    with open(path, encoding="utf-8") as f:
        return {int(r["index"]): (r["name"], r.get("color") or "#888888") for r in csv.DictReader(f, delimiter="\t")}


def base(s):
    import zarr
    b = s["base"]
    digest = hashlib.sha256(Path(b["nifti"]).read_bytes()).hexdigest()
    if digest != b["sha256"]:
        raise SystemExit(f"sha256 of the NIfTI is {digest}")
    v, first, step = nifti(b["nifti"])
    out = Path(s["out"]) / f"{b['name']}.ome.zarr"
    part = fresh(out)
    g = zarr.open_group(part, mode="w", zarr_format=3)
    g.attrs["ome"] = dict(version="0.6", multiscales=[write(g, v.astype(np.float32), b["levels"], mean, step, first, b["name"], "mean", "mean over 2 x 2 x 2 voxels")], omero=channel(b["channel"], float(v.max())))
    g.attrs["allineate"] = dict(b["about"], sha256=digest)
    L = g.create_group("labels")
    L.attrs["ome"] = dict(version="0.6", labels=[a["key"] for a in b["labels"]])
    for a in b["labels"]:
        w, f2, s2 = atlas_of(a)
        if w.shape != v.shape or not np.allclose(f2, first) or not np.allclose(s2, step):
            raise SystemExit(f"{a['key']} has another grid than the template")
        q, names = L.create_group(a["key"]), names_of(a["names"])
        here = [int(i) for i in np.unique(w) if i]
        rgba = lambda c: [int(c[i:i + 2], 16) for i in (1, 3, 5)] + [255]
        q.attrs["ome"] = {"version": "0.6", "multiscales": [write(q, w.astype(np.uint16), b["levels"], most, step, first, a["key"], "most frequent label", "most frequent of 2 x 2 x 2 voxels", False)],
                          "image-label": {"source": {"image": "../../"}, "colors": [{"label-value": i, "rgba": rgba(names.get(i, ("", "#888888"))[1])} for i in here],
                                          "properties": [{"label-value": i, "name": names.get(i, (str(i),))[0]} for i in here]}}
        q.attrs["allineate"] = a["about"]
        print(a["key"], len(here), "regions,", sum(i not in names for i in here), "without a name")
    swap(part, out)
    print(b["name"], v.shape, "bytes:", sum(f.stat().st_size for f in out.rglob("*") if f.is_file()))


# --------------------------------------------------------------------------------------------------------------------------- checks
def check(s):
    """Points of each section to the volume and back, as a page does it: the voxel names the section, the field gives the point in it."""
    import zarr
    from scipy.spatial import cKDTree
    step, first, _ = grid_of(s)
    g = zarr.open_group(Path(s["out"]) / f"{s['name']}.ome.zarr", mode="r")
    V, W = np.asarray(g["0"][0, 0]), np.asarray(g["labels/sections/0"][:])
    about, rng = json.loads((Path(s["pieces"]) / "sections.json").read_text()), np.random.default_rng(1)
    exact, through, back, right, n = [], [], [], 0, 0
    atlas = s.get("base", {}).get("labels", []) if s["sections"].get("labels") else []
    A = {a["key"]: atlas_of(a) for a in atlas}
    same = {k: [0, 0] for k in A}
    store = zarr.open_group(s["sections"]["store"], mode="r")
    for r in about["sections"]:
        p0, pum, F = field(s, r)
        P, Q = finer(F, 4, s["sections"]["jump_um"])
        P, um, tree = P.T, (p0[:, None] + Q * pum[:, None]).T, cKDTree(P.T)
        k = rng.choice(len(P), min(500, len(P)), replace=False)

        def section_point(p):
            """the point of the section nearest to a point of the template: the nearest of the fine points, then a step along the surface"""
            _, j = tree.query(p)
            y, x = np.clip(np.floor(Q[:, j]).astype(int), 0, np.array(F.shape[1:])[:, None] - 2)
            a, b = (F[:, y + 1, x] - F[:, y, x]).T, (F[:, y, x + 1] - F[:, y, x]).T
            d = p - P[j]
            aa, ab, bb, da, db = (a * a).sum(1), (a * b).sum(1), (b * b).sum(1), (d * a).sum(1), (d * b).sum(1)
            det = aa * bb - ab * ab
            return um[j] + np.clip(np.stack([(da * bb - db * ab) / det, (db * aa - da * ab) / det], 1), -0.5, 0.5) * pum
        u = np.clip(um[k] + rng.uniform(-10, 10, (len(k), 2)), um.min(0), um.max(0))
        at = ((u - p0) / pum).T
        T = np.stack([ndi.map_coordinates(c, at, order=1, mode="nearest") for c in F], 1)
        fine = np.isfinite(T).all(1)
        u, T = u[fine], T[fine]
        exact.append(np.linalg.norm(section_point(T) - u, axis=1))
        vox = np.floor((T - first) / step + 0.5).astype(int)
        own = W[tuple(vox.T)] == r["value"]
        right, n = right + own.sum(), n + len(own)
        mid = first + vox * step
        through.append(np.linalg.norm(section_point(mid) - u, axis=1)[own])
        back.append(np.linalg.norm(mid - T, axis=1)[own])
        for key, (w, f2, s2) in A.items():                                    # the labels of the section against the atlas at the same places
            q = store.get(f"{r['path']}/labels/{key}")
            if q is None:
                continue
            tr = store[r["path"]].attrs["ome"]["multiscales"][0]["datasets"][0]["coordinateTransformations"][0]["transformations"]
            ij = np.rint((u - tr[1]["translation"]) / tr[0]["scale"]).astype(int)
            l0 = np.asarray(q["0"][:])
            ij = np.minimum(ij, np.array(l0.shape) - 1)
            t = np.rint((T - f2) / s2).astype(int)
            here = l0[tuple(ij.T)]
            same[key][0] += int((here == w[tuple(t.T)]).sum())
            same[key][1] += len(here)
    show = lambda q: dict(over_100_um=round(float((q > 100).mean()), 4), median=round(float(np.median(q)), 1), p95=round(float(np.percentile(q, 95)), 1), max=round(float(q.max()), 1))
    res = dict(points=int(n), exact_um=show(np.concatenate(exact)), through_voxel_um=show(np.concatenate(through)), voxel_to_surface_um=show(np.concatenate(back)),
               right_section=round(float(right / n), 4), same_label={k: round(a / max(b, 1), 4) for k, (a, b) in same.items()},
               voxels=int((V > 0).sum()), named=bool(((V > 0) == (W > 0)).all()), sections_in_volume=len(np.unique(W)) - 1)
    print(json.dumps(res, indent=1))
    (Path(s["out"]) / f"{s['name']}_check.json").write_text(json.dumps(res, indent=1))


def pictures(s):
    """Each section flat, and the template at the same places, with the borders of the first atlas over both"""
    from PIL import Image, ImageDraw, ImageFont
    font = ImageFont.load_default(40)
    d = Path(s["out"]) / "pictures"
    d.mkdir(parents=True, exist_ok=True)
    v, f0, st = nifti(s["base"]["nifti"])
    a = s["base"]["labels"][0]
    w, _, _ = atlas_of(a)
    rows = {r["sample"]: r for r in json.loads((Path(s["pieces"]) / "sections.json").read_text())["sections"]}
    for sample in s["pictures"]:
        r = rows[sample]
        if s["image"]["value"] == "color":
            raise SystemExit("`pictures` draws gray volumes only")
        im, i0, ipx = image(s, r, r["zarr"])
        p0, pum, F = field(s, r)
        n = np.array(F.shape[1:]) * 4
        at = np.stack(np.meshgrid(*[(np.arange(m) + 0.5) / 4 - 0.5 for m in n], indexing="ij"))
        T = np.stack([ndi.map_coordinates(c, at, order=1, mode="nearest") for c in F])
        ok = np.isfinite(T).all(0)
        T = np.where(ok, T, -1e6)
        q = (T - f0[:, None, None]) / st[:, None, None]
        base_ = np.where(ok, ndi.map_coordinates(v.astype(np.float32), q, order=1), 0)
        lab = np.where(ok, ndi.map_coordinates(w, q, order=0), 0)
        sec = ndi.map_coordinates(im, (at * pum[:, None, None] + (p0 - i0)[:, None, None]) / ipx[:, None, None], order=1, mode="constant") * s["image"]["times"]
        edge = (lab != np.roll(lab, 1, 0)) | (lab != np.roll(lab, 1, 1))
        lo, hi = s["channel"]["window"]
        gray = [np.clip((sec - lo) / (hi - lo), 0, 1), np.clip(base_ / s["base"]["channel"]["window"][1], 0, 1)]
        both = []
        for x in gray:
            x = np.repeat((255 * x).astype(np.uint8)[..., None], 3, -1)
            x[edge & ok] = (255, 170, 0)
            both.append(x)
        img = Image.fromarray(np.concatenate([both[0], np.zeros((n[0], 12, 3), np.uint8), both[1]], 1))
        out = Image.new("RGB", (img.width, img.height + 130))
        out.paste(img, (0, 60))
        t, bar = ImageDraw.Draw(out), round(5000 / (pum[1] / 4))
        t.text((6, 8), f"{sample}: section" + ("  (order in question)" if r.get("warning") else ""), fill="white", font=font)
        t.text((n[1] + 18, 8), "template at the same places; lines: atlas " + a["key"], fill="white", font=font)
        for x in (10, n[1] + 22):
            t.rectangle([x, img.height + 92, x + bar, img.height + 104], fill="white")
            t.text((x + bar + 16, img.height + 72), "5 mm", fill="white", font=font)
        out.save(d / f"{s['name']}_{sample}.png")


if __name__ == "__main__":
    steps = dict(pieces=pieces, volume=volume, base=base, check=check, pictures=pictures)
    if len(sys.argv) != 4 or sys.argv[3] not in steps:
        raise SystemExit(__doc__)
    steps[sys.argv[3]](settings(sys.argv[1], sys.argv[2]))
