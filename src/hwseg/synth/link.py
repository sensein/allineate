"""2-D to 3-D: per-plane instances linked across planes into 3-D instances (issue #157).

A 2-D detector is run on every plane (the 2-D U-Net with in-plane kernels runs on a whole stack at once; each plane
is decoded separately with ``hwseg.train.targets.decode_instances``). Instances of consecutive planes are then paired
one-to-one by maximal overlap (Hungarian on IoU, pairs under ``min_iou`` rejected), and paired instances are merged
with a union-find into 3-D tracks. Plane spacing matters: with compact sparse stacks (spacing up to 8x the voxel)
a nucleus may sit on one plane only, and linking then degrades gracefully to per-plane instances.

With ``observed`` (the case's observed-voxel mask), a track skips a plane with no data (masked layouts): planes
whose observed share is below 0.5 are left out, and the next observed plane is linked to the last observed one."""
from __future__ import annotations

import numpy as np

from ..train.targets import decode_instances


def decode_planes(fg, dist, spacing_um, fg_thr=0.5, seed_thr=0.6, min_area_um2=12.0):
    """Per-plane 2-D instances (z, y, x) uint32 with ids unique over the stack."""
    sp2 = np.array([1.0, float(spacing_um[1]), float(spacing_um[2])])
    out = np.zeros(fg.shape, np.uint32)
    nxt = 0
    for z in range(fg.shape[0]):
        lab = decode_instances(fg[z:z + 1], dist[z:z + 1], sp2, fg_thr, seed_thr, min_volume_um3=min_area_um2)
        lab = lab.astype(np.uint32)
        lab[lab > 0] += nxt
        nxt = int(lab.max(initial=nxt))
        out[z:z + 1] = lab
    return out


def _find(parent, a):
    while parent[a] != a:
        parent[a] = parent[parent[a]]
        a = parent[a]
    return a


def link(planes_lab, min_iou=0.2, observed=None):
    """3-D instances (uint16, compact ids) from per-plane labels with stack-unique ids."""
    from scipy.optimize import linear_sum_assignment

    from .metrics import iou_matrix
    lab = np.asarray(planes_lab)
    n = int(lab.max(initial=0))
    parent = np.arange(n + 1)
    zs = [z for z in range(lab.shape[0]) if observed is None or np.asarray(observed[z]).mean() >= 0.5]
    for za, zb in zip(zs[:-1], zs[1:]):
        a, b = lab[za], lab[zb]
        ia, ib = np.unique(a[a > 0]), np.unique(b[b > 0])
        if not ia.size or not ib.size:
            continue
        ra = np.zeros(int(a.max()) + 1, np.int64)
        ra[ia] = np.arange(1, ia.size + 1)
        rb = np.zeros(int(b.max()) + 1, np.int64)
        rb[ib] = np.arange(1, ib.size + 1)
        m, _, _ = iou_matrix(ra[a], rb[b])
        r, c = linear_sum_assignment(-m)
        for i, j in zip(r, c):
            if m[i, j] >= min_iou:
                pa, pb = _find(parent, int(ia[i])), _find(parent, int(ib[j]))
                if pa != pb:
                    parent[max(pa, pb)] = min(pa, pb)
    roots = np.array([_find(parent, i) for i in range(n + 1)])
    from .generator import relabel
    return relabel(roots[lab])


def detect_2d_to_3d(fg, dist, spacing_um, observed=None, fg_thr=0.5, seed_thr=0.6, min_iou=0.2):
    return link(decode_planes(fg, dist, spacing_um, fg_thr, seed_thr), min_iou, observed)
