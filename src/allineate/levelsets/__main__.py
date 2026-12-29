"""``python -m allineate.levelsets`` (issue #156).

  phantom --out DIR            accuracy on the curved-cortex phantoms (known truth)
  bank --out DIR --run RUN     consistency on the #155 held-out views, levels 3-6 (needs the bank and a U-Net run)
  figures --out DIR --bench D  small PNGs: phantom depth maps and saved bank views
  cost --out DIR               timing of the NumPy level-set steps on a bank-sized view (browser estimate input)
  report --phantom J --bench J Markdown tables of the two JSON records
  contrast-views --manifest M --bank B --out J    input of the viewer sweep (scripts/contrast_sweep.mjs), issue #180
  contrast --manifest M --bank B --out DIR        contrast-aware level sets on the sweep views: stability across settings
  contrast-ranges --manifest M --bank B --out J --stability J   display-setting ranges per stain x level (augmentation)
  contrast-figures --manifest M --bank B --out DIR --stability-dir D [--sweep D]   figures of docs/models/CONTRAST.md
  contrast-seams --manifest M --out DIR           YO level sets on the unequalized vs equalized stitch, strip edges
  pipeline-phantom --out DIR                      issue #188: old vs new pipeline on the artifact phantoms (known truth)
  pipeline-views --manifest M --bank B --out DIR  issue #188: stages, contour shares, A/B check and figures on bank views
  pipeline-crosscheck --out DIR                   issue #188: white-matter call vs same-session MBP / SMI312 (streams DANDI)
  pipeline-report --phantom J [--views J] [--crosscheck J]   Markdown tables of the issue #188 records

Deterministic: no random numbers outside the seeded phantoms; LAYNII / CBS Tools are used when ``LAYNII_DIR`` /
``CBSTOOLS_CP`` are set (``pipelines/levelsets/build_tools.sh``)."""
from __future__ import annotations

import argparse
import json
import os
import time

import numpy as np


def cmd_phantom(a):
    from . import bench as B
    rep = B.phantom_accuracy(noise=a.noise, seed=a.seed, external=not a.no_external)
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "phantom_accuracy.json"), "w") as f:
        json.dump(rep, f, indent=1, default=B._json)
    for r in rep["phantoms"]:
        print(r["phantom"], " ".join(f"{m}={v['mae_vs_equivol']:.4f}" for m, v in r["methods"].items()
                                    if v["mae_vs_equivol"] is not None))


def cmd_bank(a):
    from . import bench as B
    B.bank_run(a.out, a.cases, a.run, overrides=a.overrides, max_views=a.max_views, external=not a.no_external,
               keep=set(a.keep or ()))


def _show(ax, img, title, cmap="gray", vmin=None, vmax=None, aspect=1.0):
    ax.imshow(img, cmap=cmap, vmin=vmin, vmax=vmax, aspect=aspect, interpolation="nearest")
    ax.set_title(title, fontsize=7)
    ax.set_xticks([])
    ax.set_yticks([])


def cmd_figures(a):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    from . import bench as B
    from . import core as L
    from . import phantom as PH
    os.makedirs(a.out, exist_ok=True)
    # phantom: truth vs estimates, one plane
    ph = PH.make_shell("cylinder", "crown", (16, 128, 128), (1.0, 1.4142, 1.0), noise=0.05, seed=1)
    sp = np.asarray(ph["spacing"])
    po = B.tissue_levelset(ph["p_tissue"], sp)
    pw = L.nest(po, B.tissue_levelset(ph["p_wm"], sp))
    deps = B.depth_maps(po, pw, sp, external=True)
    z = 8
    cols = [("truth (equivolume)", ph["depth_equivol"])] + [(m, d) for m, d in deps.items()]
    fig, axs = plt.subplots(1, len(cols) + 1, figsize=(1.6 * (len(cols) + 1), 1.9), dpi=110)
    _show(axs[0], ph["p_tissue"][z] + ph["p_wm"][z], "P(tissue) + P(wm)", aspect=sp[1] / sp[2])
    for ax, (t, d) in zip(axs[1:], cols):
        _show(ax, d[z], t, "viridis", 0, 1, sp[1] / sp[2])
    fig.tight_layout()
    fig.savefig(os.path.join(a.out, "phantom_depth.png"))
    plt.close(fig)
    # error vs truth along depth for each method (binned)
    fig, ax = plt.subplots(figsize=(3.6, 2.4), dpi=110)
    t = ph["depth_equivol"]
    ok0 = ph["valid"]
    bins = np.linspace(0, 1, 11)
    for m, d in deps.items():
        ok = ok0 & np.isfinite(d)
        idx = np.digitize(t[ok], bins) - 1
        e = (d - t)[ok]
        ax.plot(0.5 * (bins[1:] + bins[:-1]), [e[idx == i].mean() if (idx == i).any() else np.nan for i in range(10)],
                marker="o", ms=2, lw=1, label=m)
    ax.axhline(0, color="k", lw=0.5)
    ax.set_xlabel("true equivolume depth (0 pial, 1 white matter)", fontsize=7)
    ax.set_ylabel("estimate - truth", fontsize=7)
    ax.tick_params(labelsize=6)
    ax.legend(fontsize=5, frameon=False)
    fig.tight_layout()
    fig.savefig(os.path.join(a.out, "phantom_depth_error.png"))
    plt.close(fig)
    # bank views
    if a.bench and os.path.exists(os.path.join(a.bench, "views.npz")):
        z = np.load(os.path.join(a.bench, "views.npz"), allow_pickle=False)
        keys = sorted({k.split("|")[0] for k in z.files})
        for k in keys:
            g = {n.split("|")[1]: z[n] for n in z.files if n.startswith(k + "|")}
            v = g["v"]
            spv = g["spacing"]
            pl = v.shape[0] // 2
            asp = float(spv[1] / spv[2])
            mets = [m for m in ("equivolume", "laynii_equivol", "cbstools_volume") if f"depth_{m}" in g]
            fig, axs = plt.subplots(1, 2 + len(mets), figsize=(1.7 * (2 + len(mets)), 2.0), dpi=110)
            img = v[pl]
            lo, hi = np.percentile(img[img > 0], [1, 99]) if (img > 0).any() else (0, 1)
            _show(axs[0], img, f"{g['stain']} level {int(g['level'])}", vmin=lo, vmax=hi, aspect=asp)
            _show(axs[1], img, "pial (red), wm (cyan)", vmin=lo, vmax=hi, aspect=asp)
            for phi, c in ((g["phi_pial"][pl], "r"), (g["phi_wm"][pl], "c")):
                if np.isfinite(phi).all() and phi.min() < 0 < phi.max():
                    axs[1].contour(phi, levels=[0], colors=c, linewidths=0.6)
            for ax, m in zip(axs[2:], mets):
                _show(ax, g[f"depth_{m}"][pl], m, "viridis", 0, 1, asp)
            fig.tight_layout()
            safe = k.replace(":", "_").replace("/", "_")
            fig.savefig(os.path.join(a.out, f"bank_{safe}.png"))
            plt.close(fig)
    print("figures in", a.out)


def cmd_cost(a):
    from . import core as L
    from . import phantom as PH
    ph = PH.make_shell("cylinder", "crown", (16, 128, 128), (1.0, 1.4142, 1.0), noise=0.05, seed=1)
    sp = np.asarray(ph["spacing"])
    out = dict(shape=[16, 128, 128], voxels=16 * 128 * 128)

    def tm(fn, n=3):
        ts = []
        for _ in range(n):
            t0 = time.perf_counter()
            r = fn()
            ts.append(time.perf_counter() - t0)
        return r, float(np.median(ts))

    phi, out["seconds_levelset_init"] = tm(lambda: L.probability_to_levelset(ph["p_tissue"], sp))
    _, t20 = tm(lambda: L.evolve(phi, ph["p_tissue"], sp, iters=20, reinit_every=0))
    out["seconds_per_evolve_iter_numpy"] = t20 / 20
    _, out["seconds_reinit"] = tm(lambda: L.subvoxel_distance(phi, sp))
    pw = L.nest(phi, L.probability_to_levelset(ph["p_wm"], sp))
    _, out["seconds_depth_equivolume"] = tm(lambda: L.depth_equivolume(phi, pw, sp))
    # rough operation counts for a GPU / WASM port (per voxel per iteration: gradient, normalized-gradient
    # divergence, update ~ 60 floating-point operations, ~ 10 neighbour reads)
    out["flops_per_iter_estimate"] = 60 * out["voxels"]
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "cost.json"), "w") as f:
        json.dump(out, f, indent=1)
    print(json.dumps(out, indent=1))


def _f(x, nd=2):
    return "-" if x is None else f"{x:.{nd}f}"


def _ci(rep, key="dice"):
    if rep is None:
        return "-"
    v = rep.get(key)
    if v is None:
        return f"withheld (n = {rep.get('positive_views')})"
    ci = ((rep.get("ci95") or {}).get("metrics") or {}).get(key) or {}
    if ci.get("lo") is not None and ci.get("hi") is not None:
        return f"{v:.2f} [{ci['lo']:.2f}, {ci['hi']:.2f}]"
    return f"{v:.2f}"


def cmd_report(a):
    """Markdown tables from phantom_accuracy.json and levelsets_bench.json."""
    lines = []
    if a.phantom:
        with open(a.phantom) as f:
            r = json.load(f)
        ms = list(r["phantoms"][0]["methods"])
        lines += ["| phantom | " + " | ".join(ms) + " |", "|---|" + "---|" * len(ms)]
        for p in r["phantoms"]:
            lines.append(f"| {p['phantom']} | " + " | ".join(
                f"{_f(p['methods'][m]['mae_vs_equivol'], 3)} ({_f(p['methods'][m]['p95_vs_equivol'], 3)})"
                if m in p["methods"] else "-" for m in ms) + " |")
        lines += ["", "| phantom | " + " | ".join(f"{m} BA / MCC" for m in ms) + " |", "|---|" + "---|" * len(ms)]
        for p in r["phantoms"]:
            cells = []
            for m in ms:
                ly = (p["methods"].get(m) or {}).get("layer") or {}
                cells.append(f"{_f(ly.get('balanced_accuracy'))} / {_f(ly.get('mcc'))}")
            lines.append(f"| {p['phantom']} | " + " | ".join(cells) + " |")
        lines.append("")
    if a.bench:
        with open(a.bench) as f:
            r = json.load(f)
        comps = ["levelset_vs_rule", "unet_case_vs_rule", "levelset_vs_full", "unet_case_vs_full",
                 "levelset_vs_unet_case", "infill_levelset_vs_rule", "infill_unet_case_vs_rule"]
        lines += ["| case | variant | " + " | ".join(comps) + " |", "|---|---|" + "---|" * len(comps)]
        for case, cd in r["cases"].items():
            sp = cd["splits"]
            vars_ = sorted({v for s in sp.values() for v in s["variants"]})
            for var in vars_:
                cells = []
                for c in comps:
                    vals = [_ci(sp[s]["variants"].get(var, {}).get("comparisons", {}).get(c)) for s in sp]
                    cells.append(" / ".join(vals) if any(v != "-" for v in vals) else "-")
                lines.append(f"| {case} | {var} | " + " | ".join(cells) + " |")
        lines.append("")
        lines += [("| case | variant | split | views | both boundaries by level (3/4/5/6) | centre call vs stratum: "
                   "confusion (rows cortex, wm; cols cortex, wm, outside) | vs U-Net cls | depth diff vs equivolume |"),
                  "|---|---|---|---|---|---|---|---|"]
        for case, cd in r["cases"].items():
            for s, sd in cd["splits"].items():
                for var, vd in sd["variants"].items():
                    sm = vd["summary"]
                    bl = "/".join(f"{sm['by_level'].get(str(l), sm['by_level'].get(l, {})).get('both_boundaries', '-')}"
                                  f" of {sm['by_level'].get(str(l), sm['by_level'].get(l, {})).get('views', '-')}"
                                  for l in (3, 4, 5, 6))

                    def cm(k, sm=sm):
                        x = sm.get(k)
                        return "-" if not x else str(x["report"]["confusion"][:2])
                    dd = ", ".join(f"{m} {d['mean']:.2f}" for m, d in sm.get("depth_mean_abs_diff_vs_equivolume",
                                                                              {}).items())
                    lines.append(f"| {case} | {var} | {s} | {vd['views']} | {bl} | {cm('centre_call_vs_stratum')} | "
                                 f"{cm('centre_call_vs_unet_cls')} | {dd or '-'} |")
    out = "\n".join(lines)
    print(out)
    if a.out:
        with open(a.out, "w") as f:
            f.write(out + "\n")


def _views(man, ids):
    """The manifest rows of ``ids`` (default ``contrast.SWEEP_VIEWS``); a clear error for an unknown view id."""
    from . import contrast as C
    ids = list(ids or C.SWEEP_VIEWS)
    bad = [i for i in ids if i not in man]
    if bad:
        raise SystemExit(f"unknown view id(s) not in the manifest: {', '.join(bad)}")
    return [man[i] for i in ids]


def _k(text):
    k = int(text)
    if k < 2:
        raise argparse.ArgumentTypeError("--k must be >= 2 (k intensity classes give k - 1 boundaries)")
    return k


def cmd_contrast_views(a):
    from . import contrast as C
    man = C.read_manifest(a.manifest)
    with open(a.assets) as f:
        assets = json.load(f)
    out = []
    for r in _views(man, a.views):
        try:
            out.append(C.viewer_view(r, C.bank_view(a.bank, r), assets))
        except C.NoDataError as e:
            raise SystemExit(f"{r['view_id']}: {e}") from e
    with open(a.out, "w") as f:
        json.dump(out, f, indent=1)
    print(len(out), "views ->", a.out)


def cmd_contrast(a):
    from . import contrast as C
    man = C.read_manifest(a.manifest)
    os.makedirs(a.out, exist_ok=True)
    rep = dict(issue=180, kind="consistency_not_accuracy", k=a.k, windows=C.WINDOWS, shader_default=C.SHADER_DEFAULT,
               note=C.stability.__doc__.split("\n\n")[0], views={})
    keep = {}
    for r in _views(man, a.views):
        vid = r["view_id"]
        v = C.bank_view(a.bank, r)
        sp = C.view_spacing(r)
        t0 = time.time()
        try:
            rec, phis = C.stability(v, sp, k=a.k)
        except C.NoDataError as e:
            print(vid, "skipped:", e, flush=True)
            rep.setdefault("views_without_data", []).append(vid)
            continue
        rec.update(stain=r["stain"], level=int(r["level"]), tissue=r["tissue"], split=r["split"],
                   spacing_um=[float(x) for x in sp], seconds=round(time.time() - t0, 1))
        rep["views"][vid] = rec
        keep.update({f"{vid}|{n}|{j}": p.astype(np.float32) for n, ph in phis.items() for j, p in enumerate(ph)})
        print(vid, f"{rec['seconds']}s", flush=True)
    with open(os.path.join(a.out, "contrast_stability.json"), "w") as f:
        json.dump(rep, f, indent=1)
    np.savez_compressed(os.path.join(a.out, "levelsets.npz"), **keep)


def cmd_contrast_ranges(a):
    from . import contrast as C
    man = C.read_manifest(a.manifest)
    rows = [r for r in man.values() if r["split"] != "train" and r["stain"] in ("YO", "NN", "LEC")
            and 3 <= int(r["level"]) <= 6]
    with open(a.stability) as f:
        st = json.load(f)
    ranges = C.exposure_ranges(rows, a.bank, st)
    doc = dict(issue=180, kind="display_setting_ranges",
               note=("Display settings that expose structure, per stain and bank level, for training augmentation. "
                     "Values act on log counts l = log(I + 1) through the viewer's shader: u = clamp((l - lo) / "
                     "(hi - lo)); u = clamp((u - 0.5) * contrast + 0.5 + brightness); gray = u ** gamma, with (lo, hi) "
                     "the view's percentiles. gamma.range: gammas (searched on the grid gamma.grid, 0.3-3, inside the "
                     "viewer slider) whose tissue spread (interquartile range of gray over the bank's tissue mask) is "
                     "at least gamma 1's on the view-wide window p1-p99.5; *_upper_window: the same on the tissue "
                     "window p50-p99.9 (medians over held-out views); *_at_grid_edge: the best gamma is a grid end, so "
                     "the optimum may lie outside the grid. window_percentiles.stable: the tested window channels "
                     "(<window>/g<gamma>, windows in window_percentiles.windows) whose in-tissue level-set boundaries "
                     "stayed within one voxel of the reference boundary of the same index in every one of "
                     "stability_views swept views (docs/models/CONTRAST.md). Entries with prior: true are hand-picked, "
                     "not measured. Scales are in voxels of the level; voxel_um converts them to micrometers. "
                     "Consistency, not accuracy: no truth exists for these structures."),
               shader=dict(default=C.SHADER_DEFAULT, gamma_slider=list(C.GAMMA_LIMITS)), windows=C.WINDOWS,
               ranges=ranges)
    with open(a.out, "w") as f:
        json.dump(doc, f, indent=1)
    print(len(ranges), "stain x level entries ->", a.out)


def cmd_contrast_figures(a):
    from . import contrast_figs as F
    for p in F.make_all(a.manifest, a.bank, a.stability_dir, a.sweep, a.out, assets_path=a.assets):
        print(p)


def cmd_contrast_seams(a):
    from . import contrast_figs as F
    for p in F.make_seams(a.manifest, a.assets, a.out):
        print(p)


def cmd_pipeline_phantom(a):
    from . import pipeline as PL
    from . import pipeline_figs as PF
    os.makedirs(a.out, exist_ok=True)
    rec = PL.phantom_eval(seeds=tuple(a.seeds) if a.seeds else None)
    rec["summary"] = PL.summarize_phantom(rec)
    with open(os.path.join(a.out, "pipeline_phantom.json"), "w") as f:
        json.dump(rec, f, indent=1, default=PF._json)
    if not a.no_figure:
        print(PF.phantom_figure(a.out, seed=(a.seeds or [1])[0]))
    print(_phantom_table(rec["summary"]))


def cmd_pipeline_views(a):
    from . import pipeline_figs as PF
    PF.bank_views(a.manifest, a.bank, a.out, a.assets, views=a.views or PF.VIEWS, seams=not a.no_seams)


def cmd_pipeline_crosscheck(a):
    from . import pipeline_figs as PF
    rec = PF.mbp_crosscheck(a.assets, a.out, level=a.level)
    print(json.dumps({k: rec.get(k) for k in ("white_matter_named", "MBP", "SMI312")}, indent=1, default=PF._json))


def _ms(d, nd=2, pct=False, unit=""):
    """mean +- SD (n if some phantoms had no value) of a ``summarize_phantom`` entry."""
    if not d or d.get("mean") is None:
        return "-"
    if pct:
        t = f"{d['mean']:.0%} +- {d['sd']:.0%}"
    else:
        t = f"{d['mean']:.{nd}f} +- {d['sd']:.{nd}f}"
    return t + unit


def _phantom_table(summary, sets=None):
    rows = [r for r in summary if sets is None or r["artifacts"] in sets]
    lines = [("| phantoms | variant | n | balanced accuracy | MCC | GM/WM balanced accuracy | GM/WM macro-F1 | "
              "recall bg / GM / WM | GM rim called WM | WM boundary (um) | WM found |"),
             "|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in rows:
        rc = " / ".join(_f((r["recall"][k] or {}).get("mean")) for k in ("background", "gray_matter", "white_matter"))
        n = f"{r['seeds']}" + (f" ({r['withheld']} withheld)" if r.get("withheld") else "")
        lines.append(f"| {r['artifacts']} | {r['variant']} | {n} | {_ms(r['balanced_accuracy'])} | {_ms(r['mcc'])} | "
                     f"{_ms(r['gm_wm_balanced_accuracy'])} | {_ms(r['gm_wm_macro_f1'])} | {rc} | "
                     f"{_ms(r['rim_called_wm'], pct=True)} | {_ms(r['wm_boundary_um'], 0)} | "
                     f"{r['wm_found']} of {r['seeds']} |")
    return "\n".join(lines)


def _pf(ab):
    return "-" if not ab else ("pass" if ab["verdict"]["passed"] else "fail")


def cmd_pipeline_report(a):
    lines = []
    if a.phantom:
        with open(a.phantom) as f:
            r = json.load(f)
        lines += [_phantom_table(r["summary"]), ""]
    if a.views:
        with open(a.views) as f:
            r = json.load(f)
        lines += ["| view | stage | in-tissue contour edge-parallel | seam-parallel (chance) | block-parallel |",
                  "|---|---|---|---|---|"]
        for vid, x in r["views"].items():
            for st, s in x["shares"].items():
                pc = lambda v: "-" if v is None else f"{v:.0%}"
                lines.append(f"| {vid} | {st} | {pc(s.get('edge_parallel'))} | {pc(s.get('seam_parallel'))} "
                             f"({pc(s.get('seam_chance'))}) | {pc(s.get('block_parallel'))} |")
        lines += ["", "| view | feature-stack variant: evolved edge-parallel | white matter named | naming effect |",
                  "|---|---|---|---|"]
        for vid, x in r["views"].items():
            fs = x.get("feature_stack") or {}
            e = (fs.get("shares") or {}).get("edge_parallel")
            nm = (fs.get("naming") or {}).get("effect")
            lines.append(f"| {vid} | {'-' if e is None else f'{e:.0%}'} | {fs.get('white_matter') or 'no'} | "
                         f"{'-' if nm is None else f'{nm:.2f}'} |")
        lines += ["", ("| view | white matter named | naming effect (inner - outer, robust SD) | A: new / old | "
                       "B: new / old | B in band | A/B check: new / feature stack / old |"),
                  "|---|---|---|---|---|---|---|"]
        for vid, x in r["views"].items():
            nm = (x["evolve"].get("naming") or {})
            ab = x.get("ab")
            eff = nm.get("effect")
            effs = "-" if eff is None else f"{eff:.2f}"
            if ab:
                p = ab["points"]
                lines.append(f"| {vid} | {x['evolve'].get('white_matter') or 'no'} | {effs} | "
                             f"{p['A']['call']} / {x['ab_old']['points']['A']['call']} | {p['B']['call']} / "
                             f"{x['ab_old']['points']['B']['call']} | {p['B']['in_band']} | "
                             f"{'pass' if ab['verdict']['passed'] else 'fail'} / "
                             f"{_pf((x.get('feature_stack') or {}).get('ab'))} / "
                             f"{'pass' if x['ab_old']['verdict']['passed'] else 'fail'} |")
            else:
                lines.append(f"| {vid} | {x['evolve'].get('white_matter') or 'no'} | {effs} | - | - | - | - |")
    if a.crosscheck:
        with open(a.crosscheck) as f:
            r = json.load(f)
        lines += ["", ("| reference | call | balanced accuracy [95% CI planes; 1 mm blocks] | MCC [95% CI planes; "
                       "1 mm blocks] | cortex recall / precision | white matter recall / precision |"),
                  "|---|---|---|---|---|---|"]

        def ci(x, k):
            out = []
            for key in ("ci95_plane", "ci95_block"):
                m = ((x.get(key) or {}).get("metrics") or {}).get(k) or {}
                out.append("-" if m.get("lo") is None else f"{m['lo']:.2f}-{m['hi']:.2f}")
            return f"[{out[0]}; {out[1]}]"
        for ref in ("MBP", "SMI312"):
            for c, x in ((r.get(ref) or {}).get("calls") or {}).items():
                pc, pw = x["per_class"]["cortex"], x["per_class"]["white_matter"]
                lines.append(f"| {ref} | {c} | {_f(x['balanced_accuracy'])} {ci(x, 'balanced_accuracy')} | "
                             f"{_f(x['mcc'])} {ci(x, 'mcc')} | {_f(pc['recall'])} / "
                             f"{_f(pc['precision'])} | {_f(pw['recall'])} / {_f(pw['precision'])} |")
    out = "\n".join(lines)
    print(out)
    if a.out:
        with open(a.out, "w") as f:
            f.write(out + "\n")


# --------------------------------------------------------------------------------- issue #209: zoom-aware labels

def cmd_zoom_phantom(a):
    from . import zoomlabels_eval as E
    os.makedirs(a.out, exist_ok=True)
    sets = E.phantom_sets()
    if a.sets:
        sets = {k: v for k, v in sets.items() if k in a.sets}
    rec = E.phantom_eval(sets=sets, out=a.out)
    with open(os.path.join(a.out, "zoom_phantom.json"), "w") as f:
        json.dump(rec, f, indent=1, default=E._json)
    if not a.no_figure:
        cases = [E.phantom_case(s, fam)[1] for fam, s in (("crown", 100), ("crown", 101), ("fundus", 200),
                                                          ("fundus", 201))]
        print(E.phantom_figure(cases, os.path.join(a.out, "zoom-phantom.png")))
    print(E.report_phantom(rec))


def cmd_zoom_views(a):
    from . import contrast as C
    from . import zoomlabels_eval as E
    man = C.read_manifest(a.manifest)
    with open(a.assets) as f:
        assets = json.load(f)
    todo = [tuple(x.split(":")) if ":" in x else (x, None) for x in a.views] if a.views else E.select_stacks(man)
    todo = todo[a.index::a.of]
    for vid, st in todo:
        try:
            E.run_group(vid, man, a.bank, assets, a.out, stain=st if st and st != man[vid]["stain"] else None)
        except Exception as e:  # noqa: BLE001                 # record and go on: one stack must not stop the rest
            import traceback
            traceback.print_exc()
            print(f"{vid} {st}: failed: {type(e).__name__}: {e}", flush=True)


def cmd_zoom_myelin(a):
    from . import zoomlabels_eval as E
    E.myelin_eval(a.assets, a.out)


def cmd_zoom_report(a):
    from . import zoomlabels_eval as E
    out = E.report(a.phantom, a.myelin, a.views)
    print(out)
    if a.out:
        with open(a.out, "w") as f:
            f.write(out + "\n")


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m allineate.levelsets", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("phantom")
    p.add_argument("--out", required=True)
    p.add_argument("--noise", type=float, default=0.05)
    p.add_argument("--seed", type=int, default=1)
    p.add_argument("--no-external", action="store_true")
    p.set_defaults(fn=cmd_phantom)
    p = sub.add_parser("bank")
    p.add_argument("--out", required=True)
    p.add_argument("--run", required=True, help="directory of a training run (the U-Net tissue head)")
    p.add_argument("--cases", nargs="*", default=["vol3d", "vol3d_gaps", "stack2d_gaps", "plane2d"])
    p.add_argument("--max-views", type=int, default=0)
    p.add_argument("--no-external", action="store_true")
    p.add_argument("--keep", nargs="*", help="view ids whose arrays are saved for figures")
    p.add_argument("overrides", nargs="*", help="config overrides key=value (e.g. data.sha256sums=...)")
    p.set_defaults(fn=cmd_bank)
    p = sub.add_parser("figures")
    p.add_argument("--out", required=True)
    p.add_argument("--bench", help="bank run directory with views.npz")
    p.set_defaults(fn=cmd_figures)
    p = sub.add_parser("cost")
    p.add_argument("--out", required=True)
    p.set_defaults(fn=cmd_cost)
    p = sub.add_parser("report")
    p.add_argument("--phantom")
    p.add_argument("--bench")
    p.add_argument("--out")
    p.set_defaults(fn=cmd_report)
    assets = os.path.join(os.path.dirname(__file__), "..", "..", "..", "packages", "app", "site", "assets.json")

    def contrast_parser(name, fn, help_):
        p = sub.add_parser(name, help=help_)
        p.add_argument("--manifest", required=True, help="bank manifest.csv.gz")
        p.add_argument("--bank", required=True, help="bank directory (shards/)")
        p.add_argument("--out", required=True)
        p.set_defaults(fn=fn)
        return p
    p = contrast_parser("contrast-views", cmd_contrast_views, "input of the viewer sweep")
    p.add_argument("--views", nargs="*", help="view ids (default: contrast.SWEEP_VIEWS)")
    p.add_argument("--assets", default=assets, help="the app's asset list (strips of each acquisition)")
    p = contrast_parser("contrast", cmd_contrast, "contrast-aware level sets: stability across settings")
    p.add_argument("--views", nargs="*", help="view ids (default: contrast.SWEEP_VIEWS)")
    p.add_argument("--k", type=_k, default=3, help="intensity classes inside the tissue (>= 2)")
    p = contrast_parser("contrast-ranges", cmd_contrast_ranges, "display-setting ranges per stain x level")
    p.add_argument("--stability", required=True, help="contrast_stability.json of the contrast command")
    p = contrast_parser("contrast-figures", cmd_contrast_figures, "figures of docs/models/CONTRAST.md")
    p.add_argument("--stability-dir", required=True, help="output directory of the contrast command")
    p.add_argument("--sweep", help="output directory of scripts/contrast_sweep.mjs (viewer figures)")
    p.add_argument("--assets", default=assets, help="the app's asset list (strips of each acquisition)")
    p = sub.add_parser("contrast-seams", help="YO level sets on the unequalized vs equalized virtual stitch")
    p.add_argument("--manifest", required=True, help="bank manifest.csv.gz")
    p.add_argument("--out", required=True)
    p.add_argument("--assets", default=assets, help="the app's asset list (strips of each acquisition)")
    p.set_defaults(fn=cmd_contrast_seams)
    p = sub.add_parser("pipeline-phantom", help="issue #188: old vs new on the artifact phantoms")
    p.add_argument("--out", required=True)
    p.add_argument("--seeds", type=int, nargs="*", help="override every phantom set's seeds (default: pipeline.phantom_sets)")
    p.add_argument("--no-figure", action="store_true")
    p.set_defaults(fn=cmd_pipeline_phantom)
    p = sub.add_parser("pipeline-views", help="issue #188: stages, contour shares, A/B check, figures")
    p.add_argument("--manifest", required=True, help="bank manifest.csv.gz")
    p.add_argument("--bank", required=True, help="bank directory (shards/)")
    p.add_argument("--out", required=True)
    p.add_argument("--views", nargs="*", help="view ids (default: pipeline_figs.VIEWS)")
    p.add_argument("--assets", default=assets, help="the app's asset list (strips of each acquisition)")
    p.add_argument("--no-seams", action="store_true", help="do not read the stitch geometry (offline)")
    p.set_defaults(fn=cmd_pipeline_views)
    p = sub.add_parser("pipeline-crosscheck", help="issue #188: white matter vs same-session MBP / SMI312")
    p.add_argument("--out", required=True)
    p.add_argument("--level", type=int, default=5)
    p.add_argument("--assets", default=assets, help="the app's asset list (strips of each acquisition)")
    p.set_defaults(fn=cmd_pipeline_crosscheck)
    p = sub.add_parser("pipeline-report", help="Markdown tables of the issue #188 records")
    p.add_argument("--phantom")
    p.add_argument("--views")
    p.add_argument("--crosscheck")
    p.add_argument("--out")
    p.set_defaults(fn=cmd_pipeline_report)
    p = sub.add_parser("zoom-phantom", help="issue #209: zoom-aware labels on the density phantoms (accuracy)")
    p.add_argument("--out", required=True)
    p.add_argument("--no-figure", action="store_true")
    p.add_argument("--sets", nargs="*", help="only these phantom sets (names from zoomlabels_eval.phantom_sets)")
    p.set_defaults(fn=cmd_zoom_phantom)
    p = sub.add_parser("zoom-views", help="issue #209: labels of bank zoom stacks (restart-safe per stack)")
    p.add_argument("--manifest", required=True, help="bank manifest.csv.gz")
    p.add_argument("--bank", required=True, help="bank directory (shards/)")
    p.add_argument("--out", required=True)
    p.add_argument("--views", nargs="*", help="level-5 view ids, optionally view:STAIN (default: select_stacks)")
    p.add_argument("--index", type=int, default=0, help="this task's index (Slurm array)")
    p.add_argument("--of", type=int, default=1, help="number of tasks")
    p.add_argument("--assets", default=assets, help="the app's asset list (strips of each acquisition)")
    p.set_defaults(fn=cmd_zoom_views)
    p = sub.add_parser("zoom-myelin", help="issue #209: white matter vs same-sample MBP / SMI312")
    p.add_argument("--out", required=True)
    p.add_argument("--assets", default=assets, help="the app's asset list (strips of each acquisition)")
    p.set_defaults(fn=cmd_zoom_myelin)
    p = sub.add_parser("zoom-report", help="issue #209: Markdown tables")
    p.add_argument("--phantom", help="zoom_phantom.json")
    p.add_argument("--myelin", help="directory of myelin-*.json")
    p.add_argument("--views", help="directory of the zoom-views records")
    p.add_argument("--out")
    p.set_defaults(fn=cmd_zoom_report)
    a = ap.parse_args(argv)
    a.fn(a)


if __name__ == "__main__":
    main()
