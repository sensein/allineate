"""Robustness of the nuclei detectors to display settings (issue #181).

A display setting (window, gamma, saturation) is applied to the data before the detector's own input normalization,
as if the data had been acquired or exported that way: on the voxels with data (log(I + 1) > 0), the viewer's shader
(``hwseg.train.augment.shade``) with the window at percentiles of the view, then gray levels mapped back onto the
view's p01-p99 log range; voxels without data stay 0. The detector then sees ``generator.view_input`` of the result,
which is what the browser computes for a tile.

Settings (``SETTINGS``), declared before scoring: ``identity`` (no change); **window** (gamma 1): p1-99.5 (the
viewer's reference), p5-95, p0.5-99.9, upper p50-99.9, lower p0.5-60, p20-80 (the #180 windows plus a narrow one);
**gamma** 0.3-3 on the reference window (the viewer's slider range); **saturation**: the top 1-40 % or the bottom
10-50 % of the voxels with data clipped (gamma 1).

Two measures, kept apart:

- **Accuracy where truth exists** (synthetic volumes, truth by construction): instance F1 at IoU 0.5 (micro over
  volumes, one-to-one matching; faint nuclei are don't-care, as in ``evaluate``) and voxel foreground balanced
  accuracy, MCC and PR-AUC with prevalence (``hwseg.evaluate.protocol.binary_from_counts``), per setting, method and
  stain. Seeds: ``--seeds val`` (selection between candidate models) or ``test`` (the report), both inside the
  held-out ranges and disjoint from ``evaluate``'s volumes.
- **Consistency otherwise** (held-out 000108 bank views, no truth; ``--bank``): agreement of each setting's
  prediction with the same model's prediction on the unchanged view: voxel Dice of the foreground at 0.5 on voxels
  with data, and instance F1 at IoU 0.5 between the two instance sets. This is consistency, not accuracy: a model
  that predicts nothing is perfectly consistent, so it is read together with the accuracy curves and the counts.

Summaries per run and method: the identity score, the mean over the non-identity settings (the area under the
robustness curve, per family and overall), the worst setting, and the drop from identity to the mean.

    python -m hwseg.synth.robust --run v2=DET3D,DET2D,PARAMS --run v3a=... --out DIR [--seeds val|test] [--bank]
"""
from __future__ import annotations

import argparse
import json
import os
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np

from . import generator as G
from . import metrics as MT
from . import priors as PR
from .train import EVAL_SEED_BASE, VAL_SEED_BASE

WINDOWS = {"p1-99.5": (1.0, 99.5), "p5-95": (5.0, 95.0), "p0.5-99.9": (0.5, 99.9), "upper": (50.0, 99.9),
           "lower": (0.5, 60.0), "p20-80": (20.0, 80.0)}
GAMMAS = (0.3, 0.45, 0.6, 0.8, 1.25, 1.6, 2.2, 3.0)
SAT_TOP = (0.01, 0.03, 0.1, 0.2, 0.4)
SAT_BOTTOM = (0.1, 0.3, 0.5)


def settings():
    """[(family, name, (plo, phi), gamma)] of every setting, identity first."""
    out = [("identity", "identity", None, 1.0)]
    out += [("window", f"window {k}", w, 1.0) for k, w in WINDOWS.items()]
    out += [("gamma", f"gamma {g:g}", WINDOWS["p1-99.5"], g) for g in GAMMAS]
    out += [("saturation", f"top {100 * s:g}%", (0.0, 100.0 * (1 - s)), 1.0) for s in SAT_TOP]
    out += [("saturation", f"bottom {100 * s:g}%", (100.0 * s, 100.0), 1.0) for s in SAT_BOTTOM]
    return out


SETTINGS = settings()
SEED_BASES = {"val": VAL_SEED_BASE + 700_000, "test": EVAL_SEED_BASE + 700_000}
CASES = {"vol3d": ("full", None), "plane2d": ("single", None)}
SHAPE = (16, 128, 128)
OBJECTIVE = dict(metric="f1@0.5 mean over display settings", direction="max",
                 note="accuracy under display settings on synthetic validation seeds; declared before scoring")


def apply_setting(image, window, gamma):
    """``image`` (log(I + 1), 0 = no data) as displayed with ``window`` (percentiles of the voxels with data) and
    ``gamma``, mapped back onto the view's p01-p99 log range. None window: unchanged."""
    from ..train.augment import shade
    img = np.asarray(image, np.float32)
    if window is None:
        return img
    valid = img > 0
    if valid.sum() < G.VIEW_MIN_VOXELS:
        return img
    v = img[valid].astype(np.float64)
    r_lo, r_hi = np.percentile(v, [1, 99])
    lo, hi = np.percentile(v, [float(window[0]), float(window[1])])
    gray = shade(v, lo, hi, gamma)
    out = img.copy()
    out[valid] = np.maximum(r_lo + gray * max(r_hi - r_lo, 1e-3), 1e-3)
    return out


def _job(args):
    seed, case, stain = args
    kind, _ = CASES[case]
    rng = np.random.default_rng(seed)
    c = None if kind == "full" else G.random_case(rng, SHAPE[0], (kind,))
    s = G.generate(seed, SHAPE, PR.load(), stain, case=c)
    return dict(seed=seed, case=case, stain=stain, image=s["image"], inst=s["inst"], obs=s["observed"],
                faint=s["faint"], sp=s["spacing_um"])


def volume_jobs(which, per_cell):
    base = SEED_BASES[which]
    if not 0 < per_cell <= 100:
        raise ValueError("per_cell must be 1-100")
    return [(base + 1000 * ci + 100 * si + k, c, st) for ci, c in enumerate(CASES) for si, st in enumerate(G.STAINS)
            for k in range(per_cell)]


METHODS = {"vol3d": (("det3d", "det3d", "3-D"), ("det2d", "det2d", "per plane")),
           "plane2d": (("det3d", "det3d", "3-D"), ("det2d", "det2d", "3-D"))}


def _score(args):
    """(match dict, voxel counts, histogram) of one prediction; runs in a worker."""
    from ..train import dense_eval as DE
    from .evaluate import instances, per_plane
    method, scoring, fg, dist, sp, obs, params, gt, faint = args
    pr = instances(method, fg, dist, sp, obs, **params)
    m = per_plane(gt, pr, obs, faint) if scoring == "per plane" else MT.match(gt, pr, mask=obs, ignore=faint)
    care = obs & ~faint
    t = gt > 0
    return m, DE._counts(fg[care] > 0.5, t[care]), DE._hist(fg[care], t[care]), pr


def synthetic(runs, params, device, which="val", per_cell=10, workers=8, log=print):
    """Accuracy per (run, case, method, setting) and per stain, plus synthetic consistency with identity."""
    from ..evaluate import protocol as P
    from ..train import dense_eval as DE
    from .evaluate import load_nets, predict
    jobs = volume_jobs(which, per_cell)
    with ProcessPoolExecutor(workers) as ex:
        vols = list(ex.map(_job, jobs, chunksize=2))
    acc = defaultdict(list)                       # (run, case, method, setting, stain) -> matches
    vox = defaultdict(lambda: ([], [], []))       # (run, case, method, setting) -> counts, hists, groups
    cons = defaultdict(list)                      # (run, case, method, setting) -> Dice with identity
    for run, (r3, r2) in runs.items():
        nets = load_nets({"det3d": r3, "det2d": r2}, device)
        with ProcessPoolExecutor(workers) as ex:
            for vi, v in enumerate(vols):
                futs = {}
                ref_fg = {}
                for fam, name, win, g in SETTINGS:
                    x = G.view_input(apply_setting(v["image"], win, g))
                    for net_name, net in nets.items():
                        fg, dist = predict(net, x, v["sp"], device)
                        for method, nn_, scoring in METHODS[v["case"]]:
                            if nn_ != net_name:
                                continue
                            p = params[run][method if not (method == "det2d" and scoring == "3-D") else "det2d"]
                            futs[(name, method)] = ex.submit(_score, (method, scoring, fg, dist, v["sp"], v["obs"], p,
                                                                      v["inst"], v["faint"]))
                            if name == "identity":
                                ref_fg[method] = fg > 0.5
                            else:
                                a, b = ref_fg[method][v["obs"]], (fg > 0.5)[v["obs"]]
                                cons[(run, v["case"], method, name)].append(
                                    float(2 * (a & b).sum() / max(a.sum() + b.sum(), 1)) if (a.any() or b.any()) else 1.0)
                for (name, method), f in futs.items():
                    m, c, h, _ = f.result()
                    acc[(run, v["case"], method, name, v["stain"])].append((m, v["seed"]))
                    a = vox[(run, v["case"], method, name)]
                    a[0].append(c)
                    a[1].append(h)
                    a[2].append(str(v["seed"]))
                if (vi + 1) % 20 == 0:
                    log(f"{run}: {vi + 1}/{len(vols)} volumes")
    out = dict(kind="accuracy", truth_source="synthetic", seeds=which, seed_base=SEED_BASES[which], per_cell=per_cell,
               shape=list(SHAPE), settings=[dict(family=f, name=n, window=w, gamma=g) for f, n, w, g in SETTINGS],
               objective=OBJECTIVE, runs={})
    for run in runs:
        R = out["runs"][run] = {}
        for case in CASES:
            for method, _, scoring in METHODS[case]:
                key = f"{case} {method} ({scoring})"
                rows = {}
                for fam, name, _, _ in SETTINGS:
                    items = [x for st in G.STAINS for x in acc.get((run, case, method, name, st), [])]
                    agg = MT.aggregate([m for m, _ in items], groups=[s for _, s in items], n_boot=200)
                    c, h, g = vox[(run, case, method, name)]
                    vb = P.binary_from_counts(c, h, g, unit="synthetic volume", source="synthetic", n_boot=0)
                    rows[name] = dict(family=fam, f1=_f1(agg), instances=agg,
                                      by_stain={st: _f1_indicative([m for m, _ in acc.get((run, case, method, name, st),
                                                                                                   [])])
                                                for st in G.STAINS},
                                      voxel=_voxel(vb),
                                      consistency_dice=None if name == "identity" else
                                      float(np.mean(cons[(run, case, method, name)])))
                R[key] = dict(settings=rows, summary=summarize({k: r["f1"] for k, r in rows.items()}),
                              summary_by_stain={st: summarize({k: r["by_stain"][st] for k, r in rows.items()})
                                                for st in G.STAINS},
                              consistency_summary=summarize({k: r["consistency_dice"] for k, r in rows.items()
                                                             if r["consistency_dice"] is not None}, identity=1.0))
    return out


def _f1(agg):
    """Micro F1 at IoU 0.5 of a ``metrics.aggregate`` result (None when withheld or empty)."""
    f = (agg or {}).get("thresholds", {}).get("0.5", {}).get("f1")
    return None if f is None else round(float(f), 4)


def _f1_indicative(matches):
    """Micro F1 at IoU 0.5 from pooled counts without the 30-volume rule (per-stain cells: indicative only)."""
    return _f1(MT.aggregate(matches, min_positives=0)) if matches else None


def _voxel(vb):
    keep = ("prevalence_target", "prevalence_pred", "dice", "balanced_accuracy", "mcc", "pr_auc", "pr_auc_floor",
            "summary_withheld")
    return {k: vb.get(k) for k in keep}


def summarize(scores, identity=None):
    """identity score, mean over the other settings (overall and per family), worst setting, drop."""
    fam = {n: f for f, n, _, _ in SETTINGS}
    ident = scores.get("identity", identity)
    other = {k: v for k, v in scores.items() if k != "identity" and v is not None}
    if not other:
        return dict(identity=ident)
    by_f = defaultdict(list)
    for k, v in other.items():
        by_f[fam[k]].append(v)
    worst = min(other, key=other.get)
    mean = float(np.mean(list(other.values())))
    return dict(identity=ident, mean=round(mean, 4), worst=round(other[worst], 4), worst_setting=worst,
                drop=None if ident is None else round(float(ident) - mean, 4),
                by_family={f: round(float(np.mean(v)), 4) for f, v in by_f.items()})


def bank_views(max_voxel_um=5.25, stains=G.STAINS, max_views=0, overrides=()):
    """Held-out (heldout_subject, heldout_slab) snapshot-bank views with in-plane voxels <= ``max_voxel_um``:
    list of (row, log volume, spacing)."""
    from .. import snapshot as S
    from ..train import config as TC
    from ..train import datasets as D
    cfg = TC.load_config(None, list(overrides))
    d = cfg["data"]
    rows = S.read_manifest_csv_gz(d["manifest"])
    split = S.load_split(d["splits"])
    out = []
    for which in TC.EVAL_SPLITS:
        sel = [r for r in D.select_rows(rows, split, which, stains) if D.spacing_of(r)[2] <= max_voxel_um]
        if not sel:
            continue
        ds = D.BankViews(sel, d["bank_dir"], d["patch"], (), 0, "none", "uniform", D.read_sha256sums(d["sha256sums"]),
                         d["verify_shards"], train=False, split=split)
        for j, r in enumerate(sel):
            out.append((dict(r, split=which), ds.view(j), D.spacing_of(r)))
    if max_views:
        rng = np.random.default_rng(181)
        out = [out[i] for i in sorted(rng.permutation(len(out))[:max_views])]
    return out


def bank(runs, params, device, views, workers=8, log=print):
    """Consistency with identity per (run, method, setting): voxel Dice and instance F1 at IoU 0.5, per stain."""
    from .evaluate import instances, load_nets, predict
    res = defaultdict(list)          # (run, method, setting, stain) -> (dice, match)
    for run, (r3, r2) in runs.items():
        nets = load_nets({"det3d": r3, "det2d": r2}, device)
        with ProcessPoolExecutor(workers) as ex:
            for vi, (r, img, sp) in enumerate(views):
                valid = img > 0
                if valid.sum() < 1000:
                    continue
                ref, pend = {}, []
                for fam, name, win, g in SETTINGS:
                    x = G.view_input(apply_setting(img, win, g))
                    for net_name, net in nets.items():
                        fg, dist = predict(net, x, sp, device)
                        p = params[run][net_name]
                        fut = ex.submit(instances, net_name, fg, dist, sp, valid, p["fg_thr"], p["seed_thr"])
                        if name == "identity":
                            ref[net_name] = (fg > 0.5, fut)
                            continue
                        a, b = ref[net_name][0][valid], (fg > 0.5)[valid]
                        dice = float(2 * (a & b).sum() / max(a.sum() + b.sum(), 1)) if (a.any() or b.any()) else 1.0
                        pend.append((net_name, name, dice, fut))
                for net_name, name, dice, fut in pend:
                    m = MT.match(ref[net_name][1].result(), fut.result(), mask=valid)
                    res[(run, net_name, name, r["stain"])].append((dice, m))
                if (vi + 1) % 20 == 0:
                    log(f"{run}: {vi + 1}/{len(views)} bank views")
    out = dict(kind="consistency_not_accuracy", reference="the same model on the unchanged view",
               n_views=len(views), views_by_stain={st: sum(1 for r, _, _ in views if r["stain"] == st)
                                                   for st in G.STAINS}, runs={})
    for run in runs:
        R = out["runs"][run] = {}
        for method in ("det3d", "det2d"):
            rows = {}
            for fam, name, _, _ in SETTINGS[1:]:
                d_all, m_all, per = [], [], {}
                for st in G.STAINS:
                    lst = res.get((run, method, name, st), [])
                    if not lst:
                        continue
                    d_all += [d for d, _ in lst]
                    m_all += [m for _, m in lst]
                    per[st] = dict(dice=round(float(np.mean([d for d, _ in lst])), 4),
                                   inst_f1=_f1_indicative([m for _, m in lst]), views=len(lst))
                rows[name] = dict(family=fam, dice=round(float(np.mean(d_all)), 4) if d_all else None,
                                  inst_f1=_f1_indicative(m_all), by_stain=per)
            R[method] = dict(settings=rows,
                             summary_dice=summarize({k: r["dice"] for k, r in rows.items()}, identity=1.0),
                             summary_inst_f1=summarize({k: r["inst_f1"] for k, r in rows.items()}, identity=1.0),
                             summary_by_stain={st: summarize({k: r["by_stain"].get(st, {}).get("dice")
                                                              for k, r in rows.items()}, identity=1.0)
                                               for st in G.STAINS})
    return out


def parse_runs(specs):
    runs, params = {}, {}
    for spec in specs:
        name, paths = spec.split("=", 1)
        parts = paths.split(",")
        runs[name] = (parts[0], parts[1])
        with open(parts[2]) as f:
            params[name] = json.load(f)["chosen"]
    return runs, params


def main(argv=None):
    import torch
    ap = argparse.ArgumentParser(prog="python -m hwseg.synth.robust", description=__doc__.split("\n\n")[0])
    ap.add_argument("--run", action="append", required=True, help="NAME=DET3D_RUN,DET2D_RUN,PARAMS_JSON")
    ap.add_argument("--out", required=True)
    ap.add_argument("--seeds", default="val", choices=sorted(SEED_BASES))
    ap.add_argument("--per-cell", type=int, default=10)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--bank", action="store_true", help="also consistency on held-out 000108 bank views")
    ap.add_argument("--max-views", type=int, default=0)
    ap.add_argument("overrides", nargs="*", help="hwseg.train config overrides for the bank (paths)")
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    runs, params = parse_runs(a.run)
    path = os.path.join(a.out, f"robust-{a.seeds}.json")
    if not os.path.exists(path):                        # restart-safe: a finished part is not recomputed
        rep = synthetic(runs, params, device, a.seeds, a.per_cell, a.workers)
        rep["params"] = params
        with open(path + ".tmp", "w") as f:
            json.dump(rep, f, indent=1, default=float)
        os.replace(path + ".tmp", path)
    if a.bank:
        bpath = os.path.join(a.out, "robust-bank.json")
        if not os.path.exists(bpath):
            views = bank_views(max_views=a.max_views, overrides=a.overrides)
            rep = bank(runs, params, device, views, a.workers)
            with open(bpath + ".tmp", "w") as f:
                json.dump(rep, f, indent=1, default=float)
            os.replace(bpath + ".tmp", bpath)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
