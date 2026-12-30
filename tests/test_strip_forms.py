"""Strips of DANDI:000108 in both forms (issue #242): OME-Zarr 0.4 in Zarr v2, and 0.6 in Zarr v3 with shards and the corrected place in the file.
The same slab from old, new, and mixed strips is the same slab for every reader."""
import functools
import http.server
import importlib.util
import json
import sys
import threading
import urllib.request
from pathlib import Path

import numpy as np
import pytest

from allineate import strip_meta
from allineate.data import StreamedSlab, StreamedZarr
from allineate.places import StripPlaces

ROOT = Path(__file__).resolve().parents[1]
SP, HEIGHT, LEVELS = np.array([2.5, 3.6, 2.5]), 3.4, 3
STATED = [np.array([1000.0, 500 + i * 100 * 3.6, 200.0]) for i in range(3)]
SCALE, SHIFT = np.array([1, HEIGHT / 3.6, 1]), [np.array([5.0, 40.0 - 3 * i, -20.0]) for i in range(3)]
TRUE = [p * SCALE + t for p, t in zip(STATED, SHIFT)]
MIXES = {"old": ["old"] * 3, "new": ["new"] * 3, "mixed": ["old", "new", "old"]}
UUID = "0000000{}-0000-4000-8000-00000000000{}"


def ident(form, i):
    return UUID.format(int(form == "new"), i)


def steps(scale, at):
    return [{"type": "scale", "scale": [1, 1, *map(float, scale)]}, {"type": "translation", "translation": [0, 0, *map(float, at)]}]


def make(folder, form, i, filled=False, earlier=()):
    """One strip of 16 x 128 x 160 voxels with 3 levels"""
    import zarr
    new = form == "new"
    v = np.random.default_rng(i).integers(200, 9000, (16, 128, 160)).astype("u2")
    g = zarr.open_group(str(folder / ident(form, i)), mode="w", zarr_format=3 if new else 2)
    now, place, sets = SP * SCALE if new else SP, TRUE[i] if new else STATED[i], []
    for lv in range(LEVELS):
        how = dict(shards=(1, 1, 16, 128, 96)) if new else dict(chunk_key_encoding={"name": "v2", "separator": "/"})
        g.create_array(str(lv), data=v[None, None], chunks=(1, 1, 16, 32, 32), **how)
        t = steps(now * 2**lv, place + now * (2**lv - 1) / 2 if new else place)
        sets.append({"path": str(lv), "coordinateTransformations": [{"type": "sequence", "name": f"level-{lv}-to-slab", "input": {"path": str(lv)}, "output": {"name": "slab"}, "transformations": t}] if new else t})
        v = v.reshape(v.shape[0] // 2, 2, v.shape[1] // 2, 2, v.shape[2] // 2, 2).mean((1, 3, 5)).astype("u2")
    if new:
        fix = {"type": "sequence", "name": "correction", "input": {"name": "original"}, "output": {"name": "slab"}, "transformations": steps(SCALE, SHIFT[i])}
        g.attrs["ome"] = {"version": "0.6", "multiscales": [{"coordinateSystems": [{"name": "slab"}, {"name": "original"}], "datasets": sets, "coordinateTransformations": [fix]}]}
        g.attrs["allineate"] = {"corrected": True, "transforms": {"correction": {"missing_images": "1 mm"} if filled else {}}, "numbers_before": {"zarr_id": ident("old", i), **({"earlier_zarr_ids": list(earlier)} if earlier else {}),
                                                    "coordinateTransformations": [{"path": "0", "coordinateTransformations": steps(SP, STATED[i])}]}}
    else:
        g.attrs["multiscales"] = [{"version": "0.4", "datasets": sets}]


class Handler(http.server.SimpleHTTPRequestHandler):
    """Files, and parts of them, as S3 gives them"""
    def do_GET(self):
        part, path = self.headers.get("Range"), Path(self.translate_path(self.path))
        if not part or not path.is_file():
            return super().do_GET()
        b, (a, z) = path.read_bytes(), part.removeprefix("bytes=").split("-")
        a, z = (len(b) - int(z), len(b)) if not a else (int(a), min(len(b), int(z) + 1) if z else len(b))
        self.send_response(206)
        self.send_header("Content-Range", f"bytes {a}-{z - 1}/{len(b)}")
        self.send_header("Content-Length", str(z - a))
        self.end_headers()
        self.wfile.write(b[a:z])

    def log_message(self, *args):
        pass


@pytest.fixture(scope="module")
def store(tmp_path_factory):
    """(folder, address) of the strips in both forms"""
    folder = tmp_path_factory.mktemp("zarr")
    for form in ("old", "new"):
        for i in range(3):
            make(folder, form, i)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(folder)))
    server.handle_error = lambda *a: None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield folder, f"http://127.0.0.1:{server.server_port}/"
    server.shutdown()
    server.server_close()


def script(name, monkeypatch):
    path = ROOT / "scripts" / name
    monkeypatch.syspath_prepend(str(path.parent))
    spec = importlib.util.spec_from_file_location("forms_" + path.stem, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def to_archive(monkeypatch, url):
    """The scripts ask the made-up strips and not the archive"""
    was = urllib.request.urlopen

    def ask(q, *a, **k):
        full = q.full_url if isinstance(q, urllib.request.Request) else q
        here = full.replace("https://dandiarchive.s3.amazonaws.com/zarr/", url)
        return was(urllib.request.Request(here, method=q.get_method()) if isinstance(q, urllib.request.Request) else here, *a, **k)
    monkeypatch.setattr(urllib.request, "urlopen", ask)


@pytest.mark.parametrize("name", ["new", "mixed"])
def test_a_slab_has_the_same_places_and_pixels(store, name):
    a, b = (StreamedSlab([ident(f, i) for i, f in enumerate(MIXES[n])], base=str(store[0])) for n in ("old", name))
    for lv in range(LEVELS):
        p, q = a.levels[lv], b.levels[lv]
        assert p.shape == q.shape and np.array_equal(p.offs, q.offs)
        assert np.allclose(p.tr, q.tr, atol=1e-6) and np.allclose(p.spacing_um, q.spacing_um)
        for m, at in zip(b.members, STATED):
            assert np.allclose(m.levels[lv].tr, at, atol=1e-6)
        box = [(0, n) for n in p.shape]
        assert np.allclose(a.crop(lv, *box), b.crop(lv, *box), atol=1e-6)


def test_a_strip_alone_lies_where_its_file_puts_it(store):
    old, new = (StreamedZarr(store[1] + ident(f, 1)) for f in ("old", "new"))
    for lv in range(LEVELS):
        assert np.allclose(new.levels[lv].tr, TRUE[1]) and np.allclose(new.levels[lv].spacing_um, SP * SCALE * 2**lv)
        assert np.allclose(old.levels[lv].tr, STATED[1])
        assert np.array_equal(old.crop(lv, (0, 4), (3, 30), (5, 40)), new.crop(lv, (0, 4), (3, 30), (5, 40)))
    assert old.has_chunk(0, (0, 1, 2)) and new.has_chunk(0, (0, 1, 2))


@pytest.mark.parametrize("name", list(MIXES))
def test_corrected_places_are_applied_once(store, name):
    def strips(n):
        out = {}
        for i, f in enumerate(MIXES[n]):
            m = StreamedZarr(str(store[0] / ident(f, i))).meta
            own = (m.levels[0].translation, m.levels[0].scale[1]) if m.before else None
            out[i + 1] = (m.stated.translation, m.stated.scale, (16, 128, 160), own)
        return out
    entry = {"knots": [[p[1] + 230, 0, 0, 0] for p in STATED], "stains": {"NN": {"h": HEIGHT, "strips": [[i + 1, *p.tolist()] for i, p in enumerate(TRUE)], "seams": []}}}
    table = {"v": 2, "places": "t", "slabs": {"a": entry}}
    a, b = StripPlaces(table, "a", "NN", strips("old")), StripPlaces(table, "a", "NN", strips(name))
    for y in range(0, 300, 7):
        assert a.voxel_at((8, y, 50)) == b.voxel_at((8, y, 50))
    assert b.true_um(2, (0, 0, 0)) == pytest.approx(TRUE[1] + SP * SCALE / 2)


def test_the_scripts_read_both_forms(store, monkeypatch, tmp_path):
    folder, url = store
    to_archive(monkeypatch, url)
    places, catalog, seams = script("slab_places.py", monkeypatch), script("build_catalog.py", monkeypatch), script("seams/measure.py", monkeypatch)
    fields = script("illumination_fields.py", monkeypatch)
    monkeypatch.setattr(fields.EV, "STORE", url)
    monkeypatch.setattr(seams, "S3", url)
    got = {}
    for form in ("old", "new"):
        z = ident(form, 1)
        at, size, shape = places.stated(z)
        assert np.allclose(at, STATED[1]) and np.allclose(size, SP) and list(shape) == [16, 128, 160]
        assert catalog.has_metadata(z)
        s = seams.strip(dict(sub="a", session="b", sample="1", stain="NN", chunk=2, zarr=z))
        assert np.allclose(s["tr"], STATED[1]) and np.allclose(s["sc"], SP) and bool(s["v3"]) == (form == "new")
        for lv in range(LEVELS):
            path, scale, tr = fields.EV.transforms(fields.EV.group(z), lv)
            assert path == str(lv) and np.allclose(scale, SP * 2**lv) and np.allclose(tr, STATED[1])
        if form == "new":                                      # the archive's old chunks are 128 voxels wide, which these are not
            got = seams.box(s, 1, (-2, 10, 5), (6, 80, 90))
            want = np.zeros((8, 70, 85), "u2")
            want[2:, :54, :75] = StreamedZarr(str(folder / z)).crop(1, (0, 6), (10, 64), (5, 80))[:, :54]
            assert np.array_equal(got, want)
    assert not catalog.has_metadata("00000009-0000-4000-8000-000000000000")


def test_a_file_with_room_for_missing_images_is_told_apart(tmp_path, monkeypatch):
    make(tmp_path, "new", 1, filled=True, earlier=[ident("old", 7)])
    attrs = json.loads((tmp_path / ident("new", 1) / "zarr.json").read_text())["attributes"]
    m = strip_meta.describe(attrs)
    assert m.filled and m.was == (ident("old", 7), ident("old", 1)) and m.stated == strip_meta.Place(tuple(SP), tuple(STATED[1]))
    places = script("slab_places.py", monkeypatch)
    monkeypatch.setattr(places.urllib.request, "urlopen", lambda u: open(tmp_path / ident("new", 1) / u.split(ident("new", 1) + "/")[1]) if "zattrs" not in u else missing(u))
    with pytest.raises(SystemExit, match="room for missing camera images"):
        places.stated(ident("new", 1))


def test_a_file_that_is_corrected_but_does_not_say_how_is_refused(tmp_path):
    make(tmp_path, "new", 1)
    attrs = json.loads((tmp_path / ident("new", 1) / "zarr.json").read_text())["attributes"]
    fixes = attrs["ome"]["multiscales"][0]["coordinateTransformations"]
    fixes[0]["name"] = "fix"
    with pytest.raises(ValueError, match="corrected, but does not say how"):
        strip_meta.describe(attrs)
    fixes.clear()
    with pytest.raises(ValueError, match="corrected, but does not say how"):
        strip_meta.describe(attrs)
    attrs["allineate"]["corrected"] = False
    assert strip_meta.describe(attrs).before is None


def test_the_light_fit_reads_the_fine_rows_from_shards(tmp_path, monkeypatch):
    """scripts/illumination_fields.py: nothing of a strip in Zarr v3 is listed for download, the crops come from the archive, and a strip with a shard is no empty one"""
    import types
    for form in ("old", "new"):
        for i in range(3):
            make(tmp_path, form, i)
    F = script("illumination_fields.py", monkeypatch)
    monkeypatch.setattr(F.EV, "STORE", str(tmp_path))
    monkeypatch.setattr(F, "FINE", 0)
    monkeypatch.setattr(F, "PLANES", 4)
    field = types.SimpleNamespace(spacing_um=SP * 8)
    monkeypatch.setattr(F.IL, "estimate", lambda *a: field)
    monkeypatch.setattr(F.EV, "strips_of", lambda S: S)
    monkeypatch.setattr(F.EV, "fine_places", lambda S, f, n: [(i, 8, 20.0) for i in range(3)])
    monkeypatch.setattr(F.EV, "asset_list", lambda cache, sub: [dict(asset_id=f"{f}{i}", zarr=ident(f, i)) for f in ("old", "new") for i in range(3)])
    rows, got = {}, []
    monkeypatch.setattr(F.IL, "refine_rows", lambda f, crops, spacing: got.append([np.array(c) for c in crops]))
    for form in ("old", "new"):
        S = [dict(asset=f"{form}{i}", chunk=i + 1, tr=STATED[i], scale=SP * 8, note="") for i in range(3)]
        rows[form] = F.fit_layer("", ("a", "b", "1", "NN"), S)
    assert rows["old"]["keys"] and not rows["new"]["keys"]
    assert [c[2:] for c in rows["old"]["crops"]] == [c[2:] for c in rows["new"]["crops"]]
    assert F.add_rows(rows["new"], str(tmp_path / "none")) == 3
    with pytest.raises(SystemExit, match="level2.txt"):
        F.add_rows(rows["old"], str(tmp_path / "none"))
    (tmp_path / "work").mkdir()
    (tmp_path / "work/zarr").symlink_to(tmp_path)
    assert F.add_rows(rows["old"], str(tmp_path / "work")) == 3
    assert all(np.array_equal(a, b) and a.shape[0] == 4 for a, b in zip(*got))
    files = {f: [(f"zarr/{ident(f, 0)}/{p.relative_to(tmp_path / ident(f, 0))}", "t") for p in sorted((tmp_path / ident(f, 0)).rglob("*")) if p.is_file()] for f in ("old", "new")}
    monkeypatch.setattr(F, "objects", lambda prefix: files["new"])
    assert not F.is_empty(ident("new", 0))
    monkeypatch.setattr(F, "objects", lambda prefix: [q for q in files["new"] if "/c/" not in q[0]])
    assert F.is_empty(ident("new", 0))


def missing(url):
    raise urllib.error.HTTPError(url, 404, "", {}, None)


def test_the_second_fit_takes_the_place_of_the_file_once(store, monkeypatch, tmp_path):
    """scripts/scenes: a strip whose file changed lies where its file puts it, and the first fit is matched to what the file before stated"""
    _, url = store
    to_archive(monkeypatch, url)
    monkeypatch.syspath_prepend(str(ROOT / "scripts/scenes"))
    for n in ("lib", "strips"):
        monkeypatch.delitem(sys.modules, n, raising=False)
    import lib
    import strips as ST
    name = "sub-01/ses-s/micr/sub-01_ses-s_sample-1_stain-A_run-1_chunk-{}_SPIM.ome.zarr"
    ST.S3, ST.K, ST.LEVEL, ST.NAME = url, 4, 2, ST.re.compile(r"sub-01/ses-(\w+)/micr/sub-01_ses-\w+?_sample-(\w+?)_stain-(\w+?)_run-(\d+)_chunk-(\d+)_SPIM\.ome\.zarr$")
    lib.SUBJECT, lib.HELD = "01", set()
    old = {str(i + 1): [ident("old", i), ["c", STATED[i].tolist(), SP.tolist()]] for i in range(3)}
    joins = {"01/s/1": {"stains": {"A": {"h": HEIGHT, "seams": [], "strips": [[i + 1, *TRUE[i].tolist()] for i in range(3)]}}}}
    fit = {"1": {"shown": True, "session": "s", "stains": {"A": {"strips": [ident("old", i) for i in range(3)], "scanner_um_from_file_um": np.eye(3, 4).tolist()}}}}
    lib.TABLES = {"joins": joins, "measured_on": dict(old.values()), "runs": {}, "decisions": {}, "slabs": fit, "moves": {}}
    fits = {}
    for n, forms in MIXES.items():
        inputs = {name.format(i + 1): {"zarr": ident(f, i), "checksum": "c" if f == "old" else "new"} for i, f in enumerate(forms)}
        S = ST.Strips(inputs, ("1", "s"), "A", tmp_path / n)
        assert all(np.allclose(S.place[i + 1], TRUE[i]) for i in range(3)) and np.allclose(S.true_size, SP * SCALE)
        assert S.volume(2).shape == (4, 32, 40)
        fits[n] = ST.slab_to_mri(("1", "s"), {"A": S})[0]
    assert np.allclose(fits["new"], fits["old"], atol=1e-3) and np.allclose(fits["mixed"], fits["old"], atol=1e-3)
    for n in ("lib", "strips"):
        sys.modules.pop(n, None)
