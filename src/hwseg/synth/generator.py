"""000108-like synthetic volumes with known nuclei instances (issue #157).

Modeled on AnyStar (Dey et al., 2024; github.com/neel-dey/AnyStar, MIT licence): star-convex objects made by
perturbing spheres with a smooth noise field and assigning each voxel to the closest object, a Gaussian mixture of
per-object intensities with multiplicative texture, and heavy intensity augmentation. Differences from AnyStar,
because 000108 is not isotropic and its acquisition is known:

- objects are placed in **physical units** (um) on the bank's anisotropic voxel grids (z, y, x), with nucleus
  diameters and densities drawn around the measured per-stain priors (``priors``) instead of in voxels;
- the image is formed in linear intensity and mapped to log(I + 1), the bank's units: tissue background at the
  view's median level, bright nuclei (YO, NN) or bright vessels with dim puncta (LEC), dark vessel lumens, an
  optional tissue edge with dark non-tissue, an anisotropic Gaussian PSF (axial blur larger than lateral, in um), a
  smooth bias field, and Poisson-Gaussian noise;
- the use-case recipes of #155 (``hwseg.cases``) are applied as augmentation through the same ``cases.apply_case``
  the benchmark uses: 1-2 missing planes, a missing chunk-like box, a sparse stack (every s-th plane, masked or
  compact) and a single plane. Missing voxels are 0 in log units (the bank's "no data").

Truth is the instance label volume after rasterization (``inst``, uint16): every labeled voxel belongs to exactly
one nucleus, and every nucleus in ``inst`` has at least one voxel. Nuclei whose contrast-to-noise ratio in the
noise-free image is under a floor (``visibility``, CNR 3) are not truth: their voxels are returned as ``faint``, a
don't-care region, so a miss means a visible nucleus was missed. ``generate`` is a pure function of its arguments
and the seed."""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .. import cases as CS

STAINS = ("YO", "NN", "LEC")
NUCLEAR = ("YO", "NN")                            # cell / nuclear stains: what the nuclei detectors claim (issue #225)
NO_DATA = 0.0                                     # log(I + 1) of missing voxels (the bank's value)

# Fallback priors (used when train/synth/priors.json lacks a value). Diameters in um, densities per mm^3 of tissue.
# Literature ranges: human cortex has about 30-60 thousand neurons (NeuN, NN) and 60-150 thousand cells of all kinds
# (YO-PRO nuclear stain) per mm^3; nucleus diameters 5-10 um (glia) to 10-20 um (neuronal somata in NeuN).
FALLBACK = {"YO": dict(diameter_um=7.5, density_per_mm3=80000.0, contrast_log=0.5),
            "NN": dict(diameter_um=11.0, density_per_mm3=35000.0, contrast_log=0.45),
            "LEC": dict(diameter_um=7.0, density_per_mm3=15000.0, contrast_log=0.25)}


@dataclass(frozen=True)
class Domain:
    """Randomization ranges around the priors (multiplicative factors on the prior's median unless noted)."""
    diameter_factor: tuple = (0.6, 1.6)
    diameter_sigma_log: float = 0.2               # spread of diameters within one volume (log)
    density_factor: tuple = (0.5, 3.0)            # log-uniform; the rule undercounts dim and touching nuclei
    contrast_factor: tuple = (0.4, 2.0)
    object_cv: tuple = (0.05, 0.4)                # per-object brightness spread (AnyStar's per-object GMM)
    axis_ratio: tuple = (0.7, 1.3)
    shape_noise: tuple = (0.0, 0.35)              # star-convex radius perturbation amplitude
    psf_fwhm_lateral_um: tuple = (1.0, 4.0)
    psf_fwhm_axial_um: tuple = (3.0, 14.0)
    texture_sigma: tuple = (0.03, 0.25)           # multiplicative background texture (log units)
    texture_scale_um: tuple = (4.0, 60.0)
    bias_sigma: tuple = (0.0, 0.4)                # log units
    bias_scale_um: tuple = (100.0, 2000.0)
    photons: tuple = (5.0, 300.0)                 # photons at the tissue median (shot noise)
    read_noise: tuple = (0.0, 3.0)                # photons
    dark_level: tuple = (1.0, 4.0)                # intensity units added before log(I + 1): 0 stays "no data"
    p_edge: float = 0.3                           # tissue edge with dark non-tissue
    nontissue_offset_log: tuple = (-2.5, -0.5)
    p_vessels: float = 0.5                        # dark lumens in YO / NN; LEC always has bright vessels
    vessel_radius_um: tuple = (3.0, 12.0)
    hard_core: float = 0.75                       # minimum center distance as a fraction of the summed radii (or a
    #                                               (lo, hi) range drawn per volume; issue #225)
    cluster_p: float = 0.0                        # probability of a clustered volume (Thomas process; issue #225)
    cluster_size: tuple = (2.0, 8.0)              # mean nuclei per cluster
    cluster_spread: tuple = (0.6, 1.5)            # cluster radius (Gaussian sigma) in median diameters
    voxel_jitter: tuple = (0.85, 1.2)             # in-plane voxel size factor around the bank's grid
    max_voxel_um: float = 5.25                    # in-plane voxel limit (as the nuclei rule; finer levels only)
    cnr_floor: float = 3.0                        # visibility floor per nucleus (``visibility``); 0 keeps every one


DOMAIN = Domain()
# Held-out geometry of #181: larger, denser, more elongated and more irregular nuclei than ``DOMAIN``.
HELDOUT_V1 = Domain(diameter_factor=(1.6, 2.2), density_factor=(3.0, 5.0), axis_ratio=(0.55, 1.45),
                    shape_noise=(0.35, 0.55))
# Issue #225: training ranges widened to cover the rule-measured spread of 000108 YO / NN views (``hwseg.synth.ranges``:
# sizes up to about 2.2x the prior, local densities and touching / overlapping clusters well beyond v2's) with a margin,
# so ``HELDOUT_V1`` falls inside them. Declared before training, as is ``HELDOUT_V2``.
WIDE = Domain(diameter_factor=(0.5, 2.5), diameter_sigma_log=0.25, density_factor=(0.3, 6.0), axis_ratio=(0.5, 1.5),
              shape_noise=(0.0, 0.6), hard_core=(0.3, 0.8), cluster_p=0.6, cluster_size=(2.0, 12.0),
              cluster_spread=(0.5, 2.0))
# The new held-out geometry (no training or selection used it; wide-only seeds 157-158 were scored on it before
# the mix arm was declared), beyond ``WIDE`` on every geometric axis at once: larger (2.6-3.3x), more
# elongated (axis ratio 0.35-1.65), more irregular (shape noise 0.65-0.85), closer contact (hard core 0.1-0.25) and
# always clustered, with bigger (14-24 nuclei) and tighter (sigma 0.3-0.5 diameters) clusters; densities inside
# ``WIDE`` (with nuclei this large the volumes are packed anyway). Seeds of their own (``evaluate``).
HELDOUT_V2 = Domain(diameter_factor=(2.6, 3.3), diameter_sigma_log=0.25, density_factor=(1.0, 3.0),
                    axis_ratio=(0.35, 1.65), shape_noise=(0.65, 0.85), hard_core=(0.1, 0.25), cluster_p=1.0,
                    cluster_size=(14.0, 24.0), cluster_spread=(0.3, 0.5))
DOMAINS = {"v2": DOMAIN, "heldout": HELDOUT_V1, "wide": WIDE, "heldout2": HELDOUT_V2}


def domain_dict(d: Domain) -> dict:
    """The fields of a ``Domain`` as a plain dict (records)."""
    import dataclasses
    return {k: (list(v) if isinstance(v, tuple) else v) for k, v in dataclasses.asdict(d).items()}


def _u(rng, r):
    return float(rng.uniform(float(r[0]), float(r[1])))


def _logu(rng, r):
    return float(math.exp(rng.uniform(math.log(r[0]), math.log(r[1]))))


# Sizes and densities come from voxel grids that resolve a nucleus (in-plane voxel <= 2.7 um: 4x level 0, 15x levels
# 0-3). At 4x level 1 (about 5 x 7 x 5 um voxels) most rule instances are one voxel, so their size is the voxel, not
# the nucleus. The filter tests each grid: a level cell mixes grids (YO level 1 holds 4x level 1 and 15x level 1), and
# testing the cell's finest grid let 4x level 1 into the YO prior (8.4 um instead of 7.1 um; issue #157).
PRIOR_MAX_VOXEL_UM = 2.7
# A grid needs this many rule instances to count: at 15x level 0 (0.34 um voxels) the rule finds 2 nuclei in its
# views, so its size and density medians say nothing about the tissue.
PRIOR_MIN_INSTANCES = 50


def _prior(priors, stain, key, default, max_voxel_um=PRIOR_MAX_VOXEL_UM):
    """Median of ``key`` pooled (count-weighted) over the stain's voxel grids with in-plane voxels of at most
    ``max_voxel_um`` and at least ``PRIOR_MIN_INSTANCES`` rule instances (a cell's ``grids``), or ``default``. A priors file without per-grid statistics falls back to
    whole level cells whose coarsest grid passes the filter (never a cell that mixes in a coarser grid)."""
    if not priors:
        return default
    cells = priors.get("stains", {}).get(stain, {})
    vals, wts = [], []
    for c in cells.values():
        if c.get("grids"):
            units = [g for g in c["grids"].values() if g.get("voxel_um") and g["voxel_um"][2] <= max_voxel_um
                     and g.get("instances", 0) >= PRIOR_MIN_INSTANCES]
        elif c.get("voxel_um") and max(v[2] for v in c["voxel_um"]) <= max_voxel_um:
            units = [c]
        else:
            units = []
        for u in units:
            q = u.get(key)
            if q and q.get("median") is not None and np.isfinite(q["median"]):
                vals.append(q["median"])
                wts.append(q.get("n", 1))
    return float(np.average(vals, weights=wts)) if vals else default


def grids(priors, stain, max_voxel_um=DOMAIN.max_voxel_um):
    """Bank voxel grids (z, y, x um) of the stain whose in-plane x voxel is within the limit, with the p01/p50/p99
    medians of their level: list of (voxel, p01, p50, p99)."""
    out = []
    for c in (priors or {}).get("stains", {}).get(stain, {}).values():
        for vox in c.get("voxel_um", []):
            if vox[2] <= max_voxel_um:
                out.append((tuple(vox), c["p01"]["median"], c["p50"]["median"], c["p99"]["median"]))
    if not out:                                   # 4x level 0 and 1 of DANDI 000108
        out = [((2.44, 3.46, 2.44), 4.3, 4.9, 5.8), ((4.88, 6.91, 4.88), 4.3, 4.9, 5.8)]
    return sorted(out)


@dataclass
class Scene:
    """Parameters drawn for one volume (recorded with it)."""
    stain: str
    spacing_um: tuple
    shape: tuple
    p01: float
    p50: float
    p99: float
    diameter_um: float
    density_per_mm3: float
    contrast_log: float
    params: dict = field(default_factory=dict)


def draw_scene(rng, shape, priors=None, stain=None, spacing_um=None, domain=DOMAIN) -> Scene:
    stain = stain or STAINS[int(rng.integers(len(STAINS)))]
    g = grids(priors, stain, domain.max_voxel_um)
    vox, p01, p50, p99 = g[int(rng.integers(len(g)))]
    if spacing_um is None:
        j = _u(rng, domain.voxel_jitter)
        spacing_um = (vox[0] * _u(rng, (0.9, 1.6)), vox[1] * j, vox[2] * j)
    p50 = p50 + float(rng.normal(0, 0.5))
    fb = FALLBACK[stain]
    d = _prior(priors, stain, "diameter_um", fb["diameter_um"]) * _u(rng, domain.diameter_factor)
    if stain == "NN":                              # the DoG rule under-sizes large somata; keep NN above YO
        d = max(d, 8.0)
    rho = _prior(priors, stain, "density_per_mm3", fb["density_per_mm3"]) * _logu(rng, domain.density_factor)
    c = max(_prior(priors, stain, "contrast_log", fb["contrast_log"]), 0.15) * _logu(rng, domain.contrast_factor)
    return Scene(stain, tuple(float(s) for s in spacing_um), tuple(int(n) for n in shape), float(p01), float(p50),
                 float(p99), float(d), float(rho), float(c))


# --------------------------------------------------------------------------------------------- geometry


def _rotation(rng):
    q = rng.standard_normal(4)
    q /= np.linalg.norm(q)
    a, b, c, d = q
    return np.array([[a * a + b * b - c * c - d * d, 2 * (b * c - a * d), 2 * (b * d + a * c)],
                     [2 * (b * c + a * d), a * a - b * b + c * c - d * d, 2 * (c * d - a * b)],
                     [2 * (b * d - a * c), 2 * (c * d + a * b), a * a - b * b - c * c + d * d]])


def place_centers(rng, extent_um, radius, density_per_mm3, hard_core, inside=None, max_n=6000, cluster=None):
    """Hard-core random centers (um) in the box grown by the largest radius (so nuclei cut by the border exist).
    ``inside(points) -> bool`` keeps tissue points. ``cluster``: None (uniform candidates) or (mean nuclei per cluster,
    sigma um): candidates of a Thomas process (uniform parents, Gaussian offspring), the same expected count.
    Returns (centers (n, 3), radii (n,))."""
    lo = -np.max(radius) if np.size(radius) else 0.0
    ext = np.asarray(extent_um, float) - 2 * lo
    vol_mm3 = float(np.prod(ext)) * 1e-9
    n_target = min(int(rng.poisson(density_per_mm3 * vol_mm3)), max_n)
    n_cand = int(n_target * 1.5) + 8
    if cluster is None:
        cand = rng.uniform(0, 1, (n_cand, 3)) * ext + lo
    else:
        m, sig = max(float(cluster[0]), 1.0), float(cluster[1])
        par = rng.uniform(0, 1, (max(1, int(math.ceil(n_cand / m))), 3)) * ext + lo
        cand = par[rng.integers(0, len(par), n_cand)] + rng.normal(0, sig, (n_cand, 3))
        cand = np.clip(cand, lo, lo + ext)
    rads = np.asarray(radius, float)
    if rads.ndim == 0:
        rads = np.full(len(cand), float(rads))
    else:
        rads = rads[:len(cand)] if len(rads) >= len(cand) else np.resize(rads, len(cand))
    if inside is not None:
        keep = inside(cand)
        cand, rads = cand[keep], rads[keep]
    acc_c, acc_r, m = np.zeros((n_target, 3)), np.zeros(n_target), 0
    for p, r in zip(cand, rads):
        if m >= n_target:
            break
        if m and (np.sqrt(((acc_c[:m] - p) ** 2).sum(1)) < hard_core * (acc_r[:m] + r)).any():
            continue
        acc_c[m], acc_r[m] = p, r
        m += 1
    return acc_c[:m], acc_r[:m]


def rasterize(shape, spacing_um, centers, radii, rng, axis_ratio=(0.7, 1.3), shape_noise=0.2):
    """Instance labels (uint16): randomly rotated, anisotropically scaled ellipsoids whose radius is perturbed by a
    smooth function of direction (star-convex, as AnyStar's Perlin-corrupted spheres). A voxel inside several objects
    goes to the one with the smallest normalized distance. Objects without a voxel are dropped and ids are compact."""
    sp = np.asarray(spacing_um, float)
    best = np.full(shape, np.inf, np.float32)
    lab = np.zeros(shape, np.int32)
    for k, (c, r) in enumerate(zip(centers, radii), start=1):
        R = _rotation(rng)
        ax = r * rng.uniform(axis_ratio[0], axis_ratio[1], 3)
        rmax = float(ax.max()) * (1 + shape_noise) + 1e-6
        lo = np.maximum(np.floor((c - rmax) / sp).astype(int), 0)
        hi = np.minimum(np.ceil((c + rmax) / sp).astype(int) + 1, shape)
        if np.any(hi <= lo):
            continue
        zz, yy, xx = np.meshgrid(*[(np.arange(a, b) + 0.5) * s for a, b, s in zip(lo, hi, sp)], indexing="ij")
        d = np.stack([zz - c[0], yy - c[1], xx - c[2]], -1) @ R          # object frame
        rr = np.sqrt(((d / ax) ** 2).sum(-1))
        u = d / np.maximum(np.linalg.norm(d, axis=-1, keepdims=True), 1e-9)
        dirs = rng.standard_normal((3, 3))
        dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
        amp = rng.uniform(0, 1, 3) * shape_noise / 3
        ph = rng.uniform(0, 2 * np.pi, 3)
        pert = 1 + sum(a * np.cos(3 * (u @ v) + p) for a, v, p in zip(amp, dirs, ph))
        rn = (rr / pert).astype(np.float32)
        sl = tuple(slice(a, b) for a, b in zip(lo, hi))
        win = (rn < 1) & (rn < best[sl])
        best[sl] = np.where(win, rn, best[sl])
        lab[sl] = np.where(win, k, lab[sl])
    return relabel(lab)


def relabel(lab):
    """Compact ids 1..n in order of first appearance of the old id (0 stays background)."""
    lab = np.asarray(lab)
    ids = np.unique(lab)
    ids = ids[ids > 0]
    lut = np.zeros(int(lab.max()) + 1 if lab.size else 1, np.int64)
    lut[ids] = np.arange(1, len(ids) + 1)
    return lut[lab].astype(np.uint16)


def vessels(rng, shape, spacing_um, n, radius_um):
    """Boolean mask of ``n`` smooth tubes (random-walk centerlines through the box) of radius ``radius_um``."""
    from scipy.ndimage import distance_transform_edt
    sp = np.asarray(spacing_um, float)
    ext = np.asarray(shape) * sp
    mask = np.zeros(shape, bool)
    for _ in range(int(n)):
        p = rng.uniform(0, 1, 3) * ext
        v = rng.standard_normal(3)
        v[0] *= 0.3                                            # mostly in-plane: the z extent is short
        v /= np.linalg.norm(v)
        line = np.zeros(shape, bool)
        step = float(sp.min()) * 0.5
        for direction in (1, -1):
            q, w = p.copy(), v * direction
            for _ in range(int(2 * ext.max() / step)):
                idx = np.floor(q / sp).astype(int)
                if np.any(idx < 0) or np.any(idx >= shape):
                    break
                line[tuple(idx)] = True
                w = w + rng.standard_normal(3) * 0.05
                w /= np.linalg.norm(w)
                q = q + w * step
        if line.any():
            mask |= distance_transform_edt(~line, sampling=sp) < radius_um
    return mask


# --------------------------------------------------------------------------------------------- image formation


def smooth_field(rng, shape, spacing_um, sigma, scale_um):
    """Zero-mean Gaussian random field of std ``sigma`` and correlation length ``scale_um`` (capped at half the box
    per axis, so a field longer than the box is not rescaled from a near-zero empirical std)."""
    from scipy.ndimage import gaussian_filter
    sv = [min(scale_um / s, max(n / 2, 0.5)) for s, n in zip(spacing_um, shape)]
    f = gaussian_filter(rng.standard_normal(shape).astype(np.float32), sv, mode="wrap")
    f = f - f.mean()
    s = float(f.std())
    return (f / s * sigma if s > 1e-6 else np.zeros(shape, np.float32)).astype(np.float32)


def bias_field(rng, shape, spacing_um, sigma, scale_um):
    """Smooth log-domain illumination field: ``hwseg.train.augment.bias`` (a control grid of physical spacing
    ``scale_um``, linearly interpolated) applied to zeros."""
    from ..train.augment import bias
    return bias(np.zeros(shape, np.float32), rng, spacing_um, sigma=(sigma, sigma), scale_um=(scale_um, scale_um))


def render(rng, scene: Scene, domain=DOMAIN):
    """(image in log(I + 1), inst uint16, vessel mask, tissue mask, params, faint) for one scene on its full grid:
    ``render_geometry`` then ``render_appearance`` with the same generator (the draws of a single render are unchanged
    by the split, so every published seed gives the volume it gave before #181)."""
    geo = render_geometry(rng, scene, domain)
    return render_appearance(rng, scene, geo, domain)


def render_geometry(rng, scene: Scene, domain=DOMAIN) -> dict:
    """The tissue itself: tissue edge, vessels and nucleus instances (all nuclei, before the visibility floor)."""
    shape, sp = scene.shape, np.asarray(scene.spacing_um, float)
    ext = np.asarray(shape) * sp
    prm = {}
    # tissue: whole box, or a half-space with a random edge
    tissue = np.ones(shape, bool)
    inside = None
    if rng.random() < domain.p_edge:
        nrm = rng.standard_normal(3)
        nrm[0] *= 0.2
        nrm /= np.linalg.norm(nrm)
        off = float((ext / 2) @ nrm) + rng.uniform(-0.35, 0.35) * float(np.abs(ext) @ np.abs(nrm))
        zz, yy, xx = np.meshgrid(*[(np.arange(n) + 0.5) * s for n, s in zip(shape, sp)], indexing="ij")
        tissue = (zz * nrm[0] + yy * nrm[1] + xx * nrm[2]) >= off

        def inside(p, nrm=nrm, off=off):
            return p @ nrm >= off
        prm["edge"] = dict(normal=nrm.round(4).tolist(), offset_um=round(off, 3))
    # vessels
    lec = scene.stain == "LEC"
    nv = int(rng.integers(1, 4)) if lec else (int(rng.integers(1, 3)) if rng.random() < domain.p_vessels else 0)
    vr = _u(rng, domain.vessel_radius_um)
    ves = vessels(rng, shape, sp, nv, vr) & tissue if nv else np.zeros(shape, bool)
    prm.update(vessels=nv, vessel_radius_um=round(vr, 3))
    # nuclei
    r_med = scene.diameter_um / 2
    n_guess = int(scene.density_per_mm3 * np.prod(ext + 2 * r_med * 1.6) * 1e-9 * 1.5) + 8
    radii = r_med * np.exp(rng.normal(0, domain.diameter_sigma_log, min(n_guess, 9000)))
    hc = domain.hard_core
    if isinstance(hc, (tuple, list)):                 # drawn only for ranged domains: v2's draws are unchanged
        hc = _u(rng, hc)
        prm["hard_core"] = round(hc, 3)
    cluster = None
    if domain.cluster_p > 0 and rng.random() < domain.cluster_p:
        cluster = (_u(rng, domain.cluster_size), _u(rng, domain.cluster_spread) * scene.diameter_um)
        prm["cluster"] = [round(c, 3) for c in cluster]
    centers, radii = place_centers(rng, ext, radii, scene.density_per_mm3, hc, inside, cluster=cluster)
    inst = rasterize(shape, sp, centers, radii, rng, domain.axis_ratio, _u(rng, domain.shape_noise))
    inst[ves | ~tissue] = 0
    inst = relabel(inst)
    prm["nuclei_placed"] = int(len(radii))
    return dict(tissue=tissue, ves=ves, nv=nv, inst=inst, prm=prm)


def render_appearance(rng, scene: Scene, geo: dict, domain=DOMAIN):
    """How the tissue ``geo`` looks: texture, per-nucleus brightness, vessel contrast, PSF, bias field,
    Poisson-Gaussian noise and the camera offset, then the visibility floor. Returns what ``render`` returns. Called
    twice on one geometry with independent generators, it gives two acquisitions of the same tissue
    (``generate_pair``)."""
    from scipy.ndimage import gaussian_filter
    shape, sp = scene.shape, np.asarray(scene.spacing_um, float)
    tissue, ves, nv, inst = geo["tissue"], geo["ves"], geo["nv"], geo["inst"]
    lec = scene.stain == "LEC"
    prm = dict(geo["prm"])
    n_placed = prm.pop("nuclei_placed")
    # intensity in linear units
    tex = smooth_field(rng, shape, sp, _u(rng, domain.texture_sigma), _u(rng, domain.texture_scale_um))
    level = np.where(tissue, 0.0, _u(rng, domain.nontissue_offset_log)).astype(np.float32) + tex
    n = int(inst.max())
    cv = _u(rng, domain.object_cv)
    obj = np.concatenate([[0.0], scene.contrast_log * np.exp(rng.normal(0, cv, n))]).astype(np.float32)
    inner = smooth_field(rng, shape, sp, 0.3, max(scene.diameter_um / 4, float(sp.min())))
    level = level + obj[inst] * (1 + 0.5 * np.tanh(inner)) * (inst > 0)
    if nv:
        vc = _u(rng, (0.4, 1.2)) if lec else -_u(rng, (0.2, 0.8))  # bright lectin walls / dark lumens
        level = level + vc * ves
    lin = np.exp(scene.p50 + level) - 1
    # PSF (anisotropic, physical), bias, noise
    fl, fa = _u(rng, domain.psf_fwhm_lateral_um), _u(rng, domain.psf_fwhm_axial_um)
    sig = np.array([fa, fl, fl]) / 2.3548 / sp
    lin = gaussian_filter(lin.astype(np.float32), np.maximum(sig, 0.3), mode="nearest")
    bias_s, bias_l = _u(rng, domain.bias_sigma), _u(rng, domain.bias_scale_um)
    lin = lin * np.exp(bias_field(rng, shape, sp, bias_s, bias_l))
    ph = _logu(rng, domain.photons)
    rd = _u(rng, domain.read_noise)
    gain = ph / max(math.exp(scene.p50) - 1, 1e-3)                  # photons per intensity unit
    counts = rng.poisson(np.clip(lin * gain, 0, 1e7)).astype(np.float32) + rng.normal(0, rd, shape).astype(np.float32)
    dark = _u(rng, domain.dark_level)                                 # camera offset: data never reach 0
    img = np.log1p(np.clip(counts / gain, 0, None) + dark).astype(np.float32)
    # visibility: nuclei below the contrast floor leave the truth and become "faint" (don't-care) voxels
    faint = np.zeros(shape, bool)
    vis = dict(n=0, faint=0)
    if n and domain.cnr_floor > 0:
        cnr = visibility(lin, inst, tissue & ~ves, sp, gain, rd, dark, scene.diameter_um)
        bad = np.concatenate([[False], cnr < domain.cnr_floor])
        faint = bad[inst]
        inst = relabel(np.where(faint, 0, inst))
        vis = dict(n=n, faint=int(bad.sum()), cnr_median=round(float(np.median(cnr)), 3))
    prm.update(cnr_floor=domain.cnr_floor, nuclei_faint=vis["faint"], cnr_median=vis.get("cnr_median"))
    prm.update(psf_fwhm_um=[round(fa, 3), round(fl, 3), round(fl, 3)], bias_sigma=round(bias_s, 4),
               bias_scale_um=round(bias_l, 1), photons=round(ph, 2), read_noise=round(rd, 3), dark=round(dark, 3),
               object_cv=round(cv, 3),
               nuclei_placed=n_placed, nuclei=n, nuclei_visible=int(inst.max()))
    return img, inst, ves, tissue, prm, faint


def visibility(lin, inst, tissue, spacing_um, gain, read_noise, dark, diameter_um):
    """Contrast-to-noise ratio of each nucleus (ids 1..n of ``inst``) in the noise-free image ``lin`` (linear
    intensity after the PSF and the bias field, before noise), in the log(I + 1) units the detector sees.

    contrast_k = mean over the nucleus's voxels of (clean - local background), the local background being a
    normalized Gaussian average of the clean image over tissue voxels outside every nucleus and vessel (``tissue`` is
    passed without vessels; sigma 1.5 x the median
    diameter); noise_k = the standard error of that mean under the Poisson-Gaussian sensor model (shot noise of
    ``lin * gain`` photons plus ``read_noise``, independent per voxel since the noise is added after the PSF);
    clutter = the spread (std) of the background residual smoothed at the nucleus scale (sigma = diameter / 4), the
    texture and vessels a nucleus must stand out from. CNR_k = contrast_k / sqrt(noise_k^2 + clutter^2). A Rose-type
    criterion (CNR >= 3, ``Domain.cnr_floor``) then separates detectable nuclei from ones no detector could see."""
    from scipy.ndimage import gaussian_filter
    sp = np.asarray(spacing_um, float)
    clean = np.log1p(np.clip(lin, 0, None) + dark).astype(np.float32)
    n = int(inst.max())
    w = (tissue & (inst == 0)).astype(np.float32)
    s_bg = np.maximum(1.5 * diameter_um / sp, 0.5)
    num = gaussian_filter(clean * w, s_bg, mode="nearest")
    den = gaussian_filter(w, s_bg, mode="nearest")
    bg = np.where(den > 1e-3, num / np.maximum(den, 1e-6), float(np.median(clean[w > 0])) if w.any() else 0.0)
    res = clean - bg
    lab = inst.ravel().astype(np.int64)
    cnt = np.bincount(lab, minlength=n + 1)[1:].astype(float)
    contrast = np.bincount(lab, weights=res.ravel(), minlength=n + 1)[1:] / np.maximum(cnt, 1)
    var_lin = (np.clip(lin, 0, None) * gain + read_noise ** 2) / gain ** 2         # variance of counts / gain
    var_log = var_lin / (np.clip(lin, 0, None) + dark + 1.0) ** 2                  # delta method for log(I + 1)
    noise = np.sqrt(np.bincount(lab, weights=var_log.ravel(), minlength=n + 1)[1:] / np.maximum(cnt, 1) ** 2)
    sm = gaussian_filter(res * w, np.maximum(diameter_um / 4 / sp, 0.3), mode="nearest") / np.maximum(
        gaussian_filter(w, np.maximum(diameter_um / 4 / sp, 0.3), mode="nearest"), 1e-6)
    clutter = float(np.std(sm[w > 0])) if (w > 0).sum() > 10 else 0.0
    return (contrast / np.sqrt(noise ** 2 + clutter ** 2 + 1e-12)).astype(np.float64)


# --------------------------------------------------------------------------------------------- case recipes


CASE_KINDS = ("full", "planes", "chunk", "stride_masked", "stride_compact", "single")


def random_case(rng, nz, kinds=CASE_KINDS, probs=None, stride=None):
    """A case row (the fields ``hwseg.cases.apply_case`` reads) for a volume of ``nz`` planes, and the layout. The
    recipes and their parameter ranges are those of ``hwseg.cases.case_rows`` (#155)."""
    kind = kinds[int(rng.choice(len(kinds), p=probs))]
    row = dict(view_id="synthetic", case=kind, gap_box="", gap_kind="none", kept_planes=";".join(map(str, range(nz))))
    layout = "masked"
    if kind == "planes":
        k = int(rng.integers(1, 3)) if nz >= 5 else 1             # two non-adjacent inner planes need nz >= 5
        miss = rng.choice(np.arange(1, nz - 1), size=k, replace=False)
        while k == 2 and abs(int(miss[0]) - int(miss[1])) == 1:      # never adjacent, as hwseg.cases.case_rows
            miss = rng.choice(np.arange(1, nz - 1), size=k, replace=False)
        miss = set(miss.tolist())
        row.update(kept_planes=";".join(str(i) for i in range(nz) if i not in miss), gap_kind="planes")
    elif kind == "chunk":
        bz = int(rng.integers(max(1, nz // 4), max(2, nz // 2) + 1))
        by, bx = (int(rng.integers(32, 65)) for _ in range(2))
        row.update(gap_kind="chunk", _box=(int(rng.integers(0, nz - bz + 1)), bz, by, bx))
    elif kind in ("stride_masked", "stride_compact"):
        s = int(stride or rng.choice(CS.STRIDES))
        off = int(rng.integers(0, s))
        row.update(kept_planes=";".join(map(str, range(off, nz, s))), gap_kind="stride", stride=s)
        layout = "compact" if kind == "stride_compact" else "masked"
    elif kind == "single":
        row.update(kept_planes=str(nz // 2), gap_kind="single")
        layout = "compact"
    return row, layout


def _finish_box(row, shape, rng):
    if "_box" not in row:
        return row
    z0, bz, by, bx = row.pop("_box")
    by, bx = min(by, shape[1]), min(bx, shape[2])
    y0, x0 = int(rng.integers(0, shape[1] - by + 1)), int(rng.integers(0, shape[2] - bx + 1))
    row["gap_box"] = f"{z0}:{z0 + bz};{y0}:{y0 + by};{x0}:{x0 + bx}"
    return row


# --------------------------------------------------------------------------------------------- one sample


def generate(seed, shape=(16, 128, 128), priors=None, stain=None, spacing_um=None, case=None, domain=DOMAIN):
    """One synthetic volume. ``case``: None (whole volume), a kind of ``CASE_KINDS`` (drawn parameters), a list of
    kinds (one drawn), or a ``(row, layout)`` pair. For a compact sparse stack the scene is rendered ``s`` times
    taller and the kept planes give ``shape``'s depth, so the output keeps ``shape`` except for ``single`` (1 plane).

    Returns a dict: ``image`` (z, y, x) float32 log(I + 1) with missing voxels 0; ``inst`` uint16 truth on the
    returned planes (also at missing voxels: the truth exists, the data does not), visible nuclei only; ``faint``
    bool, the voxels of nuclei under the contrast floor (``visibility``; neither truth nor background: training
    ignores them and scoring drops predictions that fall on them); ``observed`` bool; ``spacing_um``
    (z = the plane spacing for compact stacks); ``p01`` / ``p99`` of the whole volume before any voxel is removed
    (as the bank's rows carry them); ``vessels``, ``tissue``; ``meta`` (every drawn parameter)."""
    return _generate(seed, shape, priors, stain, spacing_um, case, domain)[0]


def generate_pair(seed, shape=(16, 128, 128), priors=None, stain=None, spacing_um=None, case=None, domain=DOMAIN,
                  cross_stain_p=0.25):
    """Two acquisitions of one tissue (issue #181): the geometry (tissue edge, vessels, nuclei) and the case recipe
    are shared, the appearance is drawn twice with independent generators: texture, per-nucleus brightness, vessel
    contrast, PSF, bias field, noise and camera offset, the tissue level (p50) and the contrast prior. With
    probability ``cross_stain_p`` the second render takes another stain's contrast and intensity priors and vessel
    polarity (a synthetic cross-stain pair; real 000108 stains come from different sections, so real pairs are not
    voxel-aligned). The first sample is exactly ``generate(seed, ...)``. Each sample has its own visibility floor:
    a nucleus faint in one render is a don't-care there and truth in the other."""
    a, b = _generate(seed, shape, priors, stain, spacing_um, case, domain, pair=float(cross_stain_p))
    return a, b


def appearance_scene(rng, scene: Scene, priors=None, domain=DOMAIN, cross_stain_p=0.25) -> Scene:
    """The scene of a second render of ``scene``'s tissue: same grid, size and density; tissue level and contrast
    drawn again (from another stain's priors with probability ``cross_stain_p``)."""
    st = scene.stain
    if rng.random() < cross_stain_p:
        others = [s for s in STAINS if s != st]
        st = others[int(rng.integers(len(others)))]
    g = grids(priors, st, domain.max_voxel_um)
    near = min(g, key=lambda t: abs(math.log(t[0][2] / scene.spacing_um[2])))
    _, p01, p50, p99 = near
    p50 = p50 + float(rng.normal(0, 0.5))
    fb = FALLBACK[st]
    c = max(_prior(priors, st, "contrast_log", fb["contrast_log"]), 0.15) * _logu(rng, domain.contrast_factor)
    return Scene(st, scene.spacing_um, scene.shape, float(p01), float(p50), float(p99), scene.diameter_um,
                 scene.density_per_mm3, float(c))


def _generate(seed, shape, priors, stain, spacing_um, case, domain, pair=None):
    rng = np.random.default_rng(np.random.SeedSequence([int(seed), 157]))
    row = layout = None
    if case is not None:
        if isinstance(case, tuple):
            row, layout = dict(case[0]), case[1]
        else:
            kinds = (case,) if isinstance(case, str) else tuple(case)
            row, layout = random_case(rng, shape[0], kinds)
    full_shape = tuple(shape)
    if row is not None and layout == "compact" and row.get("gap_kind") == "stride":
        s = int(row["stride"])
        full_shape = (shape[0] * s, *shape[1:])
        row["kept_planes"] = ";".join(map(str, range(int(row["kept_planes"].split(";")[0]), full_shape[0], s)))
    scene = draw_scene(rng, full_shape, priors, stain, spacing_um, domain)
    geo = render_geometry(rng, scene, domain)
    renders = [(scene, render_appearance(rng, scene, geo, domain))]
    if pair is not None:
        rng_b = np.random.default_rng(np.random.SeedSequence([int(seed), 157, 2]))
        scene_b = appearance_scene(rng_b, scene, priors, domain, pair)
        renders.append((scene_b, render_appearance(rng_b, scene_b, geo, domain)))
    sp0 = np.asarray(scene.spacing_um, np.float32)
    if row is not None:
        row = _finish_box(row, renders[0][1][0].shape, rng)
        row.update(voxel_z_um=sp0[0], voxel_y_um=sp0[1], voxel_x_um=sp0[2])
        kept = [int(k) for k in row["kept_planes"].split(";")]
        if len(kept) > 1:
            row["plane_spacing_um"] = float(np.diff(kept).min() * sp0[0])
    out = []
    for k, (sc, (img, inst, ves, tissue, prm, faint)) in enumerate(renders):
        p01, p99 = (float(v) for v in np.percentile(img, [1, 99]))
        obs = np.ones(img.shape, bool)
        sp = sp0
        planes = np.arange(img.shape[0])
        if row is not None:
            img, obs, planes = CS.apply_case(img, row, layout)
            inst, ves, tissue, faint = inst[planes], ves[planes], tissue[planes], faint[planes]
            sp = CS.case_spacing(row, layout)
            if layout == "compact":
                inst = relabel(inst)
        meta = dict(seed=int(seed), stain=sc.stain, spacing_um=[round(float(s), 5) for s in sp],
                    grid_spacing_um=[round(s, 5) for s in sc.spacing_um], p50=round(sc.p50, 4),
                    diameter_um=round(sc.diameter_um, 3), density_per_mm3=round(sc.density_per_mm3, 1),
                    contrast_log=round(sc.contrast_log, 4), case=None if row is None else row.get("case"),
                    layout=layout, kept_planes=None if row is None else row["kept_planes"],
                    gap_box=None if row is None else row.get("gap_box"), n_instances=int(inst.max()), **prm)
        if k:
            meta.update(render=k, geometry_stain=scene.stain)
        out.append(dict(image=np.ascontiguousarray(img, np.float32), inst=np.ascontiguousarray(inst), observed=obs,
                        faint=np.ascontiguousarray(faint),
                        spacing_um=np.asarray(sp, np.float32), p01=p01, p99=p99, vessels=ves, tissue=tissue,
                        planes=np.asarray(planes), meta=meta))
    return out


def normalize(sample):
    """The training input: the view normalization of ``hwseg.train.augment.normalize`` with the volume's own p01 / p99
    taken before any voxel was removed (missing voxels map to (0 - p01) / range, as a bank view's missing chunks do).
    Evaluation uses ``view_input`` instead, which is what the browser computes."""
    from ..train.augment import normalize as norm
    return norm(sample["image"], sample["p01"], sample["p99"])


VIEW_MIN_RANGE = 0.5      # augment.normalize's floor; the browser's VIEW_MIN_SCALE
VIEW_MIN_VOXELS = 16      # fewer voxels with data: no intensity reference (the browser's viewStatsOrNull)


def view_stats(image):
    """(p01, p99) of the log intensity over the voxels with data (> 0; 0 is "no data"), linear-interpolated
    percentiles; None when fewer than ``VIEW_MIN_VOXELS`` voxels hold data. The Python counterpart of the browser's
    ``viewStats`` (packages/runtime/src/onnx.ts; parity golden ``viewStats`` in packages/runtime/test/golden/parity.json)."""
    a = np.asarray(image, np.float32)
    a = a[a > 0].astype(np.float64)
    if a.size < VIEW_MIN_VOXELS:
        return None
    p01, p99 = np.percentile(a, [1, 99])
    return float(p01), float(p99)


def view_stats_golden(path):
    """Write the ``viewStats`` section of the runtime's parity golden (``path``: packages/runtime/test/golden/parity.json):
    fixed inputs and this function's (center, scale) = (p01, max(p99 - p01, 0.5)), rounded to 4 decimals as the browser
    rounds; the TypeScript and Python tests both check them. The other sections are kept; run prettier --write on the file
    afterwards (the repository's JSON style)."""
    import json
    rng = np.random.default_rng(157)
    cases = {
        "ramp with no-data voxels": [0.0] * 100 + [1 + k / 900 for k in range(900)],
        "log-normal, 20% no data": list(np.where(rng.random(1000) < 0.2, 0, rng.lognormal(1.8, 0.25, 1000))),
        "flat (range floor)": [4.0] * 64,
        "too few voxels with data": [0.0] * 90 + [5.0] * 10,
        "two populations": list(np.r_[rng.normal(5.0, 0.2, 700), rng.normal(8.0, 0.5, 60), np.zeros(40)]),
    }
    out = {}
    for name, vals in cases.items():
        v = [round(float(x), 4) for x in vals]
        st = view_stats(np.asarray(v, np.float32))
        out[name] = dict(values=v, stats=None if st is None else dict(
            center=round(st[0], 4), scale=round(max(st[1] - st[0], VIEW_MIN_RANGE), 4)))
    with open(path) as f:
        golden = json.load(f)
    golden["viewStats"] = out
    with open(path, "w") as f:
        f.write(json.dumps(golden, indent=2) + "\n")
    return out


def view_input(image):
    """The detector input as the browser computes it for one tile: ``image`` (log(I + 1), 0 = no data) normalized by
    its own ``view_stats``, so voxels removed from the data play no part (unlike ``normalize``, whose percentiles saw
    them). Without data: (image - 0) / 0.5, as the browser does."""
    from ..train.augment import normalize as norm
    st = view_stats(image)
    return norm(image, 0.0, VIEW_MIN_RANGE) if st is None else norm(image, st[0], st[1], VIEW_MIN_RANGE)
