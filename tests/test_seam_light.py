"""scripts/seams/light.py: the brightness of two strips in the tissue that both show (docs/models/STRIPS.md)."""
import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("seam_light", ROOT / "scripts/seams/light.py")
light = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(light)

UM = (82.0, 116.0, 82.0)


def slab(tmp_path, ratio, tissue=True, moved=0):
    """Two strips that share 8 rows of one tissue on a dark ground; the lower one is `ratio` times as bright, its first row dim."""
    rng = np.random.default_rng(1)
    t = np.where(rng.random((12, 56, 200)) < 0.5, 300.0, 340.0)
    t[:, :, :60] = 20                                    # no tissue: the ground is not brighter in the lower strip
    if not tissue:
        t[:, 20:36] = 20
    up, low = t[:, :32].copy(), t[:, 24:].copy()
    low = np.roll(low, moved, axis=0) if moved else low
    low[low > 100] *= ratio
    low[:, 0] *= 0.4
    for ident, v in (("u", up), ("l", low)):
        np.save(tmp_path / f"{ident}.npy", v.astype(np.uint16))
        (tmp_path / f"{ident}.json").write_text(json.dumps(UM))
    row = {"h": UM[1] / 32, "strips": [[1, 0, 0, 0], [2, 0, 24 * UM[1], 0]], "seams": [[1, 2, 28 * 32, 1, 0, 0]]}
    return light.measure((str(tmp_path), "slab", row, {1: "u", 2: "l"}, None))[1][0]


@pytest.mark.parametrize("ratio", [0.8, 1.0, 1.3])
def test_brightness_of_the_tissue(tmp_path, ratio):
    m = slab(tmp_path, ratio)
    assert m["stored"] == pytest.approx(np.log(ratio), abs=0.01)     # neither the dark ground nor the dim row counts
    assert m["stored_half"] == pytest.approx(m["stored_rest"], abs=0.01)
    assert m["even"] is None                                          # an image without a field


def test_nothing_is_said_without_tissue(tmp_path):
    m = slab(tmp_path, 1.3, tissue=False)
    assert (m["n"], m["stored"]) == (0, None)


def test_other_tissue_is_not_the_same(tmp_path):
    assert slab(tmp_path, 1.3)["match"] > 0.9
    assert slab(tmp_path, 1.3, moved=11)["match"] < light.MATCH


def test_the_table_of_the_page():
    slabs = json.loads((ROOT / "packages/app/site/joins.json").read_text())["slabs"]
    rows = [r for s in slabs.values() for r in s["stains"].values()]
    assert any(r.get("unlit") for r in rows)
    for r in rows:
        dark = set(r.get("unlit", []))
        assert dark <= {q[0] for q in r["seams"]}
        assert all(q[5] == 0 for q in r["seams"] if q[0] in dark)
