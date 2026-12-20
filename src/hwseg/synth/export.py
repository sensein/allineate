"""ONNX export of a synthetic-data detector (issue #157), through the runtime's export path (``hwseg.train.export``,
#58): the WebGPU-friendly graph (``webgpu_graph``), fp32 and fp16 files, the parity check against PyTorch, and
``strip_provenance`` (#165). Also checks that stripping changed no output: the stripped and unstripped files give
bit-identical outputs on onnxruntime (CPU).

    python -m hwseg.synth.export RUN_DIR --out DIR [--name det3d]

Writes ``<name>.onnx``, ``<name>.fp16.onnx`` and ``<name>.onnx.json`` (sha256, bytes, parity, the input contract).
Input ``x`` (batch, 1, z, y, x): log(I + 1) normalized by the view's own p01 / p99 (``hwseg.train.augment.normalize``);
outputs ``nuclei_prob`` and ``nuclei_dist`` (decode with ``hwseg.train.targets.decode_instances``, or per plane and
linked with ``hwseg.synth.link`` for the 2-D model)."""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

import numpy as np

from ..train import export as E

TOLERANCE = {"fp32": {"max_abs_diff": 1e-3, "agreement_at_0.5": 0.999},
             "fp16": {"max_abs_diff": 3e-2, "agreement_at_0.5": 0.995}}


def _run(path, feeds):
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.intra_op_num_threads = 4
    sess = ort.InferenceSession(str(path), so, providers=["CPUExecutionProvider"])
    return sess.run(None, feeds)


def strip_is_lossless(raw, stripped, sizes, seed=0):
    rng = np.random.default_rng(seed)
    for size in sizes:
        x = rng.standard_normal((1, 1, *size)).astype(np.float32)
        a, b = _run(raw, {"x": x}), _run(stripped, {"x": x})
        if not all(np.array_equal(u, v) for u, v in zip(a, b)):
            return False
    return True


def export(rdir, out, name=None, opset=18):
    from ..train.config import config_hash
    net, cfg, ck = E.load_run(rdir)
    name = name or Path(rdir).name
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    f32, f16 = out / f"{name}.onnx", out / f"{name}.fp16.onnx"
    raw = out / f"{name}.raw.onnx"
    how = E.export_onnx(E.webgpu_graph(net), raw, opset)
    two_d = getattr(net, "kernel_z", 3) == 1
    meta = {"hwseg.model": f"unet3d nuclei detector ({'2-D, in-plane kernels' if two_d else '3-D'})",
            "hwseg.heads": ",".join(net.heads), "hwseg.multiple": ",".join(map(str, net.multiple)),
            "hwseg.norm": "(log(I+1) - p01) / max(p99 - p01, 0.5) of the view (hwseg.train.augment.normalize)",
            "hwseg.spacing_input": "false", "hwseg.config_hash": config_hash(cfg), "hwseg.checkpoint": ck.name,
            "hwseg.training_data": "synthetic volumes only (hwseg.synth.generator, issue #157); priors measured on "
                                   "DANDI:000108 (CC-BY-4.0) snapshot bank v1 train split",
            "hwseg.nuclei_valid": "nuclear / somatic stains at in-plane voxels <= 5.25 um (as trained)",
            "hwseg.weights_licence": "to be confirmed by the maintainers"}
    E.set_metadata(raw, meta)
    shutil.copyfile(raw, f32)
    stripped = E.strip_provenance(f32)
    sizes = [(16, 64, 64), (16, 128, 128)] + ([(1, 128, 128)] if two_d else [])
    lossless = strip_is_lossless(raw, f32, sizes)
    E.to_fp16(f32, f16)
    E.strip_provenance(f16)
    raw.unlink()
    rep = dict(exporter=how, opset=opset, multiple=list(net.multiple), inputs=["x"], outputs=E.output_names(net.heads),
               metadata=meta, n_params=sum(p.numel() for p in net.parameters()),
               stripped=dict(entries=stripped, outputs_bit_identical_after_strip=lossless), files={},
               parity_tolerance=TOLERANCE)
    bad = []
    for p, kind in ((f32, "fp32"), (f16, "fp16")):
        par = E.parity(net, p, sizes, norm="view")
        rep["files"][p.name] = dict(bytes=p.stat().st_size, sha256=E.sha256(p), parity=par)
        bad += E.parity_failures(kind, par, TOLERANCE)
    rep["parity_ok"] = not bad and lossless
    (out / f"{name}.onnx.json").write_text(json.dumps(rep, indent=1))
    if bad or not lossless:
        raise E.ParityError("\n".join(bad) or "stripping changed outputs")
    return rep


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.synth.export", description=__doc__.split("\n\n")[0])
    ap.add_argument("run_dir")
    ap.add_argument("--out", required=True)
    ap.add_argument("--name")
    a = ap.parse_args(argv)
    rep = export(a.run_dir, a.out, a.name)
    print(json.dumps({k: v for k, v in rep.items() if k != "metadata"}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
