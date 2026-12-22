"""Transforms between photo, slab and MRI (issue #234): conventions, round trips, no folding."""
import os

import numpy as np
import pytest

from hwseg.section_transform import Field, Link, Sections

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
        assert np.abs(sections.mri_to_slab(s, r) - q).max() < 1e-3
        assert np.abs(sections.mri[s].off_plane(r)).max() < 1e-6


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
