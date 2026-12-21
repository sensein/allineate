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
