"""Geometry ranges to cover: real 000108 views against synthetic domains, measured the same way (issue #225).

The detectors are served on grids with in-plane voxels of 0.34-5.25 um (the registry's ``spacing_um``), which are
the grids where the interim nuclei rule (``hwseg.train.targets.nuclei_target``) is defined. On every such train-split
view of the snapshot bank (YO, NN, LEC; every level and grid) and on synthetic volumes of each generator domain
(``generator.DOMAINS``, drawn on the same grids), the **same rule** gives instances, and from them, per view:

- **size**: equivalent diameter of each instance (um);
- **shape**: in-plane axis ratio (minor / major, from the second moments of the instance's voxels) and the z / x
  extent ratio (``priors.view_stats``);
- **density**: instances per mm^3 of tissue (the view), and the densest 50 x 50 um in-plane column of the view
  (local density, which picks up clusters);
- **clustering / touching**: the fraction of instances that share a face with another instance, and the nearest
  centre distance over the summed equivalent radii (below 1: overlapping spheres);
- **fill**: the fraction of tissue voxels inside instances.

Comparing rule to rule makes the rule's biases (its 3.5 um DoG scale pulls sizes to 5-10 um; it merges or misses
touching nuclei, so real densities are lower bounds) act on both sides alike: a synthetic domain covers the real data
where its rule-measured distribution spans the real one. Synthetic volumes also report the same quantities from
their truth (``truth_*``), which says how far the rule under-reads dense scenes.

**Window check** (the #217 review's hypothesis): percentile windows (the viewer's ``upper`` window starts at the
patch's 50th percentile) change meaning with how much of the patch nuclei fill. Per view, ``u50`` = (p50 - tissue
background) / (nucleus level - tissue background), with background and nucleus levels the medians of tissue voxels
outside and inside instances: 0 means the window starts at the background, 1 at the typical nucleus. Reported against
the fill fraction, for real views (rule instances) and synthetic volumes (truth).

    python -m hwseg.synth.ranges --out DIR [--domains v2,heldout,...] [--per-stain 120] [--max-views 0]
"""
from __future__ import annotations

import argparse
import json
import math
import os
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np

from . import generator as G
from . import priors as PR

STAINS = ("YO", "NN", "LEC")          # real views: all three (LEC, a vessel stain, as the rule's negative check)
NUCLEAR = ("YO", "NN")                # synthetic nuclei: the cell / nuclear stains only (issue #225)
MAX_VOXEL_UM = 5.25
LOCAL_UM = 50.0                       # in-plane side of the local-density columns
FILL_BINS = (0.0, 0.05, 0.1, 0.2, 0.3, 0.45, 1.01)
QS = (1, 5, 10, 25, 50, 75, 90, 95, 99)


def instance_stats(v, inst, tissue, sp):
    """Rule statistics of one view (log intensity ``v``, instances ``inst``, tissue mask, spacing (z, y, x) um)."""
    from scipy.ndimage import find_objects
    sp = np.asarray(sp, float)
    tissue = tissue.astype(bool)
    vox = float(np.prod(sp))
    tvol = tissue.sum() * vox * 1e-9
    out = dict(fill=float((inst > 0)[tissue].mean()) if tissue.any() else None)
    bg = tissue & (inst == 0)
    if bg.sum() > 50 and (inst > 0).sum() > 10:
        b, n = float(np.median(v[bg])), float(np.median(v[inst > 0]))
        p50 = float(np.median(v[v > 0]))
        out["u50"] = (p50 - b) / (n - b) if n - b > 1e-3 else None
    n = int(inst.max())
    if n == 0 or tvol <= 0:
        out.update(count=0, density=0.0 if tvol > 0 else None, local_density=None, diameters=[], axis_ratio=[],
                   z_over_x=[], touching=None, nn_norm=[])
        return out
    lab = inst.ravel().astype(np.int64)
    cnt = np.bincount(lab, minlength=n + 1).astype(float)
    ok = cnt[1:] > 0
    zz, yy, xx = np.meshgrid(*[(np.arange(k) + 0.5) * s for k, s in zip(inst.shape, sp)], indexing="ij")
    m = {}
    for name, a in (("z", zz), ("y", yy), ("x", xx), ("yy", yy * yy), ("xx", xx * xx), ("xy", xx * yy)):
        m[name] = np.bincount(lab, weights=a.ravel(), minlength=n + 1)[1:][ok] / cnt[1:][ok]
    cyy, cxx, cxy = m["yy"] - m["y"] ** 2, m["xx"] - m["x"] ** 2, m["xy"] - m["x"] * m["y"]
    tr, det = cyy + cxx, cyy * cxx - cxy ** 2
    disc = np.sqrt(np.maximum(tr * tr / 4 - det, 0))
    lmax, lmin = tr / 2 + disc, np.maximum(tr / 2 - disc, 0)
    big = cnt[1:][ok] * vox >= 4 * float(sp[1] * sp[2] * sp[0])        # at least ~4 voxels for a shape
    ar = np.sqrt(lmin / np.maximum(lmax, 1e-9))[big]
    diam = (6 * cnt[1:][ok] * vox / math.pi) ** (1 / 3)
    zx = []
    for sl in find_objects(inst):
        if sl is None:
            continue
        if sl[0].start > 0 and sl[0].stop < inst.shape[0]:
            zx.append((sl[0].stop - sl[0].start) * sp[0] / max((sl[2].stop - sl[2].start) * sp[2], 1e-6))
    # touching: instances sharing a face with another instance
    touch = np.zeros(n + 1, bool)
    for ax in range(3):
        a = np.moveaxis(inst, ax, 0)
        p, q = a[:-1].ravel(), a[1:].ravel()
        s = (p > 0) & (q > 0) & (p != q)
        touch[p[s]] = True
        touch[q[s]] = True
    cen = np.stack([m["z"], m["y"], m["x"]], 1)
    nn = []
    if len(cen) > 1:
        from scipy.spatial import cKDTree
        d, k = cKDTree(cen).query(cen, 2)
        r = diam / 2
        nn = (d[:, 1] / np.maximum(r + r[k[:, 1]], 1e-6)).tolist()
    # local density: centres per 50 x 50 um column (full z) of tissue
    ny = max(1, int(round(inst.shape[1] * sp[1] / LOCAL_UM)))
    nx = max(1, int(round(inst.shape[2] * sp[2] / LOCAL_UM)))
    loc = []
    if ny * nx > 1:
        ty = np.minimum((m["y"] / (inst.shape[1] * sp[1]) * ny).astype(int), ny - 1)
        tx = np.minimum((m["x"] / (inst.shape[2] * sp[2]) * nx).astype(int), nx - 1)
        cnt_b = np.zeros((ny, nx))
        np.add.at(cnt_b, (ty, tx), 1)
        ys = np.array_split(np.arange(inst.shape[1]), ny)
        xs = np.array_split(np.arange(inst.shape[2]), nx)
        for i, yi in enumerate(ys):
            for j, xj in enumerate(xs):
                tv = tissue[:, yi[0]:yi[-1] + 1, xj[0]:xj[-1] + 1].sum() * vox * 1e-9
                if tv > 0 and tissue[:, yi[0]:yi[-1] + 1, xj[0]:xj[-1] + 1].mean() > 0.5:
                    loc.append(cnt_b[i, j] / tv)
    out.update(count=n, density=n / tvol, local_density=float(max(loc)) if loc else None, diameters=diam.tolist(),
               axis_ratio=ar.tolist(), z_over_x=zx, touching=float(touch[1:].mean()), nn_norm=nn)
    return out


def _q(v):
    v = np.asarray([x for x in v if x is not None and np.isfinite(x)], float)
    if not v.size:
        return None
    return dict(n=int(v.size), **{f"p{q:02d}": float(np.percentile(v, q)) for q in QS})


def summarize(views):
    """Distribution summaries over views (per-view quantities) and instances (per-instance quantities)."""
    out = dict(views=len(views))
    for k in ("density", "local_density", "touching", "fill", "u50", "count"):
        out[k] = _q([w.get(k) for w in views])
    for k in ("diameters", "axis_ratio", "z_over_x", "nn_norm"):
        out[k] = _q([x for w in views for x in w.get(k, [])])
    out["touching_inst_lt1"] = _q([float(np.mean(np.asarray(w["nn_norm"]) < 1.0)) for w in views
                                   if w.get("nn_norm")])
    wb = defaultdict(list)
    for w in views:
        if w.get("fill") is not None and w.get("u50") is not None:
            b = int(np.searchsorted(FILL_BINS, w["fill"], side="right") - 1)
            wb[b].append(w["u50"])
    out["u50_by_fill"] = {f"{FILL_BINS[b]:.2f}-{min(FILL_BINS[b + 1], 1):.2f}": _q(u) for b, u in sorted(wb.items())}
    return out


# --------------------------------------------------------------------------------------------- real views


def real_views(max_views=0, log=print):
    from .. import snapshot as S
    from ..train import config as C
    from ..train import datasets as D
    cfg = C.load_config(None, ["data.dense=[tissue, nuclei]", "data.norm=view", "data.target_cache=0",
                               f"data.nuclei_stains={list(STAINS)}", f"data.nuclei_max_voxel_um={MAX_VOXEL_UM}",
                               "model.name=unet3d", "model.heads=[tissue, nuclei]"])
    d = cfg["data"]
    split = S.load_split(d["splits"])
    rows = [r for r in D.select_rows(S.read_manifest_csv_gz(d["manifest"]), split, "train", stains=STAINS)
            if float(r["voxel_x_um"]) <= MAX_VOXEL_UM]
    ds = D.BankViews(rows, d["bank_dir"], dense=("tissue", "nuclei"), norm="view", train=True, split=split,
                     sums=D.read_sha256sums(d["sha256sums"]), verify=d["verify_shards"], target_cache=0,
                     target_opts=dict(nuclei_stains=STAINS, nuclei_max_voxel_um=MAX_VOXEL_UM))
    out = []
    idx = range(len(ds.rows))
    if max_views:
        idx = np.random.default_rng(225).permutation(len(ds.rows))[:max_views]
    for k, j in enumerate(idx):
        r = ds.rows[j]
        v = ds.view(j)
        arrays, _ = ds.view_targets(j, v, instances=True)
        st = instance_stats(v, arrays["nuc_inst"], arrays["tissue"], D.spacing_of(r))
        st.update(stain=r["stain"], level=int(r["level"]), voxel_x_um=float(r["voxel_x_um"]))
        out.append(st)
        if (k + 1) % 100 == 0:
            log(f"real: {k + 1} views")
    return out


# --------------------------------------------------------------------------------------------- synthetic


def _synth_job(args):
    seed, stain, domain = args
    from ..train.targets import nuclei_target
    s = G.generate(seed, (16, 128, 128), PR.load(), stain, domain=G.DOMAINS[domain])
    v, sp, tissue = s["image"], s["spacing_um"], s["tissue"]
    p01, p99 = np.percentile(v[v > 0], [1, 99]) if (v > 0).any() else (0.0, 1.0)   # the view's own, as the bank
    rule = nuclei_target(v, sp, tissue, p01, p99)
    st = instance_stats(v, rule, tissue, sp)
    tr = instance_stats(v, s["inst"], tissue, sp)
    st.update({f"truth_{k}": tr.get(k) for k in ("count", "density", "local_density", "touching", "fill", "u50")})
    st["truth_diameters"], st["truth_nn_norm"] = tr["diameters"], tr["nn_norm"]
    st.update(stain=stain, domain=domain, voxel_x_um=float(sp[2]))
    return st


SYNTH_SEED_BASE = 20_000_000          # outside every training, validation and test seed range


def synthetic(domains, per_stain=120, workers=16, log=print):
    jobs = [(SYNTH_SEED_BASE + 100_000 * di + 1000 * si + k, st, dom) for di, dom in enumerate(domains)
            for si, st in enumerate(NUCLEAR) for k in range(per_stain)]
    out = []
    with ProcessPoolExecutor(workers) as ex:
        for k, r in enumerate(ex.map(_synth_job, jobs, chunksize=2)):
            out.append(r)
            if (k + 1) % 100 == 0:
                log(f"synthetic: {k + 1}/{len(jobs)}")
    return out


def report(real, synth):
    rep = dict(real={}, synthetic={})
    for st in STAINS:
        rv = [w for w in real if w["stain"] == st]
        rep["real"][st] = summarize(rv)
        rep["real"][st]["by_level"] = {str(lv): summarize([w for w in rv if w["level"] == lv])
                                       for lv in sorted({w["level"] for w in rv})}
    for dom in sorted({w["domain"] for w in synth}):
        for st in NUCLEAR:
            sv = [w for w in synth if w["domain"] == dom and w["stain"] == st]
            s = summarize(sv)
            s["truth"] = summarize([dict(density=w["truth_density"], local_density=w["truth_local_density"],
                                         touching=w["truth_touching"], fill=w["truth_fill"], u50=w["truth_u50"],
                                         count=w["truth_count"], diameters=w["truth_diameters"],
                                         nn_norm=w["truth_nn_norm"]) for w in sv])
            rep["synthetic"].setdefault(dom, {})[st] = s
    return rep


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.synth.ranges", description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", required=True)
    ap.add_argument("--domains", default=",".join(G.DOMAINS))
    ap.add_argument("--per-stain", type=int, default=120)
    ap.add_argument("--max-views", type=int, default=0)
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--skip-real", action="store_true", help="reuse DIR/real-views.json")
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)
    rpath = os.path.join(a.out, "real-views.json")
    if a.skip_real and os.path.exists(rpath):
        real = json.load(open(rpath))
    else:
        real = real_views(a.max_views)
        json.dump(real, open(rpath, "w"))
    doms = [d for d in a.domains.split(",") if d]
    synth = synthetic(doms, a.per_stain, a.workers) if doms else []
    rep = report(real, synth)
    rep["protocol"] = dict(max_voxel_um=MAX_VOXEL_UM, local_um=LOCAL_UM, per_stain=a.per_stain,
                           synth_seed_base=SYNTH_SEED_BASE, domains={d: G.domain_dict(G.DOMAINS[d]) for d in doms},
                           rule="hwseg.train.targets.nuclei_target")
    with open(os.path.join(a.out, "ranges.json"), "w") as f:
        json.dump(rep, f, indent=1)


if __name__ == "__main__":
    main()
