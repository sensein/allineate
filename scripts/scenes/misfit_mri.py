"""How far does each stain of a slab lie from the MRI, in the plane and along the normal of the slab? Uses the pieces of the overview (one mean image of
the slab in its plane, 0.12 mm) and the mean of the MRI over the same thickness at several depths. Only directions of borders are compared, as in
borders.py. ``--shift u,v,w`` (um) moves the MRI by a known amount first, as a test. No labels are read.

    python scripts/scenes/misfit_mri.py WORK OUT.json --settings settings/000108.json [SAMPLE,...] [--shift u,v,w]"""
import argparse
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402
from borders import borders, surface, top  # noqa: E402

STEP, DEPTHS = .12, np.arange(-2.4, 2.41, .24)               # mm
SIDE, REACH = 100, 25                                         # pixels: 12 mm, 3 mm
WORK, SHIFT = None, np.zeros(3)


def frame(sample):
    """(center, right, down, normal) of the plane of a slab in the MRI, um; the normal points to the front"""
    n, p = lib.plane(sample)
    n = n * np.sign(n[1])
    u = np.array([1.0, 0, 0]) - n[0] * n
    u /= np.linalg.norm(u)
    d = np.cross(n, u) * -np.sign(np.cross(n, u)[2])
    a, b = lib.TABLES["frames"].get(sample, (0, 0))       # the pictures are laid around the tissue, so that nothing is cut off
    return p + (a * u + b * d) * 1000, u, d, n


def picture(get, sample, at, over):
    """mean over ``over`` mm around depth ``at`` (mm), in the plane"""
    p, u, d, n = frame(sample)
    a = np.arange(-lib.HALF, lib.HALF, STEP) * 1000
    q = p + a[None, :, None] * u + a[:, None, None] * d
    s = [get(((q + w * 1000 * n) - lib.ORIGIN[::-1]) / lib.STEP) for w in np.arange(at - over / 2, at + over / 2 + .01, .12)]
    s = np.stack(s)
    k = (s > 0).sum(0)
    return np.where(k * 2 > len(s), s.sum(0) / np.maximum(k, 1), 0).astype(np.float32)


def start(settings, work, shift):
    global WORK, SHIFT
    lib.use(settings)
    WORK, SHIFT = work, shift


def one(key):
    M = lib.mri(WORK)
    p, u, d, n = frame(key[0])
    c = np.array([p + a * u * lib.HALF * 1000 + b * d * lib.HALF * 1000 + w * 4000 * n for a in (-1, 1) for b in (-1, 1) for w in (-1, 1)])
    lo = np.clip(((c.min(0) - lib.ORIGIN[::-1]) / lib.STEP).astype(int) - 2, 0, None)[::-1]
    hi = ((c.max(0) - lib.ORIGIN[::-1]) / lib.STEP).astype(int)[::-1] + 3
    sub = np.asarray(M[tuple(slice(a, b) for a, b in zip(lo, hi))]).astype(np.float32)
    sub[sub < lib.SETTINGS["mri"]["dark"]] = 0             # around the brain
    mv = (SHIFT[0] * u + SHIFT[1] * d + SHIFT[2] * n) / lib.STEP
    mri = np.stack([picture(lambda q: ndi.map_coordinates(sub, np.moveaxis((q - mv)[..., ::-1] - lo, -1, 0), order=1), key[0], w, lib.SETTINGS["mean_over_mm"]["mri"]) for w in DEPTHS])
    B = [borders(np.pad(ndi.gaussian_filter(m, .5) * (m > 0), REACH), (0, 1)) for m in mri]
    out = {}
    for st in lib.STAINS:
        f = WORK / "pieces" / f"{key[0]}_{key[1]}_{st}.npz"
        if not f.exists():
            continue
        with np.load(f) as z:
            i, v = np.array(np.unravel_index(z["i"], lib.GRID)), z["v"].astype(np.float32)
        l0, l1 = i.min(1), i.max(1) + 1
        vol = np.zeros(l1 - l0, np.float32)
        vol[tuple(i - l0[:, None])] = v
        im = picture(lambda q: ndi.map_coordinates(vol, np.moveaxis(q[..., ::-1] - l0, -1, 0), order=1), key[0], 0, lib.SETTINGS["mean_over_mm"]["slab"])
        im = np.minimum(im, 4000)
        A, rows = borders(np.where(im > 100, im, 0), (0, 1)), []
        for y in range(0, im.shape[0] - SIDE + 1, SIDE // 2):
            for x in range(0, im.shape[1] - SIDE + 1, SIDE // 2):
                a = A[:, y:y + SIDE, x:x + SIDE]
                on = ((a ** 2).sum(0) > .02)
                if on.sum() < 2500:
                    continue
                s = np.stack([surface(a, b[:, y:y + SIDE + 2 * REACH, x:x + SIDE + 2 * REACH], (REACH, REACH)) if b is not None else np.zeros((2 * REACH + 1,) * 2) for b in B])
                q, h, c, lead, edge = top(s, ((len(DEPTHS) - 1) // 2, REACH, REACH))
                m = [float(np.average(np.arange(SIDE), weights=on.sum(1 - k))) for k in (0, 1)]
                # shift: where the MRI shows what the stain shows, u v w in um
                rows.append([round((x + m[1]) * STEP - lib.HALF, 2), round((y + m[0]) * STEP - lib.HALF, 2), round(q[2] * STEP * 1000), round(q[1] * STEP * 1000), round(q[0] * 240), round(h, 3), round(c, 2), round(lead, 3), int(edge)])
        out[st] = rows
    return key, out


def in_space(sample, e):
    """a move of refit.py as a matrix in the space of the MRI: um at the place of the first fit -> um at the new place"""
    p, u, d, _ = frame(sample)
    U, t, c = np.stack([u, d], 1), e["move"], np.array(e["middle_mm"]) * 1000
    A = np.array([[t[3] + t[4], -t[2] + t[5]], [t[2] + t[5], t[3] - t[4]]])                 # the change only
    L = U @ A @ U.T
    return np.c_[np.eye(3) + L, U @ (np.array(t[:2]) * 1000 - A @ c) - L @ p]


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("work", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("samples", nargs="?")
    p.add_argument("--shift", default="0,0,0")
    p.add_argument("--workers", type=int, default=8)
    p.add_argument("--settings", type=Path, required=True)
    a = p.parse_args()
    lib.use(a.settings)
    shift = np.array(list(map(float, a.shift.split(","))))
    keys, R = lib.keys(a.work, a.samples), {}
    with ProcessPoolExecutor(a.workers, initializer=start, initargs=(a.settings, a.work, shift)) as ex:
        for k, o in ex.map(one, keys):
            R[f"{k[0]}_{k[1]}"] = o
            print(*k, {st: len(v) for st, v in o.items()}, flush=True)
    lib.write(a.out, dict(shift_put_in=shift.tolist(), fields="place in the plane u (right) v (down), mm; shift u v w (front), um; height, clearness, lead, at the edge of the search", slabs=R))


if __name__ == "__main__":
    main()
