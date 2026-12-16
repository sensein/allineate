"""Consistency families (no ground truth needed). Every result carries ``kind: "consistency"``.

All four take a :class:`Runner` (a model plus a cache of its predictions on the original views, so the families share
model calls) and return a JSON-ready dict: ``status`` ("ok" or "not run" with a ``reason``), the ``settings`` used,
aggregated numbers with cluster-bootstrap 95 % CIs (clusters = acquisitions by default) and the per-item ``rows``.

Definitions (dense models; view classifiers get the analogous per-view quantity, noted in each function):

- *fraction* of a class: share of data voxels (volume > 0) in a region labelled with that class; *foreground fraction*:
  share labelled with any foreground class.
- *objects*: 3-D connected components of an object class, counted when their centroid lies in the region; *density*:
  objects per mm^3 of data voxels in the region (per mm^2 for single-plane views).
- *IoU* of two masks: |A and B| / |A or B|, 1.0 when both are empty (as in scripts/model_gates/content.py; such cases
  are counted in ``both_empty``).
"""
from __future__ import annotations

import math
import time

import numpy as np
from scipy import ndimage as ndi

from . import CONSISTENCY_NOTE
from . import stats as ST
from .views import common_region


class Runner:
    """A model plus a cache of its predictions on original (untransformed) views, keyed by view id. Dense outputs are
    cached as labels only (probability maps of every view would not fit in memory)."""

    def __init__(self, model):
        self.model, self.cache, self.seconds = model, {}, []

    def predict(self, view):
        out = self.cache.get(view.id)
        if out is None:
            out = self.run(view.volume, view.voxel_um)
            if out.kind == "dense":
                out.proba = None
                out.labels = out.labels.astype(np.int16 if len(self.model.classes) > 127 else np.int8)
            self.cache[view.id] = out
        return out

    def run(self, volume, voxel_um):
        t0 = time.perf_counter()
        out = self.model.predict(volume, voxel_um)
        self.seconds.append(time.perf_counter() - t0)
        return out

    def timing(self) -> dict:
        s = np.asarray(self.seconds, float)
        return dict(calls=int(s.size), median_seconds=float(np.median(s)) if s.size else None,
                    total_seconds=float(s.sum()))


# ------------------------------------------------------------------------------------------------ per-prediction


def _fg_mask(model, lab):
    return np.isin(lab, model.fg_index)


def objects(mask, region=None):
    """Number of 3-D connected components of ``mask`` whose centroid lies inside ``region`` (all when None)."""
    lab, n = ndi.label(mask)
    if n == 0:
        return 0
    if region is None:
        return int(n)
    idx = np.nonzero(lab)
    ids = lab[idx]
    cnt = np.bincount(ids, minlength=n + 1)[1:].astype(float)
    inside = np.ones(n, bool)
    for ax, sl in enumerate(region):
        c = np.bincount(ids, weights=idx[ax], minlength=n + 1)[1:] / np.maximum(cnt, 1)
        inside &= (c >= sl.start - 0.5) & (c < sl.stop - 0.5)
    return int(inside.sum())


def summarize(out, model, view, region=None) -> dict:
    """Class fractions, foreground fraction and object densities of one prediction in a region of its view. View
    classifiers: ``fractions`` are the predicted class probabilities and ``top`` the predicted class."""
    if out.kind == "view":
        p = out.proba if out.proba is not None else np.eye(len(model.classes))[int(out.labels)]
        return dict(kind="view", top=model.classes[int(out.labels)],
                    fractions={c: float(p[i]) for i, c in enumerate(model.classes)},
                    fg_fraction=float(sum(p[model.classes.index(c)] for c in model.foreground)))
    region = region or tuple(slice(0, s) for s in out.labels.shape)
    lab = out.labels[region]
    m = view.volume[region] > 0
    if not m.any():
        m = np.ones(lab.shape, bool)
    vals = lab[m]
    res = dict(kind="dense", n_voxels=int(vals.size),
               fractions={c: float(np.mean(vals == i)) for i, c in enumerate(model.classes)},
               fg_fraction=float(np.mean(np.isin(vals, model.fg_index))))
    vz, vy, vx = view.voxel_um
    plane = out.labels.shape[0] == 1
    size = vals.size * (vy * vx * 1e-6 if plane else vz * vy * vx * 1e-9)
    res["density_unit"] = "per mm^2" if plane else "per mm^3"
    res["objects"], res["density"] = {}, {}
    for c in model.object_classes:
        n = objects(out.labels == model.classes.index(c), region)
        res["objects"][c] = n
        res["density"][c] = n / size if size > 0 else None
    return res


def iou(a, b):
    u = np.logical_or(a, b).sum()
    return 1.0 if u == 0 else float(np.logical_and(a, b).sum() / u)


def resample_mask(mask, shape):
    """Area-weighted resampling of a boolean mask to another grid shape (linear, grid mode), thresholded at 0.5."""
    mask = np.asarray(mask, np.float32)
    if mask.shape == tuple(shape):
        return mask > 0.5
    f = [t / s for t, s in zip(shape, mask.shape)]
    r = ndi.zoom(mask, f, order=1, mode="nearest", grid_mode=True)
    out = np.zeros(shape, bool)
    sl = tuple(slice(0, min(a, b)) for a, b in zip(shape, r.shape))
    out[sl] = r[sl] > 0.5
    return out


def _ratio(a, b):
    """b / a; None when a is 0 (a ratio cannot be formed); both zero is reported separately."""
    if a is None or b is None or a <= 0:
        return None
    return float(b / a)


def _log2(r):
    return math.log2(r) if r is not None and r > 0 else float("nan")


def _in(r, lo, hi):
    return r is not None and lo <= r <= hi


def gate_quantity(model):
    """What the registry's levels / intensity gates compare: the density of the first object class for object models
    (cells, vessels), otherwise the foreground fraction (as in scripts/model_gates/content.py)."""
    return ("density", model.object_classes[0]) if model.object_classes else ("fg_fraction", None)


def _gate_value(s, q):
    kind, c = q
    return s["density"].get(c) if kind == "density" else s["fg_fraction"]


# --------------------------------------------------------------------------------------------- 1. scale consistency


def scale_consistency(runner, stacks, levels=None, min_common_vox=8, unit="acquisition", n_boot=1000,
                      ratio_range=(0.5, 2.0), seed=0) -> dict:
    """Same physical tissue at several pyramid levels (zoom stacks). For every pair of levels (a < b) of a stack whose
    common physical region spans at least ``min_common_vox`` voxels in-plane at the coarser level, compare in that
    region: class fractions (absolute difference), foreground fraction and object density (ratio b / a), and per
    foreground class the IoU of the masks after resampling level a's labels to level b's grid. View classifiers: the
    same centre should get the same class (``same_top``) and close probabilities (total-variation distance ``tv``).

    ``ratio_range`` is the registry's levels gate range; ``in_range`` counts pairs whose gate quantity (see
    :func:`gate_quantity`) ratio falls inside it. Pairs where both levels have none of it are ``both_empty``."""
    model = runner.model
    q = gate_quantity(model)
    rows = []
    for st in stacks:
        lv = [x for x in st["levels"] if levels is None or x in levels]
        for i, a in enumerate(lv):
            for b in lv[i + 1:]:
                va, vb = st["levels"][a], st["levels"][b]
                reg = common_region(va, vb)
                if reg is None:
                    continue
                ra, rb = reg
                if min(rb[1].stop - rb[1].start, rb[2].stop - rb[2].start) < min_common_vox:
                    continue
                oa, ob = runner.predict(va), runner.predict(vb)
                sa, sb = summarize(oa, model, va, ra), summarize(ob, model, vb, rb)
                row = dict(stack=st["key"], a=a, b=b, adjacent=(b == lv[i + 1]), group=va.group(unit),
                           stain=va.meta.get("stain"), tissue=va.meta.get("tissue"), split=va.meta.get("split"))
                if sa["kind"] == "view":
                    pa = np.array([sa["fractions"][c] for c in model.classes])
                    pb = np.array([sb["fractions"][c] for c in model.classes])
                    row.update(top=[sa["top"], sb["top"]], same_top=sa["top"] == sb["top"],
                               tv=float(0.5 * np.abs(pa - pb).sum()))
                else:
                    row["fractions"] = {c: [sa["fractions"][c], sb["fractions"][c]] for c in model.classes}
                    row["abs_diff"] = {c: abs(sb["fractions"][c] - sa["fractions"][c]) for c in model.foreground}
                    row["fg_fraction"] = [sa["fg_fraction"], sb["fg_fraction"]]
                    row["density"] = {c: [sa["density"][c], sb["density"][c]] for c in model.object_classes}
                    row["density_unit"] = sa["density_unit"]
                    la, lb = oa.labels[ra], ob.labels[rb]
                    row["iou"] = {c: iou(resample_mask(la == model.classes.index(c), lb.shape),
                                         lb == model.classes.index(c)) for c in model.foreground}
                    ga, gb = _gate_value(sa, q), _gate_value(sb, q)
                    row["gate_values"] = [ga, gb]
                    row["both_empty"] = not ga and not gb
                    row["ratio"] = _ratio(ga, gb)
                    row["in_range"] = None if row["both_empty"] else _in(row["ratio"], *ratio_range)
                rows.append(row)
    if not rows:
        return dict(kind="consistency", family="scale", status="not run",
                    reason="no zoom stacks with two or more levels that overlap (views need origins and levels)")
    pairs = {}
    for key in sorted({(r["a"], r["b"]) for r in rows}):
        sel = [r for r in rows if (r["a"], r["b"]) == key]
        pairs[f"{key[0]}-{key[1]}"] = _scale_aggregate(model, sel, unit, n_boot, seed)
    adj = [r for r in rows if r["adjacent"]]
    res = dict(kind="consistency", family="scale", status="ok", note=CONSISTENCY_NOTE,
               settings=dict(levels=levels, min_common_vox=min_common_vox, ci_unit=unit, n_boot=n_boot,
                             ratio_range=list(ratio_range), gate_quantity=list(q)),
               n_stacks=len({r["stack"] for r in rows}), n_pairs=len(rows),
               adjacent=_scale_aggregate(model, adj, unit, n_boot, seed) if adj else None, pairs=pairs, rows=rows)
    return res


def _scale_aggregate(model, rows, unit, n_boot, seed):
    g = [r["group"] for r in rows]
    out = dict(n=len(rows), n_clusters=len(set(g)))
    if "same_top" in rows[0]:
        out["same_top"] = ST.share([r["same_top"] for r in rows], g, n_boot, seed)
        out["tv"] = ST.summary([r["tv"] for r in rows], g, "median", n_boot, seed)
        return out
    out["abs_fraction_diff"] = {c: ST.summary([r["abs_diff"][c] for r in rows], g, "median", n_boot, seed)
                                for c in model.foreground}
    out["iou"] = {c: ST.summary([r["iou"][c] for r in rows], g, "median", n_boot, seed) for c in model.foreground}
    out["log2_ratio"] = ST.summary([_log2(r["ratio"]) for r in rows], g, "median", n_boot, seed)
    out["in_range"] = ST.share([r["in_range"] for r in rows], g, n_boot, seed)
    out["both_empty"] = int(sum(r["both_empty"] for r in rows))
    out["no_ratio"] = int(sum((r["ratio"] is None) and not r["both_empty"] for r in rows))
    for c in model.object_classes:
        dr = [_ratio(*r["density"][c]) for r in rows]
        out.setdefault("density_log2_ratio", {})[c] = ST.summary([_log2(x) for x in dr], g, "median", n_boot, seed)
    return out
