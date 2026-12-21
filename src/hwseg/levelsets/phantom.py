"""Synthetic curved cortex with known equivolume layers (issue #156).

A cortical shell between two concentric spheres or cylinders, in a (z, y, x) grid with physical voxel sizes. The
true equidistant and equivolume depths are analytic:

- ``crown`` (a gyral crown: white matter inside, pial surface outside, radii r_wm < r_pial):
  equidistant ``(r_pial - r) / (r_pial - r_wm)``; equivolume ``(r_pial^n - r^n) / (r_pial^n - r_wm^n)``;
- ``fundus`` (a sulcal fundus: sulcal CSF inside, white matter outside, r_pial < r_wm):
  equidistant ``(r - r_pial) / (r_wm - r_pial)``; equivolume ``(r^n - r_pial^n) / (r_wm^n - r_pial^n)``;
- ``slab``: a flat cortex (equidistant = equivolume), tilted so its boundaries are not grid aligned.

n = 3 for spheres, 2 for cylinders (axis along z, so the curvature is in-plane, as in a thin light-sheet slab).
Probabilities are partial-volume maps (a logistic of the signed distance with a width of ``blur_vox`` voxels) plus
optional Gaussian noise from a seeded generator, so phantoms are deterministic."""
from __future__ import annotations

import numpy as np
from scipy import ndimage as ndi

KINDS = ("sphere", "cylinder", "slab")
SIDES = ("crown", "fundus")


def _coords(shape, spacing, center):
    zz, yy, xx = np.meshgrid(*(np.arange(n, dtype=np.float64) * s for n, s in zip(shape, spacing)), indexing="ij")
    c = np.asarray(center, np.float64)
    return zz - c[0], yy - c[1], xx - c[2]


def _prob(sd, width, rng, noise):
    """P(inside) from a signed distance (negative inside): logistic partial volume, optional noise, clipped."""
    p = 1.0 / (1.0 + np.exp(np.clip(sd / max(width, 1e-9), -50, 50)))
    if noise:
        p = p + rng.normal(0, noise, p.shape)
    return np.clip(p, 0.0, 1.0)


def make_shell(kind="sphere", side="crown", shape=(48, 64, 64), spacing=(1.0, 1.0, 1.0), r_pial=None, r_wm=None,
               center=None, blur_vox=0.5, noise=0.0, seed=0, tilt=(0.2, 0.3)):
    """Phantom dict: ``p_tissue`` (tissue = gray + white matter), ``p_wm``, ``sd_pial`` / ``sd_wm`` (true signed
    distances, um, negative inside), ``gm`` (true gray matter), ``valid`` (gray matter whose true column has both
    ends inside the box: the voxels where depth can be scored), ``depth_equidist`` / ``depth_equivol`` (true depths,
    0 pial to 1 white matter, NaN outside the gray matter), ``spacing``, and the parameters."""
    if kind not in KINDS or side not in SIDES:
        raise ValueError(f"kind in {KINDS}, side in {SIDES}")
    sp = np.asarray(spacing, np.float64)
    ext = np.asarray(shape) * sp
    rng = np.random.default_rng(seed)
    if kind == "slab":
        c = ext / 2 if center is None else np.asarray(center, np.float64)
        z, y, x = _coords(shape, sp, c)
        nrm = np.array([tilt[0], 1.0, tilt[1]])
        nrm /= np.linalg.norm(nrm)
        u = z * nrm[0] + y * nrm[1] + x * nrm[2]               # signed height along the slab normal
        thick = 0.5 * ext[1] if r_pial is None else float(r_pial)
        top, bot = -0.5 * thick, 0.5 * thick                   # pial at u = top, white matter beyond u = bot
        sd_pial, sd_wm = top - u, bot - u                      # tissue: u > top ; wm: u > bot
        depth_true = (u - top) / (bot - top)
        eqv = depth_true
        n = 1
        pos = np.stack([z, y, x]) + c.reshape(3, 1, 1, 1)
        feet = [pos + (h - u) * nrm.reshape(3, 1, 1, 1) for h in (top, bot)]
    else:
        if center is None:
            center = (ext[0] / 2, ext[1] * (0.15 if side == "crown" else 0.1), ext[2] / 2)
        z, y, x = _coords(shape, sp, center)
        r = np.sqrt(y ** 2 + x ** 2 + (z ** 2 if kind == "sphere" else 0.0))
        n = 3 if kind == "sphere" else 2
        span = float(min(ext[1], ext[2]))
        if side == "crown":
            r_wm = 0.35 * span if r_wm is None else float(r_wm)
            r_pial = 0.75 * span if r_pial is None else float(r_pial)
            sd_pial, sd_wm = r - r_pial, r - r_wm
            depth_true = (r_pial - r) / (r_pial - r_wm)
            eqv = (r_pial ** n - r ** n) / (r_pial ** n - r_wm ** n)
        else:
            r_pial = 0.25 * span if r_pial is None else float(r_pial)
            r_wm = 0.7 * span if r_wm is None else float(r_wm)
            sd_pial, sd_wm = r_pial - r, r_wm - r
            depth_true = (r - r_pial) / (r_wm - r_pial)
            eqv = (r ** n - r_pial ** n) / (r_wm ** n - r_pial ** n)
        c = np.asarray(center, np.float64)
        rr = np.maximum(r, 1e-9)
        dirs = np.stack([z if kind == "sphere" else np.zeros_like(z), y, x]) / rr
        base = np.stack([z if kind == "cylinder" else np.zeros_like(z), np.zeros_like(y), np.zeros_like(x)])
        feet = [c.reshape(3, 1, 1, 1) + base + dirs * R for R in (r_pial, r_wm)]
    lo, hi = -0.5 * sp.reshape(3, 1, 1, 1), (ext - 0.5 * sp).reshape(3, 1, 1, 1)
    valid = np.ones(tuple(shape), bool)                        # both feet of the true column inside the box
    for f in feet:
        valid &= ((f >= lo) & (f <= hi)).all(0)
    gm = (sd_pial < 0) & (sd_wm >= 0)
    w = float(blur_vox) * float(sp.min())
    out = dict(kind=kind, side=side, shape=tuple(shape), spacing=tuple(float(s) for s in sp), n=n,
               r_pial=r_pial, r_wm=r_wm, seed=seed, noise=noise, blur_vox=blur_vox,
               p_tissue=_prob(sd_pial, w, rng, noise), p_wm=_prob(sd_wm, w, rng, noise),
               sd_pial=sd_pial, sd_wm=sd_wm, gm=gm, valid=gm & valid,
               depth_equidist=np.where(gm, np.clip(depth_true, 0, 1), np.nan),
               depth_equivol=np.where(gm, np.clip(eqv, 0, 1), np.nan))
    return out


def standard_set(noise=0.05, seed=0):
    """The phantoms the tests and the design note report: spheres and cylinders, crown and fundus, a tilted slab,
    isotropic, plus a bank-like anisotropic thin slab (16 planes, y voxel 1.41 x the x voxel) with in-plane
    curvature."""
    out = []
    for kind in ("sphere", "cylinder"):
        for side in SIDES:
            out.append(make_shell(kind, side, (48, 64, 64), (1.0, 1.0, 1.0), noise=noise, seed=seed))
    out.append(make_shell("slab", "crown", (48, 64, 64), (1.0, 1.0, 1.0), noise=noise, seed=seed))
    for side in SIDES:
        out.append(make_shell("cylinder", side, (16, 128, 128), (1.0, 1.4142, 1.0), noise=noise, seed=seed))
    return out


def name(ph):
    return f"{ph['kind']}-{ph['side'] if ph['kind'] != 'slab' else 'flat'}-{'x'.join(map(str, ph['shape']))}"


# --------------------------------------------------------------------------- light-sheet artifacts (issue #188)

ARTIFACTS = ("seams", "bias", "edge", "tiles", "nodata")


def artifact_phantom(seed=0, shape=(16, 128, 128), spacing=(82.0, 116.0, 82.0), artifacts=ARTIFACTS, gm=6.1, wm=5.65,
                     bg=2.8, noise=0.12, edge_drop=0.8, edge_um=250.0, seam_rows=(40, 80, 112),
                     seam_steps=(0.25, -0.2, 0.15), bias=(0.5, 0.3), tile_step=0.4, thickness_um=2800.0,
                     tile_box=(0.55, 0.9, 0.05, 0.3), r_pial_frac=0.75):
    """A gyral crown in log counts with known gray matter, white matter and background, at bank level 5 voxel sizes
    (default 82 x 116 x 82 um, 16 planes; the view spans 10.5 x 15 mm), and the light-sheet artifacts of issue #188.

    Geometry: ``make_shell("cylinder", "crown")`` (cylinder axis along z, so the cortex is curved in-plane) with a
    cortex ``thickness_um`` thick. Clean image: background ``bg``, gray matter ``gm`` with bright blob texture
    (nuclei-like speckle, denser in gray matter), white matter ``wm`` (dimmer by ``gm - wm``, the 0.2-0.5 log units
    of the YO measurements) with streaks along the radial direction, a partial-volume blur of 0.7 voxel and Gaussian
    noise ``noise``. Artifacts (``artifacts``, any subset of ``ARTIFACTS``):

    * ``edge``: dimming toward the tissue edge, ``-edge_drop exp(-d / edge_um)`` inside the tissue (d: distance to
      the pial surface). The default drop (0.8) is larger than the gray/white difference (0.45), so a global
      threshold calls the rim "white matter", as the bank rule did at YO point B;
    * ``bias``: a slow field, linear in x and y (``bias`` log units across the view) plus a small quadratic term;
    * ``seams``: strips stacked along y with gain steps (log offsets ``seam_steps``) at ``seam_rows``;
    * ``tiles``: a rectangular block (a tile with its own gain) of ``tile_step`` log units over part of the
      background and the tissue edge, not aligned with any full row or column;
    * ``nodata``: a missing chunk (zeros) in a corner, over all planes, and one missing plane strip.

    Returns a dict: ``l`` (log counts, 0 = no data), ``labels`` (0 background, 1 gray matter, 2 white matter,
    -1 no data), ``valid``, ``sd_pial`` / ``sd_wm`` (true signed distances, um, negative inside), ``spacing``,
    ``seam_rows`` and the parameters. Deterministic for a seed. ``tile_box``: (y0, y1, x0, x1) of the tile block as
    fractions of the view; ``r_pial_frac``: pial radius as a fraction of the smaller in-plane extent (curvature).
    ``draw_geometry`` draws all of these per seed for held-out phantoms."""
    sp = np.asarray(spacing, np.float64)
    shape = tuple(int(s) for s in shape)
    rng = np.random.default_rng(seed)
    ext = np.asarray(shape) * sp
    span = float(min(ext[1], ext[2]))
    r_pial = float(r_pial_frac) * span
    base = make_shell("cylinder", "crown", shape, sp, r_pial=r_pial, r_wm=r_pial - thickness_um)
    sd_p, sd_w = base["sd_pial"], base["sd_wm"]
    lab = np.where(sd_p >= 0, 0, np.where(sd_w < 0, 2, 1)).astype(np.int8)
    from scipy import ndimage as ndi
    img = np.where(lab == 0, bg, np.where(lab == 1, gm, wm)).astype(np.float64)
    # texture: blobs (denser in gray matter) and radial streaks in white matter
    blobs = np.zeros(shape)
    dens = np.where(lab == 1, 0.02, np.where(lab == 2, 0.006, 0.0))
    blobs[rng.random(shape) < dens] = 1.0
    blobs = ndi.gaussian_filter(blobs, (0.0, 0.8, 0.8)) * 6.0
    c = np.asarray([ext[0] / 2, ext[1] * 0.15, ext[2] / 2])
    _, yy, xx = np.meshgrid(*(np.arange(n) * s - cc for n, s, cc in zip(shape, sp, c)), indexing="ij")
    ang = np.arctan2(yy, xx)
    streak = 0.12 * np.cos(ang * 90.0 + 0.3 * rng.standard_normal()) * (lab == 2)
    img = img + 0.25 * blobs + streak
    img = ndi.gaussian_filter(img, (0.0, 0.7, 0.7))
    tissue = lab > 0
    if "edge" in artifacts:
        d = np.maximum(-sd_p, 0.0)
        img = img - np.where(tissue, edge_drop * np.exp(-d / edge_um), 0.0)
    if "bias" in artifacts:
        Y = (np.arange(shape[1]) / max(shape[1] - 1, 1) - 0.5)[None, :, None]
        X = (np.arange(shape[2]) / max(shape[2] - 1, 1) - 0.5)[None, None, :]
        img = img + bias[0] * X + bias[1] * Y + 0.15 * X * Y
    rows = tuple(int(r) for r in seam_rows) if "seams" in artifacts else ()
    if rows:
        off = np.zeros(shape[1])
        for r, s in zip(rows, seam_steps):
            off[r:] += s
        img = img + off[None, :, None]
    if "tiles" in artifacts:
        fy0, fy1, fx0, fx1 = tile_box
        y0, y1, x0, x1 = int(fy0 * shape[1]), int(fy1 * shape[1]), int(fx0 * shape[2]), int(fx1 * shape[2])
        img[:, y0:y1, x0:x1] += tile_step
    img = img + noise * rng.standard_normal(shape)
    valid = np.ones(shape, bool)
    if "nodata" in artifacts:
        valid[:, -20:, -24:] = False
        valid[5, : shape[1] // 3, :] = False
    l = np.where(valid, np.maximum(img, 0.01), 0.0)
    labels = np.where(valid, lab, -1).astype(np.int8)
    return dict(l=l.astype(np.float32), labels=labels, valid=valid, sd_pial=sd_p, sd_wm=sd_w, spacing=tuple(sp),
                seam_rows=rows, artifacts=tuple(artifacts), seed=seed, gm=gm, wm=wm, bg=bg, edge_drop=edge_drop,
                edge_um=edge_um, thickness_um=thickness_um, tile_box=tuple(tile_box), r_pial_frac=r_pial_frac,
                seam_steps=tuple(seam_steps)[:len(rows)], bias=tuple(bias))


def draw_geometry(seed, shape=(16, 128, 128), thickness_um=(800.0, 3500.0)):
    """Held-out phantom parameters for ``artifact_phantom``, drawn per seed from a generator separate from the
    noise: cortical thickness (= white-matter depth below the pial surface) uniform in ``thickness_um``, edge
    falloff length log-uniform in 100-1000 um and drop 0.5-1.0 log, three seam rows anywhere in the view with steps
    of 0.1-0.3 log and random sign, a tile block of 15-35% of each in-plane extent at a random position with a step
    of +-0.2-0.5 log, a bias plane of up to 0.6 log per axis, and a pial radius of 0.6-0.9 of the smaller extent.
    Pass ``thickness_um=(150, 450)`` for white matter shallower than (or near) the 300 um edge band. Returns kwargs."""
    g = np.random.default_rng([int(seed), 188])
    ny = int(shape[1])
    rows = np.sort(g.choice(np.arange(8, ny - 8), 3, replace=False))
    steps = g.uniform(0.1, 0.3, 3) * g.choice([-1.0, 1.0], 3)
    hy, hx = g.uniform(0.15, 0.35, 2)
    y0, x0 = g.uniform(0.02, 0.98 - hy), g.uniform(0.02, 0.98 - hx)
    return dict(thickness_um=float(g.uniform(*thickness_um)), edge_um=float(np.exp(g.uniform(np.log(100), np.log(1000)))),
                edge_drop=float(g.uniform(0.5, 1.0)), seam_rows=tuple(int(r) for r in rows),
                seam_steps=tuple(float(s) for s in steps), tile_box=(float(y0), float(y0 + hy), float(x0), float(x0 + hx)),
                tile_step=float(g.uniform(0.2, 0.5) * g.choice([-1.0, 1.0])), bias=tuple(float(b) for b in g.uniform(-0.6, 0.6, 2)),
                r_pial_frac=float(g.uniform(0.6, 0.9)))


# ------------------------------------------------------------------- cell-density phantoms (issue #209)

DENSITY_PHANTOM_VERSION = "density-phantom-1 (issue #209)"
STAIN_KINDS = ("nuclear", "neuronal")
FAMILIES = ("crown", "fundus")


def draw_density_geometry(seed, family="crown"):
    """Per-seed geometry and cell content for ``density_phantom``, from a generator separate from the noise.

    Cortex ``thickness_um`` 1500-3200 um; K = 3-6 depth bands with Dirichlet(3) thickness fractions. Per band: a
    small-cell density (log-uniform 300-1500 per mm^2 of plane: glia, seen by a nuclear stain only), a large-cell
    density (log-uniform 60-1000: neurons, seen by both stains) and a large-cell diameter (13-22 um). Neighbouring
    bands differ by at least 0.3 in log large-cell density or 4 um in large-cell diameter (redrawn until they do), so
    the bands are defined by neuron density and size, nothing else. White matter: small cells (log-uniform 300-2500
    per mm^2: it can be denser than the cortex, as glial nuclei are on YO) and large cells at a fifth of the
    sparsest band's, so every cortical band has at least five times the white matter's large-cell density (the
    assumption the labels rest on); a background offset of -0.35 to +0.35 log against gray matter, so the coarse
    intensity of white matter is brighter or dimmer by seed. An edge falloff (drop 0.3-0.8 log, length 100-600 um,
    log-uniform), a bias plane of up to 0.3 log per axis, noise 0.08-0.15 log; pial radius 0.6-0.9 (crown) or
    0.15-0.35 (fundus, a sulcus) of the smaller extent. The stain kind alternates with the seed: ``nuclear`` (every
    cell visible) or ``neuronal`` (small cells at a tenth of the contrast). Returns kwargs."""
    if family not in FAMILIES:
        raise ValueError(f"family in {FAMILIES}")
    g = np.random.default_rng([int(seed), 209, FAMILIES.index(family)])
    K = int(g.integers(3, 7))
    small, large, diam = [], [], []
    for k in range(K):
        for _ in range(1000):
            lg = float(np.exp(g.uniform(np.log(60.0), np.log(1000.0))))
            dd = float(g.uniform(13.0, 22.0))
            if k == 0 or abs(np.log(lg / large[-1])) >= 0.3 or abs(dd - diam[-1]) >= 4.0:
                break
        large.append(lg)
        diam.append(dd)
        small.append(float(np.exp(g.uniform(np.log(300.0), np.log(1500.0)))))
    return dict(family=family, stain=STAIN_KINDS[int(seed) % 2], thickness_um=float(g.uniform(1500.0, 3200.0)),
                band_fractions=tuple(float(f) for f in g.dirichlet(np.full(K, 3.0))), band_small=tuple(small),
                band_large=tuple(large), band_diameter=tuple(diam),
                wm_density=float(np.exp(g.uniform(np.log(300.0), np.log(2500.0)))), wm_large=float(min(large) / 5.0),
                wm_offset=float(g.uniform(-0.35, 0.35)), edge_drop=float(g.uniform(0.3, 0.8)),
                edge_um=float(np.exp(g.uniform(np.log(100.0), np.log(600.0)))),
                bias=tuple(float(b) for b in g.uniform(-0.3, 0.3, 2)), noise=float(g.uniform(0.08, 0.15)),
                r_pial_frac=float(g.uniform(0.6, 0.9) if family == "crown" else g.uniform(0.15, 0.35)))


def _points(shape, sp, lam, rng):
    """Pixel positions of a Poisson process of intensity ``lam`` (per mm^2, per pixel), by thinning."""
    area_mm2 = shape[0] * shape[1] * sp[0] * sp[1] * 1e-6
    lmax = float(np.max(lam))
    if lmax <= 0:
        return np.zeros(0, int), np.zeros(0, int)
    n = rng.poisson(lmax * area_mm2)
    yy = rng.integers(0, shape[0], n)
    xx = rng.integers(0, shape[1], n)
    keep = rng.random(n) < lam[yy, xx] / lmax
    return yy[keep], xx[keep]


def _blur_points(shape, sp, yy, xx, d_um):
    """Points rendered as Gaussians of FWHM ``d_um`` (at least 0.6 pixel), each with a peak of about 1."""
    im = np.zeros(shape)
    np.add.at(im, (yy, xx), 1.0)
    s = (max(d_um / 2.355 / sp[0], 0.6), max(d_um / 2.355 / sp[1], 0.6))
    return ndi.gaussian_filter(im, s) * (2 * np.pi * s[0] * s[1])


def density_phantom(seed=0, family="crown", coarse_shape=(4, 96, 96), coarse_spacing=(82.048, 116.0, 82.048),
                    factor=16, nodata=True, **geom):
    """A cortex whose gray/white boundary and depth bands are defined by cell density and size (issue #209).

    The fine grid has the coarse grid's planes and ``factor`` times its in-plane sampling (default 7.25 x 5.13 um, a
    bank level 1 pixel; the coarse grid is a level 5 view). Cells are drawn per plane from Poisson processes whose
    small- and large-cell densities and large-cell diameter follow the band (``draw_density_geometry``) and rendered
    as blurred points (small 7 um, large at the band's diameter), on a background level per class (background 2.8,
    gray matter 5.4, white matter 5.4 +
    ``wm_offset`` log), with the edge falloff, a bias plane and noise in the log domain. The coarse image is the log
    of the block mean of the fine linear intensity, so its gray/white contrast comes from the cells and the
    background together and its sign changes from seed to seed. ``nodata``: a missing corner on both grids.

    Returns dict(fine, coarse, geometry, factor): each grid has ``l`` (log counts, 0 = no data), ``spacing``,
    ``labels`` (0 background, 1 gray matter, 2 white matter, -1 no data), ``sd_pial`` / ``sd_wm`` (um, negative
    inside), ``depth`` (true normalized depth 0 pial - 1 white matter, NaN outside the gray matter); the fine grid also
    ``band`` (1..K from the pial surface, 0 elsewhere) and the band boundaries in normalized depth."""
    g = dict(draw_density_geometry(seed, family), **geom)
    rng = np.random.default_rng([int(seed), 2090, FAMILIES.index(g["family"])])
    csp = np.asarray(coarse_spacing, np.float64)
    fsp = np.array([csp[0], csp[1] / factor, csp[2] / factor])
    cshape = tuple(int(s) for s in coarse_shape)
    fshape = (cshape[0], cshape[1] * factor, cshape[2] * factor)
    ext = np.asarray(cshape) * csp
    span = float(min(ext[1], ext[2]))
    r_pial = g["r_pial_frac"] * span
    if g["family"] == "crown":
        cy, cx = 0.15 * ext[1], 0.5 * ext[2]
    else:
        cy, cx = 0.2 * ext[1], 0.5 * ext[2]
    th = g["thickness_um"]

    def geo(shape_, sp_):
        yy = (np.arange(shape_[1]) + 0.5) * sp_[1] - cy
        xx = (np.arange(shape_[2]) + 0.5) * sp_[2] - cx
        r = np.sqrt(yy[:, None] ** 2 + xx[None, :] ** 2)
        if g["family"] == "crown":
            sdp, sdw = r - r_pial, r - (r_pial - th)
            t = (r_pial - r) / th
        else:
            sdp, sdw = r_pial - r, (r_pial + th) - r
            t = (r - r_pial) / th
        lab = np.where(sdp >= 0, 0, np.where(sdw < 0, 2, 1)).astype(np.int8)
        return sdp, sdw, np.where(lab == 1, np.clip(t, 0, 1), np.nan), lab

    sdp, sdw, t, lab = geo(fshape, fsp)
    edges = np.concatenate([[0.0], np.cumsum(g["band_fractions"])])
    edges[-1] = 1.0
    band = np.where(lab == 1, np.clip(np.searchsorted(edges, np.nan_to_num(t), side="right"), 1, len(edges) - 1), 0)
    lam_s = np.where(lab == 2, g["wm_density"], 0.0)
    lam_l = np.where(lab == 2, g["wm_large"], 0.0)
    diam_l = np.where(lab == 2, 13.0, 0.0)
    for k in range(1, len(edges)):
        lam_s = np.where(band == k, g["band_small"][k - 1], lam_s)
        lam_l = np.where(band == k, g["band_large"][k - 1], lam_l)
        diam_l = np.where(band == k, g["band_diameter"][k - 1], diam_l)
    dvals = sorted(set(np.unique(diam_l[lab > 0]).tolist()))
    a_small = 1.5 if g["stain"] == "nuclear" else 0.15
    a_large = 1.5
    bg = np.where(lab == 0, 2.8, np.where(lab == 1, 5.4, 5.4 + g["wm_offset"]))
    d_edge = np.maximum(-sdp, 0.0)
    Y = ((np.arange(fshape[1]) + 0.5) / fshape[1] - 0.5)[:, None]
    X = ((np.arange(fshape[2]) + 0.5) / fshape[2] - 0.5)[None, :]
    bias = g["bias"][0] * X + g["bias"][1] * Y
    fl = np.empty(fshape)
    counts = []
    for z in range(fshape[0]):
        ys, xs = _points(fshape[1:], fsp[1:], lam_s, rng)
        yl, xl = _points(fshape[1:], fsp[1:], lam_l, rng)
        s = _blur_points(fshape[1:], fsp[1:], ys, xs, 7.0)
        b = np.zeros(fshape[1:])
        dl = diam_l[yl, xl]
        for dv in dvals:
            m = dl == dv
            if m.any():
                b += _blur_points(fshape[1:], fsp[1:], yl[m], xl[m], dv)
        counts.append(dict(small=int(ys.size), large=int(yl.size)))
        lin = np.exp(bg) * (1.0 + a_small * s + a_large * b)
        lg = np.log(lin) - np.where(lab > 0, g["edge_drop"] * np.exp(-d_edge / g["edge_um"]), 0.0) + bias
        fl[z] = lg + g["noise"] * rng.standard_normal(fshape[1:])
    cl = np.log(np.exp(fl).reshape(cshape[0], cshape[1], factor, cshape[2], factor).mean((2, 4)))
    cvalid = np.ones(cshape, bool)
    if nodata:
        cvalid[:, -cshape[1] // 6:, -cshape[2] // 5:] = False
    fvalid = np.repeat(np.repeat(cvalid, factor, 1), factor, 2)
    csdp, csdw, ct, clab = geo(cshape, csp)

    def pack(l, sp_, valid, sdp_, sdw_, t_, lab_, **extra):
        lab3 = np.broadcast_to(lab_, l.shape)
        return dict(l=np.where(valid, np.maximum(l, 0.01), 0.0).astype(np.float32),
                    spacing=tuple(float(s) for s in sp_),
                    valid=valid, labels=np.where(valid, lab3, -1).astype(np.int8),
                    sd_pial=np.broadcast_to(sdp_, l.shape).copy(), sd_wm=np.broadcast_to(sdw_, l.shape).copy(),
                    depth=np.broadcast_to(t_, l.shape).copy(), **extra)
    fine = pack(fl, fsp, fvalid, sdp, sdw, t, lab,
                band=np.where(fvalid, np.broadcast_to(band, fshape), 0).astype(np.int8),
                band_edges=tuple(float(e) for e in edges), cells=counts)
    coarse = pack(cl, csp, cvalid, csdp, csdw, ct, clab)
    return dict(fine=fine, coarse=coarse, geometry=g, factor=int(factor), seed=int(seed))
