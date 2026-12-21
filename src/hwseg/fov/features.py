"""Frozen features from the #12 U-Net body (run ``unet3d-inlog``) and its head outputs, per view (issue #158).

Features: the mean and standard deviation over space of every encoder stage's output (16, 32, 64, 128, 256
channels: 992 numbers), and log2 of the voxel size (z, y, x). Head outputs: the cls head's stratum probabilities
(7), the share of voxels with tissue probability > 0.5, and the share with nuclei foreground probability > 0.5.

Bank views go in whole (16 x 128 x 128) with the acquisition normalization the network was trained with. Synthetic
views are single planes, so the plane is repeated 16 times (as the #155 ``plane2d`` compact layout) and normalized
by its own median and robust scale (the acquisition statistics do not exist for them)."""
from __future__ import annotations

import numpy as np
import torch

from .. import snapshot as S


def _hooked(net):
    feats = []
    hs = [blk.register_forward_hook(lambda m, i, o: feats.append(o)) for blk in net.enc]
    return feats, hs


@torch.no_grad()
def run(net, vols, spacing_um, device, batch=16):
    """vols (N, 16, 128, 128) normalized, spacing_um (N, 3). Returns (features (N, 995), heads (N, 9))."""
    F, H = [], []
    for i in range(0, len(vols), batch):
        x = torch.as_tensor(np.asarray(vols[i:i + batch], np.float32))[:, None].to(device)
        sp = torch.as_tensor(np.log2(np.asarray(spacing_um[i:i + batch], np.float32))).to(device)
        feats, hs = _hooked(net)
        try:
            out = net(x, sp)
        finally:
            for h in hs:
                h.remove()
        f = [torch.cat([o.mean(dim=(2, 3, 4)), o.std(dim=(2, 3, 4))], 1) for o in feats]
        F.append(torch.cat(f + [sp], 1).float().cpu().numpy())
        cls = out["cls"].float().softmax(1)
        tis = (out["tissue"].float().softmax(1)[:, 1] > 0.5).float().mean(dim=(1, 2, 3))
        nuc = (torch.sigmoid(out["nuclei"].float()[:, 0]) > 0.5).float().mean(dim=(1, 2, 3))
        H.append(torch.cat([cls, tis[:, None], nuc[:, None]], 1).cpu().numpy())
    return np.concatenate(F), np.concatenate(H)


HEAD_COLS = [f"cls_{t}" for t in S.TISSUES] + ["tissue_share", "nuclei_share"]


def plane_norm(img):
    """Self-normalization of a synthetic plane in the U-Net's units: (x - median) / half the 16-84 % range."""
    x = np.asarray(img, np.float32)
    lo, med, hi = np.percentile(x, [16, 50, 84])
    return ((x - med) / max((hi - lo) / 2, 0.1)).astype(np.float32)


def pseudo_labels(heads, rows):
    """Pseudo-labels from the U-Net heads (kind pseudo, consistency only): background when under 1 % of voxels are
    tissue; cells when nuclei are valid (YO or NN, in-plane x voxel <= 5.25 um) and over 0.1 % of voxels are nuclei;
    cortex and white matter when the cls head's top stratum is that one. Others: unknown."""
    from . import labels as LB
    out = np.full((len(rows), len(LB.IDS)), np.nan, np.float32)
    ib, ic, ictx, iwm = (LB.IDS.index(k) for k in ("background", "cells", "cortex", "white_matter"))
    for n, (h, r) in enumerate(zip(heads, rows)):
        cls, tis, nuc = h[:7], h[7], h[8]
        out[n, ib] = float(tis < 0.01)
        if S.normalize_stain(r["stain"]) in ("YO", "NN") and float(r["voxel_x_um"]) <= 5.25:
            out[n, ic] = float(nuc > 0.001)
        top = S.TISSUES[int(np.argmax(cls))]
        out[n, ictx] = float(top == "cortex")
        out[n, iwm] = float(top == "white_matter")
        sc = [LB.scale_visible(lab, float(r["um_per_px"]), float(r["fov_um"])) for lab in LB.LABELS]
        out[n, ~np.asarray(sc)] = 0.0
    return out
