"""Models for the pipeline.

- ``tiny3d``: a deliberately small 3-D CNN that proves the pipeline end to end (view-level classification only).
- ``unet3d``: the issue #12 baseline. An nnU-Net-style 3-D U-Net: two 3x3x3 convolutions per stage, each followed by
  instance norm and leaky ReLU; strided-convolution downsampling; transposed-convolution upsampling; skip
  connections by concatenation. The pooling plan follows nnU-Net's rule and is derived from the training patch
  (``pool_plan``), so the thin 16-plane z axis of the bank's 16 x 128 x 128 windows stops being pooled before y and x
  do. Heads (any subset, ``heads``):

  - ``cls``: view-level tissue stratum (the bank's heuristic label, as tiny3d), from the pooled bottleneck;
  - ``tissue``: dense logits (background, tissue);
  - ``nuclei``: dense logits for nucleus/soma foreground and for the normalised distance to the instance boundary
    (1 at the centre, 0 at the edge); ``hwseg.train.targets.decode_instances`` turns them into instances.
  - issue #17 task heads (``hwseg.train.task_targets``): ``vessels`` (vessel foreground logit), ``tissue_sulci``
    (logits for exterior, sulcus or hole, tissue), ``cortex_wm`` (white-matter logit within tissue), ``depth``
    (logit of the relative cortical depth, 0 at the pia, 1 at the white matter, within cortex).

The voxel size (log2 um, z/y/x) can be fed in (``spacing_input``). tiny3d appends it to the pooled features; unet3d
modulates every encoder stage with it (FiLM, initialised to the identity). unet3d leaves it off by default: the
zoom survey (docs/survey/ZOOM-SURVEY.md) names the U-Net with level randomisation and no conditioning as the
control for the scale-conditioned model (#13).

``model.arch`` of unet3d (issue #13, the scale-adaptive design) selects the network: ``unet`` (the default, the
baseline above, "C2"), ``multilevel`` (candidate (a): C2 + FiLM + a context U-Net on the view two levels coarser,
``MultiLevelUNet3D``) or ``transformer`` (candidate (b): a hybrid hierarchical 3-D transformer, ``HybridUNet3D``).
Both candidates keep C2's heads and outputs; neither is trained yet."""
from __future__ import annotations

import inspect
import math
from types import MappingProxyType

import torch
from torch import nn

MODELS: dict = {}
# Level-0 voxel of DANDI 000108 at 4x (z, y, x), in um. Only the ratios enter the pooling plan.
NOMINAL_SPACING_UM = (2.5, 3.6, 2.5)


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


# --------------------------------------------------------------------------------------------------------- unet3d


def pool_plan(patch, n_pool=4, spacing=NOMINAL_SPACING_UM, min_size=4):
    """nnU-Net's pooling rule. At each stage, the axes that can still be halved without going below ``min_size``
    voxels are candidates; of those, every axis whose current spacing is less than twice the smallest candidate
    spacing is pooled. Returns per-stage strides [z, y, x]; stops early when no axis can be pooled.

    For a 16 x 64 x 64 patch: [2,2,2], [2,2,2], [1,2,2], [1,2,2] (bottleneck 4 x 4 x 4)."""
    size, sp, plan = [int(p) for p in patch], [float(s) for s in spacing], []
    for _ in range(int(n_pool)):
        cand = [a for a in range(3) if size[a] >= 2 * min_size]
        if not cand:
            break
        m = min(sp[a] for a in cand)
        s = [2 if a in cand and sp[a] / m < 2 else 1 for a in range(3)]
        plan.append(s)
        size = [n // k for n, k in zip(size, s)]
        sp = [v * k for v, k in zip(sp, s)]
    return plan


NORMS = ("instance", "batch")


def norm_layer(kind, c):
    """``instance``: per-sample statistics over the tile (nnU-Net's default). It removes each channel's tile mean and
    scale, so the absolute input level (kept by per-acquisition normalization) reaches the output only through
    zero-padding effects at the tile borders, and a tile that is all tissue looks like one that is all background.
    ``batch``: batch statistics while training, running statistics at inference: a fixed per-voxel affine map at
    inference, so the absolute level survives and a voxel's output does not depend on the rest of the tile."""
    if kind == "instance":
        return nn.InstanceNorm3d(c, affine=True)
    if kind == "batch":
        return nn.BatchNorm3d(c)
    raise ValueError(f"unet3d norm {kind!r}: one of {list(NORMS)}")


class ConvBlock(nn.Sequential):
    """Two (conv 3x3x3 -> norm -> leaky ReLU) units; the first conv carries the stage's stride. Module names do not
    depend on ``norm`` (indices 1 and 4 are the norms), so state-dict keys match across norms."""

    def __init__(self, cin, cout, stride=1, norm="instance", kernel_z=3):
        k, pad = (int(kernel_z), 3, 3), (int(kernel_z) // 2, 1, 1)
        super().__init__(
            nn.Conv3d(cin, cout, k, stride=stride, padding=pad, bias=False), norm_layer(norm, cout),
            nn.LeakyReLU(0.01, inplace=True),
            nn.Conv3d(cout, cout, k, padding=pad, bias=False), norm_layer(norm, cout),
            nn.LeakyReLU(0.01, inplace=True))


class FiLM(nn.Module):
    """Per-channel scale and shift from the log2 voxel size; zero-initialised, so it starts as the identity."""

    def __init__(self, c):
        super().__init__()
        self.lin = nn.Linear(3, 2 * c)
        nn.init.zeros_(self.lin.weight)
        nn.init.zeros_(self.lin.bias)

    def forward(self, h, spacing):
        s = (spacing.to(h.dtype) - 3.0) / 2.5                  # log2 um: about -1.6 (0.34 um) to 7.9 (232 um)
        g, b = self.lin(s).chunk(2, dim=1)
        return h * (1 + g[:, :, None, None, None]) + b[:, :, None, None, None]


DENSE_HEADS = {"tissue": 2, "nuclei": 2}                       # output channels of each dense head
DENSE_HEADS.update({"vessels": 1, "tissue_sulci": 3, "cortex_wm": 1, "depth": 1})   # issue #17 task heads
HEADS = ("cls", *DENSE_HEADS)


class UNet3D(nn.Module):
    """nnU-Net-style 3-D U-Net. ``forward(x, spacing)`` returns a dict with one entry per head: ``cls`` (B, n_classes),
    ``tissue`` (B, 2, z, y, x), ``nuclei`` (B, 2, z, y, x; channel 0 foreground, 1 distance), all logits.

    Inputs must be divisible by ``multiple`` (the product of the strides per axis) and at least twice it along one
    axis (instance norm needs more than one bottleneck voxel); any such size works, which is what
    the ONNX export's dynamic shape relies on. ``strides`` overrides the plan derived from ``patch``. ``norm``:
    ``instance`` (default) or ``batch``; see ``norm_layer``. ``kernel_z``: 3 (default) or 1; with 1 and strides that
    never pool z, the network is a 2-D U-Net applied to every plane of a stack at once (issue #157), and instance
    norm then pools its statistics over the planes of the tile. Built through ``unet3d`` (``model.arch: unet``)."""

    def __init__(self, n_classes=7, width=16, depth=5, max_width=256, spacing_input=False,
                 heads=("cls", "tissue", "nuclei"), strides=(), patch=(16, 64, 64), norm="instance", kernel_z=3):
        super().__init__()
        bad = [h for h in heads if h not in HEADS]
        if bad or not heads:
            raise ValueError(f"unet3d heads {list(heads)}: choose from {list(HEADS)}")
        if norm not in NORMS:
            raise ValueError(f"unet3d norm {norm!r}: one of {list(NORMS)}")
        if int(kernel_z) not in (1, 3):
            raise ValueError(f"unet3d kernel_z {kernel_z!r}: 1 or 3")
        self.kernel_z = int(kernel_z)
        self.norm = norm
        self.strides = [tuple(int(v) for v in s) for s in strides] if strides else \
            [tuple(s) for s in pool_plan(patch, int(depth) - 1)]
        if any(len(s) != 3 for s in self.strides):
            raise ValueError(f"unet3d strides {self.strides}: each stride is [z, y, x]")
        n = len(self.strides)
        widths = [min(int(width) * 2 ** i, int(max_width)) for i in range(n + 1)]
        self.widths, self.heads, self.spacing_input = widths, tuple(heads), bool(spacing_input)
        kz = self.kernel_z
        self.enc = nn.ModuleList([self.stage(0, 1, widths[0], 1, norm)] +
                                 [self.stage(i + 1, widths[i], widths[i + 1], self.strides[i], norm) for i in range(n)])
        self.film = nn.ModuleList([FiLM(w) for w in widths]) if self.spacing_input else None
        dense = [h for h in self.heads if h in DENSE_HEADS]
        self.up, self.dec = nn.ModuleList(), nn.ModuleList()
        if dense:                                              # no decoder when only the view-level head is asked for
            for i in reversed(range(n)):
                self.up.append(nn.ConvTranspose3d(widths[i + 1], widths[i], self.strides[i], stride=self.strides[i],
                                                  bias=False))
                self.dec.append(ConvBlock(2 * widths[i], widths[i], norm=norm, kernel_z=kz))
        self.out = nn.ModuleDict({h: nn.Conv3d(widths[0], DENSE_HEADS[h], 1) for h in dense})
        if "cls" in self.heads:
            c = widths[-1]
            self.cls = nn.Sequential(nn.Linear(c + (3 if self.spacing_input else 0), c), nn.LeakyReLU(0.01),
                                     nn.Linear(c, n_classes))

    def stage(self, i, cin, cout, stride, norm):
        """Encoder stage ``i`` (0: full resolution; the first convolution carries ``stride``). A ConvBlock here;
        ``HybridUNet3D`` makes the coarse stages transformer stages."""
        return ConvBlock(cin, cout, stride, norm, self.kernel_z)

    @property
    def multiple(self):
        m = [1, 1, 1]
        for s in self.strides:
            m = [a * b for a, b in zip(m, s)]
        return tuple(m)

    def encode(self, x, spacing=None):
        """Encoder features of every stage, finest first; the last one is the bottleneck."""
        if self.spacing_input and spacing is None:
            raise ValueError("unet3d was built with spacing_input: pass the log2 voxel size (B, 3)")
        skips, h = [], x
        for i, blk in enumerate(self.enc):
            h = blk(h)
            if self.film is not None:
                h = self.film[i](h, spacing)
            skips.append(h)
        return skips

    def decode(self, skips):
        """Full-resolution decoder features (B, widths[0], z, y, x) from ``encode``'s output."""
        h = skips[-1]
        for up, dec, skip in zip(self.up, self.dec, reversed(skips[:-1])):
            h = dec(torch.cat([up(h), skip], dim=1))
        return h

    def head_outputs(self, skips, spacing=None):
        """The heads' logits from ``encode``'s output: ``cls`` from the pooled bottleneck, dense heads from ``decode``."""
        out = {}
        if "cls" in self.heads:
            g = skips[-1].mean(dim=(2, 3, 4))
            if self.spacing_input:
                g = torch.cat([g, spacing.to(g.dtype)], dim=1)
            out["cls"] = self.cls(g)
        if len(self.out):
            h = self.decode(skips)
            for name, conv in self.out.items():
                out[name] = conv(h)
        return out

    def forward(self, x, spacing=None):
        return self.head_outputs(self.encode(x, spacing), spacing)


# ------------------------------------------------------------------------- issue #13: scale-adaptive candidates
#
# Two candidates of the scale-adaptive design (docs/models/SCALE-ADAPTIVE-PROPOSAL.md, issue #13), selected by
# ``model.arch`` of ``model.name: unet3d``; ``unet`` (the default) is #12's U-Net, C2. Neither is trained yet.
#
# - ``multilevel``, candidate (a): C2 (+ FiLM on the log2 voxel size with ``spacing_input``) and a small context U-Net
#   on the view ``offset`` levels coarser with the same center and voxel shape (2^offset times the extent). The
#   context's central voxels are the main window's footprint on the coarser grid; they are added, through a
#   zero-initialized 1x1x1 convolution and multiplied by ``present``, to the main encoder stage with the same grid.
#   So it starts as C2 (+ FiLM), loads a C2 checkpoint (``strict=False``), and ``present = 0`` (or no context at all)
#   is the "context off" ablation with the same weights.
# - ``transformer``, candidate (b): C2 with its coarse encoder stages replaced by transformer stages (patch merging by
#   a strided 3^3 convolution, spatial-reduction attention, Mix-FFN with a per-plane depthwise 2-D convolution, no
#   position embedding), C2's decoder and heads. No grouped 3-D convolution: onnxruntime-web 1.31.1's WebGPU provider
#   fails on it (it runs 3-D ConvTranspose, which 1.29.0 rejected; the export rewrites the decoder's anyway).

# Defaults of ``model.context`` and ``model.transformer`` (the design's numbers; config.MODEL_DEFAULTS repeats them).
CONTEXT_DEFAULTS = MappingProxyType({
    "width": 8,                                   # context U-Net width (16 is the design's wider variant)
    "strides": [[2, 2, 2], [1, 2, 2], [1, 2, 2]],  # its 4 stages
    "channels": 16,                               # context feature maps added to the main encoder
    "offset": 2,                                  # pyramid levels coarser: L + 2 (4x the extent per axis)
    "dropout": 0.2})                              # training: share of samples whose context is dropped (dataset)
TRANSFORMER_DEFAULTS = MappingProxyType({
    "blocks": [2, 2, 2],                          # transformer blocks per stage (the last len(blocks) stages)
    "heads": [2, 4, 8],                           # attention heads per stage
    "reduction": [[1, 4, 4], [1, 2, 2], [1, 1, 1]],  # spatial reduction of keys and values per stage (z, y, x)
    "mlp_ratio": 4})                              # Mix-FFN hidden width / stage width
ARCHS = ("unet", "multilevel", "transformer")


def _lcm3(a, b):
    return tuple(math.lcm(int(u), int(v)) for u, v in zip(a, b))


class ContextUNet(nn.Module):
    """Candidate (a)'s context network: a small U-Net (``ConvBlock`` stages, transposed-convolution upsampling, skips)
    on the coarser view, FiLM on its own voxel size with ``spacing_input``, and ``channels`` linear feature maps at its
    input resolution."""

    def __init__(self, width=8, strides=((2, 2, 2), (1, 2, 2), (1, 2, 2)), channels=16, max_width=256,
                 spacing_input=False, norm="instance"):
        super().__init__()
        self.strides = [tuple(int(v) for v in s) for s in strides]
        if not self.strides or any(len(s) != 3 for s in self.strides):
            raise ValueError(f"context strides {strides}: a non-empty list of [z, y, x] strides")
        n = len(self.strides)
        self.widths = [min(int(width) * 2 ** i, int(max_width)) for i in range(n + 1)]
        w = self.widths
        self.enc = nn.ModuleList([ConvBlock(1, w[0], norm=norm)] +
                                 [ConvBlock(w[i], w[i + 1], self.strides[i], norm) for i in range(n)])
        self.film = nn.ModuleList([FiLM(c) for c in w]) if spacing_input else None
        self.up, self.dec = nn.ModuleList(), nn.ModuleList()
        for i in reversed(range(n)):
            self.up.append(nn.ConvTranspose3d(w[i + 1], w[i], self.strides[i], stride=self.strides[i], bias=False))
            self.dec.append(ConvBlock(2 * w[i], w[i], norm=norm))
        self.out = nn.Conv3d(w[0], int(channels), 1)

    @property
    def multiple(self):
        m = [1, 1, 1]
        for s in self.strides:
            m = [a * b for a, b in zip(m, s)]
        return tuple(m)

    def forward(self, x, spacing=None):
        skips, h = [], x
        for i, blk in enumerate(self.enc):
            h = blk(h)
            if self.film is not None:
                h = self.film[i](h, spacing)
            skips.append(h)
        for up, dec, skip in zip(self.up, self.dec, reversed(skips[:-1])):
            h = dec(torch.cat([up(h), skip], dim=1))
        return self.out(h)


class MultiLevelUNet3D(UNet3D):
    """Candidate (a). ``forward(x, spacing, context, present)``: ``context`` (B, 1, z, y, x) is the view ``offset``
    levels coarser with the same center and shape as ``x``, normalized like it (``BankViews.context_crop``);
    ``present`` (B, 1) is 1 where that view exists and has data, 0 otherwise (context all zero). Without
    ``context`` the context branch is skipped: the same as ``present = 0``.

    The context network sees the voxel size of its own level (``spacing + offset``: every axis doubles per level in
    DANDI 000108). Inputs must be multiples of ``multiple``, which adds the context network's strides and an even
    footprint of the main window inside the context (2 x 2^offset) to the U-Net's."""

    def __init__(self, n_classes=7, width=16, depth=5, max_width=256, spacing_input=False,
                 heads=("cls", "tissue", "nuclei"), strides=(), patch=(16, 64, 64), norm="instance",
                 context=CONTEXT_DEFAULTS):
        super().__init__(n_classes, width, depth, max_width, spacing_input, heads, strides, patch, norm)
        c = {**CONTEXT_DEFAULTS, **dict(context)}
        bad = set(c) - set(CONTEXT_DEFAULTS)
        if bad:
            raise ValueError(f"multilevel context: unknown parameter(s) {sorted(bad)}")
        self.offset, self.context_dropout = int(c["offset"]), float(c["dropout"])
        if self.offset < 1:
            raise ValueError("multilevel context offset must be >= 1 (a coarser level)")
        f, cum, self.fuse_at = 2 ** self.offset, (1, 1, 1), None
        for i, s in enumerate(self.strides):
            cum = tuple(a * b for a, b in zip(cum, s))
            if cum == (f, f, f):
                self.fuse_at = i + 1
                break
        if self.fuse_at is None:
            raise ValueError(f"multilevel: no encoder stage has the context grid (stride {f} on every axis) with "
                             f"strides {self.strides}; use a deeper plan, e.g. a 16-plane patch")
        self.ctx = ContextUNet(c["width"], c["strides"], c["channels"], max_width, self.spacing_input, norm)
        self.fuse = nn.Conv3d(int(c["channels"]), self.widths[self.fuse_at], 1)
        nn.init.zeros_(self.fuse.weight)                       # starts as C2 (+ FiLM)
        nn.init.zeros_(self.fuse.bias)

    @property
    def multiple(self):
        f = 2 * 2 ** self.offset                               # the footprint (size / 2^offset) is centered: even margins
        return _lcm3(_lcm3(super().multiple, self.ctx.multiple), (f, f, f))

    def context_features(self, context, spacing=None):
        """The context network's ``channels`` maps on the whole coarser view (B, channels, z, y, x)."""
        return self.ctx(context, spacing + self.offset if self.spacing_input else None)

    def encode(self, x, spacing=None, context=None, present=None):
        """As ``UNet3D.encode``; with ``context``, the central footprint of its features, through ``fuse`` and times
        ``present``, is added to encoder stage ``fuse_at`` (whose grid is the context's)."""
        if context is None:
            return super().encode(x, spacing)
        if self.spacing_input and spacing is None:
            raise ValueError("unet3d was built with spacing_input: pass the log2 voxel size (B, 3)")
        feat = self.context_features(context, spacing)
        skips, h = [], x
        for i, blk in enumerate(self.enc):
            h = blk(h)
            if self.film is not None:
                h = self.film[i](h, spacing)
            if i == self.fuse_at:
                (zs, ys, xs), (zc, yc, xc) = h.shape[2:], feat.shape[2:]
                oz, oy, ox = (zc - zs) // 2, (yc - ys) // 2, (xc - xs) // 2
                add = self.fuse(feat[:, :, oz:oz + zs, oy:oy + ys, ox:ox + xs])
                if present is not None:
                    add = add * present.to(add.dtype)[:, :, None, None, None]
                h = h + add
            skips.append(h)
        return skips

    def forward(self, x, spacing=None, context=None, present=None):
        return self.head_outputs(self.encode(x, spacing, context, present), spacing)


class SRAttention(nn.Module):
    """Multi-head attention whose keys and values come from the stage's map reduced by a strided convolution
    (``reduction`` = kernel = stride per axis; none when all 1), as in PVT and SegFormer. Plain MatMul and Softmax."""

    def __init__(self, c, heads, reduction):
        super().__init__()
        if c % heads:
            raise ValueError(f"transformer stage width {c} is not divisible by its {heads} heads")
        self.heads, self.scale = int(heads), (c // heads) ** -0.5
        self.q, self.kv, self.proj = nn.Linear(c, c), nn.Linear(c, 2 * c), nn.Linear(c, c)
        r = tuple(int(v) for v in reduction)
        self.sr = nn.Conv3d(c, c, r, stride=r) if any(v > 1 for v in r) else None
        self.sr_norm = nn.LayerNorm(c) if self.sr is not None else None

    def forward(self, t, dhw):
        b, n, c = t.shape
        hd = c // self.heads
        q = self.q(t).reshape(b, n, self.heads, hd).transpose(1, 2)              # (B, heads, N, hd)
        if self.sr is not None:
            m = self.sr(t.transpose(1, 2).reshape(b, c, *dhw))
            t = self.sr_norm(m.flatten(2).transpose(1, 2))
        kv = self.kv(t).reshape(b, -1, 2, self.heads, hd).permute(2, 0, 3, 1, 4)  # (2, B, heads, M, hd)
        a = torch.softmax((q * self.scale) @ kv[0].transpose(-2, -1), dim=-1)
        return self.proj((a @ kv[1]).transpose(1, 2).reshape(b, n, c))


class MixFFN(nn.Module):
    """Linear (c -> hidden), depthwise 3x3 convolution per z-plane (planes folded into the batch: onnxruntime-web
    1.31.1's WebGPU provider has no grouped 3-D convolution; attention mixes along z), GELU, linear (hidden -> c). The
    convolution gives position, so there is no position embedding and any tile size works."""

    def __init__(self, c, hidden):
        super().__init__()
        self.fc1, self.fc2 = nn.Linear(c, hidden), nn.Linear(hidden, c)
        self.dw = nn.Conv2d(hidden, hidden, 3, padding=1, groups=hidden)
        self.act = nn.GELU()

    def forward(self, t, dhw):
        b, n, _ = t.shape
        d, h, w = dhw
        u = self.fc1(t)
        k = u.shape[-1]
        u = self.dw(u.reshape(b * d, h, w, k).permute(0, 3, 1, 2)).permute(0, 2, 3, 1).reshape(b, n, k)
        return self.fc2(self.act(u))


class TransformerBlock(nn.Module):
    def __init__(self, c, heads, reduction, mlp_ratio):
        super().__init__()
        self.norm1, self.attn = nn.LayerNorm(c), SRAttention(c, heads, reduction)
        self.norm2, self.ffn = nn.LayerNorm(c), MixFFN(c, int(mlp_ratio) * c)

    def forward(self, t, dhw):
        t = t + self.attn(self.norm1(t), dhw)
        return t + self.ffn(self.norm2(t), dhw)


class TransformerStage(nn.Module):
    """Patch merging (3^3 convolution with the stage's stride, layer norm), ``blocks`` pre-norm transformer blocks and
    a final layer norm; (B, cin, z, y, x) in, (B, cout, z / sz, y / sy, x / sx) out."""

    def __init__(self, cin, cout, stride, blocks=2, heads=2, reduction=(1, 1, 1), mlp_ratio=4):
        super().__init__()
        self.merge = nn.Conv3d(cin, cout, 3, stride=stride, padding=1)
        self.merge_norm = nn.LayerNorm(cout)
        self.blocks = nn.ModuleList([TransformerBlock(cout, heads, reduction, mlp_ratio) for _ in range(int(blocks))])
        self.norm = nn.LayerNorm(cout)
        for m in self.modules():
            if isinstance(m, nn.Linear):
                nn.init.trunc_normal_(m.weight, std=0.02)
                nn.init.zeros_(m.bias)

    def forward(self, x):
        x = self.merge(x)
        b, c, d, h, w = x.shape
        t = self.merge_norm(x.flatten(2).transpose(1, 2))                       # (B, N, C) tokens
        for blk in self.blocks:
            t = blk(t, (d, h, w))
        return self.norm(t).transpose(1, 2).reshape(b, c, d, h, w)


class HybridUNet3D(UNet3D):
    """Candidate (b): C2's convolutional stages at the finest levels, transformer stages for the last
    ``len(transformer["blocks"])`` encoder stages (from stage 2 on with the default depth 5: in-plane strides 4-16),
    C2's decoder, heads and FiLM. Inputs must be multiples of ``multiple`` (the strides, and the key reductions on
    each stage's grid)."""

    def __init__(self, n_classes=7, width=16, depth=5, max_width=256, spacing_input=False,
                 heads=("cls", "tissue", "nuclei"), strides=(), patch=(16, 64, 64), norm="instance",
                 transformer=TRANSFORMER_DEFAULTS):
        t = {**TRANSFORMER_DEFAULTS, **dict(transformer)}
        bad = set(t) - set(TRANSFORMER_DEFAULTS)
        if bad:
            raise ValueError(f"transformer: unknown parameter(s) {sorted(bad)}")
        n_tf = len(t["blocks"])
        if not n_tf or len(t["heads"]) != n_tf or len(t["reduction"]) != n_tf:
            raise ValueError("transformer blocks, heads and reduction: one entry per transformer stage")
        if any(len(r) != 3 for r in t["reduction"]):
            raise ValueError("transformer reduction: [z, y, x] per stage")
        self.tf = t                                            # read by stage() during UNet3D.__init__
        n_stages = len(strides) + 1 if strides else len(pool_plan(patch, int(depth) - 1)) + 1
        self.n_conv = n_stages - n_tf
        if self.n_conv < 1:
            raise ValueError(f"transformer: {n_tf} transformer stages need at least {n_tf + 1} encoder stages")
        super().__init__(n_classes, width, depth, max_width, spacing_input, heads, strides, patch, norm)

    def stage(self, i, cin, cout, stride, norm):
        if i < self.n_conv:
            return ConvBlock(cin, cout, stride, norm)
        k = i - self.n_conv
        return TransformerStage(cin, cout, stride, self.tf["blocks"][k], self.tf["heads"][k], self.tf["reduction"][k],
                                self.tf["mlp_ratio"])

    @property
    def multiple(self):
        m, cum = super().multiple, (1, 1, 1)
        for i, s in enumerate(self.strides):
            cum = tuple(a * b for a, b in zip(cum, s))
            if i + 1 >= self.n_conv:
                m = _lcm3(m, tuple(c * int(r) for c, r in zip(cum, self.tf["reduction"][i + 1 - self.n_conv])))
        return m


@register("unet3d")
def unet3d(n_classes=7, width=16, depth=5, max_width=256, spacing_input=False, heads=("cls", "tissue", "nuclei"),
           strides=(), patch=(16, 64, 64), norm="instance", kernel_z=3, arch="unet", context=CONTEXT_DEFAULTS,
           transformer=TRANSFORMER_DEFAULTS):
    """``model.name: unet3d``. ``arch`` (issue #13) picks the network: ``unet`` (#12's U-Net, C2), ``multilevel``
    (candidate (a), reads ``context``) or ``transformer`` (candidate (b), reads ``transformer``). ``kernel_z`` 1 (the
    2-D U-Net of issue #157) is for ``unet`` only: the candidates are 3-D."""
    common = {"n_classes": n_classes, "width": width, "depth": depth, "max_width": max_width,
              "spacing_input": spacing_input, "heads": heads, "strides": strides, "patch": patch, "norm": norm}
    if arch == "unet":
        return UNet3D(**common, kernel_z=kernel_z)
    if arch in ARCHS and int(kernel_z) != 3:
        raise ValueError(f"unet3d kernel_z {kernel_z!r} needs arch unet; the {arch} candidate is 3-D (kernel_z 3)")
    if arch == "multilevel":
        return MultiLevelUNet3D(**common, context=context)
    if arch == "transformer":
        return HybridUNet3D(**common, transformer=transformer)
    raise ValueError(f"unet3d arch {arch!r}: one of {list(ARCHS)}")


def example_inputs(net, size=(16, 128, 128), batch=1, device="cpu"):
    """(args, kwargs) of a forward call on zeros of ``size`` (z, y, x): spacing when the net takes it, the context and
    ``present`` for candidate (a)."""
    x = torch.zeros(batch, 1, *size, device=device)
    sp = torch.zeros(batch, 3, device=device) if getattr(net, "spacing_input", False) else None
    kw = {}
    if isinstance(net, MultiLevelUNet3D):
        kw = {"context": torch.zeros(batch, 1, *size, device=device), "present": torch.ones(batch, 1, device=device)}
    return (x, sp), kw


def flops(net, size=(16, 128, 128), batch=1):
    """FLOPs of one forward pass (2 x multiply-accumulates of convolutions and matrix products; norms and activations
    are not counted) by ``torch.utils.flop_counter`` on meta tensors, the design's method. No memory or compute."""
    import copy

    from torch.utils.flop_counter import FlopCounterMode
    m = copy.deepcopy(net).to("meta").eval()
    args, kw = example_inputs(m, size, batch, "meta")
    with torch.no_grad(), FlopCounterMode(display=False) as fc:
        m(*args, **kw)
    return int(fc.get_total_flops())


def n_params(model) -> int:
    return sum(p.numel() for p in model.parameters())


def build(cfg, n_classes):
    m = dict(cfg["model"])
    name = m.pop("name")
    if name not in MODELS:
        raise ValueError(f"model.name {name!r}: one of {sorted(MODELS)}")
    cls = MODELS[name]
    if "patch" in inspect.signature(cls).parameters:          # the pooling plan follows the training patch
        m["patch"] = tuple(cfg["data"]["patch"])
    return cls(n_classes=n_classes, **m)
