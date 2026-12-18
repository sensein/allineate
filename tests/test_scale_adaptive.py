"""Scale-adaptive candidates (issue #13): model.arch multilevel (candidate (a): C2 + FiLM + a context U-Net on the
level L+2 view) and transformer (candidate (b): hybrid hierarchical 3-D transformer). Model shapes, sizes against the
design, FiLM, the context branch and its ablation, gradients, configs and hashes, the dataset's context view, a CPU
smoke training of each candidate and their ONNX export. CPU only, small widths except where the design's sizes are
checked (meta tensors, no compute)."""
import importlib.util
import json
import pathlib

import numpy as np
import pytest

from hwseg.train import config as C

torch = pytest.importorskip("torch")
MD = pytest.importorskip("hwseg.train.model")

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("test_unet_helpers", ROOT / "tests" / "test_unet.py")
TU = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(TU)
ybank = TU.ybank                                     # the toy bank of the U-Net tests (real rows, synthetic views)

DESIGN = {  # docs/models/SCALE-ADAPTIVE-PROPOSAL.md, section 6: parameters and GFLOPs at 16 x 128^2 and 16 x 256^2
    "unet": (5.55e6, 33, 132), "multilevel": (5.90e6, 42, 167), "multilevel16": (6.92e6, 67, 270),
    "transformer": (5.61e6, 34, 146)}
# log2 voxel sizes (z, y, x) of the bank's 4x levels 0, 2, 4, 6 (DANDI 000108)
LEVEL_SPACING = {lv: np.log2(np.array([2.444, 3.456, 2.444]) * 2 ** lv).astype(np.float32) for lv in (0, 2, 4, 6)}


def small(arch, **kw):
    a = {"n_classes": 7, "width": 4, "depth": 4, "max_width": 16, "spacing_input": True, "patch": (16, 64, 64),
         "arch": arch}
    if arch == "multilevel":
        a["context"] = {"width": 4}
    if arch == "transformer":
        a["transformer"] = {"heads": [1, 2, 2]}
    a.update(kw)
    return MD.unet3d(**a).eval()


def inputs(net, size, batch=2, levels=(0, 4), seed=0):
    g = torch.Generator().manual_seed(seed)
    x = torch.randn(batch, 1, *size, generator=g)
    sp = torch.from_numpy(np.stack([LEVEL_SPACING[levels[i % len(levels)]] for i in range(batch)]))
    kw = {}
    if isinstance(net, MD.MultiLevelUNet3D):
        kw = {"context": torch.randn(batch, 1, *size, generator=g), "present": torch.ones(batch, 1)}
    return x, sp, kw


def randomize(mods, std=0.3, seed=1):
    g = torch.Generator().manual_seed(seed)
    with torch.no_grad():
        for m in mods:
            for p in m.parameters():
                p.copy_(torch.randn(p.shape, generator=g) * std)


def maxdiff(a, b):
    return max((a[k] - b[k]).abs().max().item() for k in a)


# ------------------------------------------------------------------------------------------------------ models


@pytest.mark.parametrize("arch", ["multilevel", "transformer"])
def test_shapes_and_dtypes_for_levels_and_tile_sizes(arch):
    torch.manual_seed(0)
    net = small(arch)
    assert isinstance(net, MD.UNet3D) and net.strides == [(2, 2, 2), (2, 2, 2), (1, 2, 2)]
    mz, my, mx = net.multiple
    assert net.multiple == ((8, 8, 8) if arch == "multilevel" else (4, 8, 8))
    for size in ((16, 64, 64), (2 * mz, 2 * my, 3 * mx), (16, 32, 96)):
        for levels in ((0, 2), (4, 6)):
            x, sp, kw = inputs(net, size, levels=levels)
            with torch.no_grad():
                out = net(x, sp, **kw)
            assert set(out) == {"cls", "tissue", "nuclei"}
            assert out["cls"].shape == (2, 7) and out["tissue"].shape == (2, 2, *size) == out["nuclei"].shape
            assert all(v.dtype == torch.float32 and torch.isfinite(v).all() for v in out.values())
    x, sp, kw = inputs(net, (16, 64, 64))
    with torch.no_grad(), torch.autocast("cpu", dtype=torch.bfloat16):        # as training runs (bf16 autocast)
        out = net(x, sp, **kw)
    assert all(torch.isfinite(v.float()).all() for v in out.values()) and out["tissue"].dtype == torch.bfloat16
    with pytest.raises(ValueError, match="spacing"):
        net(x, None, **kw)


def test_unet_arch_is_the_unchanged_baseline():
    """model.arch: unet builds #12's UNet3D: same class, state-dict keys and initialization as calling it directly."""
    torch.manual_seed(0)
    a = MD.unet3d(width=4, depth=4, max_width=16, patch=(16, 64, 64))
    torch.manual_seed(0)
    b = MD.UNet3D(width=4, depth=4, max_width=16, patch=(16, 64, 64))
    assert type(a) is MD.UNet3D and list(a.state_dict()) == list(b.state_dict())
    for k, v in a.state_dict().items():
        torch.testing.assert_close(v, b.state_dict()[k])
    with pytest.raises(ValueError, match="arch"):
        MD.unet3d(arch="vit")


@pytest.mark.parametrize("arch,key", [("unet", "unet"), ("multilevel", "multilevel"), ("multilevel", "multilevel16"),
                                      ("transformer", "transformer")])
def test_parameters_and_flops_match_the_design(arch, key):
    """Full-size networks at the design's 16 x 128 x 128 crop: parameters within 5 % and FLOPs (torch.utils.flop_counter
    on meta tensors, the design's method) within 5 % of its table."""
    kw = {"context": {"width": 16}} if key == "multilevel16" else {}
    net = MD.unet3d(arch=arch, spacing_input=arch != "unet", patch=(16, 128, 128), **kw)
    n, g128, g256 = DESIGN[key]
    assert MD.n_params(net) == pytest.approx(n, rel=0.05)
    assert MD.flops(net, (16, 128, 128)) / 1e9 == pytest.approx(g128, rel=0.05)
    assert MD.flops(net, (16, 256, 256)) / 1e9 == pytest.approx(g256, rel=0.05)


@pytest.mark.parametrize("arch", ["multilevel", "transformer"])
def test_film_conditions_on_the_voxel_size(arch):
    """FiLM is zero-initialized (identity: the voxel size does not change the dense heads yet; the cls head appends it
    to its pooled features, as C2's does); with trained-like weights, the same input at level 0 and level 4 voxel
    sizes gives different dense outputs."""
    torch.manual_seed(0)
    net = small(arch)
    x, _, kw = inputs(net, (16, 64, 64), batch=1)
    s0, s4 = (torch.from_numpy(LEVEL_SPACING[lv])[None] for lv in (0, 4))

    def dense(sp):
        return {k: v for k, v in net(x, sp, **kw).items() if k != "cls"}
    with torch.no_grad():
        assert maxdiff(dense(s0), dense(s4)) == 0.0
    films = list(net.film) + (list(net.ctx.film) if arch == "multilevel" else [])
    assert len(films) == len(net.widths) + (len(net.ctx.widths) if arch == "multilevel" else 0)
    for f in films:
        with torch.no_grad():
            f.lin.weight.normal_(0, 0.1)
    with torch.no_grad():
        assert maxdiff(dense(s0), dense(s4)) > 1e-3
    built = small(arch, spacing_input=False)                               # "(a) without FiLM": no FiLM anywhere
    assert built.film is None and (arch != "multilevel" or built.ctx.film is None)


def test_context_film_sees_the_coarser_voxel_size():
    net = small("multilevel")
    seen = []
    net.ctx.film[0].register_forward_hook(lambda m, a, o: seen.append(a[1].clone()))
    x, sp, kw = inputs(net, (16, 64, 64))
    with torch.no_grad():
        net(x, sp, **kw)
    torch.testing.assert_close(seen[0], sp + 2.0)                         # L + 2: every axis 4x coarser


def test_context_branch_is_used_and_present_zero_removes_it():
    torch.manual_seed(0)
    net = small("multilevel")
    assert net.fuse_at == 2 and net.offset == 2
    x, sp, kw = inputs(net, (16, 64, 64))
    with torch.no_grad():
        off = net(x, sp)                                                   # no context: branch skipped
        assert maxdiff(net(x, sp, **kw), off) == 0.0                       # zero-initialized fuse: starts as C2 + FiLM
        randomize([net.fuse])
        on = net(x, sp, **kw)
        other = net(x, sp, context=torch.randn_like(kw["context"]), present=kw["present"])
        gone = net(x, sp, context=kw["context"], present=torch.zeros(2, 1))
        mixed = net(x, sp, context=kw["context"], present=torch.tensor([[1.0], [0.0]]))
    assert maxdiff(on, off) > 1e-2 and maxdiff(on, other) > 1e-2           # the context reaches every head
    assert maxdiff(gone, off) == 0.0                                       # present = 0: the ablation, same weights
    for k in off:                                                          # per sample
        assert (mixed[k][0] - on[k][0]).abs().max() == 0 and (mixed[k][1] - off[k][1]).abs().max() == 0


def test_context_on_off_check_has_a_positive_control():
    """The context on/off comparison planned for the evaluation adapter (#125) needs a positive control: with the
    zero-initialized projection (``fuse``) the branch adds nothing even when it is wired correctly, so equal outputs
    alone prove nothing. Eval mode, one main crop and one voxel size throughout; only the context changes."""
    torch.manual_seed(0)
    net = small("multilevel")
    assert not net.training
    x, sp, kw = inputs(net, (16, 64, 64))
    ctx, ctx2 = kw["context"], torch.randn_like(kw["context"])
    one, zero = torch.ones(2, 1), torch.zeros(2, 1)

    def run(c=None, p=None):
        with torch.no_grad():
            return net(x, sp) if c is None else net(x, sp, context=c, present=p)

    # 1. at initialization: context on and off give the same output (zero projection)
    off = run()
    assert maxdiff(run(ctx, one), off) == 0.0 and maxdiff(run(ctx2, one), off) == 0.0
    # 2. a controlled nonzero projection (the identity: context map i is added to encoder channel i) and a nonzero
    # context signal at the fusion stage: turning the context on changes every head, and so does changing only its
    # data. Unchanged outputs are bit-identical here, so 1e-4 is far above rounding; the dense heads move by > 1e-2
    assert net.fuse.in_channels == net.fuse.out_channels == 16
    with torch.no_grad():
        net.fuse.weight.copy_(torch.eye(16)[:, :, None, None, None])
        net.fuse.bias.zero_()
        signal = net.fuse(net.context_features(ctx, sp))
    assert signal.abs().mean().item() > 1e-2
    on, other = run(ctx, one), run(ctx2, one)
    assert maxdiff(run(), off) == 0.0                                  # the projection alone leaves "off" unchanged
    for k in off:
        floor = 1e-4 if k == "cls" else 1e-2                           # cls pools the whole tile
        assert (on[k] - off[k]).abs().max().item() > floor, k
        assert (other[k] - on[k]).abs().max().item() > floor, k
    # 3. present = 0: changing only the context data has no effect, and the output is the context-free one
    gone = run(ctx, zero)
    assert maxdiff(gone, off) == 0.0 and maxdiff(run(ctx2, zero), gone) == 0.0
    assert maxdiff(run(torch.zeros_like(ctx), zero), gone) == 0.0
    # the control discriminates: with the branch disconnected (no encoder stage receives it) the same nonzero
    # projection leaves "on" equal to "off", which step 2 would report
    net.fuse_at = len(net.enc)
    assert maxdiff(run(ctx, one), off) == 0.0


def test_multilevel_warm_starts_from_a_c2_checkpoint():
    """A C2 (+ FiLM) checkpoint loads into candidate (a) by name; only the context branch is new, and the network then
    computes C2 exactly, with or without a context."""
    torch.manual_seed(0)
    c2 = small("unet")
    randomize(list(c2.film), std=0.05)
    a = small("multilevel")
    missing, unexpected = a.load_state_dict(c2.state_dict(), strict=False)
    assert not unexpected and missing and all(k.startswith(("ctx.", "fuse.")) for k in missing)
    x, sp, kw = inputs(a, (16, 64, 64))
    with torch.no_grad():
        ref = c2(x, sp)
        assert maxdiff(a(x, sp), ref) == 0.0 and maxdiff(a(x, sp, **kw), ref) == 0.0


def test_multilevel_needs_an_encoder_stage_on_the_context_grid():
    with pytest.raises(ValueError, match="context grid"):
        small("multilevel", patch=(8, 32, 32), depth=3)                    # z pooled once: no stage at stride 4
    with pytest.raises(ValueError, match="unknown"):
        small("multilevel", context={"widht": 4})
    with pytest.raises(ValueError, match="divisible"):
        small("transformer", transformer={"heads": [3, 2, 2]})
    with pytest.raises(ValueError, match="encoder stages"):
        small("transformer", transformer={"blocks": [1] * 4, "heads": [1] * 4, "reduction": [[1, 1, 1]] * 4})


def _toy_step(net, x, sp, kw, y):
    out = net(x, sp, **kw)
    t = torch.nn.functional.cross_entropy(out["tissue"], y)
    n = torch.nn.functional.binary_cross_entropy_with_logits(out["nuclei"], y[:, None].float().expand_as(out["nuclei"]))
    return t + n + torch.nn.functional.cross_entropy(out["cls"], y[:, 0, 0, 0].clamp(max=6))


@pytest.mark.parametrize("arch", ["multilevel", "transformer"])
def test_gradients_reach_every_parameter(arch):
    """Every parameter, every head. Candidate (a)'s zero-initialized fusion blocks the context's gradient at the start
    (by design), so it takes one optimizer step first."""
    torch.manual_seed(0)
    net = small(arch).train()
    x, sp, kw = inputs(net, (16, 64, 64))
    y = (x[:, 0] > 0.3).long()
    opt = torch.optim.Adam(net.parameters(), lr=1e-2)
    for _ in range(2 if arch == "multilevel" else 1):
        opt.zero_grad()
        _toy_step(net, x, sp, kw, y).backward()
        opt.step()
    dead = [n for n, p in net.named_parameters() if p.grad is None or p.grad.abs().sum() == 0]
    assert not dead, dead


def test_multilevel_learns_from_the_context_alone():
    """A toy task only the context can solve: the main input is noise, and the target is the left or the right half of
    the patch, whichever half of the patch's footprint in the context is the bright one. (A spatial target: instance
    norm removes per-sample constants.) With the context the loss falls far below chance; with present = 0 (the
    ablation, same weights and data) it stays at chance."""
    def run(present):
        torch.manual_seed(0)
        net = small("multilevel").train()
        opt = torch.optim.Adam(net.parameters(), lr=1e-2)
        g = torch.Generator().manual_seed(3)
        losses = []
        for _ in range(40):
            s = (2 * torch.randint(0, 2, (8,), generator=g) - 1).float()[:, None, None, None, None]
            x = torch.randn(8, 1, 8, 16, 16, generator=g)
            c = torch.randn(8, 1, 8, 16, 16, generator=g)
            c[:, :, 3:5, 6:10, 6:8] += 3.0 * s                              # the footprint is [3:5, 6:10, 6:10]
            c[:, :, 3:5, 6:10, 8:10] -= 3.0 * s
            left = (torch.arange(16) < 8)[None, None, None, :]
            y = torch.where(s[:, 0] > 0, left, ~left).expand(8, 8, 16, 16).long()
            out = net(x, torch.zeros(8, 3), context=c, present=torch.full((8, 1), float(present)))
            loss = torch.nn.functional.cross_entropy(out["tissue"], y)
            opt.zero_grad()
            loss.backward()
            opt.step()
            losses.append(loss.item())
        return float(np.mean(losses[-5:]))
    with_ctx, without = run(1), run(0)
    print("context-only toy task, last-5 mean loss with / without context:", with_ctx, without)
    assert with_ctx < 0.35 and without > 0.6, (with_ctx, without)          # chance: ln 2 = 0.69


def test_transformer_learns_a_dense_toy_task():
    torch.manual_seed(0)
    net = small("transformer", spacing_input=False, heads=("tissue",)).train()
    opt = torch.optim.Adam(net.parameters(), lr=1e-2)
    x = torch.randn(4, 1, 8, 32, 32, generator=torch.Generator().manual_seed(1))
    y = (x[:, 0] > 0.5).long()
    losses = []
    for _ in range(30):
        loss = torch.nn.functional.cross_entropy(net(x)["tissue"], y)
        opt.zero_grad()
        loss.backward()
        opt.step()
        losses.append(loss.item())
    assert losses[-1] < 0.5 * losses[0]


def test_candidates_avoid_webgpu_rejected_modules():
    """No grouped 3-D convolution anywhere (onnxruntime-web 1.31.1's WebGPU provider fails on it; Mix-FFN's depthwise
    convolution is 2-D, per plane, which it runs), and the export's rewrite (needed only for 1.29.0, which rejected
    3-D ConvTranspose) leaves no 3-D ConvTranspose while computing the same function."""
    from hwseg.train import export as E
    for arch in ("multilevel", "transformer"):
        torch.manual_seed(0)
        net = small(arch)
        if arch == "multilevel":
            randomize([net.fuse])
        assert not [m for m in net.modules() if isinstance(m, torch.nn.Conv3d) and m.groups > 1]
        dw = [m for m in net.modules() if isinstance(m, torch.nn.Conv2d)]
        assert (len(dw) == 6 and all(m.groups == m.in_channels for m in dw)) if arch == "transformer" else not dw
        g = E.webgpu_graph(net)
        assert not any(isinstance(m, torch.nn.ConvTranspose3d) for m in g.modules())
        x, sp, kw = inputs(net, (16, 64, 64))
        with torch.no_grad():
            a, b = net(x, sp, **kw), g(x, sp, **kw)
        for k in a:
            torch.testing.assert_close(a[k], b[k], rtol=1e-4, atol=1e-5)


# ------------------------------------------------------------------------------------------------------ config


def test_new_keys_keep_existing_hashes_and_enter_only_when_set(monkeypatch):
    """model.arch / context / transformer at their defaults leave the hash out (every existing config keeps its run
    directory; test_unet pins those hashes); any other value enters it."""
    monkeypatch.setenv("HWSEG_WORK", "/x")
    base = C.load_config(ROOT / "train" / "configs" / "unet_baseline.yaml")
    h = C.config_hash(base)
    assert h == "e11b00df5e04b132a048550affcb41f02ecd9056c2b269dba4227ca6126b71c8"
    same = C.load_config(ROOT / "train" / "configs" / "unet_baseline.yaml",
                         ["model.arch=unet", "model.context.width=8", "model.transformer.mlp_ratio=4"])
    assert C.config_hash(same) == h and "arch" not in C.hashed_view(same)["model"]
    hs = {C.config_hash(C.load_config(ROOT / "train" / "configs" / "unet_baseline.yaml", [f"model.arch={a}"]))
          for a in ("multilevel", "transformer")}
    assert len(hs) == 2 and h not in hs
    ml = C.load_config(ROOT / "train" / "configs" / "unet_baseline.yaml", ["model.arch=multilevel"])
    wide = C.load_config(ROOT / "train" / "configs" / "unet_baseline.yaml", ["model.arch=multilevel",
                                                                              "model.context.width=16"])
    assert C.config_hash(wide) != C.config_hash(ml)


def test_recorded_runs_keep_their_config_hashes(monkeypatch):
    """Every run recorded in docs/models/runs (configs written before model.arch existed) still resolves to the
    config hash in its run.json, so its run directory and checkpoints keep their identity. #14's fine-tunes that load
    a pretrained body predate config.init_identity: their hash is the earlier rule's, which recorded_hash accepts.
    #14's stopped first MAE run predates ssl.norm_target (default true) and ran with an unstandardized target."""
    import yaml
    ran_with = {"ssl-mae-v1": ["ssl.norm_target=false"]}
    monkeypatch.setenv("HWSEG_WORK", "/x")
    monkeypatch.setenv("REPO", str(ROOT))
    runs = sorted((ROOT / "docs" / "models" / "runs").glob("*/config.yaml"))
    assert len(runs) >= 10
    for p in runs:
        cfg = C.load_config(None, [yaml.safe_load(p.read_text()), *ran_with.get(p.parent.name, [])])
        assert cfg["model"].get("arch", "unet") == "unet"
        rec = json.loads((p.parent / "run.json").read_text())["config_hash"]
        if cfg["init"]["checkpoint"]:
            assert C.config_hash(cfg, init_rule="loaded") == rec != C.config_hash(cfg), p.parent.name
        else:
            assert C.config_hash(cfg) == rec == C.config_hash(cfg, init_rule="loaded"), p.parent.name
        assert C.recorded_hash(cfg, rec) == rec
    v1 = yaml.safe_load((ROOT / "docs" / "models" / "runs" / "ssl-mae-v1" / "config.yaml").read_text())
    assert "norm_target" not in v1["ssl"] and C.config_hash(C.load_config(None, [v1])) != json.loads(
        (ROOT / "docs" / "models" / "runs" / "ssl-mae-v1" / "run.json").read_text())["config_hash"]


def test_arch_validation():
    def load(*o):
        return C.load_config(None, ["model.name=unet3d", "data.dense=[tissue, nuclei]", *o])
    assert load("model.arch=multilevel")["model"]["context"] == C.ARCH_DEFAULTS["context"]
    for bad, msg in ((["model.arch=vit"], "model.arch"),
                     (["model.context.width=16"], "only by model.arch=multilevel"),
                     (["model.arch=multilevel", "model.transformer.heads=[1, 1, 1]"], "only by model.arch=transformer"),
                     (["model.arch=multilevel", "model.context.widht=4"], "unknown config key"),
                     (["model.arch=multilevel", "model.context.dropout=1.0"], "dropout"),
                     (["model.arch=multilevel", "model.context.strides=[[2, 2]]"], "strides"),
                     (["model.arch=transformer", "model.transformer.heads=[2, 4]"], "one entry per stage"),
                     (["model.arch=transformer", "model.transformer.heads=[3, 4, 8]"], "divisible"),
                     (["model.arch=transformer", "model.depth=3"], "depth")):
        with pytest.raises(C.ConfigError, match=msg):
            load(*bad)
    with pytest.raises(C.ConfigError, match="data.kind=bank"):
        C.load_config(None, ["model.name=unet3d", "model.arch=multilevel", "model.heads=[cls]", "data.kind=zarr",
                             "data.task=none"])


def test_candidates_with_main_kernel_z_and_use_cases():
    """model.kernel_z (the 2-D U-Net of #157) passes through the unet3d factory for C2 and is refused for the 3-D
    candidates; candidate (a) is refused with data.case (#155), whose recipes remove planes the coarser view holds."""
    def load(*o):
        return C.load_config(None, ["model.name=unet3d", "data.dense=[tissue, nuclei]", *o])
    two_d = load("model.kernel_z=1", "model.depth=4", "model.strides=[[1, 2, 2], [1, 2, 2], [1, 2, 2]]")
    net = MD.build(two_d, 7)
    assert type(net) is MD.UNet3D and net.kernel_z == 1
    assert {m.kernel_size[0] for m in net.modules() if isinstance(m, torch.nn.Conv3d) and m.kernel_size[1] == 3} == {1}
    for arch in ("multilevel", "transformer"):
        with pytest.raises(C.ConfigError, match="kernel_z"):
            load(f"model.arch={arch}", "model.kernel_z=1")
        with pytest.raises(ValueError, match="kernel_z"):
            small(arch, kernel_z=1)
    with pytest.raises(C.ConfigError, match="data.case"):
        load("model.arch=multilevel", "data.case=plane2d")
    assert load("model.arch=transformer", "data.case=plane2d")["data"]["case"] == "plane2d"
    assert C.config_hash(load()) == C.config_hash(load("model.kernel_z=3", "model.arch=unet"))


@pytest.mark.parametrize("name,arch,key", [("unet_multilevel", "multilevel", "multilevel"),
                                           ("unet_transformer", "transformer", "transformer")])
def test_candidate_configs_build_the_design(monkeypatch, name, arch, key):
    """The example configs (not trained yet) differ from the baseline recipe only where the design says: arch, FiLM,
    the 16 x 128 x 128 crop and the run name."""
    monkeypatch.setenv("HWSEG_WORK", "/x")
    path = ROOT / "train" / "configs" / f"{name}.yaml"
    assert path.read_text().startswith("# NOT YET TRAINED.")
    cfg = C.load_config(path)
    assert cfg["model"]["arch"] == arch and cfg["model"]["spacing_input"] is True
    assert cfg["data"]["patch"] == [16, 128, 128] and cfg["data"]["dense"] == ["tissue", "nuclei"]
    net = MD.build(cfg, 7)
    assert MD.n_params(net) == pytest.approx(DESIGN[key][0], rel=0.05)
    base = C.load_config(ROOT / "train" / "configs" / "unet_baseline.yaml")
    ha, hb = C.hashed_view(cfg), C.hashed_view(base)
    assert ha["augment"] == hb["augment"] and ha["loss"] == hb["loss"] and ha["optim"] == hb["optim"]
    assert {k: v for k, v in ha["data"].items() if k != "patch"} == {k: v for k, v in hb["data"].items() if k != "patch"}


# ------------------------------------------------------------------------------------------------------ dataset


def _blockmean(v, f):
    z, y, x = (n // f for n in v.shape)
    return v[:z * f, :y * f, :x * f].reshape(z, f, y, f, x, f).mean(axis=(1, 3, 5))


@pytest.fixture(scope="module")
def pyramid(tmp_path_factory):
    """One zoom stack built like an OME-Zarr pyramid (each level the 2x block mean of the one below) with 16 x 64 x 64
    windows centered on the same point; the level-3 window is clipped by the volume's edge (as the bank's coarse
    views at a slab edge) and level 4 is smaller than a window."""
    d = tmp_path_factory.mktemp("pyramid")
    rng = np.random.default_rng(0)
    levels = [rng.uniform(0.1, 1.0, (64, 256, 256)).astype(np.float32)]
    for _ in range(4):
        levels.append(_blockmean(levels[-1], 2))
    sp0, center, win = np.array([2.5, 3.6, 2.5]), np.array([32, 128, 128]), np.array([16, 64, 64])
    rows, arrs = [], {}
    for lv, vol in enumerate(levels):
        c = center // 2 ** lv
        lo = np.maximum(c - win // 2, 0)
        hi = np.minimum(c + win // 2, vol.shape)
        key = f"0000-cortex-0-L{lv}"
        arrs[key] = vol[lo[0]:hi[0], lo[1]:hi[1], lo[2]:hi[2]]            # float32: block means stay exact
        sp = sp0 * 2 ** lv
        rows.append({"view_id": key, "shard": "shards/shard-0000.npz", "array_key": key, "level": str(lv),
                     "tissue": "cortex", "center_index": "0", "subject": "s", "stain": "YO", "sample": "x",
                     "acquisition": "a", "p01": "0.0", "p99": "1.0",
                     **{f"voxel_{a}_um": str(v) for a, v in zip("zyx", sp)},
                     **{f"origin_{a}_um": str(o * v) for a, o, v in zip("zyx", lo, sp)}})
    (d / "shards").mkdir()
    np.savez(d / "shards" / "shard-0000.npz", **arrs)
    return d, rows, {r["level"]: np.asarray(arrs[r["array_key"]], np.float32) for r in rows}


def _views(pyr, patch, augment=(), dropout=0.0):
    from hwseg.train import datasets as D
    d, rows, _ = pyr
    return D.BankViews(rows, d, patch, augment, seed=0, verify=False, train=False, norm="view",
                       context={"offset": 2, "dropout": dropout})


def test_context_refuses_use_case_rows(pyramid):
    from hwseg.train import datasets as D
    d, rows, _ = pyramid
    with pytest.raises(ValueError, match="use-case rows"):
        D.BankViews([{**r, "case": "plane2d"} for r in rows], d, (16, 64, 64), seed=0, verify=False, train=False,
                    norm="view", context={"offset": 2, "dropout": 0.0})


def test_context_crop_is_the_patch_footprint_two_levels_up(pyramid):
    """For random training crops, with flips, the context's central quarter (per axis) is exactly the 4x block mean of
    the patch: the crop is snapped to the coarse grid, and flips move both. Missing or clipped coarse levels are zero
    outside the data, and present says whether the level exists."""
    from hwseg.train import datasets as D
    arrs = pyramid[2]
    ds = _views(pyramid, (16, 32, 32), [{"name": "flip", "p": 1.0}])
    j0 = [r["level"] for r in ds.rows].index("0")
    for i in range(12):
        it = ds.sample(j0, D.item_rng(0, i, "bank"), D.item_rng(0, i, "context"))
        assert it["context"].shape == (1, 16, 32, 32) and it["present"].tolist() == [1.0]
        np.testing.assert_allclose(it["context"][0, 6:10, 12:20, 12:20], _blockmean(it["x"][0], 4), atol=1e-5)
    full = _views(pyramid, (16, 64, 64))
    for lv, lvc in (("0", "2"), ("1", "3"), ("2", "4")):                   # whole windows; L3 clipped, L4 small
        j = [r["level"] for r in full.rows].index(lv)
        it = full.sample(j)
        np.testing.assert_allclose(it["context"][0, 6:10, 24:40, 24:40], _blockmean(arrs[lv], 4), atol=1e-5)
        c = it["context"][0]
        assert it["present"].tolist() == [1.0] and np.count_nonzero(c) == arrs[lvc].size   # zero outside the data
    for lv in ("3", "4"):                                                  # L5, L6 do not exist
        it = full.sample([r["level"] for r in full.rows].index(lv))
        assert it["present"].tolist() == [0.0] and not it["context"].any()


def test_context_dropout_and_draws_of_its_own(pyramid):
    from hwseg.train import datasets as D
    aug = [{"name": "flip", "p": 1.0}, {"name": "contrast", "p": 1.0, "scale": [0.5, 1.5], "shift": [-1.0, 1.0]}]
    ds = _views(pyramid, (16, 64, 64), aug, dropout=0.3)
    plain = D.BankViews(ds.rows, ds.cache.bank_dir, (16, 64, 64), aug, seed=0, verify=False, train=False, norm="view")
    j0 = [r["level"] for r in ds.rows].index("0")
    pres = []
    for i in range(200):
        it = ds.sample(j0, D.item_rng(0, i, "bank"), D.item_rng(0, i, "context"))
        ref = plain.sample(j0, D.item_rng(0, i, "bank"))
        np.testing.assert_array_equal(it["x"], ref["x"])                   # the patch's draws are unchanged
        pres.append(float(it["present"][0]))
        if pres[-1] == 0:
            assert not it["context"].any()
        again = ds.sample(j0, D.item_rng(0, i, "bank"), D.item_rng(0, i, "context"))
        np.testing.assert_array_equal(it["context"], again["context"])     # index-deterministic
    assert 0.2 < 1 - np.mean(pres) < 0.4                                   # dropout 0.3
    it = ds.sample(j0)                                                     # evaluation: never dropped, no augmentation
    assert it["present"][0] == 1.0
    full = _views(pyramid, (16, 64, 64)).sample(j0)
    np.testing.assert_array_equal(it["context"], full["context"])


def test_bank_items_and_batches_carry_the_context(ybank, tmp_path):
    from hwseg.train import datasets as D
    from hwseg.train.loop import model_inputs
    cfg = TU.ucfg(ybank, tmp_path, "model.arch=multilevel", "model.depth=4", "data.patch=[16, 64, 64]")
    ds = D.build(cfg, "train")
    assert ds.context == {"offset": 2, "dropout": 0.2}
    items = [ds[i] for i in range(16)]
    for it in items:
        assert it["context"].shape == (1, 16, 64, 64) and it["present"].dtype == np.float32
        lv = int(ds.rows[it["row"]]["level"])
        if lv >= 5:
            assert it["present"][0] == 0 and not it["context"].any()     # no level L + 2 in the bank
    assert any(it["present"][0] == 1 for it in items)
    b = D.collate(items[:4])
    assert b["context"].shape == (4, 1, 16, 64, 64) and b["present"].shape == (4, 1)
    assert set(model_inputs(b, torch.device("cpu"))) == {"context", "present"}
    plain = D.build(TU.ucfg(ybank, tmp_path, "model.depth=4", "data.patch=[16, 64, 64]"), "train")
    assert plain.context is None and "context" not in plain[0] and model_inputs(D.collate([plain[0]]), "cpu") == {}
    ev = D.build(cfg, "heldout_slab")
    assert ev[0]["context"].shape == (1, 16, 64, 64)


# ------------------------------------------------------------------------------------------------------ training


@pytest.mark.parametrize("arch", ["multilevel", "transformer"])
def test_smoke_training_lowers_the_loss_and_evaluates(ybank, tmp_path, arch):
    """30 CPU steps of each candidate on the toy bank: the logged loss falls (the total, and by more than 15 % the
    tissue and cls terms, which every view has: the nuclei term depends on whether a batch of 4 holds nuclei-valid
    views), and the end-of-run evaluation (with the context for candidate (a), per tile too) writes its dense and
    consistency sections."""
    from hwseg.train.loop import train
    over = ["model.context.width=4"] if arch == "multilevel" else ["model.transformer.heads=[1, 2, 2]"]
    cfg = TU.ucfg(ybank, tmp_path, f"model.arch={arch}", "model.depth=4", "model.spacing_input=true",
                  "data.patch=[16, 64, 64]", "train.steps=30", "train.log_every=10", "train.ckpt_every=30",
                  "optim.lr=0.005", "train.max_eval_rows=3", "data.eval_splits=[heldout_slab]", f"run.id={arch}", *over)
    assert train(cfg, log=lambda *a: None) == 0
    rdir = C.run_dir(cfg)
    log = [json.loads(line) for line in (rdir / "metrics.jsonl").read_text().splitlines()]
    assert [r["step"] for r in log] == [10, 20, 30] and log[-1]["loss"] < log[0]["loss"], log
    tc = [r["loss_tissue"] + r["loss_cls"] for r in log]
    assert tc[-1] < 0.85 * tc[0], log
    prov = json.loads((rdir / "run.json").read_text())
    assert prov["model_params"] == MD.n_params(MD.build(cfg, 7))
    e = json.loads((rdir / "eval.json").read_text())["splits"]["heldout_slab"]
    assert 0 <= e["dense"]["tissue"]["dice"] <= 1 and e["consistency"]["tile"]["n_tiles"] > 0
    assert e["consistency"]["scale"]["per_level_pair"] and "balanced_accuracy" in e


# ------------------------------------------------------------------------------------------------------ ONNX


@pytest.mark.parametrize("arch", ["multilevel", "transformer"])
def test_onnx_export_parity_and_webgpu_ops(tmp_path, arch):
    """export_run on a checkpoint of each candidate: one graph with dynamic shapes, fp32 and fp16 parity within the
    enforced tolerance on real views (and their coarser views for (a)), and only operators verified on onnxruntime-web
    1.31.1's WebGPU provider (``E.WEBGPU_OPS``; no grouped 3-D Conv)."""
    onnx = TU._onnx_module("onnx")
    TU._onnx_module("onnxruntime")
    TU._onnx_module("onnxscript")
    import yaml

    from hwseg.train import export as E
    torch.manual_seed(0)
    over = ["model.context.width=4"] if arch == "multilevel" else ["model.transformer.heads=[1, 2, 2]"]
    cfg = C.load_config(None, ["model.name=unet3d", f"model.arch={arch}", "model.width=4", "model.depth=4",
                               "model.max_width=16", "model.spacing_input=true", "data.dense=[tissue, nuclei]",
                               "data.patch=[16, 64, 64]", "data.norm=acquisition", *over])
    net = MD.build(cfg, 7)
    randomize(list(net.film), std=0.05)                                     # trained-like: FiLM and fusion not zero
    if arch == "multilevel":
        randomize([net.fuse], std=0.3)
    rdir = tmp_path / "run"
    (rdir / "checkpoints").mkdir(parents=True)
    (rdir / "config.yaml").write_text(yaml.safe_dump(cfg))
    torch.save({"step": 1, "model": net.state_dict()}, rdir / "checkpoints" / "ckpt-0000001.pt")
    rep = E.export_run(rdir, sizes=[(16, 64, 64), (8, 32, 48)])            # two shapes through one graph
    want_in = ["x", "context", "present", "spacing"] if arch == "multilevel" else ["x", "spacing"]
    assert rep["inputs"] == want_in and rep["parity_ok"] and rep["parity_tolerance"] == E.PARITY_TOLERANCE
    assert rep["outputs"] == ["tissue_prob", "nuclei_prob", "nuclei_dist", "cls_prob"]
    w = rep["webgpu"]
    assert w["ort_web"] == "1.31.1" and w["ok"] and w["unverified_ops"] == [] and set(w["ops"]) <= E.WEBGPU_OPS
    assert w["conv_transpose_nodes"] == 0 and w["grouped_conv3d_nodes"] == 0
    assert "ConvTranspose" not in w["ops"] and ("LayerNormalization" in w["ops"]) == (arch == "transformer")
    f32 = rep["files"]["unet3d.onnx"]["parity"]
    for size, outs in f32.items():
        assert outs["inputs"][:-1] == [f"0005-cortex-0-L{lv}" for lv in (0, 2, 4, 6)]
        for name, p in outs.items():
            if name != "inputs":
                assert p["max_abs_diff"] < 1e-4 and p["agreement_at_0.5"] == 1.0, (size, name, p)
    m = onnx.load(str(rdir / "onnx" / "unet3d.onnx"))
    onnx.checker.check_model(m)
    assert [i.name for i in m.graph.input] == want_in
    wg = E.webgpu_support(m)
    assert wg["ok"] and wg["conv_transpose_3d"] == 0 and wg["grouped_conv_3d"] == 0
    groups = [a.i for n in m.graph.node if n.op_type == "Conv" for a in n.attribute if a.name == "group" and a.i > 1]
    assert bool(groups) == (arch == "transformer")                         # Mix-FFN's depthwise convs, all 2-D
    meta = {p.key: p.value for p in m.metadata_props}
    assert meta["hwseg.arch"] == arch and meta["hwseg.inputs"] == ",".join(want_in)
    assert ("hwseg.context_offset" in meta) == (arch == "multilevel")
    f16 = onnx.load(str(rdir / "onnx" / "unet3d.fp16.onnx"))
    assert [i.name for i in f16.graph.input] == want_in


@pytest.mark.parametrize("arch", ["multilevel", "transformer"])
def test_export_without_the_rewrite_keeps_conv_transpose_and_passes_the_1_31_1_check(tmp_path, arch):
    """Without ``webgpu_graph`` the candidates keep 3-D ConvTranspose, which onnxruntime-web 1.31.1's WebGPU provider
    runs (1.29.0 rejected it), so the graph still passes ``webgpu_support``."""
    onnx = TU._onnx_module("onnx")
    TU._onnx_module("onnxscript")
    from hwseg.train import export as E
    torch.manual_seed(0)
    net = small(arch).eval()
    path = tmp_path / "raw.onnx"
    E.export_onnx(net, path)
    wg = E.webgpu_support(onnx.load(str(path)))
    n_up = sum(isinstance(m, torch.nn.ConvTranspose3d) for m in net.modules())
    assert n_up == (6 if arch == "multilevel" else 3) and wg["conv_transpose_3d"] == n_up and wg["ok"] and wg["unverified_ops"] == []


def test_webgpu_support_counts_grouped_3d_conv_conv_transpose_and_unverified_ops():
    """The operator check itself, on tiny graphs: grouped 3-D Conv and unverified operator types fail it, 3-D
    ConvTranspose is counted but passes (onnxruntime-web 1.31.1)."""
    TU._onnx_module("onnx")
    from onnx import TensorProto, helper, numpy_helper

    from hwseg.train import export as E

    def graph(op, w_shape, group=1):
        w = numpy_helper.from_array(np.zeros(w_shape, np.float32), "w")
        node = helper.make_node(op, ["x", "w"], ["y"], group=group) if "Conv" in op else \
            helper.make_node(op, ["x", "w"], ["y"])
        x = helper.make_tensor_value_info("x", TensorProto.FLOAT, None)
        y = helper.make_tensor_value_info("y", TensorProto.FLOAT, None)
        return helper.make_model(helper.make_graph([node], "g", [x], [y], [w]))
    ct3 = E.webgpu_support(graph("ConvTranspose", (4, 4, 2, 2, 2)))
    assert ct3["conv_transpose_3d"] == 1 and ct3["ok"] and ct3["ort_web"] == E.WEBGPU_ORT_WEB == "1.31.1"
    assert E.webgpu_support(graph("ConvTranspose", (4, 4, 2, 2)))["conv_transpose_3d"] == 0
    gc3 = E.webgpu_support(graph("Conv", (4, 1, 3, 3, 3), 4))
    assert gc3["grouped_conv_3d"] == 1 and not gc3["ok"]
    assert E.webgpu_support(graph("Conv", (4, 1, 3, 3), 4)) == {**gc3, "grouped_conv_3d": 0, "ok": True}
    assert E.webgpu_support(graph("Conv", (4, 4, 3, 3, 3)))["ok"]
    odd = E.webgpu_support(graph("Einsum", (4, 4)))
    assert odd["unverified_ops"] == ["Einsum"] and not odd["ok"]
