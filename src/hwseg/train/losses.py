"""Losses for the U-Net heads (issue #12). Dense terms are weighted per voxel by the pseudo-label policy and validity
masks (``hwseg.train.targets``) and normalised by the sum of the weights, so the policy's source weights act as
relative weights between label sources (human 1.0, program 0.1, ...) and voxels with weight 0 (no data, outside a
rule's valid range, padding) do not count. A term whose batch has no weight is 0 but stays in the graph.

Consequence (review of PR #60, follow-up 5): the source weight is relative only. While every target is a rule-made
pseudo-label (source ``program``, weight 0.1, true of every run so far), the 0.1 cancels in ``_wmean`` and each term
is the plain mean over valid voxels, exactly as with weight 1.0; the pseudo-label weight changes nothing until human
labels (1.0) share a batch with pseudo-labels. Kept as is: a fixed denominator would scale every head's loss and
learning rate with the label mix and change #12's recipe. A constant weight moves the soft Dice terms only through
their smoothing constant (eps = 1 against weight sums over many voxels).

Terms: ``cls`` cross-entropy on the view-level stratum (as #11, unweighted); ``tissue`` cross-entropy (+ soft Dice
on the tissue class); ``nuclei`` binary cross-entropy on the foreground (+ soft Dice); ``dist`` binary
cross-entropy of the distance logit against the normalized distance target (0 outside nuclei). Issue #17:
``vessels`` binary cross-entropy (+ soft Dice) on the vessel foreground; ``tissue_sulci`` cross-entropy (+ soft
Dice on sulcus/hole and tissue); ``cortex_wm`` binary cross-entropy (white matter vs cortex, inside tissue);
``depth`` binary cross-entropy against the relative depth (a soft target in [0, 1], inside cortex)."""
from __future__ import annotations

import torch
import torch.nn.functional as F


def _wmean(loss, w):
    s = w.sum()
    return (loss * w).sum() / s.clamp(min=1e-6), s


def soft_dice(p, t, w, eps=1.0):
    """1 - weighted batch Dice of probabilities ``p`` against binary ``t``."""
    inter = (w * p * t).sum()
    return 1 - (2 * inter + eps) / ((w * p).sum() + (w * t).sum() + eps)


def dense_terms(heads: dict, batch: dict, dice: bool = True) -> dict:
    """Loss terms of the dense heads present in both ``heads`` (model output) and ``batch`` (targets)."""
    terms = {}
    if "tissue" in heads and "tissue" in batch:
        lg, t, w = heads["tissue"].float(), batch["tissue"].long(), batch["tissue_w"].float()
        loss, s = _wmean(F.cross_entropy(lg, t, reduction="none"), w)
        if dice:
            loss = loss + soft_dice(lg.softmax(1)[:, 1], t.float(), w) * (s > 0)
        terms["tissue"] = loss
    if "nuclei" in heads and "nuc_fg" in batch:
        lg, t, w = heads["nuclei"].float(), batch["nuc_fg"].float(), batch["nuc_w"].float()
        loss, s = _wmean(F.binary_cross_entropy_with_logits(lg[:, 0], t, reduction="none"), w)
        if dice:
            loss = loss + soft_dice(torch.sigmoid(lg[:, 0]), t, w) * (s > 0)
        terms["nuclei"] = loss
        terms["dist"], _ = _wmean(F.binary_cross_entropy_with_logits(lg[:, 1], batch["nuc_dist"].float(),
                                                                     reduction="none"), w)
    if "vessels" in heads and "ves_fg" in batch:                # issue #17
        lg, t, w = heads["vessels"].float()[:, 0], batch["ves_fg"].float(), batch["ves_w"].float()
        loss, s = _wmean(F.binary_cross_entropy_with_logits(lg, t, reduction="none"), w)
        if dice:
            loss = loss + soft_dice(torch.sigmoid(lg), t, w) * (s > 0)
        terms["vessels"] = loss
    if "tissue_sulci" in heads and "tsul" in batch:          # 3 classes: exterior, sulcus or hole, tissue
        lg, t, w = heads["tissue_sulci"].float(), batch["tsul"].long(), batch["tsul_w"].float()
        loss, s = _wmean(F.cross_entropy(lg, t, reduction="none"), w)
        if dice:                                              # Dice on the two minority classes' union of evidence
            p = lg.softmax(1)
            loss = loss + 0.5 * (soft_dice(p[:, 1], (t == 1).float(), w) + soft_dice(p[:, 2], (t == 2).float(), w)) * (s > 0)
        terms["tissue_sulci"] = loss
    if "cortex_wm" in heads and "cwm" in batch:
        lg, t, w = heads["cortex_wm"].float()[:, 0], batch["cwm"].float(), batch["cwm_w"].float()
        terms["cortex_wm"], _ = _wmean(F.binary_cross_entropy_with_logits(lg, t, reduction="none"), w)
    if "depth" in heads and "dep" in batch:                   # soft target in [0, 1], as the nuclei distance
        lg, t, w = heads["depth"].float()[:, 0], batch["dep"].float(), batch["dep_w"].float()
        terms["depth"], _ = _wmean(F.binary_cross_entropy_with_logits(lg, t, reduction="none"), w)
    return terms


def total(heads: dict, batch: dict, cfg: dict, cls_loss=None):
    """(total loss, {term: value}) with ``loss.head_weights``. ``cls_loss`` is the view-level criterion (or None)."""
    terms = dense_terms(heads, batch, bool(cfg["loss"]["dice"]))
    if cls_loss is not None and "cls" in heads:
        terms["cls"] = cls_loss(heads["cls"].float(), batch["y"])
    hw = cfg["loss"]["head_weights"]
    loss = sum(float(hw.get(k, 1.0)) * v for k, v in terms.items())
    return loss, terms
