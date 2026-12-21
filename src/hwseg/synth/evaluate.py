"""Evaluation of the synthetic-data detectors (issue #157).

Two parts, kept apart because they measure different things:

1. **Accuracy on synthetic held-out volumes** (truth source ``synthetic``, known by construction). Volumes come from
   seeds disjoint from training (``EVAL_SEED_BASE``; decoding thresholds are chosen on a third, validation seed
   range with the objective declared first: instance F1 at IoU 0.5, micro-averaged). For each stain (YO and NN since
   issue #225, ``G.NUCLEAR``: LEC is a vessel stain and only a negative check, ``--negative``; rounds 1-3 scored YO,
   NN and LEC, so their tables are not reproduced by the defaults) and case recipe of #155 (whole volume; 1-2 missing planes; a missing box; sparse stacks s2 / s4 / s8, masked and
   compact; a single plane) three methods are scored on the observed voxels:

   - ``det3d``: the 3-D detector, instances by ``hwseg.train.targets.decode_instances``;
   - ``det2d``: the 2-D detector, instances decoded per plane and scored per plane against the truth's plane slices
     (2-D scoring);
   - ``det2d_link``: the 2-D detector's per-plane instances linked into 3-D instances (``hwseg.synth.link``), scored
     in 3-D like ``det3d``. ``det3d`` is also scored per plane (2-D scoring) for a like-for-like comparison.

   Metrics: instance precision / recall / F1 at IoU 0.1-0.7 with intervals over volumes, true and predicted counts,
   and voxel foreground prevalence, Dice, balanced accuracy, MCC and PR-AUC with its floor
   (``hwseg.evaluate.protocol.binary_from_counts``).

2. **Consistency on the #155 benchmark** (``consistency_not_accuracy``). Held-out views of DANDI 000108 where the
   interim nuclei rule is valid (YO, NN; in-plane voxel <= 5.25 um), each case and layout. Per method: voxel
   foreground agreement with the rule and with the current pseudo-label model (the 3-D U-Net baseline,
   ``unet3d-inlog``, run on the same case input), instance F1 at IoU 0.5 against the rule's instances, and counts.
   None of this is accuracy: the rule and the baseline are not truth.

    python -m hwseg.synth.evaluate --det3d RUN --det2d RUN --out DIR [--ref RUN] [--per-cell 8] [--bench]
"""
from __future__ import annotations

import argparse
import json
import os
import time
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np

from . import generator as G
from . import link as L
from . import metrics as MT
from . import priors as PR
from .train import EVAL_SEED_BASE, VAL_SEED_BASE  # disjoint from training seeds (train.check_seeds)

MAX_PER_CELL = 100                                       # volume seeds stay inside [base, base + 1M)
CASES = {"vol3d": ("full", None), "vol3d_gaps/planes": ("planes", None), "vol3d_gaps/chunk": ("chunk", None),
         "stack2d_gaps/s2 masked": ("stride_masked", 2), "stack2d_gaps/s4 masked": ("stride_masked", 4),
         "stack2d_gaps/s8 masked": ("stride_masked", 8), "stack2d_gaps/s2 compact": ("stride_compact", 2),
         "stack2d_gaps/s4 compact": ("stride_compact", 4), "stack2d_gaps/s8 compact": ("stride_compact", 8),
         "plane2d": ("single", None)}
SHAPE = (16, 128, 128)
OBJECTIVE = dict(metric="f1@0.5", direction="max", unit="synthetic volume",
                 note="instance F1 at IoU 0.5, micro-averaged over validation volumes; declared before scoring")
GRID = {"fg_thr": (0.4, 0.5, 0.6), "seed_thr": (0.4, 0.5, 0.6, 0.7)}
# Held-out geometry (issue #181): nuclei larger, denser, more elongated and more irregular than any training volume
# (training: diameter x0.6-1.6, density x0.5-3, axis ratio 0.7-1.3, shape noise 0-0.35), on seeds of their own.
# Issue #225: ``wide`` (the widened training ranges, in-range for v3) and ``heldout2`` (beyond them: the new
# out-of-distribution test; never used for training or selection); ``heldout`` is then an in-range check for v3.
GEOMETRIES = {"train": G.DOMAIN, "heldout": G.HELDOUT_V1, "wide": G.WIDE, "heldout2": G.HELDOUT_V2}
GEOMETRY_SEED_OFFSET = {"train": 0, "heldout": 500_000, "wide": 300_000, "heldout2": 600_000}


def _job(args):
    seed, case_name, stain = args[:3]
    geometry = args[3] if len(args) > 3 else "train"
    kind, stride = CASES[case_name]
    rng = np.random.default_rng(seed)
    case = None
    if kind != "full":
        row, layout = G.random_case(rng, SHAPE[0], (kind,), stride=stride)
        case = (row, layout)
    s = G.generate(seed, SHAPE, PR.load(), stain, case=case, domain=GEOMETRIES[geometry])
    # the browser's input: percentiles over the voxels with data (the volume is one training-sized view, 16 x 128 x 128,
    # as a browser tile's read box is 128 x 128 in-plane)
    return dict(seed=seed, case=case_name, stain=stain, x=G.view_input(s["image"]), inst=s["inst"], obs=s["observed"],
                faint=s["faint"], sp=s["spacing_um"], meta=s["meta"])


def volume_seeds(base, per_cell, cases=tuple(CASES), stains=G.NUCLEAR):
    if not 0 < per_cell <= MAX_PER_CELL or len(stains) > 10 or len(cases) > 1000:
        raise ValueError(f"per_cell must be 1-{MAX_PER_CELL} (seeds stay within one held-out range)")
    return [(base + 1000 * ci + 100 * si + k, c, st) for ci, c in enumerate(cases) for si, st in enumerate(stains)
            for k in range(per_cell)]


def volumes(base, per_cell, cases=tuple(CASES), stains=G.NUCLEAR, workers=8, geometry="train"):
    jobs = [(*j, geometry) for j in volume_seeds(base + GEOMETRY_SEED_OFFSET[geometry], per_cell, cases, stains)]
    with ProcessPoolExecutor(workers) as ex:
        yield from ex.map(_job, jobs, chunksize=2)


def predict(net, x, sp, device):
    from ..train import dense_eval as DE
    p = DE.predict(net, x, sp, device)
    return p["nuc_fg"], p["nuc_dist"]


def instances(method, fg, dist, sp, obs, fg_thr=0.5, seed_thr=0.6):
    from ..train.targets import decode_instances
    if method == "det3d":
        return decode_instances(fg, dist, sp, fg_thr, seed_thr)
    planes = L.decode_planes(fg, dist, sp, fg_thr, seed_thr)
    if method == "det2d":
        return planes
    return L.link(planes, observed=obs)


def per_plane(gt, pred, obs, ignore=None):
    """Sum of 2-D matches over planes (as one match dict)."""
    tot = None
    for z in range(gt.shape[0]):
        if obs[z].mean() < 0.5:
            continue
        m = MT.match(gt[z:z + 1], pred[z:z + 1], mask=obs[z:z + 1],
                     ignore=None if ignore is None else ignore[z:z + 1])
        if tot is None:
            tot = m
            continue
        tot["n_true"] += m["n_true"]
        tot["n_pred"] += m["n_pred"]
        for t, d in m["thresholds"].items():
            for k in ("tp", "fp", "fn"):
                tot["thresholds"][t][k] += d[k]
    return tot or MT.match(np.zeros((1, 1, 1), np.uint16), np.zeros((1, 1, 1), np.uint16))


def score_methods(nets, vol, device, params):
    """{method_scoring: match} for one volume, plus voxel counts / histograms per network."""
    from ..train import dense_eval as DE
    out, vox = {}, {}
    gt, obs, sp, ign = vol["inst"], vol["obs"], vol["sp"], vol["faint"]
    care = obs & ~ign                                       # voxel scores skip the faint (don't-care) voxels
    for name, net in nets.items():
        fg, dist = predict(net, vol["x"], sp, device)
        t = gt > 0
        vox[name] = (DE._counts(fg[care] > 0.5, t[care]), DE._hist(fg[care], t[care]))
        methods = ("det3d",) if name == "det3d" else ("det2d", "det2d_link")
        for m in methods:
            pr = instances(m, fg, dist, sp, obs, **params[m])
            if m in ("det3d", "det2d_link"):
                out[f"{m} (3-D)"] = MT.match(gt, pr, mask=obs, ignore=ign)
            if m in ("det3d", "det2d"):
                out[f"{m} (per plane)"] = per_plane(gt, pr, obs, ign)
    return out, vox


def _micro_f1(ms, t="0.5"):
    tp = sum(m["thresholds"][t]["tp"] for m in ms)
    fp = sum(m["thresholds"][t]["fp"] for m in ms)
    fn = sum(m["thresholds"][t]["fn"] for m in ms)
    return 2 * tp / max(2 * tp + fp + fn, 1)


def choose_params(nets, device, per_cell=2, workers=8, log=print, geometry="train"):
    """Decoding thresholds per method on validation volumes (seeds disjoint from training and test) of ``geometry``
    (each model's own training ranges: ``train`` for v2, ``wide`` for v3), objective ``OBJECTIVE`` declared above.
    Returns (params, table)."""
    vols = [v for g in str(geometry).split(",") for v in volumes(VAL_SEED_BASE, per_cell, workers=workers, geometry=g)]
    preds = {}
    for i, v in enumerate(vols):
        for name, net in nets.items():
            preds[(i, name)] = predict(net, v["x"], v["sp"], device)
    params, table = {}, {}
    for m, name in (("det3d", "det3d"), ("det2d", "det2d"), ("det2d_link", "det2d")):
        best, scores = None, {}
        for ft in GRID["fg_thr"]:
            for stt in GRID["seed_thr"]:
                ms = []
                for i, v in enumerate(vols):
                    fg, dist = preds[(i, name)]
                    pr = instances(m, fg, dist, v["sp"], v["obs"], ft, stt)
                    ms.append(per_plane(v["inst"], pr, v["obs"], v["faint"]) if m == "det2d"
                              else MT.match(v["inst"], pr, mask=v["obs"], ignore=v["faint"]))
                f = _micro_f1(ms)
                scores[f"fg{ft}_seed{stt}"] = round(f, 4)
                if best is None or f > best[0]:
                    best = (f, dict(fg_thr=ft, seed_thr=stt))
        params[m], table[m] = best[1], scores
        log(f"{m}: chose {best[1]} (validation F1@0.5 {best[0]:.3f})")
    return params, dict(objective=OBJECTIVE, n_volumes=len(vols), geometry=geometry, stains=list(G.NUCLEAR),
                        scores=table, chosen=params)


def synthetic(nets, device, params, per_cell=14, workers=8, log=print, geometry="train"):
    from ..evaluate import protocol as P
    res = defaultdict(list)                  # (case, stain, method) -> matches
    vox = defaultdict(lambda: ([], [], []))  # (case, net) -> counts, hists, groups
    meta = []
    t0 = time.time()
    for k, v in enumerate(volumes(EVAL_SEED_BASE, per_cell, workers=workers, geometry=geometry)):
        sc, vx = score_methods(nets, v, device, params)
        for m, r in sc.items():
            res[(v["case"], v["stain"], m)].append((r, v["seed"]))
        for name, (c, h) in vx.items():
            a = vox[(v["case"], name)]
            a[0].append(c)
            a[1].append(h)
            a[2].append(str(v["seed"]))
        meta.append(dict(seed=v["seed"], case=v["case"], stain=v["stain"], n_instances=v["meta"]["n_instances"],
                         n_faint=v["meta"].get("nuclei_faint"),
                         spacing_um=v["meta"]["spacing_um"], diameter_um=v["meta"]["diameter_um"]))
        if (k + 1) % 50 == 0:
            log(f"{k + 1} volumes, {time.time() - t0:.0f} s")
    out = dict(kind="accuracy", truth_source="synthetic", per_cell=per_cell, shape=list(SHAPE), params=params,
               geometry=geometry,
               by_case={}, by_case_stain={}, voxel={})
    methods = sorted({m for (_, _, m) in res})
    for case in CASES:
        out["by_case"][case] = {}
        for m in methods:
            items = [x for st in G.NUCLEAR for x in res.get((case, st, m), [])]
            out["by_case"][case][m] = MT.aggregate([r for r, _ in items], groups=[s for _, s in items], n_boot=500)
            for st in G.NUCLEAR:
                it = res.get((case, st, m), [])
                out["by_case_stain"].setdefault(case, {}).setdefault(st, {})[m] = MT.aggregate([r for r, _ in it])
        for name in nets:
            c, h, g = vox[(case, name)]
            out["voxel"].setdefault(case, {})[name] = P.binary_from_counts(c, h, g, unit="synthetic volume",
                                                                          source="synthetic", n_boot=500)
    out["volumes"] = meta
    return out


# --------------------------------------------------------------------------------------------- negative check

NEGATIVE_SEED_OFFSET = 800_000


def _negative_job(seed):
    """A synthetic LEC volume with bright vessels and no nuclei (lectin is a vessel stain): every detection is false."""
    import dataclasses
    dom = dataclasses.replace(G.DOMAIN, density_factor=(1e-9, 1e-9))
    s = G.generate(seed, SHAPE, PR.load(), "LEC", domain=dom)
    return dict(seed=seed, x=G.view_input(s["image"]), obs=s["observed"], sp=s["spacing_um"], ves=s["vessels"],
                tissue=s["tissue"])


def negative(nets, device, params, per_cell=14, workers=8, max_views=0, log=print):
    """False detections where there are no nuclei (issue #225): on synthetic LEC vessel volumes (truth: no nucleus;
    detections and foreground voxels per mm^3 of tissue, and the share on vessels) and on held-out 000108 LEC views
    (detections per mm^3 of tissue, beside the same models' rate on YO / NN held-out views: indicative, lectin also
    marks some cells)."""
    from . import robust as R
    acc = defaultdict(lambda: dict(n=0, vol_mm3=0.0, fg=0, fg_ves=0, vox=0))
    seeds = [EVAL_SEED_BASE + NEGATIVE_SEED_OFFSET + k for k in range(3 * per_cell)]
    with ProcessPoolExecutor(workers) as ex:
        for v in ex.map(_negative_job, seeds, chunksize=2):
            t = v["tissue"] & v["obs"]
            vol = float(t.sum() * np.prod(v["sp"])) * 1e-9
            for name, net in nets.items():
                fg, dist = predict(net, v["x"], v["sp"], device)
                for m in (("det3d",) if name == "det3d" else ("det2d_link",)):
                    pr = instances(m, fg, dist, v["sp"], v["obs"], **params[m])
                    a = acc[f"synthetic/{m}"]
                    a["n"] += int(len(np.unique(pr[t])) - (0 in pr[t]))
                    a["vol_mm3"] += vol
                    f = (fg > 0.5) & t
                    a["fg"] += int(f.sum())
                    a["fg_ves"] += int((f & v["ves"]).sum())
                    a["vox"] += int(t.sum())
    real = defaultdict(lambda: dict(n=0, vol_mm3=0.0, views=0))
    for st in ("LEC", *G.NUCLEAR):
        for r, img, sp in R.bank_views(stains=(st,), max_views=max_views):
            valid = img > 0
            if valid.sum() < 1000:
                continue
            x = G.view_input(img)
            vol = float(valid.sum() * np.prod(sp)) * 1e-9
            for name, net in nets.items():
                fg, dist = predict(net, x, sp, device)
                for m in (("det3d",) if name == "det3d" else ("det2d_link",)):
                    pr = instances(m, fg, dist, sp, valid, **params[m])
                    a = real[f"{st}/{m}"]
                    a["n"] += int(len(np.unique(pr[valid])) - (0 in pr[valid]))
                    a["vol_mm3"] += vol
                    a["views"] += 1
    out = dict(kind="negative check", synthetic={}, real_heldout_views={},
               note="synthetic LEC: vessels, no nuclei (truth); real: detections per mm^3 of tissue (indicative)")
    for k, a in acc.items():
        out["synthetic"][k] = dict(volumes=len(seeds), detections_per_mm3=a["n"] / max(a["vol_mm3"], 1e-12),
                                   fg_voxel_rate=a["fg"] / max(a["vox"], 1), fg_share_on_vessels=a["fg_ves"] / max(
                                       a["fg"], 1))
    for k, a in real.items():
        out["real_heldout_views"][k] = dict(views=a["views"], detections_per_mm3=a["n"] / max(a["vol_mm3"], 1e-12))
    return out


# --------------------------------------------------------------------------------------------- benchmark


def benchmark(nets, ref_run, device, params, layouts=("masked", "compact"), max_views=0, overrides=(), log=print):
    """Consistency on the #155 held-out views (YO / NN where the nuclei rule is valid)."""
    from .. import cases as CS
    from ..evaluate import cases_bench as CB
    from ..train import augment as A
    from ..train import dense_eval as DE
    from ..train.targets import decode_instances
    ref, _, info = CB.load_net(ref_run, device)
    ref.to(device)
    base = os.path.join(ref_run, "config.yaml")
    rep = dict(kind="consistency_not_accuracy", reference=info, params=params, cases={})
    for case in CS.CASES:
        for layout in layouts:
            if layout == "compact" and case not in ("stack2d_gaps", "plane2d"):
                continue
            dsets, _ = CB.load_case(case, base, overrides, layout)
            key = f"{case} {layout}"
            rep["cases"][key] = {}
            pooled = defaultdict(lambda: defaultdict(lambda: dict(counts=[], hists=[], groups=[], match=[])))
            n_pooled = 0
            for split, ds in dsets.items():
                acc = defaultdict(lambda: defaultdict(lambda: dict(counts=[], hists=[], groups=[], match=[])))
                n = 0
                idx = [j for j in range(len(ds.rows)) if ds.maker.nuclei_valid(ds.rows[j])]
                for j in idx[:max_views] if max_views else idx:
                    r = ds.rows[j]
                    var = r["case"]["variant"]
                    v = ds.view(j)
                    arrays, _ = ds.view_targets(j, v, instances=True)
                    vc, ac, spc, obs = ds.apply_case(j, v, arrays)
                    kept = (ac["present"] > 0) & obs
                    if not kept.any():
                        continue
                    n += 1
                    rule_inst = np.where(kept, ac["nuc_inst"], 0)
                    g = CB._acq(r)
                    pr_ref = DE.predict(ref, ds.normalize(vc, r), spc, device)
                    ref_inst = decode_instances(pr_ref["nuc_fg"], pr_ref["nuc_dist"], spc)
                    xs = A.normalize(vc, r.get("p01"), r.get("p99"))
                    outs = {"baseline (pseudo-label model)": (pr_ref["nuc_fg"], ref_inst)}
                    for name, net in nets.items():
                        fg, dist = predict(net, xs, spc, device)
                        for m in (("det3d",) if name == "det3d" else ("det2d", "det2d_link")):
                            outs[m] = (fg, instances(m, fg, dist, spc, obs, **params[m]))
                    t_rule, t_ref = ac["nuc_fg"] > 0, pr_ref["nuc_fg"] > 0.5
                    for m, (fg, inst) in outs.items():
                        a = acc[var][m]
                        a["counts"].append(DE._counts(fg[kept] > 0.5, t_rule[kept]))
                        a["hists"].append(DE._hist(fg[kept], t_rule[kept]))
                        a["groups"].append(g)
                        mt_rule = per_plane(rule_inst, inst, kept) if m == "det2d" else MT.match(rule_inst, inst,
                                                                                                 mask=kept)
                        a["match"].append(mt_rule)
                        if not m.startswith("baseline"):
                            a.setdefault("vs_ref", []).append(DE._counts(fg[kept] > 0.5, t_ref[kept]))
                for var, ms in acc.items():
                    for m, a in ms.items():
                        for k2, v2 in a.items():
                            pooled[var][m].setdefault(k2, []).extend(v2)
                n_pooled += n
                rep["cases"][key][split] = dict(views=n, variants=_bench_sections(acc))
                log(f"{key} {split}: {n} views")
            # both held-out splits together (two donors' acquisitions; each split alone has under 30 nuclei views)
            rep["cases"][key]["pooled"] = dict(views=n_pooled, variants=_bench_sections(pooled))
    return rep


def _bench_sections(acc):
    from ..evaluate import protocol as P
    sec = {}
    for var, ms in acc.items():
        sec[var] = {}
        for m, a in ms.items():
            d = dict(vs_rule_voxel=P.binary_from_counts(a["counts"], a["hists"], a["groups"], unit="acquisition",
                                                        source="program", n_boot=300),
                     vs_rule_instances=MT.aggregate(a["match"]))
            if a.get("vs_ref"):
                d["vs_baseline_voxel"] = P.binary_from_counts(a["vs_ref"], None, None, source="model")
            sec[var][m] = d
    return sec


INPUT_VERSION = "view_input/1"     # the input normalization evaluation uses (generator.view_input)


def net_hashes(runs):
    """{name: sha256 of the run's newest checkpoint file} (what a saved selection or report was computed with)."""
    import hashlib
    from ..train.loop import latest_checkpoint
    out = {}
    for name, rd in runs.items():
        ck = latest_checkpoint(rd)
        if ck is None:
            raise FileNotFoundError(f"{rd}: no checkpoint")
        h = hashlib.sha256()
        with open(ck, "rb") as f:
            for b in iter(lambda: f.read(1 << 20), b""):
                h.update(b)
        out[name] = h.hexdigest()
    return out


def _reuse(path, key):
    """The saved JSON at ``path`` when it was made with ``key`` (the networks' hashes, the input version, ...), else None
    (restart-safe without reusing results of other networks)."""
    if not os.path.exists(path):
        return None
    with open(path) as f:
        d = json.load(f)
    return d if d.get("key") == key else None


def load_nets(runs, device):
    from ..evaluate import cases_bench as CB
    nets = {}
    for name, rd in runs.items():
        net, _, _ = CB.load_net(rd, device)
        nets[name] = net.to(device).eval()
    return nets


def main(argv=None):
    import torch
    ap = argparse.ArgumentParser(prog="python -m hwseg.synth.evaluate", description=__doc__.split("\n\n")[0])
    ap.add_argument("--det3d", required=True)
    ap.add_argument("--det2d", required=True)
    ap.add_argument("--ref", help="run directory of the pseudo-label model (the benchmark's reference)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--per-cell", type=int, default=21,
                    help="volumes per case and stain (21: 42 per case over YO and NN, at least 30 with truth)")
    ap.add_argument("--val-per-cell", type=int, default=2)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--bench", action="store_true")
    ap.add_argument("--geometry", default="train", choices=sorted(GEOMETRIES),
                    help="heldout: nuclei shapes and densities outside the training ranges (synthetic-heldout.json)")
    ap.add_argument("--val-geometry", default="train",
                    help="validation volumes for the decoding thresholds (the model's training ranges; a comma list "
                         "pools several, e.g. train,wide)")
    ap.add_argument("--negative", action="store_true", help="false detections on LEC (vessel) views (negative.json)")
    ap.add_argument("--max-views", type=int, default=0)
    ap.add_argument("overrides", nargs="*")
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    nets = load_nets({"det3d": a.det3d, "det2d": a.det2d}, device)
    key = dict(nets=net_hashes({"det3d": a.det3d, "det2d": a.det2d}), input=INPUT_VERSION,
               val_geometry=a.val_geometry, stains=list(G.NUCLEAR))
    pfile = os.path.join(a.out, "params.json")
    sel = _reuse(pfile, key)
    if sel is not None:
        params = sel["chosen"]
    else:
        params, sel = choose_params(nets, device, a.val_per_cell, a.workers, geometry=a.val_geometry)
        with open(pfile, "w") as f:
            json.dump(dict(sel, key=key), f, indent=1)
    sfile = os.path.join(a.out, "synthetic.json" if a.geometry == "train" else f"synthetic-{a.geometry}.json")
    if _reuse(sfile, dict(key, params=params, per_cell=a.per_cell)) is None:
        rep = synthetic(nets, device, params, a.per_cell, a.workers, geometry=a.geometry)
        with open(sfile, "w") as f:
            json.dump(dict(rep, key=dict(key, params=params, per_cell=a.per_cell)), f, indent=1, default=str)
    if a.negative:
        nfile = os.path.join(a.out, "negative.json")
        if _reuse(nfile, dict(key, params=params)) is None:
            rep = negative(nets, device, params, a.per_cell, a.workers, max_views=a.max_views)
            with open(nfile, "w") as f:
                json.dump(dict(rep, key=dict(key, params=params)), f, indent=1, default=str)
    if a.bench:
        rep = benchmark(nets, a.ref, device, params, max_views=a.max_views, overrides=a.overrides)
        with open(os.path.join(a.out, "benchmark.json"), "w") as f:
            json.dump(rep, f, indent=1, default=str)


if __name__ == "__main__":
    main()
