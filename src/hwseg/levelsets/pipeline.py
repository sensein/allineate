"""The issue #188 level-set pipeline: normalize -> features -> region-based evolution, and its validation.

Per view (``run_view``):

1. ``normalize.normalize``: seam and tile steps, slow bias field, edge falloff, robust z-score; no-data voxels masked.
2. ``features.features`` and ``features.stack``: normalized intensity at several scales, nuclear density (levels
   2-4), local variance, structure-tensor coherence and orientation, in micrometers converted per level.
3. ``regions.pial_wm``: Chan-Vese tissue level set from the tissue mask, vector-valued Chan-Vese in the tissue on
   the feature stack with an edge band kept out of class decisions and nested inside the tissue; optional geodesic
   active contour; white matter named by a declared stain rule or not at all.

``old_view`` is the #172 / #187 pipeline for comparison: the bank's tissue rule (Otsu of smoothed raw log counts)
as the tissue probability, then ``bench.view_pipeline`` (gray/white = a logistic around the in-tissue Otsu split of
the 300 um-smoothed raw intensity, lightly evolved, nested).

``stage_boundaries`` gives one in-tissue class boundary per stage (raw, normalized, features, evolved) so the
contour shares that follow the tissue edge or a strip seam (``contour_shares``) can be compared stage by stage.

Validation on known truth (``phantom_eval``): the artifact phantoms of ``phantom.artifact_phantom`` (seams, bias,
edge falloff, a tile block, missing data), old against new, with per-class numbers. ``ab_check``: the annotator's
call on YO views a and b (both A and B are cortex; no class boundary at B other than the tissue edge).

Deterministic: no random numbers outside the seeded phantoms."""
from __future__ import annotations

import time

import numpy as np

from . import core as L
from . import features as FE
from . import normalize as N
from . import regions as R

CLASS_NAMES = ["background", "gray_matter", "white_matter"]


def run_view(l, spacing, stain="YO", seam_rows=None, valid=None, norm=None, feats=None, evolve=None,
             stack_names=FE.DEFAULT_STACK, skip_normalize=False):
    """Stages 1-3 on one view of log counts. ``norm`` / ``evolve``: keyword overrides of ``normalize.DEFAULTS`` /
    ``regions.DEFAULTS``; ``skip_normalize``: ablation (robust z-score of the raw log counts in the tissue mask, no
    step, bias or edge correction). Returns dict(norm, feats, feature_record, stack_names, result, seconds)."""
    sp = np.asarray(spacing, np.float64)
    t0 = time.time()
    if skip_normalize:
        x = np.asarray(l, np.float64)
        v = N.valid_mask(x) if valid is None else np.asarray(valid, bool)
        t = N.tissue_mask(np.where(v, x, np.nan), sp, v)
        m, s = N.robust_stats(x[t]) if t.any() else (0.0, 1.0)
        nz = dict(valid=v, tissue=t, z=np.where(v, (x - m) / max(s, 1e-6), np.nan), record=dict(skipped=True))
    else:
        nz = N.normalize(l, sp, seam_rows=seam_rows, valid=valid, **(norm or {}))
    t1 = time.time()
    ev = dict(R.DEFAULTS, **(evolve or {}))
    band_um = max(float(ev["band_um"]), float(ev["band_min_vox"]) * float(max(sp[1:])))
    dist = nz.get("edge_dist")
    if dist is None:
        dist = N.edge_distance(nz["tissue"], nz["valid"], sp)
    band = nz["tissue"] & (dist <= band_um)
    fs, frec = FE.features(nz["z"], nz["tissue"], sp, exclude=band)
    frec["excluded_band_um"] = band_um
    F, names = FE.stack(fs, nz["tissue"], stack_names)
    t2 = time.time()
    zs = next((fs[k] for k in ("intensity_s150", "intensity_s50", "intensity_s400") if k in fs), None)
    res = R.pial_wm(nz["z"], nz["valid"], nz["tissue"], F, sp, stain=stain, coherence=fs.get("coherence"),
                    naming_intensity=zs, **(evolve or {}))
    t3 = time.time()
    return dict(norm=nz, feats=fs, feature_record=frec, stack_names=names, F=F, result=res,
                seconds=dict(normalize=round(t1 - t0, 2), features=round(t2 - t1, 2), evolve=round(t3 - t2, 2)))


def old_view(l, spacing):
    """The #172 / #187 pipeline (see the module docstring). Returns dict(phi_pial, phi_wm, labels, tissue)."""
    from . import bench as B
    from . import contrast as C
    sp = np.asarray(spacing, np.float64)
    x = np.asarray(l, np.float64)
    v = N.valid_mask(x)
    t = C.tissue_mask(np.where(v, x, 0.0), sp)
    res = B.view_pipeline(np.where(v, x, 0.0), sp, t.astype(np.float64), observed=None, external=False)
    tis = res["phi_pial"] < 0
    wm = np.isfinite(res["phi_wm"]) & (res["phi_wm"] < 0)
    lab = np.zeros(x.shape, np.int8)
    lab[tis & v] = 1
    lab[wm & tis & v] = 2
    return dict(phi_pial=res["phi_pial"], phi_wm=res["phi_wm"], labels=lab, tissue=t)


# ------------------------------------------------------------------------------------------ stage boundaries


def _two_means(F, mask, iters=20):
    """Two-class k-means (deterministic: initialized at the split of the first channel at its median) on the
    feature vectors in ``mask``; returns the mask of the class with the lower first-channel mean."""
    X = F[:, mask].T
    if X.shape[0] < 4:
        return np.zeros(mask.shape, bool)
    lab = X[:, 0] <= np.median(X[:, 0])
    for _ in range(iters):
        c0, c1 = X[lab].mean(0) if lab.any() else X.mean(0), X[~lab].mean(0) if (~lab).any() else X.mean(0)
        new = ((X - c0) ** 2).sum(1) <= ((X - c1) ** 2).sum(1)
        if np.array_equal(new, lab):
            break
        lab = new
    if lab.any() and (~lab).any() and X[lab, 0].mean() > X[~lab, 0].mean():
        lab = ~lab
    out = np.zeros(mask.shape, bool)
    out[mask] = lab
    return out


def stage_boundaries(l, spacing, run, old=None):
    """{stage: (phi_tissue, phi_class)}: the tissue level set and one in-tissue class boundary per stage. raw: the
    old pipeline (``old_view``: in-tissue Otsu of the 300 um-smoothed raw log counts, evolved); normalized: in-tissue
    Otsu of the 150 um-smoothed normalized intensity (dim side inside); features: two-class k-means on the feature
    stack (no evolution, no edge band); evolved: the Chan-Vese in-tissue level set of ``regions.pial_wm`` (edge band,
    nesting)."""
    from .. import snapshot as S
    sp = np.asarray(spacing, np.float64)
    old = old or old_view(l, sp)
    nz, res = run["norm"], run["result"]
    t = nz["tissue"]
    out = {"raw": (old["phi_pial"], old["phi_wm"])}
    zs = run["feats"].get("intensity_s150", run["feats"]["intensity"])
    phit = L.signed_distance(t, sp)
    if t.sum() > 16:
        g = zs[t & np.isfinite(zs)]
        dim = t & np.isfinite(zs) & (zs < S.otsu(g))
        out["normalized"] = (phit, L.signed_distance(dim, sp))
        out["features"] = (phit, L.signed_distance(_two_means(run["F"], t), sp))
    out["evolved"] = (res["phi_pial"], res["phi_in"])
    return out


def block_parallel(phi, spacing, run_vox=8, angle_deg=5.0):
    """Share of a level set's in-plane contour (edge voxels) on straight axis-aligned runs: the contour normal
    within ``angle_deg`` of the y or x axis along at least ``run_vox`` consecutive edge voxels. Rectangular blocks
    (tiles with their own gain) and full-width steps produce such runs; curved tissue boundaries rarely do."""
    sp = np.asarray(spacing, np.float64)
    if phi is None or not np.isfinite(phi).all():
        return None
    m = phi < 0
    e = np.zeros(m.shape, bool)
    for ax in (1, 2):
        d = np.diff(m, axis=ax)
        lo = [slice(None)] * 3
        hi = [slice(None)] * 3
        lo[ax], hi[ax] = slice(0, -1), slice(1, None)
        e[tuple(lo)] |= d
        e[tuple(hi)] |= d
    if not e.any():
        return None
    gy, gx = np.gradient(phi, sp[1], sp[2], axis=(1, 2))
    g = np.sqrt(gy * gy + gx * gx) + 1e-12
    cos = np.cos(np.deg2rad(angle_deg))
    from scipy import ndimage as ndi
    hits = np.zeros(m.shape, bool)
    for comp, ax in ((np.abs(gy) / g >= cos, 2), (np.abs(gx) / g >= cos, 1)):   # y-normal runs extend along x
        cand = e & comp
        st = np.zeros((3, 3, 3), bool)
        if ax == 2:
            st[1, 1, :] = True
        else:
            st[1, :, 1] = True
        lab, n = ndi.label(cand, structure=st)
        if n:
            size = np.bincount(lab.ravel())
            size[0] = 0
            hits |= (size >= run_vox)[lab]
    return float(hits[e].mean())


def contour_shares(phi, phi_tissue, seams, spacing):
    """Edge-parallel, seam-parallel (with chance) and block-parallel shares of one level set's contour
    (``contrast_figs.contour_classes`` and ``block_parallel``)."""
    from .contrast_figs import contour_classes
    if phi is None or not np.isfinite(phi).all() or not np.isfinite(phi_tissue).all():
        return dict(voxels=0, seam_parallel=None, seam_chance=None, edge_parallel=None, block_parallel=None)
    c = contour_classes([phi], phi_tissue, list(seams or []), spacing)[0]
    if seams is None:                                          # stitch geometry unknown: no seam numbers
        c.update(seam_parallel=None, seam_chance=None, both=None)
    c["block_parallel"] = block_parallel(phi, spacing)
    return c


# ---------------------------------------------------------------------------------------------- validation


def _labels_new(run):
    res = run["result"]
    v = run["norm"]["valid"]
    lab = np.zeros(v.shape, np.int8)
    tis = (res["phi_pial"] < 0) & v
    lab[tis] = 1
    if np.isfinite(res["phi_wm"]).all():
        lab[tis & (res["phi_wm"] < 0)] = 2
    return lab


def score_labels(truth, pred, sd_pial, sd_wm, phi_wm, spacing, rim_um=500.0):
    """Per-class report against phantom truth (``evaluate.protocol.classification``, source synthetic) over voxels
    with data, plus: the white-matter boundary's symmetric distance to the true one (um), and the share of the true
    gray-matter rim (within ``rim_um`` of the pial surface) called white matter (the edge artifact)."""
    from ..evaluate import protocol as P
    from .contrast import boundary_distance_stats
    ok = truth >= 0
    rep = P.classification(truth[ok], pred[ok], names=CLASS_NAMES, source="synthetic")
    r = rep["report"]
    out = dict(kind=rep["kind"], balanced_accuracy=r.get("balanced_accuracy"), mcc=r.get("mcc"),
               macro_f1=r.get("macro_f1"), per_class={k: {m: r["per_class"][k].get(m) for m in
                                                          ("precision", "recall", "f1", "support")}
                                                      for k in CLASS_NAMES},
               confusion=r.get("confusion"), summary_withheld=rep["summary_withheld"])
    rim = ok & (sd_pial < 0) & (sd_pial > -rim_um) & (truth == 1)
    out["rim_called_wm"] = float((pred[rim] == 2).mean()) if rim.any() else None
    if phi_wm is not None and np.isfinite(phi_wm).all() and (phi_wm < 0).any():
        bd = boundary_distance_stats(phi_wm, sd_wm, spacing)
        out["wm_boundary_um"] = dict(mean=bd["mean"], p95=bd["p95"])
    else:
        out["wm_boundary_um"] = None
    return out


VARIANTS = {
    "old (#172/#187)": None,
    "new, no normalization": dict(skip_normalize=True),
    "new, intensity only": dict(stack_names=("intensity_s150",)),
    "new (Chan-Vese)": dict(),
    "new (Chan-Vese + GAC)": dict(evolve=dict(method="gac")),
}


def phantom_eval(seeds=(1, 2, 3), artifact_sets=None, variants=None):
    """Old against new on the artifact phantoms (known truth). ``artifact_sets``: {name: artifacts} (default: none,
    each artifact alone, all). Each phantom is scored per variant (``VARIANTS``) with ``score_labels``; the record
    keeps every seed's numbers. Parameters were set on seed 0; the default reports seeds 1-3."""
    from . import phantom as PH
    sets = artifact_sets or {"clean": (), **{a: (a,) for a in PH.ARTIFACTS}, "all": PH.ARTIFACTS}
    variants = variants or VARIANTS
    rows = []
    for name, arts in sets.items():
        for seed in seeds:
            ph = PH.artifact_phantom(seed=seed, artifacts=arts)
            sp = np.asarray(ph["spacing"])
            for vname, kw in variants.items():
                t0 = time.time()
                if kw is None:
                    o = old_view(ph["l"], sp)
                    pred, phi_wm = o["labels"], o["phi_wm"]
                    phi_t, phi_c = o["phi_pial"], o["phi_wm"]
                    extra = {}
                else:
                    run = run_view(ph["l"], sp, "YO", seam_rows=ph["seam_rows"] or None, **kw)
                    pred, phi_wm = _labels_new(run), run["result"]["phi_wm"]
                    phi_t, phi_c = run["result"]["phi_pial"], run["result"]["phi_in"]
                    extra = dict(white_matter_named=run["result"]["record"].get("white_matter"),
                                 stack=run["stack_names"])
                sc = score_labels(ph["labels"], pred, ph["sd_pial"], ph["sd_wm"], phi_wm, sp)
                sc["contour"] = contour_shares(phi_c, phi_t, ph["seam_rows"], sp)
                rows.append(dict(artifacts=name, seed=seed, variant=vname, seconds=round(time.time() - t0, 1),
                                 **extra, **sc))
    return dict(issue=188, kind="accuracy", truth="synthetic (phantom.artifact_phantom)", seeds=list(seeds),
                variants=list(variants), rows=rows)


def summarize_phantom(rec):
    """Mean over seeds per (artifact set, variant) of balanced accuracy, MCC, per-class recall and F1, rim called
    white matter, white-matter boundary distance, and edge-parallel share of the in-tissue contour."""
    from collections import defaultdict
    g = defaultdict(list)
    for r in rec["rows"]:
        g[(r["artifacts"], r["variant"])].append(r)
    out = []

    def mean(xs):
        xs = [x for x in xs if x is not None]
        return float(np.mean(xs)) if xs else None
    for (a, v), rs in g.items():
        out.append(dict(
            artifacts=a, variant=v, seeds=len(rs),
            balanced_accuracy=mean([r["balanced_accuracy"] for r in rs]), mcc=mean([r["mcc"] for r in rs]),
            recall={k: mean([r["per_class"][k]["recall"] for r in rs]) for k in CLASS_NAMES},
            f1={k: mean([r["per_class"][k]["f1"] for r in rs]) for k in CLASS_NAMES},
            rim_called_wm=mean([r["rim_called_wm"] for r in rs]),
            wm_boundary_um=mean([(r["wm_boundary_um"] or {}).get("mean") for r in rs]),
            wm_found=sum(r["wm_boundary_um"] is not None for r in rs),
            edge_parallel=mean([r["contour"]["edge_parallel"] for r in rs]),
            seam_parallel=mean([r["contour"]["seam_parallel"] for r in rs])))
    return out


# ------------------------------------------------------------------------------------------------ YO A/B check

def ab_check(run, ab, plane=8, near_vox=2.0):
    """The annotator's call on a YO view: A (deep) and B (at the tissue boundary) are both cortex. Per point: the
    label (background, tissue, inner phase, white matter), whether it is in the edge band, its distance to the
    tissue boundary and to the in-tissue boundary (um, plane ``plane``); pass when neither point is white matter and
    no in-tissue class boundary lies within ``near_vox`` voxels of B (the tissue edge is the only boundary there)."""
    res = run["result"]
    out = {}
    wm_named = res["record"].get("white_matter") == "white_matter"
    for key in ("A", "B"):
        r, c = ab[key]
        p = (plane, int(r), int(c))
        tis = bool(res["phi_pial"][p] < 0)
        inner = bool(np.isfinite(res["phi_in"][p]) and res["phi_in"][p] < 0)
        call = "outside" if not tis else ("white_matter" if (inner and wm_named) else
                                          "tissue (inner phase, not named)" if inner else "cortex")
        out[key] = dict(call=call, in_band=bool(res["band"][p]), phi_tissue_um=float(res["phi_pial"][p]),
                        phi_inner_um=float(res["phi_in"][p]) if np.isfinite(res["phi_in"][p]) else None)
    return out


def ab_verdict(rec, spacing, near_vox=2.0):
    """Pass / fail of an ``ab_check`` record: both points not white matter (A cortex, B cortex or outside at the
    edge) and B's distance to the in-tissue boundary more than ``near_vox`` voxels (or no in-tissue boundary)."""
    vox = float(max(np.asarray(spacing)[1:]))
    a, b = rec["A"], rec["B"]
    no_wm = a["call"] != "white_matter" and b["call"] != "white_matter"
    a_cortex = a["call"] in ("cortex", "tissue (inner phase, not named)")
    b_clear = b["phi_inner_um"] is None or abs(b["phi_inner_um"]) > near_vox * vox
    return dict(passed=bool(no_wm and a_cortex and b_clear), no_white_matter=bool(no_wm), a_cortex=bool(a_cortex),
                no_class_boundary_at_b=bool(b_clear))
