"""Content gates (issue #6) for the programmed models, on real crops streamed from DANDI 000108 (never downloaded wholesale).

  python scripts/model_gates/content.py OUT.json [--models hier_cells,...] [--views 3]

Run it on a Slurm node (scripts/model_gates/run_content.sh). Uses the Python executors (hwseg.model / hwseg.hier_model), which
the JS CPU and WebGPU engines are tested against (demo/test/*gputest*.mjs, hier_cpu_test.mjs). Per model and view:

* empty:     foreground fraction on views with nothing to find: zeros, flat (median), dark (I x 0.002), saturated (min(I, q30)).
* intensity: IoU of the masks and object-density ratio between the original view and the view after a change of the RAW
             intensity (gain x0.25 / x4, gamma 0.5 / 2, log-contrast 0.5 / 2; uint16-quantised, as a different exposure would be).
* levels:    object density (cells: objects per mm^2) or foreground fraction (vessels, regions) of the same physical region at two
             adjacent pyramid levels.
Thresholds come from registry.json (gates.*); the result is pass/fail per gate plus every number behind it.
Flat (non-hierarchical) programs are fed what the viewer feeds them: the display image from the exposure program's window.
What this does NOT measure: agreement with any ground truth (none exists), behaviour on stains other than the reference strips,
the browser tiling (covered by coverage.mjs), and speed on the reference GPU (gpu_time.mjs)."""
import argparse
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import torch
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))
from hwseg.data import StreamedZarr, to_logI  # noqa: E402
from hwseg.exposure import display  # noqa: E402
from hwseg.hier import HierProgram, halo_vox, is_hier  # noqa: E402
from hwseg.hier_model import HierTransformer  # noqa: E402
from hwseg.model import Program, WiredTransformer  # noqa: E402
from hwseg.registry import get, load_registry  # noqa: E402

S3 = "https://dandiarchive.s3.amazonaws.com/zarr/"
torch.set_num_threads(int(__import__("os").environ.get("OMP_NUM_THREADS", "8")))


def load_prog(mid):
    idx = json.loads((ROOT / "demo/models/index.json").read_text())
    t = (ROOT / "demo/models" / idx[mid]["file"]).read_text()
    return HierProgram.from_json(t) if is_hier(t) else Program.from_json(t)


EXPO = None


def exposure_window(v):
    """recommendExposure (demo/seg.js) on the displayed plane: lo / hi / mean from the exposure program, gamma from the mean."""
    global EXPO
    EXPO = EXPO or WiredTransformer(load_prog("exposure"), torch.float32)
    z = v.shape[0] // 2
    o = EXPO.forward(torch.as_tensor(v[z:z + 1]), (1.0, 1.0, 1.0))
    lo, hi, mean = (float(o[k].reshape(-1)[0]) for k in ("lo", "hi", "mean"))
    hi = max(hi, lo + 0.5)
    um = min(max((mean - lo) / (hi - lo), 0.05), 0.95)
    return lo, hi, min(max(math.log(0.4) / math.log(um), 0.4), 2.5)


def run(prog, logI, sp):
    if isinstance(prog, HierProgram):
        o = HierTransformer(prog, torch.float32).forward(logI, sp)
    else:
        lo, hi, g = exposure_window(logI)
        o = WiredTransformer(prog, torch.float32).forward(torch.as_tensor(display(logI, lo, hi, gamma=g)), sp)
    return {k: v.numpy() for k, v in o.items() if hasattr(v, "numpy")}


def masks(task, o, z):
    if task == "regions":
        return {"tissue": o["tissue"][z] > 0.5, "wm": (o["WM"] if "WM" in o else o["wm"])[z] > 0.5}
    return {"seg": o["seg"][z] > 0.5}


def density(task, m, sp):
    """cells: 2-D objects per mm^2 on the displayed plane; other tasks: foreground fraction of the first mask."""
    k = next(iter(m))
    if task == "cells":
        n = ndimage.label(m[k])[1]
        return n / (m[k].size * sp[1] * sp[2] / 1e6)
    return float(m[k].mean())


def iou(a, b):
    u = (a | b).sum()
    return 1.0 if u == 0 else float((a & b).sum() / u)


def transforms(logI):
    I = np.expm1(logI.astype(np.float64)).clip(0)
    imax, m = max(I.max(), 1.0), np.median(logI)
    q = lambda a: np.log1p(np.clip(np.round(a), 0, 65535)).astype(np.float32)  # noqa: E731
    return {"gain x0.25": q(I * 0.25), "gain x4": q(I * 4), "gamma 0.5": q(imax * (I / imax) ** 0.5), "gamma 2": q(imax * (I / imax) ** 2),
            "logc 0.5": q(np.expm1(m + 0.5 * (logI - m))), "logc 2": q(np.expm1(m + 2 * (logI - m)))}


def empties(logI):
    I = np.expm1(logI.astype(np.float64)).clip(0)
    q = lambda a: np.log1p(np.clip(np.round(a), 0, 65535)).astype(np.float32)  # noqa: E731
    return {"zeros": np.zeros_like(logI), "flat": np.full_like(logI, float(np.median(logI))), "dark": q(I * 0.002), "saturated": q(np.minimum(I, np.quantile(I, 0.3)))}


def tissue_points(z, n):
    """n (y, x) level-0 points on tissue, from the middle plane of the coarsest level (a few KB streamed)."""
    lv = len(z.levels) - 2
    L = z.levels[lv]
    v = to_logI(z.crop(lv, (L.shape[0] // 2, L.shape[0] // 2 + 1), (0, L.shape[1]), (0, L.shape[2])))[0]
    t = v > np.quantile(v, 0.5) + 0.5 * (np.quantile(v, 0.98) - np.quantile(v, 0.5))
    ys, xs = np.nonzero(t)
    order = np.argsort(xs)
    pick = [order[int(len(order) * f)] for f in np.linspace(0.2, 0.8, n)]
    f = 2 ** lv
    return [(int(ys[i] * f + f // 2), int(xs[i] * f + f // 2)) for i in pick]


def crop(z, level, cz, cy, cx, nz, ny, nx):
    """log(I+1) crop of nz x ny x nx voxels at `level` centred on level-0 voxel (cz, cy, cx)."""
    L, f = z.levels[level], 2 ** level
    zc, yc, xc = cz // f, cy // f, cx // f
    a = lambda c, n, N: (max(0, min(N - n, c - n // 2)), max(0, min(N - n, c - n // 2)) + n)  # noqa: E731
    return to_logI(z.crop(level, a(zc, nz, L.shape[0]), a(yc, ny, L.shape[1]), a(xc, nx, L.shape[2]))), L.spacing_um


def planes(prog, sp, want):
    if isinstance(prog, HierProgram):
        hz = min(math.ceil(halo_vox(prog, sp)[0]), math.ceil(prog.meta.get("zhalo_um", 40) / sp[0]))
    else:
        hz = sum(max([math.ceil(h.radius_um[0] / sp[0]) for h in L.heads if h.radius_um is not None] or [0]) for L in prog.layers)
    return min(want + 2 * hz, 2 * want + 1) | 1


def gate_model(reg, m, strip, nviews):
    G, task, prog = reg["gates"], m["task"], load_prog(m["id"])
    z = StreamedZarr(S3 + strip["zarr"])
    for L in z.levels:          # arrays are (t, c, z, y, x)
        L.shape = tuple(L.shape[-3:])
    if task == "regions":
        lv_pairs, size = [(4, 5), (5, 6)], (None, 192)
    else:
        lv_pairs, size = [(0, 1)], (None, 192)
    pts = tissue_points(z, nviews)
    cz = z.levels[0].shape[0] // 2
    views, t_run = [], []
    for (cy, cx) in pts:
        rec = {"at_level0_zyx": [cz, cy, cx]}
        base_lv = lv_pairs[0][1] if task == "regions" else 0
        L = z.levels[base_lv]
        ny = min(size[1], L.shape[1]) if task != "regions" else L.shape[1]
        nx = size[1] if task != "regions" else min(L.shape[2], 512)
        sp = z.levels[base_lv].spacing_um
        nz = planes(prog, sp, 1 if task == "regions" else 3)
        v, sp = crop(z, base_lv, cz, cy, cx, min(nz, L.shape[0]), ny, nx)
        zc = v.shape[0] // 2
        t0 = time.time()
        o0 = run(prog, v, sp)
        t_run.append(time.time() - t0)
        m0 = masks(task, o0, zc)
        d0 = density(task, m0, sp)
        rec.update(level=base_lv, shape=list(v.shape), density=d0, fg={k: float(a.mean()) for k, a in m0.items()})
        rec["empty"] = {}
        for name, e in empties(v).items():
            me = masks(task, run(prog, e, sp), zc)
            rec["empty"][name] = max(float(a.mean()) for a in me.values())
        rec["intensity"] = {}
        for name, t in transforms(v).items():
            mt = masks(task, run(prog, t, sp), zc)
            rec["intensity"][name] = {"iou": min(iou(m0[k], mt[k]) for k in m0), "density_ratio": density(task, mt, sp) / d0 if d0 > 0 else None}
        rec["levels"] = []
        for (la, lb) in lv_pairs:
            La, Lb = z.levels[la], z.levels[lb]
            if task == "regions":   # the whole strip height, the same physical x range
                nxb = min(Lb.shape[2], 256)
                va, spa = crop(z, la, cz, La.shape[1] * 2 ** la // 2, cx, min(planes(prog, La.spacing_um, 1), La.shape[0]), La.shape[1], min(La.shape[2], 2 * nxb))
                vb, spb = crop(z, lb, cz, Lb.shape[1] * 2 ** lb // 2, cx, min(planes(prog, Lb.spacing_um, 1), Lb.shape[0]), Lb.shape[1], nxb)
            else:                   # 2x the voxels at the finer level = the same physical region
                va, spa = crop(z, la, cz, cy, cx, planes(prog, La.spacing_um, 3), 2 * size[1], 2 * size[1])
                vb, spb = crop(z, lb, cz, cy, cx, planes(prog, Lb.spacing_um, 3), size[1], size[1])
            ma, mb = masks(task, run(prog, va, spa), va.shape[0] // 2), masks(task, run(prog, vb, spb), vb.shape[0] // 2)
            da, db = density(task, ma, spa), density(task, mb, spb)
            rec["levels"].append({"levels": [la, lb], "density": [da, db], "ratio": (db / da) if da > 0 else None})
        views.append(rec)
        print(m["id"], json.dumps(rec)[:400], flush=True)
    # pass / fail against the declared thresholds
    e_max = max(v_["empty"][k] for v_ in views for k in v_["empty"])
    ious = [v_["intensity"][k]["iou"] for v_ in views for k in v_["intensity"]]
    drs = [v_["intensity"][k]["density_ratio"] for v_ in views for k in v_["intensity"]]
    lrs = [lr["ratio"] for v_ in views for lr in v_["levels"]]
    lo, hi = G["intensity"]["density_ratio"]
    llo, lhi = G["levels"]["density_ratio"]
    nonempty = all(v_["density"] > 0 for v_ in views)
    res = {
        "strip": f"{strip['stain']} {strip['sample']} strip {strip['chunk']} ({strip['zarr']})",
        "views": views,
        "gates": {
            "detects_something": {"pass": nonempty, "detail": "every reference view has a non-empty result (otherwise the other gates are vacuous)"},
            "empty": {"pass": e_max <= G["empty"]["max_foreground_fraction"], "worst_foreground_fraction": e_max, "threshold": G["empty"]["max_foreground_fraction"]},
            "intensity": {"pass": nonempty and min(ious) >= G["intensity"]["min_iou"] and all(d is not None and lo <= d <= hi for d in drs),
                          "min_iou": min(ious), "density_ratio_range": [min(d for d in drs if d is not None), max(d for d in drs if d is not None)] if any(d is not None for d in drs) else None,
                          "thresholds": {"min_iou": G["intensity"]["min_iou"], "density_ratio": [lo, hi]}},
            "levels": {"pass": nonempty and all(r is not None and llo <= r <= lhi for r in lrs), "ratios": lrs, "threshold": [llo, lhi]},
        },
        "cpu_seconds_per_view_python": float(np.median(t_run)),
    }
    res["pass"] = all(g["pass"] for g in res["gates"].values())
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--models", default="fable_blobs_v2,fable_vessels_v2,hier_cells,hier_vessels,hier_regions")
    ap.add_argument("--views", type=int, default=3)
    a = ap.parse_args()
    reg = load_registry()
    strips = json.loads((ROOT / "docs/models/gates/reference_strips.json").read_text())["strips"]
    out = json.loads(Path(a.out).read_text()) if Path(a.out).exists() else {}
    for mid in a.models.split(","):
        m = get(reg, mid)
        st = m["input"]["stains"][0]
        strip = next(s for s in strips if s["stain"] == ("LEC" if st == "CD31" else st))
        t0 = time.time()
        try:
            out[mid] = gate_model(reg, m, strip, a.views)
        except Exception as e:  # record the failure instead of losing the other models
            out[mid] = {"pass": False, "error": repr(e)[:500]}
        out[mid]["wall_seconds"] = time.time() - t0
        Path(a.out).write_text(json.dumps(out, indent=1, default=float) + "\n")
        print("==", mid, "pass" if out[mid]["pass"] else "FAIL", flush=True)


if __name__ == "__main__":
    main()
