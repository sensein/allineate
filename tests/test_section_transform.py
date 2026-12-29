"""Transforms between photo, slab and MRI (issue #234): conventions, round trips, no folding."""
import os

import numpy as np
import pytest

from allineate.section_transform import Field, Link, Sections

PATH = os.path.join(os.path.dirname(__file__), "..", "docs", "models", "runs", "alignment", "transforms.json")


@pytest.fixture(scope="module")
def sections():
    return Sections.load(PATH)


def _points(n=500, seed=0):
    return np.random.default_rng(seed).uniform([10, 10], [95, 60], (n, 2))


def test_field_is_bilinear_and_constant_outside():
    y, x = np.mgrid[0:6, 0:8] * 2.0
    f = Field(2.0, np.stack([0.1 * x, 0.05 * y], -1))
    p = np.array([[3.0, 5.0], [13.9, 9.9]])
    assert np.allclose(f(p), np.stack([0.1 * p[:, 0], 0.05 * p[:, 1]], 1))
    assert np.allclose(f([[100.0, -5.0]]), [[1.4, 0.0]], atol=1e-5)
    assert np.allclose(f.jacobian(), 1.1 * 1.05)


def test_convention_of_the_matrix():
    link = Link(np.array([[0.0, -1.0, 5.0], [0.0, 0.0, 7.0], [1.0, 0.0, 9.0]]))
    assert np.allclose(link.forward([2.0, 3.0]), [2.0, 7.0, 11.0])
    assert np.allclose(link.inverse([2.0, 7.0, 11.0]), [2.0, 3.0])
    assert abs(abs(link.off_plane([2.0, 10.0, 11.0])) - 3.0) < 1e-9


def test_round_trips(sections):
    p = _points()
    for k, link in {**{("mri", s): q for s, q in sections.mri.items()}, **{("slab", s): q for s, q in sections.slab.items()}}.items():
        assert np.abs(link.inverse(link.forward(p)) - p).max() < 1e-3, k
    for s in sections.slab:
        q = sections.slab[s].forward(p)
        r = sections.slab_to_mri(s, q)
        back, off = sections.mri_to_slab(s, r)
        assert np.abs(back - q).max() < 1e-3 and np.abs(off).max() < 1e-6
        m = sections.mri[s].matrix
        n = np.cross(m[:, 0], m[:, 1])
        assert np.allclose(sections.mri_to_slab(s, r + 2.5 * n / np.linalg.norm(n))[1], 2.5)


def test_no_folding_and_plausible_scale(sections):
    for q in [*sections.mri.values(), *sections.slab.values()]:
        s = np.linalg.svd(q.matrix[:, :2], compute_uv=False)
        assert 0.85 < s.min() and s.max() < 1.2
        if q.field is not None:
            assert q.field.jacobian().min() > 0.3


def test_sections_follow_the_order_of_their_numbers(sections):
    """Cutting planes are nearly parallel, and sections lie about 0.95 mm apart per sample number, front to back."""
    s = sorted(sections.mri, key=int)
    m = [sections.mri[k].matrix for k in s]
    n = np.array([np.cross(a[:, 0], a[:, 1]) for a in m])
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    mean = np.median(n, 0) / np.linalg.norm(np.median(n, 0))
    assert np.degrees(np.arccos(np.clip(n @ mean, -1, 1))).max() < 8
    pos = np.array([a @ [55, 36, 1] for a in m]) @ mean
    k = np.array([int(q) for q in s])
    slope = np.polyfit(k, pos, 1)[0]
    assert abs(abs(slope) - 0.953) < 0.02


# Photo pixel (3900, 2900), near the far corner, in the MRI: from the full-resolution fields, not through this module.
FAR = {"37": [-29.95, 94.10, 11.48], "60": [-38.95, 72.30, 25.02], "73": [-46.48, 62.49, 29.38],
       "99": [-57.68, 35.85, 37.38], "128": [-55.65, 6.21, 35.08]}

# Points read by eye on the slab and on the MRI: sample, strip, level-0 voxel (x, y) of the strip, scanner R, A, S in mm.
READ = [("60", "10", 15448, 1607, [-9.9, 57.9, -16.9]),         # callosal notch
        ("99", "6", 31675, 1465, [15.0, 19.8, -16.1]),          # junction of sulci
        ("128", "3", 26169, 1516, [6.7, -7.9, -8.8]),           # tip of the ventricle
        ("37", "4", 13159, 1576, [2.5, 81.1, -20.0]),           # lower tip of a buried sulcus
        ("73", "3", 43066, 1779, [0.8, 28.8, -61.6])]           # end of a temporal sulcus


@pytest.mark.parametrize("sample", sorted(FAR, key=int))
def test_photo_pixel_far_from_the_origin(sections, sample):
    ras = sections.mri[sample].forward(sections.photo_mm(sample, [3900, 2900]))
    assert np.linalg.norm(ras - FAR[sample]) < 0.12


@pytest.mark.parametrize("sample,strip,i,j,ras", READ)
def test_slab_voxel_to_mri_from_the_file_alone(sections, sample, strip, i, j, ras):
    slab = sections.record["sections"][sample]["slab"]
    t = next(q["translation_um"] for q in slab["strips"] if q["chunk"] == strip)
    v = np.array(slab["voxel_um"])
    got = sections.slab_to_mri(sample, sections.slab_mm(sample, [i, j], t, v))
    assert np.linalg.norm(got - ras) < (1.3 if sample == "73" else 0.7)
    coarse = sections.slab_mm(sample, [(i + 0.5) / 32 - 0.5, (j + 0.5) / 32 - 0.5], t, 32 * v)     # the same place at level 5
    assert np.allclose(coarse, sections.slab_mm(sample, [i, j], t, v))


def test_inverse_that_cannot_settle_is_an_error():
    x = np.arange(12) * 2.0
    u = np.zeros((12, 12, 2))
    u[..., 0] = 3.0 * np.sin(x)[None]
    with pytest.raises(ValueError, match="settle"):
        Link(np.array([[1.0, 0, 0], [0, 1.0, 0]]), Field(2.0, u)).inverse(np.array([[9.3, 5.0], [12.1, 7.0]]))


def test_held_out_samples_are_absent_and_the_record_is_complete(sections):
    assert not {"155", "156", "157"} & set(sections.record["sections"])
    assert len(sections.record["derived_from"]) == 2 and sections.record["sections"]["6"]["doubtful"]
    for s, q in sections.record["sections"].items():
        assert q["mri"]["score"] > 0.4, s
        if "slab" in q:
            assert {"origin_um", "voxel_um", "run", "strips", "stain", "session"} <= set(q["slab"])
            assert all(t["asset"] for t in q["slab"]["strips"])
