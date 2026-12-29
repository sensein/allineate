"""The in-browser Python demos run against a stub of the Neuroglancer bridge: every demo must finish on synthetic views at three
zoom levels and produce a layer (or, for the statistics demo, text), and the self-test must pass. Pyodide itself is exercised by the
Playwright tests; this checks the numpy-only helpers and the demo logic."""
import ast, asyncio, importlib.util, json, pathlib, sys, types

import numpy as np
import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1] / "packages" / "app" / "site" / "py"


def load_ng():
    js = types.ModuleType("js"); js.__hwPy = None
    ffi = types.ModuleType("pyodide.ffi"); ffi.to_js = lambda x: x
    pyodide = types.ModuleType("pyodide"); pyodide.ffi = ffi
    saved = {k: sys.modules.get(k) for k in ("js", "pyodide", "pyodide.ffi", "ng")}
    sys.modules.update({"js": js, "pyodide": pyodide, "pyodide.ffi": ffi})
    if "levelsets_lite" not in sys.modules:                                        # a module the site ships next to the prelude (packages/app/site/ng-hook.js
        spec = importlib.util.spec_from_file_location("levelsets_lite", ROOT / "levelsets_lite.py")   # writes it into Pyodide's
        sys.modules["levelsets_lite"] = importlib.util.module_from_spec(spec)      # file system); not via sys.path, where packages/app/site/py/allineate
        spec.loader.exec_module(sys.modules["levelsets_lite"])                     # would shadow the package
    ns = {}
    exec(compile((ROOT / "ng_prelude.py").read_text(), "ng_prelude.py", "exec"), ns)
    return ns["ng"], ns["View"], saved


class FakeR:
    def __init__(self, data, level, spacing, um_per_px):
        self.data = types.SimpleNamespace(to_py=lambda: data.tobytes()); self.shape = types.SimpleNamespace(to_py=lambda: list(data.shape))
        self.level = level; self.spacing = types.SimpleNamespace(to_py=lambda: list(spacing)); self.origin = types.SimpleNamespace(to_py=lambda: [0, 0, 0])
        self.plane = data.shape[0] // 2; self.umPerPx = um_per_px


def synthetic(level, spacing, um_per_px, seed=1):
    rng = np.random.default_rng(seed)
    z, y, x = np.mgrid[0:7, 0:96, 0:160]
    a = 4.0 + 0.2 * rng.standard_normal((7, 96, 160))
    a[:, 20:80, 30:130] += 1.5                                                    # "tissue"
    for c in [(3, 40, 60), (3, 55, 90), (3, 30, 110), (3, 62, 50)]:               # bright objects inside it
        a += 1.2 * np.exp(-(((z - c[0]) / 1.5) ** 2 + ((y - c[1]) / 2.5) ** 2 + ((x - c[2]) / 2.5) ** 2) / 2)
    a[:, 45:48, 20:140] += 0.8                                                    # a ridge
    return a.astype(np.float32), level, spacing, um_per_px


@pytest.mark.parametrize("zoom", [(0, (2.56, 3.6, 2.56), 1.0), (3, (20.5, 29.0, 20.5), 8.0), (6, (164.0, 232.0, 164.0), 157.0)])
def test_every_demo_runs_and_shows_something(zoom):
    ng, View, saved = load_ng()
    try:
        data, level, spacing, upp = synthetic(*zoom)
        out = {"seg": [], "ann": []}

        async def read(level=None, depth=9, margin=0.15):
            return View(FakeR(data, level_, spacing, upp))
        level_ = level
        async def segmentation(labels, view, name="x"):
            out["seg"].append((name, int((np.asarray(labels) > 0).sum())))
        async def annotations(points, view, radii_um=None, name="x"):
            out["ann"].append((name, len(points)))
        ng.read, ng.segmentation, ng.annotations = read, segmentation, annotations
        for d in json.loads((ROOT / "demos" / "index.json").read_text()):
            out["seg"].clear(); out["ann"].clear()
            code = (ROOT / "demos" / d["file"]).read_text()
            g = {"ng": ng, "__name__": "demo"}
            co = compile(code, d["file"], "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
            res = eval(co, g)
            if asyncio.iscoroutine(res):
                asyncio.run(res)
            if d["file"].startswith("01_"):
                continue                                                           # statistics: text only
            if d["file"].startswith("06_") and not out["seg"] and level == 0:
                continue                                                           # level sets: a 0.4 mm view holds no tissue component of 0.2 mm^2
            assert out["seg"] or out["ann"], f"{d['file']} showed nothing at level {level}"
            assert all(n > 0 for _, n in out["seg"] + out["ann"]), f"{d['file']} produced an empty layer at level {level}: {out}"
    finally:
        for k, v in saved.items():
            if v is None: sys.modules.pop(k, None)
            else: sys.modules[k] = v


def test_selftest_passes(capsys):
    ng, View, saved = load_ng()
    try:
        code = (ROOT / "selftest.py").read_text()
        exec(compile(code, "selftest.py", "exec"), {"ng": ng})
        assert "ALL PASS" in capsys.readouterr().out
    finally:
        for k, v in saved.items():
            if v is None: sys.modules.pop(k, None)
            else: sys.modules[k] = v


def test_gaussian_long_kernel_keeps_the_mean_on_thin_slabs():
    ng, View, saved = load_ng()
    try:
        a = np.full((3, 40, 60), 5.0, np.float32)
        g = ng.util.gaussian(a, (8.0, 6.0, 6.0))            # kernels longer than the volume along z and wide in y/x
        assert abs(float(g.mean()) - 5.0) < 1e-3 and float(g.min()) > 4.99
        ramp = np.tile(np.linspace(0, 10, 60, dtype=np.float32), (3, 40, 1))
        s = ng.util.gaussian(ramp, (0, 0, 12.0))             # FFT path along x: interior of a ramp is unchanged
        assert abs(float(s[1, 20, 30]) - float(ramp[1, 20, 30])) < 0.05
    finally:
        for k, v in saved.items():
            if v is None: sys.modules.pop(k, None)
            else: sys.modules[k] = v


def _with_nodata(data, frac_cols=0.3):
    """A view crop as ng.read() gives it from a padded stitched slab: the right columns and a top band hold no data (NaN)."""
    d = data.copy()
    d[:, :, int(d.shape[2] * (1 - frac_cols)):] = np.nan
    d[:, :6, :] = np.nan
    return d


def test_helpers_skip_nodata():
    ng, View, saved = load_ng()
    try:
        u = ng.util
        a = np.full((3, 40, 60), 4.0, np.float32); a[:, 10:30, 10:40] = 6.0
        d = a.copy(); d[:, :, 45:] = np.nan
        g = u.gaussian(d, (0.0, 3.0, 3.0))
        assert np.isnan(g[:, :, 45:]).all() and np.isfinite(g[:, :, :45]).all()
        assert abs(float(g[1, 35, 44]) - 4.0) < 0.02                          # next to no data: neither NaN nor 0 bleeds in
        z = u.gaussian(np.where(np.isfinite(d), d, 0.0), (0.0, 3.0, 3.0))       # the old behaviour: zeros pull the edge down
        assert float(z[1, 35, 44]) < 3.5
        m = np.isfinite(d)
        g2 = u.gaussian(np.where(m, d, 0.0), (0.0, 3.0, 3.0), mask=m)           # an explicit mask does the same
        assert np.allclose(g2[m], g[m], atol=1e-5)
        t = u.otsu(g); assert 4.0 < t < 6.0
        zeros = np.where(m, a, 0.0).astype(np.float32)
        assert u.otsu(zeros) < 3.0 and 4.0 < u.otsu(zeros, mask=zeros > 0) < 6.0   # zeros as data split "zero" from the rest
        assert np.isnan(u.otsu(np.full((2, 2), np.nan)))
        mx = u.maxfilter(d, 5)
        assert np.isnan(mx[:, :, 45:]).all() and float(np.nanmax(mx)) == 6.0 and float(mx[1, 20, 44]) == 4.0
        b = np.zeros((3, 40, 60), np.float32); b[1, 20, 30] = 1.0; b[1, 20, 50] = 2.0; b[:, :, 45:] = np.nan
        assert [tuple(p) for p in u.peaks(b, 5, 0.5)] == [(1, 20, 30)]
        r = u.ridge_inplane(d, (1.5, 1.5))
        assert np.isnan(r[:, :, 45:]).all() and np.isfinite(r[:, :, :45]).all()
    finally:
        for k, v in saved.items():
            if v is None: sys.modules.pop(k, None)
            else: sys.modules[k] = v


def test_view_valid_and_segmentation_writes_zero_on_nodata():
    ng, View, saved = load_ng()
    try:
        data = _with_nodata(synthetic(3, (20.5, 29.0, 20.5), 8.0)[0])
        v = View(FakeR(data, 3, (20.5, 29.0, 20.5), 8.0))
        assert v.valid.shape == data.shape and (~v.valid).sum() == np.isnan(data).sum() > 0
        assert "no data" in repr(v)
        f = v.filled(); assert np.isfinite(f).all() and np.allclose(f[v.valid], data[v.valid])
        got = {}
        sys.modules["js"].__hwPy = types.SimpleNamespace(segmentation=lambda flat, shape, name: got.update(flat=np.asarray(flat), shape=shape) or _done())
        asyncio.run(ng.segmentation(np.ones(data.shape, np.uint32), view=v))
        lab = got["flat"].reshape(got["shape"])
        assert (lab[~v.valid] == 0).all() and (lab[v.valid] == 1).all()
    finally:
        for k, v in saved.items():
            if v is None: sys.modules.pop(k, None)
            else: sys.modules[k] = v


async def _none():
    return None


def _done():
    return _none()


@pytest.mark.parametrize("zoom", [(0, (2.56, 3.6, 2.56), 1.0), (3, (20.5, 29.0, 20.5), 8.0), (6, (164.0, 232.0, 164.0), 157.0)])
def test_demos_label_nodata_zero_and_tissue_is_not_the_whole_crop(zoom, capsys):
    """Every demo on a crop with no-data voxels (NaN) runs; layers are 0 there; the tissue demo finds the synthetic tissue
    (about 60% of the voxels with data), not the whole crop."""
    ng, View, saved = load_ng()
    try:
        data, level, spacing, upp = synthetic(*zoom)
        data = _with_nodata(data)
        valid = np.isfinite(data)
        segs = []

        async def read(level=None, depth=9, margin=0.15):
            return View(FakeR(data, level_, spacing, upp))
        level_ = level
        real_seg = ng.segmentation
        sys.modules["js"].__hwPy = types.SimpleNamespace(segmentation=lambda flat, shape, name: segs.append((name, np.asarray(flat).reshape(shape))) or _done())
        async def annotations(points, view, radii_um=None, name="x"):
            pass
        ng.read, ng.annotations = read, annotations
        for d in json.loads((ROOT / "demos" / "index.json").read_text()):
            segs.clear()
            g = {"ng": ng, "__name__": "demo"}
            res = eval(compile((ROOT / "demos" / d["file"]).read_text(), d["file"], "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT), g)
            if asyncio.iscoroutine(res):
                asyncio.run(res)
            for name, lab in segs:
                assert (lab[~valid] == 0).all(), f"{d['file']}: {name} labels no-data voxels at level {level}"
            if d["file"].startswith("02_"):
                lab = segs[0][1]
                frac = float((lab[data.shape[0] // 2] > 0)[valid[data.shape[0] // 2]].mean())
                assert 0.3 < frac < 0.85, f"tissue fraction {frac:.2f} of the voxels with data at level {level}"
        assert real_seg is ng.segmentation
        out = capsys.readouterr().out
        assert "nan" not in out.lower(), out
    finally:
        for k, v in saved.items():
            if v is None: sys.modules.pop(k, None)
            else: sys.modules[k] = v


def test_otsu_has_no_integer_overflow_on_32_bit_numpy():
    """Pyodide's numpy is 32-bit: histogram counts and their cumsum are int32, so w0 * w1 overflowed for planes of more than
    ~46k voxels and Otsu picked a wrong threshold. Emulate that numpy here."""
    ng, View, saved = load_ng()
    glb = ng.util.otsu.__globals__
    real = glb["np"]
    shim = types.SimpleNamespace(**{k: getattr(real, k) for k in dir(real) if not k.startswith("__")})
    shim.histogram = lambda *a, **k: (lambda h, e: (h.astype(np.int32), e))(*real.histogram(*a, **k))
    shim.cumsum = lambda a, *r, **k: real.cumsum(a, *r, **({"dtype": a.dtype} if np.asarray(a).dtype.kind in "iu" and "dtype" not in k else {}), **k)
    try:
        rng = np.random.default_rng(0)
        big = np.concatenate([np.full(150000, 2.0), np.full(250000, 5.0)]) + rng.normal(0, 0.6, 400000)
        glb["np"] = shim
        t32 = ng.util.otsu(big.astype(np.float32))
        glb["np"] = real
        assert 3.0 < t32 < 4.0 and abs(t32 - ng.util.otsu(big.astype(np.float32))) < 1e-6
    finally:
        glb["np"] = real
        for k, v in saved.items():
            if v is None: sys.modules.pop(k, None)
            else: sys.modules[k] = v


def test_demos_on_a_view_without_data(capsys):
    """A view that holds no image at all (e.g. outside every strip): every demo finishes, prints no NaN and writes no labels."""
    ng, View, saved = load_ng()
    try:
        data = np.full((5, 40, 60), np.nan, np.float32)
        out = {"seg": [], "ann": []}

        async def read(level=None, depth=9, margin=0.15):
            return View(FakeR(data, 3, (20.5, 29.0, 20.5), 8.0))
        async def segmentation(labels, view, name="x"):
            out["seg"].append(int((np.asarray(labels) > 0).sum()))
        async def annotations(points, view, radii_um=None, name="x"):
            out["ann"].append(len(points))
        ng.read, ng.segmentation, ng.annotations = read, segmentation, annotations
        for d in json.loads((ROOT / "demos" / "index.json").read_text()):
            res = eval(compile((ROOT / "demos" / d["file"]).read_text(), d["file"], "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT),
                       {"ng": ng, "__name__": "demo"})
            if asyncio.iscoroutine(res):
                asyncio.run(res)
        text = capsys.readouterr().out
        assert "nan" not in text.lower(), text
        assert all(n == 0 for n in out["seg"]), out
    finally:
        for k, v in saved.items():
            if v is None: sys.modules.pop(k, None)
            else: sys.modules[k] = v
