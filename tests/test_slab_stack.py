"""Places of the slabs in the scanner frame (issue #239): order, spacing, direction, and agreement with the published transforms."""
import json
import os

import numpy as np

from allineate.section_transform import Sections

RUNS = os.path.join(os.path.dirname(__file__), "..", "docs", "models", "runs")
REC = json.load(open(os.path.join(RUNS, "stack", "slabs.json")))
SEC = Sections.load(os.path.join(RUNS, "alignment", "transforms.json"))


def test_held_out_slabs_are_absent_and_every_slab_says_how_it_was_placed():
    s = REC["slabs"]
    assert not {"155", "156", "157"} & (set(s) | {str(q["place_as_number"]) for q in s.values()})
    assert sum(q["passed"] for q in s.values()) == 100
    assert {k for k, q in s.items() if q["placed_by"] == "own data, weak"} == {"50", "65"}
    assert {k for k, q in s.items() if not q["shown"]} == {"6", "8", "9", "108", "179", "88"}
    assert all(q["passed"] or q["note"] for q in s.values())
    other = {k: s[k]["place_as_number"] for k in ("57", "81", "150", "151", "165", "166")}          # not the section in their photo
    assert other == {"57": 51, "81": 74, "150": 151, "151": 150, "165": 166, "166": 165}
    assert "pull_along_normal_mm" in s["159"] and s["159"]["note"]
    assert not {k for k, q in s.items() if abs(q.get("pull_along_normal_mm", 0)) > 0.5} - {
        "19", "20", "22", "32", "59", "68", "69", "73", "92", "97", "109", "110", "159"}


def test_slabs_lie_in_order_and_do_not_cross():
    """Height of each plane at the axis of the block and up to 35 mm around it."""
    s = sorted(REC["slabs"].values(), key=lambda q: q["place_as_number"])
    assert len({q["place_as_number"] for q in s}) == len(s)
    for a, b in zip(s, s[1:]):
        n = b["place_as_number"] - a["place_as_number"]
        dh = b["plane"]["height_mm"] - a["plane"]["height_mm"]
        du, dv = np.subtract(b["plane"]["slopes_mm_per_30mm"], a["plane"]["slopes_mm_per_30mm"])
        steps = [dh + x * du + y * dv for x, y in ((0, 0), (1.1, 0), (-1.1, 0), (0, 0.9), (0, -0.9))]
        assert min(steps) > 0.88 * n and dh < 1.0 * n


def test_planes_agree_with_the_matrices():
    e = np.array(REC["block_axes_RAS"])
    for q in REC["slabs"].values():
        m = q.get("scanner_from_photo") or q.get("scanner_from_slab")
        if m:
            p = e @ np.array(m)
            xy = np.linalg.solve(p[:2, :2], np.array([3.5, 0.0]) - p[:2, 2])
            assert abs(p[2] @ [*xy, 1] - q["plane"]["height_mm"]) < 0.01


def test_damaged_stains_are_marked_and_every_slab_fits_best_at_its_place():
    s = REC["slabs"]
    assert {k for k, q in s.items() if "left_out" in q["stains"].get("LEC", {})} == {
        "34", "36", "38", "72", "73", "105", "104"}
    for q in s.values():
        if q["passed"]:
            assert all(abs(t.get("best_place_along_normal_mm", 0)) <= 2 for t in q["stains"].values() if "left_out" not in t)


def test_front_slabs_have_one_scale_in_all_stains():
    """The strips of YO are spaced 5 to 10 % wider in the files than those of NN; the matrices must undo that."""
    for k in ("13", "16", "17", "19", "21", "22", "23", "24", "25", "26"):
        a, b = (np.linalg.norm(np.array(REC["slabs"][k]["stains"][t]["scanner_um_from_file_um"])[:, 1]) for t in ("NN", "YO"))
        assert 1.03 < a / b < 1.2


def test_z_runs_to_the_front_and_the_slab_keeps_its_size():
    for q in REC["slabs"].values():
        if q["passed"]:
            for t in (t for t in q["stains"].values() if "left_out" not in t):
                m = np.array(t["scanner_um_from_file_um"])
                assert m[1, 2] > 0.55 and np.linalg.det(m[:, :3]) < 0                # +z goes forward (A); stored as a mirror image
                assert 0.55 < abs(np.linalg.det(m[:, :3])) < 1.25                # sample 72 is 1.5 mm thick in all stains


def test_five_sections_agree_with_the_transforms():
    """A point on the surface halfway between the faces, through the matrix and through photo and MRI without the warp. The joint
    fit moved the sections by up to 1.5 mm from where transforms.json has them."""
    for s in ("37", "60", "73", "99", "128"):
        slab = SEC.record["sections"][s]["slab"]
        m = np.array(REC["slabs"][s]["stains"][slab["stain"]]["scanner_um_from_file_um"])
        o = np.array(slab["origin_um"])
        xy = np.array([45.0, 32.0])
        photo = np.linalg.solve(SEC.slab[s].matrix[:, :2], xy - SEC.slab[s].matrix[:, 2])
        ras = np.array(REC["slabs"][s]["scanner_from_photo"]) @ [*photo, 1]
        assert np.linalg.norm(ras - SEC.mri[s].matrix @ [*photo, 1]) < 1.5
        line = [m @ [xy[0] * 1000 + o[2], xy[1] * 1000 + o[1], o[0] + z, 1] for z in (0.0, 1000.0)]    # along z of the file
        d = (line[1] - line[0]) / np.linalg.norm(line[1] - line[0])
        e = ras * 1000 - line[0]
        assert np.linalg.norm(e - (e @ d) * d) < 60


def test_five_section_state_uses_public_data_only():
    s = json.load(open(os.path.join(RUNS, "stack", "five-sections-NN.json")))
    urls = [q["url"] for v in s["layers"][1:] for q in v["source"]] + [s["layers"][0]["source"]]
    assert len(urls) == 54 and all("://dandiarchive.s3.amazonaws.com/zarr/" in u for u in urls)


def test_strips_stored_in_voxels_are_back_at_their_regular_place():
    """Strip 10 of 28 is stored at y = 16,590 (voxels). With its own matrix, all ten strips must lie one spacing apart."""
    s = REC["slabs"]
    assert all(len(s["76"]["stains"][k]["strips"]) == 9 for k in ("NN", "YO", "LEC"))            # the place of strips 10 to 12 is not known
    y = [0.0, 6656.6, 13313.2, 19973.5, 26637.4, 33294.0, 39950.6, 46610.9, 53271.1, 16589.8]          # as stored, strip 1 to 10
    p = np.array([np.array(m) @ [40000.0, a, 57000.0, 1] for m, a in zip(s["28"]["stains"]["NN"]["strip_matrices"], y)])
    across = np.array(s["28"]["stains"]["NN"]["strip_matrices"][0])[:, 1]
    d = np.abs(np.diff(p, axis=0) @ (across / np.linalg.norm(across)))                             # strip 10 is also moved along x
    assert np.ptp(d) < 0.05 * d.mean()


def test_overview_states_use_public_volumes_only():
    src = {}
    for name in ("all", "NN", "YO", "LEC"):
        text = open(os.path.join(RUNS, "stack", f"stack-{name}.json")).read()
        assert "127.0.0.1" not in text and "localhost" not in text
        src[name] = [v["source"] for v in json.loads(text)["layers"]]
        assert all(u.startswith("https://dandiarchive.s3.amazonaws.com/zarr/") for u in src[name])
    assert set(src["all"]) == {u for k in ("NN", "YO", "LEC") for u in src[k]} and len(src["all"]) == 4
