"""The weekly test against the newest Neuroglancer (.github/workflows/upstream.yml, issue #311).

The jobs that run Neuroglancer's code get a read-only token and nothing else; the job that writes the issue takes nothing they
wrote as text; the job that proposes the pin checks out nothing. The two steps that write to GitHub run here with a stand-in `gh`.
"""

import importlib.util
import json
import os
import re
import shutil
import stat
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
FLOW = ROOT / ".github/workflows/upstream.yml"
_spec = importlib.util.spec_from_file_location("upstream_report", ROOT / "scripts/upstream_report.py")
report = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(report)

NEW, PIN, GOOD = "a" * 40, "b" * 40, "c" * 40
ENV = {
    "COMMIT": NEW, "PIN": PIN, "LAST_GOOD": GOOD, "AHEAD": "17", "BUILD": "success", "E2E": "success", "SHARDS": "2",
    "GITHUB_SERVER_URL": "https://github.com", "GITHUB_REPOSITORY": "sensein/allineate", "GITHUB_RUN_ID": "12",
}  # fmt: skip
needs_tools = pytest.mark.skipif(not (shutil.which("bash") and shutil.which("jq")), reason="needs bash and jq")


def jobs():
    return yaml.safe_load(FLOW.read_text())["jobs"]


def step(job, name):
    return next(s for s in jobs()[job]["steps"] if s.get("name", "").startswith(name))


def results(tmp_path, stage="done", rows=(("smoke", "PASS"), ("trace", "PASS"))):
    (tmp_path / "upstream-build").mkdir()
    (tmp_path / "upstream-build/stage.txt").write_text(stage + "\n")
    for k, (name, status) in enumerate(rows, 1):
        (tmp_path / f"upstream-e2e-{k}").mkdir()
        (tmp_path / f"upstream-e2e-{k}/summary.tsv").write_text(f"{name}\t{status}\t{int(status != 'PASS')}\t9\tci\t\n")
    return tmp_path


# ---- the text


def test_all_well_names_the_new_last_good_commit(tmp_path):
    body, green = report.text(results(tmp_path), ENV)
    assert green and "every patch, check and browser test passed" in body
    assert f"/compare/{GOOD}...{NEW}" in body and "17 commits" in body
    assert report.last_good(body) == NEW


@pytest.mark.parametrize("patch", report.PATCHES)
def test_a_patch_that_does_not_apply_is_named_and_the_last_good_commit_stays(tmp_path, patch):
    body, green = report.text(results(tmp_path, f"patch {patch}", ()), {**ENV, "BUILD": "failure", "E2E": "skipped"})
    assert not green and f"`scripts/neuroglancer/{patch}` does not apply" in body
    assert report.last_good(body) == GOOD


def test_every_step_of_the_build_script_is_known_and_the_other_way_round():
    script = (ROOT / "scripts/build_neuroglancer.sh").read_text()
    said = {s.strip('"') for s in re.findall(r'^\s*stage ("[^"$]+"|\w+)$', script, re.M)}
    assert said | {f"patch {p}" for p in report.PATCHES} == set(report.STAGES)
    assert {p.name for p in (ROOT / "scripts/neuroglancer").glob("*.patch")} == set(report.PATCHES)


def test_browser_tests_that_fail_or_say_nothing_are_named(tmp_path):
    got = results(tmp_path, rows=(("smoke", "PASS"), ("trace", "FAIL")))
    body, green = report.text(got, {**ENV, "E2E": "failure", "SHARDS": "3"})
    assert not green and "Browser test **trace** failed." in body and "shard 3: no result" in body and "smoke" not in body


def test_nothing_the_build_or_the_tests_wrote_gets_through_as_text(tmp_path):
    evil = "@octocat [x](https://evil.example) `y` <img> #1"
    body, green = report.text(results(tmp_path, evil, ()), {**ENV, "BUILD": "failure"})
    assert not green and "octocat" not in body and "did not say where" in body
    other = tmp_path / "two"
    other.mkdir()
    body, _ = report.text(results(other, rows=((evil, "FAIL"), ("a", "PASS"))), {**ENV, "E2E": "failure"})
    assert "@octocat" not in body and "evil.example" not in body and "<img" not in body and "#1" not in body


def test_a_cancelled_or_empty_run_is_not_green(tmp_path):
    assert report.failures(results(tmp_path), {**ENV, "E2E": "cancelled"})
    assert report.failures(tmp_path / "none", {**ENV, "SHARDS": ""})


def test_only_full_shas_are_taken():
    with pytest.raises(SystemExit):
        report.text(ROOT, {**ENV, "LAST_GOOD": "main"})
    assert report.last_good("<!-- last good: abc -->") is None


# ---- the rules


def test_the_jobs_that_run_neuroglancers_code_can_only_read():
    for name in ("find", "build", "e2e"):
        job = jobs()[name]
        assert job.get("permissions", {"contents": "read"}) == {"contents": "read"}
        text = yaml.safe_dump(job)
        assert not re.search(r"secrets\.|github\.token|GITHUB_TOKEN|GH_TOKEN|actions/cache|actions/deploy-pages|pages-artifact|github-pages", text), name
        assert "'cache'" not in text and "cache:" not in text, name
        assert all("--ignore-scripts" in r for r in re.findall(r"npm ci[^\n&]*", text)), name


def test_the_jobs_that_write_run_none_of_it():
    j = jobs()
    assert j["report"]["permissions"] == {"contents": "read", "issues": "write"}
    assert j["propose"]["permissions"] == {"contents": "write", "pull-requests": "write"}
    for name in ("report", "propose"):
        runs = "\n".join(s.get("run", "") for s in j[name]["steps"])
        assert not re.search(r"\bnpm\b|\bnpx\b|\bnode\b|\bbash |\./|assemble_pages|\bpip\b|pr merge", runs), name
        assert "${{" not in runs, f"{name}: a value goes into a script through env, never into its text"
    assert not any("uses" in s for s in j["propose"]["steps"])


def test_no_input_or_output_is_pasted_into_a_script():
    for name, job in jobs().items():
        for s in job["steps"]:
            for used in re.findall(r"\$\{\{(.*?)\}\}", s.get("run", "")):
                assert used.strip() == "matrix.shard", f"{name}: {used}"


def test_the_issue_and_the_pin_belong_to_the_weekly_run_on_main():
    j = jobs()
    assert "needs.find.outputs.weekly == 'true'" in step("report", "Keep the one issue")["if"]
    assert "needs.find.outputs.weekly == 'true'" in j["propose"]["if"] and "outputs.green == 'true'" in j["propose"]["if"]
    assert '"$REF" = refs/heads/main' in step("find", "The newest commit")["run"]
    assert "pull_request" not in FLOW.read_text().split("jobs:")[0]


def test_it_runs_the_tests_of_ci():
    want: dict[int, list[str]] = {}
    for s in yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]["e2e_shards"]["steps"]:
        test = re.search(r"demo/test/([\w-]+)_test\.mjs", str(s.get("run", "")))
        if test:
            want.setdefault(int(re.search(r"matrix\.shard == (\d+)", s["if"]).group(1)), []).append(test.group(1))
    assert sorted(want) == jobs()["e2e"]["strategy"]["matrix"]["shard"]
    assert str(len(want)) == step("report", "The text")["env"]["SHARDS"]
    f = re.search(r"^shards\(\) \{.*?^\}", (ROOT / "scripts/e2e.sh").read_text(), re.S | re.M).group(0)
    r = subprocess.run(["bash", "-c", f"{f}\nshards"], env={**os.environ, "CI_YML": str(ROOT / ".github/workflows/ci.yml")},
                       check=True, capture_output=True, text=True)  # fmt: skip
    got: dict[int, list[str]] = {}
    for line in r.stdout.splitlines():
        got.setdefault(int(line.split()[0]), []).append(line.split()[1])
    assert got == want


def test_the_tests_of_a_shard_have_the_settings_of_ci():
    # without COVER the runtime test runs the slowest model as well, and its time runs out (#342)
    f = re.search(r"^settings_of\(\) \{.*?^\}", (ROOT / "scripts/e2e.sh").read_text(), re.S | re.M).group(0)
    e2e = (ROOT / "scripts/e2e.sh").read_text()   # what the step sets comes last, so nothing takes it back
    assert e2e.index("vars+=(E2E_TEST_MINUTES=0)") < e2e.index('vars+=("${set_here[@]}")') < e2e.index('run_test "$n"')
    seen: dict[str, dict[str, str]] = {}
    for s in yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]["e2e_shards"]["steps"]:
        test = re.search(r"demo/test/([\w-]+)_test\.mjs", str(s.get("run", "")))
        if not test:
            continue
        want = {k: str(v) for k, v in s.get("env", {}).items() if "${{" not in str(v)}
        r = subprocess.run(["bash", "-c", f'{f}\nsettings_of "$1"', "-", test.group(1)], env={**os.environ, "CI_YML": str(ROOT / ".github/workflows/ci.yml")},
                           check=True, capture_output=True, text=True)  # fmt: skip
        got = dict(x.split("=", 1) for x in r.stdout.splitlines())
        assert got == want, test.group(1)
        seen[test.group(1)] = got
    assert seen["runtime"] == {"COVER": "hier_regions@66@240x320", "E2E_TEST_MINUTES": "12"} and seen["py_demos"] == {"STAINS": "YO,NN", "PS": "150,1.2"}


# ---- the steps that write, with a stand-in for gh

GH = r"""#!/usr/bin/env python3
import json, os, re, sys
a = sys.argv[1:]
state = json.load(open(os.environ["STATE"]))
def opt(n): return a[a.index(n) + 1] if n in a else None
body = open(opt("--body-file")).read() if opt("--body-file") else None
sent = sys.stdin.read() if "--input" in a else None
state["calls"].append({"args": a, "body": body, "sent": json.loads(sent) if sent else None})
json.dump(state, open(os.environ["STATE"], "w"))
if a[0] == "api":
    p = a[1].split("/", 3)[3]
    if p == "git/ref/heads/main": print("d" * 40)
    elif p.startswith("commits/"):
        if state["branch"] is None: sys.exit(1)
        print(state["branch"])
    elif p.startswith("contents/"): sys.stdout.write(open(os.path.join(os.environ["REPO"], p[9:].split("?")[0])).read())
    elif p.startswith("git/trees/"): print(json.dumps({"tree": [{"path": "scripts/build_neuroglancer.sh", "mode": "100755"}, {"path": "demo/credits.json", "mode": "100644"}, {"path": "CITATION.cff", "mode": "100644"}]}))
    elif p == "git/trees": print("e" * 40)
    elif p == "git/commits": print("f" * 40)
elif a[:2] == ["pr", "list"] and state.get("pr"): print(state["pr"])
"""


def write_step(tmp_path, job, name, env, **state):
    gh = tmp_path / "bin/gh"
    gh.parent.mkdir(exist_ok=True)
    gh.write_text(GH)
    gh.chmod(gh.stat().st_mode | stat.S_IEXEC)
    store = tmp_path / "state.json"
    store.write_text(json.dumps({"calls": [], "branch": None, **state}))
    env = {**os.environ, "PATH": f"{gh.parent}:{os.environ['PATH']}", "STATE": str(store), "REPO": str(ROOT), "RUNNER_TEMP": str(tmp_path),
           "GH_REPO": "sensein/allineate", "GITHUB_RUN_ID": "12", **env}  # fmt: skip
    r = subprocess.run(["bash", "-e", "-c", step(job, name)["run"]], check=False, env=env, cwd=tmp_path, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return json.loads(store.read_text())["calls"]


@needs_tools
@pytest.mark.parametrize(
    ("green", "number", "state", "want"),
    [
        ("false", "", "", ["create"]),
        ("false", "7", "OPEN", ["edit"]),
        ("false", "7", "CLOSED", ["edit", "reopen"]),
        ("true", "7", "OPEN", ["edit", "close"]),
        ("true", "7", "CLOSED", ["edit"]),
        ("true", "", "", []),
    ],
)
def test_there_is_one_issue(tmp_path, green, number, state, want):
    (tmp_path / "issue.md").write_text("text\n")
    calls = write_step(tmp_path, "report", "Keep the one issue", {"GREEN": green, "N": number, "WAS": state, "TITLE": "t"})
    assert [c["args"][1] for c in calls] == want


def pin():
    return re.search(r"NG_COMMIT:-([0-9a-f]{40})", (ROOT / "scripts/build_neuroglancer.sh").read_text()).group(1)


PROPOSE = {"COMMIT": NEW, "BRANCH": "neuroglancer-pin", "TITLE": "Neuroglancer: pin the newest version"}


@needs_tools
def test_the_new_pin_is_one_commit_that_changes_only_the_pin(tmp_path):
    calls = write_step(tmp_path, "propose", "The pull request", {**PROPOSE, "PIN": pin()})
    tree = next(c["sent"] for c in calls if c["args"][1].endswith("/git/trees"))
    assert tree["base_tree"] == "d" * 40
    assert [(t["path"], t["mode"]) for t in tree["tree"]] == [
        ("scripts/build_neuroglancer.sh", "100755"), ("demo/credits.json", "100644"), ("CITATION.cff", "100644")]  # fmt: skip
    for t in tree["tree"]:
        assert t["content"] == (ROOT / t["path"]).read_text().replace(pin(), NEW)
    assert next(c["sent"] for c in calls if c["args"][1].endswith("/git/commits"))["parents"] == ["d" * 40]
    assert any("ref=refs/heads/neuroglancer-pin" in c["args"] for c in calls)
    made = calls[-1]
    assert made["args"][:2] == ["pr", "create"] and f"/compare/{pin()}...{NEW}" in made["body"] and "Part of #311" in made["body"]


@needs_tools
def test_an_open_proposal_is_renewed_and_a_persons_work_left_alone(tmp_path):
    calls = write_step(tmp_path, "propose", "The pull request", {**PROPOSE, "PIN": pin()}, branch=PROPOSE["TITLE"] + " (x)", pr=9)
    assert calls[-1]["args"][:3] == ["pr", "edit", "9"] and any("PATCH" in c["args"] for c in calls)
    calls = write_step(tmp_path, "propose", "The pull request", {**PROPOSE, "PIN": pin()}, branch="Fix the patch for it")
    assert len(calls) == 2
