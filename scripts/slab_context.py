"""Slab context maps for the issue #17 region heads (hwseg.train.context): one file per snapshot-bank acquisition.

  fetch    python scripts/slab_context.py fetch --bank BANK --out OUT --task N     (Slurm array task; restart safe)
  rebuild  python scripts/slab_context.py rebuild --out OUT [--task N]             (rules again on the stored volume)
  index    python scripts/slab_context.py index --out OUT                          (index.json + SHA256SUMS)
  sheet    python scripts/slab_context.py sheet --out OUT                          (one PNG per acquisition)

``fetch`` streams the whole slab of one acquisition at the context level (about 40 um in-plane) from DANDI 000108,
with the same strips as the bank (re-acquired and misplaced strips dropped), checks that the bank's views at that
level are crops of it (frame alignment), and writes OUT/<sha16>.npz (labels, depth, the float16 log volume, meta) and
OUT/parts/part-XXXX.json. Run it as ``bash scripts/slab_context.sh`` on ORCD.
"""
import argparse
import json
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
from hwseg import snapshot as S  # noqa: E402
from hwseg.train import context as X  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def plan_tasks(bank):
    p = os.path.join(bank, "plan.json")
    if os.path.exists(p):
        with open(p) as f:
            return json.load(f)["tasks"]
    with open(os.path.join(ROOT, "demo", "assets.json")) as f:
        assets = json.load(f)
    cfg = S.load_config(os.path.join(ROOT, "bank-manifests", "v1", "config.json"))
    return S.make_plan(assets, cfg)[0]["tasks"]


def open_slab(t, base):
    """The bank's slab of task t (hwseg.snapshot.sample_task): misplaced strips dropped, then reopened."""
    from hwseg.data import StreamedSlab
    slab = StreamedSlab(t["zarrs"], equalize=True, base=base)
    bad = S.misplaced_strips(slab)
    if bad:
        keep = [z for i, z in enumerate(slab.ids) if i not in bad]
        slab = StreamedSlab(keep, equalize=True, base=base)
    return slab


def alignment_check(rows, bank, lv, vol, L):
    """Max abs difference between the bank's views at level lv and the same boxes of the streamed volume."""
    out = []
    z = None
    for r in rows:
        if int(r["level"]) != lv:
            continue
        z = z or np.load(os.path.join(bank, r["shard"]))
        box = [tuple(int(v) for v in b.split(":")) for b in r["box"].split(";")]
        a = z[r["array_key"]].astype(np.float32)
        b = vol[box[0][0]:box[0][1], box[1][0]:box[1][1], box[2][0]:box[2][1]].astype(np.float16).astype(np.float32)
        if a.shape == b.shape:
            out.append(float(np.abs(a - b).max()))
    return {"level": lv, "n_views": len(out), "max_abs_diff": max(out) if out else None}


def build_maps(v, sp, stain, key, extra):
    labels, depth, stats = X.context_maps(v, sp, stain)
    meta = dict(extra, key=key, stain=stain, version=X.CONTEXT_VERSION, params=X.CONTEXT_DEFAULTS,
                region_stains=list(X.REGION_STAINS), stats=stats, shape=list(v.shape))
    return labels, depth, meta


def cmd_fetch(a):
    tasks = plan_tasks(a.bank)
    rows_all = S.read_manifest_csv_gz(os.path.join(a.bank, "manifest.csv.gz"))
    os.makedirs(os.path.join(a.out, "parts"), exist_ok=True)
    ids = range(a.task, len(tasks), a.stride) if a.stride else [a.task]
    for i in ids:
        t = tasks[i]
        part_p = os.path.join(a.out, "parts", f"part-{t['task']:04d}.json")
        if os.path.exists(part_p) and not a.force:
            print(f"task {i}: done already")
            continue
        t0 = time.time()
        slab = open_slab(t, a.base)
        lv = X.context_level(slab.levels, X.CONTEXT_DEFAULTS["target_um"], X.CONTEXT_DEFAULTS["max_voxels"])
        L = slab.levels[lv]
        v = slab.crop(lv, (0, L.shape[0]), (0, L.shape[1]), (0, L.shape[2]))
        rows = [r for r in rows_all if f"{r['subject']}|{r['stain']}|{r['sample']}|{r['acquisition']}" == t["key"]]
        extra = dict(task=t["task"], split=t["split"], level=lv, tr=[float(x) for x in L.tr],
                     spacing_um=[float(x) for x in L.spacing_um], strips=list(slab.ids), source="DANDI:000108",
                     alignment=alignment_check(rows, a.bank, lv, v, L), provenance=S.provenance())
        labels, depth, meta = build_maps(v, L.spacing_um, t["stain"], t["key"], extra)
        fname = X.file_name(t["key"])
        sha = X.save(os.path.join(a.out, fname), labels, depth, v, meta)
        part = dict(task=t["task"], key=t["key"], file=fname, sha256=sha, seconds=round(time.time() - t0, 1),
                    **{k: meta[k] for k in ("split", "stain", "level", "spacing_um", "shape", "alignment", "stats")})
        with open(part_p + ".tmp", "w") as f:
            json.dump(part, f, indent=1)
        os.replace(part_p + ".tmp", part_p)
        print(json.dumps({k: part[k] for k in ("task", "key", "level", "shape", "alignment", "seconds")}))
        print(json.dumps(meta["stats"]))


def cmd_rebuild(a):
    """Apply the current rules to the stored volumes (no network): for iterating on rule parameters."""
    parts = sorted(os.listdir(os.path.join(a.out, "parts")))
    for pn in parts:
        with open(os.path.join(a.out, "parts", pn)) as f:
            part = json.load(f)
        if a.task is not None and part["task"] != a.task:
            continue
        path = os.path.join(a.out, part["file"])
        with np.load(path) as z:
            v, old = z["v"].astype(np.float32), json.loads(str(z["meta"]))
        keep = {k: old[k] for k in ("task", "split", "level", "tr", "spacing_um", "strips", "source", "alignment",
                                    "provenance")}
        keep["rebuilt"] = S.provenance()
        labels, depth, meta = build_maps(v, old["spacing_um"], old["stain"], old["key"], keep)
        part["sha256"] = X.save(path, labels, depth, v, meta)
        part["stats"] = meta["stats"]
        with open(os.path.join(a.out, "parts", pn), "w") as f:
            json.dump(part, f, indent=1)
        print(part["task"], part["key"], json.dumps(meta["stats"]))


def cmd_index(a):
    parts = []
    for pn in sorted(os.listdir(os.path.join(a.out, "parts"))):
        with open(os.path.join(a.out, "parts", pn)) as f:
            parts.append(json.load(f))
    idx = {"version": X.CONTEXT_VERSION, "params": X.CONTEXT_DEFAULTS, "region_stains": list(X.REGION_STAINS),
           "codes": X.CODES, "source": "DANDI:000108 (CC-BY-4.0), snapshot bank v1 acquisitions",
           "acquisitions": {p["key"]: {k: p[k] for k in ("file", "sha256", "task", "split", "stain", "level",
                                                         "spacing_um", "shape", "alignment", "stats")}
                            for p in parts}}
    with open(os.path.join(a.out, "index.json"), "w") as f:
        json.dump(idx, f, indent=1, sort_keys=True)
    with open(os.path.join(a.out, "SHA256SUMS"), "w") as f:
        for p in sorted(parts, key=lambda p: p["file"]):
            f.write(f"{p['sha256']}  {p['file']}\n")
    ok = sum(p["stats"].get("regions", False) for p in parts)
    print(f"{len(parts)} acquisitions, {ok} with region and depth maps")


def cmd_sheet(a):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import ListedColormap
    os.makedirs(os.path.join(a.out, "sheet"), exist_ok=True)
    cmap = ListedColormap(["black", "#30304a", "#3b8bd0", "#f0a030", "#e8e8f0", "#60c080"])
    for pn in sorted(os.listdir(os.path.join(a.out, "parts"))):
        with open(os.path.join(a.out, "parts", pn)) as f:
            part = json.load(f)
        with np.load(os.path.join(a.out, part["file"])) as z:
            v, lab, dep = z["v"].astype(np.float32), z["labels"], z["depth"].astype(np.float32)
        core = part["stats"].get("core_planes") or list(range(v.shape[0]))
        zs = [core[int(f * (len(core) - 1))] for f in (0.0, 0.5, 1.0)]
        fig, ax = plt.subplots(3, 3, figsize=(12, 10))
        for i, zc in enumerate(zs):
            pres = v[zc] > 0
            lo, hi = np.percentile(v[zc][pres], [1, 99.5]) if pres.any() else (0, 1)
            ax[i, 0].imshow(v[zc], cmap="gray", vmin=lo, vmax=hi)
            ax[i, 1].imshow(lab[zc], cmap=cmap, vmin=0, vmax=5, interpolation="nearest")
            ax[i, 2].imshow(np.ma.masked_invalid(dep[zc]), cmap="viridis", vmin=0, vmax=1)
            ax[i, 0].set_ylabel(f"z {zc}")
        ax[0, 0].set_title(f"{part['key']} L{part['level']}", fontsize=8)
        ax[0, 1].set_title("ext / enclosed / cortex / WM / tissue", fontsize=8)
        ax[0, 2].set_title("relative depth (0 pia, 1 WM)", fontsize=8)
        for x in ax.ravel():
            x.set_xticks([])
            x.set_yticks([])
        fig.suptitle(json.dumps(part["stats"])[:220], fontsize=7)
        fig.tight_layout()
        fig.savefig(os.path.join(a.out, "sheet", f"task-{part['task']:04d}.png"), dpi=60)
        plt.close(fig)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = ap.add_subparsers(dest="cmd", required=True)
    p = sp.add_parser("fetch")
    p.add_argument("--bank", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--task", type=int, required=True)
    p.add_argument("--stride", type=int, default=0)
    p.add_argument("--base", default="https://dandiarchive.s3.amazonaws.com/zarr/")
    p.add_argument("--force", action="store_true")
    p = sp.add_parser("rebuild")
    p.add_argument("--out", required=True)
    p.add_argument("--task", type=int)
    for name in ("index", "sheet"):
        sp.add_parser(name).add_argument("--out", required=True)
    a = ap.parse_args(argv)
    {"fetch": cmd_fetch, "rebuild": cmd_rebuild, "index": cmd_index, "sheet": cmd_sheet}[a.cmd](a)


if __name__ == "__main__":
    main()
