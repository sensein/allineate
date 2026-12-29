"""The part of each slab in the grid of the MRI, from its strips in the archive: strips at their corrected places, even brightness, cut at the two faces of the
slab and laid into the MRI. With --bend each slab is also bent within its plane. Missing images are not filled in: their places stay empty.

    python scripts/scenes/pieces.py inputs WORK --settings settings/000108.json --runs runs.json --decisions decisions.json
    python scripts/scenes/pieces.py pieces WORK [the same] [--slabs 33,34] [--part I/N] [--bend FOLDER]
    python scripts/scenes/pieces.py check WORK [the same]        # what changed in the archive since `inputs`; exit code 1 if anything did"""
import argparse
import hashlib
import sys
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402
import strips as ST  # noqa: E402

sys.path.insert(0, str(lib.ROOT / "src"))
from allineate import illumination as IL  # noqa: E402

RIM = 60.0             # um beyond the half distance between two sections: fills the voxels between two slabs that neither would claim
ODD = 0.2              # log: a seam this far from the usual brightness ratio means that one strip is dimmer as a whole


def estimate(strips, sp, force=False, faces=None):
    """The fit; with ``force`` also where it would make bright places. The depth part, which makes them, must not be used then."""
    keep, IL.MAX_CREATED = IL.MAX_CREATED, 2.0 if force else IL.MAX_CREATED
    try:
        return IL.estimate(strips, sp, odd=ODD, faces=faces)
    finally:
        IL.MAX_CREATED = keep


def faces_of(f):
    """the faces of a fitted slab as a function of absolute places, for another stain of the same slab"""
    o, sp = np.array(f.origin_um), f.spacing_um

    def at(y, x):
        top, bottom = f.surfaces(y - o[1], x - o[2])
        q = np.meshgrid((y - o[1]) / sp[1] - .5, (x - o[2]) / sp[2] - .5, indexing="ij")
        return top + o[0], bottom + o[0], ndi.map_coordinates(f.tissue.astype(float), q, order=0) > .5
    return at


def field(S, vols, faces=None, force=False):
    """Even illumination for the strips at their corrected places. ``faces``: field of another stain of this slab, whose faces are used."""
    f = estimate([IL.Strip(v, tuple(S.place[n])) for n, v in vols], S.true_size * ST.K, force, faces_of(faces) if faces else None)
    if force:
        f.rows_depth, f.depth = f.rows_depth * 0, f.depth * 0
    return f


def slab(inputs, key, cache):
    """Everything of one slab: {stain: dict(S, vols, field or error)}, and its place in the MRI."""
    stains, out = ST.slabs_of(inputs)[key], {}
    info = lib.TABLES["slabs"].get(key[0], {"stains": {}})
    for st in stains:
        S = ST.Strips(inputs, key, st, cache)
        e = info["stains"].get(st)
        o = out[st] = dict(S=S)
        if e is None or "left_out" in e and not ST.decided("bring_back", key, st):
            o["error"] = (e or {}).get("left_out", "no usable image")
            continue
        off = ST.decided("leave_out_strips", key, st)
        if off:
            S.order = [n for n in S.order if n not in off["strips"]]
        o["vols"] = S.load()
        if not o["vols"]:
            o["error"] = "no image data in the archive"
    use = [st for st in out if "error" not in out[st]]
    for st in sorted(use, key=lambda st: ST.decided("faces_from", key, st) is not None):
        o, d = out[st], ST.decided("faces_from", key, st)
        try:
            o["field"] = field(o["S"], o["vols"], out.get(d["from"], {}).get("field") if d else None)
            if d:
                o["faces_from"] = d["from"]
        except ValueError as e:
            o["why"] = " ".join(str(e).split())
    for st in [st for st in use if "why" in out[st]]:
        o, good = out[st], [t for t in lib.STAINS if "field" in out.get(t, {}) and "not_even" not in out[t] and "faces_from" not in out[t]]
        tries = [(t, False) for t in good] + [(good[0] if good else None, True)] if "bright places" in o["why"] else []
        for t, force in tries:                              # the faces of a stain that shows them; if that fails too, no correction for depth
            try:
                o["field"] = field(o["S"], o["vols"], out[t]["field"] if t else None, force)
            except ValueError as e:
                o["again"] = " ".join(str(e).split())
                continue
            o["faces_from"] = t
            if force:
                o["not_even"] = f"depth not corrected, because {o['why']}; faces of the slab from {t or 'this stain'}"
            break
        else:
            o["error"] = "no even illumination: " + o.get("again", o["why"])
    M, by = ST.slab_to_mri(key, {st: o["S"] for st, o in out.items()})
    return out, ST.moved(key, M), by


class Bend:
    """the smooth bend of a slab: um in the MRI (x, y, z), added after the matrix, on a coarse grid of the slab; the same at all depths. Its part across the
    slab is taken out, so that neighbors do not overlap more. The file is an OME-Zarr <...>ses-<session>_sample-<sample>_desc-bend_SPIM.ome.zarr"""

    def __init__(self, folder, key):
        import zarr
        f = list(Path(folder).glob(f"*ses-{key[1]}_sample-{key[0]}_desc-bend_SPIM.ome.zarr"))
        if len(f) != 1:
            sys.exit(f"{len(f)} bends for slab {key[0]}, session {key[1]}, in {folder}; one is needed")
        t = lib.read(f[0] / "zarr.json")["attributes"]["ome"]["multiscales"][0]["datasets"][0]["coordinateTransformations"][0]["transformations"]
        self.scale, self.start = t[0]["scale"], t[1]["translation"]
        b, n = np.nan_to_num(np.asarray(zarr.open_array(f[0] / "0", mode="r")[:], float)), lib.plane(key[0])[0]
        self.b = b - n[:, None, None] * np.tensordot(n, b, 1)

    def at(self, u):
        """the bend at places in the slab (x, y; um)"""
        q = [(u[:, 1] - self.start[1]) / self.scale[1], (u[:, 0] - self.start[2]) / self.scale[2]]
        return np.stack([ndi.map_coordinates(b, q, order=1, mode="nearest") for b in self.b], -1)

    def back(self, e, to_slab):
        """how far each point e of the MRI was bent, found by repeating d = bend(place in the slab of e - d)"""
        d = self.at(to_slab(e))
        for it in range(40):
            new = self.at(to_slab(e - d))
            far = np.abs(new - d).max() if len(d) else 0
            d = new if it < 15 else (new + d) / 2
            if far < 1:
                break
        return d


def missing_share(o, mos):
    """share of images missing, where no other strip shows the place; None if the stain lost none"""
    S, sp = o["S"], np.array(o["field"].spacing_um)
    if not S.runs:
        return None
    gone, org = np.zeros(mos.shape, np.float32), np.array([S.place[n] for n, _ in o["vols"]])
    off = np.round((org - org.min(0)) / sp).astype(int)
    for i, (n, v) in enumerate(o["vols"]):
        if n in S.runs:
            lost = np.broadcast_to(ST.holes(S, n, v)[:, None], v.shape)
            sl = tuple(slice(a, a + m) for a, m in zip(off[i], v.shape))
            gone[sl] = np.maximum(gone[sl], lost & (mos[sl] <= 0))
    return gone


def cut(o, M, sample, bend=None):
    """voxel numbers in the grid of the MRI, values (1000 is the typical tissue of the slab, 1 the least), is it the rim, voxels whose images are missing"""
    f, S, sp = o["field"], o["S"], np.array(o["field"].spacing_um)
    mos = IL.stitch([f.apply(i, v, sp) for i, (_, v) in enumerate(o["vols"])], [S.place[n] for n, _ in o["vols"]], sp)
    gone, tissue = missing_share(o, mos), f.tissue.astype(np.float32)
    o0, (H, W), b, signal = np.array(f.origin_um), f.tissue.shape, f.background, f.record["signal"]
    n, p = lib.plane(sample)
    mid = float(np.median(((f.top_um + f.bottom_um) / 2)[f.tissue])) + o0[0]
    big = np.abs(bend.b).max((1, 2)) if bend else np.zeros(3)
    c = np.array([[x, y, mid + dz] for x in (o0[2], o0[2] + W * sp[2]) for y in (o0[1], o0[1] + H * sp[1]) for dz in (-3000, 3000)]) @ M[:, :3].T + M[:, 3]
    lo = np.maximum(np.floor(((c.min(0) - big)[::-1] - lib.ORIGIN) / lib.STEP).astype(int), 0)
    hi = np.minimum(np.ceil(((c.max(0) + big)[::-1] - lib.ORIGIN) / lib.STEP).astype(int) + 1, lib.GRID)
    Mi, idx, val, rim, lost = np.linalg.inv(M[:, :3]), [], [], [], []

    def to_slab(q):                                                             # place in the slab of the nearest point of its middle, um
        return (q - ((q - p) @ n)[:, None] * n - M[:, 3]) @ Mi.T
    for z in range(lo[0], hi[0]):
        y, x = np.mgrid[lo[1]:hi[1], lo[2]:hi[2]]
        e = np.stack([lib.ORIGIN[2] + x * lib.STEP, lib.ORIGIN[1] + y * lib.STEP, np.full(x.shape, lib.ORIGIN[0] + z * lib.STEP)], -1)
        k = np.abs((e - p) @ n) <= ST.SPACING / 2 + RIM + (1e-3 if bend else 0)
        if not k.any():
            continue
        e, y, x = e[k], y[k], x[k]
        if bend:
            e = e - bend.back(e, to_slab)
        off, u = (e - p) @ n, to_slab(e)
        iy, ix = (u[:, 1] - o0[1]) / sp[1] - .5, (u[:, 0] - o0[2]) / sp[2] - .5
        ok = (iy > 0) & (iy < H - 1) & (ix > 0) & (ix < W - 1)
        r = np.clip(.5 - off / ST.SPACING, .04, .96)                            # 0 at the first face, 1 at the second; z runs from back to front
        top, bot = (ndi.map_coordinates(g, [iy, ix], order=1) for g in (f.top_um, f.bottom_um))
        q = [(top + r * (bot - top)) / sp[0] - .5, iy, ix]
        v, t = ndi.map_coordinates(mos, q, order=1), ndi.map_coordinates(tissue, [iy, ix], order=1) > .5
        if gone is not None:
            miss = ndi.map_coordinates(gone, q, order=1)
            v = np.where(miss < .5, v / np.maximum(1 - miss, .5), 0)            # the mean of the images that are there; nothing where most are missing
            m = ok & (miss >= .5) & t
            lost.append(np.ravel_multi_index((np.full(m.sum(), z), y[m], x[m]), lib.GRID))
        g = np.where(ok & (v > 0), np.clip((v - b) / signal, 0, 60) * 1000, 0)
        td = ok & (v > 0) & t
        g = np.where(td, np.maximum(g, 1), g)
        w = td | (g > 120)
        idx.append(np.ravel_multi_index((np.full(w.sum(), z), y[w], x[w]), lib.GRID))
        val.append(g[w].astype(np.uint16))
        rim.append(np.abs(off[w]) > ST.SPACING / 2)
    none = np.zeros(0, np.int64)
    return (*map(np.concatenate, (idx, val, rim)), np.concatenate(lost) if lost else none) if idx else (none, np.zeros(0, np.uint16), np.zeros(0, bool), none)


def piece(inputs, key, cache, out, bends=None):
    """One .npz for each stain of a slab (i, v, rim, missing), and what was found about it"""
    for f in out.glob(f"{key[0]}_{key[1]}_*.npz"):                              # a stain that is left out now must not stay from an earlier run
        f.unlink()
    stains, M, by = slab(inputs, key, cache)
    bend = Bend(bends, key) if bends and M is not None else None
    rec = dict(sample=key[0], session=key[1], matrix=None if M is None else M.tolist(), first_fit_moved_um=by, bent=bool(bend), stains={})
    for st, o in stains.items():
        r = rec["stains"][st] = {}
        if "field" in o:
            q = o["field"].record
            r.update(strips=[n for n, _ in o["vols"]], thickness_um=q["thickness_um"], signal=q["signal"], background=o["field"].background,
                     warnings=q["warnings"], places_measured=o["S"].measured, odd_seams=q["odd_seams"], **{k: o[k] for k in ("not_even", "faces_from") if k in o})
        if "error" in o or M is None:
            r["left_out"] = o.get("error", "its place in the MRI is not known")
            continue
        i, v, rim, lost = cut(o, M, key[0], bend)
        np.savez(out / f"{key[0]}_{key[1]}_{st}.npz", i=i, v=v, rim=rim, missing=lost)
        r["mm3"] = round(int((~rim).sum()) * (lib.STEP / 1000) ** 3)
    lib.write(out / f"{key[0]}_{key[1]}.json", rec)
    return rec


def wanted(inputs, samples=None):
    """[(sample, session)] of the slabs in question that have a place in the brain"""
    s, pick = lib.TABLES["slabs"], set(samples.split(",")) if samples else None
    keys = [k for k in ST.slabs_of(inputs) if s.get(k[0], {}).get("shown") and (pick is None or k[0] in pick) and any(e.get("session", s[k[0]]["session"]) == k[1] for e in s[k[0]]["stains"].values())]
    return sorted(keys, key=lib.order)


def drop_old(inputs, out):
    """removes the pieces of slabs that are not in question any more, for example because they are held out now"""
    keep = {f"{k[0]}_{k[1]}" for k in wanted(inputs)}
    for f in [q for q in out.iterdir() if q.suffix in (".npz", ".json") and not any(q.name.startswith((k + "_", k + ".")) for k in keep)] if keep else []:
        f.unlink(missing_ok=True)
        print("removed, its slab is not used any more:", f.name)


def changes(old, new):
    """what changed in the archive: {kind: paths}, and {slab: strips} to make again"""
    kinds = dict(new=[p for p in new if p not in old], gone=[p for p in old if p not in new],
                 changed=[p for p in new if p in old and (new[p]["checksum"] != old[p]["checksum"] or new[p]["zarr"] != old[p]["zarr"])])
    again = {}
    for kind, paths in kinds.items():
        for m in filter(None, map(ST.NAME.match, paths)):
            if not lib.held(m[2]):
                again.setdefault(f"{m[2]} {m[1]}", []).append(f"{m[3]} strip {m[5]}: {kind}")
    return kinds, again


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("step", choices=["inputs", "pieces", "check"])
    p.add_argument("work", type=Path)
    p.add_argument("--settings", type=Path, required=True)
    p.add_argument("--runs", type=Path, help="table of missing images")
    p.add_argument("--decisions", type=Path, help="table of what was decided by looking")
    p.add_argument("--slabs", help="only these samples, with commas")
    p.add_argument("--part", default="0/1")
    p.add_argument("--bend", type=Path, help="folder with the bend of each slab")
    a = p.parse_args()
    ST.use(a.settings, runs=a.runs, decisions=a.decisions)
    f = a.work / "inputs.json"
    if a.step == "inputs":
        return lib.write(f, ST.list_inputs(), indent=0)
    inputs = lib.read(f)
    if a.step == "check":
        kinds, again = changes(inputs, ST.list_inputs())
        lib.write(a.work / "check.json", dict(files=kinds, make_again=again), indent=1)
        print({k: len(v) for k, v in kinds.items()}, "slabs to make again:", sorted(again))
        sys.exit(1 if any(kinds.values()) else 0)
    out = a.work / "pieces"
    out.mkdir(parents=True, exist_ok=True)
    files = [*sorted(Path(__file__).parent.glob("*.py")), lib.ROOT / "src/allineate/illumination.py", a.settings, *filter(None, (a.runs, a.decisions))]
    code = {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in files}
    drop_old(inputs, out)
    i, n = map(int, a.part.split("/"))
    for key in wanted(inputs, a.slabs)[i::n]:
        stamp = out / f"{key[0]}_{key[1]}.from.json"
        now = dict(files={p: inputs[p]["checksum"] for st in ST.slabs_of(inputs)[key].values() for p in st.values()}, code=code, bend=str(a.bend and a.bend.name))
        if stamp.exists() and lib.read(stamp) == now:                           # made before from the same files with the same code
            continue
        r = piece(inputs, key, a.work / "cache", out, a.bend)
        lib.write(stamp, now)
        print(*key, {st: e.get("left_out") or f"{e['mm3']} mm3, {e['thickness_um'] / 1000:.2f} mm thick" for st, e in r["stains"].items()}, flush=True)


if __name__ == "__main__":
    main()
