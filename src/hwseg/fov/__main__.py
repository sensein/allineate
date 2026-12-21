"""CLI of issue #158: ``python -m hwseg.fov <step>``.

Steps: ``labels-json`` (demo/models/fov_labels.json), ``manifest`` (bank weak labels), ``cache-synth`` (render the
synthetic views and write their manifest), ``cache-bank`` and ``features`` (need the bank shards and a U-Net run),
``train`` (probe, CNN and scale-rule baseline with nested CV; exports the CNN to ONNX), ``table`` (Markdown summary
of the results)."""
from __future__ import annotations

import argparse
import json
import math
import os
import sys


def table(out_dir, methods=("scale_rule", "probe_linear", "probe_mlp", "cnn"), sets=None):
    from . import labels as LB
    # content-only synthetic accuracy first (the scale rule is a constant there); consistency sets after
    sets = sets or ("synth_test_scale_ok", "synth_test", "cv_synthetic", "cv_bank", "heldout_subject_weak",
                    "heldout_slab_weak", "heldout_subject_heads", "heldout_slab_heads", "heldout_subject_weak_scale_ok")

    def bad(v):
        return v is None or (isinstance(v, float) and math.isnan(v))

    def f(v):
        return "-" if bad(v) else f"{v:.2f}"
    lines = []
    for m in methods:
        p = os.path.join(out_dir, f"result_{m}.json")
        if not os.path.exists(p):
            continue
        with open(p) as fh:
            res = json.load(fh)
        for s in sets:
            rep = res["reports"].get(s)
            if not rep:
                continue
            lines.append(f"\n**{m}, {s}** (kind: {next(iter(rep.values()))['kind']})\n")
            lines.append("| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |")
            lines.append("|---|---|---|---|---|---|---|---|---|")
            for k in LB.IDS:
                r = rep[k]
                pr = "-" if bad(r.get("pr_auc")) else \
                    f"{r['pr_auc']:.2f} ({r['pr_auc_floor']:.2f}, {f(r.get('pr_auc_lift'))})"
                ba = "withheld" if r.get("withheld") else f(r.get("balanced_accuracy"))
                mcc = "withheld" if r.get("withheld") else f(r.get("mcc"))
                cut = r["threshold"] if isinstance(r["threshold"], str) else f"{r['threshold']:.2f}"
                lines.append(f"| {k} | {r['n']} | {r['positives']} | {f(r.get('prevalence'))} | {ba} | "
                             f"{f(r.get('f1'))} | {pr} | {mcc} | {cut} |")
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.fov", description=__doc__)
    ap.add_argument("step", choices=["labels-json", "manifest", "cache-synth", "cache-bank", "features", "train",
                                     "table"])
    ap.add_argument("--out", default=os.path.join(os.environ.get("HWSEG_WORK", "."), "fov-run"))
    ap.add_argument("--run", help="hwseg.train U-Net run directory (unet3d-inlog)")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--methods", default="scale_rule,probe_linear,probe_mlp,cnn")
    ap.add_argument("--epochs", type=int, default=15)
    ap.add_argument("--display", default=None, choices=["default", "none"],
                    help="display-like augmentation set for the CNN (hwseg.train.augment.DISPLAY_SETS; none: before "
                         "#181; unset: hwseg.train.augment.DEFAULT_DISPLAY)")
    ap.add_argument("--device", default="cuda")
    a = ap.parse_args(argv)
    if a.step == "labels-json":
        from . import labels as LB
        print(LB.write_json())
    elif a.step == "manifest":
        from . import manifest as MF
        views, synth = MF.build()
        print(f"{len(views)} bank views, {len(synth)} synthetic views")
    elif a.step == "cache-synth":
        from . import data as DA
        from . import manifest as MF
        rows = DA.cache_synth(os.path.join(a.out, "cache"), a.workers)
        MF.build()
        print(f"{len(rows)} synthetic views")
    elif a.step == "cache-bank":
        from . import data as DA
        print(DA.cache_bank(os.path.join(a.out, "cache"), a.run), "bank views")
    elif a.step == "features":
        from . import experiment as EX
        if os.path.exists(os.path.join(a.out, "cache", "features.json")):
            print("features: done before (restart), skipped")
            return 0
        print(EX.compute_features(a.run, os.path.join(a.out, "cache"), a.device))
    elif a.step == "train":
        import torch

        from . import experiment as EX
        from . import export as XP
        dev = torch.device(a.device if torch.cuda.is_available() else "cpu")
        d = EX.load_all(os.path.join(a.out, "cache"))
        EX.log(f"{len(d['Y'])} views; bank unit {d['bank_unit']}; device {dev}")
        for m in a.methods.split(","):
            done = os.path.join(a.out, f"result_{m}.json")
            if os.path.exists(done) and (m != "cnn" or os.path.exists(os.path.join(a.out, "fov_cnn.onnx.json"))):
                EX.log(f"{m}: done before (restart), skipped")
                continue
            res, net = EX.run_method(m, d, dev, a.out, epochs=a.epochs, display=a.display)
            if m == "cnn" and net is not None:
                torch.save(net.state_dict(), os.path.join(a.out, "fov_cnn.pt"))
                rec = XP.export(net, os.path.join(a.out, "fov_cnn.onnx"), res["thresholds"])
                with open(os.path.join(a.out, "fov_cnn.onnx.json"), "w") as f:
                    json.dump(dict(rec, thresholds=res["thresholds"],
                                   thresholds_by_domain=res["thresholds_by_domain"]), f, indent=1)
                EX.log(f"exported: {rec}")
    elif a.step == "table":
        print(table(a.out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
