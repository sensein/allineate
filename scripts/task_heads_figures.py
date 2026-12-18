"""Figures for the issue #17 task heads of a trained unet3d run (model card docs/models/cards/unet3d_tasks.md).

    python scripts/task_heads_figures.py RUN_DIR --out DIR [--split heldout_slab]

Writes, from held-out bank views (no training data):

- ``levels-<head>.png``: for each pyramid level 0-6, the view (middle plane), the rule-made target (gray where the
  rule gives none) and the model's prediction. The view per level is the one where the rule's target covers the
  most voxels with both classes present (for depth: the widest spread of depth), so these are the rule's best
  cases, not random draws.
- ``metrics.png``: agreement with the rule per level (MCC for the binary items, five-band agreement for depth)
  from the run's eval.json.

Agreement with rule-made targets is consistency with the rule, not accuracy (there are no human labels)."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import numpy as np

HEADS = ("vessels", "tissue_sulci", "cortex_wm", "depth")
LEVELS = tuple(range(7))
LEGEND = {"vessels": "bright: vessel", "tissue_sulci": "dark: exterior, middle: sulcus or hole, bright: tissue",
          "cortex_wm": "bright: white matter, dark: cortex", "depth": "0 (dark) at the pia to 1 (bright) at the white matter"}


def target_of(head, arrays, weights):
    """(target, mask) of a head on one view, or (None, None) where the rule gives none."""
    if head == "vessels" and weights.get("w_ves", 0) > 0:
        return arrays["ves_fg"].astype(np.float32), arrays["present"] > 0
    if head == "tissue_sulci" and weights.get("w_tsul", 0) > 0:
        return arrays["tsul"].astype(np.float32), arrays["tsul_m"] > 0
    if head == "cortex_wm" and weights.get("w_cwm", 0) > 0:
        return arrays["cwm"].astype(np.float32), arrays["cwm_m"] > 0
    if head == "depth" and weights.get("w_dep", 0) > 0:
        return arrays["depth"].astype(np.float32), arrays["depth_m"] > 0
    return None, None


def score(head, t, m):
    """How well a view shows what the rule says about a head (higher is better)."""
    if t is None or not m.any():
        return -1.0
    cov = float(m.mean())
    if head == "depth":
        return cov * (0.05 + float(np.ptp(t[m])))
    if head == "tissue_sulci":
        fr = [float((t[m] == c).mean()) for c in (0, 1, 2)]
        return cov * (0.05 + sorted(fr)[1])
    p = float(t[m].mean())
    return cov * (0.05 + min(p, 1 - p))


def pick_views(ds, head, max_scan=0):
    """Per level, the held-out row whose rule target scores best (``score``)."""
    best: dict = {}
    for j, r in enumerate(ds.rows):
        if max_scan and j >= max_scan:
            break
        lv = int(r["level"])
        arrays, weights = ds.view_targets(j)
        t, m = target_of(head, arrays, weights)
        s = score(head, t, m)
        if s > best.get(lv, (-1.0, None))[0]:
            best[lv] = (s, j)
    return {lv: j for lv, (s, j) in best.items() if s > 0}


def show_pred(head, pred):
    if head == "tissue_sulci":
        return pred["tissue_sulci"].argmax(0).astype(np.float32)
    return pred[head]


def levels_figure(net, ds, head, out, device=None):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import torch
    device = device or torch.device("cpu")

    from hwseg.train import dense_eval as DE
    picks = pick_views(ds, head)
    fig, ax = plt.subplots(3, len(LEVELS), figsize=(2.2 * len(LEVELS), 7))
    vmax = 2 if head == "tissue_sulci" else 1
    cmap = "viridis" if head in ("depth", "tissue_sulci") else "magma"
    for k, lv in enumerate(LEVELS):
        for a in ax[:, k]:
            a.set_xticks([])
            a.set_yticks([])
        ax[0, k].set_title(f"level {lv}", fontsize=9)
        if lv not in picks:
            for a in ax[:, k]:
                a.set_facecolor("#dddddd")
            ax[1, k].text(0.5, 0.5, "no rule target", ha="center", va="center", fontsize=8, transform=ax[1, k].transAxes)
            continue
        j = picks[lv]
        r = ds.rows[j]
        x, arrays, weights, sp = ds.full_view(j)
        t, m = target_of(head, arrays, weights)
        pred = DE.predict(net, x, sp, device, None, DE.context_of(ds, j))   # candidate (a): the view's own context
        z = x.shape[0] // 2
        lo, hi = np.percentile(x[z], [1, 99.5])
        ax[0, k].imshow(x[z], cmap="gray", vmin=lo, vmax=hi)
        ax[0, k].set_xlabel(f"{r['stain']} {r['subject']} {float(r['voxel_x_um']):.0f} um/px", fontsize=7)
        ax[1, k].imshow(np.ma.masked_where(~m[z], t[z]), cmap=cmap, vmin=0, vmax=vmax, interpolation="nearest")
        ax[1, k].set_facecolor("#dddddd")
        ax[2, k].imshow(show_pred(head, pred)[z], cmap=cmap, vmin=0, vmax=vmax, interpolation="nearest")
    ax[0, 0].set_ylabel("view", fontsize=9)
    ax[1, 0].set_ylabel("rule target\n(gray: none)", fontsize=9)
    ax[2, 0].set_ylabel("model", fontsize=9)
    fig.suptitle(f"{head} ({LEGEND[head]}): held-out views, best rule case per level (consistency with the rule, "
                 "not accuracy)", fontsize=10)
    fig.tight_layout()
    fig.savefig(os.path.join(out, f"levels-{head}.png"), dpi=70)
    plt.close(fig)
    return {str(lv): ds.rows[j]["array_key"] for lv, j in picks.items()}


def metrics_figure(ev, split, out):
    """Agreement with the rule per level: MCC for the binary items (Dice flatters a head that predicts the majority
    class everywhere), five-band agreement for depth."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    tasks = ev[split]["tasks"]["rule_agreement"]
    fig, ax = plt.subplots(figsize=(7, 4.4))
    for item, rep in sorted(tasks.items()):
        per = rep["per_level"]
        lv = sorted(per, key=int)
        key = "band_agreement" if item == "depth" else "mcc"
        ys = [per[i].get(key) for i in lv]
        ax.plot([int(i) for i in lv], [np.nan if y is None else y for y in ys], marker="o",
                label=f"{item} ({'band agreement' if item == 'depth' else 'MCC'})")
    ax.set_xlabel("pyramid level (held-out views: 2.3-2.6 um/px at 0, doubling per level, 147-164 um/px at 6)")
    ax.set_ylabel("agreement with the rule")
    ax.set_ylim(-0.05, 1)
    ax.axhline(0, color="#999999", lw=0.5)
    ax.set_xticks(list(LEVELS))
    ax.legend(fontsize=7, loc="upper center", bbox_to_anchor=(0.5, -0.2), ncol=3)
    ax.set_title(f"task heads vs rule-made targets, {split} (not accuracy)", fontsize=9)
    fig.tight_layout()
    fig.savefig(os.path.join(out, "metrics.png"), dpi=80)
    plt.close(fig)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run_dir")
    ap.add_argument("--out", required=True)
    ap.add_argument("--split", default="heldout_slab")
    ap.add_argument("--heads", nargs="*", default=list(HEADS))
    a = ap.parse_args(argv)
    import torch

    from hwseg.train import datasets as D
    from hwseg.train.export import load_run
    os.makedirs(a.out, exist_ok=True)
    torch.set_num_threads(max(1, os.cpu_count() or 1))
    net, cfg, ck = load_run(a.run_dir)
    cfg["data"]["target_cache"] = 0
    ds = D.build(cfg, a.split)
    picks = {"run": str(a.run_dir), "checkpoint": str(ck), "split": a.split}
    for head in a.heads:
        if head in cfg["model"]["heads"]:
            picks[head] = levels_figure(net, ds, head, a.out)
    ev = Path(a.run_dir) / "eval.json"
    if ev.exists():
        evd = json.loads(ev.read_text())
        evd = evd.get("splits", evd)                          # eval.json: {"step", "config_hash", "splits": {...}}
        if "tasks" in evd.get(a.split, {}):
            metrics_figure(evd, a.split, a.out)
    with open(os.path.join(a.out, "views.json"), "w") as f:
        json.dump(picks, f, indent=1)
    print(json.dumps(picks, indent=1))


if __name__ == "__main__":
    main()
