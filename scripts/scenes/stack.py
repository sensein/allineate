"""The joint fit of all slabs to the MRI, second pass. Neighboring slabs were placed together, so they share an error: refit.py finds much the same move in
each of them. Here a slab is first moved by what the slabs around it say (its own images are not used for that), then by its own evidence, with a pull to
the slabs around it that is as strong as slabs usually differ. No labels are read.

    python scripts/scenes/stack.py WORK FIRST_PASS_DIR OUT_DIR I/N --settings settings/000108.json [SAMPLE,...]"""
import argparse
import sys
import time
import zlib
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402
import misfit_mri as MM  # noqa: E402
import refit as RF  # noqa: E402


def line(key):
    """place of the slab along the brain (um), and where one line through the brain crosses it (right, down; mm)"""
    p0, _, _, n0 = MM.frame(lib.SETTINGS["reference_slab"])
    p, u, d, n = MM.frame(key[0])
    x = p0 + n0 * ((p - p0) @ n) / (n0 @ n)
    return float((p - p0) @ n0), np.array([(x - p) @ u, (x - p) @ d]) / 1000


def at(t, c, o):
    """the same move, with its shift counted at the point o and not at c"""
    s, A = RF.matrix(t)
    return RF.numbers(s + (A - np.eye(2)) @ (o - c), A)


def around(name, T):
    """weighted median-like mean of the moves of the other slabs, near ones first; and how much weight they have together"""
    wide = lib.SETTINGS["neighbors_width_um"]                 # slabs this far away along the brain count with weight 0.6
    y, m = T[name][0], np.array([v[1] for k, v in T.items() if k != name])
    w = np.exp(-.5 * ((np.array([v[0] for k, v in T.items() if k != name]) - y) / wide) ** 2)
    q = (w[:, None] * m).sum(0) / w.sum()
    for _ in range(10):
        r = np.abs(m - q)
        s = np.maximum((w[:, None] * r).sum(0) / w.sum(), 1e-3)
        k = w[:, None] / (1 + (r / (1.5 * s)) ** 2)
        q = (k * m).sum(0) / k.sum(0)
    return q, float(w.sum())


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("work", type=Path)
    p.add_argument("first", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("part")
    p.add_argument("samples", nargs="?")
    p.add_argument("--settings", type=Path, required=True)
    a = p.parse_args()
    lib.use(a.settings)
    T, D = {}, {}
    for f in sorted(a.first.glob("*.json")):
        r = lib.read(f)
        if "moves" in r and not lib.held(r["sample"]):
            k = (r["sample"], r["session"])
            y, o = line(k)
            D[f.stem], T[f.stem] = r, (y, at(np.array(r["moves"]["affine"][:6]), np.array(r["middle_mm"]), o), o)
    G = {k: around(k, T) for k in T}
    dif = np.array([T[k][1] - G[k][0] for k in T])
    usual = np.r_[np.maximum(1.48 * np.median(np.abs(dif), 0), .001 * RF.SOFT[:6]), RF.SOFT[6:]]      # never 0: it is divided by
    names = [k for k in T if not a.samples or k.split("_")[0] in a.samples.split(",")]
    i, n = map(int, a.part.split("/"))
    a.out.mkdir(parents=True, exist_ok=True)
    for name in names[i::n]:
        f, t0 = a.out / f"{name}.json", time.time()
        if f.exists():
            continue
        key, c, o = tuple(name.split("_")), np.array(D[name]["middle_mm"]), T[name][2]
        mu = at(G[name][0], o, c)
        ims, mri = RF.pictures(a.work, key)
        B = RF.tensors(mri)
        t, _, (P1, Q1) = RF.fit(ims, B, c, center=mu, usual=usual)
        P, Q = RF.patches(ims, B)
        soft, S = [RF.blur(Q, .5), RF.blur(Q, .25)], RF.blur(Q, .25)
        block = np.floor(P[:, 1:3] / 24).astype(int)
        b, R = (block[:, 0] * 2 + block[:, 1]) % 4, {m: np.full(len(P), np.nan) for m in ("now", "around", "joint")}
        for g in range(4):                                    # tested in blocks that the fit did not see
            s = b == g
            near = np.array([(np.abs(P[s, 1:3] - q).max(1) < 11).any() for q in P[:, 1:3]]) if s.any() else s
            tr = ~s & ~near
            if not s.any() or tr.sum() < 5:
                continue
            for m in R:
                e = [x[tr] for x in soft]
                if m == "joint":
                    q = RF.solve(P[tr], e, [*range(9)], c, start=np.r_[mu, 0, 0, 0], center=mu, usual=usual)
                    R[m][s] = RF.look(S[s], P[s], q[:6], q[6:], c)
                else:
                    x = mu if m == "around" else np.zeros(6)
                    d = max(([w, 0, 0] for w in np.arange(-1.4, 1.41, .2)), key=lambda w: np.average(RF.look(e[1], P[tr], x, w, c), weights=P[tr, 3]))
                    R[m][s] = RF.look(S[s], P[s], x, d, c)
        ok, held = np.isfinite(R["now"]), {}
        if ok.any():
            ub, ib = np.unique(block[ok], axis=0, return_inverse=True)
            w, rng = np.bincount(ib.ravel(), P[ok, 3]), np.random.default_rng(1)
            k = rng.integers(0, len(ub), (2000, len(ub)))
            for m, v in R.items():
                g = np.bincount(ib.ravel(), (v - R["now"])[ok] * P[ok, 3])
                held[m] = dict(score=round(float(np.average(v[ok], weights=P[ok, 3])), 4), no_gain_chance=round(float((g[k].sum(1) / w[k].sum(1) <= 0).mean()), 3), blocks=len(ub))
        r = dict(sample=key[0], session=key[1], stains=list(ims), middle_mm=c.tolist(), along_mm=round(T[name][0] / 1000, 2), slabs_around=round(G[name][1], 1), usual=np.round(usual, 4).tolist(),
                 around=np.round(mu, 5).tolist(), joint=np.round(t, 5).tolist(), moved_mm=RF.off(t, np.zeros(6), c, ims), from_around_mm=RF.off(t, mu, c, ims), held_out=held)
        r["each_stain"] = {}
        for st in ims:
            g, _, _ = RF.fit({st: ims[st]}, B, c, center=mu, usual=usual)
            r["each_stain"][st] = None if g is None else dict(move=np.round(g, 5).tolist(), off_from_all_mm=RF.off(g, t, c, ims))
        q = RF.peaks(Q1, P1, t[6:], c)
        r["left_before"], r["left_after"], r["patches_after"] = D[name]["left_before"], RF.left(P1, q), np.round(np.c_[P1, q], 3).tolist()
        rng, r["known"] = np.random.default_rng(zlib.crc32(name.encode()) + 1), []
        for _ in range(2):                                    # the real slab, moved by a known amount
            x = np.array([*np.clip(rng.normal(0, .8, 2), -1.6, 1.6), *np.clip(rng.normal(0, .015, 4), -.03, .03)])
            g, _, _ = RF.fit({st: RF.move(v, x, c) for st, v in ims.items()}, B, c, center=mu, usual=RF.SOFT)
            if g is not None:
                r["known"].append(dict(put_in_mm=RF.off(x, np.zeros(6), c, ims), off_mm=RF.off(RF.after(g, x), t, c, ims)))
        lib.write(f, r)
        print(name, "moved", r["moved_mm"], "held out", {m: (v["score"], v["no_gain_chance"]) for m, v in held.items()}, "left", r["left_before"].get("median_mm"), r["left_after"].get("median_mm"), [k["off_mm"][0] for k in r["known"]], round(time.time() - t0), "s", flush=True)


if __name__ == "__main__":
    main()
