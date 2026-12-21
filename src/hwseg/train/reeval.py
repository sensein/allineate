"""Re-evaluate a finished run with the evaluation code checked out now, without training (issue #12).

    python -m hwseg.train.reeval RUN_DIR [--out eval_reeval.json] [--splits heldout_subject,heldout_slab]
                                 [--device cuda] [KEY=VALUE ...]

Loads the run's ``config.yaml`` (keys added since then take their defaults, which keep the run's config hash) and its
newest checkpoint, and writes the sections of ``eval.json`` again (cls report with view-level bootstrap intervals,
dense comparison with the rule-made targets, consistency) to ``RUN_DIR/eval_reeval.json``. ``eval.json`` stays as the
run wrote it. Overrides (``data.bank_dir=...``) change data paths and evaluation settings only: a change that alters
the config hash is refused, so the numbers always belong to the run's model and data."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def reevaluate(rdir, splits=None, device=None, overrides=(), log=print) -> dict:
    import torch
    import yaml

    from . import config as C
    from . import datasets as D
    from . import dense_eval as DE
    from . import model as MD
    from .loop import _git, evaluate, load_checkpoint
    rdir = Path(rdir)
    raw = yaml.safe_load((rdir / "config.yaml").read_text())
    raw.setdefault("augment_display", "none")      # runs written before #181 were trained without the display set
    cfg = C.load_config(None, [raw, *[C.parse_override(o) for o in overrides]])
    want = json.loads((rdir / "run.json").read_text()).get("config_hash") if (rdir / "run.json").is_file() else None
    chash = C.config_hash(cfg)
    if want and chash != want:
        raise ValueError(f"config hash {chash[:12]} != the run's {want[:12]}: overrides may change data paths and "
                         "evaluation settings only")
    device = torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))
    t = cfg["train"]
    amp = None if device.type != "cuda" or t["amp"] == "none" else (torch.bfloat16 if t["amp"] == "bf16" else torch.float16)
    net = MD.build(cfg, len(D.TISSUES)).to(device)
    ck, st = load_checkpoint(rdir, device, log=log)
    if ck is None:
        raise FileNotFoundError(f"{rdir}: no readable checkpoint")
    net.load_state_dict(st["model"])
    heads = set(getattr(net, "heads", ("cls",)))
    rep = {}
    for which in splits or cfg["data"]["eval_splits"]:
        eds = D.build(cfg, which)
        rep[which] = evaluate(net, eds, device, t["eval_batch_size"], t["max_eval_rows"], amp) if "cls" in heads else {}
        if cfg["data"]["dense"]:
            rep[which].update(DE.report(net, eds, device, amp, t["max_eval_rows"]))
        log(f"reeval {which}: done")
    out = dict(step=int(st.get("step", 0)), config_hash=chash, checkpoint=ck.name, code_commit=_git("rev-parse", "HEAD"),
               note="re-evaluation of the finished run by hwseg.train.reeval with the evaluation code at code_commit; "
                    "eval.json holds the numbers written at the end of training", splits=rep)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.train.reeval", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run_dir")
    ap.add_argument("overrides", nargs="*")
    ap.add_argument("--out", default="eval_reeval.json", help="file name inside RUN_DIR, or a path")
    ap.add_argument("--splits", default="", help="comma-separated eval splits (default: the run's data.eval_splits)")
    ap.add_argument("--device")
    a = ap.parse_intermixed_args(argv)
    res = reevaluate(a.run_dir, [s for s in a.splits.split(",") if s] or None, a.device, a.overrides)
    out = Path(a.out) if "/" in a.out else Path(a.run_dir) / a.out
    from .loop import _atomic_json
    _atomic_json(out, res)
    print(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
