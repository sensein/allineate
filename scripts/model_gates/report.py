"""Combine the gate outputs into per-model gate reports, model cards and docs/models/STATUS.md, and decide each gated model's status.

  python scripts/model_gates/report.py            # write docs/models/gates/<id>.json, docs/models/cards/<id>.md, docs/models/STATUS.md
  python scripts/model_gates/report.py --apply    # also write the decided statuses into demo/models/registry.json
  python scripts/model_gates/report.py --check    # exit 1 if any generated file (or a registry status) is out of date (used by pytest)

Inputs (committed): docs/models/gates/coverage.json (coverage.mjs), content.json (content.py, Slurm), gpu_time.json (gpu_time.mjs, Slurm GPU).
Trained models get their content.json entry from the evaluation harness (python -m hwseg.evaluate run ... --gate-content docs/models/gates/content.json
--gate-model-id ID; mapping in src/hwseg/evaluate/report.py), and docs/models/eval/<id>/card-section.md, when present, is appended to the card.
Decision rule (issue #6): coverage fails -> retired; a directive holds the model at experimental; every gate passes -> stable; anything else (a failing or unmeasured gate) -> experimental.
Entries retired by decision of the issue itself (builder variants, the contour-only 'regions' entry) stay retired whatever the gates say."""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))
from hwseg.registry import check_registry  # noqa: E402

GATES = ROOT / "docs/models/gates"
CARDS = ROOT / "docs/models/cards"
STATUS = ROOT / "docs/models/STATUS.md"
EVAL = ROOT / "docs/models/eval"            # <id>/card-section.md written by python -m hwseg.evaluate (issue #16)
REG = ROOT / "demo/models/registry.json"
DIRECTIVE_RETIRED = {"regions": "contour-only regions entry (retired by issue #6)"}
# Held at experimental whatever the gates say: the hand-written hierarchical programs pass their gates but are not validated against
# labels, and are to be replaced (level sets, #188; detectors trained on synthetic data, #157).
_HAND_WRITTEN = "gates pass, but not validated against labels: hand-written weights, to be replaced (issues #188, #157)"
DIRECTIVE_EXPERIMENTAL = {"hier_regions": _HAND_WRITTEN, "hier_vessels": _HAND_WRITTEN}
ND_NOTE = ("The coverage failure follows from the hook's settings for reference models (at most REF_MAXT = 36 tiles, accepted up to ZOOM_LIMIT.ref = 8 um per"
           " padded pixel), not from the model itself: with ZOOM_LIMIT.ref = 2 (about 1.5 um per screen pixel) and a declared band up to 1 um/px all four reference"
           " models pass coverage (checked with coverage.mjs).")
GATE_NAMES = ("coverage", "detects_something", "empty", "intensity", "levels", "time")


def _load(name):
    p = GATES / name
    return json.loads(p.read_text()) if p.exists() else {}


def gate_report(m, reg, cov, content, gpu):
    budget = reg["gates"]["time"]["max_seconds_per_view"]
    g = {}
    c = cov.get("models", {}).get(m["id"])
    g["coverage"] = {"status": "not run"} if c is None else {
        "status": "pass" if c["pass"] else "fail", "views": c["views"], "failing": c["failing"], "strip": c["strip"], "declared_zoom_um_per_px": c["band"],
        "covered_zooms": c["covered_zooms"], "refused_zooms": c["refused_zooms"],
        **({"worst": {"um_per_px": c["worst"]["p"], "tiles_run": c["worst"]["used"], "tiles_needed": c["worst"]["tiles"]}} if c["worst"] else {}),
        "low_limit_device": "pass" if cov.get("low_limits", {}).get("models", {}).get(m["id"], {}).get("pass") else "fail"}
    ct = content.get(m["id"])
    for k in ("detects_something", "empty", "intensity", "levels"):
        if ct is None or "gates" not in ct:
            g[k] = {"status": "not run", **({"error": ct["error"]} if ct and "error" in ct else {})}
        else:
            r = dict(ct["gates"][k]); r["status"] = "pass" if r.pop("pass") else "fail"; g[k] = r
    rows = gpu.get("models", {}).get(m["id"])
    if not rows:
        g["time"] = {"status": "not run"}
    else:
        acc = [r for r in rows if r.get("accepted")]
        errs = [r for r in acc if "error" in r]
        worst = max((r["view_s"] for r in acc if "view_s" in r), default=None)
        g["time"] = {"status": "pass" if acc and not errs and worst is not None and worst <= budget else "fail", "max_seconds_per_view": worst, "budget": budget,
                     "zooms": len(acc), "errors": len(errs), "device": (gpu.get("adapter") or {}).get("vendor")}
    rep = {"model": m["id"], "files": m["files"], "gates": g,
           "pass": all(g[k]["status"] == "pass" for k in GATE_NAMES),
           "strip": (ct or {}).get("strip"), "cpu_seconds_per_view_python": (ct or {}).get("cpu_seconds_per_view_python")}
    if m["id"] in DIRECTIVE_RETIRED:
        rep["decided_status"], rep["reason"] = "retired", DIRECTIVE_RETIRED[m["id"]]
    elif g["coverage"]["status"] == "fail":
        w = g["coverage"].get("worst", {})
        rep["decided_status"] = "retired"
        rep["reason"] = f"fails coverage: at {w.get('um_per_px')} um/px (a zoom the viewer accepts) only {w.get('tiles_run')} of {w.get('tiles_needed')} tiles are run"
    elif m["id"] in DIRECTIVE_EXPERIMENTAL:
        rep["decided_status"], rep["reason"] = "experimental", DIRECTIVE_EXPERIMENTAL[m["id"]]
    elif rep["pass"]:
        rep["decided_status"], rep["reason"] = "stable", "all gates pass"
    else:
        bad = [k for k in GATE_NAMES if g[k]["status"] != "pass"]
        rep["decided_status"] = "experimental"
        rep["reason"] = "gates not passed: " + ", ".join(f"{k} ({g[k]['status']})" for k in bad)
    return rep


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
    if m.get("components"):
        L.append(f"| components | {', '.join(m['components'])} |")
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
        c = g["coverage"]
        L.append(f"| coverage | {cell(c)} | {c.get('views', 0) - c.get('failing', 0)}/{c.get('views', 0)} views ok; covered zooms {c.get('covered_zooms')}; refused {c.get('refused_zooms')}"
                 + (f"; worst {c['worst']['um_per_px']} um/px: {c['worst']['tiles_run']}/{c['worst']['tiles_needed']} tiles" if c.get("worst") else "") + " |")
        L.append(f"| detects something | {cell(g['detects_something'])} | every reference view has a non-empty result |")
        L.append(f"| empty views | {cell(g['empty'])} | worst foreground fraction {fmt(g['empty'].get('worst_foreground_fraction'), 4)} (max {g['empty'].get('threshold', '-')}) |")
        i = g["intensity"]
        L.append(f"| brightness / contrast / gamma | {cell(i)} | min IoU {fmt(i.get('min_iou'), 3)}; density ratio {i.get('density_ratio_range')} |")
        lv = g["levels"]
        L.append(f"| pyramid levels | {cell(lv)} | ratios {[round(r, 2) if r is not None else None for r in lv.get('ratios', [])]} (allowed {lv.get('threshold')}) |")
        t = g["time"]
        L.append(f"| time budget | {cell(t)} | max {fmt(t.get('max_seconds_per_view'))} s per view (budget {t.get('budget', '-')} s) |")
        L += ["", "Scope of these results:", "",
              ("- Pyramid-level consistency was not run." if lv["status"] == "not run" else
               "- Pyramid-level consistency was checked only between levels " + ("4-5 and 5-6" if m["task"] == "regions" else "0 and 1") + " (other level pairs were not run)."),
              f"- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage {'passes' if c.get('low_limit_device') == 'pass' else 'fails'}."]
        if m["id"].startswith("nd_"):
            L.append("- " + ND_NOTE)
    ev = EVAL / m["id"] / "card-section.md"
    if ev.exists():
        L += ["", ev.read_text().rstrip()]
    return "\n".join(L) + "\n"


def status_md(reg, reps):
    G = reg["gates"]
    L = ["# Model status", "",
         "Generated by `scripts/model_gates/report.py` from the registry (`demo/models/registry.json`) and the committed gate outputs in",
         "`docs/models/gates/`. The viewer's menu lists **stable** models; **experimental** ones only behind the \"show experimental models\"",
         "toggle (with a warning); **retired** ones never. Today no model is stable: the menu shows only \"none\" until one is. Do not edit by hand.", "",
         "## Gated models", "",
         "| model | status | coverage | detects | empty views | intensity | levels | time | reason |", "|---|---|---|---|---|---|---|---|---|"]
    for mid, rep in reps.items():
        g = rep["gates"]
        m = next(x for x in reg["models"] if x["id"] == mid)
        L.append(f"| [`{mid}`](cards/{mid}.md) | {m['status']} | " + " | ".join(cell(g[k]) for k in GATE_NAMES) + f" | {rep['reason']} |")
    L += ["", "## Retired without gates", "", "| model | reason |", "|---|---|"]
    for m in reg["models"]:
        if m["id"] not in reps and m["role"] == "menu" and m["status"] == "retired":
            L.append(f"| `{m['id']}` | {m['status_reason']} |")
    L += ["", "Components (never listed; used inside other models): " + ", ".join(f"`{m['id']}` ({m['status']})" for m in reg["models"] if m["role"] == "component") + ".", ""]
    cl = G["coverage"]["limits"]
    L += ["## What the gates measure", "",
          f"- **coverage** (`scripts/model_gates/coverage.mjs`, no GPU): the hook's own planner (`demo/plan.js`) on the real pyramid of the reference strips,"
          f" {len(G['coverage']['zooms_um_per_px'])} zooms ({', '.join(map(str, G['coverage']['zooms_um_per_px']))} um per screen pixel) x {len(G['coverage']['positions'])} positions,"
          f" a {G['coverage']['panel_px'][0]} x {G['coverage']['panel_px'][1]} px panel, {G['coverage'].get('depth_planes', 9)} planes, device limits {cl['maxStorageBufferBindingSize']} B"
          f" storage binding ({cl.get('source', '')}). Pass: every view inside the declared zoom band is accepted, and every view the viewer accepts runs all of its tiles"
          " (no \"N tiles nearest the centre\" partial result). Views the viewer refuses with \"zoom in first\" are not failures.",
          f"- **detects something / empty / intensity / levels** (`scripts/model_gates/content.py`, Slurm CPU, Python executors that the JS/WebGPU engines are tested against):"
          f" real crops streamed from DANDI 000108 at tissue positions of the reference strips. Empty views (zeros, flat, dark, saturated): foreground fraction <= {G['empty']['max_foreground_fraction']}."
          f" Intensity: raw-intensity gain x0.25 / x4, gamma 0.5 / 2, log-contrast 0.5 / 2; IoU >= {G['intensity']['min_iou']} and object-density ratio in {G['intensity']['density_ratio']}."
          f" Levels: the same physical region at two adjacent pyramid levels, density (cells: objects per mm^2; others: foreground fraction) ratio in {G['levels']['density_ratio']};"
          " only levels 0 and 1 for cells and vessels, 4-5 and 5-6 for regions.",
          f"- **time** (`scripts/model_gates/gpu_time.mjs`, Slurm GPU): {G['time'].get('reference_gpu', '')}; per-view time = median tile time x tiles of the planned view,"
          f" every zoom in the declared band; budget {G['time']['max_seconds_per_view']} s per view.", "",
          "## What the gates do not measure", "",
          "- **Correctness.** There is no ground truth: no gate compares a result with labels. A model can be stable and still wrong in a consistent way.",
          "- The intensity gate is nearly automatic for the hierarchical programs: they rank-normalise their input, so monotone intensity changes only matter through uint16 quantisation."
          " The flat programs re-derive their window from the exposure program, so the gate tests that path, not a fixed window.",
          "- Content gates run the Python executors on single crops (no browser tiling, no halo trimming); coverage runs no model at all (planning only). Browser-vs-Python agreement is covered"
          " by the existing engine parity tests, not re-measured here.",
          "- Time excludes streaming chunks from S3, the exposure program and labelling, and was measured on one data-centre GPU. Laptop GPUs are slower and may grant smaller buffers: with"
          " WebGPU default limits (128 MiB) the coverage plans of the cell and vessel programs fail (`low_limits` in `coverage.json`).",
          "- Coverage assumed the H100's 2 GiB storage-buffer limit. With WebGPU default limits (128 MiB) hier_vessels, hier_cells and the flat cell / vessel programs"
          " fail coverage (only the region models pass), so on such a device even the stable hier_vessels would show partial results.",
          "- Reference models (Neurodesk ONNX / classical): only coverage was evaluated; their content and time gates need onnxruntime-web in a browser and were not run. "
          + ND_NOTE,
          "- For region models the levels and intensity densities use the tissue fraction; white matter is in the IoU but not in the density ratio, and the cortical depth"
          " bands are not gated at all. For cells, density is 2-D objects per mm^2 on one plane.",
          "- Stains other than the reference strips (YO / NN / LEC of sub-MITU01) and other subjects were not tested.", ""]
    return "\n".join(L)


def build(reg):
    cov, content, gpu = _load("coverage.json"), _load("content.json"), _load("gpu_time.json")
    reps = {m["id"]: gate_report(m, reg, cov, content, gpu) for m in reg["models"] if m.get("gate_report")}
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
        errs = check_registry(reg, json.loads((ROOT / "demo/models/registry.schema.json").read_text()))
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
