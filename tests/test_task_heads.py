"""Issue #17 task heads: rule targets, model heads, losses, config, evaluation. CPU only, synthetic data."""
import pathlib

import numpy as np
import pytest

from hwseg.train import config as C
from hwseg.train import task_targets as TT

torch = pytest.importorskip("torch")
from hwseg.train import model as MD  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[1]
SP = np.array([2.5, 3.6, 2.5])


def tube(shape, sp, center_yz, axis_len=None, sigma_um=4.0, amp=2.0, sign=1.0):
    """A straight tube along x with a Gaussian cross-section of physical sigma (z, y offsets in voxels)."""
    zz, yy, _ = np.indices(shape)
    d2 = ((zz - center_yz[0]) * sp[0]) ** 2 + ((yy - center_yz[1]) * sp[1]) ** 2
    out = sign * amp * np.exp(-d2 / (2 * sigma_um ** 2))
    if axis_len is not None:
        out[:, :, axis_len:] = 0
    return out.astype(np.float32)


def ball(shape, sp, center, sigma_um=6.0, amp=2.0):
    zz, yy, xx = np.indices(shape)
    d2 = sum(((g - c) * s) ** 2 for g, c, s in zip((zz, yy, xx), center, sp))
    return (amp * np.exp(-d2 / (2 * sigma_um ** 2))).astype(np.float32)


# ------------------------------------------------------------------------------------------------- vessel rule


def test_vesselness_prefers_bright_tubes_over_blobs_and_dark_tubes():
    shape = (16, 48, 64)
    u = tube(shape, SP, (8, 12)) + ball(shape, SP, (8, 36, 32)) + tube(shape, SP, (8, 24), sign=-1.0)
    v = TT.vesselness(u, SP)
    assert v[8, 12, 16:48].min() > 0.3                            # along the bright tube
    assert v[8, 36, 32] < 0.5 * v[8, 12, 32]                      # a blob is not a tube
    assert v[8, 24, 16:48].max() < 0.05                           # dark tubes are not bright tubes
    vd = TT.vesselness(u, SP, polarity=-1)
    assert vd[8, 24, 16:48].min() > 0.3 and vd[8, 12, 32] < 0.05
    flat = TT.vesselness(np.zeros(shape, np.float32), SP)
    assert flat.max() == 0                                        # no structure, no response


def test_vessel_target_stays_in_tissue_and_drops_specks():
    shape = (16, 48, 64)
    u = tube(shape, SP, (8, 12))
    u[8, 40, 50] += 3.0                                           # a single bright voxel (noise)
    tissue = np.zeros(shape, bool)
    tissue[:, :, :32] = True
    fg = TT.vessel_target(u, SP, tissue)
    assert fg.dtype == np.uint8 and fg[:, :, 32:].sum() == 0      # only inside tissue
    assert fg[8, 12, 4:28].all()                                  # the tube is found
    assert fg[:, 30:, :].sum() == 0                               # the speck is gone
    assert not TT.vessel_target(u, SP, np.zeros(shape, bool)).any()


def test_vessel_contrast_floor():
    # c is a contrast floor in acquisition-normalized units: a faint tube (as after partial-volume averaging at a
    # coarse level) is not a vessel, the same tube at full contrast is
    shape = (16, 48, 64)
    strong = TT.vessel_target(tube(shape, SP, (8, 24), amp=2.0), SP, np.ones(shape, bool))
    faint = TT.vessel_target(tube(shape, SP, (8, 24), amp=0.05), SP, np.ones(shape, bool))
    assert strong.sum() > 0 and faint.sum() == 0


def test_target_maker_vessel_validity_and_weights():
    from hwseg.train import targets as T
    stats = {"a|LEC|s|1": {"threshold": 0.5, "center": 1.0, "scale": 0.5},
             "a|YO|s|1": {"threshold": 0.5, "center": 1.0, "scale": 0.5}}
    mk = T.TargetMaker(stats, which=("tissue", "vessels"))
    shape = (16, 48, 64)
    v = 1.0 + tube(shape, SP, (8, 12), amp=1.0)

    def row(stain, x_um):
        return {"subject": "a", "stain": stain, "sample": "s", "acquisition": "1", "voxel_z_um": SP[0],
                "voxel_y_um": SP[1], "voxel_x_um": x_um, "p01": 0.9, "p99": 2.0}
    out = mk(v, row("LEC", 2.5))
    assert out["ves_fg"][8, 12, 10:50].all() and out["ves_w"].max() == pytest.approx(0.1)
    assert not mk(v, row("YO", 2.5))["ves_w"].any()               # not an endothelial stain
    assert not mk(v, row("LEC", 78.0))["ves_w"].any()             # coarser than vessel_max_voxel_um
    assert mk.prov["vessels"]["tool"] == "hwseg.train.task_targets.vessel_target"
    assert mk.prov["vessels"]["source"] == "program" and mk.prov["vessels"]["params"]["stains"] == ["CD31", "LEC"]


# ------------------------------------------------------------------------------------------------ model and loss


def test_unet_vessel_head_and_loss():
    from hwseg.train import losses as LS
    m = MD.UNet3D(width=4, depth=3, max_width=16, heads=("tissue", "vessels"), patch=(8, 32, 32)).eval()
    out = m(torch.randn(2, 1, 8, 32, 32))
    assert set(out) == {"tissue", "vessels"} and out["vessels"].shape == (2, 1, 8, 32, 32)
    t = torch.zeros(2, 8, 32, 32)
    t[:, :, 10:14, :] = 1
    good = (t * 8 - 4)[:, None]
    w = torch.full_like(t, 0.1)
    lo = LS.dense_terms({"vessels": good}, {"ves_fg": t, "ves_w": w})["vessels"]
    hi = LS.dense_terms({"vessels": -good}, {"ves_fg": t, "ves_w": w})["vessels"]
    assert lo.item() < 0.1 < 1.0 < hi.item()
    zero = LS.dense_terms({"vessels": -good}, {"ves_fg": t, "ves_w": torch.zeros_like(w)})["vessels"]
    assert zero.item() == 0.0


def test_task_config_keys_validate_and_keep_old_hashes():
    cfg = C.load_config(None, ["model.name=unet3d", "model.heads=[tissue, vessels]", "data.dense=[tissue, vessels]"])
    assert cfg["data"]["vessel_stains"] == ["LEC", "CD31"]
    with pytest.raises(C.ConfigError, match=r"vessel_rule \['sigma'\]"):
        C.load_config(None, ["data.vessel_rule={sigma: 1}"])
    with pytest.raises(C.ConfigError, match="heads"):
        C.load_config(None, ["model.name=unet3d", "model.heads=[vessel]", "data.dense=[vessel]"])
    a = C.load_config(None, ["model.name=unet3d", "model.heads=[tissue]", "data.dense=[tissue]"])
    b = C.load_config(None, ["model.name=unet3d", "model.heads=[tissue]", "data.dense=[tissue]",
                             "data.vessel_max_voxel_um=20"])
    assert C.config_hash(a) != C.config_hash(b)                   # set keys hash; defaults are left out
    assert "vessel_stains" not in C.hashed_view(a)["data"]


def test_export_names_include_task_heads():
    from hwseg.train import export as E
    assert E.output_names(("cls", "tissue", "nuclei")) == ["tissue_prob", "nuclei_prob", "nuclei_dist", "cls_prob"]
    assert E.output_names(("tissue", "vessels")) == ["tissue_prob", "vessels_prob"]
    m = MD.UNet3D(width=4, depth=3, max_width=16, heads=("tissue", "vessels"), patch=(8, 32, 32)).eval()
    with torch.no_grad():
        outs = E.wrapper(m)(torch.randn(1, 1, 8, 32, 32))
    assert len(outs) == 2 and outs[1].shape == (1, 1, 8, 32, 32) and 0 <= float(outs[1].min()) <= 1


def test_onnx_export_with_all_task_heads(tmp_path):
    pytest.importorskip("onnx")
    pytest.importorskip("onnxruntime")
    import yaml

    from hwseg.train import export as E
    torch.manual_seed(0)
    heads = "[tissue, nuclei, vessels, tissue_sulci, cortex_wm, depth]"
    cfg = C.load_config(None, ["model.name=unet3d", "model.width=4", "model.depth=4", "model.max_width=16",
                               f"model.heads=[cls, {heads[1:]}", f"data.dense={heads}", "data.patch=[16, 64, 64]",
                               "data.norm=acquisition"])
    net = MD.build(cfg, 7)
    rdir = tmp_path / "run"
    (rdir / "checkpoints").mkdir(parents=True)
    (rdir / "config.yaml").write_text(yaml.safe_dump(cfg))
    torch.save({"step": 1, "model": net.state_dict()}, rdir / "checkpoints" / "ckpt-0000001.pt")
    rep = E.export_run(rdir, sizes=[(16, 64, 64)])                 # raises ParityError beyond E.PARITY_TOLERANCE
    assert rep["outputs"] == ["tissue_prob", "nuclei_prob", "nuclei_dist", "vessels_prob", "tissue_sulci_prob",
                              "wm_prob", "depth", "cls_prob"]
    for out in ("unet3d.onnx", "unet3d.fp16.onnx"):
        par = rep["files"][out]["parity"]
        assert not E.parity_failures(out, par) and set(rep["outputs"]) <= set(par["16x64x64"])
    meta = rep["metadata"]
    assert meta["hwseg.tissue_sulci_classes"] == "exterior,sulcus_or_hole,tissue" and "LEC" in meta["hwseg.vessels_valid"]
    assert "hwseg.depth" in meta and "hwseg.regions_valid" in meta and "hwseg.wm_prob" in meta
    for k in ("depth", "wm_prob"):                         # not valid at levels 0-3 (review of PR #60, follow-up 3)
        assert float(meta[f"hwseg.{k}_min_voxel_um"]) == 30.0 and "not valid" in meta[f"hwseg.{k}_valid"]


def test_pseudo_label_weight_is_relative_and_cancels_when_every_target_is_pseudo():
    """Documents the behavior the review of PR #60 (follow-up 5) found: _wmean divides by the weight sum, so 0.1 on
    every voxel gives the same term as 1.0; only a mix of sources makes the weight matter."""
    from hwseg.train import losses as LS
    g = torch.Generator().manual_seed(0)
    loss, valid = torch.rand(2, 4, 8, 8, generator=g), (torch.rand(2, 4, 8, 8, generator=g) > 0.3).float()
    pseudo, _ = LS._wmean(loss, 0.1 * valid)
    plain, _ = LS._wmean(loss, valid)
    assert torch.allclose(pseudo, plain)
    p, t = torch.rand(2, 4, 8, 8, generator=g), (torch.rand(2, 4, 8, 8, generator=g) > 0.5).float()
    assert torch.allclose(LS.soft_dice(p, t, 0.1 * valid, eps=0.0), LS.soft_dice(p, t, valid, eps=0.0))
    human = valid.clone()
    human[0] = 0.0                                                  # sample 0 pseudo (0.1), sample 1 human (1.0)
    mixed, _ = LS._wmean(loss, 0.1 * valid * (human == 0) + human)
    assert not torch.allclose(mixed, plain)


def test_task_metadata_marks_fine_levels_not_valid_for_depth_and_cortex_wm():
    from hwseg.train import export as E
    meta = E.task_metadata(("cls", "tissue", "cortex_wm", "depth"), {"vessel_stains": ["LEC"], "vessel_max_voxel_um": 40})
    assert meta["hwseg.depth_min_voxel_um"] == meta["hwseg.wm_prob_min_voxel_um"] == "30"
    assert "levels 0-3" in meta["hwseg.depth_valid"] and "vessels_valid" not in str(meta)
    assert "hwseg.depth_min_voxel_um" not in E.task_metadata(("tissue", "vessels"), {"vessel_stains": ["LEC"]})


@pytest.mark.parametrize("arch", ["multilevel", "transformer"])
def test_scale_adaptive_candidates_take_the_task_heads(arch):
    """#13's candidates inherit the U-Net's heads, so the #17 task heads build and run on them too."""
    heads = ("cls", "tissue", "vessels", "tissue_sulci", "cortex_wm", "depth")
    net = MD.unet3d(width=4, depth=5, max_width=32, heads=heads, patch=(16, 64, 64), arch=arch).eval()
    args, kw = MD.example_inputs(net, (16, 64, 64))
    with torch.no_grad():
        out = net(*args, **kw)
    assert set(out) == set(heads) and out["tissue_sulci"].shape[1] == 3 and out["depth"].shape[2:] == (16, 64, 64)


class _ContextViews:
    """Two held-out-like views of one center at levels 4 and 5 with depth and cortex/WM targets, and a context for
    candidate (a) that records every request (``dense_eval.context_of`` calls ``context_crop``)."""
    context = {"offset": 2}

    def __init__(self):
        o = {"origin_z_um": "0", "origin_y_um": "0", "origin_x_um": "0"}
        self.rows = [dict(o, stain="YO", level=str(lv), shard="s", tissue="cortex", center_index="0") for lv in (4, 5)]
        self.calls = []

    def full_view(self, j):
        rng = np.random.default_rng(j)
        x = rng.normal(size=(16, 64, 64)).astype(np.float32)
        one = np.ones(x.shape, np.uint8)
        arrays = {"present": one, "depth": rng.uniform(size=x.shape).astype(np.float32), "depth_m": one,
                  "cwm": (x > 0).astype(np.uint8), "cwm_m": one}
        return x, arrays, {"w_dep": 0.1, "w_cwm": 0.1}, np.array([40.0, 40.0, 40.0]) * 2 ** j

    def context_crop(self, j, corner, size, fn=None):
        self.calls.append((j, fn is not None))
        return np.ones(size, np.float32), 1.0


def test_task_eval_gives_candidate_a_its_context():
    """Review of PR #60, follow-up 4: task_eval passed no context, so candidate (a) was evaluated with it off."""
    from hwseg.train import dense_eval as DE
    from hwseg.train import task_eval as TE
    net = MD.unet3d(width=4, depth=5, max_width=32, heads=("tissue", "cortex_wm", "depth"), patch=(16, 64, 64),
                    arch="multilevel").eval()
    torch.nn.init.normal_(net.fuse.weight, std=1.0)            # so the context changes the output
    ds = _ContextViews()
    ev = TE.evaluate(net, ds, torch.device("cpu"))
    assert ds.calls == [(0, False), (1, False)] and set(ev) == {"cortex_wm/wm", "depth"}
    ds.calls.clear()
    TE.contrast_consistency(net, ds, torch.device("cpu"), max_views=1)
    n_pert = len(DE._perturbations(0))
    assert len(ds.calls) == 1 + n_pert and sum(c[1] for c in ds.calls) == n_pert   # perturbed views: perturbed context
    ds.calls.clear()
    TE.scale_consistency(net, ds, torch.device("cpu"))
    assert sorted(c[0] for c in ds.calls) == [0, 1]
    x, _, _, sp = ds.full_view(0)
    on = DE.predict(net, x, sp, torch.device("cpu"), None, DE.context_of(ds, 0))["depth"]
    off = DE.predict(net, x, sp, torch.device("cpu"))["depth"]
    assert not np.allclose(on, off)                            # context off is a different evaluation


# ------------------------------------------------------------------------------------- synthetic LEC bank, end to end

MANIFEST = ROOT / "bank-manifests" / "v1" / "manifest.csv.gz"
LEC_SHARDS = ("shards/shard-0005.npz", "shards/shard-0030.npz", "shards/shard-0033.npz")


@pytest.fixture(scope="module")
def lbank(tmp_path_factory):
    """Real manifest rows of one LEC train acquisition and the two LEC held-out acquisitions (center 0 of cortex,
    edge and empty, levels 0-6) with synthetic views: tissue (log intensity ~6) for x < 64, background (~2) beyond,
    and two bright tubes in the tissue."""
    import hashlib

    from hwseg import snapshot as S
    rows = S.read_manifest_csv_gz(MANIFEST)
    keep = [r for r in rows if r["shard"] in LEC_SHARDS and r["center_index"] == "0" and r["tissue"] in
            ("cortex", "edge", "empty")]
    d = tmp_path_factory.mktemp("lbank")
    rng = np.random.default_rng(0)
    by_shard = {}
    for r in keep:
        sp = np.array([float(r["voxel_z_um"]), float(r["voxel_y_um"]), float(r["voxel_x_um"])])
        v = 2.0 + 0.05 * rng.standard_normal((16, 128, 128))
        v[:, :, :64] += 4.0
        for yc in (40, 90):
            t = tube((16, 128, 128), sp, (8, yc), sigma_um=1.5 * sp[2], amp=1.5)
            t[:, :, 64:] = 0
            v += t
        by_shard.setdefault(r["shard"], {})[r["array_key"]] = v.astype(np.float16)
        r["p01"], r["p99"] = "1.8", "7.5"
    sums = []
    for sh, arrs in by_shard.items():
        p = d / sh
        p.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(p, **arrs)
        sums.append(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {sh}")
    (d / "SHA256SUMS").write_text("\n".join(sums) + "\n")
    S.write_manifest_csv_gz(keep, d / "manifest.csv.gz")
    return d


def lcfg(lbank, tmp_path, *over):
    base = {"data": {"bank_dir": str(lbank), "manifest": str(lbank / "manifest.csv.gz"),
                     "sha256sums": str(lbank / "SHA256SUMS"), "patch": [8, 32, 32], "dense": ["tissue", "vessels"],
                     "norm": "acquisition"},
            "model": {"name": "unet3d", "width": 4, "depth": 3, "max_width": 16, "heads": ["tissue", "vessels"]},
            "train": {"steps": 6, "batch_size": 4, "num_workers": 0, "amp": "none", "log_every": 2, "ckpt_every": 3},
            "augment": [{"name": "flip", "p": 1.0}],
            "run": {"root": str(tmp_path / "runs"), "name": "t"}}
    return C.load_config(None, [base, *[C.parse_override(o) for o in over]])


def test_vessel_targets_on_synthetic_lec_views(lbank, tmp_path):
    from hwseg.train import datasets as D
    ds = D.build(lcfg(lbank, tmp_path), "train")
    fine = [j for j, r in enumerate(ds.rows) if r["level"] == "0" and r["tissue"] == "cortex"][0]
    arrays, weights = ds.view_targets(fine)
    assert weights["w_ves"] == pytest.approx(0.1)
    ves = arrays["ves_fg"].astype(bool)
    assert ves[8, 40, 8:56].mean() > 0.9 and ves[8, 90, 8:56].mean() > 0.9 and not ves[:, :, 66:].any()
    assert ves.mean() < 0.1
    coarse = [j for j, r in enumerate(ds.rows) if r["level"] == "6"][0]
    assert ds.view_targets(coarse)[1]["w_ves"] == 0.0                # 156 um voxels: outside the rule's range
    item = ds[0]
    assert item["ves_fg"].shape == (8, 32, 32) and set(np.unique(item["ves_w"])) <= {0.0, np.float32(0.1)}
    assert D.collate([ds[i] for i in range(2)])["ves_fg"].shape == (2, 8, 32, 32)


def test_train_with_vessel_head_end_to_end(lbank, tmp_path):
    import json

    from hwseg.train.loop import train
    cfg = lcfg(lbank, tmp_path, "train.max_eval_rows=4", "data.eval_splits=[heldout_slab]")
    assert train(cfg, log=lambda *a: None) == 0
    rdir = C.run_dir(cfg)
    mix = json.loads((rdir / "run.json").read_text())["label_mix"]
    assert mix["vessels"]["tool"] == "hwseg.train.task_targets.vessel_target" and mix["vessels"]["weight"] == 0.1
    log = [json.loads(line) for line in (rdir / "metrics.jsonl").read_text().splitlines()]
    assert all(np.isfinite(r["loss_vessels"]) for r in log)
    ev = json.loads((rdir / "eval.json").read_text())["splits"]
    t = ev["heldout_slab"]["tasks"]
    assert "not accuracy" in t["note"]
    ra = t["rule_agreement"]["vessels"]
    assert ra["per_level"] and all(0 <= (r["dice"] or 0) <= 1 for r in ra["per_level"].values())
    assert set(t["contrast"]) >= {"gamma_0.6", "bias_0.3"} and "vessels" in t["contrast"]["gamma_0.6"]


# --------------------------------------------------------------------------------------------- slab context


def synthetic_slab(sp=160.0):
    """A thin slab (z, y, x) at ``sp`` um: background 2 everywhere (data present), a disc of tissue (radius 50 voxels)
    whose white-matter core (radius 30) is brighter than the cortical ring (as in the real YO/NN/LEC slabs), a
    narrow sulcus cut into the ring from outside, and a hole in the white matter."""
    shape = (6, 140, 140)
    zz, yy, xx = np.indices(shape)
    r = np.hypot(yy - 70, xx - 70)
    v = np.full(shape, 2.0, np.float32)
    v[r < 50] = 5.0
    v[r < 30] = 6.0
    v[:, 68:70, 100:125] = 2.0                                   # sulcus: 2 voxels (320 um) wide, open to the outside
    v[:, 60:64, 60:64] = 2.0                                     # a hole inside the white matter
    v += 0.02 * np.random.default_rng(0).standard_normal(shape).astype(np.float32)
    return v, np.array([sp, sp, sp])


def test_context_maps_on_a_synthetic_slab():
    from hwseg.train import context as X
    v, sp = synthetic_slab()
    labels, depth, stats = X.context_maps(v, sp, "YO")
    assert stats["regions"] and stats["polarity"] == -1 and stats["pial_cortex_fraction"] > 0.9
    z = 3
    assert labels[z, 70, 30] == X.CORTEX and labels[z, 70, 70] == X.WM          # ring and core
    assert labels[z, 70, 5] == X.EXTERIOR
    assert labels[z, 68, 110] == X.ENCLOSED and labels[z, 61, 61] == X.ENCLOSED  # sulcus and hole
    d = depth[z, 70, 21:40]                                       # outer edge (x = 20) to the core (x = 40)
    ok = np.isfinite(d)
    assert ok.sum() >= 15 and np.all(np.diff(d[ok]) > 0) and d[ok][0] < 0.15 and d[ok][-1] > 0.85
    assert np.isnan(depth[labels != X.CORTEX]).all()
    # a stain without a gray/white rule, and a slab too small to hold anatomy, get no regions
    assert not X.context_maps(v, sp, "GFAP")[2]["regions"]
    small = X.context_maps(v, sp / 4, "YO")[2]
    assert not small["regions"] and "extent" in small["gate"]


def test_slab_context_resamples_into_finer_views(tmp_path):
    from hwseg.train import context as X
    v, sp = synthetic_slab()
    labels, depth, stats = X.context_maps(v, sp, "NN")
    path = tmp_path / "c.npz"
    X.save(path, labels, depth, v, {"tr": [100.0, 0.0, 0.0], "spacing_um": sp.tolist(), "stats": stats})
    ctx = X.SlabContext.load(path)
    fine = np.array([2.5, 3.6, 2.5])
    # a 16 x 64 x 64 view at 2.5 um centerd in the white-matter core (voxel 70, 70 of plane 3)
    center = np.array([100.0, 0.0, 0.0]) + (np.array([3, 70, 70]) + 0.5) * sp
    origin = center - np.array([16, 64, 64]) / 2 * fine
    lab, band, dep = ctx.sample(origin, fine, (16, 64, 64))
    assert (lab == X.WM).all() and not band.any() and np.isnan(dep).all()
    # a view across the outer cortex: depth grows inwards and is interpolated smoothly
    center = np.array([100.0, 0.0, 0.0]) + (np.array([3, 70, 30]) + 0.5) * sp
    origin = center - np.array([16, 64, 64]) / 2 * np.array([2.5, 3.6, 40.0])
    lab, band, dep = ctx.sample(origin, np.array([2.5, 3.6, 40.0]), (16, 64, 64))
    row = dep[8, 32]
    assert (lab[8, 32] == X.CORTEX).any() and np.nanmax(row) - np.nanmin(row) > 0.3
    assert np.all(np.diff(row[np.isfinite(row)]) >= -1e-6)
    # outside the context volume: no data, in the band
    lab, band, _ = ctx.sample([-1e6, 0, 0], fine, (4, 8, 8))
    assert (lab == X.NO_DATA).all() and band.all()


def test_region_targets_combine_view_tissue_and_context():
    from hwseg.train import context as X
    shape = (4, 16, 16)
    ctx = np.full(shape, X.CORTEX, np.uint8)
    ctx[:, :, 12:] = X.EXTERIOR
    ctx[:, :, 8:12] = X.WM
    band = np.zeros(shape, bool)
    band[:, :, 11:13] = True
    dep = np.where(ctx == X.CORTEX, np.linspace(0, 1, 16)[None, None, :], np.nan).astype(np.float32)
    tissue = ctx != X.EXTERIOR
    tissue[:, 4, 4] = False                                       # a hole below the context resolution
    present = np.ones(shape, bool)
    out = TT.region_targets(ctx, band, dep, tissue, present, regions_ok=True)
    assert out["tsul"][0, 4, 4] == 1 and out["tsul"][0, 0, 14] == 0 and out["tsul"][0, 0, 2] == 2
    assert out["tsul_m"][0, 0, 12] == 0 and out["tsul_m"][0, 0, 14] == 1      # ambiguous non-tissue left out
    assert out["cwm"][0, 0, 9] == 1 and out["cwm_m"][0, 0, 9] == 1 and out["cwm_m"][0, 4, 4] == 0
    assert out["depth_m"][0, 0, 3] == 1 and float(out["depth"][0, 0, 3]) == pytest.approx(0.2, abs=1e-3)
    assert not out["depth_m"][:, :, 8:].any()
    none = TT.region_targets(ctx, band, dep, tissue, present, regions_ok=False)
    assert not none["cwm_m"].any() and not none["depth_m"].any() and none["tsul_m"].any()
    assert TT.depth_band([0.0, 0.19, 0.2, 0.5, 0.99]).tolist() == [0, 0, 1, 2, 4]


def make_context_store(rows, d, sp=200.0):
    """Synthetic context maps for the acquisitions of ``rows``: a grid covering their views, cortex on the low-x 90 %
    (depth rising with x), white matter on the rest."""
    import json

    from hwseg.train import context as X
    from hwseg.train import targets as T
    d.mkdir(parents=True, exist_ok=True)
    idx = {"version": X.CONTEXT_VERSION, "params": X.CONTEXT_DEFAULTS, "acquisitions": {}}
    by = {}
    for r in rows:
        by.setdefault(T.acq_key(r), []).append(r)
    for key, rs in by.items():
        lo = np.min([[float(r[f"origin_{a}_um"]) for a in "zyx"] for r in rs], 0) - sp
        hi = np.max([[float(r[f"origin_{a}_um"]) + 128 * float(r[f"voxel_{a}_um"]) for a in "zyx"] for r in rs], 0)
        shape = tuple(int(n) for n in np.ceil((hi - lo) / sp) + 2)
        labels = np.full(shape, X.WM, np.uint8)
        half = int(shape[2] * 0.9)
        labels[:, :, :half] = X.CORTEX
        depth = np.full(shape, np.nan, np.float32)
        depth[:, :, :half] = np.linspace(0, 1, half)[None, None, :]
        f = X.file_name(key)
        X.save(d / f, labels, depth, np.ones(shape, np.float32),
               {"tr": lo.tolist(), "spacing_um": [sp] * 3, "stats": {"regions": True}})
        idx["acquisitions"][key] = {"file": f, "stats": {"regions": True}}
    (d / "index.json").write_text(json.dumps(idx))
    return d


def test_train_with_all_task_heads_end_to_end(lbank, tmp_path):
    import json

    from hwseg import snapshot as S
    from hwseg.train import datasets as D
    from hwseg.train.loop import train
    ctx = make_context_store(S.read_manifest_csv_gz(lbank / "manifest.csv.gz"), tmp_path / "ctx")
    heads = ["tissue", "vessels", "tissue_sulci", "cortex_wm", "depth"]
    cfg = lcfg(lbank, tmp_path, f"model.heads={heads}", f"data.dense={heads}", f"data.context_dir={ctx}",
               "train.max_eval_rows=4", "data.eval_splits=[heldout_slab]", "data.levels=[2, 3]", "train.steps=4")
    ds = D.build(cfg, "train")
    it = ds[3]
    for k in ("tsul", "tsul_w", "cwm", "cwm_w", "dep", "dep_w"):
        assert it[k].shape == (8, 32, 32)
    assert set(np.unique(it["tsul"])) <= {0, 1, 2} and 0 <= it["dep"].min() and it["dep"].max() <= 1
    fine = [j for j, r in enumerate(ds.rows) if r["level"] == "2" and r["tissue"] == "cortex"][0]
    arrays, weights = ds.view_targets(fine)
    assert weights["w_tsul"] == weights["w_cwm"] == weights["w_dep"] == pytest.approx(0.1)
    assert train(cfg, log=lambda *a: None) == 0
    rdir = C.run_dir(cfg)
    mix = json.loads((rdir / "run.json").read_text())["label_mix"]
    assert mix["depth"]["tool"].startswith("hwseg.train.context.context_maps") and "index_sha256" in mix["depth"]["params"]
    log = [json.loads(line) for line in (rdir / "metrics.jsonl").read_text().splitlines()]
    assert all(np.isfinite(r[f"loss_{h}"]) for r in log for h in ("tissue_sulci", "cortex_wm", "depth"))
    ra = json.loads((rdir / "eval.json").read_text())["splits"]["heldout_slab"]["tasks"]["rule_agreement"]
    assert {"tissue_sulci/tissue", "cortex_wm/wm", "depth"} <= set(ra)
    assert all("mae" in v for v in ra["depth"]["per_level"].values())


# ------------------------------------------------------------------ split hygiene and run code (review of PR #60)

def _script(name):
    import importlib.util
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_train_check_reads_train_acquisitions_only_and_finds_the_extent_gap():
    tc = _script("slab_context_train_check")
    index = {"acquisitions": {"a|YO|1|t": {"split": "train"}, "b|NN|2|t": {"split": "heldout_slab"},
                              "c|LEC|3|t": {"split": "heldout_subject"}, "d|YO|4|t": {"split": "train"}}}
    assert tc.train_keys(index) == ["a|YO|1|t", "d|YO|4|t"]
    thr, lo, hi = tc.gap_threshold([6.1, 6.4, 19.0, 25.0, 65.2])
    assert (lo, hi) == (6.4, 19.0) and lo < thr < hi and thr == pytest.approx((6.4 * 19.0) ** 0.5)
    with pytest.raises(ValueError):
        tc.gap_threshold([10.0])


def test_run_code_rebuilds_a_commit_that_was_rebased_away(tmp_path, monkeypatch):
    import json
    import shutil
    import subprocess
    if not shutil.which("git"):
        pytest.skip("git not available")
    rc = _script("run_code")
    for k, v in (("GIT_AUTHOR_NAME", "t"), ("GIT_AUTHOR_EMAIL", "t@example.org"), ("GIT_COMMITTER_NAME", "t"),
                 ("GIT_COMMITTER_EMAIL", "t@example.org")):
        monkeypatch.setenv(k, v)
    repo = tmp_path / "repo"
    (repo / "src").mkdir(parents=True)
    (repo / "train").mkdir()
    (repo / "docs").mkdir()

    def g(*a):
        return subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()
    g("init", "-q", "-b", "main")
    (repo / "src" / "a.py").write_text("x = 1\n")
    (repo / "src" / "gone.py").write_text("old\n")
    (repo / "train" / "c.yaml").write_text("steps: 3\n")
    g("add", "-A")
    g("commit", "-q", "-m", "base")
    base = g("rev-parse", "HEAD")
    g("checkout", "-q", "-b", "work")
    (repo / "src" / "a.py").write_text("x = 2\n")
    (repo / "src" / "gone.py").unlink()
    (repo / "scripts").mkdir()
    (repo / "scripts" / "s.py").write_bytes(b"\x00\x01binary\n")
    g("add", "-A")
    g("commit", "-q", "-m", "run")
    run = g("rev-parse", "HEAD")
    rec = repo / "docs" / "rec"
    rec.mkdir()
    info = rc.make(rec, run, base, cwd=repo)
    assert info["run_commit"] == run and info["trees"]["src"] == g("rev-parse", f"{run}:src")
    g("checkout", "-q", "main")
    g("branch", "-q", "-D", "work")                      # the run commit is no longer on any branch
    g("reflog", "expire", "--expire=now", "--all")
    g("gc", "-q", "--prune=now")
    with pytest.raises(subprocess.CalledProcessError):
        g("cat-file", "-e", run)
    assert rc.check(rec, cwd=repo) == []
    bad = json.loads((rec / "CODE.json").read_text())
    bad["trees"]["train"] = "0" * 40
    (rec / "CODE.json").write_text(json.dumps(bad))
    assert rc.check(rec, cwd=repo) == ["train"]
    (rec / "code.patch").write_bytes((rec / "code.patch").read_bytes() + b"\n")
    assert rc.check(rec, cwd=repo) == ["code.patch (sha256 differs from CODE.json)"]


def test_ci_rebuilds_every_recorded_run_from_full_history():
    """The pytest job checks out a shallow clone, so the full check of the records above skips there. A separate CI
    job (review of PR #60) checks out the whole history and runs scripts/run_code.py check on every record with a
    CODE.json: the task-head runs and the SSL runs."""
    import yaml
    job = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]["run-code"]
    co = [st for st in job["steps"] if str(st.get("uses", "")).startswith("actions/checkout@")]
    assert len(co) == 1 and co[0]["with"]["fetch-depth"] == 0 and co[0]["with"]["persist-credentials"] is False
    (run,) = [st["run"] for st in job["steps"] if "run" in st]
    assert "docs/models/runs/*/CODE.json" in run and "scripts/run_code.py check" in run
    assert {"unet3d-tasks-a100", "unet3d-tasks-rtx-12k", "ssl-mae-v1"} <= {
        p.parent.name for p in (ROOT / "docs/models/runs").glob("*/CODE.json")}


@pytest.mark.parametrize("run", ["unet3d-tasks-a100", "unet3d-tasks-rtx-12k"])
def test_recorded_runs_carry_their_code(run):
    """The two recorded runs' commits were rebased away: their code is a commit on main plus code.patch, checked by
    tree ids (scripts/run_code.py check) when the clone has that commit."""
    import hashlib
    import json
    import subprocess
    rec = ROOT / "docs/models/runs" / run
    info = json.loads((rec / "CODE.json").read_text())
    assert info["run_commit"] == json.loads((rec / "run.json").read_text())["git_commit"]
    assert hashlib.sha256((rec / "code.patch").read_bytes()).hexdigest() == info["patch_sha256"]
    have = subprocess.run(["git", "cat-file", "-e", f"{info['base']}^{{commit}}"], cwd=ROOT, capture_output=True)
    if have.returncode != 0:
        pytest.skip(f"base commit {info['base'][:12]} not in this clone (shallow)")
    assert _script("run_code").check(rec, cwd=ROOT) == []
