"""Evaluation of the issue #17 task heads on held-out bank views, per pyramid level (does a head work from about
5 um/px to the whole slab?). Like ``hwseg.train.dense_eval``, nothing here is accuracy: there are no human labels,
so predictions are compared with the rule-made targets that trained them (consistency with the rule) and with
themselves (contrast and scale consistency, no labels).

Items (a head can give several):

- ``vessels``: vessel foreground (binary) where the vessel rule is valid;
- ``tissue_sulci/tissue`` and ``tissue_sulci/sulcus``: one-vs-rest for the tissue and the sulcus-or-hole classes;
- ``cortex_wm/wm``: white matter vs cortex inside tissue (binary, white matter positive);
- ``depth``: relative cortical depth inside cortex (regression: mean absolute error, and agreement of the five
  equal depth bands of ``hwseg.train.task_targets.DEPTH_BANDS``).

For each item and level: agreement where the rule gives a target, and the predicted foreground fraction on the views
where it gives none (what a head does outside the rule's range: other stains, other levels).

Every prediction gets the view's own context when the dataset has one (candidate (a) of issue #13,
``dense_eval.context_of``), so a multi-level model is not evaluated with its context off."""
from __future__ import annotations

import numpy as np

from . import dense_eval as DE
from .task_targets import depth_band

TASK_HEADS = ("vessels", "tissue_sulci", "cortex_wm", "depth")
NOTE = ("Consistency with the rule-made targets (weak labels of source program) and self-consistency, not accuracy: "
        "there are no human labels yet.")
REGRESSION = ("depth",)


def masks_of(pred, arrays, weights):
    """{item: (prediction, target or None, mask)} for one view. The mask is where the rule gives a target with
    weight; target None (and the whole view with data as mask) when it gives none."""
    present = arrays["present"] > 0
    out = {}
    if "vessels" in pred:
        ok = weights.get("w_ves", 0) > 0 and "ves_fg" in arrays
        out["vessels"] = (pred["vessels"] > 0.5, arrays["ves_fg"] > 0 if ok else None, present)
    if "tissue_sulci" in pred:
        cls = pred["tissue_sulci"].argmax(0)
        ok = weights.get("w_tsul", 0) > 0 and "tsul" in arrays
        m = present & (arrays["tsul_m"] > 0) if ok else present
        for name, c in (("tissue", 2), ("sulcus", 1)):
            out[f"tissue_sulci/{name}"] = (cls == c, arrays["tsul"] == c if ok else None, m)
    if "cortex_wm" in pred:
        ok = weights.get("w_cwm", 0) > 0 and "cwm" in arrays
        m = present & (arrays["cwm_m"] > 0) if ok else present
        out["cortex_wm/wm"] = (pred["cortex_wm"] > 0.5, arrays["cwm"] > 0 if ok else None, m)
    if "depth" in pred:
        ok = weights.get("w_dep", 0) > 0 and "depth" in arrays
        m = present & (arrays["depth_m"] > 0) if ok else present
        out["depth"] = (pred["depth"], arrays["depth"].astype(np.float32) if ok else None, m)
    return out


def _empty():
    return {"counts": np.zeros(4, np.int64), "abs_err": [], "band_agree": [], "n": 0}


def evaluate(net, ds, device, amp=None, max_views=0):
    """Per item and level: agreement with the rule (binary report, or MAE and band agreement for depth), and the
    predicted fraction (or median depth) on views without a target."""
    acc: dict = {}
    off: dict = {}
    for j in DE.pick(ds, max_views):
        x, arrays, weights, sp = ds.full_view(j)
        pred, lv = DE.predict(net, x, sp, device, amp, DE.context_of(ds, j)), str(int(ds.rows[j]["level"]))
        for item, (p, t, m) in masks_of(pred, arrays, weights).items():
            if not m.any():
                continue
            if t is None:
                v = float(np.median(p[m])) if item in REGRESSION else float(p[m].mean())
                off.setdefault(item, {}).setdefault(lv, []).append(v)
                continue
            a = acc.setdefault(item, {}).setdefault(lv, _empty())
            if item in REGRESSION:
                e = np.abs(p[m] - t[m])
                a["abs_err"].append(e)
                a["band_agree"].append(depth_band(p[m]) == depth_band(t[m]))
            else:
                a["counts"] += DE._counts(p[m], t[m])
            a["n"] += 1
    out = {}
    for item in sorted(set(acc) | set(off)):
        per = {}
        for lv, a in sorted(acc.get(item, {}).items()):
            if item in REGRESSION:
                e, b = np.concatenate(a["abs_err"]), np.concatenate(a["band_agree"])
                per[lv] = {"n_views": a["n"], "n_voxels": int(e.size), "mae": float(e.mean()),
                           "band_agreement": float(b.mean())}
            else:
                per[lv] = dict(DE.binary_report(*a["counts"]), n_views=a["n"])
        out[item] = {"per_level": per,
                     "no_target_views": {lv: {"n_views": len(v), "median": float(np.median(v))}
                                         for lv, v in sorted(off.get(item, {}).items())}}
        if item not in REGRESSION and per:
            out[item]["overall"] = DE.binary_report(*sum(a["counts"] for a in acc[item].values()))
        elif per:
            e = np.concatenate([x for a in acc[item].values() for x in a["abs_err"]])
            b = np.concatenate([x for a in acc[item].values() for x in a["band_agree"]])
            out[item]["overall"] = {"mae": float(e.mean()), "band_agreement": float(b.mean()), "n_voxels": int(e.size)}
    return out


def _agree(item, a, b, m):
    if item in REGRESSION:
        return float(np.abs(a[m] - b[m]).mean())
    return DE._dice(a[m], b[m])


def contrast_consistency(net, ds, device, amp=None, max_views=40, seed=0):
    """Per perturbation and item: Dice of the prediction with itself (binary items) or mean absolute change (depth),
    over the voxels where the rule gives a target."""
    res: dict = {}
    for j in DE.pick(ds, max_views):
        x, arrays, weights, sp = ds.full_view(j)
        base = masks_of(DE.predict(net, x, sp, device, amp, DE.context_of(ds, j)), arrays, weights)
        for name, f in DE._perturbations(seed + j).items():                  # the context gets the perturbation too
            pert = masks_of(DE.predict(net, f(x, sp), sp, device, amp, DE.context_of(ds, j, fn=f)), arrays, weights)
            for item, (p0, t, m) in base.items():
                if t is not None and m.any():
                    res.setdefault(name, {}).setdefault(item, []).append(_agree(item, p0, pert[item][0], m))
    return {k: {i: float(np.mean(v)) for i, v in r.items()} for k, r in res.items()}


def _fraction(item, p, m):
    if not m.any():
        return None
    return float(np.median(p[m])) if item in REGRESSION else float(p[m].mean())


def scale_consistency(net, ds, device, amp=None, max_pairs=60):
    """The same region at levels L and L+1: ratio of predicted foreground fractions (L+1 / L; 1 is consistent) for
    binary items, difference of median depth for depth; the rule's own value for reference."""
    by: dict = {}
    for j, r in enumerate(ds.rows):
        by.setdefault((r["shard"], r["tissue"], r["center_index"]), {})[int(r["level"])] = j
    pairs = sorted((lv, c[lv], c[lv + 1]) for c in by.values() for lv in c if lv + 1 in c)
    if max_pairs and len(pairs) > max_pairs:
        keep = []
        for lv in sorted({p[0] for p in pairs}):
            keep += [p for p in pairs if p[0] == lv][: max(1, max_pairs // 6)]
        pairs = keep
    res: dict = {}
    for lv, j0, j1 in pairs:
        x0, a0, w0, sp0 = ds.full_view(j0)
        x1, a1, w1, sp1 = ds.full_view(j1)
        off = np.round((DE._origin(ds.rows[j0]) - DE._origin(ds.rows[j1])) / sp1).astype(int)
        size = [n // 2 for n in x0.shape]
        if (off < 0).any() or any(o + s > n for o, s, n in zip(off, size, x1.shape)):
            continue
        sl = tuple(slice(o, o + s) for o, s in zip(off, size))
        i0 = masks_of(DE.predict(net, x0, sp0, device, amp, DE.context_of(ds, j0)), a0, w0)
        i1 = masks_of(DE.predict(net, x1, sp1, device, amp, DE.context_of(ds, j1)), a1, w1)
        for item, (p0, t0, m0) in i0.items():
            p1, t1, m1 = i1[item]
            m1 = m1[sl]
            f0, f1 = _fraction(item, p0, m0), _fraction(item, p1[sl], m1)
            if f0 is None or f1 is None:
                continue
            r = res.setdefault(f"{lv}-{lv + 1}", {}).setdefault(item, {"model": [], "rule": []})
            if item in REGRESSION:
                r["model"].append(f1 - f0)
                if t0 is not None and t1 is not None and m0.any() and m1.any():
                    r["rule"].append(_fraction(item, t1[sl], m1) - _fraction(item, t0, m0))
            else:
                if f0 > 0:
                    r["model"].append(f1 / f0)
                if t0 is not None and t1 is not None:
                    g0, g1 = _fraction(item, t0, m0), _fraction(item, t1[sl], m1)
                    if g0 and g1 is not None:
                        r["rule"].append(g1 / g0)
    return {k: {i: {"model": float(np.median(r["model"])) if r["model"] else None,
                    "rule": float(np.median(r["rule"])) if r["rule"] else None, "n_pairs": len(r["model"]),
                    "statistic": "median depth difference" if i in REGRESSION else "median fraction ratio"}
                for i, r in items.items()} for k, items in sorted(res.items())}


def report(net, ds, device, amp=None, max_views=0):
    return {"note": NOTE, "rule_agreement": evaluate(net, ds, device, amp, max_views),
            "contrast": contrast_consistency(net, ds, device, amp, max_views or 40),
            "scale": scale_consistency(net, ds, device, amp, max_views or 60)}
