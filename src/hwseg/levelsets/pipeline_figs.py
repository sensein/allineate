"""Figures and bank-view runs for the issue #188 pipeline (docs/models/LEVELSETS.md, "Normalized features and
region-based level sets"). Small PNGs (72 dpi, 64-color palette, no metadata beyond the image).

``bank_views`` runs the old and new pipelines on the views of ``VIEWS`` (YO views a-c of LEVELSETS.md plus one NN
and one LEC view of the #180 sweep set), records each stage's in-tissue boundary and its edge-, seam- and
block-parallel shares, the A/B check on the YO views, and draws one figure per view: raw -> normalized -> features ->
evolved, with the strip seams (orange dashes, from the stitch geometry) and the tissue edge (red).

``phantom_figure`` draws one artifact phantom with the truth, the old and the new labels.

``mbp_crosscheck``: the white-matter call on a YO slab against the same-session myelin (MBP) and axon (SMI312)
stains at the same positions, where white matter is bright: a cross-check against a well-understood contrast, not
ground truth (the myelin reference is itself an Otsu split)."""
from __future__ import annotations

import json
import os

import numpy as np

from . import contrast as C
from . import pipeline as PL
from .contrast_figs import PLANE, YO_AB

VIEWS = ("0032-sulci-0-L6", "0032-cortex-0-L6", "0032-cortex-0-L5", "0031-white_matter-0-L5", "0030-white_matter-0-L6")
STAGES = ("raw", "normalized", "features", "evolved")


def _plt():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    return plt


def _save(fig, path):
    """Save a small PNG without software / text metadata and with a 64-color palette."""
    from PIL import Image
    fig.savefig(path, metadata={"Software": None})
    im = Image.open(path).convert("RGB").quantize(64)
    im.save(path, optimize=True)


def seam_rows_for(row, assets):
    """Strip-edge rows of a bank view's box (``contrast_figs.strip_edges``, stitch geometry read from the OME-Zarr
    metadata over the network); None when the metadata cannot be read."""
    try:
        from ..data import StreamedSlab
        from .contrast_figs import slab_box, strip_edges
        slab = StreamedSlab(C.slab_strips(row, assets), equalize=False)
        box = slab_box(row, slab)
        return strip_edges(slab, int(row["level"]), box)
    except Exception as e:  # noqa: BLE001                     # offline: no seams drawn, recorded as unknown
        print("seam geometry unavailable:", type(e).__name__, e, flush=True)
        return None


def _contour(ax, phi, color, lw=0.8, ls="solid"):
    if phi is not None and np.isfinite(phi).all() and phi.min() < 0 < phi.max():
        ax.contour(phi, levels=[0], colors=color, linewidths=lw, linestyles=ls)


def _pct(x):
    return "-" if x is None else f"{x:.0%}"


def view_figure(vid, v, sp, seams, run, stages, shares, out, ab=None, title=""):
    """One row of panels for a bank view at plane 8 (see the module docstring)."""
    plt = _plt()
    asp = float(sp[1] / sp[2])
    nz, fs, res = run["norm"], run["feats"], run["result"]
    lo, hi = C.robust_window(v, 1, 99.5)
    feat2 = "density" if "density" in fs else "variance"
    panels = [
        ("raw (log p1-p99.5)", C.display(v[PLANE], lo, hi), "raw"),
        ("normalized z (-3..3)", np.clip((np.nan_to_num(nz["z"][PLANE]) + 3) / 6, 0, 1), "normalized"),
        (feat2, fs[feat2][PLANE], None),
        ("coherence", fs["coherence"][PLANE], "features"),
        ("evolved (Chan-Vese)", np.clip((np.nan_to_num(nz["z"][PLANE]) + 3) / 6, 0, 1), "evolved"),
    ]
    fig, axs = plt.subplots(1, len(panels) + 1, figsize=(2.05 * (len(panels) + 1), 2.05 * asp + 0.75), dpi=72,
                            gridspec_kw=dict(width_ratios=[1] * len(panels) + [1.25]))
    for ax, (t, im, st) in zip(axs, panels):
        f = np.asarray(im, np.float64)
        ok = np.isfinite(f)
        vmin, vmax = (0, 1) if st in ("raw", "normalized", "evolved") or t == "coherence" else (
            np.percentile(f[ok], [2, 98]) if ok.any() else (0, 1))
        ax.imshow(np.where(ok, f, np.nan), cmap="gray" if st != "features" else "magma", vmin=vmin, vmax=vmax,
                  aspect=asp, interpolation="nearest")
        for r in seams or []:
            ax.axhline(r - 0.5, color="#ff8c00", lw=0.7, ls="--")
        if st in stages:
            pt, pc = stages[st]
            _contour(ax, pt[PLANE], "r", 0.7)
            _contour(ax, pc[PLANE], "#00e5ff", 0.8)
            s = shares.get(st) or {}
            t = f"{t}\nedge-par {_pct(s.get('edge_parallel'))}, seam-par {_pct(s.get('seam_parallel'))}" \
                f" ({_pct(s.get('seam_chance'))})"
        if st == "evolved":
            b = res["band"][PLANE].astype(float)
            ax.imshow(np.where(b > 0, 1.0, np.nan), cmap="autumn", alpha=0.25, aspect=asp, interpolation="nearest")
            wm = res["record"].get("white_matter")
            t += f"\nwhite matter: {'named' if wm else 'not named'}"
        if ab:
            for key, col in (("A", "#ff2bd6"), ("B", "#00e5ff")):
                r_, c_ = ab[key]
                ax.plot([c_], [r_], marker="o", ms=6, mfc="none", mec=col, mew=1.2)
                ax.text(c_ + 3, r_ - 3, key, color=col, fontsize=7, weight="bold")
        ax.set_title(t, fontsize=6)
        ax.set_xticks([])
        ax.set_yticks([])
    ax = axs[-1]
    e = nz["record"].get("edge") or {}
    if e.get("centers_um"):
        ax.plot(np.asarray(e["centers_um"]) / 1e3, e["median"], "k.-", lw=0.8, ms=3, label="after bias")
        ax.axhline(e["plateau"], color="0.5", lw=0.6, ls=":", label="plateau (1.5-3 mm)")
        ax.axvline(e["edge_um"] / 1e3, color="r", lw=0.6, ls="--", label=f"falloff extent {e['edge_um']:.0f} um")
        ax.set_xlabel("distance to tissue edge (mm)", fontsize=6)
        ax.set_ylabel("median log count", fontsize=6)
        ax.legend(fontsize=5, frameon=False)
    ax.set_title("edge falloff (measured)", fontsize=6)
    ax.tick_params(labelsize=5)
    fig.suptitle(title or vid, fontsize=7)
    fig.tight_layout()
    path = os.path.join(out, f"pipeline-{vid}.png")
    _save(fig, path)
    import matplotlib.pyplot as plt2
    plt2.close(fig)
    return path


def bank_views(manifest, bank, out, assets_path, views=VIEWS, seams=True):
    """Old and new pipelines on ``views`` (see the module docstring); writes ``pipeline_views.json`` and the
    figures. Returns the record."""
    os.makedirs(out, exist_ok=True)
    man = C.read_manifest(manifest)
    with open(assets_path) as f:
        assets = json.load(f)
    rec = dict(issue=188, kind="consistency_not_accuracy (A/B: one annotator's call)", views={})
    for vid in views:
        r = man[vid]
        v = C.bank_view(bank, r).astype(np.float64)
        sp = C.view_spacing(r)
        rows = seam_rows_for(r, assets) if seams else None
        run = PL.run_view(v, sp, r["stain"], seam_rows=rows)
        old = PL.old_view(v, sp)
        st = PL.stage_boundaries(v, sp, run, old)
        sh = {k: PL.contour_shares(pc, pt, rows, sp) for k, (pt, pc) in st.items()}
        x = dict(stain=r["stain"], level=int(r["level"]), tissue=r["tissue"], spacing_um=[float(s) for s in sp],
                 seam_rows=rows, seconds=run["seconds"], stack=run["stack_names"], shares=sh,
                 normalize={k: run["norm"]["record"][k] for k in ("steps", "bias", "edge", "tissue_fraction")},
                 features=run["feature_record"], evolve={k: run["result"]["record"].get(k) for k in
                                                         ("band_um", "naming", "white_matter", "wm_cv", "tissue_cv")})
        # the feature-stack variant (the default before the #188 review), reported next to the default
        from . import features as FE
        run_fs = PL.run_view(v, sp, r["stain"], seam_rows=rows, stack_names=FE.FEATURE_STACK)
        x["feature_stack"] = dict(
            stack=run_fs["stack_names"], naming=run_fs["result"]["record"].get("naming"),
            white_matter=run_fs["result"]["record"].get("white_matter"),
            shares=PL.contour_shares(run_fs["result"]["phi_in"], run_fs["result"]["phi_pial"], rows, sp))
        ab = YO_AB.get(vid)
        if ab:
            chk = PL.ab_check(run, ab, PLANE)
            x["ab"] = dict(points=chk, verdict=PL.ab_verdict(chk, sp))
            fchk = PL.ab_check(run_fs, ab, PLANE)
            x["feature_stack"]["ab"] = dict(points=fchk, verdict=PL.ab_verdict(fchk, sp))
            # the old pipeline at the same points, with the same test (its white-matter level set is always named)
            oldrun = dict(result=dict(phi_pial=old["phi_pial"], phi_in=old["phi_wm"], phi_wm=old["phi_wm"],
                                      band=np.zeros(v.shape, bool), record=dict(white_matter="white_matter")))
            ochk = PL.ab_check(oldrun, ab, PLANE)
            x["ab_old"] = dict(points=ochk, verdict=PL.ab_verdict(ochk, sp))
        title = (f"{vid}: {r['stain']}, level {r['level']} ({sp[2]:.0f} x {sp[1]:.0f} um), plane {PLANE}; red tissue "
                 "edge, cyan in-tissue boundary, orange dashes strip seams, shaded = edge band")
        x["figure"] = os.path.basename(view_figure(vid, v, sp, rows, run, st, sh, out, ab, title))
        rec["views"][vid] = x
        print(vid, json.dumps({k: (s.get("edge_parallel"), s.get("seam_parallel")) for k, s in sh.items()}),
              x.get("ab", {}).get("verdict"), flush=True)
    with open(os.path.join(out, "pipeline_views.json"), "w") as f:
        json.dump(rec, f, indent=1, default=_json)
    return rec


def _json(o):
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, np.ndarray):
        return o.tolist()
    return str(o)


def phantom_figure(out, seed=1):
    """Three artifact phantoms (all artifacts), plane 8: the fixed geometry, a held-out geometry and a shallow-WM
    geometry (``pipeline.phantom_sets``), each as log counts, normalized z, truth, old labels and the new labels
    (default intensity only, and the feature stack), with the strip seams."""
    from . import features as FE
    from . import phantom as PH
    plt = _plt()
    from matplotlib.colors import ListedColormap
    cm = ListedColormap(["#222222", "#d9a441", "#4a7fd6"])
    specs = [("fixed", dict(geometry="fixed")), ("held-out", dict(geometry="random")),
             ("shallow WM", dict(geometry="shallow"))]
    fig, axs = plt.subplots(len(specs), 6, figsize=(12.0, 2.3 * len(specs)), dpi=72)
    for row, (name, sp_) in zip(axs, specs):
        ph, _ = PL._make_phantom(dict(sp_, artifacts=PH.ARTIFACTS), seed)
        sp = np.asarray(ph["spacing"])
        old = PL.old_view(ph["l"], sp)
        run = PL.run_view(ph["l"], sp, "YO", seam_rows=ph["seam_rows"])
        run_fs = PL.run_view(ph["l"], sp, "YO", seam_rows=ph["seam_rows"], stack_names=FE.FEATURE_STACK)
        asp = float(sp[1] / sp[2])
        panels = [(f"{name}: WM {ph['thickness_um']:.0f} um deep, falloff {ph['edge_um']:.0f} um",
                   ph["l"][PLANE], "gray", None),
                  ("normalized z", np.clip((np.nan_to_num(run["norm"]["z"][PLANE]) + 3) / 6, 0, 1), "gray", None),
                  ("truth", ph["labels"][PLANE], cm, (0, 2)), ("old (#172/#187)", old["labels"][PLANE], cm, (0, 2)),
                  ("new, intensity only (default)", PL._labels_new(run)[PLANE], cm, (0, 2)),
                  ("new, feature stack", PL._labels_new(run_fs)[PLANE], cm, (0, 2))]
        for ax, (t, im, cmap, lim) in zip(row, panels):
            im = np.asarray(im, np.float64)
            if lim:
                im = np.where(ph["labels"][PLANE] < 0, np.nan, im)
            ax.imshow(im, cmap=cmap, vmin=lim[0] if lim else None, vmax=lim[1] if lim else None, aspect=asp,
                      interpolation="nearest")
            for r in ph["seam_rows"]:
                ax.axhline(r - 0.5, color="#ff8c00", lw=0.6, ls="--")
            ax.set_title(t, fontsize=6)
            ax.set_xticks([])
            ax.set_yticks([])
    fig.suptitle(f"artifact phantoms, seed {seed}: dark background, orange gray matter, blue white matter, white = no "
                 "data; orange dashes = strip seams", fontsize=7)
    fig.tight_layout()
    path = os.path.join(out, "pipeline-phantom.png")
    _save(fig, path)
    plt.close(fig)
    return path


# ------------------------------------------------------------------------------------------- MBP / SMI312 cross-check

CROSSCHECK = dict(sub="mEhm", sample="112O6R8", session="20220923h14m06s10", nuclear="YO",
                  references=("MBP", "SMI312"))


def _strips(assets, sub, sample, session, stain):
    xs = sorted((a for a in assets if (a["sub"], a["sample"], a["session"], a["stain"]) == (sub, sample, session,
                                                                                            stain)),
                key=lambda a: a["chunk"])
    return [a["zarr"] for a in xs]


def mbp_crosscheck(assets_path, out, level=5, planes=16, spec=CROSSCHECK):
    """The white-matter call on the nuclear stain of a slab against the same-session myelin / axon stains, read at
    the same voxels (see the module docstring). Each reference is normalized like the nuclear stain
    (``normalize.normalize``) and split by Otsu of its 150 um-smoothed intensity inside the nuclear stain's tissue
    (bright = white matter). Reports per-class numbers (source ``program``: consistency, not accuracy) for the old
    and new white-matter calls, over tissue voxels outside the edge band. Returns the record."""
    from .. import snapshot as S
    from ..data import StreamedSlab
    from . import features as FE
    from . import normalize as N
    os.makedirs(out, exist_ok=True)
    with open(assets_path) as f:
        assets = json.load(f)
    ids = {s: _strips(assets, spec["sub"], spec["sample"], spec["session"], s)
           for s in (spec["nuclear"],) + tuple(spec["references"])}
    rec = dict(issue=188, kind="cross_check_not_ground_truth", spec=spec, level=level, strips=ids)
    slabs = {s: StreamedSlab(i, equalize=True) for s, i in ids.items() if i}
    ref = slabs[spec["nuclear"]]
    Lv = ref.levels[level]
    # the stains of one session share the slab frame (same translations); their extents can differ by a few
    # voxels, so the box is cut from the extent they all cover
    same = {s: sl for s, sl in slabs.items() if np.allclose(sl.levels[level].tr, Lv.tr, atol=float(min(Lv.spacing_um)))
            and np.allclose(sl.levels[level].spacing_um, Lv.spacing_um, rtol=1e-3)}
    rec["misaligned"] = sorted(set(slabs) - set(same))
    shape = tuple(int(min(sl.levels[level].shape[a] for sl in same.values())) for a in range(3))
    z0 = max(0, shape[0] // 2 - planes // 2)
    box = ((z0, min(shape[0], z0 + planes)), (0, shape[1]), (0, shape[2]))
    rec.update(shape=list(shape), shapes={s: list(sl.levels[level].shape) for s, sl in slabs.items()},
               box=[list(b) for b in box], spacing_um=list(Lv.spacing_um),
               translation_um={s: list(sl.levels[level].tr) for s, sl in slabs.items()})
    vols = {s: sl.crop(level, *box).astype(np.float64) for s, sl in same.items()}
    sp = np.asarray(Lv.spacing_um, np.float64)
    v = vols[spec["nuclear"]]
    run = PL.run_view(v, sp, spec["nuclear"])
    old = PL.old_view(v, sp)
    res = run["result"]
    tis = (res["phi_pial"] < 0) & run["norm"]["valid"]
    keep = tis & ~res["band"]
    run_fs = PL.run_view(v, sp, spec["nuclear"], stack_names=FE.FEATURE_STACK)
    calls = {"new": (np.isfinite(res["phi_wm"]) & (res["phi_wm"] < 0)) & keep,
             "new inner phase (named or not)": (res["phi_in"] < 0) & keep,
             "new inner phase, feature stack": (run_fs["result"]["phi_in"] < 0) & keep,
             "old": (old["labels"] == 2) & keep}
    rec["naming_feature_stack"] = run_fs["result"]["record"].get("naming")
    rec["white_matter_named"] = res["record"].get("white_matter")
    rec["naming"] = res["record"].get("naming")
    from ..evaluate import protocol as P
    figs = []
    for rname in spec["references"]:
        if rname not in vols:
            continue
        # the reference is normalized with the YO valid and tissue masks, so both stains are judged on the same
        # voxels and the reference's own tissue rule does not enter
        vr = run["norm"]["valid"] & N.valid_mask(vols[rname])
        nr = N.normalize(vols[rname], sp, valid=vr, tissue=run["norm"]["tissue"])
        fr, _ = FE.features(nr["z"], tis, sp)
        zr = fr.get("intensity_s150", fr["intensity"])
        ok = keep & np.isfinite(zr) & vr
        thr = S.otsu(zr[ok]) if ok.sum() > 16 else np.nan
        wm_ref = ok & (zr > thr)
        r = dict(otsu=float(thr), reference_wm_fraction=float(wm_ref[ok].mean()) if ok.any() else None, calls={})
        # cluster-bootstrap intervals: whole planes (16 clusters) and in-plane blocks of about 1 mm (plane x
        # 1 mm x 1 mm), never single voxels, which are spatially correlated
        zi, yi, xi = np.nonzero(ok)
        by = max(1, int(round(1000.0 / sp[1])))
        bx = max(1, int(round(1000.0 / sp[2])))
        groups = {"plane": zi, "block_1mm": zi * 1_000_000 + (yi // by) * 1000 + (xi // bx)}
        for cname, cm in calls.items():
            rep = P.classification(wm_ref[ok].astype(int), cm[ok].astype(int), names=["cortex", "white_matter"],
                                   source="program", groups=groups["plane"], unit="plane", n_boot=1000)
            rb = P.classification(wm_ref[ok].astype(int), cm[ok].astype(int), names=["cortex", "white_matter"],
                                  source="program", groups=groups["block_1mm"], unit="block_1mm", n_boot=1000)
            rr = rep["report"]
            r["calls"][cname] = dict(kind=rep["kind"], ci95_plane=rep["ci95"], ci95_block=rb["ci95"],
                                     n_planes=int(np.unique(zi).size), n_blocks=int(np.unique(groups["block_1mm"]).size),
                                     balanced_accuracy=rr.get("balanced_accuracy"),
                                     mcc=rr.get("mcc"), per_class={k: {m: rr["per_class"][k].get(m) for m in
                                                                       ("precision", "recall", "f1", "support")}
                                                                   for k in ("cortex", "white_matter")})
        rec[rname] = r
        figs.append((rname, nr["z"], wm_ref))
    plt = _plt()
    asp = float(sp[1] / sp[2])
    pl = v.shape[0] // 2
    n = 1 + len(figs)
    fig, axs = plt.subplots(1, n, figsize=(2.6 * n, 2.6 * asp * v.shape[1] / max(v.shape[2], 1) + 0.6), dpi=72)
    axs = np.atleast_1d(axs)
    lo, hi = C.robust_window(v, 1, 99.5)
    axs[0].imshow(C.display(v[pl], lo, hi), cmap="gray", aspect=asp, interpolation="nearest")
    _contour(axs[0], res["phi_pial"][pl], "r", 0.6)
    _contour(axs[0], res["phi_in"][pl], "#00e5ff", 0.7)
    _contour(axs[0], old["phi_wm"][pl] if np.isfinite(old["phi_wm"]).all() else None, "#ffe600", 0.6, "dashed")
    axs[0].set_title(f"{spec['nuclear']}: new in-tissue (cyan), old wm (yellow dashes)", fontsize=6)
    for ax, (rname, zr, wm_ref) in zip(axs[1:], figs):
        ax.imshow(np.clip((np.nan_to_num(zr[pl]) + 3) / 6, 0, 1), cmap="gray", aspect=asp, interpolation="nearest")
        _contour(ax, np.where(wm_ref[pl], -1.0, 1.0), "#ff2bd6", 0.6)
        _contour(ax, res["phi_in"][pl], "#00e5ff", 0.7)
        ax.set_title(f"{rname} normalized; magenta: bright split (reference)", fontsize=6)
    for ax in axs:
        ax.set_xticks([])
        ax.set_yticks([])
    fig.suptitle(f"cross-check, {spec['sub']} {spec['sample']}, level {level}, middle plane", fontsize=7)
    fig.tight_layout()
    path = os.path.join(out, "pipeline-mbp-crosscheck.png")
    _save(fig, path)
    plt.close(fig)
    rec["figure"] = os.path.basename(path)
    with open(os.path.join(out, "mbp_crosscheck.json"), "w") as f:
        json.dump(rec, f, indent=1, default=_json)
    return rec
