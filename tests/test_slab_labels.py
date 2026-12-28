"""scripts/scenes/labels.py, bend.py and even.py on made-up images: the way into the MRI, the map of missing tissue, the field. FireANTs is not needed."""
import json
import sys
from pathlib import Path

import numpy as np
import pytest
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parents[1]
SHARED = ("lib", "strips", "pieces", "labels", "bend", "even")


@pytest.fixture
def S(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "scripts/scenes"))
    for m in SHARED:
        monkeypatch.delitem(sys.modules, m, raising=False)
    s = json.loads((ROOT / "settings/000108.json").read_text())
    s["slab_pieces"]["needs"] = []
    (tmp_path / "settings.json").write_text(json.dumps(s))
    import labels
    labels.use(tmp_path / "settings.json")
    yield labels
    for m in SHARED:
        sys.modules.pop(m, None)


def test_a_slab_is_one_section_of_the_mri(S):
    s = S.Slab.__new__(S.Slab)
    s.M = np.array([[1., 0, 0, 5000], [0, 0, -1, 2000], [0, 1, 0, 300]])       # slab x, y, z -> MRI x, z, -y
    s.n, s.p = np.array([0, 1., 0]), np.array([0, 1500., 0])
    x, y = np.array([0., 4000]), np.array([1000., 2000])
    first, second = (s.to_mri(x, y, np.full(2, r)) for r in (0., 1.))
    assert np.allclose(first - second, [0, S.ST.SPACING, 0]) and np.allclose((first + second) / 2, [[5000, 1500, 1300], [9000, 1500, 2300]])
    assert np.allclose(s.from_plane((first + second) / 2), [x, y])


def test_the_largest_label_wins_and_outside_is_none(S):
    V = np.zeros((6, 6, 6), np.uint8)
    V[:, :, 3:] = 2
    i = np.array([[[3, 3, 2.4], [3, 3, 2.6], [3, 3, 4], [3, 3, 9]]])
    assert S.linear(V, i)[0].tolist() == [0, 2, 2, 0]
    assert S.coarser(np.array([[[1, 1], [2, 2]], [[2, 0], [0, 2]]], np.uint8)).ravel().tolist() == [2]


def test_missing_tissue_is_told_from_moved_edges(S):
    import bend
    B = np.zeros((300, 300), bool)
    B[50:250, 50:250] = True                                                      # 20 x 20 mm in the MRI
    T = np.roll(B, 8, 1)                                                          # the slab lies 0.8 mm to the side
    T[50:120, 50:130] = False                                                     # and a corner is gone
    seen = np.ones(B.shape, bool)
    K, rows = bend.missing_map(T, B, seen)
    assert K[70, 80] == 2 and K[150, 52] == 4 and K[150, 254] == 4 and K[150, 150] == 1
    assert [r["kind"] for r in rows] == [bend.KINDS[2]]
    assert not bend.weights(K, seen, .5)[70, 80] and bend.weights(K, seen, .5)[150, 150]


def test_the_area_change_of_a_known_bend(S):
    import bend
    y, x = np.indices((80, 80)) * bend.PX
    assert np.allclose(bend.area(np.stack([.1 * x, -.2 * y], -1)), 1.1 * .8)
    u = np.zeros((80, 80, 2)) + [.5, 0]                                            # 0.5 mm: a point shows what lies 5 pixels to the right
    assert bend.move(x, u)[40, 20] == pytest.approx(2.5)


def test_uneven_light_is_found_and_gray_against_white_is_kept(S):
    import even
    g = np.random.default_rng(0)
    z, y, x = np.indices((60, 60, 60))
    m = (z - 30) ** 2 + (y - 30) ** 2 + (x - 30) ** 2 < 26 ** 2
    gray = ndi.gaussian_filter(g.normal(size=m.shape), 2) > 0
    true = np.exp((x - 30) / 60)
    F = np.where(m, true * np.where(gray, 60., 40.) + g.normal(size=m.shape), 0).astype(np.float32)
    b = even.two_classes(F, m, 6.0, np.maximum(even.spread(F, m.astype(float), 12), 1e-3), 18, 1.0)
    f, inner = F / b, ndi.binary_erosion(m, iterations=3)
    r = (b / true)[inner]
    assert np.std(r) / np.mean(r) < .05 and np.std(true[inner]) / np.mean(true[inner]) > .15
    assert np.median(f[inner & gray]) / np.median(f[inner & ~gray]) == pytest.approx(1.5, abs=.08)


def test_the_text_about_held_out_labels_goes_into_every_file(S):
    src = {k: {q: "" for q in ("dandiset", "version", "path", "asset", "modified", "sha256", "license")} | dict(ids_without_a_name_left_out={}) for k in S.SETS} | dict(colors=dict.fromkeys("123", "#000000"))
    for k in S.SETS:
        r = S.about(k, src)
        assert "do not train or tune with these labels" in r["held_out"] and r["checked_by_person"] is False and "not checked by a person" in r["Description"]


def test_reports_and_pictures_say_held_out_and_the_table_is_a_table(S, tmp_path, monkeypatch):
    import types
    e = np.zeros((40, 40, 3))
    fit = dict(median_mm=.5, p90_mm=1., within_1_mm=.9, labels_moved_8_mm=dict(median_mm=2.))
    for k, v in dict(mri_at=lambda *q: e[..., 0], used=lambda s: [], agreement=lambda *q: {"NN": fit}, picture=lambda *q: None).items():
        monkeypatch.setattr(S, k, v)
    a = types.SimpleNamespace(work=tmp_path)
    slab = types.SimpleNamespace(key=("1", "s1"), from_plane=lambda q: (q[..., 0], q[..., 1]), imaged=lambda x, y: np.ones(x.shape, bool))
    B = types.SimpleNamespace(e0=e, at=lambda q: (np.zeros_like(q),), T=np.ones((40, 40), bool), sure=np.ones((40, 40)))
    assert S.report_slab(a, slab, B, lambda q: np.ones(q.shape[:2], int))["held_out"] == S.CFG["held_out"]
    S.report(a)
    lines = (tmp_path / "report/table.md").read_text().splitlines()
    assert lines[0] == S.CFG["held_out"] and lines[2].startswith("| Slab |") and lines[3].startswith("|---") and lines[4].startswith("| 1 | NN | 0.5 mm |")
    assert S.CFG["held_out"] in S.footer() and "White Matter" in S.footer()


@pytest.mark.parametrize("listed", [False, True])
def test_strips_with_missing_images_are_named_only_when_asked(S, tmp_path, monkeypatch, listed):
    import types
    import zarr
    key, M = ("1", "s1"), np.eye(3, 4)
    for d in ("warps", "cache", "stamps", "labels"):
        (tmp_path / d).mkdir()
    (tmp_path / "warps/1_s1_facts.json").write_text(json.dumps(dict(matrix=M.tolist(), mm2={}, regions=[])))
    for k in S.SETS:
        np.save(tmp_path / f"cache/{k}_grid.npy", np.ones((2, 2, 2), np.uint8))
    X = np.zeros((4, 4))
    slab = types.SimpleNamespace(key=key, M=M, to_mri=lambda x, y, r: np.zeros((*np.shape(x), 3)), missing=lambda *q: {"NN": dict(strips_with_missing_images=[77])})
    bent = types.SimpleNamespace(at=lambda e: (np.zeros(3), np.ones((4, 4), bool), np.ones((4, 4), int)))
    for k, v in dict(slab_files=lambda *q: {}, Slab=lambda *q: slab, Bend=lambda *q: bent, program=lambda a: dict(files={}), save_bend=lambda *q: "bend", way=lambda *q: {}, linear=lambda V, i: np.ones(i.shape[:-1], np.uint8),
                     grid=lambda s: (np.zeros(3), X, X, np.zeros(2), np.zeros((2, 4, 4)), np.ones((2, 4, 4), bool)), report_slab=lambda *q: {}, fit_of=lambda r: {}).items():
        monkeypatch.setattr(S, k, v)
    src = {k: {q: "" for q in ("dandiset", "version", "path", "asset", "modified", "sha256", "license")} | dict(ids_without_a_name_left_out={}) for k in S.SETS} | dict(colors=dict.fromkeys("123", "#000000"))
    a = types.SimpleNamespace(work=tmp_path, out=tmp_path / "labels", force=False, list_missing_images=listed)
    S.slabs(a, src, {}, [key])
    f = tmp_path / "labels" / (S.slab_name(key, "wholehemi") + ".json")
    for d in (json.loads(f.read_text()), dict(zarr.open_group(f.with_suffix(".ome.zarr"), mode="r").attrs["allineate"])):
        assert ("77" in json.dumps(d["missing"]["images_by_stain"])) is listed and "do not train" in d["held_out"]
    a.force, facts = True, tmp_path / "warps/1_s1_facts.json"
    for N, made in ((M + 2e-6, True), (M + [0, 0, 0, 50.], False)):                  # last digits of another processor; the slab moved by 50 um after its bend was made
        f.unlink(missing_ok=True)
        slab.M = N
        S.slabs(a, src, {}, [key])
        assert f.exists() is made
    slab.M = M
    facts.write_text(json.dumps(dict(mm2={}, regions=[])))                          # a bend that does not say for which place
    S.slabs(a, src, {}, [key])
    assert not f.exists()
