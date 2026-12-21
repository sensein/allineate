"""Synthetic views with known visibility truth (issue #158).

Two generators, both pure functions of a seed:

* ``coarse_view``: a procedural 2-D brain section in physical units (millimeters), rendered at any pixel size from
  0.5 to 2000 um/px into a 128 x 128 view. Scenes: a whole brain (two folded hemispheres with cortex, white matter and
  a striatum with striae, a brainstem and a foliated cerebellum), one hemisphere, a cerebellum alone, a brainstem
  alone. Cortex carries six laminae (cell-density bands); gray matter carries cells (blobs of 6-9 um) and all tissue
  carries vessels (tubes of 6-80 um). Features smaller than about two pixels fade into their region's mean
  (``_att``), which stands in for the partial-volume averaging of a real pyramid level. Three stain styles: nuclear
  (gray matter bright), fiber (white matter bright), vessel (bright vessel walls).
* ``fine_view``: the middle plane of a ``hwseg.synth.generator`` volume (issue #157: 000108-like nuclei, vessels and
  tissue edge at in-plane voxels of 5.25 um or less).

Truth is the label's content condition (``labels.FovLabel.content``) on the rendered masks and its scale rule.
It is truth about these phantoms, not about brains: accuracy measured on them says the model reads scale and
phantom content, nothing about 000108 anatomy."""
from __future__ import annotations

import math

import numpy as np

from . import labels as LB

OUT, CTX, WM, STR, STRIAE, CB_CTX, CB_WM, BS = range(8)
GRAY = (CTX, STR, CB_CTX, BS)
TISSUE = (CTX, WM, STR, STRIAE, CB_CTX, CB_WM, BS)
SCENES = ("brain", "hemisphere", "cerebellum", "brainstem")
STYLES = ("nuclear", "fiber", "vessel")
LAYER_EDGES = (0.0, 0.1, 0.3, 0.45, 0.6, 0.8, 1.0)          # fractions of cortical depth, layers I-VI
LAYER_DENSITY = (0.25, 1.2, 0.85, 1.3, 0.9, 1.05)
SEED_SALT = 158


def _att(size_um, p):
    """How much of a feature of ``size_um`` survives at ``p`` um/px: 0 below 0.7 px, 1 above 2 px."""
    return float(np.clip((size_um / p - 0.7) / 1.3, 0.0, 1.0))


class Scene:
    """Structures of one scene, in millimeters. Each structure is an ellipse (cx, cy, a, b) with a folded border."""

    def __init__(self, kind, rng):
        if kind not in SCENES:
            raise ValueError(f"scene {kind!r}: one of {SCENES}")
        self.kind = kind
        self.T = float(rng.uniform(2.0, 3.5))                 # cortical thickness, mm
        self.fold = float(rng.uniform(0.07, 0.12))
        self.k = (int(rng.integers(30, 45)), int(rng.integers(60, 85)))
        self.phi = rng.uniform(0, 2 * np.pi, 4)
        self.striae_angle = float(rng.uniform(0, np.pi))
        self.striae_period = float(rng.uniform(0.5, 0.9))   # mm
        self.folia_period = float(rng.uniform(1.0, 1.6))    # mm
        self.hemis, self.bs, self.cb = [], None, None
        if kind == "brain":
            self.hemis = [(-36.0, 15.0, 33.0, 65.0, -1), (36.0, 15.0, 33.0, 65.0, 1)]
            self.bs, self.cb = (0.0, -58.0, 11.0, 13.0), (0.0, -96.0, 46.0, 22.0)
        elif kind == "hemisphere":
            self.hemis = [(0.0, 0.0, 33.0, 65.0, 1)]
        elif kind == "cerebellum":
            self.cb = (0.0, 0.0, 46.0, 22.0)
        else:
            self.bs = (0.0, 0.0, 11.0, 13.0)
        xs = [h[0] - h[2] * 1.15 for h in self.hemis] + [h[0] + h[2] * 1.15 for h in self.hemis]
        ys = [h[1] - h[3] * 1.15 for h in self.hemis] + [h[1] + h[3] * 1.15 for h in self.hemis]
        for e in (self.bs, self.cb):
            if e:
                xs += [e[0] - e[2] * 1.1, e[0] + e[2] * 1.1]
                ys += [e[1] - e[3] * 1.1, e[1] + e[3] * 1.1]
        self.bbox = (min(xs), min(ys), max(xs), max(ys))
        self._pts = {}

    # -------------------------------------------------------------------------------------------- region maps
    def _folded(self, x, y, e, amp):
        cx, cy, a, b = e[:4]
        u, v = (x - cx) / a, (y - cy) / b
        rho, th = np.hypot(u, v), np.arctan2(v, u)
        rb = 1 + amp * (0.6 * np.sin(self.k[0] * th + self.phi[0]) + 0.4 * np.sin(self.k[1] * th + self.phi[1]))
        R = np.hypot(a * np.cos(th), b * np.sin(th))
        return (rb - rho) * R, rho, th                       # depth below the folded border (mm), rho, angle

    def regions(self, x, y):
        """(codes, cortical depth fraction) at points x, y (mm)."""
        code = np.zeros(x.shape, np.uint8)
        depth = np.full(x.shape, -1.0, np.float32)
        for h in self.hemis:
            d, rho, th = self._folded(x, y, h, self.fold)
            inside = d > 0
            ctx = inside & (d < self.T)
            code[inside] = WM
            code[ctx] = CTX
            depth[ctx] = (d[ctx] / self.T).astype(np.float32)
            cx, cy, a, b, side = h
            sx, sy, sa, sb = cx - side * 0.35 * a, cy + 0.1 * b, 0.25 * a, 0.22 * b
            st = inside & (((x - sx) / sa) ** 2 + ((y - sy) / sb) ** 2 < 1)
            ca, sa_ = math.cos(self.striae_angle), math.sin(self.striae_angle)
            ph = ((x * ca + y * sa_) / self.striae_period) % 1.0
            code[st] = STR
            code[st & (ph < 0.35)] = STRIAE
        if self.bs:
            d, rho, th = self._folded(x, y, self.bs, 0.02)
            code[d > 0] = BS
        if self.cb:
            d, rho, th = self._folded(x, y, self.cb, 0.03)
            inside = d > 0
            s = d + 1.5 * np.sin(5 * th + self.phi[2])
            fol = np.sin(2 * np.pi * s / self.folia_period) > -0.3
            code[inside] = CB_WM
            code[inside & fol & (rho > 0.3)] = CB_CTX
        return code, depth

    def structure_points(self, name, n=3000):
        """Points (mm) inside a structure, for the containment of coarse labels: ``brain``, ``hemi<i>``, ``bs``."""
        if name in self._pts:
            return self._pts[name]
        rng = np.random.default_rng(12345)
        if name == "brain":
            x0, y0, x1, y1 = self.bbox
        elif name == "bs":
            cx, cy, a, b = self.bs
            x0, y0, x1, y1 = cx - a * 1.1, cy - b * 1.1, cx + a * 1.1, cy + b * 1.1
        else:
            cx, cy, a, b, _ = self.hemis[int(name[4:])]
            x0, y0, x1, y1 = cx - a * 1.2, cy - b * 1.2, cx + a * 1.2, cy + b * 1.2
        xs, ys = rng.uniform(x0, x1, 8 * n), rng.uniform(y0, y1, 8 * n)
        code, _ = self.regions(xs, ys)
        if name == "brain":
            keep = code > 0
        elif name == "bs":
            keep = code == BS
        else:
            cx, cy, a, b, _ = self.hemis[int(name[4:])]
            keep = (code > 0) & (code != BS) & (code != CB_CTX) & (code != CB_WM) & (np.abs(xs - cx) < a * 1.2)
        pts = np.stack([xs[keep], ys[keep]], 1)[:n]
        self._pts[name] = pts
        return pts


def _hash_uniform(ix, iy, salt, k=1):
    """Deterministic uniforms in [0, 1) per integer grid cell (a counter-based hash, no state)."""
    h = (ix.astype(np.int64) * 73856093) ^ (iy.astype(np.int64) * 19349663) ^ (int(salt) * 83492791)
    out = []
    for j in range(k):
        v = (h * (2654435761 + 2 * j) + 1013904223 * (j + 1)) & 0xFFFFFFFF
        v = (v ^ (v >> 15)) * 2246822519 & 0xFFFFFFFF
        v = v ^ (v >> 13)
        out.append((v & 0xFFFFFF) / float(0x1000000))
    return out


def _cells(x_um, y_um, salt, spacing=22.0):
    """Blob field in [0, 1] (nuclei of 6-9 um on a jittered grid; occupancy drawn per site) and its site uniforms."""
    gx, gy = np.floor(x_um / spacing), np.floor(y_um / spacing)
    best = np.zeros(x_um.shape, np.float32)
    occ_u = None
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            ix, iy = gx + dx, gy + dy
            jx, jy, r, o = _hash_uniform(ix, iy, salt, 4)
            cx, cy = (ix + 0.15 + 0.7 * jx) * spacing, (iy + 0.15 + 0.7 * jy) * spacing
            rad = 3.0 + 1.5 * r
            v = np.clip(1.2 - np.hypot(x_um - cx, y_um - cy) / rad, 0, 1).astype(np.float32)
            take = v > best
            best = np.where(take, v, best)
            occ_u = o if occ_u is None else np.where(take, o, occ_u)
    return np.clip(best, 0, 1), occ_u


def _vessels(x_um, y_um, salt, spacing=350.0):
    """Tube field in [0, 1]: one straight segment of radius 3-40 um per grid cell."""
    gx, gy = np.floor(x_um / spacing), np.floor(y_um / spacing)
    best = np.zeros(x_um.shape, np.float32)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            ix, iy = gx + dx, gy + dy
            jx, jy, ang, r = _hash_uniform(ix, iy, salt + 7, 4)
            cx, cy = (ix + jx) * spacing, (iy + jy) * spacing
            t = ang * np.pi
            ux, uy = np.cos(t), np.sin(t)
            px, py = x_um - cx, y_um - cy
            along = px * ux + py * uy
            dist = np.abs(-px * uy + py * ux)
            rad = 3.0 * (40.0 / 3.0) ** r
            v = np.clip(1.0 - dist / rad, 0, 1) * (np.abs(along) < spacing * 0.9)
            best = np.maximum(best, v.astype(np.float32))
    return best


BASE = {  # region intensity (log units above background) per style
    "nuclear": {CTX: 1.0, WM: 0.45, STR: 0.9, STRIAE: 0.45, CB_CTX: 1.25, CB_WM: 0.45, BS: 0.7},
    "fiber": {CTX: 0.45, WM: 1.0, STR: 0.55, STRIAE: 1.0, CB_CTX: 0.5, CB_WM: 1.0, BS: 0.85},
    "vessel": {CTX: 0.6, WM: 0.45, STR: 0.6, STRIAE: 0.45, CB_CTX: 0.65, CB_WM: 0.45, BS: 0.55},
}


def _render(scene, cx, cy, p, style, rng, n=LB.VIEW_PX, ss=2):
    """Image (n, n) in log units and the supersampled region codes, at centre (cx, cy) mm and p um/px."""
    m = n * ss
    off = (np.arange(m) + 0.5) / ss - n / 2
    X, Y = np.meshgrid(cx + off * p / 1000.0, cy + off * p / 1000.0)   # mm; rows are y
    code, depth = scene.regions(X, Y)
    base = np.zeros(code.shape, np.float32)
    for c, v in BASE[style].items():
        base[code == c] = v
    salt = int(rng.integers(1 << 30))
    ctx = code == CTX
    a_lam = _att(200.0, p)
    if a_lam > 0 and ctx.any() and style == "nuclear":
        lay = np.ones(code.shape, np.float32)
        idx = np.clip(np.searchsorted(LAYER_EDGES, depth[ctx], side="right") - 1, 0, 5)
        lay[ctx] = np.asarray(LAYER_DENSITY, np.float32)[idx]
        base = base * (1 + (lay - 1) * a_lam)
    Xu, Yu = X * 1000.0, Y * 1000.0
    a_cell = _att(7.5, p)
    gray = np.isin(code, GRAY)
    if a_cell > 0 and gray.any() and style != "fiber":
        blob, occ = _cells(Xu, Yu, salt)
        dens = np.full(code.shape, 0.6, np.float32)
        if ctx.any():
            idx = np.clip(np.searchsorted(LAYER_EDGES, depth[ctx], side="right") - 1, 0, 5)
            dens[ctx] = 0.6 * np.asarray(LAYER_DENSITY, np.float32)[idx]
        field = blob * (occ < dens)
        mean = 0.12 * dens
        base = np.where(gray, base * (1 + 1.6 * (field - mean) * a_cell), base)
    a_ves = _att(20.0, p)
    tissue = code > 0
    if a_ves > 0 and tissue.any():
        ves = _vessels(Xu, Yu, salt)
        a_v = np.clip((ves > 0) * 1.0, 0, 1)
        if style == "vessel":
            base = np.where(tissue, base + 0.9 * ves * a_ves, base)
        else:
            base = np.where(tissue, base * (1 - 0.6 * ves * a_ves), base)
        del a_v
    img = base.reshape(n, ss, n, ss).mean((1, 3))
    return img, code


def _finish(img, rng):
    """Background offset, smooth bias, noise and a gamma: log-like intensities with the bank's view statistics."""
    n = img.shape[0]
    g = float(rng.uniform(0.7, 1.4))
    img = np.maximum(img, 0) ** g * float(rng.uniform(1.0, 2.5))
    yy, xx = np.mgrid[0:n, 0:n] / n
    bias = float(rng.uniform(-0.3, 0.3)) * (xx - 0.5) + float(rng.uniform(-0.3, 0.3)) * (yy - 0.5)
    img = img + bias * (img > 0.05) + float(rng.uniform(1.5, 3.0))
    img = img + rng.normal(0, float(rng.uniform(0.02, 0.12)), img.shape)
    return img.astype(np.float32)


def truth_coarse(scene, code, cx, cy, p, n=LB.VIEW_PX):
    """{label: 0/1}: content conditions on the rendered codes, and the scale rules."""
    frac = np.bincount(code.ravel(), minlength=8) / code.size
    half = n * p / 2000.0
    x0, x1, y0, y1 = cx - half, cx + half, cy - half, cy + half

    def contained(name):
        pts = scene.structure_points(name)
        if not len(pts):
            return 0.0
        return float(((pts[:, 0] >= x0) & (pts[:, 0] <= x1) & (pts[:, 1] >= y0) & (pts[:, 1] <= y1)).mean())

    tissue = float(frac[list(TISSUE)].sum())
    content = dict(
        whole_brain=scene.kind == "brain" and contained("brain") >= 0.8,
        hemisphere=any(contained(f"hemi{i}") >= 0.8 for i in range(len(scene.hemis))),
        brainstem=scene.bs is not None and contained("bs") >= 0.8,
        cerebellum=frac[CB_CTX] + frac[CB_WM] >= 0.05,
        cortex=frac[CTX] >= 0.02,
        white_matter=frac[WM] + frac[CB_WM] >= 0.02,
        striatum=frac[STR] + frac[STRIAE] >= 0.02,
        laminae=frac[CTX] >= 0.05,
        cells=float(frac[list(GRAY)].sum()) >= 0.02,
        vessels=tissue >= 0.02,
        background=tissue < 0.01,
    )
    fov = n * p
    return {k: int(bool(content[k]) and LB.scale_visible(k, p, fov)) for k in LB.IDS}, tissue


def coarse_params(seed):
    """The drawn parameters of coarse view ``seed`` (a mixture: half uniform over log pixel size and scene, half aimed
    at one label's visible range and centred on its structure)."""
    rng = np.random.default_rng(np.random.SeedSequence([int(seed), SEED_SALT]))
    kind = SCENES[int(rng.choice(4, p=[0.4, 0.3, 0.15, 0.15]))]
    scene = Scene(kind, rng)
    style = STYLES[int(rng.choice(3, p=[0.5, 0.25, 0.25]))]
    x0, y0, x1, y1 = scene.bbox
    if rng.random() < 0.5:
        lp = rng.uniform(math.log10(0.5), math.log10(2000.0))
        cx, cy = rng.uniform(x0 - 0.2 * (x1 - x0), x1 + 0.2 * (x1 - x0)), rng.uniform(y0 - 0.2 * (y1 - y0),
                                                                                       y1 + 0.2 * (y1 - y0))
    else:
        lab = LB.LABELS[int(rng.integers(len(LB.LABELS)))]
        lo = math.log10(max(lab.min_fov_um / LB.VIEW_PX, 0.5))
        hi = math.log10(min(lab.max_um_per_px, 2000.0))
        lp = rng.uniform(lo, hi) if hi > lo else hi
        if lab.group == "coarse" or lab.id == "background":
            cx, cy = (x0 + x1) / 2 + rng.normal(0, 0.1 * (x1 - x0)), (y0 + y1) / 2 + rng.normal(0, 0.1 * (y1 - y0))
            if lab.id == "background":
                cx += (x1 - x0) * rng.choice([-1, 1]) * rng.uniform(0.7, 1.2)
        else:
            want = {"cortex": (CTX,), "white_matter": (WM, CB_WM), "striatum": (STR, STRIAE), "laminae": (CTX,),
                    "cells": GRAY, "vessels": TISSUE, "cerebellum": (CB_CTX, CB_WM)}.get(lab.id, TISSUE)
            xs, ys = rng.uniform(x0, x1, 4000), rng.uniform(y0, y1, 4000)
            code, _ = scene.regions(xs, ys)
            hit = np.flatnonzero(np.isin(code, want))
            j = int(hit[int(rng.integers(len(hit)))]) if len(hit) else 0
            cx, cy = float(xs[j]), float(ys[j])
    return dict(seed=int(seed), scene=kind, style=style, um_per_px=float(10 ** lp), cx_mm=float(cx),
                cy_mm=float(cy)), scene, rng


def coarse_view(seed):
    """One coarse synthetic view: dict(image (128, 128) log units, labels {id: 0/1}, params, tissue_fraction)."""
    prm, scene, rng = coarse_params(seed)
    img, code = _render(scene, prm["cx_mm"], prm["cy_mm"], prm["um_per_px"], prm["style"], rng)
    lab, tissue = truth_coarse(scene, code, prm["cx_mm"], prm["cy_mm"], prm["um_per_px"])
    return dict(image=_finish(img, rng), labels=lab, params=prm, tissue_fraction=tissue)


def fine_view(seed, priors=None):
    """The middle plane of a #157 synthetic volume (``hwseg.synth.generator``), with its truth. ``volume`` is the
    whole (16, 128, 128) volume (for 3-D features)."""
    from ..synth import generator as G
    s = G.generate(int(seed), priors=priors)
    vol = s["image"]
    z = vol.shape[0] // 2
    sz, sy, sx = (float(v) for v in s["spacing_um"])
    p, fov = LB.pixel_um(sy, sx), LB.fov_um(sy, sx, vol.shape[1:])
    tissue = float(np.asarray(s["tissue"])[z].mean()) if s.get("tissue") is not None else 1.0
    inst = np.asarray(s["inst"])[z]
    ves = np.asarray(s["vessels"])[z] if s.get("vessels") is not None else np.zeros_like(inst)
    content = dict(cells=(inst > 0).mean() >= 0.002, vessels=(ves > 0).mean() >= 0.002 and tissue >= 0.02,
                   background=tissue < 0.01)
    lab = {k: int(bool(content.get(k, False)) and LB.scale_visible(k, p, fov)) for k in LB.IDS}
    prm = dict(seed=int(seed), scene="fine", style=str(s["meta"].get("stain", "")), um_per_px=p,
               voxel_um=[sz, sy, sx], cx_mm=0.0, cy_mm=0.0)
    return dict(image=vol[z].astype(np.float32), volume=vol.astype(np.float32), labels=lab, params=prm,
                tissue_fraction=tissue, p01=float(s["p01"]), p99=float(s["p99"]))
