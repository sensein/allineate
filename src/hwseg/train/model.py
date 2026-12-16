"""Models for the pipeline. ``tiny3d`` is a deliberately small 3-D CNN used to prove the pipeline end to end; it is
not a segmentation model (that is #12). The voxel size (log2 um, z/y/x) can be fed in, so one network sees every
pyramid level knowing the physical scale."""
from __future__ import annotations

import torch
from torch import nn

MODELS: dict = {}


def register(name):
    def deco(cls):
        MODELS[name] = cls
        return cls
    return deco


@register("tiny3d")
class Tiny3D(nn.Module):
    def __init__(self, n_classes=7, width=16, depth=3, spacing_input=True):
        super().__init__()
        layers, c = [], 1
        for d in range(depth):
            w = width * 2 ** d
            k, s = ((1, 3, 3), (1, 2, 2)) if d == 0 else (3, 2)     # first block in-plane only (thin z patches)
            pad = (0, 1, 1) if d == 0 else 1
            layers += [nn.Conv3d(c, w, k, stride=s, padding=pad), nn.GroupNorm(min(8, w), w), nn.GELU()]
            c = w
        self.features = nn.Sequential(*layers)
        self.spacing_input = spacing_input
        self.head = nn.Sequential(nn.Linear(c + (3 if spacing_input else 0), c), nn.GELU(), nn.Linear(c, n_classes))

    def forward(self, x, spacing=None):
        h = self.features(x).mean(dim=(2, 3, 4))
        if self.spacing_input:
            h = torch.cat([h, spacing.to(h.dtype)], dim=1)
        return self.head(h)


def build(cfg, n_classes):
    m = dict(cfg["model"])
    name = m.pop("name")
    if name not in MODELS:
        raise ValueError(f"model.name {name!r}: one of {sorted(MODELS)}")
    return MODELS[name](n_classes=n_classes, **m)
