"""Level sets and cortical depth (issue #156), in NumPy and SciPy only.

Conventions. Volumes are (z, y, x) with physical voxel sizes ``spacing`` in micrometers (the bank's axes). A level set
``phi`` is a signed distance in micrometers, **negative inside** the object: ``phi_pial`` is inside the tissue (gray
plus white matter), ``phi_wm`` inside the white matter. Cortical depth is 0 at the pial boundary and 1 at the
white-matter boundary, inside the gray matter only (NaN elsewhere).

Steps:

1. ``probability_to_levelset``: signed distance to the p = 0.5 boundary, with sub-voxel boundary points interpolated
   from the probabilities (nighres ``probability_to_levelset`` does the same job with fast marching).
   ``signed_distance`` is the binary-mask version (exact Euclidean distance transform with a half-voxel
   correction), for masks without probabilities.
2. ``evolve``: a few iterations of a region-driven level-set flow with curvature smoothing,
   ``phi_t = -a (2p - 1)|grad phi| + b kappa |grad phi|``, re-initialized as a signed distance every few steps.
   Deterministic (no random numbers).
3. ``nest``: the white matter is kept inside the tissue (``phi_wm >= phi_pial + min_thickness``), as CRUISE does.
4. ``depth_equidistant`` and ``depth_equivolume``: the equidistant depth ``d_pial / (d_pial + d_wm)`` and an
   equivolume depth from a parallel-surface model of the column. The area element at distance t inward from the pial
   surface is ``1 - 2 H t + K t^2`` (H mean, K Gaussian curvature of the pial surface at the column's foot), so the
   volume from the pial surface to depth t is ``t - H t^2 + K t^3 / 3``; the equivolume depth is that volume over the
   column's. The same from the white-matter side, and the two estimates are blended by proximity. Curvatures at the
   column's foot are each voxel's isosurface curvatures transported along the normal, smoothed in the gray matter. This is the
   volume-preserving principle of Bok (1929) and Waehnert et al. (2014), computed in closed form per voxel instead of
   by evolving layer surfaces; it is exact for concentric spheres and cylinders (the phantoms) and approximate
   elsewhere.
"""
from __future__ import annotations

import numpy as np
from scipy import ndimage as ndi

EPS = 1e-6


def _sp(spacing, ndim=3):
    sp = np.asarray(spacing, np.float64)
    if sp.shape != (ndim,):
        raise ValueError(f"spacing must have {ndim} values, got {spacing!r}")
    return sp


def signed_distance(mask, spacing):
    """Signed distance (um, negative inside ``mask``) to the boundary between ``mask`` and its complement. The
    boundary is put half a voxel from each boundary voxel along the direction of its nearest opposite voxel, so a
    flat boundary between voxel centers is exact. Returns +inf / -inf where the other side is absent."""
    m = np.asarray(mask, bool)
    sp = _sp(spacing, m.ndim)
    if m.all():
        return np.full(m.shape, -np.inf, np.float64)
    if not m.any():
        return np.full(m.shape, np.inf, np.float64)
    out = np.empty(m.shape, np.float64)
    grid = np.indices(m.shape, dtype=np.float64)
    for inside, sign in ((m, -1.0), (~m, 1.0)):
        d, idx = ndi.distance_transform_edt(inside, sampling=sp, return_indices=True)
        vec = (idx - grid) * sp.reshape((-1,) + (1,) * m.ndim)          # to the nearest opposite voxel, um
        n = np.sqrt((vec ** 2).sum(0))
        u = np.abs(vec) / np.maximum(n, EPS)
        with np.errstate(divide="ignore"):
            half = 0.5 * np.min(np.where(u > EPS, sp.reshape((-1,) + (1,) * m.ndim) / np.maximum(u, EPS), np.inf), 0)
        val = np.maximum(d - half, 0.0)
        out[inside] = sign * val[inside]
    return out


def subvoxel_distance(field, spacing, threshold=0.0, inside="below"):
    """Signed distance (um, negative inside) to the ``threshold`` isosurface of ``field``, with sub-voxel boundary
    points: every pair of axis neighbours that straddles the threshold contributes the linearly interpolated crossing
    point, and each voxel gets its distance to the nearest point (k-d tree). ``inside``: ``below`` (a level set,
    inside where field < threshold) or ``above`` (a probability map). Returns +inf / -inf when the isosurface is
    absent. Distances are to the boundary points inside the box only, so near the box faces they can exceed the
    true distance to a surface that continues outside the box."""
    from scipy.spatial import cKDTree
    f = np.asarray(field, np.float64)
    sp = _sp(spacing, f.ndim)
    m = f > threshold if inside == "above" else f < threshold
    if m.all():
        return np.full(f.shape, -np.inf)
    if not m.any():
        return np.full(f.shape, np.inf)
    grid = np.indices(f.shape, dtype=np.float64)
    pts = []
    for ax in range(f.ndim):
        a = [slice(None)] * f.ndim
        b = [slice(None)] * f.ndim
        a[ax], b[ax] = slice(0, -1), slice(1, None)
        a, b = tuple(a), tuple(b)
        cross = m[a] != m[b]
        if not cross.any():
            continue
        fa, fb = f[a][cross], f[b][cross]
        t = np.clip((threshold - fa) / np.where(fb != fa, fb - fa, 1.0), 0.0, 1.0)
        q = np.stack([g[a][cross] for g in grid], -1)
        q[:, ax] += t
        pts.append(q * sp)
    pts = np.concatenate(pts)
    d, _ = cKDTree(pts).query(grid.reshape(f.ndim, -1).T * sp, workers=-1)
    d = d.reshape(f.shape)
    return np.where(m, -d, d)


def probability_to_levelset(p, spacing, threshold=0.5):
    """Signed distance (um) to the ``threshold`` isosurface of a probability map, negative where ``p > threshold``
    (sub-voxel boundary, ``subvoxel_distance``)."""
    return subvoxel_distance(p, spacing, threshold, inside="above")


def _sigma(sigma_vox, sp):
    """Per-axis Gaussian widths (voxels) for a width of ``sigma_vox`` *smallest* voxels in physical units, so the
    kernel is isotropic in micrometers on an anisotropic grid."""
    return tuple(float(sigma_vox) * float(sp.min()) / float(x) for x in sp)


def _grad(phi, sp):
    return np.gradient(phi, *sp, edge_order=1)


def curvatures(phi, spacing, sigma_vox=1.0):
    """(H, K): mean and Gaussian curvature (1/um) of the isosurfaces of ``phi`` (implicit-surface formulas of
    Goldman 2005, on ``phi`` smoothed by a Gaussian of ``sigma_vox`` smallest voxels, isotropic in micrometers
    (``_sigma``), after extending it past the box by odd reflection, which continues a distance map linearly instead of folding it). H > 0 where the inside is convex
    (a sphere of radius r: H = 1/r, K = 1/r^2)."""
    sp = _sp(spacing, phi.ndim)
    sig = _sigma(sigma_vox or 0.0, sp)
    w = int(np.ceil(3 * max(sig))) + 2                         # odd reflection extends a distance map linearly
    f = np.pad(np.asarray(phi, np.float64), w, mode="reflect", reflect_type="odd")
    f = ndi.gaussian_filter(f, sig) if sigma_vox else f
    g = _grad(f, sp)
    Hs = [[None] * 3 for _ in range(3)]
    for i in range(3):
        gi = _grad(g[i], sp)
        for j in range(3):
            Hs[i][j] = gi[j]
    for i in range(3):                                         # symmetrize
        for j in range(i + 1, 3):
            s = 0.5 * (Hs[i][j] + Hs[j][i])
            Hs[i][j] = Hs[j][i] = s
    n2 = g[0] ** 2 + g[1] ** 2 + g[2] ** 2
    n = np.sqrt(n2) + EPS
    tr = Hs[0][0] + Hs[1][1] + Hs[2][2]
    gHg = sum(g[i] * Hs[i][j] * g[j] for i in range(3) for j in range(3))
    kappa = (n2 * tr - gHg) / n ** 3                           # k1 + k2
    # adjugate (cofactor) of the symmetric Hessian
    a, b, c = Hs[0][0], Hs[0][1], Hs[0][2]
    d, e, f2 = Hs[1][1], Hs[1][2], Hs[2][2]
    adj = [[d * f2 - e * e, c * e - b * f2, b * e - c * d],
           [c * e - b * f2, a * f2 - c * c, b * c - a * e],
           [b * e - c * d, b * c - a * e, a * d - b * b]]
    gAg = sum(g[i] * adj[i][j] * g[j] for i in range(3) for j in range(3))
    K = gAg / n ** 4
    crop = (slice(w, -w),) * phi.ndim
    return 0.5 * kappa[crop], K[crop]


def evolve(phi, p, spacing, iters=20, alpha=1.0, beta=0.2, dt=0.4, reinit_every=5, band_vox=None):
    """Region-driven level-set flow with curvature smoothing (deterministic).

    ``phi_t = -alpha (2 p - 1) |grad phi| + beta kappa |grad phi|`` (kappa = k1 + k2, in um units scaled by the
    smallest voxel), explicit Euler with ``dt`` in voxels, re-initialized as a signed distance every ``reinit_every``
    steps. ``alpha`` pulls the zero level toward p = 0.5; ``beta`` smooths it (mean-curvature flow). Returns phi
    (um)."""
    sp = _sp(spacing, phi.ndim)
    h = float(sp.min())
    p = np.asarray(p, np.float64)
    f = np.asarray(phi, np.float64).copy()
    if not np.isfinite(f).all():
        return f
    for it in range(int(iters)):
        g = _grad(f, sp)
        n = np.sqrt(g[0] ** 2 + g[1] ** 2 + g[2] ** 2) + EPS
        div = sum(np.gradient(g[i] / n, sp[i], axis=i) for i in range(3))
        speed = -alpha * (2.0 * p - 1.0) + beta * div * h
        if band_vox is not None:
            speed = np.where(np.abs(f) <= band_vox * h, speed, 0.0)
        f = f + dt * h * speed * n
        if reinit_every and (it + 1) % reinit_every == 0:
            f = subvoxel_distance(f, sp) if (f < 0).any() and (f >= 0).any() else f
    if (f < 0).any() and (f >= 0).any():
        f = subvoxel_distance(f, sp)
    return f


def nest(phi_pial, phi_wm, min_thickness_um=0.0):
    """White matter inside tissue: ``phi_wm >= phi_pial + min_thickness_um`` (CRUISE's nesting)."""
    return np.maximum(phi_wm, phi_pial + float(min_thickness_um))


def gray_matter(phi_pial, phi_wm):
    """Voxels inside the tissue and outside the white matter."""
    return (phi_pial < 0) & (phi_wm >= 0)


def depth_equidistant(phi_pial, phi_wm):
    """Equidistant depth in [0, 1] (0 pial, 1 white matter) in the gray matter, NaN elsewhere. Distances are the
    Euclidean distances to each boundary (straight lines, not along a column)."""
    gm = gray_matter(phi_pial, phi_wm)
    do, di = -np.asarray(phi_pial, np.float64), np.asarray(phi_wm, np.float64)
    with np.errstate(invalid="ignore", divide="ignore"):
        t = do / (do + di)
    out = np.full(gm.shape, np.nan)
    ok = gm & np.isfinite(do) & np.isfinite(di)               # both boundaries present
    out[ok] = np.clip(t[ok], 0, 1)
    return out


def _smooth_in(values, mask, sigma_vox, sp):
    """Normalized Gaussian smoothing of ``values`` inside ``mask`` (values outside are ignored); width in smallest
    voxels, isotropic in micrometers."""
    m = mask.astype(np.float64)
    sig = _sigma(sigma_vox, sp)
    den = ndi.gaussian_filter(m, sig)
    return [ndi.gaussian_filter(np.where(mask, v, 0.0), sig) / np.maximum(den, EPS) for v in values]


def surface_curvatures(phi, spacing, mask, sigma_vox=1.0, smooth_vox=2.0):
    """Principal curvatures (k1, k2) of the zero surface of ``phi`` at the foot of each voxel's normal, for voxels in
    ``mask``. Each voxel's own isosurface curvatures are transported along the normal to the zero level
    (``k_0 = k / (1 - k phi)``; a sphere of radius R gives 1/R at every voxel) and then smoothed inside ``mask``
    (normalized Gaussian of ``smooth_vox`` smallest voxels, isotropic in micrometers), which averages out the staircase noise of a voxel distance map."""
    sp = _sp(spacing, np.ndim(phi))
    f = np.where(np.isfinite(phi), phi, np.sign(phi) * 1e6)
    H, K = curvatures(f, sp, sigma_vox)
    disc = np.sqrt(np.maximum(H * H - K, 0.0))
    out = []
    for k in (H + disc, H - disc):
        den = 1.0 - k * f
        k0 = np.where(np.abs(den) > 0.1, k / np.where(np.abs(den) > 0.1, den, 1.0), np.sign(k) * 10.0 / float(sp.min()))
        out.append(k0)
    if smooth_vox:
        out = _smooth_in(out, mask, smooth_vox, sp)
    return out


def _clip_principal(H, K, T, side):
    """Principal curvatures from (H, K), clipped so the area element stays positive across the column (thickness T):
    moving inward from the pial side needs k < 1/T, outward from the white-matter side k > -1/T."""
    disc = np.sqrt(np.maximum(H * H - K, 0.0))
    k1, k2 = H + disc, H - disc
    lim = 0.9 / np.maximum(T, EPS)
    if side == "pial":
        k1, k2 = np.clip(k1, -5 * lim, lim), np.clip(k2, -5 * lim, lim)
    else:
        k1, k2 = np.clip(k1, -lim, 5 * lim), np.clip(k2, -lim, 5 * lim)
    return 0.5 * (k1 + k2), k1 * k2


def depth_equivolume(phi_pial, phi_wm, spacing, sigma_vox=2.0, smooth_vox=2.0, curvature=None, stats=None):
    """Equivolume depth in [0, 1] (0 pial, 1 white matter) in the gray matter, NaN elsewhere.

    Per voxel: t = distance to the pial boundary, s = distance to the white-matter boundary, T = t + s. With the pial
    surface's curvatures (H_o, K_o) at the column's foot, the volume fraction from the pial side is
    ``V_o(t) / V_o(T)``, ``V_o(x) = x - H_o x^2 + K_o x^3 / 3``; from the white-matter side, ``1 - V_i(s) / V_i(T)``,
    ``V_i(x) = x + H_i x^2 + K_i x^3 / 3``. The two are blended with weights ``s/T`` and ``t/T`` (the nearer surface's
    estimate counts more). Curvatures come from ``surface_curvatures`` (each voxel's isosurface curvature transported
    to the boundary, smoothed in the gray matter); ``curvature``: optional precomputed ((k1_o, k2_o), (k1_i, k2_i)).

    Guards, counted in ``stats`` (a dict, filled when given): a side whose column volume ``V(T)`` is not clearly
    positive (``<= 1e-3 T``) falls back to that side's equidistant fraction (``guard_pial``, ``guard_wm``); a blended
    value that is still not finite falls back to ``t / T`` (``nonfinite_fallback``); values outside [0, 1] are
    clipped (``clipped_low``, ``clipped_high``). ``gm`` is the number of voxels scored."""
    sp = _sp(spacing, np.ndim(phi_pial))
    po, pi = np.asarray(phi_pial, np.float64), np.asarray(phi_wm, np.float64)
    gm = gray_matter(po, pi) & np.isfinite(po) & np.isfinite(pi)
    out = np.full(gm.shape, np.nan)
    if not gm.any():
        return out
    if curvature is None:
        ko1, ko2 = surface_curvatures(po, sp, gm, sigma_vox, smooth_vox)
        ki1, ki2 = surface_curvatures(pi, sp, gm, sigma_vox, smooth_vox)
    else:
        (ko1, ko2), (ki1, ki2) = curvature
    Ho, Ko = 0.5 * (ko1 + ko2), ko1 * ko2
    Hi, Ki = 0.5 * (ki1 + ki2), ki1 * ki2
    t, s = -po[gm], pi[gm]
    T = np.maximum(t + s, EPS)
    ho, ko = _clip_principal(Ho[gm], Ko[gm], T, "pial")
    hi, ki = _clip_principal(Hi[gm], Ki[gm], T, "wm")

    def vo(x):
        return x - ho * x ** 2 + ko * x ** 3 / 3.0

    def vi(x):
        return x + hi * x ** 2 + ki * x ** 3 / 3.0

    vot, vit = vo(T), vi(T)
    ok_o, ok_i = np.isfinite(vot) & (vot > 1e-3 * T), np.isfinite(vit) & (vit > 1e-3 * T)
    with np.errstate(invalid="ignore", divide="ignore"):
        ao = np.where(ok_o, vo(t) / np.where(ok_o, vot, 1.0), t / T)
        ai = np.where(ok_i, 1.0 - vi(s) / np.where(ok_i, vit, 1.0), t / T)
    w = s / T                                                  # weight of the pial-side estimate
    a = w * ao + (1 - w) * ai
    bad = ~np.isfinite(a)
    a = np.where(bad, t / T, a)
    if stats is not None:
        stats.update(gm=int(gm.sum()), guard_pial=int((~ok_o).sum()), guard_wm=int((~ok_i).sum()),
                     nonfinite_fallback=int(bad.sum()), clipped_low=int((a < 0).sum()),
                     clipped_high=int((a > 1).sum()))
    out[gm] = np.clip(a, 0, 1)
    return out


def layers(depth, n_layers=6):
    """Discrete layers 1..n_layers from a depth map in [0, 1] (0 outside the gray matter)."""
    d = np.asarray(depth, np.float64)
    out = np.zeros(d.shape, np.int16)
    ok = np.isfinite(d)
    out[ok] = np.minimum((d[ok] * n_layers).astype(np.int64), n_layers - 1) + 1
    return out
