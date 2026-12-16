"""Training pipeline (issue #11): config system, augmentation hooks, imbalance-aware metrics, the bank and zarr
datasets (train-split only, index-deterministic), checkpoint/resume equivalence and the Slurm templates.
CPU only, no network: a small synthetic bank reuses real manifest rows (so the real splits.json decides the split)
with synthetic arrays."""
import gzip
import hashlib
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
from collections import Counter

import numpy as np
import pytest

from hwseg import snapshot as S
from hwseg.train import augment as A
from hwseg.train import config as C
from hwseg.train import datasets as D
from hwseg.train import metrics as M

ROOT = pathlib.Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "bank-manifests" / "v1" / "manifest.csv.gz"


# ------------------------------------------------------------------------------------------------ synthetic bank


@pytest.fixture(scope="module")
def bank(tmp_path_factory):
    """Real manifest rows (2 train shards, levels 2-3; 2 rows per tissue from each held-out split) with synthetic
    16x128x128 arrays whose mean depends on the tissue, so a model can learn something in a few steps."""
    rows = S.read_manifest_csv_gz(MANIFEST)
    train_shards = sorted({r["shard"] for r in rows if r["split"] == "train"})[:2]
    keep = [r for r in rows if r["shard"] in train_shards and r["level"] in ("2", "3")]
    for sp in ("heldout_subject", "heldout_slab"):
        c = Counter()
        for r in rows:
            if r["split"] == sp and c[r["tissue"]] < 2:
                keep.append(r)
                c[r["tissue"]] += 1
    d = tmp_path_factory.mktemp("bank")
    rng = np.random.default_rng(0)
    by_shard = {}
    for r in keep:
        mu = 1.0 + 0.6 * D.TISSUES.index(r["tissue"])
        by_shard.setdefault(r["shard"], {})[r["array_key"]] = (mu + 0.3 * rng.standard_normal((16, 128, 128))
                                                               ).astype(np.float16)
        r["p01"], r["p99"] = "0.0", "5.0"
    sums = []
    for sh, arrs in by_shard.items():
        p = d / sh
        p.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(p, **arrs)
        sums.append(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {sh}")
    (d / "SHA256SUMS").write_text("\n".join(sums) + "\n")
    S.write_manifest_csv_gz(keep, d / "manifest.csv.gz")
    return d


def cfg_for(bank, tmp_path, **over):
    base = {"data": {"bank_dir": str(bank), "manifest": str(bank / "manifest.csv.gz"),
                     "sha256sums": str(bank / "SHA256SUMS"), "patch": [8, 32, 32]},
            "train": {"steps": 6, "batch_size": 4, "num_workers": 0, "amp": "none", "log_every": 2, "ckpt_every": 3},
            "model": {"width": 4, "depth": 2},
            "augment": [{"name": "flip", "p": 1.0}, {"name": "gamma", "p": 0.5}, {"name": "noise", "p": 0.5}],
            "run": {"root": str(tmp_path / "runs"), "name": "t"}}
    cfg = C.load_config(None, [base] + [C.parse_override(f"{k}={v}") for k, v in over.items()])
    return cfg


# ------------------------------------------------------------------------------------------------------ config


def test_config_merge_overrides_and_unknown_keys(tmp_path):
    p = tmp_path / "c.yaml"
    p.write_text("seed: 5\ntrain: {steps: 7}\n")
    cfg = C.load_config(p, ["train.batch_size=3", "data.patch=[4, 8, 8]"])
    assert cfg["seed"] == 5 and cfg["train"]["steps"] == 7 and cfg["train"]["batch_size"] == 3
    assert cfg["data"]["patch"] == [4, 8, 8] and cfg["train"]["ckpt_every"] == C.DEFAULTS["train"]["ckpt_every"]
    with pytest.raises(C.ConfigError, match="unknown config key 'train.stpes'"):
        C.load_config(p, ["train.stpes=1"])
    with pytest.raises(C.ConfigError):
        C.load_config(p, ["augment=[{name: sharpen}]"])
    with pytest.raises(C.ConfigError):
        C.load_config(p, ["data.kind=zarr"])                    # zarr has no labels: task must be none


def test_config_hash_ignores_paths_and_run_but_not_results(tmp_path, monkeypatch):
    monkeypatch.setenv("HWSEG_WORK", str(tmp_path))
    a = C.load_config(ROOT / "train" / "configs" / "smoke.yaml")
    assert a["data"]["bank_dir"] == f"{tmp_path}/snapshot-bank/v1"            # ${HWSEG_WORK} expanded
    h = C.config_hash(a)
    moved = C.load_config(ROOT / "train" / "configs" / "smoke.yaml",
                          ["run.root=/elsewhere", "data.bank_dir=/other", "train.num_workers=1", "tracking.wandb=true"])
    assert C.config_hash(moved) == h
    for o in ("seed=12", "train.steps=101", "data.patch=[8, 64, 64]", "augment=[]"):
        assert C.config_hash(C.load_config(ROOT / "train" / "configs" / "smoke.yaml", [o])) != h
    assert C.run_dir(a).name == f"smoke-{h[:10]}"
    assert C.run_dir(C.load_config(None, ["run.id=abc"])).name == "run-abc"


# ------------------------------------------------------------------------------------------------- augmentation


@pytest.mark.parametrize("name", sorted(A.AUGMENTATIONS))
def test_augmentations_keep_shape_and_are_seeded(name):
    x = np.random.default_rng(1).standard_normal((8, 32, 32)).astype(np.float32)
    sp = np.array([2.5, 3.6, 2.5])
    spec = [{"name": name, "p": 1.0}]
    y1, done = A.apply(x.copy(), np.random.default_rng(7), sp, spec)
    y2, _ = A.apply(x.copy(), np.random.default_rng(7), sp, spec)
    assert done == [name] and y1.shape == x.shape and y1.dtype == np.float32
    np.testing.assert_array_equal(y1, y2)


def test_resolution_and_blur_remove_fine_detail():
    x = np.random.default_rng(2).standard_normal((16, 64, 64)).astype(np.float32)
    sp = np.ones(3)
    lo = A.resolution(x, np.random.default_rng(0), sp, factor=(3.0, 3.0))
    bl = A.blur(x, np.random.default_rng(0), sp, sigma_um=(2.0, 2.0))
    hf = lambda v: float(np.abs(np.diff(v, axis=2)).mean())
    assert hf(lo) < 0.6 * hf(x) and hf(bl) < 0.6 * hf(x)
    # physical sigma: on an axis with 4x larger voxels the blur is 4x narrower in voxels
    aniso = A.blur(x, np.random.default_rng(0), np.array([4.0, 1.0, 1.0]), sigma_um=(4.0, 4.0))
    assert hf(np.swapaxes(aniso, 0, 2)) > hf(aniso)


def test_register_new_augmentation():
    @A.register("invert_test")
    def invert(x, rng, spacing_um):
        return -x
    try:
        y, _ = A.apply(np.ones((2, 2, 2), np.float32), np.random.default_rng(0), np.ones(3), [{"name": "invert_test"}])
        assert (y == -1).all()
    finally:
        A.AUGMENTATIONS.pop("invert_test")


# ------------------------------------------------------------------------------------------------------ metrics


def test_metrics_perfect_constant_and_imbalanced():
    y = np.array([0] * 90 + [1] * 10)
    perfect = M.classification_report(y, y, np.eye(2)[y], names=["a", "b"])
    assert perfect["balanced_accuracy"] == 1 and perfect["mcc"] == pytest.approx(1) and perfect["macro_pr_auc"] == 1
    const = M.classification_report(y, np.zeros_like(y), np.tile([0.9, 0.1], (100, 1)), names=["a", "b"])
    assert const["accuracy"] == pytest.approx(0.9) == const["majority_accuracy"]       # accuracy looks good ...
    assert const["balanced_accuracy"] == pytest.approx(0.5) == const["chance_balanced_accuracy"]   # ... BA does not
    assert const["mcc"] == 0 and const["per_class"]["b"]["recall"] == 0
    assert const["prevalence"] == {"a": 0.9, "b": 0.1}
    assert const["per_class"]["b"]["pr_auc"] == pytest.approx(0.1) == const["per_class"]["b"]["pr_auc_floor"]
    assert const["accuracy_lift"] == pytest.approx(1.0)                                # no lift over majority


def test_average_precision_known_value():
    # ranks: pos, neg, pos -> precision 1 at recall 0.5, 2/3 at recall 1 -> AP = 0.5*1 + 0.5*2/3
    assert M.average_precision([1, 0, 1], [0.9, 0.8, 0.7]) == pytest.approx(0.5 + 1 / 3)
    assert np.isnan(M.average_precision([0, 0], [0.1, 0.2]))


def test_mcc_multiclass_matches_binary_formula():
    cm = np.array([[40, 10], [5, 45]])
    tn, fp, fn, tp = cm.ravel()
    ref = (tp * tn - fp * fn) / np.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn))
    assert M.mcc_multiclass(cm) == pytest.approx(ref)


# ----------------------------------------------------------------------------------------------------- datasets


def test_bank_train_rows_are_train_only(bank, tmp_path):
    cfg = cfg_for(bank, tmp_path)
    ds = D.build(cfg, "train")
    split = S.load_split()
    assert len(ds) > 0 and {S.split_of(r, split) for r in ds.rows} == {"train"}
    for which in ("heldout_subject", "heldout_slab"):
        ev = D.build(cfg, which)
        assert {S.split_of(r, split) for r in ev.rows} == {which} and len(ev) == 14
    # a held-out row whose manifest column was edited to "train" is still held out (splits.json decides)
    rows = S.read_manifest_csv_gz(bank / "manifest.csv.gz")
    forged = [dict(r, split="train") for r in rows if r["split"] == "heldout_subject"]
    assert not D.select_rows(forged, split, "train")
    with pytest.raises(ValueError, match="not train"):
        S.assert_train_only(forged, split)


def test_bank_items_are_index_deterministic(bank, tmp_path):
    cfg = cfg_for(bank, tmp_path)
    a, b = D.build(cfg, "train"), D.build(cfg, "train")
    for i in (0, 5, 123):
        ia, ib = a[i], b[i]
        np.testing.assert_array_equal(ia["x"], ib["x"])
        assert ia["y"] == ib["y"] and ia["x"].shape == (1, 8, 32, 32)
        np.testing.assert_allclose(ia["spacing"], np.log2(D.spacing_of(a.rows[ia["row"]])))
    assert not np.array_equal(a[0]["x"], a[1]["x"])
    bal = D.build(C.load_config(None, [cfg, {"data": {"sampling": "balanced"}}]), "train")
    ys = Counter(bal[i]["y"] for i in range(700))
    assert len(ys) == 7 and min(ys.values()) > 60                       # every class drawn about equally


def test_shard_checksum_is_enforced(bank, tmp_path):
    cfg = cfg_for(bank, tmp_path)
    bad = tmp_path / "SHA256SUMS"
    bad.write_text("".join(f"{'0' * 64}  {line.split()[1]}\n" for line in (bank / "SHA256SUMS").read_text().splitlines()))
    with pytest.raises(ValueError, match="sha256"):
        D.build(C.load_config(None, [cfg, {"data": {"sha256sums": str(bad)}}]), "train")
    D.build(C.load_config(None, [cfg, {"data": {"sha256sums": str(bad), "verify_shards": False}}]), "train")[0]


def _strips(tmp_path):
    spec = importlib.util.spec_from_file_location("tsb", ROOT / "tests" / "test_snapshot_bank.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    vol = m.phantom()
    base = tmp_path / "zarr"
    m.write_strip(base / "stripA", vol[:, :64], (0.0, 0.0, 0.0))
    m.write_strip(base / "stripB", vol[:, 48:], (0.0, 480.0, 0.0))
    assets = [dict(zarr="stripA", sub="S1", session="20240101", sample="7", stain="YO", chunk=1),
              dict(zarr="stripB", sub="S1", session="20240101", sample="7", stain="YO", chunk=2),
              dict(zarr="stripA", sub="HOLD", session="20240101", sample="9", stain="YO", chunk=1)]
    split = dict(assign={"S1|YO|7|20240101": "train", "HOLD|YO|9|20240101": "heldout_subject"},
                 heldout_subject="HOLD", heldout_slab=["S1", "99"], donors={})
    return base, assets, split


def test_zarr_patches_stream_train_acquisitions_only(tmp_path):
    base, assets, split = _strips(tmp_path)
    acqs = D.train_acquisitions(assets, split, n=5)
    assert [a["sub"] for a in acqs] == ["S1"]
    ds = D.ZarrPatches(acqs, patch=(8, 16, 16), levels=[0, 1, 2], seed=3, base=str(base), min_coverage=0.5,
                       augment=[{"name": "noise", "p": 1.0, "sigma": [0.01, 0.01]}], split=split)
    it = ds[4]
    assert it["x"].shape == (1, 8, 16, 16) and it["y"] == -1
    assert 3.3 <= float(it["spacing"][0]) <= 5.4                           # log2 of 10, 20 or 40 um
    np.testing.assert_array_equal(it["x"], D.ZarrPatches(acqs, (8, 16, 16), [0, 1, 2], seed=3, base=str(base),
                                                         min_coverage=0.5, augment=ds.augment, split=split)[4]["x"])
    held = [a for a in D.S.acquisitions(assets).values() if a["sub"] == "HOLD"]
    with pytest.raises(ValueError, match="not train"):                     # the constructor itself refuses
        D.ZarrPatches(held, base=str(base), split=split)


# --------------------------------------------------------------------------------------------- loop and resume


def _weights(rdir):
    import torch
    from hwseg.train.loop import latest_checkpoint
    return torch.load(latest_checkpoint(rdir), weights_only=False)["model"]


def test_train_end_to_end_with_provenance_and_eval(bank, tmp_path):
    pytest.importorskip("torch")
    from hwseg.train.loop import train
    cfg = cfg_for(bank, tmp_path)
    assert train(cfg, log=lambda *a: None) == 0
    rdir = C.run_dir(cfg)
    prov = json.loads((rdir / "run.json").read_text())
    assert prov["config_hash"] == C.config_hash(cfg) and prov["seed"] == cfg["seed"]
    assert prov["data"]["manifest"]["sha256"] == D.sha256_file(bank / "manifest.csv.gz")
    assert "label_note" in prov and "git_commit" in prov
    start = json.loads((rdir / "starts.jsonl").read_text().splitlines()[0])
    assert start["resumed_from"] == 0 and "torch" in start["hardware"]
    log = [json.loads(line) for line in (rdir / "metrics.jsonl").read_text().splitlines()]
    assert [r["step"] for r in log] == [2, 4, 6] and all(np.isfinite(r["loss"]) for r in log)
    ev = json.loads((rdir / "eval.json").read_text())["splits"]
    for which in ("heldout_subject", "heldout_slab"):
        e = ev[which]
        assert e["n"] == 14 and set(e["prevalence"]) == set(D.TISSUES)
        for k in ("balanced_accuracy", "macro_f1", "mcc", "macro_pr_auc", "chance_balanced_accuracy", "per_class"):
            assert k in e
        assert "heuristic" in e["note"]
    assert (rdir / "DONE.json").exists() and sorted(p.name for p in (rdir / "checkpoints").glob("*.pt")) == \
        ["ckpt-0000003.pt", "ckpt-0000006.pt"]
    assert train(cfg, log=lambda *a: None) == 0                                # requeued after finishing: no-op
    assert len((rdir / "starts.jsonl").read_text().splitlines()) == 1


def test_resume_after_stop_matches_uninterrupted_run(bank, tmp_path):
    torch = pytest.importorskip("torch")
    from hwseg.train.loop import EXIT_REQUEUE, train
    straight = cfg_for(bank, tmp_path, **{"run.id": "straight"})
    assert train(straight, log=lambda *a: None) == 0
    cut = cfg_for(bank, tmp_path, **{"run.id": "cut", "train.stop_after_steps": 4})
    assert train(cut, log=lambda *a: None) == EXIT_REQUEUE                     # as if preempted after step 4
    rdir = C.run_dir(cut)
    assert not (rdir / "DONE.json").exists() and (rdir / "checkpoints" / "ckpt-0000004.pt").exists()
    resumed = cfg_for(bank, tmp_path, **{"run.id": "cut", "train.stop_after_steps": 4})
    (rdir / "STOP").touch()                                                     # stale STOP file is cleared on start
    assert train(resumed, log=lambda *a: None) == 0
    starts = [json.loads(line)["resumed_from"] for line in (rdir / "starts.jsonl").read_text().splitlines()]
    assert starts == [0, 4]
    a, b = _weights(C.run_dir(straight)), _weights(rdir)
    for k in a:
        torch.testing.assert_close(a[k], b[k], rtol=1e-5, atol=1e-6)


def test_stop_file_and_config_mismatch(bank, tmp_path):
    pytest.importorskip("torch")
    from hwseg.train import loop as L
    cfg = cfg_for(bank, tmp_path, **{"run.id": "x"})
    rdir = C.run_dir(cfg)
    rdir.mkdir(parents=True)
    (rdir / "run.json").write_text(json.dumps({"config_hash": "something-else"}))
    with pytest.raises(RuntimeError, match="differs in config_hash"):
        L.train(cfg, log=lambda *a: None)


def test_step_sampler_partitions_global_batches():
    from hwseg.train.loop import StepSampler
    one = list(StepSampler(2, 4, 3))
    assert one == [6, 7, 8, 9, 10, 11]
    r0, r1 = list(StepSampler(0, 2, 2, 0, 2)), list(StepSampler(0, 2, 2, 1, 2))
    assert r0 == [0, 1, 4, 5] and r1 == [2, 3, 6, 7]


# ------------------------------------------------------------------------------------------------ CLI and Slurm


def test_cli_print_config_and_run_dir(tmp_path):
    env = dict(os.environ, HWSEG_WORK=str(tmp_path))
    run = lambda *a: subprocess.run([sys.executable, "-m", "hwseg.train", str(ROOT / "train/configs/smoke.yaml"), *a],
                                    capture_output=True, text=True, env=env, check=True).stdout
    out = run("--print-config", "seed=3")
    assert "seed: 3" in out and "# config_hash: " in out
    assert run("--run-dir").strip().startswith(f"{tmp_path}/runs/smoke-")


@pytest.mark.parametrize("name", ["train.sbatch", "train_multi.sbatch"])
def test_slurm_templates(name):
    p = ROOT / "train" / "slurm" / name
    subprocess.run(["bash", "-n", str(p)], check=True)
    s = p.read_text()
    for need in ("#SBATCH --requeue", "#SBATCH --signal=B:USR1@", "#SBATCH --mem=", "#SBATCH --gres=gpu:", "con-duct run",
                 "scontrol requeue", 'touch "$RUN_DIR/STOP"'):
        assert need in s, need
    assert "umask 027" in s
    assert s.index("orcd_alloc_guard") < s.index("con-duct run")               # guard runs before any GPU work
    assert "mit_preemptable" in s
    assert '[ "$SIG" != TERM ]' in s and "SIG=USR1" in s                     # scancel (TERM) must not requeue


# ------------------------------------------------------------------------------------- review fixes (PR #36)


def test_done_run_with_changed_config_is_refused(bank, tmp_path):
    """A finished run must not silently no-op for a different config under the same run.id (review of #36)."""
    from hwseg.train.loop import train
    a = cfg_for(bank, tmp_path, **{"run.id": "fixed"})
    assert train(a, log=lambda *x: None) == 0
    b = cfg_for(bank, tmp_path, **{"run.id": "fixed", "optim.lr": 0.5})
    assert C.config_hash(a) != C.config_hash(b)
    with pytest.raises(RuntimeError, match="config_hash"):
        train(b, log=lambda *x: None)


def test_changed_data_or_world_size_is_refused(bank, tmp_path, monkeypatch):
    from hwseg.train.loop import train
    a = cfg_for(bank, tmp_path, **{"run.id": "ident", "train.stop_after_steps": 3})
    assert train(a, log=lambda *x: None) == 3
    sums = tmp_path / "SHA256SUMS"
    sums.write_text((bank / "SHA256SUMS").read_text() + "\n")            # same shards, different file -> new hash
    b = cfg_for(bank, tmp_path, **{"run.id": "ident", "data.sha256sums": str(sums)})
    assert C.config_hash(a) == C.config_hash(b)
    with pytest.raises(RuntimeError, match="data"):
        train(b, log=lambda *x: None)
    monkeypatch.setenv("WORLD_SIZE", "2")                                  # refused before any process group
    with pytest.raises(RuntimeError, match="world_size"):
        train(a, log=lambda *x: None)


def test_eval_splits_must_be_heldout(bank, tmp_path):
    for bad in (["excluded_adjacent"], ["train"], ["heldout_subject", "unknown"]):
        with pytest.raises(C.ConfigError, match="eval_splits"):
            cfg_for(bank, tmp_path, **{"data.eval_splits": bad})


def test_unknown_augment_and_model_params_rejected():
    with pytest.raises(C.ConfigError, match="unknown parameter"):
        C.load_config(None, ["augment=[{name: gamma, rnage: [0.5, 2]}]"])
    with pytest.raises(C.ConfigError, match="unknown"):
        C.load_config(None, ["model.widht=8"])
    C.load_config(None, ["augment=[{name: gamma, p: 0.5, range: [0.5, 2]}]"])


def test_unset_hwseg_work_fails_fast(monkeypatch):
    monkeypatch.delenv("HWSEG_WORK", raising=False)
    cfg = C.load_config(ROOT / "train" / "configs" / "smoke.yaml")
    with pytest.raises(C.ConfigError, match="HWSEG_WORK"):
        C.run_dir(cfg)


def test_bank_views_constructor_refuses_heldout_rows(bank):
    split = S.load_split()
    rows = [r for r in S.read_manifest_csv_gz(bank / "manifest.csv.gz") if r["split"] == "heldout_slab"]
    with pytest.raises(ValueError, match="not train"):
        D.BankViews(rows, bank, verify=False, train=True, split=split)
    assert len(D.BankViews(rows, bank, verify=False, train=False, split=split)) == len(rows)


def test_resume_restores_rng_from_gpu_mapped_tensors(bank, tmp_path, monkeypatch):
    """Regression (GPU-only bug): torch.load(map_location=cuda) returns RNG states on the GPU, and
    torch.set_rng_state needs a CPU ByteTensor. Simulate with an object that is not a tensor until .cpu()."""
    import torch
    from hwseg.train.loop import train

    class OnDevice:
        def __init__(self, t):
            self.t = t

        def cpu(self):
            return self.t

    real = torch.load

    def load(*a, **k):
        st = real(*a, **k)
        st["torch_rng"] = OnDevice(st["torch_rng"])
        return st
    cfg = cfg_for(bank, tmp_path, **{"run.id": "rng", "train.stop_after_steps": 3})
    assert train(cfg, log=lambda *x: None) == 3
    monkeypatch.setattr(torch, "load", load)
    assert train(cfg, log=lambda *x: None) == 0


def test_corrupt_latest_checkpoint_falls_back(bank, tmp_path):
    from hwseg.train.loop import train
    cfg = cfg_for(bank, tmp_path, **{"run.id": "corrupt", "train.stop_after_steps": 4})
    assert train(cfg, log=lambda *x: None) == 3
    rdir = C.run_dir(cfg)
    (rdir / "checkpoints" / "ckpt-0000004.pt").write_bytes(b"truncated")
    msgs = []
    assert train(cfg, log=msgs.append) == 0
    assert any("unreadable" in m for m in msgs) and any("resumed from ckpt-0000003.pt" in m for m in msgs)


def test_eval_subsample_is_stratified(bank, tmp_path):
    from hwseg.train.loop import eval_indices
    ev = D.build(cfg_for(bank, tmp_path), "heldout_subject")
    idx = eval_indices(ev, 7)
    assert sorted(ev.targets[idx].tolist()) == list(range(7))
    assert eval_indices(ev, 0) == list(range(len(ev)))
