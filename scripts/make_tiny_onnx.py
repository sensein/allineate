"""Write the tiny 3-D ONNX models the runtime's unit tests run (packages/runtime/test/fixtures/), issue #15.

    python scripts/make_tiny_onnx.py [OUT_DIR]

``tiny3d.onnx`` has the input and output contract of the U-Net export (``python -m hwseg.train.export``): input ``x``
(batch, 1, z, y, x) float32 with free dimensions; outputs ``tissue_prob``, ``nuclei_prob``, ``nuclei_dist`` (batch, 1,
z, y, x) and ``cls_prob`` (batch, 1). The network is one 3 x 3 x 3 convolution with zero padding (1 -> 3 channels) and a
sigmoid, with fixed weights, so a test can compute the expected output in a few lines of JavaScript. ``tiny3d.fp16.onnx``
is its fp16 copy, made the way the U-Net export makes its fp16 file (fp32 inputs and outputs). Both are a few hundred
bytes and committed; rerun this script only if the contract changes (the tests check the sha256 they pin)."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper


def weights():
    """Conv weights (3, 1, 3, 3, 3) and bias (3,): channel c weighs the 27 neighbours by (c + 1) * (k - 13) / 100."""
    k = np.arange(27, dtype=np.float32).reshape(3, 3, 3) - 13
    w = np.stack([(c + 1) * k / 100 for c in range(3)])[:, None].astype(np.float32)
    b = np.array([0.0, -0.5, 0.25], np.float32)
    return w, b


def build():
    w, b = weights()
    dims = ["batch", 1, "z", "y", "x"]
    x = helper.make_tensor_value_info("x", TensorProto.FLOAT, dims)
    outs = [helper.make_tensor_value_info(n, TensorProto.FLOAT, dims) for n in ("tissue_prob", "nuclei_prob", "nuclei_dist")]
    outs.append(helper.make_tensor_value_info("cls_prob", TensorProto.FLOAT, ["batch", 1]))
    nodes = [
        helper.make_node("Conv", ["x", "W", "B"], ["c"], kernel_shape=[3, 3, 3], pads=[1, 1, 1, 1, 1, 1]),
        helper.make_node("Sigmoid", ["c"], ["s"]),
        helper.make_node("Split", ["s", "split"], ["tissue_prob", "nuclei_prob", "nuclei_dist"], axis=1),
        helper.make_node("GlobalAveragePool", ["x"], ["g"]),
        helper.make_node("Flatten", ["g"], ["f"], axis=1),
        helper.make_node("Sigmoid", ["f"], ["cls_prob"]),
    ]
    inits = [numpy_helper.from_array(w, "W"), numpy_helper.from_array(b, "B"),
             numpy_helper.from_array(np.array([1, 1, 1], np.int64), "split")]
    g = helper.make_graph(nodes, "tiny3d", [x], outs, inits)
    m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 18)], producer_name="hwseg-tests")
    m.ir_version = 9
    onnx.checker.check_model(m)
    return m


def main(argv):
    out = Path(argv[1] if len(argv) > 1 else Path(__file__).resolve().parents[1] / "packages/runtime/test/fixtures")
    out.mkdir(parents=True, exist_ok=True)
    m = build()
    onnx.save(m, str(out / "tiny3d.onnx"))
    from onnxruntime.transformers.float16 import convert_float_to_float16
    onnx.save(convert_float_to_float16(m, keep_io_types=True), str(out / "tiny3d.fp16.onnx"))
    for f in ("tiny3d.onnx", "tiny3d.fp16.onnx"):
        print(f, (out / f).stat().st_size, "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
