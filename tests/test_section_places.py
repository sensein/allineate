"""scripts/section_places.py: the flat plane of a section, the matrices of a scene, and the header of the template."""
import json
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import section_places as sp  # noqa: E402

TABLE = json.loads((ROOT / "packages/app/site/section-places.json").read_text())


def test_a_flat_map_gives_its_plane_and_a_bent_one_its_distance():
    xy = np.array([[x, y] for x in range(0, 5000, 500) for y in range(0, 4000, 500)], float)
    m = np.array([[1, 0.1, 100], [0, 0.2, -7], [0.05, 0.98, 30]])
    at = np.c_[xy, np.ones(len(xy))] @ m.T
    out, far = sp.plane(xy, at)
    assert np.allclose(out[:, [0, 1, 3]], m) and far.max() < 1e-6
    assert np.allclose(out[:, :2].T @ out[:, 2], 0) and np.linalg.norm(out[:, 2]) == pytest.approx(1)
    assert np.allclose(sp.after(sp.inverse(out), out), np.eye(4)[:3], atol=1e-9)
    at[::2] += out[:, 2] * 200
    assert np.median(sp.plane(xy, at)[1]) == pytest.approx(100, abs=10)


def test_the_matrix_of_a_scene_is_for_y_x_and_ours_for_x_y():
    t = {"type": "affine", "affine": [[1, 0.2, 5], [0.1, 2, 7]], "output": {"name": "bf"}}
    m = sp.scene_affines({"ome": {"scene": {"coordinateTransformations": [t]}}})["bf"]
    y, x = 10, 30
    assert np.allclose(m @ [x, y, 0, 1], [0.1 * y + 2 * x + 7, y + 0.2 * x + 5, 0])


def header(quaternion=(0, 0, 0)):
    raw = bytearray(352 + 2 * 24)
    raw[:4], raw[344:348], raw[123] = struct.pack("<i", 348), b"n+1\0", 2
    raw[40:56], raw[70:72] = struct.pack("<8h", 3, 2, 3, 4, 1, 1, 1, 1), struct.pack("<h", 512)
    raw[76:108], raw[108:112] = struct.pack("<8f", 1, 0.5, 0.5, 0.5, 0, 0, 0, 0), struct.pack("<f", 352)
    raw[256:280] = struct.pack("<6f", *quaternion, -1, -2, -3)
    raw[280:328] = struct.pack("<12f", 0.5, 0, 0, -1, 0, 0.5, 0, -2, 0, 0, 0.5, -3)
    raw[352:] = np.arange(24, dtype="<u2").tobytes()
    return bytes(raw)


def test_the_template_must_state_one_place():
    v, m = sp.nifti(header())
    assert v[1, 2, 3] == 1 + 2 * (2 + 3 * 3)
    assert np.allclose(m @ [1, 2, 3, 1], [-500, -1000, -1500])
    with pytest.raises(SystemExit, match="two places"):
        sp.nifti(header((0, 0, 1)))


def test_the_table_of_the_page():
    assert TABLE["mri"]["bytes"] == 9454637 and len(TABLE["source"]["image"]["sha256"]) == 64
    left = json.loads((ROOT / "settings/001762.json").read_text())["reference"]["leave_out"]
    for key, row in TABLE["slabs"].items():
        for stain in row["stains"].values():
            assert ("no" in stain) != ("slab_from_mri_um" in stain)
            if key in left:
                assert stain["no"] == left[key]


def test_the_map_follows_the_order_of_the_list():
    order = {e["facts"]["section"]: e["facts"]["order"] for e in json.loads((ROOT / "datasets/collections/001762.json").read_text())["entries"]}
    rows = {k: v["order"] for k, v in TABLE["slabs"].items()}
    assert len(set(rows.values())) == len(rows)
    assert {k: int(v) for k, v in rows.items()} == {k: order[sp.whole(k)] for k in rows}
    assert sp.order_of({"c09s75": 149}, "c09s75b") == 149.1 and sp.order_of({"c09s40": 79}, "c09s40") == 79
