"""Places of the slabs in the scanner frame (issue #239): order, spacing, direction, and agreement with the published transforms."""
import json
import os

import numpy as np

from hwseg.section_transform import Sections

RUNS = os.path.join(os.path.dirname(__file__), "..", "docs", "models", "runs")
REC = json.load(open(os.path.join(RUNS, "stack", "slabs.json")))
SEC = Sections.load(os.path.join(RUNS, "alignment", "transforms.json"))


def test_held_out_slabs_are_absent_and_failures_have_a_reason():
    s = REC["slabs"]
    assert not {"155", "156", "157"} & set(s)
    assert sum(q["passed"] for q in s.values()) == 92
    assert all(q["passed"] or q["why_not"] for q in s.values())
    assert not s["81"]["passed"]                                         # the slab is another section than the photo


def test_damaged_stains_are_marked_and_every_slab_fits_best_at_its_place():
    s = REC["slabs"]
    assert {k for k, q in s.items() if "left_out" in q["stains"].get("LEC", {})} == {"34", "36", "38", "72", "73", "105"}
    for q in s.values():
        if q["passed"]:
            assert all(abs(t["best_place_along_normal_mm"]) <= 2 for t in q["stains"].values() if "left_out" not in t)


def test_front_slabs_have_one_scale_in_all_stains():
    """The strips of YO are spaced 5 to 10 % wider in the files than those of NN; the matrices must undo that."""
    for k in ("13", "16", "17", "19", "21", "22", "23", "24", "25", "26"):
        a, b = (np.linalg.norm(np.array(REC["slabs"][k]["stains"][t]["scanner_um_from_file_um"])[:, 1]) for t in ("NN", "YO"))
        assert 1.03 < a / b < 1.2


def test_z_runs_to_the_front_and_the_slab_keeps_its_size():
    for q in REC["slabs"].values():
        if q["passed"]:
            for t in q["stains"].values():
                m = np.array(t["scanner_um_from_file_um"])
                assert m[1, 2] > 0.55 and np.linalg.det(m[:, :3]) < 0                # +z goes forward (A); stored as a mirror image
                assert 0.55 < abs(np.linalg.det(m[:, :3])) < 1.25                # sample 72 is 1.5 mm thick in all stains


def test_five_sections_agree_with_the_transforms():
    """A point on the surface halfway between the faces, through the matrix and through photo and MRI without the warp."""
    for s in ("37", "60", "73", "99", "128"):
        slab = SEC.record["sections"][s]["slab"]
        m = np.array(REC["slabs"][s]["stains"][slab["stain"]]["scanner_um_from_file_um"])
        o = np.array(slab["origin_um"])
        xy = np.array([45.0, 32.0])
        photo = np.linalg.solve(SEC.slab[s].matrix[:, :2], xy - SEC.slab[s].matrix[:, 2])
        ras = SEC.mri[s].matrix @ [*photo, 1]
        line = [m @ [xy[0] * 1000 + o[2], xy[1] * 1000 + o[1], o[0] + z, 1] for z in (0.0, 1000.0)]    # along z of the file
        d = (line[1] - line[0]) / np.linalg.norm(line[1] - line[0])
        e = ras * 1000 - line[0]
        assert np.linalg.norm(e - (e @ d) * d) < 60


def test_five_section_state_uses_public_data_only():
    s = json.load(open(os.path.join(RUNS, "stack", "five-sections-NN.json")))
    urls = [q["url"] for v in s["layers"][1:] for q in v["source"]] + [s["layers"][0]["source"]]
    assert len(urls) == 54 and all("://dandiarchive.s3.amazonaws.com/zarr/" in u for u in urls)
