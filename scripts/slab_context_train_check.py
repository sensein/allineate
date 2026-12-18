"""Train-split-only check of the slab-context rule choices (issue #17; review of PR #60, must-fix 1).

    python scripts/slab_context_train_check.py --store $HWSEG_WORK/slab-context/v1 --out train_check.json [--jobs 8]

The region rules of ``hwseg.train.context`` were first written and checked while maps of held-out acquisitions were on
screen (the polarity evidence cited the held-out slab MITU01 156; a per-plane high-pass was judged on held-out slabs).
This script re-derives each choice from the **train-split acquisitions of the store only**: it reads the index, keeps
the acquisitions whose ``split`` is ``train`` and never opens another file (``train_keys`` refuses held-out keys). It
reports, as JSON:

1. ``extent_gate``: the in-plane tissue extent of every train acquisition of a region stain, and the threshold the
   pre-declared rule gives: the geometric mean of the two sides of the largest gap (in log extent) between those
   values. Any threshold inside the gap gates the train acquisitions identically.
2. ``pial_gate``: the pial cortex fraction of every train acquisition that passes the extent gate (the gate
   ``min_pial_cortex`` was set before any slab map existed; the train values show how far they are from it).
3. ``polarity``: per train acquisition, which class the outer-class rule calls cortex, and its mean log intensity
   against white matter's.
4. ``co_channels``: co-acquired train acquisitions (same subject, sample and acquisition time, other stain, same grid):
   the mean log intensity of each channel inside the other channel's cortex and white matter. If the outer class is
   darker in every channel on the same voxels, the contrast is not the stain's target.
5. ``high_pass``: the per-plane high-pass that was tried (4 and 6 mm; islands of 0.5 and 2 mm^2) against the current
   rule, on every train acquisition of a region stain, with the decision rule below.

Decision rule for the high-pass, declared before this script was first run: a variant replaces the current rule only
if, over the train acquisitions of region stains that pass the extent gate, (a) none of them fails a gate that it
passes now, (b) the median pial cortex fraction does not fall, (c) the median share of cortex with a plausible
thickness (``depth_valid_fraction_of_cortex``) rises by at least 0.05, and (d) the median of the white-matter share in
the largest component of its plane (area-weighted over core planes) does not fall by more than 0.05. Otherwise the
current rule (no high-pass) stays.
"""
import argparse
import json
import math
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
from hwseg.train import context as X  # noqa: E402

HIGH_PASS = [{"name": "hp4mm", "um": 4000.0, "min_region_mm2": 0.5}, {"name": "hp6mm", "um": 6000.0, "min_region_mm2": 0.5},
             {"name": "hp6mm-islands2", "um": 6000.0, "min_region_mm2": 2.0}]


def train_keys(index):
    """Keys of the store's train acquisitions; anything else is never opened."""
    keys = sorted(k for k, e in index["acquisitions"].items() if e.get("split") == "train")
    assert all(index["acquisitions"][k]["split"] == "train" for k in keys)
    return keys


def gap_threshold(values):
    """Geometric mean of the sides of the largest gap between sorted positive values in log space: (threshold, lo, hi)."""
    v = sorted(float(x) for x in values)
    if len(v) < 2:
        raise ValueError("need at least two values")
    gaps = [(math.log(b) - math.log(a), a, b) for a, b in zip(v, v[1:])]
    _, lo, hi = max(gaps)
    return math.sqrt(lo * hi), lo, hi


def wm_largest_share(labels, core):
    """Area-weighted mean over core planes of the white-matter share in the plane's largest white-matter component."""
    from scipy.ndimage import label
    num = den = 0.0
    for z in core:
        wm = labels[z] == X.WM
        n = int(wm.sum())
        if not n:
            continue
        lab, k = label(wm)
        big = int(np.bincount(lab.ravel())[1:].max()) if k else 0
        num += big
        den += n
    return round(num / den, 4) if den else None


def high_pass_maps(v, sp, stain, um, min_region_mm2):
    """The per-plane high-pass that was tried: tissue intensity minus its in-plane smoothed background (sigma ``um``),
    then the rules unchanged (tissue kept as it was)."""
    from scipy.ndimage import gaussian_filter
    tis, _ = X.tissue_mask(v)
    m = tis.astype(np.float32)
    sig = np.array([0.0, um / sp[1], um / sp[2]])
    bg = gaussian_filter(v * m, sig) / np.maximum(gaussian_filter(m, sig), 1e-6)
    vh = np.where(tis, v - bg + 10.0, np.minimum(v, 1.0)).astype(np.float32)
    vh[v <= 0] = 0.0
    return X.context_maps(vh, sp, stain, {"min_region_mm2": min_region_mm2})


def summary(labels, stats):
    core = stats.get("core_planes") or []
    return {"regions": bool(stats.get("regions")), "gate": stats.get("gate"),
            "pial_cortex_fraction": stats.get("pial_cortex_fraction"),
            "depth_valid_fraction_of_cortex": stats.get("depth_valid_fraction_of_cortex"),
            "wm_largest_component_share": wm_largest_share(labels, core) if stats.get("regions") else None}


def check_one(store, key, entry, variants=True):
    with np.load(os.path.join(store, entry["file"])) as z:
        v, labels = z["v"].astype(np.float32), z["labels"]
    sp = np.asarray(entry["spacing_um"], float)
    st = entry["stats"]
    out = {"key": key, "stain": entry["stain"], "current": summary(labels, st)}
    if st.get("regions"):
        cx, wm = labels == X.CORTEX, labels == X.WM
        out["polarity"] = {"outer_class": "darker" if st.get("polarity", 1) < 0 else "brighter",
                           "mean_log_cortex": round(float(v[cx].mean()), 4), "mean_log_wm": round(float(v[wm].mean()), 4)}
    if variants and st.get("regions") is not None and entry["stain"] in X.REGION_STAINS and "gate" not in st:
        for hp in HIGH_PASS:
            lab, _, s2 = high_pass_maps(v, sp, entry["stain"], hp["um"], hp["min_region_mm2"])
            out[hp["name"]] = summary(lab, s2)
    return out


def co_channels(store, index, keys):
    """Pairs of train acquisitions with the same subject, sample and acquisition time (other stains), same grid."""
    groups: dict = {}
    for k in keys:
        subj, stain, sample, acq = k.split("|")
        groups.setdefault((subj, sample, acq), []).append(k)
    out = []
    for g in groups.values():
        reg = [k for k in g if index["acquisitions"][k]["stats"].get("regions")]
        for a in reg:
            for b in g:
                if a == b:
                    continue
                ea, eb = index["acquisitions"][a], index["acquisitions"][b]
                if ea["shape"] != eb["shape"] or not np.allclose(ea["spacing_um"], eb["spacing_um"]):
                    continue
                with np.load(os.path.join(store, ea["file"])) as za, np.load(os.path.join(store, eb["file"])) as zb:
                    la, vb = za["labels"], zb["v"].astype(np.float32)
                cx, wm = (la == X.CORTEX) & (vb > 0), (la == X.WM) & (vb > 0)
                out.append({"labels_from": a, "intensity_of": b, "mean_log_in_cortex": round(float(vb[cx].mean()), 4),
                            "mean_log_in_wm": round(float(vb[wm].mean()), 4),
                            "cortex_darker": bool(vb[cx].mean() < vb[wm].mean())})
    return out


def decide(rows):
    """The pre-declared high-pass decision (module doc) over the train rows that pass the gates now."""
    base = [r for r in rows if r["current"]["regions"]]
    med = lambda xs: float(np.median([x for x in xs if x is not None])) if any(x is not None for x in xs) else None  # noqa: E731
    cur = {m: med([r["current"][m] for r in base]) for m in
           ("pial_cortex_fraction", "depth_valid_fraction_of_cortex", "wm_largest_component_share")}
    out = {"n_acquisitions": len(base), "current": cur, "variants": {}}
    for hp in HIGH_PASS:
        h = [r[hp["name"]] for r in base if hp["name"] in r]
        v = {m: med([x[m] for x in h]) for m in cur}
        lost = [r["key"] for r in base if hp["name"] in r and not r[hp["name"]]["regions"]]
        ok = (not lost and v["pial_cortex_fraction"] >= cur["pial_cortex_fraction"]
              and v["depth_valid_fraction_of_cortex"] >= cur["depth_valid_fraction_of_cortex"] + 0.05
              and v["wm_largest_component_share"] >= cur["wm_largest_component_share"] - 0.05)
        out["variants"][hp["name"]] = {**v, "lost_regions": lost, "adopt": bool(ok)}
    out["decision"] = next((n for n, r in out["variants"].items() if r["adopt"]), "current rule (no high-pass)")
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--store", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--jobs", type=int, default=4)
    a = ap.parse_args(argv)
    with open(os.path.join(a.store, "index.json")) as f:
        index = json.load(f)
    keys = train_keys(index)
    acq = index["acquisitions"]
    reg = [k for k in keys if acq[k]["stain"] in X.REGION_STAINS]
    ext = {k: min(acq[k]["stats"]["tissue_extent_mm"]) for k in reg}
    thr, lo, hi = gap_threshold(ext.values())
    passing = [k for k in reg if ext[k] >= thr]
    with ProcessPoolExecutor(a.jobs) as ex:
        rows = list(ex.map(check_one, [a.store] * len(reg), reg, [acq[k] for k in reg]))
    res = {"note": "train-split acquisitions only (review of PR #60): nothing from heldout_subject or heldout_slab "
                   "was read", "acquisitions_read": keys, "params": index.get("params"),
           "extent_gate": {"min_extent_mm_train": {k: round(v, 1) for k, v in sorted(ext.items())},
                           "rule": "geometric mean of the sides of the largest log gap", "threshold_mm": round(thr, 2),
                           "gap_mm": [lo, hi], "current_min_extent_mm": index["params"]["min_extent_mm"],
                           "current_inside_gap": lo < index["params"]["min_extent_mm"] <= hi},
           "pial_gate": {"pial_cortex_fraction_train": {k: acq[k]["stats"].get("pial_cortex_fraction") for k in passing},
                         "current_min_pial_cortex": index["params"]["min_pial_cortex"]},
           "polarity": {r["key"]: r.get("polarity") for r in rows},
           "co_channels": co_channels(a.store, index, keys),
           "high_pass": {"rows": rows, "decision": decide(rows)}}
    with open(a.out, "w") as f:
        json.dump(res, f, indent=1)
    print(json.dumps({k: res[k] for k in ("extent_gate", "co_channels")}, indent=1))
    print(json.dumps(res["high_pass"]["decision"], indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
