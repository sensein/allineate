"""Evaluation of the issue #17 task heads on held-out bank views, per pyramid level (does a head work from about
5 um/px to the whole slab?). Like ``hwseg.train.dense_eval``, nothing here is accuracy: there are no human labels,
so predictions are compared with the rule-made targets that trained them (consistency with the rule) and with
themselves (contrast and scale consistency, no labels).

For every head and level: the voxels where the rule gives a target (weight > 0), the agreement there, and the
predicted foreground fraction on the views where the rule gives none (what the head does outside the rule's range)."""
from __future__ import annotations

import numpy as np

from . import dense_eval as DE

TASK_HEADS = ("vessels",)
NOTE = ("Consistency with the rule-made targets (weak labels of source program) and self-consistency, not accuracy: "
        "there are no human labels yet.")


def head_items(head, pred, arrays, weights):
    """(prediction, target, mask) for one head on one view, or None when the rule gives this view no target.
    The mask is the voxels with data where the target has weight."""
    present = arrays["present"] > 0
    if head == "vessels" and "vessels" in pred and "ves_fg" in arrays:
        if weights.get("w_ves", 0) <= 0:
            return None
        return pred["vessels"] > 0.5, arrays["ves_fg"] > 0, present
    return None


def head_fraction(head, pred, arrays):
    """Predicted foreground fraction of a head over the voxels with data (no target needed)."""
    present = arrays["present"] > 0
    if not present.any():
        return None
    if head == "vessels" and "vessels" in pred:
        return float((pred["vessels"][present] > 0.5).mean())
    return None


def evaluate(net, ds, device, amp=None, max_views=0):
    heads = [h for h in TASK_HEADS if h in getattr(net, "heads", ())]
    counts = {h: {} for h in heads}
    off = {h: {} for h in heads}
    for j in DE.pick(ds, max_views):
        x, arrays, weights, sp = ds.full_view(j)
        pred, lv = DE.predict(net, x, sp, device, amp), str(int(ds.rows[j]["level"]))
        for h in heads:
            it = head_items(h, pred, arrays, weights)
            if it is None:
                f = head_fraction(h, pred, arrays)
                if f is not None:
                    off[h].setdefault(lv, []).append(f)
                continue
            p, t, m = it
            if m.any():
                c = DE._counts(p[m], t[m])
                counts[h][lv] = counts[h].get(lv, 0) + c
    out = {}
    for h in heads:
        tot = sum(counts[h].values()) if counts[h] else None
        out[h] = {"overall": DE.binary_report(*tot) if tot is not None else None,
                  "per_level": {lv: DE.binary_report(*c) for lv, c in sorted(counts[h].items())},
                  "no_target_views_pred_fraction": {lv: {"n_views": len(v), "median": float(np.median(v))}
                                                    for lv, v in sorted(off[h].items())}}
    return out


def contrast_consistency(net, ds, device, amp=None, max_views=40, seed=0):
    heads = [h for h in TASK_HEADS if h in getattr(net, "heads", ())]
    res: dict = {}
    for j in DE.pick(ds, max_views):
        x, arrays, weights, sp = ds.full_view(j)
        base = DE.predict(net, x, sp, device, amp)
        m = arrays["present"] > 0
        for name, f in DE._perturbations(seed + j).items():
            p = DE.predict(net, f(x, sp), sp, device, amp)
            for h in heads:
                if h == "vessels" and weights.get("w_ves", 0) > 0:
                    res.setdefault(name, {}).setdefault(h, []).append(DE._dice(base[h][m] > 0.5, p[h][m] > 0.5))
    return {k: {h: float(np.mean(v)) for h, v in r.items()} for k, r in res.items()}


def scale_consistency(net, ds, device, amp=None, max_pairs=60):
    """Predicted foreground fraction of the same region at levels L and L+1 (ratio L+1 / L; 1 is consistent), and
    the rule's own ratio for reference."""
    heads = [h for h in TASK_HEADS if h in getattr(net, "heads", ())]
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
        p0, p1 = DE.predict(net, x0, sp0, device, amp), DE.predict(net, x1, sp1, device, amp)
        for h in heads:
            if h == "vessels" and w0.get("w_ves", 0) > 0:
                f0, f1 = float((p0[h] > 0.5).mean()), float((p1[h][sl] > 0.5).mean())
                t0, t1 = float(a0["ves_fg"].mean()), float(a1["ves_fg"][sl].mean())
                r = res.setdefault(f"{lv}-{lv + 1}", {}).setdefault(h, {"model": [], "rule": []})
                if f0 > 0:
                    r["model"].append(f1 / f0)
                if t0 > 0 and w1.get("w_ves", 0) > 0:
                    r["rule"].append(t1 / t0)
    return {k: {h: {m: (float(np.median(v)) if v else None) for m, v in r.items()} | {"n_pairs": len(r["model"])}
                for h, r in hs.items()} for k, hs in sorted(res.items())}


def report(net, ds, device, amp=None, max_views=0):
    return {"note": NOTE, "rule_agreement": evaluate(net, ds, device, amp, max_views),
            "contrast": contrast_consistency(net, ds, device, amp, max_views or 40),
            "scale": scale_consistency(net, ds, device, amp, max_views or 60)}
