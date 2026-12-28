"""Every end-to-end test runs somewhere, and scripts/e2e.sh runs them as documented (issue #5, docs/dev/E2E.md).

Coverage: each demo/test/*_test.mjs is run in .github/workflows/ci.yml or listed, with its reason, in demo/test/slurm-only.txt
(not both), and `scripts/e2e.sh --list` agrees. Runner: scripts/e2e.sh on a throwaway copy of the repo layout with stand-in
tests (plain node scripts, a stub `playwright` package), so discovery, order, --only, --all, --live, timeouts, the summary and
the exit code are checked without a browser.
"""

import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = ROOT / "demo" / "test"
E2E = ROOT / "scripts" / "e2e.sh"
NAME = re.compile(r"demo/test/([A-Za-z0-9_-]+)_test\.mjs")
needs_bash = pytest.mark.skipif(shutil.which("bash") is None, reason="needs bash")
needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="needs node")


def e2e_tests():
    return sorted(p.name[: -len("_test.mjs")] for p in TESTS_DIR.glob("*_test.mjs"))


def ci_tests():
    """Tests named in a `run:` of any step of any job in ci.yml."""
    wf = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
    runs = [str(s.get("run", "")) for job in wf["jobs"].values() for s in job.get("steps", [])]
    return {m for r in runs for m in NAME.findall(r)}


def slurm_only(path=TESTS_DIR / "slurm-only.txt"):
    out = {}
    for line in path.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        name, _, reason = line.strip().partition(" ")
        assert name not in out, f"{name} is listed twice in slurm-only.txt"
        out[name] = reason.strip()
    return out


def test_every_e2e_test_runs_in_ci_or_is_listed_as_slurm_only():
    ci, so = ci_tests(), slurm_only()
    for t in e2e_tests():
        assert (t in ci) != (t in so), (
            f"demo/test/{t}_test.mjs must be run in .github/workflows/ci.yml or listed in demo/test/slurm-only.txt "
            f"with the reason, not {'both' if t in ci else 'neither'}"
        )


def test_slurm_only_entries_name_existing_tests_and_give_a_reason():
    for name, reason in slurm_only().items():
        assert (TESTS_DIR / f"{name}_test.mjs").is_file(), f"slurm-only.txt names {name}, but demo/test/{name}_test.mjs does not exist"
        assert len(reason.removeprefix("manual:").strip()) >= 20, f"give a real reason for {name} in slurm-only.txt"


def test_ci_runs_only_existing_tests():
    for name in ci_tests():
        assert (TESTS_DIR / f"{name}_test.mjs").is_file(), f"ci.yml runs demo/test/{name}_test.mjs, which does not exist"


def test_smoke_runs_first_in_ci_and_has_a_live_mode():
    assert "smoke" in ci_tests() and "process.env.LIVE" in (TESTS_DIR / "smoke_test.mjs").read_text()


@needs_bash
def test_e2e_list_agrees_with_ci_and_the_slurm_only_list():
    r = subprocess.run(["bash", str(E2E), "--list"], check=False, capture_output=True, text=True, cwd=ROOT)
    assert r.returncode == 0, r.stderr
    rows = [[c.strip() for c in line.split("\t")] for line in r.stdout.splitlines()]
    names = [row[0] for row in rows]
    rest = sorted((t for t in e2e_tests() if t != "smoke"), key=lambda s: s.encode())  # C-locale order
    assert names == ["smoke", *rest]
    ci, so = ci_tests(), slurm_only()
    steps = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]["e2e_shards"]["steps"]
    shard = {n: str(s["if"]).split()[-1] for s in steps for n in NAME.findall(str(s.get("run", "")))}
    for name, cls, k, live, reason in rows:
        assert cls == ("ci" if name in ci else "slurm-only"), name
        assert k == (f"shard {shard[name]}" if name in shard else "-"), name
        assert reason == so.get(name, ""), name
        assert (live == "live") == ("process.env.LIVE" in (TESTS_DIR / f"{name}_test.mjs").read_text()), name


@needs_bash
def test_e2e_list_shows_one_shard_alone():
    def run(*a):
        return subprocess.run(["bash", str(E2E), "--list", *a], check=False, capture_output=True, text=True, cwd=ROOT)

    every, one = run().stdout.splitlines(), run("--shard", "5")
    assert one.returncode == 0 and one.stdout.splitlines() == [r for r in every if r.split("\t")[2] == "shard 5"] != [], one.stderr
    assert run("--shard", "99").returncode == 2 and run("--shard", "x").returncode == 2


def test_live_check_runs_e2e_in_live_mode():
    wf = yaml.safe_load((ROOT / ".github/workflows/live-check.yml").read_text())
    runs = [str(s.get("run", "")) for s in wf["jobs"]["live"]["steps"]]
    live = [r for r in runs if "scripts/e2e.sh --live" in r]
    assert len(live) == 1 and "https://sensein.github.io/allineate/" in live[0] and "|" not in live[0]  # no pipe hides the exit code


# ---- the runner, on a throwaway layout


# Each stand-in test records how it was started. scripts/e2e.sh treats a test as live-capable when its source contains
# "process.env.LIVE", so the shared part reads LIVE under another spelling and only the smoke stand-in uses that literal.
STUB_TEST = """import fs from 'fs';
const name = %(name)r, env = process.env;
fs.appendFileSync(env.RECORD, JSON.stringify({ name, site: env.SITE || null, live: env['LI' + 'VE'] || null, port: env.PORT,
  shot: env.SHOT_DIR, result: env.RESULT_JSON, cwd: process.cwd() }) + '\\n');
%(body)s
"""


def _layout(tmp_path, tests, ci_names, slurm_lines):
    """A copy of the repo layout: scripts/e2e.sh + serve_site.mjs, the given tests, a ci.yml and a slurm-only.txt."""
    root = tmp_path / "repo"
    (root / "scripts").mkdir(parents=True)
    for f in ("e2e.sh", "serve_site.mjs"):
        shutil.copy(ROOT / "scripts" / f, root / "scripts" / f)
    td = root / "demo" / "test"
    td.mkdir(parents=True)
    for name, body in tests.items():
        (td / f"{name}_test.mjs").write_text(STUB_TEST % {"name": name, "body": body})
    (td / "slurm-only.txt").write_text("# header\n" + "".join(line + "\n" for line in slurm_lines))
    (root / ".github" / "workflows").mkdir(parents=True)
    (root / ".github/workflows/ci.yml").write_text(
        "jobs:\n  e2e:\n    steps:\n" + "".join(f"      - run: node demo/test/{n}_test.mjs\n" for n in ci_names)
    )
    pw = root / "node_modules" / "playwright"  # a stub, so the prerequisite check passes without a browser
    pw.mkdir(parents=True)
    (pw / "package.json").write_text('{"name": "playwright", "type": "module", "main": "index.js"}')
    (pw / "index.js").write_text("export const chromium = {};\n")
    site = tmp_path / "site"
    (site / "ng").mkdir(parents=True)
    (site / "index.html").write_text("<!doctype html><title>stub site</title>")
    (site / "ng" / "index.html").write_text("<!doctype html>")
    return root, site


def _run(root, *args, tmp_path, env=None, timeout=60):
    rec = tmp_path / "record.jsonl"
    if rec.exists():
        rec.unlink()
    env = {**os.environ, "RECORD": str(rec), "TMPDIR": str(tmp_path), **(env or {})}
    r = subprocess.run(["bash", str(root / "scripts/e2e.sh"), *args], check=False, capture_output=True, text=True, env=env, timeout=timeout)
    calls = [json.loads(line) for line in rec.read_text().splitlines()] if rec.exists() else []
    return r, calls


STUBS = {
    "smoke": "if (process.env.LIVE) { const t = await (await fetch(process.env.LIVE)).text(); if (!/stub site/.test(t)) process.exit(3); }\n"
    "fs.writeFileSync(env.RESULT_JSON, JSON.stringify({ checks: [{ name: 'page loads', ok: true }] }));",
    "beta": "process.exit(0);",
    "alpha": "process.exit(env.FAIL_ALPHA ? 1 : 0);",
    "zeta": "await new Promise((r) => setTimeout(r, +(env.ZETA_SLEEP || 0) * 1000));",
    "diag": "process.exit(0);",
}


@pytest.fixture
def layout(tmp_path):
    return _layout(tmp_path, STUBS, ["smoke", "alpha", "beta"], ["zeta slow on SwiftShader, needs a larger node", "diag manual: prints only, no verdict"])


@needs_bash
@needs_node
def test_runner_order_classes_and_summary(layout, tmp_path):
    root, site = layout
    r, _ = _run(root, "--list", tmp_path=tmp_path)
    assert r.returncode == 0, r.stderr
    assert [line.split()[:4] for line in r.stdout.splitlines()] == [
        ["smoke", "ci", "-", "live"],  # no step of this ci.yml names a shard
        ["alpha", "ci", "-", "-"],
        ["beta", "ci", "-", "-"],
        ["diag", "slurm-only", "-", "-"],
        ["zeta", "slurm-only", "-", "-"],
    ]
    out = tmp_path / "out"
    r, calls = _run(root, "--site", str(site), "--out", str(out), tmp_path=tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    assert [c["name"] for c in calls] == ["smoke", "alpha", "beta", "zeta"]  # smoke first, then by name; the manual diag skipped
    assert "SKIP     diag" in r.stdout and "4 of 4 passed, 0 failed, 1 manual skipped" in r.stdout
    assert all(c["site"] == str(site) and c["live"] is None and c["cwd"] == str(root) for c in calls)
    assert len({c["port"] for c in calls}) == 4 and all(Path(c["shot"]).is_dir() for c in calls)
    assert [line.split("\t")[:3] for line in (out / "summary.tsv").read_text().splitlines()] == [
        ["smoke", "PASS", "0"],
        ["alpha", "PASS", "0"],
        ["beta", "PASS", "0"],
        ["zeta", "PASS", "0"],
    ]
    assert (out / "smoke.json").is_file() and (out / "alpha.log").is_file()


@needs_bash
@needs_node
@pytest.mark.parametrize("by_hand, minutes", [(None, "12"), ("40", "40"), ("0", "0")])
def test_a_time_limit_set_by_hand_wins_over_the_one_in_ci_yml(tmp_path, by_hand, minutes):
    """The other settings of the step stay (issue #414)."""
    root, site = _layout(tmp_path, {"extra": "console.log('has', env.E2E_TEST_MINUTES, env.COVER); process.exit(0);"}, [], [])
    (root / ".github/workflows/ci.yml").write_text(
        "jobs:\n  e2e_shards:\n    steps:\n      - name: extra\n        if: matrix.shard == 1\n"
        '        env: { SITE: "${{ runner.temp }}/site", COVER: "x@66", E2E_TEST_MINUTES: "12" }\n        run: node demo/test/extra_test.mjs\n'
    )
    env = {"NODE_OPTIONS": "", "E2E_TEST_MINUTES": by_hand or ""}
    r, _ = _run(root, "--shard", "1", "--site", str(site), "--out", str(tmp_path / "out"), tmp_path=tmp_path, env=env)
    assert r.returncode == 0 and f"has {minutes} x@66" in r.stdout, r.stdout + r.stderr


@needs_bash
@needs_node
def test_runner_retries_once_only_when_a_playwright_call_hung(tmp_path):
    """A test whose only failure is a hung Playwright call (E2E-TIMEOUT, demo/test/guard.mjs) is run once more; nothing else is (issue #184)."""
    hang = "E2E-TIMEOUT page.evaluate(() => 1) did not return within 90 s"
    stubs = {
        "smoke": "process.exit(0);",
        # attempt 1: a timeout surfaces as an uncaught error (last error line names it); attempt 2 passes
        "flaky": "const m = env.RECORD + '.flaky'; if (fs.existsSync(m)) process.exit(0); fs.writeFileSync(m, '1');\n"
        f"console.log('PASS  first check'); console.log('E2E-TIMEOUT: {hang}'); console.error('Error: {hang}'); process.exit(1);",
        # a timeout caught by a check, which fails with the timeout as its detail
        "caught": "const m = env.RECORD + '.caught'; if (fs.existsSync(m)) process.exit(0); fs.writeFileSync(m, '1');\n"
        f"console.log('FAIL  a check | error: E2E-TIMEOUT page.click(\"p\")'); process.exit(1);",
        # a real FAIL early in a very large log (more than a pipe buffer after it), then a timeout: not retried
        "wrong": "console.log('FAIL  a check | 3 !== 4'); for (let i = 0; i < 20000; i++) console.log('PASS  filler ' + i + ' '.repeat(40));\n"
        f"console.log('FAIL  another | error: E2E-TIMEOUT x'); console.error('Error: {hang}'); process.exit(1);",
        "plain": "console.log('FAIL  a check | 3 !== 4'); process.exit(1);",
        # a timeout swallowed by a check, then an unrelated uncaught error with no FAIL line
        "swallowed": f"console.log('E2E-TIMEOUT: {hang}'); console.error('TypeError: x is not a function'); process.exit(1);",
        "watchdog": f"console.log('E2E-TIMEOUT: {hang}'); console.log('FAIL  a | E2E-TIMEOUT y'); console.error('STOPPED: watchdog'); process.exit(1);",
    }
    stubs["watchdog"] = stubs["watchdog"].replace("console.error('STOPPED", "console.log('STOPPED")
    root, site = _layout(tmp_path, stubs, list(stubs), [])
    r, calls = _run(root, "--site", str(site), "--out", str(tmp_path / "out"), tmp_path=tmp_path)
    names = [c["name"] for c in calls]
    counts = {n: names.count(n) for n in stubs}
    assert counts == {"smoke": 1, "flaky": 2, "caught": 2, "wrong": 1, "plain": 1, "swallowed": 1, "watchdog": 1}, counts
    assert "RETRIED  flaky: attempt 1 failed only because a Playwright call hung" in r.stdout
    assert not any(f"RETRIED  {n}" in r.stdout for n in ("wrong", "plain", "swallowed", "watchdog"))
    rows = [line.split("\t") for line in (tmp_path / "out/summary.tsv").read_text().splitlines()]
    assert {f[0]: f[1] for f in rows} == {"smoke": "PASS", "flaky": "PASS", "caught": "PASS", "wrong": "FAIL", "plain": "FAIL", "swallowed": "FAIL", "watchdog": "FAIL"}
    assert {f[0] for f in rows if len(f) > 5 and f[5] == "retried"} == {"flaky", "caught"}
    assert (tmp_path / "out/flaky.try1.log").is_file() and "RETRIED once" in r.stdout
    assert "retried once after a hung Playwright call" in r.stdout.splitlines()[-1] and ", 2 retried once" in r.stdout
    (tmp_path / "record.jsonl.caught").unlink()  # E2E_RETRY=0 turns the retry off: the first failure stands
    r, calls = _run(root, "--site", str(site), "--out", str(tmp_path / "out3"), "--only", "caught", tmp_path=tmp_path, env={"E2E_RETRY": "0"})
    assert [c["name"] for c in calls] == ["caught"] and r.returncode == 1


@needs_bash
@needs_node
def test_runner_does_not_retry_after_the_time_limit(tmp_path):
    stubs = {"smoke": "process.exit(0);", "slow": "console.log('FAIL  c | E2E-TIMEOUT x'); await new Promise((r) => setTimeout(r, 30000));"}
    root, site = _layout(tmp_path, stubs, list(stubs), [])
    r, calls = _run(root, "--site", str(site), "--out", str(tmp_path / "o"), "--timeout", "2", tmp_path=tmp_path)
    assert [c["name"] for c in calls] == ["smoke", "slow"] and "RETRIED" not in r.stdout


@needs_bash
@needs_node
def test_runner_failures_timeouts_only_and_all(layout, tmp_path):
    root, site = layout
    env = {"FAIL_ALPHA": "1", "ZETA_SLEEP": "30"}
    r, calls = _run(root, "--site", str(site), "--out", str(tmp_path / "o1"), "--timeout", "2", tmp_path=tmp_path, env=env)
    assert r.returncode == 1
    rows = {f[0]: f[1] for f in (line.split("\t") for line in (tmp_path / "o1/summary.tsv").read_text().splitlines())}
    assert rows == {"smoke": "PASS", "alpha": "FAIL", "beta": "PASS", "zeta": "TIMEOUT"}
    assert "2 of 4 passed, 2 failed" in r.stdout
    r, calls = _run(root, "--site", str(site), "--out", str(tmp_path / "o2"), "--only", "diag,beta_test.mjs,smoke", tmp_path=tmp_path)
    assert r.returncode == 0 and [c["name"] for c in calls] == ["smoke", "beta", "diag"]  # the fixed order, manual included
    r, calls = _run(root, "--site", str(site), "--out", str(tmp_path / "o3"), "--all", tmp_path=tmp_path)
    assert r.returncode == 0 and [c["name"] for c in calls] == ["smoke", "alpha", "beta", "diag", "zeta"]


@needs_bash
@needs_node
def test_runner_live_modes(layout, tmp_path):
    root, site = layout
    r, calls = _run(root, "--live", "local", "--site", str(site), "--out", str(tmp_path / "o"), tmp_path=tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    assert [c["name"] for c in calls] == ["smoke"]  # only the tests that read LIVE
    assert re.fullmatch(r"http://127\.0\.0\.1:\d+/", calls[0]["live"]), calls[0]
    r, calls = _run(root, "--live", "http://127.0.0.1:9/", "--out", str(tmp_path / "o2"), tmp_path=tmp_path)
    assert r.returncode == 1 and calls[0]["live"] == "http://127.0.0.1:9/" and calls[0]["site"] is None  # nothing listens there


@needs_bash
@needs_node
def test_runner_rejects_bad_usage_and_unclassified_tests(layout, tmp_path):
    root, _ = layout
    for args, msg in [
        (["--only", "nope"], "no test named 'nope'"),
        (["--only", "alpha", "--live", "local"], "alpha does not support --live"),
        (["--live", "ftp://x"], "--live needs an http(s) URL"),
        (["--timeout", "soon"], "whole number"),
        (["--bogus"], "unknown argument"),
        (["--site", str(tmp_path / "missing")], "holds no assembled site"),
    ]:
        r, calls = _run(root, *args, "--out", str(tmp_path / "o"), tmp_path=tmp_path)
        assert r.returncode == 2 and msg in r.stderr and not calls, (args, r.stderr)
    (root / "demo/test/extra_test.mjs").write_text("process.exit(0);\n")  # a new test that nobody classified
    r, _ = _run(root, "--list", tmp_path=tmp_path)
    assert r.returncode == 1 and ["extra", "unlisted"] in [line.split()[:2] for line in r.stdout.splitlines()]


@needs_bash
@needs_node
def test_runner_survives_an_edit_of_itself_mid_run(tmp_path):
    """bash reads a script as it runs; e2e.sh is one compound command, so an edit or checkout during a long run cannot break it."""
    stubs = {"smoke": "process.exit(0);", "editor": "fs.appendFileSync(env.E2E_SELF, '\\nfi done (( broken\\n'); process.exit(0);", "omega": ""}
    root, site = _layout(tmp_path, stubs, ["smoke", "editor", "omega"], [])
    r, calls = _run(root, "--site", str(site), "--out", str(tmp_path / "o"), tmp_path=tmp_path, env={"E2E_SELF": str(root / "scripts/e2e.sh")})
    assert r.returncode == 0, r.stdout + r.stderr
    assert [c["name"] for c in calls] == ["smoke", "editor", "omega"] and "3 of 3 passed" in r.stdout


# ---- the Slurm wrappers


def _log_text(path, until, seconds=10):
    """The wrappers copy their output into the log through `tee` in a process substitution, which may finish a moment later."""
    deadline = time.monotonic() + seconds
    while True:
        text = path.read_text() if path.exists() else ""
        if until in text or time.monotonic() > deadline:
            return text
        time.sleep(0.1)


def test_slurm_scripts_follow_the_group_rules():
    e2e, gpu = ((ROOT / "scripts/slurm" / f).read_text() for f in ("e2e.sbatch", "gpu_bench.sbatch"))
    for s in (e2e, gpu):
        assert "umask 027" in s and "#SBATCH -o /tmp/" in s  # Slurm's own log never lands in the checkout
        assert not re.search(r"node\d{3,4}|/orcd/|/home/", s)  # no node names or personal paths (security review F13)
    assert "#SBATCH -p mit_normal\n" in e2e and "gres" not in e2e  # a CPU partition
    g = gpu.index('python3 "$GUARD"')  # the allocation guard runs before any GPU work and stops the job if it refuses
    assert gpu[g:].startswith('python3 "$GUARD" || {') and "exit 1; }" in gpu[g : g + 120]
    assert all(gpu.index(c) > g for c in ("nvidia-smi", "node scripts/model_gates/gpu_time.mjs", "node demo/test/", "scripts/e2e.sh --only"))


@needs_bash
@needs_node
def test_e2e_sbatch_runs_the_suite_with_logs_outside_the_checkout(layout, tmp_path):
    root, site = layout
    logs = tmp_path / "logs"
    env = {**os.environ, "E2E_REPO": str(root), "E2E_LOG_DIR": str(logs), "SLURM_JOB_ID": "4242", "RECORD": str(tmp_path / "rec")}
    cmd = ["bash", str(ROOT / "scripts/slurm/e2e.sbatch"), "--site", str(site)]
    r = subprocess.run(cmd, check=False, capture_output=True, text=True, env=env)
    assert r.returncode == 0, r.stdout + r.stderr
    assert (logs / "e2e-4242/summary.tsv").read_text().count("PASS") == 4
    assert "e2e job 4242 exit 0" in _log_text(logs / "e2e-4242.log", "exit 0")
    assert not list(root.glob("**/*.log"))


@needs_bash
def test_gpu_bench_stops_when_the_guard_refuses(layout, tmp_path):
    root, _ = layout
    guard = tmp_path / "guard.py"
    guard.write_text("import sys\nprint('GPU 1 is not in this job')\nsys.exit(1)\n")
    logs = tmp_path / "logs"
    env = {**os.environ, "E2E_REPO": str(root), "E2E_LOG_DIR": str(logs), "SLURM_JOB_ID": "77", "HWSEG_ALLOC_GUARD": str(guard)}
    r = subprocess.run(["bash", str(ROOT / "scripts/slurm/gpu_bench.sbatch")], check=False, capture_output=True, text=True, env=env)
    log = _log_text(logs / "gpu-bench-77.log", "nothing was run")
    assert r.returncode == 1 and "refused this node: nothing was run" in log and "== 1." not in log


@needs_node
def test_serve_site_serves_only_files_under_the_site(tmp_path):
    import http.client

    site = tmp_path / "site"
    (site / "py").mkdir(parents=True)
    (site / "index.html").write_text("<!doctype html>home")
    (site / "py" / "index.html").write_text("py home")
    (site / "app.mjs").write_text("export {};")
    (tmp_path / "secret.txt").write_text("outside the site")
    p = subprocess.Popen(["node", str(ROOT / "scripts/serve_site.mjs"), str(site)], stdout=subprocess.PIPE, text=True)
    try:
        port = int(re.search(r"http://127\.0\.0\.1:(\d+)/", p.stdout.readline()).group(1))

        def get(path):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
            c.request("GET", path)
            r = c.getresponse()
            return r.status, r.getheader("content-type"), r.read().decode()

        assert get("/") == (200, "text/html; charset=utf-8", "<!doctype html>home")
        assert get("/py/?x=1#y")[2] == "py home" and get("/app.mjs")[1] == "text/javascript"
        for bad in ("/../secret.txt", "/%2e%2e/secret.txt", "/py/../../secret.txt", "/missing.js", "/%E0%A4%A"):
            assert get(bad)[0] == 404, bad
    finally:
        p.terminate()
        p.wait(timeout=10)


@needs_node
def test_gpu_time_harness_starts_its_server_before_the_browser(tmp_path):
    """gpu_time.mjs read the server's port before the server listened (null address); a stub Playwright stops it at launch."""
    pw = tmp_path / "pw" / "node_modules" / "playwright"
    pw.mkdir(parents=True)
    (pw / "index.mjs").write_text("export const chromium = { launch: async () => { console.log('LAUNCH'); process.exit(0); } };\n")
    r = subprocess.run(
        ["node", str(ROOT / "scripts/model_gates/gpu_time.mjs"), "swiftshader"],
        check=False, capture_output=True, text=True, env={**os.environ, "PW_DIR": str(tmp_path / "pw")}, timeout=60,
    )
    assert r.returncode == 0 and "LAUNCH" in r.stdout, r.stderr
