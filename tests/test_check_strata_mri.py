"""The check of the bank's cortex and white matter against the MRI (scripts/check_strata_mri.py), issue #80."""
import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest

from allineate.data import Level

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def script():
    spec = importlib.util.spec_from_file_location("check_strata_mri", ROOT / "scripts" / "check_strata_mri.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


@pytest.mark.parametrize("cortex, white, agree, p_white", [(6.0, 5.0, 1, 0), (5.0, 6.0, 0, 1), (5.5, 5.5, 0.5, 0.5)])
def test_check_tells_right_from_swapped(script, tmp_path, cortex, white, agree, p_white):
    """A slab with a ring of cortex around white matter, and an MRI of the same ring. The bank calls the brighter class cortex:
    right where cortex is brighter, swapped where white matter is, and chance where they are the same."""
    from scipy.ndimage import gaussian_filter
    n, um = 200, 200.0
    r = np.hypot(*(np.indices((n, n)) - n / 2 + 0.5))
    texture = gaussian_filter(np.random.default_rng(0).standard_normal((6, n, n)), 2)
    v = np.where(r < 60, white, np.where(r < 85, cortex, 2.0)) + texture
    mri = np.broadcast_to(15.9 + np.where(r < 60, 10.0, np.where(r < 85, 16.0, 0.0)), (6, n, n))
    meta = dict(key="MITU01|NN|7|s", stain="NN", tr=[0.0] * 3, spacing_um=[um] * 3, strips=1, of=1, off_um=[[0.0] * 3] * n)
    np.savez(tmp_path / "a.npz", v=v.astype(np.float16), meta=json.dumps(meta))
    same = np.eye(3, 4).tolist()
    slabs = {"7 s": {"stains": {"NN": {"slab_from_mri_um": same, "off_mm": 0.5}}}}
    row, picture = script.check(tmp_path / "a.npz", (mri, np.full(3, um), np.full(3, um / 2)), slabs)
    assert row["agree"] == pytest.approx(agree, abs=0.1) and row["p_white"] == pytest.approx(p_white, abs=0.1)
    script.figure([(row, picture)], str(tmp_path / "a.jpg"))
    assert (tmp_path / "a.jpg").stat().st_size > 1000
    # nothing to compare: no place in the MRI, or only gray matter there
    assert script.check(tmp_path / "a.npz", None, {}) is None
    assert script.check(tmp_path / "a.npz", (np.where(mri > 16, 31.9, 15.9), np.full(3, um), np.full(3, um / 2)), slabs) is None


def test_coarse_level_is_the_finest_that_fits(script):
    levels = [Level(str(i), (64 >> i, 1024 >> i, 1024 >> i), (2.5 * 2 ** i,) * 3) for i in range(6)]
    assert script.coarse_level(levels) == 3                      # 20 um
    assert script.coarse_level(levels, voxels=20_000) == 4       # level 3 has 131,072 voxels, level 4 16,384
    assert script.coarse_level(levels, voxels=1) == 5


def write_strip(folder, v, sp, tr):
    """An OME-Zarr strip as in DANDI:000108 (zarr v2, "/" in the chunk names), written by hand: it does not depend on the zarr version."""
    c, data = 16, []
    for i in range(2):
        a = v[None, None, ::2 ** i, ::2 ** i, ::2 ** i]
        meta = {"zarr_format": 2, "shape": a.shape, "chunks": [1, 1, c, c, c], "dtype": a.dtype.str, "compressor": None, "fill_value": 0,
                "order": "C", "filters": None, "dimension_separator": "/"}
        for z, y, x in np.ndindex(*(-(-n // c) for n in a.shape[2:])):
            part = a[0, 0, z * c:(z + 1) * c, y * c:(y + 1) * c, x * c:(x + 1) * c]
            chunk = np.zeros((c, c, c), a.dtype)
            chunk[tuple(slice(n) for n in part.shape)] = part
            f = folder / str(i) / "0" / "0" / str(z) / str(y) / str(x)
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(chunk.tobytes())
        (folder / str(i) / ".zarray").write_text(json.dumps(meta))
        data.append({"path": str(i), "coordinateTransformations": [{"type": "scale", "scale": [1, 1] + [s * 2 ** i for s in sp]},
                                                                    {"type": "translation", "translation": [0, 0] + list(tr)}]})
    (folder / ".zgroup").write_text('{"zarr_format": 2}')
    (folder / ".zattrs").write_text(json.dumps({"multiscales": [
        {"version": "0.4", "axes": [{"name": n, "type": "space"} for n in "tczyx"], "datasets": data}]}))


def test_strips_are_read_at_their_measured_places(script, tmp_path):
    """The second strip is stated 40 um too low in z and 80 um off in x, and both state a voxel height of 8 um, not 10."""
    rng = np.random.default_rng(0)
    tissue = rng.integers(100, 4000, (24, 96, 40)).astype(np.uint16)
    write_strip(tmp_path / "a", tissue[:16, :56, :32], (10.0, 8.0, 10.0), (0.0, 0.0, 0.0))
    write_strip(tmp_path / "b", tissue[4:20, 40:, 8:], (10.0, 8.0, 10.0), (0.0, 320.0, 0.0))
    acq = dict(key="S|NN|1|t", sub="S", session="t", sample="1", stain="NN", stain_raw="NN", chunks=[1, 2, 3], zarrs=["a", "b", "gone"])
    joins = {"v": 2, "places": "t", "slabs": {"S/t/1": {"knots": [[280.0, 0.0, 0.0, 0.0], [680.0, 40.0, 0.0, 80.0]], "stains": {
        "NN": {"h": 10.0, "strips": [[1, 0.0, 0.0, 0.0], [2, 40.0, 400.0, 80.0]], "seams": [[1, 2, 48, 1, 0, 0]]}}}}}
    slab, places = script.open_slab(acq, joins, base=str(tmp_path) + "/")
    assert slab.ids == ["a", "b"] and places.version == "corrected t"
    assert slab.levels[0].spacing_um == (10.0, 10.0, 10.0) and slab.levels[0].shape == (20, 96, 40)
    slab.seam = {}                                               # the seam correction is not of interest here
    v = np.expm1(slab.crop(0, (0, 20), (0, 96), (0, 40)))
    seen = v > 0
    assert seen.sum() == 2 * 16 * 56 * 32 - 12 * 16 * 24         # two strips less their overlap
    assert np.allclose(v[seen], tissue[:20][seen], rtol=1e-3)    # also in the overlap, where both strips show the same tissue


def test_mri_split_follows_the_ribbon_through_shading(script):
    """Gray 1.6 times as bright as white, under shading that changes the brightness threefold from left to right."""
    from scipy.ndimage import gaussian_filter
    yy, xx = np.indices((300, 300))
    r = np.hypot(yy - 150, xx - 150)
    white = r < 100 + 8 * np.sin(8 * np.arctan2(yy - 150, xx - 150))
    m = 15.9 + np.where(r < 120, np.where(white, 10.0, 16.0), 0.0) * np.exp(np.log(3) * (xx - 150) / 300)
    c = script.mri_classes(gaussian_filter(m, 0.7), (200.0, 200.0))
    assert set(np.unique(c[r > 124])) == {0}
    ring, core = (r < 117) & (r > 111), (r < 88) & (r > 60)
    assert (c[ring] == 1).mean() > 0.95 and (c[core] == 2).mean() > 0.95
    assert not script.mri_classes(np.zeros((50, 50)), (200.0, 200.0)).any()
    ref = script.clear(c, (200.0, 200.0), 1000.0)
    assert 0 < (ref > 0).sum() < (c > 0).sum() and np.all(ref[ref > 0] == c[ref > 0])


def test_mri_is_decoded_once_and_kept(script, tmp_path, monkeypatch):
    """Two of the four 64-voxel chunks of a shard are stored; the first connection breaks; the second call reads the copy."""
    import io

    from numcodecs import Blosc
    chunks = {(0, 0, 0): np.full((64, 64, 64), 7, "<f4"), (0, 1, 1): np.arange(64 ** 3, dtype="<f4").reshape(64, 64, 64)}
    body, index = b"", np.full((1, 2, 2, 2), 2 ** 64 - 1, "<u8")
    for i, c in chunks.items():
        raw = Blosc().encode(c.tobytes())
        index[i] = len(body), len(raw)
        body += raw
    steps = [{"type": "scale", "scale": [1, 1, 240, 240, 240]}, {"type": "translation", "translation": [0, 0, 1, 2, 3]}]
    data = {"coordinateTransformations": [{"transformations": steps}]}
    files = {"1/zarr.json": {"shape": [1, 1, 60, 100, 128], "chunk_grid": {"configuration": {"chunk_shape": [1, 1, 64, 128, 128]}}},
             "zarr.json": {"attributes": {"ome": {"multiscales": [{"datasets": [data, data]}]}}}}
    files = {k: json.dumps(v).encode() for k, v in files.items()} | {"1/c/0/0/0/0/0": body + index.tobytes() + b"crc4"}
    calls = []

    def urlopen(url, timeout):
        calls.append(url)
        if len(calls) == 1:
            raise TimeoutError
        return io.BytesIO(files[next(k for k in sorted(files, key=len, reverse=True) if url.endswith("/" + k))])
    monkeypatch.setattr(script.urllib.request, "urlopen", urlopen)
    for _ in range(2):
        v, size, origin = script.read_mri(str(tmp_path / "mri.cache"))
        assert v.shape == (60, 100, 128) and size.tolist() == [240] * 3 and origin.tolist() == [1, 2, 3]
        assert (v[:, :64, :64] == 7).all() and not v[:, 64:, :64].any()
        assert np.array_equal(v[:, 64:, 64:], chunks[0, 1, 1][:60, :36])
        assert len(calls) == 4


def test_scores(script):
    assert script.p_above(np.array([3, 4, 5.0]), np.array([1, 2.0])) == 1
    assert script.p_above(np.array([1, 2.0]), np.array([1, 2.0])) == 0.5
    ref = np.array([1, 1, 1, 1, 2, 2, 0])
    cortex = np.array([1, 1, 1, 0, 1, 0, 1], bool)
    assert script.agreement(cortex, ~cortex, ref) == pytest.approx((3 / 4 + 1 / 2) / 2)
    assert script.agreement(cortex, ~cortex, np.where(ref == 2, 0, ref)) is None


def test_mri_planes_undo_the_correction_of_the_strips(script):
    """A voxel at a corrected place is looked up where the matrix, made for the stated places, has it."""
    vol = np.indices((40, 40, 40)).astype(np.float32)            # each voxel holds its own place
    m = [[1.0, 0, 0, 5.0], [0, 1.0, 0, 0.0], [0, 0, 1.0, 0.0]]   # x of the slab = x of the MRI + 5 um
    place = {"stains": {"NN": {"slab_from_mri_um": m}}, "page": {"by": "NN"}}
    meta = dict(stain="YO", tr=[2.0, 3.0, 10.0], spacing_um=[1.0, 1.0, 1.0], off_um=[[1.0, 2.0, -3.0]] * 6)
    z, y, x = (script.mri_planes((v, np.ones(3), np.zeros(3)), place, meta, (4, 6, 8), [1])[0] for v in vol)
    assert np.allclose(z, 2 + 1.5 - 1) and np.allclose(y[:, 0], 3 + np.arange(6) + 0.5 - 2)
    assert np.allclose(x[0], 10 + np.arange(8) + 0.5 + 3 - 5)
