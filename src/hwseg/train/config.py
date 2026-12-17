"""Config system: defaults, a YAML file deep-merged on top, then ``key.sub=value`` overrides (values parsed as YAML).
Unknown keys are errors, so a typo cannot silently fall back to a default. ``${VAR}`` in strings expands from the
environment when the config is resolved.

The config hash covers everything that changes the result (data, model, optimisation, seed) and leaves out where
the run is written, where input files live and how it is tracked (``run``, ``tracking``, ``UNHASHED_KEYS``), so moving a
checkout or a run directory does not change it. The input files themselves are identified by sha256 in provenance."""
from __future__ import annotations

import copy
import hashlib
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]

# Parameters of each model in hwseg.train.model.MODELS (kept in step with the constructors; a test checks). Setting
# model.name to another model starts that section from the new model's defaults instead of merging into the old one.
MODEL_DEFAULTS: dict = {
    "tiny3d": {"width": 16, "depth": 3, "spacing_input": True},
    "unet3d": {"width": 16, "depth": 5, "max_width": 256, "spacing_input": False, "heads": ["cls", "tissue", "nuclei"],
               "strides": [],                 # []: nnU-Net pooling plan from data.patch (hwseg.train.model.pool_plan)
               "norm": "instance",            # instance | batch (keeps the absolute input level; model.norm_layer)
               "kernel_z": 3},                # 3, or 1 for a 2-D U-Net run on every plane (issue #157)
}
# Issue #13: model.arch picks the network of model.name unet3d: unet (#12's U-Net, C2), multilevel (candidate (a), with
# model.context) or transformer (candidate (b), with model.transformer); hwseg.train.model.unet3d. The three keys enter
# COMPAT_DEFAULTS at these defaults, so every config written before them keeps its hash and run directory.
ARCH_DEFAULTS: dict = {
    "arch": "unet",
    "context": {"width": 8, "strides": [[2, 2, 2], [1, 2, 2], [1, 2, 2]], "channels": 16,
                "offset": 2,                  # the context is the view this many levels coarser (same center and shape)
                "dropout": 0.2},              # training: share of samples whose context the dataset drops
    "transformer": {"blocks": [2, 2, 2], "heads": [2, 4, 8], "reduction": [[1, 4, 4], [1, 2, 2], [1, 1, 1]],
                    "mlp_ratio": 4},
}
ARCHS = ("unet", "multilevel", "transformer")
MODEL_DEFAULTS["unet3d"].update(copy.deepcopy(ARCH_DEFAULTS))

DEFAULTS: dict = {
    "seed": 0,
    "data": {
        "kind": "bank",                       # bank: snapshot-bank shards; zarr: random boxes streamed from DANDI
        "bank_dir": "${HWSEG_WORK}/snapshot-bank/v1",   # holds shards/shard-XXXX.npz (manifest paths are relative)
        "manifest": str(ROOT / "bank-manifests" / "v1" / "manifest.csv.gz"),
        "splits": str(ROOT / "bank-manifests" / "v1" / "splits.json"),
        "sha256sums": str(ROOT / "bank-manifests" / "v1" / "SHA256SUMS"),
        "verify_shards": True,                # check each shard's sha256 against SHA256SUMS on first open
        "stains": [],                         # empty: all stains
        "levels": [],                         # empty: all pyramid levels
        "tissues": [],                        # empty: all tissue strata
        "max_shards": 0,                      # 0: all; >0 keeps the first N train shards (smoke runs)
        "sampling": "uniform",                # uniform over rows, or balanced over target classes
        "patch": [16, 64, 64],                # z, y, x voxels cropped from each 16x128x128 view
        "task": "tissue",                     # tissue: view-level heuristic tissue stratum (7 classes); none: no target
        "eval_splits": ["heldout_subject", "heldout_slab"],
        # zarr kind only
        "assets": str(ROOT / "demo" / "assets.json"),
        "zarr_base": "https://dandiarchive.s3.amazonaws.com/zarr/",
        "zarr_acquisitions": 2,               # number of train acquisitions to stream from
        "zarr_min_coverage": 0.2,             # resample a box until this fraction of voxels has data
        "zarr_cache_dir": "",                 # optional capped chunk cache (see hwseg.data.StreamedZarr)
        # dense targets (issue #12, bank only; hwseg.train.targets): rule-made weak labels of source "program"
        "dense": [],                          # any of tissue, nuclei; each needs the model head of the same name
        "norm": "view",                       # view: the view's p01/p99; acquisition: per-slab tissue median and scale
        "nuclei_stains": ["YO", "NN"],        # where the interim nuclei rule is valid (elsewhere weight 0)
        "nuclei_max_voxel_um": 5.25,          # in-plane voxel limit for nuclei targets (4x levels 0-1, 15x 0-3)
        "tissue_sigma_um": 50.0,              # smoothing of the tissue rule
        "nuclei_rule": {},                    # overrides of hwseg.train.targets.NUCLEI_DEFAULTS (e.g. kappa)
        "intensity_units": "normalized",      # units of intensity augmentation parameters: normalized | log (log(I+1),
                                              # converted per acquisition by its robust scale; needs norm=acquisition)
        "target_cache": 128,                  # views whose targets each worker keeps; -1: all, computed before the workers fork
        # use cases by data geometry (issue #155; hwseg.cases): views keep only the case's planes / voxels
        "case": "",                           # "" (whole views) | vol3d | vol3d_gaps | stack2d_gaps | plane2d
        "case_variants": [],                  # empty: all variants (e.g. [s4] of stack2d_gaps, [chunk] of vol3d_gaps)
        "case_layout": "masked",              # masked: missing voxels are 0 (no data); compact: only the kept planes
        "case_targets": "observed",           # observed: dense targets weigh kept voxels only; all: any voxel with data
        "case_dir": str(ROOT / "bank-manifests" / "v1" / "cases"),   # <case>.csv.gz from python -m hwseg.cases build
        # label-efficiency runs (issue #14): the training rows that keep their labels (hwseg.train.datasets.label_subset)
        "label_subset": {"fraction": 1.0,     # share of the (filtered) training views, a seeded random draw, nested
                         "seed": 0,
                         "stains": [],        # empty: all; else only these stains keep labels
                         "levels": []},       # empty: all; else only these levels keep labels
    },
    "augment": [],                            # list of {name, p, ...params}; see hwseg.train.augment.AUGMENTATIONS
    "model": {"name": "tiny3d", **MODEL_DEFAULTS["tiny3d"]},
    "loss": {"class_weights": "none",        # none | balanced (inverse train prevalence)
             "head_weights": {},              # multipliers per loss term: cls, tissue, nuclei, dist (default 1)
             "dice": True,                    # add a soft Dice term to the dense foreground losses (as nnU-Net)
             "source_weights": {}},           # overrides of PseudoLabelPolicy.source_weight (human, pseudo, program...)
    "optim": {"lr": 1e-3, "weight_decay": 1e-4, "warmup_steps": 0, "schedule": "constant"},  # or cosine
    "train": {
        "steps": 100,
        "batch_size": 16,                     # per GPU
        "num_workers": 4,
        "amp": "bf16",                        # bf16 | fp16 | none (CUDA only)
        "log_every": 10,
        "ckpt_every": 25,
        "keep_ckpts": 2,
        "eval_batch_size": 32,
        "max_eval_rows": 0,                   # 0: every held-out row
        "stop_after_steps": 0,                # testing aid: request a stop (as on preemption) after N steps
    },
    # self-supervised pretraining of the unet3d body (issue #14, hwseg.train.ssl); needs data.task=none, no dense
    "ssl": {"enabled": False,
            "mask_ratio": 0.6,                # share of mask blocks hidden in each patch
            "mask_patch": [4, 8, 8],          # z, y, x voxels per mask block
            "mask_value": 0.0,                # hidden voxels are set to this (normalized units)
            "norm_target": True,              # standardize each crop's target (instance norm hides offset and scale)
            "input_only": ["noise"],          # augmentations from the first of these on change the input, not the target
            "recon_weight": 1.0,              # hidden-voxel reconstruction (MSE)
            "visible_weight": 0.0,            # reconstruction of the visible voxels
            "contrast_weight": 0.0,           # > 0: cross-scale pairs (same center, adjacent levels) and InfoNCE
            "temperature": 0.1,
            "proj_dim": 128},
    # initialize a unet3d body from a checkpoint (an SSL run's or a supervised run's); the task heads start fresh
    "init": {"checkpoint": "",                # path; <run>/<file> enters the hash (init_identity), its sha256 the run identity
             "parts": ["enc", "dec"],         # enc: encoder stages (+ FiLM); dec: decoder and up-convolutions
             "freeze": []},                   # parts kept fixed during training (loaded or, without checkpoint, random)
    "run": {"root": "${HWSEG_WORK}/runs", "name": "run", "id": ""},   # run dir = root/name-<id or config hash[:10]>
    "tracking": {"wandb": False, "mlflow": False, "project": "hwseg", "gpu_poll_s": 5.0},
}

RESULT_INDEPENDENT = ("run", "tracking")
EVAL_SPLITS = ("heldout_subject", "heldout_slab")
# Where files live (not what they hold: data identity enters provenance as file hashes, see loop.data_identity),
# plus settings that do not change the result (data are index-deterministic, so num_workers does not matter).
UNHASHED_KEYS = {"data": ("bank_dir", "manifest", "splits", "sha256sums", "assets", "zarr_base", "zarr_cache_dir",
                      "verify_shards"),
             "train": ("num_workers", "log_every", "stop_after_steps")}


# Keys added after run identities existed (issue #12). At these defaults they leave the hash out, so configs written
# before them (e.g. smoke.yaml) keep their hash and run directory; any other value enters the hash as usual.
COMPAT_DEFAULTS = {"data": {"dense": [], "norm": "view", "nuclei_stains": ["YO", "NN"], "nuclei_max_voxel_um": 5.25,
                            "tissue_sigma_um": 50.0, "nuclei_rule": {}},
                   "loss": {"head_weights": {}, "dice": True, "source_weights": {}}}
COMPAT_DEFAULTS["data"]["label_subset"] = DEFAULTS["data"]["label_subset"]        # issue #14
OPTIONAL_SECTIONS = ("ssl", "init")           # issue #14: left out of the hash at their defaults, as COMPAT_DEFAULTS
COMPAT_DEFAULTS["ssl"] = {"norm_target": False}  # issue #14: ssl-mae-v1 predates the key (unstandardized target)
UNHASHED_KEYS["data"] = (*UNHASHED_KEYS["data"], "target_cache")
COMPAT_DEFAULTS["data"]["intensity_units"] = "normalized"           # review of PR #47 (issue #12)
COMPAT_DEFAULTS["model"] = {"norm": "instance", "kernel_z": 3}                 # kernel_z: issue #157
COMPAT_DEFAULTS["model"].update(copy.deepcopy(ARCH_DEFAULTS))        # issue #13
COMPAT_DEFAULTS["data"].update(case="", case_variants=[], case_layout="masked", case_targets="observed")  # #155
UNHASHED_KEYS["data"] = (*UNHASHED_KEYS["data"], "case_dir")
CASES = ("vol3d", "vol3d_gaps", "stack2d_gaps", "plane2d")                  # hwseg.cases.CASES (a test checks)
DENSE = ("tissue", "nuclei")
FREE_DICTS = {"loss.head_weights", "loss.source_weights", "data.nuclei_rule"}
LOSS_TERMS = ("cls", "tissue", "nuclei", "dist")

# Issue #17 task heads (hwseg.train.task_targets). The new data keys enter COMPAT_DEFAULTS at their defaults, so
# configs written before them keep their hash and run directory.
TASK_DATA_DEFAULTS = {
    "vessel_stains": ["LEC", "CD31"],         # endothelial stains: where the vessel rule is valid (elsewhere weight 0)
    "vessel_max_voxel_um": 40.0,              # in-plane voxel limit for vessel targets (4x levels 0-4)
    "vessel_rule": {},                        # overrides of hwseg.train.task_targets.VESSEL_DEFAULTS
}
DEFAULTS["data"].update(copy.deepcopy(TASK_DATA_DEFAULTS))
COMPAT_DEFAULTS["data"].update(copy.deepcopy(TASK_DATA_DEFAULTS))
# slab context maps of the region heads (scripts/slab_context.sh); a location, so not hashed (its index sha256 and
# rule parameters enter run.json through the label mix)
DEFAULTS["data"]["context_dir"] = "${HWSEG_WORK}/slab-context/v1"
UNHASHED_KEYS["data"] = (*UNHASHED_KEYS["data"], "context_dir")
TASK_HEADS = ("vessels", "tissue_sulci", "cortex_wm", "depth")
DENSE = (*DENSE, *TASK_HEADS)
UNET_HEADS = ("cls", *DENSE)
LOSS_TERMS = (*LOSS_TERMS, *TASK_HEADS)
FREE_DICTS = FREE_DICTS | {"data.vessel_rule"}


class ConfigError(ValueError):
    pass


def _merge(base: dict, over: dict, where: str = "") -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if where == "" and k == "model" and isinstance(v, dict) and v.get("name", base[k]["name"]) != base[k]["name"]:
            if v["name"] not in MODEL_DEFAULTS:
                raise ConfigError(f"model.name must be one of {sorted(MODEL_DEFAULTS)}, not {v['name']!r}")
            out[k] = _merge({"name": v["name"], **MODEL_DEFAULTS[v["name"]]}, v, "model.")
            continue
        if k not in base:
            raise ConfigError(f"unknown config key {where + k!r}")
        if where + k in FREE_DICTS:                           # free-form keys: replaced whole, checked in validate()
            if not isinstance(v, dict):
                raise ConfigError(f"{where + k} must be a mapping")
            out[k] = copy.deepcopy(v)
        elif isinstance(base[k], dict) and isinstance(v, dict):
            out[k] = _merge(base[k], v, where + k + ".")
        else:
            out[k] = copy.deepcopy(v)
    return out


def parse_override(s: str) -> dict:
    import yaml
    if "=" not in s:
        raise ConfigError(f"override {s!r} is not key=value")
    k, v = s.split("=", 1)
    d: dict = {}
    cur = d
    parts = k.strip().split(".")
    for p in parts[:-1]:
        cur = cur.setdefault(p, {})
    cur[parts[-1]] = yaml.safe_load(v)
    return d


def _expand(x):
    if isinstance(x, str):
        return os.path.expandvars(x)
    if isinstance(x, dict):
        return {k: _expand(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_expand(v) for v in x]
    return x


def load_config(path: str | os.PathLike | None = None, overrides=(), expand: bool = True) -> dict:
    """Defaults <- YAML file <- overrides. Returns a plain dict."""
    import yaml
    cfg = copy.deepcopy(DEFAULTS)
    if path:
        with open(path) as f:
            cfg = _merge(cfg, yaml.safe_load(f) or {})
    for o in overrides:
        cfg = _merge(cfg, parse_override(o) if isinstance(o, str) else o)
    validate(cfg)
    return _expand(cfg) if expand else cfg


def _int_triples(v) -> bool:
    return isinstance(v, list) and all(isinstance(s, list) and len(s) == 3 and all(int(a) >= 1 for a in s) for s in v)


def validate_arch(cfg: dict) -> None:
    """Checks of the issue #13 keys model.arch, model.context and model.transformer (unet3d only)."""
    m, d = cfg["model"], cfg["data"]
    if m["arch"] not in ARCHS:
        raise ConfigError(f"model.arch must be one of {list(ARCHS)}, not {m['arch']!r}")
    for key, arch in (("context", "multilevel"), ("transformer", "transformer")):
        if m["arch"] != arch and m[key] != ARCH_DEFAULTS[key]:
            raise ConfigError(f"model.{key} is read only by model.arch={arch}: leave it at its defaults")
    if m["arch"] != "unet" and int(m["kernel_z"]) != 3:
        raise ConfigError(f"model.kernel_z={m['kernel_z']} (the 2-D U-Net of issue #157) needs model.arch=unet; "
                          f"the {m['arch']} candidate is 3-D")
    c, t = m["context"], m["transformer"]
    if m["arch"] == "multilevel":
        if d["kind"] != "bank":
            raise ConfigError("model.arch=multilevel reads the coarser view of each zoom stack: needs data.kind=bank")
        if d["case"]:                                         # issue #155 recipes remove planes the context still holds
            raise ConfigError("model.arch=multilevel is not combined with data.case (issue #155) yet: the coarser "
                              "view would hold the planes and voxels the case removes")
        if not _int_triples(c["strides"]) or not c["strides"]:
            raise ConfigError("model.context.strides: a non-empty list of [z, y, x] strides")
        if int(c["width"]) < 1 or int(c["channels"]) < 1 or int(c["offset"]) < 1:
            raise ConfigError("model.context: width, channels and offset must be >= 1")
        if not 0.0 <= float(c["dropout"]) < 1.0:
            raise ConfigError("model.context.dropout must be in [0, 1)")
    if m["arch"] == "transformer":
        n = len(t["blocks"])
        if not n or len(t["heads"]) != n or len(t["reduction"]) != n or not _int_triples(t["reduction"]):
            raise ConfigError("model.transformer: blocks, heads and reduction ([z, y, x]) need one entry per stage")
        if n >= int(m["depth"]) or int(t["mlp_ratio"]) < 1:
            raise ConfigError(f"model.transformer: {n} transformer stages need model.depth > {n}; mlp_ratio >= 1")
        widths = [min(int(m["width"]) * 2 ** i, int(m["max_width"])) for i in range(int(m["depth"]))]
        bad = [(w, h) for w, h in zip(widths[-n:], t["heads"]) if int(h) < 1 or w % int(h)]
        if bad:
            raise ConfigError(f"model.transformer.heads: stage widths {widths[-n:]} must be divisible by {t['heads']}")

def validate_tasks(cfg: dict) -> None:
    """Checks of the issue #17 task-head keys."""
    from .task_targets import VESSEL_DEFAULTS
    d = cfg["data"]
    bad = [k for k in d["vessel_rule"] if k not in VESSEL_DEFAULTS]
    if bad:
        raise ConfigError(f"data.vessel_rule {bad}: parameters are {sorted(VESSEL_DEFAULTS)}")
    if not isinstance(d["vessel_stains"], list) or float(d["vessel_max_voxel_um"]) <= 0:
        raise ConfigError("data.vessel_stains must be a list and data.vessel_max_voxel_um > 0")


def validate(cfg: dict) -> None:
    from .augment import AUGMENTATIONS, params_of
    d, t = cfg["data"], cfg["train"]
    validate_tasks(cfg)
    if d["kind"] not in ("bank", "zarr"):
        raise ConfigError(f"data.kind must be bank or zarr, not {d['kind']!r}")
    if d["sampling"] not in ("uniform", "balanced"):
        raise ConfigError("data.sampling must be uniform or balanced")
    if d["task"] not in ("tissue", "none"):
        raise ConfigError("data.task must be tissue or none")
    if d["kind"] == "zarr" and d["task"] != "none":
        raise ConfigError("data.kind=zarr has no labels: set data.task=none")
    if len(d["patch"]) != 3 or any(int(p) < 1 for p in d["patch"]):
        raise ConfigError("data.patch must be three positive ints (z, y, x)")
    bad = [s for s in d["eval_splits"] if s not in EVAL_SPLITS]
    if bad:
        raise ConfigError(f"data.eval_splits {bad}: evaluation uses only {list(EVAL_SPLITS)}")
    for a in cfg["augment"]:
        if not isinstance(a, dict) or a.get("name") not in AUGMENTATIONS:
            raise ConfigError(f"augment entry {a!r}: name must be one of {sorted(AUGMENTATIONS)}")
        allowed = set(params_of(a["name"])) | {"name", "p"}
        if set(a) - allowed:
            raise ConfigError(f"augment {a['name']}: unknown parameter(s) {sorted(set(a) - allowed)}; "
                              f"allowed {sorted(allowed)}")
    m = cfg["model"]
    if m.get("name") not in MODEL_DEFAULTS:
        raise ConfigError(f"model.name must be one of {sorted(MODEL_DEFAULTS)}")
    extra = set(m) - {"name", *MODEL_DEFAULTS[m["name"]]}
    if extra:
        raise ConfigError(f"model {m['name']}: unknown parameter(s) {sorted(extra)}")
    if m["name"] == "unet3d":
        bad = [h for h in m["heads"] if h not in UNET_HEADS]
        if bad or not m["heads"]:
            raise ConfigError(f"model.heads {m['heads']}: a non-empty subset of {', '.join(UNET_HEADS)}")
        if any(len(s) != 3 for s in m["strides"]):
            raise ConfigError("model.strides: a list of [z, y, x] strides, or [] for the automatic plan")
        if m["norm"] not in ("instance", "batch"):
            raise ConfigError("model.norm must be instance or batch")
        validate_arch(cfg)
    bad = [k for k in d["dense"] if k not in DENSE]
    if bad:
        raise ConfigError(f"data.dense {bad}: choose from {list(DENSE)}")
    if d["norm"] not in ("view", "acquisition"):
        raise ConfigError("data.norm must be view or acquisition")
    if d["intensity_units"] not in ("normalized", "log"):
        raise ConfigError("data.intensity_units must be normalized or log")
    if d["intensity_units"] == "log" and d["norm"] != "acquisition":
        raise ConfigError("data.intensity_units=log converts with the acquisition's robust scale: needs data.norm=acquisition")
    if d["case"] and d["case"] not in CASES:
        raise ConfigError(f"data.case must be empty or one of {list(CASES)}, not {d['case']!r}")
    if d["case"] and d["kind"] != "bank":
        raise ConfigError("data.case needs data.kind=bank (cases are recipes on snapshot-bank views)")
    if d["case_layout"] not in ("masked", "compact"):
        raise ConfigError("data.case_layout must be masked or compact")
    if d["case_targets"] not in ("observed", "all"):
        raise ConfigError("data.case_targets must be observed or all")
    if d["case_layout"] == "compact" and d["case"] in ("vol3d_gaps",):
        raise ConfigError("data.case_layout=compact needs uniform plane sets (vol3d, stack2d_gaps, plane2d)")
    if (d["dense"] or d["norm"] == "acquisition") and d["kind"] != "bank":
        raise ConfigError("data.dense and data.norm=acquisition need data.kind=bank")
    heads = set(m["heads"]) if m["name"] == "unet3d" else {"cls"}
    if cfg["ssl"]["enabled"]:
        validate_ssl(cfg)
    elif set(d["dense"]) != heads - {"cls"}:
        raise ConfigError(f"data.dense {d['dense']} must match the model's dense heads {sorted(heads - {'cls'})}")
    elif m["name"] == "unet3d" and "cls" in heads and d["task"] == "none":
        raise ConfigError("model head cls needs data.task=tissue (or drop cls from model.heads)")
    ls = d["label_subset"]
    if not 0 < float(ls["fraction"]) <= 1:
        raise ConfigError("data.label_subset.fraction must be in (0, 1]")
    if not isinstance(ls["stains"], list) or not isinstance(ls["levels"], list):
        raise ConfigError("data.label_subset.stains and .levels are lists")
    ini = cfg["init"]
    if not ini["parts"] or any(p not in ("enc", "dec") for p in ini["parts"]):
        raise ConfigError(f"init.parts {ini['parts']}: a non-empty subset of enc, dec")
    if any(p not in ("enc", "dec") for p in ini["freeze"]) or (ini["freeze"] and m["name"] != "unet3d"):
        raise ConfigError(f"init.freeze {ini['freeze']}: a subset of enc, dec (unet3d only)")
    if ini["checkpoint"] and m["name"] != "unet3d":
        raise ConfigError("init.checkpoint needs model.name unet3d")
    used = [k for k, on in (("ssl.enabled", cfg["ssl"]["enabled"]), ("init.checkpoint", ini["checkpoint"]),
                            ("init.freeze", ini["freeze"])) if on]
    if used and m["name"] == "unet3d" and m.get("arch", "unet") != "unet":     # issue #14 works on #12's body only
        raise ConfigError(f"{', '.join(used)} work on #12's U-Net body only: needs model.arch=unet, not {m['arch']!r}")
    if used and m["name"] == "unet3d" and int(m.get("kernel_z", 3)) != 3:      # and on its 3-D body (not #157's 2-D)
        raise ConfigError(f"{', '.join(used)} work on #12's 3-D U-Net body only: needs model.kernel_z=3, "
                          f"not {m['kernel_z']}")
    from ..labels import PseudoLabelPolicy
    bad = [k for k in cfg["loss"]["head_weights"] if k not in LOSS_TERMS]
    if bad:
        raise ConfigError(f"loss.head_weights {bad}: terms are {list(LOSS_TERMS)}")
    bad = [k for k in cfg["loss"]["source_weights"] if k not in PseudoLabelPolicy().source_weight]
    if bad:
        raise ConfigError(f"loss.source_weights {bad}: sources are {sorted(PseudoLabelPolicy().source_weight)}")
    from .targets import NUCLEI_DEFAULTS
    bad = [k for k in d["nuclei_rule"] if k not in NUCLEI_DEFAULTS]
    if bad:
        raise ConfigError(f"data.nuclei_rule {bad}: parameters are {sorted(NUCLEI_DEFAULTS)}")
    if cfg["loss"]["class_weights"] not in ("none", "balanced"):
        raise ConfigError("loss.class_weights must be none or balanced")
    if cfg["optim"]["schedule"] not in ("constant", "cosine"):
        raise ConfigError("optim.schedule must be constant or cosine")
    if t["amp"] not in ("bf16", "fp16", "none"):
        raise ConfigError("train.amp must be bf16, fp16 or none")
    for k in ("steps", "batch_size", "log_every", "ckpt_every", "keep_ckpts"):
        if int(t[k]) < 1:
            raise ConfigError(f"train.{k} must be >= 1")


def validate_ssl(cfg: dict) -> None:
    from .augment import AUGMENTATIONS
    s, d = cfg["ssl"], cfg["data"]
    if cfg["model"]["name"] != "unet3d":
        raise ConfigError("ssl.enabled needs model.name unet3d")
    if d["task"] != "none" or d["dense"]:
        raise ConfigError("ssl.enabled uses no labels: set data.task=none and data.dense=[]")
    if d["case"]:
        raise ConfigError("ssl.enabled pretrains on whole views: data.case (issue #155) is not combined with it")
    if not 0 <= float(s["mask_ratio"]) < 1:
        raise ConfigError("ssl.mask_ratio must be in [0, 1)")
    if len(s["mask_patch"]) != 3 or any(int(v) < 1 for v in s["mask_patch"]):
        raise ConfigError("ssl.mask_patch must be three positive ints (z, y, x)")
    bad = [a for a in s["input_only"] if a not in AUGMENTATIONS]
    if bad:
        raise ConfigError(f"ssl.input_only {bad}: augmentation names are {sorted(AUGMENTATIONS)}")
    if min(float(s[k]) for k in ("recon_weight", "visible_weight", "contrast_weight")) < 0:
        raise ConfigError("ssl weights must be >= 0")
    if float(s["recon_weight"]) + float(s["visible_weight"]) + float(s["contrast_weight"]) <= 0:
        raise ConfigError("ssl: every term has weight 0")
    if float(s["contrast_weight"]) > 0 and d["kind"] != "bank":
        raise ConfigError("ssl.contrast_weight > 0 needs data.kind=bank (cross-scale pairs come from its zoom stacks)")
    if float(s["temperature"]) <= 0 or int(s["proj_dim"]) < 1:
        raise ConfigError("ssl.temperature must be > 0 and ssl.proj_dim >= 1")


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str)


def hashed_view(cfg: dict) -> dict:
    out = {k: copy.deepcopy(v) for k, v in cfg.items() if k not in RESULT_INDEPENDENT}
    for sec, keys in UNHASHED_KEYS.items():
        for k in keys:
            out.get(sec, {}).pop(k, None)
    for sec, kv in COMPAT_DEFAULTS.items():
        for k, default in kv.items():
            if sec in out and k in out[sec] and out[sec][k] == default:
                del out[sec][k]
    if "init" in out:                         # which body is loaded, by run and file name (not the machine path)
        out["init"]["checkpoint"] = init_identity(out["init"]["checkpoint"]) or False    # False: none, as before
        if out["init"].get("freeze") == []:   # added after the first #14 runs: left out at its default
            del out["init"]["freeze"]
    for sec in OPTIONAL_SECTIONS:
        default = dict(DEFAULTS[sec])
        if sec == "init":
            default = {"checkpoint": False, "parts": default["parts"]}
        if sec in out and out[sec] == default:
            del out[sec]
    return out


def init_identity(path: str) -> str:
    """What of ``init.checkpoint`` enters the config hash: ``<run directory>/<file>`` for a run's checkpoint
    (``.../ssl-mae-v2/checkpoints/ckpt-0010000.pt`` -> ``ssl-mae-v2/ckpt-0010000.pt``), else ``<directory>/<file>``;
    "" without a checkpoint. So fine-tunes from different pretraining runs get different hashes and default run
    directories, while the same run's checkpoint under another work directory keeps the hash. The file's sha256 is
    part of the run identity (``run.json``) as before. Runs recorded before this rule (issue #14's fine-tunes) hashed
    only whether a body is loaded: ``recorded_hash`` recognizes their hashes."""
    if not path:
        return ""
    p = Path(str(path))
    parent = p.parent.parent if p.parent.name == "checkpoints" else p.parent
    return f"{parent.name}/{p.name}"


def config_hash(cfg: dict, init_rule: str = "identity") -> str:
    """sha256 of ``hashed_view``. ``init_rule="loaded"`` is the rule before ``init_identity``: ``init.checkpoint``
    entered the hash only as whether a body is loaded (issue #14's recorded fine-tunes)."""
    view = hashed_view(cfg)
    if init_rule == "loaded" and view.get("init", {}).get("checkpoint"):
        view["init"]["checkpoint"] = True
    elif init_rule not in ("identity", "loaded"):
        raise ValueError(f"init_rule {init_rule!r}: identity or loaded")
    return hashlib.sha256(canonical(view).encode()).hexdigest()


def recorded_hash(cfg: dict, recorded: str | None) -> str:
    """The config hash of ``cfg`` under the rule its run was recorded with: ``recorded`` when the earlier rule
    (``init_rule="loaded"``, a run that loads a body and predates ``init_identity``) gives it, else the current
    hash. Resume and ``reeval`` compare against this, so the recorded #14 fine-tunes keep their identity."""
    h = config_hash(cfg)
    if recorded and recorded != h and config_hash(cfg, init_rule="loaded") == recorded:
        return recorded
    return h


def require_path(value: str, key: str) -> str:
    """Fail fast on a path whose ${VAR} did not expand (e.g. HWSEG_WORK unset) instead of writing to './${VAR}'."""
    if "$" in str(value):
        raise ConfigError(f"{key}={value!r}: environment variable not set (export HWSEG_WORK or set {key})")
    return value


def run_dir(cfg: dict) -> Path:
    r = cfg["run"]
    return Path(require_path(r["root"], "run.root")) / f"{r['name']}-{r['id'] or config_hash(cfg)[:10]}"
