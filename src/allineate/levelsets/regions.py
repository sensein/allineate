"""Region- and edge-based level sets on features (issue #188), in NumPy and SciPy only.

* ``chan_vese``: vector-valued multiphase Chan-Vese (Chan, Sandberg and Vese 2000; Vese and Chan 2002). ``n``
  level sets give up to 2^n phases; each phase has a mean feature vector, and each level set moves by
  ``phi_t = delta_eps(phi) [mu kappa + sum_c lambda_c w (e_in - e_out)]``, where ``e`` is the squared distance of a
  voxel's features to a phase mean (averaged over channels), ``kappa`` the curvature of the level set
  (div(grad phi / |grad phi|), regularization of the contour length) and ``w`` a data weight (0 = no class decision:
  the voxel moves by curvature only). ``phi`` is negative inside, in voxels of the smallest spacing internally and in
  micrometers in and out. The broad ``delta_eps`` lets new regions appear away from the initial contour. Optional
  floors (``floor``) keep a level set outside a region (``phi >= floor``): CRUISE-style nesting.
* ``geodesic``: a geodesic active contour (Caselles, Kimmel and Sapiro 1997) on the gradient of the features,
  ``phi_t = g mu kappa |grad phi| + grad g . grad phi - c g |grad phi|``, with ``g = 1 / (1 + |grad F|^2 / k^2)``
  (Di Zenzo gradient of the feature stack). Used to refine a region boundary toward feature edges.
* ``pial_wm``: the pipeline's two nested surfaces. The tissue level set is a two-phase Chan-Vese on the normalized
  intensity over voxels with data (no-data voxels have weight 0), initialized from the tissue mask. The in-tissue
  level set is Chan-Vese on the feature stack inside the tissue, initialized as an inward copy of the tissue
  boundary, with weight 0 in a band of ``band_um`` next to the tissue edge, and nested so it never enters that band
  (``phi_wm >= phi_pial + band_um``, ``core.nest``). Its inner phase is called white matter only when the stain rule
  holds (``name_classes``); otherwise no white-matter surface is returned.

Deterministic: no random numbers."""
from __future__ import annotations

import itertools

import numpy as np
from scipy import ndimage as ndi

from . import core as L

EPS = 1e-9


def _grad(f, sp):
    return np.gradient(f, *sp, edge_order=1) if f.shape[0] > 1 else \
        [np.zeros_like(f)] + list(np.gradient(f, *sp[1:], axis=(1, 2), edge_order=1))


def curvature(phi, sp):
    """div(grad phi / |grad phi|) in 1/um (phi in um); axes of length 1 are skipped."""
    g = _grad(phi, sp)
    n = np.sqrt(sum(gi * gi for gi in g)) + EPS
    div = np.zeros_like(phi)
    for i in range(3):
        if phi.shape[i] > 1:
            div += np.gradient(g[i] / n, sp[i], axis=i)
    return div, n


def _delta(phi_vox, eps=1.5):
    return (eps / np.pi) / (eps * eps + phi_vox * phi_vox)


def _reinit(phi, sp):
    return L.subvoxel_distance(phi, sp) if (phi < 0).any() and (phi >= 0).any() else phi


def chan_vese(F, phis, spacing, weight=None, domain=None, mu=0.2, lam=None, iters=200, dt=0.5, eps=1.5,
              reinit_every=20, floors=None, tol=1e-4, model="gaussian", min_sd=0.1):
    """Vector-valued multiphase Chan-Vese (see the module docstring).

    ``F``: (C, z, y, x) features; ``phis``: list of n initial level sets (um, negative inside); ``weight``: data
    weight per voxel in [0, 1] (default 1 in ``domain``); ``domain``: voxels that take part in the phase means
    (default all); ``mu``: curvature weight in feature units^2 times voxels: the curvature is computed on ``phi`` in units of the smallest voxel spacing, so the same ``mu`` is a stronger smoothing in micrometers at a coarser level (a deliberate choice: the regularization acts on the grid the data are sampled on); ``lam``: per-channel weights (default
    1 / C each); ``floors``: optional list (one per level set, or None) of fields the level set may not go below
    (``phi >= floor``, applied after every step). ``model``: "means" (the original Chan-Vese term, squared distance to
    the phase mean: it assumes equal spread in every phase and pulls a boundary into the phase with the broader
    distribution) or "gaussian" (the default; per-phase, per-channel variance, ``(F - c)^2 / s^2 + log s^2``, the
    region-competition term of Zhu and Yuille 1996 / Rousson and Deriche 2002, with ``s >= min_sd``). Stops early when
    fewer than ``tol`` of the domain changes phase over ``reinit_every`` steps. Returns (phis, record with the phase
    means, iterations and phase fractions)."""
    sp = np.asarray(spacing, np.float64)
    h = float(sp.min())
    F = np.asarray(F, np.float64)
    C = F.shape[0]
    lam = np.full(C, 1.0 / C) if lam is None else np.asarray(lam, np.float64)
    dom = np.ones(F.shape[1:], bool) if domain is None else np.asarray(domain, bool)
    w = dom.astype(np.float64) if weight is None else np.asarray(weight, np.float64) * dom
    n = len(phis)
    P = [np.asarray(p, np.float64).copy() / h for p in phis]   # voxel units
    fl = [None if (floors is None or floors[k] is None) else np.asarray(floors[k], np.float64) / h
          for k in range(n)]
    for k in range(n):
        if fl[k] is not None:
            P[k] = np.maximum(P[k], fl[k])
    codes = list(itertools.product((0, 1), repeat=n))          # bit k = 1: inside level set k
    prev = None
    it = 0
    means = {}
    for it in range(1, int(iters) + 1):
        ins = [p < 0 for p in P]
        member = []
        for code in codes:
            m = dom.copy()
            for k, b in enumerate(code):
                m &= ins[k] if b else ~ins[k]
            member.append(m)
        e = []
        for code, m in zip(codes, member):
            ww = w * m
            s = ww.sum()
            c = (F * ww).reshape(C, -1).sum(1) / s if s > 0 else np.full(C, np.inf)
            means[code] = c
            if np.isfinite(c).all():
                d2 = (F - c.reshape(C, 1, 1, 1)) ** 2
                if model == "gaussian":
                    var = np.maximum((d2 * ww).reshape(C, -1).sum(1) / s, min_sd ** 2)
                    e.append(np.tensordot(lam / var, d2, 1) + float(np.sum(lam * np.log(var))))
                else:
                    e.append(np.tensordot(lam, d2, 1))
            else:
                e.append(None)                                 # an empty phase: filled in below
        big = max((float(x.max()) for x in e if x is not None), default=1.0)
        e = [np.full(F.shape[1:], 4.0 * big + 1.0) if x is None else x for x in e]   # no flow into an empty phase
        newP = []
        for k in range(n):
            force = np.zeros(F.shape[1:])
            for j, code in enumerate(codes):
                if code[k] != 1:
                    continue
                other = codes.index(tuple(0 if i == k else b for i, b in enumerate(code)))
                gate = np.ones(F.shape[1:], bool)
                for i, b in enumerate(code):
                    if i != k:
                        gate &= ins[i] if b else ~ins[i]
                force += np.where(gate, e[j] - e[other], 0.0)
            kap, _ = curvature(P[k] * h, sp)
            step = _delta(P[k], eps) * (mu * kap * h + w * force)
            pk = P[k] + np.clip(dt * step, -1.0, 1.0)              # at most one voxel per step
            if fl[k] is not None:
                pk = np.maximum(pk, fl[k])
            newP.append(pk)
        P = newP
        if reinit_every and it % int(reinit_every) == 0:
            P = [_reinit(p * h, sp) / h for p in P]
            for k in range(n):
                if fl[k] is not None:
                    P[k] = np.maximum(P[k], fl[k])
            state = np.stack([p < 0 for p in P])
            if prev is not None and (state != prev)[:, dom].mean() < tol:
                break
            prev = state
    P = [_reinit(p * h, sp) for p in P]
    for k in range(n):
        if fl[k] is not None:
            P[k] = np.maximum(P[k], fl[k] * h)
    rec = dict(iterations=it, phases={"".join(map(str, c)): dict(
        mean=[float(x) for x in means.get(c, np.full(C, np.nan))],
        fraction=float(((np.stack([P[k] < 0 if b else P[k] >= 0 for k, b in enumerate(c)]).all(0)) & dom).sum()
                       / max(dom.sum(), 1))) for c in codes}, mu=mu)
    return P, rec


def edge_indicator(F, spacing, sigma_vox=1.0, k=None, domain=None):
    """g = 1 / (1 + |grad F|^2 / k^2) from the Di Zenzo gradient of the stack (sum over channels of squared
    gradients, in-plane, after a Gaussian of ``sigma_vox`` voxels); k: the 75th percentile of |grad F| over
    ``domain`` (default all)."""
    sp = np.asarray(spacing, np.float64)
    G = np.zeros(F.shape[1:])
    for c in range(F.shape[0]):
        f = ndi.gaussian_filter(F[c], (0.0, sigma_vox, sigma_vox))
        gy, gx = np.gradient(f, sp[1], sp[2], axis=(1, 2))
        G += gy * gy + gx * gx
    G = np.sqrt(G)
    dom = np.ones(G.shape, bool) if domain is None else np.asarray(domain, bool)
    if k is None:
        k = float(np.percentile(G[dom], 75)) if dom.any() else 1.0
        if k < 0.05 * float(G.max()):                          # mostly flat input: use the edge scale instead
            k = 0.25 * float(G.max())
    return 1.0 / (1.0 + (G / max(k, EPS)) ** 2), float(k)


def geodesic(phi, g, spacing, mu=1.0, c=0.0, iters=100, dt=0.4, reinit_every=10, floor=None, band_vox=None):
    """Geodesic active contour (see the module docstring); ``phi`` in um, negative inside. ``c`` > 0 inflates,
    < 0 deflates; ``floor``: ``phi >= floor`` after every step; ``band_vox``: update only within this distance of
    the zero level. Returns phi (um)."""
    sp = np.asarray(spacing, np.float64)
    h = float(sp.min())
    f = np.asarray(phi, np.float64).copy()
    if not np.isfinite(f).all():
        return f
    gg = _grad(g, sp)
    for it in range(int(iters)):
        kap, n = curvature(f, sp)
        gf = _grad(f, sp)
        adv = sum(a * b for a, b in zip(gg, gf))               # 1/um
        speed = g * mu * kap * h * n + adv * h - c * g * n
        if band_vox is not None:
            speed = np.where(np.abs(f) <= band_vox * h, speed, 0.0)
        f = f + dt * h * speed
        if floor is not None:
            f = np.maximum(f, floor)
        if reinit_every and (it + 1) % int(reinit_every) == 0:
            f = _reinit(f, sp)
            if floor is not None:
                f = np.maximum(f, floor)
    f = _reinit(f, sp)
    return np.maximum(f, floor) if floor is not None else f


# --------------------------------------------------------------------------------------------- pial / white matter

# white matter dimmer than gray matter: YO and NN are cell / nuclear stains (fewer cells in white matter); LEC
# (lectin) is a vasculature stain, kept here on the premise that white matter has fewer vessels (not validated)
WM_DIMMER_STAINS = ("YO", "NN", "LEC")
WM_BRIGHTER_STAINS = ("MBP", "SMI312", "SMI")


def name_classes(z, inner, outer, coherence=None, stain="YO", min_effect=0.5):
    """Whether the inner phase of the in-tissue level set can be called white matter, by a declared stain rule:
    for cell / nuclear stains (YO, NN) and the vasculature stain LEC the inner phase must be dimmer than the outer
    one in normalized intensity by at least ``min_effect`` (pooled robust standard deviations), for myelin / axon
    stains brighter. Coherence (oriented texture) is recorded as a second cue but does not decide. A stain in
    neither list has no rule and names nothing. Returns (call, record): call is
    "white_matter" or None (two in-tissue classes that the rule does not name: both reported as tissue)."""
    if stain not in WM_DIMMER_STAINS + WM_BRIGHTER_STAINS:     # no declared rule: name nothing (#208 review)
        return None, dict(reason=f"no naming rule for stain {stain}", stain=stain, effect=None)
    zi, zo = z[inner & np.isfinite(z)], z[outer & np.isfinite(z)]
    if zi.size < 16 or zo.size < 16:
        return None, dict(reason="a phase has fewer than 16 voxels", inner=int(zi.size), outer=int(zo.size))
    from .normalize import robust_stats
    (mi, si), (mo, so) = robust_stats(zi), robust_stats(zo)
    pooled = max(np.sqrt(0.5 * (si * si + so * so)), 1e-6)
    eff = (mi - mo) / pooled
    rec = dict(inner_median=mi, outer_median=mo, effect=float(eff), min_effect=min_effect, stain=stain)
    if coherence is not None:
        ci, co = coherence[inner & np.isfinite(coherence)], coherence[outer & np.isfinite(coherence)]
        rec.update(inner_coherence=float(np.median(ci)) if ci.size else None,
                   outer_coherence=float(np.median(co)) if co.size else None)
    if stain in WM_BRIGHTER_STAINS:
        ok = eff >= min_effect
    else:
        ok = eff <= -min_effect
    rec["rule"] = ("inner brighter" if stain in WM_BRIGHTER_STAINS else "inner dimmer") + f" by >= {min_effect}"
    return ("white_matter" if ok else None), rec


DEFAULTS = dict(band_um=300.0, band_min_vox=1.5, mu_tissue=0.2, mu_wm=0.3, iters_tissue=60, iters_wm=300,
                init_depth_um=1500.0, method="cv", gac_iters=60, gac_mu=1.0, min_effect=0.5)


def pial_wm(z, valid, tissue, F, spacing, stain="YO", coherence=None, naming_intensity=None, **kw):
    """The tissue (pial) and in-tissue (white-matter) level sets of one view; see the module docstring.

    ``z``: normalized intensity (NaN without data); ``valid``: voxels with data; ``tissue``: the normalization's
    tissue mask (initialization); ``F``: the feature stack (``features.stack``); ``naming_intensity``: the
    intensity the stain rule compares (default ``z``; the pipeline passes the 150 um-smoothed intensity, so nuclear
    speckle does not inflate the spread). ``method``: ``cv`` (Chan-Vese),
    ``gac`` (Chan-Vese, then a geodesic active contour on the feature gradient from its result) . Returns a dict with
    ``phi_pial``, ``phi_in`` (the in-tissue level set, always), ``phi_wm`` (``phi_in`` when the inner phase is named
    white matter, else +inf: no white matter), ``band`` (tissue voxels within the edge band), ``labels``
    (0 background or no data, 1 tissue outside the inner phase, 2 inner phase; band voxels are 1) and a record."""
    p = dict(DEFAULTS, **kw)
    sp = np.asarray(spacing, np.float64)
    vox = float(max(sp[1:]))
    v = np.asarray(valid, bool)
    zz = np.where(v, np.nan_to_num(z), 0.0)
    rec = dict(params=dict(p), stain=stain)
    # tissue level set: two-phase Chan-Vese on intensity over voxels with data
    phi0 = L.signed_distance(tissue, sp)
    if not np.isfinite(phi0).all():
        return dict(phi_pial=phi0, phi_in=np.full(z.shape, np.inf), phi_wm=np.full(z.shape, np.inf),
                    band=np.zeros(z.shape, bool), labels=(np.asarray(tissue, bool)).astype(np.int8),
                    record=dict(rec, reason="tissue mask empty or full"))
    # outside the data the tissue level set keeps its initial sign (weight 0, curvature only)
    zt = np.clip(zz, -6, 6)[None]
    (phi_p,), rec["tissue_cv"] = chan_vese(zt, [phi0], sp, weight=v.astype(float), domain=v, mu=p["mu_tissue"],
                                           iters=p["iters_tissue"])
    tis = (phi_p < 0) & v
    # the edge band: tissue within band_um of the tissue boundary (a real edge, not a box face). This band is
    # measured from the evolved tissue level set; ``pipeline.run_view`` excludes a band of the same width measured
    # from the normalization's tissue mask when it computes features (the features must exist before this
    # evolution). The two differ where the tissue level set moved the boundary; the record keeps this one.
    band_um = max(float(p["band_um"]), float(p["band_min_vox"]) * vox)
    from .normalize import edge_distance
    dist = edge_distance(tis, v, sp)
    band = tis & (dist <= band_um)
    # floor: the in-tissue level set stays out of the band and out of the background (nesting, core.nest)
    floor = np.where(tis, band_um - dist, band_um + np.maximum(phi_p, 0.0))
    floor = np.where(np.isfinite(floor), floor, -1e6)
    deep = tis & ~band
    rec["band_um"] = band_um
    if deep.sum() < 32:
        rec["reason"] = "no tissue deeper than the edge band"
        lab = tis.astype(np.int8)
        return dict(phi_pial=phi_p, phi_in=np.full(z.shape, np.inf), phi_wm=np.full(z.shape, np.inf), band=band,
                    labels=lab, record=rec)
    finite_d = dist[deep & np.isfinite(dist)]
    d0 = min(float(p["init_depth_um"]), 0.5 * float(np.max(finite_d))) if finite_d.size else float(p["init_depth_um"])
    d0 = max(d0, band_um + vox)
    dd = np.where(np.isfinite(dist), dist, np.nanmax(finite_d) if finite_d.size else 1e6)
    init = np.where(tis, d0 - dd, d0 + np.maximum(phi_p, 0))
    (phi_in,), rec["wm_cv"] = chan_vese(F, [init], sp, weight=deep.astype(float), domain=deep, mu=p["mu_wm"],
                                        iters=p["iters_wm"], floors=[floor])
    if p["method"] == "gac" and np.isfinite(phi_in).all() and (phi_in < 0).any():
        g, k = edge_indicator(F, sp, domain=deep)
        phi_in = geodesic(phi_in, g, sp, mu=p["gac_mu"], c=0.0, iters=p["gac_iters"], floor=floor, band_vox=4)
        rec["gac"] = dict(k=k, iters=p["gac_iters"], mu=p["gac_mu"])
    # nesting (core.nest, CRUISE): the inner surface stays band_um inside the tissue surface; voxels without data
    # are not a surface (they count as tissue here, so a missing plane does not push the inner surface away)
    phi_nest = L.signed_distance(tis | ~v, sp)
    if np.isfinite(phi_in).all() and np.isfinite(phi_nest).all():
        phi_in = L.nest(phi_nest, phi_in, band_um)
    inner = (phi_in < 0) & tis
    outer = tis & ~inner
    # naming medians only over voxels with data and finite values (no zeros filled in outside the tissue)
    zn = np.where(v, np.asarray(z if naming_intensity is None else naming_intensity, np.float64), np.nan)
    call, rec["naming"] = name_classes(zn, inner & deep, outer & deep, coherence, stain, p["min_effect"])
    rec["white_matter"] = call
    lab = np.zeros(z.shape, np.int8)
    lab[tis] = 1
    lab[inner] = 2
    phi_wm = phi_in if call == "white_matter" else np.full(z.shape, np.inf)
    return dict(phi_pial=phi_p, phi_in=phi_in, phi_wm=phi_wm, band=band, labels=lab, edge_dist=dist, record=rec)
