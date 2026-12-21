"""Instance detection metrics on known truth (issue #157).

``match`` pairs true and predicted instances one-to-one separately at each IoU threshold t, as StarDist does: among
pairs with IoU >= t, the matching with the most pairs (ties broken by total IoU, Hungarian assignment); its pairs are
the true positives at t. Per threshold: TP, FP,
FN, precision, recall, F1 and the mean IoU of the matched pairs; plus the true and predicted counts. Detection has
no true negatives, so F1 / precision / recall are the imbalance-aware summaries here; voxel foreground scores use
``hwseg.evaluate.protocol.binary_from_counts`` (prevalence, Dice, balanced accuracy, MCC, PR-AUC with its floor).

``aggregate`` sums counts over volumes (micro F1) and adds cluster-bootstrap intervals over a grouping (each
synthetic volume is independent, so the volume is the unit). As ``protocol.binary_from_counts`` (rule 2 of #155), the
summary scores and intervals are withheld (None, with ``summary_withheld``) when fewer than ``MIN_POSITIVES`` (30)
volumes have a true instance; the counts stay."""
from __future__ import annotations

import numpy as np

THRESHOLDS = (0.1, 0.3, 0.5, 0.7)


def iou_matrix(gt, pred):
    """(IoU (n_gt, n_pred) dense float32, gt sizes, pred sizes) for compact label volumes."""
    gt, pred = np.asarray(gt).ravel().astype(np.int64), np.asarray(pred).ravel().astype(np.int64)
    ng, npr = int(gt.max(initial=0)), int(pred.max(initial=0))
    ag = np.bincount(gt, minlength=ng + 1)[1:]
    ap = np.bincount(pred, minlength=npr + 1)[1:]
    both = (gt > 0) & (pred > 0)
    m = np.zeros((ng, npr), np.float32)
    if both.any() and ng and npr:
        key, inter = np.unique(gt[both] * (npr + 1) + pred[both], return_counts=True)
        gi, pi = key // (npr + 1) - 1, key % (npr + 1) - 1
        m[gi, pi] = inter / (ag[gi] + ap[pi] - inter)
    return m, ag, ap


def _compact(lab):
    from .generator import relabel
    return relabel(lab)


def _match_at(m, t):
    """IoUs of a one-to-one matching restricted to pairs with IoU >= ``t`` that has the most pairs, then the largest
    total IoU (StarDist's per-threshold matching). Solved per connected component of the bipartite graph of eligible
    pairs, so the cost stays small for thousands of instances; for t > 0.5 every eligible pair is its own component
    (an object can overlap only one other by more than half)."""
    from scipy.optimize import linear_sum_assignment
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    gi, pj = np.nonzero(m >= t)
    if not gi.size:
        return np.zeros(0, np.float32)
    ng, npr = m.shape
    adj = coo_matrix((np.ones(gi.size), (gi, ng + pj)), shape=(ng + npr, ng + npr))
    _, comp = connected_components(adj, directed=False)
    out = []
    for c in np.unique(comp[gi]):
        rows = np.unique(gi[comp[gi] == c])
        cols = np.unique(pj[comp[ng + pj] == c])
        sub = m[np.ix_(rows, cols)]
        score = np.where(sub >= t, 1.0 + sub, 0.0)          # cardinality first, IoU breaks ties
        r, k = linear_sum_assignment(-score)
        v = sub[r, k]
        out.append(v[v >= t])
    return np.concatenate(out).astype(np.float32)


def drop_ignored(pred, ignore, frac=0.5):
    """``pred`` without the instances that have at least ``frac`` of their voxels in ``ignore`` (a don't-care
    region, e.g. nuclei under the generator's contrast floor): such a prediction is neither a hit nor a false
    positive."""
    pred = np.asarray(pred)
    if ignore is None or not pred.any():
        return pred
    lab = pred.ravel().astype(np.int64)
    n = int(lab.max())
    tot = np.bincount(lab, minlength=n + 1)
    ign = np.bincount(lab, weights=np.asarray(ignore, bool).ravel(), minlength=n + 1)
    drop = ign >= frac * np.maximum(tot, 1)
    drop[0] = False
    return np.where(drop[pred], 0, pred)


def match(gt, pred, thresholds=THRESHOLDS, mask=None, ignore=None) -> dict:
    """Instance matching of ``pred`` against ``gt`` (label volumes of one shape), one matching per IoU threshold
    (``_match_at``). ``mask``: score only these voxels (both volumes are cut to it first, e.g. the observed voxels
    of a case). ``ignore``: a don't-care region; predictions mostly inside it are dropped first (``drop_ignored``)."""
    gt, pred = np.asarray(gt), np.asarray(pred)
    if mask is not None:
        gt, pred = np.where(mask, gt, 0), np.where(mask, pred, 0)
    if ignore is not None:
        pred = drop_ignored(pred, ignore if mask is None else np.asarray(ignore) & np.asarray(mask, bool))
    gt, pred = _compact(gt), _compact(pred)
    m, _, _ = iou_matrix(gt, pred)
    ng, npr = m.shape
    out = dict(n_true=ng, n_pred=npr, thresholds={})
    for t in thresholds:
        ious = _match_at(m, t) if ng and npr else np.zeros(0, np.float32)
        tp = int(ious.size)
        fp, fn = npr - tp, ng - tp
        out["thresholds"][f"{t:g}"] = dict(tp=tp, fp=fp, fn=fn, **_prf(tp, fp, fn),
                                           mean_matched_iou=float(ious.mean()) if tp else None)
    return out


def _prf(tp, fp, fn):
    p = tp / (tp + fp) if tp + fp else None
    r = tp / (tp + fn) if tp + fn else None
    f = 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None
    return dict(precision=p, recall=r, f1=f)


def aggregate(results, groups=None, n_boot=1000, seed=0, min_positives=None) -> dict:
    """Micro-averaged counts and F1 per threshold over a list of ``match`` results, the count error (relative,
    median and mean absolute) and, with ``groups``, cluster-bootstrap 95 % intervals of F1 per threshold."""
    from ..evaluate import stats as ST
    if not results:
        return dict(n_volumes=0)
    ths = list(results[0]["thresholds"])
    nt = np.array([r["n_true"] for r in results], float)
    npd = np.array([r["n_pred"] for r in results], float)
    out = dict(n_volumes=len(results), n_true=int(nt.sum()), n_pred=int(npd.sum()),
               count_ratio=float(npd.sum() / nt.sum()) if nt.sum() else None,
               count_abs_rel_error_median=float(np.median(np.abs(npd - nt) / np.maximum(nt, 1))),
               thresholds={})
    from ..evaluate.protocol import MIN_POSITIVES
    min_positives = MIN_POSITIVES if min_positives is None else int(min_positives)
    n_pos = int((nt > 0).sum())
    out["volumes_with_truth"] = n_pos
    if n_pos < min_positives:
        out["summary_withheld"] = (f"{n_pos} volume(s) with true instances, fewer than {min_positives}: F1 / precision "
                                   "/ recall withheld; read the counts")
    cnt = {t: np.array([[r["thresholds"][t][k] for k in ("tp", "fp", "fn")] for r in results], np.int64)
           for t in ths}
    for t in ths:
        tp, fp, fn = cnt[t].sum(0)
        prf = _prf(tp, fp, fn)
        if "summary_withheld" in out:
            prf = {k: None for k in prf}
        out["thresholds"][t] = dict(tp=int(tp), fp=int(fp), fn=int(fn), **prf)
    if groups is not None and len(set(groups)) > 1 and "summary_withheld" not in out:
        def fn_(idx):
            return {f"f1@{t}": _prf(*cnt[t][idx].sum(0))["f1"] for t in ths}
        out["ci95"] = dict(ST.bootstrap_metric(groups, fn_, n_boot=n_boot, seed=seed), unit="synthetic volume")
    return out
