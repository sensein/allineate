"""allineate.places against packages/core/src/join.ts (same fixture), the table of the page, and volume.places of label files (issue #295)."""
import json
from pathlib import Path

import numpy as np
import pytest

from allineate.labels import VolumeRef, validate
from allineate.merge import MergeError, common_grid
from allineate.places import StripPlaces, slab_scale

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = json.loads((ROOT / "packages/core/test/fixtures/strip-places.json").read_text())["slabs"]
TABLE = json.loads((ROOT / "packages/app/site/joins.json").read_text())


@pytest.mark.parametrize("s", FIXTURE, ids=lambda s: s["slab"] + " " + s["stain"])
def test_same_numbers_as_the_page(s):
    p = StripPlaces({"v": 2, "places": "t", "slabs": {s["slab"]: s["entry"]}}, s["slab"], s["stain"], s["strips"])
    for q in s["points"]:
        chunk, voxel = p.voxel_at(q["page"])
        assert (chunk, list(voxel)) == (q["chunk"], q["voxel"])
        assert list(p.page_of(chunk, voxel)) == q["back"]
        assert p.to_stated(q["page"]) == pytest.approx(q["stated"], abs=1e-3)
        assert p.true_um(chunk, voxel) == pytest.approx(q["um"], abs=1e-3)


def slab_of(key, stain):
    """a slab of the table; the stated places do not matter for where strips lie on the page"""
    own = TABLE["slabs"][key]["stains"][stain]
    return StripPlaces(TABLE, key, stain, {r[0]: ((0.0, 0.0, 0.0), (own["h"] / 2**0.5, own["h"], own["h"] / 2**0.5), (2048, 2048, 30000))
                                           for r in own["strips"]})


def test_stains_of_a_slab_share_one_page():
    """Tissue at one true place is on the page at one place in every stain, in every slab: only then can stains be compared."""
    n = 0
    for key, e in TABLE["slabs"].items():
        slabs = {st: slab_of(key, st) for st in e["stains"] if e["stains"][st]["strips"]}
        for st, p in slabs.items():
            for chunk, at in p.place.items():
                mid = (1024, 1024, 15000)
                um = np.array(p.true_um(chunk, mid))
                page = np.array(p.page_of(chunk, mid)) * p.sp
                w = p.warp(page[1])
                assert np.abs(page + w - um).max() < 1.5 * p.sp.max(), (key, st, chunk)
                n += 1
    assert n > 3000


def test_seams_show_the_same_tissue_from_both_strips():
    for key, e in TABLE["slabs"].items():
        for st in (st for st in e["stains"] if e["stains"][st]["strips"]):
            p = slab_of(key, st)
            for (a, b), cut in zip(zip(p.order, p.order[1:]), p.cuts):
                y = int(cut)
                um = [p.true_um(c, np.array((1024, y, 15000)) - p._shift(c, y)) for c in (a, b)]
                assert np.abs(np.subtract(*um)).max() < 1.01 * p.sp.max(), (key, st, a, b)


def test_errors_are_plain():
    with pytest.raises(ValueError, match="version 1"):
        StripPlaces({"v": 1}, "a", "NN", {})
    with pytest.raises(KeyError, match="no measured places"):
        StripPlaces({"v": 2, "places": "t", "slabs": {}}, "a", "NN", {})


def ref(**k):
    return VolumeRef(shape=(4, 4, 4), voxel_size_um=(1.0, 1.0, 1.0), asset="a", **k)


def test_label_files_say_which_places():
    d = {"schema_version": "0", "volume": ref(places="corrected 3.3").to_dict()}
    assert VolumeRef.from_dict(d["volume"]).places == "corrected 3.3"
    assert not [e for e in validate(d) if "places" in e]
    for bad in ("corrected", "elsewhere", 3, "corrected a b"):
        assert [e for e in validate({**d, "volume": {**d["volume"], "places": bad}}) if "volume.places" in e], bad


@pytest.mark.parametrize("a, b", [("corrected 3.3", None), ("corrected 3.3", "corrected 3.4"), ("mixed", "mixed")])
def test_labels_at_different_places_are_not_merged(a, b):
    with pytest.raises(MergeError, match="different places"):
        common_grid([ref(places=a), ref(places=b)])


def test_labels_at_the_same_places_are_merged():
    assert common_grid([ref(places="corrected 3.3"), ref(places="corrected 3.3")]).places == "corrected 3.3"
    assert common_grid([ref(), ref(places="stated")]).places in (None, "stated")


SIZE = (2.5633, 3.625, 2.5633)


@pytest.mark.parametrize("key, stain", [("MITU01/20210910h16m27s07/110", "LEC"), ("MITU01/20210910h16m27s07/110", "YO"),
                                        ("MITU01/20210911h19m39s42/112", "NN"), ("MITU01/20210911h19m39s42/112", "YO"),
                                        ("MITU01/20210709h05m43s00/154", "NN"), ("MITU01/20210704h12m16s34/160", "NN")])
def test_strip_1_states_a_voxel_of_1_um(key, stain):
    """The six images of the archive where this is so: the places are those of the size that the other strips state."""
    rows = TABLE["slabs"][key]["stains"][stain]["strips"]
    def make(first):
        return StripPlaces(TABLE, key, stain, {r[0]: (r[1:4], first if r[0] == 1 else SIZE, (2048, 2048, 30000)) for r in sorted(rows)})
    wrong, right = make((1.0, 1.0, 1.0)), make(SIZE)
    assert wrong.sp == pytest.approx(SIZE) and wrong.cuts == right.cuts
    for y in range(0, 14000, 997):
        assert wrong.voxel_at((900, y, 9000)) == right.voxel_at((900, y, 9000))


def test_the_size_is_not_guessed():
    one, other = (1.0, 1.0, 1.0), (2.444, 3.456, 2.444)
    assert tuple(slab_scale([one, SIZE, tuple(1.0004 * v for v in SIZE)])) == SIZE   # rounding in the archive
    assert tuple(slab_scale([one, SIZE, other])) == one   # the others differ
    assert tuple(slab_scale([other, SIZE, SIZE])) == other   # another size, but not 1 um
    assert tuple(slab_scale([one])) == one


def test_the_stain_whose_places_the_page_keeps():
    slabs = json.loads((ROOT / "packages/app/site/joins.json").read_text())["slabs"]
    for name, e in slabs.items():
        assert e.get("from") in e["stains"] or ("from" not in e and len(e["knots"]) == 1), name
        assert e.get("down", 1) > 0, name
