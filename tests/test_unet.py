"""3-D U-Net baseline (issue #12): model, pooling plan, config. CPU only, small widths, no data or GPU."""
import inspect
import pathlib

import numpy as np
import pytest

from hwseg.train import config as C

torch = pytest.importorskip("torch")
from hwseg.train import model as MD  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[1]


def small(**kw):
    a = dict(n_classes=7, width=4, depth=4, max_width=16, heads=("cls", "tissue", "nuclei"), patch=(16, 64, 64))
    a.update(kw)
    return MD.UNet3D(**a).eval()


# ------------------------------------------------------------------------------------------------------ model


def test_pool_plan_is_anisotropy_aware():
    # thin z: pooled twice (16 -> 4), y and x four times (64 -> 4); y's 1.44x larger voxel does not stop it
    assert MD.pool_plan((16, 64, 64), 4) == [[2, 2, 2], [2, 2, 2], [1, 2, 2], [1, 2, 2]]
    assert MD.pool_plan((16, 128, 128), 5) == [[2, 2, 2], [2, 2, 2], [1, 2, 2], [1, 2, 2], [1, 2, 2]]
    # a much coarser axis waits until the others catch up (nnU-Net's spacing rule)
    assert MD.pool_plan((32, 32, 32), 2, spacing=(10.0, 2.5, 2.5)) == [[1, 2, 2], [1, 2, 2]]
    assert MD.pool_plan((4, 4, 4), 3) == []                          # nothing can be halved: plan stops


def test_unet_heads_and_shapes():
    m = small()
    assert m.multiple == (4, 8, 8) and m.strides == [(2, 2, 2), (2, 2, 2), (1, 2, 2)]
    x, sp = torch.randn(2, 1, 16, 64, 64), torch.zeros(2, 3)
    out = m(x, sp)
    assert set(out) == {"cls", "tissue", "nuclei"}
    assert out["cls"].shape == (2, 7) and out["tissue"].shape == (2, 2, 16, 64, 64)
    assert out["nuclei"].shape == (2, 2, 16, 64, 64)
    # instance norm, leaky ReLU, strided conv down, transposed conv up
    kinds = {type(t).__name__ for t in m.modules()}
    assert {"InstanceNorm3d", "LeakyReLU", "ConvTranspose3d"} <= kinds and "BatchNorm3d" not in kinds


def test_unet_accepts_any_multiple_of_its_strides():
    m = small()
    for shape in ((8, 32, 48), (8, 16, 16), (20, 40, 24)):         # >= 2x multiple: instance norm needs > 1 voxel
        out = m(torch.randn(1, 1, *shape))
        assert out["tissue"].shape[2:] == shape and out["nuclei"].shape[2:] == shape


def test_unet_cls_only_has_no_decoder():
    m = small(heads=("cls",))
    assert len(m.up) == 0 and len(m.out) == 0
    assert set(m(torch.randn(1, 1, 16, 64, 64))) == {"cls"}
    with pytest.raises(ValueError, match="heads"):
        small(heads=("cells",))


def test_spacing_film_starts_as_identity_and_then_conditions():
    torch.manual_seed(0)
    m = small(spacing_input=True, heads=("tissue",))
    x = torch.randn(1, 1, 16, 32, 32)
    a, b = m(x, torch.tensor([[1.3, 1.8, 1.3]]))["tissue"], m(x, torch.tensor([[6.0, 6.5, 6.0]]))["tissue"]
    torch.testing.assert_close(a, b)                                   # zero-initialised FiLM: identity
    with torch.no_grad():
        for f in m.film:
            f.lin.weight.normal_(0, 0.1)
    a, b = m(x, torch.tensor([[1.3, 1.8, 1.3]]))["tissue"], m(x, torch.tensor([[6.0, 6.5, 6.0]]))["tissue"]
    assert (a - b).abs().max() > 1e-3
    with pytest.raises(ValueError, match="spacing"):
        m(x)


def test_unet_learns_a_dense_toy_task():
    """A few Adam steps on a toy task (foreground = bright voxels) reduce the dense loss: gradients reach every
    stage through the skips and the decoder."""
    torch.manual_seed(0)
    m = small(heads=("tissue",)).train()
    opt = torch.optim.Adam(m.parameters(), lr=1e-2)
    g = torch.Generator().manual_seed(1)
    x = torch.randn(4, 1, 8, 32, 32, generator=g)
    y = (x[:, 0] > 0.5).long()
    losses = []
    for _ in range(30):
        loss = torch.nn.functional.cross_entropy(m(x)["tissue"], y)
        opt.zero_grad()
        loss.backward()
        opt.step()
        losses.append(loss.item())
    assert losses[-1] < 0.5 * losses[0]
    assert all(p.grad is not None and p.grad.abs().sum() > 0 for p in m.parameters())


# ------------------------------------------------------------------------------------------------------ config


def test_model_defaults_match_constructors():
    for name, cls in MD.MODELS.items():
        params = {k: v.default for k, v in inspect.signature(cls).parameters.items() if k not in ("n_classes", "patch")}
        assert set(params) == set(C.MODEL_DEFAULTS[name]), name
        for k, v in params.items():
            d = C.MODEL_DEFAULTS[name][k]
            assert (list(v) if isinstance(v, tuple) else v) == d, (name, k)


def test_config_switches_model_section_and_builds(tmp_path):
    cfg = C.load_config(None, ["model.name=unet3d", "model.width=4", "data.patch=[16, 64, 64]"])
    assert cfg["model"] == {"name": "unet3d", "width": 4, "depth": 5, "max_width": 256, "spacing_input": False,
                            "heads": ["cls", "tissue", "nuclei"], "strides": []}      # no tiny3d keys carried over
    net = MD.build(cfg, 7)
    assert isinstance(net, MD.UNet3D) and net.strides == [(2, 2, 2), (2, 2, 2), (1, 2, 2), (1, 2, 2)]
    with pytest.raises(C.ConfigError, match="unknown"):
        C.load_config(None, ["model.name=unet3d", "model.max_widht=8"])
    with pytest.raises(C.ConfigError, match="model.name"):
        C.load_config(None, ["model.name=resnet"])
    with pytest.raises(C.ConfigError, match="heads"):
        C.load_config(None, ["model.name=unet3d", "model.heads=[vessels]"])
    p = tmp_path / "u.yaml"
    p.write_text("model: {name: unet3d, width: 8, strides: [[1, 2, 2], [2, 2, 2]]}\n")
    net = MD.build(C.load_config(p), 7)
    assert net.strides == [(1, 2, 2), (2, 2, 2)] and net.widths == [8, 16, 32]


def test_existing_config_hashes_unchanged(monkeypatch):
    """Run identity of #11 runs: the smoke config and the defaults hash as before the #12 changes."""
    monkeypatch.setenv("HWSEG_WORK", "/x")
    assert C.config_hash(C.load_config(ROOT / "train" / "configs" / "smoke.yaml")) == \
        "08782252d62f9dfa728a74d6fdb7301f822f2dfca9f4779aba1499c6ab3c456c"
    assert C.config_hash(C.load_config(None)) == "9171887d09027d1c2d6f518a95eafe2ea55dfa803e92bc1e014645cdea388c71"


def test_param_count_is_browser_sized():
    m = MD.UNet3D(heads=("cls", "tissue", "nuclei"), patch=(16, 64, 64))
    n = MD.n_params(m)
    assert 1e6 < n < 2e7, n                                            # default width 16: a few M parameters
    assert np.isfinite(n)
