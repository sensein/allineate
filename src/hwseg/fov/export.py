"""ONNX export of the #158 CNN, for the browser runtime's ONNX path (#58).

Inputs ``x`` (1, 1, 128, 128): the view (a 128 x 128 resample of the field of view) normalized as ``data.view_norm``;
``logp`` (1, 1): ``models.logp_feature`` of the micrometers per input pixel. Output ``visible_prob`` (1, L): one
probability per label of ``labels.LABELS``, in that order. Exporter debug information (absolute paths) is removed
with ``hwseg.train.export.strip_provenance`` and the outputs are checked against PyTorch."""
from __future__ import annotations

import hashlib
import json
import os

import numpy as np
import torch

from ..train import export as TE
from . import labels as LB
from . import models as MO


class _Wrap(torch.nn.Module):
    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, x, logp):
        return torch.sigmoid(self.net(x, logp))


def sha256(path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def export(net, path, thresholds, sample=None, opset=18, meta=None) -> dict:
    """Export, strip, set metadata and check parity (max absolute difference over ``sample`` inputs and random
    ones). Returns the record (bytes, sha256, parity)."""
    import onnxruntime as ort
    net = net.float().cpu().eval()
    w = _Wrap(net).eval()
    x0, l0 = torch.zeros(1, 1, LB.VIEW_PX, LB.VIEW_PX), torch.zeros(1, 1)
    torch.onnx.export(w, (x0, l0), str(path), input_names=["x", "logp"], output_names=["visible_prob"],
                      opset_version=opset, dynamo=True, external_data=False)
    removed = TE.strip_provenance(path)
    md = {"hwseg.model": "fov_cnn", "hwseg.issue": "158", "hwseg.labels": ",".join(LB.IDS),
          "hwseg.thresholds": json.dumps({k: thresholds[k] for k in LB.IDS}),
          "hwseg.input": "x: (log(I+1) - p01) / max(p99 - p01, 0.5), clipped to [-1, 2], 128 x 128 view; "
                         f"logp: (log10(um per input pixel) - {MO.LOGP_CENTER}) / {MO.LOGP_SCALE}",
          "hwseg.training_data": "DANDI:000108 snapshot bank v1 train split (weak labels) and synthetic views",
          **(meta or {})}
    TE.set_metadata(path, md)
    so = ort.SessionOptions()
    so.intra_op_num_threads = so.inter_op_num_threads = 1
    sess = ort.InferenceSession(str(path), so, providers=["CPUExecutionProvider"])
    rng = np.random.default_rng(0)
    xs = [] if sample is None else list(sample)
    xs += [(rng.normal(0.4, 0.4, (1, 1, LB.VIEW_PX, LB.VIEW_PX)).astype(np.float32),
            np.array([[v]], np.float32)) for v in (-1.5, 0.0, 1.5)]
    worst, agree = 0.0, 1.0
    for x, lp in xs:
        with torch.no_grad():
            ref = w(torch.as_tensor(x), torch.as_tensor(lp)).numpy()
        got = sess.run(None, {"x": x, "logp": lp})[0]
        worst = max(worst, float(np.abs(ref - got).max()))
        thr = np.array([thresholds[k] for k in LB.IDS])
        agree = min(agree, float(((ref >= thr) == (got >= thr)).mean()))
    rec = dict(file=os.path.basename(path), bytes=os.path.getsize(path), sha256=sha256(path), opset=opset,
               provenance_entries_removed=removed, parity=dict(max_abs_diff=worst, decision_agreement=agree,
                                                               inputs=len(xs)),
               params=MO.n_params(net))
    if worst > 1e-4 or agree < 1.0:
        raise TE.ParityError(f"ONNX parity failed: {rec['parity']}")
    return rec
