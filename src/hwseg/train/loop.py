"""Restart-safe training loop with run provenance and local tracking.

Run directory (``config.run_dir``), written by rank 0:

- ``config.yaml`` resolved config; ``run.json`` provenance (git commit, config hash, data file hashes, seed,
  hardware, Slurm ids); ``starts.jsonl`` one line per (re)start, with the step it resumed from;
- ``metrics.jsonl`` training log; ``gpu.csv`` nvidia-smi samples; ``eval.json`` held-out metrics;
- ``checkpoints/ckpt-XXXXXXX.pt`` written atomically (tmp file + rename), the last ``keep_ckpts`` kept;
- ``DONE.json`` when finished; a requeued job that finds it exits at once.

Stopping: SIGTERM/SIGUSR1, or a file named ``STOP`` in the run directory (the Slurm template touches it on the
pre-timeout/preemption signal, because con-duct only forwards SIGINT), makes the loop checkpoint at the next step
and exit with ``EXIT_REQUEUE`` so the launcher can requeue. Data are index-deterministic (see datasets), so a
resumed run draws exactly the samples it would have drawn without the interruption."""
from __future__ import annotations

import hashlib
import json
import math
import os
import platform
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np

from . import config as C
from . import datasets as D
from . import losses as LS
from . import metrics as M

EXIT_REQUEUE = 3
LABEL_NOTE = ("Targets are heuristic tissue strata of the snapshot bank (Otsu, distance and top-hat rules on a ~100 um "
              "grid), not annotations: agreement with them is consistency with the heuristic, not validation.")


# --------------------------------------------------------------------------------------------------- provenance


def _git(*a):
    try:
        return subprocess.run(["git", "-C", str(C.ROOT), *a], capture_output=True, text=True, timeout=20).stdout.strip()
    except Exception:
        return ""


def data_identity(cfg) -> dict:
    """sha256 of the input files the run depends on (the bank's SHA256SUMS in turn pins every shard). For streamed
    zarr data the source URL is recorded too; remote chunk contents cannot be hashed up front."""
    d = cfg["data"]
    files = ("manifest", "splits", "sha256sums") if d["kind"] == "bank" else ("splits", "assets")
    out = {k: dict(path=os.path.basename(d[k]), sha256=D.sha256_file(d[k]) if os.path.exists(d[k]) else None)
           for k in files}
    if d["kind"] == "zarr":
        out["zarr_base"] = dict(url=d["zarr_base"])
    if d.get("case"):                                         # the use-case recipe (issue #155) is an input file too
        p = os.path.join(d["case_dir"], f"{d['case']}.csv.gz")
        out["case_manifest"] = dict(path=os.path.basename(p), sha256=D.sha256_file(p) if os.path.exists(p) else None)
    ck = cfg.get("init", {}).get("checkpoint")
    if ck:                                                    # a pretrained body (issue #14) is an input file too
        out["init"] = {"path": os.path.basename(ck), "sha256": D.sha256_file(ck) if os.path.exists(ck) else None}
    return out


def run_identity(cfg, world, chash=None) -> dict:
    """What must not change between the starts of one run: config hash (``chash``, default ``C.config_hash``),
    input-file hashes and world size (the data stream is split by rank, so a different GPU count is a different
    run)."""
    data = {k: v.get("sha256", v.get("url")) for k, v in data_identity(cfg).items()}
    ident = dict(config_hash=chash or C.config_hash(cfg), data=data, world_size=world)
    ident["sha256"] = hashlib.sha256(C.canonical(ident).encode()).hexdigest()
    return ident


def check_identity(rdir, ident):
    """Raise if rdir holds a run with a different identity. Runs on every rank before any collective, so a
    mismatch stops all ranks instead of leaving some waiting in a barrier."""
    p = Path(rdir) / "run.json"
    if not p.exists():
        return
    old = json.loads(p.read_text())
    old_ident = old.get("identity") or dict(config_hash=old.get("config_hash"))
    diff = sorted(k for k in ("config_hash", "data", "world_size") if k in old_ident and old_ident[k] != ident[k])
    if diff:
        raise RuntimeError(f"{rdir} holds a run that differs in {', '.join(diff)}; set run.id for a new run "
                           f"(old {[old_ident.get(k) for k in diff]}, new {[ident[k] for k in diff]})")


def hardware() -> dict:
    import torch
    hw = dict(host=socket.gethostname(), platform=platform.platform(), cpu_count=os.cpu_count(),
              python=sys.version.split()[0], torch=torch.__version__, numpy=np.__version__,
              cuda=torch.version.cuda, cudnn=torch.backends.cudnn.version() if torch.cuda.is_available() else None,
              gpus=[torch.cuda.get_device_name(i) for i in range(torch.cuda.device_count())])
    try:
        hw["nvidia_driver"] = subprocess.run(["nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"],
                                             capture_output=True, text=True, timeout=20).stdout.split()[0]
    except Exception:
        pass
    return hw


def slurm_env() -> dict:
    keys = ("SLURM_JOB_ID", "SLURM_ARRAY_JOB_ID", "SLURM_ARRAY_TASK_ID", "SLURM_JOB_PARTITION", "SLURMD_NODENAME",
            "SLURM_RESTART_COUNT", "SLURM_JOB_GPUS", "SLURM_GPUS_ON_NODE")
    return {k: os.environ[k] for k in keys if k in os.environ}


class GpuMonitor(threading.Thread):
    """Samples nvidia-smi into gpu.csv every ``interval`` seconds; ``summary()`` gives mean/max utilisation."""

    Q = "timestamp,index,name,utilization.gpu,memory.used,memory.total,power.draw"

    def __init__(self, path, interval=5.0):
        super().__init__(daemon=True)
        self.path, self.interval, self.stop_ev, self.util, self.mem = Path(path), float(interval), threading.Event(), [], []

    def run(self):
        new = not self.path.exists()
        with open(self.path, "a") as f:
            if new:
                f.write(self.Q + "\n")
            while not self.stop_ev.is_set():
                try:
                    out = subprocess.run(["nvidia-smi", f"--query-gpu={self.Q}", "--format=csv,noheader,nounits"],
                                         capture_output=True, text=True, timeout=10).stdout
                except Exception:
                    return
                for line in out.strip().splitlines():
                    f.write(line + "\n")
                    p = [s.strip() for s in line.split(",")]
                    try:
                        self.util.append(float(p[3]))
                        self.mem.append(float(p[4]))
                    except (ValueError, IndexError):
                        pass
                f.flush()
                self.stop_ev.wait(self.interval)

    def summary(self):
        if not self.util:
            return None
        return dict(samples=len(self.util), util_mean_pct=round(float(np.mean(self.util)), 1),
                    util_max_pct=float(np.max(self.util)), mem_max_mib=float(np.max(self.mem)))


class Tracker:
    """Local JSON-lines log, plus optional W&B / MLflow (imported only when enabled)."""

    def __init__(self, cfg, rdir, enabled=True):
        self.f = open(rdir / "metrics.jsonl", "a") if enabled else None
        self.wandb = self.mlflow = None
        if not enabled:
            return
        t = cfg["tracking"]
        if t["wandb"]:
            try:
                import wandb
                self.wandb = wandb.init(project=t["project"], name=rdir.name, id=rdir.name, resume="allow",
                                        config=cfg, dir=str(rdir))
            except Exception as e:                        # tracking must never kill a run
                print(f"tracking: wandb disabled ({e})", file=sys.stderr)
        if t["mlflow"]:
            try:
                import mlflow
                mlflow.set_experiment(t["project"])
                self.mlflow = mlflow.start_run(run_name=rdir.name)
                mlflow.log_params({"config_hash": C.config_hash(cfg)})
            except Exception as e:
                print(f"tracking: mlflow disabled ({e})", file=sys.stderr)

    def log(self, rec):
        if self.f is None:
            return
        self.f.write(json.dumps(rec) + "\n")
        self.f.flush()
        nums = {k: v for k, v in rec.items() if isinstance(v, (int, float)) and k != "step"}
        if self.wandb:
            self.wandb.log(nums, step=rec.get("step"))
        if self.mlflow:
            import mlflow
            mlflow.log_metrics(nums, step=rec.get("step", 0))

    def close(self):
        if self.f:
            self.f.close()
        if self.wandb:
            self.wandb.finish()
        if self.mlflow:
            import mlflow
            mlflow.end_run()


# --------------------------------------------------------------------------------------------------- checkpoints


def _fsync_replace(tmp, path):
    with open(tmp, "rb") as f:
        os.fsync(f.fileno())
    os.replace(tmp, path)
    try:
        fd = os.open(os.path.dirname(os.path.abspath(path)), os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass


def _atomic_json(path, obj):
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(obj, indent=1, default=str))
    _fsync_replace(tmp, path)


def checkpoints(rdir):
    d = Path(rdir) / "checkpoints"
    return sorted(d.glob("ckpt-*.pt")) if d.exists() else []


def latest_checkpoint(rdir):
    cks = checkpoints(rdir)
    return cks[-1] if cks else None


def load_checkpoint(rdir, device, log=print):
    """Newest readable checkpoint (weights_only load). A corrupt newest file falls back to the previous kept one."""
    import torch
    for ck in reversed(checkpoints(rdir)):
        try:
            return ck, torch.load(ck, map_location=device, weights_only=True)
        except Exception as e:                                # truncated or corrupt file
            log(f"{ck.name}: unreadable ({type(e).__name__}: {e}); trying the previous checkpoint")
    return None, None


def save_checkpoint(rdir, step, model, opt, sched, scaler, cfg, keep, ident=None, device=None):
    import torch
    d = Path(rdir) / "checkpoints"
    d.mkdir(parents=True, exist_ok=True)
    path = d / f"ckpt-{step:07d}.pt"
    tmp = Path(str(path) + ".tmp")
    cuda = device is not None and device.type == "cuda"
    torch.save(dict(step=step, model=model.state_dict(), opt=opt.state_dict(), sched=sched.state_dict(),
                    scaler=scaler.state_dict() if scaler is not None else None, config_hash=C.config_hash(cfg),
                    identity=(ident or {}).get("sha256"), torch_rng=torch.get_rng_state(),
                    cuda_rng=torch.cuda.get_rng_state(device) if cuda else None), tmp)
    _fsync_replace(tmp, path)
    for old in checkpoints(rdir)[:-keep]:
        old.unlink()
    return path


def restore_rng(st, device, rank, seed, start):
    """Rank 0 restores the RNG states it saved (CPU and its own CUDA device). map_location may have moved them to
    the GPU; RNG states must be CPU byte tensors. Other ranks reseed deterministically from (seed, rank, step)."""
    import torch
    if rank != 0:
        torch.manual_seed(seed + rank + 1_000_003 * start)
        return
    torch.set_rng_state(st["torch_rng"].cpu())
    if st.get("cuda_rng") is not None and device.type == "cuda":
        torch.cuda.set_rng_state(st["cuda_rng"].cpu(), device)


# --------------------------------------------------------------------------------------------------- sampler


class StepSampler:
    """Global sample indices for steps [start, steps): rank r of w takes slice r of every global batch."""

    def __init__(self, start, steps, batch, rank=0, world=1):
        self.start, self.steps, self.batch, self.rank, self.world = start, steps, batch, rank, world

    def __iter__(self):
        gb = self.batch * self.world
        for s in range(self.start, self.steps):
            base = s * gb + self.rank * self.batch
            yield from range(base, base + self.batch)

    def __len__(self):
        return max(0, self.steps - self.start) * self.batch


def lr_at(step, cfg):
    o, n = cfg["optim"], cfg["train"]["steps"]
    w = int(o["warmup_steps"])
    if w and step < w:
        return (step + 1) / w
    if o["schedule"] == "cosine":
        return 0.5 * (1 + math.cos(math.pi * min(1.0, (step - w) / max(1, n - w))))
    return 1.0


# --------------------------------------------------------------------------------------------------- evaluation


def as_heads(out):
    """Models return either view-level logits (tiny3d) or a dict of heads (unet3d); always give a dict."""
    return out if isinstance(out, dict) else {"cls": out}


def model_inputs(b, device):
    """Model inputs of a batch beyond (x, spacing): the coarser context view and its presence flag of candidate (a)
    (issue #13, ``model.arch: multilevel``); none for any other model."""
    return {k: b[k].to(device, non_blocking=True) for k in D.CONTEXT_KEYS if k in b}


def eval_indices(ds, max_rows=0):
    """Every row, or a class-stratified deterministic subsample of max_rows (round robin over classes)."""
    n = len(ds)
    if not max_rows or max_rows >= n:
        return list(range(n))
    by = {c: list(np.flatnonzero(ds.targets == c)) for c in np.unique(ds.targets)}
    out = []
    while len(out) < max_rows:
        for c in sorted(by):
            if by[c] and len(out) < max_rows:
                out.append(int(by[c].pop(0)))
    return sorted(out)


def evaluate(model, ds, device, batch_size=32, max_rows=0, amp_dtype=None):
    """Centre-crop, unaugmented predictions on every row of ds (or a stratified subsample); imbalance-aware report
    against the heuristic labels."""
    import torch
    idx_all = eval_indices(ds, int(max_rows))
    loader = torch.utils.data.DataLoader(idx_all, batch_size=batch_size, shuffle=False, num_workers=0,
                                         collate_fn=lambda idx: D.collate([ds[i] for i in idx]))
    model.eval()
    ys, ps = [], []
    with torch.no_grad():
        for b in loader:
            with torch.autocast(device.type, dtype=amp_dtype, enabled=amp_dtype is not None):
                logits = as_heads(model(b["x"].to(device), b["spacing"].to(device), **model_inputs(b, device)))["cls"]
            ps.append(torch.softmax(logits.float(), 1).cpu().numpy())
            ys.append(b["y"].numpy())
    model.train()
    y, p = np.concatenate(ys), np.concatenate(ps)
    rep = M.classification_report(y, p.argmax(1), p, names=list(D.TISSUES))
    rows = [ds.rows[i] for i in idx_all]
    rep["per_level_balanced_accuracy"] = {}
    for lv in sorted({int(r["level"]) for r in rows}):
        m = np.array([int(r["level"]) == lv for r in rows])
        rep["per_level_balanced_accuracy"][str(lv)] = M.classification_report(
            y[m], p[m].argmax(1), names=list(D.TISSUES))["balanced_accuracy"]
    rep["ci95"] = M.bootstrap_classification(y, p)
    rep["note"] = LABEL_NOTE
    small = min((v["support"] for v in rep["per_class"].values() if v["support"]), default=0)
    rep["sample_size_note"] = (f"{rep['n']} rows, as few as {small} per class (fewer than the 30 positives per label "
                               "guideline): treat per-class numbers as rough. Predictions are argmax; there is no "
                               "validation split for tuning thresholds.")
    return rep


# --------------------------------------------------------------------------------------------------- main loop


def _dist():
    world = int(os.environ.get("WORLD_SIZE", "1"))
    rank, local = int(os.environ.get("RANK", "0")), int(os.environ.get("LOCAL_RANK", "0"))
    return world, rank, local


def train(cfg: dict, log=print) -> int:
    """Train (or resume) the run described by a resolved config. Returns 0 when done, EXIT_REQUEUE when stopped."""
    import torch
    import yaml

    from . import model as MD

    t_start = time.time()
    world, rank, local = _dist()
    main = rank == 0
    rdir = C.run_dir(cfg)
    old_run = rdir / "run.json"                              # a run recorded under an earlier hash rule keeps it
    t, chash = cfg["train"], C.recorded_hash(cfg, json.loads(old_run.read_text()).get("config_hash")
                                             if old_run.is_file() else None)
    ident = run_identity(cfg, world, chash)
    check_identity(rdir, ident)                              # before DONE.json and before any collective
    if (rdir / "DONE.json").exists():
        log(f"{rdir}: DONE.json present, nothing to do")
        return 0
    if world > 1 and not torch.distributed.is_initialized():
        torch.distributed.init_process_group("nccl" if torch.cuda.is_available() else "gloo")
    device = torch.device(f"cuda:{local}" if torch.cuda.is_available() else "cpu")
    if device.type == "cuda":
        torch.cuda.set_device(device)
    if main:
        rdir.mkdir(parents=True, exist_ok=True)
        (rdir / "STOP").unlink(missing_ok=True)
    if world > 1:
        torch.distributed.barrier()

    ssl_on = bool(cfg["ssl"]["enabled"])                     # self-supervised pretraining (issue #14)
    if ssl_on or cfg["init"]["checkpoint"] or cfg["init"]["freeze"]:
        from . import ssl as SSL
    torch.manual_seed(cfg["seed"] + rank)
    ds = SSL.build_dataset(cfg) if ssl_on else D.build(cfg, "train")
    n_classes = len(D.TISSUES)
    net = SSL.build(cfg) if ssl_on else MD.build(cfg, n_classes)
    init_rec = None
    if cfg["init"]["checkpoint"]:                             # pretrained body; a resumed run overwrites it below
        init_rec = SSL.load_init(net.body if ssl_on else net, cfg["init"]["checkpoint"], cfg["init"]["parts"],
                                 log if main else (lambda *a: None))
    if cfg["init"]["freeze"]:
        n_frozen = SSL.freeze(net.body if ssl_on else net, cfg["init"]["freeze"], log if main else (lambda *a: None))
        init_rec = {**(init_rec or {}), "frozen": list(cfg["init"]["freeze"]), "n_frozen_params": n_frozen}
    net = net.to(device)
    dense = bool(cfg["data"]["dense"])
    model = torch.nn.parallel.DistributedDataParallel(net, device_ids=[local] if device.type == "cuda" else None) \
        if world > 1 else net
    opt = torch.optim.AdamW(net.parameters(), lr=cfg["optim"]["lr"], weight_decay=cfg["optim"]["weight_decay"])
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: lr_at(s, cfg))
    amp = None if device.type != "cuda" or t["amp"] == "none" else (torch.bfloat16 if t["amp"] == "bf16" else torch.float16)
    scaler = torch.amp.GradScaler("cuda") if amp == torch.float16 else None
    weight = None
    if cfg["loss"]["class_weights"] == "balanced" and cfg["data"]["task"] != "none":
        cc = ds.class_counts(n_classes).astype(float)
        weight = torch.tensor(np.where(cc > 0, cc.sum() / np.maximum(cc, 1) / max((cc > 0).sum(), 1), 0.0),
                              dtype=torch.float32, device=device)
    lossf = torch.nn.CrossEntropyLoss(weight=weight, ignore_index=-1)
    cls_loss = lossf if cfg["data"]["task"] != "none" else None

    start = 0
    ck, st = load_checkpoint(rdir, device, log)
    if ck is not None:
        if st["config_hash"] != chash or st.get("identity", ident["sha256"]) != ident["sha256"]:
            raise RuntimeError(f"{ck}: checkpoint identity differs from this run (config, data or world size)")
        net.load_state_dict(st["model"])
        opt.load_state_dict(st["opt"])
        sched.load_state_dict(st["sched"])
        if scaler is not None and st["scaler"]:
            scaler.load_state_dict(st["scaler"])
        start = int(st["step"])
        restore_rng(st, device, rank, cfg["seed"], start)
        log(f"resumed from {ck.name} at step {start}")

    stop = {"flag": False, "why": ""}

    def on_signal(sig, _frame):
        stop["flag"], stop["why"] = True, signal.Signals(sig).name
    if threading.current_thread() is threading.main_thread():
        for s in (signal.SIGTERM, signal.SIGUSR1):
            signal.signal(s, on_signal)

    gpu = None
    tracker = Tracker(cfg, rdir, enabled=main)
    if main:
        (rdir / "config.yaml").write_text(yaml.safe_dump(cfg, sort_keys=False))
        prov_path = rdir / "run.json"
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        created = json.loads(prov_path.read_text()).get("created_utc", now) if prov_path.exists() else now
        # rewritten on every start, so it describes the code and inputs of the latest segment (history: starts.jsonl)
        prov = dict(config_hash=chash, identity=ident, seed=cfg["seed"], git_commit=_git("rev-parse", "HEAD"),
                    git_dirty=bool(_git("status", "--porcelain", "--untracked-files=no")), data=data_identity(cfg),
                    n_train_rows=len(ds),
                    train_class_counts=ds.class_counts(n_classes).tolist()
                    if cfg["data"]["kind"] == "bank" and not ssl_on else None,
                    classes=list(D.TISSUES), label_note=SSL.NOTE if ssl_on else LABEL_NOTE, world_size=world,
                    created_utc=created, updated_utc=now, resumed_from=start)
        if init_rec:
            prov["init"] = init_rec
        if cfg["data"]["label_subset"] != C.DEFAULTS["data"]["label_subset"] and not ssl_on:
            prov["label_subset"] = {**cfg["data"]["label_subset"], "n_labelled_rows": len(ds)}
        if cfg["data"]["kind"] == "bank":                     # DECISION-pseudo-labels.md: declare the label mix
            prov["label_mix"] = ds.label_mix()
            if ds.acq_stats:
                prov["acquisition_stats"] = ds.acq_stats
            prov["model_params"] = MD.n_params(net)
        _atomic_json(prov_path, prov)
        with open(rdir / "starts.jsonl", "a") as f:
            f.write(json.dumps(dict(time_utc=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), resumed_from=start,
                                    git_commit=_git("rev-parse", "HEAD"), command=" ".join(sys.argv),
                                    hardware=hardware(), slurm=slurm_env())) + "\n")
        if device.type == "cuda":
            gpu = GpuMonitor(rdir / "gpu.csv", cfg["tracking"]["gpu_poll_s"])
            gpu.start()

    sampler = StepSampler(start, t["steps"], t["batch_size"], rank, world)
    nw = int(t["num_workers"])
    loader = torch.utils.data.DataLoader(ds, batch_size=t["batch_size"], sampler=sampler, num_workers=nw,
                                         collate_fn=SSL.collate if ssl_on else D.collate, pin_memory=device.type == "cuda",
                                         persistent_workers=False, prefetch_factor=4 if nw else None)
    model.train()
    step, t0, seen, losses, code = start, time.time(), 0, [], 0
    terms_log: dict = {}
    t_data, t_last = 0.0, time.time()
    for b in loader:
        t_data += time.time() - t_last
        n_b = len(b["row"])
        if ssl_on:
            loss, terms = SSL.step_loss(model, b, cfg, device, amp)
            for k, v in terms.items():
                terms_log.setdefault(k, []).append(float(v.detach()))
        elif dense:
            x, sp, y = b["x"].to(device, non_blocking=True), b["spacing"].to(device), b["y"].to(device)
            with torch.autocast(device.type, dtype=amp, enabled=amp is not None):
                heads = as_heads(model(x, sp, **model_inputs(b, device)))
            tb = {k: b[k].to(device, non_blocking=True) for k in D.ALL_TARGET_KEYS if k in b}
            loss, terms = LS.total(heads, dict(tb, y=y), cfg, cls_loss)
            for k, v in terms.items():
                terms_log.setdefault(k, []).append(float(v.detach()))
        else:
            x, sp, y = b["x"].to(device, non_blocking=True), b["spacing"].to(device), b["y"].to(device)
            with torch.autocast(device.type, dtype=amp, enabled=amp is not None):
                loss = lossf(as_heads(model(x, sp, **model_inputs(b, device)))["cls"].float(), y)
        opt.zero_grad(set_to_none=True)
        if scaler is not None:
            scaler.scale(loss).backward()
            scaler.step(opt)
            scaler.update()
        else:
            loss.backward()
            opt.step()
        sched.step()
        step += 1
        seen += n_b
        losses.append(float(loss.detach()))
        if t["stop_after_steps"] and step - start >= int(t["stop_after_steps"]) and step < t["steps"]:
            stop["flag"], stop["why"] = True, "stop_after_steps"
        if main and (rdir / "STOP").exists():
            stop["flag"], stop["why"] = True, stop["why"] or "STOP file"
        flag = stop["flag"]
        if world > 1:
            f = torch.tensor([float(flag)], device=device)
            torch.distributed.all_reduce(f)
            flag = bool(f.item())
        if main and (step % t["log_every"] == 0 or step == t["steps"] or flag):
            el = time.time() - t0
            rec = dict(step=step, loss=float(np.mean(losses)), lr=float(sched.get_last_lr()[0]),
                       samples_per_s=round(seen * world / max(el, 1e-9), 1), data_wait_frac=round(t_data / max(el, 1e-9), 3),
                       elapsed_s=round(el, 1))
            for k, v in terms_log.items():
                rec[f"loss_{k}"] = float(np.mean(v))
            if device.type == "cuda":
                rec["max_mem_mib"] = round(torch.cuda.max_memory_allocated(device) / 2**20, 1)
            tracker.log(rec)
            log(json.dumps(rec))
            losses, terms_log = [], {}
        if main and (step % t["ckpt_every"] == 0 or step == t["steps"] or flag):
            save_checkpoint(rdir, step, net, opt, sched, scaler, cfg, int(t["keep_ckpts"]), ident, device)
        if world > 1 and (step % t["ckpt_every"] == 0 or flag):
            torch.distributed.barrier()
        if flag:
            log(f"stopping at step {step} ({stop['why']}); checkpoint written, exit {EXIT_REQUEUE} for requeue")
            code = EXIT_REQUEUE
            break
        t_last = time.time()

    if code == 0 and main:
        rep = {}
        for which in cfg["data"]["eval_splits"] if ssl_on and cfg["data"]["kind"] == "bank" else ():
            rep[which] = SSL.evaluate(net, SSL.build_dataset(cfg, which), device, amp, t["batch_size"], t["max_eval_rows"],
                                      cfg["ssl"]["norm_target"])
            log(f"eval {which} (self-supervised check, no labels): recon_rel={rep[which]['recon_rel']:.3f} "
                f"(blur fill {rep[which]['blur_fill_rel']:.3f}) xscale_acc={rep[which]['xscale_acc']}")
        has_cls = "cls" in getattr(net, "heads", ("cls",))
        for which in cfg["data"]["eval_splits"] if cfg["data"]["kind"] == "bank" and cfg["data"]["task"] != "none" else ():
            eds = D.build(cfg, which)
            rep[which] = evaluate(net, eds, device, t["eval_batch_size"], t["max_eval_rows"], amp) if has_cls else {}
            if has_cls:
                log(f"eval {which}: n={rep[which]['n']} BA={rep[which]['balanced_accuracy']:.3f} "
                    f"(chance {rep[which]['chance_balanced_accuracy']:.3f}) macro-F1={rep[which]['macro_f1']:.3f} "
                    f"MCC={rep[which]['mcc']:.3f} macro PR-AUC={rep[which]['macro_pr_auc']:.3f} "
                    f"(floor {rep[which]['macro_pr_auc_floor']:.3f})")
            if dense:
                from . import dense_eval as DE
                rep[which].update(DE.report(net, eds, device, amp, t["max_eval_rows"]))
                dn = rep[which]["dense"]
                log(f"eval {which} dense (consistency with rule targets, not accuracy): " + json.dumps(
                    {k: {m: dn[k].get(m) for m in ("dice", "balanced_accuracy")} for k in ("tissue", "nuclei") if k in dn}))
                if "tasks" in rep[which]:                     # issue #17 task heads
                    log(f"eval {which} task heads (consistency, not accuracy): " + json.dumps(
                        {h: {k: v for k, v in r.get("overall", {}).items() if k in ("dice", "mae", "band_agreement")}
                         for h, r in rep[which]["tasks"]["rule_agreement"].items()}))
        if rep:
            _atomic_json(rdir / "eval.json", dict(step=step, config_hash=chash, splits=rep))
    if gpu is not None:
        gpu.stop_ev.set()
        gpu.join(timeout=15)
    if main:
        summ = dict(step=step, resumed_from=start, exit=code, setup_s=round(t0 - t_start, 1),
                    train_s=round(time.time() - t0, 1), wall_s=round(time.time() - t_start, 1), gpu=gpu.summary() if gpu else None,
                    slurm=slurm_env())
        with open(rdir / "segments.jsonl", "a") as f:
            f.write(json.dumps(summ) + "\n")
        if code == 0:
            _atomic_json(rdir / "DONE.json", summ)
    tracker.close()
    if world > 1:
        torch.distributed.barrier()
        torch.distributed.destroy_process_group()
    return code
