"""Pinned CI inputs (security review #26, docs/security/REVIEW.md L4 / L5; F10 = #75).

- Every `uses:` names a full 40-character commit SHA and carries its version as a comment (`@<sha> # v1.2.3`), so a
  moved tag cannot change what runs; Dependabot updates both.
- CI installs Python from uv.lock (`uv sync --locked`), with uv itself checked by SHA-256, and without setup-uv's Actions
  cache, which any job of a run on main could have written (#104).
- Neuroglancer is pinned by a full commit SHA, defined once (scripts/build_neuroglancer.sh). The script checks the pin
  out over whatever an earlier run left (`checkout --force`, `git clean`), refuses short SHAs and names, verifies
  `git rev-parse HEAD` and a clean tree, applies the patches, and runs `npm ci --ignore-scripts`. The build cache key
  covers the pinned commit, Neuroglancer's package-lock.json, the build script and the patches. Where the cache is
  restored and saved (pull request runs only restore it) is tested in test_ci_workflows.py.
The script tests run a copy of it, with stand-in patches and checks, against a local stand-in for the upstream
repository (NG_REMOTE), with a stand-in `npm` and `node` that log what they are asked to do."""
import os
import pathlib
import re
import shutil
import stat
import subprocess

import pytest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
WORKFLOWS = sorted((ROOT / ".github/workflows").glob("*.yml"))
SCRIPT = ROOT / "scripts/build_neuroglancer.sh"
SHA = re.compile(r"[0-9a-f]{40}")
USES_LINE = re.compile(r"^\s*(?:-\s+)?uses:\s*(?P<ref>[^\s#]+)\s*(?:#\s*(?P<comment>.*))?$")
PIN_LINE = re.compile(r'^NG_COMMIT="\$\{NG_COMMIT:-(?P<sha>[0-9a-f]+)\}"$', re.MULTILINE)
NG_CACHE_KEY = ("ng-dist-build-job-${{ steps.ngsrc.outputs.commit }}-${{ hashFiles('build/ng-src/package-lock.json', "
                "'scripts/build_neuroglancer.sh', 'scripts/neuroglancer/**') }}")
needs_git_bash = pytest.mark.skipif(not (shutil.which("git") and shutil.which("bash")), reason="needs git and bash")


def _uses_lines():
    for path in WORKFLOWS:
        for n, line in enumerate(path.read_text().splitlines(), 1):
            m = USES_LINE.match(line)
            if m:
                yield f"{path.name}:{n}", m


def _uses_in_yaml(path):
    for job in yaml.safe_load(path.read_text())["jobs"].values():
        for step in job.get("steps", []):
            if "uses" in step:
                yield step["uses"]


def test_every_action_is_pinned_to_a_full_sha_with_its_version():
    found, bad = [], []
    for where, m in _uses_lines():
        ref = m["ref"].partition("@")[2]
        found.append(m["ref"])
        if not SHA.fullmatch(ref):
            bad.append(f"{where}: {m['ref']} is not pinned to a 40-character commit SHA")
        elif not re.fullmatch(r"v\d+(\.\d+){0,2}", (m["comment"] or "").strip()):
            bad.append(f"{where}: {m['ref']} needs its version as a comment, e.g. '# v1.2.3'")
    assert not bad, "\n".join(bad)
    # the line scan saw every `uses:` that YAML sees (no flow-style step slipped past it)
    assert sorted(found) == sorted(u for p in WORKFLOWS for u in _uses_in_yaml(p)), found
    assert len(found) >= 10


def test_one_sha_per_action_version():
    seen = {}
    for where, m in _uses_lines():
        action, _, sha = m["ref"].partition("@")
        key = (action.split("/")[0] + "/" + action.split("/")[1], m["comment"].strip())   # actions/cache/save is actions/cache
        assert seen.setdefault(key, sha) == sha, f"{where}: {action} {key[1]} pinned to two SHAs: {seen[key]} and {sha}"


def test_python_is_installed_from_the_lock_file():
    jobs = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    steps = jobs["python"]["steps"]
    runs = "\n".join(str(s.get("run", "")) for s in steps)
    sync = re.search(r"^uv sync --locked\b.*$", runs, re.MULTILINE)
    assert sync, runs
    assert "pip install" not in runs, "every Python package comes from uv.lock"
    uv = [s for s in steps if str(s.get("uses", "")).startswith("astral-sh/setup-uv@")]
    assert len(uv) == 1 and uv[0]["with"]["require-checksums"] is True, uv
    assert re.fullmatch(r"\d+\.\d+\.\d+", uv[0]["with"]["version"]), "pin the uv version"
    lock = (ROOT / "uv.lock").read_text()
    # the lock covers the CPU torch CI used to install by hand, from the PyTorch CPU index, for Linux x86_64 / CPython 3.12
    assert re.search(r'name = "torch"\nversion = "[\d.]+\+cpu"\nsource = \{ registry = "https://download.pytorch.org/whl/cpu" \}', lock)
    assert re.search(r"torch-[\d.]+%2Bcpu-cp312-cp312-manylinux_2_28_x86_64\.whl", lock)
    # every runtime dependency of pyproject.toml is in the lock (uv sync --locked also fails in CI if it is stale)
    pyproject = (ROOT / "pyproject.toml").read_text()
    deps = re.search(r"^dependencies = \[(.*?)\]$", pyproject, re.MULTILINE | re.DOTALL)[1]
    for name in re.findall(r'"([A-Za-z0-9_.-]+)', deps):
        assert f'name = "{name.lower()}"' in lock, f"{name} is missing from uv.lock: run uv lock"
    # the ONNX export parity test (#12) gets its packages from the lock too, and fails instead of skipping without them
    assert "--group onnx" in sync[0], sync[0]
    group = re.search(r"^onnx = \[(.*?)\]$", pyproject, re.MULTILINE)[1]
    for name, version in re.findall(r'"([a-z]+)==([\d.]+)"', group):
        assert f'name = "{name}"\nversion = "{version}"\n' in lock, f"{name} {version} is missing from uv.lock: run uv lock"
    assert {"onnx", "onnxruntime", "onnxscript"} <= {n for n, _ in re.findall(r'"([a-z]+)==([\d.]+)"', group)}, group
    pytest_env = [s.get("env") or {} for s in steps if "pytest" in str(s.get("run", ""))]
    assert pytest_env and pytest_env[0].get("ALLINEATE_REQUIRE_ONNX") == "1", pytest_env


def _steps(path):
    for job_id, job in yaml.safe_load(path.read_text())["jobs"].items():
        for step in job.get("steps", []):
            yield job_id, step


def test_no_uv_cache_is_restored_or_saved():
    """setup-uv caches by default ('auto' restores and saves on GitHub-hosted runners) under a predictable key, and any job of
    a run on main can write a cache entry, so the Python job of a run that deploys could install what an earlier job left
    there (#104, review of #82). The cache is off wherever setup-uv runs: every run downloads the locked packages afresh."""
    found = []
    for path in WORKFLOWS:
        for job_id, step in _steps(path):
            if str(step.get("uses", "")).split("@")[0] == "astral-sh/setup-uv":
                found.append(f"{path.name}:{job_id}")
                opts = step.get("with") or {}
                assert opts.get("enable-cache") is False, f"{path.name}:{job_id}: set enable-cache: false (the default caches)"
                assert not {"restore-cache", "save-cache", "cache-python", "cache-local-path"} & set(opts), opts
    assert found == ["ci.yml:python"], found


WEIGHTS_CACHE = ("ci.yml", "e2e_shards", "${{ runner.temp }}/weights", "onnx-weights-${{ steps.weights.outputs.sha256 }}")


def _checks_weights(run):
    """A step that runs fetch_weights.mjs (#109) on the cached directory (not its --sha256 mode, which only prints the key)."""
    return ("fetch_weights.mjs" in run and "--sha256" not in run
            and any(d in run for d in ("$RUNNER_TEMP/weights", "${{ runner.temp }}/weights")))


def _cache_problems(name, jobs):
    """What breaks the cache rule in one workflow's jobs. Two actions/cache entries are allowed:
    - the Neuroglancer build cache in the build job, which only pull request runs restore (test_ci_workflows.py);
    - the ONNX weights of the real-weights CSP test (#109), keyed by the SHA-256 the registry pins, and only where a later
      step of the same job runs fetch_weights.mjs (#109) on that directory. That script checks the size and SHA-256 of what
      the cache restored and downloads again on a mismatch, so an entry written by another job can cost a download but is
      never used.
    setup-python caches nothing, and the build job, whose site is deployed, restores no npm cache (setup-node without `cache`)."""
    bad = []
    for job_id, job in jobs.items():
        steps = job.get("steps", [])
        for i, step in enumerate(steps):
            action, opts = str(step.get("uses", "")).split("@")[0], step.get("with") or {}
            if re.fullmatch(r"actions/cache(/restore|/save)?", action):
                if (name, job_id, opts.get("path")) == ("ci.yml", "build", "build/ng-dist"):
                    continue
                if (name, job_id, opts.get("path"), opts.get("key")) == WEIGHTS_CACHE:
                    later = [str(t.get("run", "")) for t in steps[i + 1:]] if action != "actions/cache/save" else \
                            [str(t.get("run", "")) for t in steps[:i]]
                    if any(_checks_weights(r) for r in later):
                        continue
                    bad.append(f"{name}:{job_id}: the weights cache needs fetch_weights.mjs to check what it restores")
                    continue
                bad.append(f"{name}:{job_id}: unexpected actions/cache entry {opts}")
            if action == "actions/setup-python" and "cache" in opts:
                bad.append(f"{name}:{job_id}: setup-python cache")
            if action == "actions/setup-node" and job_id == "build" and "cache" in opts:
                bad.append(f"{name}:{job_id}: the job that builds the deployed site restores no npm cache")
    return bad


def test_the_only_actions_caches_are_the_neuroglancer_build_and_the_checked_weights():
    bad = []
    for path in WORKFLOWS:
        bad += _cache_problems(path.name, yaml.safe_load(path.read_text())["jobs"])
    assert not bad, "\n".join(bad)


def test_the_cache_rule_refuses_other_caches_and_unchecked_weights():
    """Controls: the rule above trips on a new cache, on the weights cache in another job or under another key, and on a
    weights cache that no fetch_weights.mjs step checks."""
    pin = "@" + "0" * 40
    # the rule keys on the script's name; the workflow runs it from scripts/, which holds it only once #109 lands
    fetch = {"run": 'node fetch_weights.mjs unet3d_tissue fp32 "$RUNNER_TEMP/weights"'}
    weights = {"uses": "actions/cache/restore" + pin, "with": {"path": WEIGHTS_CACHE[2], "key": WEIGHTS_CACHE[3]}}
    assert not _cache_problems("ci.yml", {"e2e_shards": {"steps": [weights, fetch]}})
    assert _cache_problems("ci.yml", {"e2e_shards": {"steps": [weights]}})
    sha_only = {"run": 'node fetch_weights.mjs --sha256 unet3d_tissue fp32 >> "$GITHUB_OUTPUT"'}
    assert _cache_problems("ci.yml", {"e2e_shards": {"steps": [weights, sha_only]}}), "--sha256 checks nothing"
    assert _cache_problems("ci.yml", {"e2e_shards": {"steps": [fetch, weights]}}), "the check must come after the restore"
    assert _cache_problems("ci.yml", {"python": {"steps": [weights, fetch]}})
    other_key = {**weights, "with": {**weights["with"], "key": "onnx-weights-latest"}}
    assert _cache_problems("ci.yml", {"e2e_shards": {"steps": [other_key, fetch]}})
    npm = {"uses": "actions/cache" + pin, "with": {"path": "~/.npm", "key": "npm"}}
    assert _cache_problems("ci.yml", {"js": {"steps": [npm]}})
    assert _cache_problems("ci.yml", {"build": {"steps": [{"uses": "actions/setup-node" + pin, "with": {"cache": "npm"}}]}})
    assert _cache_problems("ci.yml", {"python": {"steps": [{"uses": "actions/setup-python" + pin, "with": {"cache": "pip"}}]}})


def test_checkout_keeps_no_token_where_an_artifact_could_take_it():
    """From actions/checkout v6 on, a persisted token sits in a file under RUNNER_TEMP (git-credentials-*.config, named by an
    includeIf entry in .git/config) instead of in .git/config. Every checkout drops it (persist-credentials: false; v7.0.1
    removes the entry, the extra header and the file after the fetch: test_ci_workflows.py checks the setting), none opts in to
    checking out fork pull request code, and no upload takes the whole of RUNNER_TEMP, where such a file would sit (#104)."""
    uploads = 0
    for path in WORKFLOWS:
        for job_id, step in _steps(path):
            action, opts = str(step.get("uses", "")).split("@")[0], step.get("with") or {}
            if action == "actions/checkout":
                assert opts.get("persist-credentials") is False and "allow-unsafe-pr-checkout" not in opts, (path.name, job_id)
            if action in ("actions/upload-artifact", "actions/upload-pages-artifact"):
                for target in (t.strip() for t in str(opts["path"]).splitlines() if t.strip()):
                    uploads += 1
                    rest = re.sub(r"^(\$\{\{ runner\.temp \}\}|\$RUNNER_TEMP)/", "", target)
                    assert rest != target, f"{path.name}:{job_id}: upload outside RUNNER_TEMP? {target}"
                    leaf = rest.rstrip("/").split("/")[0]
                    assert leaf and (not set(leaf) & set("*?[") or re.fullmatch(r"\*\.(png|json|txt)", leaf)), \
                        f"{path.name}:{job_id}: {target} takes too much of RUNNER_TEMP (checkout's token file lives there)"
    assert uploads >= 5, uploads


def test_neuroglancer_commit_is_a_full_sha_defined_once():
    pins = PIN_LINE.findall(SCRIPT.read_text())
    assert len(pins) == 1 and SHA.fullmatch(pins[0]), pins
    short = pins[0][:7]
    others = [p for p in [*WORKFLOWS, *sorted((ROOT / "scripts").rglob("*")), *sorted((ROOT / "docs/dev").glob("*.md"))]
              if p.is_file() and p != SCRIPT and short in p.read_text(errors="ignore")]
    assert not others, f"the Neuroglancer pin is repeated outside {SCRIPT.name}: {others}"
    for path in WORKFLOWS:
        text = path.read_text()
        if path.name == "upstream.yml":   # the weekly test builds the newest commit instead (issue #311)
            text = text.replace("NG_COMMIT: ${{ needs.find.outputs.commit }}", "")
            text = text.replace("'^NG_COMMIT=.*'", "")
        assert not re.search(r"\bNG_COMMIT\s*[:=]", text), f"{path.name} sets NG_COMMIT; the script holds the pin"


def test_neuroglancer_cache_key_covers_the_pinned_commit_and_the_lock_file():
    jobs = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    keys = []
    for job_id, job in jobs.items():
        steps = job.get("steps", [])
        for i, s in enumerate(steps):
            action = str(s.get("uses", "")).split("@")[0]
            if re.fullmatch(r"actions/cache(/restore|/save)?", action) and "ng-dist" in str(s["with"]["path"]):
                keys.append(s["with"]["key"])
                assert s["with"]["key"] == NG_CACHE_KEY, f"{job_id}: {s['with']['key']}"
                fetch = [t for t in steps[:i] if t.get("id") == "ngsrc"]
                assert fetch and fetch[0]["run"] == "bash scripts/build_neuroglancer.sh --fetch-only", f"{job_id}: {fetch}"
                assert "if" not in fetch[0], "the fetch runs on main too: the save step needs the key"
    assert len(keys) == 2, keys   # the build job's restore and save


# --- scripts/build_neuroglancer.sh against a local stand-in for github.com/google/neuroglancer -------------------------


def _git(*args, cwd=None):
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    ident = ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main"]
    return subprocess.run(["git", *ident, *args], cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout.strip()


def _patch(path, old, new):
    return f"stand-in patch\n\ndiff --git a/{path} b/{path}\n--- a/{path}\n+++ b/{path}\n@@ -1 +1 @@\n-{old}\n+{new}\n"


@pytest.fixture
def upstream(tmp_path):
    """A bare repository with two commits (A, B) and a tag, served over file:// like GitHub serves SHAs."""
    work = tmp_path / "upstream-work"
    (work / "src").mkdir(parents=True)
    _git("init", "-q", cwd=work)
    shas = []
    for name in ("A", "B"):
        (work / "package-lock.json").write_text(f'{{"commit": "{name}"}}\n')
        (work / "package.json").write_text('{"name": "stand-in"}\n')
        (work / ".gitignore").write_text("node_modules/\n")
        (work / "src/annotation.ts").write_text("annotation\n")
        (work / "src/eval.ts").write_text("eval\n")
        (work / "src/codec.ts").write_text("codec\n")
        (work / "src/bar.ts").write_text("bar\n")
        (work / "src/request.ts").write_text("request\n")
        (work / "src/worker.ts").write_text("worker\n")
        _git("add", "-A", cwd=work)
        _git("commit", "-q", "-m", name, cwd=work)
        shas.append(_git("rev-parse", "HEAD", cwd=work))
    _git("tag", "v1", shas[0], cwd=work)
    bare = tmp_path / "upstream.git"
    _git("clone", "-q", "--bare", str(work), str(bare))
    _git("config", "uploadpack.allowReachableSHA1InWant", "true", cwd=bare)
    return {"url": bare.as_uri(), "A": shas[0], "B": shas[1]}


@pytest.fixture
def root(tmp_path):
    """A copy of the script in a stand-in repository root, with stand-in patches and checks (run by the stand-in node)."""
    root = tmp_path / "root"
    (root / "scripts/neuroglancer").mkdir(parents=True)
    shutil.copy(SCRIPT, root / "scripts/build_neuroglancer.sh")
    patches = root / "scripts/neuroglancer"
    (patches / "annotation-to-json.patch").write_text(_patch("src/annotation.ts", "annotation", "annotation patched"))
    (patches / "no-eval.patch").write_text(_patch("src/eval.ts", "eval", "eval patched"))
    (patches / "zarr3-jpegxl.patch").write_text(_patch("src/codec.ts", "codec", "codec patched"))
    (patches / "scale-bar.patch").write_text(_patch("src/bar.ts", "bar", "bar patched"))
    (patches / "server-error-retry.patch").write_text(_patch("src/request.ts", "request", "request patched"))
    (patches / "dropped-requests.patch").write_text(_patch("src/worker.ts", "worker", "worker patched"))
    (patches / "numcodecs-no-eval.patch").write_text(_patch("node_modules/numcodecs/blosc.js", "blosc", "blosc patched"))
    (patches / "no_eval_test.mjs").write_text("")
    (root / "scripts/check_ng_eval.mjs").write_text("")
    return root


def _run(tmp_path, upstream, root, pin, *args):
    """Run the script with a stand-in npm and node. Each call is logged with the state of the files it would read."""
    bindir = tmp_path / "bin"
    bindir.mkdir(exist_ok=True)
    log, src = tmp_path / "calls", tmp_path / "ng-src"
    state = f'annotation=$(cat "{src}/src/annotation.ts") eval=$(cat "{src}/src/eval.ts")'
    state += f' blosc=$(cat "{src}/node_modules/numcodecs/blosc.js" 2>/dev/null)'
    npm = bindir / "npm"   # npm ci starts from an empty node_modules, as the real one does
    npm.write_text(f'#!/bin/bash\nif [ "$1" = ci ]; then rm -rf node_modules; mkdir -p node_modules/numcodecs; '
                   f'echo blosc > node_modules/numcodecs/blosc.js; fi\nprintf "%s\\n" "npm $* | {state}" >> "{log}"\n')
    node = bindir / "node"
    node.write_text(f'#!/bin/bash\nprintf "%s\\n" "node $* | {state}" >> "{log}"\n')
    for f in (npm, node):
        f.chmod(f.stat().st_mode | stat.S_IEXEC)
    out = tmp_path / "github-output"
    env = {**os.environ, "PATH": f"{bindir}{os.pathsep}{os.environ['PATH']}", "NG_COMMIT": pin, "NG_REMOTE": upstream["url"],
           "NG_SRC": str(src), "NG_DIST": str(tmp_path / "ng-dist"), "GITHUB_OUTPUT": str(out),
           "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    r = subprocess.run(["bash", str(root / "scripts/build_neuroglancer.sh"), *args], check=False, env=env,
                       capture_output=True, text=True, timeout=120)
    calls = log.read_text() if log.exists() else ""
    if log.exists():
        log.unlink()
    if out.exists():
        out_text = out.read_text()
        out.unlink()
    else:
        out_text = ""
    return r, calls, out_text


@needs_git_bash
def test_build_script_fetches_and_verifies_the_pinned_commit(tmp_path, upstream, root):
    r, calls, out = _run(tmp_path, upstream, root, upstream["A"], "--fetch-only")
    assert r.returncode == 0, r.stderr
    assert _git("rev-parse", "HEAD", cwd=tmp_path / "ng-src") == upstream["A"]
    assert out == f"commit={upstream['A']}\n"
    assert calls == "", "--fetch-only installs and builds nothing"
    assert (tmp_path / "ng-src/src/eval.ts").read_text() == "eval\n", "--fetch-only patches nothing"


@needs_git_bash
def test_build_script_patches_installs_without_install_scripts_tests_builds_and_checks_in_order(tmp_path, upstream, root):
    r, calls, out = _run(tmp_path, upstream, root, upstream["B"])
    assert r.returncode == 0, r.stderr
    src, dist, nm = tmp_path / "ng-src", tmp_path / "ng-dist", root / "scripts/neuroglancer"
    patched = "annotation=annotation patched eval=eval patched"
    assert calls.splitlines() == [
        # the source patches before the install; the numcodecs patch after it, before the equivalence test
        f"npm ci --ignore-scripts --no-audit --no-fund --loglevel=error | {patched} blosc=blosc",
        f"node {nm / 'no_eval_test.mjs'} {src} | {patched} blosc=blosc patched",
        f"npm run build -- --output {dist} | {patched} blosc=blosc patched",
        f"node {root / 'scripts/check_ng_eval.mjs'} {dist} | {patched} blosc=blosc patched",
    ], calls
    assert out == f"commit={upstream['B']}\n"


@needs_git_bash
def test_build_script_runs_again_over_its_own_checkout(tmp_path, upstream, root):
    """A second run discards the first run's patches and untracked files and patches afresh."""
    assert _run(tmp_path, upstream, root, upstream["A"])[0].returncode == 0
    src = tmp_path / "ng-src"
    (src / "package-lock.json").write_text('{"commit": "tampered"}\n')   # a change to a tracked file
    (src / "stray.txt").write_text("left over\n")                         # an untracked file
    r, calls, _ = _run(tmp_path, upstream, root, upstream["A"])
    assert r.returncode == 0, r.stderr
    assert (src / "package-lock.json").read_text() == '{"commit": "A"}\n'
    assert not (src / "stray.txt").exists()
    assert (src / "src/annotation.ts").read_text() == "annotation patched\n", "patched once, not twice"
    assert len(calls.splitlines()) == 4, calls


@needs_git_bash
@pytest.mark.parametrize("pin", ["short", "tag", "branch", "unknown", "blank"])
def test_build_script_refuses_anything_but_a_reachable_full_sha(tmp_path, upstream, root, pin):
    value = {"short": upstream["A"][:7], "tag": "v1", "branch": "main", "unknown": "0" * 40, "blank": " "}[pin]
    r, calls, out = _run(tmp_path, upstream, root, value)
    assert r.returncode != 0 and calls == "" and out == "", (r.stdout, r.stderr)
    if pin != "unknown":
        assert "full 40-character commit SHA" in r.stderr


def _hook(tmp_path, body):
    hook = tmp_path / "ng-src/.git/hooks/post-checkout"
    hook.write_text(f"#!/bin/sh\n{body}\n")
    hook.chmod(hook.stat().st_mode | stat.S_IEXEC)


@needs_git_bash
def test_build_script_fails_when_the_checkout_lands_elsewhere(tmp_path, upstream, root):
    """Whatever moves HEAD (here a post-checkout hook in the source checkout), nothing is built from the wrong commit."""
    assert _run(tmp_path, upstream, root, upstream["A"], "--fetch-only")[0].returncode == 0
    _git("fetch", "-q", upstream["url"], upstream["B"], cwd=tmp_path / "ng-src")
    _hook(tmp_path, f"git update-ref --no-deref HEAD {upstream['B']}")
    r, calls, out = _run(tmp_path, upstream, root, upstream["A"])
    assert r.returncode != 0 and calls == "" and out == ""
    assert f"is at {upstream['B']}, not the pinned {upstream['A']}" in r.stderr


@needs_git_bash
def test_build_script_fails_when_the_tree_is_not_clean_after_checkout(tmp_path, upstream, root):
    """checkout --force discards an earlier run's changes; whatever changes a tracked file after it stops the build."""
    assert _run(tmp_path, upstream, root, upstream["A"], "--fetch-only")[0].returncode == 0
    _hook(tmp_path, 'echo tampered > package-lock.json')
    r, calls, out = _run(tmp_path, upstream, root, upstream["A"])
    assert r.returncode != 0 and calls == "" and out == ""
    assert "local changes to tracked files" in r.stderr


@needs_git_bash
@pytest.mark.parametrize("patch", ["annotation-to-json.patch", "no-eval.patch", "zarr3-jpegxl.patch", "scale-bar.patch", "server-error-retry.patch",
                                   "dropped-requests.patch",
                                   "numcodecs-no-eval.patch"])
def test_build_script_stops_when_a_patch_does_not_apply(tmp_path, upstream, root, patch):
    (root / "scripts/neuroglancer" / patch).write_text(_patch("src/eval.ts", "not what upstream has", "x"))
    r, calls, _ = _run(tmp_path, upstream, root, upstream["A"])
    assert r.returncode != 0, r.stdout
    assert f"scripts/neuroglancer/{patch} does not apply" in r.stderr, r.stderr
    # a source patch stops the build before the install; the numcodecs patch after it, before any check or build
    expected = ["npm ci"] if patch == "numcodecs-no-eval.patch" else []
    assert [c.split(" --")[0] for c in calls.splitlines()] == expected, calls
