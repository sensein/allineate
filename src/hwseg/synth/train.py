"""Train a nuclei detector on generated volumes (issue #157).

    python -m hwseg.synth.train train/synth/configs/det3d.yaml [--run-dir DIR] [key.sub=value ...]

The model is ``hwseg.train.model.UNet3D`` with only the ``nuclei`` head (foreground + normalized distance to the
instance boundary, decoded by ``hwseg.train.targets.decode_instances``): ``kernel_z: 3`` for the 3-D detector,
``kernel_z: 1`` with in-plane strides for the 2-D one. Sample ``i`` is ``generator.generate`` with seed
``(seed, i)``, so data are index-deterministic and a resumed run sees the samples an uninterrupted one would.
Training volumes use seeds from ``TRAIN_SEED_BASE``; the held-out evaluation uses a disjoint base (``evaluate``).

The run directory holds ``config.yaml`` (an ``hwseg.train`` config: data.patch, data.norm=view, data.dense=[nuclei]
and the model, so ``hwseg.evaluate.cases_bench`` and ``hwseg.train.export`` load it as any run), ``synth.yaml`` (the
generator and training settings), ``checkpoints/ckpt-*.pt`` (``hwseg.train.loop`` format), ``metrics.jsonl`` and
``DONE.json``. Restart-safe: checkpoints every ``train.ckpt_every`` steps (fsynced), resume from the newest readable
one; a ``STOP`` file in the run directory or SIGTERM / SIGUSR1 checkpoints at the next step and exits 3.

**Display set and paired views (issue #181).** ``synth.display`` (default ``default``) appends the shared display-like
augmentations of ``hwseg.train.augment.DISPLAY_SETS`` to ``synth.augment``; ``none`` reproduces the v2 runs exactly.
``pair.enabled`` renders every training scene twice (``generator.generate_pair``: shared geometry and case recipe,
independent contrast, PSF, noise, bias, cross-stain priors, and independent intensity and display augmentation;
flips shared). Both renders get the supervised loss (each with its own faint nuclei as don't-care) and a
prediction-consistency term between them (``consistency_terms``: squared difference of the foreground and distance
probabilities on the voxels both renders weigh), with weight ``pair.weight`` ramped in over ``pair.ramp_steps``;
``pair.feature_weight`` > 0 adds a feature-level term (cosine distance of the last decoder block's features).
``real.enabled`` adds an unlabeled agreement term on train-split views of the snapshot bank (``RealPairs``: two
display transforms of one view; nothing cross-stain, since 000108's stains are different sections). ``DONE.json``
records ``synth_hash``, the hash of every result-relevant setting here (the hwseg ``config_hash`` covers the model
and optimizer only), and the sha256 of the display ranges file."""
from __future__ import annotations

import argparse
import copy
import json
import os
import signal
import sys
import time
from pathlib import Path

import numpy as np
import yaml

from ..train import config as C
from ..train.augment import DEFAULT_DISPLAY
from . import generator as G
from . import priors as PR

TRAIN_SEED_BASE = 1_000_000
SEED_STRIDE = 100_003                 # generator seed of training sample i: base + cfg.seed * stride + i
VAL_SEED_BASE = 8_000_000             # threshold selection (hwseg.synth.evaluate), [8M, 9M)
EVAL_SEED_BASE = 9_000_000            # synthetic held-out test, [9M, 10M)
HELD_OUT_SEEDS = (VAL_SEED_BASE, EVAL_SEED_BASE + 1_000_000)


def train_seed_range(cfg) -> tuple:
    """[lo, hi) of the generator seeds a training run draws (every sample of every step)."""
    lo = TRAIN_SEED_BASE + int(cfg["seed"]) * SEED_STRIDE
    return lo, lo + int(cfg["train"]["steps"]) * int(cfg["train"]["batch_size"])


def check_seeds(cfg):
    """Training seeds must never reach the validation and test ranges (``HELD_OUT_SEEDS``): a run whose range
    would overlap them (cfg.seed about 69-89 at the default steps) is refused, as is a negative seed."""
    if int(cfg["seed"]) < 0:
        raise ValueError("seed must be >= 0")
    lo, hi = train_seed_range(cfg)
    if lo < HELD_OUT_SEEDS[1] and hi > HELD_OUT_SEEDS[0]:
        raise ValueError(f"seed {cfg['seed']}: training seeds [{lo}, {hi}) overlap the held-out seeds "
                         f"[{HELD_OUT_SEEDS[0]}, {HELD_OUT_SEEDS[1]}); choose another seed")

SYNTH_DEFAULTS = {
    "seed": 157,
    "synth": {"mode": "3d", "shape": [16, 64, 64], "stains": list(G.STAINS), "priors": PR.PRIORS_PATH,
              "domain": "v2",                         # generator.DOMAINS: geometry ranges (v2; wide: issue #225),
              #                                         or {name: weight, ...}: a mixture drawn per sample
              "cases": {"full": 0.4, "planes": 0.1, "chunk": 0.1, "stride_masked": 0.1, "stride_compact": 0.3},
              "plane_context": 5,                     # 2-D mode: planes rendered around the training plane
              "augment": [{"name": "contrast", "p": 0.8, "scale": [0.7, 1.4], "shift": [-0.3, 0.3]},
                          {"name": "gamma", "p": 0.3, "range": [0.7, 1.5]},
                          {"name": "flip", "p": 1.0, "axes": [1, 2]}],
              "display": DEFAULT_DISPLAY},                  # shared display-like set (augment.DISPLAY_SETS); none: v2
    "pair": {"enabled": False, "weight": 1.0, "ramp_steps": 500, "feature_weight": 0.0, "cross_stain_p": 0.25},
    "real": {"enabled": False, "weight": 0.5, "batch_size": 4, "max_voxel_um": 5.25, "stains": ["YO", "NN", "LEC"],
             "bank_dir": "${HWSEG_WORK}/snapshot-bank/v1", "verify_shards": True},
    "model": {"name": "unet3d", "width": 8, "depth": 4, "max_width": 64, "spacing_input": False, "heads": ["nuclei"],
              "strides": [], "norm": "instance", "kernel_z": 3},
    "loss": {"dice": True, "dist_weight": 1.0},
    "optim": {"lr": 2.0e-3, "weight_decay": 3.0e-5, "warmup_steps": 100, "schedule": "cosine"},
    "train": {"steps": 4000, "batch_size": 16, "num_workers": 8, "amp": "bf16", "log_every": 50, "ckpt_every": 250,
              "keep_ckpts": 2},
    "run": {"root": "${HWSEG_WORK}/synth-detect-run", "name": "det3d"},
}


def load(path=None, overrides=()):
    cfg = copy.deepcopy(SYNTH_DEFAULTS)
    if path:
        with open(path) as f:
            cfg = C._merge(cfg, yaml.safe_load(f) or {})
    for o in overrides:
        cfg = C._merge(cfg, C.parse_override(o))
    if cfg["synth"]["mode"] not in ("3d", "2d"):
        raise ValueError("synth.mode: 3d or 2d")
    from ..train.augment import DISPLAY_SETS
    dom = cfg["synth"]["domain"]
    if not (dom in G.DOMAINS if isinstance(dom, str) else
            isinstance(dom, dict) and dom and all(k in G.DOMAINS and float(w) > 0 for k, w in dom.items())):
        raise ValueError(f"synth.domain: one of {sorted(G.DOMAINS)} or a {{name: weight}} mixture of them")
    if cfg["synth"]["display"] not in DISPLAY_SETS:
        raise ValueError(f"synth.display: one of {sorted(DISPLAY_SETS)}")
    check_seeds(cfg)
    return cfg


def hwseg_config(cfg) -> dict:
    """The ``hwseg.train`` config written as the run's config.yaml (validated by ``hwseg.train.config``)."""
    s = cfg["synth"]
    patch = [1, *s["shape"][1:]] if s["mode"] == "2d" else list(s["shape"])
    model = dict(cfg["model"])
    if s["mode"] == "2d":                                 # in-plane kernels and strides: a 2-D U-Net per plane
        model["kernel_z"] = 1
        model["strides"] = model.get("strides") or [[1, 2, 2]] * (int(model["depth"]) - 1)
    return C.load_config(None, [{"seed": cfg["seed"], "augment_display": cfg["synth"]["display"],
                                 "data": {"patch": patch, "dense": ["nuclei"], "norm": "view", "task": "none"},
                                 "model": model, "loss": {"dice": bool(cfg["loss"]["dice"])},
                                 "optim": cfg["optim"], "run": {"name": cfg["run"]["name"]}}], expand=False)


UNHASHED = {"train": ("num_workers", "log_every", "ckpt_every", "keep_ckpts"), "real": ("bank_dir", "verify_shards"),
            "synth": ("priors",)}                 # a file location: its content enters as priors_sha256


def synth_hash(cfg) -> str:
    """sha256 of the settings that change a synthetic run's result (everything except ``run`` and ``UNHASHED``;
    ``pair`` / ``real`` enter only when enabled, so v2-era configs keep one hash per setting). The priors file enters
    by its sha256, not its path, so a checkout elsewhere gives the same hash."""
    v = copy.deepcopy({k: x for k, x in cfg.items() if k != "run"})
    v["priors_sha256"] = _file_sha256(os.path.expandvars(cfg["synth"].get("priors") or ""))
    for sec, keys in UNHASHED.items():
        for k in keys:
            v.get(sec, {}).pop(k, None)
    for sec in ("pair", "real"):
        if not v.get(sec, {}).get("enabled"):
            v.pop(sec, None)
    if v.get("synth", {}).get("domain") == "v2":          # issue #225: v2-era configs keep their hash
        v["synth"].pop("domain")
    import hashlib
    return hashlib.sha256(C.canonical(v).encode()).hexdigest()


def _file_sha256(path) -> str:
    import hashlib
    if not path or not os.path.exists(path):
        return ""
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def run_dir(cfg) -> Path:
    return Path(os.path.expandvars(cfg["run"]["root"])) / cfg["run"]["name"]


# --------------------------------------------------------------------------------------------- data


class SynthNuclei:
    """Index-deterministic training samples: dict(x (1, z, y, x), spacing (3,) log2 um, nuc_fg, nuc_dist, nuc_w); with
    ``pair.enabled`` also the second render ``x2``, ``nuc_fg2``, ``nuc_dist2``, ``nuc_w2`` and ``cons_w`` (voxels
    both renders weigh)."""

    def __init__(self, cfg, seed_base=TRAIN_SEED_BASE):
        from ..train.augment import with_display
        s = cfg["synth"]
        self.mode, self.shape, self.stains = s["mode"], tuple(s["shape"]), tuple(s["stains"])
        dom = s.get("domain", "v2")
        mix = {dom: 1.0} if isinstance(dom, str) else {k: float(w) for k, w in dom.items()}
        self.domains = [G.DOMAINS[k] for k in mix]
        self.domain_p = np.asarray(list(mix.values())) / sum(mix.values())
        self.priors = PR.load(os.path.expandvars(s["priors"])) if s.get("priors") and os.path.exists(
            os.path.expandvars(s["priors"])) else None
        kinds = list(s["cases"])
        p = np.asarray([float(s["cases"][k]) for k in kinds])
        self.kinds, self.probs = kinds, p / p.sum()
        self.augment = with_display(s["augment"], s.get("display", "none"))
        self.seed, self.base = int(cfg["seed"]), int(seed_base)
        self.context = int(s.get("plane_context", 5))
        pr = cfg.get("pair", {})
        self.pair = bool(pr.get("enabled")) and seed_base == TRAIN_SEED_BASE
        self.cross_stain_p = float(pr.get("cross_stain_p", 0.25))

    def __len__(self):
        return 1 << 30

    def _views(self, smps, sl):
        out = []
        for smp in smps:
            img = smp["image"][sl]
            inst, obs, faint = G.relabel(smp["inst"][sl]), smp["observed"][sl], smp["faint"][sl]
            out.append(dict(x=G.normalize(smp)[sl], inst=inst, obs=obs, faint=faint, valid=obs & (img > 0),
                            stain=smp["meta"]["stain"]))
        return out

    def sample(self, i):
        from ..train.augment import SPATIAL, apply
        from ..train.targets import distance_target
        seed = self.base + self.seed * SEED_STRIDE + int(i)
        rng = np.random.default_rng(np.random.SeedSequence([seed, 1]))
        stain = self.stains[int(rng.integers(len(self.stains)))]
        domain = self.domains[0] if len(self.domains) == 1 else \
            self.domains[int(rng.choice(len(self.domains), p=self.domain_p))]     # drawn only for mixtures
        gen = (lambda *a, **k: G.generate_pair(*a, cross_stain_p=self.cross_stain_p, **k)) if self.pair else \
            (lambda *a, **k: (G.generate(*a, **k),))
        if self.mode == "2d":
            kinds = [k for k in self.kinds if k in ("full", "chunk")] or ["full"]
            case = None if rng.random() < 0.8 else "chunk" if "chunk" in kinds else None
            smps = gen(seed, (self.context, *self.shape[1:]), self.priors, stain, case=case, domain=domain)
            z = self.context // 2
            sl = slice(z, z + 1)
        else:
            kind = self.kinds[int(rng.choice(len(self.kinds), p=self.probs))]
            smps = gen(seed, self.shape, self.priors, stain, case=None if kind == "full" else kind,
                       domain=domain)
            sl = slice(None)
        sp = smps[0]["spacing_um"]
        views = self._views(smps, sl)
        tgs = [{"nuc_fg": (v["inst"] > 0).astype(np.float32), "nuc_dist": distance_target(v["inst"], sp),
                "nuc_w": (v["obs"] & ~v["faint"]).astype(np.float32)}      # faint nuclei (under the contrast floor): no loss
               for v in views]
        if not self.pair:
            v = views[0]
            x, _ = apply(v["x"], rng, sp, self.augment, targets=tgs[0], valid=v["valid"],
                         meta=dict(stain=v["stain"], voxel_um=float(sp[2])))
            return dict(x=np.ascontiguousarray(x[None], np.float32), spacing=np.log2(sp).astype(np.float32),
                        **{k: np.ascontiguousarray(a, np.float32) for k, a in tgs[0].items()})
        # pair: spatial augmentations once for both renders (they must stay aligned), intensity / display ones apart
        spatial = [a for a in self.augment if a["name"] in SPATIAL]
        inten = [a for a in self.augment if a["name"] not in SPATIAL]
        joint = {**tgs[0], **{k + "2": a for k, a in tgs[1].items()}, "x2": views[1]["x"],
                 "valid1": views[0]["valid"].astype(np.float32), "valid2": views[1]["valid"].astype(np.float32)}
        x1, _ = apply(views[0]["x"], rng, sp, spatial, targets=joint)
        rng2 = np.random.default_rng(np.random.SeedSequence([seed, 2]))
        out_x = []
        for k, (xk, rk) in enumerate(((x1, rng), (joint.pop("x2"), rng2))):
            valid = joint.pop(f"valid{k + 1}") > 0.5
            xk, _ = apply(xk, rk, sp, inten, valid=valid, meta=dict(stain=views[k]["stain"], voxel_um=float(sp[2])))
            out_x.append(np.ascontiguousarray(xk[None], np.float32))
        tg = {k: np.ascontiguousarray(a, np.float32) for k, a in joint.items()}
        tg["cons_w"] = tg["nuc_w"] * tg["nuc_w2"]
        return dict(x=out_x[0], x2=out_x[1], spacing=np.log2(sp).astype(np.float32), **tg)

    def __getitem__(self, i):
        return self.sample(i)


class RealPairs:
    """Unlabeled pairs from train-split snapshot-bank views (``real``): a random patch of a view with in-plane voxels
    of at most ``real.max_voxel_um``, normalized by the view's p01 / p99 and transformed twice by the intensity and
    display augmentations with independent draws (flips shared). Index-deterministic: dict(xr, xr2 (1, z, y, x),
    wr (voxels with data))."""

    def __init__(self, cfg):
        from .. import snapshot as S
        from ..train import config as TC
        from ..train import datasets as D
        from ..train.augment import SPATIAL, with_display
        r, s = cfg["real"], cfg["synth"]
        d = TC.DEFAULTS["data"]
        rows = S.read_manifest_csv_gz(d["manifest"])
        split = S.load_split(d["splits"])
        sel = [row for row in D.select_rows(rows, split, "train", r["stains"])
               if D.spacing_of(row)[2] <= float(r["max_voxel_um"])]
        bank = TC.require_path(os.path.expandvars(r["bank_dir"]), "real.bank_dir")
        self.patch = (1, *s["shape"][1:]) if s["mode"] == "2d" else tuple(s["shape"])
        self.ds = D.BankViews(sel, bank, self.patch, (), int(cfg["seed"]), "none", "uniform",
                              D.read_sha256sums(d["sha256sums"]), bool(r["verify_shards"]), train=True, split=split)
        aug = with_display(s["augment"], s.get("display", DEFAULT_DISPLAY))
        self.spatial = [a for a in aug if a["name"] in SPATIAL]
        self.inten = [a for a in aug if a["name"] not in SPATIAL]
        self.seed = int(cfg["seed"])

    def __len__(self):
        return 1 << 30

    def __getitem__(self, i):
        from ..train import datasets as D
        from ..train.augment import apply
        rng = D.item_rng(self.seed, int(i), "real-pairs")
        j = int(rng.integers(len(self.ds.rows)))
        row, v = self.ds.rows[j], self.ds.view(j)
        p = [min(a, b) for a, b in zip(self.patch, v.shape)]
        o = [int(rng.integers(0, n - q + 1)) for n, q in zip(v.shape, p)]
        crop = v[o[0]:o[0] + p[0], o[1]:o[1] + p[1], o[2]:o[2] + p[2]]
        sp = D.spacing_of(row)
        out = np.zeros((2, *self.patch), np.float32)
        w = np.zeros(self.patch, np.float32)
        valid = crop > 0
        x = self.ds.normalize(crop, row)
        tg = {"valid": valid.astype(np.float32)}
        x, _ = apply(x, rng, sp, self.spatial, targets=tg)
        valid = tg["valid"] > 0.5
        rng2 = D.item_rng(self.seed, int(i), "real-pairs-2")
        for k, rk in enumerate((rng, rng2)):
            xk, _ = apply(x.copy(), rk, sp, self.inten, valid=valid, meta=dict(stain=row["stain"], voxel_um=float(sp[2])))
            out[k, :xk.shape[0], :xk.shape[1], :xk.shape[2]] = xk
        w[:valid.shape[0], :valid.shape[1], :valid.shape[2]] = valid
        return dict(xr=out[0][None], xr2=out[1][None], wr=w)


def collate(items):
    import torch
    return {k: torch.from_numpy(np.stack([it[k] for it in items])) for k in items[0]}


# --------------------------------------------------------------------------------------------- training


def loss_fn(out, batch, dice=True, dist_weight=1.0):
    from ..train.losses import dense_terms
    terms = dense_terms(out, batch, dice)
    return terms["nuclei"] + float(dist_weight) * terms["dist"], {k: float(v.detach()) for k, v in terms.items()}


def consistency_terms(lg1, lg2, w, f1=None, f2=None):
    """Agreement of two predictions of one tissue (``nuclei`` logits (B, 2, z, y, x)) on the voxels of weight ``w``
    (B, z, y, x): mean squared difference of the foreground and of the distance probabilities, symmetric (both
    branches get gradients; the supervised terms anchor them). With features ``f1``, ``f2`` (B, C, z, y, x): the
    weighted mean cosine distance between them."""
    import torch
    import torch.nn.functional as F
    w = w.float()
    s = w.sum().clamp_min(1.0)
    p1, p2 = torch.sigmoid(lg1.float()), torch.sigmoid(lg2.float())
    out = {"cons_fg": (((p1[:, 0] - p2[:, 0]) ** 2) * w).sum() / s,
           "cons_dist": (((p1[:, 1] - p2[:, 1]) ** 2) * w).sum() / s}
    if f1 is not None:
        out["cons_feat"] = ((1 - F.cosine_similarity(f1.float(), f2.float(), dim=1, eps=1e-6)) * w).sum() / s
    return out


def _ramp(step, steps):
    return 1.0 if int(steps) <= 0 else min(1.0, float(step) / float(steps))


class _Features:
    """Forward hook on the last decoder block: its output (the features the heads read)."""

    def __init__(self, net):
        self.h = None
        self.handle = net.dec[-1].register_forward_hook(self._hook) if len(getattr(net, "dec", [])) else None

    def _hook(self, mod, inp, out):
        self.h = out


def check_run_dir(rdir, cfg, log=print) -> bool:
    """Whether training may (re)start in ``rdir``. A finished run (DONE.json) is never rewritten: False, after
    comparing its recorded synth_hash with ``cfg``'s (a mismatch is reported: another setting under the same run
    name, or a record from before synth_hash hashed the priors file's content). A started run (synth.yaml, no
    DONE.json) resumes only with the same synth_hash."""
    want = synth_hash(cfg)
    done = rdir / "DONE.json"
    if done.exists():
        got = json.loads(done.read_text()).get("synth_hash")
        if got != want:
            log(f"WARNING {rdir} finished with synth_hash {str(got)[:12]}, this config is {want[:12]}: "
                "not the same settings (or a pre-content-hash record); use another run.name for a new run")
        log(f"{rdir}: already done; records left as they are")
        return False
    prev = rdir / "synth.yaml"
    if prev.exists():
        got = synth_hash(yaml.safe_load(prev.read_text()))
        if got != want:
            raise RuntimeError(f"{rdir} was started with synth_hash {got[:12]}, this config is {want[:12]}: "
                               "resume with the same settings or use another run.name")
    return True


def train(cfg, rdir=None, log=print) -> int:
    import torch

    from ..train import model as MD
    from ..train.loop import (
        StepSampler,
        _atomic_json,
        load_checkpoint,
        lr_at,
        save_checkpoint,
    )
    rdir = Path(rdir or run_dir(cfg))
    rdir.mkdir(parents=True, exist_ok=True)
    hcfg = hwseg_config(cfg)
    if not check_run_dir(rdir, cfg, log):
        return 0
    (rdir / "config.yaml").write_text(yaml.safe_dump(hcfg, sort_keys=False))
    (rdir / "synth.yaml").write_text(yaml.safe_dump(cfg, sort_keys=False))
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    torch.manual_seed(int(cfg["seed"]))
    net = MD.build(hcfg, 7).to(device)
    t = cfg["train"]
    opt = torch.optim.AdamW(net.parameters(), lr=float(cfg["optim"]["lr"]),
                            weight_decay=float(cfg["optim"]["weight_decay"]))
    lcfg = {"optim": cfg["optim"], "train": {"steps": t["steps"]}}
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: lr_at(s, lcfg))
    start = 0
    ck, st = load_checkpoint(rdir, device, log)
    if st is not None:
        net.load_state_dict(st["model"])
        opt.load_state_dict(st["opt"])
        sched.load_state_dict(st["sched"])
        start = int(st["step"])
        log(f"resumed from {ck.name} (step {start})")
    ds = SynthNuclei(cfg)
    aug = list(ds.augment)
    if cfg.get("real", {}).get("enabled"):
        from ..train.augment import with_display
        aug += with_display(cfg["synth"]["augment"], cfg["synth"].get("display", DEFAULT_DISPLAY))
    from ..train.augment import display_ranges_record
    display_ranges_sha = display_ranges_record(aug)       # recorded whenever any applied spec is ``display``
    bs = int(t["batch_size"])
    nw = int(t["num_workers"])
    loader = torch.utils.data.DataLoader(ds, batch_size=bs, sampler=StepSampler(start, int(t["steps"]), bs),
                                         num_workers=nw, collate_fn=collate,
                                         persistent_workers=False, prefetch_factor=4 if nw else None)
    pr, rl = cfg.get("pair", {}), cfg.get("real", {})
    real_iter = None
    if rl.get("enabled"):
        rbs = int(rl["batch_size"])
        rds = RealPairs(cfg)
        rds.ds.cache.close()
        real_iter = iter(torch.utils.data.DataLoader(rds, batch_size=rbs, sampler=StepSampler(start, int(t["steps"]), rbs),
                                                     num_workers=max(1, nw // 4), collate_fn=collate,
                                                     persistent_workers=False))
    feats = _Features(net) if pr.get("enabled") and float(pr.get("feature_weight", 0)) > 0 else None
    amp = {"bf16": torch.bfloat16, "fp16": torch.float16}.get(t["amp"]) if device.type == "cuda" else None
    stop = {"flag": False}

    def _sig(*_):
        stop["flag"] = True
    for s_ in (signal.SIGTERM, signal.SIGUSR1):
        signal.signal(s_, _sig)
    n_params = MD.n_params(net)
    log(f"device {device}, params {n_params}, strides {net.strides}, start {start}, pair {bool(pr.get('enabled'))}, "
        f"real {bool(rl.get('enabled'))}, display {cfg['synth'].get('display')}")
    step, t0 = start, time.time()
    net.train()
    with open(rdir / "metrics.jsonl", "a") as mf:
        for batch in loader:
            batch = {k: v.to(device, non_blocking=True) for k, v in batch.items()}
            if pr.get("enabled"):
                xin = torch.cat([batch["x"], batch["x2"]])
            else:
                xin = batch["x"]
            n_real = 0
            if real_iter is not None:
                rb = {k: v.to(device, non_blocking=True) for k, v in next(real_iter).items()}
                n_real = rb["xr"].shape[0]
                xin = torch.cat([xin, rb["xr"], rb["xr2"]])
            with torch.autocast(device.type, dtype=amp, enabled=amp is not None):
                out = net(xin)
            lg = out["nuclei"]
            f = feats.h if feats is not None else None
            b1 = batch["x"].shape[0]
            loss, terms = loss_fn({"nuclei": lg[:b1]}, batch, cfg["loss"]["dice"], cfg["loss"]["dist_weight"])
            if pr.get("enabled"):
                b2 = {"nuc_fg": batch["nuc_fg2"], "nuc_dist": batch["nuc_dist2"], "nuc_w": batch["nuc_w2"]}
                loss2, terms2 = loss_fn({"nuclei": lg[b1:2 * b1]}, b2, cfg["loss"]["dice"], cfg["loss"]["dist_weight"])
                loss = 0.5 * (loss + loss2)
                terms = {k: 0.5 * (v + terms2[k]) for k, v in terms.items()}
                ct = consistency_terms(lg[:b1], lg[b1:2 * b1], batch["cons_w"],
                                       None if f is None else f[:b1], None if f is None else f[b1:2 * b1])
                lam = float(pr["weight"]) * _ramp(step, pr.get("ramp_steps", 0))
                loss = loss + lam * (ct["cons_fg"] + ct["cons_dist"])
                if "cons_feat" in ct:
                    loss = loss + lam * float(pr["feature_weight"]) * ct["cons_feat"]
                terms.update({k: float(v.detach()) for k, v in ct.items()}, cons_lambda=lam)
            if n_real:
                o = xin.shape[0] - 2 * n_real
                rt = consistency_terms(lg[o:o + n_real], lg[o + n_real:], rb["wr"])
                lam_r = float(rl["weight"]) * _ramp(step, pr.get("ramp_steps", 0))
                loss = loss + lam_r * (rt["cons_fg"] + rt["cons_dist"])
                terms.update(real_fg=float(rt["cons_fg"].detach()), real_dist=float(rt["cons_dist"].detach()))
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 12.0)
            opt.step()
            sched.step()
            step += 1
            if step % int(t["log_every"]) == 0:
                rec = dict(step=step, loss=float(loss.detach()), **terms, lr=sched.get_last_lr()[0],
                           s_per_step=(time.time() - t0) / int(t["log_every"]))
                mf.write(json.dumps(rec) + "\n")
                mf.flush()
                log(json.dumps(rec))
                t0 = time.time()
            if (rdir / "STOP").exists():
                stop["flag"] = True
            if step % int(t["ckpt_every"]) == 0 or step == int(t["steps"]) or stop["flag"]:
                save_checkpoint(rdir, step, net, opt, sched, None, hcfg, int(t["keep_ckpts"]), device=device)
            if stop["flag"] and step < int(t["steps"]):
                (rdir / "STOP").unlink(missing_ok=True)
                log(f"stop requested: checkpointed at step {step}")
                return 3
    _atomic_json(rdir / "DONE.json", dict(step=step, params=n_params, config_hash=C.config_hash(hcfg),
                                          synth_hash=synth_hash(cfg), display=cfg["synth"].get("display"),
                                          display_ranges_sha256=display_ranges_sha))
    log(f"done at step {step}")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.synth.train", description=__doc__.split("\n\n")[0])
    ap.add_argument("config")
    ap.add_argument("--run-dir", action="store_true", help="print the run directory and exit")
    ap.add_argument("overrides", nargs="*")
    a = ap.parse_args(argv)
    cfg = load(a.config, a.overrides)
    if a.run_dir:
        print(run_dir(cfg))
        return 0
    return train(cfg)


if __name__ == "__main__":
    sys.exit(main())
