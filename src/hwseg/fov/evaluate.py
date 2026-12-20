"""Per-label evaluation for issue #158 on the rules of ``hwseg.evaluate.protocol``.

Each label is a binary problem (visible or not). ``label_report`` gives prevalence, balanced accuracy, F1 of the
visible class, PR-AUC with its prevalence floor and lift, MCC, positives and negatives, and cluster-bootstrap
intervals over groups (donor, else acquisition, else synthetic specimen); summary scores are withheld when either
class has fewer than 30 items (``protocol.MIN_POSITIVES``). ``kind`` comes from the truth source: ``synthetic`` gives
accuracy, ``pseudo`` (weak labels, head pseudo-labels) consistency.

``nested_thresholds`` chooses each label's probability cutoff by nested group-wise CV (``protocol.nested_select``)
with the objective declared first (``OBJECTIVE``)."""
from __future__ import annotations

import hashlib

import numpy as np

from ..evaluate import protocol as P
from . import labels as LB

THRESHOLDS = tuple(round(float(t), 2) for t in np.arange(0.05, 0.96, 0.05))
OBJECTIVE = P.Objective(metric="mcc", direction="max", unit="acquisition (bank; 2 donors) / specimen (synthetic)",
                        note="per-label MCC of the thresholded probability against the training labels (weak for "
                             "bank views, truth for synthetic views) on inner held-out groups; unknown labels "
                             "excluded; declared before any model was scored")


def _mcc(y, yhat):
    tp = float(np.sum(y & yhat))
    tn = float(np.sum(~y & ~yhat))
    fp = float(np.sum(~y & yhat))
    fn = float(np.sum(y & ~yhat))
    den = np.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn))
    return float((tp * tn - fp * fn) / den) if den > 0 else None


def label_report(y, prob, thr, groups=None, unit=None, source="pseudo", n_boot=500, seed=0) -> dict:
    """Report of one label: y (N,) in {0, 1, NaN}, prob (N,), cutoff ``thr``."""
    y = np.asarray(y, np.float64)
    prob = np.asarray(prob, np.float64)
    keep = np.isfinite(y)
    y, prob = y[keep].astype(int), prob[keep]
    g = None if groups is None else np.asarray(groups)[keep]
    out = dict(n=len(y), positives=int(y.sum()), negatives=int((1 - y).sum()), threshold=float(thr),
               kind=P.truth_kind(source), truth_source=source, unit=unit)
    if not len(y):
        out.update(withheld="no items with a known label")
        return out
    pred = (prob >= thr).astype(int)
    rep = P.classification(y, pred, np.stack([1 - prob, prob], 1), names=["absent", "visible"],
                           groups=g if g is not None and len(np.unique(g)) > 1 else None, unit=unit, source=source,
                           n_boot=n_boot, seed=seed)
    pc = rep["report"]["per_class"]["visible"]
    out.update(prevalence=pc["prevalence"], f1=pc["f1"], precision=pc["precision"], recall=pc["recall"],
               pr_auc=pc["pr_auc"], pr_auc_floor=pc["pr_auc_floor"], pr_auc_lift=pc["pr_auc_lift"],
               balanced_accuracy=rep["report"]["balanced_accuracy"], mcc=rep["report"]["mcc"],
               withheld=rep["summary_withheld"], ci95=rep["ci95"])
    if rep["summary_withheld"]:            # per-class numbers stay; the summaries (BA, MCC) are already None
        out["f1"] = pc["f1"]
    return out


class PredCache:
    """Model fits keyed by their training indices: ``get(train_idx)`` returns probabilities for every item of the
    pool (and of any external set the fit function also scores)."""

    def __init__(self, fit_predict):
        self.fit_predict, self.store = fit_predict, {}

    def get(self, tr):
        key = hashlib.sha1(np.sort(np.asarray(tr, np.int64)).tobytes()).hexdigest()
        if key not in self.store:
            self.store[key] = self.fit_predict(np.sort(np.asarray(tr, np.int64)))
        return self.store[key]


def nested_thresholds(cache, Y, groups, outer_k=4, inner_k=3, seed=0):
    """Per label: ``protocol.nested_select`` over THRESHOLDS, with fits shared across labels through ``cache``
    (``cache.get(tr)["pool"]`` is (N, L) probabilities for the pool). Returns {label: nested_select result} and the
    outer-fold out-of-fold predictions and cutoffs ({fold: (test_idx, probs, {label: cutoff})})."""
    Y = np.asarray(Y, np.float64)
    out, oof = {}, {}
    for j, k in enumerate(LB.IDS):
        def evaluate(c, tr, te, j=j):
            p = cache.get(tr)["pool"][te, j]
            y = Y[te, j]
            m = np.isfinite(y)
            if m.sum() == 0:
                return {"mcc": None}
            return {"mcc": _mcc(y[m] > 0.5, p[m] >= float(c))}
        res = P.nested_select(THRESHOLDS, evaluate, groups, OBJECTIVE, outer_k=outer_k, inner_k=inner_k, seed=seed)
        out[k] = res
    for rep, f, tr, te in P.repeated_group_folds(groups, outer_k, 1, seed):
        p = cache.get(tr)["pool"][te]
        cut = {k: float(out[k]["folds"][f]["chosen"]) if out[k].get("status") == "ok" else 0.5 for k in LB.IDS}
        oof[f] = (te, p, cut)
    return out, oof
