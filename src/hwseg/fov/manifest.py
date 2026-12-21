"""Dataset manifests of issue #158: weak visibility labels for every snapshot-bank view, and synthetic view recipes.

``bank-manifests/v1/fov/views.csv.gz``: one row per bank view (3234), with its split (from ``splits.json`` through
``snapshot.split_of``; the held-out donor and slab stay held out), donor, acquisition, stain, level, pixel size, field
of view, the scale rule per label, and the weak label per label: 1, 0 or empty (unknown), with the source of each
decision. Weak sources (all ``kind`` = weak, so agreement with them is consistency):

* ``scale``: the label's scale rule fails, so the label is 0 at this view whatever the content;
* ``metadata``: DANDI 000108 metadata. Its sidecars say only ``BodyPart: BRAIN``, ``BodyPartDetails: Entire brain``
  for every sample, and ``samples.tsv`` has no region column, so metadata give no region per slab or sample. Coarse
  labels (brainstem, cerebellum) and the striatum are therefore unknown wherever their scale rule passes;
* ``strata``: the bank's heuristic tissue type and flags at the view centre (``snapshot.tissue_masks``, a ~100 um
  grid; cortex, white_matter, edge, sulci, vessels, empty, seam), which say what is at the centre, not what is in the
  whole view: a flag gives a positive, no flag gives unknown, except for views wholly inside the empty stratum;
* ``stain``: what the stain shows (cells for nuclear and cell-type stains, vessels for vessel stains, laminae by
  cytoarchitecture for YO and NN).

``bank-manifests/v1/fov/synth.csv.gz``: the synthetic views (``hwseg.fov.synth``), one row per seed, with its split
(synth_train or synth_test, disjoint seed ranges), its specimen group, drawn parameters and its truth (``kind`` =
synthetic, accuracy).

Rebuild: ``python -m hwseg.fov manifest`` (views, deterministic; a test compares the committed file with a rebuild)
and ``python -m hwseg.fov cache-synth`` (renders the synthetic views and writes their manifest; a test re-renders a
sample of seeds)."""
from __future__ import annotations

import csv
import gzip
import io
import json
import math
import os

from .. import snapshot as S
from . import labels as LB

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
BANK = os.path.join(ROOT, "bank-manifests", "v1")
OUT_DIR = os.path.join(BANK, "fov")
VIEWS = os.path.join(OUT_DIR, "views.csv.gz")
SYNTH = os.path.join(OUT_DIR, "synth.csv.gz")
SUMMARY = os.path.join(OUT_DIR, "summary.json")

CELL_STAINS = frozenset({"YO", "NN", "CR", "GFAP", "IBA1", "NPY", "PV", "SST"})   # nuclei, NeuN, cell-type markers
VESSEL_STAINS = frozenset({"LEC", "CD31"})
LAMINAR_STAINS = frozenset({"YO", "NN"})                                          # cytoarchitecture
TISSUE_FLAGS = frozenset({"cortex", "white_matter", "edge", "sulci", "vessels", "seam"})
EMPTY_UM = 500.0                     # config.json empty_um: the empty stratum is at least this far from tissue

# synthetic seeds: train and test never overlap; coarse and fine views have their own ranges
SYNTH_SPLITS = {"synth_train": dict(coarse=(0, 8000), fine=(1_000_000, 1_001_200)),
                "synth_test": dict(coarse=(9_000_000, 9_004_000), fine=(9_500_000, 9_500_400))}
SPECIMEN = 40                        # synthetic views per specimen group (grouped CV unit for synthetic views)


def _fmt(v):
    return "" if v is None else (f"{v:.6g}" if isinstance(v, float) else str(v))


def view_shape_yx(row):
    """(ny, nx) of a bank view (154 views at slab borders are shorter than 128 along y)."""
    sh = row.get("shape") or f"16x{LB.VIEW_PX}x{LB.VIEW_PX}"
    return tuple(int(v) for v in sh.split("x")[1:])


def weak_labels(row) -> tuple[dict, dict]:
    """({label: 1, 0 or None}, {label: source}) of one bank manifest row."""
    vy, vx = float(row["voxel_y_um"]), float(row["voxel_x_um"])
    p, fov = LB.pixel_um(vy, vx), LB.fov_um(vy, vx, view_shape_yx(row))
    flags = set(filter(None, row["tissue_flags"].split("|")))
    stain = S.normalize_stain(row["stain"])
    all_empty = flags == {"empty"} and fov / 2 <= EMPTY_UM      # the whole view lies in the empty stratum
    has_tissue = bool(flags & TISSUE_FLAGS)
    y, src = {}, {}
    for lab in LB.LABELS:
        k = lab.id
        if not LB.scale_visible(lab, p, fov):
            y[k], src[k] = 0, "scale"
            continue
        if k == "background":
            y[k], src[k] = (1, "strata") if all_empty else ((0, "strata") if has_tissue else (None, "unknown"))
            continue
        if all_empty:
            y[k], src[k] = 0, "strata"
            continue
        if k in ("whole_brain", "hemisphere", "brainstem", "cerebellum", "striatum"):
            y[k], src[k] = None, "metadata"                     # no region per slab or sample in the metadata
        elif k in ("cortex", "white_matter"):
            y[k], src[k] = (1, "strata") if k in flags else (None, "unknown")
        elif k == "laminae":
            y[k], src[k] = (1, "strata+stain") if "cortex" in flags and stain in LAMINAR_STAINS else (None, "unknown")
        elif k == "cells":
            y[k], src[k] = (1, "strata+stain") if has_tissue and stain in CELL_STAINS else (None, "unknown")
        elif k == "vessels":
            if has_tissue and stain in VESSEL_STAINS:
                y[k], src[k] = 1, "strata+stain"
            elif "vessels" in flags:
                y[k], src[k] = 1, "strata"
            else:
                y[k], src[k] = None, "unknown"
    return y, src


VIEW_COLS = ["view_id", "split", "donor", "subject", "stain", "sample", "acquisition", "level", "tissue",
             "tissue_flags", "voxel_y_um", "voxel_x_um", "um_per_px", "fov_um"]


def build_views(manifest=os.path.join(BANK, "manifest.csv.gz"), splits=None):
    rows = S.read_manifest_csv_gz(manifest)
    split = S.load_split(splits)
    out = []
    for r in rows:
        s = S.split_of(r, split)
        if s != r["split"]:
            raise ValueError(f"{r['view_id']}: manifest split {r['split']} but splits.json says {s}")
        vy, vx = float(r["voxel_y_um"]), float(r["voxel_x_um"])
        y, src = weak_labels(r)
        d = {c: r[c] for c in VIEW_COLS if c in r}
        d.update(um_per_px=LB.pixel_um(vy, vx), fov_um=LB.fov_um(vy, vx, view_shape_yx(r)))
        for lab in LB.LABELS:
            d[f"scale_{lab.id}"] = int(LB.scale_visible(lab, d["um_per_px"], d["fov_um"]))
        for k in LB.IDS:
            d[f"y_{k}"] = y[k]
            d[f"src_{k}"] = src[k]
        out.append(d)
    return out


def view_columns():
    return VIEW_COLS + [f"scale_{k}" for k in LB.IDS] + [f"y_{k}" for k in LB.IDS] + [f"src_{k}" for k in LB.IDS]


SYNTH_COLS = ["seed", "split", "kind", "group", "scene", "style", "um_per_px", "fov_um", "cx_mm", "cy_mm",
              "tissue_fraction"] + [f"y_{k}" for k in LB.IDS]


def write_csv_gz(path, rows, cols):
    """Deterministic gzip (mtime 0) of a CSV."""
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=cols, lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow({c: _fmt(r.get(c)) for c in cols})
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f, gzip.GzipFile(fileobj=f, mode="wb", mtime=0, filename="") as g:
        g.write(buf.getvalue().encode())


def read_csv_gz(path):
    with gzip.open(path, "rt") as f:
        return list(csv.DictReader(f))


def label_value(s):
    """A manifest cell as 1.0, 0.0 or NaN (unknown)."""
    return float("nan") if s in ("", None) else float(s)


def summarize(views, synth):
    def prev(rows, split):
        rs = [r for r in rows if r["split"] == split]
        out = {}
        for k in LB.IDS:
            v = [label_value(r[f"y_{k}"]) if isinstance(r[f"y_{k}"], str) else
                 (float("nan") if r[f"y_{k}"] is None else float(r[f"y_{k}"])) for r in rs]
            known = [x for x in v if not math.isnan(x)]
            out[k] = dict(n=len(rs), known=len(known), positives=int(sum(known)), negatives=int(len(known) - sum(known)),
                          prevalence_known=(sum(known) / len(known)) if known else None)
        return out
    return dict(issue=158, views=len(views), synthetic=len(synth),
                bank={s: prev(views, s) for s in ("train", "heldout_subject", "heldout_slab")},
                synthetic_splits={s: prev(synth, s) for s in SYNTH_SPLITS},
                sources=dict(scale="rule", metadata="weak (no region in DANDI 000108 metadata)", strata="weak",
                             stain="weak", synthetic="synthetic truth (accuracy on phantoms)"))


def build(out_dir=OUT_DIR):
    """Write views.csv.gz and summary.json (the synthetic manifest comes from ``data.cache_synth``, which renders the
    views; summary.json counts it when it exists)."""
    views = build_views()
    write_csv_gz(os.path.join(out_dir, "views.csv.gz"), views, view_columns())
    sp = os.path.join(out_dir, "synth.csv.gz")
    synth = read_csv_gz(sp) if os.path.exists(sp) else []
    with open(os.path.join(out_dir, "summary.json"), "w") as f:
        json.dump(summarize(views, synth), f, indent=1)
        f.write("\n")
    return views, synth
