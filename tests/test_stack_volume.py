"""scripts/stack_volume.py on made-up sections: from the settings file to the volume."""

import json
import sys
from pathlib import Path

import numpy as np
import pytest
import zarr

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import stack_volume as S

UM = [{"name": n, "type": "space", "unit": "micrometer"} for n in "yx"]


def multiscale(scale):
    return {"version": "0.6", "multiscales": [{"coordinateSystems": [{"name": "s", "axes": UM}], "datasets": [
        {"path": "0", "coordinateTransformations": [{"type": "scale", "scale": scale}]}]}]}


@pytest.fixture
def made(tmp_path, monkeypatch):
    """Three sections, 100 um apart along y of the template. The second has a field without values, as sections without a place have."""
    store, files, samples = zarr.open_group(tmp_path / "store.zarr", mode="w", zarr_format=3), [], []
    for n in (1, 2, 3):
        name, path = f"s{n}", f"sub-X_sample-s{n}_stain-A.ome.zarr"
        im = zarr.open_group(tmp_path / "web" / name, mode="w", zarr_format=3)
        im.attrs["ome"] = multiscale([1, 10, 10])
        im.create_array("0", data=np.full((3, 40, 40), 50 * n, np.uint8), chunks=(3, 40, 40))
        g = store.create_group(f"sample-{name}")
        g.attrs["allineate"] = {"warning": "order in question"} if n == 3 else {}
        f = g.create_group("place")
        f.attrs["ome"] = multiscale([1, 20, 20])
        y, x = np.mgrid[:16, :16] * 20.0
        xyz = np.stack([x, np.full(x.shape, 100.0 * n), y]).astype(np.float32)
        f.create_array("0", data=xyz * np.nan if n == 2 else xyz)
        files.append({"path": f"rawbids/{path}", "zarr": name})
        samples.append({"path": f"sample-{name}", "sample": name, "series": "A", "section": n, "images": [{"path": f"bids:raw:{path}", "space": "section"}]})
    store.attrs["allineate"] = {"samples": samples[::-1]}
    (tmp_path / "files.json").write_text(json.dumps(files))
    said = {"v": 1, "dataset": "DANDI:000000", "subject": "X", "stack": {
        "out": "$HERE/out", "pieces": "$HERE/pieces", "work": "$HERE", "grid": {"voxel_um": 20, "first_um_zyx": [-40, 0, -40], "shape_zyx": [20, 20, 20]},
        "levels": 2, "mean_needs": 1, "sections": {"store": "$HERE/store.zarr", "field": "place", "stain": "A", "jump_um": 60},
        "image": {"list": "$HERE/files.json", "zarrs": (tmp_path / "web").as_uri(), "level": 0, "value": "bright", "times": 10},
        "volumes": {"a": {"name": "a", "channel": {"label": "A", "color": "FFFFFF", "window": [0, 100]}, "sections": {"series": "A"}}}}}
    (tmp_path / "settings.json").write_text(json.dumps(said))
    monkeypatch.setenv("HERE", str(tmp_path))
    return tmp_path


def test_sections_lie_at_their_places_and_one_without_a_place_is_left_out_and_listed(made):
    s = S.settings(made / "settings.json", "a")
    S.pieces(s)
    S.volume(s)
    g = zarr.open_group(made / "out" / "a.ome.zarr", mode="r")
    v, which = g["0"][0, 0], g["labels/sections/0"][:]
    # 100 um and 300 um are the planes 5 and 15; nothing is filled between them
    assert np.unique(np.nonzero(v)[1]).tolist() == [5, 15]
    assert set(v[:, 5][v[:, 5] > 0]) == {500} and set(v[:, 15][v[:, 15] > 0]) == {1500}
    assert ((v > 0) == (which > 0)).all()
    left = g.attrs["allineate"]["left_out"]
    assert [(r["sample"], r["left_out"]) for r in left] == [("s2", "no place in the template")]
    named = g["labels/sections"].attrs["ome"]["image-label"]["properties"]
    assert [(r["label-value"], r["name"], r.get("warning")) for r in named] == [(1, "s1", None), (2, "s3", "order in question")]
    assert set(which[:, 15][which[:, 15] > 0]) == {2}
    S.check(s)
    found = json.loads((made / "out" / "a_check.json").read_text())
    assert found["right_section"] == 1 and found["exact_um"]["max"] < 0.1 and found["through_voxel_um"]["max"] < 20


def test_a_coarse_voxel_needs_as_many_voxels_with_data_as_the_settings_say():
    v = np.zeros((2, 2, 6), np.uint16)
    v[0, 0, 0] = 90
    v[0, 0, 2], v[1, 1, 3] = 100, 300
    assert S.mean_of_data(v, 2).ravel().tolist() == [0, 200, 0]
    assert S.mean_of_data(v, 1).ravel().tolist() == [90, 200, 0]


def test_the_volume_follows_that_rule(made):
    said = json.loads((made / "settings.json").read_text())
    said["stack"]["mean_needs"] = 2
    said["stack"]["volumes"] = {"b": {"name": "b", "channel": {"label": "B", "color": "FFFFFF", "window": [0, 1]}}}
    del said["stack"]["sections"]
    (made / "settings.json").write_text(json.dumps(said))
    (made / "pieces").mkdir()
    at = np.ravel_multi_index(([0, 4, 5], [0, 4, 4], [0, 4, 4]), (20, 20, 20))
    np.savez(made / "pieces" / "one.npz", i=at, v=np.array([90, 100, 300], np.uint16), rim=np.zeros(3, bool))
    S.volume(S.settings(made / "settings.json", "b"))
    v = zarr.open_group(made / "out" / "b.ome.zarr", mode="r")["1"][0, 0]
    assert v[0, 0, 0] == 0 and v[2, 2, 2] == 200 and np.count_nonzero(v) == 1


def test_pieces_of_another_program_are_never_deleted(made):
    s = S.settings(made / "settings.json", "a")
    (made / "pieces").mkdir()
    theirs = made / "pieces" / "one.npz"
    theirs.write_bytes(b"theirs")
    with pytest.raises(SystemExit, match="did not make"):
        S.pieces(s)
    with pytest.raises(SystemExit, match="another program"):
        S.pieces({k: v for k, v in s.items() if k != "sections"})
    assert [f.name for f in (made / "pieces").iterdir()] == ["one.npz"]
    theirs.rename(made / "one.npz")
    S.pieces(s)
    (made / "one.npz").rename(theirs)  # also when they lie among its own
    with pytest.raises(SystemExit, match="did not make"):
        S.pieces(s)
    assert theirs.read_bytes() == b"theirs"


def test_old_pieces_stay_when_the_new_ones_cannot_be_made(made):
    s = S.settings(made / "settings.json", "a")
    S.pieces(s)
    S.pieces(s)  # its own pieces are replaced
    names = ["0001_s1.npz", "0002_s3.npz", "sections.json"]
    assert sorted(f.name for f in (made / "pieces").iterdir()) == names
    s["grid"] = {**s["grid"], "shape_zyx": [20, 10, 20]}
    with pytest.raises(SystemExit, match="does not fit"):
        S.pieces(s)
    assert sorted(f.name for f in (made / "pieces").iterdir()) == names


def test_an_old_volume_stays_when_there_is_nothing_to_put_together(made, monkeypatch):
    s = S.settings(made / "settings.json", "a")
    S.pieces(s)
    S.volume(s)
    S.volume(s)
    before = zarr.open_group(made / "out" / "a.ome.zarr", mode="r")["0"][:]
    (made / "nothing").mkdir()
    other = {k: v for k, v in s.items() if k != "sections"} | {"pieces": str(made / "nothing")}
    with pytest.raises(SystemExit, match="no pieces"):
        S.volume(other)
    np.savez(made / "nothing" / "empty.npz", i=np.zeros(0, int), v=np.zeros(0, np.uint16), rim=np.zeros(0, bool))
    with pytest.raises(SystemExit, match="no data"):
        S.volume(other)
    assert [f.name for f in (made / "out").iterdir()] == ["a.ome.zarr"]

    def stopped(*_):
        raise RuntimeError("stopped halfway")
    monkeypatch.setattr(S, "mean_of_data", stopped)
    with pytest.raises(RuntimeError, match="halfway"):
        S.volume(s)
    assert (zarr.open_group(made / "out" / "a.ome.zarr", mode="r")["0"][:] == before).all() and before.any()


def test_the_settings_of_both_datasets_can_be_read(monkeypatch):
    for k in ("STACK_DATA", "STACK_WORK", "STACK_OUT", "STACK_PIECES"):
        monkeypatch.setenv(k, "/x")
    root = Path(__file__).resolve().parents[1] / "settings"
    needs = {f: S.settings(root / f"{f}.json", v)["mean_needs"] for f, v in (("000108", "NN"), ("000108", "YO"), ("000108", "LEC"), ("001762", "nissl"), ("001762", "tracer"))}
    assert needs == {"000108": 2, "001762": 1}
    with pytest.raises(SystemExit, match="has no volume"):
        S.settings(root / "000108.json", "other")
