"""The in-browser Python demos run against a stub of the Neuroglancer bridge: every demo must finish on synthetic views at three
zoom levels and produce a layer (or, for the statistics demo, text), and the self-test must pass. Pyodide itself is exercised by the
Playwright tests; this checks the numpy-only helpers and the demo logic."""
import ast, asyncio, json, pathlib, sys, types

import numpy as np
import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1] / "demo" / "py"


def load_ng():
    js = types.ModuleType("js"); js.__hwPy = None
    ffi = types.ModuleType("pyodide.ffi"); ffi.to_js = lambda x: x
    pyodide = types.ModuleType("pyodide"); pyodide.ffi = ffi
    saved = {k: sys.modules.get(k) for k in ("js", "pyodide", "pyodide.ffi", "ng")}
    sys.modules.update({"js": js, "pyodide": pyodide, "pyodide.ffi": ffi})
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
