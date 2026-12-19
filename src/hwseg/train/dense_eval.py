"""Dense evaluation of the U-Net on held-out bank views (issue #12), until the evaluation harness (#16) takes over.

Nothing here is accuracy. There are no human labels yet, so:

- ``evaluate_dense`` compares predictions with the rule-made targets (``hwseg.train.targets``) on whole held-out
  views: voxel Dice/IoU/balanced accuracy/MCC and PR-AUC (with its prevalence floor and the lift over it) for tissue
  and nuclei foreground, instance F1 at IoU 0.5 for nuclei, and object density, each with the number of views and
  95% intervals from a view-level bootstrap. It is reported as **consistency with the rule, not accuracy**
  (DECISION-pseudo-labels.md, point 4).
- ``consistency`` needs no labels at all: (1) contrast consistency, the agreement of predictions on a view with
  predictions on the same view after monotone intensity maps, a bias field and noise; (2) scale consistency, the
  agreement of predictions for the same physical region seen at pyramid levels L and L+1 (every bank centre is
  stored at levels 0-6): tissue Dice and tissue-fraction difference, and the ratio of nuclei densities; (3) tile
  consistency, the agreement of predictions on 16 x 64 x 64 tiles with the prediction on the whole view."""
from __future__ import annotations

import numpy as np

from ..labels import instance_agreement
from . import augment as A
from . import targets as T

NOTE = ("Consistency with the rule-made targets of hwseg.train.targets (weak labels of source program), not accuracy: "
        "there are no human labels yet.")


def _pad_to(x, multiple):
    """Edge-pad to a multiple of the strides, with more than one bottleneck voxel (instance norm needs it)."""
    size = [max(-(-n // m) * m, m) for n, m in zip(x.shape, multiple)]
    if all(s == m for s, m in zip(size, multiple)):
        size[-1] *= 2
    return np.pad(x, [(0, s - n) for s, n in zip(size, x.shape)], mode="edge")


def predict(net, x, spacing_um, device, amp=None, context=None):
    """Probabilities for one normalised view ``x`` (z, y, x): ``tissue`` (P(tissue)), ``nuc_fg``, ``nuc_dist``,
    ``cls`` (stratum probabilities). The view is edge-padded to a multiple of the network's strides. ``context``
    (candidate (a), issue #13): ``fn(size) -> (array, present)``, the coarser view for the padded box (``context_of``)."""
    import torch
    mult = tuple(getattr(net, "multiple", (1, 1, 1)))
    xp = _pad_to(np.asarray(x, np.float32), mult)
    sp = torch.from_numpy(np.log2(np.asarray(spacing_um, np.float32))[None]).to(device)
    kw = {}
    if context is not None:
        c, present = context(xp.shape)
        kw = {"context": torch.from_numpy(np.ascontiguousarray(c, np.float32)[None, None]).to(device),
              "present": torch.tensor([[float(present)]], device=device)}
    was = net.training
    net.eval()
    with torch.no_grad(), torch.autocast(device.type, dtype=amp, enabled=amp is not None):
        out = net(torch.from_numpy(xp[None, None]).to(device), sp, **kw)
    net.train(was)
    out = out if isinstance(out, dict) else {"cls": out}
    crop = (0, *[slice(0, n) for n in x.shape])
    res = {}
    if "tissue" in out:
        res["tissue"] = out["tissue"].float().softmax(1)[:, 1].cpu().numpy()[crop]
    if "nuclei" in out:
        s = torch.sigmoid(out["nuclei"].float()).cpu().numpy()
        res["nuc_fg"], res["nuc_dist"] = s[:, 0][crop], s[:, 1][crop]
    if "vessels" in out:                                      # issue #17 task heads
        res["vessels"] = torch.sigmoid(out["vessels"].float())[:, 0].cpu().numpy()[crop]
    if "tissue_sulci" in out:                                 # (3, z, y, x) class probabilities
        res["tissue_sulci"] = out["tissue_sulci"].float().softmax(1)[0].cpu().numpy()[(slice(None), *crop[1:])]
    for h in ("cortex_wm", "depth"):
        if h in out:
            res[h] = torch.sigmoid(out[h].float())[:, 0].cpu().numpy()[crop]
    if "cls" in out:
        res["cls"] = out["cls"].float().softmax(1)[0].cpu().numpy()
    return res


def context_of(ds, j, corner=(0, 0, 0), fn=None):
    """``predict``'s context for row j's box starting at ``corner`` (whole view: (0, 0, 0)), or None when the dataset
    has no context (any model but candidate (a)). ``fn(x, spacing_um)`` perturbs the context like the view."""
    if not getattr(ds, "context", None):
        return None
    return lambda size: ds.context_crop(j, corner, size, fn)


def mcc(tp, fp, fn, tn):
    """Matthews correlation from counts (None when a margin is empty)."""
    tp, fp, fn, tn = (float(v) for v in (tp, fp, fn, tn))
    den = np.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn))
    return float((tp * tn - fp * fn) / den) if den > 0 else None


def binary_report(tp, fp, fn, tn):
    tp, fp, fn, tn = (int(v) for v in (tp, fp, fn, tn))
    n = tp + fp + fn + tn
    pos, neg = tp + fn, fp + tn

    def div(a, b):
        return float(a / b) if b else None
    rec, spec = div(tp, pos), div(tn, neg)
    return {"n_voxels": n, "prevalence_target": div(pos, n), "prevalence_pred": div(tp + fp, n),
            "dice": div(2 * tp, 2 * tp + fp + fn), "iou": div(tp, tp + fp + fn), "precision": div(tp, tp + fp),
            "recall": rec, "specificity": spec,
            "balanced_accuracy": (rec + spec) / 2 if rec is not None and spec is not None else None,
            "mcc": mcc(tp, fp, fn, tn)}


def _counts(p, t):
    return np.array([(p & t).sum(), (p & ~t).sum(), (~p & t).sum(), (~p & ~t).sum()], np.int64)


BINS = 200                                                    # probability histogram for PR-AUC (bin width 0.005)


def _hist(prob, t):
    """(2, BINS) counts of predicted probabilities for target-negative (row 0) and target-positive (row 1) voxels."""
    b = np.minimum((np.asarray(prob, np.float64) * BINS).astype(np.int64), BINS - 1)
    return np.stack([np.bincount(b[~t], minlength=BINS), np.bincount(b[t], minlength=BINS)]).astype(np.int64)


def pr_auc(h):
    """Average precision (step-wise area under the precision-recall curve) from a (2, BINS) histogram, thresholds at
    the bin edges from high to low. Ties inside a bin are one step; with 200 bins the error is small."""
    neg, pos = h[..., 0, ::-1].astype(np.float64), h[..., 1, ::-1].astype(np.float64)
    tp, fp = np.cumsum(pos, -1), np.cumsum(neg, -1)
    npos = tp[..., -1:]
    with np.errstate(divide="ignore", invalid="ignore"):
        prec = np.where(tp + fp > 0, tp / (tp + fp), 1.0)
        rec_step = np.where(npos > 0, pos / npos, 0.0)
    ap = (prec * rec_step).sum(-1)
    return np.where(npos[..., 0] > 0, ap, np.nan)


def _ci(v):
    v = np.asarray(v, float)
    v = v[np.isfinite(v)]
    return [float(np.percentile(v, 2.5)), float(np.percentile(v, 97.5))] if v.size else None


def view_bootstrap(counts, hists=None, inst=None, n_boot=1000, seed=0):
    """95% percentile intervals over views: resample views with replacement and recompute the micro-averaged Dice,
    MCC, PR-AUC (from the views' probability histograms) and instance F1 (from per-view matched / unmatched counts).
    Voxels within a view are not independent, so the view, not the voxel, is the unit."""
    counts = np.asarray(counts, np.float64)
    nv = len(counts)
    if nv == 0:
        return {}
    w = np.random.default_rng(seed).multinomial(nv, np.full(nv, 1.0 / nv), size=n_boot).astype(np.float64)
    tp, fp, fn, tn = (w @ counts).T
    with np.errstate(divide="ignore", invalid="ignore"):
        dice = np.where(2 * tp + fp + fn > 0, 2 * tp / (2 * tp + fp + fn), np.nan)
        den = np.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn))
        m = np.where(den > 0, (tp * tn - fp * fn) / den, np.nan)
    out = {"n_boot": n_boot, "dice": _ci(dice), "mcc": _ci(m)}
    if hists is not None:
        hb = np.einsum("bv,vkn->bkn", w, np.asarray(hists, np.float64))
        out["pr_auc"] = _ci(pr_auc(hb))
    if inst is not None:
        mt, um, ur = (w @ np.asarray(inst, np.float64)).T               # matched, unmatched model, unmatched rule
        with np.errstate(divide="ignore", invalid="ignore"):
            out["instance_f1"] = _ci(np.where(2 * mt + um + ur > 0, 2 * mt / (2 * mt + um + ur), np.nan))
    return out


def _section(per_view, levels):
    """Report of one binary output from per-view counts and histograms: micro-averaged metrics, PR-AUC with its
    prevalence floor and lift, per-level Dice with the number of views, and view-level bootstrap intervals."""
    c = np.array([v["counts"] for v in per_view])
    h = np.array([v["hist"] for v in per_view])
    rep = binary_report(*c.sum(0))
    ap = float(pr_auc(h.sum(0)))
    floor = rep["prevalence_target"]
    rep.update(pr_auc=ap, pr_auc_floor=floor, pr_auc_lift=ap / floor if floor else None, n_views=len(per_view))
    by = {}
    for v, lv in zip(per_view, levels):
        by.setdefault(lv, []).append(v["counts"])
    rep["per_level_dice"] = {k: binary_report(*np.sum(v, 0))["dice"] for k, v in sorted(by.items())}
    rep["per_level_n_views"] = {k: len(v) for k, v in sorted(by.items())}
    inst = np.array([v["inst"] for v in per_view]) if per_view and "inst" in per_view[0] else None
    rep["ci95"] = view_bootstrap(c, h, inst)
    return rep


def pick(ds, max_views=0):
    """All rows, or a deterministic subsample stratified over (stain, level)."""
    n = len(ds.rows)
    if not max_views or max_views >= n:
        return list(range(n))
    by: dict = {}
    for j, r in enumerate(ds.rows):
        by.setdefault((r["stain"], int(r["level"])), []).append(j)
    out, groups = [], [by[k] for k in sorted(by)]
    while len(out) < max_views:
        for g in groups:
            if g and len(out) < max_views:
                out.append(g.pop(0))
    return sorted(out)


def evaluate_dense(net, ds, device, amp=None, max_views=0):
    """Whole-view predictions against the rule-made targets on rows of ``ds`` (consistency, not accuracy).

    Voxel metrics are micro-averaged over the views (sums of counts); intervals come from a view-level bootstrap
    (``view_bootstrap``), because voxels of one view are not independent."""
    tis, nuc, tis_lv, nuc_lv = [], [], [], []
    inst = {"matched": 0, "unmatched_rule": 0, "unmatched_model": 0}
    frac, dens = [], []
    idx = pick(ds, max_views)
    for j in idx:
        x, arrays, weights, sp = ds.full_view(j)
        pred, lv = predict(net, x, sp, device, amp, context_of(ds, j)), str(int(ds.rows[j]["level"]))
        m = arrays["present"] > 0
        if "tissue" in pred and "tissue" in arrays and m.any():
            t = arrays["tissue"][m] > 0
            tis.append({"counts": _counts(pred["tissue"][m] > 0.5, t), "hist": _hist(pred["tissue"][m], t)})
            tis_lv.append(lv)
            frac.append(abs(float((pred["tissue"][m] > 0.5).mean()) - float(t.mean())))
        if "nuc_fg" in pred and weights.get("w_nuc", 0) > 0 and m.any():
            t = arrays["nuc_fg"][m] > 0
            ip = T.decode_instances(pred["nuc_fg"], pred["nuc_dist"], sp)
            ag = instance_agreement(arrays["nuc_inst"], ip)
            inst["matched"] += ag["matched"]
            inst["unmatched_rule"] += ag["unmatched_a"]
            inst["unmatched_model"] += ag["unmatched_b"]
            nuc.append({"counts": _counts(pred["nuc_fg"][m] > 0.5, t), "hist": _hist(pred["nuc_fg"][m], t),
                        "inst": [ag["matched"], ag["unmatched_b"], ag["unmatched_a"]]})
            nuc_lv.append(lv)
            vol = float(np.prod(np.asarray(x.shape) * sp)) * 1e-9
            dens.append((ag["n_a"] / vol, ag["n_b"] / vol))
    out = {"kind": "consistency_not_accuracy", "note": NOTE, "n_views": len(idx)}
    if tis:
        out["tissue"] = dict(_section(tis, tis_lv), mean_abs_fraction_diff=float(np.mean(frac)) if frac else None)
    if nuc:
        tp, fp, fn = inst["matched"], inst["unmatched_model"], inst["unmatched_rule"]
        d = np.asarray(dens)
        out["nuclei"] = dict(_section(nuc, nuc_lv),
                             instances=dict(inst, f1_iou50=2 * tp / (2 * tp + fp + fn) if tp + fp + fn else None),
                             density_per_mm3_rule_median=float(np.median(d[:, 0])),
                             density_per_mm3_model_median=float(np.median(d[:, 1])))
    return out


# ---------------------------------------------------------------------------------------------- consistency


def _perturbations(seed):
    """Monotone intensity maps (on the normalised view), a bias field and noise. Fixed, seeded."""
    def gamma(g):
        def f(x, sp):
            lo, hi = float(x.min()), float(x.max())
            return x if hi - lo < 1e-6 else (((x - lo) / (hi - lo)) ** g * (hi - lo) + lo).astype(np.float32)
        return f
    return {"gamma_0.6": gamma(0.6), "gamma_1.6": gamma(1.6),
            "scale_0.7": lambda x, sp: (x * 0.7).astype(np.float32), "scale_1.4": lambda x, sp: (x * 1.4).astype(np.float32),
            "shift_-1": lambda x, sp: (x - 1.0).astype(np.float32), "shift_+1": lambda x, sp: (x + 1.0).astype(np.float32),
            "noise_0.1": lambda x, sp: A.noise(x, np.random.default_rng(seed), sp, sigma=(0.1, 0.1)),
            "bias_0.3": lambda x, sp: A.bias(x, np.random.default_rng(seed), sp, sigma=(0.3, 0.3), scale_um=(500, 500))}


def _dice(a, b):
    s = int(a.sum()) + int(b.sum())
    return 2 * int((a & b).sum()) / s if s else 1.0


CONTRAST_NOTE = ("agreement of predictions with themselves after the perturbation (no labels); count ratio = median "
                 "perturbed / unperturbed nuclei count. Perturbations act on the normalized view. ")
CONTRAST_NOTE_INSTANCE = ("scale_* multiplies the normalized view, which unet3d's first instance norm removes exactly "
                          "(zero padding stays zero): agreement there is by construction, not learned. shift_* is removed "
                          "by instance norm except near the borders (zero padding).")
CONTRAST_NOTE_BATCH = ("model.norm is batch (fixed running statistics at inference), so scale_* and shift_* reach the "
                       "network: agreement there is learned invariance, not built in.")


def contrast_consistency(net, ds, device, amp=None, max_views=40, seed=0):
    idx = pick(ds, max_views)
    res: dict = {}
    for j in idx:
        x, arrays, weights, sp = ds.full_view(j)
        base = predict(net, x, sp, device, amp, context_of(ds, j))
        m = arrays["present"] > 0 if "present" in arrays else np.ones(x.shape, bool)
        nb = int(T.decode_instances(base["nuc_fg"], base["nuc_dist"], sp).max()) \
            if "nuc_fg" in base and weights.get("w_nuc", 0) > 0 else None
        for name, f in _perturbations(seed + j).items():
            p = predict(net, f(x, sp), sp, device, amp, context_of(ds, j, fn=f))   # the context gets it too
            r = res.setdefault(name, {"tissue_dice": [], "nuclei_fg_dice": [], "nuclei_count_ratio": []})
            if "tissue" in p:
                r["tissue_dice"].append(_dice(base["tissue"][m] > 0.5, p["tissue"][m] > 0.5))
            if nb is not None:
                r["nuclei_fg_dice"].append(_dice(base["nuc_fg"][m] > 0.5, p["nuc_fg"][m] > 0.5))
                n = int(T.decode_instances(p["nuc_fg"], p["nuc_dist"], sp).max())
                if nb > 0:
                    r["nuclei_count_ratio"].append(n / nb)
    return {"n_views": len(idx), "per_perturbation": {
        k: {m: (float(np.mean(v)) if m != "nuclei_count_ratio" else float(np.median(v))) if v else None
            for m, v in r.items()} for k, r in res.items()},
        "note": CONTRAST_NOTE + (CONTRAST_NOTE_INSTANCE if getattr(net, "norm", "instance") == "instance" else
                                 CONTRAST_NOTE_BATCH)}


def _origin(r):
    return np.array([float(r["origin_z_um"]), float(r["origin_y_um"]), float(r["origin_x_um"])])


def scale_consistency(net, ds, device, amp=None, max_pairs=60):
    """Level L view vs the same region inside the level L+1 view of the same centre (2x block mean of level L)."""
    by: dict = {}
    for j, r in enumerate(ds.rows):
        by.setdefault((r["shard"], r["tissue"], r["center_index"]), {})[int(r["level"])] = j
    pairs = sorted((lv, c[lv], c[lv + 1]) for c in by.values() for lv in c if lv + 1 in c)
    if max_pairs and len(pairs) > max_pairs:                  # spread over level pairs
        keep = []
        for lv in sorted({p[0] for p in pairs}):
            keep += [p for p in pairs if p[0] == lv][: max(1, max_pairs // 6)]
        pairs = keep
    res: dict = {}

    def get(j):
        x, arrays, weights, sp = ds.full_view(j)
        return predict(net, x, sp, device, amp, context_of(ds, j)), arrays, weights, sp
    for lv, j0, j1 in pairs:
        p0, a0, w0, sp0 = get(j0)
        p1, a1, w1, sp1 = get(j1)
        off = np.round((_origin(ds.rows[j0]) - _origin(ds.rows[j1])) / sp1).astype(int)
        size = [n // 2 for n in p0["tissue"].shape] if "tissue" in p0 else [n // 2 for n in a0["present"].shape]
        if (off < 0).any() or any(o + s > n for o, s, n in zip(off, size, a1["present"].shape)):
            continue
        sl = tuple(slice(o, o + s) for o, s in zip(off, size))
        r = res.setdefault(f"{lv}-{lv + 1}", {"tissue_dice": [], "tissue_fraction_abs_diff": [],
                                              "nuclei_density_ratio": [], "rule_nuclei_density_ratio": []})
        z, y, x = (2 * s for s in size)
        if "tissue" in p0:
            down = p0["tissue"][:z, :y, :x].reshape(size[0], 2, size[1], 2, size[2], 2).mean(axis=(1, 3, 5))
            m = (a1["present"][sl] > 0) & (a0["present"][:z, :y, :x].reshape(size[0], 2, size[1], 2, size[2], 2)
                                           .min(axis=(1, 3, 5)) > 0)
            if m.any():
                a, b = down[m] > 0.5, p1["tissue"][sl][m] > 0.5
                r["tissue_dice"].append(_dice(a, b))
                r["tissue_fraction_abs_diff"].append(abs(float(a.mean()) - float(b.mean())))
        if "nuc_fg" in p0 and w0.get("w_nuc", 0) > 0 and w1.get("w_nuc", 0) > 0:
            vol0 = float(np.prod(np.asarray(p0["nuc_fg"].shape) * sp0))
            vol1 = float(np.prod(np.asarray(size) * sp1))
            n0 = int(T.decode_instances(p0["nuc_fg"], p0["nuc_dist"], sp0).max())
            n1 = len(np.unique(T.decode_instances(p1["nuc_fg"], p1["nuc_dist"], sp1)[sl])) - 1
            if n0 > 0:
                r["nuclei_density_ratio"].append((n1 / vol1) / (n0 / vol0))
            t0, t1 = int(a0["nuc_inst"].max()), len(np.unique(a1["nuc_inst"][sl])) - 1
            if t0 > 0:
                r["rule_nuclei_density_ratio"].append((t1 / vol1) / (t0 / vol0))
    out = {}
    for k, r in sorted(res.items()):
        out[k] = {"n_pairs": len(r["tissue_dice"]) or len(r["nuclei_density_ratio"])}
        for m, v in r.items():
            out[k][m] = (float(np.median(v)) if "ratio" in m else float(np.mean(v))) if v else None
    return {"per_level_pair": out, "note": "same physical region at levels L and L+1 (no labels); density ratios are "
            "medians of (density at L+1) / (density at L): 1 is consistent. The rule's own ratio is given for reference."}


def tile_consistency(net, ds, device, amp=None, max_views=40, tile=(16, 64, 64)):
    """Predictions on a whole view against predictions on its non-overlapping tiles (no labels), as a browser runs
    tiles: per tile, tissue Dice and mean abs difference of P(tissue), and nuclei foreground Dice, between the tile's
    own prediction and the whole view's prediction on the same voxels. Dice 1 and difference 0 mean the prediction does
    not depend on what else is in the input."""
    import itertools
    idx = pick(ds, max_views)
    td, mad, nd = [], [], []
    for j in idx:
        x, arrays, weights, sp = ds.full_view(j)
        if any(n % t for n, t in zip(x.shape, tile)) or tuple(x.shape) == tuple(tile):
            continue
        full = predict(net, x, sp, device, amp, context_of(ds, j))
        m = arrays["present"] > 0 if "present" in arrays else np.ones(x.shape, bool)
        for corner in itertools.product(*[range(0, n, t) for n, t in zip(x.shape, tile)]):
            sl = tuple(slice(c, c + t) for c, t in zip(corner, tile))
            mm = m[sl]
            if not mm.any():
                continue
            p = predict(net, x[sl], sp, device, amp, context_of(ds, j, corner))   # (a): the tile's own context
            if "tissue" in p:
                td.append(_dice(full["tissue"][sl][mm] > 0.5, p["tissue"][mm] > 0.5))
                mad.append(float(np.abs(full["tissue"][sl][mm] - p["tissue"][mm]).mean()))
            if "nuc_fg" in p and weights.get("w_nuc", 0) > 0:
                nd.append(_dice(full["nuc_fg"][sl][mm] > 0.5, p["nuc_fg"][mm] > 0.5))
    return {"tile": list(tile), "n_views": len(idx), "n_tiles": len(td),
            "tissue_dice": float(np.mean(td)) if td else None,
            "tissue_dice_p10": float(np.percentile(td, 10)) if td else None,
            "tissue_prob_mean_abs_diff": float(np.mean(mad)) if mad else None,
            "nuclei_fg_dice": float(np.mean(nd)) if nd else None, "n_nuclei_tiles": len(nd),
            "note": "tile prediction vs whole-view prediction on the same voxels (no labels); with instance norm the "
                    "tile's own statistics normalize it, with batch norm only the receptive field and padding differ"}


def report(net, ds, device, amp=None, max_views=0):
    """Dense and consistency sections of eval.json. ``max_views`` (train.max_eval_rows) caps every part; 0 means all
    views for the rule comparison, 40 views for contrast and tile consistency and 60 level pairs for scale
    consistency. With any issue #17 task head, a ``tasks`` section (``hwseg.train.task_eval``) too."""
    out = {"dense": evaluate_dense(net, ds, device, amp, max_views),
           "consistency": {"contrast": contrast_consistency(net, ds, device, amp, max_views or 40),
                           "scale": scale_consistency(net, ds, device, amp, max_views or 60),
                           "tile": tile_consistency(net, ds, device, amp, max_views or 40)}}
    from . import task_eval as TE
    if set(TE.TASK_HEADS) & set(getattr(net, "heads", ())):
        out["tasks"] = TE.report(net, ds, device, amp, max_views)
    return out
