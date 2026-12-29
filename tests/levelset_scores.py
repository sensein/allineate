"""How well labels of a phantom match the truth, for the level-set tests."""
import numpy as np

from allineate.levelsets import density as D
from allineate.levelsets import phantom as PH
from allineate.levelsets import zoomlabels as ZL


def balanced_accuracy(truth, pred):
    """The mean recall of the classes that are in the truth."""
    return float(np.mean([(pred[truth == c] == c).mean() for c in np.unique(truth)]))


def score_labels(truth, pred, sd_pial, rim_um=500.0):
    """Of 0 background, 1 gray matter, and 2 white matter (< 0: no truth): the balanced accuracy, and the share of the true gray
    matter within ``rim_um`` of the pial surface that is called white matter."""
    ok = truth >= 0
    rim = ok & (sd_pial < 0) & (sd_pial > -rim_um) & (truth == 1)
    return dict(balanced_accuracy=balanced_accuracy(truth[ok], pred[ok]), rim_called_wm=float((pred[rim] == 2).mean()))


def zoom_labels_of_phantom(seed, family, **geometry):
    """The zoom-aware labels of one density phantom: (phantom, coarse labels, scores of the coarse labels and the depth bands)."""
    ph = PH.density_phantom(seed, family, **geometry)
    f, c, fac = ph["fine"], ph["coarse"], (1, ph["factor"], ph["factor"])
    csp, fsp = np.asarray(c["spacing"]), np.asarray(f["spacing"])
    x, valid = np.asarray(f["l"], np.float64), f["valid"]
    planes = list(range(x.shape[0]))
    tissue = np.stack([D.plane_tissue(x[z], valid[z]) for z in planes])
    det = D.detect(x, fsp, valid=valid, tissue=tissue, planes=planes)

    def coarse(d):
        maps = D.density_maps(d, x.shape, fsp, tissue, smooth_um=ZL.COARSE_SMOOTH_UM, planes=planes, valid=valid)
        return D.to_grid(maps, fac, c["l"].shape)

    stain = {"nuclear": "YO", "neuronal": "NN"}[ph["geometry"]["stain"]]
    new = ZL.coarse_labels(c["l"], csp, stain, coarse(det),
                           split=tuple(coarse(h) for h in D.split_detections(det)))
    pred = np.choose(new["labels"], [0, 1, 1, 2])  # tissue without a decision counts as gray matter
    ok = c["labels"] >= 0
    score = dict(wm_named=bool((pred[ok] == 2).any()), coarse=balanced_accuracy(c["labels"][ok], pred[ok]))
    if new["call"] == "white_matter":
        fine = ZL.fine_context(new, f["l"], fsp, (0, 0, 0), csp, (0, 0, 0), det, valid=valid)
        gm = (f["labels"] == 1) & valid
        score["bands"] = balanced_accuracy(f["band"][gm], np.asarray(fine["band"])[gm])
    return ph, new, score
