"""Annotation-based accuracy (family 5): only human or consensus labels count as truth.

Truth comes from label documents (``hwseg.labels``) attached to snapshot-bank views (``VolumeRef.snapshot_id``) and is
read with ``evaluation_labels(..., strict=True)``, which raises if a pseudo or program label is present (decision in
docs/labels/DECISION-pseudo-labels.md). Voxels that are unlabelled, ``unknown`` or ``ignore`` are not evaluated.

Truth class ids are mapped to the model's classes by name, then up the class hierarchy (a ``layer_3`` voxel counts as
``cortex``, then ``tissue``, for a model without layers); ``background`` maps to the model's first background class.
Classes that do not map are excluded and counted.

Reported per evaluation split (``gold``, ``heldout_subject``, ...; never pooled):

- the imbalance-aware report of ``hwseg.train.metrics.classification_report`` on argmax labels (prevalence, floors and
  lift, balanced accuracy, macro-F1, per-class precision / recall / F1 (= Dice) / PR-AUC, multiclass MCC, confusion
  matrix), plus per-class IoU and one-vs-rest MCC;
- cluster-bootstrap 95 % CIs of the headline numbers, resampling donors (or the requested unit) - never voxels;
- the same report per stratum (stain x level band x tissue) with a flag where a class has fewer than 30 positives;
- per-class probability cutoffs (one class vs the rest) chosen by **nested, subject-grouped cross-validation** with
  the objective declared up front: chosen on a separate tuning set when one is given (then applied unchanged to the
  evaluation split), otherwise estimated within the split by nested CV (outer-fold numbers only). Cutoffs are never
  chosen on the gold set and then reported on it.
"""
from __future__ import annotations

import warnings
from dataclasses import dataclass, field

import numpy as np

from . import stats as ST

OBJECTIVES = ("mcc", "f1", "balanced_accuracy")
LEVEL_BANDS = {0: "fine 0-1", 1: "fine 0-1", 2: "mid 2-3", 3: "mid 2-3", 4: "coarse 4-6", 5: "coarse 4-6",
               6: "coarse 4-6"}


@dataclass
class TruthItem:
    view: object                       # views.View
    truth: np.ndarray                  # (z, y, x) hwseg.labels class ids; 0 = not evaluated
    split: str = "gold"
    source: dict = field(default_factory=dict)


def truth_from_documents(docs, views_by_id, set_name, split="gold", strict=True) -> list[TruthItem]:
    """TruthItems from label documents (LabelDocument objects or store directories). Each document must name its bank
    view in ``volume.snapshot_id`` and match its shape."""
    from ..labels import LabelDocument, evaluation_labels, read_store

    out = []
    for d in docs:
        doc = d if isinstance(d, LabelDocument) else read_store(d)
        sid = doc.volume.snapshot_id
        if sid not in views_by_id:
            raise KeyError(f"label document {doc.doc_id}: view {sid!r} is not among the loaded views")
        v = views_by_id[sid]
        if tuple(doc.volume.shape) != tuple(v.volume.shape):
            raise ValueError(f"label document {doc.doc_id}: shape {doc.volume.shape} != view {v.volume.shape}")
        lab = evaluation_labels(doc, set_name, strict=strict)
        ver = doc.version or {}
        out.append(TruthItem(v, lab, split, dict(doc_id=doc.doc_id, content_hash=doc.content_hash(), set=set_name,
                                                  version=ver.get("number"), committed=ver.get("content_hash"))))
    return out


def class_lut(model, class_map=None):
    """{truth class id: model class index} by name, class_map ({truth name: model class}) and hierarchy."""
    from ..labels import CLASSES, ancestors

    lut = {}
    for c in CLASSES:
        if c.kind == "special" and c.name != "background":
            continue
        name = (class_map or {}).get(c.name)
        if name is None:
            if c.name == "background":
                name = model.background[0] if model.background else None
            else:
                name = next((n for n in [c.name] + ancestors(c.name) if n in model.classes), None)
        if name in model.classes:
            lut[c.id] = model.classes.index(name)
    return lut


def _predict(model, items, lut):
    """Per item: model-class truth and probabilities (or one-hot labels) on the evaluated, mappable voxels."""
    out, excluded = [], {}
    k = len(model.classes)
    for it in items:
        t = np.asarray(it.truth)
        ev = t > 0
        ids, cnt = np.unique(t[ev], return_counts=True)
        for i, n in zip(ids.tolist(), cnt.tolist()):
            if i not in lut:
                excluded[int(i)] = excluded.get(int(i), 0) + int(n)
        keep = ev & np.isin(t, list(lut))
        o = model.predict(it.view.volume, it.view.voxel_um)
        if o.kind != "dense":
            raise ValueError("accuracy needs a dense model (voxel labels or probabilities); view classifiers need "
                             "view-level truth, which the label schema does not define")
        y = np.vectorize(lut.get, otypes=[np.int64])(t[keep]) if keep.any() else np.zeros(0, np.int64)
        p = o.proba[:, keep].T if o.proba is not None else np.eye(k, dtype=np.float32)[o.labels[keep]]
        out.append(dict(y=y, p=p.astype(np.float32), has_proba=o.proba is not None))
    return out, excluded


def cm_metrics(cm) -> dict:
    """Balanced accuracy, macro-F1 and MCC from a confusion matrix, with the definitions of
    ``hwseg.train.metrics.classification_report`` (means over classes present in the truth; Gorodkin's R_K)."""
    from ..train.metrics import mcc_multiclass

    cm = np.asarray(cm, float)
    sup, pred, tp = cm.sum(1), cm.sum(0), np.diag(cm)
    present = sup > 0
    if not present.any():
        return dict(balanced_accuracy=None, macro_f1=None, mcc=None)
    rec = tp[present] / sup[present]
    prec = np.where(pred > 0, tp / np.maximum(pred, 1), 0.0)[present]
    f1 = np.where(prec + rec > 0, 2 * prec * rec / np.maximum(prec + rec, 1e-300), 0.0)
    return dict(balanced_accuracy=float(rec.mean()), macro_f1=float(f1.mean()), mcc=mcc_multiclass(cm))


def per_class_overlap(cm, names) -> dict:
    """Per class, from the confusion matrix: IoU (Jaccard) = tp / (tp + fp + fn) and one-vs-rest MCC (both reported
    alongside the train.metrics report, which has precision / recall / F1 = Dice)."""
    cm = np.asarray(cm, float)
    n = cm.sum()
    out = {}
    for i, c in enumerate(names):
        tp = cm[i, i]
        fp, fn = cm[:, i].sum() - tp, cm[i, :].sum() - tp
        tn = n - tp - fp - fn
        m = binary_metrics(np.array([tp, fp, fn, tn]))["mcc"]
        out[c] = dict(iou=float(tp / (tp + fp + fn)) if tp + fp + fn > 0 else None,
                      mcc_one_vs_rest=float(m) if np.isfinite(m) else None)
    return out


HIST_BINS = 512


def score_histograms(y, p, bins=HIST_BINS):
    """Per class, histograms of that class's probability over its positives and over its negatives."""
    k = p.shape[1]
    b = np.clip((p * bins).astype(np.int64), 0, bins - 1)
    hp, hn = np.zeros((k, bins)), np.zeros((k, bins))
    for c in range(k):
        pos = y == c
        hp[c] = np.bincount(b[pos, c], minlength=bins)
        hn[c] = np.bincount(b[~pos, c], minlength=bins)
    return hp, hn


def ap_from_histograms(hp, hn):
    """Average precision with scores grouped into histogram bins (ties per bin), as in
    ``hwseg.train.metrics.average_precision``; used only inside the bootstrap."""
    tp, fp = np.cumsum(hp[::-1]), np.cumsum(hn[::-1])
    keep = (hp[::-1] + hn[::-1]) > 0
    if tp[-1] <= 0:
        return float("nan")
    tp, fp = tp[keep], fp[keep]
    prec, rec = tp / (tp + fp), tp / tp[-1]
    return float(np.sum(np.diff(np.r_[0.0, rec]) * prec))


def _cat(preds, idx):
    if len(idx) == 0:
        return np.zeros(0, np.int64), np.zeros((0, 0), np.float32)
    return np.concatenate([preds[i]["y"] for i in idx]), np.concatenate([preds[i]["p"] for i in idx])


# ------------------------------------------------------------------------------------------------ binary cutoffs


def binary_counts(score, y, grid):
    """tp, fp, fn, tn for 'positive if score >= t' at every t of grid (vectorised)."""
    y = np.asarray(y, bool)
    pos, neg = np.sort(score[y]), np.sort(score[~y])
    tp = pos.size - np.searchsorted(pos, grid, "left")
    fp = neg.size - np.searchsorted(neg, grid, "left")
    return np.stack([tp, fp, pos.size - tp, neg.size - fp]).astype(np.float64)


def binary_metrics(c) -> dict:
    """Metrics from counts (tp, fp, fn, tn); arrays broadcast. MCC is NaN when undefined (a constant prediction or
    no positives)."""
    tp, fp, fn, tn = c
    with np.errstate(divide="ignore", invalid="ignore"):
        prec = np.where(tp + fp > 0, tp / (tp + fp), np.nan)
        rec = np.where(tp + fn > 0, tp / (tp + fn), np.nan)
        spec = np.where(tn + fp > 0, tn / (tn + fp), np.nan)
        f1 = np.where(2 * tp + fp + fn > 0, 2 * tp / (2 * tp + fp + fn), np.nan)
        den = np.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn))
        mcc = np.where(den > 0, (tp * tn - fp * fn) / den, np.nan)
        n = tp + fp + fn + tn
        prev = np.where(n > 0, (tp + fn) / n, np.nan)
    return dict(precision=prec, recall=rec, specificity=spec, f1=f1, mcc=mcc, balanced_accuracy=(rec + spec) / 2,
                prevalence=prev)


def _scalar(d):
    return {k: (None if not np.isfinite(v) else float(v)) for k, v in d.items()}


def choose_cutoff(counts, groups, idx, grid, objective, k, seed):
    """Cutoff maximising the mean over group-wise folds of ``objective`` on the items ``idx`` (counts: per item, the
    (4, len(grid)) binary counts). For a fixed grid this is the cutoff whose objective, averaged over held-out groups,
    is best. Ties go to the cutoff nearest 0.5."""
    folds = ST.grouped_folds(np.asarray(groups)[idx], k, seed)
    per = np.array([binary_metrics(sum(counts[idx[j]] for j in f))[objective] for f in folds])
    with warnings.catch_warnings():                           # grid points where every fold is undefined stay NaN
        warnings.simplefilter("ignore", RuntimeWarning)
        mean = np.nanmean(per, axis=0) if np.isfinite(per).any() else np.full(len(grid), np.nan)
    if not np.isfinite(mean).any():
        return 0.5, len(folds)
    best = np.nanmax(mean)
    cand = np.flatnonzero(np.isclose(mean, best, rtol=0, atol=1e-12))
    return float(grid[cand[np.argmin(np.abs(grid[cand] - 0.5))]]), len(folds)


def nested_cutoff(counts, groups, grid, objective="mcc", outer_k=5, inner_k=4, seed=0) -> dict:
    """Nested group-wise CV of the cutoff choice. Outer folds hold out whole groups (subjects / donors); in each, the
    cutoff is chosen by :func:`choose_cutoff` with inner group-wise folds on the remaining groups only, then applied to
    the held-out groups. Returns the per-fold cutoffs and held-out metrics, the pooled held-out metrics (counts summed
    over outer folds, each at its own cutoff) and the final cutoff chosen on all items."""
    groups = np.asarray(groups)
    n_groups = np.unique(groups).size
    if n_groups < 3:
        return dict(status="not run", reason=f"{n_groups} group(s): nested group-wise CV needs at least 3")
    folds, pooled = [], np.zeros(4)
    for test in ST.grouped_folds(groups, outer_k, seed):
        train = np.setdiff1d(np.arange(len(groups)), test)
        t, k_in = choose_cutoff(counts, groups, train, grid, objective, inner_k, seed + 1)
        gi = int(np.argmin(np.abs(grid - t)))
        c = sum(counts[j][:, gi] for j in test)
        pooled += c
        folds.append(dict(test_groups=sorted({str(g) for g in groups[test]}), cutoff=t, inner_folds=k_in,
                          held_out=_scalar(binary_metrics(c)), positives=int(c[0] + c[2])))
    final, _ = choose_cutoff(counts, groups, np.arange(len(groups)), grid, objective, outer_k, seed)
    obj = np.array([f["held_out"][objective] for f in folds], dtype=float)
    return dict(status="ok", objective=objective, n_groups=int(n_groups), outer_folds=len(folds), folds=folds,
                held_out_pooled=_scalar(binary_metrics(pooled)),
                held_out_objective_mean=float(np.nanmean(obj)) if np.isfinite(obj).any() else None,
                held_out_objective_sd=float(np.nanstd(obj)) if np.isfinite(obj).sum() > 1 else None,
                final_cutoff=final)


def _counts_by_item(preds, ci, grid):
    return [binary_counts(p["p"][:, ci], p["y"] == ci, grid) if p["y"].size else np.zeros((4, len(grid)))
            for p in preds]


# ------------------------------------------------------------------------------------------------ main entry


def accuracy(model, items, tune_items=None, class_map=None, objective="mcc", unit="donor", n_boot=1000, outer_k=5,
             inner_k=4, grid=None, min_positives=30, seed=0) -> dict:
    """Family 5. ``items``: TruthItems to evaluate (split names kept apart); ``tune_items``: optional TruthItems from
    training subjects used only to choose cutoffs. See the module docstring."""
    from ..train.metrics import classification_report, confusion

    if objective not in OBJECTIVES:
        raise ValueError(f"objective {objective!r}: one of {OBJECTIVES}")
    if not items:
        return dict(kind="accuracy", family="accuracy", status="not run",
                    reason="no annotations: the gold set and held-out subject labels do not exist yet")
    grid = np.round(np.linspace(0.02, 0.98, 49), 4) if grid is None else np.asarray(grid, float)
    lut = class_lut(model, class_map)
    preds, excluded = _predict(model, items, lut)
    names = model.classes
    fg = [names.index(c) for c in model.foreground]
    res = dict(kind="accuracy", family="accuracy", status="ok",
               settings=dict(objective=objective, ci_unit=unit, n_boot=n_boot, outer_k=outer_k, inner_k=inner_k,
                             cutoff_grid=[float(grid[0]), float(grid[-1]), int(len(grid))], min_positives=min_positives,
                             class_map=class_map or {}),
               truth=dict(n_items=len(items), excluded_voxels_by_class_id=excluded,
                          sources=[dict(view=it.view.id, split=it.split, **it.source) for it in items]),
               splits={})
    tune = None
    if tune_items:
        tpreds, _ = _predict(model, tune_items, lut)
        tg = [it.view.group(unit) for it in tune_items]
        tune = {names[ci]: nested_cutoff(_counts_by_item(tpreds, ci, grid), tg, grid, objective, outer_k, inner_k, seed)
                for ci in fg if tpreds[0]["has_proba"]}
        res["tuning"] = dict(n_items=len(tune_items), n_groups=len(set(tg)), cutoffs=tune,
                             sources=[dict(view=it.view.id, split=it.split, **it.source) for it in tune_items])
    for split in dict.fromkeys(it.split for it in items):
        idx = [i for i, it in enumerate(items) if it.split == split]
        res["splits"][split] = _split_report(items, preds, idx, names, fg, tune, grid, objective, unit, n_boot, outer_k,
                                             inner_k, min_positives, seed, classification_report, confusion)
    return res


def _split_report(items, preds, idx, names, fg, tune, grid, objective, unit, n_boot, outer_k, inner_k, min_positives,
                  seed, classification_report, confusion):
    y, p = _cat(preds, idx)
    has_proba = bool(preds[idx[0]]["has_proba"])
    groups = [items[i].view.group(unit) for i in idx]
    g_unit = unit if len(set(groups)) >= 2 else "view"
    if g_unit != unit:
        groups = [items[i].view.id for i in idx]
    out = dict(n_items=len(idx), n_voxels=int(y.size), ci_unit=g_unit, n_clusters=len(set(groups)))
    if y.size == 0:
        out.update(status="not run", reason="no evaluated voxels map to model classes")
        return out
    out["report"] = classification_report(y, p.argmax(1), p if has_proba else None, names=names)
    out["positive_items"] = {names[c]: int(sum(bool((preds[i]["y"] == c).any()) for i in idx)) for c in range(len(names))}
    out["small_classes"] = [n for n, s in out["report"]["per_class"].items() if 0 < s["support"] < min_positives]

    # bootstrap on per-item sufficient statistics (confusion matrices, score histograms): resampling never touches
    # voxels again, so thousands of replicates stay cheap
    k = len(names)
    cms = [confusion(preds[i]["y"], preds[i]["p"].argmax(1), k) for i in idx]
    hists = [score_histograms(preds[i]["y"], preds[i]["p"]) for i in idx] if has_proba else None

    def fn(ix):
        r = cm_metrics(sum(cms[j] for j in ix))
        if hists is not None:
            hp, hn = sum(hists[j][0] for j in ix), sum(hists[j][1] for j in ix)
            aps = [ap_from_histograms(hp[c], hn[c]) for c in range(k) if hp[c].sum() > 0]
            r["macro_pr_auc"] = float(np.mean(aps)) if aps else None
        return r

    out["per_class_overlap"] = per_class_overlap(sum(cms), names)
    out["ci"] = ST.bootstrap_metric(groups, fn, n_boot, seed)
    est = out["report"]                                       # point estimates: the exact report, not the binned one
    for key in ("balanced_accuracy", "macro_f1", "mcc", "macro_pr_auc"):
        if key in out["ci"]["metrics"] and est.get(key) is not None:
            out["ci"]["metrics"][key]["est"] = float(est[key])
    strata = {}
    for i in idx:
        m = items[i].view.meta
        key = f"{m.get('stain')} | {LEVEL_BANDS.get(items[i].view.level, 'level ?')} | {m.get('tissue')}"
        strata.setdefault(key, []).append(i)
    out["strata"] = {}
    for key, sel in sorted(strata.items()):
        yy, pp = _cat(preds, sel)
        if yy.size:
            r = classification_report(yy, pp.argmax(1), None, names=names)
            out["strata"][key] = dict(n_items=len(sel), n_voxels=int(yy.size), balanced_accuracy=r["balanced_accuracy"],
                                      macro_f1=r["macro_f1"], mcc=r["mcc"], prevalence=r["prevalence"],
                                      small=[n for n, s in r["per_class"].items() if 0 < s["support"] < min_positives])
    if not has_proba:
        out["cutoffs"] = dict(status="not run", reason="the model gives labels, not probabilities")
        return out
    cut = {}
    for ci in fg:
        name = names[ci]
        counts = _counts_by_item([preds[i] for i in idx], ci, grid)
        if tune and tune.get(name, {}).get("status") == "ok":
            t = tune[name]["final_cutoff"]
            gi = int(np.argmin(np.abs(grid - t)))
            met = _scalar(binary_metrics(sum(c[:, gi] for c in counts)))

            def fb(ix, counts=counts, gi=gi):
                return _scalar(binary_metrics(sum(counts[j][:, gi] for j in ix)))

            cut[name] = dict(status="ok", how="cutoff chosen by nested group-wise CV on the tuning set, applied here",
                             cutoff=t, metrics=met, ci=ST.bootstrap_metric(groups, fb, n_boot, seed))
        else:
            r = nested_cutoff(counts, groups, grid, objective, outer_k, inner_k, seed)
            r["how"] = ("no tuning set: nested group-wise CV within this split; only the held-out (outer-fold) numbers "
                        "estimate performance")
            cut[name] = r
    out["cutoffs"] = cut
    return out

