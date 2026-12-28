"""One small in-plane correction of the place of a slab in the MRI, from all its stains together. Only directions of borders are compared (borders.py), so
contrast does not matter; places without tissue or without images have no weight, and nothing is bent. Every patch says how well each shift fits; one
shift, rotation, scale or affine is looked for that fits all patches best, with a weak pull to the place the slab has now. Depth and tilt are free while
fitting, so that a wrong depth does not pull the plane, and are only reported. No labels are read.

    python scripts/scenes/refit.py WORK OUT_DIR I/N --settings settings/000108.json [SAMPLE,...] [--known]
    # --known: with a known move put in, and on the MRI itself with a known bend"""
import argparse
import sys
import time
import zlib
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi
from scipy import optimize as opt

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402
import misfit_mri as MM  # noqa: E402
from borders import borders, surface  # noqa: E402

STEP, SIDE, REACH, DEPTHS = MM.STEP, 100, 33, MM.DEPTHS       # mm, pixels (12 mm), pixels (4 mm), mm
MODELS = dict(shift=[0, 1], rigid=[0, 1, 2], scale=[0, 1, 2, 3], affine=[0, 1, 2, 3, 4, 5])
SOFT = np.array([1.0, 1.0, .02, .02, .02, .02, 1.0, .6, .6])  # a usual size: mm; rotation, scale, stretch, shear as shares; depth mm; its change over 30 mm
PULL = .002                                                   # agreement lost for a number of its usual size; a clear patch gains about 0.1 to 0.3


def pictures(work, key):
    """{stain: mean of the slab in its plane}, [MRI at each depth]"""
    M = lib.mri(work)
    p, u, d, n = MM.frame(key[0])
    c = np.array([p + a * u * lib.HALF * 1000 + b * d * lib.HALF * 1000 + w * 4000 * n for a in (-1, 1) for b in (-1, 1) for w in (-1, 1)])
    lo = np.clip(((c.min(0) - lib.ORIGIN[::-1]) / lib.STEP).astype(int) - 2, 0, None)[::-1]
    hi = ((c.max(0) - lib.ORIGIN[::-1]) / lib.STEP).astype(int)[::-1] + 3
    sub = np.asarray(M[tuple(slice(a, b) for a, b in zip(lo, hi))]).astype(np.float32)
    sub[sub < lib.SETTINGS["mri"]["dark"]] = 0
    mri = np.stack([MM.picture(lambda q: ndi.map_coordinates(sub, np.moveaxis(q[..., ::-1] - lo, -1, 0), order=1), key[0], w, lib.SETTINGS["mean_over_mm"]["mri"]) for w in DEPTHS])
    return {st: im for st in lib.STAINS if (im := stain_picture(work / "pieces" / f"{key[0]}_{key[1]}_{st}.npz", key[0])) is not None}, mri


def stain_picture(f, sample, depth=0.0):
    if not f.exists():
        return None
    with np.load(f) as z:
        i, v = np.array(np.unravel_index(z["i"], lib.GRID)), z["v"].astype(np.float32)
    if not v.size:
        return None
    l0, l1 = i.min(1), i.max(1) + 1
    vol = np.zeros(l1 - l0, np.float32)
    vol[tuple(i - l0[:, None])] = v
    im = np.minimum(MM.picture(lambda q: ndi.map_coordinates(vol, np.moveaxis(q[..., ::-1] - l0, -1, 0), order=1), sample, depth, lib.SETTINGS["mean_over_mm"]["slab"]), 4000)
    return np.where(im > 100, im, 0)


def matrix(t):
    """6 numbers -> (shift mm, 2 x 2): shift right, down; rotation, scale, stretch (right against down), shear"""
    return np.array(t[:2], float), np.array([[1 + t[3] + t[4], -t[2] + t[5]], [t[2] + t[5], 1 + t[3] - t[4]]])


def numbers(s, A):
    return np.array([*s, (A[1, 0] - A[0, 1]) / 2, (A[0, 0] + A[1, 1]) / 2 - 1, (A[0, 0] - A[1, 1]) / 2, (A[0, 1] + A[1, 0]) / 2])


def after(second, first):
    """the numbers of: first, then second"""
    (s2, A2), (s1, A1) = matrix(second), matrix(first)
    return numbers(s2 + A2 @ s1, A2 @ A1)


def inverse(t):
    s, A = matrix(t)
    B = np.linalg.inv(A)
    return numbers(-B @ s, B)


def grid(n):
    a = np.arange(n) * STEP - lib.HALF
    return np.stack(np.meshgrid(a, a), -1)


def move(im, t, c, bend=None):
    """the picture with every point p (right, down, mm) at c + shift + A (p - c); a bend is added to the place that is read"""
    s, A = matrix(t)
    q = (grid(im.shape[0]) - c - s) @ np.linalg.inv(A).T + c
    if bend is not None:
        q = q + bend
    ij = [(q[..., 1] + lib.HALF) / STEP, (q[..., 0] + lib.HALF) / STEP]
    v = ndi.map_coordinates(im, ij, order=1)
    return np.where(ndi.map_coordinates((im > 0).astype(np.float32), ij, order=1) > .99, v, 0).astype(np.float32)


def tensors(mri):
    return [borders(np.pad(ndi.gaussian_filter(m, .5) * (m > 0), REACH), (0, 1)) for m in mri]


def patches(ims, B):
    """[(stain, right, down, weight)] and for each the agreement at every depth and shift (depth, down, right)"""
    P, Q = [], []
    for k, im in enumerate(ims.values()):
        A = borders(im, (0, 1)) if (im > 0).any() else None
        if A is None:
            continue
        for y in range(0, im.shape[0] - SIDE + 1, SIDE // 2):
            for x in range(0, im.shape[1] - SIDE + 1, SIDE // 2):
                a = A[:, y:y + SIDE, x:x + SIDE]
                on = (a ** 2).sum(0) > .02
                if on.sum() < 2500:
                    continue
                s = np.stack([surface(a, b[:, y:y + SIDE + 2 * REACH, x:x + SIDE + 2 * REACH], (REACH, REACH)) if b is not None else np.zeros((2 * REACH + 1,) * 2) for b in B])
                m = [float(np.average(np.arange(SIDE), weights=on.sum(1 - j))) for j in (0, 1)]
                P.append([k, (x + m[1]) * STEP - lib.HALF, (y + m[0]) * STEP - lib.HALF, float(np.sqrt(on.mean()))])
                Q.append((s - s.mean()).astype(np.float32))
    return np.array(P), np.array(Q)


def look(Q, P, t, w, c):
    """agreement of each patch when the slab is moved by t and lies at depth w[0] + w[1:] * place / 30 mm"""
    s, A = matrix(t)
    d = P[:, 1:3] - c
    m, z = d @ (A - np.eye(2)).T + s, w[0] + d @ np.array(w[1:]) / 30
    co = [(z - DEPTHS[0]) / (DEPTHS[1] - DEPTHS[0]), m[:, 1] / STEP + REACH, m[:, 0] / STEP + REACH]
    co = [np.clip(q, 0, n - 1.001) for q, n in zip(co, Q.shape[1:])]
    i = [q.astype(int) for q in co]
    f, r, n = [q - j for q, j in zip(co, i)], 0, np.arange(len(P))
    for a in (0, 1):
        for b in (0, 1):
            for e in (0, 1):
                r = r + np.abs(1 - a - f[0]) * np.abs(1 - b - f[1]) * np.abs(1 - e - f[2]) * Q[n, i[0] + a, i[1] + b, i[2] + e]
    return r


def blur(Q, mm):
    return ndi.gaussian_filter(Q, (0, .8, mm / STEP, mm / STEP), mode="nearest")


def solve(P, soft, use, c, start=np.zeros(9), base=np.zeros(6), wide=True, center=np.zeros(6), usual=SOFT):
    """the numbers in ``use`` (0-5 plane, 6-8 depth) with the best mean agreement; ``base``: what was moved before, for the pull, which goes to
    ``center`` (what the slabs around say, stack.py), with ``usual`` distances from it"""
    W, use = P[:, 3] / P[:, 3].sum(), np.array(use)
    base = np.r_[base - center, 0, 0, 0]

    def loss(q, S):
        t = np.zeros(9)
        t[use] = q * SOFT[use]
        return -(W * look(S, P, t[:6], t[6:], c)).sum() + PULL * (((t + base) / usual) ** 2).sum()
    best = (start / SOFT)[use]
    if wide:                                                  # the best shift of all patches together first
        S, g = np.tensordot(W, soft[0], 1), (np.arange(2 * REACH + 1) - REACH) * STEP
        S = S - PULL * (((g[None, :, None] + base[1]) / usual[1]) ** 2 + ((g[None, None] + base[0]) / usual[0]) ** 2 + DEPTHS[:, None, None] ** 2)
        if 0 not in use:
            S = np.where((g[None, :, None] == 0) & (g[None, None] == 0), S, -9)
        k = np.unravel_index(S.argmax(), S.shape)
        first = np.zeros(9)
        first[[0, 1, 6]] = g[k[2]], g[k[1]], DEPTHS[k[0]]
        best = min(best, (first / SOFT)[use], key=lambda v: loss(v, soft[0]))
    for S in soft:
        best = opt.minimize(loss, best, (S,), method="Powell", options=dict(xtol=.01, ftol=1e-5, maxiter=30)).x
    t = np.zeros(9)
    t[use] = best * SOFT[use]
    return t


def fit(ims, B, c, model="affine", rounds=3, center=np.zeros(6), usual=SOFT):
    """(numbers, patches and agreement before, after)"""
    use, total, first = MODELS[model] + [6, 7, 8], np.r_[center, 0, 0, 0], None
    for r in range(rounds):
        P, Q = patches({st: move(im, total, c) for st, im in ims.items()} if r or center.any() else ims, B)
        first = first or (P, Q)
        if len(P) < 6:
            return None, first, first
        t = solve(P, [blur(Q, .25)] if r else [blur(Q, .5), blur(Q, .25)], use, c, np.r_[np.zeros(6), total[6:]], total[:6], r == 0, center, usual)
        total = np.r_[after(t, total), t[6:]]
    return total, first, patches({st: move(im, total, c) for st, im in ims.items()}, B)


def held_out(P, Q, c, folds=4):
    """mean agreement in blocks of 24 mm that the fit did not see, by model; and by blocks drawn again and again the chance that there is no gain"""
    soft, S = [blur(Q, .5), blur(Q, .25)], blur(Q, .25)
    block = np.floor(P[:, 1:3] / 24).astype(int)
    b = (block[:, 0] * 2 + block[:, 1]) % folds
    R = {m: np.full(len(P), np.nan) for m in ("now", *MODELS)}
    for f in range(folds):
        t = b == f
        if not t.any():
            continue
        near = np.array([(np.abs(P[t, 1:3] - q).max(1) < 11).any() for q in P[:, 1:3]])
        tr = ~t & ~near
        if tr.sum() < 5:
            continue
        for m in R:                                           # depth and tilt are free in all of them, also where the slab stays
            q = solve(P[tr], [s[tr] for s in soft], MODELS.get(m, []) + [6, 7, 8], c)
            R[m][t] = look(S[t], P[t], q[:6], q[6:], c)
    ok, out = np.isfinite(R["now"]), {}
    if not ok.any():
        return {}
    ub, ib = np.unique(block[ok], axis=0, return_inverse=True)
    rng = np.random.default_rng(1)
    for m, v in R.items():
        w = np.bincount(ib.ravel(), P[ok, 3])
        g = np.bincount(ib.ravel(), (v - R["now"])[ok] * P[ok, 3])
        k = rng.integers(0, len(ub), (2000, len(ub)))
        out[m] = dict(score=round(float(np.average(v[ok], weights=P[ok, 3])), 4), no_gain_chance=round(float((g[k].sum(1) / w[k].sum(1) <= 0).mean()), 3), blocks=len(ub))
    return out


def peaks(Q, P, w, c, reach=3.0):
    """for each patch the best shift near its place now, within 0.4 mm of the fitted depth: (right, down) mm, clearness, at the edge of the search"""
    z = w[0] + (P[:, 1:3] - c) @ np.array(w[1:]) / 30
    g, out = (np.arange(2 * REACH + 1) - REACH) * STEP, []
    r = np.hypot(g[:, None], g[None])
    for k in range(len(P)):
        S = Q[k][np.abs(DEPTHS - np.clip(z[k], -2.2, 2.2)) < .4].max(0)
        i = np.unravel_index(np.where(r > reach, -9, S).argmax(), S.shape)
        out.append([g[i[1]], g[i[0]], (S[i] - S.mean()) / S.std(), float(r[i] > reach - .2)])
    return np.array(out)


def left(P, r):
    """what is left in clear patches: median distance; and the part that two stains share, which is bending of the slab (or an error both make)"""
    ok = (r[:, 2] > 3.5) & (r[:, 3] == 0)
    q = dict(clear=int(ok.sum()), of=len(P))
    if ok.sum() < 5:
        return q
    q["median_mm"], q["p90_mm"] = (round(float(np.percentile(np.hypot(*r[ok, :2].T), k)), 3) for k in (50, 90))
    n, a, b = np.nonzero(ok)[0], [], []
    for i in n:
        for j in n:
            if P[i, 0] < P[j, 0] and np.abs(P[i, 1:3] - P[j, 1:3]).max() < 3:
                a.append(r[i, :2])
                b.append(r[j, :2])
    if len(a) >= 5:
        a, b = np.array(a), np.array(b)
        same = np.hypot(*(a - b).T) < .5                      # both stains say the same: not chance
        q.update(pairs=len(a), agree=round(float(same.mean()), 2), agree_left_median_mm=round(float(np.median(np.hypot(*((a + b) / 2)[same].T))), 3) if same.sum() >= 5 else None)
    return q


def off(t, u, c, ims):
    """median and 95 % of the distance (mm) between two moves over the tissue"""
    p = np.argwhere(np.max([im > 0 for im in ims.values()], 0))[::97, ::-1] * STEP - lib.HALF
    (s, A), (s2, A2) = matrix(t), matrix(u)
    d = np.hypot(*(((p - c) @ A.T + s) - ((p - c) @ A2.T + s2)).T)
    return [round(float(np.median(d)), 3), round(float(np.percentile(d, 95)), 3)]


def middle(ims):
    return np.argwhere(np.max([im > 0 for im in ims.values()], 0)).mean(0)[::-1] * STEP - lib.HALF


def smooth(rng, n, mm, rms):
    f = np.stack([ndi.zoom(ndi.gaussian_filter(rng.normal(size=(n // 8 + 2,) * 2), mm / STEP / 8), 8, order=1)[:n, :n] for _ in range(2)], -1)
    return f / f.std() * rms


def flat(f, on, c):
    """a bend without its affine part over the tissue"""
    q = grid(on.shape[0]) - c
    G = np.c_[np.ones(q[..., 0].size), q.reshape(-1, 2)]
    k = np.linalg.lstsq(G[on.ravel()], f.reshape(-1, 2)[on.ravel()], rcond=None)[0]
    return f - (G @ k).reshape(f.shape)


def known(key, ims, mri, B, base, c):
    """1: the real slab, moved by a known amount: does the fit give the same place again? 2: the MRI itself as the slab, 0.48 mm from the depth it is said
    to have, with other contrasts, noise, uneven light, pieces missing, a known move, and with and without a known bend"""
    rng, out = np.random.default_rng(zlib.crc32("_".join(key).encode())), []

    def draw():
        return np.array([*np.clip(rng.normal(0, .8, 2), -1.6, 1.6), *np.clip(rng.normal(0, .015, 4), -.03, .03)])
    for _ in range(2):
        t = draw()
        g, _, _ = fit({st: move(q, t, c) for st, q in ims.items()}, B, c)
        if g is not None:
            out.append(dict(kind="slab moved", put_in_mm=off(t, np.zeros(6), c, ims), off_mm=off(after(g, t), base, c, ims)))
    deep = len(DEPTHS) // 2 + 2
    on = np.max([q > 0 for q in ims.values()], 0) & (mri[deep] > 0)
    if on.sum() < 5000:
        return out
    m, k = np.where(on, mri[deep], 0), np.argwhere(on)
    lv = np.percentile(m[on], [5, 95])
    x = np.clip((m - lv[0]) / (lv[1] - lv[0]), 0, 1)
    for rms in (0.0, .5, 1.0):
        t, bend, hole, im = draw(), flat(smooth(rng, on.shape[0], 9, 1.0), on, c) * rms, np.zeros(on.shape, bool), {}
        for _ in range(3):
            y0, x0 = k[rng.integers(len(k))]
            hole[max(y0 - 40, 0):y0 + 40, max(x0 - 40, 0):x0 + 40] = True
        for j, st in enumerate(ims):
            v = (1.1 - x if j == 1 else x ** (.5 + j)) * np.exp(smooth(rng, on.shape[0], 12, .3)[..., 0]) + rng.normal(0, .15, on.shape)
            im[st] = move(np.where(on & ~hole, np.maximum(v * 1000 + 600, 101), 0).astype(np.float32), t, c, bend)
        g, _, _ = fit(im, B, c)
        if g is not None:
            out.append(dict(kind="MRI as slab", bend_rms_mm=rms, put_in_mm=off(t, np.zeros(6), c, ims), off_mm=off(after(g, t), np.zeros(6), c, ims), depth_mm=[round(float(g[6]), 2), .48]))
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("work", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("part")
    p.add_argument("samples", nargs="?")
    p.add_argument("--known", action="store_true")
    p.add_argument("--settings", type=Path, required=True)
    a = p.parse_args()
    lib.use(a.settings)
    keys = lib.keys(a.work, a.samples)
    i, n = map(int, a.part.split("/"))
    a.out.mkdir(parents=True, exist_ok=True)
    for key in keys[i::n]:
        f = a.out / f"{key[0]}_{key[1]}.json"
        if f.exists():
            continue
        t0 = time.time()
        ims, mri = pictures(a.work, key)
        if not ims:
            continue
        B, c = tensors(mri), middle(ims)
        t, (P0, Q0), (P1, Q1) = fit(ims, B, c)
        if t is None:
            lib.write(f, dict(sample=key[0], session=key[1], why_not="too few patches with borders"))
            continue
        r = dict(sample=key[0], session=key[1], stains=list(ims), middle_mm=c.tolist(), moves=dict(affine=np.round(t, 5).tolist()), moved_mm=off(t, np.zeros(6), c, ims), held_out=held_out(P0, Q0, c))
        for m in ("shift", "rigid", "scale"):
            r["moves"][m] = np.round(fit(ims, B, c, m)[0], 5).tolist()
        r["from_affine_mm"] = {m: off(np.array(v), t, c, ims) for m, v in r["moves"].items() if m != "affine"}
        r["each_stain"] = {}
        for st in ims:                                        # each stain alone: do they agree?
            g, _, _ = fit({st: ims[st]}, B, c)
            r["each_stain"][st] = None if g is None else dict(move=np.round(g, 5).tolist(), off_from_all_mm=off(g, t, c, ims))
        z = solve(P0, [blur(Q0, .5), blur(Q0, .25)], [6, 7, 8], c)
        r["depth_now"] = np.round(z[6:], 3).tolist()
        q = peaks(Q1, P1, t[6:], c)
        r["left_before"], r["left_after"] = left(P0, peaks(Q0, P0, z[6:], c)), left(P1, q)
        r["patches_after"] = np.round(np.c_[P1, q], 3).tolist()
        if a.known:
            r["known"] = known(key, ims, mri, B, t, c)
        lib.write(f, r)
        print(*key, "moved", r["moved_mm"], "held out", {m: (v["score"], v["no_gain_chance"]) for m, v in r["held_out"].items()}, "left", r["left_before"], r["left_after"],
              [k["off_mm"] for k in r.get("known", [])], round(time.time() - t0), "s", flush=True)


if __name__ == "__main__":
    main()
