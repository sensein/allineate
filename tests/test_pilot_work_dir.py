"""The pilot scripts and scripts/hier_look.py take their scratch directory from HWSEG_WORK (or an argument) instead of a
committed personal path, and stop with a message naming HWSEG_WORK when it is missing (security review F13, issue #78).
Slurm and Python are replaced by stubs where a script would submit a job or run a model."""
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
SHELL = sorted(str(p.relative_to(ROOT)) for p in (ROOT / "pilot" / "fable").glob("run_*.sh")) + ["pilot/fable/sb.sh", "pilot/scripts/hier_sb.sh"]
# script, arguments, needs matplotlib (CI installs only the package and pytest)
PYTHON = [("pilot/fable/fable_check.py", ["stats", "w.json"], False), ("pilot/scripts/fable_eval.py", ["w.json", "out"], True),
          ("pilot/fable/tl_look.py", ["raw", "out"], True), ("pilot/scripts/compare_regions.py", [], True),
          ("pilot/scripts/eval_tissue_layers.py", ["out", "1", "1"], True), ("pilot/scripts/fit_exposure.py", [], False),
          ("pilot/scripts/tune_cells_real.py", [], False)]


def _stub(path, log):
    """An executable that appends its arguments to ``log``, standing in for sbatch or python."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f'#!/bin/sh\necho "$@" >> "{log}"\n')
    path.chmod(0o755)


def _env(tmp_path, **extra):
    """The test's environment without HWSEG_WORK; sbatch is a stub, so nothing reaches Slurm."""
    _stub(tmp_path / "bin" / "sbatch", tmp_path / "sbatch.log")
    env = {k: v for k, v in os.environ.items() if k not in ("HWSEG_WORK", "HWSEG_VENV", "FABLE_BANK", "SLABBANK")}
    env.update(PATH=f"{tmp_path / 'bin'}{os.pathsep}{env['PATH']}", PYTHONPATH=str(ROOT / "src"), **{k: str(v) for k, v in extra.items()})
    return env


@pytest.mark.parametrize("script", SHELL)
def test_shell_scripts_stop_without_hwseg_work(script, tmp_path):
    r = subprocess.run(["bash", script, "t", "1", "true"], cwd=ROOT, env=_env(tmp_path), check=False, capture_output=True, text=True, timeout=60)
    assert r.returncode != 0 and "set HWSEG_WORK" in r.stderr, r.stderr
    assert not (tmp_path / "sbatch.log").exists()


def test_run_scripts_read_and_write_under_hwseg_work(tmp_path):
    work, log = tmp_path / "work", tmp_path / "python.log"
    _stub(tmp_path / "venv" / "bin" / "python", log)
    env = _env(tmp_path, HWSEG_WORK=work, HWSEG_VENV=tmp_path / "venv")
    subprocess.run(["bash", "pilot/fable/run_r2.sh", "x", "blobs", "a", ""], cwd=ROOT, env=env, check=True, capture_output=True, timeout=60)
    calls = log.read_text().splitlines()
    assert calls[0] == f"pilot/fable/make_blobs_v2.py {work}/fable/out/r2_x/fable_blobs_v2.json"
    assert f"pilot/scripts/fable_eval.py {work}/fable/out/r2_x/fable_blobs_v2.json {work}/fable/out/r2_x/slab --bank {work}/fable/slabbank" in calls[-1]
    assert (work / "fable" / "out" / "r2_x").is_dir()


@pytest.mark.parametrize("script, logs", [("pilot/fable/sb.sh", "fable/out/logs"), ("pilot/scripts/hier_sb.sh", "hier/logs")])
def test_slurm_wrappers_pass_hwseg_work_to_the_job(script, logs, tmp_path):
    work = tmp_path / "work"
    subprocess.run(["bash", script, "name", "5", "echo", "hi"], cwd=ROOT, env=_env(tmp_path, HWSEG_WORK=work), check=False, capture_output=True, timeout=60)
    sub = (tmp_path / "sbatch.log").read_text()
    assert f"-o {work}/{logs}/name.log" in sub and f"--wrap cd {ROOT} && export " in sub and f"HWSEG_WORK={work} " in sub


@pytest.mark.parametrize("script, args, mpl", PYTHON)
def test_python_scripts_stop_without_hwseg_work(script, args, mpl, tmp_path):
    if mpl:
        pytest.importorskip("matplotlib")
    r = subprocess.run([sys.executable, str(ROOT / script), *args], cwd=tmp_path, env=_env(tmp_path), check=False, capture_output=True, text=True, timeout=300)
    assert r.returncode != 0 and "set HWSEG_WORK" in r.stderr, r.stderr[-2000:]


def _bank(path, keys):
    rng = np.random.default_rng(0)
    path.parent.mkdir(parents=True, exist_ok=True)
    np.savez(f"{path}.npz", **{k: (5 + rng.random((13, 24, 24))).astype(np.float32) for k in keys})
    path.with_suffix(".json").write_text(json.dumps([{"key": k, "stain": "YO", "level": 0, "spacing_um": [4.0, 1.8, 1.8]} for k in keys]))


def test_fit_exposure_reads_and_writes_under_hwseg_work(tmp_path):
    work = tmp_path / "work"
    _bank(work / "fable" / "bank", ["k1", "k2"])
    r = subprocess.run([sys.executable, str(ROOT / "pilot/scripts/fit_exposure.py")], cwd=tmp_path, env=_env(tmp_path, HWSEG_WORK=work),
                       check=False, capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, r.stderr[-2000:]
    assert set(json.loads((work / "fable" / "exposure_fit.json").read_text())) == {"a", "b"}      # the two fitted scalars


def test_hier_look_loads_banks_from_hwseg_work(tmp_path, monkeypatch):
    pytest.importorskip("matplotlib")
    spec = importlib.util.spec_from_file_location("hier_look_under_test", ROOT / "scripts" / "hier_look.py")
    hl = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(hl)                                   # importing needs no HWSEG_WORK (make_golden_hier.py imports it)
    monkeypatch.delenv("HWSEG_WORK", raising=False)
    with pytest.raises(SystemExit, match="set HWSEG_WORK"):
        hl.load("k")
    _bank(tmp_path / "fable" / "slabbank", ["k"])
    monkeypatch.setenv("HWSEG_WORK", str(tmp_path))
    v, sp, meta = hl.load("k:0:3:0:8:0:8")
    assert v.shape == (3, 8, 8) and sp == (4.0, 1.8, 1.8) and meta["key"] == "k"
