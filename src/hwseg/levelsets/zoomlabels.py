"""Zoom-aware training labels for the 3-D U-Net (issue #209, stage 1): tissue, gray matter, white matter and depth
bands, with per-zoom class availability, ignore masks and provenance. No training here.

Three steps per view group (one bank centre, cropped at every pyramid level):

1. **Cell density** (``density``): bright blobs are detected on a fine pyramid level over the whole coarse view
   (default bank level 1, about 5 x 7 um, every 4th plane) and turned into maps (cells and large cells per mm^2, the
   large fraction, the mean log diameter), then block-averaged onto the coarse grid. So the same channel is there at
   the coarse zooms, where nuclei are not resolved, and at the fine zooms, where they are.
2. **Coarse labels** (``coarse_labels``, about 20-160 um/px): the #202 level-set pipeline (normalization, features,
   tissue level set, edge band) with the density channels added to the feature stack (``STACK``); the white-matter
   candidate is the lowest-density phase of a four-phase Chan-Vese inside the tissue, grown into connected
   low-density tissue (``wm_phase``). It is named white matter when its large-cell density is lower than the
   rest's by at least ``MIN_EFFECT`` pooled robust standard deviations (``name_by_density``): white matter has few
   neuron-sized cells whatever the stain makes bright. The #202 per-stain intensity sign is computed as well and
   reported as a consistency check (``intensity_check``); it decides nothing.
3. **Depth bands** (``depth_bands``, about 1-20 um/px): the depth of each gray-matter voxel between the pial
   surface (in-plane distance to the tissue edge on the fine grid) and the white-matter surface (upsampled from the
   coarse level set), normalized to 0-1; the profile of log cell density, large fraction and mean log diameter
   along that depth is cut into bands at its change points (``density.segment_profile``). These are **depth
   bands**, numbered from the pial surface; they are not layers I-VI and carry no layer names.

Labels per view (``view_labels``) at any pyramid level inside the context:

* ``region``: 0 background, 1 tissue whose class is not decided (the edge band, or a view where no white matter is
  named), 2 gray matter, 3 white matter;
* ``depth``: 0 none, 1..K depth band;
* ``ignore_tissue`` / ``ignore_region`` / ``ignore_depth``: voxels without data, outside the context, and, for a
  view finer than the grid a label was made on, within one context voxel of that label's boundary (the boundary is
  not known more finely than that); ``ignore_region`` adds the edge band and undecided tissue; ``ignore_depth``
  everything that is not decided gray matter;
* ``available``: per class, whether the zoom can show it. Tissue, gray and white matter at every zoom where white
  matter is named (otherwise gray/white is masked, not counted as background); depth bands only at in-plane pixels
  of at most ``FINE_MAX_UM`` (geometric mean of the in-plane sides) and only where white matter is named.

``provenance`` records the pipeline version, every parameter and the input revision (DANDI zarr ids and their
checksums when the archive answers). Deterministic: no random numbers outside the phantoms."""
from __future__ import annotations

import time

import numpy as np
from scipy import ndimage as ndi

from . import core as L
from . import density as D
from . import features as FE
from . import normalize as N
from . import regions as R

VERSION = "zoomlabels-2 (#209 stage 1: split-sample naming test, gray / white unavailable by default, LEC tissue only)"
REGION_NAMES = ("background", "tissue", "gray_matter", "white_matter")
STACK = ("intensity_s150", "cell_density", "large_density")
DENSITY_CHANNELS = ("cell_density", "large_density", "large_fraction", "log_diameter")
NAMING = "large_density"
MIN_DEPTH_RATIO = 1.0                # the naming candidate must lie at least as deep as the rest (median edge distance)
DEEPEST_Q = 0.9                      # ... and hold at least MIN_DEEPEST_FRACTION of the deepest decile of the deep
MIN_DEEPEST_FRACTION = 0.5           # tissue: white matter has no denser tissue beneath it (a sparse deep lamina has)
# Whether a passed naming test is trusted enough to make gray / white (and depth bands) training targets. False:
# the split-sample test has no false positives on homogeneous no-white-matter phantoms but names a deep, sparse
# lamina as white matter on laminar ones (ZOOM-LABELS.md), and it is not validated on real tissue. Until it is,
# every view marks gray / white and depth bands unavailable and ignores all tissue in the region head.
NAMING_VALIDATED = False
MIN_LOG_DROP = float(np.log(2.0))    # ... and its large-cell density (test half) at most half the rest's: an assumed
                                     # floor (white matter holds few neurons), not measured on this data
MIN_EFFECT = 0.5                    # the #202 threshold, declared before any #209 result and not changed after
CELL_STAINS = ("YO", "NN")    # cell / nuclear stains: the only stains a cell-density channel is made from. LEC is a
                              # vasculature stain: its puncta are vessels, not cells, so it gets tissue labels only
COARSE_UM = (20.0, 160.0)
FINE_MAX_UM = 20.0
COARSE_SMOOTH_UM = 250.0
MIN_COMPONENT_MM2 = 0.5
PROFILE = dict(bins=40, k_max=8, min_len=3, min_area_rel=0.25, z_min=4.0)
# smallest change between neighbouring bands that counts, per profile feature (raw units): 15 % in cell density,
# 0.075 in large fraction, 5 % in mean diameter, 0.1 log in intensity (the intensity-only variant); declared from the
# size of laminar differences, half the phantom generator's minimum band contrast
EFFECT_FLOOR = dict(log_density=0.15, large_fraction=0.075, mean_log_diameter=0.05, intensity=0.1)
FINE_LEVEL = 1
PLANE_STEP = 4


def pixel_um(spacing):
    """In-plane pixel size: geometric mean of the y and x spacing (the FOV labels' convention)."""
    sp = np.asarray(spacing, np.float64)
    return float(np.sqrt(sp[1] * sp[2]))


def _log_density(maps):
    """Densities as log(1 + per mm^2); fraction and diameter unchanged."""
    out = {}
    for k, v in maps.items():
        out[k] = np.log1p(np.maximum(v, 0.0)) if k in ("cell_density", "large_density") else v
    return out


# -------------------------------------------------------------------------------------------- coarse labels

def name_by_density(x, inner, outer, min_effect=MIN_EFFECT):
    """Whether the inner phase is white matter: its median of ``x`` (log large-cell density) is lower than the outer
    phase's by at least ``min_effect`` pooled robust standard deviations. Returns (call, record); call is
    "white_matter" or None."""
    xi, xo = x[inner & np.isfinite(x)], x[outer & np.isfinite(x)]
    if xi.size < 16 or xo.size < 16:
        return None, dict(reason="a phase has fewer than 16 voxels with a density", inner=int(xi.size),
                          outer=int(xo.size))
    (mi, si), (mo, so) = N.robust_stats(xi), N.robust_stats(xo)
    pooled = max(np.sqrt(0.5 * (si * si + so * so)), 1e-6)
    eff = float((mi - mo) / pooled)
    ok = eff <= -min_effect
    return ("white_matter" if ok else None), dict(channel=NAMING, inner_median=mi, outer_median=mo, effect=eff,
                                                  min_effect=min_effect, rule=f"inner lower by >= {min_effect}")


def intensity_check(naming_record, call):
    """The #202 per-stain intensity sign as a consistency check: what the stain rule would call, and whether it
    agrees with the density call. Not used to decide anything."""
    rec = dict(naming_record or {})
    eff = rec.get("effect")
    rule = rec.get("rule")
    if eff is None or rule is None:
        return dict(rule=None, effect=eff, rule_names_wm=None, agrees=None, reason=rec.get("reason"))
    m = float(rec.get("min_effect", MIN_EFFECT))
    fires = (eff >= m) if "brighter" in rule else (eff <= -m)
    return dict(rule=rule, effect=float(eff), inner_brighter=bool(eff > 0), rule_names_wm=bool(fires),
                agrees=bool(fires == (call == "white_matter")))


def wm_phase(F, x, res, valid, spacing, mu=0.3, iters=300, min_fraction=0.01):
    """The white-matter candidate inside the tissue: four-phase vector Chan-Vese (two level sets, Vese and Chan
    2002) on the feature stack ``F`` over the tissue deeper than the edge band, both level sets floored out of the
    band (``regions.pial_wm``'s floor); the candidate is the phase with the lowest median of ``x`` (log large-cell
    density) among phases holding at least ``min_fraction`` of that tissue, grown into connected deep tissue below the
midpoint of its median and the rest's, then cleaned (``clean_mask``). Two phases are not enough: a cell-sparse
    superficial band and white matter both have few large cells, and a two-phase split can put them together
    against the dense deep bands. Level set 1 starts as an inward copy of the tissue boundary (as in #202), level
    set 2 at the voxels below the median of ``x``. Returns (candidate mask, its level set nested ``band_um`` inside
    the tissue (um), record)."""
    sp = np.asarray(spacing, np.float64)
    v = np.asarray(valid, bool)
    phi_p = res["phi_pial"]
    tis = (phi_p < 0) & v
    band = res["band"]
    deep = tis & ~band
    band_um = float(res["record"]["band_um"])
    dist = res["edge_dist"]
    floor = np.where(tis, band_um - dist, band_um + np.maximum(phi_p, 0.0))
    floor = np.where(np.isfinite(floor), floor, -1e6)
    vox = float(max(sp[1:]))
    fd = dist[deep & np.isfinite(dist)]
    d0 = float(R.DEFAULTS["init_depth_um"])
    d0 = min(d0, 0.5 * float(fd.max())) if fd.size else d0
    d0 = max(d0, band_um + vox)
    dd = np.where(np.isfinite(dist), dist, fd.max() if fd.size else 1e6)
    init1 = np.where(tis, d0 - dd, d0 + np.maximum(phi_p, 0))
    xx = np.where(np.isfinite(x), x, np.nan)
    med = float(np.nanmedian(xx[deep])) if deep.any() else 0.0
    seed = deep & (np.nan_to_num(xx, nan=med) < med)
    init2 = L.signed_distance(seed, sp) if seed.any() and (~seed).any() else init1.copy()
    (p1, p2), crec = R.chan_vese(F, [init1, init2], sp, weight=deep.astype(float), domain=deep, mu=mu, iters=iters,
                                 floors=[floor, floor])
    phases = {}
    for a in (0, 1):
        for b in (0, 1):
            m = deep & ((p1 < 0) == bool(a)) & ((p2 < 0) == bool(b))
            if m.sum() >= max(16, min_fraction * deep.sum()):
                phases[f"{a}{b}"] = (m, float(np.nanmedian(xx[m])))
    rec = dict(chan_vese=crec, phases={k: dict(fraction=float(m.sum() / max(deep.sum(), 1)), median=md)
                                       for k, (m, md) in phases.items()})
    if not phases:
        return np.zeros(tis.shape, bool), np.full(tis.shape, np.inf), dict(rec, reason="no phase")
    key = min(phases, key=lambda k: phases[k][1])
    seed_m = phases[key][0]
    # grow the seed phase into connected deep tissue below the midpoint between its median and the rest's: white
    # matter often spans two of the four phases (a density gradient inside it), while a cell-sparse superficial band
    # is separated from it by the dense deep bands and so is not reached
    rest = deep & ~seed_m & np.isfinite(xx)
    grown = seed_m
    if rest.sum() >= 16:
        thr = 0.5 * (phases[key][1] + float(np.nanmedian(xx[rest])))
        cand = deep & (np.nan_to_num(xx, nan=np.inf) < thr)
        lab, n = ndi.label(cand | seed_m)
        hit = np.unique(lab[seed_m])
        grown = np.isin(lab, hit[hit > 0]) & deep
        rec["grow"] = dict(threshold=thr, added_fraction_of_deep=float((grown & ~seed_m).sum() / max(deep.sum(), 1)))
    wm = clean_mask(grown, deep, sp)
    rec["white_matter_phase"] = key
    rec["cleaned_changed_fraction"] = float((wm != grown)[deep].mean())
    phi = L.signed_distance(wm, sp)
    phi_nest = L.signed_distance(tis | ~v, sp)
    if np.isfinite(phi).all() and np.isfinite(phi_nest).all():
        phi = L.nest(phi_nest, phi, band_um)
    return (phi < 0) & tis, phi, rec


def _density_features(fs, t, fband, sp, dmaps):
    """Log density maps inpainted into the edge band and added to the feature dict ``fs`` (in place)."""
    drec = {}
    for k, x in _log_density(dmaps or {}).items():
        sup = t & ~fband & np.isfinite(x)
        if sup.sum() < 16:
            drec[k] = "fewer than 16 tissue voxels with a value"
            continue
        fs[k] = np.where(t, N.inpaint(x, sup, sp), np.nan)
        drec[k] = dict(tissue_coverage=float(sup.sum() / max((t & ~fband).sum(), 1)))
    return drec


def split_test(x_test, cand, deep, edge_dist, min_effect=MIN_EFFECT, min_depth_ratio=MIN_DEPTH_RATIO,
               deepest_q=DEEPEST_Q, min_deepest_fraction=MIN_DEEPEST_FRACTION, min_log_drop=MIN_LOG_DROP):
    """The white-matter naming test (#209 review). ``cand`` was chosen on one random half of the detected cells
    (``density.split_detections``); ``x_test`` is the log large-cell density of the *other* half, which is
    independent of that choice under a Poisson cell process. Passes when (1) the candidate's median of ``x_test`` is
    lower than the rest of the deep tissue's by >= ``min_effect`` pooled robust SD and (2) the candidate lies deeper
    than the rest (median distance to the tissue edge at least ``min_depth_ratio`` times the rest's) and (3) holds at
    least ``min_deepest_fraction`` of the deepest tissue (edge distance above its ``deepest_q`` quantile) and (4) has
    a median log large-cell density at least ``min_log_drop`` below the rest's (half the density): a
    cell-sparse superficial band, or a sparse lamina with denser cortex beneath it, is real but is not white matter.
    Returns (passed, record)."""
    inner, outer = cand & deep, deep & ~cand
    call, rec = name_by_density(x_test, inner, outer, min_effect)
    di = edge_dist[inner & np.isfinite(edge_dist)]
    do = edge_dist[outer & np.isfinite(edge_dist)]
    ratio = float(np.median(di) / max(np.median(do), 1e-6)) if di.size and do.size else None
    deeper = ratio is not None and ratio >= min_depth_ratio
    de = edge_dist[deep & np.isfinite(edge_dist)]
    if de.size:
        far = deep & np.isfinite(edge_dist) & (edge_dist >= np.quantile(de, deepest_q))
        deepest = float(cand[far].mean()) if far.any() else 0.0
    else:
        deepest = 0.0
    drop = (float(rec["outer_median"] - rec["inner_median"]) if rec.get("inner_median") is not None else None)
    big = drop is not None and drop >= min_log_drop
    passed = bool(call == "white_matter" and deeper and deepest >= min_deepest_fraction and big)
    return passed, dict(test="split-sample (choose on half A of the cells, test on half B) + deeper than the rest",
                        effect=rec.get("effect"), min_effect=min_effect, depth_ratio=ratio,
                        min_depth_ratio=min_depth_ratio, deepest_fraction=deepest,
                        min_deepest_fraction=min_deepest_fraction, log_drop=drop, min_log_drop=min_log_drop,
                        passed=passed, reason=rec.get("reason"))


def coarse_labels(l, spacing, stain, dmaps, seam_rows=None, valid=None, stack_names=STACK, min_effect=MIN_EFFECT,
                  norm=None, evolve=None, split=None):
    """Coarse labels of one view (see the module docstring). ``dmaps``: density maps of all detected cells on this
    grid (``density.to_grid``); ``split``: (maps of cell half A, maps of half B) for the naming test
    (``split_test``). Without ``split``, or on a stain outside ``CELL_STAINS``, nothing is named and gray / white is
    unavailable. The labels themselves come from the segmentation on all cells. Returns a dict with ``labels``
    (``REGION_NAMES``), ``phi_pial``, ``phi_in``, ``phi_wm`` (+inf when not named), ``band``, ``band_um``,
    ``call``, the naming and intensity-check records, the stage outputs and timings."""
    sp = np.asarray(spacing, np.float64)
    t0 = time.time()
    cell = stain in CELL_STAINS
    if not cell:                     # no cell density on a non-cell stain: intensity-only stack, nothing named
        dmaps, split = {}, None
        stack_names = tuple(k for k in stack_names if k not in ("cell_density", "large_density")) or ("intensity_s150",)
    nz = N.normalize(l, sp, seam_rows=seam_rows, valid=valid, **(norm or {}))
    ev = dict(R.DEFAULTS, **(evolve or {}))
    band_um = max(float(ev["band_um"]), float(ev["band_min_vox"]) * float(max(sp[1:])))
    dist = nz.get("edge_dist")
    if dist is None:
        dist = N.edge_distance(nz["tissue"], nz["valid"], sp)
    t = nz["tissue"]
    fband = t & (dist <= band_um)
    fs0, frec = FE.features(nz["z"], t, sp, exclude=fband)
    zs = next((fs0[k] for k in ("intensity_s150", "intensity_s50", "intensity_s400") if k in fs0), None)

    def segment(maps):
        fs = dict(fs0)
        drec = _density_features(fs, t, fband, sp, maps)
        F, names = FE.stack(fs, t, stack_names)
        res = R.pial_wm(nz["z"], nz["valid"], t, F, sp, stain=stain, coherence=fs.get("coherence"),
                        naming_intensity=zs, **(evolve or {}))
        tis_ = (res["phi_pial"] < 0) & nz["valid"]
        deep_ = tis_ & ~res["band"]
        out = dict(fs=fs, F=F, names=names, res=res, tis=tis_, deep=deep_, drec=drec, wm=None)
        if NAMING in fs and deep_.sum() >= 64 and "edge_dist" in res:
            out["wm"], out["phi_wm_c"], out["mrec"] = wm_phase(F, fs[NAMING], res, nz["valid"], sp,
                                                               mu=float(ev["mu_wm"]), iters=int(ev["iters_wm"]))
        return out

    S = segment(dmaps)
    fs, F, res, tis, deep, v = S["fs"], S["F"], S["res"], S["tis"], S["deep"], nz["valid"]
    if S["wm"] is not None:
        inner = S["wm"] & tis
        outer = tis & ~inner
        _, nrec = name_by_density(fs[NAMING], inner & deep, outer & deep, min_effect)
        nrec = dict(same_cells=dict(nrec, note="candidate chosen and tested on the same cells: circular, reported "
                                    "only"), multiphase=S["mrec"])
        for k in ("cell_density", "large_fraction", "log_diameter"):
            if k in fs:
                _, r2 = name_by_density(fs[k], inner & deep, outer & deep, min_effect)
                nrec[f"{k}_effect_same_cells"] = r2.get("effect")
        if split is not None:
            A = segment(split[0])
            xb = _log_density(split[1]).get(NAMING)
            if A["wm"] is not None and xb is not None:
                passed, trec = split_test(xb, A["wm"] & A["tis"], A["deep"], A["res"]["edge_dist"], min_effect)
                trec["half_a_vs_all_candidate_overlap"] = float((A["wm"] & S["wm"]).sum() /
                                                                max((A["wm"] | S["wm"]).sum(), 1))
            else:
                passed, trec = False, dict(passed=False, reason="half A gave no candidate or half B no density")
        else:
            passed, trec = False, dict(passed=False, reason="no cell split given: the naming test was not run")
        nrec.update(trec, validated=passed, effect=trec.get("effect"))
        call = "white_matter" if passed else None
        zn = np.where(v, zs if zs is not None else nz["z"], np.nan)
        _, irec = R.name_classes(zn, inner & deep, outer & deep, fs.get("coherence"), stain, min_effect)
        phi_in = S["phi_wm_c"]
        icheck = intensity_check(irec, call)
    else:
        if not cell:
            reason = (f"{stain} is not a cell / nuclear stain (LEC marks vessels): no cell density, gray / white not "
                      "named")
        elif NAMING not in fs:
            reason = "no density channel"
        elif deep.sum() < 64:
            reason = f"fewer than 64 deep tissue voxels below the edge band ({int(deep.sum())})"
        else:
            reason = "no edge distance from the tissue level set"
        call, nrec = None, dict(reason=reason, validated=False)
        icheck = (dict(rule=None, reason=reason) if not cell else
                  intensity_check(res["record"].get("naming"), None))
        phi_in = res["phi_in"]
        inner = (phi_in < 0) & tis
        outer = tis & ~inner
    band = res["band"]
    lab = np.zeros(np.shape(l), np.uint8)
    lab[tis] = 1
    if call == "white_matter":
        lab[outer & deep] = 2
        lab[inner & deep] = 3
    return dict(labels=lab, phi_pial=res["phi_pial"], phi_in=phi_in,
                phi_wm=phi_in if call == "white_matter" else np.full(np.shape(l), np.inf), band=band, band_um=band_um,
                call=call, naming=nrec, intensity_check=icheck,
                norm=nz, feats=fs, F=F, stack_names=S["names"], feature_record=frec, density_record=S["drec"],
                result=res, seconds=round(time.time() - t0, 2))


# -------------------------------------------------------------------------------------------- resampling

def resample(src, src_spacing, src_origin, dst_shape, dst_spacing, dst_origin, order=0, cval=np.nan):
    """``src`` (z, y, x) sampled at the voxel centres of a destination grid; grids are given by their corner origin
    (um) and spacing, so voxel i covers [origin + i s, origin + (i + 1) s). ``order`` 0 nearest, 1 linear;
    outside ``src``: ``cval``."""
    ss, so = np.asarray(src_spacing, np.float64), np.asarray(src_origin, np.float64)
    ds, do = np.asarray(dst_spacing, np.float64), np.asarray(dst_origin, np.float64)
    ax = [(do[a] + (np.arange(dst_shape[a]) + 0.5) * ds[a] - so[a]) / ss[a] - 0.5 for a in range(3)]
    a = np.asarray(src)
    inside = [(c >= -0.5) & (c <= a.shape[i] - 0.5) for i, c in enumerate(ax)]
    if order == 0:
        idx = [np.clip(np.round(c).astype(int), 0, a.shape[i] - 1) for i, c in enumerate(ax)]
        out = a[np.ix_(*idx)]
    else:
        big = 1e7
        af = np.where(np.isposinf(a), big, np.where(np.isneginf(a), -big, a)).astype(np.float64)
        out = np.empty(tuple(dst_shape))
        for zi, cz in enumerate(ax[0]):                      # plane by plane: bounded memory
            yy, xx = np.meshgrid(ax[1], ax[2], indexing="ij")
            out[zi] = ndi.map_coordinates(af, [np.full(yy.shape, cz), yy, xx], order=order, mode="nearest")
        out = np.where(out >= big * 0.5, np.inf, np.where(out <= -big * 0.5, -np.inf, out))
    ok = inside[0][:, None, None] & inside[1][None, :, None] & inside[2][None, None, :]
    out = np.asarray(out, np.float64 if order else a.dtype).copy()
    if not ok.all():
        if out.dtype.kind == "f":
            out[~ok] = cval
        else:
            out[~ok] = 0 if not np.isfinite(cval) else cval
    return out, ok


# ------------------------------------------------------------------------------------------- depth bands

def depth_field(tissue, valid, phi_wm, spacing):
    """(normalized depth 0 pial - 1 white matter in decided gray matter, NaN elsewhere; distance to the pial surface
    in um). The pial distance is the in-plane distance to a real tissue edge (``normalize.edge_distance``: box faces
    and voxels without data are not edges); the white-matter distance is ``phi_wm`` (um, positive outside)."""
    sp = np.asarray(spacing, np.float64)
    dp = N.edge_distance(tissue, valid, sp)
    dw = np.asarray(phi_wm, np.float64)
    gm = tissue & (dw >= 0) & np.isfinite(dw) & np.isfinite(dp)
    with np.errstate(invalid="ignore", divide="ignore"):
        t = np.where(gm, dp / np.maximum(dp + dw, 1e-9), np.nan)
    return np.clip(t, 0, 1), dp


def reliable_depth(valid, spacing, dp, dw):
    """Voxels whose depth can be trusted: the in-plane distance to a box face or to a voxel without data is larger
    than both the pial distance ``dp`` and the white-matter distance ``dw`` (otherwise the nearest surface point may
    lie outside the view or in missing data, and the depth would be overestimated)."""
    sp = np.asarray(spacing, np.float64)
    v = np.asarray(valid, bool)
    out = np.zeros(v.shape, bool)
    dwa = np.abs(np.where(np.isfinite(dw), dw, np.inf))
    for z in range(v.shape[0]):
        fd = ndi.distance_transform_edt(np.pad(v[z], 1, constant_values=False), sampling=sp[1:])[1:-1, 1:-1]
        out[z] = (fd > dp[z]) & (fd > dwa[z])
    return out


def depth_profile(depth, gm, det, spacing, intensity=None, bins=PROFILE["bins"], min_area_rel=PROFILE["min_area_rel"]):
    """Per depth bin over ``gm`` (bool): area (mm^2), cells, large cells, mean log diameter and the profile rows
    (log density, large fraction, mean log diameter; or the mean ``intensity`` per bin when given: the
    intensity-only variant), standardized over the kept bins (area at least ``min_area_rel`` of the median)."""
    sp = np.asarray(spacing, np.float64)
    edges = np.linspace(0.0, 1.0, int(bins) + 1)
    ok = gm & np.isfinite(depth)
    b = np.clip(np.digitize(depth[ok], edges) - 1, 0, bins - 1)
    area = np.bincount(b, minlength=bins) * sp[1] * sp[2] * 1e-6
    z, y, x, d = (np.asarray(det[k]) for k in ("z", "y", "x", "diameter_um"))
    inb = ok[z, y, x] if z.size else np.zeros(0, bool)
    bb = np.clip(np.digitize(depth[z[inb], y[inb], x[inb]], edges) - 1, 0, bins - 1) if z.size else np.zeros(0, int)
    n = np.bincount(bb, minlength=bins).astype(np.float64)
    nl = np.bincount(bb, weights=(d[inb] >= D.LARGE_UM).astype(np.float64), minlength=bins)
    sd = np.bincount(bb, weights=np.log(d[inb]), minlength=bins)
    keep = area >= min_area_rel * np.median(area[area > 0]) if (area > 0).any() else area > 0
    with np.errstate(invalid="ignore", divide="ignore"):
        if intensity is None:
            P = np.stack([np.log((n + 0.5) / np.maximum(area, 1e-12)), (nl + 0.5) / (n + 1.0),
                          np.where(n > 0, sd / np.maximum(n, 1), np.nan)], 1)
            names = ["log_density", "large_fraction", "mean_log_diameter"]
        else:
            si = np.bincount(b, weights=np.asarray(intensity)[ok], minlength=bins)
            P = (si / np.maximum(np.bincount(b, minlength=bins), 1))[:, None]
            names = ["intensity"]
    keep &= np.isfinite(P).all(1)
    Q = P[keep].copy()
    noise = np.ones(P.shape[1])
    if Q.shape[0] > 2:
        # noise per feature from neighbouring-bin differences (robust: the few band steps are outliers)
        dq = np.diff(Q, axis=0)
        noise = 1.4826 * np.median(np.abs(dq - np.median(dq, 0)), 0) / np.sqrt(2.0)
        noise = np.where(noise > 1e-9, noise, np.maximum(Q.std(0), 1e-9))
        Q = (Q - Q.mean(0)) / noise
    return dict(edges=edges, area_mm2=area, cells=n, large=nl, P=P, names=names, keep=keep, Q=Q, noise=noise)


def merge_segments(P, cuts, names, noise, z_min=PROFILE["z_min"], floors=None):
    """Keep a cut between neighbouring segments of the profile ``P`` (kept bins x features, raw units) only if some
    feature changes across it by at least its ``EFFECT_FLOOR`` and by ``z_min`` standard errors (``noise`` per
    bin, from ``depth_profile``); otherwise merge, the weakest cut first. BIC alone splits a step that falls inside
    a bin, a smooth trend, or noise in a feature that carries no band signal into extra bands."""
    floors = EFFECT_FLOOR if floors is None else floors
    fl = np.array([floors.get(n, 0.0) for n in names])
    cuts = list(cuts)
    while cuts:
        b = [0] + cuts + [P.shape[0]]
        score = []
        for i in range(len(b) - 2):
            A, B = P[b[i]:b[i + 1]], P[b[i + 1]:b[i + 2]]
            d = np.abs(B.mean(0) - A.mean(0))
            se = noise * np.sqrt(1.0 / len(A) + 1.0 / len(B))
            ok = (d >= fl) & (d >= z_min * se)
            score.append(float(np.max(np.where(ok, d / np.maximum(fl, 1e-9), 0.0))))
        j = int(np.argmin(score))
        if score[j] > 0:
            break
        cuts.pop(j)
    return cuts


def bands_from_profile(prof, depth, gm, k=None, k_max=PROFILE["k_max"], min_len=PROFILE["min_len"],
                       z_min=PROFILE["z_min"]):
    """Depth bands from a ``depth_profile`` (change points of the standardized profile; ``k`` fixes the number of
    bands, default BIC, then ``merge_segments``). Returns (band map: 1..K in ``gm``, 0 elsewhere; record with the
    boundaries in normalized depth)."""
    Q, keep, edges = prof["Q"], prof["keep"], prof["edges"]
    if Q.shape[0] < 2 * min_len:
        return np.zeros(np.shape(depth), np.uint8), dict(K=0, boundaries=[], reason="too few depth bins")
    cuts, rec = D.segment_profile(Q, k_max=k_max, min_len=min_len, penalty="bic" if k is None else int(k))
    rec["K_bic"] = rec["K"]
    if k is None and z_min:
        cuts = merge_segments(prof["P"][keep], cuts, prof["names"], prof["noise"], z_min)
        rec["K"] = len(cuts) + 1
    kept = np.nonzero(keep)[0]
    bnd = [float(edges[kept[c]]) for c in cuts]
    return band_map(depth, gm, bnd), dict(rec, boundaries=bnd)


def band_map(depth, gm, boundaries):
    """1 + the number of ``boundaries`` (normalized depth) above each gray-matter voxel's depth; 0 elsewhere."""
    out = np.zeros(np.shape(depth), np.uint8)
    ok = gm & np.isfinite(depth)
    out[ok] = (np.searchsorted(np.asarray(boundaries, np.float64), depth[ok], side="right") + 1).astype(np.uint8)
    return out


def depth_bands(depth, gm, det, spacing, intensity=None, k=None, profile_mask=None, **kw):
    """``depth_profile`` (over ``profile_mask``, default ``gm``) then ``bands_from_profile`` (over ``gm``); returns
    (band map, record with the profile)."""
    prof = depth_profile(depth, gm if profile_mask is None else profile_mask, det, spacing, intensity=intensity)
    bm, rec = bands_from_profile(prof, depth, gm, k=k, **kw)
    rec["profile"] = {k_: (v.tolist() if isinstance(v, np.ndarray) else v) for k_, v in prof.items() if k_ != "Q"}
    return bm, rec


# ---------------------------------------------------------------------------------------- context and views

def clean_mask(mask, domain, spacing, min_mm2=MIN_COMPONENT_MM2):
    """Per plane: holes of ``mask`` inside ``domain`` filled and components of ``mask`` (and of ``domain`` minus
    ``mask``) smaller than ``min_mm2`` square millimeters removed, so a white-matter call is one region with one
    boundary, not speckle."""
    sp = np.asarray(spacing, np.float64)
    px = sp[1] * sp[2] * 1e-6
    m = np.asarray(mask, bool) & np.asarray(domain, bool)
    out = np.zeros(m.shape, bool)
    for z in range(m.shape[0]):
        a = m[z]
        for _ in range(2):                                     # small islands of either class flip
            lab, n = ndi.label(a)
            if n:
                size = np.bincount(lab.ravel()) * px
                size[0] = np.inf
                a = a & (size[lab] >= min_mm2)
            b = np.asarray(domain[z], bool) & ~a
            lab, n = ndi.label(b)
            if n:
                size = np.bincount(lab.ravel()) * px
                size[0] = np.inf
                a = a | (b & (size[lab] < min_mm2))
        out[z] = a & np.asarray(domain[z], bool)
    return out


def plane_sdist(mask, spacing):
    """In-plane signed distance (um, negative inside ``mask``) per plane, by the Euclidean distance transform of
    both sides; +inf / -inf in planes where one side is absent. float32."""
    sp = np.asarray(spacing, np.float64)
    m = np.asarray(mask, bool)
    out = np.empty(m.shape, np.float32)
    for z in range(m.shape[0]):
        if m[z].all():
            out[z] = -np.inf
        elif not m[z].any():
            out[z] = np.inf
        else:
            di = ndi.distance_transform_edt(m[z], sampling=sp[1:])
            do = ndi.distance_transform_edt(~m[z], sampling=sp[1:])
            out[z] = np.where(m[z], -(di - 0.5 * sp[2]), do - 0.5 * sp[2])
    return out


FINE_SMOOTH_UM = 50.0


def fine_context(coarse, fine_l, fine_spacing, fine_origin, coarse_spacing, coarse_origin, det, valid=None):
    """Surfaces and depth bands on the fine grid of a view group.

    1. The coarse tissue and white-matter level sets are upsampled (linear in um).
    2. Both surfaces are refined within one coarse voxel (pial) and 1.5 coarse voxels (white matter) of the
       upsampled ones: the pial surface by the per-plane tissue rule of the detector (``density.plane_tissue``),
       the white-matter surface by the fine large-cell density (smoothed at ``FINE_SMOOTH_UM``) against the
       midpoint between its white- and gray-matter medians. Outside those bands the coarse decision stands, so the
       refinement can move a boundary by at most about one coarse voxel.
    3. Depth = pial distance / (pial + white-matter distance), in-plane; depth bands from the density profile.

    Returns dict(tissue, wm, gm, phi_pial, phi_wm (in-plane signed distances, um, float32), depth, band,
    profile_gm, coarse_band, record)."""
    fsp = np.asarray(fine_spacing, np.float64)
    csp = np.asarray(coarse_spacing, np.float64)
    cvox = float(max(csp[1:]))
    shp = np.shape(fine_l)
    v = N.valid_mask(fine_l) if valid is None else np.asarray(valid, bool)
    phi_pc, _ = resample(coarse["phi_pial"], csp, coarse_origin, shp, fsp, fine_origin, order=1, cval=np.inf)
    phi_pc = phi_pc.astype(np.float32)
    tis = (phi_pc < 0) & v
    near_p = np.abs(phi_pc) < cvox
    for z in range(shp[0]):
        if near_p[z].any():
            tz = D.plane_tissue(np.asarray(fine_l[z], np.float64), v[z])
            tis[z] = np.where(near_p[z], tz, tis[z]) & v[z]
    del phi_pc, near_p
    rec = dict(call=coarse["call"])
    cband, _ = resample(coarse["band"].astype(np.uint8), csp, coarse_origin, shp, fsp, fine_origin, order=0)
    out = dict(tissue=tis, coarse_band=cband.astype(bool), phi_pial=plane_sdist(tis, fsp))
    if coarse["call"] != "white_matter":
        rec["reason"] = "no white matter named: depth bands not made"
        z0 = np.zeros(shp, np.uint8)
        return dict(out, wm=np.zeros(shp, bool), gm=np.zeros(shp, bool), phi_wm=np.full(shp, np.inf, np.float32),
                    depth=np.full(shp, np.nan, np.float32), band=z0, profile_gm=np.zeros(shp, bool), record=rec)
    phi_wc, _ = resample(coarse["phi_wm"], csp, coarse_origin, shp, fsp, fine_origin, order=1, cval=np.inf)
    phi_wc = phi_wc.astype(np.float32)
    wm = (phi_wc < 0) & tis
    near_w = (np.abs(phi_wc) < 1.5 * cvox) & tis
    fm = D.density_maps(det, shp, fsp, tis, smooth_um=FINE_SMOOTH_UM, valid=v)
    x = np.log1p(np.maximum(np.nan_to_num(fm[NAMING], nan=0.0), 0.0)).astype(np.float32)
    del fm
    has = np.isfinite(x) & tis
    wm_core = has & (phi_wc < -1.5 * cvox)
    gm_core = has & (phi_wc > 1.5 * cvox) & (phi_pc_far(tis, fsp, cvox))
    refine = dict(done=False)
    if wm_core.sum() > 64 and gm_core.sum() > 64:
        mw, mg = float(np.median(x[wm_core])), float(np.median(x[gm_core]))
        if mw < mg:
            thr = 0.5 * (mw + mg)
            wm = clean_mask(np.where(near_w, x < thr, wm) & tis, tis, fsp)
            refine = dict(done=True, wm_median=mw, gm_median=mg, threshold=thr,
                          moved_fraction=float((wm != ((phi_wc < 0) & tis))[near_w].mean()) if near_w.any() else 0.0)
    rec["refine_wm"] = refine
    del phi_wc, near_w, x
    phi_w = plane_sdist(wm, fsp)
    dp = N.edge_distance(tis, v, fsp).astype(np.float32)
    gm = tis & ~wm
    with np.errstate(invalid="ignore", divide="ignore"):
        depth = np.where(gm & np.isfinite(dp) & np.isfinite(phi_w), dp / np.maximum(dp + phi_w, 1e-6),
                         np.nan).astype(np.float32)
    depth = np.clip(depth, 0, 1)
    gm &= np.isfinite(depth)
    # the profile is measured where blobs can be found (``density.interior``) and where the depth is trustworthy
    # (``reliable_depth``); the bands cover all gray matter
    pmask = gm & (dp > D.EDGE_MARGIN_UM) & reliable_depth(v, fsp, dp, phi_w)
    prof = depth_profile(depth, pmask, det, fsp)
    bm, brec = bands_from_profile(prof, depth, gm)
    brec["profile"] = {k_: (q.tolist() if isinstance(q, np.ndarray) else q) for k_, q in prof.items() if k_ != "Q"}
    rec.update(brec)
    rec["thickness_um"] = float(np.median((dp + phi_w)[pmask])) if pmask.any() else None
    rec["profile_fraction_of_gm"] = float(pmask.sum() / max(gm.sum(), 1))
    return dict(out, wm=wm, gm=gm, phi_wm=phi_w, depth=depth, band=bm, profile_gm=pmask, record=rec)


def phi_pc_far(tis, spacing, dist_um):
    """Tissue farther than ``dist_um`` (in-plane) from its edge."""
    return tis & (plane_sdist(tis, spacing) < -dist_um)


def view_labels(ctx, dst_shape, dst_spacing, dst_origin, dst_valid=None):
    """Labels of one view inside a view group's context (see the module docstring). ``ctx``: dict with ``coarse``
    (``coarse_labels`` output), ``coarse_spacing`` / ``coarse_origin``, and optionally ``fine`` (``fine_context``
    output) with ``fine_spacing`` / ``fine_origin``. Returns dict(region, depth, ignore_tissue, ignore_region,
    ignore_depth, available, record)."""
    dsp = np.asarray(dst_spacing, np.float64)
    c = ctx["coarse"]
    csp, cor = np.asarray(ctx["coarse_spacing"], np.float64), ctx["coarse_origin"]
    dv = np.ones(tuple(dst_shape), bool) if dst_valid is None else np.asarray(dst_valid, bool)
    phi_p, inside = resample(c["phi_pial"], csp, cor, dst_shape, dsp, dst_origin, order=1, cval=np.inf)
    phi_w, _ = resample(c["phi_wm"], csp, cor, dst_shape, dsp, dst_origin, order=1, cval=np.inf)
    lab, _ = resample(c["labels"], csp, cor, dst_shape, dsp, dst_origin, order=0)
    cvalid, _ = resample(c["norm"]["valid"].astype(np.uint8), csp, cor, dst_shape, dsp, dst_origin, order=0)
    # gray / white only where the split-sample naming test passed (unavailable by default, #209 review)
    named = c["call"] == "white_matter" and bool((c.get("naming") or {}).get("validated", False))
    band_um = float(c.get("band_um", 0.0))
    finer_c = pixel_um(dsp) < 0.75 * pixel_um(csp)
    f = ctx.get("fine")
    base = ~dv | ~inside | ~cvalid.astype(bool)
    region = np.zeros(tuple(dst_shape), np.uint8)
    if finer_c and f is not None:
        # finer than the coarse grid: the fine context's refined surfaces, one fine voxel of uncertainty
        fsp, fo = np.asarray(ctx["fine_spacing"], np.float64), ctx["fine_origin"]
        tol = float(max(fsp[1:]))
        fp, fin = resample(f["phi_pial"], fsp, fo, dst_shape, dsp, dst_origin, order=1, cval=np.inf)
        fw, _ = resample(f["phi_wm"], fsp, fo, dst_shape, dsp, dst_origin, order=1, cval=np.inf)
        cb, _ = resample(f["coarse_band"].astype(np.uint8), fsp, fo, dst_shape, dsp, dst_origin, order=0)
        tissue = fp < 0
        region[tissue] = 1
        if named:
            dec = tissue & ~cb.astype(bool) & (fp < -band_um)    # a pial surface moved outward: edge band, not gray
            region[dec & (fw >= 0)] = 2
            region[dec & (fw < 0)] = 3
        base |= ~fin
        ign_t = base | (np.abs(fp) < tol)
        ign_r = ign_t | (region == 1) | ((np.abs(fw) < tol) if named else False)
        source = "fine context (refined surfaces)"
    else:
        cvox = float(max(csp[1:]))
        tissue = phi_p < 0
        region[tissue] = 1
        if named:
            dec = (lab >= 2) & tissue
            region[dec & (phi_w >= 0)] = 2
            region[dec & (phi_w < 0)] = 3
        ign_t = base.copy()
        ign_r = base | (region == 1)
        if finer_c:
            ign_t |= np.abs(phi_p) < cvox
            ign_r |= np.abs(phi_p) < cvox
            if named:
                ign_r |= np.abs(phi_w) < cvox
        source = "coarse labels"
    depth = np.zeros(tuple(dst_shape), np.uint8)
    ign_d = np.ones(tuple(dst_shape), bool)
    pix = pixel_um(dsp)
    depth_ok = False
    if f is not None and named and f["record"].get("K", 0) >= 2 and pix <= FINE_MAX_UM:
        fsp, fo = np.asarray(ctx["fine_spacing"], np.float64), ctx["fine_origin"]
        depth, fin = resample(f["band"], fsp, fo, dst_shape, dsp, dst_origin, order=0)
        depth = depth.astype(np.uint8)
        depth[region != 2] = 0
        ign_d = base | ~fin | (region != 2) | (depth == 0)
        if pix < 0.75 * pixel_um(fsp):
            dpt, _ = resample(f["depth"], fsp, fo, dst_shape, dsp, dst_origin, order=1)
            bnd = np.asarray(f["record"].get("boundaries", []), np.float64)
            if bnd.size:
                # one fine voxel of depth uncertainty around each band boundary: the depth gradient is about
                # 1 / thickness per um, so one fine voxel is fvox / thickness in normalized depth
                thick = f["record"].get("thickness_um")
                tol = float(max(fsp[1:])) / thick if thick else 0.0
                near = np.zeros(tuple(dst_shape), bool)
                for bb in bnd:
                    near |= np.abs(dpt - bb) < tol
                ign_d |= near & np.isfinite(dpt)
        depth_ok = True
    trusted = bool(named and NAMING_VALIDATED)
    if named and not trusted:
        # the call and its labels are kept in the arrays, but they are not training targets (see NAMING_VALIDATED)
        ign_r = ign_r | (region >= 1)
        ign_d = np.ones(tuple(dst_shape), bool)
        depth_ok = False
    avail = dict(background=True, tissue=True, gray_matter=trusted, white_matter=trusted,
                 depth_bands=bool(depth_ok), n_bands=int(f["record"].get("K", 0)) if (f is not None and depth_ok)
                 else 0)
    zoom = "fine" if pix <= FINE_MAX_UM else "coarse"
    return dict(region=region, depth=depth, ignore_tissue=ign_t, ignore_region=ign_r, ignore_depth=ign_d,
                available=avail, record=dict(pixel_um=pix, zoom=zoom, finer_than_coarse=bool(finer_c), source=source,
                                             inside_context=float(inside.mean()), naming_passed=bool(named),
                                             naming_validated=bool(NAMING_VALIDATED)))


def provenance(params, inputs):
    """Pipeline version, git commit of this package, parameters and inputs of a labelling run."""
    import os
    import subprocess
    try:
        sha = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, timeout=10,
                             cwd=os.path.dirname(__file__)).stdout.strip() or None
        dirty = bool(subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], capture_output=True,
                                    text=True, timeout=10, cwd=os.path.dirname(__file__)).stdout.strip())
    except Exception:  # noqa: BLE001
        sha, dirty = None, None
    import platform

    import scipy
    return dict(pipeline=VERSION, git_commit=sha, git_dirty=dirty, params=params, inputs=inputs,
                packages=dict(python=platform.python_version(), numpy=np.__version__, scipy=scipy.__version__),
                created=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))


def params_record():
    """Every setting that shapes the labels."""
    return dict(stack=list(STACK), naming_channel=NAMING, min_effect=MIN_EFFECT, coarse_um=list(COARSE_UM),
                fine_max_um=FINE_MAX_UM, coarse_smooth_um=COARSE_SMOOTH_UM, profile=dict(PROFILE),
                density=dict(diameters_um=list(D.DIAMETERS_UM), large_um=D.LARGE_UM, k_sd=D.K_SD),
                fine_level=FINE_LEVEL, plane_step=PLANE_STEP, evolve=dict(R.DEFAULTS), normalize=dict(N.DEFAULTS)
                if hasattr(N, "DEFAULTS") else None, effect_floor=dict(EFFECT_FLOOR), fine_smooth_um=FINE_SMOOTH_UM,
                min_component_mm2=MIN_COMPONENT_MM2, edge_margin_um=D.EDGE_MARGIN_UM, cell_stains=list(CELL_STAINS),
                min_sigma_vox=D.MIN_SIGMA_VOX, min_depth_ratio=MIN_DEPTH_RATIO, split_seed=D.SPLIT_SEED,
                deepest_q=DEEPEST_Q, min_deepest_fraction=MIN_DEEPEST_FRACTION, min_log_drop=MIN_LOG_DROP,
                naming_validated=NAMING_VALIDATED,
                diameters_um=list(D.DIAMETERS_UM))


def zarr_checksums(zarr_ids, timeout=20):
    """{zarr id: DANDI zarr checksum} from the archive API (the input revision); None per id when unreachable."""
    import json
    import urllib.request
    out = {}
    for z in zarr_ids:
        try:
            with urllib.request.urlopen(f"https://api.dandiarchive.org/api/zarr/{z}/", timeout=timeout) as r:
                d = json.load(r)
            out[z] = d.get("checksum")
        except Exception:  # noqa: BLE001
            out[z] = None
    return out
