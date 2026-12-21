"""Accuracy of the synthetic-data detectors on public labeled 3-D light-sheet nuclei (issue #157).

Truth here is human annotation of real data, so these are accuracy numbers, unlike the #155 benchmark (consistency
with a rule). Dataset: the CellSeg3D mesoSPIM set (Achard et al., eLife 2025; Zenodo 10.5281/zenodo.11095111,
CC-BY-4.0): six volumes of a cleared whole mouse brain imaged on a mesoSPIM, every nucleus labeled in 3-D.

Protocol, declared before scoring:

- **Input.** The stored uint16 volume, log(I + 1) (the bank's units), tiled as the browser tiles it (96-voxel cores,
  16-voxel halos in-plane; 9-plane slabs with the model's z context) and each tile normalized by its own p01 / p99 of
  the voxels with data (``generator.view_input``, the browser's ``viewStats``; ``tiled_predict``). Neither the TIFFs, the data record nor the paper give the voxel size of these
  volumes, and the stored axis 0 is sampled about 4.6 x finer than axes 1 and 2 (median labeled-object extent 23 vs
  5 voxels). The detectors take no spacing input, so what matters is the object's size and shape in voxels: axis 0 is
  block-averaged by a factor ``f`` (zero-shot: 4, so objects are about isotropic in voxels and about 5-6 voxels
  across, as nuclei at 4x level 0 of 000108), the result is given a nominal isotropic spacing (``--spacing``, used
  only by decoding's minimum volume), and the predicted instances are repeated back along axis 0 and scored on the
  native grid against the native labels.
- **Methods.** ``det3d`` (3-D instances); ``det2d_link`` (per-plane instances linked across planes, 3-D); both for
  each run given (e.g. the proof of concept and the retrained models).
- **Metrics.** Instance precision, recall and F1 at IoU 0.1 / 0.3 / 0.5 / 0.7 (one-to-one matching per threshold,
  ``metrics.match``), micro-averaged over volumes; the same at centroid distance (one-to-one, Hungarian on distance,
  pairs within ``0.5 x`` the truth's median equivalent diameter, fixed from the truth, not tuned); average precision
  at IoU 0.5 (predictions ranked by their mean foreground probability, greedy matching in rank order, area under
  the interpolated precision-recall curve); prevalence per volume (foreground voxel fraction and nuclei per 10^6
  voxels); predicted / true counts.
- **Thresholds.** Two rows per method. ``zero-shot``: the decoding thresholds chosen on synthetic validation volumes
  (``evaluate.choose_params``), not tuned on this data; the resampling factor ``f`` = 4 was set from the dataset's
  label extents. ``leave-one-volume-out``: for each volume,
  the thresholds of ``evaluate.GRID`` and ``f`` in ``FACTORS`` maximizing micro F1 at IoU 0.5 on the other five
  volumes, scored on the held-out one (held-out selection; the table pools the held-out volumes).
- **Unit.** The volume (six), with per-volume F1 ranges; the nucleus counts (thousands) carry the precision of the
  pooled numbers, the six volumes their spread across regions.

    python -m hwseg.synth.public convert --zip DATASET_WITH_GT.zip --out cellseg3d.npz   # needs tifffile
    python -m hwseg.synth.public eval --data cellseg3d.npz --spacing Z Y X --run v2=RUN3D,RUN2D [...] --out DIR
"""
from __future__ import annotations

import argparse
import json
import os

import numpy as np

from . import generator as G
from . import link as L
from . import metrics as MT

CITATION = ("Achard C, Kousi T, Frey M, Vidal M, Paychere Y, Hofmann C, Iqbal A, Hausmann SB, Pages S, Mathis MW. "
            "CellSeg3D: self-supervised 3D cell segmentation for fluorescence microscopy. eLife 13:RP99848 (2025). "
            "doi:10.7554/eLife.99848. Data: doi:10.5281/zenodo.11095111 (CC-BY-4.0).")
FACTORS = (2, 4, 6)                     # axis-0 block-average factors (leave-one-volume-out grid)
ZERO_SHOT_FACTOR = 4
OBJECTIVE = dict(metric="f1@0.5", direction="max", selection="leave-one-volume-out",
                 note="micro instance F1 at IoU 0.5 on the other volumes; declared before scoring")


def convert_cellseg3d(zip_path, out):
    """The zip's image / label TIFF pairs as one npz (``<name>_image`` uint16, ``<name>_labels`` uint16, compact
    ids). Reads the archive in place (no extraction)."""
    import io
    import zipfile

    import tifffile
    z = zipfile.ZipFile(zip_path)
    names = [n for n in z.namelist() if n.endswith(".tif")]
    arrays = {}
    for n in sorted(names):
        base = os.path.basename(n)
        if "/labels/" in n:
            key = base.replace("labels_new_label.tif", "").replace("_gt_new_label.tif", "")
            arrays[f"{key}_labels"] = G.relabel(tifffile.imread(io.BytesIO(z.read(n))).astype(np.int64))
        else:
            key = base.replace("image.tif", "").replace(".tif", "")
            arrays[f"{key}_image"] = tifffile.imread(io.BytesIO(z.read(n))).astype(np.uint16)
    keys = sorted({k.rsplit("_", 1)[0] for k in arrays})
    for k in keys:
        if f"{k}_image" not in arrays or f"{k}_labels" not in arrays or \
                arrays[f"{k}_image"].shape != arrays[f"{k}_labels"].shape:
            raise ValueError(f"{k}: image / labels missing or of different shapes")
    np.savez_compressed(out, **arrays)
    return keys


def load(path, axes=(0, 1, 2)):
    """[(name, image (z, y, x) uint16, labels uint16)] with the stored axes permuted by ``axes``."""
    d = np.load(path, allow_pickle=False)
    names = sorted({k.rsplit("_", 1)[0] for k in d.files})
    return [(n, np.ascontiguousarray(d[f"{n}_image"].transpose(axes)),
             np.ascontiguousarray(d[f"{n}_labels"].transpose(axes))) for n in names]


def block_mean0(x, f):
    """Mean over blocks of ``f`` planes along axis 0 (the last partial block averages what it has)."""
    x = np.asarray(x, np.float32)
    return np.stack([x[i:i + f].mean(0) for i in range(0, x.shape[0], f)])


def repeat0(lab, f, n):
    """Labels on the block grid back on the native axis 0 of length ``n``."""
    return np.repeat(lab, f, 0)[:n]


def model_input(img):
    """log(I + 1) of raw counts (the bank's units); normalization is per tile (``tiled_predict``)."""
    return np.log1p(np.asarray(img, np.float32))


# The browser's tiling of these models (registry: tile core 96, halo 16 in-plane; the slab is the view's planes, 9 at
# the default depth, plus z_context planes on each side: 4 for det3d, 0 for det2d).
TILE_CORE = (9, 96, 96)
TILE_HALO = {"det3d": (4, 16, 16), "det2d": (0, 16, 16)}


def _spans(n, core, halo):
    """[(core0, core1, read0, read1)] along one axis: cores of ``core`` from 0, reads ``halo`` wider, clipped."""
    return [(c, min(c + core, n), max(c - halo, 0), min(c + core + halo, n)) for c in range(0, n, core)]


def tiled_predict(net, v, sp, device, halo, core=TILE_CORE):
    """(fg, dist) of the log volume ``v`` as the browser computes them: each tile's read box normalized by its own
    p01 / p99 (``generator.view_input``: voxels with data only), the network run on it, its core kept (the browser
    also feather-blends the 16-voxel halos; that is left out here)."""
    from .evaluate import predict
    fg, dist = np.zeros(v.shape, np.float32), np.zeros(v.shape, np.float32)
    for z0, z1, z2, z3 in _spans(v.shape[0], core[0], halo[0]):
        for y0, y1, y2, y3 in _spans(v.shape[1], core[1], halo[1]):
            for x0, x1, x2, x3 in _spans(v.shape[2], core[2], halo[2]):
                f, d = predict(net, G.view_input(v[z2:z3, y2:y3, x2:x3]), sp, device)
                c = (slice(z0 - z2, z1 - z2), slice(y0 - y2, y1 - y2), slice(x0 - x2, x1 - x2))
                fg[z0:z1, y0:y1, x0:x1], dist[z0:z1, y0:y1, x0:x1] = f[c], d[c]
    return fg, dist


# --------------------------------------------------------------------------------------------- metrics


def centroids(lab, sp):
    from scipy.ndimage import center_of_mass
    n = int(lab.max())
    if not n:
        return np.zeros((0, 3))
    return np.asarray(center_of_mass(np.ones(lab.shape), lab, range(1, n + 1))) * np.asarray(sp, float)


def match_distance(gt, pred, sp, radius_um):
    """One-to-one matching of centroids within ``radius_um`` (Hungarian on distance): tp, fp, fn."""
    from scipy.optimize import linear_sum_assignment
    from scipy.spatial.distance import cdist
    a, b = centroids(gt, sp), centroids(pred, sp)
    if not len(a) or not len(b):
        return dict(tp=0, fp=len(b), fn=len(a))
    d = cdist(a, b)
    cost = np.where(d <= radius_um, d, 1e6)
    r, c = linear_sum_assignment(cost)
    tp = int((d[r, c] <= radius_um).sum())
    return dict(tp=tp, fp=len(b) - tp, fn=len(a) - tp)


def ap_records(gt, pred, score_vol, t=0.5):
    """(scores, is_tp) of the predicted instances for average precision at IoU ``t``: ranked by score, each matched
    greedily to the unmatched true instance of highest IoU >= ``t`` (the detection-benchmark convention)."""
    gt, pred = G.relabel(gt), G.relabel(pred)
    m, _, ap_ = MT.iou_matrix(gt, pred)
    n_pred = m.shape[1]
    if not n_pred:
        return np.zeros(0), np.zeros(0, bool)
    lab = pred.ravel().astype(np.int64)
    score = np.bincount(lab, weights=np.asarray(score_vol, float).ravel(), minlength=n_pred + 1)[1:] / np.maximum(
        ap_, 1)
    used = np.zeros(m.shape[0], bool)
    tp = np.zeros(n_pred, bool)
    for j in np.argsort(-score, kind="stable"):
        if not m.shape[0]:
            break
        col = np.where(used, -1.0, m[:, j])
        i = int(np.argmax(col))
        if col[i] >= t:
            used[i], tp[j] = True, True
    return score, tp


def average_precision(scores, tps, n_true):
    """Area under the interpolated precision-recall curve (all points) from pooled (score, is_tp) records."""
    if not n_true or not len(scores):
        return None
    o = np.argsort(-np.asarray(scores), kind="stable")
    tp = np.cumsum(np.asarray(tps)[o])
    fp = np.cumsum(~np.asarray(tps)[o])
    rec, prec = tp / n_true, tp / np.maximum(tp + fp, 1)
    prec = np.maximum.accumulate(prec[::-1])[::-1]
    r = np.concatenate([[0.0], rec])
    return float(np.sum((r[1:] - r[:-1]) * prec))


# --------------------------------------------------------------------------------------------- evaluation


def instances(method, fg, dist, sp, fg_thr, seed_thr):
    from ..train.targets import decode_instances
    if method == "det3d":
        return decode_instances(fg, dist, sp, fg_thr, seed_thr)
    return L.link(L.decode_planes(fg, dist, sp, fg_thr, seed_thr))


def _f1(ms, t="0.5"):
    tp = sum(m["thresholds"][t]["tp"] for m in ms)
    fp = sum(m["thresholds"][t]["fp"] for m in ms)
    fn = sum(m["thresholds"][t]["fn"] for m in ms)
    return 2 * tp / max(2 * tp + fp + fn, 1)


def _summary(rows, radius_um, sp):
    """Pooled metrics of per-volume records [(name, gt, pred, fg)]."""
    ms = [MT.match(gt, pr) for _, gt, pr, _ in rows]
    agg = MT.aggregate(ms, min_positives=1)
    dist = [match_distance(gt, pr, sp, radius_um) for _, gt, pr, _ in rows]
    tp, fp, fn = (sum(d[k] for d in dist) for k in ("tp", "fp", "fn"))
    recs = [ap_records(gt, pr, fg) for _, gt, pr, fg in rows]
    ap = average_precision(np.concatenate([r[0] for r in recs]), np.concatenate([r[1] for r in recs]),
                           sum(int(gt.max()) for _, gt, _, _ in rows))
    per_vol = {n: round(_f1([m]), 4) for (n, _, _, _), m in zip(rows, ms)}

    def sizes(lab):
        c = np.bincount(lab.ravel())[1:]
        return c[c > 0]
    st = np.concatenate([sizes(gt) for _, gt, _, _ in rows])
    spr = np.concatenate([sizes(pr) for _, _, pr, _ in rows] or [np.zeros(0)])
    extent = dict(foreground_true=round(float(np.mean([(gt > 0).mean() for _, gt, _, _ in rows])), 4),
                  foreground_pred=round(float(np.mean([(pr > 0).mean() for _, _, pr, _ in rows])), 4),
                  median_object_voxels_true=float(np.median(st)) if st.size else None,
                  median_object_voxels_pred=float(np.median(spr)) if spr.size else None)
    return dict(instances=agg, centroid=dict(radius_um=radius_um, tp=tp, fp=fp, fn=fn, **MT._prf(tp, fp, fn)),
                ap_iou50=ap, f1_iou50_per_volume=per_vol, extent=extent,
                f1_iou50_volume_range=[min(per_vol.values()), max(per_vol.values())])


def evaluate(runs, data, sp, device, params_by_run, grid=None, factors=FACTORS, log=print):
    """{run: {method: {zero-shot, leave-one-volume-out}}} on the volumes ``data`` [(name, img, labels)]; ``sp`` is
    the nominal spacing of the block-averaged grid (z, y, x um)."""
    from .evaluate import GRID, load_nets
    grid = grid or GRID
    factors = tuple(sorted(set(factors) | {ZERO_SHOT_FACTOR}))
    native_sp = (sp[0] / ZERO_SHOT_FACTOR, sp[1], sp[2])     # nominal native voxel (axis 0 finer by the factor)
    diam = []
    for _, _, lab in data:
        cnt = np.bincount(lab.ravel())[1:]
        diam += list((6 * cnt[cnt > 0] * float(np.prod(native_sp)) / np.pi) ** (1 / 3))
    radius = 0.5 * float(np.median(diam))
    prevalence = {n: dict(foreground_fraction=round(float((lab > 0).mean()), 4), n_true=int(lab.max()),
                          nuclei_per_1e6_voxels=round(lab.max() / lab.size * 1e6, 1), shape=list(lab.shape))
                  for n, _, lab in data}
    out = dict(kind="accuracy", truth_source="human annotation (public)", citation=CITATION,
               nominal_spacing_um=list(sp), nominal_native_spacing_um=list(native_sp), factors=list(factors),
               zero_shot_factor=ZERO_SHOT_FACTOR, objective=OBJECTIVE, grid=grid,
               median_true_diameter_nominal_um=round(2 * radius, 3), prevalence=prevalence,
               n_volumes=len(data), n_true=int(sum(lab.max() for _, _, lab in data)), runs={})
    xs = {f: [(n, model_input(block_mean0(img, f) if f > 1 else img)) for n, img, _ in data] for f in factors}
    labs = {n: lab for n, _, lab in data}
    names = [n for n, _, _ in data]

    def sp_of(f):
        return (sp[0] * f / ZERO_SHOT_FACTOR, sp[1], sp[2])
    for run, (r3, r2) in runs.items():
        nets = load_nets({"det3d": r3, "det2d": r2}, device)
        preds = {(f, n, k): tiled_predict(net, x, sp_of(f), device, TILE_HALO[k]) for f in factors for n, x in xs[f]
                 for k, net in nets.items()}
        out["runs"][run] = {}
        for method, net_name in (("det3d", "det3d"), ("det2d_link", "det2d")):
            cache = {}

            def inst(n, f, ft, st, method=method, net_name=net_name, cache=cache, preds=preds):
                if (n, f, ft, st) not in cache:
                    fg, dist = preds[(f, n, net_name)]
                    cache[(n, f, ft, st)] = repeat0(instances(method, fg, dist, sp_of(f), ft, st), f,
                                                    labs[n].shape[0])
                return cache[(n, f, ft, st)]

            mcache = {}

            def match_of(n, f, ft, st, mcache=mcache, inst=inst):
                if (n, f, ft, st) not in mcache:
                    mcache[(n, f, ft, st)] = MT.match(labs[n], inst(n, f, ft, st))
                return mcache[(n, f, ft, st)]

            def fg_native(n, f, net_name=net_name, preds=preds):
                return repeat0(preds[(f, n, net_name)][0], f, labs[n].shape[0])
            p0 = params_by_run[run][method]
            f0 = ZERO_SHOT_FACTOR
            zero = [(n, labs[n], inst(n, f0, p0["fg_thr"], p0["seed_thr"]), fg_native(n, f0)) for n in names]
            res = {"zero-shot": dict(params=dict(p0, factor=f0), **_summary(zero, radius, native_sp))}
            held, chosen = [], {}
            for n_out in names:
                best = None
                for f in factors:
                    for ft in grid["fg_thr"]:
                        for st in grid["seed_thr"]:
                            sc = _f1([match_of(n, f, ft, st) for n in names if n != n_out])
                            if best is None or sc > best[0]:
                                best = (sc, f, ft, st)
                chosen[n_out] = dict(factor=best[1], fg_thr=best[2], seed_thr=best[3], train_f1=round(best[0], 4))
                held.append((n_out, labs[n_out], inst(n_out, best[1], best[2], best[3]), fg_native(n_out, best[1])))
            res["leave-one-volume-out"] = dict(params=chosen, **_summary(held, radius, native_sp))
            out["runs"][run][method] = res
            log(f"{run} {method}: zero-shot F1@0.5 {res['zero-shot']['instances']['thresholds']['0.5']['f1']:.3f}, "
                f"LOVO {res['leave-one-volume-out']['instances']['thresholds']['0.5']['f1']:.3f}, "
                f"AP50 {res['zero-shot']['ap_iou50']}")
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.synth.public", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("convert")
    c.add_argument("--zip", required=True)
    c.add_argument("--out", required=True)
    e = sub.add_parser("eval")
    e.add_argument("--data", required=True)
    e.add_argument("--spacing", type=float, nargs=3, default=[2.0, 2.0, 2.0],
                   help="nominal voxel size (um, z y x) of the block-averaged grid at the zero-shot factor")
    e.add_argument("--axes", type=int, nargs=3, default=[0, 1, 2], help="permutation of the stored axes to z y x")
    e.add_argument("--run", action="append", required=True, help="NAME=DET3D_RUN,DET2D_RUN[,PARAMS_JSON]")
    e.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    if a.cmd == "convert":
        print(convert_cellseg3d(a.zip, a.out))
        return 0
    import torch
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    runs, params = {}, {}
    for spec in a.run:
        name, paths = spec.split("=", 1)
        parts = paths.split(",")
        runs[name] = (parts[0], parts[1])
        with open(parts[2]) as f:
            params[name] = json.load(f)["chosen"]
    data = load(a.data, tuple(a.axes))
    rep = evaluate(runs, data, tuple(a.spacing), device, params)
    rep["axes"] = list(a.axes)
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "public.json"), "w") as f:
        json.dump(rep, f, indent=1, default=float)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
