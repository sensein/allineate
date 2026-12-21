"""Generator priors measured on the snapshot bank's train split (issue #157).

For the nuclear stains YO and NN, and LEC (a vessel stain: its grids and intensity levels serve the synthetic
vessel volumes and the nuclei detectors' negative check, issue #225), and each pyramid level, from the bank's **train** views only (the held-out
donor and slab are never read):

- voxel size (z, y, x) per donor at that level and the view intensity percentiles p01 / p50 / p99 (log(I + 1));
- from the interim nuclei rule (``hwseg.train.targets.nuclei_target``, a DoG bright-blob detector with a watershed),
  per view: instance count per mm^3 of tissue, the equivalent diameter of each instance (um), its apparent z / x
  extent ratio (the axial blur), the log contrast of instances against the surrounding tissue, and the spread of the
  tissue's log intensity outside instances (texture plus noise);
- the log level of present non-tissue voxels relative to the tissue median.

The rule statistics are kept per level cell (all donors and grids of that stain and level) and, under ``grids``, per
voxel grid: a level cell can mix grids of very different resolution (YO level 1 holds 4x level 1 at about 4.9 um and
15x level 1 at 0.67 um in-plane), so the generator pools sizes and densities by grid (``generator._prior``).

The rule is a weak label (source ``program``), and these numbers inherit its biases: its DoG scale (3.5 um) pulls
diameters towards about 5-10 um, it misses dim and touching nuclei (densities are lower bounds), and it is valid only
for YO and NN at in-plane voxels of at most 5.25 um. LEC is measured with the same rule for completeness; lectin
labels vessels and some cells, so its "instances" are bright puncta, not nuclei. The generator therefore uses these
priors as centres of wide randomization ranges (``generator.DOMAIN``), not as exact targets. Measured on the levels
where the rule is valid (in-plane voxel <= 5.25 um); intensity percentiles on every level.

    python -m hwseg.synth.priors --out train/synth/priors.json [data.bank_dir=...]
"""
from __future__ import annotations

import argparse
import json
import math
import os
from collections import defaultdict

import numpy as np

STAINS = ("YO", "NN", "LEC")
MAX_VOXEL_UM = 5.25
PRIORS_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(
    __file__))))), "train", "synth", "priors.json")


def _q(v):
    v = np.asarray([x for x in v if x is not None and np.isfinite(x)], float)
    if not v.size:
        return None
    q = np.percentile(v, [10, 25, 50, 75, 90])
    return dict(n=int(v.size), p10=float(q[0]), q1=float(q[1]), median=float(q[2]), q3=float(q[3]), p90=float(q[4]))


def view_stats(v, arrays, sp):
    """Rule statistics of one whole view (log intensity ``v``, target arrays with ``nuc_inst`` and ``tissue``)."""
    from scipy.ndimage import find_objects
    inst, tissue = arrays["nuc_inst"], arrays["tissue"].astype(bool)
    present = v > 0
    voxel_um3 = float(np.prod(sp))
    tvol_mm3 = tissue.sum() * voxel_um3 * 1e-9
    out = dict(tissue_fraction=float(tissue.mean()))
    bg = tissue & (inst == 0)
    if bg.sum() > 50:
        out["tissue_median"] = float(np.median(v[bg]))
        out["tissue_spread"] = float(np.subtract(*np.percentile(v[bg], [84, 16])) / 2)
    nt = present & ~tissue
    if nt.sum() > 50 and "tissue_median" in out:
        out["nontissue_offset"] = float(np.median(v[nt]) - out["tissue_median"])
    n = int(inst.max())
    if n == 0 or tvol_mm3 <= 0:
        out.update(count=0, density_per_mm3=0.0 if tvol_mm3 > 0 else None, diameters=[], z_over_x=[], contrast=None)
        return out
    counts = np.bincount(inst.ravel(), minlength=n + 1)[1:]
    diam = (6 * counts * voxel_um3 / math.pi) ** (1 / 3)
    zx = []
    for sl in find_objects(inst):
        if sl is None:
            continue
        ez, ex = (sl[0].stop - sl[0].start) * sp[0], (sl[2].stop - sl[2].start) * sp[2]
        if sl[0].start > 0 and sl[0].stop < inst.shape[0]:   # z extent is cut by the 16-plane view otherwise
            zx.append(ez / max(ex, 1e-6))
    fgv = v[inst > 0]
    out.update(count=n, density_per_mm3=n / tvol_mm3, diameters=diam.tolist(), z_over_x=zx,
               contrast=float(np.median(fgv) - out["tissue_median"]) if "tissue_median" in out else None)
    return out


def measure(cfg_overrides=(), max_views_per_cell=0, log=print):
    from .. import snapshot as S
    from ..train import config as C
    from ..train import datasets as D
    cfg = C.load_config(None, ["data.dense=[tissue, nuclei]", "data.norm=view", "data.target_cache=0",
                               f"data.nuclei_stains={list(STAINS)}", f"data.nuclei_max_voxel_um={MAX_VOXEL_UM}",
                               "model.name=unet3d", "model.heads=[tissue, nuclei]", *cfg_overrides])
    d = cfg["data"]
    split = S.load_split(d["splits"])
    rows = S.read_manifest_csv_gz(d["manifest"])
    train = D.select_rows(rows, split, "train", stains=STAINS)
    ds = D.BankViews(train, d["bank_dir"], dense=("tissue", "nuclei"), norm="view", train=True, split=split,
                     sums=D.read_sha256sums(d["sha256sums"]), verify=d["verify_shards"], target_cache=0,
                     target_opts=dict(nuclei_stains=STAINS, nuclei_max_voxel_um=MAX_VOXEL_UM))
    cells = defaultdict(lambda: defaultdict(list))
    per_grid = defaultdict(lambda: defaultdict(list))     # (stain, level, voxel) -> rule statistics of that grid
    seen = defaultdict(int)
    for j, r in enumerate(ds.rows):
        key = (r["stain"], int(r["level"]))
        c = cells[key]
        sp = D.spacing_of(r)
        c["voxel_um"].append(tuple(round(float(s), 5) for s in sp))
        c["donor"].append(r["donor"])
        for k in ("p01", "p50", "p99"):
            c[k].append(float(r[k]))
        if float(r["voxel_x_um"]) > MAX_VOXEL_UM or (max_views_per_cell and seen[key] >= max_views_per_cell):
            continue
        seen[key] += 1
        v = ds.view(j)
        arrays, _ = ds.view_targets(j, v, instances=True)
        st = view_stats(v, arrays, sp)
        for k in ("density_per_mm3", "contrast", "tissue_spread", "nontissue_offset", "tissue_fraction"):
            if st.get(k) is not None:
                c[k].append(st[k])
        c["diameters"] += st["diameters"]
        c["z_over_x"] += st["z_over_x"]
        c["count"].append(st["count"])
        g = per_grid[(*key, c["voxel_um"][-1])]
        for k in ("density_per_mm3", "contrast"):
            if st.get(k) is not None:
                g[k].append(st[k])
        g["diameters"] += st["diameters"]
        g["count"].append(st["count"])
        if (j + 1) % 100 == 0:
            log(f"{j + 1}/{len(ds.rows)} views")
    out = dict(source="snapshot bank v1, train split only", rule="hwseg.train.targets.nuclei_target (weak label)",
               max_voxel_um=MAX_VOXEL_UM, stains={})
    for (stain, level), c in sorted(cells.items()):
        vox = sorted(set(c["voxel_um"]))
        cell = dict(views=len(c["p50"]), rule_views=len(c["count"]), donors=sorted(set(c["donor"])), voxel_um=vox,
                    p01=_q(c["p01"]), p50=_q(c["p50"]), p99=_q(c["p99"]))
        if c["count"]:
            cell.update(instances=int(sum(c["count"])), density_per_mm3=_q(c["density_per_mm3"]),
                        diameter_um=_q(c["diameters"]), z_over_x=_q(c["z_over_x"]), contrast_log=_q(c["contrast"]),
                        tissue_spread_log=_q(c["tissue_spread"]), nontissue_offset_log=_q(c["nontissue_offset"]),
                        tissue_fraction=_q(c["tissue_fraction"]))
        grid_stats = {}
        for (s_, l_, vox_g), g in sorted(per_grid.items()):
            if (s_, l_) == (stain, level) and g["count"]:
                grid_stats[grid_key(vox_g)] = dict(voxel_um=list(vox_g), rule_views=len(g["count"]),
                                                   instances=int(sum(g["count"])),
                                                   density_per_mm3=_q(g["density_per_mm3"]),
                                                   diameter_um=_q(g["diameters"]), contrast_log=_q(g["contrast"]))
        if grid_stats:
            cell["grids"] = grid_stats
        out["stains"].setdefault(stain, {})[str(level)] = cell
    return out


def grid_key(vox) -> str:
    """Key of a voxel grid (z, y, x um) in a cell's ``grids``."""
    return "x".join(f"{float(v):.5g}" for v in vox)


def load(path=PRIORS_PATH) -> dict:
    with open(path) as f:
        return json.load(f)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.synth.priors", description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", default=PRIORS_PATH)
    ap.add_argument("--max-views-per-cell", type=int, default=0)
    ap.add_argument("overrides", nargs="*")
    a = ap.parse_args(argv)
    res = measure(a.overrides, a.max_views_per_cell)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w") as f:
        json.dump(res, f, indent=1, sort_keys=True)
    print(json.dumps({s: {lv: dict(n=c.get("instances"), d=(c.get("diameter_um") or {}).get("median"),
                                   rho=(c.get("density_per_mm3") or {}).get("median"))
                          for lv, c in cs.items()} for s, cs in res["stains"].items()}, indent=1))


if __name__ == "__main__":
    main()
