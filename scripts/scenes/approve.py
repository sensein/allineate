"""Keeps only the moves that a person approved, and writes them as matrices in the space of the MRI. The others stay in PLACES.json as ``not_used``, with the reason.

    python scripts/scenes/approve.py PLACES.json REVIEW.json MOVES.json --settings settings/000108.json

REVIEW.json is written by hand after a person has looked: {"by": role, "date": day, "wait": {sample: why it waits}}. A slab that only follows the slabs beside
it waits as well, because it has no proof of its own."""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402
import misfit_mri as MM  # noqa: E402

WHY = "fits better in parts not used for the fit"


def approve(d, review):
    """changes the places ``d`` of choose.py; returns {"sample session": 3 x 4 matrix, um} of those that move"""
    if "approved" in d:
        sys.exit("The places were approved before. Nothing was written.")
    lost = set(review["wait"]) - {k.split("_")[0] for k in d["slabs"]}
    if lost:
        sys.exit(f"The review names slabs that are not in the places: {', '.join(sorted(lost))}. Nothing was written.")
    M = {}
    for k, e in d["slabs"].items():
        s = k.split("_")[0]
        if e["move"] and (e["why"] != WHY or s in review["wait"]):
            e["not_used"] = dict(move=e["move"], place=e["place"], why=review["wait"].get(s, "only follows the slabs beside it, has no proof of its own"))
            e["move"], e["place"] = None, "as before"
        if e["move"]:
            M[k.replace("_", " ")] = [[float(f"{v:.10g}") for v in r] for r in MM.in_space(s, e)]
    d["approved"] = dict(by=review["by"], date=review["date"], moved=len(M), waiting=sum("not_used" in e for e in d["slabs"].values()))
    return M


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("places", type=Path)
    p.add_argument("review", type=Path)
    p.add_argument("moves", type=Path)
    p.add_argument("--settings", type=Path, required=True)
    a = p.parse_args()
    lib.use(a.settings)
    d, review = lib.read(a.places), lib.read(a.review)
    if missing := [k for k in ("by", "date", "wait") if k not in review]:
        sys.exit(f"{a.review} does not say: {', '.join(missing)}. Nothing was written.")
    M = approve(d, review)
    about = (f"Slabs of {lib.SUBJECT} that got a new place in the plane of the slab after the first fit: um in the MRI (x, y, z) at the place of the first fit "
             "-> um in the MRI at the new place. Found by software; what a person approved is in the places.")
    lib.write(a.moves, dict(about=about, date=review["date"], slabs=M))
    lib.write(a.places, d, indent=1)
    print(d["approved"])


if __name__ == "__main__":
    main()
