"""scripts/hier_look.py takes its scratch directory from HWSEG_WORK and stops with a message when it is missing (issue #78)."""
import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]


def _bank(path, keys):
    rng = np.random.default_rng(0)
    path.parent.mkdir(parents=True, exist_ok=True)
    np.savez(f"{path}.npz", **{k: (5 + rng.random((13, 24, 24))).astype(np.float32) for k in keys})
    path.with_suffix(".json").write_text(json.dumps([{"key": k, "stain": "YO", "level": 0, "spacing_um": [4.0, 1.8, 1.8]} for k in keys]))


def test_hier_look_loads_banks_from_hwseg_work(tmp_path, monkeypatch):
    pytest.importorskip("matplotlib")
    spec = importlib.util.spec_from_file_location("hier_look_under_test", ROOT / "scripts" / "hier_look.py")
    hl = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(hl)                                   # importing needs no HWSEG_WORK (make_golden_hier.py imports it)
    monkeypatch.delenv("HWSEG_WORK", raising=False)
    with pytest.raises(SystemExit, match="set HWSEG_WORK"):
        hl.load("k")
    _bank(tmp_path / "fable" / "slabbank", ["k"])
    monkeypatch.setenv("HWSEG_WORK", str(tmp_path))
    v, sp, meta = hl.load("k:0:3:0:8:0:8")
    assert v.shape == (3, 8, 8) and sp == (4.0, 1.8, 1.8) and meta["key"] == "k"
