"""Pull request previews (scripts/pr_previews.py, .github/workflows/pr-preview.yml; docs/dev/DEPLOY.md "PR previews").

Unit tests of the artifact extraction (sizes checked first; regular files and directories with relative paths only), of
which pull requests get a preview and of the comment text, with a stand-in for the GitHub API. The workflow's guards are in
test_ci_workflows.py."""

import importlib.util
import io
import json
import re
import shutil
import subprocess
import tarfile
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("pr_previews", ROOT / "scripts" / "pr_previews.py")
pp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pp)
REPO = "sensein/allineate"


def _tar(entries):
    """entries: (name, bytes) for files, (name, None) for directories, (name, ('symlink'|'hardlink', target))."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as t:
        for name, data in entries:
            ti = tarfile.TarInfo(name)
            if data is None:
                ti.type = tarfile.DIRTYPE
                t.addfile(ti)
            elif isinstance(data, tuple):
                ti.type = tarfile.SYMTYPE if data[0] == "symlink" else tarfile.LNKTYPE
                ti.linkname = data[1]
                t.addfile(ti)
            else:
                ti.size = len(data)
                t.addfile(ti, io.BytesIO(data))
    return buf.getvalue()


def _zip(path, tar_bytes, name="artifact.tar", extra=()):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(name, tar_bytes)
        for n in extra:
            z.writestr(n, b"x")
    return path


SITE = [(".", None), ("./index.html", b"<html>"), ("./ng", None), ("./ng/index.html", b"ng"), ("./sw.js", b"sw")]


def test_extracts_a_site(tmp_path):
    z = _zip(tmp_path / "a.zip", _tar(SITE))
    n = pp.extract_site(z, tmp_path / "out", skip_previews=False)
    assert n == len(b"<html>ng" + b"sw")
    assert (tmp_path / "out/ng/index.html").read_bytes() == b"ng"


def test_production_leaves_out_its_previews_and_manifest(tmp_path):
    z = _zip(tmp_path / "a.zip", _tar(SITE + [("./pr-12", None), ("./pr-12/index.html", b"old"), ("./pr-previews.json", b"{}"),
                                               ("./pr-notes.txt", b"kept")]))
    pp.extract_site(z, tmp_path / "out", skip_previews=True)
    assert not (tmp_path / "out/pr-12").exists() and not (tmp_path / "out/pr-previews.json").exists()
    assert (tmp_path / "out/pr-notes.txt").exists()


def test_production_leaves_out_its_sandbox(tmp_path):
    z = _zip(tmp_path / "a.zip", _tar(SITE + [("./staging", None), ("./staging/index.html", b"old"), ("./staging.txt", b"kept")]))
    pp.extract_site(z, tmp_path / "out", skip_previews=True)
    assert not (tmp_path / "out/staging").exists() and (tmp_path / "out/staging.txt").exists()


def test_the_page_and_the_script_mean_the_same_folders():
    """packages/core/src/nested-site.ts keeps what these sites store in the browser apart from the live site."""
    page = re.search(r"NESTED_SITE = /\^\(\?:(.+?)\)\\//", (ROOT / "packages/core/src/nested-site.ts").read_text()).group(1)
    assert pp.NESTED_DIR.pattern == f"^(?:{page})$"


@pytest.mark.parametrize("bad", [
    [("../evil.js", b"x")],
    [("./ng/../../evil.js", b"x")],
    [("/etc/evil", b"x")],
    [("./a\\..\\b", b"x")],
    [("./link", ("symlink", "/etc/passwd"))],
    [("./hard", ("hardlink", "index.html"))],
    [("./pr-3", None), ("./pr-3/index.html", b"nested")],   # a preview may not carry previews of its own,
    [("./staging/index.html", b"nested")],                  # nor a sandbox
])
def test_refuses_unsafe_members_before_writing_anything(tmp_path, bad):
    z = _zip(tmp_path / "a.zip", _tar(SITE + bad))
    with pytest.raises(pp.PreviewError):
        pp.extract_site(z, tmp_path / "out", skip_previews=False)
    assert not (tmp_path / "out").exists(), "nothing is written before every member is checked"
    assert not (tmp_path / "evil.js").exists()


def test_refuses_a_zip_with_more_than_the_tar(tmp_path):
    z = _zip(tmp_path / "a.zip", _tar(SITE), extra=["../x"])
    with pytest.raises(pp.PreviewError, match="artifact.tar only"):
        pp.extract_site(z, tmp_path / "out", skip_previews=False)


def test_checks_sizes_before_extracting(tmp_path):
    z = _zip(tmp_path / "a.zip", _tar(SITE + [("./big.bin", b"\0" * 5000)]))
    with pytest.raises(pp.PreviewError, match="MB|more than"):
        pp.extract_site(z, tmp_path / "out", skip_previews=False, max_bytes=4096)
    assert not (tmp_path / "out").exists()


@pytest.mark.parametrize("bad", [
    [("./a", b"x"), ("./a/b", b"y")],            # a file, then a file inside it
    [("./a/b", b"y"), ("./a", b"x")],            # the reverse
    [("./a", None), ("./a", b"x")],              # a directory and a file of one name
    [("./ng/index.html", b"again")],             # a file named twice
])
def test_refuses_name_clashes_before_writing_anything(tmp_path, bad):
    z = _zip(tmp_path / "a.zip", _tar(SITE + bad))
    with pytest.raises(pp.PreviewError, match="twice|both a file and a directory"):
        pp.extract_site(z, tmp_path / "out", skip_previews=False)
    assert not (tmp_path / "out").exists()


def test_comments_quote_nothing_from_the_pull_request(monkeypatch):
    monkeypatch.setenv("GH_REPO", REPO)
    url = "https://sensein.github.io/allineate/"
    live = pp.comment_body("live", url, {"pr": 7, "sha": "a" * 40, "run_id": 99})
    assert live.startswith(pp.MARKER + "\n") and "https://sensein.github.io/allineate/pr-7/" in live
    assert f"https://github.com/{REPO}/actions/runs/99" in live and "aaaaaaaaaaaa" in live and "#68" in live
    assert "separate from the live site's" in live and "shares" not in live, "since #389"
    # a hash that is not a hash is left out
    assert "<img" not in pp.comment_body("live", url, {"pr": 7, "sha": "<img src=x>", "run_id": 99})
    for s in ("budget", "missing", "refused", "removed", "texts", "unfetched"):
        assert pp.comment_body(s, url).startswith(pp.MARKER + "\n")


class FakeGitHub:
    """Stands in for `gh api`: open pull requests, their CI runs and artifacts, and the comments written."""

    def __init__(self, tmp, prs, runs, artifacts, comments=None, closed=(), on_main=None, unpublished=(), branches=("main",)):
        self.tmp, self.prs, self.runs, self.artifacts = tmp, prs, runs, artifacts
        self.on_main = on_main   # commits whose compare with main says "behind" or "identical"; None: every commit
        self.comments = comments or {}
        self.closed = list(closed)
        self.branches = branches
        self.asked = []
        self.unpublished = unpublished   # CI runs on main whose deploy job did not publish
        self.published_at = ["2026-12-20T10:20:00Z"]   # when the others did, once for each attempt that published
        self.files = {}   # what a pull request changes; else a file of the page
        self.unlisted = []   # open pull requests that the list of open ones lacks
        self.writes = []

    def json(self, path, *, paginate=False, method="GET", body=None):
        base = path.split("?")[0]
        self.asked.append(path)
        if base.startswith(f"repos/{REPO}/git/matching-refs/heads/"):   # GitHub gives every branch whose name begins so
            return [{"ref": f"refs/heads/{b}"} for b in self.branches if b.startswith(base.split("/heads/")[1])]
        if method != "GET":
            self.writes.append((method, base, body))
            return {}
        if base.startswith(f"repos/{REPO}/compare/"):
            sha = base.split("/compare/")[1].split("...")[0]
            return {"status": "ahead" if self.on_main is None or sha in self.on_main else "diverged"}
        if base == f"repos/{REPO}/pulls":
            return self.closed if "state=closed" in path else self.prs
        if base.startswith(f"repos/{REPO}/pulls/") and base.split("/")[-1].isdigit():
            return {"state": "open" if int(base.split("/")[-1]) in self.unlisted + [p["number"] for p in self.prs] else "closed"}
        if base.endswith("/files"):
            return [{"filename": n} for n in self.files.get(int(base.split("/")[-2]), ["packages/app/site/shell.js"])]
        if base.endswith("/runs") and "/workflows/" in base:
            branch = path.split("branch=")[1].split("&")[0]
            return {"workflow_runs": [r for r in self.runs if r["head_branch"] == branch and ("event=pull_request" not in path or r["event"] == "pull_request")]}
        if base.endswith("/jobs"):
            assert "filter=all" in path, "every attempt counts"
            assert paginate, "a run that is run again often has more than one page of them"
            done = "skipped" if int(base.split("/")[-2]) in self.unpublished else "success"
            step = lambda c, at: {"name": pp.DEPLOY_STEP, "conclusion": c, "completed_at": at}   # noqa: E731
            return [{"name": "Python tests", "conclusion": "success", "steps": [step("success", "2026-12-31T00:00:00Z")]},
                    *({"name": pp.DEPLOY_JOB, "conclusion": "success", "steps": [step(done, at)]} for at in self.published_at)]
        if base.endswith("/artifacts"):
            run_id, name = int(base.split("/")[-2]), path.split("?name=")[1].split("&")[0]
            return {"artifacts": [a for a in self.artifacts.get(run_id, []) if a["name"] == name]}
        if base.endswith("/comments"):
            return self.comments.get(int(base.split("/")[-2]), [])
        raise AssertionError(path)

    def download(self, path, dest):
        art = int(path.split("/")[-2])
        _zip(dest, _tar(SITE + [("./which.txt", str(art).encode())]))


def _pr(n, branch, repo=REPO, bot=False, draft=False):
    return {"number": n, "draft": draft, "head": {"ref": branch, "sha": f"{n:040x}", "repo": {"full_name": repo}},
            "user": {"type": "Bot" if bot else "User"}}


def _run(rid, branch, n, when, repo=REPO):
    return {"id": rid, "head_branch": branch, "head_sha": f"{n:040x}", "event": "pull_request", "updated_at": when,
            "head_repository": {"full_name": repo}, "pull_requests": [{"number": n}]}


def test_ready_pull_requests_get_the_space_before_drafts_and_the_newest_first(tmp_path, monkeypatch):
    """And a fork's, a bot's and one that changes only texts never get any."""
    monkeypatch.setenv("GH_REPO", REPO)
    prs = [_pr(1, "a"), _pr(2, "b"), _pr(3, "fork", repo="someone/allineate"), _pr(4, "deps", bot=True), _pr(5, "c"), _pr(6, "none"),
           _pr(7, "draft", draft=True), _pr(8, "docs")]
    runs = [_run(11, "a", 1, "2026-12-01T00:00:00Z"), _run(12, "b", 2, "2026-12-03T00:00:00Z"), _run(13, "fork", 3, "2026-12-04T00:00:00Z", repo="someone/allineate"),
            _run(14, "deps", 4, "2026-12-04T00:00:00Z"), _run(15, "c", 5, "2026-12-02T00:00:00Z"), _run(17, "draft", 7, "2026-12-05T00:00:00Z"),
            _run(18, "docs", 8, "2026-12-05T00:00:00Z")]
    arts = {i: [{"id": 100 + i, "name": pp.ARTIFACT, "expired": False, "size_in_bytes": 1}] for i in (11, 12, 13, 14, 15, 17, 18)}
    fake = FakeGitHub(tmp_path, prs, runs, arts)
    fake.files = {8: ["docs/dev/DEPLOY.md", "CONTRIBUTING.md"]}
    monkeypatch.setattr(pp, "gh_json", fake.json)
    monkeypatch.setattr(pp, "gh_download", fake.download)
    collected, manifest, site = tmp_path / "previews", tmp_path / "m.json", tmp_path / "site"
    assert pp.main(["previews", "--out", str(collected), "--manifest", str(manifest)]) == 0
    m = json.loads(manifest.read_text())
    assert [p["pr"] for p in m["previews"]] == [2, 5, 1, 7], m   # the order in which they get the space
    assert {s["pr"]: s["reason"] for s in m["skipped"]} == {6: pp.MISSING, 8: pp.NO_SITE}
    site.mkdir()
    monkeypatch.setattr(pp, "MB", 1)   # sizes in bytes: room for two
    monkeypatch.setattr(pp, "RESERVE_MB", 0)
    monkeypatch.setattr(pp, "TOTAL_MB", pp.tar_bytes(site) + 2 * pp.tar_bytes(collected / "pr-2") + 1)
    assert pp.main(["place", "--previews", str(collected), "--site", str(site), "--manifest", str(manifest)]) == 0
    m = json.loads(manifest.read_text())
    assert [p["pr"] for p in m["previews"]] == [2, 5], m
    assert {s["pr"]: s["reason"] for s in m["skipped"]} == {1: "budget", 6: pp.MISSING, 7: "budget", 8: pp.NO_SITE}
    assert (site / "pr-2/which.txt").read_text() == "112" and (site / "pr-5/which.txt").read_text() == "115"
    assert (collected / "pr-1/index.html").samefile(collected / "pr-7/index.html")   # until then each common file is there once,
    assert all(f.stat().st_nlink == 1 for f in site.rglob("*") if f.is_file())       # in the site it is not: Pages takes no links
    assert sorted(x.name for x in site.iterdir()) == ["pr-2", "pr-5", "pr-previews.json"]
    assert json.loads((site / "pr-previews.json").read_text()) == m


@pytest.mark.parametrize("files, texts", [
    ([{"filename": "docs/design/img/mode-annotate.jpg"}, {"filename": "README.md"}], True),
    ([{"filename": "docs/dev/DEPLOY.md"}, {"filename": "bank-manifests/v1/README.md"}], False),
    ([{"filename": "docs/dev/DEPLOY.md"}, {"filename": "package.json"}], False),
    ([{"filename": "docs/dev/DEPLOY.md", "previous_filename": "packages/app/site/shell.js"}], False),   # moved out of the site
    ([{"filename": "docsite/a.md"}], False),
    ([], False),
])
def test_only_texts(monkeypatch, files, texts):
    monkeypatch.setenv("GH_REPO", REPO)
    monkeypatch.setattr(pp, "gh_json", lambda path, paginate=False: files if paginate and "/pulls/7/files" in path else None)
    assert pp.only_texts(7) is texts


def _setup_collect(tmp_path, monkeypatch, prs, runs, arts, download=None):
    monkeypatch.setenv("GH_REPO", REPO)
    fake = FakeGitHub(tmp_path, prs, runs, arts)
    monkeypatch.setattr(pp, "gh_json", fake.json)
    monkeypatch.setattr(pp, "gh_download", download or fake.download)
    return fake


@pytest.mark.parametrize("prs", [[], [_pr(6, "none")]])
def test_no_previews_still_gives_a_folder_and_a_manifest(tmp_path, monkeypatch, prs):
    """`place` reads the folder: with no open pull request, or none with a site, it still exists and holds the manifest."""
    _setup_collect(tmp_path, monkeypatch, prs, [], {})
    out, manifest = tmp_path / "previews", tmp_path / "m.json"
    assert pp.main(["previews", "--out", str(out), "--manifest", str(manifest)]) == 0
    m = json.loads((out / "pr-previews.json").read_text())
    assert m["previews"] == [] and json.loads(manifest.read_text()) == m
    assert [x.name for x in out.iterdir()] == ["pr-previews.json"]


def _broken(kind):
    def write(path, dest):
        if kind == "not a zip":
            dest.write_bytes(b"not a zip at all")
        elif kind == "corrupt tar":
            _zip(dest, b"\x01" * 2048)
        elif kind == "clash":
            _zip(dest, _tar(SITE + [("./a", b"x"), ("./a/b", b"y")]))
        elif kind in ("encrypted", "unknown compression", "damaged data"):
            z = bytearray(_zip(dest, _tar(SITE)).read_bytes())
            entry, content = z.rfind(b"PK\x01\x02"), 30 + len("artifact.tar")   # the list at the end of a zip; the first file's data
            if kind == "encrypted":
                z[6] |= 1                       # the flag, in the file's header and in the list
                z[entry + 8] |= 1
            elif kind == "unknown compression":
                z[8] = z[entry + 10] = 77       # the method, likewise
            else:
                z[content] = 0xFF               # not the start of deflated data
            dest.write_bytes(z)
        elif kind == "download fails":
            raise pp.PreviewError("download failed: HTTP 500")
        elif kind == "os error":
            raise PermissionError("no space left")
    return write


# ---- right before main publishes: nothing that the live site holds goes missing (#443)

LIVE_SITE = "https://sensein.github.io/allineate/"


class Answer(io.BytesIO):
    """What urlopen gives back; `with` closes it."""


@pytest.fixture
def before_main(tmp_path, monkeypatch):
    """Pull requests 1 and 2 are open, with a copy each, and the live site holds both. Returns the stand-in for GitHub, the live
    site's list, and a function that collects as ci.yml does and says what is there and how long it waited in between."""
    prs = [_pr(1, "a"), _pr(2, "b")]
    runs = [_run(11, "a", 1, "2026-12-01T00:00:00Z"), _run(12, "b", 2, "2026-12-02T00:00:00Z")]
    arts = {i: [{"id": 100 + i, "name": pp.ARTIFACT, "expired": False, "size_in_bytes": 1}] for i in (11, 12)}
    fake = _setup_collect(tmp_path, monkeypatch, prs, runs, arts)
    live = {"previews": [{"pr": 1, "run_id": 11}, {"pr": 2, "run_id": 12}], "skipped": []}
    waits = []
    monkeypatch.setattr(pp.time, "sleep", waits.append)

    def urlopen(url, timeout):
        assert url == LIVE_SITE + "pr-previews.json" and timeout
        return Answer(json.dumps(live).encode())

    monkeypatch.setattr(pp.urllib.request, "urlopen", urlopen)

    def run():
        out, manifest = tmp_path / "previews", tmp_path / "m.json"
        code = pp.main(["previews", "--out", str(out), "--manifest", str(manifest), "--live", LIVE_SITE])
        if code:
            return code, None, waits
        m = json.loads(manifest.read_text())
        assert json.loads((out / "pr-previews.json").read_text()) == m, "`place` reads this one"
        names = sorted(x.name for x in out.iterdir() if x.is_dir())
        assert names == sorted(f"pr-{p['pr']}" for p in m["previews"]) + (["staging"] if "staging" in m else [])
        assert not list(tmp_path.glob("previews-*")), "the other tries are gone"
        return code, names, waits

    return fake, live, run


def _fails(monkeypatch, fake, times, art="/112/"):
    """The download of one copy fails so many times."""
    left = [times]

    def download(path, dest):
        if art in path and left[0]:
            left[0] -= 1
            raise pp.PreviewError("download failed: HTTP 502")
        fake.download(path, dest)

    monkeypatch.setattr(pp, "gh_download", download)


def test_nothing_missing_is_collected_once(before_main, capsys):
    assert before_main[2]() == (0, ["pr-1", "pr-2"], [])
    assert "nothing of the live site is missing" in capsys.readouterr().out


def test_a_failed_download_of_a_live_preview_is_tried_again(before_main, monkeypatch, capsys):
    fake, _, run = before_main
    _fails(monkeypatch, fake, 1)
    assert run() == (0, ["pr-1", "pr-2"], [pp.WAIT_S])
    log = capsys.readouterr()
    assert "on the live site, but missing here: pr-2" in log.out and "Previews missing" not in log.err


def test_an_older_copy_than_the_live_one_is_missing_too(before_main, monkeypatch):
    """GitHub's list of runs can be behind: the first answer has only the run before."""
    fake, live, run = before_main
    fake.runs.insert(0, _run(20, "a", 1, "2026-12-03T00:00:00Z"))
    fake.artifacts[20] = [{"id": 120, "name": pp.ARTIFACT, "expired": False, "size_in_bytes": 1}]
    live["previews"][0]["run_id"] = 20
    lists = []

    def behind(path, **k):
        got = fake.json(path, **k)
        if "/workflows/" in path and "branch=a" in path:
            lists.append(path)
            if len(lists) == 1:
                return {"workflow_runs": [r for r in got["workflow_runs"] if r["id"] != 20]}
        return got

    monkeypatch.setattr(pp, "gh_json", behind)
    code, names, waits = run()
    assert (code, names, waits) == (0, ["pr-1", "pr-2"], [pp.WAIT_S])


def test_a_newer_copy_than_the_live_one_is_not_missing(before_main):
    live = before_main[1]
    live["previews"][0]["run_id"] = 9
    assert before_main[2]() == (0, ["pr-1", "pr-2"], [])


@pytest.mark.parametrize("why", ["closed", "texts", "space", "no branch"])
def test_what_is_gone_on_purpose_is_not_waited_for(before_main, monkeypatch, capsys, why):
    fake, live, run = before_main
    if why == "closed":
        fake.prs.pop()
    elif why == "texts":
        fake.files = {2: ["docs/dev/DEPLOY.md"]}
    elif why == "space":   # a ready pull request comes first, and leaves no room
        fake.prs[1]["draft"] = True
        monkeypatch.setattr(pp, "MB", 1)
        monkeypatch.setattr(pp, "TOTAL_MB", 5000)
        monkeypatch.setattr(pp, "MAX_ARTIFACT_MB", 1 << 30)
        monkeypatch.setattr(pp, "link_same", lambda folder, seen, room: 3000 if room >= 3000 else None)
    else:
        live["staging"] = {"run_id": 5}
    assert run() == (0, ["pr-1", "pr-2"] if why == "no branch" else ["pr-1"], [])
    assert "::warning" not in capsys.readouterr().err, "the live site's list was read, and nothing in it is missing"


@pytest.mark.parametrize("answer", ["open", "no answer"])
def test_an_open_pull_request_that_githubs_list_lacks_is_missing(before_main, monkeypatch, capsys, answer):
    fake, _, run = before_main
    fake.prs.pop()
    if answer == "open":
        fake.unlisted = [2]

    def ask(path, **k):
        if path.endswith("/pulls/2") and answer != "open":
            raise pp.PreviewError("gh api GET failed: HTTP 502")
        return fake.json(path, **k)

    monkeypatch.setattr(pp, "gh_json", ask)
    assert run() == (0, ["pr-1"], [pp.WAIT_S] * (pp.TRIES - 1))
    assert "::warning title=Previews missing::pr-2: on the live site" in capsys.readouterr().err


def test_one_published_while_the_others_are_collected_is_missing(before_main, monkeypatch):
    """The live site's list is asked after collecting: asked before, it would not have the new run yet."""
    fake, live, run = before_main

    def download(path, dest):
        fake.download(path, dest)
        if len(fake.runs) == 2:   # pull request 1 passes CI again and is published, after its older copy was taken
            fake.runs.insert(0, _run(20, "a", 1, "2026-12-03T00:00:00Z"))
            fake.artifacts[20] = [{"id": 120, "name": pp.ARTIFACT, "expired": False, "size_in_bytes": 1}]
            live["previews"][0]["run_id"] = 20

    monkeypatch.setattr(pp, "gh_download", download)
    assert run() == (0, ["pr-1", "pr-2"], [pp.WAIT_S])


def test_the_sandbox_counts_too(before_main):
    fake, live, run = before_main
    live["staging"], fake.branches = {"run_id": 30}, ("main", "staging")   # its run is on no list
    assert run() == (0, ["pr-1", "pr-2"], [pp.WAIT_S] * (pp.TRIES - 1))


def test_after_the_last_try_main_goes_on_with_what_it_has(before_main, monkeypatch, capsys):
    fake, _, run = before_main
    _fails(monkeypatch, fake, 99)
    assert run() == (0, ["pr-1"], [pp.WAIT_S] * (pp.TRIES - 1))
    assert "::warning title=Previews missing::pr-2: on the live site" in capsys.readouterr().err


def test_a_later_try_with_less_is_not_used(before_main, monkeypatch):
    """Pull request 2 can never be fetched, 1 only at first."""
    fake, _, run = before_main
    asked = []

    def download(path, dest):
        asked.append(path)
        if "/112/" in path or sum("/111/" in p for p in asked) > 1:
            raise pp.PreviewError("download failed: HTTP 502")
        fake.download(path, dest)

    monkeypatch.setattr(pp, "gh_download", download)
    assert run() == (0, ["pr-1"], [pp.WAIT_S] * (pp.TRIES - 1))


@pytest.mark.parametrize("answers_again", [True, False])
def test_an_answer_of_github_that_fails_does_not_cost_every_preview(before_main, monkeypatch, answers_again):
    fake, _, run = before_main
    calls = []

    def breaks(path, **k):
        if "/pulls?" in path:
            calls.append(path)
            if len(calls) == 1 or not answers_again:
                raise pp.PreviewError("gh api GET failed: HTTP 502")
        return fake.json(path, **k)

    monkeypatch.setattr(pp, "gh_json", breaks)
    code, names, _ = run()
    assert (code, names) == ((0, ["pr-1", "pr-2"]) if answers_again else (1, None)) and len(calls) == (2 if answers_again else pp.TRIES)


def test_no_try_starts_late(before_main, monkeypatch):
    """The step in ci.yml ends after 10 minutes, and would then have no preview at all."""
    fake, _, run = before_main
    _fails(monkeypatch, fake, 99)
    clock = iter([0, pp.LAST_TRY_S + 1])
    monkeypatch.setattr(pp.time, "monotonic", lambda: next(clock))
    assert run() == (0, ["pr-1"], [])
    assert pp.LAST_TRY_S * 2 + pp.WAIT_S < 600


@pytest.mark.parametrize("answer", [OSError("HTTP Error 404: Not Found"), b"<html>", b"[]", b'{"previews": [{"pr": "x"}]}'])
def test_without_the_live_sites_list_nothing_is_compared(before_main, monkeypatch, capsys, answer):
    fake, _, run = before_main
    _fails(monkeypatch, fake, 99)

    def urlopen(url, timeout):
        if isinstance(answer, Exception):
            raise answer
        return Answer(answer)

    monkeypatch.setattr(pp.urllib.request, "urlopen", urlopen)
    assert run() == (0, ["pr-1"], [])
    assert "::warning title=Previews not compared::the live site's list cannot be read, nothing is compared: " in capsys.readouterr().err


UNREADABLE = {"encrypted": "RuntimeError", "unknown compression": "NotImplementedError", "damaged data": "error"}   # the last is zlib's


@pytest.mark.parametrize("kind", ["not a zip", "corrupt tar", "clash", "download fails", "os error", *UNREADABLE])
def test_one_bad_artifact_skips_only_its_pull_request(tmp_path, monkeypatch, capsys, kind):
    why = pp.UNFETCHED if kind in ("download fails", "os error") else pp.REFUSED   # both while the copy is fetched: not its fault
    prs = [_pr(1, "a"), _pr(2, "b")]
    runs = [_run(11, "a", 1, "2026-12-01T00:00:00Z"), _run(12, "b", 2, "2026-12-02T00:00:00Z")]
    arts = {i: [{"id": 100 + i, "name": pp.ARTIFACT, "expired": False, "size_in_bytes": 1}] for i in (11, 12)}
    fake = _setup_collect(tmp_path, monkeypatch, prs, runs, arts)
    good = fake.download
    monkeypatch.setattr(pp, "gh_download", lambda path, dest: (_broken(kind) if "/112/" in path else good)(path, dest))
    out, manifest = tmp_path / "site", tmp_path / "m.json"
    assert pp.main(["previews", "--out", str(out), "--manifest", str(manifest)]) == 0
    m = json.loads(manifest.read_text())
    assert [p["pr"] for p in m["previews"]] == [1] and m["skipped"] == [{"pr": 2, "reason": why}], m
    log = capsys.readouterr().err
    assert not (out / "pr-2").exists() and f"pr-2: {why}: {UNREADABLE.get(kind, '')}" in log
    assert (out / "pr-1/index.html").exists() and not (out / "pr-2").exists()
    # a warning on the run's page, unless it is one of the script's own checks that refused the copy
    kinds = re.findall(rf"^::warning title=Preview left out::pr-2: {why}, (\w+), see the log$", log, re.MULTILINE)
    assert log.count("::warning") == len(kinds) == (f"{pp.REFUSED}: PreviewError" not in log), log
    assert not kinds or f"{why}: {kinds[0]}: " in log


def test_a_run_without_any_preview_says_so_if_there_should_be_some(tmp_path, monkeypatch, capsys):
    """It ends green, and publishes the live site, whatever left them out: a fault of this script or copies that are gone."""
    prs = [_pr(1, "a"), _pr(2, "b"), _pr(3, "new")]   # no CI run has passed for the last one yet
    runs = [_run(11, "a", 1, "2026-12-01T00:00:00Z"), _run(12, "b", 2, "2026-12-02T00:00:00Z")]
    arts = {i: [{"id": 100 + i, "name": pp.ARTIFACT, "expired": False, "size_in_bytes": 1}] for i in (11, 12)}
    fake = _setup_collect(tmp_path, monkeypatch, prs, runs, arts)

    def warnings():
        assert pp.main(["previews", "--out", str(tmp_path / "site"), "--manifest", str(tmp_path / "m.json")]) == 0
        return [line.split("title=")[1] for line in capsys.readouterr().err.splitlines() if line.startswith("::warning ")]

    none = "No previews::none could be collected, although CI has passed for 2 of the pull requests"
    assert warnings() == []
    shutil.rmtree(tmp_path / "site")
    with monkeypatch.context() as m:
        m.setattr(pp, "link_same", lambda folder, seen: None)   # called with one argument too many: a TypeError for each
        assert warnings() == [f"Preview left out::pr-{n}: artifact refused, TypeError, see the log" for n in (2, 1)] + [none]
    fake.artifacts = {}
    assert warnings() == [none]
    fake.runs = []
    assert warnings() == [], "nothing to show yet"


# ---- the sandbox (#377)


def _staging(rid, n, **kw):
    return {**_run(rid, "staging", n, "2026-12-01T00:00:00Z"), "event": "push", "pull_requests": [], **kw}


def _sandbox(tmp_path, monkeypatch, runs, arts, branches=("main", "staging"), broken=None, on_branch=None, large=None):
    """Collects with one pull request open. Returns what is in the folder, the manifest and the fake."""
    def write(path, dest):
        if f"/{large}/" in path:
            _zip(dest, _tar(SITE + [("./newer.txt", b"x"), ("./large.bin", b"x" * 20000)]))
        else:
            (_broken("damaged data") if f"/{broken}/" in path else fake.download)(path, dest)

    arts = {rid: [{"id": 100 + rid, "name": pp.ARTIFACT, "expired": False}] for rid in arts}
    fake = _setup_collect(tmp_path, monkeypatch, [_pr(1, "a")], [_run(11, "a", 1, "2026-12-01T00:00:00Z"), *runs], arts)
    fake.branches, fake.on_main = branches, on_branch
    monkeypatch.setattr(pp, "gh_download", write)
    out = tmp_path / "previews"
    shutil.rmtree(out, ignore_errors=True)
    assert pp.main(["previews", "--out", str(out), "--manifest", str(tmp_path / "m.json")]) == 0
    m = json.loads((tmp_path / "m.json").read_text())
    assert [p["pr"] for p in m["previews"]] == [1] and (out / "pr-1/which.txt").read_text() == "111", "the preview is there in any case"
    return {f.name: (f / "which.txt").read_text() for f in out.iterdir() if f.is_dir()}, m, fake


def test_the_sandbox_is_the_newest_successful_run_on_staging(tmp_path, monkeypatch):
    runs = [_staging(21, 5), _staging(23, 7, event="workflow_dispatch"), _staging(22, 6),
            _staging(24, 8, event="pull_request"),                                    # the pull request from staging into main
            _staging(25, 9, head_repository={"full_name": "someone/allineate"}),      # a fork's branch of that name
            _staging(26, 10)]                                                         # a commit that is no longer on the branch
    got, m, fake = _sandbox(tmp_path, monkeypatch, runs, [11, 21, 22, 23, 24, 25, 26], on_branch={f"{n:040x}" for n in range(1, 10)})
    assert got == {"pr-1": "111", "staging": "123"}
    assert m["staging"] == {"sha": f"{7:040x}", "run_id": 23, "bytes": m["previews"][0]["bytes"]}
    assert all("status=success" in p for p in fake.asked if "branch=staging" in p), "a run whose tests failed is never shown"


def test_an_older_copy_of_the_sandbox_is_used_when_the_newest_is_missing_or_damaged(tmp_path, monkeypatch, capsys):
    runs = [_staging(21, 5), _staging(22, 6), _staging(23, 7)]
    got, m, _ = _sandbox(tmp_path, monkeypatch, runs, [11, 21, 22], broken=122)
    assert got == {"pr-1": "111", "staging": "121"} and m["staging"]["run_id"] == 21
    log = capsys.readouterr().err
    assert "CI run 23 has no copy" in log and "CI run 22 has no copy" in log and "No sandbox" not in log
    got, m, _ = _sandbox(tmp_path, monkeypatch, runs, [11])   # none left: the rest goes on, and the run says so
    assert got == {"pr-1": "111"} and "staging" not in m
    assert capsys.readouterr().err.count("::warning title=No sandbox::") == 1


@pytest.mark.parametrize("older", [True, False])
def test_nothing_stays_of_a_copy_of_the_sandbox_that_is_too_large(tmp_path, monkeypatch, capsys, older):
    monkeypatch.setattr(pp, "MB", 1)   # sizes in bytes
    monkeypatch.setattr(pp, "TOTAL_MB", 14000)
    got, m, _ = _sandbox(tmp_path, monkeypatch, [_staging(21, 5), _staging(22, 6)], [11, 22] + [21] * older, large=122)
    assert got == {"pr-1": "111"} | ({"staging": "121"} if older else {}) and ("staging" in m) is older
    assert not list((tmp_path / "previews").rglob("newer.txt")) and not list((tmp_path / "previews").rglob("large.bin"))
    assert pp.tar_bytes(tmp_path / "previews") <= 14000   # what ci.yml hands to its build job
    assert ("::warning title=No sandbox::" in capsys.readouterr().err) is not older


def test_only_the_newest_five_runs_on_staging_are_looked_through(tmp_path, monkeypatch):
    got, _, fake = _sandbox(tmp_path, monkeypatch, [_staging(n, n) for n in range(21, 28)], [11, 21, 22])
    assert got == {"pr-1": "111"}
    asked = {int(p.split("/runs/")[1].split("/")[0]) for p in fake.asked if "/artifacts?" in p}
    assert asked - {11} == {23, 24, 25, 26, 27}


@pytest.mark.parametrize("branches", [("main",), ("main", "staging-notes")])
def test_without_a_staging_branch_there_is_no_sandbox(tmp_path, monkeypatch, capsys, branches):
    """Also when it is deleted again: its runs and their copies stay."""
    got, m, fake = _sandbox(tmp_path, monkeypatch, [_staging(21, 5)], [11, 21], branches=branches)
    assert got == {"pr-1": "111"} and set(m) == {"previews", "skipped", "total_mb"}
    assert not any("branch=staging" in p for p in fake.asked) and "::warning" not in capsys.readouterr().err


def test_comments_are_edited_in_place_and_closed_pull_requests_marked_removed(tmp_path, monkeypatch):
    monkeypatch.setenv("GH_REPO", REPO)
    url = "https://sensein.github.io/allineate/"
    live = {"pr": 2, "sha": "b" * 40, "run_id": 12}
    mine = lambda cid, body: {"id": cid, "user": {"login": pp.COMMENTER}, "body": body}   # noqa: E731
    comments = {
        2: [{"id": 1, "user": {"login": "someone"}, "body": pp.MARKER + "\nplanted"}, mine(2, pp.MARKER + "\nold")],
        5: [mine(5, pp.comment_body("budget", url))],    # already says so: not edited
        8: [mine(8, pp.comment_body("live", url, {"pr": 8, "sha": "", "run_id": 3}))],
        9: [],                                           # closed, never had a preview: no comment
    }
    closed = [{"number": 8, "closed_at": "2099-01-01T00:00:00Z", "head": {"repo": {"full_name": REPO}}},
              {"number": 9, "closed_at": "2099-01-01T00:00:00Z", "head": {"repo": {"full_name": REPO}}}]
    fake = FakeGitHub(tmp_path, [], [], {}, comments=comments, closed=closed)
    monkeypatch.setattr(pp, "gh_json", fake.json)
    monkeypatch.setattr(pp, "recently_closed", lambda: [8, 9])
    (tmp_path / "m.json").write_text(json.dumps({"previews": [live], "skipped": [{"pr": 5, "reason": "budget"}, {"pr": 6, "reason": pp.MISSING}]}))
    assert pp.main(["comment", "--manifest", str(tmp_path / "m.json"), "--url", url]) == 0
    assert fake.writes == [
        ("PATCH", f"repos/{REPO}/issues/comments/2", {"body": pp.comment_body("live", url, live)}),   # ours, not the planted one
        ("PATCH", f"repos/{REPO}/issues/comments/8", {"body": pp.comment_body("removed", url)}),
    ]


@pytest.mark.parametrize("why, says", [(pp.REFUSED, "was refused"), (pp.UNFETCHED, "could not be fetched")])
def test_the_comment_says_whose_fault_it_is_that_there_is_no_preview(tmp_path, monkeypatch, why, says):
    monkeypatch.setenv("GH_REPO", REPO)
    fake = FakeGitHub(tmp_path, [], [], {})
    monkeypatch.setattr(pp, "gh_json", fake.json)
    monkeypatch.setattr(pp, "recently_closed", lambda: [])
    (tmp_path / "m.json").write_text(json.dumps({"previews": [], "skipped": [{"pr": 5, "reason": why}]}))
    assert pp.main(["comment", "--manifest", str(tmp_path / "m.json"), "--url", "https://sensein.github.io/allineate/"]) == 0
    assert [w[0] for w in fake.writes] == ["POST"] and says in fake.writes[0][2]["body"]


# ---- deployments (#505)

URL = "https://sensein.github.io/allineate/"
A, B, C = "a" * 40, "b" * 40, "c" * 40


class Deployments:
    """Stands in for GitHub's deployments. The shape of the list is that of a real answer for this repository (environment github-pages, 26
    December 2026)."""

    def __init__(self, page=100):
        self.all, self.calls, self.refuse, self.page = [], [], lambda path, body: False, page

    def add(self, pr, sha, state="SUCCESS", url=None, task=None, at="2099-01-01T00:00:00Z"):
        said = state and {"state": state, "environmentUrl": url or f"{URL}pr-{pr}/", "createdAt": at}
        self.all.append({"databaseId": 1000 + len(self.all), "task": task or f"preview:pr-{pr}", "commitOid": sha, "latestStatus": said or None})

    def json(self, path, *, paginate=False, method="GET", body=None):
        assert method in ("POST", "DELETE"), (method, path)
        if self.refuse(path, body):
            raise pp.PreviewError(f"gh api POST {path} failed: gh: Resource not accessible\nby integration (HTTP 403)")
        if path == "graphql":
            v = body["variables"]
            assert (v["owner"], v["name"], v["environment"]) == ("sensein", "allineate", "preview")
            newest, at = self.all[::-1], int(v["after"] or 0)
            more = at + self.page < len(newest)
            nodes = json.loads(json.dumps(newest[at:at + self.page]))
            return {"data": {"repository": {"deployments": {"pageInfo": {"hasNextPage": more, "endCursor": str(at + self.page)}, "nodes": nodes}}}}
        self.calls.append((path.removeprefix(f"repos/{REPO}/deployments"), body))
        if path == f"repos/{REPO}/deployments":
            self.add(0, body["ref"], state=None, task=body["task"])
            return {"id": self.all[-1]["databaseId"]}
        if method == "DELETE":
            assert body is None
            self.all = [d for d in self.all if path != f"repos/{REPO}/deployments/{d['databaseId']}"]
            return None
        d = next(d for d in self.all if path == f"repos/{REPO}/deployments/{d['databaseId']}/statuses")
        d["latestStatus"] = {"state": body["state"].upper(), "environmentUrl": body.get("environment_url"), "createdAt": "2099-01-01T00:00:00Z"}
        return {"id": 1}

    def online(self):
        return {d["task"]: d["commitOid"] for d in self.all if (d["latestStatus"] or {}).get("state") == "SUCCESS"}


@pytest.fixture
def deployed(tmp_path, monkeypatch):
    """GitHub's deployments, and a run of the command for the previews {pull request: commit} that are online."""
    gh = Deployments()
    monkeypatch.setenv("GH_REPO", REPO)
    monkeypatch.setenv("GITHUB_RUN_ID", "77")
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(tmp_path / "summary.md"))
    monkeypatch.setattr(pp, "gh_json", gh.json)

    def run(previews, skipped=()):
        gh.calls.clear()
        (tmp_path / "summary.md").write_text("")
        entries = [{"pr": n, "sha": sha, "run_id": 500 + n, "bytes": 1} for n, sha in previews.items()]
        (tmp_path / "m.json").write_text(json.dumps({"previews": entries, "skipped": [{"pr": n, "reason": r} for n, r in skipped]}))
        assert pp.main(["deployments", "--manifest", str(tmp_path / "m.json"), "--url", URL]) == 0
        return (tmp_path / "summary.md").read_text()

    gh.run = run
    return gh


def test_a_preview_becomes_a_deployment_of_its_commit(deployed):
    deployed.run({7: A})
    (path, made), (at, status) = deployed.calls
    assert path == "" and at == "/1000/statuses"
    assert (made["ref"], made["environment"], made["task"]) == (A, "preview", "preview:pr-7")
    assert made["auto_merge"] is False and made["required_contexts"] == [], "nothing is merged into the commit, and no check is waited for"
    assert made["transient_environment"] is True and made["production_environment"] is False
    assert status["state"] == "success" and status["auto_inactive"] is False, "those of the other pull requests stay"
    assert status["environment_url"] == f"{URL}pr-7/" and status["log_url"] == f"https://github.com/{REPO}/actions/runs/77"
    assert max(len(made["description"]), len(status["description"])) <= 140, "GitHub's limit for a status"


def test_the_same_commit_again_writes_nothing(deployed):
    deployed.run({7: A, 8: B})
    deployed.run({7: A, 8: B})
    assert deployed.calls == []


def test_a_new_commit_ends_only_the_older_deployment_of_its_pull_request(deployed):
    deployed.run({7: A, 8: B})
    deployed.run({7: C, 8: B})
    assert [(p, b.get("state")) for p, b in deployed.calls] == [("", None), ("/1002/statuses", "success"), ("/1000/statuses", "inactive")]
    assert deployed.online() == {"preview:pr-7": C, "preview:pr-8": B}


@pytest.mark.parametrize("skipped", [(), [(7, "budget")]], ids=["closed", "no space left"])
def test_a_preview_that_is_not_online_any_more_is_inactive_once(deployed, skipped):
    deployed.run({7: A, 8: B})
    deployed.run({8: B}, skipped)
    assert [(p, b["state"]) for p, b in deployed.calls] == [("/1000/statuses", "inactive")]
    deployed.run({8: B}, skipped)
    assert deployed.calls == []
    deployed.run({7: A, 8: B})   # opened again, or there is space again: the same commit gets a new one
    assert deployed.online() == {"preview:pr-7": A, "preview:pr-8": B} and len(deployed.all) == 3


def test_without_a_preview_there_is_no_deployment_and_the_summary_says_why(deployed):
    text = deployed.run({}, [(5, pp.NO_SITE), (6, pp.MISSING), (9, "<img src=x>")])
    assert deployed.calls == [] and "changes only texts" in text and "no successful CI run" in text
    assert "<img" not in text and "| [#9](https://github.com/sensein/allineate/pull/9) | not deployed |" in text
    assert "None: no open pull request has one." in deployed.run({})


def test_the_summary_lists_the_links_the_newest_pull_request_first(deployed):
    text = deployed.run({7: A, 12: B}, [(9, "budget")])
    rows = [line for line in text.splitlines() if line.startswith("| [#")]
    assert [r.split("]")[0] for r in rows] == ["| [#12", "| [#9", "| [#7"]
    assert f"| {URL}pr-12/ | [{B[:12]}](https://github.com/{REPO}/commit/{B}) |" in rows[0] and "no space left" in rows[1]


def test_deployments_of_others_are_left_alone(deployed):
    deployed.add(7, A, task="deploy")
    deployed.add(7, A, task="preview:pr-7; rm")
    deployed.run({8: B})
    assert [p for p, _ in deployed.calls] == ["", "/1002/statuses"]


def test_an_older_deployment_on_a_later_page_is_found(deployed):
    deployed.page = 2
    deployed.add(7, A)
    for _ in range(5):
        deployed.add(8, C, state="INACTIVE")
    deployed.run({7: A})
    assert deployed.calls == []


def test_a_refused_call_is_a_warning_and_the_next_run_tries_again(deployed, capsys):
    deployed.add(8, A)
    deployed.refuse = lambda path, body: path != "graphql"
    text = deployed.run({7: A, 8: B})
    out = capsys.readouterr().out
    assert f"{URL}pr-7/" in text, "the summary is there"
    warnings = [line for line in out.splitlines() if line.startswith("::")]
    assert len(warnings) == 1 and "refused 3 calls" in warnings[0] and "not accessible by integration" in warnings[0], warnings
    deployed.refuse = lambda path, body: False
    deployed.run({7: A, 8: B})
    assert deployed.online() == {"preview:pr-7": A, "preview:pr-8": B}


def test_one_refused_commit_does_not_stop_the_others(deployed):
    deployed.refuse = lambda path, body: body.get("ref") == A
    deployed.run({7: A, 8: B})
    assert deployed.online() == {"preview:pr-8": B}


def test_a_deployment_left_without_a_status_is_finished_not_made_twice(deployed):
    deployed.refuse = lambda path, body: path.endswith("/statuses")
    deployed.run({7: A})
    assert deployed.online() == {} and len(deployed.all) == 1
    deployed.refuse = lambda path, body: False
    deployed.run({7: A})
    assert deployed.online() == {"preview:pr-7": A} and len(deployed.all) == 1


def test_only_a_whole_commit_and_the_live_sites_address_are_used_and_each_pull_request_has_its_own(deployed, tmp_path):
    deployed.add(7, B, url="https://sensein.group/allineate/pr-7/")
    text = deployed.run({7: B, 8: B, 9: "main", 10: A + "\n", 11: "../" + A})
    assert [(p, b.get("ref"), b.get("task"), b.get("environment_url")) for p, b in deployed.calls] == [
        ("", B, "preview:pr-7", None), ("/1001/statuses", None, None, f"{URL}pr-7/"),   # it was online at another address
        ("", B, "preview:pr-8", None), ("/1002/statuses", None, None, f"{URL}pr-8/"),   # the same commit, another pull request
        ("/1000/statuses", None, None, None)]
    assert "/commit/main" not in text and "../" not in text and f"/commit/{A}" not in text
    deployed.calls.clear()
    for url in ("https://sensein.group.example/allineate/", "https://sensein.group/other/", "https://sensein.group/allineate/pr-1/", "javascript:alert(1)"):
        assert pp.main(["deployments", "--manifest", str(tmp_path / "m.json"), "--url", url]) == 1, url
    assert deployed.calls == []


def test_only_our_deployments_that_ended_long_ago_are_deleted_and_not_all_at_once(deployed, monkeypatch, capsys):
    monkeypatch.setattr(pp, "DELETED_PER_RUN", 2)
    old = "2026-01-01T00:00:00Z"
    for _ in range(3):
        deployed.add(7, C, state="INACTIVE", at=old)
    deployed.add(7, B, state="INACTIVE", at="2099-01-01T00:00:00Z")   # ended just now
    deployed.add(7, A, at=old)                                        # online for a long time
    deployed.add(7, C, state="INACTIVE", at=old, task="deploy")
    ids = lambda: [d["databaseId"] - 1000 for d in deployed.all]   # noqa: E731
    deployed.run({7: A})
    assert ids() == [2, 3, 4, 5] and "2 deployments that ended" in capsys.readouterr().out, "the oldest first"
    deployed.refuse = lambda path, body: path != "graphql"
    deployed.run({7: A})
    assert ids() == [2, 3, 4, 5]
    deployed.refuse = lambda path, body: False
    deployed.run({7: A})
    deployed.run({7: A})
    assert ids() == [3, 4, 5]


@pytest.mark.parametrize("where", ["graphql", "deployments"])
def test_an_answer_that_is_not_json_is_a_warning(deployed, monkeypatch, capsys, where):
    def odd(path, **kw):
        return json.loads("<html>") if path.endswith(where) else deployed.json(path, **kw)
    monkeypatch.setattr(pp, "gh_json", odd)
    deployed.run({7: A})
    assert deployed.online() == {} and capsys.readouterr().out.count("::warning ") == 1


@pytest.mark.parametrize("answer", ["refused", {"data": {"repository": None}}])
def test_without_the_list_no_deployment_is_made(deployed, monkeypatch, capsys, answer):
    """Else each run would make a second one for the same commit."""
    if answer == "refused":
        deployed.refuse = lambda path, body: path == "graphql"
    else:
        monkeypatch.setattr(pp, "gh_json", lambda *a, **kw: answer)
    assert f"{URL}pr-7/" in deployed.run({7: A})
    assert deployed.calls == [] and "::warning title=No deployments::" in capsys.readouterr().out


def _tree(root, files):
    for name, data in files.items():
        f = root / name
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(data)
    return root


def _files(root):
    return {f.relative_to(root).as_posix(): f.read_bytes() for f in root.rglob("*") if f.is_file()}


RUNTIME_JS = (ROOT / "packages/app/site/vendor/runtime.js").read_bytes()
PY, ORT = "vendor/pyodide/314.0.8/", "vendor/onnxruntime-web/1.31.1/"
LIVE = {"index.html": b"live", "vendor/runtime.js": RUNTIME_JS, "vendor/fzstd.js": b"small", PY + "a.wasm": b"python" * 99, PY + "LICENSE": b"terms",
        ORT + "b.wasm": b"model" * 99}


def _place(tmp_path, previews, site=LIVE, order=None):
    """`previews`: pull request, or "staging" -> the files its site has. Returns (exit code, the site's folder, the manifest)."""
    _tree(tmp_path / "site", site)
    for n, files in previews.items():
        _tree(tmp_path / "previews" / (n if n == "staging" else f"pr-{n}"), files)
    m = {"previews": [{"pr": n, "sha": "", "run_id": 1, "bytes": 1} for n in order or previews if n != "staging"], "skipped": [], "total_mb": 950}
    m |= {"staging": {"sha": "a" * 40, "run_id": 2, "bytes": 1}} if "staging" in previews else {}
    (tmp_path / "previews").mkdir(exist_ok=True)
    (tmp_path / "previews" / pp.MANIFEST).write_text(json.dumps(m))
    code = pp.main(["place", "--previews", str(tmp_path / "previews"), "--site", str(tmp_path / "site"), "--manifest", str(tmp_path / "m.json")])
    return code, tmp_path / "site", json.loads((tmp_path / "m.json").read_text()) if code == 0 else None


def test_a_preview_leaves_out_a_runtime_only_if_the_live_site_has_the_same_files(tmp_path):
    changed = {
        1: {},                                              # the same: both are shared
        2: {PY + "a.wasm": b"pythoN" * 99},                 # one byte in one file: this runtime stays, whole
        3: {ORT + "extra.mjs": b"x"},                       # a file more
        4: {PY + "LICENSE": None},                          # a file less
        5: {"vendor/pyodide/315.0.0/a.wasm": b"new"},       # a version the live site does not have, next to the old one
        6: {"vendor/runtime.js": b"export const other = 1;\n"},   # its page cannot be told where to load from
        7: {"vendor/runtime.own.js": b"taken"},
    }
    previews = {n: {k: v for k, v in (LIVE | {"index.html": b"preview %d" % n} | c).items() if v is not None} for n, c in changed.items()}
    code, site, m = _place(tmp_path, previews)
    assert code == 0
    assert {p["pr"]: p["shared"] for p in m["previews"]} == {1: [ORT, PY], 2: [ORT], 3: [PY], 4: [ORT], 5: [ORT, PY], 6: [], 7: []}
    for p in m["previews"]:
        n, got, own = p["pr"], _files(site / f"pr-{p['pr']}"), dict(previews[p["pr"]])
        for d in p["shared"]:
            own = {k: v for k, v in own.items() if not k.startswith(d)}
        if p["shared"]:   # its own runtime.js is kept, unchanged, behind the one that names what is shared
            own["vendor/runtime.own.js"] = own.pop("vendor/runtime.js")
            assert json.dumps(p["shared"]) in got.pop("vendor/runtime.js").decode()
        assert got == own, n
        assert p["bytes"] == pp.tar_bytes(site / f"pr-{n}")
    # nothing of a pull request reaches the live site's own files
    assert {k: v for k, v in _files(site).items() if not k.startswith("pr-")} == LIVE


def test_the_sandbox_gets_its_space_before_the_previews_and_shares_runtimes_too(tmp_path, monkeypatch):
    changed = LIVE | {"index.html": b"sandbox", PY + "a.wasm": b"newer" * 99}
    left = pp.tar_bytes(_tree(tmp_path / "live", LIVE)) + pp.tar_bytes(_tree(tmp_path / "all", changed))
    monkeypatch.setattr(pp, "MB", 1)   # sizes in bytes: room for the whole sandbox, and then not for a preview, small as it is
    monkeypatch.setattr(pp, "RESERVE_MB", 0)
    monkeypatch.setattr(pp, "TOTAL_MB", left)
    code, site, m = _place(tmp_path, {1: {"index.html": b"preview" * 999}, "staging": changed})
    assert code == 0 and [p["pr"] for p in m["previews"]] == [] and m["skipped"] == [{"pr": 1, "reason": "budget"}]
    assert m["staging"] == {"sha": "a" * 40, "run_id": 2, "bytes": pp.tar_bytes(site / "staging"), "shared": [ORT]}
    assert (site / "staging" / PY / "a.wasm").read_bytes() == b"newer" * 99 and not (site / "staging" / ORT).exists()
    assert {k: v for k, v in _files(site).items() if not k.startswith("staging/") and k != pp.MANIFEST} == LIVE
    assert json.loads((site / pp.MANIFEST).read_text()) == m


def test_a_sandbox_without_room_is_left_out_with_a_warning(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(pp, "MB", 1)
    monkeypatch.setattr(pp, "RESERVE_MB", 0)
    monkeypatch.setattr(pp, "TOTAL_MB", pp.tar_bytes(_tree(tmp_path / "live", LIVE)) + 5000)
    code, site, m = _place(tmp_path, {1: {"index.html": b"preview"}, "staging": {"index.html": b"x" * 9000}})
    assert code == 0 and [p["pr"] for p in m["previews"]] == [1] and m["skipped"] == [] and "staging" not in m
    assert not (site / "staging").exists() and capsys.readouterr().err.count("::warning title=No sandbox::") == 1


def test_a_live_site_with_a_new_runtime_shares_nothing_older(tmp_path):
    """main moves to another version: a preview built before keeps its own files, in the very deployment that brings the new ones."""
    new = {k.replace("314.0.8", "315.0.0"): v for k, v in LIVE.items()}
    code, site, m = _place(tmp_path, {1: LIVE}, site=new)
    assert code == 0 and m["previews"][0]["shared"] == [ORT]
    assert (site / "pr-1" / PY / "a.wasm").read_bytes() == LIVE[PY + "a.wasm"]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_preview_loads_what_is_shared_from_the_live_site_and_the_rest_from_itself(tmp_path):
    """The repository's own runtime.js, as node runs it: the addresses the page and the model worker ask it for."""
    code, site, m = _place(tmp_path, {1: LIVE | {PY + "a.wasm": b"its own"}})
    assert code == 0 and m["previews"][0]["shared"] == [ORT]
    js = """const rt = await import(process.argv[1]), pins = await import(process.argv[2]);
      const at = (r) => [rt.runtimeUrl(r), new URL(rt.runtimeDir(r), new URL('../', process.argv[1])).href];
      console.log(JSON.stringify({ ort: at(rt.ORT_ONNX), py: at(rt.PYODIDE), names: Object.keys(rt).sort().join() === Object.keys(pins).sort().join(),
        pins: JSON.stringify(rt.RUNTIMES) === JSON.stringify(pins.RUNTIMES), sri: rt.sri('00') === pins.sri('00') }));"""
    urls = [(p / "vendor/runtime.js").as_uri() for p in (site / "pr-1", ROOT / "packages" / "app" / "site")]
    (site / "package.json").write_text('{"type": "module"}')   # for node; a browser needs none
    out = subprocess.run(["node", "--input-type=module", "-e", js, *urls], capture_output=True, text=True)
    got = json.loads(out.stdout or "null")
    assert got, out.stderr
    assert got["ort"] == [(site / ORT).as_uri() + "/"] * 2 and got["py"] == [(site / "pr-1" / PY).as_uri() + "/"] * 2, got
    assert got["names"] and got["pins"] and got["sri"], got


def test_no_page_file_names_a_runtime_folder_itself():
    """A preview is told where its runtimes are through vendor/runtime.js only, so nothing else may write such an address."""
    for f in [*(ROOT / "packages" / "app" / "site").rglob("*.js"), *(ROOT / "packages" / "app" / "site").rglob("*.html"), *(ROOT / "packages").glob("*/src/**/*.ts")]:
        if "test" not in f.relative_to(ROOT).parts and f != ROOT / "packages/app/site/vendor/runtime.js":
            assert not re.search(r"(['\"`]|\./)vendor/(pyodide|onnxruntime-web)/", f.read_text()), f


@pytest.mark.parametrize("first", [1, "staging"])
@pytest.mark.parametrize("fails", ["rename", "write_manifest"])
def test_a_failure_leaves_the_live_site_without_previews_and_unchanged(tmp_path, monkeypatch, fails, first):
    real, calls = Path.rename, []

    def rename(self, target):
        calls.append(target)
        if len(calls) > 3:   # after the first of them is in place
            raise OSError("no space left on device")
        return real(self, target)

    def write_manifest(*a):
        raise OSError("no space left on device")

    monkeypatch.setattr(*((Path, "rename", rename) if fails == "rename" else (pp, "write_manifest", write_manifest)))
    with pytest.raises(OSError):
        _place(tmp_path, {first: LIVE, 2: LIVE})
    assert _files(tmp_path / "site") == LIVE


def test_previews_hold_each_common_file_once_until_they_are_placed(tmp_path):
    a, b = _tree(tmp_path / "a", {"x": b"1" * 50, "y": b"2"}), _tree(tmp_path / "b", {"x": b"1" * 50, "y": b"3"})
    c = _tree(tmp_path / "c", {"x": b"1" * 50, "z": b"4" * 30})
    seen, block = {}, 512   # each folder and file has a header of one block, and what is new its content
    assert pp.link_same(a, seen, 5 * block) == 5 * block and pp.link_same(b, seen, 4 * block) == 4 * block
    assert pp.link_same(c, seen, 4 * block - 1) is None and (c / "x").stat().st_nlink == 1   # does not fit: left as it was
    assert (a / "x").samefile(b / "x") and _files(b) == {"x": b"1" * 50, "y": b"3"} and _files(a) == {"x": b"1" * 50, "y": b"2"}


GNU_TAR = shutil.which("tar") and "GNU tar" in subprocess.run(["tar", "--version"], capture_output=True, text=True).stdout


def _real_tar(folder):
    """The size of the tar the workflows make of a folder, without the empty blocks at its end."""
    return len(subprocess.run(["tar", "-b1", "-cf", "-", "-C", folder, "."], check=True, capture_output=True).stdout) - 2 * 512


LONG = "n" * 60 + "/"
SIZES = {
    "files": {"index.html": b"x", "empty": b"", "one block": b"x" * 512, "a byte more": b"x" * 513, "a/b/c.js": b"x" * 5000},
    "folders": {f"a/{i}/": None for i in range(200)},
    "long names": {LONG * 9 + "f": b"x", LONG * 5 + "g/": None, "é" * 80: b"x", **{"m" * n: b"x" for n in range(80, 110)},
                   **{LONG * 7 + "m" * n: b"" for n in range(60, 90)}},   # around 100 bytes, and around one block
    "equal files": {**{f"{i}.js": b"same" * 500 for i in range(20)}, **{f"{LONG * 3}{i}.js": b"same" * 500 for i in range(20)}},
}


@pytest.mark.skipif(not GNU_TAR, reason="needs GNU tar, which the workflows use")
@pytest.mark.parametrize("kind", SIZES)
def test_the_size_that_is_counted_is_that_of_the_real_tar(tmp_path, kind):
    """In the tar ci.yml passes on, where equal files are links, and in the deployment."""
    previews, seen, counted = tmp_path / "previews", {}, 512   # the header of the folder they are in
    for n in (1, 2, 3):
        folder = previews / f"pr-{n}"
        for name, data in (SIZES[kind] | {"own.js": b"%d" % n}).items():
            f = folder / name
            (f if data is None else f.parent).mkdir(parents=True, exist_ok=True)
            if data is not None:
                f.write_bytes(data)
        assert pp.tar_bytes(folder) == _real_tar(folder)
        counted += pp.link_same(folder, seen, 1 << 30)
    assert counted == _real_tar(previews)
    (previews / pp.MANIFEST).write_text(json.dumps({"previews": [{"pr": n} for n in (1, 2, 3)], "skipped": []}))
    site = _tree(tmp_path / "site", {"index.html": b"live"})
    assert pp.main(["place", "--previews", str(previews), "--site", str(site), "--manifest", str(tmp_path / "m.json")]) == 0
    m = json.loads((site / pp.MANIFEST).read_text())
    (site / pp.MANIFEST).unlink()
    assert 512 * 3 + sum(p["bytes"] for p in m["previews"]) == _real_tar(site)   # and the site's folder and its page


def test_comment_refuses_an_odd_page_url(tmp_path, monkeypatch):
    monkeypatch.setenv("GH_REPO", REPO)
    (tmp_path / "m.json").write_text("{}")
    assert pp.main(["comment", "--manifest", str(tmp_path / "m.json"), "--url", "javascript:alert(1)"]) == 1


def test_comment_links_an_http_page_url_over_https(tmp_path, monkeypatch):
    """Pages gives http://<custom domain>/... when HTTPS is not enforced; the comments link the https form."""
    monkeypatch.setenv("GH_REPO", REPO)
    seen = []
    monkeypatch.setattr(pp, "gh_json", lambda *a, **k: [])
    monkeypatch.setattr(pp, "recently_closed", lambda: [])
    monkeypatch.setattr(pp, "comment_body", lambda state, url, *rest: seen.append(url) or "")
    (tmp_path / "m.json").write_text(json.dumps({"previews": [{"pr": 7, "sha": "a" * 40, "run_id": 1, "bytes": 1}]}))
    pp.main(["comment", "--manifest", str(tmp_path / "m.json"), "--url", "http://sensein.group/allineate"])
    assert seen and all(u == "https://sensein.group/allineate/" for u in seen)


def test_production_is_the_newest_main_run_that_published_without_its_previews(tmp_path, monkeypatch):
    """And its number goes to the deploy job (step output main_run), which looks for a newer one right before it publishes."""
    monkeypatch.setenv("GH_REPO", REPO)
    monkeypatch.setenv("GITHUB_OUTPUT", str(tmp_path / "output"))
    runs = [
        {"id": 31, "head_branch": "main", "event": "pull_request", "head_sha": "c" * 40, "head_repository": {"full_name": REPO}},
        {"id": 30, "head_branch": "main", "event": "push", "head_sha": "d" * 40, "head_repository": {"full_name": "someone/allineate"}},
        {"id": 29, "head_branch": "main", "event": "push", "head_sha": "e" * 40, "head_repository": {"full_name": REPO}},
    ]
    fake = FakeGitHub(tmp_path, [], runs, {29: [{"id": 129, "name": pp.ARTIFACT, "expired": False, "size_in_bytes": 1, "created_at": "2026-12-20T10:00:00Z"}]})
    monkeypatch.setattr(pp, "gh_json", fake.json)
    monkeypatch.setattr(pp, "gh_download", lambda path, dest: _zip(dest, _tar(SITE + [("./which.txt", path.split("/")[-2].encode()),
                                                                                    ("./pr-4", None), ("./pr-4/index.html", b"old")])))
    assert pp.main(["production", "--out", str(tmp_path / "site")]) == 0
    assert (tmp_path / "site/which.txt").read_text() == "129" and not (tmp_path / "site/pr-4").exists()
    assert (tmp_path / "output").read_text() == "main_run=29\n"
    fake.artifacts = {}
    assert pp.main(["production", "--out", str(tmp_path / "again")]) == 1   # expired: fails and says so


def test_a_main_run_that_is_run_again_gives_its_new_copy_only_once_it_has_published_it(tmp_path, monkeypatch, capsys):
    """"Re-run all jobs" on the newest run: it counts as published from its first attempt, but the copy it uploads now has not
    passed its tests yet, and may never pass them."""
    monkeypatch.setenv("GH_REPO", REPO)
    art = lambda aid, when, expired=False: {"id": aid, "name": pp.ARTIFACT, "expired": expired, "created_at": when}   # noqa: E731
    first, again = art(1, "2026-12-20T10:00:00Z"), art(2, "2026-12-21T09:00:00Z")
    runs = [{"id": 29, "head_branch": "main", "event": "push", "head_sha": "e" * 40, "head_repository": {"full_name": REPO}}]
    fake = FakeGitHub(tmp_path, [], runs, {})
    monkeypatch.setattr(pp, "gh_json", fake.json)
    monkeypatch.setattr(pp, "gh_download", fake.download)

    def production(name, *arts):
        fake.artifacts = {29: list(arts)}
        return (tmp_path / name / "which.txt").read_text() if pp.main(["production", "--out", str(tmp_path / name)]) == 0 else None

    assert production("a", again, first) == "1"          # the published copy is still there
    assert production("b", again) is None                # it is gone: nothing is published, rather than an untested build
    assert "no site artifact left that it published" in capsys.readouterr().err
    fake.published_at.append("2026-12-21T09:30:00Z")     # the second attempt has passed its tests and published
    assert production("c", first, again) == "2"


def test_a_copy_with_the_old_name_is_taken_only_where_there_is_none_with_the_new_one(tmp_path, monkeypatch):
    """CI runs from before December 25, 2026 called it github-pages. The same rules hold for both names."""
    monkeypatch.setenv("GH_REPO", REPO)

    def art(aid, name, when="2026-12-20T10:00:00Z", expired=False):
        return {"id": aid, "name": name, "expired": expired, "created_at": when}

    new, old = "site", "github-pages"
    fake = FakeGitHub(tmp_path, [], [], {
        1: [art(11, old, "2026-12-21T10:00:00Z"), art(12, new)],
        2: [art(21, old), art(22, old, "2026-12-20T11:00:00Z"), art(23, "e2e-screenshots-1")],
        3: [art(31, old), art(32, new, expired=True)],
        4: [art(41, old, expired=True), art(42, "upstream-site")],
        5: [art(51, old, "2026-12-21T10:00:00Z"), art(52, new, "2026-12-21T10:00:00Z")]})
    monkeypatch.setattr(pp, "gh_json", fake.json)
    taken = {run: (pp.site_artifact(run) or {}).get("id") for run in fake.artifacts}
    assert taken == {1: 12, 2: 22, 3: 31, 4: None, 5: 52}
    assert pp.site_artifact(5, "2026-12-20T10:20:00Z") is None, "uploaded after the run published"
    assert pp.site_artifact(2, "2026-12-20T10:20:00Z")["id"] == 21


@pytest.mark.parametrize("kind", UNREADABLE)
def test_a_live_site_that_cannot_be_read_stops_the_run(tmp_path, monkeypatch, kind):
    """Only a preview is left out."""
    monkeypatch.setenv("GH_REPO", REPO)
    monkeypatch.setenv("GITHUB_OUTPUT", str(tmp_path / "output"))
    runs = [{"id": 29, "head_branch": "main", "event": "push", "head_sha": "e" * 40, "head_repository": {"full_name": REPO}}]
    fake = FakeGitHub(tmp_path, [], runs, {29: [{"id": 129, "name": pp.ARTIFACT, "expired": False, "created_at": "2026-12-20T10:00:00Z"}]})
    monkeypatch.setattr(pp, "gh_json", fake.json)
    monkeypatch.setattr(pp, "gh_download", _broken(kind))
    with pytest.raises(Exception) as e:
        pp.main(["production", "--out", str(tmp_path / "site")])
    assert e.type.__name__ == UNREADABLE[kind] and not (tmp_path / "output").exists() and not (tmp_path / "site").exists()


def test_production_asks_what_published_not_what_ended_green(tmp_path, monkeypatch):
    """A run that is run again is not `success` until it ends, but its site is online; a green run whose deploy step was held
    back is not. The list's order does not matter."""
    monkeypatch.setenv("GH_REPO", REPO)
    runs = [{"id": i, "head_branch": "main", "event": "push", "head_sha": "a" * 40, "head_repository": {"full_name": REPO},
             "conclusion": c} for i, c in ((50, "success"), (52, None), (53, "success"), (51, "success"))]
    fake = FakeGitHub(tmp_path, [], runs, {}, unpublished={53})
    monkeypatch.setattr(pp, "gh_json", fake.json)
    assert pp.latest_main_run()["id"] == 52
    fake.unpublished = {50, 51, 52, 53}
    with pytest.raises(pp.PreviewError, match="no CI run on main has published"):
        pp.latest_main_run()


def test_production_run_must_be_on_mains_history(tmp_path, monkeypatch):
    """A run whose head branch is called main but whose commit is not on main (a tag named main, say) is passed over."""
    monkeypatch.setenv("GH_REPO", REPO)
    runs = [
        {"id": 41, "head_branch": "main", "event": "workflow_dispatch", "head_sha": "f" * 40, "head_repository": {"full_name": REPO}},
        {"id": 40, "head_branch": "main", "event": "push", "head_sha": "a" * 40, "head_repository": {"full_name": REPO}},
    ]
    fake = FakeGitHub(tmp_path, [], runs, {}, on_main={"a" * 40})
    monkeypatch.setattr(pp, "gh_json", fake.json)
    assert pp.latest_main_run()["id"] == 40
    fake.on_main = set()
    with pytest.raises(pp.PreviewError):
        pp.latest_main_run()
    assert pp.on_branch("not-a-sha", "main") is False
