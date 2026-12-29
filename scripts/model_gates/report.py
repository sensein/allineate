"""Combine the gate results into per-model gate reports, model cards and docs/models/STATUS.md, and decide each gated model's status.

  python scripts/model_gates/report.py            # write docs/models/gates/<id>.json, docs/models/cards/<id>.md, docs/models/STATUS.md
  python scripts/model_gates/report.py --apply    # also write the decided statuses into packages/app/site/models/registry.json
  python scripts/model_gates/report.py --check    # exit 1 if any generated file (or a registry status) is out of date (used by pytest)

Input: docs/models/gates/content.json, written by the evaluation harness (python -m anyzoom.checks run ... --gate-content docs/models/gates/content.json
--gate-model-id ID; mapping in sensein/anyzoom src/anyzoom/checks/report.py). It is not there until a model has been through the gates. docs/models/eval/<id>/card-section.md,
when present, is appended to the card.
Decision rule (issue #6): every gate passes -> stable; anything else (a failing or unmeasured gate) -> experimental. The gates coverage and time have no
tool now: theirs measured the programs that were taken out (issue #646). They stay "not run", so no model becomes stable before they are measured again."""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))
from allineate.registry import check_registry  # noqa: E402

GATES = ROOT / "docs/models/gates"
CARDS = ROOT / "docs/models/cards"
STATUS = ROOT / "docs/models/STATUS.md"
EVAL = ROOT / "docs/models/eval"            # <id>/card-section.md written by python -m anyzoom.checks (issue #16)
REG = ROOT / "packages/app/site/models/registry.json"
GATE_NAMES = ("coverage", "detects_something", "empty", "intensity", "levels", "time")


def _load(name):
    p = GATES / name
    return json.loads(p.read_text()) if p.exists() else {}


def gate_report(m, content):
    ct = content.get(m["id"])
    g = {"coverage": {"status": "not run"}}
    for k in ("detects_something", "empty", "intensity", "levels"):
        if ct is None or "gates" not in ct:
            g[k] = {"status": "not run", **({"error": ct["error"]} if ct and "error" in ct else {})}
        else:
            r = dict(ct["gates"][k]); r["status"] = "pass" if r.pop("pass") else "fail"; g[k] = r
    g["time"] = {"status": "not run"}
    bad = [k for k in GATE_NAMES if g[k]["status"] != "pass"]
    return {"model": m["id"], "files": m["files"], "gates": g, "pass": not bad, "decided_status": "experimental" if bad else "stable",
            "reason": "gates not passed: " + ", ".join(f"{k} ({g[k]['status']})" for k in bad) if bad else "all gates pass"}


def fmt(x, nd=2):
    return "-" if x is None else (f"{x:.{nd}f}" if isinstance(x, float) else str(x))


def cell(gr):
    s = gr["status"]
    return {"pass": "pass", "fail": "**fail**", "not run": "not run"}[s]


def card(m, rep):
    L = [f"# {m['label']} (`{m['id']}`)", "", f"**Status: {m['status']}** - {m['status_reason']}", ""]
    L += ["| field | value |", "|---|---|",
          f"| task | {m['task']} |", f"| backend | {m['backend']} |", f"| role | {m['role']} |",
          f"| input | stains {', '.join(m['input']['stains'])}; {m['input']['channels']} channel; in-plane voxel {m['input']['spacing_um'][0]}-{m['input']['spacing_um'][1]} um; {m['input']['normalization']} |",
          f"| outputs | {m['outputs']['type']}: {', '.join(m['outputs']['classes'])} |",
          f"| declared zoom | {m['zoom_um_per_px'][0]}-{m['zoom_um_per_px'][1]} um per screen pixel |" if m.get("zoom_um_per_px") else "| declared zoom | - |",
          f"| licence | {m['licence']} |", f"| training data | {m['training_data']} |"]
    if m.get("author"):
        L.append(f"| author / source | {m['author']} |")
    for f in m["files"]:
        where = f"`{f.get('path') or f.get('url')}`" + (f" ({f['precision']})" if f.get("precision") else "") if f.get("path") or f.get("url") else \
            f"`{f['name']}` ({f.get('precision', 'fp32')}; not hosted: from the configured weights location)"
        L.append(f"| file | {where} sha256 `{f['sha256'][:16]}...`{' (' + str(f['bytes']) + ' bytes, fetched at run time)' if f.get('bytes') else ''} |")
    L += ["", "## Limits", ""] + [f"- {x}" for x in m["limits"] or ["none recorded"]]
    if m.get("menu"):
        L += ["", "## Menu note", "", m["menu"]["note"]]
    if rep:
        g = rep["gates"]
        L += ["", "## Gate results", "", f"Report: [`docs/models/gates/{m['id']}.json`](../gates/{m['id']}.json); summary in [STATUS.md](../STATUS.md).", "",
              "| gate | result | numbers |", "|---|---|---|"]
        L.append(f"| coverage | {cell(g['coverage'])} | - |")
        L.append(f"| detects something | {cell(g['detects_something'])} | every reference view has a non-empty result |")
        L.append(f"| empty views | {cell(g['empty'])} | worst foreground fraction {fmt(g['empty'].get('worst_foreground_fraction'), 4)} (max {g['empty'].get('threshold', '-')}) |")
        i = g["intensity"]
        L.append(f"| brightness / contrast / gamma | {cell(i)} | min IoU {fmt(i.get('min_iou'), 3)}; density ratio {i.get('density_ratio_range')} |")
        lv = g["levels"]
        L.append(f"| pyramid levels | {cell(lv)} | ratios {[round(r, 2) if r is not None else None for r in lv.get('ratios', [])]} (allowed {lv.get('threshold')}) |")
        L.append(f"| time budget | {cell(g['time'])} | - |")
    ev = EVAL / m["id"] / "card-section.md"
    if ev.exists():
        L += ["", ev.read_text().rstrip()]
    return "\n".join(L) + "\n"


def status_md(reg, reps):
    G = reg["gates"]
    L = ["# Model status", "",
         "Generated by `scripts/model_gates/report.py` from the registry (`packages/app/site/models/registry.json`) and the gate results in",
         "`docs/models/gates/`. The viewer's menu lists **stable** models; **experimental** ones are in the list too,",
         "with a warning; **retired** ones never. Do not edit by hand.", "",
         "| model | status | " + " | ".join(k.replace("_", " ") for k in GATE_NAMES) + " | reason |", "|---|---|" + "---|" * len(GATE_NAMES) + "---|"]
    for m in reg["models"]:
        gates = reps[m["id"]]["gates"] if m["id"] in reps else dict.fromkeys(GATE_NAMES, {"status": "not run"})
        L.append(f"| [`{m['id']}`]({Path(m['card']).relative_to('docs/models')}) | {m['status']} | " + " | ".join(cell(gates[k]) for k in GATE_NAMES)
                 + f" | {m['status_reason']} |")
    L += ["", "## Taken out", "",
          "A link that names one of these opens the image and says that the model is gone. Taken out in December 2026 (issue #646):", "",
          "- the programs with hand-written weights for cells, vessels, cortex, white matter, layers, and exposure: `fable_*`, `hier_cells`, `hier_vessels`,",
          "  `hier_regions`, `regions`, `layers`, `exposure`, `cells*`, `vessels_*`, and `tissue*`. They left the menu before (issue #177). Their gate results are in",
          "  the history of this repository, up to commit `d843a43b`;",
          "- the Neurodesk reference models `nd_cellpose`, `nd_stardist`, `nd_cellfinder`, and `nd_vesselboost`: the page ran at most 36 tiles of a view that needs",
          "  several hundred.", "",
          "## What the gates measure", "",
          "- **detects something / empty / intensity / levels**: `python -m anyzoom.checks`, see [EVALUATION.md](https://github.com/sensein/anyzoom/blob/main/docs/checks.md)."
          f" Empty views ({', '.join(G['empty'].get('views', []))}): foreground fraction <= {G['empty']['max_foreground_fraction']}."
          f" Intensity ({', '.join(G['intensity'].get('transforms', []))}): IoU >= {G['intensity']['min_iou']} and density ratio in {G['intensity']['density_ratio']}."
          f" Levels: the same physical region at two adjacent pyramid levels, density ratio in {G['levels']['density_ratio']}.",
          "- **coverage** (every view that the viewer accepts runs all of its tiles) and **time** (seconds per view on a GPU) have no tool now, so they are not run,"
          " and no model can become stable before they are measured again.", "",
          "No gate measures whether a result is correct: none compares a result with labels made by people.", ""]
    return "\n".join(L)


def build(reg):
    content = _load("content.json")
    reps = {m["id"]: gate_report(m, content) for m in reg["models"] if m.get("gate_report")}
    return reps


def apply_status(reg, reps):
    for m in reg["models"]:
        if m["id"] in reps:
            m["status"], m["status_reason"] = reps[m["id"]]["decided_status"], reps[m["id"]]["reason"]
    return reg


def outputs(reg, reps):
    files = {}
    for mid, rep in reps.items():
        files[GATES / f"{mid}.json"] = json.dumps(rep, indent=1, default=float) + "\n"
    for m in reg["models"]:
        if m.get("card"):
            files[ROOT / m["card"]] = card(m, reps.get(m["id"]))
    files[STATUS] = status_md(reg, reps)
    return files


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    reg = json.loads(REG.read_text())
    reps = build(reg)
    stale = [m["id"] for m in reg["models"] if m["id"] in reps and (m["status"], m["status_reason"]) != (reps[m["id"]]["decided_status"], reps[m["id"]]["reason"])]
    if a.apply:
        reg = apply_status(reg, reps)
        errs = check_registry(reg, json.loads((ROOT / "packages/app/site/models/registry.schema.json").read_text()))
        if errs:
            sys.exit("registry would be invalid: " + "; ".join(errs))
        REG.write_text(json.dumps(reg, indent=1) + "\n")
        stale = []
    files = outputs(reg, reps)
    if a.check:
        bad = [str(p.relative_to(ROOT)) for p, t in files.items() if not p.exists() or p.read_text() != t]
        if stale or bad:
            sys.exit(f"out of date: registry statuses {stale}, files {bad} (run scripts/model_gates/report.py --apply)")
        print("model gate reports, cards and STATUS.md are up to date")
        return
    for p, t in files.items():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(t)
    for mid, rep in reps.items():
        print(f"{mid:16s} -> {rep['decided_status']:12s} {rep['reason']}")


if __name__ == "__main__":
    main()
