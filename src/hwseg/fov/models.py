"""Models of issue #158: a probe on frozen U-Net features and a small scale-conditioned 2-D CNN.

Both output one logit per label of ``labels.LABELS`` (multi-label, sigmoid). Training uses a masked binary
cross-entropy: unknown weak labels (NaN) carry no loss."""
from __future__ import annotations

import math

import numpy as np
import torch
from torch import nn

from . import labels as LB

N_LABELS = len(LB.LABELS)
LOGP_CENTER, LOGP_SCALE = 1.0, 1.2        # log10 um/px, centred on 10 um/px; spans 0.3-2000 um/px in about +-2


def logp_feature(um_per_px):
    return ((np.log10(np.asarray(um_per_px, np.float32)) - LOGP_CENTER) / LOGP_SCALE).astype(np.float32)


class FiLM2d(nn.Module):
    def __init__(self, c, d=32):
        super().__init__()
        self.lin = nn.Linear(d, 2 * c)
        nn.init.zeros_(self.lin.weight)
        nn.init.zeros_(self.lin.bias)

    def forward(self, h, e):
        g, b = self.lin(e).chunk(2, dim=1)
        return h * (1 + g[:, :, None, None]) + b[:, :, None, None]


class FovCNN(nn.Module):
    """Small scale-conditioned 2-D CNN. ``forward(x, logp)``: x (B, 1, 128, 128) view-normalized plane, logp (B, 1)
    the scaled log10 pixel size (``logp_feature``). Five stride-2 stages, each followed by FiLM from the pixel size,
    then global mean and max pooling concatenated with the pixel-size embedding, then a linear layer: logits (B, L)."""

    def __init__(self, widths=(16, 32, 64, 96, 128), d=32, n_labels=N_LABELS):
        super().__init__()
        self.embed = nn.Sequential(nn.Linear(1, d), nn.GELU(), nn.Linear(d, d), nn.GELU())
        stages, films, c = [], [], 1
        for w in widths:
            stages.append(nn.Sequential(nn.Conv2d(c, w, 3, 2, 1, bias=False), nn.BatchNorm2d(w), nn.GELU(),
                                        nn.Conv2d(w, w, 3, 1, 1, bias=False), nn.BatchNorm2d(w), nn.GELU()))
            films.append(FiLM2d(w, d))
            c = w
        self.stages, self.films = nn.ModuleList(stages), nn.ModuleList(films)
        self.head = nn.Sequential(nn.Dropout(0.1), nn.Linear(2 * c + d, n_labels))

    def forward(self, x, logp):
        e = self.embed(logp)
        h = x
        for st, fm in zip(self.stages, self.films):
            h = fm(st(h), e)
        g = torch.cat([h.mean(dim=(2, 3)), h.amax(dim=(2, 3)), e], dim=1)
        return self.head(g)


class Probe(nn.Module):
    """Linear (hidden=0) or one-hidden-layer MLP probe on standardized features."""

    def __init__(self, n_in, hidden=0, n_labels=N_LABELS):
        super().__init__()
        self.net = nn.Linear(n_in, n_labels) if not hidden else nn.Sequential(
            nn.Linear(n_in, hidden), nn.GELU(), nn.Dropout(0.2), nn.Linear(hidden, n_labels))

    def forward(self, f):
        return self.net(f)


def masked_bce(logits, y, pos_weight=None):
    known = torch.isfinite(y)
    t = torch.where(known, y, torch.zeros_like(y))
    loss = nn.functional.binary_cross_entropy_with_logits(logits, t, reduction="none", pos_weight=pos_weight)
    return (loss * known).sum() / known.sum().clamp(min=1)


def pos_weights(Y):
    """Per-label positive weight (negatives / positives over known labels), clipped to [1, 20]."""
    Y = np.asarray(Y, np.float32)
    pos = np.nansum(Y, 0)
    neg = np.sum(np.isfinite(Y), 0) - pos
    return np.clip(neg / np.maximum(pos, 1), 1.0, 20.0).astype(np.float32)


def _augment(x, gen, valid=None):
    """Random rot90/flip plus per-image intensity jitter (scale, offset, noise). ``valid``: an optional mask
    shaped like ``x``, rotated and flipped with it (not jittered); returned as a second value when given."""
    b = x.shape[0]
    k = int(torch.randint(0, 4, (1,), generator=gen))
    x = torch.rot90(x, k, dims=(2, 3))
    if valid is not None:
        valid = torch.rot90(valid, k, dims=(2, 3))
    if torch.rand(1, generator=gen) < 0.5:
        x = x.flip(3)
        if valid is not None:
            valid = valid.flip(3)
    s = 0.8 + 0.45 * torch.rand(b, 1, 1, 1, generator=gen)
    o = -0.2 + 0.4 * torch.rand(b, 1, 1, 1, generator=gen)
    n = 0.05 * torch.rand(b, 1, 1, 1, generator=gen)
    x = x * s.to(x) + o.to(x) + n.to(x) * torch.randn(x.shape, generator=gen).to(x)
    return x if valid is None else (x, valid)


def data_mask(x):
    """Pixels with data in a batch of CNN inputs: above the lower clip (-1, where no-data lands). Build it
    before any intensity jitter (``_augment``) moves the no-data value."""
    return x > -0.999


def display_batch(x, logp, seed, step, display=None, valid=None):
    """The shared display-like augmentations (``hwseg.train.augment.DISPLAY_SETS``, issue #181) on a batch
    (B, 1, H, W) of CNN inputs, per image on the CPU with draws seeded by (seed, step, image). ``valid``: the
    pixels with data (``data_mask`` of the input before intensity jitter, moved with any rotation/flip); without
    it, ``data_mask(x)``. The pixel size comes from ``logp``. Only pixels a transform changed are clipped to
    [-1, 2]; images no transform touched come back unchanged. The input is not modified."""
    from ..train import augment as A
    specs = A.display_specs(A.DEFAULT_DISPLAY if display is None else display)
    if not specs:
        return x
    if valid is None:
        valid = data_mask(x)
    xs = x.detach().float().cpu().clone().numpy()
    vs = valid.detach().cpu().numpy().astype(bool)
    um = 10 ** (np.asarray(logp.detach().float().cpu().numpy()).reshape(-1) * LOGP_SCALE + LOGP_CENTER)
    for i in range(xs.shape[0]):
        rng = np.random.default_rng(np.random.SeedSequence([int(seed), int(step), i, 181]))
        img = xs[i, 0][None]
        v = vs[i, 0][None]
        y, _ = A.apply(img.copy(), rng, np.array([um[i], um[i], um[i]]), specs, valid=v)
        changed = v & (y != img)
        xs[i, 0] = np.where(changed, np.clip(y, -1.0, 2.0), img)[0]
    return torch.from_numpy(xs).to(x)


def train_cnn(X, logp, Y, device, epochs=15, batch=128, lr=2e-3, seed=0, log=None, display=None):
    """Fit a FovCNN on X (N, 128, 128) float16/32, logp (N,), Y (N, L) with NaN for unknown. ``display``: the
    display-like augmentation set applied after the geometric and contrast ones (``display_batch``; ``none``:
    as before #181)."""
    torch.manual_seed(seed)
    gen = torch.Generator().manual_seed(seed)
    net = FovCNN().to(device)
    Xt = torch.as_tensor(np.asarray(X, np.float16)).to(device)
    Lt = torch.as_tensor(np.asarray(logp, np.float32)[:, None]).to(device)
    Yt = torch.as_tensor(np.asarray(Y, np.float32)).to(device)
    pw = torch.as_tensor(pos_weights(Y)).to(device)
    n = len(Xt)
    steps = epochs * max(1, n // batch)
    opt = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=1e-4)
    sch = torch.optim.lr_scheduler.OneCycleLR(opt, lr, total_steps=steps, pct_start=0.1)
    net.train()
    step = 0
    for ep in range(epochs):
        perm = torch.randperm(n, generator=gen)
        tot = 0.0
        for i in range(0, n - batch + 1, batch):
            idx = perm[i:i + batch].to(device)
            x0 = Xt[idx].float()[:, None]
            x, valid = _augment(x0, gen, data_mask(x0))
            x = display_batch(x, Lt[idx], seed, step, display, valid)
            loss = masked_bce(net(x, Lt[idx]), Yt[idx], pw)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            sch.step()
            step += 1
            tot += float(loss.detach())
        if log:
            log(f"epoch {ep + 1}/{epochs} loss {tot / max(1, n // batch):.4f}")
    net.eval()
    return net


@torch.no_grad()
def predict_cnn(net, X, logp, device, batch=512):
    out = []
    for i in range(0, len(X), batch):
        x = torch.as_tensor(np.asarray(X[i:i + batch], np.float32))[:, None].to(device)
        lp = torch.as_tensor(np.asarray(logp[i:i + batch], np.float32)[:, None]).to(device)
        out.append(torch.sigmoid(net(x, lp)).float().cpu().numpy())
    return np.concatenate(out) if out else np.zeros((0, N_LABELS), np.float32)


def train_probe(F, Y, device, hidden=0, epochs=300, lr=1e-2, wd=1e-3, seed=0):
    """Full-batch AdamW fit of a Probe on standardized features. Returns (probe, mean, std)."""
    torch.manual_seed(seed)
    F = np.asarray(F, np.float32)
    mu, sd = F.mean(0), F.std(0) + 1e-6
    Ft = torch.as_tensor((F - mu) / sd).to(device)
    Yt = torch.as_tensor(np.asarray(Y, np.float32)).to(device)
    pw = torch.as_tensor(pos_weights(Y)).to(device)
    net = Probe(F.shape[1], hidden).to(device)
    opt = torch.optim.AdamW(net.parameters(), lr=lr if not hidden else lr / 3, weight_decay=wd)
    net.train()
    for _ in range(epochs):
        loss = masked_bce(net(Ft), Yt, pw)
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
    net.eval()
    return net, mu, sd


@torch.no_grad()
def predict_probe(model, F, device):
    net, mu, sd = model
    return torch.sigmoid(net(torch.as_tensor((np.asarray(F, np.float32) - mu) / sd).to(device))).cpu().numpy()


def scale_rule_probs(um_per_px, fov):
    """The scale-rule baseline: 1 where the rule allows a label, else 0 (``background``: 0.5, no information)."""
    out = np.array([[float(LB.scale_visible(lab, p, f)) for lab in LB.LABELS] for p, f in zip(um_per_px, fov)],
                   np.float32)
    out[:, LB.IDS.index("background")] = 0.5
    return out


def n_params(net) -> int:
    return int(sum(p.numel() for p in net.parameters()))


def _finite(x):
    return x is not None and not (isinstance(x, float) and math.isnan(x))
