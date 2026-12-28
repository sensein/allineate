"""Write the tiny 3-D ONNX models the runtime's unit tests run (packages/runtime/test/fixtures/), issue #15.

    python scripts/make_tiny_onnx.py [OUT_DIR]

``tiny3d.onnx`` has the input and output contract of the U-Net export (``python -m hwseg.train.export``): input ``x``
(batch, 1, z, y, x) float32 with free dimensions; outputs ``tissue_prob``, ``nuclei_prob``, ``nuclei_dist`` (batch, 1,
z, y, x) and ``cls_prob`` (batch, 1). The network is one 3 x 3 x 3 convolution with zero padding (1 -> 3 channels) and a
sigmoid, with fixed weights, so a test can compute the expected output in a few lines of JavaScript. ``tiny3d.fp16.onnx``
is its fp16 copy, made the way the U-Net export makes its fp16 file (fp32 inputs and outputs). ``cells3d.onnx``
finds bright spots, and ``slow3d.onnx`` gives the same values after more work, so that a tile takes seconds on a software GPU: the
browser tests run them (demo/test/tiny_model.mjs). All are under 2 kB
and committed; rerun this script only if the contract changes (the tests check the sha256 they pin)."""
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


def cells(slow=0, width=8):
    """A network that finds bright spots about the size of a cell: ``nuclei_prob`` and ``nuclei_dist`` are high where the mean of the
    3 x 3 x 3 neighbours is above that of 15 x 15 in the plane. ``slow``: that many more convolutions, ``width`` channels wide, which change
    nothing. Each kernel is one number, filled in when the network is loaded, so the files stay small."""
    dims = ["batch", 1, "z", "y", "x"]
    x = helper.make_tensor_value_info("x", TensorProto.FLOAT, dims)
    outs = [helper.make_tensor_value_info(n, TensorProto.FLOAT, dims) for n in ("nuclei_prob", "nuclei_dist")]
    nodes, inits = [], []

    def const(name, v, t=np.float32):
        inits.append(numpy_helper.from_array(np.array(v, t), name))
        return name

    def mean(src, out, n_out, n_in, k):                                           # each output channel is the mean of all it sees
        value = helper.make_tensor("v", TensorProto.FLOAT, [1], [1 / (n_in * k[0] * k[1] * k[2])])
        nodes.append(helper.make_node("ConstantOfShape", [const(out + "_size", [n_out, n_in, *k], np.int64)], [out + "_k"], value=value))
        nodes.append(helper.make_node("Conv", [src, out + "_k"], [out], kernel_shape=k, pads=[q // 2 for q in k] * 2))

    mean("x", "near", 1, 1, [3, 3, 3])
    mean("x", "wide", 1, 1, [1, 15, 15])
    nodes.append(helper.make_node("Sub", ["near", "wide"], ["d"]))
    last = "d"
    if slow:
        mean("x", "h0", width, 1, [3, 3, 3])
        for i in range(slow):
            mean(f"h{i}", f"h{i + 1}", width, width, [3, 3, 3])
        nodes += [helper.make_node("Slice", [f"h{slow}", const("from", [0], np.int64), const("to", [1], np.int64), const("axis", [1], np.int64)], ["one"]),
                  helper.make_node("Mul", ["one", const("nothing", 1e-12)], ["none"]), helper.make_node("Add", ["d", "none"], ["e"])]
        last = "e"
    nodes += [helper.make_node("Sub", [last, const("least", 0.1)], ["over"]), helper.make_node("Mul", ["over", const("steep", 20)], ["s"]),
              helper.make_node("Sigmoid", ["s"], ["nuclei_prob"]), helper.make_node("Sigmoid", ["s"], ["nuclei_dist"])]
    m = helper.make_model(helper.make_graph(nodes, "slow3d" if slow else "cells3d", [x], outs, inits),
                          opset_imports=[helper.make_opsetid("", 18)], producer_name="hwseg-tests")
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
    onnx.save(cells(), str(out / "cells3d.onnx"))
    onnx.save(cells(slow=4), str(out / "slow3d.onnx"))
    for f in ("tiny3d.onnx", "tiny3d.fp16.onnx", "cells3d.onnx", "slow3d.onnx"):
        print(f, (out / f).stat().st_size, "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
