"""Which slabs get a new place in the MRI? Reads stack.py and beside.py and writes PLACES.json, for approve.py.

A slab gets the place from its own fit, or the one its neighbors say, only if this fits better in the parts of the slab that the fit did not see (chance of no
gain at most 10 %). Its own fit also needs stains that agree and a known move that is found again. A slab that can not tell by itself follows its neighbors
if it is not surely worse and lies better against their images that way. All others keep today's fit.

    python scripts/scenes/choose.py first STACK_DIR MOVES.json --settings settings/000108.json
    # writes the moves to try, for beside.py
    python scripts/scenes/choose.py last STACK_DIR PLACES.json --beside BESIDE.json --settings settings/000108.json
    # writes the choice"""
import argparse
import collections
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402


def first(r):
    """(place to use, why, is it settled)"""
    h = r["held_out"]
    if not h:
        return "around", "too few borders to tell", False
    good = {m: h[m]["score"] > h["now"]["score"] and h[m]["no_gain_chance"] <= .1 for m in ("around", "joint")}
    S = [v["off_from_all_mm"][0] for v in r["each_stain"].values() if v]
    good["joint"] &= sum(s < .5 for s in S) >= min(2, len(S)) and max([k["off_mm"][0] for k in r["known"]] or [9]) <= .6
    if any(good.values()):
        m = max((m for m in good if good[m]), key=lambda m: h[m]["score"])
        return m, "fits better in parts not used for the fit", True
    if h["around"]["no_gain_chance"] >= .9:
        return "now", "the place the neighbors say fits worse", True
    return "around", "", False


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("step", choices=["first", "last"])
    p.add_argument("stack", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--beside", type=Path)
    p.add_argument("--settings", type=Path, required=True)
    arg = p.parse_args()
    lib.use(arg.settings)
    if (arg.step == "last") != bool(arg.beside):
        p.error("--beside belongs to the step last, and is needed there")
    R = {f.stem: lib.read(f) for f in sorted(arg.stack.glob("*.json"))}
    C = {k: first(r) for k, r in R.items()}
    if arg.step == "first":
        lib.write(arg.out, {k: [*R[k][m][:6], *R[k]["middle_mm"]] for k, (m, _, _) in C.items() if m != "now"})
        return print(collections.Counter((m, s) for m, _, s in C.values()))
    gain = {}
    for pair, o in lib.read(arg.beside).items():
        a, b = pair.split("|")
        for r in (v for v in o.values() if isinstance(v, dict)):                                  # this slab now or moved, the other at the place it would get
            for me, alone, both in ((a, "second_new", "both_new"), (b, "first_new", "both_new")):
                there = {a: b, b: a}[me]
                x, y = (r.get(alone), r.get(both)) if C.get(there, ("now",))[0] != "now" else (r.get("now"), r.get("first_new" if me == a else "second_new"))
                if x and y:
                    gain.setdefault(me, []).append(y["agree"] - x["agree"])
    out = {}
    for k, r in R.items():
        m, why, settled = C[k]
        g = gain.get(k, [])
        e = dict(neighbors_gain=round(float(np.mean(g)), 4) if g else None)
        if not settled:
            if g and np.mean(g) > 0:
                why = "can not tell by itself; fits the slabs beside it better"
            else:
                m, why = "now", "no better place found"
        out[k] = dict(place=dict(now="as before", around="as the slabs around say", joint="own fit, with the slabs around")[m], why=why, move=None if m == "now" else r[m][:6], middle_mm=r["middle_mm"], **e, held_out=r["held_out"])
    lib.write(arg.out, dict(about=f"Moves of the slabs of {lib.SUBJECT} in the plane of the slab in the MRI, on top of the first fit: right and down (mm), rotation, scale, stretch, shear (shares), about middle_mm. "
              "Found by software (stack.py, choose.py), not checked by a person. No bend: what is left belongs to the labels' own bend.", slabs=out), indent=1)
    print(collections.Counter((e["place"], e["why"]) for e in out.values()))


if __name__ == "__main__":
    main()
