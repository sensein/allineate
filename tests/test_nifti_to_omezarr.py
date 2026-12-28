"""NIfTI to OME-Zarr 0.6 (issue #239): lossless, right place in the scanner at every level, one shard per level."""
import copy
import hashlib
import json
import os
import re
import subprocess
import sys

import numpy as np
import pytest

nib = pytest.importorskip("nibabel")
SCRIPT = os.path.join(os.path.dirname(__file__), "..", "scripts", "nifti_to_omezarr.py")


SETTINGS = {"v": 1, "dataset": "made up", "subject": "01", "nifti": {
    "channel": "T2w", "license": "CC0-1.0", "source": {"dandiset": "DANDI:999999/draft", "path": "sub-X/a.nii.gz",
                                                              "original_subject": "sub-X", "license": "CC0-1.0"},
    "sidecar": {"Manufacturer": "Maker", "ManufacturersModelName": None, "MagneticFieldStrength": 3, "Description": "made up"}}}


def run(tmp_path, affine, shape=(70, 131, 66), settings=SETTINGS, no_field=None, side="side.json"):
    v = np.random.default_rng(0).normal(20, 5, shape).astype(np.float32)
    f = tmp_path / "a.nii.gz"
    nib.save(nib.Nifti1Image(v, affine), f)
    src = dict(identifier="test", path="sub-X/a.nii.gz", dateModified="2026", contentSize=f.stat().st_size,
               digest={"dandi:sha2-256": hashlib.sha256(f.read_bytes()).hexdigest()})
    src.pop(no_field, None)
    (tmp_path / "s.json").write_text(json.dumps(src))
    out = tmp_path / "a.ome.zarr"
    (tmp_path / "settings.json").write_text(json.dumps(settings))
    p = subprocess.run([sys.executable, SCRIPT, str(f), str(out), "--settings", str(tmp_path / "settings.json"), "--sidecar", str(tmp_path / side), "--source-json",
                        str(tmp_path / "s.json"), "--levels", "3"], capture_output=True, text=True)
    return v, out, p


def test_scanner_coordinates_and_values(tmp_path):
    import zarr
    aff = np.array([[0, 0, 0.12, -33.1], [0.12, 0, 0, -72.6], [0, -0.12, 0, 73.1], [0, 0, 0, 1.0]])
    v, out, p = run(tmp_path, aff)
    assert p.returncode == 0 and "ALL CHECKS PASSED" in p.stdout, p.stdout + p.stderr
    g = zarr.open_group(str(out), mode="r")
    ome = g.attrs["ome"]
    assert ome["version"] == "0.6" and g.metadata.zarr_format == 3
    t = ome["multiscales"][0]["datasets"][0]["coordinateTransformations"][0]["transformations"]
    i, j, k = 11, 100, 60                                                     # NIfTI voxel
    ras = aff @ [i, j, k, 1]
    z, y, x = np.round((ras[[2, 1, 0]] * 1000 - t[1]["translation"][2:]) / t[0]["scale"][2:]).astype(int)
    assert g["0"][0, 0, z, y, x] == v[i, j, k]
    assert sum(len(f) for _, _, f in os.walk(out / "0" / "c")) == 1
    side = json.loads((tmp_path / "side.json").read_text())
    assert side["License"] == "CC0-1.0" and side["SourceDataset"]["original_subject"] == "sub-X"
    assert side["Manufacturer"] == "Maker" and "ManufacturersModelName" not in side                     # null: nobody knows it
    assert ome["omero"]["channels"][0]["label"] == "T2w"
    assert side["Affine"]["zarr_index_from_nifti_index"].startswith("z = 130 - j")
    assert not re.search("KC001|MITU01|000026|Siemens", json.dumps([side, dict(g.attrs)]))


@pytest.mark.parametrize("gone", ["Manufacturer", "original_subject", "license", "channel"])
def test_a_missing_value_stops_before_anything_is_written(tmp_path, gone):
    s = copy.deepcopy(SETTINGS)
    for part in (s["nifti"], s["nifti"]["source"], s["nifti"]["sidecar"]):
        part.pop(gone, None)
    _, out, p = run(tmp_path, np.diag([1, 1, 1, 1.0]), (8, 8, 8), s)
    assert p.returncode != 0 and gone in p.stderr and not out.exists() and not (tmp_path / "side.json").exists()


def test_settings_of_another_file_stop(tmp_path):
    s = copy.deepcopy(SETTINGS)
    s["nifti"]["source"]["path"] = "sub-X/T1map.nii.gz"
    _, out, p = run(tmp_path, np.diag([1, 1, 1, 1.0]), (8, 8, 8), s)
    assert p.returncode != 0 and "T1map" in p.stderr and not out.exists()


@pytest.mark.parametrize("wrong", [{"no_field": "dateModified"}, {"side": "no_folder/side.json"}])
def test_a_text_that_cannot_be_written_stops_first(tmp_path, wrong):
    _, out, p = run(tmp_path, np.diag([1, 1, 1, 1.0]), (8, 8, 8), **wrong)
    assert p.returncode != 0 and "Nothing was written" in p.stderr and not out.exists()


def test_no_settings_file_stops():
    p = subprocess.run([sys.executable, SCRIPT, "a.nii", "a.ome.zarr", "--sidecar", "s.json", "--source-json", "x.json"],
                       capture_output=True, text=True, check=False)
    assert p.returncode != 0 and "--settings" in p.stderr


def test_a_rotated_affine_is_refused(tmp_path):
    c, s = np.cos(0.1), np.sin(0.1)
    _, out, p = run(tmp_path, np.array([[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1.0]]))
    assert p.returncode != 0 and "rotation" in p.stderr and not out.exists()
