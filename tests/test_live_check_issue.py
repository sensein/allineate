"""The nightly live check's failure issue holds only the run link and check names, made inert (security review #26, L4 / F10).

Unit tests of scripts/live_check_issue.py, and an integration test that runs the issue step of
.github/workflows/live-check.yml with a stand-in `gh` and checks the text it would post.
"""

import importlib.util
import json
import os
import re
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("live_check_issue", ROOT / "scripts" / "live_check_issue.py")
lci = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(lci)

HOSTILE = [
    "```\n@octocat closed the fence ``` and pinged @sensein/maintainers",
    "[click me](https://evil.example/x) <img src=x onerror=alert(1)> www.evil.example",
    "**bold** _it_ ~~gone~~ | a | table | #1 closes #2 ! ![img](x.png)",
    "user@example.com https://x.example:8080/a?b=c `code` \\` \r\n- [ ] task",
    "\u202e\u200bＡ＠ｂ fullwidth and bidi",
]
RUN = "https://github.com/sensein/allineate/actions/runs/123456"
ENV = {"GITHUB_SERVER_URL": "https://github.com", "GITHUB_REPOSITORY": "sensein/allineate", "GITHUB_RUN_ID": "123456"}
FORBIDDEN = set("`@#[]<>*~|!.:/\\\r\n\t") - {"\\"}  # an escaped underscore (\_) is the only backslash allowed


def assert_inert(text):
    """No character that could start a code span or fence, mention, reference, link, autolink, image, HTML or emphasis."""
    bad = sorted({c for c in text if c in FORBIDDEN or ord(c) > 126})
    assert not bad, f"unsafe characters {bad!r} in {text!r}"
    assert "\\" not in text.replace("\\_", ""), text


@pytest.mark.parametrize("name", HOSTILE)
def test_inert_names_are_plain_words(name):
    out = lci.inert(name)
    assert out and len(out) <= lci.MAX_NAME + 20
    assert_inert(out)


def test_inert_keeps_ordinary_check_names():
    assert lci.inert("hello demo runs on the default view") == "hello demo runs on the default view"
    assert lci.inert("sidebar has subject, stain and sample choices") == "sidebar has subject, stain and sample choices"
    assert lci.inert("Python demo 03_blobs (DoG) finds blobs") == "Python demo 03\\_blobs (DoG) finds blobs"
    assert lci.inert("```@#") == "(unnamed)"
    assert lci.inert("- leading dash makes no nested list") == "leading dash makes no nested list"


def test_run_url_only_from_well_formed_values():
    assert lci.run_url(ENV) == RUN
    for k, v in [
        ("GITHUB_REPOSITORY", "sensein/allineate\n@octocat"),
        ("GITHUB_RUN_ID", "12 ```"),
        ("GITHUB_SERVER_URL", "javascript:alert(1)"),
    ]:
        assert lci.run_url({**ENV, k: v}) is None
    assert lci.run_url({}) is None


def _out_dir(tmp_path, rows, results=None, log="```\n@octocat LOGONLY page text\n```"):
    d = tmp_path / "live"
    d.mkdir()
    (d / "summary.tsv").write_text("".join("\t".join(r) + "\n" for r in rows))
    for name, payload in (results or {}).items():
        (d / f"{name}.json").write_text(payload if isinstance(payload, str) else json.dumps(payload))
    (d / "smoke.log").write_text(log)  # page-influenced output: must never reach the issue
    return d


def _check_body(body):
    """First line: the run link. Items: "- <test>: <check>", both parts inert. Everything else: the formatter's fixed lines."""
    lines = body.splitlines()
    assert lines[0] == f"The nightly check of the deployed site failed: {RUN}"
    for line in lines[1:]:
        if line.startswith("- "):
            test, _, check = line[2:].partition(": ")
            assert_inert(test)
            assert_inert(check)
        else:
            assert line in ("", "Failing checks:", lci.FOOTER), line
    assert "LOGONLY" not in body and "```" not in body and "@" not in body


def test_body_lists_failing_checks_from_the_result_files_only(tmp_path):
    checks = [{"name": "page loads and the Neuroglancer hook is ready", "ok": True}] + [{"name": n, "ok": False} for n in HOSTILE]
    d = _out_dir(
        tmp_path,
        [("smoke", "FAIL", "1", "80", "ci"), ("py_demos", "TIMEOUT", "124", "1200", "ci"), ("trace", "PASS", "0", "60", "ci")],
        {"smoke": {"checks": checks}},
    )
    body = lci.body(d, lci.run_url(ENV))
    _check_body(body)
    assert "Neuroglancer hook" not in body  # passing checks are not listed
    assert body.count("\n- smoke: ") == len(HOSTILE)
    assert "- py\\_demos: the test timed out without a list of failed checks (exit code 124)" in body
    assert "trace" not in body


def test_body_without_results_or_with_broken_results(tmp_path):
    d = _out_dir(tmp_path, [("smoke", "FAIL", "1", "3", "ci")], {"smoke": "{not json ``` @octocat"})
    body = lci.body(d, lci.run_url(ENV))
    _check_body(body)
    assert "- smoke: the test failed without a list of failed checks (exit code 1)" in body
    empty = tmp_path / "empty"
    empty.mkdir()
    assert "no test results" in lci.body(empty, None)
    assert "(run link unavailable)" in lci.body(empty, None)


def test_body_caps_the_number_of_lines(tmp_path):
    checks = [{"name": f"check {i}", "ok": False} for i in range(200)]
    d = _out_dir(tmp_path, [("smoke", "FAIL", "1", "3", "ci")], {"smoke": {"checks": checks}})
    body = lci.body(d, RUN)
    assert body.count("\n- ") == lci.MAX_LINES + 1 and "and 160 more" in body


# ---- the workflow itself


def _workflow():
    return yaml.safe_load((ROOT / ".github/workflows/live-check.yml").read_text())


def _issue_step():
    steps = _workflow()["jobs"]["live"]["steps"]
    return next(s for s in steps if "issue" in s.get("name", "").lower())


def test_issue_step_posts_the_formatter_output_and_never_the_log():
    step = _issue_step()
    run = step["run"]
    assert "scripts/live_check_issue.py" in run and "--body-file" in run
    assert not re.search(r"\.log|tail |\bcat\b|--body ", run), run
    assert "${{" not in run  # nothing from the event or the page is expanded into the script


@pytest.mark.skipif(shutil.which("bash") is None, reason="needs bash")
@pytest.mark.parametrize("existing", ["", "77"])
def test_issue_step_end_to_end_with_a_stand_in_gh(tmp_path, existing):
    """Run the step's script as Actions would, with a fake `gh` that records what it was asked to post."""
    step = _issue_step()
    runner_temp = tmp_path / "runner"
    runner_temp.mkdir()
    live = _out_dir(runner_temp, [("smoke", "FAIL", "1", "80", "ci")], {"smoke": {"checks": [{"name": HOSTILE[0], "ok": False}]}})
    assert live == runner_temp / "live"
    (runner_temp / "smoke.log").write_text((live / "smoke.log").read_text())  # where the first version of the workflow kept its log
    bindir = tmp_path / "bin"
    bindir.mkdir()
    rec = tmp_path / "gh-calls"
    gh = bindir / "gh"
    gh.write_text(
        "#!/bin/bash\n"
        f'printf "%s\\n" "$*" >> "{rec}"\n'
        'if [ "$1 $2" = "issue list" ]; then echo "$FAKE_EXISTING"; exit 0; fi\n'
        'while [ $# -gt 0 ]; do\n'
        f'  case "$1" in --body-file) cat "$2" > "{rec}.body" ;; --body) printf "%s" "$2" > "{rec}.body" ;; esac; shift\n'
        "done\n"
    )
    gh.chmod(gh.stat().st_mode | stat.S_IEXEC)
    env = {
        **os.environ,
        **ENV,
        "PATH": f"{bindir}{os.pathsep}{os.environ['PATH']}",
        "RUNNER_TEMP": str(runner_temp),
        "FAKE_EXISTING": existing,
        "GH_TOKEN": "x",
    }
    env.update({k: str(v) for k, v in (step.get("env") or {}).items() if "${{" not in str(v)})
    env["PATH"] = f"{Path(sys.executable).parent}{os.pathsep}{env['PATH']}"  # python3 = the interpreter running the tests
    # the shell Actions uses: `bash -e {0}` when the step names none, `bash --noprofile --norc -eo pipefail {0}` for shell: bash
    shell = ["bash", "--noprofile", "--norc", "-eo", "pipefail"] if step.get("shell") == "bash" else ["bash", "-e"]
    r = subprocess.run([*shell, "-c", step["run"]], check=False, cwd=ROOT, env=env, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    calls = rec.read_text()
    assert ("issue comment 77" in calls) == bool(existing) and ("issue create" in calls) == (not existing)
    _check_body((tmp_path / "gh-calls.body").read_text())
