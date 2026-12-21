"""Self-supervised pretraining (issue #14): block masks, the masked-reconstruction and cross-scale contrastive
objectives, the bank pair dataset, and initializing a unet3d from a pretrained body. CPU only, small widths, a tiny
synthetic bank built from real manifest rows (so the real splits.json decides the split); no data or GPU."""
import hashlib
import pathlib

import numpy as np
import pytest
import torch

from hwseg import snapshot as S
from hwseg.train import config as C
from hwseg.train import model as MD
from hwseg.train import ssl as SSL

ROOT = pathlib.Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "bank-manifests" / "v1" / "manifest.csv.gz"
SSL_CFG = {"enabled": True, "mask_ratio": 0.6, "mask_patch": [2, 8, 8], "mask_value": 0.0, "input_only": ["noise"],
           "recon_weight": 1.0, "visible_weight": 0.0, "contrast_weight": 0.5, "temperature": 0.1, "proj_dim": 16}


# ------------------------------------------------------------------------------------------------------ masks


def test_block_mask_hides_exactly_the_ratio_of_blocks():
    rng = np.random.default_rng(0)
    m = SSL.block_mask((16, 64, 64), (4, 8, 8), 0.6, rng)
    assert m.shape == (16, 64, 64) and m.dtype == bool
    blocks = m.reshape(4, 4, 8, 8, 8, 8).transpose(0, 2, 4, 1, 3, 5).reshape(256, -1)
    assert set(np.unique(blocks.mean(1))) <= {0.0, 1.0}                  # whole blocks
    assert blocks[:, 0].sum() == round(0.6 * 256)
    np.testing.assert_array_equal(m, SSL.block_mask((16, 64, 64), (4, 8, 8), 0.6, np.random.default_rng(0)))
    assert not np.array_equal(m, SSL.block_mask((16, 64, 64), (4, 8, 8), 0.6, np.random.default_rng(1)))
    cut = SSL.block_mask((10, 20, 20), (4, 8, 8), 0.5, rng)                # partial blocks at the far edges
    assert cut.shape == (10, 20, 20) and 0.2 < cut.mean() < 0.8


def test_split_augment_cuts_at_the_first_input_only_entry():
    specs = [{"name": "flip"}, {"name": "gamma"}, {"name": "noise"}, {"name": "blur"}]
    both, inp = SSL.split_augment(specs, ["noise"])
    assert [s["name"] for s in both] == ["flip", "gamma"] and [s["name"] for s in inp] == ["noise", "blur"]
    assert SSL.split_augment(specs, ["level"]) == (specs, [])


def test_masked_view_target_is_noise_free_and_weights_cover_data_only():
    rng = np.random.default_rng(3)
    x = np.random.default_rng(0).standard_normal((8, 32, 32)).astype(np.float32)
    present = np.ones_like(x, bool)
    present[:, :, :4] = False                                            # no data in a strip
    specs = [{"name": "flip", "p": 1.0}, {"name": "contrast", "p": 1.0}, {"name": "noise", "p": 1.0, "sigma": [0.5, 0.5]}]
    both, inp = SSL.split_augment(specs)
    o = SSL.masked_view(x, present, rng, (2.5, 3.6, 2.5), (8, 32, 32), both, inp, (2, 8, 8), 0.5, 0.0)
    assert o["x"].shape == o["target"].shape == o["w_mask"].shape == (8, 32, 32)
    hidden, vis = o["w_mask"] > 0, o["w_vis"] > 0
    assert not (hidden & vis).any() and (o["x"][hidden] == 0).all()
    assert 0.35 < hidden.sum() / (hidden | vis).sum() < 0.65
    resid = (o["x"] - o["target"])[vis]                                  # visible input = target + the noise only
    assert 0.4 < resid.std() < 0.6 and abs(resid.mean()) < 0.05
    # the flipped data mask: the no-data strip ends up at one x end, and has weight 0 there
    zero = (o["w_mask"] + o["w_vis"]) == 0
    assert zero.sum() == (~present).sum() and (zero[:, :, :4].all() or zero[:, :, -4:].all())
    small = SSL.masked_view(x[:, :20], present[:, :20], np.random.default_rng(1), (2.5, 3.6, 2.5), (8, 32, 32),
                            both, inp, (2, 8, 8), 0.5, 0.0)
    assert (small["w_mask"][:, 20:] == 0).all() and (small["w_vis"][:, 20:] == 0).all()   # padding


# ------------------------------------------------------------------------------------------------------ losses


def test_masked_mse_counts_only_weighted_voxels():
    p, t = torch.zeros(2, 4, 4, 4), torch.ones(2, 4, 4, 4)
    w = torch.zeros_like(p)
    w[0, 0] = 1
    t[1] = 100.0                                                         # unweighted voxels do not count
    assert float(SSL.masked_mse(p, t, w)) == pytest.approx(1.0)
    assert float(SSL.masked_mse(p, t, torch.zeros_like(p))) == 0.0
    tt = torch.randn(3, 4, 8, 8)
    ones = torch.ones_like(tt)
    mean = tt.mean(dim=(1, 2, 3), keepdim=True).expand_as(tt)
    assert float(SSL.relative_error(mean, tt, ones)) == pytest.approx(1.0, abs=1e-5)
    assert float(SSL.relative_error(tt, tt, ones)) == pytest.approx(0.0, abs=1e-6)
    z = SSL.standardize(tt, ones)                                        # per-crop offset and scale removed
    torch.testing.assert_close(z, SSL.standardize(3.0 * tt - 7.0, ones), rtol=1e-4, atol=1e-4)
    torch.testing.assert_close(z.mean(dim=(1, 2, 3)), torch.zeros(3), rtol=0, atol=1e-5)
    flat = SSL.standardize(torch.full((1, 2, 2, 2), 5.0) + 1e-3 * torch.randn(1, 2, 2, 2), torch.ones(1, 2, 2, 2))
    assert float(flat.abs().max()) < 0.1                                 # the scale floor keeps flat crops small


def test_info_nce_rewards_matching_pairs():
    torch.manual_seed(0)
    za = torch.nn.functional.normalize(torch.randn(8, 16), dim=1)
    good, acc = SSL.info_nce(za, za.clone(), 0.1)
    bad, acc_bad = SSL.info_nce(za, za.roll(1, 0), 0.1)
    assert float(acc) == 1.0 and float(good) < 0.1 and float(bad) > float(good) + 5 and float(acc_bad) == 0.0
    rnd = torch.nn.functional.normalize(torch.randn(64, 16), dim=1)
    loss, _ = SSL.info_nce(rnd, torch.nn.functional.normalize(torch.randn(64, 16), dim=1), 1.0)
    assert abs(float(loss) - np.log(127)) < 0.5                          # chance: log(2B - 1)


# ------------------------------------------------------------------------------------------------------ model


def test_ssl_net_outputs_and_body_keys_match_unet3d():
    net = SSL.SSLNet(width=4, depth=3, max_width=16, patch=(8, 32, 32), proj_dim=16)
    out = net(torch.randn(2, 1, 8, 32, 32))
    assert out["recon"].shape == (2, 1, 8, 32, 32) and out["emb"].shape == (2, 16)
    torch.testing.assert_close(out["emb"].norm(dim=1), torch.ones(2))
    body = {k[5:] for k in net.state_dict() if k.startswith("body.")}
    unet = MD.UNet3D(width=4, depth=3, max_width=16, patch=(8, 32, 32), heads=("cls", "tissue", "nuclei"))
    assert body == {k for k in unet.state_dict() if k.startswith(("enc.", "up.", "dec."))}
    assert "emb" not in SSL.SSLNet(width=4, depth=3, max_width=16, patch=(8, 32, 32), contrast=False)(
        torch.randn(1, 1, 8, 32, 32))


def test_load_init_copies_the_body_and_leaves_the_heads(tmp_path):
    torch.manual_seed(0)
    src = SSL.SSLNet(width=4, depth=3, max_width=16, patch=(8, 32, 32), proj_dim=16)
    path = tmp_path / "ckpt.pt"
    torch.save({"model": src.state_dict(), "config_hash": "abc", "step": 7}, path)
    torch.manual_seed(1)
    net = MD.UNet3D(width=4, depth=3, max_width=16, patch=(8, 32, 32), heads=("cls", "tissue", "nuclei"))
    heads = {k: v.clone() for k, v in net.state_dict().items() if k.startswith(("out.", "cls."))}
    rec = SSL.load_init(net, path, ["enc", "dec"], log=lambda *a: None)
    sd = net.state_dict()
    for k, v in src.state_dict().items():
        if k.startswith("body."):
            torch.testing.assert_close(sd[k[5:]], v)
    for k, v in heads.items():
        torch.testing.assert_close(sd[k], v)
    assert rec["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest() and rec["source_step"] == 7
    assert rec["parts"] == ["enc", "dec"] and rec["n_tensors"] == len([k for k in sd if k.startswith(("enc", "up", "dec"))])
    enc_only = MD.UNet3D(width=4, depth=3, max_width=16, patch=(8, 32, 32), heads=("tissue",))
    before = {k: v.clone() for k, v in enc_only.state_dict().items() if k.startswith("dec.")}
    SSL.load_init(enc_only, path, ["enc"], log=lambda *a: None)
    for k, v in before.items():
        torch.testing.assert_close(enc_only.state_dict()[k], v)               # decoder untouched
    wide = MD.UNet3D(width=8, depth=3, max_width=16, patch=(8, 32, 32), heads=("tissue",))
    with pytest.raises(ValueError, match="shape mismatch"):
        SSL.load_init(wide, path, ["enc"], log=lambda *a: None)
    with pytest.raises(ValueError, match="init.parts"):
        SSL.load_init(net, path, ["heads"], log=lambda *a: None)
    n = SSL.freeze(net, ["enc"], log=lambda *a: None)                         # frozen encoder: no step, no decay
    enc0 = {k: v.clone() for k, v in net.state_dict().items() if k.startswith("enc.")}
    opt = torch.optim.AdamW([p for p in net.parameters()], lr=1e-2, weight_decay=0.1)
    net(torch.randn(2, 1, 8, 32, 32))["tissue"].sum().backward()
    opt.step()
    assert n == sum(v.numel() for k, v in net.named_parameters() if k.startswith("enc."))
    for k, v in enc0.items():
        torch.testing.assert_close(net.state_dict()[k], v)


# ------------------------------------------------------------------------------------------------ bank pairs


@pytest.fixture(scope="module")
def zbank(tmp_path_factory):
    """Real manifest rows of one YO train acquisition (center 0 of cortex and edge, levels 0-6) and one YO
    acquisition of each held-out split, with synthetic views: tissue (log intensity ~6) for x < 64, background (~2)
    beyond."""
    rows = S.read_manifest_csv_gz(MANIFEST)
    shards = ("shards/shard-0029.npz", "shards/shard-0035.npz", "shards/shard-0032.npz")
    keep = [r for r in rows if r["shard"] in shards and r["center_index"] == "0" and r["tissue"] in ("cortex", "edge")]
    d = tmp_path_factory.mktemp("zbank")
    rng = np.random.default_rng(0)
    by_shard = {}
    for r in keep:
        v = 2.0 + 0.2 * rng.standard_normal((16, 128, 128))
        v[:, :, :64] += 4.0
        by_shard.setdefault(r["shard"], {})[r["array_key"]] = v.astype(np.float16)
        r["p01"], r["p99"] = "1.8", "7.0"
    sums = []
    for sh, arrs in by_shard.items():
        p = d / sh
        p.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(p, **arrs)
        sums.append(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {sh}")
    (d / "SHA256SUMS").write_text("\n".join(sums) + "\n")
    S.write_manifest_csv_gz(keep, d / "manifest.csv.gz")
    return d


def zcfg(zbank, tmp_path, *over):
    base = {"data": {"bank_dir": str(zbank), "manifest": str(zbank / "manifest.csv.gz"),
                     "sha256sums": str(zbank / "SHA256SUMS"), "patch": [8, 32, 32], "norm": "view",
                     "task": "none"},
            "model": {"name": "unet3d", "width": 4, "depth": 3, "max_width": 16},
            "ssl": dict(SSL_CFG),
            "train": {"steps": 6, "batch_size": 4, "num_workers": 0, "amp": "none", "log_every": 2, "ckpt_every": 3},
            "augment": [{"name": "flip", "p": 1.0}, {"name": "gamma", "p": 0.5}, {"name": "noise", "p": 0.5}],
            "run": {"root": str(tmp_path / "runs"), "name": "s"}}
    return C.load_config(None, [base, *[C.parse_override(o) for o in over]])


def test_bank_pairs_are_the_same_center_at_adjacent_levels(zbank, tmp_path):
    ds = SSL.build_dataset(zcfg(zbank, tmp_path))
    assert ds.pairs and len(ds) == 14                                     # 2 tissues x 7 levels, train only
    split = S.load_split(C.load_config(None)["data"]["splits"])
    assert all(S.split_of(r, split) == "train" for r in ds.rows)
    for i in range(12):
        it = ds[i]
        ra, rb = ds.rows[it["row"]], ds.rows[it["row_b"]]
        assert int(rb["level"]) == int(ra["level"]) + 1
        assert (ra["shard"], ra["tissue"], ra["center_index"]) == (rb["shard"], rb["tissue"], rb["center_index"])
        assert it["xa"].shape == it["xb"].shape == (8, 32, 32)
        np.testing.assert_allclose(it["spacingb"] - it["spacinga"], 1.0, atol=0.02)   # log2: twice the voxel
    # crop geometry with the real manifest origins: a level-3 crop centered on a level-2 crop's physical center
    rng = np.random.default_rng(0)
    fine = next(j for j, r in enumerate(ds.rows) if r["level"] == "2")
    coarse = next(j for j, r in enumerate(ds.rows) if r["level"] == "3" and r["tissue"] == ds.rows[fine]["tissue"])
    _, off, size, _ = ds._view(fine, rng)
    c = SSL.center_um(ds.rows[fine], off, size)
    off_b = SSL.offset_for(ds.rows[coarse], c, size, (16, 128, 128))
    cb = SSL.center_um(ds.rows[coarse], off_b, size)
    assert (np.abs(cb - c) <= _spacing(ds.rows[coarse])).all()                # not clipped: the same center
    # coarse windows are shifted (and cut) to stay inside the volume, so they are not always concentric; each still
    # contains the finer window, which is why pairs are matched by physical position (origins), not by array center
    for lv in range(6):
        a, b = (next(r for r in ds.rows if r["level"] == str(v) and r["tissue"] == "cortex") for v in (lv, lv + 1))
        lo_a, lo_b = (SSL.center_um(r, [0, 0, 0], [0, 0, 0]) for r in (a, b))
        hi_a, hi_b = (SSL.center_um(r, [0, 0, 0], [2 * int(v) for v in r["shape"].split("x")]) for r in (a, b))
        assert (lo_b <= lo_a + _spacing(b)).all() and (hi_a <= hi_b + _spacing(b)).all(), lv
    a, b = ds[5], ds[5]
    for k in a:
        np.testing.assert_array_equal(np.asarray(a[k]), np.asarray(b[k]))   # index-deterministic


def _spacing(row):
    return np.array([float(row["voxel_z_um"]), float(row["voxel_y_um"]), float(row["voxel_x_um"])])


def test_single_crops_when_contrast_is_off_and_collate(zbank, tmp_path):
    ds = SSL.build_dataset(zcfg(zbank, tmp_path, "ssl.contrast_weight=0"))
    it = ds[0]
    assert not ds.pairs and "xb" not in it and it["xa"].shape == (8, 32, 32)
    b = SSL.collate([ds[i] for i in range(3)])
    assert b["xa"].shape == (3, 1, 8, 32, 32) and b["targeta"].shape == (3, 8, 32, 32) and b["row"].dtype == torch.long


def test_ssl_step_loss_decreases_on_the_toy_bank(zbank, tmp_path):
    cfg = zcfg(zbank, tmp_path)
    ds = SSL.build_dataset(cfg)
    torch.manual_seed(0)
    net = SSL.build(cfg)
    opt = torch.optim.AdamW(net.parameters(), lr=3e-3)
    batches = [SSL.collate([ds[4 * s + k] for k in range(4)]) for s in range(3)]
    recon = []
    for step in range(45):
        loss, terms = SSL.step_loss(net, batches[step % 3], cfg, torch.device("cpu"))
        assert set(terms) == {"recon", "contrast", "xscale_acc", "recon_rel"}
        opt.zero_grad()
        loss.backward()
        opt.step()
        recon.append(float(terms["recon"].detach()))
    # the half-tissue views are easy to fill in: over the same three batches, the loss of the last pass is well below
    # the first (0.49 here; 0.43-0.65 over other torch and data seeds, and before #12 changed the noise draws, 0.44)
    assert sum(recon[-3:]) < 0.7 * sum(recon[:3])


# ------------------------------------------------------------------------------------------- config and subsets


def test_label_subset_is_seeded_nested_and_filtered():
    from hwseg.train import datasets as D
    rows = S.read_manifest_csv_gz(MANIFEST)
    train = D.select_rows(rows, S.load_split(C.load_config(None)["data"]["splits"]), "train")
    assert D.label_subset(train) == train
    small, big = D.label_subset(train, 0.01, 0), D.label_subset(train, 0.1, 0)
    assert len(small) == round(0.01 * len(train)) and len(big) == round(0.1 * len(train))
    assert {r["view_id"] for r in small} <= {r["view_id"] for r in big}            # nested for one seed
    assert [r["view_id"] for r in small] == [r["view_id"] for r in D.label_subset(list(reversed(train)), 0.01, 0)]
    assert {r["view_id"] for r in small} != {r["view_id"] for r in D.label_subset(train, 0.01, 1)}
    yo = D.label_subset(train, 1.0, 0, stains=["YO"], levels=[0, 1])
    assert yo and all(r["stain"] == "YO" and r["level"] in ("0", "1") for r in yo)
    assert len(D.label_subset(train, 1e-9, 0)) == 1
    with pytest.raises(ValueError, match="no training rows"):
        D.label_subset(train, 1.0, 0, stains=["nope"])


def test_ssl_and_init_config_validation_and_hashes(monkeypatch):
    monkeypatch.setenv("HWSEG_WORK", "/x")
    v1 = ROOT / "train" / "configs" / "unet_baseline_v1.yaml"                    # the #12 recipe #14 fine-tunes with
    base = C.load_config(v1)
    assert "ssl" not in C.hashed_view(base) and "init" not in C.hashed_view(base)
    a = C.load_config(v1, ["init.checkpoint=/a/ckpt.pt"])
    b = C.load_config(v1, ["init.checkpoint=/b/other.pt"])
    assert len({C.config_hash(a), C.config_hash(b), C.config_hash(base)}) == 3    # which body is loaded is in the hash
    sub = C.load_config(v1, ["data.label_subset.fraction=0.1"])
    assert C.config_hash(sub) != C.config_hash(base)
    with pytest.raises(C.ConfigError, match="no labels"):
        C.load_config(None, ["model.name=unet3d", "ssl.enabled=true"])
    ok = ["model.name=unet3d", "ssl.enabled=true", "data.task=none"]
    C.load_config(None, ok)
    with pytest.raises(C.ConfigError, match="data.kind=bank"):
        C.load_config(None, [*ok, "data.kind=zarr", "ssl.contrast_weight=0.5"])
    with pytest.raises(C.ConfigError, match="input_only"):
        C.load_config(None, [*ok, "ssl.input_only=[nope]"])
    with pytest.raises(C.ConfigError, match="unknown config key"):
        C.load_config(None, [*ok, "ssl.mask=0.5"])
    with pytest.raises(C.ConfigError, match="init.parts"):
        C.load_config(None, ["init.parts=[heads]"])
    with pytest.raises(C.ConfigError, match="init.freeze"):
        C.load_config(None, ["init.freeze=[cls]"])
    frozen = C.load_config(v1, ["init.freeze=[enc]"])
    assert C.config_hash(frozen) != C.config_hash(base)
    with pytest.raises(C.ConfigError, match="fraction"):
        C.load_config(None, ["data.label_subset.fraction=0"])
    for name in ("ssl_mae", "ssl_mae_xscale"):
        cfg = C.load_config(ROOT / "train" / "configs" / f"{name}.yaml")
        assert cfg["ssl"]["enabled"] and cfg["model"] == base["model"] | {"heads": cfg["model"]["heads"]}
        assert cfg["data"]["patch"] == base["data"]["patch"] and cfg["data"]["norm"] == base["data"]["norm"]
    ft = C.load_config(ROOT / "train" / "configs" / "ssl_finetune.yaml")
    assert C.config_hash(ft) == C.config_hash(base)                               # fine-tuning = the first #12 recipe
    # the pretraining checkpoints and fine-tuned runs of docs/models/SSL-PRETRAINING.md are identified by these hashes
    want = {"ssl_finetune": "bc6ab0a1ea05", "ssl_mae": "5cbcb7850f7b", "ssl_mae_xscale": "960276a46c1b"}
    for name, h in want.items():
        assert C.config_hash(C.load_config(ROOT / "train" / "configs" / f"{name}.yaml"))[:12] == h, name


# ------------------------------------------------------------------------------------------- loop end to end


def test_pretrain_resume_and_finetune_end_to_end(zbank, tmp_path):
    import json

    from hwseg.train import ssl_report as R
    from hwseg.train.loop import EXIT_REQUEUE, latest_checkpoint, train
    quiet = {"log": lambda *a: None}
    cfg = zcfg(zbank, tmp_path, "run.id=straight", "train.max_eval_rows=4")
    assert train(cfg, **quiet) == 0
    rdir = C.run_dir(cfg)
    prov = json.loads((rdir / "run.json").read_text())
    assert prov["label_mix"]["ssl"]["source"] == "none" and "no labels" in prov["label_note"]
    assert prov["train_class_counts"] is None and prov["n_train_rows"] == 14
    log = [json.loads(line) for line in (rdir / "metrics.jsonl").read_text().splitlines()]
    assert all(np.isfinite(r[k]) for r in log for k in ("loss_recon", "loss_contrast", "loss_xscale_acc"))
    ev = json.loads((rdir / "eval.json").read_text())["splits"]
    for which in ("heldout_subject", "heldout_slab"):
        assert ev[which]["kind"] == "self_supervised_check" and ev[which]["n_samples"] == 8   # 4 pairs
        assert ev[which]["recon_rel"] > 0 and set(ev[which]["recon_rel_per_level"]) <= set("0123456")
    # interrupted and resumed pretraining ends with the same weights
    cut = zcfg(zbank, tmp_path, "run.id=cut", "train.stop_after_steps=4", "train.max_eval_rows=2")
    assert train(cut, **quiet) == EXIT_REQUEUE
    assert train(cut, **quiet) == 0
    a = torch.load(latest_checkpoint(rdir), weights_only=True)["model"]
    b = torch.load(latest_checkpoint(C.run_dir(cut)), weights_only=True)["model"]
    for k in a:
        torch.testing.assert_close(a[k], b[k], rtol=1e-5, atol=1e-6)
    # fine-tune a unet3d from the pretrained body with half of the labels
    ck = latest_checkpoint(rdir)
    ft_over = ["ssl.enabled=false", "data.task=tissue", "data.dense=[tissue]", "model.heads=[cls,tissue]",
               f"init.checkpoint={ck}", "data.label_subset.fraction=0.5", "train.max_eval_rows=2", "run.id=ft"]
    ft = zcfg(zbank, tmp_path, *ft_over)
    assert train(ft, **quiet) == 0
    fdir = C.run_dir(ft)
    fp = json.loads((fdir / "run.json").read_text())
    assert fp["init"]["sha256"] == fp["identity"]["data"]["init"] and fp["init"]["parts"] == ["enc", "dec"]
    assert fp["label_subset"]["n_labelled_rows"] == fp["n_train_rows"] == 7
    assert fp["init"]["n_tensors"] > 0 and fp["label_mix"]["tissue"]["source"] == "program"
    ev = json.loads((fdir / "eval.json").read_text())["splits"]["heldout_slab"]
    assert ev["dense"]["kind"] == "consistency_not_accuracy"
    grp = R.groups(fdir, torch.device("cpu"), log=lambda *a: None)["splits"]["heldout_slab"]
    assert set(grp["by_stain"]) == {"YO"} and set(grp["by_level"]) <= set("0123456")
    assert sum(v["n_views"] for v in grp["by_level"].values()) == 14
    import yaml                                        # a run written before #12's data.intensity_units and #13's arch
    old = yaml.safe_load((fdir / "config.yaml").read_text())
    old["data"].pop("intensity_units", None)
    for k in ("arch", "context", "transformer"):
        old["model"].pop(k, None)
    (fdir / "config.yaml").write_text(yaml.safe_dump(old))
    again = R.groups(fdir, torch.device("cpu"), log=lambda *a: None)["splits"]["heldout_slab"]
    assert json.dumps(again, sort_keys=True) == json.dumps(grp, sort_keys=True)
    rows = R.rows_of(fdir)
    assert {r["split"] for r in rows} == {"heldout_subject", "heldout_slab"} and rows[0]["init"] == "s-straight"
    assert rows[0]["fraction"] == 0.5 and rows[0]["n_labelled_views"] == 7 and "by_stain" in rows[0]
    other = tmp_path / "other.pt"            # same run id, other init: refused (its name enters the hash, its sha256 the data)
    other.write_bytes(ck.read_bytes() + b"x")
    with pytest.raises(RuntimeError, match="differs in config_hash, data"):
        train(zcfg(zbank, tmp_path, *ft_over[:-4], f"init.checkpoint={other}", *ft_over[-3:]), **quiet)
    # a fine-tune recorded before init.checkpoint entered the hash by name keeps its identity: resume and reeval
    from hwseg.train import reeval as RE
    from hwseg.train.loop import run_identity
    legacy = C.config_hash(ft, init_rule="loaded")
    prov = json.loads((fdir / "run.json").read_text())
    prov.update(config_hash=legacy, identity=run_identity(ft, prov["identity"]["world_size"], legacy))
    (fdir / "run.json").write_text(json.dumps(prov))
    assert train(ft, **quiet) == 0                                             # finished: identity check passes
    assert RE.reevaluate(fdir, log=lambda *a: None)["config_hash"] == legacy
    with pytest.raises(RuntimeError, match="differs in data"):        # the earlier rule: the sha256 still refuses
        train(zcfg(zbank, tmp_path, *ft_over[:-4], f"init.checkpoint={other}", *ft_over[-3:]), **quiet)


def _report_row(init, split, fraction=1.0, stains=(), frozen=(), tissue=0.5, seed=0):
    by_stain = {s: {"tissue_dice": tissue + (0.1 if s == "YO" else 0.0), "nuclei_dice": None if s == "LEC" else 0.4}
                for s in ("LEC", "NN", "YO")}
    return {"run": f"{init}-{fraction}", "init": init, "fraction": fraction, "label_seed": seed, "label_stains": list(stains),
            "label_levels": [], "frozen": list(frozen), "n_labelled_views": int(2940 * fraction), "split": split,
            "tissue_dice": tissue, "nuclei_dice": 0.4, "nuclei_instance_f1": 0.3, "contrast_tissue_dice": 0.9,
            "scale_tissue_fraction_diff": 0.05, "by_stain": by_stain, "by_level": {}}


def test_report_tables_keep_sweep_transfer_and_frozen_runs_apart():
    from hwseg.train import ssl_report as R
    splits = ("heldout_subject", "heldout_slab")
    rows = [_report_row(i, sp) for i in ("scratch", "ssl-mae") for sp in splits]
    rows += [_report_row("scratch", sp, stains=["YO"], tissue=0.2) for sp in splits]
    rows += [_report_row("ssl-mae", sp, fraction=0.1, frozen=["enc"], tissue=0.7) for sp in splits]
    assert len(R._sweep(rows)) == 4
    md = R.markdown(rows).splitlines()
    assert md[2].startswith("| 2940 (100%) | from scratch | 1 | 0.500 / 0.500")
    two = R.markdown([*rows, *[dict(r, train_seed=13, tissue_dice=0.7) for r in rows[:2]]]).splitlines()
    assert two[2].startswith("| 2940 (100%) | from scratch | 2 | 0.600 / 0.600")   # training seeds count as runs
    head = next(line for line in md if "unseen stains" in line)
    assert "(LEC, NN)" in head and "seen (YO)" in head
    yo = next(line for line in md if line.startswith("| stains YO"))
    assert yo.split(" | ")[1:4] == ["from scratch", "0.200", "0.300"]               # unseen LEC, NN; seen YO
    assert sum(line.startswith("| all (reference)") for line in md) == 2
    assert md[-1] == "| 294 (10%) | MAE, enc frozen | 0.700 / 0.700 | 0.400 / 0.400 | 0.300 / 0.300 |"


def test_report_figure_draws_label_efficiency_curves_with_seed_bands(tmp_path):
    pytest.importorskip("matplotlib")                                            # optional: the dev extra
    from hwseg.train import ssl_report as R
    rows = [_report_row(i, sp, fraction=f, seed=s, tissue=0.5 + f / 4 + s / 50) for i in ("scratch", "ssl-mae")
            for f in (0.01, 0.1, 1.0) for s in (0, 1) for sp in ("heldout_subject", "heldout_slab")]
    rows.append(_report_row("ssl-mae", "heldout_slab", stains=["YO"]))           # transfer runs stay off the curves
    assert R.figure(rows, tmp_path / "figs" / "fig.png") is True
    assert (tmp_path / "figs" / "fig.png").stat().st_size > 1000


def test_zarr_ssl_streams_masked_crops_from_train_acquisitions_only(tmp_path):
    import importlib.util

    from hwseg.train import datasets as D
    spec = importlib.util.spec_from_file_location("ttr", ROOT / "tests" / "test_train.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    base, assets, split = m._strips(tmp_path)                                    # synthetic local OME-Zarr strips
    acqs = D.train_acquisitions(assets, split, n=5)
    noise = [{"name": "noise", "p": 1.0, "sigma": [0.05, 0.05]}]
    kw = {"patch": (8, 16, 16), "levels": [0, 1, 2], "seed": 3, "base": str(base), "min_coverage": 0.5, "split": split}
    ds = SSL.ZarrSSL(acqs, SSL_CFG, augment=noise, **kw)
    items = [ds[i] for i in range(3)]
    b = SSL.collate(items)
    assert b["xa"].shape == (3, 1, 8, 16, 16) and b["targeta"].shape == b["w_maska"].shape == (3, 8, 16, 16)
    hidden = b["w_maska"] > 0
    assert hidden.any() and (b["xa"][:, 0][hidden] == 0).all()                  # hidden voxels are blanked
    assert not torch.equal(b["xa"][:, 0][~hidden], b["targeta"][~hidden])       # noise on the input only
    assert ds.label_mix()["ssl"]["source"] == "none"
    again = SSL.ZarrSSL(acqs, SSL_CFG, augment=noise, **kw)[1]
    np.testing.assert_array_equal(items[1]["xa"], again["xa"])                   # index-deterministic
    held = [a for a in D.S.acquisitions(assets).values() if a["sub"] == "HOLD"]
    with pytest.raises(ValueError, match="not train"):
        SSL.ZarrSSL(held, SSL_CFG, base=str(base), split=split)


# ------------------------------------------------------------------------------------------- edges (test audit)


@pytest.mark.parametrize("over, msg", [
    (["model.name=tiny3d"], "ssl.enabled needs model.name unet3d"),
    (["data.dense=[tissue]"], "uses no labels"),
    (["ssl.mask_ratio=1"], "mask_ratio must be in"),
    (["ssl.mask_patch=[2,8]"], "three positive ints"),
    (["ssl.mask_patch=[0,8,8]"], "three positive ints"),
    (["ssl.recon_weight=-1"], "weights must be >= 0"),
    (["ssl.recon_weight=0", "ssl.visible_weight=0", "ssl.contrast_weight=0"], "every term has weight 0"),
    (["ssl.temperature=0"], "temperature must be > 0"),
    (["ssl.proj_dim=0"], "proj_dim >= 1"),
])
def test_ssl_config_refuses_impossible_settings(over, msg):
    with pytest.raises(C.ConfigError, match=msg):
        C.load_config(None, ["model.name=unet3d", "ssl.enabled=true", "data.task=none", *over])


def test_init_checkpoint_hash_keeps_the_pretraining_run_not_the_machine_path(monkeypatch):
    """MAE and MAE + cross-scale fine-tunes used to share a config hash (and default run directory): the hash kept only
    whether a checkpoint was loaded (review of PR #50). It now keeps <run>/<file>, without the work directory."""
    monkeypatch.setenv("HWSEG_WORK", "/x")
    ft = ROOT / "train" / "configs" / "ssl_finetune.yaml"
    mae = C.load_config(ft, ["init.checkpoint=/w1/runs/ssl-mae-v2/checkpoints/ckpt-0010000.pt"])
    xs = C.load_config(ft, ["init.checkpoint=/w1/runs/ssl-mae-xscale-v2/checkpoints/ckpt-0010000.pt"])
    moved = C.load_config(ft, ["init.checkpoint=/w2/elsewhere/runs/ssl-mae-v2/checkpoints/ckpt-0010000.pt"])
    other_step = C.load_config(ft, ["init.checkpoint=/w1/runs/ssl-mae-v2/checkpoints/ckpt-0005000.pt"])
    assert C.config_hash(mae) != C.config_hash(xs) and C.run_dir(mae) != C.run_dir(xs)
    assert C.config_hash(mae) == C.config_hash(moved)                              # same run, another work directory
    assert C.config_hash(mae) != C.config_hash(other_step)
    assert C.hashed_view(xs)["init"]["checkpoint"] == "ssl-mae-xscale-v2/ckpt-0010000.pt"
    assert C.init_identity("") == "" and C.init_identity("/a/b/ckpt.pt") == "b/ckpt.pt"
    assert "init" not in C.hashed_view(C.load_config(ft))                         # from scratch: hash unchanged
    frozen = C.load_config(ft, ["init.freeze=[enc]"])                              # from scratch, frozen: unchanged
    assert C.hashed_view(frozen)["init"]["checkpoint"] is False
    assert C.config_hash(frozen) == C.config_hash(frozen, init_rule="loaded")
    # a fine-tune recorded under the earlier rule (whether a body is loaded) keeps its hash; others get the current one
    legacy = C.config_hash(mae, init_rule="loaded")
    assert legacy == C.config_hash(xs, init_rule="loaded") != C.config_hash(mae)
    assert C.recorded_hash(mae, legacy) == legacy and C.recorded_hash(mae, None) == C.config_hash(mae)
    assert C.recorded_hash(mae, "0" * 64) == C.config_hash(mae)
    assert C.recorded_hash(C.load_config(ft), legacy) == C.config_hash(C.load_config(ft))   # no body: no earlier rule


@pytest.mark.parametrize("arch", ["multilevel", "transformer"])
@pytest.mark.parametrize("over", [["ssl.enabled=true", "data.task=none", "data.dense=[]", "model.heads=[tissue]"],
                                  ["init.checkpoint=/x/runs/ssl-mae-v2/checkpoints/ckpt-0010000.pt"],
                                  ["init.freeze=[enc]"]])
def test_ssl_and_init_refuse_the_scale_adaptive_candidates(monkeypatch, arch, over):
    """#14's objectives and body loading work on #12's U-Net only (review of PR #64, item 5; of PR #50, item 4)."""
    monkeypatch.setenv("HWSEG_WORK", "/x")
    cfg = ROOT / "train" / "configs" / ("unet_multilevel.yaml" if arch == "multilevel" else "unet_transformer.yaml")
    C.load_config(cfg)                                                             # the candidate itself is valid
    with pytest.raises(C.ConfigError, match="model.arch=unet"):
        C.load_config(cfg, over)


@pytest.mark.parametrize("over", [["ssl.enabled=true", "data.task=none", "data.dense=[]", "model.heads=[tissue]"],
                                  ["init.checkpoint=/x/runs/ssl-mae-v2/checkpoints/ckpt-0010000.pt"],
                                  ["init.freeze=[enc]"]])
def test_ssl_and_init_refuse_main_2d_unet_and_use_cases(monkeypatch, over):
    """After main's #157 (model.kernel_z) and #155 (data.case): #14 works on #12's 3-D body only, and its pretraining
    reads whole views, so a 2-D U-Net (kernel_z 1) and an SSL run with data.case are refused, not silently changed."""
    monkeypatch.setenv("HWSEG_WORK", "/x")
    base = ROOT / "train" / "configs" / "unet_baseline.yaml"
    C.load_config(base, ["model.kernel_z=1", "model.strides=[[1, 2, 2], [1, 2, 2], [1, 2, 2], [1, 2, 2]]"])
    with pytest.raises(C.ConfigError, match="model.kernel_z=3"):
        C.load_config(base, ["model.kernel_z=1", "model.strides=[[1, 2, 2], [1, 2, 2], [1, 2, 2], [1, 2, 2]]", *over])
    if "ssl.enabled=true" in over:
        with pytest.raises(C.ConfigError, match="data.case"):
            C.load_config(base, [*over, "data.case=plane2d"])
        cfg = C.load_config(base, over)
        net = SSL.build(cfg)                                                       # kernel_z 3 reaches no body argument
        assert net.body.kernel_z == 3
        cfg["model"]["kernel_z"] = 1
        with pytest.raises(ValueError, match="kernel_z"):
            SSL.build(cfg)


def test_init_and_label_subset_config_refuse_other_models_and_scalars():
    with pytest.raises(C.ConfigError, match="init.checkpoint needs model.name unet3d"):
        C.load_config(None, ["init.checkpoint=/x/ckpt.pt"])                         # the default model is tiny3d
    with pytest.raises(C.ConfigError, match="unet3d only"):
        C.load_config(None, ["init.freeze=[enc]"])
    with pytest.raises(C.ConfigError, match="are lists"):
        C.load_config(None, ["data.label_subset.stains=YO"])


def test_ssl_net_needs_unet3d_and_keeps_the_body_multiple(zbank, tmp_path):
    import copy
    cfg = zcfg(zbank, tmp_path)
    net = SSL.build(cfg)
    assert net.multiple == net.body.multiple                                        # what padding and export read
    bad = copy.deepcopy(cfg)
    bad["model"]["name"] = "tiny3d"
    with pytest.raises(ValueError, match="needs model.name unet3d"):
        SSL.build(bad)
    bad = copy.deepcopy(cfg)
    bad["model"]["arch"] = "transformer"                                            # issue #13's candidates
    with pytest.raises(ValueError, match="U-Net body only"):
        SSL.build(bad)


def test_visible_weight_adds_the_visible_reconstruction_term(zbank, tmp_path):
    cfg = zcfg(zbank, tmp_path, "ssl.visible_weight=0.25")
    ds = SSL.build_dataset(cfg)
    torch.manual_seed(0)
    net = SSL.build(cfg)
    loss, t = SSL.step_loss(net, SSL.collate([ds[i] for i in range(3)]), cfg, torch.device("cpu"))
    assert set(t) == {"recon", "visible", "contrast", "xscale_acc", "recon_rel"}
    s = cfg["ssl"]
    want = s["recon_weight"] * t["recon"] + 0.25 * t["visible"] + s["contrast_weight"] * t["contrast"]
    assert float(loss) == pytest.approx(float(want), rel=1e-6) and float(t["visible"]) > 0
    off = zcfg(zbank, tmp_path)
    assert "visible" not in SSL.step_loss(net, SSL.collate([ds[i] for i in range(3)]), off, torch.device("cpu"))[1]


def test_pairs_need_a_center_with_two_levels_and_lone_levels_pair_with_themselves(zbank, tmp_path):
    with pytest.raises(ValueError, match="no center has two levels"):
        SSL.build_dataset(zcfg(zbank, tmp_path, "data.levels=[3]"))
    assert len(SSL.build_dataset(zcfg(zbank, tmp_path, "data.levels=[3]", "ssl.contrast_weight=0"))) == 2
    ds = SSL.build_dataset(zcfg(zbank, tmp_path, "data.levels=[2,3,5]"))             # level 5 has no adjacent level here
    lone = [j for j, r in enumerate(ds.rows) if r["level"] == "5"]
    assert len(lone) == 2 and all(ds.partner(j, np.random.default_rng(0)) == (j, None) for j in lone)
    two = next(j for j, r in enumerate(ds.rows) if r["level"] == "2")
    f, c = ds.partner(two, np.random.default_rng(0))
    assert f == two and ds.rows[c]["level"] == "3"
    seen = [ds[i] for i in range(40)]
    same = [it for it in seen if it["row"] in lone]
    assert same and all(it["row_b"] == it["row"] for it in same)                     # the same view twice: still a positive
    assert all(int(ds.rows[it["row_b"]]["level"]) == int(ds.rows[it["row"]]["level"]) + 1 for it in seen if it["row"] not in lone)
    assert all(np.allclose(it["spacinga"], it["spacingb"]) for it in same)


def test_frozen_encoder_fine_tune_keeps_the_pretrained_encoder_and_the_report_cli(zbank, tmp_path, capsys):
    import json

    from hwseg.train import ssl_report as R
    from hwseg.train.loop import latest_checkpoint, train
    quiet = {"log": lambda *a: None}
    pre = zcfg(zbank, tmp_path, "run.id=pre", "train.steps=2", "train.ckpt_every=2", "train.max_eval_rows=2")
    assert train(pre, **quiet) == 0
    ck = latest_checkpoint(C.run_dir(pre))
    ft = zcfg(zbank, tmp_path, "ssl.enabled=false", "data.task=tissue", "data.dense=[tissue]", "model.heads=[cls,tissue]",
              f"init.checkpoint={ck}", "init.freeze=[enc]", "train.max_eval_rows=2", "run.id=frozen")
    assert train(ft, **quiet) == 0
    fdir = C.run_dir(ft)
    before = torch.load(ck, weights_only=True)["model"]
    after = torch.load(latest_checkpoint(fdir), weights_only=True)["model"]
    enc = [k for k in after if k.startswith(SSL.PARTS["enc"])]
    dec = [k for k in after if k.startswith(SSL.PARTS["dec"])]
    assert enc and dec
    for k in enc:                                                                    # six AdamW steps left them alone
        torch.testing.assert_close(after[k], before["body." + k], rtol=0, atol=0)
    assert any(not torch.equal(after[k], before["body." + k]) for k in dec if after[k].is_floating_point())
    prov = json.loads((fdir / "run.json").read_text())
    assert prov["init"]["frozen"] == ["enc"] and prov["init"]["parts"] == ["enc", "dec"]
    assert prov["init"]["n_frozen_params"] == sum(after[k].numel() for k in enc if after[k].is_floating_point()
                                                  and not k.endswith(("running_mean", "running_var", "num_batches_tracked")))
    # the report CLI: summary rows of finished runs (others skipped), markdown and JSON; groups skips unfinished runs
    rows_json, md = tmp_path / "rows.json", tmp_path / "tables.md"
    capsys.readouterr()
    assert R.main(["summary", str(fdir), str(tmp_path / "not-a-run"), "--json", str(rows_json), "--markdown", str(md)]) == 0
    rows = json.loads(rows_json.read_text())["rows"]
    assert {r["split"] for r in rows} == {"heldout_subject", "heldout_slab"} and all(r["frozen"] == ["enc"] for r in rows)
    assert all(r["init"] == "s-pre" for r in rows) and "s-pre, enc frozen" in md.read_text()
    assert capsys.readouterr().out.count(fdir.name) == 2
    assert R.main(["groups", str(tmp_path / "not-a-run")]) == 0 and "not finished, skipped" in capsys.readouterr().err
    assert R.init_of({}) == "scratch" and R.init_of({"init": {"checkpoint": "/r/ssl-mae-xscale-7/checkpoints/c.pt"}}) == "ssl-mae-xscale"


def test_result_page_tables_and_summary_come_from_the_committed_run_records():
    """The SWEEP, TRANSFER and FROZEN tables of docs/models/SSL-PRETRAINING.md and docs/models/runs/ssl-summary.json
    are made from the run records in docs/models/runs/ssl-ft-* alone (review of PR #50):
    ``python -m hwseg.train.ssl_report tables docs/models/runs/ssl-ft-* --doc docs/models/SSL-PRETRAINING.md --check``."""
    import json

    from hwseg.train import ssl_report as R
    runs = sorted((ROOT / "docs/models/runs").glob("ssl-ft-*"))
    assert len(runs) == 45 and all((r / "eval_groups.json").is_file() for r in runs)
    rows = [row for r in runs for row in R.rows_of(r)]
    doc = (ROOT / "docs/models/SSL-PRETRAINING.md").read_text()
    assert R.sync_doc(doc, rows) == doc
    key = lambda r: (r["run"], r["split"])                                                     # noqa: E731
    summary = json.loads((ROOT / "docs/models/runs/ssl-summary.json").read_text())["rows"]
    assert json.dumps(sorted(summary, key=key), sort_keys=True) == json.dumps(sorted(rows, key=key), sort_keys=True)
    for name in ("ssl-mae-v2", "ssl-mae-xscale-v2"):                                 # the two pretraining runs
        rec = json.loads((ROOT / "docs/models/runs" / name / "RECORD.json").read_text())
        assert {"config.yaml", "run.json", "eval.json"} <= set(rec["files"]) and rec["checkpoint"]["sha256"] in doc


# ------------------------------------------------------------------------------------------------------ run code


def _run_code():
    import importlib.util
    spec = importlib.util.spec_from_file_location("run_code", ROOT / "scripts" / "run_code.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_run_code_chain_rebuilds_rebased_commits_and_marks_what_was_not_recorded(tmp_path, monkeypatch):
    """Issue #136: runs at several commits of a rebased-away branch keep their code as one patch per commit (each from
    the previous), rebuilt exactly from a commit that stays on main; a dirty run says its own changes are missing."""
    import json
    import shutil
    import subprocess
    if not shutil.which("git"):
        pytest.skip("git not available")
    rc = _run_code()
    rc._BUILT.clear()
    for k, v in (("GIT_AUTHOR_NAME", "t"), ("GIT_AUTHOR_EMAIL", "t@example.org"), ("GIT_COMMITTER_NAME", "t"),
                 ("GIT_COMMITTER_EMAIL", "t@example.org")):
        monkeypatch.setenv(k, v)
    repo = tmp_path / "repo"
    for d in ("src", "train", "docs/runs"):
        (repo / d).mkdir(parents=True)

    def g(*a):
        return subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()

    def commit(msg, **files):
        for name, text in files.items():
            p = repo / name.replace("__", "/")
            if text is None:
                p.unlink()
            else:
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(text) if isinstance(text, bytes) else p.write_text(text)
        g("add", "-A")
        g("commit", "-q", "-m", msg)
        return g("rev-parse", "HEAD")

    g("init", "-q", "-b", "main")
    base = commit("base", src__a="x = 1\n", src__gone="old\n", train__c="steps: 3\n")
    g("checkout", "-q", "-b", "work")
    c1 = commit("one", src__a="x = 2\n", src__gone=None, scripts__s=b"\x00\x01binary\n")
    c2 = commit("two", train__c="steps: 4\n")
    c3 = commit("docs only", docs__note="paths unchanged\n")
    g("checkout", "-q", "main")
    later = commit("main moves on", src__b="y = 1\n")
    g("checkout", "-q", "-b", "eval", later)
    ev = commit("eval code", src__b="y = 2\n")
    runs = {"r1": (c1, True, ev), "r2": (c2, False, None), "r3": (c3, False, "none"), "r4": (c1, False, False)}
    recs = []
    for name, (c, dirty, evc) in runs.items():
        r = repo / "docs" / "runs" / name
        r.mkdir()
        (r / "run.json").write_text(json.dumps({"git_commit": c, "git_dirty": dirty}))
        if evc:
            (r / "eval_groups.json").write_text(json.dumps({"code_commit": None if evc == "none" else evc}))
        recs.append(r)
    shared = repo / "docs" / "runs" / "patches"
    infos = rc.chain(recs, shared, base, files=[("eval_groups.json", "code_commit")], file_base=later, cwd=repo)
    assert sorted(p.name for p in shared.iterdir()) == sorted(f"{c[:12]}.patch" for c in (c1, c2, ev))  # c3: no change
    assert infos[c3]["patches"] == infos[c2]["patches"] == [f"{c1[:12]}.patch", f"{c2[:12]}.patch"]
    assert infos[ev]["base"] == g("rev-parse", later)
    g("checkout", "-q", "main")
    for b in ("work", "eval"):                           # the run commits are no longer on any branch
        g("branch", "-q", "-D", b)
    g("reflog", "expire", "--expire=now", "--all")
    g("gc", "-q", "--prune=now")
    for c in (c1, c2, c3, ev):
        with pytest.raises(subprocess.CalledProcessError):
            g("cat-file", "-e", c)
    assert all(rc.check(r, cwd=repo) == [] for r in recs)
    info = {r.name: json.loads((r / "CODE.json").read_text()) for r in recs}
    assert info["r1"]["uncommitted_changes"] == "not recorded" and info["r1"]["git_dirty"] is True
    assert info["r2"]["uncommitted_changes"].startswith("none") and "files" not in info["r2"]
    assert info["r1"]["files"]["eval_groups.json"]["commit"] == ev
    assert info["r3"]["files"]["eval_groups.json"] == {"commit": None, "code": "not recorded",
                                                       "note": "eval_groups.json names no commit"}
    assert info["r1"]["trees"] == info["r4"]["trees"] and info["r1"]["patch"] == ["../patches/" + f"{c1[:12]}.patch"]
    bad = dict(info["r1"], files={"eval_groups.json": dict(info["r1"]["files"]["eval_groups.json"],
                                                           trees={"src": "0" * 40, "train": None, "scripts": None})})
    (recs[0] / "CODE.json").write_text(json.dumps(bad))                 # the eval code has a train dir, no scripts
    rc._BUILT.clear()
    assert rc.check(recs[0], cwd=repo) == ["eval_groups.json:src", "eval_groups.json:train"]
    (shared / f"{c2[:12]}.patch").write_text("tampered\n")
    assert rc.check(recs[1], cwd=repo) == [f"{c2[:12]}.patch (sha256 differs from CODE.json)"]


DIRTY_SSL_RUNS = {"ssl-ft-mae-f100-t14", "ssl-ft-scratch-f001-s0", "ssl-ft-scratch-f003-s0", "ssl-ft-xscale-f100-t14",
                  "ssl-mae-v1"}                      # review of PR #50: git_dirty, uncommitted changes not recorded


def test_ssl_run_records_carry_their_code_and_mark_missing_states():
    """Every SSL run record has CODE.json (issue #136): its commit's code from patches on a commit of main, its
    uncommitted changes marked as not recorded where git_dirty, and the code of eval_groups.json where the file names
    it. With the base commit in the clone (a full clone), the code is rebuilt and checked by tree ids."""
    import hashlib
    import json
    import subprocess
    runs = sorted(p for p in (ROOT / "docs/models/runs").glob("ssl-*") if p.is_dir())
    assert len(runs) == 48
    dirty, bases = set(), set()
    for r in runs:
        info, run = json.loads((r / "CODE.json").read_text()), json.loads((r / "run.json").read_text())
        assert info["run_commit"] == run["git_commit"] and info["git_dirty"] == run["git_dirty"], r.name
        if info["uncommitted_changes"] == "not recorded":
            dirty.add(r.name)
        for e in [info] + [e for e in (info.get("files") or {}).values() if e.get("commit")]:
            bases.add(e["base"])
            for p, s in zip(e["patch"], e["patch_sha256"]):
                assert hashlib.sha256((r / p).read_bytes()).hexdigest() == s, (r.name, p)
        eg = r / "eval_groups.json"
        if eg.exists():
            named = json.loads(eg.read_text()).get("code_commit")
            assert info["files"]["eval_groups.json"].get("commit") == named, r.name
            assert named or info["files"]["eval_groups.json"]["code"] == "not recorded"
    assert dirty == DIRTY_SSL_RUNS
    assert len({json.loads((r / "CODE.json").read_text())["run_commit"] for r in runs}) == 8
    missing = [b for b in bases if subprocess.run(["git", "cat-file", "-e", f"{b}^{{commit}}"], cwd=ROOT,
                                                   capture_output=True).returncode]
    if missing:
        pytest.skip(f"base commit(s) {[b[:12] for b in missing]} not in this clone (shallow)")
    rc = _run_code()
    assert {r.name: rc.check(r, cwd=ROOT) for r in runs} == {r.name: [] for r in runs}
