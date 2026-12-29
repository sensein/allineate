"""Validation and production runs of the zoom-aware labels (issue #209, stage 1).

* ``phantom_eval``: accuracy on ``phantom.density_phantom`` (known truth): coarse background / gray / white matter,
  the same labels upsampled to the fine grid, and depth bands, per stain kind, against the trivial baseline, the
  #202 default (intensity-only split, per-stain intensity sign), the old #172/#187 pipeline and ablations. Phantom
  sets: a tuning set (crown, seeds 0-3, the only phantoms looked at while building), held-out crowns (seeds
  100-119: new geometry and new noise) and a held-out family (sulcal fundus, seeds 200-209, never seen).
* ``myelin_eval``: white matter against MBP and SMI312 in the same sample and session (two samples), with plane and
  1 mm block bootstrap intervals. The reference is an Otsu split of a myelin / axon stain: a white-matter reference,
  not an annotation.
* ``run_group``: labels of every bank view of one centre (all pyramid levels), with figures and provenance;
  restart-safe (a finished group is skipped).

Agreement between pipelines (the old rule against the new one, YO against NN of the same session) is reported as
consistency, never as accuracy."""
from __future__ import annotations

import json
import os
import time

import numpy as np

from . import density as D
from . import normalize as N
from . import zoomlabels as ZL

CLASS3 = ["background", "gray_matter", "white_matter"]
STAIN_OF_KIND = {"nuclear": "YO", "neuronal": "NN"}       # the declared #202 rule for each phantom stain kind


def _json(o):
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, (np.bool_,)):
        return bool(o)
    return str(o)


def _report(truth, pred, names):
    from ..evaluate import metrics as M
    r = M.classification_report(np.asarray(truth, int), np.asarray(pred, int), names=names)
    return dict(balanced_accuracy=r["balanced_accuracy"], macro_f1=r["macro_f1"], mcc=r["mcc"],
                accuracy=r["accuracy"], majority_accuracy=r["majority_accuracy"],
                prevalence=r["prevalence"], per_class={k: {m: r["per_class"][k][m] for m in
                                                           ("precision", "recall", "f1", "support")}
                                                       for k in names}, confusion=r["confusion"])


def detect_and_map(l, spacing, valid=None, planes=None, smooth_um=ZL.COARSE_SMOOTH_UM):
    """Blobs, per-plane tissue and density maps of a fine grid."""
    sp = np.asarray(spacing, np.float64)
    x = np.asarray(l, np.float64)
    v = N.valid_mask(x) if valid is None else np.asarray(valid, bool)
    planes = list(range(x.shape[0])) if planes is None else list(planes)
    tis = np.zeros(x.shape, bool)
    for z in planes:
        tis[z] = D.plane_tissue(x[z], v[z])
    det = D.detect(x, sp, valid=v, tissue=tis, planes=planes)
    maps = D.density_maps(det, x.shape, sp, tis, smooth_um=smooth_um, planes=planes, valid=v)
    return det, maps, tis


# -------------------------------------------------------------------------------------------------- phantoms

def phantom_sets():
    """Phantom sets: with white matter (tuning crown 0-3; held-out crown 100-119; held-out family fundus 200-209)
    and without (``nowm``: the same seeds, homogeneous and laminar; the crown 0-3 no-white-matter cases are the
    tuning set of the naming test)."""
    out = {"tuning (crown)": dict(family="crown", seeds=tuple(range(0, 4))),
           "held-out crown": dict(family="crown", seeds=tuple(range(100, 120))),
           "held-out family (fundus)": dict(family="fundus", seeds=tuple(range(200, 210)))}
    for k in NOWM_KINDS:
        out[f"no-WM {k}, tuning (crown)"] = dict(family="crown", seeds=tuple(range(0, 4)), nowm=k)
        out[f"no-WM {k}, held-out crown"] = dict(family="crown", seeds=tuple(range(100, 120)), nowm=k)
        out[f"no-WM {k}, held-out family (fundus)"] = dict(family="fundus", seeds=tuple(range(200, 210)), nowm=k)
    return out


def _coarse_pred(lab_region):
    """Region labels (0 bg, 1 undecided tissue, 2 GM, 3 WM) to the 3-class scoring labels; undecided tissue is
    scored as gray matter, as the #202 labels count it."""
    out = np.zeros(lab_region.shape, np.int8)
    out[lab_region == 1] = 1
    out[lab_region == 2] = 1
    out[lab_region == 3] = 2
    return out


def _labels202(run):
    res = run["result"]
    v = run["norm"]["valid"]
    lab = np.zeros(v.shape, np.int8)
    tis = (res["phi_pial"] < 0) & v
    lab[tis] = 1
    if np.isfinite(res["phi_wm"]).all():
        lab[tis & (res["phi_wm"] < 0)] = 2
    return lab


def _score_coarse(c, pred, phi_wm, decided=None):
    from .contrast import boundary_distance_stats
    ok = c["labels"] >= 0
    out = _report(c["labels"][ok], pred[ok], CLASS3)
    if decided is not None:
        m = ok & decided
        out["decided_fraction_of_tissue"] = float((decided & ok & (c["labels"] > 0)).sum() /
                                                  max((ok & (c["labels"] > 0)).sum(), 1))
        out["decided_only"] = _report(c["labels"][m], pred[m], CLASS3) if m.sum() > 16 else None
    if phi_wm is not None and np.isfinite(phi_wm).all() and (phi_wm < 0).any():
        out["wm_boundary_um"] = boundary_distance_stats(phi_wm, c["sd_wm"], c["spacing"])["mean"]
    else:
        out["wm_boundary_um"] = None
    out["wm_named"] = bool(pred[ok].max(initial=0) == 2)
    tt = ok & (c["labels"] > 0)
    out["wm_fraction_of_tissue"] = float((pred[tt] == 2).mean()) if tt.any() else None
    # gray vs white only, inside the true tissue (balanced accuracy over the true classes present there)
    gw = _report(c["labels"][tt], pred[tt], CLASS3) if tt.sum() > 16 else None
    out["gw_balanced_accuracy"] = gw["balanced_accuracy"] if gw else None
    out["gw_per_class"] = gw["per_class"] if gw else None
    return out


def _bands_score(truth_band, pred_band, mask, true_edges, pred_bounds, thickness_um):
    """Per-band numbers over ``mask`` (true gray matter with data). Classes: "none" (no band predicted) and band
    1..M; balanced accuracy and macro-F1 are over the true bands. Boundary error: for each internal true boundary
    the distance (um, normalized depth x thickness) to the nearest predicted one."""
    t = truth_band[mask].astype(int)
    p = pred_band[mask].astype(int)
    M = int(max(t.max(initial=0), p.max(initial=0)))
    names = ["none"] + [f"band {i}" for i in range(1, M + 1)]
    out = _report(t, p, names)
    tb = np.asarray(true_edges[1:-1], np.float64)
    pb = np.asarray(pred_bounds, np.float64)
    if tb.size and pb.size:
        out["boundary_error_um"] = float(np.mean([np.min(np.abs(pb - b)) for b in tb]) * thickness_um)
    else:
        out["boundary_error_um"] = None
    out["k_true"] = int(len(true_edges) - 1)
    out["k_pred"] = int(len(pred_bounds) + 1) if pred_band.any() else 0
    return out


NOWM_KINDS = ("homogeneous", "laminar")


def nowm_geometry(seed, family, kind, coarse_shape=(4, 96, 96), coarse_spacing=(82.048, 116.0, 82.048)):
    """Geometry overrides for a phantom without white matter (#209 review): "homogeneous" = one gray-matter band
    over the whole tissue (thickness 1e6 um); "laminar" = the seed's bands, with the cortex thicker than the box
    reaches, so the bands are there (including a sparse one) but no white matter is."""
    from . import phantom as PH
    if kind == "homogeneous":
        return dict(thickness_um=1e6)
    g = PH.draw_density_geometry(seed, family)
    span = float(min(coarse_shape[1] * coarse_spacing[1], coarse_shape[2] * coarse_spacing[2]))
    if family == "crown":
        return dict(thickness_um=float(g["r_pial_frac"] * span) * 1.0001)
    return dict(thickness_um=1.6 * float(max(coarse_shape[1] * coarse_spacing[1], coarse_shape[2] * coarse_spacing[2])))


def split_maps(det, shape, spacing, tissue, valid, factors, out_shape, planes=None, smooth_um=ZL.COARSE_SMOOTH_UM):
    """Coarse density maps of the two random halves of the cells (``density.split_detections``)."""
    out = []
    for h in D.split_detections(det):
        out.append(D.to_grid(D.density_maps(h, shape, spacing, tissue, smooth_um=smooth_um, planes=planes,
                                            valid=valid), factors, out_shape))
    return tuple(out)


def phantom_case(seed, family, stride=4, nowm=None):
    """Every method on one density phantom; returns a list of rows. ``nowm``: one of ``NOWM_KINDS`` for a phantom
    without white matter (coarse calls only: the false-positive rate of naming)."""
    from . import phantom as PH
    from . import pipeline as PL
    ph = PH.density_phantom(seed, family, **(nowm_geometry(seed, family, nowm) if nowm else {}))
    f, c, g = ph["fine"], ph["coarse"], ph["geometry"]
    fac = ph["factor"]
    csp, fsp = np.asarray(c["spacing"]), np.asarray(f["spacing"])
    stain = STAIN_OF_KIND[g["stain"]]
    t0 = time.time()
    det, maps, ftis = detect_and_map(f["l"], fsp, valid=f["valid"])
    cmaps = D.to_grid(maps, (1, fac, fac), c["l"].shape)
    halves = split_maps(det, f["l"].shape, fsp, ftis, f["valid"], (1, fac, fac), c["l"].shape)
    base = dict(seed=seed, family=family, no_wm=nowm, stain_kind=g["stain"], stain_rule=stain,
                geometry={k: g[k] for k in ("thickness_um", "wm_offset", "wm_density", "edge_um", "edge_drop")},
                k_true=len(g["band_fractions"]), blobs=int(det["z"].size), detect_seconds=round(time.time() - t0, 1))
    rows = []
    new = ZL.coarse_labels(c["l"], csp, stain, cmaps, split=halves)
    base["naming"] = {k: new["naming"].get(k) for k in ("effect", "depth_ratio", "deepest_fraction", "log_drop",
                                                         "passed", "validated")}
    base["naming_same_cells_effect"] = (new["naming"].get("same_cells") or {}).get("effect")
    p202 = PL.run_view(c["l"], csp, stain)
    old = PL.old_view(c["l"], csp)
    tis_new = (new["phi_pial"] < 0) & new["norm"]["valid"]
    # coarse coherence numbers: how the classes really differ on this phantom (data, not a decision)
    ok = c["labels"] >= 0
    gmv, wmv = c["l"][ok & (c["labels"] == 1)], c["l"][ok & (c["labels"] == 2)]
    base["true_wm_minus_gm_log"] = float(np.median(wmv) - np.median(gmv)) if wmv.size and gmv.size else None
    dec_new = np.isin(new["labels"], (0, 2, 3))
    methods = {}
    methods["trivial: all tissue gray matter"] = (tis_new.astype(np.int8), None, None)
    methods["old (#172/#187)"] = (old["labels"], old["phi_wm"], None)
    methods["#202 default (intensity split, intensity-sign naming)"] = (_labels202(p202), p202["result"]["phi_wm"],
                                                                         None)
    # ablations: the #202 split named by density; the density split named by the intensity sign
    from .zoomlabels import name_by_density
    ld = np.log1p(np.maximum(cmaps["large_density"], 0))
    r2 = p202["result"]
    t2 = (r2["phi_pial"] < 0) & p202["norm"]["valid"]
    in2 = (r2["phi_in"] < 0) & t2
    deep2 = t2 & ~r2["band"]
    call2, _ = name_by_density(np.where(np.isfinite(ld), ld, np.nan), in2 & deep2, t2 & ~in2 & deep2)
    lab2 = t2.astype(np.int8)
    if call2:
        lab2[in2] = 2
    methods["#202 split, density naming"] = (lab2, r2["phi_in"] if call2 else None, None)
    ic = new["intensity_check"]
    labi = tis_new.astype(np.int8)
    if ic.get("rule_names_wm"):
        labi[(new["phi_in"] < 0) & tis_new] = 2
    methods["density split, intensity-sign naming"] = (labi, new["phi_in"] if ic.get("rule_names_wm") else None, None)
    methods["new (density split, density naming)"] = (_coarse_pred(new["labels"]),
                                                      new["phi_wm"] if new["call"] else None, dec_new)
    for name, (pred, phi_wm, dec) in methods.items():
        sc = _score_coarse(c, pred, phi_wm, dec)
        rows.append(dict(base, task="coarse GM/WM", method=name, **sc))
    if nowm:
        print(family, seed, nowm, g["stain"], "named" if new["call"] else "not named", base["naming"], flush=True)
        return rows, dict(ph=ph, new=new, p202=p202, cmaps=cmaps, det=det)
    # the new labels on the fine grid (upsampled level sets), every ``stride``-th pixel
    sl = (slice(None), slice(0, None, stride), slice(0, None, stride))
    fl = f["labels"][sl]
    phi_p, _ = ZL.resample(new["phi_pial"], csp, (0, 0, 0), fl.shape, fsp * [1, stride, stride], (0, 0, 0), order=1,
                           cval=np.inf)
    phi_w, _ = ZL.resample(new["phi_wm"], csp, (0, 0, 0), fl.shape, fsp * [1, stride, stride], (0, 0, 0), order=1,
                           cval=np.inf)
    fp = np.where(phi_p < 0, np.where(phi_w < 0, 2, 1), 0)
    okf = fl >= 0
    rows.append(dict(base, task="fine GM/WM (upsampled)", method="new (density split, density naming)",
                     **_report(fl[okf], fp[okf], CLASS3)))
    # depth bands on the fine grid
    fctx = ZL.fine_context(new, f["l"], fsp, (0, 0, 0), csp, (0, 0, 0), det, valid=f["valid"])
    tgm = (f["labels"] == 1)
    edges = np.asarray(f["band_edges"])
    th = g["thickness_um"]
    variants = {}
    if new["call"] == "white_matter":
        variants["new (density change points)"] = (fctx["band"], fctx["record"].get("boundaries", []))
        k_new = max(1, len(fctx["record"].get("boundaries", [])) + 1)
        eq = list(np.linspace(0, 1, k_new + 1)[1:-1])
        variants["equal thickness, same K as new"] = (ZL.band_map(fctx["depth"], fctx["gm"], eq), eq)
        sm = N.norm_smooth(f["l"], f["valid"], (0.0, 50.0 / fsp[1], 50.0 / fsp[2]))
        bi, ri = ZL.depth_bands(fctx["depth"], fctx["gm"], det, fsp, intensity=sm, profile_mask=fctx["profile_gm"])
        variants["intensity change points"] = (bi, ri.get("boundaries", []))
    else:
        for v_ in ("new (density change points)", "equal thickness, same K as new", "intensity change points"):
            variants[v_] = (np.zeros(f["l"].shape, np.uint8), [])
    tdepth = np.where(tgm, f["depth"], np.nan)
    bt, rt = ZL.depth_bands(tdepth, tgm & f["valid"], det, fsp,
                            profile_mask=tgm & f["valid"] & (f["sd_pial"] < -D.EDGE_MARGIN_UM)
                            & ZL.reliable_depth(f["valid"], fsp, -f["sd_pial"], f["sd_wm"]))
    variants["density change points, true surfaces"] = (bt, rt.get("boundaries", []))
    K = len(edges) - 1
    eqk = list(np.linspace(0, 1, K + 1)[1:-1])
    variants["equal thickness, true K (oracle)"] = (ZL.band_map(tdepth, tgm, eqk), eqk)
    tb = f["band"][tgm & f["valid"]]
    maj = int(np.bincount(tb).argmax()) if tb.size else 1
    variants["trivial: majority band"] = (np.where(tgm, maj, 0).astype(np.uint8), [])
    mask = (tgm & f["valid"])[sl]
    for name, (bm, bnd) in variants.items():
        sc = _bands_score(f["band"][sl], np.asarray(bm)[sl], mask, edges, bnd, th)
        rows.append(dict(base, task="depth bands", method=name, **sc))
    print(family, seed, g["stain"], "named" if new["call"] else "not named", "K", K,
          fctx["record"].get("K"), round(time.time() - t0, 1), flush=True)
    return rows, dict(ph=ph, new=new, p202=p202, fctx=fctx, cmaps=cmaps, det=det)


def _ms(xs):
    xs = [float(x) for x in xs if x is not None and np.isfinite(x)]
    if not xs:
        return dict(mean=None, sd=None, n=0)
    return dict(mean=float(np.mean(xs)), sd=float(np.std(xs, ddof=1)) if len(xs) > 1 else 0.0, n=len(xs))


def summarize(rows, by=("set", "task", "method")):
    """Mean +- SD over phantoms of every numeric score, per group of ``by`` keys."""
    from collections import defaultdict
    g = defaultdict(list)
    for r in rows:
        g[tuple(r.get(k) for k in by)].append(r)
    out = []
    for key, rs in g.items():
        e = dict(zip(by, key), n=len(rs))
        for m in ("balanced_accuracy", "macro_f1", "mcc", "wm_boundary_um", "boundary_error_um",
                  "decided_fraction_of_tissue", "gw_balanced_accuracy", "wm_fraction_of_tissue"):
            e[m] = _ms([r.get(m) for r in rs])
        e["wm_named"] = (sum(bool(r.get("wm_named")) for r in rs if "wm_named" in r)
                         if any("wm_named" in r for r in rs) else None)
        names = sorted({k for r in rs for k in r.get("per_class", {})})
        e["f1"] = {k: _ms([r["per_class"].get(k, {}).get("f1") for r in rs if r["per_class"].get(k, {}).get(
            "support")]) for k in names}
        e["prevalence"] = {k: _ms([r["prevalence"].get(k) for r in rs if k in r["prevalence"]]) for k in names}
        if rs[0].get("k_true") is not None and "k_pred" in rs[0]:
            e["k_abs_error"] = _ms([abs(r["k_pred"] - r["k_true"]) for r in rs])
        out.append(e)
    return out


def phantom_eval(sets=None, out=None):
    """``phantom_case`` over ``phantom_sets`` (restart-safe per phantom when ``out`` is given)."""
    sets = sets or phantom_sets()
    rows = []
    for sname, spec in sets.items():
        for seed in spec["seeds"]:
            tag = f"-nowm-{spec['nowm']}" if spec.get("nowm") else ""
            path = os.path.join(out, "cases", f"{spec['family']}-{seed}{tag}.json") if out else None
            if path and os.path.exists(path):
                with open(path) as fh:
                    rs = json.load(fh)
            else:
                rs, _ = phantom_case(seed, spec["family"], nowm=spec.get("nowm"))
                if path:
                    os.makedirs(os.path.dirname(path), exist_ok=True)
                    with open(path + ".tmp", "w") as fh:
                        json.dump(rs, fh, default=_json)
                    os.replace(path + ".tmp", path)
            for r in rs:
                r["set"] = sname
            rows += rs
    rec = dict(issue=209, kind="accuracy", truth="synthetic (phantom.density_phantom)", sets={
        k: dict(v, seeds=list(v["seeds"])) for k, v in sets.items()}, rows=rows)
    # fundus seed 200 was run twice in smoke tests before tuning was finished: also report the set without it
    extra = [dict(r, set=r["set"] + ", seed 200 excluded") for r in rows
             if r["set"] == "held-out family (fundus)" and r["seed"] != 200]
    rows += extra
    from . import phantom as PH
    rec["provenance"] = ZL.provenance(ZL.params_record(), dict(generator="phantom.density_phantom",
                                                               generator_version=PH.DENSITY_PHANTOM_VERSION))
    rec["summary"] = summarize(rows)
    rec["summary_by_stain"] = summarize(rows, by=("set", "stain_kind", "task", "method"))
    return rec


# ---------------------------------------------------------------------------------------------------- figures

def _plt():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    return plt


def phantom_figure(cases, path, plane=1):
    """One row per phantom case (``phantom_case``'s second output): coarse log counts with the true (white) and new
    (cyan) white-matter boundaries, the coarse large-cell density, truth, the #202 default labels, the new labels,
    the fine image crop with blobs, true and new depth bands, and the depth profile with true (white) and found
    (red) band boundaries."""
    plt = _plt()
    from matplotlib.colors import ListedColormap
    cm3 = ListedColormap(["#222222", "#d9a441", "#4a7fd6"])
    cm4 = ListedColormap(["#222222", "#777777", "#d9a441", "#4a7fd6"])
    n = len(cases)
    fig, axs = plt.subplots(n, 8, figsize=(17.0, 2.3 * n), dpi=72, squeeze=False)
    for row, x in zip(axs, cases):
        ph, new, p202, fctx, cm = x["ph"], x["new"], x["p202"], x["fctx"], x["cmaps"]
        c, f, g = ph["coarse"], ph["fine"], ph["geometry"]
        asp = c["spacing"][1] / c["spacing"][2]
        ax = row[0]
        ax.imshow(c["l"][plane], cmap="gray", aspect=asp, interpolation="nearest")
        ax.contour(c["sd_wm"][plane], [0], colors="w", linewidths=0.6)
        if new["call"]:
            ax.contour(new["phi_wm"][plane], [0], colors="c", linewidths=0.7)
        ax.set_title(f"{g['family']} {ph['seed']} ({g['stain']}): WM-GM {g['wm_offset']:+.2f} bg", fontsize=6)
        row[1].imshow(np.log1p(np.nan_to_num(cm["large_density"][plane])), aspect=asp, interpolation="nearest")
        row[1].set_title("large-cell density (log)", fontsize=6)
        row[2].imshow(np.where(c["labels"][plane] < 0, np.nan, c["labels"][plane]), cmap=cm3, vmin=0, vmax=2,
                      aspect=asp, interpolation="nearest")
        row[2].set_title("truth", fontsize=6)
        row[3].imshow(_labels202(p202)[plane], cmap=cm3, vmin=0, vmax=2, aspect=asp, interpolation="nearest")
        row[3].set_title("#202 default", fontsize=6)
        row[4].imshow(new["labels"][plane], cmap=cm4, vmin=0, vmax=3, aspect=asp, interpolation="nearest")
        row[4].set_title("new (grey = undecided)", fontsize=6)
        fsp = f["spacing"]
        tb = np.where(f["band"][plane] > 0, f["band"][plane], np.nan)[::4, ::4]
        pb = np.where(fctx["band"][plane] > 0, fctx["band"][plane], np.nan)[::4, ::4]
        row[5].imshow(tb, cmap="tab10", vmin=0.5, vmax=10.5, aspect=fsp[1] / fsp[2], interpolation="nearest")
        row[5].set_title(f"true depth bands (K={len(f['band_edges']) - 1})", fontsize=6)
        row[6].imshow(pb, cmap="tab10", vmin=0.5, vmax=10.5, aspect=fsp[1] / fsp[2], interpolation="nearest")
        row[6].set_title(f"found depth bands (K={fctx['record'].get('K', 0)})", fontsize=6)
        ax = row[7]
        pr = fctx["record"].get("profile")
        if pr:
            e = np.asarray(pr["edges"])
            P = np.asarray(pr["P"])
            mid = 0.5 * (e[1:] + e[:-1])
            ax.plot(mid, P[:, 0], "k-", lw=0.8, label="log density")
            ax2 = ax.twinx()
            ax2.plot(mid, P[:, 1], "m-", lw=0.8, label="large fraction")
            ax2.tick_params(labelsize=5)
            for b in f["band_edges"][1:-1]:
                ax.axvline(b, color="0.6", lw=1.5)
            for b in fctx["record"].get("boundaries", []):
                ax.axvline(b, color="r", lw=0.7, ls="--")
            ax.set_xlabel("normalized depth (found surfaces)", fontsize=5)
        ax.set_title("profile: grey true, red found", fontsize=6)
        ax.tick_params(labelsize=5)
        for a in row[:7]:
            a.set_xticks([])
            a.set_yticks([])
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


# ------------------------------------------------------------------------------------------- reading real data

def read_planes(slab, level, box, step=ZL.PLANE_STEP, tile=512, workers=8):
    """Every ``step``-th plane (starting at ``step // 2``) of ``box`` ((z0, z1), (y0, y1), (x0, x1)) at ``level`` of
    a ``data.StreamedSlab``, read in y-x tiles by ``workers`` threads (log(I + 1), float32, 0 without data).
    Returns (array, plane indices within the box)."""
    from concurrent.futures import ThreadPoolExecutor
    (z0, z1), (y0, y1), (x0, x1) = box
    planes = list(range(step // 2, z1 - z0, step))
    out = np.zeros((len(planes), y1 - y0, x1 - x0), np.float32)
    zc = 128
    jobs = [(zz, yy, xx) for zz in range(z0, z1, zc) for yy in range(y0, y1, tile) for xx in range(x0, x1, tile)]

    def one(j):
        zz, yy, xx = j
        ze, ye, xe = min(zz + zc, z1), min(yy + tile, y1), min(xx + tile, x1)
        sel = [i for i, p in enumerate(planes) if zz <= z0 + p < ze]
        if not sel:
            return
        a = slab.crop(level, (zz, ze), (yy, ye), (xx, xe))
        for i in sel:
            out[i, yy - y0:ye - y0, xx - x0:xe - x0] = a[z0 + planes[i] - zz]
    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(one, jobs))
    return out, planes


def _box_at(org_um, shape, spacing, L):
    """A physical box (corner ``org_um``, ``shape`` voxels of ``spacing``) in voxels of a slab level ``L``."""
    spf = np.asarray(L.spacing_um, np.float64)
    i0 = np.round((np.asarray(org_um) - np.asarray(L.tr)) / spf).astype(int)
    n = np.round(np.asarray(shape) * np.asarray(spacing) / spf).astype(int)
    lo = np.maximum(i0, 0)
    hi = np.minimum(i0 + n, np.asarray(L.shape))
    return tuple((int(a), int(b)) for a, b in zip(lo, hi)), np.asarray(L.tr) + lo * spf


def build_context(l_coarse, sp_coarse, org_coarse, stain, slab, fine_level=ZL.FINE_LEVEL, step=ZL.PLANE_STEP,
                  seam_rows=None, log=print):
    """Coarse labels and the fine context of one coarse view: reads every ``step``-th plane of the view's box at
    ``fine_level`` of ``slab``, detects blobs, reduces the density maps onto the coarse grid, runs
    ``zoomlabels.coarse_labels`` and ``zoomlabels.fine_context``. Returns (ctx, det, record)."""
    t0 = time.time()
    sp = np.asarray(sp_coarse, np.float64)
    if stain not in ZL.CELL_STAINS:
        # a vasculature stain (LEC): no blobs (they would be vessels, not cells), coarse tissue labels only
        coarse = ZL.coarse_labels(l_coarse, sp, stain, {}, seam_rows=seam_rows)
        ctx = dict(coarse=coarse, coarse_spacing=sp, coarse_origin=np.asarray(org_coarse, np.float64), fine=None,
                   fine_spacing=sp, fine_origin=np.asarray(org_coarse, np.float64), cmaps={}, fine_l=None)
        det = {k: np.zeros(0) for k in ("z", "y", "x", "diameter_um", "response")}
        det["record"] = dict(skipped=f"{stain} is not a cell stain")
        rec = dict(skipped=det["record"]["skipped"], seconds=dict(coarse=round(time.time() - t0, 1)))
        log(f"context: {stain} is not a cell stain; tissue labels only ({rec['seconds']['coarse']} s)")
        return ctx, det, rec
    Lf = slab.levels[fine_level]
    box, org_f = _box_at(org_coarse, np.shape(l_coarse), sp, Lf)
    f, planes = read_planes(slab, fine_level, box, step=step)
    spf = np.asarray(Lf.spacing_um, np.float64) * [step, 1, 1]
    org_f = org_f + np.array([(step // 2) * Lf.spacing_um[0], 0.0, 0.0])
    t1 = time.time()
    v = N.valid_mask(f)
    tis = np.zeros(f.shape, bool)
    for z in range(f.shape[0]):
        tis[z] = D.plane_tissue(f[z].astype(np.float64), v[z])
    det = D.detect(f, spf, valid=v, tissue=tis)
    t2 = time.time()
    fac = np.round(sp / spf).astype(int)
    off = np.round((org_f - np.asarray(org_coarse)) / spf).astype(int)
    if (off != 0).any() and (np.abs(off) > 0).any():
        log(f"fine box offset {off.tolist()} voxels from the coarse corner (clipped at the slab edge)")
    cmaps = D.density_maps(det, f.shape, spf, tis, smooth_um=ZL.COARSE_SMOOTH_UM, valid=v,
                           reduce=(fac, np.shape(l_coarse))) if (off == 0).all() else \
        D.to_grid(D.density_maps(det, f.shape, spf, tis, smooth_um=ZL.COARSE_SMOOTH_UM, valid=v), fac,
                  np.shape(l_coarse))
    halves = []
    for h in D.split_detections(det):
        halves.append(D.density_maps(h, f.shape, spf, tis, smooth_um=ZL.COARSE_SMOOTH_UM, valid=v,
                                     reduce=(fac, np.shape(l_coarse))) if (off == 0).all() else
                      D.to_grid(D.density_maps(h, f.shape, spf, tis, smooth_um=ZL.COARSE_SMOOTH_UM, valid=v), fac,
                                np.shape(l_coarse)))
    coarse = ZL.coarse_labels(l_coarse, sp, stain, cmaps, seam_rows=seam_rows, split=tuple(halves))
    t3 = time.time()
    fine = ZL.fine_context(coarse, f, spf, org_f, sp, org_coarse, det, valid=v)
    t4 = time.time()
    ctx = dict(coarse=coarse, coarse_spacing=sp, coarse_origin=np.asarray(org_coarse, np.float64), fine=fine,
               fine_spacing=spf, fine_origin=org_f, cmaps=cmaps, fine_l=f)
    rec = dict(fine_level=fine_level, plane_step=step, fine_box=box, fine_shape=list(f.shape),
               fine_spacing_um=spf.tolist(), detect=det["record"],
               seconds=dict(read=round(t1 - t0, 1), detect=round(t2 - t1, 1), coarse=round(t3 - t2, 1),
                            fine=round(t4 - t3, 1)))
    log(f"context: read {rec['seconds']['read']} s, detect {rec['seconds']['detect']} s, coarse "
        f"{rec['seconds']['coarse']} s, fine {rec['seconds']['fine']} s; {det['record']['blobs']} blobs")
    return ctx, det, rec


def group_rows(man, view_id):
    """{level: manifest row} of every view of the zoom stack ``view_id`` belongs to."""
    pre = view_id.rsplit("-L", 1)[0]
    return {int(r["level"]): r for k, r in man.items() if k.rsplit("-L", 1)[0] == pre}


def _origin(row):
    return np.array([float(row[f"origin_{a}_um"]) for a in "zyx"])


def run_group(view_id, man, bank, assets, out, coarse_level=5, stain=None, figure=True, log=print):
    """Labels of every view of the zoom stack of ``view_id`` (see the module docstring). ``stain``: label another
    stain of the same acquisition at the same box (its coarse view is read from the archive at the bank box; for
    the cross-stain consistency check). Writes ``<stack>[-<stain>].npz`` and ``.json`` to ``out``; a stack whose
    json exists is skipped (restart-safe). Returns the record."""
    from ..data import StreamedSlab
    from . import contrast as C
    from .pipeline_figs import seam_rows_for
    rows = group_rows(man, view_id)
    r5 = rows[coarse_level]
    native = r5["stain"]
    st = stain or native
    name = view_id.rsplit("-L", 1)[0] + ("" if st == native else f"-{st}")
    jp = os.path.join(out, f"{name}.json")
    if os.path.exists(jp):
        log(f"{name}: done already")
        with open(jp) as fh:
            return json.load(fh)
    os.makedirs(out, exist_ok=True)
    key = dict(r5, stain=st)
    strips = C.slab_strips(key, assets)
    if st != native and strips == r5["strip_zarr"].split("|"):
        raise ValueError(f"no {st} strips for {name}")
    slab = StreamedSlab(strips, equalize=True)
    sp = C.view_spacing(r5)
    org = _origin(r5)
    if st == native:
        l5 = C.bank_view(bank, r5).astype(np.float64)
    else:
        L5 = slab.levels[coarse_level]
        box, _ = _box_at(org, [int(s) for s in r5["shape"].split("x")], sp, L5)
        l5 = slab.crop(coarse_level, *box).astype(np.float64)
    seams = seam_rows_for(key, assets) if st == native else None
    ctx, det, crec = build_context(l5, sp, org, st, slab, seam_rows=seams, log=log)
    co, fi = ctx["coarse"], ctx["fine"]
    arrays = dict(coarse_labels=co["labels"], coarse_phi_pial=co["phi_pial"].astype(np.float32),
                  coarse_phi_wm=np.where(np.isfinite(co["phi_wm"]), co["phi_wm"], 1e9).astype(np.float32),
                  coarse_band=co["band"])
    for k, v in ctx["cmaps"].items():
        arrays[f"coarse_{k}"] = np.asarray(v, np.float32)
    views = {}
    for lev, r in sorted(rows.items()):
        if st == native:
            lv = C.bank_view(bank, r).astype(np.float64)
        else:
            Lk = slab.levels[lev]
            bx, _ = _box_at(_origin(r), [int(s) for s in r["shape"].split("x")], C.view_spacing(r), Lk)
            lv = slab.crop(lev, *bx).astype(np.float64)
        vl = ZL.view_labels(ctx, lv.shape, C.view_spacing(r), _origin(r), dst_valid=N.valid_mask(lv))
        for k in ("region", "depth"):
            arrays[f"L{lev}_{k}"] = vl[k]
        for k in ("ignore_tissue", "ignore_region", "ignore_depth"):
            arrays[f"L{lev}_{k}"] = np.packbits(vl[k], axis=-1)
        views[r["view_id"]] = dict(level=lev, available=vl["available"], **vl["record"],
                                   region_counts={n: int((vl["region"] == i).sum()) for i, n in
                                                  enumerate(ZL.REGION_NAMES)},
                                   region_trainable=float((~vl["ignore_region"]).mean()),
                                   depth_trainable=float((~vl["ignore_depth"]).mean()))
        if lev == 2 and figure:
            ctx.setdefault("_fig", {})[lev] = (lv, vl, C.view_spacing(r))
        if lev in (0, 1) and figure:
            ctx.setdefault("_fig", {})[lev] = (lv, vl, C.view_spacing(r))
    np.savez_compressed(os.path.join(out, f"{name}.npz"), **arrays,
                        blobs_um=np.stack([ctx["fine_origin"][a] + (np.asarray(det[k]) + 0.5) * ctx["fine_spacing"][a]
                                           for a, k in enumerate("zyx")] + [np.asarray(det["diameter_um"])], 1)
                        .astype(np.float32))
    fr = dict(fi["record"]) if fi is not None else dict(K=0, reason=co["naming"].get("reason"))
    fr.pop("profile", None)
    rec = dict(issue=209, kind="labels (no truth on real data; consistency only)", stack=name, view_id=view_id,
               stain=st, native_stain=native, split=r5["split"], donor=r5["donor"], tissue_tag=r5["tissue"],
               level=coarse_level, spacing_um=sp.tolist(), origin_um=org.tolist(),
               call=co["call"], naming=co["naming"], intensity_check=co["intensity_check"],
               density=co["density_record"], context=crec, depth=fr,
               profile=fi["record"].get("profile") if fi is not None else None,
               views=views, seams=seams,
               provenance=ZL.provenance(ZL.params_record(), dict(
                   dandiset="000108", bank_version=r5.get("bank_version"), view_ids=[r["view_id"] for r in
                                                                                     rows.values()],
                   strips=strips, zarr_checksums=ZL.zarr_checksums(strips))))
    if figure:
        rec["figure"] = os.path.basename(group_figure(ctx, l5, rec, os.path.join(out, f"{name}.png")))
    with open(jp + ".tmp", "w") as fh:
        json.dump(rec, fh, indent=1, default=_json)
    os.replace(jp + ".tmp", jp)
    log(f"{name}: {st} call {co['call']} (density effect {co['naming'].get('effect')}), intensity check "
        f"{co['intensity_check']}, K {fr.get('K')}")
    return rec


def group_figure(ctx, l5, rec, path, plane=None):
    """Coarse view with tissue (red) and white-matter (cyan) boundaries, the coarse large-cell and cell density,
    the coarse labels, the depth profile with its band boundaries, and the level 2 / 1 / 0 views with their region
    and depth-band labels (ignored voxels hatched out)."""
    plt = _plt()
    from matplotlib.colors import ListedColormap
    cm4 = ListedColormap(["#222222", "#777777", "#d9a441", "#4a7fd6"])
    co, cm = ctx["coarse"], ctx["cmaps"]
    sp = ctx["coarse_spacing"]
    pl = l5.shape[0] // 2 if plane is None else plane
    asp = sp[1] / sp[2]
    figs = ctx.get("_fig", {})
    fig, axs = plt.subplots(2, 5, figsize=(15.0, 6.4), dpi=72)
    ax = axs[0, 0]
    ax.imshow(l5[pl], cmap="gray", aspect=asp, interpolation="nearest")
    ax.contour(co["phi_pial"][pl], [0], colors="r", linewidths=0.6)
    if co["call"]:
        ax.contour(co["phi_wm"][pl], [0], colors="c", linewidths=0.7)
    else:
        ax.contour(co["phi_in"][pl], [0], colors="c", linewidths=0.5, linestyles="dashed")
    ax.set_title(f"{rec['stack']} {rec['stain']} L5: WM {'named' if co['call'] else 'not named'}", fontsize=7)
    for a, k in ((axs[0, 1], "large_density"), (axs[0, 2], "cell_density")):
        if k not in cm:                                     # a vasculature stain: no cell density
            a.set_axis_off()
            a.set_title(f"{k}: none ({rec['stain']} is not a cell stain)", fontsize=7)
            continue
        a.imshow(np.log1p(np.asarray(cm[k][pl], np.float64)), aspect=asp, interpolation="nearest")
        a.set_title(f"{k} (log per mm^2)", fontsize=7)
    axs[0, 3].imshow(co["labels"][pl], cmap=cm4, vmin=0, vmax=3, aspect=asp, interpolation="nearest")
    ic = rec["intensity_check"]
    axs[0, 3].set_title(f"coarse labels; density eff {rec['naming'].get('effect', float('nan')):.2f}, "
                        f"int eff {ic.get('effect') if ic.get('effect') is None else round(ic['effect'], 2)}",
                        fontsize=6)
    ax = axs[0, 4]
    pr = rec.get("profile")
    if pr:
        e = np.asarray(pr["edges"])
        P = np.asarray(pr["P"], np.float64)
        mid = 0.5 * (e[1:] + e[:-1])
        ax.plot(mid, P[:, 0], "k-", lw=0.8)
        ax2 = ax.twinx()
        ax2.plot(mid, P[:, 2], "m-", lw=0.8)
        ax2.tick_params(labelsize=5)
        for b in rec["depth"].get("boundaries", []):
            ax.axvline(b, color="r", lw=0.7, ls="--")
        ax.set_xlabel("normalized depth", fontsize=6)
    ax.set_title(f"profile: log density (k), mean log diam. (m); K={rec['depth'].get('K', 0)}", fontsize=6)
    ax.tick_params(labelsize=5)
    for j, lev in enumerate((2, 1, 0)):
        if lev not in figs:
            continue
        lv, vl, vsp = figs[lev]
        p2 = lv.shape[0] // 2
        a = axs[1, 2 * j] if j < 2 else axs[1, 4]
        a.imshow(lv[p2], cmap="gray", aspect=vsp[1] / vsp[2], interpolation="nearest")
        reg = np.where(vl["ignore_region"][p2], np.nan, vl["region"][p2].astype(float))
        a.imshow(reg, cmap=cm4, vmin=0, vmax=3, alpha=0.35, aspect=vsp[1] / vsp[2], interpolation="nearest")
        a.set_title(f"L{lev} ({ZL.pixel_um(vsp):.1f} um/px): region", fontsize=6)
        if j < 2:
            b = axs[1, 2 * j + 1]
            b.imshow(lv[p2], cmap="gray", aspect=vsp[1] / vsp[2], interpolation="nearest")
            dd = np.where(vl["ignore_depth"][p2], np.nan, vl["depth"][p2].astype(float))
            b.imshow(dd, cmap="tab10", vmin=0.5, vmax=10.5, alpha=0.45, aspect=vsp[1] / vsp[2],
                     interpolation="nearest")
            b.set_title(f"L{lev}: depth bands", fontsize=6)
    for a in axs.ravel():
        if a is not axs[0, 4]:
            a.set_xticks([])
            a.set_yticks([])
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


# ------------------------------------------------------------------------------------------- myelin reference

MYELIN_SAMPLES = (dict(sub="mEhm", sample="112O6R8", session="20220923h14m06s10", nuclear="YO",
                       references=("MBP", "SMI312")),
                  dict(sub="mEhm", sample="ADO6R8", session="20220924h14m39s16", nuclear="YO",
                       references=("MBP", "SMI")))


def myelin_eval(assets_path, out, specs=MYELIN_SAMPLES, level=5, planes=16, n_boot=1000, log=print):
    """White matter on the nuclear stain against myelin (MBP) and axon (SMI312) stains of the same sample and
    session (the frame they share), at bank level ``level``, the middle ``planes`` planes of the extent all stains
    cover. Each reference is normalized with the nuclear stain's valid and tissue masks and split by Otsu of its
    150 um-smoothed intensity inside the tissue outside the edge band: bright = white matter. Calls compared on the
    same voxels: the new labels, the #202 default, the two ablations, the old pipeline and the trivial calls (all
    gray, all white). Intervals: cluster bootstrap over whole planes and over 1 mm in-plane blocks. Restart-safe per
    sample. Returns {sample: record}."""
    from .. import snapshot as S
    from ..data import StreamedSlab
    from ..evaluate import protocol as P
    from . import features as FE
    from . import pipeline as PL
    from .pipeline_figs import _strips
    from .zoomlabels import name_by_density
    os.makedirs(out, exist_ok=True)
    with open(assets_path) as fh:
        assets = json.load(fh)
    recs = {}
    for spec in specs:
        jp = os.path.join(out, f"myelin-{spec['sample']}.json")
        if os.path.exists(jp):
            with open(jp) as fh:
                recs[spec["sample"]] = json.load(fh)
            continue
        ids = {s: _strips(assets, spec["sub"], spec["sample"], spec["session"], s)
               for s in (spec["nuclear"],) + tuple(spec["references"])}
        slabs = {s: StreamedSlab(i, equalize=True) for s, i in ids.items() if i}
        ref = slabs[spec["nuclear"]]
        Lv = ref.levels[level]
        same = {s: sl for s, sl in slabs.items()
                if np.allclose(sl.levels[level].tr, Lv.tr, atol=float(min(Lv.spacing_um)))
                and np.allclose(sl.levels[level].spacing_um, Lv.spacing_um, rtol=1e-3)}
        shape = tuple(int(min(sl.levels[level].shape[a] for sl in same.values())) for a in range(3))
        z0 = max(0, shape[0] // 2 - planes // 2)
        box = ((z0, min(shape[0], z0 + planes)), (0, shape[1]), (0, shape[2]))
        sp = np.asarray(Lv.spacing_um, np.float64)
        org = np.asarray(Lv.tr) + np.array([b[0] for b in box]) * sp
        vols = {s: sl.crop(level, *box).astype(np.float64) for s, sl in same.items()}
        v = vols[spec["nuclear"]]
        ctx, det, crec = build_context(v, sp, org, spec["nuclear"], ref, log=log)
        co = ctx["coarse"]
        p202 = PL.run_view(v, sp, spec["nuclear"])
        old = PL.old_view(v, sp)
        valid = co["norm"]["valid"]
        tis = (co["phi_pial"] < 0) & valid
        keep = tis & ~co["band"]
        r2 = p202["result"]
        t2 = (r2["phi_pial"] < 0) & p202["norm"]["valid"]
        in2 = (r2["phi_in"] < 0) & t2
        ld = co["feats"].get("large_density")
        c2, _ = name_by_density(ld, in2 & ~r2["band"], t2 & ~in2 & ~r2["band"]) if ld is not None else (None, {})
        calls = {"new (density split, density naming)": (co["labels"] == 3),
                 "#202 default (intensity split, intensity-sign naming)":
                     np.isfinite(r2["phi_wm"]) & (r2["phi_wm"] < 0),
                 "#202 split, density naming": in2 if c2 else np.zeros(v.shape, bool),
                 "density split, intensity-sign naming": ((co["phi_in"] < 0) & tis) if
                 co["intensity_check"].get("rule_names_wm") else np.zeros(v.shape, bool),
                 "old (#172/#187)": old["labels"] == 2,
                 "trivial: all gray matter": np.zeros(v.shape, bool),
                 "trivial: all white matter": np.ones(v.shape, bool)}
        rec = dict(issue=209, kind="white-matter reference within the sample (an Otsu split of a myelin / axon "
                   "stain: program truth by the repo protocol, not an annotation)", spec=spec, level=level,
                   box=[list(b) for b in box], spacing_um=sp.tolist(), strips=ids, misaligned=sorted(set(slabs) -
                                                                                                    set(same)),
                   call=co["call"], naming=co["naming"], intensity_check=co["intensity_check"], context=crec,
                   p202_naming=r2["record"].get("naming"), references={},
                   provenance=ZL.provenance(ZL.params_record(), dict(dandiset="000108", strips=ids,
                                                                     zarr_checksums=ZL.zarr_checksums(
                                                                         [z for v_ in ids.values() for z in v_]))))
        zi, yi, xi = np.nonzero(keep)
        refs = {}
        for rname in spec["references"]:
            if rname not in vols:
                continue
            vr = valid & N.valid_mask(vols[rname])
            nr = N.normalize(vols[rname], sp, valid=vr, tissue=co["norm"]["tissue"])
            fr, _ = FE.features(nr["z"], tis, sp)
            zr = fr.get("intensity_s150", fr["intensity"])
            ok = keep & np.isfinite(zr) & vr
            thr = S.otsu(zr[ok]) if ok.sum() > 16 else np.nan
            wm_ref = ok & (zr > thr)
            refs[rname] = (ok, wm_ref, nr["z"])
            zi, yi, xi = np.nonzero(ok)
            by, bx = max(1, int(round(1000.0 / sp[1]))), max(1, int(round(1000.0 / sp[2])))
            groups = {"plane": zi, "block_1mm": zi * 1_000_000 + (yi // by) * 1000 + (xi // bx)}
            rr = dict(otsu=float(thr), prevalence_wm=float(wm_ref[ok].mean()) if ok.any() else None,
                      voxels=int(ok.sum()), n_planes=int(np.unique(zi).size),
                      n_blocks=int(np.unique(groups["block_1mm"]).size), calls={})
            for cname, cmask in calls.items():
                y, p = wm_ref[ok].astype(int), cmask[ok].astype(int)
                a = P.classification(y, p, names=["gray_matter", "white_matter"], source="program",
                                     groups=groups["plane"], unit="plane", n_boot=n_boot)
                b = P.classification(y, p, names=["gray_matter", "white_matter"], source="program",
                                     groups=groups["block_1mm"], unit="block_1mm", n_boot=n_boot)
                R_ = a["report"]
                rr["calls"][cname] = dict(balanced_accuracy=R_.get("balanced_accuracy"), macro_f1=R_.get("macro_f1"),
                                          mcc=R_.get("mcc"), ci95_plane=a["ci95"], ci95_block=b["ci95"],
                                          per_class={k: {m: R_["per_class"][k].get(m) for m in
                                                         ("precision", "recall", "f1", "support", "prevalence")}
                                                     for k in ("gray_matter", "white_matter")})
            rec["references"][rname] = rr
        if len(refs) == 2:
            (n1, (o1, w1, _)), (n2, (o2, w2, _)) = list(refs.items())
            m = o1 & o2
            R_ = P.classification(w1[m].astype(int), w2[m].astype(int), names=["gray_matter", "white_matter"],
                                  source="program")["report"]
            rec["reference_agreement"] = dict(pair=[n1, n2], balanced_accuracy=R_.get("balanced_accuracy"),
                                              mcc=R_.get("mcc"), voxels=int(m.sum()))
        rec["figure"] = os.path.basename(myelin_figure(v, sp, co, refs, calls, spec,
                                                       os.path.join(out, f"myelin-{spec['sample']}.png")))
        with open(jp + ".tmp", "w") as fh:
            json.dump(rec, fh, indent=1, default=_json)
        os.replace(jp + ".tmp", jp)
        recs[spec["sample"]] = rec
        log(spec["sample"], json.dumps({r: {c: round(x["mcc"], 3) if x["mcc"] is not None else None
                                            for c, x in rr_["calls"].items()} for r, rr_ in
                                        rec["references"].items()}))
    return recs


def myelin_figure(v, sp, co, refs, calls, spec, path):
    plt = _plt()
    from . import contrast as C
    pl = v.shape[0] // 2
    asp = float(sp[1] / sp[2])
    n = 2 + len(refs)
    fig, axs = plt.subplots(n, 1, figsize=(12.0, 1.9 * n), dpi=72)
    lo, hi = C.robust_window(v, 1, 99.5)
    axs[0].imshow(C.display(v[pl], lo, hi), cmap="gray", aspect=asp, interpolation="nearest")
    axs[0].contour(co["phi_pial"][pl], [0], colors="r", linewidths=0.6)
    axs[0].contour(np.where(calls["new (density split, density naming)"][pl], -1.0, 1.0), [0], colors="c",
                   linewidths=0.7)
    axs[0].contour(np.where(calls["#202 default (intensity split, intensity-sign naming)"][pl], -1.0, 1.0), [0],
                   colors="y", linewidths=0.6, linestyles="dashed")
    axs[0].set_title(f"{spec['nuclear']} {spec['sample']}: new white matter (cyan), #202 default (yellow dashes)",
                     fontsize=7)
    axs[1].imshow(np.log1p(np.asarray(co["feats"].get("large_density", np.zeros(v.shape))[pl], np.float64)),
                  aspect=asp, interpolation="nearest")
    axs[1].set_title("large-cell density (log)", fontsize=7)
    for ax, (rname, (ok, wm_ref, z)) in zip(axs[2:], refs.items()):
        ax.imshow(np.clip((np.nan_to_num(z[pl]) + 3) / 6, 0, 1), cmap="gray", aspect=asp, interpolation="nearest")
        ax.contour(np.where(wm_ref[pl], -1.0, 1.0), [0], colors="m", linewidths=0.6)
        ax.contour(np.where(calls["new (density split, density naming)"][pl], -1.0, 1.0), [0], colors="c",
                   linewidths=0.7)
        ax.set_title(f"{rname}: reference bright split (magenta), new white matter (cyan)", fontsize=7)
    for ax in axs:
        ax.set_xticks([])
        ax.set_yticks([])
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def select_stacks(man, per_stain_train=2, stains=("YO", "NN", "LEC"),
                  tissues=("cortex", "white_matter", "sulci")):
    """The bank stacks labelled for stage 1 (deterministic): the #202 views of slab 156 (YO cortex and sulci, NN and
    LEC white matter), each stain's held-out-subject cortex and white-matter stacks and held-out-slab cortex stack,
    and ``per_stain_train`` train cortex stacks from other acquisitions (the first by a hash of the view id).
    Returns a list of (level-5 view id, stain); cross-stain runs (NN at a YO box of the same acquisition) are
    added for the slab 156 YO stacks. LEC (a vasculature stain) stacks get tissue labels only (``CELL_STAINS``)."""
    import hashlib
    out = [("0032-cortex-0-L5", "YO"), ("0032-sulci-0-L5", "YO"), ("0031-white_matter-0-L5", "NN"),
           ("0030-white_matter-0-L5", "LEC")]
    rows = [r for r in man.values() if r["level"] == "5" and r["stain"] in stains and r["tissue"] in tissues]
    for st in stains:
        rs = [r for r in rows if r["stain"] == st]
        for split, tis in (("heldout_subject", "cortex"), ("heldout_subject", "white_matter"),
                           ("heldout_slab", "cortex")):
            out += [(r["view_id"], st) for r in rs if r["split"] == split and r["tissue"] == tis][:1]
        seen = {man[v]["acquisition"] for v, s in out if s == st}
        tr = sorted((r for r in rs if r["split"] == "train" and r["tissue"] == "cortex"),
                    key=lambda r: hashlib.sha256(r["view_id"].encode()).hexdigest())
        k = 0
        for r in tr:
            if k >= per_stain_train:
                break
            if r["acquisition"] in seen:
                continue
            out.append((r["view_id"], st))
            seen.add(r["acquisition"])
            k += 1
    out += [("0032-cortex-0-L5", "NN"), ("0032-sulci-0-L5", "NN"), ("0032-cortex-0-L5", "LEC")]
    dedup = []
    for x in out:
        if x not in dedup:
            dedup.append(x)
    return dedup


def ab_check(views):
    """The annotator's A/B call (``contrast_figs.YO_AB``: A deeper in the cortex, B at the tissue boundary, both
    cortex) read from the stack labels in ``views``: the region and the ignore flag at A and B (plane 8). A view
    passes when both points are labelled gray matter. One annotator, three views of one slab: a check, not a
    measurement."""
    from .contrast_figs import PLANE, YO_AB
    out = {}
    for vid, ab in YO_AB.items():
        stack, lev = vid.rsplit("-L", 1)
        p = os.path.join(views, f"{stack}.npz")
        if not os.path.exists(p):
            continue
        with np.load(p) as z:
            reg = z[f"L{lev}_region"]
            ign = np.unpackbits(z[f"L{lev}_ignore_region"], axis=-1, count=reg.shape[-1]).astype(bool)
        e = dict(fig=ab["fig"])
        for k in ("A", "B"):
            r, c = ab[k]
            e[k] = dict(region=ZL.REGION_NAMES[int(reg[PLANE, r, c])], ignored=bool(ign[PLANE, r, c]))
        # the annotator says both points are cortex: a pass needs both labelled gray matter (not just "not white")
        e["passes"] = all(e[k]["region"] == "gray_matter" for k in ("A", "B"))
        e["no_white_matter"] = all(e[k]["region"] != "white_matter" for k in ("A", "B"))
        out[vid] = e
    return out


def cross_stain(views, levels=(2, 5)):
    """Gray/white agreement between two stains of one acquisition labelled at the same boxes (``<stack>.npz``
    against ``<stack>-<STAIN>.npz``): MCC over voxels both call gray or white matter and neither ignores, and the
    white-matter fraction each gives. Consistency only: both sides come from the same pipeline."""
    import glob

    from ..evaluate import metrics as M
    out = {}
    for p in sorted(glob.glob(os.path.join(views, "*-*.npz"))):
        stem = os.path.basename(p)[:-4]
        stack, st = stem.rsplit("-", 1)
        base = os.path.join(views, f"{stack}.npz")
        if not st.isupper() or not os.path.exists(base):
            continue
        e = {}
        with np.load(base) as a, np.load(p) as b:
            for lev in levels:
                ra, rb = a[f"L{lev}_region"], b[f"L{lev}_region"]
                n = ra.shape[-1]
                ia = np.unpackbits(a[f"L{lev}_ignore_region"], axis=-1, count=n).astype(bool)
                ib = np.unpackbits(b[f"L{lev}_ignore_region"], axis=-1, count=n).astype(bool)
                m = ~ia & ~ib & np.isin(ra, (2, 3)) & np.isin(rb, (2, 3))
                wa, wb = float((ra[m] == 3).mean()) if m.any() else 0.0, float((rb[m] == 3).mean()) if m.any() else 0.0
                if m.sum() < 16 or min(wa, wb) == 0.0 or max(wa, wb) == 1.0:     # MCC undefined with one class
                    e[f"L{lev}"] = dict(voxels=int(m.sum()), wm_fraction_a=wa, wm_fraction_b=wb)
                    continue
                r = M.classification_report((ra[m] == 3).astype(int), (rb[m] == 3).astype(int),
                                            names=["gray_matter", "white_matter"])
                e[f"L{lev}"] = dict(voxels=int(m.sum()), mcc=r["mcc"], wm_fraction_a=float((ra[m] == 3).mean()),
                                    wm_fraction_b=float((rb[m] == 3).mean()))
        out[stem] = e
    return out


# ---------------------------------------------------------------------------------------------------- report

def _f(x, nd=3):
    return "–" if x is None or (isinstance(x, float) and not np.isfinite(x)) else f"{x:.{nd}f}"


def _msf(e, nd=3):
    return "–" if not e or e.get("mean") is None else f"{e['mean']:.{nd}f} ± {e['sd']:.{nd}f}"


def report_phantom(rec):
    """Markdown tables of a ``phantom_eval`` record: per set and task, every method's mean +- SD over phantoms."""
    lines = []
    for task in ("coarse GM/WM", "fine GM/WM (upsampled)", "depth bands"):
        for key, title in (("summary", None), ("summary_by_stain", "stain_kind")):
            es = [e for e in rec[key] if e["task"] == task]
            if not es:
                continue
            sets = list(dict.fromkeys(e["set"] for e in es))
            lines.append(f"\n**{task}**" + (" by stain kind" if title else "") + "\n")
            if task == "depth bands":
                hdr = ("| set | " + ("stain | " if title else "") + "method | n | BA | macro-F1 | MCC "
                       "| boundary error (um) | abs(K error) |")
            else:
                hdr = ("| set | " + ("stain | " if title else "") + "method | n | BA (3 classes) | GM-vs-WM BA in true "
                       "tissue | MCC | F1 GM | F1 WM | WM fraction of tissue | WM boundary (um) | WM named |")
            lines += [hdr, "|" + "---|" * (hdr.count("|") - 1)]
            for s in sets:
                for e in (x for x in es if x["set"] == s):
                    pre = f"| {s} | " + (f"{e['stain_kind']} | " if title else "") + f"{e['method']} | {e['n']} | "
                    if task == "depth bands":
                        pre += f"{_msf(e['balanced_accuracy'])} | {_msf(e['macro_f1'])} | {_msf(e['mcc'])} | "
                        lines.append(pre + f"{_msf(e['boundary_error_um'], 0)} | {_msf(e.get('k_abs_error'), 2)} |")
                    else:
                        pre += (f"{_msf(e['balanced_accuracy'])} | {_msf(e['gw_balanced_accuracy'])} | "
                                f"{_msf(e['mcc'])} | ")
                        lines.append(pre + f"{_msf(e['f1'].get('gray_matter'))} | {_msf(e['f1'].get('white_matter'))}"
                                     f" | {_msf(e['wm_fraction_of_tissue'], 2)} | {_msf(e['wm_boundary_um'], 0)} | "
                                     + ("–" if e["wm_named"] is None else f"{e['wm_named']}/{e['n']}") + " |")
    return "\n".join(lines)


def report_myelin(recs):
    lines = ["| sample | reference | WM prevalence | call | BA | macro-F1 | MCC | MCC 95% CI (planes) "
             "| MCC 95% CI (1 mm blocks) | F1 WM |", "|" + "---|" * 10]
    for sname, rec in recs.items():
        for rname, rr in rec["references"].items():
            for cname, c in rr["calls"].items():
                ci_p = ((c.get("ci95_plane") or {}).get("metrics") or {}).get("mcc")
                ci_b = ((c.get("ci95_block") or {}).get("metrics") or {}).get("mcc")
                fmt = lambda ci: "–" if not ci else f"[{_f(ci['lo'])}, {_f(ci['hi'])}]"  # noqa: E731
                lines.append(f"| {sname} | {rname} | {_f(rr['prevalence_wm'])} | {cname} | "
                             f"{_f(c['balanced_accuracy'])} | {_f(c['macro_f1'])} | {_f(c['mcc'])} | {fmt(ci_p)} | "
                             f"{fmt(ci_b)} | {_f(c['per_class']['white_matter']['f1'])} |")
        ag = rec.get("reference_agreement")
        if ag:
            lines.append(f"\n{sname}: {ag['pair'][0]} vs {ag['pair'][1]} agreement BA {_f(ag['balanced_accuracy'])}, "
                         f"MCC {_f(ag['mcc'])} ({ag['voxels']} voxels).\n")
    return "\n".join(lines)


def report_views(recs):
    lines = ["| stack | stain | split | naming test (passed) | test effect (SD) | log drop | depth ratio | deepest "
             "fraction | same-cell effect (old, circular) | intensity check agrees | K bands | region trainable "
             "L0..L6 |", "|" + "---|" * 12]
    for r in recs:
        nm = r.get("naming") or {}
        ic = r.get("intensity_check") or {}
        vs = sorted(r["views"].values(), key=lambda v: v["level"])
        tr = " ".join(_f(v["region_trainable"], 2) for v in vs)
        lines.append(f"| {r['stack']} | {r['stain']} | {r.get('split', '')} | "
                     f"{'passed' if r['call'] else ('failed' if 'test' in nm else 'not run')} | "
                     f"{_f(nm.get('effect'), 2)} | {_f(nm.get('log_drop'), 2)} | {_f(nm.get('depth_ratio'), 2)} | "
                     f"{_f(nm.get('deepest_fraction'), 2)} | {_f((nm.get('same_cells') or {}).get('effect'), 2)} | "
                     f"{ic.get('agrees') if ic.get('rule') else '–'} | {r['depth'].get('K')} | {tr} |")
    return "\n".join(lines)


def report(phantom=None, myelin=None, views=None):
    """Markdown of the zoom-label results: phantom json, myelin directory, views directory (any may be None)."""
    import glob
    out = []
    if phantom:
        with open(phantom) as fh:
            out += ["### Phantoms (synthetic truth: accuracy)", report_phantom(json.load(fh))]
    if myelin:
        recs = {}
        for p in sorted(glob.glob(os.path.join(myelin, "myelin-*.json"))):
            with open(p) as fh:
                r = json.load(fh)
            recs[r["spec"]["sample"]] = r
        out += ["\n### White matter vs same-sample myelin / axon stains (program truth: consistency)",
                report_myelin(recs)]
    if views:
        recs = []
        for p in sorted(glob.glob(os.path.join(views, "*.json"))):
            with open(p) as fh:
                recs.append(json.load(fh))
        out += ["\n### Bank zoom stacks (no truth: consistency)", report_views(recs)]
        cs = cross_stain(views)
        if cs:
            out += ["\n### Cross-stain consistency (same acquisition, same boxes)",
                    "| stack | level | voxels | MCC | WM fraction (native / other) |", "|---|---|---|---|---|"]
            for k, e in cs.items():
                for lev, x in e.items():
                    out.append(f"| {k} | {lev} | {x['voxels']} | {_f(x.get('mcc'))} | {_f(x.get('wm_fraction_a'), 2)}"
                               f" / {_f(x.get('wm_fraction_b'), 2)} |")
        ab = ab_check(views)
        if ab:
            out += ["\n### A/B check (one annotator: A and B are both cortex)",
                    "| view | A region (ignored) | B region (ignored) | both gray matter (pass) | neither white |",
                    "|---|---|---|---|---|"]
            out += [f"| {v} ({e['fig']}) | {e['A']['region']} ({e['A']['ignored']}) | {e['B']['region']} "
                    f"({e['B']['ignored']}) | {e['passes']} | {e['no_white_matter']} |" for v, e in ab.items()]
    return "\n".join(out)
