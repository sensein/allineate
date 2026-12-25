"""The slab rules (hwseg.train.context) and the check against the MRI (scripts/slab_context.py), issue #80."""
import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest

from hwseg.train import context as X

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def script():
    spec = importlib.util.spec_from_file_location("slab_context", ROOT / "scripts" / "slab_context.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def synthetic_slab(cortex=5.0, white=6.0, blur_um=0.0, sp=160.0):
    """A thin slab (z, y, x) at ``sp`` um: background 2 everywhere (data present), a disc of tissue (radius 50 voxels) with a
    white-matter core (radius 30) in a ring of cortex 3.2 mm thick, a narrow sulcus cut into the ring from outside, and a hole
    in the white matter. ``blur_um``: blur in the plane, which darkens the rim of the tissue as in the real slabs."""
    from scipy.ndimage import gaussian_filter
    shape = (6, 140, 140)
    _, yy, xx = np.indices(shape)
    r = np.hypot(yy - 70, xx - 70)
    v = np.full(shape, 2.0, np.float32)
    v[r < 50] = cortex
    v[r < 30] = white
    v[:, 68:70, 100:125] = 2.0                                   # sulcus: 2 voxels (320 um) wide, open to the outside
    v[:, 60:64, 60:64] = 2.0
    if blur_um:
        v = gaussian_filter(v, (0, blur_um / sp, blur_um / sp))
    v += 0.02 * np.random.default_rng(0).standard_normal(shape).astype(np.float32)
    return v, np.array([sp, sp, sp])


def test_rules_on_a_slab_with_bright_white_matter():
    v, sp = synthetic_slab()
    labels, stats = X.context_maps(v, sp, "YO")
    assert stats["regions"] and stats["polarity"] == -1 and stats["pial_cortex_fraction"] > 0.9
    z = 3
    assert labels[z, 70, 30] == X.CORTEX and labels[z, 70, 70] == X.WM           # ring and core
    assert labels[z, 70, 5] == X.EXTERIOR
    assert labels[z, 68, 110] == X.ENCLOSED and labels[z, 61, 61] == X.ENCLOSED  # sulcus and hole
    # a stain without a gray/white rule, and a slab too small to hold anatomy, get no classes
    assert not X.context_maps(v, sp, "GFAP")[1]["regions"]
    small = X.context_maps(v, sp / 4, "YO")[1]
    assert not small["regions"] and "extent" in small["gate"]


def test_rules_on_a_sharp_slab_with_dark_white_matter():
    v, sp = synthetic_slab(cortex=6.0, white=5.0)
    labels, stats = X.context_maps(v, sp, "NN")
    assert stats["regions"] and stats["polarity"] == 1
    assert labels[3, 70, 30] == X.CORTEX and labels[3, 70, 70] == X.WM


@pytest.mark.xfail(strict=True, reason="known fault (#80): the blurred rim decides, as on MITU01 slab 164")
def test_rules_on_a_blurred_slab_with_dark_white_matter():
    """As MITU01 slab 164: white matter is a little darker than cortex, and the rim of the tissue is darker than both. Either
    the right answer or no answer would do; the rules call the rim cortex and the gates pass."""
    v, sp = synthetic_slab(cortex=6.0, white=5.8, blur_um=400.0)
    labels, stats = X.context_maps(v, sp, "NN")
    assert not stats["regions"] or (labels[3, 70, 30] == X.CORTEX and labels[3, 70, 70] == X.WM)


def test_context_level_takes_the_finest_level_that_fits():
    from hwseg.data import Level
    levels = [Level(str(i), (64 >> i, 1024 >> i, 1024 >> i), (2.5 * 2 ** i,) * 3) for i in range(6)]
    assert X.context_level(levels) == 3                          # 20 um: half of 40
    assert X.context_level(levels, max_voxels=20_000) == 4       # level 3 has 131,072 voxels, level 4 16,384
    assert X.context_level(levels, max_voxels=1) == 5


# ------------------------------------------------------------------------------------------- scripts/slab_context.py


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
