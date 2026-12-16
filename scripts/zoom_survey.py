#!/usr/bin/env python3
"""Zoom and content survey of the snapshot bank (issue #9).

  python scripts/zoom_survey.py stats     --bank $HWSEG_WORK/snapshot-bank/v1 --out $OUT [--workers 8]
  python scripts/zoom_survey.py summarize --out $OUT [--figs docs/survey/figs]

`stats` computes per-view statistics (hwseg.zoomstats.view_stats) for every view in the bank and writes
per_view.csv.gz. `summarize` keeps model-facing choices on the train split only (assert_train_only), summarises per
stain group x level x tissue with acquisition-level bootstrap CIs, runs a cheap view-level probe of normalisation and
scale conditioning, reports the held-out sets separately, and writes summary.json plus small figures.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import math
import os
import sys
from collections import defaultdict
from multiprocessing import Pool

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src"))
from hwseg import snapshot as S  # noqa: E402
from hwseg import zoomstats as Z  # noqa: E402

MAIN = ("YO", "NN", "LEC")
KEEP = ("view_id", "split", "subject", "donor", "stain", "sample", "acquisition", "level", "voxel_z_um", "voxel_y_um",
        "voxel_x_um", "tissue", "center_index", "chunks_missing", "shard", "array_key")
TISSUE_ORDER = ("cortex", "white_matter", "edge", "sulci", "vessels", "seam", "empty")


# ------------------------------------------------------------------------------------------------------ stats


def _shard_stats(args):
    bank, shard, rows = args
    z = np.load(os.path.join(bank, shard))
    out = []
    for r in rows:
        sp = (float(r["voxel_z_um"]), float(r["voxel_y_um"]), float(r["voxel_x_um"]))
        st = Z.view_stats(z[r["array_key"]].astype(np.float32), sp)
        out.append({**{k: r[k] for k in KEEP}, **st})
    return out


def cmd_stats(a):
    rows = S.read_manifest_csv_gz(os.path.join(a.bank, "manifest.csv.gz"))
    by = defaultdict(list)
    for r in rows:
        by[r["shard"]].append(r)
    tasks = [(a.bank, s, rs) for s, rs in sorted(by.items())]
    with Pool(a.workers) as p:
        res = [x for part in p.imap(_shard_stats, tasks) for x in part]
    keys = list(KEEP) + sorted({k for r in res for k in r} - set(KEEP))
    os.makedirs(a.out, exist_ok=True)
    path = os.path.join(a.out, "per_view.csv.gz")
    with gzip.open(path, "wt") as f:
        w = csv.DictWriter(f, keys, lineterminator="\n")
        w.writeheader()
        w.writerows(res)
    print(f"wrote {len(res)} rows to {path}")


# -------------------------------------------------------------------------------------------------- summarize


def load(out):
    with gzip.open(os.path.join(out, "per_view.csv.gz"), "rt") as f:
        rows = list(csv.DictReader(f))
    for r in rows:
        for k, v in list(r.items()):
            if k in ("view_id", "split", "subject", "donor", "stain", "sample", "acquisition", "tissue", "shard",
                     "array_key"):
                continue
            try:
                r[k] = float(v) if v != "" else float("nan")
            except ValueError:
                pass
        r["level"] = int(r["level"])
        r["acq"] = f'{r["subject"]}|{r["stain"]}|{r["sample"]}|{r["acquisition"]}'
        r["group"] = r["stain"] if r["stain"] in MAIN else "minor"
        r["mag"] = "15x" if r["voxel_x_um"] < 1.2 * 2 ** r["level"] else "4x"     # level-0 x voxel 0.34 vs 2.3-2.6 um
    return rows


def col(rows, k):
    return np.array([r.get(k, float("nan")) for r in rows], float)


def boot_fn(rows, fn, n_boot=1000, seed=0, cluster="acq"):
    """CI of fn(rows) resampling clusters (acquisitions by default) with replacement."""
    groups = defaultdict(list)
    for r in rows:
        groups[r[cluster]].append(r)
    keys = sorted(groups)
    est = fn(rows)
    if len(keys) < 2:
        return dict(est=est, lo=float("nan"), hi=float("nan"), n_clusters=len(keys), n=len(rows))
    rng = np.random.default_rng(seed)
    bs = []
    for _ in range(n_boot):
        pick = rng.integers(0, len(keys), len(keys))
        bs.append(fn([r for j in pick for r in groups[keys[j]]]))
    bs = np.array(bs, float)
    return dict(est=est, lo=float(np.nanquantile(bs, 0.025)), hi=float(np.nanquantile(bs, 0.975)),
                n_clusters=len(keys), n=len(rows))


def r3(d):
    if isinstance(d, dict):
        return {k: r3(v) for k, v in d.items()}
    if isinstance(d, list):
        return [r3(v) for v in d]
    if isinstance(d, float):
        return None if not math.isfinite(d) else round(d, 4)
    return d


STATS = ("p50", "dyn_range", "rms_contrast", "peak_excess", "michelson", "noise", "snr", "acf_x_vox", "acf_x_um",
         "acf_z_um", "acf_y_um", "aniso_zx", "aniso_yx", "blob_sigma_vox", "blob_sigma_um", "spec_slope",
         "cells_per_mm2", "blobs2v_per_mm2", "blobs2v_per_1e4vox", "coverage")


def table(rows, keys=("group", "level", "tissue")):
    """Median and acquisition-bootstrap CI of every statistic per stratum."""
    strata = defaultdict(list)
    for r in rows:
        strata[tuple(r[k] for k in keys)].append(r)
    out = []
    for k in sorted(strata, key=lambda t: tuple(str(x) for x in t)):
        rs = strata[k]
        e = dict(zip(keys, k))
        acqs = [r["acq"] for r in rs]
        for s in STATS:
            b = Z.cluster_bootstrap(col(rs, s), acqs, n_boot=500)
            e[s] = [b["est"], b["lo"], b["hi"]]
        e["n_views"], e["n_acq"] = len(rs), len({r["acq"] for r in rs})
        e["n_donors"] = len({r["donor"] for r in rs})
        out.append(e)
    return out


def scale_slopes(rows, size_key, scale_key="voxel_x_um", tissues=None):
    """log-log slope of a size statistic vs voxel size, per group (and pooled over tissue), with acquisition CI."""
    res = {}
    for g in sorted({r["group"] for r in rows}):
        rs = [r for r in rows if r["group"] == g and (tissues is None or r["tissue"] in tissues)]
        fn = lambda q: Z.loglog_slope(col(q, scale_key), col(q, size_key))  # noqa: E731
        res[g] = boot_fn(rs, fn)
    return res


def peak_retention(rows, bank_rows=None):
    """Per zoom stack (same centre, all levels): peak_excess(level) - peak_excess(level 0), log units."""
    stacks = defaultdict(dict)
    for r in rows:
        stacks[(r["acq"], r["tissue"], r["center_index"])][r["level"]] = r
    out = defaultdict(list)
    for st in stacks.values():
        if 0 not in st or not np.isfinite(st[0].get("peak_excess", float("nan"))):
            continue
        for l, r in st.items():
            out[l].append(dict(acq=r["acq"], group=r["group"], d=r["peak_excess"] - st[0]["peak_excess"],
                               ratio=r["dyn_range"] / st[0]["dyn_range"] if st[0]["dyn_range"] > 0 else float("nan")))
    res = {}
    for l in sorted(out):
        q = out[l]
        res[l] = dict(d_peak=Z.cluster_bootstrap([x["d"] for x in q], [x["acq"] for x in q], n_boot=500),
                      dyn_ratio=Z.cluster_bootstrap([x["ratio"] for x in q], [x["acq"] for x in q], n_boot=500))
    return res


def norm_variance(rows):
    """How much of the spread of view median intensity (log units) is acquisition vs tissue vs level."""
    out = {}
    for g in ("main", "all"):
        rs = [r for r in rows if r["coverage"] > 0.5 and (g == "all" or r["group"] in MAIN)]
        y = col(rs, "p50")
        out[g] = dict(acq_first=Z.variance_shares(y, dict(acquisition=[r["acq"] for r in rs],
                                                             tissue=[r["tissue"] for r in rs],
                                                             level=[r["level"] for r in rs])),
                      tissue_first=Z.variance_shares(y, dict(tissue=[r["tissue"] for r in rs],
                                                             level=[r["level"] for r in rs],
                                                             acquisition=[r["acq"] for r in rs])),
                      n_views=len(rs), n_acq=len({r["acq"] for r in rs}))
    return out


# ------------------------------------------------------------------------------------------------------ probe

QK = ("p1", "p5", "p25", "p50", "p75", "p95", "p99")


def features(rows, kind, vox, acq_ref=None):
    """View-level features for the probe. kind: raw (absolute log-intensity quantiles), acq (quantiles minus the
    acquisition's median view p50: per-slab normalisation), view (quantile shape only: per-view standardisation).
    Texture features (scale-free LoG energy profile, ACF lengths in voxels, spectral slope, SNR) and coverage are always
    included except for raw. vox adds log2 of the voxel size."""
    X = []
    for r in rows:
        q = np.array([r[k] for k in QK], float)
        if kind == "raw":
            f = list(q) + [r["coverage"]]
        else:
            if kind == "acq":
                f = list(q - acq_ref[r["acq"]])
            else:
                f = list((q - q[3]) / max(q[5] - q[1], 1e-3))
            le = np.array([r[f"loge_{s:.2f}"] for s in Z.LOG_SIGMAS_VOX], float)
            le = np.log(le + 1e-12)
            f += list(le - le.mean()) + [math.log(max(r[k], 1e-3)) for k in ("acf_x_vox", "acf_y_vox", "acf_z_vox")]
            f += [r["spec_slope"], math.log(max(r["snr"], 1e-3)) if np.isfinite(r["snr"]) else 0.0, r["coverage"]]
        if vox:
            f.append(math.log2(float(r["voxel_x_um"])))
        X.append(f)
    X = np.nan_to_num(np.array(X, float), nan=0.0, posinf=0.0, neginf=0.0)
    return X


def softmax_fit(X, y, k, l2=1.0):
    from scipy.optimize import minimize
    n, d = X.shape
    Y = np.eye(k)[y]

    def f(w):
        W = w.reshape(d + 1, k)
        z = X @ W[:-1] + W[-1]
        z -= z.max(1, keepdims=True)
        lp = z - np.log(np.exp(z).sum(1, keepdims=True))
        loss = -(Y * lp).sum() / n + 0.5 * l2 * (W[:-1] ** 2).sum() / n
        g = np.exp(lp) - Y
        gW = np.vstack([X.T @ g / n + l2 * W[:-1] / n, g.mean(0)])
        return loss, gW.ravel()

    w = minimize(f, np.zeros((d + 1) * k), jac=True, method="L-BFGS-B", options=dict(maxiter=500)).x
    return w.reshape(d + 1, k)


def bal_acc(y, p, k):
    rec = [np.mean(p[y == c] == c) for c in range(k) if np.any(y == c)]
    return float(np.mean(rec)) if rec else float("nan")


def probe(train_rows, eval_sets, seed=0):
    """Leave-one-acquisition-out, cross-level transfer of a softmax probe for the (heuristic) tissue type."""
    S.assert_train_only(train_rows)
    classes = list(TISSUE_ORDER)
    k = len(classes)
    acq_ref = defaultdict(list)
    for rs in [train_rows] + [v for v in eval_sets.values()]:
        for r in rs:
            if r["coverage"] > 0.5:
                acq_ref[r["acq"]].append(r["p50"])
    acq_ref = {a: float(np.median(v)) for a, v in acq_ref.items()}
    regimes = {"fine->coarse": ((0, 1, 2), (4, 5, 6)), "coarse->fine": ((4, 5, 6), (0, 1, 2)),
               "all->all": (tuple(range(7)), tuple(range(7)))}
    variants = [(kind, vox) for kind in ("raw", "acq", "view") for vox in (False, True)]
    acqs = sorted({r["acq"] for r in train_rows})
    res = {}
    for reg, (la, lb) in regimes.items():
        for kind, vox in variants:
            name = f"{kind}{'+vox' if vox else ''}"
            preds = []
            for a in acqs:
                tr = [r for r in train_rows if r["acq"] != a and r["level"] in la]
                te = [r for r in train_rows if r["acq"] == a and r["level"] in lb]
                if not te:
                    continue
                Xtr, Xte = features(tr, kind, vox, acq_ref), features(te, kind, vox, acq_ref)
                mu, sd = Xtr.mean(0), Xtr.std(0) + 1e-6
                W = softmax_fit((Xtr - mu) / sd, np.array([classes.index(r["tissue"]) for r in tr]), k)
                p = np.argmax(((Xte - mu) / sd) @ W[:-1] + W[-1], 1)
                preds += [dict(acq=r["acq"], y=classes.index(r["tissue"]), p=int(pi)) for r, pi in zip(te, p)]
            fn = lambda q: bal_acc(np.array([x["y"] for x in q]), np.array([x["p"] for x in q]), k)  # noqa: E731
            res[f"{reg}|{name}"] = boot_fn(preds, fn, n_boot=500, seed=seed)
    held = {}
    for kind, vox in variants:
        name = f"{kind}{'+vox' if vox else ''}"
        Xtr = features(train_rows, kind, vox, acq_ref)
        mu, sd = Xtr.mean(0), Xtr.std(0) + 1e-6
        W = softmax_fit((Xtr - mu) / sd, np.array([classes.index(r["tissue"]) for r in train_rows]), k)
        for sname, rs in eval_sets.items():
            p = np.argmax(((features(rs, kind, vox, acq_ref) - mu) / sd) @ W[:-1] + W[-1], 1)
            y = np.array([classes.index(r["tissue"]) for r in rs])
            held[f"{sname}|{name}"] = dict(ba=bal_acc(y, p, k), n=len(rs), n_acq=len({r["acq"] for r in rs}))
    return dict(cv=res, heldout=held, chance=1.0 / k, classes=classes)


# ----------------------------------------------------------------------------------------------------- figures


def figures(train, tab, figdir):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    os.makedirs(figdir, exist_ok=True)
    plt.rcParams.update({"font.size": 8, "axes.spines.top": False, "axes.spines.right": False})
    colors = {"YO": "#2a6fdb", "NN": "#d9822b", "LEC": "#3a9e5c", "minor": "#8a8a8a"}

    def med_by(rows, key, xs="voxel_x_um"):
        lv = defaultdict(list)
        for r in rows:
            lv[r["level"]].append(r)
        x, y, lo, hi = [], [], [], []
        for l in sorted(lv):
            b = Z.cluster_bootstrap(col(lv[l], key), [r["acq"] for r in lv[l]], n_boot=300)
            x.append(np.median(col(lv[l], xs)))
            y.append(b["est"])
            lo.append(b["lo"])
            hi.append(b["hi"])
        return [np.array(t, float) for t in (x, y, lo, hi)]

    tissue_rows = [r for r in train if r["tissue"] in ("cortex", "white_matter")]
    # Fig 1: characteristic size in voxels and in um vs voxel size
    fig, ax = plt.subplots(1, 3, figsize=(9, 2.8))
    for g in ("YO", "NN", "LEC"):
        for mag, ls in (("4x", "-"), ("15x", "--")):
            rs = [r for r in tissue_rows if r["group"] == g and r["mag"] == mag]
            if not rs:
                continue
            for i, key in enumerate(("acf_x_vox", "acf_x_um", "blob_sigma_um")):
                x, y, lo, hi = med_by(rs, key)
                ax[i].plot(x, y, ls, marker="o", ms=3, color=colors[g], label=f"{g} {mag}")
                ax[i].fill_between(x, np.where(np.isfinite(lo), lo, y), np.where(np.isfinite(hi), hi, y),
                                   color=colors[g], alpha=0.15, lw=0)
    xs = np.array([0.3, 200])
    ax[1].plot(xs, xs, ":", color="k", lw=0.8, label="1 voxel")
    for a, t in zip(ax, ("ACF length along x (voxels)", "ACF length along x (um)", "LoG blob scale (um)")):
        a.set_xscale("log")
        a.set_yscale("log")
        a.set_xlabel("voxel size x (um)")
        a.set_title(t)
    ax[0].legend(frameon=False, fontsize=6)
    fig.tight_layout()
    fig.savefig(os.path.join(figdir, "fig1_scale.png"), dpi=90)
    plt.close(fig)

    # Fig 2: intensity and noise vs level, per tissue (main stains, 4x)
    fig, ax = plt.subplots(1, 4, figsize=(10, 2.6))
    tcol = dict(zip(TISSUE_ORDER, ("#c0392b", "#2c3e50", "#e67e22", "#8e44ad", "#16a085", "#7f8c8d", "#bdc3c7")))
    main4 = [r for r in train if r["group"] in MAIN and r["mag"] == "4x"]
    for t in TISSUE_ORDER:
        rs = [r for r in main4 if r["tissue"] == t]
        for i, key in enumerate(("p50", "dyn_range", "noise", "snr")):
            x, y, lo, hi = med_by(rs, key)
            ax[i].plot(x, y, marker="o", ms=2.5, color=tcol[t], label=t, lw=1)
    for a, t in zip(ax, ("median log(I+1)", "p99 - p1 (log units)", "noise sigma (log units)", "SNR")):
        a.set_xscale("log")
        a.set_xlabel("voxel size x (um)")
        a.set_title(t)
    ax[3].set_yscale("log")
    ax[0].legend(frameon=False, fontsize=6, ncol=2)
    fig.tight_layout()
    fig.savefig(os.path.join(figdir, "fig2_intensity_noise.png"), dpi=90)
    plt.close(fig)

    # Fig 3: per-acquisition median intensity of cortex/WM views vs level (the normalisation problem)
    fig, ax = plt.subplots(1, 2, figsize=(6.5, 2.6))
    acqs = sorted({r["acq"] for r in train})
    for a in acqs:
        rs = [r for r in train if r["acq"] == a]
        g = rs[0]["group"]
        for i, t in enumerate(("cortex", "white_matter")):
            lv = sorted({r["level"] for r in rs if r["tissue"] == t})
            med = [np.median([r["p50"] for r in rs if r["tissue"] == t and r["level"] == l]) for l in lv]
            ax[i].plot(lv, med, color=colors[g], lw=0.8, alpha=0.9 if g in MAIN else 0.4)
    for a, t in zip(ax, ("cortex views", "white-matter views")):
        a.set_xlabel("pyramid level")
        a.set_ylabel("median log(I+1)")
        a.set_title(t + " (median per acquisition)")
    fig.tight_layout()
    fig.savefig(os.path.join(figdir, "fig3_acq_intensity.png"), dpi=90)
    plt.close(fig)


def probe_figure(pr, figdir):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    regs = ("fine->coarse", "coarse->fine", "all->all")
    names = ("raw", "raw+vox", "acq", "acq+vox", "view", "view+vox")
    fig, ax = plt.subplots(figsize=(6.5, 2.6))
    w = 0.13
    for j, n in enumerate(names):
        e = [pr["cv"][f"{r}|{n}"] for r in regs]
        y = np.array([x["est"] for x in e])
        err = np.array([[x["est"] - x["lo"] for x in e], [x["hi"] - x["est"] for x in e]])
        ax.bar(np.arange(3) + (j - 2.5) * w, y, w, yerr=err, capsize=1.5, label=n,
               color=plt.cm.tab20(j), error_kw=dict(lw=0.6))
    ax.axhline(pr["chance"], ls=":", color="k", lw=0.8)
    ax.set_xticks(range(3))
    ax.set_xticklabels(regs)
    ax.set_ylabel("balanced accuracy (7 heuristic tissue types)")
    ax.set_ylim(0, 1)
    ax.legend(frameon=False, fontsize=6, ncol=3)
    fig.tight_layout()
    fig.savefig(os.path.join(figdir, "fig4_probe.png"), dpi=90)
    plt.close(fig)


def cmd_summarize(a):
    rows = load(a.out)
    split = S.load_split(a.splits) if a.splits else S.load_split()
    for r in rows:
        r["split2"] = S.split_of(r, split)
        assert r["split2"] == r["split"], (r["view_id"], r["split2"], r["split"])
    train = [r for r in rows if r["split"] == "train"]
    S.assert_train_only(train)
    held = {s: [r for r in rows if r["split"] == s] for s in ("heldout_subject", "heldout_slab")}
    out = dict(n_views=len(rows), n_train=len(train), n_held={k: len(v) for k, v in held.items()})
    out["table_train"] = table(train)
    out["table_heldout"] = {k: table(v, ("stain", "level", "tissue")) for k, v in held.items()}
    tis = ("cortex", "white_matter")
    out["slopes_train"] = {k: scale_slopes(train, k, tissues=tis) for k in ("acf_x_um", "blob_sigma_um", "acf_z_um")}
    out["slopes_train_all_tissue"] = {k: scale_slopes(train, k) for k in ("acf_x_um", "blob_sigma_um")}
    # matched-um comparison inside YO: 15x levels 3-6 vs 4x levels 0-3 at the same voxel size
    yo = [r for r in train if r["stain"] == "YO" and r["tissue"] in tis]
    out["yo_matched"] = {}
    for l15, l4 in ((3, 0), (4, 1), (5, 2), (6, 3)):
        e = {}
        for tag, rs in (("15x", [r for r in yo if r["mag"] == "15x" and r["level"] == l15]),
                        ("4x", [r for r in yo if r["mag"] == "4x" and r["level"] == l4])):
            e[tag] = {k: Z.cluster_bootstrap(col(rs, k), [r["acq"] for r in rs], n_boot=300)
                      for k in ("voxel_x_um", "acf_x_vox", "blob_sigma_um", "p50", "noise", "snr", "spec_slope")}
            e[tag]["level"] = l15 if tag == "15x" else l4
        out["yo_matched"][f"15x L{l15} vs 4x L{l4}"] = e
    out["slopes_by_tissue"] = {t: scale_slopes([r for r in train if r["group"] in MAIN and r["mag"] == "4x"],
                                               "acf_x_um", tissues=(t,)) for t in TISSUE_ORDER}
    out["peak_retention_train"] = peak_retention([r for r in train if r["group"] in MAIN and r["mag"] == "4x"])
    out["norm_variance_train"] = norm_variance(train)
    out["probe"] = probe(train, held)
    with open(os.path.join(a.out, "summary.json"), "w") as f:
        json.dump(r3(out), f, indent=1)
    if a.figs:
        figures(train, out["table_train"], a.figs)
        probe_figure(out["probe"], a.figs)
    print(json.dumps(r3({k: out[k] for k in ("slopes_train", "norm_variance_train")}), indent=1)[:4000])


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("stats")
    s.add_argument("--bank", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--workers", type=int, default=os.cpu_count() or 1)
    s = sub.add_parser("summarize")
    s.add_argument("--out", required=True)
    s.add_argument("--figs", default=None)
    s.add_argument("--splits", default=None)
    a = p.parse_args(argv)
    {"stats": cmd_stats, "summarize": cmd_summarize}[a.cmd](a)


if __name__ == "__main__":
    main()
