"""Does a new place in the MRI also fit the slabs before and after it? They were not used for the fit (refit.py). The picture of a slab is laid on the picture
of the next one, stain by stain, with the places now and with the new ones. The next slab shows other tissue, so the numbers never reach 0; only the
change counts.

    python scripts/scenes/beside.py WORK MOVES.json OUT.json --settings settings/000108.json [--workers N]
    # MOVES: {sample_session: [6 numbers of refit.py, middle right, down]}"""
import argparse
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402
import misfit_mri as MM  # noqa: E402
import refit as RF  # noqa: E402
from borders import borders  # noqa: E402

WORK, MOVES = None, {}


def warp(im, S, G):
    """picture in another frame: a point p there is S + G p here"""
    q = RF.grid(im.shape[0]) @ G.T + S
    ij = [(q[..., 1] + lib.HALF) / RF.STEP, (q[..., 0] + lib.HALF) / RF.STEP]
    v = ndi.map_coordinates(im, ij, order=1)
    return np.where(ndi.map_coordinates((im > 0).astype(np.float32), ij, order=1) > .99, v, 0).astype(np.float32)


def start(settings, work, moves):
    global WORK, MOVES
    lib.use(settings)
    WORK, MOVES = work, moves


def one(pair):
    a, b, gap = pair
    pa, ua, da, _ = MM.frame(a[0])
    pb, ub, db, _ = MM.frame(b[0])
    U, D = np.stack([ua, da]), np.stack([ub, db])
    S, G = D @ (pa - pb) / 1000, D @ U.T                       # right, down of slab b from those of slab a, across the gap
    out = dict(gap_um=round(gap))
    for st in lib.STAINS:
        x, y = (RF.stain_picture(WORK / "pieces" / f"{k[0]}_{k[1]}_{st}.npz", k[0]) for k in (a, b))
        if x is None or y is None:
            continue
        r = {}
        for name, ma, mb in (("now", 0, 0), ("first_new", 1, 0), ("second_new", 0, 1), ("both_new", 1, 1)):
            ta, tb = MOVES.get("_".join(a)), MOVES.get("_".join(b))
            if ma and not ta or mb and not tb:
                continue
            p = RF.move(x, ta[:6], np.array(ta[6:8])) if ma else x
            q = warp(RF.move(y, tb[:6], np.array(tb[6:8])) if mb else y, S, G)
            B = borders(np.pad(q, RF.REACH), (0, 1))
            P, Q = RF.patches({st: p}, [B])
            if len(P) < 5:
                continue
            Q = ndi.gaussian_filter(Q, (0, 0, 4, 4), mode="nearest")[:, 0]
            here = Q[:, RF.REACH, RF.REACH]
            g = (np.arange(2 * RF.REACH + 1) - RF.REACH) * RF.STEP
            T = np.average(Q, 0, P[:, 3])
            i = np.unravel_index(T.argmax(), T.shape)
            r[name] = dict(n=len(P), agree=round(float(np.average(here, weights=P[:, 3])), 4), whole_off_mm=round(float(np.hypot(g[i[0]], g[i[1]])), 2))
        out[st] = r
    return f"{a[0]}_{a[1]}|{b[0]}_{b[1]}", out


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("work", type=Path)
    p.add_argument("moves", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--workers", type=int, default=8)
    p.add_argument("--settings", type=Path, required=True)
    a = p.parse_args()
    lib.use(a.settings)
    n = MM.frame(lib.SETTINGS["reference_slab"])[3]
    at = sorted((float(lib.plane(k[0])[1] @ n), k) for k in lib.keys(a.work))
    todo = [(x[1], y[1], y[0] - x[0]) for i, x in enumerate(at) for y in at[i + 1:i + 3] if 200 < y[0] - x[0] < lib.SETTINGS["compare_up_to_um"]]
    with ProcessPoolExecutor(a.workers, initializer=start, initargs=(a.settings, a.work, lib.read(a.moves))) as ex:
        lib.write(a.out, dict(ex.map(one, todo)))
    print(len(todo), "pairs")


if __name__ == "__main__":
    main()
