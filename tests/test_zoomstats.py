"""Zoom survey statistics (issue #9) on synthetic volumes with known answers. CPU only, a few seconds."""
import math

import numpy as np
import pytest
from scipy import ndimage as ndi

from hwseg import zoomstats as Z


def blobs(shape=(8, 128, 128), sigma=3.0, n=60, amp=2.0, noise=0.05, seed=0):
    rng = np.random.default_rng(seed)
    v = np.zeros(shape, np.float32)
    idx = (rng.integers(0, shape[0], n), rng.integers(8, shape[1] - 8, n), rng.integers(8, shape[2] - 8, n))
    v[idx] = 1.0
    v = ndi.gaussian_filter(v, (0.5, sigma, sigma)) * (2 * math.pi * sigma ** 2) * amp
    return (3.0 + v + noise * rng.standard_normal(shape)).astype(np.float32)


def test_noise_sigma_recovers_white_noise():
    rng = np.random.default_rng(1)
    v = 3.0 + 0.1 * rng.standard_normal((6, 96, 96)).astype(np.float32)
    assert Z.noise_sigma(v) == pytest.approx(0.1, rel=0.1)


def test_acf_length_tracks_smoothing_and_ignores_white_noise():
    rng = np.random.default_rng(2)
    base = ndi.gaussian_filter(rng.standard_normal((4, 128, 128)), (0, 4, 4)).astype(np.float32)
    base /= base.std()
    L, cens = Z.acf_length(base, 2)
    assert not cens and 4 < L < 12                      # Gaussian-smoothed field: 1/e at about 2 sigma
    noisy = base + 0.5 * rng.standard_normal(base.shape).astype(np.float32)
    Ln, _ = Z.acf_length(noisy, 2, noise=0.5)
    assert Ln == pytest.approx(L, rel=0.25)             # noise correction keeps the length
    Lw, _ = Z.acf_length(rng.standard_normal((4, 64, 64)), 2)
    assert Lw < 1.0


def test_blob_scale_and_count():
    v = blobs(sigma=4.0)
    e = Z.log_energy(v)
    s = Z.LOG_SIGMAS_VOX[int(np.argmax(e))]
    assert 4.0 <= s <= 8.0                               # Gaussian blobs of sigma b: energy peaks at sqrt(2) b
    st = Z.view_stats(v, (2.0, 2.0, 2.0))
    assert st["blob_sigma_vox"] == s
    assert st["blob_sigma_um"] == pytest.approx(2 * s)
    c, n = Z.blob_count(v, 4.0, Z.noise_sigma(v), v > 0)
    assert 60 <= c <= 60 * 4                             # 60 blobs, each seen in the 1-3 z planes it spans


def test_view_stats_scale_behaviour():
    """Downsampling by 2 (mean pooling, like the pyramid) halves feature sizes in voxels and keeps them in um."""
    v = blobs(shape=(8, 256, 256), sigma=6.0, n=200, noise=0.02)
    a = Z.view_stats(v, (2.0, 2.0, 2.0))
    d = v.reshape(4, 2, 128, 2, 128, 2).mean((1, 3, 5))
    b = Z.view_stats(d, (4.0, 4.0, 4.0))
    assert b["acf_x_vox"] == pytest.approx(a["acf_x_vox"] / 2, rel=0.3)
    assert b["acf_x_um"] == pytest.approx(a["acf_x_um"], rel=0.3)
    assert b["peak_excess"] <= a["peak_excess"] + 1e-6  # mean pooling cannot raise peaks
    for k in ("p50", "dyn_range", "noise", "snr", "aniso_zx", "spec_slope", "blobs2v_per_mm2"):
        assert np.isfinite(a[k]), k


def test_view_stats_handles_no_data_and_partial_coverage():
    assert Z.view_stats(np.zeros((4, 32, 32), np.float32), (1, 1, 1)) == {"coverage": 0.0}
    v = blobs(shape=(4, 64, 64))
    v[:, :, :20] = 0
    st = Z.view_stats(v, (1, 1, 1))
    assert st["coverage"] == pytest.approx(44 / 64)
    assert st["p1"] > 2.0                               # zeros are not data


def test_cluster_bootstrap_and_helpers():
    rng = np.random.default_rng(3)
    vals = np.concatenate([rng.normal(m, 0.1, 50) for m in (0, 1, 2, 3)])
    cl = np.repeat(list("abcd"), 50)
    b = Z.cluster_bootstrap(vals, cl, n_boot=300)
    assert b["n_clusters"] == 4 and b["lo"] < b["est"] < b["hi"]
    assert b["hi"] - b["lo"] > 0.5                      # cluster resampling sees between-cluster spread
    one = Z.cluster_bootstrap(vals[:50], cl[:50])
    assert one["n_clusters"] == 1 and math.isnan(one["lo"])
    assert Z.loglog_slope([1, 2, 4, 8], [3, 6, 12, 24]) == pytest.approx(1.0)
    assert Z.loglog_slope([1, 2, 4, 8], [5, 5, 5, 5]) == pytest.approx(0.0)
    sh = Z.variance_shares([0, 0, 1, 1, 5, 5, 6, 6], dict(a=list("aabbccdd")))
    assert sh["a"] == pytest.approx(1.0) and sh["residual"] == pytest.approx(0.0)
