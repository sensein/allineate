"""Label-efficiency and robustness report of the self-supervised pretraining study (issue #14).

    python -m hwseg.train.ssl_report groups RUN_DIR [RUN_DIR ...]
        per-stain and per-level agreement with the rule-made targets on the held-out splits, from each run's final
        checkpoint, written to RUN_DIR/eval_groups.json (the training loop's eval.json has only the totals)
    python -m hwseg.train.ssl_report summary RUN_DIR [...] --json OUT.json --figure OUT.png --markdown OUT.md
        one row per (run, held-out split) from eval.json and eval_groups.json, the label-efficiency figure and
        tables (sweep, transfer to unlabeled stains or levels, frozen encoder)
    python -m hwseg.train.ssl_report tables RUN_DIR [...] --doc docs/models/SSL-PRETRAINING.md [--check]
        rewrite (or, with --check, compare) the doc's SWEEP, TRANSFER and FROZEN tables, between their
        <!-- NAME --> markers, from the runs; the run records in docs/models/runs/ssl-* are enough:

        python -m hwseg.train.ssl_report tables docs/models/runs/ssl-ft-* --doc docs/models/SSL-PRETRAINING.md --check

Every number is agreement with rule-made weak labels (source program) or self-consistency. No human labels exist:
**nothing here is accuracy** (docs/labels/DECISION-pseudo-labels.md)."""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import numpy as np

NOTE = ("Agreement with the rule-made targets of hwseg.train.targets (weak labels of source program) and "
        "self-consistency; not accuracy: there are no human labels yet.")
INITS = {"scratch": "from scratch", "ssl-mae": "MAE", "ssl-mae-xscale": "MAE + cross-scale"}


# ---------------------------------------------------------------------------------------------- per-group eval


def _binary(c):
    tp, fp, fn, _ = (int(v) for v in c)
    return 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None


def group_report(net, ds, device, amp=None):
    """Per-view agreement with the rule targets (tissue Dice; nuclei foreground Dice and instance matches where the
    nuclei rule is valid), summed by stain and by level."""
    from ..labels import instance_agreement
    from . import dense_eval as DE
    from . import targets as T
    recs = []
    for j in range(len(ds.rows)):
        x, arrays, weights, sp = ds.full_view(j)
        pred = DE.predict(net, x, sp, device, amp)
        m = arrays["present"] > 0
        r = {"stain": ds.rows[j]["stain"], "level": str(int(ds.rows[j]["level"]))}
        if m.any() and "tissue" in pred and "tissue" in arrays:
            r["tissue"] = DE._counts(pred["tissue"][m] > 0.5, arrays["tissue"][m] > 0)
        if m.any() and "nuc_fg" in pred and weights.get("w_nuc", 0) > 0:
            r["nuclei"] = DE._counts(pred["nuc_fg"][m] > 0.5, arrays["nuc_fg"][m] > 0)
            ag = instance_agreement(arrays["nuc_inst"], T.decode_instances(pred["nuc_fg"], pred["nuc_dist"], sp))
            r["inst"] = np.array([ag["matched"], ag["unmatched_b"], ag["unmatched_a"]])
        recs.append(r)
    out = {}
    for key in ("stain", "level"):
        g: dict = {}
        for r in recs:
            a = g.setdefault(r[key], {"n_views": 0, "tissue": np.zeros(4, np.int64), "nuclei": np.zeros(4, np.int64),
                                      "inst": np.zeros(3, np.int64), "n_nuclei_views": 0})
            a["n_views"] += 1
            for k in ("tissue", "nuclei", "inst"):
                if k in r:
                    a[k] += r[k]
            a["n_nuclei_views"] += "nuclei" in r
        out[f"by_{key}"] = {k: {"n_views": a["n_views"], "tissue_dice": _binary(a["tissue"]),
                                "n_nuclei_views": a["n_nuclei_views"],
                                "nuclei_dice": _binary(a["nuclei"]) if a["n_nuclei_views"] else None,
                                "nuclei_instance_f1": (2 * a["inst"][0] / (2 * a["inst"][0] + a["inst"][1] + a["inst"][2])
                                                       if a["inst"].sum() else None)}
                            for k, a in sorted(g.items())}
    return out


def groups(rdir, device=None, log=print):
    """Write RUN_DIR/eval_groups.json from the run's newest checkpoint."""
    import torch
    import yaml

    from . import datasets as D
    from . import model as MD
    from .loop import latest_checkpoint
    from . import config as C
    rdir = Path(rdir)
    # the run's config with the defaults of keys added since it ran (they default to the behavior it trained with)
    cfg = C.load_config(None, [yaml.safe_load((rdir / "config.yaml").read_text())])
    device = device or torch.device("cuda" if torch.cuda.is_available() else "cpu")
    amp = torch.bfloat16 if device.type == "cuda" and cfg["train"]["amp"] == "bf16" else None
    ck = latest_checkpoint(rdir)
    st = torch.load(ck, map_location=device, weights_only=True)
    net = MD.build(cfg, len(D.TISSUES)).to(device)
    net.load_state_dict(st["model"])
    net.eval()
    from .loop import _git
    rep = {"step": int(st["step"]), "checkpoint": ck.name, "code_commit": _git("rev-parse", "HEAD"),
           "code_tree": _git("rev-parse", "HEAD:src"), "note": NOTE, "splits": {}}
    for which in cfg["data"]["eval_splits"]:
        rep["splits"][which] = group_report(net, D.build(cfg, which), device, amp)
        log(f"{rdir.name} {which}: " + json.dumps({k: v["tissue_dice"] for k, v in rep["splits"][which]["by_stain"].items()}))
    tmp = rdir / "eval_groups.json.tmp"
    tmp.write_text(json.dumps(rep, indent=1))
    os.replace(tmp, rdir / "eval_groups.json")
    return rep


# ---------------------------------------------------------------------------------------------- summary


def init_of(cfg):
    """scratch, or the pretraining run's config name (ssl-mae, ssl-mae-xscale) from the init checkpoint's path."""
    ck = (cfg.get("init") or {}).get("checkpoint") or ""
    if not ck:
        return "scratch"
    run = Path(ck).parent.parent.name                         # .../runs/<name>-<id>/checkpoints/ckpt-*.pt
    return "ssl-mae-xscale" if run.startswith("ssl-mae-xscale") else "ssl-mae" if run.startswith("ssl-mae") else run


def _mean(v):
    v = [x for x in v if x is not None]
    return float(np.mean(v)) if v else None


def _seeds(r):
    """(label seed, training seed): which views keep labels, and the fine-tuning run's own seed."""
    return r["label_seed"], r.get("train_seed", 0)


def _sweep(rows):
    """The label-efficiency sweep: all stains and levels labeled (a random share of the views), nothing frozen."""
    return [r for r in rows if not r["label_stains"] and not r["label_levels"] and not r.get("frozen")]


def rows_of(rdir):
    """One summary row per held-out split of a finished fine-tuning run."""
    import yaml
    rdir = Path(rdir)
    cfg = yaml.safe_load((rdir / "config.yaml").read_text())
    prov = json.loads((rdir / "run.json").read_text())
    ev = json.loads((rdir / "eval.json").read_text())["splits"]
    grp = json.loads((rdir / "eval_groups.json").read_text())["splits"] if (rdir / "eval_groups.json").exists() else {}
    ls = cfg["data"].get("label_subset") or {"fraction": 1.0, "seed": 0, "stains": [], "levels": []}
    out = []
    for which, e in ev.items():
        dn, cons = e.get("dense", {}), e.get("consistency", {})
        contrast = cons.get("contrast", {}).get("per_perturbation", {})
        scale = cons.get("scale", {}).get("per_level_pair", {})
        row = {"run": rdir.name, "init": init_of(cfg), "fraction": float(ls["fraction"]), "label_seed": int(ls["seed"]),
               "train_seed": int(cfg["seed"]),
               "label_stains": ls["stains"], "label_levels": ls["levels"], "n_labelled_views": prov["n_train_rows"],
               "frozen": list((cfg.get("init") or {}).get("freeze") or []), "split": which,
               "tissue_dice": dn.get("tissue", {}).get("dice"), "nuclei_dice": dn.get("nuclei", {}).get("dice"),
               "nuclei_instance_f1": dn.get("nuclei", {}).get("instances", {}).get("f1_iou50"),
               "tissue_per_level_dice": dn.get("tissue", {}).get("per_level_dice"),
               "cls_balanced_accuracy": e.get("balanced_accuracy"),
               "contrast_tissue_dice": _mean([v.get("tissue_dice") for k, v in contrast.items()
                                              if not k.startswith("scale")]),
               "contrast_nuclei_fg_dice": _mean([v.get("nuclei_fg_dice") for k, v in contrast.items()
                                                 if not k.startswith("scale")]),
               "scale_tissue_fraction_diff": _mean([v.get("tissue_fraction_abs_diff") for v in scale.values()]),
               "scale_nuclei_density_ratio_0_1": scale.get("0-1", {}).get("nuclei_density_ratio"),
               "init_sha256": (prov.get("init") or {}).get("sha256")}
        if which in grp:
            row["by_stain"], row["by_level"] = grp[which]["by_stain"], grp[which]["by_level"]
        out.append(row)
    return out


def figure(rows, path):
    """Label-efficiency curves: tissue Dice, nuclei Dice and nuclei instance F1 (agreement with the rule targets,
    mean of the two held-out splits) against the number of labeled training views, one line per initialization;
    the band spans the seeds (label and training) when there are several. matplotlib is optional (the dev extra): without it the
    figure is skipped with a message and False is returned."""
    try:
        import matplotlib
    except ImportError:
        print(f"matplotlib is not installed (pip install -e '.[dev]'): figure {path} skipped", file=sys.stderr)
        return False
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    colors = {"scratch": "#257de0", "ssl-mae": "#f47230", "ssl-mae-xscale": "#00b894"}   # categorical slots 1-3
    markers = {"scratch": "o", "ssl-mae": "s", "ssl-mae-xscale": "D"}
    metrics = [("tissue_dice", "Tissue Dice"), ("nuclei_dice", "Nuclei foreground Dice"),
               ("nuclei_instance_f1", "Nuclei instance F1 (IoU 0.5)")]
    sweep = _sweep(rows)
    fig, axes = plt.subplots(1, 3, figsize=(11, 3.6), constrained_layout=True)
    for ax, (m, title) in zip(axes, metrics):
        for init in [k for k in colors if any(r["init"] == k for r in sweep)]:
            by: dict = {}
            for r in sweep:
                if r["init"] == init and r[m] is not None:
                    by.setdefault(r["fraction"], {}).setdefault(_seeds(r), []).append(r[m])
            fr = sorted(by)
            n = [np.mean([r["n_labelled_views"] for r in sweep if r["init"] == init and r["fraction"] == f]) for f in fr]
            seeds = [[float(np.mean(v)) for v in by[f].values()] for f in fr]           # split mean per seed pair
            mid = [float(np.mean(s)) for s in seeds]
            ax.plot(n, mid, color=colors[init], marker=markers[init], lw=2, ms=6, label=INITS[init])
            if any(len(s) > 1 for s in seeds):
                ax.fill_between(n, [min(s) for s in seeds], [max(s) for s in seeds], color=colors[init], alpha=0.15,
                                lw=0)
        ax.set_xscale("log")
        ax.set_title(title, fontsize=10, color="#191919")
        ax.set_xlabel("labeled training views (of 2940)", fontsize=9, color="#666666")
        ax.grid(True, color="#e6e6e6", lw=0.8)
        ax.tick_params(colors="#666666", labelsize=8)
        for s in ax.spines.values():
            s.set_color("#cccccc")
    axes[0].set_ylabel("agreement with the rule targets", fontsize=9, color="#666666")
    axes[0].legend(fontsize=8, frameon=False, loc="lower right")
    fig.suptitle("Fine-tuning with fewer labels (held-out subject and slab, mean); rule-made weak labels, not accuracy",
                 fontsize=10, color="#191919")
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=150)
    plt.close(fig)
    return True


def _f(v, nd=3):
    return "-" if v is None else f"{v:.{nd}f}"


def _split_mean(g, m):
    return " / ".join(_f(_mean([r[m] for r in g if r["split"] == sp])) for sp in ("heldout_subject", "heldout_slab"))


def _group_mean(r, key, names, m):
    """Unweighted mean over the named groups (stains or levels) of one row's per-group metric."""
    return _mean([r.get(key, {}).get(n, {}).get(m) for n in names])


def _names(kind, v):
    return ", ".join(v) if kind == "stains" else ",".join(f"L{n}" for n in v)


def transfer(rows):
    """Labels from some stains or levels only: agreement on the held-out groups that had no labels (unseen) and on
    those that had (seen), mean of the per-group values and of the two held-out splits, next to the runs with all
    labels on the same groups."""
    out = []
    ref = [r for r in _sweep(rows) if r["fraction"] == 1.0 and r["label_seed"] == 0]   # every training seed
    for kind, key in (("stains", "by_stain"), ("levels", "by_level")):
        runs = [r for r in rows if r["label_" + kind] and not r.get("frozen")]
        for labeled in sorted({tuple(str(v) for v in r["label_" + kind]) for r in runs}):
            g = [r for r in runs if tuple(str(v) for v in r["label_" + kind]) == labeled]
            names = sorted({n for r in g for n in r.get(key, {})})
            unseen, seen = [n for n in names if n not in labeled], [n for n in names if n in labeled]
            head = (f"| labels from | init | tissue Dice, unseen {kind} ({_names(kind, unseen)}) | tissue Dice, seen "
                    f"({_names(kind, seen)}) | nuclei Dice, unseen | nuclei Dice, seen |")
            out += ["", head, "|---|---|---|---|---|---|"]
            for src, sub in ((f"{kind} {_names(kind, labeled)}", g), ("all (reference)", ref)):
                for init, label in INITS.items():
                    h = [r for r in sub if r["init"] == init]
                    if not h:
                        continue
                    cells = [_f(_mean([_group_mean(r, key, nm, m) for r in h]))
                             for m in ("tissue_dice", "nuclei_dice") for nm in (unseen, seen)]
                    n = int(np.mean([r["n_labelled_views"] for r in h]))
                    out.append(f"| {src} ({n} views) | {label} | " + " | ".join(cells) + " |")
    return out


METRICS = ("tissue_dice", "nuclei_dice", "nuclei_instance_f1")


def sweep_table(rows):
    """The label-efficiency sweep: mean over runs with other label or training seeds, held-out subject / slab."""
    out = []
    metrics = METRICS
    sweep = _sweep(rows)
    if sweep:
        out += [("| labeled views | init | runs | tissue Dice | nuclei Dice | nuclei instance F1 | contrast: tissue Dice "
                 "| scale: tissue fraction diff |"), "|---|---|---|---|---|---|---|---|"]
        keys = sorted({(r["fraction"], r["init"]) for r in sweep}, key=lambda k: (k[0], list(INITS).index(k[1])
                                                                                  if k[1] in INITS else 9))
        for f, init in keys:
            g = [r for r in sweep if r["fraction"] == f and r["init"] == init]
            cells = [_split_mean(g, m) for m in (*metrics, "contrast_tissue_dice", "scale_tissue_fraction_diff")]
            n = int(np.mean([r["n_labelled_views"] for r in g]))
            out.append(f"| {n} ({f:.0%}) | {INITS.get(init, init)} | {len({_seeds(r) for r in g})} | "
                       + " | ".join(cells) + " |")
    return out


def frozen_table(rows):
    """Encoder frozen after initialization: held-out subject / slab."""
    out, metrics = [], METRICS
    frozen = [r for r in rows if r.get("frozen")]
    if frozen:
        out += ["", "| labeled views | init, frozen part | tissue Dice | nuclei Dice | nuclei instance F1 |",
                "|---|---|---|---|---|"]
        keys = sorted({(r["fraction"], r["init"], tuple(r["frozen"])) for r in frozen},
                      key=lambda k: (k[0], list(INITS).index(k[1]) if k[1] in INITS else 9))
        for f, init, part in keys:
            g = [r for r in frozen if (r["fraction"], r["init"], tuple(r["frozen"])) == (f, init, part)]
            n = int(np.mean([r["n_labelled_views"] for r in g]))
            out.append(f"| {n} ({f:.0%}) | {INITS.get(init, init)}, {'+'.join(part)} frozen | "
                       + " | ".join(_split_mean(g, m) for m in metrics) + " |")
    return out


def markdown(rows):
    """Markdown tables of the summary: the label-efficiency sweep, the transfer runs (labels from some stains or
    levels only) and the frozen-encoder runs."""
    return "\n".join(sweep_table(rows) + transfer(rows) + frozen_table(rows))


TABLES = {"SWEEP": sweep_table, "TRANSFER": transfer, "FROZEN": frozen_table}


def sync_doc(text, rows):
    """``text`` with every <!-- NAME --> ... <!-- /NAME --> block of ``TABLES`` replaced by the table made from
    ``rows`` (leading blank lines dropped); a marker pair that is missing is an error."""
    import re
    for name, fn in TABLES.items():
        pat = re.compile(rf"(<!-- {name} -->\n)(.*?)(<!-- /{name} -->)", re.S)
        if not pat.search(text):
            raise ValueError(f"no <!-- {name} --> ... <!-- /{name} --> block")
        body = "\n".join(fn(rows)).strip("\n") + "\n"
        text = pat.sub(lambda m: m.group(1) + body + m.group(3), text, count=1)
    return text


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.train.ssl_report", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["groups", "summary", "tables"])
    ap.add_argument("runs", nargs="+")
    ap.add_argument("--json", help="summary: write the rows here")
    ap.add_argument("--figure", help="summary: write the label-efficiency figure here (PNG)")
    ap.add_argument("--markdown", help="summary: write markdown tables here")
    ap.add_argument("--doc", help="tables: the result page whose marked tables are rewritten (or checked)")
    ap.add_argument("--check", action="store_true", help="tables: exit 1 if the doc's tables differ from the runs'")
    a = ap.parse_args(argv)
    if a.command == "groups":
        for r in a.runs:
            if (Path(r) / "DONE.json").exists():
                groups(r)
            else:
                print(f"{r}: not finished, skipped", file=sys.stderr)
        return 0
    rows = [row for r in a.runs if (Path(r) / "eval.json").exists() for row in rows_of(r)]
    if a.command == "tables":
        if not a.doc:
            ap.error("tables needs --doc")
        old = Path(a.doc).read_text()
        new = sync_doc(old, rows)
        if a.check:
            print(f"{a.doc}: tables {'match' if new == old else 'DIFFER from'} the {len(rows)} rows of the runs")
            return 0 if new == old else 1
        Path(a.doc).write_text(new)
        print(f"{a.doc}: tables rewritten from {len(rows)} rows")
        return 0
    if a.json:
        Path(a.json).write_text(json.dumps({"note": NOTE, "rows": rows}, indent=1))
    if a.figure:
        figure(rows, a.figure)
    if a.markdown:
        Path(a.markdown).write_text(markdown(rows) + "\n")
    for r in rows:
        print(f"{r['run']:40s} {r['split']:16s} n={r['n_labelled_views']:5d} tissue={r['tissue_dice']:.3f} "
              f"nuclei={r['nuclei_dice'] or 0:.3f} f1={r['nuclei_instance_f1'] or 0:.3f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
