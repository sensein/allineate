"""Level-set pipeline on bank views and the #155 use-case benchmark, and accuracy on phantoms (issue #156).

Per view: tissue probability (the U-Net tissue head on the case input) -> pial level set (``probability_to_levelset``
then ``evolve``; missing voxels of masked cases start from the probability interpolated from observed neighbours and
feel only the curvature term) -> white-matter probability (a soft version of the bank's gray/white rule:
inside tissue, dimmer than the Otsu split of the 300 um-smoothed intensity = white matter) -> white-matter level set,
nested inside the tissue -> depth maps (equidistant, equivolume; LAYNII and CBS Tools when built).

Every comparison on 000108 is **consistency, not accuracy** (no truth exists there): the level-set tissue mask
against the rule targets, the same model's whole-view prediction and the U-Net's own case prediction, with the
same counting as ``hwseg.evaluate.cases_bench``; the view-centre gray/white call against the bank stratum and the
U-Net ``cls`` head. Accuracy is reported only on the phantoms (``phantom_accuracy``), where the layers are known."""
from __future__ import annotations

import json
import os
import time
from collections import defaultdict

import numpy as np
from scipy import ndimage as ndi

from .. import snapshot as S
from ..evaluate import protocol as P
from ..train import dense_eval as DE
from . import core as L
from . import phantom as PH
from . import tools as TL

LEVELS = (3, 4, 5, 6)
WM_STAINS = ("YO", "NN", "LEC")        # stains where "brighter = gray matter" (the bank rule) is plausible
N_LAYERS = 6
EVOLVE = dict(iters=20, alpha=1.0, beta=0.2, dt=0.4, reinit_every=5)
DEPTH = dict(sigma_vox=2.0, smooth_vox=2.0)


# ------------------------------------------------------------------------------------------------ per-view pipeline


def _pad_thin(a, min_planes=5):
    """Edge-replicate along z so finite differences are defined; returns (padded, crop slice)."""
    nz = a.shape[0]
    k = max(0, int(np.ceil((min_planes - nz) / 2)))
    if not k:
        return a, slice(None)
    return np.pad(a, ((k, k), (0, 0), (0, 0)), mode="edge"), slice(k, k + nz)


def fill_missing(p, observed, spacing):
    """Values at missing voxels by normalized Gaussian interpolation of the observed ones (widths of 1, 2, 4, ...
    smallest voxels, in physical units, until every missing voxel has observed neighbours), so a missing plane gets
    the average of the planes on both sides rather than a copy of one of them."""
    if observed is None or observed.all():
        return p
    if not observed.any():
        return np.full_like(p, 0.5, dtype=np.float64)
    sp = np.asarray(spacing, np.float64)
    out = np.asarray(p, np.float64).copy()
    todo = ~observed
    m = observed.astype(np.float64)
    pv = np.where(observed, out, 0.0)
    s = 1.0
    while todo.any() and s <= 4 * max(observed.shape):
        sig = s * sp.min() / sp
        den = ndi.gaussian_filter(m, sig, mode="nearest")
        ok = todo & (den > 1e-3)
        if ok.any():
            out[ok] = ndi.gaussian_filter(pv, sig, mode="nearest")[ok] / den[ok]
            todo &= ~ok
        s *= 2
    if todo.any():                                             # anything left: nearest observed voxel
        _, idx = ndi.distance_transform_edt(~observed, sampling=sp, return_indices=True)
        out[todo] = np.asarray(p, np.float64)[tuple(idx)][todo]
    return out


def tissue_levelset(p, spacing, observed=None, evolve=EVOLVE):
    """Pial level set (um) from a tissue probability. Missing voxels (``observed`` False) start from the probability
    interpolated from observed neighbours (``fill_missing``) and carry p = 0.5 in the flow (no region force:
    curvature only)."""
    sp = np.asarray(spacing, np.float64)
    p0 = fill_missing(np.asarray(p, np.float64), observed, sp)
    p0, crop = _pad_thin(p0)
    pf = p0.copy()
    if observed is not None:
        ob, _ = _pad_thin(observed)
        pf = np.where(ob, pf, 0.5)
    phi = L.probability_to_levelset(p0, sp)
    if evolve and np.isfinite(phi).all():
        phi = L.evolve(phi, pf, sp, **evolve)
    return phi[crop]


def wm_probability(v, spacing, p_tissue, smooth_um=S.DEFAULT_CONFIG["gm_wm_smooth_um"]):
    """Soft gray/white rule: inside tissue, white matter where the tissue-normalized smoothed log intensity is below
    its Otsu split (the bank rule, ``snapshot.tissue_masks``), with a logistic width of a quarter of the robust
    half-range of that intensity. Returns P(white matter) = P(tissue) * P(dim)."""
    sp = np.asarray(spacing, np.float64)
    tissue = np.asarray(p_tissue) > 0.5
    if tissue.sum() < 8:
        return np.zeros_like(p_tissue, dtype=np.float64)
    g = S._norm_smooth(np.asarray(v, np.float32), tissue, np.maximum(smooth_um / sp, 0.5))
    t2 = S.otsu(g[tissue])
    q16, q84 = np.percentile(g[tissue], [16, 84])
    w = max(0.25 * 0.5 * (q84 - q16), 1e-3)
    return np.asarray(p_tissue, np.float64) / (1.0 + np.exp(np.clip((g - t2) / w, -50, 50)))


def depth_maps(phi_pial, phi_wm, spacing, external=True, stats=None):
    """{method: depth} for the package's methods and, when available, LAYNII and CBS Tools. ``stats``: optional dict
    that receives the equivolume guard counts (``core.depth_equivolume``)."""
    sp = np.asarray(spacing, np.float64)
    po, crop = _pad_thin(phi_pial)
    pw, _ = _pad_thin(phi_wm)
    out = {"equidistant": L.depth_equidistant(po, pw)[crop],
           "equivolume": L.depth_equivolume(po, pw, sp, **DEPTH, stats=stats)[crop]}
    both = np.isfinite(po).all() and np.isfinite(pw).all() and L.gray_matter(po, pw).any()
    if external and both:
        if TL.laynii_available():
            out["laynii_equivol"] = TL.laynii_layers(po, pw, sp, N_LAYERS)[crop]
        if TL.cbstools_available():
            out["cbstools_volume"] = TL.cbstools_layering(po, pw, sp, N_LAYERS)[crop]
    return out


def view_pipeline(v, spacing, p_tissue, observed=None, external=False):
    """Everything for one view: level sets, gray matter, depths."""
    sp = np.asarray(spacing, np.float64)
    phi_pial = tissue_levelset(p_tissue, sp, observed)
    p_tis_ls = 1.0 / (1.0 + np.exp(np.clip(phi_pial / sp.min(), -50, 50)))
    vin = np.where(observed, v, 0) if observed is not None else v
    p_wm = wm_probability(fill_missing(np.asarray(vin, np.float64), observed, sp), sp, p_tis_ls)
    phi_wm = tissue_levelset(p_wm, sp, observed)
    phi_wm = L.nest(phi_pial, phi_wm) if np.isfinite(phi_wm).all() and np.isfinite(phi_pial).all() else phi_wm
    st = {}
    deps = depth_maps(phi_pial, phi_wm, sp, external, st)
    return dict(phi_pial=phi_pial, phi_wm=phi_wm, p_wm=p_wm, p_tissue_ls=p_tis_ls, depth=deps, equivolume_guards=st)


# ---------------------------------------------------------------------------------------------- phantom accuracy


def phantom_accuracy(noise=0.05, seed=1, external=True, n_layers=N_LAYERS):
    """Depth and layer accuracy of every method on the standard phantom set (known truth: ``synthetic``). Method
    parameters were set on noise-free phantoms (seed 0); this reports noisy phantoms of another seed."""
    rows = []
    for ph in PH.standard_set(noise=noise, seed=seed):
        sp = np.asarray(ph["spacing"])
        t0 = time.time()
        phi_pial = tissue_levelset(ph["p_tissue"], sp)
        phi_wm = L.nest(phi_pial, tissue_levelset(ph["p_wm"], sp))
        t_ls = time.time() - t0
        sd_err = dict(pial=float(np.mean(np.abs(phi_pial - ph["sd_pial"])[np.abs(ph["sd_pial"]) < 2 * sp.min()])),
                      wm=float(np.mean(np.abs(phi_wm - ph["sd_wm"])[np.abs(ph["sd_wm"]) < 2 * sp.min()])))
        t0 = time.time()
        guards = {}
        deps = depth_maps(phi_pial, phi_wm, sp, external, guards)
        t_d = time.time() - t0
        valid = ph["valid"]
        truth = PH.name(ph)
        rec = dict(phantom=truth, kind=ph["kind"], side=ph["side"], shape=list(ph["shape"]), spacing=list(ph["spacing"]),
                   noise=noise, seed=seed, boundary_abs_err_um=sd_err, seconds_levelset=round(t_ls, 2),
                   seconds_depth=round(t_d, 2), equivolume_guards=guards, methods={})
        lt = L.layers(ph["depth_equivol"], n_layers)
        for m, d in deps.items():
            ok = valid & np.isfinite(d)
            cover = float(ok.sum() / max(valid.sum(), 1))
            e = np.abs(d - ph["depth_equivol"])[ok]
            e_d = np.abs(d - ph["depth_equidist"])[ok]
            lp = L.layers(d, n_layers)
            rep = P.classification(lt[ok] - 1, lp[ok] - 1, names=[f"L{i + 1}" for i in range(n_layers)],
                                   source="synthetic") if ok.any() else None
            rec["methods"][m] = dict(
                coverage=cover, mae_vs_equivol=float(e.mean()) if e.size else None,
                p95_vs_equivol=float(np.percentile(e, 95)) if e.size else None,
                mae_vs_equidist=float(e_d.mean()) if e_d.size else None,
                layer=None if rep is None else dict(
                    kind=rep["kind"], summary_withheld=rep["summary_withheld"],
                    **{k: rep["report"].get(k) for k in ("balanced_accuracy", "chance_balanced_accuracy", "macro_f1",
                                                         "mcc", "accuracy", "majority_accuracy")}),
                monotonic=monotonic_fraction(d, phi_pial, sp))
        rows.append(rec)
    return dict(issue=156, kind=P.truth_kind("synthetic"), n_layers=n_layers, evolve=EVOLVE, depth=DEPTH,
                note=phantom_accuracy.__doc__.split("\n")[0], phantoms=rows)


def monotonic_fraction(depth, phi_pial, spacing):
    """Share of gray-matter neighbour pairs (along each axis) where depth increases with distance from the pial
    surface (ties count as monotonic): a sanity check, 1.0 = perfectly ordered."""
    d = np.asarray(depth)
    good = tot = 0
    for ax in range(d.ndim):
        if d.shape[ax] < 2:
            continue
        a = [slice(None)] * d.ndim
        b = [slice(None)] * d.ndim
        a[ax], b[ax] = slice(0, -1), slice(1, None)
        da, db = d[tuple(a)], d[tuple(b)]
        pa, pb = phi_pial[tuple(a)], phi_pial[tuple(b)]
        ok = np.isfinite(da) & np.isfinite(db) & (np.abs(pa - pb) > 0.5 * float(np.asarray(spacing)[ax]))
        sgn = np.sign(db - da) * np.sign(pa - pb)              # +1: depth up where phi goes down (deeper)
        good += int(((sgn >= 0) | (np.abs(db - da) < 1e-6))[ok].sum())
        tot += int(ok.sum())
    return float(good / tot) if tot else None


# --------------------------------------------------------------------------------------------- bank / use cases


def _acq(r):
    return "|".join(str(r.get(k)) for k in ("subject", "stain", "sample", "acquisition"))


def _soft(phi, sp):
    return 1.0 / (1.0 + np.exp(np.clip(phi / float(np.min(sp)), -50, 50)))


def bank_run(out_dir, cases=("vol3d", "vol3d_gaps", "stack2d_gaps", "plane2d"), run_dir=None, levels=LEVELS,
             overrides=(), max_views=0, external=True, keep=()):
    """Consistency of the level-set tissue boundary with the current heads on the #155 held-out views (levels 3-6),
    gray/white calls and depth coverage on ``vol3d``. ``keep``: view ids whose arrays are saved (figures)."""
    import torch

    from ..evaluate import cases_bench as CB
    os.makedirs(out_dir, exist_ok=True)
    torch.set_num_threads(max(1, os.cpu_count() or 1))
    net, _, info = CB.load_net(run_dir, torch.device("cpu"))
    base = os.path.join(run_dir, "config.yaml")
    lv = [f"data.levels=[{','.join(str(x) for x in levels)}]"]
    rep = dict(issue=156, kind="consistency_not_accuracy", model=info, levels=list(levels), evolve=EVOLVE,
               depth=DEPTH, n_layers=N_LAYERS, wm_stains=list(WM_STAINS), note=__doc__.split("\n\n")[1], cases={})
    saved = {}
    for case in cases:
        lay = "masked" if case in ("vol3d", "vol3d_gaps") else "compact"
        dsets, _ = CB.load_case(case, base, (*overrides, *lv), lay)
        rep["cases"][case] = dict(layout=lay, splits={})
        for split, ds in dsets.items():
            t0 = time.time()
            acc = defaultdict(lambda: defaultdict(lambda: dict(counts=[], hists=[], groups=[])))
            views = defaultdict(list)
            for j in DE.pick(ds, max_views):
                r = ds.rows[j]
                c = r["case"]
                var = c["variant"]
                v = ds.view(j)
                arrays, _ = ds.view_targets(j, v)
                vc, ac, spc, obs = ds.apply_case(j, v, arrays)
                pf = DE.predict(net, ds.normalize(v, r), D_spacing(r), torch.device("cpu"))
                pc = DE.predict(net, ds.normalize(vc, r), spc, torch.device("cpu"))
                planes = (np.asarray([int(k) for k in c["kept_planes"].split(";")]) if vc.shape[0] != v.shape[0]
                          else np.arange(v.shape[0]))
                ext = external and case == "vol3d"
                res = view_pipeline(vc, spc, pc["tissue"], obs if lay == "masked" else None, external=ext)
                soft = _soft(res["phi_pial"], spc)
                present = ac["present"] > 0
                kept, miss = present & obs, present & ~obs
                t, f, u = ac["tissue"] > 0, pf["tissue"][planes] > 0.5, pc["tissue"] > 0.5
                g = _acq(r)
                for comp, mask, target, score in (
                        ("levelset_vs_rule", kept, t, soft), ("levelset_vs_full", kept, f, soft),
                        ("levelset_vs_unet_case", kept, u, soft), ("unet_case_vs_rule", kept, t, pc["tissue"]),
                        ("unet_case_vs_full", kept, f, pc["tissue"]),
                        ("infill_levelset_vs_rule", miss, t, soft), ("infill_levelset_vs_full", miss, f, soft),
                        ("infill_unet_case_vs_rule", miss, t, pc["tissue"])):
                    if not mask.any():
                        continue
                    a = acc[var][comp]
                    a["counts"].append(DE._counts(score[mask] > 0.5, target[mask]))
                    a["hists"].append(DE._hist(score[mask], target[mask]))
                    a["groups"].append(g)
                gm = L.gray_matter(res["phi_pial"], res["phi_wm"])
                both = bool(np.isfinite(res["phi_pial"]).all() and np.isfinite(res["phi_wm"]).all()
                            and (res["phi_pial"] >= 0).any() and gm.any())
                cz = vc.shape[0] // 2
                centre = (cz, vc.shape[1] // 2, vc.shape[2] // 2)
                call = ("white_matter" if res["phi_wm"][centre] < 0 else "cortex" if res["phi_pial"][centre] < 0
                        else "outside")
                cls = pf.get("cls")
                rec = dict(view_id=r["view_id"], stain=r["stain"], level=int(r["level"]), tissue=r["tissue"],
                           group=g, both_boundaries=both, gm_fraction=float(gm.mean()),
                           levelset_centre=call,
                           unet_cls=(None if cls is None else
                                     ("cortex" if cls[S.TISSUES.index("cortex")] >= cls[S.TISSUES.index("white_matter")]
                                      else "white_matter")),
                           depth_coverage={m: float(np.isfinite(d[gm]).mean()) if gm.any() else 0.0
                                           for m, d in res["depth"].items()},
                           equivolume_guards=res["equivolume_guards"])
                if gm.any() and "equivolume" in res["depth"]:
                    dv = res["depth"]["equivolume"]
                    rec["depth_diff"] = {m: float(np.nanmean(np.abs(d - dv)[np.isfinite(d) & np.isfinite(dv)]))
                                         for m, d in res["depth"].items() if m != "equivolume"
                                         and (np.isfinite(d) & np.isfinite(dv)).any()}
                views[var].append(rec)
                if r["view_id"] in keep and case in ("vol3d", "plane2d"):
                    saved[f"{case}:{r['view_id']}"] = dict(
                        v=vc.astype(np.float32), spacing=np.asarray(spc), p_tissue=pc["tissue"].astype(np.float32),
                        phi_pial=res["phi_pial"].astype(np.float32), phi_wm=res["phi_wm"].astype(np.float32),
                        **{f"depth_{m}": d.astype(np.float32) for m, d in res["depth"].items()},
                        stain=r["stain"], level=int(r["level"]))
            out = {}
            for var, vs in sorted(views.items()):
                sec = dict(views=len(vs), comparisons={}, view_records=vs)
                for comp, a in sorted(acc[var].items()):
                    sec["comparisons"][comp] = P.binary_from_counts(
                        a["counts"], a["hists"], a["groups"], unit="acquisition",
                        source="program" if comp.endswith("rule") else "model", n_boot=500)
                sec["summary"] = summarize_views(vs)
                out[var] = sec
            rep["cases"][case]["splits"][split] = dict(rows=len(ds.rows), seconds=round(time.time() - t0, 1),
                                                       variants=out)
            print(f"{case}/{split}: {len(ds.rows)} views, {time.time() - t0:.0f}s", flush=True)
    with open(os.path.join(out_dir, "levelsets_bench.json"), "w") as f:
        json.dump(rep, f, indent=1, default=_json)
    if saved:
        np.savez_compressed(os.path.join(out_dir, "views.npz"),
                            **{f"{k}|{n}": np.asarray(x) for k, d in saved.items() for n, x in d.items()})
    return rep


def D_spacing(r):
    from ..train import datasets as D
    return D.spacing_of(r)


def _json(o):
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, set):
        return sorted(o)
    return str(o)


def summarize_views(vs):
    """Per level: views with both boundaries, gray-matter fraction; gray/white calls at the view centre against the
    bank stratum and the U-Net cls head (cortex / white-matter views of the WM stains only)."""
    out = dict(by_level={})
    for lev in sorted({x["level"] for x in vs}):
        xs = [x for x in vs if x["level"] == lev]
        out["by_level"][lev] = dict(views=len(xs), both_boundaries=sum(x["both_boundaries"] for x in xs),
                                    gm_fraction_mean=float(np.mean([x["gm_fraction"] for x in xs])))
    gw = [x for x in vs if x["tissue"] in ("cortex", "white_matter") and x["stain"] in WM_STAINS]
    names = ["cortex", "white_matter", "outside"]
    if gw:
        idx = {n: i for i, n in enumerate(names)}
        y_s = [idx[x["tissue"]] for x in gw]
        y_l = [idx[x["levelset_centre"]] for x in gw]
        out["centre_call_vs_stratum"] = P.classification(y_s, y_l, names=names, groups=[x["group"] for x in gw],
                                                         unit="acquisition", source="program")
        if all(x["unet_cls"] for x in gw):
            y_c = [idx[x["unet_cls"]] for x in gw]
            out["centre_call_vs_unet_cls"] = P.classification(y_c, y_l, names=names,
                                                              groups=[x["group"] for x in gw], unit="acquisition",
                                                              source="model")
            out["unet_cls_vs_stratum"] = P.classification(y_s, y_c, names=names, groups=[x["group"] for x in gw],
                                                          unit="acquisition", source="program")
    diffs = defaultdict(list)
    for x in vs:
        for m, d in (x.get("depth_diff") or {}).items():
            diffs[m].append(d)
    out["depth_mean_abs_diff_vs_equivolume"] = {m: dict(views=len(d), mean=float(np.mean(d)),
                                                        median=float(np.median(d))) for m, d in diffs.items()}
    tot = defaultdict(int)
    for x in vs:
        for k, n in (x.get("equivolume_guards") or {}).items():
            tot[k] += n
    out["equivolume_guards"] = dict(tot)
    return out
