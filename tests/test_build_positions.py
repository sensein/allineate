"""scripts/build_positions.py: the two files of the site are what the script makes, and no held-out slab is in them."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_the_files_are_up_to_date(tmp_path):
    out = [tmp_path / "positions.json", tmp_path / "slab-frames.json"]
    subprocess.run([sys.executable, str(ROOT / "scripts" / "build_positions.py"), *map(str, out)], check=True)
    for f in out:
        assert f.read_text() == (ROOT / "packages" / "app" / "site" / f.name).read_text(), f"run scripts/build_positions.py: packages/app/site/{f.name} is out of date"


def test_help_writes_nothing(tmp_path):
    p = subprocess.run([sys.executable, str(ROOT / "scripts" / "build_positions.py"), "--help"], cwd=tmp_path, capture_output=True, text=True, check=False)
    assert p.returncode == 0 and "usage" in p.stdout and not list(tmp_path.iterdir())


def test_directions_are_unit_steps_and_held_out_slabs_are_absent():
    slabs = json.loads((ROOT / "packages" / "app" / "site" / "slab-frames.json").read_text())["subjects"]["MITU01"]["slabs"]
    assert not {"155", "156", "157"} & set(slabs)
    for s in slabs.values():
        for v in s["dir"].values():
            assert abs(sum(x * x for x in v) - 1) < 0.01
