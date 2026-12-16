"""ONNX export of a trained U-Net run (issue #12): fp32 and fp16 files with a dynamic batch and spatial shape, and a
parity check against PyTorch on fixed patches.

    python -m hwseg.train.export RUN_DIR [--out DIR] [--sizes 16x64x64,16x128x128,32x256x256] [--opset 18]

Writes ``unet3d.onnx`` (fp32), ``unet3d.fp16.onnx`` (fp16 weights and compute; inputs and outputs stay fp32;
instance norm stays fp32 for range) and ``unet3d.onnx.json`` (sha256, sizes, input contract, parity numbers).

Contract of the exported graph:

- input ``x`` (batch, 1, z, y, x) float32: log(I + 1) normalised as the run's ``data.norm`` says (see the JSON);
  z, y and x must be multiples of the strides' product (``multiple`` in the JSON);
- input ``spacing`` (batch, 3) float32, log2 voxel size in um (z, y, x), only if the model was trained with it;
- outputs, all probabilities: ``tissue_prob`` (batch, 1, z, y, x), ``nuclei_prob`` and ``nuclei_dist`` (same
  shape; decode instances with ``hwseg.train.targets.decode_instances``), ``cls_prob`` (batch, 7) when the model
  has those heads.

onnx and onnxruntime are optional dependencies: they are imported only here."""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np

OUTPUTS = {"tissue": "tissue_prob", "nuclei": ("nuclei_prob", "nuclei_dist"), "cls": "cls_prob"}


def output_names(heads):
    out = []
    for h in ("tissue", "nuclei", "cls"):
        if h in heads:
            o = OUTPUTS[h]
            out += list(o) if isinstance(o, tuple) else [o]
    return out


def wrapper(net):
    """nn.Module returning the probability outputs as a tuple in ``output_names`` order."""
    import torch

    class Probs(torch.nn.Module):
        def __init__(self, net):
            super().__init__()
            self.net = net

        def forward(self, x, spacing=None):
            out = self.net(x, spacing)
            res = []
            if "tissue" in out:
                res.append(torch.softmax(out["tissue"], 1)[:, 1:2])
            if "nuclei" in out:
                p = torch.sigmoid(out["nuclei"])
                res += [p[:, 0:1], p[:, 1:2]]
            if "cls" in out:
                res.append(torch.softmax(out["cls"], 1))
            return tuple(res)
    return Probs(net).eval()


def load_run(rdir, device="cpu"):
    """(net, cfg, checkpoint path) for the newest readable checkpoint of a run directory."""
    import torch
    import yaml

    from . import datasets as D
    from . import model as MD
    from .loop import load_checkpoint
    rdir = Path(rdir)
    cfg = yaml.safe_load((rdir / "config.yaml").read_text())
    net = MD.build(cfg, len(D.TISSUES))
    ck, st = load_checkpoint(rdir, torch.device(device))
    if ck is None:
        raise FileNotFoundError(f"{rdir}: no readable checkpoint")
    net.load_state_dict(st["model"])
    return net.eval(), cfg, ck


def sha256(path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def export_onnx(net, path, opset=18):
    """Export ``net`` (an eval-mode UNet3D) to ``path`` with a dynamic batch and spatial shape. Tries the dynamo
    exporter with derived dimensions (z = mz * k, ...), and falls back to the TorchScript exporter."""
    import torch
    mz, my, mx = net.multiple
    sp_in = bool(net.spacing_input)
    w = wrapper(net)
    x = torch.randn(1, 1, 2 * mz, 2 * my, 2 * mx)
    args = (x, torch.zeros(1, 3)) if sp_in else (x,)
    names_in = ["x", "spacing"] if sp_in else ["x"]
    names_out = output_names(net.heads)
    try:
        b, kz, ky, kx = (torch.export.Dim(n, min=1, max=4096) for n in ("batch", "kz", "ky", "kx"))
        shapes = {"x": {0: b, 2: mz * kz, 3: my * ky, 4: mx * kx}}
        if sp_in:
            shapes["spacing"] = {0: b}
        torch.onnx.export(w, args, str(path), input_names=names_in, output_names=names_out, opset_version=opset,
                          dynamo=True, dynamic_shapes=shapes, external_data=False)
        how = "dynamo"
    except Exception as e:                                    # noqa: BLE001 - any exporter failure: try the other one
        print(f"dynamo export failed ({type(e).__name__}: {str(e)[:200]}); using the TorchScript exporter",
              file=sys.stderr)
        axes = {"x": {0: "batch", 2: "z", 3: "y", 4: "x"}}
        if sp_in:
            axes["spacing"] = {0: "batch"}
        for n in names_out:
            axes[n] = {0: "batch"} if n == "cls_prob" else {0: "batch", 2: "z", 3: "y", 4: "x"}
        torch.onnx.export(w, args, str(path), input_names=names_in, output_names=names_out, opset_version=opset,
                          dynamo=False, dynamic_axes=axes)
        how = "torchscript"
    return how


def to_fp16(src, dst):
    """fp16 copy with fp32 inputs/outputs; instance normalisation kept in fp32 (variance range)."""
    import onnx
    from onnxruntime.transformers.float16 import convert_float_to_float16
    m = onnx.load(str(src))
    m16 = convert_float_to_float16(m, keep_io_types=True, op_block_list=["InstanceNormalization"])
    onnx.save(m16, str(dst))


def set_metadata(path, meta: dict):
    import onnx
    m = onnx.load(str(path))
    del m.metadata_props[:]
    for k, v in meta.items():
        p = m.metadata_props.add()
        p.key, p.value = k, v if isinstance(v, str) else json.dumps(v)
    onnx.save(m, str(path))


def parity(net, onnx_path, sizes, seed=0):
    """Max abs difference and binarised agreement (at 0.5) between PyTorch and onnxruntime (CPU) per output, on
    random-but-fixed patches of each size (z, y, x)."""
    import onnxruntime as ort
    import torch
    so = ort.SessionOptions()
    so.intra_op_num_threads = 4                               # explicit: no thread-affinity errors inside Slurm cgroups
    sess = ort.InferenceSession(str(onnx_path), so, providers=["CPUExecutionProvider"])
    names = [o.name for o in sess.get_outputs()]
    w = wrapper(net)
    rng = np.random.default_rng(seed)
    out = {}
    for size in sizes:
        x = rng.standard_normal((1, 1, *size)).astype(np.float32)
        sp = np.log2(np.array([[2.5, 3.6, 2.5]], np.float32))
        feeds = {"x": x}
        if net.spacing_input:
            feeds["spacing"] = sp
        got = sess.run(names, feeds)
        with torch.no_grad():
            ref = w(torch.from_numpy(x), torch.from_numpy(sp) if net.spacing_input else None)
        key = "x".join(map(str, size))
        out[key] = {}
        for n, g, r in zip(names, got, ref):
            r = r.numpy()
            if g.shape != r.shape:
                raise AssertionError(f"{n}: onnx shape {g.shape} != torch {r.shape}")
            out[key][n] = {"max_abs_diff": float(np.abs(g - r).max()),
                           "agreement_at_0.5": float(((g > 0.5) == (r > 0.5)).mean())}
    return out


def export_run(rdir, out=None, sizes=((16, 64, 64), (16, 128, 128)), opset=18):
    """Export a run (fp32 + fp16), check parity, write the JSON sidecar. Returns the sidecar dict."""
    net, cfg, ck = load_run(rdir)
    out = Path(out or Path(rdir) / "onnx")
    out.mkdir(parents=True, exist_ok=True)
    f32, f16 = out / "unet3d.onnx", out / "unet3d.fp16.onnx"
    how = export_onnx(net, f32, opset)
    d = cfg["data"]
    norm = ("(log(I+1) - acquisition tissue median) / acquisition robust scale; reference from the slab's coarse "
            "levels (hwseg.train.targets.acquisition_stats)") if d["norm"] == "acquisition" else \
        "(log(I+1) - p01) / max(p99 - p01, 0.5) of the view (hwseg.train.augment.normalize)"
    from .config import config_hash
    meta = {"hwseg.model": "unet3d", "hwseg.heads": ",".join(net.heads), "hwseg.multiple": ",".join(map(str, net.multiple)),
            "hwseg.norm": norm, "hwseg.spacing_input": str(net.spacing_input).lower(),
            "hwseg.config_hash": config_hash(cfg), "hwseg.checkpoint": ck.name,
            "hwseg.nuclei_valid": f"stains {','.join(d['nuclei_stains'])}; in-plane voxel <= {d['nuclei_max_voxel_um']} um",
            "hwseg.training_data": "DANDI:000108 (CC-BY-4.0), snapshot bank v1 train split; rule-made weak labels",
            "hwseg.weights_licence": "CC-BY-4.0 proposed (training data CC-BY-4.0); to be confirmed by the maintainers"}
    set_metadata(f32, meta)
    to_fp16(f32, f16)
    report = {"exporter": how, "opset": opset, "multiple": list(net.multiple), "heads": list(net.heads),
              "inputs": ["x", "spacing"] if net.spacing_input else ["x"], "outputs": output_names(net.heads),
              "metadata": meta, "files": {}}
    for p in (f32, f16):
        report["files"][p.name] = {"bytes": p.stat().st_size, "sha256": sha256(p), "parity": parity(net, p, sizes)}
    (out / "unet3d.onnx.json").write_text(json.dumps(report, indent=1))
    return report


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.train.export", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run_dir")
    ap.add_argument("--out")
    ap.add_argument("--sizes", default="16x64x64,16x128x128,32x256x256")
    ap.add_argument("--opset", type=int, default=18)
    a = ap.parse_args(argv)
    sizes = [tuple(int(v) for v in s.split("x")) for s in a.sizes.split(",")]
    rep = export_run(a.run_dir, a.out, sizes, a.opset)
    print(json.dumps({k: v for k, v in rep.items() if k != "metadata"}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
