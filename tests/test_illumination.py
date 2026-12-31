"""Illumination fields of a stitched slab (issue #233) on a synthetic slab with known tissue, gains and faces."""
import copy
import json

import numpy as np
import pytest
from scipy import ndimage as ndi

from allineate import illumination as IL

SP = (82.0, 116.0, 82.0)
B0 = 12.0


def phantom(n=6, ny=64, step=57, nx=420, nz=40, seed=0, extra=None, bent=True):
    """Strips of a slab: cortex-like bands, vessels and noise; known row profile, depth profile and strip factors."""
    rng = np.random.default_rng(seed)
    H = step * (n - 1) + ny
    y, x = np.meshgrid(np.arange(H), np.arange(nx), indexing="ij")
    r = np.hypot((y - H / 2) / (H * 0.47), (x - nx / 2) / (nx * 0.47))
    wob = r + 0.05 * np.sin(np.arctan2(y - H / 2, x - nx / 2) * 9)
    T = np.where(wob < 0.72, 300.0, np.where(wob < 0.86, 420.0, 360.0)) * np.exp(0.15 * np.sin(x / 90.0))
    T[(rng.random(T.shape) < 0.004)] *= 3
    if extra is not None:
        T = T * np.exp(extra(y, x))
    top = 10.0 + (4.0 * x / nx + 2.0 * np.sin(y / 120.0) if bent else 0.0)
    thick = 12.5
    k = np.arange(ny)
    p = 0.25 * (k / ny - 0.5) + 0.2 * (k / ny - 0.5) ** 2 + 0.05 * np.sin(k * 1.3) + 0.06 * np.exp(-(k - 20.0) ** 2 / 4)
    p -= p.mean()
    a = rng.normal(0, 0.02, n)
    z = np.arange(nz)[:, None, None]
    f = (z + 0.5 - top) / thick
    cover = np.clip(np.minimum(z + 1, top + thick) - np.maximum(z, top), 0, 1)
    d = 0.8 * (np.clip(f, 0, 1) - 0.5)
    slab = np.where(wob < 1, T, 0.0)[None] * np.exp(d) * cover
    strips = []
    for i in range(n):
        s = slab[:, i * step:i * step + ny] * np.exp(a[i] + p)[None, :, None] + B0
        s = np.clip(np.rint(s + rng.normal(0, 1, s.shape) * np.sqrt(np.maximum(s, 1)) * 0.3), 1, None)
        strips.append(IL.Strip(s.astype(np.uint16), (0.0, i * step * SP[1], 0.0)))
    truth = np.where(wob < 1, T, 0.0)
    return strips, dict(p=p, a=a, truth=truth, inside=wob < 0.93)


@pytest.fixture(scope="module")
def fitted():
    strips, t = phantom()
    return strips, t, IL.estimate(strips, SP)


def _center(fld, strips, corrected=True):
    v = [fld.apply(i, s.vol, SP) if corrected else s.vol.astype(np.float32) for i, s in enumerate(strips)]
    return IL.sheet(IL.stitch(v, [s.origin_um for s in strips], SP), fld, SP)


def test_recovers_the_known_profile_and_faces(fitted):
    strips, t, fld = fitted
    assert abs(fld.background - B0) < 2
    assert np.abs((fld.rows - t["p"])[1:-1]).max() < 0.03
    a = fld.strip_log - fld.strip_log.mean() - (t["a"] - t["a"].mean())
    assert np.abs(a).max() < 0.03
    assert abs(fld.record["thickness_um"] / (12.5 * SP[0]) - 1) < 0.1
    d = fld.depth[2:10]
    assert abs((d[-1] - d[0]) - 0.8 * 7 / 12) < 0.08


def test_corrected_center_matches_the_tissue(fitted):
    strips, t, fld = fitted
    m = t["inside"]
    ref = np.log(t["truth"][m])
    err = {}
    for c in (False, True):
        e = np.log(np.maximum(_center(fld, strips, c)[m] - fld.background, 1)) - ref
        err[c] = np.std(e - np.median(e))
    assert err[True] < 0.45 * err[False]


def test_real_differences_survive():
    slope = lambda y, x: 0.3 * (y / y.max() - 0.5)
    s0, t = phantom()
    s1, _ = phantom(extra=slope)
    f0, f1 = IL.estimate(s0, SP), IL.estimate(s1, SP)
    m = t["inside"]
    d = np.log((_center(f1, s1)[m] - f1.background) / (_center(f0, s0)[m] - f0.background))
    y = np.arange(m.shape[0])[:, None] / (m.shape[0] - 1) * np.ones(m.shape[1])
    j = 0.3 * y[m]
    assert np.polyfit(j, d, 1)[0] > 0.9


def test_fields_reproduce_apply_and_leave_background(fitted):
    strips, _, fld = fitted
    v = strips[2].vol.copy()
    v[5, 10, :7] = 0
    m, a = fld.fields(2, SP, [(0, n) for n in v.shape])
    out = fld.apply(2, v, SP)
    assert np.allclose(np.where(v > 0, m * v + a, 0), out, atol=1e-3)
    assert (out[5, 10, :7] == 0).all()                                      # no data stays no data
    assert np.allclose(m * fld.background + a, fld.background, atol=1e-3)     # counts without light do not change


def test_same_field_at_another_level(fitted):
    """Correcting a finer level and averaging it gives the corrected coarse level."""
    strips, _, fld = fitted
    v = strips[3].vol[:, :, 100:140].astype(np.float32)
    fine = v.repeat(2, 0).repeat(2, 1).repeat(2, 2)
    o = fld.apply(3, fine, [s / 2 for s in SP], (0, 0, 200))
    o = o.reshape(v.shape[0], 2, v.shape[1], 2, v.shape[2], 2).mean((1, 3, 5))
    c = fld.apply(3, v, SP, (0, 0, 100))
    ok = v > 60
    assert np.median(np.abs(np.log(o[ok] / c[ok]))) < 0.01


def test_refine_rows_adds_fine_lines():
    strips, t = phantom()
    fld = IL.estimate(strips, SP)
    rng = np.random.default_rng(1)
    k = np.arange(256)
    line = 0.08 * np.sin(k * 2 * np.pi / 3.0)
    crops = [400 * np.exp(np.repeat(t["p"], 4) + line)[None, :, None] * np.exp(rng.normal(0, 0.05, (4, 256, 200))) + B0
             for _ in range(3)]
    IL.refine_rows(fld, crops, [s / 4 for s in SP])
    assert np.allclose(fld.rows_fine.reshape(-1, 4).mean(1), fld.rows, atol=1e-6)
    r = fld.rows_fine - np.interp((k + 0.5) / 4 - 0.5, np.arange(64), fld.rows)
    assert np.corrcoef(r[8:-8], line[8:-8])[0, 1] > 0.85


def test_json_round_trip_and_determinism(fitted):
    strips, _, fld = fitted
    g = IL.IlluminationField.from_json(fld.to_json())
    a, b = (f.apply(1, strips[1].vol, SP) for f in (fld, g))
    assert np.abs(a - b).max() < 0.05 * 5
    assert IL.estimate(strips, SP).to_json() == fld.to_json()


def test_rejects_strips_of_different_width():
    strips, _ = phantom(n=2)
    strips[1].vol = strips[1].vol[:, :-1]
    with pytest.raises(ValueError):
        IL.estimate(strips, SP)


def test_a_strip_without_tissue_does_not_disturb_the_rest(fitted):
    """Slab 60 of MITU01: the last strip holds only a piece of the holder, far brighter than the tissue beside it."""
    strips, t, ref = fitted
    last = IL.Strip(np.full_like(strips[0].vol, 13), (0.0, 6 * 57 * SP[1], 0.0))
    last.vol[12:24, :, 180:215] = 4000
    fld = IL.estimate(strips + [last], SP)
    assert np.abs(fld.rows - ref.rows).max() < 0.02
    assert np.abs(fld.strip_log[:6]).max() < 0.08


def test_strip_positions_in_voxels_are_repaired():
    vox = (2.444, 3.456, 2.444)
    o, note = IL.check_origins([(0, 0, 0), (0, 1843.2, 0), (0, 3686.4, 0)], vox, 2048)
    assert note == "voxels" and abs(o[1, 1] / (2048 * 3.456) - 0.9) < 1e-6
    good = [(0, 0, 0), (0, 6370.0, 0)]
    assert IL.check_origins(good, vox, 2048)[1] == "as stored"
    assert IL.check_origins([(0, 0, 0), (0, 3.0, 0)], vox, 2048)[1] == "implausible"


def test_no_slab_is_an_error():
    with pytest.raises(ValueError):
        IL.estimate([IL.Strip(np.full((20, 32, 200), 10, np.uint16), (0, 0, 0))], SP)


def test_repeated_strips_are_dropped():
    y = [0, 6650, 13300, 18433, 19950, 26600]                                # sample 109 LEC: a dark extra strip
    assert IL.drop_repeats([(0, v, 0) for v in y], 7424) == [0, 1, 2, 4, 5]
    assert IL.drop_repeats([(0, v, 0) for v in y[:3]], 7424) == [0, 1, 2]
    assert len(IL.drop_repeats([(0, v, 0) for v in (0, 6650, 6660, 13300)], 7424)) == 3
    extra = [0, 6308, 12666, 19030, 20275, 20600, 25402, 31752]             # sample 76 LEC: three on one place
    assert IL.drop_repeats([(0, v, 0) for v in extra], 7424) == [0, 1, 2, 3, 6, 7]


def test_a_much_brighter_strip_is_brought_down():
    """Sample 11 YO: one strip has more than twice the counts of the others."""
    strips, _ = phantom()
    strips[0].vol = (B0 + (strips[0].vol - B0) * 2.3).clip(1).astype(np.uint16)
    fld = IL.estimate(strips, SP)
    assert abs(fld.strip_log[0] - np.median(fld.strip_log[1:]) - np.log(2.3)) < 0.08


def test_absent_chunks_are_not_dark_tissue(fitted):
    strips, _, ref = fitted
    holed = [IL.Strip(s.vol.copy(), s.origin_um) for s in strips]
    holed[2].vol[:, :, 128:256] = 0
    fld = IL.estimate(holed, SP)
    assert np.abs(fld.rows - ref.rows).max() < 0.02 and np.abs(fld.strip_log - ref.strip_log).max() < 0.02


def test_an_acquisition_without_signal_is_an_error():
    """Samples 65 and 88, NN: a few counts of tissue above the background."""
    strips, _ = phantom()
    for s in strips:
        s.vol = np.maximum(np.rint((s.vol - B0) / 50.0 + 2), 1).astype(np.uint16)
    with pytest.raises(ValueError, match="signal"):
        IL.estimate(strips, SP)


U01 = (0.337, 0.476, 0.337)                                                   # voxel of sub-U01hm15x
TWO = [(24, 2639, 0), (652, 2647, 0), (15, 1759, 0), (644, 1759, 0), (0, 890, 0), (646, 878, 0), (12, 13, 0), (656, 0, 0)]


def test_layers_and_reversed_nominal_order():
    assert IL.check_origins(TWO, U01, 2048)[1] == "as stored"
    layers = IL.split_layers(TWO, 2048 * 0.476, 2048 * 0.337)
    assert sorted(map(sorted, layers)) == [[0, 2, 4, 6], [1, 3, 5, 7]]
    assert all(IL.drop_repeats(np.array(TWO)[q], 2048 * 0.476) == list(range(4)) for q in layers)
    odd = [(621, 2642, 0), (0, 1764, 0), (621, 1764, 0), (9, 866, 0), (598, 902, 0), (14, 0, 0), (602, 15, 0)]
    assert sorted(map(len, IL.split_layers(odd, 975, 690))) == [3, 4]          # mEhmAD032x15R4 PV: one strip missing
    nominal = [(z, y, 0) for y in (0, 1844.5, 3689.1) for z in (0, 1843.8)]
    o, note = IL.check_origins(nominal, U01, 2048, nominal_reversed=True)
    assert note == "voxels, reversed" and o[0, 1] > o[2, 1] > o[4, 1] == 0
    assert abs(o[1, 0] - 621.4) < 0.2 and abs(o[2, 1] - 878.0) < 0.2


@pytest.mark.parametrize("lost", [(), (1,), (2,), (1, 2), (0,), (3,)])
def test_missing_strips_do_not_change_the_reading_of_positions(lost):
    good = [(6, 0, 0), (8, 878.2, 0), (0, 1761.5, 0), (7, 2646.6, 0)]          # mEhm11206x15R5 MBP
    o = [q for i, q in enumerate(good) if i not in lost]
    p, note = IL.check_origins(o, U01, 2048, nominal_reversed=True)
    assert "voxels" not in note and np.allclose(p, o)
    nominal = [(0, 1843.2 * i, 0) for i in range(4) if i not in lost]
    if lost != (1, 2):                                                     # two strips three steps apart: cannot be told
        assert IL.check_origins(nominal, (2.444, 3.456, 2.444), 2048)[1] == "voxels"


def test_missing_voxel_size_is_an_error():
    with pytest.raises(ValueError, match="voxel size"):
        IL.check_origins([(0, 0, 0), (0, 6660, 0)], (1.0, 1.0, 1.0), 2048)


def test_wrong_z_positions_are_repaired_and_the_result_enters_the_estimate(fitted):
    strips, _, ref = fitted
    for z in ([240000.0, 240000.0, 0.0, 240000.0, 240000.0, 240000.0],            # sample 120 YO
              [294060.0, 112037.0, 293987.0, 293950.0, 112037.0, 293877.0],       # sample 56 LEC
              [340000.0, 340000.0, 340000.0, 340000.0, 34000.0, 340000.0]):       # sample 170 NN
        o = np.array([s.origin_um for s in strips])
        o[:, 0] = z
        fixed, changed = IL.repair_z(o)
        assert changed and np.abs(np.diff(fixed[:, 0])).max() < 200
        assert len(IL.split_layers(fixed, 7424, 5251)) == 1
        ids = IL.drop_repeats(fixed, 7424)
        assert ids == list(range(6))
        with pytest.raises(ValueError, match="z positions"):
            IL.estimate([IL.Strip(strips[i].vol, tuple(o[i])) for i in ids], SP)
        if np.ptp(fixed[:, 0]) == 0:
            assert np.allclose(IL.estimate([IL.Strip(strips[i].vol, tuple(fixed[i])) for i in ids], SP).rows, ref.rows)
    assert IL.repair_z([(0, 0, 0), (70, 6650, 0), (140, 13300, 0)])[1] == []


def _textured(seed=3):
    """The phantom with coarse texture, so that displaced tissue looks different."""
    rng = np.random.default_rng(seed)
    from scipy import ndimage as ndi
    g = ndi.gaussian_filter(rng.normal(size=(400, 420)), 3)
    g = 0.5 * g / g.std()
    return phantom(extra=lambda y, x: g[y, x])


def test_strips_out_of_order_or_misplaced_are_errors():
    strips, t = _textured()
    ref = IL.estimate(strips, SP)
    assert not ref.record["warnings"]
    with pytest.raises(ValueError, match="sorted"):
        IL.estimate(strips[::-1], SP)
    bad = [IL.Strip(np.roll(s.vol, 60 * (i % 2), axis=2), s.origin_um) for i, s in enumerate(strips)]
    with pytest.raises(ValueError, match="same tissue"):
        IL.estimate(bad, SP)


def test_one_misplaced_strip_gives_no_false_factor():
    strips, _ = _textured()
    one = [IL.Strip(np.roll(s.vol, 60, axis=2) if i == 5 else s.vol, s.origin_um) for i, s in enumerate(strips)]
    fld = IL.estimate(one, SP)
    assert fld.record["misaligned_seams"] == [4] and "5-6" in fld.record["warnings"][0]
    ref = IL.estimate(strips, SP)
    assert abs(fld.strip_log[5]) < 0.1 and np.abs(fld.rows - ref.rows)[1:-1].max() < 0.03


def test_a_box_of_one_row_gets_the_same_field(fitted):
    strips, t, _ = fitted
    fld = IL.estimate(strips, SP)
    k = np.arange(256)
    crop = 400 * np.exp(np.repeat(t["p"], 4) + 0.1 * np.sin(k * 2.1))[None, :, None] * np.ones((4, 256, 200)) + B0
    IL.refine_rows(fld, [crop, crop], [s / 4 for s in SP])
    for f in (1, 2, 4):
        sp = [s / f for s in SP]
        whole = fld.fields(1, sp, ((0, 2), (0, 64 * f), (50, 53)))[0]
        rows = np.concatenate([fld.fields(1, sp, ((0, 2), (y, y + 1), (50, 53)))[0] for y in range(64 * f)], 1)
        assert np.allclose(whole, rows, rtol=1e-5)


def test_pack_gives_the_same_field_back():
    """The web app's files (pack) hold the field: same gains to a fraction of a percent, and 16-bit counts keep no data."""
    y, x = np.mgrid[0:120, 0:200]
    top, thick = 300 + 1.5 * y + 0.4 * x, 1500 + 60 * np.sin(x / 40)
    rng = np.random.default_rng(0)
    f = IL.IlluminationField((82.0, 116.0, 82.0), (100.0, 0.0, 0.0), 64 * 116.0, 12.0, [(100.0, 0.0, 0.0), (160.0, 6496.0, 0.0)],
                             np.array([0.1, -0.1]), rng.normal(0, 0.1, 64), rng.normal(0, 0.05, 64), np.linspace(-0.4, 0.3, 12),
                             top, top + thick, np.ones(top.shape, bool), None, 0.02)
    f.rows_fine = np.repeat(f.rows, 8)
    g = IL.IlluminationField.unpack(json.loads(json.dumps(f.pack())), f.strip_origin_um)
    for sp in ((82.0, 116.0, 82.0), (10.25, 14.5, 10.25)):
        box = ((10, 20), (3, 40), (30, 90))
        for i in (0, 1):
            assert np.allclose(f.fields(i, sp, box)[0], g.fields(i, sp, box)[0], rtol=5e-3)
    assert IL.counts16([0.0, 0.5, 0.2, 7.5, 7.4, 1e6]).tolist() == [0, 1, 1, 8, 7, 65535]


def test_a_fit_without_any_overlap_is_refused(fitted):
    """MITU01h3 8 LEC: without an overlap the correction put strips into an image that had none."""
    strips, _, _ = fitted
    apart = [IL.Strip(s.vol, (0.0, i * 70 * SP[1], 0.0)) for i, s in enumerate(strips)]        # a gap of 6 rows
    with pytest.raises(ValueError, match="no overlap"):
        IL.estimate(apart, SP)
    assert IL.estimate(strips[2:3], SP).record["seams_used"] == []               # one strip has no overlap to miss


def test_bright_places_made_by_the_correction_are_found(fitted):
    """MITU01 64 LEC: a wrong face takes the depth gain from the wrong place."""
    strips, _, fld = fitted
    assert fld.record["created_share"] == 0 and fld.record["warnings"] == []
    f = copy.deepcopy(fld)
    f.depth = np.linspace(1.5, -1.5, len(f.depth))
    f.top_um[:, :60] -= 0.45 * fld.record["thickness_um"]
    f.bottom_um[:, :60] -= 0.45 * fld.record["thickness_um"]
    created, unsure, _, spread = IL._created(f, strips)
    assert created > IL.MAX_CREATED and unsure >= created and spread > np.log(2)
    f.depth = -f.depth                                                         # the same place now turns dark
    assert IL._created(f, strips)[2] > IL.MAX_DARKER and fld.record["darker_share"] == 0


def test_specks_do_not_move_the_faces():
    m = np.zeros((40, 60), bool)
    m[5:30, 5:40] = True
    m[35:37, 50:52] = True
    assert (IL._large(m, 20) == (m & (np.arange(60) < 45))).all() and IL._large(m, 1e6).sum() == 25 * 35


def test_correct_keeps_data_above_zero(fitted):
    strips, _, fld = fitted
    v = strips[2].vol.copy()
    v[:, :, :50] = 1                                                          # darker than the background
    v[3, 4, 5] = 0
    m, a = fld.fields(2, SP, [(0, n) for n in v.shape])
    assert (m * v + a)[v > 0].min() <= 0                                      # what a caller would get without it
    out = IL.correct(v, m, a)
    assert out[v > 0].min() == IL.MIN_COUNT and out[3, 4, 5] == 0 and out.dtype == np.float32
    assert np.array_equal(out, fld.apply(2, v, SP))


def test_rows_of_one_strip_are_corrected_and_layers_are_kept(fitted):
    """A line in the rows of one strip only goes; a layer of the tissue that is a little tilted, or ends, stays; strips without a line get nothing."""
    strips, _, fld = fitted
    fld = copy.deepcopy(fld)
    k = np.arange(64)
    line = 0.08 * np.exp(-((k - 30.0) ** 2) / 2)
    fine = line - ndi.gaussian_filter1d(line, 460.0 / SP[1], mode="nearest")  # a slope over more than a millimeter is not taken for a line
    put = lambda i, g: [
        np.where(s.vol > 0, np.clip(np.rint((s.vol - B0) * np.exp(g) + B0), 1, None), 0) if j == i else s.vol for j, s in enumerate(strips)
    ]
    plain = IL.strip_rows(fld, put(2, 0.0), SP)
    assert np.abs(plain[:, 4:-4]).max() < 0.02
    with_line = IL.strip_rows(fld, put(2, line[None, :, None]), SP)
    assert np.corrcoef((with_line - plain)[2, 4:-4], fine[4:-4])[0, 1] > 0.95
    assert 0.8 < (with_line - plain)[2, 30] / fine[30] < 1.2
    assert np.array_equal(with_line[3], plain[3])
    again = IL.IlluminationField.unpack(fld.pack(), fld.strip_origin_um)
    assert np.abs(again.strip_rows - with_line).max() < 1e-4
    x = np.arange(strips[0].vol.shape[2])
    y = 30 + (x - x.mean()) * np.tan(np.radians(5)) * SP[2] / SP[1]
    layer = 0.1 * (np.abs(k[:, None] - y[None]) < 1.5)
    assert np.abs((IL.strip_rows(fld, put(2, layer[None]), SP) - plain)[2, 4:-4]).max() < 0.02
