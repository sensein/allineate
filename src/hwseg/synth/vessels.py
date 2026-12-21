"""Lectin (LEC) vessels: measured ranges, synthspline vessels with lectin appearance, VesSynth zero-shot (issue #225).

LEC (lectin) is a vessel stain, so its views get vessel tools, not the nuclei detectors. Nothing here is built from
scratch:

- **labels**: random trees of cubic splines from synthspline (Balbastre; github.com/balbasty/synthspline, MIT), the
  generator VesSynth was trained on, with parameters set from the ranges measured on 000108 LEC views and from the
  human cortical microvasculature statistics synthspline carries (``synthspline.known_stats``: Cassot et al. 2006,
  2010; Lauwers et al. 2008);
- **appearance**: lectin coats the endothelium, so vessels show bright walls (hollow lumens where the wall is
  resolved, filled where it is not), with dim lectin-positive cells as distractors, then the nuclei generator's
  light-sheet forward model (``hwseg.synth.generator``: texture, anisotropic PSF, bias field, Poisson-Gaussian
  noise, camera offset) on the bank's anisotropic grids;
- **model**: VesSynth (Mauri et al.; github.com/chiara-mauri/VesSynth, MIT code; weights from the MGH LCN public
  FTP), a cross-scale, cross-modal 3-D vessel segmenter trained on synthspline data with cornucopia augmentation
  (github.com/balbasty/cornucopia), evaluated zero-shot. Related: oct_vesselseg (Chollet et al., arXiv 2407.01419).

Measurement (``measure``): on every train-split LEC view where the detectors are served (in-plane voxels <= 5.25 um),
a rule (smoothed log intensity over the view's tissue level by ``RULE_K`` robust spreads, components of at least
``RULE_MIN_UM3``) gives vessel masks; their skeletons give radius (distance to the mask edge at the centreline),
length density (mm of centreline per mm^3), branch points per mm^3 and the volume fraction. A rule on a weak label,
like the nuclei rule; VesSynth's own masks on the same views are reported beside it.

Metrics against known truth (synthetic): voxel Dice; clDice (Shit et al. 2021) from topology precision (share of the
predicted skeleton inside the true mask) and topology sensitivity, i.e. **skeleton recall** (share of the true
skeleton inside the predicted mask); and the imbalance-aware voxel scores of ``hwseg.evaluate.protocol`` (prevalence,
balanced accuracy, MCC, PR-AUC). On real views without truth: consistency across the display settings of
``hwseg.synth.robust`` (Dice and clDice against the same model on the unchanged view).

    python -m hwseg.synth.vessels measure --out DIR
    python -m hwseg.synth.vessels synth-eval --out DIR --weights W --json J [--set val|test|heldout]
    python -m hwseg.synth.vessels real-eval --out DIR --weights W --json J
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from dataclasses import dataclass

import numpy as np

from . import generator as G
from . import priors as PR

MAX_VOXEL_UM = 5.25
RULE_K = 3.0
RULE_MIN_UM3 = 300.0
SHAPE_XY = 128
GEN_SIDE = 96                         # synthspline cube side (voxels); finer grids are interpolated (partial volume)
SEEDS = {"train": 29_000_000, "val": 30_000_000, "test": 31_000_000, "heldout": 32_000_000}
# Seeds whose synthspline volume did not finish within an hour on one GPU (declared before any model was scored on
# the test and held-out sets; validation had only a 4-volume smoke check): dropped, and each set extends to the next
# seeds so it keeps its size
DROPPED_SEEDS = frozenset({30_000_015, 30_000_030, 31_000_045, 31_000_051,
                           32_000_002, 32_000_015, 32_000_020, 32_000_030, 32_000_034})
GEN_DEVICE = "cuda"                    # synthspline draws from torch's global RNG, whose streams differ by device: every
#                                       set is generated on a GPU (CPU only as a fallback, recorded in the volume's meta)


# --------------------------------------------------------------------------------------------- skeleton statistics


def _skeleton(mask):
    from skimage.morphology import skeletonize
    return skeletonize(mask.astype(bool)) > 0


def _neighbors(sk):
    from scipy.ndimage import convolve
    return convolve(sk.astype(np.uint8), np.ones((3, 3, 3), np.uint8), mode="constant") * sk - sk.astype(np.int64)


def skeleton_stats(mask, sp, tissue=None):
    """(volume fraction, length density mm/mm^3, branch points /mm^3, end points /mm^3, radii um) of a vessel mask."""
    from scipy.ndimage import distance_transform_edt
    sp = np.asarray(sp, float)
    tissue = np.ones(mask.shape, bool) if tissue is None else tissue.astype(bool)
    vol_mm3 = tissue.sum() * float(np.prod(sp)) * 1e-9
    if vol_mm3 <= 0:
        return None
    sk = _skeleton(mask) & tissue
    nb = _neighbors(sk)
    # centreline length: half of each 26-neighbour link's physical length, summed over skeleton voxels
    length_um = 0.0
    if sk.any():
        idx = np.argwhere(sk)
        s = set(map(tuple, idx))
        for d in [(a, b, c) for a in (-1, 0, 1) for b in (-1, 0, 1) for c in (-1, 0, 1) if (a, b, c) > (0, 0, 0)]:
            step = float(np.sqrt(((np.asarray(d) * sp) ** 2).sum()))
            length_um += step * sum(1 for p in idx if (p[0] + d[0], p[1] + d[1], p[2] + d[2]) in s)
    edt = distance_transform_edt(mask, sampling=sp)
    radii = edt[sk].tolist()
    return dict(volume_fraction=float(mask[tissue].mean()), length_density=length_um * 1e-3 / vol_mm3,
                branch_density=float((nb[sk] >= 3).sum()) / vol_mm3, end_density=float((nb[sk] == 1).sum()) / vol_mm3,
                radii=radii)


def vessel_rule(v, sp, valid=None):
    """Weak vessel mask of one LEC view (log intensity ``v``): Gaussian-smoothed (1 um) over the tissue level (median of
    the voxels with data) by ``RULE_K`` robust spreads (MAD / 0.6745), components of at least ``RULE_MIN_UM3``."""
    from scipy.ndimage import gaussian_filter, label
    sp = np.asarray(sp, float)
    valid = (v > 0) if valid is None else valid
    if valid.sum() < 1000:
        return np.zeros(v.shape, bool)
    s = gaussian_filter(np.where(valid, v, np.median(v[valid])).astype(np.float32), np.maximum(1.0 / sp, 0.3))
    med = float(np.median(s[valid]))
    mad = float(np.median(np.abs(s[valid] - med))) / 0.6745 + 1e-6
    m = (s > med + RULE_K * mad) & valid
    lab, n = label(m)
    if n:
        cnt = np.bincount(lab.ravel())
        keep = cnt * float(np.prod(sp)) >= RULE_MIN_UM3
        keep[0] = False
        m = keep[lab]
    return m


# --------------------------------------------------------------------------------------------- metrics


def vessel_metrics(prob, truth, care=None, thr=0.5):
    """Counts for Dice / clDice / skeleton recall and the voxel histogram for ``protocol.binary_from_counts``."""
    from ..train import dense_eval as DE
    care = np.ones(truth.shape, bool) if care is None else care
    pred = (prob > thr) & care
    t = truth.astype(bool) & care
    sk_p, sk_t = _skeleton(pred) & care, _skeleton(t) & care
    return dict(tp=int((pred & t).sum()), fp=int((pred & ~t).sum()), fn=int((~pred & t).sum()),
                skp=int(sk_p.sum()), skp_in=int((sk_p & t).sum()), skt=int(sk_t.sum()), skt_in=int((sk_t & pred).sum()),
                counts=DE._counts(pred[care], t[care]), hist=DE._hist(prob[care], t[care]))


def summarize_metrics(ms, groups=None, source="synthetic", unit="synthetic volume"):
    from ..evaluate import protocol as P
    tp, fp, fn = (sum(m[k] for m in ms) for k in ("tp", "fp", "fn"))
    tprec = sum(m["skp_in"] for m in ms) / max(sum(m["skp"] for m in ms), 1)
    tsens = sum(m["skt_in"] for m in ms) / max(sum(m["skt"] for m in ms), 1)
    per = []
    for m in ms:
        a = m["skp_in"] / max(m["skp"], 1)
        b = m["skt_in"] / max(m["skt"], 1)
        per.append(2 * a * b / max(a + b, 1e-9))
    return dict(volumes=len(ms), dice=2 * tp / max(2 * tp + fp + fn, 1), cldice=2 * tprec * tsens / max(tprec + tsens,
                                                                                                       1e-9),
                skeleton_recall=tsens, skeleton_precision=tprec,
                cldice_per_volume=dict(mean=float(np.mean(per)) if per else None,
                                       p10=float(np.percentile(per, 10)) if per else None),
                voxel=P.binary_from_counts([m["counts"] for m in ms], [m["hist"] for m in ms],
                                           groups or [str(i) for i in range(len(ms))], unit=unit, source=source,
                                           n_boot=300))


# --------------------------------------------------------------------------------------------- synthetic vessels


@dataclass(frozen=True)
class VesselDomain:
    """synthspline tree parameters (lengths in mm, as synthspline) and lectin appearance ranges."""
    tree_density: tuple = (50.0, 500.0)           # trees per mm^3 entering the box (log-uniform): with 2-3 levels,
    #                                               about 150-1000 mm of vessel per mm^3 (cortex: about 400-600)
    nb_levels: tuple = (2, 3)
    radius: tuple = (0.004, 0.015)                # mean radius at the coarsest level (mm; log-uniform)
    radius_ratio: tuple = (0.55, 0.85)            # child / parent
    tortuosity: tuple = (1.0, 2.0)
    nb_children: tuple = (1.0, 4.0)
    wall_um: tuple = (1.0, 2.5)                   # lectin-bright endothelial wall thickness
    lumen: tuple = (0.0, 0.8)                     # lumen brightness relative to the wall (0: hollow)
    wall_contrast_log: tuple = (0.4, 1.4)
    cells_per_mm3: tuple = (0.0, 20000.0)         # lectin-positive cells (microglia): distractors, not vessels
    cell_contrast_log: tuple = (0.2, 0.9)


VESSEL_DOMAINS = {
    "lec": VesselDomain(),
    # beyond "lec" in calibre and shape: larger, more tortuous and more branched vessels with thicker walls. Tree
    # density stays inside the "lec" range: synthspline's cost grows with the number of curves, and denser trees of
    # 4-5 children over 3 levels did not finish in an hour per volume
    "heldout": VesselDomain(tree_density=(100.0, 250.0), nb_levels=(2, 2), radius=(0.015, 0.03),
                            tortuosity=(2.0, 3.0), nb_children=(4.0, 5.0), wall_um=(2.5, 4.0)),
}


def _jit_shim():
    """``torch.jit.script`` is gone from recent torch; synthspline and VesSynth decorate helpers with it."""
    import torch
    if not hasattr(torch.jit, "script"):
        torch.jit.script = lambda f=None, *a, **k: f


def _gen_device():
    import torch
    return GEN_DEVICE if GEN_DEVICE == "cpu" or torch.cuda.is_available() else "cpu"


def _lu(rng, r):
    return float(math.exp(rng.uniform(math.log(r[0]), math.log(r[1]))))


def synth_volume(seed, domain="lec", priors=None):
    """One synthetic LEC volume on a bank grid: dict(image (16, 128, 128) log(I + 1), truth bool, sp, meta)."""
    import torch
    from scipy.ndimage import distance_transform_edt, gaussian_filter, zoom
    _jit_shim()
    from synthspline.labelsynth import SynthSplineBlock
    from synthspline.random import Dirac
    dom = VESSEL_DOMAINS[domain]
    rng = np.random.default_rng(np.random.SeedSequence([int(seed), 225]))
    priors = priors or PR.load()
    g = G.grids(priors, "LEC", MAX_VOXEL_UM)
    vox, p01, p50, p99 = g[int(rng.integers(len(g)))]
    sp = np.asarray(vox, float)
    grid = np.array([16, SHAPE_XY, SHAPE_XY])
    ext = grid * sp                                                # the box in um
    dx = max(float(sp.min()), float(ext.max()) / GEN_SIDE)         # synthspline rasterizes cubes; cost grows with
    iso = np.maximum(np.round(ext / dx).astype(int), 1)            # curves x voxels, so the cube is capped at GEN_SIDE
    side = int(iso.max())
    torch.manual_seed(int(seed) % (2 ** 31))
    lvl = int(rng.integers(dom.nb_levels[0], dom.nb_levels[1] + 1))
    synth = SynthSplineBlock(shape=[side, side, side], voxel_size=dx * 1e-3, nb_levels=Dirac(lvl),
                             tree_density=Dirac(_lu(rng, dom.tree_density)), radius=Dirac(_lu(rng, dom.radius)),
                             radius_ratio=Dirac(float(rng.uniform(*dom.radius_ratio))),
                             tortuosity=Dirac(float(rng.uniform(*dom.tortuosity))),
                             nb_children=Dirac(float(rng.uniform(*dom.nb_children))),
                             device=_gen_device())
    import contextlib
    import io
    with contextlib.redirect_stdout(io.StringIO()):
        out = synth()
    o = (side - iso) // 2
    prob = out.prob[0, 0].cpu().numpy().astype(np.float32)[o[0]:o[0] + iso[0], o[1]:o[1] + iso[1], o[2]:o[2] + iso[2]]
    inside = prob > 0.5
    # lectin: bright wall of thickness w, lumen at a fraction of the wall's brightness
    depth = distance_transform_edt(inside) * dx
    w = float(rng.uniform(*dom.wall_um))
    lum = float(rng.uniform(*dom.lumen))
    c = float(rng.uniform(*dom.wall_contrast_log))
    shell = np.clip(prob, 0, 1) * np.where(depth > w, lum, 1.0)
    level = c * shell
    # distractor cells
    n_cells = int(rng.poisson(rng.uniform(*dom.cells_per_mm3) * float(np.prod(iso)) * dx ** 3 * 1e-9))
    if n_cells:
        cells = np.zeros(prob.shape, np.float32)
        ii = np.clip((rng.uniform(0, 1, (n_cells, 3)) * iso).astype(int), 0, iso - 1)
        cells[tuple(ii.T)] = 1.0
        cells = gaussian_filter(cells, 3.0 / dx) * (2 * np.pi) ** 1.5 * (3.0 / dx) ** 3
        level = level + float(rng.uniform(*dom.cell_contrast_log)) * np.clip(cells, 0, 1) * (~inside)
    tex = G.smooth_field(rng, prob.shape, (dx, dx, dx), float(rng.uniform(0.03, 0.25)), float(rng.uniform(4, 60)))
    p50 = float(p50 + rng.normal(0, 0.5))
    lin = np.exp(p50 + level + tex) - 1
    fl, fa = float(rng.uniform(1.0, 4.0)), float(rng.uniform(3.0, 14.0))
    lin = gaussian_filter(lin.astype(np.float32), np.maximum(np.array([fa, fl, fl]) / 2.3548 / dx, 0.3), mode="nearest")
    # to the bank's anisotropic grid
    f = grid / iso
    lin = zoom(lin, f, order=1)[:grid[0], :grid[1], :grid[2]]
    truth = zoom(prob, f, order=1)[:grid[0], :grid[1], :grid[2]] > 0.5
    shape = lin.shape
    lin = lin * np.exp(G.bias_field(rng, shape, sp, float(rng.uniform(0, 0.4)), float(rng.uniform(100, 2000))))
    ph = _lu(rng, (5.0, 300.0))
    rd = float(rng.uniform(0, 3))
    gain = ph / max(math.exp(p50) - 1, 1e-3)
    counts = rng.poisson(np.clip(lin * gain, 0, 1e7)).astype(np.float32) + rng.normal(0, rd, shape).astype(np.float32)
    img = np.log1p(np.clip(counts / gain, 0, None) + float(rng.uniform(1, 4))).astype(np.float32)
    meta = dict(domain=domain, device=_gen_device(), spacing_um=sp.round(4).tolist(), levels=lvl, wall_um=round(w, 3), lumen=round(lum, 3),
                wall_contrast_log=round(c, 3), cells=n_cells, vessel_fraction=round(float(truth.mean()), 5))
    return dict(image=img, truth=truth, sp=sp.astype(np.float32), meta=meta)


def cached_volume(seed, domain="lec", cache=None):
    """``synth_volume`` through an npz cache (``cache``: a directory; None: no cache)."""
    if not cache:
        return synth_volume(seed, domain)
    path = os.path.join(cache, domain, f"{int(seed)}.npz")
    if os.path.exists(path):
        z = np.load(path, allow_pickle=False)
        return dict(image=z["image"], truth=z["truth"], sp=z["sp"], meta=json.loads(str(z["meta"])))
    s = synth_volume(seed, domain)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + f".{os.getpid()}.tmp.npz"
    np.savez_compressed(tmp, image=s["image"], truth=s["truth"], sp=s["sp"], meta=json.dumps(s["meta"]))
    os.replace(tmp, path)
    return s


def _bank_job(args):
    import torch
    torch.set_num_threads(2)
    seed, domain, cache = args
    cached_volume(seed, domain, cache)
    return seed


def make_bank(cache, which="train", start=0, n=100, workers=8, log=print):
    """Pre-generate synthetic LEC volumes (seeds ``SEEDS[which] + start ...``) into ``cache`` (restart-safe)."""
    from concurrent.futures import ProcessPoolExecutor
    dom = "heldout" if which == "heldout" else "lec"
    seeds = [SEEDS[which] + k for k in range(start, start + n) if SEEDS[which] + k not in DROPPED_SEEDS
             and not os.path.exists(os.path.join(cache, dom, f"{SEEDS[which] + k}.npz"))]
    t0 = time.time()
    import multiprocessing as mp
    with ProcessPoolExecutor(workers, mp_context=mp.get_context("spawn")) as ex:
        for i, _ in enumerate(ex.map(_bank_job, [(s, dom, cache) for s in seeds])):
            if (i + 1) % 10 == 0:
                log(f"bank {which}: {i + 1}/{len(seeds)} ({time.time() - t0:.0f} s)")


# --------------------------------------------------------------------------------------------- VesSynth


class VesSynth:
    """VesSynth's SegNet (``VESSYNTH_DIR``: the cloned repository) with a downloaded weight file and its backbone JSON.
    ``predict`` takes a log-intensity volume on an anisotropic grid: resampled to isotropic in-plane voxels, padded to
    a multiple of 16, rescaled by cornucopia's QuantileTransform (as VesSynth's own inference), and the probability
    resampled back to the grid. Voxels without data are set to the volume's lowest value first. ``polarity``: "bright"
    (vessels brighter than tissue, as lectin; VesSynth's TOF and axon models) or "dark" (the scaled input is inverted,
    1 - x, for models trained on dark vessels: VesSynth's README lists HiPCT and OCT as dark-vessel and T2star as
    either)."""

    def __init__(self, weights, backbone_json, device="cuda", polarity="bright"):
        import torch
        _jit_shim()
        sys.path.insert(0, os.environ.get("VESSYNTH_DIR", "VesSynth"))
        from utils.networks import SegNet
        with open(backbone_json) as f:
            bb = json.load(f)
        self.net = SegNet(ndim=3, in_channels=1, out_channels=1, init_kernel_size=3, final_activation="Sigmoid",
                          backbone="UNet", kwargs_backbone=bb)
        st = torch.load(weights, map_location="cpu", weights_only=False)
        self.net.load_state_dict(st.get("model_state_dict") or st["model_state_dict_segnet"])
        self.net.to(device).eval()
        self.device = device
        if polarity not in ("bright", "dark"):
            raise ValueError(f"polarity {polarity!r}: bright or dark")
        self.polarity = polarity
        self.n_params = int(sum(p.numel() for p in self.net.parameters()))

    @staticmethod
    def prepare(v, sp, valid=None, truth=None):
        """(padded isotropic input, isotropic shape, padded truth or None) as ``predict`` feeds the network."""
        from scipy.ndimage import zoom
        sp = np.asarray(sp, float)
        valid = (v > 0) if valid is None else valid
        x = np.where(valid, v, v[valid].min() if valid.any() else 0).astype(np.float32)
        f = sp / sp[2]
        xi = zoom(x, f, order=1)
        pad = [(0, (-n) % 16 + (16 if n < 32 else 0)) for n in xi.shape]
        xp = np.pad(xi, pad, mode="reflect")
        tp = None
        if truth is not None:
            ti = zoom(truth.astype(np.float32), f, order=1)[:xi.shape[0], :xi.shape[1], :xi.shape[2]]
            tp = np.pad(ti, [(0, a - b) for a, b in zip(xp.shape, ti.shape)], mode="reflect") > 0.5
        return xp, xi.shape, tp

    def predict(self, v, sp, valid=None):
        import cornucopia as cc
        import torch
        from scipy.ndimage import zoom
        valid = (v > 0) if valid is None else valid
        xp, shp, _ = self.prepare(v, sp, valid)
        with torch.no_grad():
            t = torch.from_numpy(xp)[None, None].to(self.device)
            t = cc.QuantileTransform()(t[0])[None]
            if self.polarity == "dark":
                t = 1 - t
            p = self.net(t)[0, 0].float().cpu().numpy()
        p = p[:shp[0], :shp[1], :shp[2]]
        out = zoom(p, [a / b for a, b in zip(v.shape, p.shape)], order=1)
        return np.where(valid, out[:v.shape[0], :v.shape[1], :v.shape[2]], 0).astype(np.float32)


class Rule:
    """``vessel_rule`` as a model (probability 0 / 1): the program baseline beside the networks."""
    n_params = 0

    def predict(self, v, sp, valid=None):
        return vessel_rule(v, sp, valid).astype(np.float32)


# --------------------------------------------------------------------------------------------- real views


def lec_views(split="train", max_views=0):
    """(row, log volume, spacing) of the snapshot bank's LEC views with in-plane voxels <= ``MAX_VOXEL_UM``: the train
    split (``train``) or the two held-out splits (``heldout``)."""
    from .. import snapshot as S
    from ..train import config as TC
    from ..train import datasets as D
    cfg = TC.load_config(None)
    d = cfg["data"]
    rows = S.read_manifest_csv_gz(d["manifest"])
    sp_ = S.load_split(d["splits"])
    out = []
    for which in (("train",) if split == "train" else TC.EVAL_SPLITS):
        sel = [r for r in D.select_rows(rows, sp_, which, ("LEC",)) if D.spacing_of(r)[2] <= MAX_VOXEL_UM]
        if not sel:
            continue
        ds = D.BankViews(sel, d["bank_dir"], d["patch"], (), 0, "none", "uniform", D.read_sha256sums(d["sha256sums"]),
                         d["verify_shards"], train=which == "train", split=sp_)
        for j, r in enumerate(sel):
            out.append((dict(r, split=which), ds.view(j), D.spacing_of(r)))
    if max_views and len(out) > max_views:
        rng = np.random.default_rng(225)
        out = [out[i] for i in sorted(rng.permutation(len(out))[:max_views])]
    return out


def _q(v):
    v = np.asarray([x for x in v if x is not None and np.isfinite(x)], float)
    if not v.size:
        return None
    return dict(n=int(v.size), **{f"p{q:02d}": float(np.percentile(v, q)) for q in (1, 5, 10, 25, 50, 75, 90, 95, 99)})


def _summ(stats):
    out = {k: _q([s[k] for s in stats if s]) for k in ("volume_fraction", "length_density", "branch_density",
                                                       "end_density")}
    out["radius_um"] = _q([r for s in stats if s for r in s["radii"]])
    out["views"] = len(stats)
    return out


def measure(out_dir, max_views=0, model=None, synth_n=30, cache=None, log=print):
    """Vessel ranges: rule on real LEC train views (and VesSynth's masks when ``model``), and the rule on synthetic
    volumes of each vessel domain (rule against rule, as for nuclei)."""
    real, real_m, rows = [], [], []
    for r, v, sp in lec_views("train", max_views):
        valid = v > 0
        if valid.sum() < 1000:
            continue
        real.append(skeleton_stats(vessel_rule(v, sp, valid), sp, valid))
        if model is not None:
            real_m.append(skeleton_stats(model.predict(v, sp, valid) > 0.5, sp, valid))
        rows.append(dict(level=int(r["level"]), voxel_x_um=float(r["voxel_x_um"])))
        if len(real) % 25 == 0:
            log(f"real LEC: {len(real)} views")
    rep = dict(real_rule=_summ(real), real_vessynth=_summ(real_m) if real_m else None,
               real_by_level={str(lv): _summ([s for s, w in zip(real, rows) if w["level"] == lv])
                              for lv in sorted({w["level"] for w in rows})}, synthetic={})
    for dom in VESSEL_DOMAINS:
        st, tr = [], []
        for k in range(synth_n):
            s = cached_volume(set_seeds("heldout" if dom == "heldout" else "val", synth_n)[k], dom, cache)
            st.append(skeleton_stats(vessel_rule(s["image"], s["sp"]), s["sp"]))
            tr.append(skeleton_stats(s["truth"], s["sp"]))
        rep["synthetic"][dom] = dict(rule=_summ(st), truth=_summ(tr))
        log(f"synthetic {dom}: done")
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "vessel-ranges.json"), "w") as f:
        json.dump(rep, f, indent=1)
    return rep


# --------------------------------------------------------------------------------------------- evaluation


def set_seeds(which, n):
    """The ``n`` seeds of a synthetic vessel set: ``SEEDS[which]`` onwards, without ``DROPPED_SEEDS``."""
    out, k = [], 0
    while len(out) < n:
        if SEEDS[which] + k not in DROPPED_SEEDS:
            out.append(SEEDS[which] + k)
        k += 1
    return out


def synth_eval(models, which="test", n=60, thresholds=(0.3, 0.5), cache=None, only_cached=False, log=print):
    """Accuracy on synthetic LEC volumes with known truth: ``val`` / ``test`` (the ``lec`` ranges) or ``heldout``.
    ``models``: {name: model} (one model: a bare model). Returns {name: {threshold: summary}}."""
    single = not isinstance(models, dict)
    models = {"model": models} if single else models
    dom = "heldout" if which == "heldout" else "lec"
    ms = {(m, t): [] for m in models for t in thresholds}
    t0 = time.time()
    for k, seed in enumerate(set_seeds(which, n)):
        if only_cached and not os.path.exists(os.path.join(cache, dom, f"{seed}.npz")):
            continue
        s = cached_volume(seed, dom, cache)
        for name, model in models.items():
            p = model.predict(s["image"], s["sp"])
            for t in thresholds:
                ms[(name, t)].append(vessel_metrics(p, s["truth"], thr=t))
        if (k + 1) % 10 == 0:
            log(f"{which}: {k + 1}/{n} ({time.time() - t0:.0f} s)")
    out = {name: {str(t): summarize_metrics(ms[(name, t)]) for t in thresholds} for name in models}
    return out["model"] if single else out


# --------------------------------------------------------------------------------------------- fine-tuning


def finetune(init_weights, backbone_json, cache, out_dir, steps=4000, n_train=1200, n_val=30, lr=1e-4, accum=4,
             display="default", val_every=500, log=print):
    """Fine-tune VesSynth on cached synthspline volumes with lectin appearance (``make_bank``), with the display
    augmentation of ``hwseg.train.augment`` (on by default) and flips. Loss: soft Dice + BCE on the isotropic,
    padded grid ``predict`` uses. Restart-safe: ``last.pt`` every ``val_every`` steps; ``best.pt`` is the step with the
    highest validation clDice at 0.5 (``val`` seeds only)."""
    import cornucopia as cc
    import torch

    from ..train import augment as AU
    device = "cuda" if torch.cuda.is_available() else "cpu"
    m = VesSynth(init_weights, backbone_json, device)
    net = m.net
    net.train()
    opt = torch.optim.Adam(net.parameters(), lr=lr)
    os.makedirs(out_dir, exist_ok=True)
    last, best_p, hist_p = (os.path.join(out_dir, k) for k in ("last.pt", "best.pt", "history.json"))
    step, best, history = 0, -1.0, []
    if os.path.exists(last):
        ck = torch.load(last, map_location="cpu", weights_only=False)
        net.load_state_dict(ck["model_state_dict"])
        opt.load_state_dict(ck["opt"])
        step, best, history = ck["step"], ck["best"], ck["history"]
        log(f"resumed at step {step}")
    rng = np.random.default_rng(np.random.SeedSequence([225, step]))
    specs = AU.display_specs(display) if display != "none" else []
    files = [os.path.join(cache, "lec", f"{SEEDS['train'] + k}.npz") for k in range(n_train)]
    files = [f for f in files if os.path.exists(f)]
    log(f"{len(files)} training volumes; display set {display!r}")
    while step < steps:
        opt.zero_grad()
        tot = 0.0
        for _ in range(accum):
            z = np.load(files[int(rng.integers(len(files)))])
            img, tr, sp = z["image"], z["truth"], z["sp"]
            valid = img > 0
            img, _ = AU.apply(img, rng, sp, specs, valid=valid, meta=dict(stain="LEC", voxel_um=float(sp[2])))
            for ax in (1, 2):
                if rng.random() < 0.5:
                    img, tr = np.flip(img, ax), np.flip(tr, ax)
            xp, _, tp = VesSynth.prepare(np.ascontiguousarray(img), sp, None, np.ascontiguousarray(tr))
            x = cc.QuantileTransform()(torch.from_numpy(xp)[None].to(device))[None]
            y = torch.from_numpy(tp.astype(np.float32))[None, None].to(device)
            p = net(x).clamp(1e-6, 1 - 1e-6)
            dice = 1 - (2 * (p * y).sum() + 1) / (p.sum() + y.sum() + 1)
            loss = (dice + torch.nn.functional.binary_cross_entropy(p, y)) / accum
            loss.backward()
            tot += float(loss)
        opt.step()
        step += 1
        if step % 50 == 0:
            log(f"step {step}: loss {tot:.4f}")
        if step % val_every == 0 or step == steps:
            net.eval()
            v = synth_eval(m, "val", n_val, thresholds=(0.5,), cache=cache, only_cached=True, log=lambda *_: None)["0.5"]
            net.train()
            history.append(dict(step=step, cldice=v["cldice"], dice=v["dice"], skeleton_recall=v["skeleton_recall"],
                                val_volumes=v["volumes"]))
            log(f"val step {step}: clDice {v['cldice']:.3f} Dice {v['dice']:.3f} skel recall {v['skeleton_recall']:.3f}")
            if v["cldice"] > best:
                best = v["cldice"]
                torch.save({"model_state_dict": net.state_dict(), "step": step}, best_p + ".tmp")
                os.replace(best_p + ".tmp", best_p)
            torch.save({"model_state_dict": net.state_dict(), "opt": opt.state_dict(), "step": step, "best": best,
                        "history": history}, last + ".tmp")
            os.replace(last + ".tmp", last)
            with open(hist_p, "w") as f:
                json.dump(dict(history=history, best_cldice=best, display=display, init=os.path.basename(init_weights),
                               n_train=len(files), steps=steps, lr=lr, accum=accum), f, indent=1)
    return history


def real_eval(model, thr=0.3, max_views=0, log=print):
    """Consistency across display settings on held-out 000108 LEC views (no truth): Dice and clDice of each setting's
    mask against the same model's mask on the unchanged view; plus the rule-vs-model agreement (consistency only)."""
    from collections import defaultdict

    from . import robust as R
    acc = defaultdict(list)
    rule_agree = []
    for vi, (r, img, sp) in enumerate(lec_views("heldout", max_views)):
        valid = img > 0
        if valid.sum() < 1000:
            continue
        ref = model.predict(img, sp, valid) > thr
        rule_agree.append(vessel_metrics(ref.astype(np.float32), vessel_rule(img, sp, valid), valid))
        for fam, name, win, gam in R.SETTINGS:
            if name == "identity":
                continue
            x = R.apply_setting(img, win, gam)
            p = model.predict(x, sp, valid)
            acc[(fam, name)].append(vessel_metrics(p, ref, valid, thr))
        log(f"real LEC view {vi + 1}")
    settings = {name: dict(family=fam, **{k: v for k, v in summarize_metrics(ms, source="model",
                                                                               unit="view").items() if k != "voxel"})
                for (fam, name), ms in acc.items()}
    fams = defaultdict(list)
    for name, d in settings.items():
        fams[d["family"]].append(d["cldice"])
    return dict(kind="consistency_not_accuracy", views=len(rule_agree), settings=settings,
                mean_cldice=float(np.mean([d["cldice"] for d in settings.values()])) if settings else None,
                mean_dice=float(np.mean([d["dice"] for d in settings.values()])) if settings else None,
                by_family={f: float(np.mean(v)) for f, v in fams.items()},
                rule_vs_model={k: v for k, v in summarize_metrics(rule_agree, source="program", unit="view").items()
                               if k != "voxel"})


def export_onnx(model, path, shape=(32, 192, 128)):
    """ONNX feasibility (not a release): the network alone (QuantileTransform and resampling stay outside), dynamic
    spatial axes, opset 17. Returns size, parameter count and PyTorch / onnxruntime CPU times for one ``shape``
    input."""
    import torch
    net = model.net.float().cpu().eval()
    x = torch.rand(1, 1, *shape)
    t0 = time.time()
    with torch.no_grad():
        net(x)
    t_torch = time.time() - t0
    torch.onnx.export(net, x, path, input_names=["x"], output_names=["p"], opset_version=17, dynamo=False,
                      dynamic_axes={"x": {2: "d", 3: "h", 4: "w"}, "p": {2: "d", 3: "h", 4: "w"}})
    rep = dict(path=os.path.basename(path), bytes=os.path.getsize(path), n_params=model.n_params, shape=list(shape),
               torch_cpu_s=round(t_torch, 3))
    try:
        import onnxruntime as ort
        sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        sess.run(None, {"x": x.numpy()})
        t0 = time.time()
        out = sess.run(None, {"x": x.numpy()})[0]
        rep["ort_cpu_s"] = round(time.time() - t0, 3)
        with torch.no_grad():
            rep["max_abs_diff"] = float(np.abs(out - net(x).numpy()).max())
    except ImportError:
        rep["ort_cpu_s"] = None
    return rep


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.synth.vessels", description=__doc__.split("\n\n")[0])
    ap.add_argument("step", choices=["measure", "synth-eval", "real-eval", "bank", "finetune", "export"])
    ap.add_argument("--out", required=True)
    ap.add_argument("--weights")
    ap.add_argument("--json")
    ap.add_argument("--set", default="test", choices=sorted(SEEDS))
    ap.add_argument("--n", type=int, default=60)
    ap.add_argument("--max-views", type=int, default=0)
    ap.add_argument("--name", default="model")
    ap.add_argument("--model", action="append", default=[], help="NAME=WEIGHTS,JSON[,dark] or NAME=rule (several)")
    ap.add_argument("--thr", type=float, default=0.3, help="real-eval threshold (the synthetic tables' choice)")
    ap.add_argument("--cache", default="", help="npz cache of synthetic volumes")
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--steps", type=int, default=4000)
    ap.add_argument("--n-train", type=int, default=1200)
    ap.add_argument("--display", default="default")
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)
    if a.step == "bank":
        make_bank(a.cache, a.set, a.start, a.n, a.workers)
        return
    if a.step == "finetune":
        finetune(a.weights, a.json, a.cache, a.out, a.steps, a.n_train, display=a.display)
        return
    import torch
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    model = VesSynth(a.weights, a.json, dev) if a.weights else None
    if a.step == "export":
        rep = export_onnx(model, os.path.join(a.out, f"{a.name}.onnx"))
        with open(os.path.join(a.out, f"onnx-{a.name}.json"), "w") as f:
            json.dump(rep, f, indent=1)
        print(json.dumps(rep))
    elif a.step == "measure":
        measure(a.out, a.max_views, model, cache=a.cache or None)
    else:
        specs = [m.split("=", 1) for m in a.model] or [(a.name, f"{a.weights},{a.json}")]
        for name, paths in specs:
            path = os.path.join(a.out, f"synth-{a.set}-{name}.json" if a.step == "synth-eval" else f"real-{name}.json")
            if os.path.exists(path):                    # restart-safe
                continue
            if paths == "rule":
                w, mdl = "rule", Rule()
            else:
                w, j, *pol = paths.split(",")
                mdl = VesSynth(w, j, dev, pol[0] if pol else "bright")
            if a.step == "synth-eval":
                rep = synth_eval(mdl, a.set, a.n, cache=a.cache or None)
            else:
                rep = real_eval(mdl, thr=a.thr, max_views=a.max_views)
            with open(path + ".tmp", "w") as f:
                json.dump(dict(rep, n_params=mdl.n_params, weights=os.path.basename(w),
                               polarity=getattr(mdl, "polarity", None), threshold=a.thr if a.step == "real-eval"
                               else None), f, indent=1)
            os.replace(path + ".tmp", path)
            del mdl
            if torch.cuda.is_available():
                torch.cuda.empty_cache()


if __name__ == "__main__":
    main()
