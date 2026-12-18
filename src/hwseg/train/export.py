"""ONNX export of a trained U-Net run (issue #12): fp32 and fp16 files with a dynamic batch and spatial shape, and a
parity check against PyTorch on real views (the bank's public sample) and a fixed random patch, with a tolerance
(``PARITY_TOLERANCE``) that ``export_run`` enforces.

    python -m hwseg.train.export RUN_DIR [--out DIR] [--sizes 16x64x64,16x128x128,32x256x256] [--opset 18]

Writes ``unet3d.onnx`` (fp32), ``unet3d.fp16.onnx`` (fp16 weights and compute; inputs and outputs stay fp32;
instance norm stays fp32 for range) and ``unet3d.onnx.json`` (sha256, sizes, input contract, parity numbers). The
upsampling is exported as 1x1x1 convolutions and a 3-D pixel shuffle (``webgpu_graph``, exact), because
onnxruntime-web 1.29.0's WebGPU provider does not run 3-D ConvTranspose (1.31.1 does); WebGPU runs the fp16 file only
with shader-f16.

Contract of the exported graph:

- input ``x`` (batch, 1, z, y, x) float32: log(I + 1) normalised as the run's ``data.norm`` says (see the JSON);
  z, y and x must be multiples of the strides' product (``multiple`` in the JSON);
- input ``spacing`` (batch, 3) float32, log2 voxel size in um (z, y, x), only if the model was trained with it;
- inputs ``context`` (batch, 1, z, y, x) and ``present`` (batch, 1) float32, only for ``model.arch: multilevel``
  (issue #13, candidate (a)): the view ``hwseg.context_offset`` levels coarser with the same center and shape as
  ``x``, normalized like it, zero where it has no data; ``present`` 1 where that level exists, else 0 (context zeros);
- outputs, all probabilities: ``tissue_prob`` (batch, 1, z, y, x), ``nuclei_prob`` and ``nuclei_dist`` (same
  shape; decode instances with ``hwseg.train.targets.decode_instances``), issue #17: ``vessels_prob``,
  ``tissue_sulci_prob`` (batch, 3, z, y, x: exterior, sulcus or hole, tissue), ``wm_prob`` (white matter given
  tissue) and ``depth`` (relative cortical depth, 0 at the pia, meaningful only inside cortex), and ``cls_prob``
  (batch, 7) when the model has those heads.

Every ``model.arch`` (issue #13: ``unet``, ``multilevel``, ``transformer``) exports to the same file names; the
architecture is in the metadata (``hwseg.arch``). The JSON's ``webgpu`` section checks the fp32 graph against the
operators verified on onnxruntime-web ``WEBGPU_ORT_WEB``'s WebGPU provider (``webgpu_support``): grouped 3-D Conv,
which that version fails on, and operator types outside ``WEBGPU_OPS`` must both be absent.

onnx and onnxruntime are optional dependencies: they are imported only here."""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np

OUTPUTS = {"tissue": "tissue_prob", "nuclei": ("nuclei_prob", "nuclei_dist"), "cls": "cls_prob"}
OUTPUTS.update({"vessels": "vessels_prob", "tissue_sulci": "tissue_sulci_prob", "cortex_wm": "wm_prob",
                "depth": "depth"})                             # issue #17 task heads
ORDER = ("tissue", "nuclei", "vessels", "tissue_sulci", "cortex_wm", "depth", "cls")


# Finest in-plane voxel (um) at which the depth and cortex/white-matter heads are valid: bank levels 4-6 of the 4x data
# (36.6-164 um); at levels 0-3 (2.3-20.5 um) depth is no better than a constant and cortex vs white matter fails on the
# held-out subject (docs/models/cards/unet3d_tasks.md, failure cases 2-3). Review of PR #60, follow-up 3.
REGION_MIN_VOXEL_UM = 30.0


def task_metadata(heads, d):
    """ONNX metadata for the issue #17 task heads present in ``heads`` (``d``: the run's data config)."""
    out = {}
    fine = (f"not valid at in-plane voxels under {REGION_MIN_VOXEL_UM:g} um (bank levels 0-3 of 4x data): a view "
            "that fine does not show the pia and the white matter; take the value from slab context instead")
    if "vessels" in heads:
        out["hwseg.vessels_valid"] = (f"stains {','.join(d.get('vessel_stains', ()))}; in-plane voxel <= "
                                      f"{d.get('vessel_max_voxel_um')} um")
    if "tissue_sulci" in heads:
        out["hwseg.tissue_sulci_classes"] = "exterior,sulcus_or_hole,tissue"
    if "cortex_wm" in heads:
        out["hwseg.wm_prob"] = "P(white matter) inside tissue; cortex is 1 - wm_prob"
        out["hwseg.wm_prob_min_voxel_um"] = f"{REGION_MIN_VOXEL_UM:g}"
        out["hwseg.wm_prob_valid"] = fine
    if "depth" in heads:
        out["hwseg.depth"] = "relative cortical depth inside cortex: 0 at the pia, 1 at the white matter (equidistant)"
        out["hwseg.depth_min_voxel_um"] = f"{REGION_MIN_VOXEL_UM:g}"
        out["hwseg.depth_valid"] = fine
    if set(heads) & {"tissue_sulci", "cortex_wm", "depth"}:
        out["hwseg.regions_valid"] = ("trained on slab-context rule targets of YO, NN, LEC slabs at least 15 mm across; "
                                      "draft, see docs/models/cards/unet3d_tasks.md")
    return out
# Largest abs difference of any output probability and least share of voxels on the same side of 0.5, per file.
# fp32 differs from PyTorch only by operator order (instance norm sums over the whole tile: up to 4.7e-3 measured at
# 32x256x256); fp16 also by rounding (instance norm stays fp32; up to 5.6e-3 measured).
PARITY_TOLERANCE = {"unet3d.onnx": {"max_abs_diff": 1e-2, "agreement_at_0.5": 0.999},
                    "unet3d.fp16.onnx": {"max_abs_diff": 3e-2, "agreement_at_0.5": 0.995}}
PUBLIC_SAMPLE = Path(__file__).resolve().parents[3] / "bank-manifests" / "v1" / "public-sample.npz"
MEDIAN_ACQ_SCALE = 0.61       # median robust scale (log units) of the v1 training acquisitions (hwseg.train.targets)


class ParityError(AssertionError):
    pass


def output_names(heads):
    out = []
    for h in ORDER:
        if h in heads:
            o = OUTPUTS[h]
            out += list(o) if isinstance(o, tuple) else [o]
    return out


def has_context(net) -> bool:
    """Candidate (a) (issue #13): the network takes a coarser context view and its presence flag."""
    return hasattr(net, "context_features")


def input_names(net):
    """Graph inputs in order: x, then context and present for candidate (a), then spacing if the model takes it."""
    return ["x", *(["context", "present"] if has_context(net) else []), *(["spacing"] if net.spacing_input else [])]


def wrapper(net):
    """nn.Module returning the probability outputs as a tuple in ``output_names`` order; its positional inputs are
    ``input_names(net)``."""
    import torch

    class Probs(torch.nn.Module):
        def __init__(self, net):
            super().__init__()
            self.net = net

        def forward(self, x, spacing=None):
            return self.probs(self.net(x, spacing))

        def probs(self, out):
            res = []
            if "tissue" in out:
                res.append(torch.softmax(out["tissue"], 1)[:, 1:2])
            if "nuclei" in out:
                p = torch.sigmoid(out["nuclei"])
                res += [p[:, 0:1], p[:, 1:2]]
            if "vessels" in out:
                res.append(torch.sigmoid(out["vessels"]))
            if "tissue_sulci" in out:
                res.append(torch.softmax(out["tissue_sulci"], 1))
            for h in ("cortex_wm", "depth"):
                if h in out:
                    res.append(torch.sigmoid(out[h]))
            if "cls" in out:
                res.append(torch.softmax(out["cls"], 1))
            return tuple(res)

    class ProbsContext(Probs):
        def forward(self, x, context, present, spacing=None):
            return self.probs(self.net(x, spacing, context=context, present=present))
    return (ProbsContext if has_context(net) else Probs)(net).eval()


def feeds_of(net, x, sp, context=None, present=None):
    """Positional inputs (numpy or torch, in ``input_names`` order) of one example for ``net``."""
    out = [x]
    if has_context(net):
        out += [context, present]
    if net.spacing_input:
        out.append(sp)
    return out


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


def webgpu_graph(net):
    """A copy of ``net`` whose ConvTranspose3d layers (the U-Net's upsampling: kernel = stride, no padding) are a 1x1x1
    Conv3d to cout x prod(stride) channels followed by a 3-D pixel shuffle. That is the same function (equal up to float
    rounding; tested), but a graph onnxruntime-web's WebGPU provider runs: 1.29 rejects 3-D ConvTranspose ("Only Conv2d
    or Conv1d are supported"). Found by the #13 design probe. The trained weights and state dict are not changed."""
    import copy
    import math

    import torch

    class ShuffleUp(torch.nn.Module):
        def __init__(self, ct):
            super().__init__()
            if tuple(ct.kernel_size) != tuple(ct.stride) or any(ct.padding) or any(ct.output_padding) or ct.groups != 1 \
                    or any(d != 1 for d in ct.dilation):
                raise ValueError(f"webgpu_graph: only ConvTranspose3d with kernel = stride is rewritten, not {ct}")
            self.s, self.cout = tuple(ct.stride), ct.out_channels
            n = math.prod(self.s)
            self.conv = torch.nn.Conv3d(ct.in_channels, self.cout * n, 1, bias=ct.bias is not None)
            with torch.no_grad():                              # W[c, o, i, j, k] -> weight[(o, i, j, k), c, 1, 1, 1]
                self.conv.weight.copy_(ct.weight.permute(1, 2, 3, 4, 0).reshape(self.cout * n, ct.in_channels, 1, 1, 1))
                if ct.bias is not None:
                    self.conv.bias.copy_(ct.bias.repeat_interleave(n))

        def forward(self, x):
            b, _, d, h, w = x.shape
            sz, sy, sx = self.s
            y = self.conv(x).reshape(b, self.cout, sz, sy, sx, d, h, w).permute(0, 1, 5, 2, 6, 3, 7, 4)
            return y.reshape(b, self.cout, d * sz, h * sy, w * sx)

    m = copy.deepcopy(net)
    for mod in list(m.modules()):
        for name, child in list(mod.named_children()):
            if isinstance(child, torch.nn.ConvTranspose3d):
                setattr(mod, name, ShuffleUp(child))
    return m.eval()


def export_onnx(net, path, opset=18):
    """Export ``net`` (an eval-mode unet3d of any ``arch``) to ``path`` with a dynamic batch and spatial shape. Tries
    the dynamo exporter with derived dimensions (z = mz * k, ...), and falls back to the TorchScript exporter."""
    import torch
    mz, my, mx = net.multiple
    sp_in, ctx_in = bool(net.spacing_input), has_context(net)
    w = wrapper(net)
    x = torch.randn(1, 1, 2 * mz, 2 * my, 2 * mx)
    args = tuple(feeds_of(net, x, torch.zeros(1, 3), torch.randn(1, 1, 2 * mz, 2 * my, 2 * mx), torch.ones(1, 1)))
    names_in = input_names(net)
    names_out = output_names(net.heads)
    try:
        b, kz, ky, kx = (torch.export.Dim(n, min=1, max=4096) for n in ("batch", "kz", "ky", "kx"))
        shapes = {"x": {0: b, 2: mz * kz, 3: my * ky, 4: mx * kx}}
        if ctx_in:                                            # same shape as x
            shapes["context"], shapes["present"] = dict(shapes["x"]), {0: b}
        if sp_in:
            shapes["spacing"] = {0: b}
        torch.onnx.export(w, args, str(path), input_names=names_in, output_names=names_out, opset_version=opset,
                          dynamo=True, dynamic_shapes=shapes, external_data=False)
        how = "dynamo"
    except Exception as e:                                    # noqa: BLE001 - any exporter failure: try the other one
        print(f"dynamo export failed ({type(e).__name__}: {str(e)[:200]}); using the TorchScript exporter",
              file=sys.stderr)
        axes = {"x": {0: "batch", 2: "z", 3: "y", 4: "x"}}
        if ctx_in:
            axes["context"], axes["present"] = dict(axes["x"]), {0: "batch"}
        if sp_in:
            axes["spacing"] = {0: "batch"}
        for n in names_out:
            axes[n] = {0: "batch"} if n == "cls_prob" else {0: "batch", 2: "z", 3: "y", 4: "x"}
        torch.onnx.export(w, args, str(path), input_names=names_in, output_names=names_out, opset_version=opset,
                          dynamo=False, dynamic_axes=axes)
        how = "torchscript"
    return how


FP32_OPS = ("InstanceNormalization",)
FP32_OPS_TRANSFORMER = ("InstanceNormalization", "LayerNormalization", "Softmax")   # issue #13 candidate (b)


def to_fp16(src, dst, keep_fp32=FP32_OPS):
    """fp16 copy with fp32 inputs/outputs; instance normalization (and for the transformer, layer norm and softmax)
    kept in fp32 (variance and exponent range)."""
    import onnx
    from onnxruntime.transformers.float16 import convert_float_to_float16
    m = onnx.load(str(src))
    m16 = convert_float_to_float16(m, keep_io_types=True, op_block_list=list(keep_fp32))
    onnx.save(m16, str(dst))


def _clean_node(node):
    n = 0
    if node.doc_string:
        node.doc_string, n = "", n + 1
    if len(node.metadata_props):
        n += len(node.metadata_props)
        del node.metadata_props[:]
    for a in node.attribute:                                  # subgraphs (If / Loop / Scan bodies)
        if a.HasField("g"):
            n += _clean_graph(a.g)
        for sg in a.graphs:
            n += _clean_graph(sg)
        if a.HasField("t") and a.t.doc_string:                # tensor-valued attributes (Constant)
            a.t.doc_string, n = "", n + 1
    return n


def _clean_graph(g):
    n = 0
    if g.doc_string:
        g.doc_string, n = "", n + 1
    for node in g.node:
        n += _clean_node(node)
    for t in g.initializer:
        if t.doc_string:
            t.doc_string, n = "", n + 1
    for vi in (*g.input, *g.output, *g.value_info):
        if vi.doc_string:
            vi.doc_string, n = "", n + 1
        if len(vi.metadata_props):
            n += len(vi.metadata_props)
            del vi.metadata_props[:]
    if len(g.metadata_props):
        n += len(g.metadata_props)
        del g.metadata_props[:]
    return n


def strip_provenance(path) -> int:
    """Remove exporter debug information from an ONNX file in place (issue #165): every doc_string (model, graphs,
    nodes, initializers, values, functions) and every node / value / graph / function ``metadata_props`` entry
    (PyTorch stack traces, source locations, module paths: they hold absolute paths of the machine that exported,
    and with them its user name), recursing into subgraphs and into the nodes of local functions; model-level
    ``metadata_props`` are kept except exporter (``pkg.torch``) entries. Weights, attributes and operators are not
    touched. Returns the number of entries removed."""
    import onnx
    m = onnx.load(str(path))
    n = _clean_graph(m.graph)
    for f in m.functions:
        if f.doc_string:
            f.doc_string, n = "", n + 1
        for node in f.node:
            n += _clean_node(node)
        if len(f.metadata_props):
            n += len(f.metadata_props)
            del f.metadata_props[:]
    if m.doc_string:
        m.doc_string, n = "", n + 1
    keep = [(p.key, p.value) for p in m.metadata_props if not p.key.startswith("pkg.torch")]
    n += len(m.metadata_props) - len(keep)
    del m.metadata_props[:]
    for k, v in keep:
        p = m.metadata_props.add()
        p.key, p.value = k, v
    onnx.save(m, str(path))
    return n


# The onnxruntime-web version the WebGPU checks refer to: the one the browser runtime pins (#15).
WEBGPU_ORT_WEB = "1.31.1"
# Operator types (as exported, before onnxruntime's own fusions) verified on that version's WebGPU provider: every
# compute node placed on WebGpuExecutionProvider and outputs within 2.1e-6 of onnxruntime CPU, for both #13 candidates
# at 16x128x128 with and without the ConvTranspose rewrite (SwiftShader); #15 checked C2's graphs the same way. Only
# shape arithmetic (Squeeze, Gather, Concat, Reshape, ... of shape tensors) goes to CPU, which onnxruntime does on
# purpose. 3-D ConvTranspose is in the list: 1.31.1 runs it, 1.29.0 rejected it ("Only Conv2d or Conv1d are
# supported"). Grouped Conv runs with a 2-D kernel (candidate (b)'s depthwise convolutions) but fails at run time with
# a 3-D kernel ("Conv3D does not support grouped convolution"), so ``webgpu_support`` counts that case apart.
WEBGPU_OPS = frozenset({
    "Add", "Concat", "Conv", "ConvTranspose", "Div", "Erf", "Gather", "Gemm", "InstanceNormalization",
    "LayerNormalization", "LeakyRelu", "MatMul", "Mul", "ReduceMean", "Reshape", "Shape", "Sigmoid", "Slice", "Softmax",
    "Split", "Squeeze", "Sub", "Transpose", "Unsqueeze"})


def webgpu_support(model):
    """Checks an onnx ModelProto (or path) against onnxruntime-web ``WEBGPU_ORT_WEB``'s WebGPU provider. Returns
    {"ort_web": version, "ops": sorted op types, "unverified_ops": op types outside ``WEBGPU_OPS``,
    "grouped_conv_3d": n Conv nodes with a 3-D kernel and group > 1 (fail on WebGPU), "conv_transpose_3d": n
    ConvTranspose nodes with a 3-D kernel (run on 1.31.1; 1.29.0 rejected them), "ok": no unverified op and no
    grouped 3-D Conv}. A kernel rank that cannot be read counts as 3-D."""
    import onnx
    m = onnx.load(str(model)) if not isinstance(model, onnx.ModelProto) else model
    dims = {t.name: len(t.dims) for t in m.graph.initializer}
    ct = gc = 0
    for n in m.graph.node:
        if n.op_type not in ("Conv", "ConvTranspose"):
            continue
        at = {a.name: onnx.helper.get_attribute_value(a) for a in n.attribute}
        rank = len(at["kernel_shape"]) if "kernel_shape" in at else dims.get(n.input[1], 0) - 2
        three_d = rank not in (1, 2)
        if n.op_type == "ConvTranspose" and three_d:
            ct += 1
        if n.op_type == "Conv" and int(at.get("group", 1)) > 1 and three_d:
            gc += 1
    ops = sorted({n.op_type for n in m.graph.node})
    unverified = [o for o in ops if o not in WEBGPU_OPS]
    return {"ort_web": WEBGPU_ORT_WEB, "ops": ops, "unverified_ops": unverified, "grouped_conv_3d": gc,
            "conv_transpose_3d": ct, "ok": not unverified and not gc}


def set_metadata(path, meta: dict):
    import onnx
    m = onnx.load(str(path))
    del m.metadata_props[:]
    for k, v in meta.items():
        p = m.metadata_props.add()
        p.key, p.value = k, v if isinstance(v, str) else json.dumps(v)
    onnx.save(m, str(path))


def sample_views(norm, sizes, path=PUBLIC_SAMPLE, levels=(0, 2, 4, 6)):
    """Real normalized inputs for the parity check: middle planes of the bank's public sample (uint8 with their range in
    log units; one per stain x tissue x level, no data download), mapped back to log(I+1), normalized as the run's
    ``data.norm`` (view: the row's p01/p99; acquisition: the row's median and ``MEDIAN_ACQ_SCALE``, a stand-in for the
    acquisition's statistics, which need the slab's coarse views), repeated along z and edge-padded or cropped to
    each size. One view per level in ``levels`` (cortex first). Returns {size: [(view_id, x (1, 1, z, y, x),
    log2 spacing (1, 3))]}; {} when the sample is not there (an installed package without the repository)."""
    path = Path(path)
    if not path.is_file():
        return {}
    z = np.load(path, allow_pickle=False)
    meta = json.loads(z["__manifest__"].tobytes())
    rows = [next((r for r in sorted(meta, key=lambda r: (r["tissue"] != "cortex", r["view_id"]))
                  if int(r["level"]) == lv), None) for lv in levels]
    out = {}
    for size in sizes:
        out[size] = []
        for r in filter(None, rows):
            sp = np.log2(np.array([[r["voxel_z_um"], r["voxel_y_um"], r["voxel_x_um"]]], np.float32))
            out[size].append((r["view_id"], _sample_input(z, r, norm, size), sp))
    return out


def _sample_input(z, r, norm, size):
    """One public-sample row as a model input of ``size``: its middle plane in log(I+1), normalized, repeated along z
    and edge-padded or cropped in-plane."""
    v = float(r["plane_lo"]) + z[r["view_id"]].astype(np.float32) / 255.0 * (float(r["plane_hi"]) - float(r["plane_lo"]))
    if norm == "acquisition":
        v = (v - float(r["p50"])) / MEDIAN_ACQ_SCALE
    else:
        v = (v - float(r["p01"])) / max(float(r["p99"]) - float(r["p01"]), 0.5)
    v = np.pad(v, [(0, max(0, n - m)) for n, m in zip(size[1:], v.shape)], mode="edge")[:size[1], :size[2]]
    return np.ascontiguousarray(np.broadcast_to(v, size)[None, None], np.float32)


def sample_context(norm, size, view_id, offset=2, path=PUBLIC_SAMPLE):
    """Candidate (a)'s context for a ``sample_views`` input: the public sample's view of the same stack ``offset``
    levels coarser, as (context (1, 1, z, y, x), present (1, 1)); zeros and present 0 when the sample has no such
    level. A stand-in for parity only (middle planes, not the aligned crop ``BankViews.context_crop`` makes)."""
    path = Path(path)
    zero = (np.zeros((1, 1, *size), np.float32), np.zeros((1, 1), np.float32))
    if not path.is_file():
        return zero
    z = np.load(path, allow_pickle=False)
    meta = json.loads(z["__manifest__"].tobytes())
    r0 = next((r for r in meta if r["view_id"] == view_id), None)
    if r0 is None:
        return zero
    want = (r0["view_id"].rsplit("-L", 1)[0], int(r0["level"]) + int(offset))
    rc = next((r for r in meta if (r["view_id"].rsplit("-L", 1)[0], int(r["level"])) == want), None)
    return zero if rc is None else (_sample_input(z, rc, norm, size), np.ones((1, 1), np.float32))


def parity(net, onnx_path, sizes, seed=0, norm="acquisition"):
    """Max abs difference and binarised agreement (at 0.5) between PyTorch and onnxruntime (CPU) per output and size
    (z, y, x), the worst over the inputs: real views (``sample_views``) and one fixed random patch. Candidate (a)
    gets each view's coarser view from the sample (``sample_context``; present 0 at the coarsest level) and a random
    context with present 1 for the random patch."""
    import onnxruntime as ort
    import torch
    so = ort.SessionOptions()
    so.intra_op_num_threads = 4                               # explicit: no thread-affinity errors inside Slurm cgroups
    sess = ort.InferenceSession(str(onnx_path), so, providers=["CPUExecutionProvider"])
    names = [o.name for o in sess.get_outputs()]
    w = wrapper(net)
    rng = np.random.default_rng(seed)
    views = sample_views(norm, sizes)
    out = {}
    off = int(getattr(net, "offset", 2))
    for size in sizes:
        inputs = [*views.get(size, []),
                  ("random", rng.standard_normal((1, 1, *size)).astype(np.float32), np.log2(np.array([[2.5, 3.6, 2.5]], np.float32)))]
        key = "x".join(map(str, size))
        out[key] = {n: {"max_abs_diff": 0.0, "agreement_at_0.5": 1.0} for n in names}
        out[key]["inputs"] = [i[0] for i in inputs]
        for vid, x, sp in inputs:
            ctx, present = (rng.standard_normal((1, 1, *size)).astype(np.float32), np.ones((1, 1), np.float32)) \
                if vid == "random" else sample_context(norm, size, vid, off)
            args = feeds_of(net, x, sp, ctx, present)
            got = sess.run(names, dict(zip(input_names(net), args)))
            with torch.no_grad():
                ref = w(*[torch.from_numpy(a) for a in args])
            for n, g, r in zip(names, got, ref):
                r = r.numpy()
                if g.shape != r.shape:
                    raise AssertionError(f"{n}: onnx shape {g.shape} != torch {r.shape}")
                o = out[key][n]
                o["max_abs_diff"] = max(o["max_abs_diff"], float(np.abs(g - r).max()))
                o["agreement_at_0.5"] = min(o["agreement_at_0.5"], float(((g > 0.5) == (r > 0.5)).mean()))
    return out


def parity_failures(name, par, tol=None):
    """Outputs of one file whose parity numbers break ``PARITY_TOLERANCE`` (or ``tol``): a list of strings."""
    t = (tol or PARITY_TOLERANCE)[name]
    bad = []
    for size, outs in par.items():
        for n, p in outs.items():
            if n == "inputs":
                continue
            if p["max_abs_diff"] > t["max_abs_diff"] or p["agreement_at_0.5"] < t["agreement_at_0.5"]:
                bad.append(f"{name} {size} {n}: max_abs_diff {p['max_abs_diff']:.2e}, agreement {p['agreement_at_0.5']:.4f}")
    return bad


def export_run(rdir, out=None, sizes=((16, 64, 64), (16, 128, 128)), opset=18, tolerance=None, check=True):
    """Export a run (fp32 + fp16), check parity, write the JSON sidecar. Returns the sidecar dict. Raises
    ``ParityError`` (after writing the sidecar, which records the numbers) when parity breaks the tolerance."""
    net, cfg, ck = load_run(rdir)
    out = Path(out or Path(rdir) / "onnx")
    out.mkdir(parents=True, exist_ok=True)
    f32, f16 = out / "unet3d.onnx", out / "unet3d.fp16.onnx"
    how = export_onnx(webgpu_graph(net), f32, opset)      # parity below compares with the original net
    arch = cfg["model"].get("arch", "unet")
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
    if arch != "unet":                                        # issue #13 candidates (C2's metadata stays as it was)
        meta["hwseg.arch"] = arch
        meta["hwseg.inputs"] = ",".join(input_names(net))
    if has_context(net):
        meta["hwseg.context_offset"] = str(net.offset)
        meta["hwseg.context"] = (f"view {net.offset} pyramid levels coarser of the same center, same shape as x, "
                                 "normalized like x, zero outside it; present (batch, 1): 1 if that level exists and "
                                 "has data there, else 0 with context all zero (hwseg.train.datasets.BankViews.context_crop)")
    meta.update(task_metadata(net.heads, d))
    set_metadata(f32, meta)
    stripped = strip_provenance(f32)                      # issue #165: no build paths in published files
    to_fp16(f32, f16, FP32_OPS_TRANSFORMER if arch == "transformer" else FP32_OPS)
    strip_provenance(f16)
    tol = tolerance or PARITY_TOLERANCE
    report = {"exporter": how, "opset": opset, "multiple": list(net.multiple), "heads": list(net.heads),
              "inputs": input_names(net), "outputs": output_names(net.heads),
              "metadata": meta, "parity_tolerance": tol,
              "stripped": {"entries": stripped, "note": "doc_strings and node metadata (stack traces, source "
                                                        "locations) removed by strip_provenance (issue #165)"},
              "parity_inputs": "worst over the bank's public-sample middle planes (one per listed level, repeated along "
                               "z, normalized as data.norm; acquisition norm uses the view median and the median "
                               f"acquisition scale {MEDIAN_ACQ_SCALE}) and one fixed random patch", "files": {}}
    bad = []
    for p in (f32, f16):
        par = parity(net, p, sizes, norm=d["norm"])
        report["files"][p.name] = {"bytes": p.stat().st_size, "sha256": sha256(p), "parity": par}
        bad += parity_failures(p.name, par, tol)
    report["parity_ok"] = not bad
    import onnx
    nodes = [n.op_type for n in onnx.load(str(f32)).graph.node]
    wg = webgpu_support(f32)
    report["webgpu"] = {"conv_transpose_nodes": nodes.count("ConvTranspose"), "ops": sorted(set(nodes)),
                        "ort_web": wg["ort_web"], "ok": wg["ok"], "unverified_ops": wg["unverified_ops"],
                        "grouped_conv3d_nodes": wg["grouped_conv_3d"],
                        "note": "upsampling exported as 1x1x1 Conv + 3-D pixel shuffle (webgpu_graph), which "
                                "onnxruntime-web's WebGPU provider runs; the fp16 file needs the shader-f16 feature"}
    (out / "unet3d.onnx.json").write_text(json.dumps(report, indent=1))
    if bad and check:
        raise ParityError("ONNX parity outside tolerance:\n" + "\n".join(bad))
    return report


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.train.export", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run_dir")
    ap.add_argument("--out")
    ap.add_argument("--sizes", default="16x64x64,16x128x128,32x256x256")
    ap.add_argument("--opset", type=int, default=18)
    ap.add_argument("--no-check", action="store_true", help="write the files even if parity breaks the tolerance")
    a = ap.parse_args(argv)
    sizes = [tuple(int(v) for v in s.split("x")) for s in a.sizes.split(",")]
    rep = export_run(a.run_dir, a.out, sizes, a.opset, check=not a.no_check)
    print(json.dumps({k: v for k, v in rep.items() if k != "metadata"}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
