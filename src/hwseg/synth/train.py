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
one; a ``STOP`` file in the run directory or SIGTERM / SIGUSR1 checkpoints at the next step and exits 3."""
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
              "cases": {"full": 0.4, "planes": 0.1, "chunk": 0.1, "stride_masked": 0.1, "stride_compact": 0.3},
              "plane_context": 5,                     # 2-D mode: planes rendered around the training plane
              "augment": [{"name": "contrast", "p": 0.8, "scale": [0.7, 1.4], "shift": [-0.3, 0.3]},
                          {"name": "gamma", "p": 0.3, "range": [0.7, 1.5]},
                          {"name": "flip", "p": 1.0, "axes": [1, 2]}]},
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
    return C.load_config(None, [{"seed": cfg["seed"], "data": {"patch": patch, "dense": ["nuclei"], "norm": "view",
                                                               "task": "none"},
                                 "model": model, "loss": {"dice": bool(cfg["loss"]["dice"])},
                                 "optim": cfg["optim"], "run": {"name": cfg["run"]["name"]}}], expand=False)


def run_dir(cfg) -> Path:
    return Path(os.path.expandvars(cfg["run"]["root"])) / cfg["run"]["name"]


# --------------------------------------------------------------------------------------------- data


class SynthNuclei:
    """Index-deterministic training samples: dict(x (1, z, y, x), spacing (3,) log2 um, nuc_fg, nuc_dist, nuc_w)."""

    def __init__(self, cfg, seed_base=TRAIN_SEED_BASE):
        s = cfg["synth"]
        self.mode, self.shape, self.stains = s["mode"], tuple(s["shape"]), tuple(s["stains"])
        self.priors = PR.load(os.path.expandvars(s["priors"])) if s.get("priors") and os.path.exists(
            os.path.expandvars(s["priors"])) else None
        kinds = list(s["cases"])
        p = np.asarray([float(s["cases"][k]) for k in kinds])
        self.kinds, self.probs = kinds, p / p.sum()
        self.augment, self.seed, self.base = list(s["augment"]), int(cfg["seed"]), int(seed_base)
        self.context = int(s.get("plane_context", 5))

    def __len__(self):
        return 1 << 30

    def sample(self, i):
        from ..train.augment import apply
        from ..train.targets import distance_target
        seed = self.base + self.seed * SEED_STRIDE + int(i)
        rng = np.random.default_rng(np.random.SeedSequence([seed, 1]))
        stain = self.stains[int(rng.integers(len(self.stains)))]
        if self.mode == "2d":
            kinds = [k for k in self.kinds if k in ("full", "chunk")] or ["full"]
            case = None if rng.random() < 0.8 else "chunk" if "chunk" in kinds else None
            shape = (self.context, *self.shape[1:])
            smp = G.generate(seed, shape, self.priors, stain, case=case)
            z = self.context // 2
            sl = slice(z, z + 1)
            x, inst, obs = G.normalize(smp)[sl], G.relabel(smp["inst"][sl]), smp["observed"][sl]
            faint = smp["faint"][sl]
            sp = smp["spacing_um"]
        else:
            kind = self.kinds[int(rng.choice(len(self.kinds), p=self.probs))]
            smp = G.generate(seed, self.shape, self.priors, stain, case=None if kind == "full" else kind)
            x, inst, obs, sp = G.normalize(smp), smp["inst"], smp["observed"], smp["spacing_um"]
            faint = smp["faint"]
        tg = {"nuc_fg": (inst > 0).astype(np.float32), "nuc_dist": distance_target(inst, sp),
              "nuc_w": (obs & ~faint).astype(np.float32)}     # faint nuclei (under the contrast floor): no loss
        x, _ = apply(x, rng, sp, self.augment, targets=tg)
        return dict(x=np.ascontiguousarray(x[None], np.float32), spacing=np.log2(sp).astype(np.float32),
                    **{k: np.ascontiguousarray(v, np.float32) for k, v in tg.items()})

    def __getitem__(self, i):
        return self.sample(i)


def collate(items):
    import torch
    return {k: torch.from_numpy(np.stack([it[k] for it in items])) for k in items[0]}


# --------------------------------------------------------------------------------------------- training


def loss_fn(out, batch, dice=True, dist_weight=1.0):
    from ..train.losses import dense_terms
    terms = dense_terms(out, batch, dice)
    return terms["nuclei"] + float(dist_weight) * terms["dist"], {k: float(v.detach()) for k, v in terms.items()}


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
    (rdir / "config.yaml").write_text(yaml.safe_dump(hcfg, sort_keys=False))
    (rdir / "synth.yaml").write_text(yaml.safe_dump(cfg, sort_keys=False))
    if (rdir / "DONE.json").exists():
        log(f"{rdir}: already done")
        return 0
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
    bs = int(t["batch_size"])
    loader = torch.utils.data.DataLoader(ds, batch_size=bs, sampler=StepSampler(start, int(t["steps"]), bs),
                                         num_workers=int(t["num_workers"]), collate_fn=collate,
                                         persistent_workers=False, prefetch_factor=4 if int(t["num_workers"]) else None)
    amp = {"bf16": torch.bfloat16, "fp16": torch.float16}.get(t["amp"]) if device.type == "cuda" else None
    stop = {"flag": False}

    def _sig(*_):
        stop["flag"] = True
    for s_ in (signal.SIGTERM, signal.SIGUSR1):
        signal.signal(s_, _sig)
    n_params = MD.n_params(net)
    log(f"device {device}, params {n_params}, strides {net.strides}, start {start}")
    step, t0 = start, time.time()
    net.train()
    with open(rdir / "metrics.jsonl", "a") as mf:
        for batch in loader:
            batch = {k: v.to(device, non_blocking=True) for k, v in batch.items()}
            with torch.autocast(device.type, dtype=amp, enabled=amp is not None):
                out = net(batch["x"])
            loss, terms = loss_fn(out, batch, cfg["loss"]["dice"], cfg["loss"]["dist_weight"])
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
    _atomic_json(rdir / "DONE.json", dict(step=step, params=n_params, config_hash=C.config_hash(hcfg)))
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
