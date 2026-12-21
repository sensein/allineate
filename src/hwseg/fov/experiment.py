"""The #158 experiment on ORCD: frozen U-Net features, then the probe, the CNN and the scale-rule baseline, each with
nested group-wise threshold selection per domain (bank cutoffs on bank items, synthetic cutoffs on synthetic items),
scored on the CV pool (out-of-fold), the bank's held-out splits (weak labels and head pseudo-labels: consistency) and
the synthetic test views (truth: accuracy).

Pool: bank train views (groups: acquisitions, since the train split has only two donors) and synthetic train views
(groups: specimens of 40 seeds). The held-out donor, the held-out slab and the synthetic test seeds are never used
for fitting or for choosing cutoffs."""
from __future__ import annotations

import json
import os
import time

import numpy as np

from ..evaluate import protocol as P
from . import data as DA
from . import evaluate as EV
from . import features as FE
from . import labels as LB
from . import manifest as MF
from . import models as MO

EXTERNAL = ("heldout_subject", "heldout_slab", "synth_test")
POOL_SPLITS = ("train", "synth_train")   # the only splits any fit or cutoff sees; EXTERNAL stays held out


def _display(display):
    """The display set name: ``display``, else the shared default (``hwseg.train.augment.DEFAULT_DISPLAY``)."""
    from ..train import augment as A
    return A.DEFAULT_DISPLAY if display is None else display


def _ranges_record(display):
    from ..train import augment as A
    return A.display_ranges_record(A.display_specs(_display(display)))


def pool_indices(split):
    """Indices of the training pool (bank train views and synthetic train views); never a held-out split."""
    return np.flatnonzero(np.isin(np.asarray(split), POOL_SPLITS))


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def compute_features(run_dir, cache_dir, device="cuda"):
    """U-Net body features and head outputs for every bank view (whole views) and synthetic view (repeated plane)."""
    import torch

    from ..evaluate.cases_bench import load_net
    from ..train import datasets as D
    dev = torch.device(device if torch.cuda.is_available() else "cpu")
    net, _, info = load_net(run_dir, dev)
    net.to(dev)
    dsets, _ = DA.bank_datasets(run_dir)
    ids, Fb, Hb = [], [], []
    for s, ds in dsets.items():
        vols = [DA.pad_view(ds.normalize(ds.view(j), r)) for j, r in enumerate(ds.rows)]
        sp = [D.spacing_of(r) for r in ds.rows]
        f, h = FE.run(net, np.stack(vols), np.stack(sp), dev)
        ids += [r["view_id"] for r in ds.rows]
        Fb.append(f)
        Hb.append(h)
        log(f"features {s}: {len(vols)} views")
    sy = np.load(os.path.join(cache_dir, "synth.npz"))
    rows = MF.read_csv_gz(MF.SYNTH)
    Fs, Hs = [], []
    for i in range(0, len(rows), 256):
        sl = slice(i, i + 256)
        vols = np.stack([np.repeat(FE.plane_norm(im)[None], 16, 0) for im in sy["images"][sl]])
        sp = np.array([[float(r["um_per_px"])] * 3 for r in rows[sl]], np.float32)
        f, h = FE.run(net, vols, sp, dev)
        Fs.append(f)
        Hs.append(h)
    np.savez(os.path.join(cache_dir, "features.npz"), bank_view_id=np.asarray(ids), bank_F=np.concatenate(Fb),
             bank_H=np.concatenate(Hb), synth_F=np.concatenate(Fs), synth_H=np.concatenate(Hs))
    with open(os.path.join(cache_dir, "features.json"), "w") as f:
        json.dump(dict(run=info, n_bank=len(ids), n_synth=len(rows)), f, indent=1)
    return info


def load_all(cache_dir):
    """Arrays of every view (bank then synthetic) in manifest order: images (view-normalized), logp, um_per_px, fov,
    labels Y (NaN unknown), split, group, source; U-Net features and heads; pseudo-labels of the heads."""
    views = MF.read_csv_gz(MF.VIEWS)
    synth = MF.read_csv_gz(MF.SYNTH)
    bk = np.load(os.path.join(cache_dir, "bank.npz"))
    sy = np.load(os.path.join(cache_dir, "synth.npz"))
    ft = np.load(os.path.join(cache_dir, "features.npz"))
    pos = {v: i for i, v in enumerate(bk["view_id"])}
    order = np.array([pos[r["view_id"]] for r in views])
    fpos = {v: i for i, v in enumerate(ft["bank_view_id"])}
    forder = np.array([fpos[r["view_id"]] for r in views])
    X = np.concatenate([DA.view_norm(bk["images"][order], bk["p01"][order], bk["p99"][order]),
                        DA.view_norm(sy["images"], sy["p01"], sy["p99"])]).astype(np.float16)
    rows = views + synth
    ump = np.array([float(r["um_per_px"]) for r in rows], np.float32)
    fov = np.array([float(r["fov_um"]) for r in rows], np.float32)
    Y = np.array([[MF.label_value(r[f"y_{k}"]) for k in LB.IDS] for r in rows], np.float32)
    split = np.array([r["split"] for r in rows])
    # the CV unit is decided on the train views alone (2 donors there, so acquisitions); held-out views use the same unit
    unit, _ = P.groups_for([r for r in views if r["split"] == "train"], "donor")
    _, gb = P.groups_for(views, unit or "acquisition", min_groups=1)
    group = np.array(list(gb) + [r["group"] for r in synth])
    source = np.array(["bank"] * len(views) + ["synthetic"] * len(synth))
    F = np.concatenate([ft["bank_F"][forder], ft["synth_F"]]).astype(np.float32)
    H = np.concatenate([ft["bank_H"][forder], ft["synth_H"]]).astype(np.float32)
    pseudo = FE.pseudo_labels(ft["bank_H"][forder], views)
    return dict(X=X, logp=MO.logp_feature(ump), um_per_px=ump, fov=fov, Y=Y, split=split, group=group,
                source=source, F=F, H=H, pseudo=pseudo, bank_unit=unit, views=views, synth=synth)


def method_fit(name, d, ext_idx, device, seed=0, epochs=15, display=None):
    """fit_predict(train_idx) -> {"pool": probs for every item of the pool, "<split>": probs for each external set}."""
    pool = pool_indices(d["split"])

    def fit_predict(tr):
        g = pool[tr]
        if name == "scale_rule":
            pr = lambda ix: MO.scale_rule_probs(d["um_per_px"][ix], d["fov"][ix])
        elif name.startswith("probe"):
            m = MO.train_probe(d["F"][g], d["Y"][g], device, hidden=0 if name == "probe_linear" else 256, seed=seed)
            pr = lambda ix: MO.predict_probe(m, d["F"][ix], device)
        elif name == "cnn":
            net = MO.train_cnn(d["X"][g], d["logp"][g], d["Y"][g], device, epochs=epochs, seed=seed, display=display)
            pr = lambda ix: MO.predict_cnn(net, d["X"][ix], d["logp"][ix], device)
            fit_predict.last = net
        else:
            raise ValueError(name)
        out = {"pool": pr(pool)}
        out.update({s: pr(ix) for s, ix in ext_idx.items()})
        return out
    return pool, fit_predict


def report_set(Y, P_, cut, groups, unit, source):
    return {k: EV.label_report(Y[:, j], P_[:, j], cut[k], groups, unit, source) for j, k in enumerate(LB.IDS)}


def run_method(name, d, device, out_dir, seed=0, epochs=15, display=None):
    t0 = time.time()
    ext_idx = {s: np.flatnonzero(d["split"] == s) for s in EXTERNAL}
    display = _display(display)
    pool, fp = method_fit(name, d, ext_idx, device, seed, epochs, display)
    cache = EV.PredCache(fp)
    # cutoffs per domain (shared folds and fits): bank cutoffs are chosen on bank items only and used for every bank
    # report; synthetic cutoffs on synthetic items only, for every synthetic report. The deployed cutoffs (ONNX
    # metadata) are the synthetic ones: chosen against truth, for every label (bank cutoffs are tuned to weak labels,
    # and the bank has no positives for five labels).
    src_pool = d["source"][pool]
    sel, oof = EV.nested_thresholds(cache, d["Y"][pool], d["group"][pool], seed=seed, domains=src_pool)
    cut_by = {src: {k: float(sel[src][k]["final_choice"]) if sel[src][k].get("status") == "ok" else None
                    for k in LB.IDS} for src in ("bank", "synthetic")}
    final_cut = {k: cut_by["synthetic"][k] if cut_by["synthetic"][k] is not None else 0.5 for k in LB.IDS}
    bank_cut = {k: v if v is not None else 0.5 for k, v in cut_by["bank"].items()}
    synth_cut = {k: v if v is not None else 0.5 for k, v in cut_by["synthetic"].items()}
    final = cache.get(np.arange(len(pool)))
    # out-of-fold predictions of the pool with each fold's own cutoffs (of the item's own domain)
    oof_p = np.zeros((len(pool), len(LB.IDS)), np.float32)
    oof_pred = np.zeros_like(oof_p)
    for f, (te, p, cut) in oof.items():
        oof_p[te] = p
        thr = np.array([[cut[src][k] for k in LB.IDS] for src in src_pool[te]])
        oof_pred[te] = p >= thr
    res = dict(method=name, objective=EV.OBJECTIVE.__dict__, thresholds=final_cut,
               thresholds_by_domain=cut_by,
               threshold_rule="nested CV per domain on shared folds: bank reports use bank cutoffs, synthetic "
                              "reports synthetic cutoffs; 'thresholds' (deployed, ONNX) = synthetic; a domain "
                              "without both classes for a label has no cutoff there (null; its reports use 0.5)",
               selection={src: {k: dict(frequency=sel[src][k].get("selection_frequency"),
                                        held_out_objective=sel[src][k].get("held_out_objective"),
                                        status=sel[src][k].get("status")) for k in LB.IDS}
                          for src in ("bank", "synthetic")},
               fits=len(cache.store), seconds=None, display_augment=display if name == "cnn" else None,
               display_ranges_sha256=_ranges_record(display) if name == "cnn" else None)
    rep = {}
    for src in ("bank", "synthetic"):
        m = src_pool == src
        # out-of-fold: the fold's own cutoff is already applied, so score the binary predictions at 0.5 and keep
        # PR-AUC from the probabilities
        rep[f"cv_{src}"] = {}
        unit, kind = (d["bank_unit"], "pseudo") if src == "bank" else ("specimen", "synthetic")
        for j, k in enumerate(LB.IDS):
            yk, gk = d["Y"][pool][m, j], d["group"][pool][m]
            r = EV.label_report(yk, oof_pred[m, j], 0.5, gk, unit, kind)          # each fold's own nested cutoff
            rp = EV.label_report(yk, oof_p[m, j], 0.5, None, unit, kind, n_boot=0)  # PR-AUC from the probabilities
            for key in ("pr_auc", "pr_auc_floor", "pr_auc_lift"):
                r[key] = rp.get(key)
            r["threshold"] = f"per fold (nested, {src} items)"
            rep[f"cv_{src}"][k] = r
    for s in ("heldout_subject", "heldout_slab"):
        ix = ext_idx[s]
        rep[f"{s}_weak"] = report_set(d["Y"][ix], final[s], bank_cut, d["group"][ix], "acquisition", "pseudo")
        bank_pos = {i: n for n, i in enumerate(np.flatnonzero(d["source"] == "bank"))}
        ps = d["pseudo"][[bank_pos[i] for i in ix]]
        rep[f"{s}_heads"] = report_set(ps, final[s], bank_cut, d["group"][ix], "acquisition", "pseudo")
    ix = ext_idx["synth_test"]
    rep["synth_test"] = report_set(d["Y"][ix], final["synth_test"], synth_cut, d["group"][ix], "specimen",
                                   "synthetic")
    # content only: the same views restricted, per label, to those whose scale rule passes (there the label depends on
    # what is in view, and the scale rule alone cannot tell)
    ok = np.array([[LB.scale_visible(lab, p, f) for lab in LB.LABELS] for p, f in zip(d["um_per_px"], d["fov"])])
    for sub, ix, src, unit, cut in (
            ("synth_test_scale_ok", ext_idx["synth_test"], "synthetic", "specimen", synth_cut),
            ("heldout_subject_weak_scale_ok", ext_idx["heldout_subject"], "pseudo", "acquisition", bank_cut),
            ("heldout_slab_weak_scale_ok", ext_idx["heldout_slab"], "pseudo", "acquisition", bank_cut)):
        Yk = np.where(ok[ix], d["Y"][ix], np.nan)
        rep[sub] = report_set(Yk, final[sub.split("_weak")[0].replace("_scale_ok", "")], cut,
                               d["group"][ix], unit, src)
    res["reports"] = rep
    res["seconds"] = round(time.time() - t0, 1)
    with open(os.path.join(out_dir, f"result_{name}.json"), "w") as f:
        json.dump(res, f, indent=1, default=float)
    np.savez(os.path.join(out_dir, f"pred_{name}.npz"), **{s: final[s] for s in EXTERNAL}, pool_oof=oof_p)
    log(f"{name}: {res['seconds']} s, {len(cache.store)} fits")
    return res, (getattr(fp, "last", None) if name == "cnn" else None)


def train_final_cnn(d, device, epochs=15, seed=0, display=None):
    pool = pool_indices(d["split"])
    return MO.train_cnn(d["X"][pool], d["logp"][pool], d["Y"][pool], device, epochs=epochs, seed=seed, log=log,
                        display=_display(display))
