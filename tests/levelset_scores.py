"""How well labels of a phantom (0 background, 1 gray matter, 2 white matter) match the truth, for the level-set tests."""
import numpy as np


def score_labels(truth, pred, sd_pial, rim_um=500.0):
    """The mean recall of the three classes, and the share of the true gray matter within ``rim_um`` of the pial surface that
    is called white matter. Voxels without truth (< 0) do not count."""
    ok = truth >= 0
    rim = ok & (sd_pial < 0) & (sd_pial > -rim_um) & (truth == 1)
    return dict(balanced_accuracy=float(np.mean([(pred[ok & (truth == c)] == c).mean() for c in range(3)])),
                rim_called_wm=float((pred[rim] == 2).mean()))
