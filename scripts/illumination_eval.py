"""Compare ways to even out a stitched slab of DANDI:000108 and measure what they do to real structure (issue #233).

    python scripts/illumination_eval.py --cache DIR --out DIR sub-MITU01:128:YO [...]

Reads one level of all strips of an acquisition over HTTP (cached as npz) and writes one JSON per slab plus figures.
Held-out tissue (sensein/anyzoom snapshot-bank/v1/splits.json) is refused. See docs/models/ILLUMINATION.md."""
from __future__ import annotations

import argparse
import json
import os
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from scipy import ndimage as ndi

from allineate import illumination as IL
from allineate import strip_meta
from allineate.levelsets import normalize as N

HELD = re.compile(r"SChmi53|sub-MITU01_.*_sample-(155|156|157)(_|R)")
API = "https://api.dandiarchive.org/api/dandisets/000108/versions/draft/assets/?page_size=1000&path="
STORE = os.environ.get("DANDI_ZARR", "https://dandiarchive.s3.amazonaws.com/zarr/")      # or a local copy


def group(ident):
    import zarr
    url = STORE.rstrip("/") + "/" + ident
    return zarr.open_group(zarr.storage.FsspecStore.from_url(url + "/", read_only=True) if "://" in url else url, mode="r")


def asset_list(cache, sub):
    lf = os.path.join(cache, f"assets_{sub}.json")
    if not os.path.exists(lf):
        os.makedirs(cache, exist_ok=True)
        rows, url = [], API + sub + "/"
        while url:
            d = json.load(urllib.request.urlopen(url))
            rows, url = rows + d["results"], d["next"]
        with open(f"{lf}.{os.getpid()}", "w") as h:
            json.dump(rows, h)
        os.replace(h.name, lf)
    with open(lf) as h:
        return json.load(h)


def find(cache, sub, sample, stain, session=None, run="1", corr=False):
    """The strips of one acquisition. A sample can be imaged with the same stain in more than one session: those are
    different acquisitions, so the session must be named then."""
    end = "_SPIM_illum_corr.ome.zarr" if corr else "_SPIM.ome.zarr"
    rows = [r for r in asset_list(cache, sub) if f"_sample-{sample}_stain-{stain}_run-{run}_" in r["path"]
            and r["path"].endswith(end) and (session is None or f"_ses-{session}_" in r["path"])]
    if not rows or any(HELD.search(r["path"]) for r in rows):
        raise SystemExit(f"{sub} {sample} {stain}: not in the dataset, or held out")
    ses = sorted({re.search("_ses-([^_]+)", r["path"])[1] for r in rows})
    if len(ses) > 1:
        raise SystemExit(f"{sub} {sample} {stain}: name one of the sessions {' '.join(ses)}")
    return rows, ses[0]


def transforms(g, level):
    """Path, voxel size, and place of a level as the image stated them: the page compares them with a field (packages/core/src/illumination.ts),
    and does so before the correction that a file can carry."""
    m = strip_meta.describe(dict(g.attrs))
    at, was = m.levels[level], m.stated
    return m.paths[level], (at and [a / b * c for a, b, c in zip(at.scale, m.levels[0].scale, was.scale)]), (was and list(was.translation))


def voxel_of_siblings(cache, sub, sample, level):
    """Voxel size at ``level`` from other stains of the same sample; an error when they disagree or have none."""
    found = set()
    for r in asset_list(cache, sub):
        if f"_sample-{sample}_" in r["path"] and r["path"].endswith("_chunk-1_SPIM.ome.zarr"):
            try:
                v = transforms(group(r["zarr"]), level)[1]
            except Exception:
                continue
            if v is not None and max(v) > 1.0 * 2 ** level:
                found.add(tuple(round(float(q), 3) for q in v))
    if len(found) != 1:
        raise ValueError(f"the voxel size is missing and the other stains of sample {sample} give {sorted(found) or 'none'}")
    return found.pop()


def load(cache, sub, sample, stain, level=5, run="1", corr=False, session=None, layer=0):
    """Strips of one acquisition: list of dict(chunk, vol, scale, tr, asset, note), sorted along y, with the positions
    checked and repaired; ``note`` says what was changed. ``layer``: which one, for slabs imaged in two."""
    rows, session = find(cache, sub, sample, stain, session, run, corr)
    tag = f"{sub}_ses-{session}_{sample}_{stain}_{run}_L{level}" + ("_corr" if corr else "")
    f = os.path.join(cache, tag + ".npz")
    if not os.path.exists(f):
        def one(r):
            try:                                                         # some strips have no data in the archive
                g = group(r["zarr"])
                path, scale, tr = transforms(g, level)
                v = np.asarray(g[path][...])
            except Exception as e:
                print("no data:", r["path"], type(e).__name__)
                return None
            if not v.any():                                              # absent chunks read as zeros without an error
                print("no data:", r["path"], "all zero")
                return None
            if tr is None:
                raise ValueError(f"no strip positions in {r['path']}")
            return dict(chunk=re.search("_chunk-([^_]+)", r["path"])[1], vol=v.reshape(v.shape[-3:]),
                        scale=scale or [2.0 ** level] * 3, tr=tr, asset=r["asset_id"])
        with ThreadPoolExecutor(8) as ex:
            S = sorted((s for s in ex.map(one, rows) if s), key=lambda s: s["tr"][1])
        if not S:
            raise ValueError("no strip with data")
        np.savez_compressed(f, **{k: [s[k] for s in S] for k in ("chunk", "scale", "tr", "asset")},
                            **{f"v{i}": s["vol"] for i, s in enumerate(S)})
    d = np.load(f)
    k, notes, chunk = 2 ** level, [], [str(c) for c in d["chunk"]]
    scale = np.array(d["scale"], float)
    lost = np.isclose(scale, k).all(1)                                       # stored as 1 um
    if lost.all():
        scale[:] = voxel_of_siblings(cache, sub, sample, level)
        notes.append("voxel size from another stain")
    elif lost.any():
        scale[lost] = np.median(scale[~lost], 0)
        notes.append("voxel size from the other strips: chunks " + " ".join(c for c, q in zip(chunk, lost) if q))
    size = np.array([d[f"v{i}"].shape for i in range(len(chunk))]) * scale
    tr, note = IL.check_origins(d["tr"], scale[0] / k, d["v0"].shape[1] * k, nominal_reversed=sub == "sub-U01hm15x")
    if note == "implausible":
        raise ValueError("strip positions implausible")
    if note != "as stored":
        notes.append("positions in " + note)
    tr, changed = IL.repair_z(tr)
    if changed:
        notes.append("z repaired: chunks " + " ".join(chunk[i] for i in changed))
    layers = IL.split_layers(tr, size[0, 1], size[0, 0])
    if len(layers) > 1:
        notes.append(f"layer {layer + 1} of {len(layers)}")
    ids = layers[layer]
    keep = [ids[i] for i in IL.drop_repeats(tr[ids], size[0, 1])]
    if len(keep) < len(ids):
        notes.append("repeated strips dropped: chunks " + " ".join(chunk[i] for i in ids if i not in keep))
    if notes:
        print(tag, "; ".join(notes))
    return [dict(chunk=chunk[i], vol=d[f"v{i}"], scale=scale[i], tr=tr[i], asset=str(d["asset"][i]),
                 note="; ".join(notes) or "as stored", session=session) for i in keep]


def open_strip(cache, sub, sample, stain, chunk, session=None, run="1"):
    """The zarr group of one strip."""
    r = [r for r in find(cache, sub, sample, stain, session, run)[0] if f"_chunk-{chunk}_" in r["path"]]
    return group(r[0]["zarr"])


def fine_places(S, fld, n=8, width_um=4000.0):
    """Where to read thin crops for ``illumination.refine_rows``: up to ``n`` places (strip, middle column of level 5,
    middle of the slab's depth in um from the strip's first voxel edge) where the full width of a strip is tissue, spread
    over the strips."""
    sp5 = np.asarray(S[0]["scale"])
    ny = S[0]["vol"].shape[1]
    w = int(round(width_um / sp5[2]))
    cand = []
    for i, s in enumerate(S):
        if s["vol"].shape[2] <= 2 * w:
            continue
        o = np.round((np.asarray(s["tr"]) - fld.origin_um) / sp5).astype(int)
        full = fld.tissue[o[1]:o[1] + ny, o[2]:o[2] + s["vol"].shape[2]].mean(0)
        run_ = ndi.uniform_filter1d(full, w)
        for _ in range(2):
            x = int(run_[w // 2:-w // 2].argmax()) + w // 2
            cand.append((run_[x], i, x))
            run_[max(0, x - 2 * w):x + 2 * w] = 0
    out = []
    for score, i, x in sorted(cand, reverse=True)[:n]:
        if score < 0.9:
            continue
        o = np.asarray(S[i]["tr"]) - fld.origin_um
        T, E = fld.surfaces((np.arange(ny) + 0.5) * sp5[1] + o[1], (np.arange(x - w // 2, x + w // 2) + 0.5) * sp5[2] + o[2])
        out.append((i, x, float(np.median(T + E) / 2 - o[0])))
    return out


def fine_crops(cache, S, fld, sub, sample, stain, level=2, n=8, width_um=4000.0, planes=6):
    """Thin crops at ``fine_places``, read from the archive."""
    sp5 = np.asarray(S[0]["scale"])
    w = int(round(width_um / sp5[2]))
    crops, where = [], []
    k = 2 ** (5 - level)
    for i, x, mid in fine_places(S, fld, n, width_um):
        s = S[i]
        z = int(mid / sp5[0] * k)
        g = open_strip(cache, sub, sample, stain, s["chunk"], s["session"])
        a = g[str(level)]
        crops.append(np.asarray(a[..., z - planes // 2:z + planes // 2, :, (x - w // 2) * k:(x + w // 2) * k])
                     .reshape(planes, -1, 2 * (w // 2) * k))
        where.append((i, z - planes // 2, (x - w // 2) * k))
    return crops, where


# ------------------------------------------------------------------------------------------------------------ methods


def strips_of(S, vols=None):
    return [IL.Strip(s["vol"] if vols is None else v, tuple(s["tr"])) for s, v in zip(S, vols or [None] * len(S))]


def with_model(fld, S, vols=None):
    return [fld.apply(i, s["vol"] if vols is None else vols[i], s["scale"]) for i, s in enumerate(S)]


def flat(fld, **kw):
    """The same field with parts switched off or replaced."""
    import copy
    f = copy.deepcopy(fld)
    for k, v in kw.items():
        setattr(f, k, v)
    return f


def overlap_only(fld, S):
    """One gain per strip from the overlaps, nothing else (a global least-squares solve)."""
    A, y = [], []
    n = len(S)
    sh = sheets(fld, S)
    off = np.round((np.array([s["tr"] for s in S]) - np.min([s["tr"] for s in S], 0)) / S[0]["scale"]).astype(int)
    for i, _, _, m in IL._overlaps(sh, off):
        r = np.zeros(n)
        r[i + 1], r[i] = 1, -1
        A.append(r)
        y.append(m)
    a = np.linalg.lstsq(np.vstack([*A, 0.05 * np.eye(n)]), np.r_[y, np.zeros(n)], rcond=None)[0]
    z = np.zeros_like(fld.rows)
    return flat(fld, strip_log=a, rows=z, rows_depth=z, depth=np.zeros_like(fld.depth), log_reference=0.0)


def sheets(fld, S, vols=None):
    out = []
    for i, s in enumerate(S):
        o = np.asarray(s["tr"]) - np.asarray(fld.origin_um)
        v = s["vol"] if vols is None else vols[i]
        y, x = ((np.arange(m) + 0.5) * p + q for m, p, q in zip(v.shape[1:], s["scale"][1:], o[1:]))
        T, E = fld.surfaces(y, x)
        F = IL._flatten(v, fld.background, T, E, o[0], s["scale"][0])
        a, b = np.round(o[1:] / s["scale"][1:]).astype(int)
        t = ndi.binary_erosion(fld.tissue, np.ones((3, 3)))[a:a + v.shape[1], b:b + v.shape[2]]
        F[:, ~t] = np.nan
        out.append(F)
    return out


def shared_mean(fld, S):
    """A shared flat field as in BaSiC / CIDRE, reduced to the rows: the typical log counts of every row over all
    strips, with no use of the overlaps or of neighbouring rows."""
    sh = sheets(fld, S)
    big = max(np.isfinite(f).sum() for f in sh)
    F = [f[4:8] - np.nanmedian(f[4:8]) for f in sh if np.isfinite(f[4:8]).sum() > 0.1 * big]
    p = np.nanmedian(np.concatenate([f.transpose(1, 0, 2).reshape(f.shape[1], -1) for f in F], 1), 1)
    z = np.zeros_like(fld.rows)
    return flat(fld, strip_log=np.zeros(len(S)), rows=p - p.mean(), rows_depth=z, depth=np.zeros_like(fld.depth),
                log_reference=0.0)


def current_option(S):
    """What the app and ``data.StreamedSlab`` do now: the smooth difference in an overlap is taken off the later strip
    with a taper inside the overlap. Works on whole strips here."""
    sp = np.asarray(S[0]["scale"])
    out = [S[0]["vol"].astype(np.float32)]
    for A, B in zip(S[:-1], S[1:]):
        d = np.round((np.asarray(B["tr"]) - A["tr"]) / sp).astype(int)
        n = A["vol"].shape[1] - d[1]
        v = B["vol"].astype(np.float32)
        if n >= 2:
            a = np.zeros((v.shape[0], n, max(v.shape[2], A["vol"].shape[2])), np.float32)
            a[:, :, :A["vol"].shape[2]] = np.log1p(A["vol"][:, d[1]:].astype(np.float32))
            a = ndi.shift(a, (-d[0], 0, -d[2]), order=0)[:, :, :v.shape[2]]
            b = np.log1p(v[:, :n])
            m = ((a > np.log(51)) & (b > np.log(51))).astype(float)
            sg = (max(1.0, n / 6), 12.0 * 2)
            num, den = (ndi.gaussian_filter(q.sum(0), sg, mode="nearest") for q in ((b - a) * m, m))
            D = np.where(den > 2, num / np.maximum(den, 1e-6), 0)
            t = np.clip((np.arange(n) + 0.5) / n, 0, 1)
            v[:, :n] = np.expm1(np.maximum(b - (D * (1 - t * t * (3 - 2 * t))[:, None])[None], 0))
        out.append(v)
    return out


def smooth_bias(img, mask, b, sp, sigma_um=8000.0):
    """A slow class-aware field on top of a corrected center surface (levelsets.normalize.bias_field), as a gain map."""
    l = np.where(mask, np.log(np.maximum(img - b, 1.0)), np.nan)[None]
    f, _ = N.bias_field(np.nan_to_num(l), mask[None], (1000.0, sp[1], sp[2]), sigma_um=sigma_um)
    return f[0]


# ------------------------------------------------------------------------------------------------------------ metrics


def center(fld, S, vols, depth=0.5):
    m = IL.stitch(vols, [s["tr"] for s in S], S[0]["scale"])
    return IL.sheet(m, fld, S[0]["scale"], depth)


def rows_profile(img, mask, b):
    """Log profile along y from the median steps between rows, over columns inside ``mask``."""
    l = np.where(mask & (img > b + 2), np.log(np.maximum(img - b, 1e-3)), np.nan)
    d = l[1:] - l[:-1]
    n = np.isfinite(d).sum(1)
    st = np.where(n > 60, IL._nanmedian(d, 1), np.nan)
    return np.r_[0, np.cumsum(np.nan_to_num(st))], np.r_[False, np.isfinite(st)]


def measure(fld, S, vols):
    """Numbers on the center surface and through the depth."""
    sp = np.asarray(S[0]["scale"])
    mask = ndi.binary_erosion(fld.tissue, np.ones((5, 5)))
    img = center(fld, S, vols)
    c, ok = rows_profile(img, mask, fld.background)
    r = np.arange(len(c))
    fine = c - ndi.gaussian_filter1d(c, 700 / sp[1])                    # lines along x, finer than about 2 mm
    # pattern that repeats from strip to strip
    ny = S[0]["vol"].shape[1]
    off = [int(round((s["tr"][1] - S[0]["tr"][1]) / sp[1])) for s in S]
    step = off[1] - off[0]
    slow = c - ndi.uniform_filter1d(c, step)
    acc = [slow[o:o + step] for o in off[1:-2] if ok[o:o + step].all()]
    tile = np.median(acc, 0) if len(acc) > 1 else np.full(step, np.nan)
    sh = sheets(fld, S, vols)
    offs = np.round((np.array([s["tr"] for s in S]) - np.min([s["tr"] for s in S], 0)) / sp).astype(int)
    pairs = [m for _, u, v, m in IL._overlaps(sh, offs) if u >= 1 and v < ny - 1]
    per = {}
    for i, u, v, m in IL._overlaps(sh, offs):
        if u >= 1 and v < ny - 1:
            per.setdefault(i, []).append(m)
    F = np.concatenate([f.reshape(f.shape[0], -1)[:, ::3] for f in sh], 1)
    dep = IL._nanmedian(F - IL._nanmedian(F[4:8], 0)[None], 1)
    return dict(lines_pct=100 * float(fine[ok & (r > 3)].std()), strip_pattern_pct=100 * float(np.nanstd(tile)),
                strip_pattern_range_pct=100 * float(np.ptp(tile)) if np.isfinite(tile).all() else None,
                overlap_abs_pct=100 * float(np.median(np.abs(pairs))),
                overlap_by_seam={int(k): 100 * float(np.median(np.abs(v))) for k, v in per.items()},
                depth_range_pct=100 * float(np.ptp(dep[2:10])))


def tissue_contrast(img, mask, b):
    """Local contrast on the scale of cortex, layers and vessels: the spread of log counts about their 1.5 mm mean
    along x only, where neither strips nor lines enter."""
    l = np.where(mask & (img > b + 2), np.log(np.maximum(img - b, 1e-3)), np.nan)
    w = np.isfinite(l).astype(float)
    s = np.where(w > 0, l, 0)
    m = ndi.gaussian_filter1d(s, 18, axis=1) / np.maximum(ndi.gaussian_filter1d(w, 18, axis=1), 1e-3)
    d = (l - m)[mask & np.isfinite(l)]
    return d - np.median(d)


def injections(shape, sp, seed=0):
    """Known multiplicative structure (log) on the slab grid (y, x), as in tissue: blobs, slopes, a region with a sharp
    border, and long bands parallel to the strips (the hardest case for any row profile)."""
    y, x = np.meshgrid(np.arange(shape[0]) * sp[1] / 1000, np.arange(shape[1]) * sp[2] / 1000, indexing="ij")
    H, W = y.max(), x.max()
    g = lambda cy, cx, s: np.exp(-((y - cy) ** 2 + (x - cx) ** 2) / (2 * s * s))
    return {
        "blob, 4 mm": 0.2 * g(0.45 * H, 0.35 * W, 4) - 0.2 * g(0.6 * H, 0.65 * W, 4),
        "slope along x": 0.3 * (x / W - 0.5),
        "slope along y": 0.3 * (y / H - 0.5),
        "region with a sharp border": 0.15 * ((np.abs(y - 0.5 * H) < 7) & (np.abs(x - 0.5 * W) < 12)),
        "one band along x, 1 mm": 0.15 * np.exp(-((y - 0.47 * H) ** 2) / (2 * 0.5 ** 2)),
        "bands along x, 5 mm apart": 0.1 * np.sin(2 * np.pi * y / 5.0),
    }


def survival(S, fld):
    """How much of each injected structure is left after estimating and correcting anew: slope of the regression of
    the change in the corrected image on the injected structure, over the tissue of the center surface."""
    sp = np.asarray(S[0]["scale"])
    o = np.round((np.array([s["tr"] for s in S]) - np.array(fld.origin_um)) / sp).astype(int)
    base = center(fld, S, with_model(fld, S))
    mask = ndi.binary_erosion(fld.tissue, np.ones((5, 5)))
    out = {}
    b0 = smooth_bias(base, mask, fld.background, sp)
    for name, j in injections(fld.tissue.shape, sp).items():
        vols = []
        for s, q in zip(S, o):
            f = np.exp(j[q[1]:q[1] + s["vol"].shape[1], q[2]:q[2] + s["vol"].shape[2]])[None]
            v = s["vol"].astype(np.float32)
            vols.append(np.where(v > 0, np.maximum((v - fld.background) * f + fld.background, 0.5), 0))
        F2 = IL.estimate(strips_of(S, vols), sp)
        img = center(F2, S, with_model(F2, S, vols))
        ok = mask & (img > fld.background + 5) & (base > fld.background + 5)
        if j[ok].std() < 0.01:                                           # the slab is too small to hold this one
            out[name] = dict(survival=None, survival_with_smooth_bias=None)
            continue
        d = np.log((img[ok] - F2.background) / (base[ok] - fld.background))
        t = j[ok] - j[ok].mean()
        k = float((d * t).sum() / (t * t).sum())
        e = d - (smooth_bias(img, mask, F2.background, sp) - b0)[ok]
        out[name] = dict(survival=k, survival_with_smooth_bias=float((e * t).sum() / (t * t).sum()),
                         error_pct=100 * float(np.std(d - d.mean() - t)), injected_sd_pct=100 * float(t.std()))
    # a gradient through the depth that the whole slab shares, as a stain that did not reach the middle would give
    vols = []
    for s in S:
        n, r = s["vol"].shape, np.asarray(s["tr"]) - fld.origin_um
        y, x = ((np.arange(m) + 0.5) * p + q for m, p, q in zip(n[1:], sp[1:], r[1:]))
        T, E = fld.surfaces(y, x)
        f = np.clip((((np.arange(n[0]) + 0.5) * sp[0] + r[0])[:, None, None] - T) / (E - T), 0, 1)
        v = s["vol"].astype(np.float32)
        vols.append(np.where(v > 0, np.maximum((v - fld.background) * np.exp(0.3 * (f - 0.5)) + fld.background, 0.5), 0))
    F2 = IL.estimate(strips_of(S, vols), sp)
    c0, c1 = with_model(fld, S), with_model(F2, S, vols)
    d = [np.log((center(F2, S, c1, q)[mask] - F2.background).clip(1) / (center(fld, S, c0, q)[mask] - fld.background).clip(1))
         for q in (0.25, 0.75)]
    out["gradient through the depth, 30 %"] = dict(survival=float(np.median(d[1] - d[0]) / 0.15),
                                                   survival_with_smooth_bias=None)
    return out


def evaluate(S, inject=True):
    sp = S[0]["scale"]
    fld = IL.estimate(strips_of(S), sp)
    x = np.arange(fld.tissue.shape[1]) * sp[2] // 5000 % 2 == 0           # alternate 5 mm blocks along the strips
    half = IL.estimate(strips_of(S), sp, use_x=x)
    M = {"raw": [s["vol"].astype(np.float32) for s in S], "current option": current_option(S)}
    M["gain per strip"] = with_model(overlap_only(fld, S), S)
    M["mean flat field"] = with_model(shared_mean(fld, S), S)
    z = np.zeros_like(fld.depth)
    M["row profile + overlaps, no depth"] = with_model(flat(fld, depth=z, rows_depth=z[:0].sum() + 0 * fld.rows_depth), S)
    M["full model"] = with_model(fld, S)
    res = {k: measure(fld, S, v) for k, v in M.items()}
    for k, v in (("raw", M["raw"]), ("full model", with_model(half, S))):  # overlaps in the blocks that were left out
        res[k]["overlap_abs_heldout_x_pct"] = measure(flat(fld, tissue=fld.tissue & ~x[None]), S, v)["overlap_abs_pct"]
    mask = ndi.binary_erosion(fld.tissue, np.ones((5, 5)))
    c0, c1 = (tissue_contrast(center(fld, S, M[k]), mask, fld.background) for k in ("raw", "full model"))
    n = min(len(c0), len(c1))
    res["structure"] = dict(contrast_ratio=float((np.percentile(c1, 90) - np.percentile(c1, 10))
                                                 / (np.percentile(c0, 90) - np.percentile(c0, 10))), n=n)
    if inject:
        res["survival"] = survival(S, fld)
    res["model"] = dict(background=fld.background, strip_log=fld.strip_log.tolist(), depth=fld.depth.tolist(),
                        rows_range=float(np.ptp(fld.rows)), **fld.record)
    return fld, M, res


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("slabs", nargs="+", help="sub-X:sample:stain[:session]")
    p.add_argument("--cache", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--level", type=int, default=5)
    p.add_argument("--no-inject", action="store_true")
    a = p.parse_args()
    os.makedirs(a.out, exist_ok=True)
    for t in a.slabs:
        sub, sm, st, *ses = t.split(":")
        try:
            S = load(a.cache, sub, sm, st, a.level, session=ses[0] if ses else None)
            fld, M, res = evaluate(S, not a.no_inject)
        except ValueError as e:
            print(t, "FAILED:", e, flush=True)
            continue
        res["positions"] = S[0]["note"]
        res["assets"] = [s["asset"] for s in S]
        res["strips"] = len(S)
        tag = "_".join([sub, sm, st, *ses])
        json.dump(res, open(os.path.join(a.out, tag + ".json"), "w"), indent=1)
        open(os.path.join(a.out, tag + "_field.json"), "w").write(fld.to_json())
        np.savez_compressed(os.path.join(a.out, tag + "_center.npz"), tissue=fld.tissue, background=fld.background,
                            spacing=S[0]["scale"], **{k: center(fld, S, v) for k, v in M.items()})
        print(tag, *("WARNING: " + w for w in fld.record["warnings"]))
        for k, v in res.items():
            if k in M:
                print(f"  {k:34s}", {q: round(w, 2) for q, w in v.items() if isinstance(w, float)})
        print("  structure", res["structure"], {k: [x and round(x, 2) for x in (v["survival"], v["survival_with_smooth_bias"])] for k, v in res.get("survival", {}).items()},
              flush=True)


if __name__ == "__main__":
    main()
