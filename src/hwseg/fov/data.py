"""Image caches for issue #158 (on ORCD, not committed): the bank views' middle planes and every synthetic view.

``cache_synth`` renders the synthetic views of ``manifest.SYNTH_SPLITS`` in parallel and writes the committed
synthetic manifest from the same pass; ``cache_bank`` reads the bank shards. Both write ``npz`` files of float16
planes in log units (``images``) with the view percentiles (``p01``, ``p99``) and, for the bank, the U-Net input
normalization (acquisition centre and scale) of each view."""
from __future__ import annotations

import os
from concurrent.futures import ProcessPoolExecutor

import numpy as np

from . import labels as LB
from . import manifest as MF

_PRIORS = None


def _one(args):
    kind, seed = args
    from . import synth as SY
    global _PRIORS
    if kind == "fine" and _PRIORS is None:
        from ..synth import priors as PR
        _PRIORS = PR.load()
    v = SY.coarse_view(seed) if kind == "coarse" else SY.fine_view(seed, _PRIORS)
    img = v["image"]
    p01, p99 = (float(x) for x in np.percentile(img, [1, 99]))
    return kind, seed, img.astype(np.float16), p01, p99, v


def cache_synth(out_dir, workers=8, splits=MF.SYNTH_SPLITS, manifest_dir=MF.OUT_DIR):
    jobs = [(split, kind, seed) for split, r in splits.items() for kind, (a, b) in r.items() for seed in range(a, b)]
    rows, imgs, p01s, p99s = [], [], [], []
    with ProcessPoolExecutor(workers) as ex:
        for (split, kind, seed), (_, _, img, p01, p99, v) in zip(jobs, ex.map(_one, [(k, s) for _, k, s in jobs],
                                                                            chunksize=16)):
            p = v["params"]
            d = dict(seed=seed, split=split, kind=kind, group=f"{kind}-{seed // MF.SPECIMEN}", scene=p["scene"],
                     style=p["style"], um_per_px=p["um_per_px"],
                     fov_um=LB.VIEW_PX * p["um_per_px"] if kind == "coarse" else
                     LB.fov_um(p["voxel_um"][1], p["voxel_um"][2]),
                     cx_mm=p["cx_mm"], cy_mm=p["cy_mm"], tissue_fraction=v["tissue_fraction"])
            for k in LB.IDS:
                d[f"y_{k}"] = v["labels"][k]
            rows.append(d)
            imgs.append(img)
            p01s.append(p01)
            p99s.append(p99)
    os.makedirs(out_dir, exist_ok=True)
    np.savez(os.path.join(out_dir, "synth.npz"), images=np.stack(imgs), p01=np.asarray(p01s, np.float32),
             p99=np.asarray(p99s, np.float32), seed=np.asarray([r["seed"] for r in rows], np.int64))
    MF.write_csv_gz(os.path.join(manifest_dir, "synth.csv.gz"), rows, MF.SYNTH_COLS)
    return rows


def bank_datasets(run_dir, overrides=()):
    """{split: BankViews} for train and the two held-out splits, from a U-Net run's config (acquisition norm)."""
    from ..train import config as C
    from ..train import datasets as D
    cfg = C.load_config(os.path.join(run_dir, "config.yaml"), ["data.target_cache=0", *overrides])
    return {s: D.build(cfg, s) for s in ("train", "heldout_subject", "heldout_slab")}, cfg


def cache_bank(out_dir, run_dir, overrides=()):
    from ..train import targets as T
    dsets, _ = bank_datasets(run_dir, overrides)
    ids, planes, p01, p99, center, scale = [], [], [], [], [], []
    for ds in dsets.values():
        for j, r in enumerate(ds.rows):
            v = ds.view(j)
            st = ds.acq_stats[T.acq_key(r)]
            ids.append(r["view_id"])
            planes.append(pad_view(v)[v.shape[0] // 2].astype(np.float16))
            p01.append(float(r["p01"]))
            p99.append(float(r["p99"]))
            center.append(float(st["center"]))
            scale.append(float(st["scale"]))
    os.makedirs(out_dir, exist_ok=True)
    np.savez(os.path.join(out_dir, "bank.npz"), view_id=np.asarray(ids), images=np.stack(planes),
             p01=np.asarray(p01, np.float32), p99=np.asarray(p99, np.float32),
             center=np.asarray(center, np.float32), scale=np.asarray(scale, np.float32))
    return len(ids)


def pad_view(v, n=LB.VIEW_PX):
    """Pad a (z, y, x) view to n x n in-plane with zeros (the bank's "no data"); views at slab borders are shorter."""
    v = np.asarray(v)
    py, px = n - v.shape[-2], n - v.shape[-1]
    if py <= 0 and px <= 0:
        return v
    return np.pad(v, [(0, 0)] * (v.ndim - 2) + [(0, max(py, 0)), (0, max(px, 0))])


def view_norm(img, p01, p99):
    """The CNN input: (log - p01) / max(p99 - p01, 0.5) (``hwseg.train.augment.normalize``), clipped to [-1, 2]."""
    x = (np.asarray(img, np.float32) - np.asarray(p01, np.float32)[..., None, None]) / \
        np.maximum(np.asarray(p99, np.float32) - np.asarray(p01, np.float32), 0.5)[..., None, None]
    return np.clip(x, -1.0, 2.0).astype(np.float32)
