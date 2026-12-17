"""Rule-made targets for the issue #17 task heads (vessels; tissue excluding sulci and holes; cortex vs white matter;
cortical depth). Like ``hwseg.train.targets`` (issue #12), every target here is a weak label of source ``program``
(docs/labels/DECISION-pseudo-labels.md): training only, weighted by the pseudo-label policy, never evaluation truth.
Agreement with them is consistency with the rule, not accuracy.

- ``vessel_target``: bright tubes. A 3-D Frangi vesselness on the acquisition-normalised view (per-slab tissue median
  and robust scale, so one contrast threshold means the same thing in every view of a slab), at in-plane scales of
  1-3.4 voxels: at each pyramid level it finds the vessels that level resolves (capillaries at 4x level 0, arterioles
  at level 2, large vessels at level 4). Kept inside tissue, small components dropped. Valid on endothelial stains
  (LEC, CD31) only; elsewhere the weight is 0.

The slab-context targets (tissue excluding sulci and holes, cortex vs white matter, depth) need more context than a
view has; they come from ``hwseg.train.context``."""
from __future__ import annotations

import numpy as np

TASK_TARGETS_VERSION = "1"
# Chosen by eye on LEC views of the training split at levels 0-4 (docs/models/cards/unet3d_tasks.md); weak evidence,
# hyper-parameters to tune against human vessel labels once they exist.
VESSEL_DEFAULTS = {"scales_vox": [1.0, 1.5, 2.25, 3.4], "alpha": 0.5, "beta": 0.5, "c": 0.5, "threshold": 0.15,
                   "min_volume_vox": 12}


def provenance(tool: str, params: dict) -> dict:
    """The provenance record (hwseg.labels schema) of a target made by a rule of this module."""
    return {"source": "program", "tool": f"hwseg.train.task_targets.{tool}", "tool_version": TASK_TARGETS_VERSION,
            "params": params}


def hessian_eigs(u, sp, sigma_um):
    """Eigenvalues (sorted by magnitude, |l1| <= |l2| <= |l3|) of the scale-normalised physical Hessian of ``u`` at a
    physical scale ``sigma_um`` (sigma^2 d^2/dx_a dx_b, so responses compare across scales and voxel sizes)."""
    from scipy.ndimage import gaussian_filter
    sp = np.asarray(sp, float)
    sv = np.maximum(float(sigma_um) / sp, 0.5)
    H = np.empty(u.shape + (3, 3), np.float32)
    for a in range(3):
        for b in range(a, 3):
            order = [0, 0, 0]
            order[a] += 1
            order[b] += 1
            h = gaussian_filter(u, sv, order=order, mode="nearest") * (float(sigma_um) ** 2 / (sp[a] * sp[b]))
            H[..., a, b] = h
            H[..., b, a] = h
    ev = np.linalg.eigvalsh(H)
    idx = np.argsort(np.abs(ev), axis=-1)
    return np.take_along_axis(ev, idx, axis=-1)


def vesselness(u, sp, scales_vox=(1.0, 1.5, 2.25, 3.4), alpha=0.5, beta=0.5, c=0.5, polarity=1):
    """Frangi's tube measure, maximum over scales: bright tubes (``polarity`` 1) or dark ones (-1). Scales are in
    units of the in-plane (x) voxel, so each level looks for the tubes it resolves. ``c`` is the structure-strength
    half-point in the units of ``u``."""
    sp = np.asarray(sp, float)
    best = np.zeros(u.shape, np.float32)
    for s in scales_vox:
        ev = hessian_eigs(float(polarity) * np.asarray(u, np.float32), sp, float(s) * sp[2])
        l1, l2, l3 = np.abs(ev[..., 0]), np.abs(ev[..., 1]), np.abs(ev[..., 2])
        ra = l2 / np.maximum(l3, 1e-9)
        rb = l1 / np.sqrt(np.maximum(l2 * l3, 1e-18))
        s2 = l1 ** 2 + l2 ** 2 + l3 ** 2
        v = (1 - np.exp(-ra ** 2 / (2 * alpha ** 2))) * np.exp(-rb ** 2 / (2 * beta ** 2)) * \
            (1 - np.exp(-s2 / (2 * c ** 2)))
        v[(ev[..., 1] > 0) | (ev[..., 2] > 0)] = 0                 # bright tubes only: both large curvatures negative
        best = np.maximum(best, v.astype(np.float32))
    return best


def vessel_target(u, sp, tissue, scales_vox=(1.0, 1.5, 2.25, 3.4), alpha=0.5, beta=0.5, c=0.5, threshold=0.15,
                  min_volume_vox=12):
    """Vessel foreground (uint8) of an acquisition-normalised view ``u``: vesselness above ``threshold`` inside
    ``tissue``, components under ``min_volume_vox`` voxels dropped (isolated noise peaks)."""
    from scipy.ndimage import label
    fg = (vesselness(u, sp, scales_vox, alpha, beta, c) > float(threshold)) & np.asarray(tissue, bool)
    if not fg.any():
        return np.zeros(fg.shape, np.uint8)
    lab, _ = label(fg)
    sizes = np.bincount(lab.ravel())
    keep = sizes >= int(min_volume_vox)
    keep[0] = False
    return keep[lab].astype(np.uint8)
