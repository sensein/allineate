"""Pull request previews (scripts/pr_previews.py, .github/workflows/pr-preview.yml; docs/dev/DEPLOY.md "PR previews").

Unit tests of the artifact extraction (sizes checked first; regular files and directories with relative paths only), of
which pull requests get a preview and of the comment text, with a stand-in for the GitHub API. The workflow's guards are in
test_ci_workflows.py."""

import importlib.util
import io
import json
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


@pytest.mark.parametrize("bad", [
    [("../evil.js", b"x")],
    [("./ng/../../evil.js", b"x")],
    [("/etc/evil", b"x")],
    [("./a\\..\\b", b"x")],
    [("./link", ("symlink", "/etc/passwd"))],
    [("./hard", ("hardlink", "index.html"))],
    [("./pr-3", None), ("./pr-3/index.html", b"nested")],   # a preview may not carry previews of its own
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
    # a hash that is not a hash is left out
    assert "<img" not in pp.comment_body("live", url, {"pr": 7, "sha": "<img src=x>", "run_id": 99})
    for s in ("budget", "missing", "refused", "removed"):
        assert pp.comment_body(s, url).startswith(pp.MARKER + "\n")


class FakeGitHub:
    """Stands in for `gh api`: open pull requests, their CI runs and artifacts, and the comments written."""

    def __init__(self, tmp, prs, runs, artifacts, comments=None, closed=(), on_main=None, unpublished=()):
        self.tmp, self.prs, self.runs, self.artifacts = tmp, prs, runs, artifacts
        self.on_main = on_main   # commits whose compare with main says "behind" or "identical"; None: every commit
        self.comments = comments or {}
        self.closed = list(closed)
        self.unpublished = unpublished   # CI runs on main whose deploy job did not publish
        self.published_at = ["2026-12-20T10:20:00Z"]   # when the others did, once for each attempt that published
        self.writes = []

    def json(self, path, *, paginate=False, method="GET", body=None):
        base = path.split("?")[0]
        if method != "GET":
            self.writes.append((method, base, body))
            return {}
        if base.startswith(f"repos/{REPO}/compare/"):
            sha = base.split("/compare/")[1].split("...")[0]
            return {"status": "ahead" if self.on_main is None or sha in self.on_main else "diverged"}
        if base == f"repos/{REPO}/pulls":
            return self.closed if "state=closed" in path else self.prs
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
            run_id = int(base.split("/")[-2])
            return {"artifacts": self.artifacts.get(run_id, [])}
        if base.endswith("/comments"):
            return self.comments.get(int(base.split("/")[-2]), [])
        raise AssertionError(path)

    def download(self, path, dest):
        art = int(path.split("/")[-2])
        _zip(dest, _tar(SITE + [("./which.txt", str(art).encode())]))


def _pr(n, branch, repo=REPO, bot=False):
    return {"number": n, "head": {"ref": branch, "sha": f"{n:040x}", "repo": {"full_name": repo}},
            "user": {"type": "Bot" if bot else "User"}}


def _run(rid, branch, n, when, repo=REPO):
    return {"id": rid, "head_branch": branch, "head_sha": f"{n:040x}", "event": "pull_request", "updated_at": when,
            "head_repository": {"full_name": repo}, "pull_requests": [{"number": n}]}


def test_collects_same_repo_pull_requests_newest_first_within_the_budget(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("GH_REPO", REPO)
    prs = [_pr(1, "a"), _pr(2, "b"), _pr(3, "fork", repo="someone/allineate"), _pr(4, "deps", bot=True), _pr(5, "c"), _pr(6, "none")]
    runs = [_run(11, "a", 1, "2026-12-01T00:00:00Z"), _run(12, "b", 2, "2026-12-03T00:00:00Z"), _run(13, "fork", 3, "2026-12-04T00:00:00Z", repo="someone/allineate"),
            _run(14, "deps", 4, "2026-12-04T00:00:00Z"), _run(15, "c", 5, "2026-12-02T00:00:00Z")]
    arts = {i: [{"id": 100 + i, "name": "github-pages", "expired": False, "size_in_bytes": 1}] for i in (11, 12, 13, 14, 15)}
    fake = FakeGitHub(tmp_path, prs, runs, arts)
    monkeypatch.setattr(pp, "gh_json", fake.json)
    monkeypatch.setattr(pp, "gh_download", fake.download)
    per_site = len(_tar(SITE + [("./which.txt", b"112")]))   # the budget counts each site's tar
    monkeypatch.setattr(pp, "MB", 1)   # sizes in bytes: room for two sites
    monkeypatch.setattr(pp, "RESERVE_MB", 0)
    monkeypatch.setattr(pp, "MAX_ARTIFACT_MB", 10**6)
    monkeypatch.setattr(pp, "TOTAL_MB", 2 * per_site + 1)
    out, manifest = tmp_path / "site", tmp_path / "m.json"
    assert pp.main(["previews", "--out", str(out), "--manifest", str(manifest)]) == 0
    m = json.loads(manifest.read_text())
    assert [p["pr"] for p in m["previews"]] == [2, 5], m   # the two most recently built; fork and bot pull requests never
    assert {s["pr"]: s["reason"] for s in m["skipped"]} == {1: "budget", 6: pp.MISSING}
    assert (out / "pr-2/which.txt").read_text() == "112" and (out / "pr-5/which.txt").read_text() == "115"
    assert not (out / "pr-3").exists() and not (out / "pr-4").exists()
    assert json.loads((out / "pr-previews.json").read_text()) == m


def _setup_collect(tmp_path, monkeypatch, prs, runs, arts, download=None):
    monkeypatch.setenv("GH_REPO", REPO)
    fake = FakeGitHub(tmp_path, prs, runs, arts)
    monkeypatch.setattr(pp, "gh_json", fake.json)
    monkeypatch.setattr(pp, "gh_download", download or fake.download)
    return fake


@pytest.mark.parametrize("prs", [[], [_pr(6, "none")]])
def test_no_previews_still_gives_a_folder_and_a_manifest(tmp_path, monkeypatch, prs):
    """ci.yml uploads the folder: with no open pull request, or none with a site, it still exists and holds the manifest."""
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
        elif kind == "download fails":
            raise pp.PreviewError("download failed: HTTP 500")
        elif kind == "os error":
            raise PermissionError("no space left")
    return write


@pytest.mark.parametrize("kind", ["not a zip", "corrupt tar", "clash", "download fails", "os error"])
def test_one_bad_artifact_skips_only_its_pull_request(tmp_path, monkeypatch, kind):
    prs = [_pr(1, "a"), _pr(2, "b")]
    runs = [_run(11, "a", 1, "2026-12-01T00:00:00Z"), _run(12, "b", 2, "2026-12-02T00:00:00Z")]
    arts = {i: [{"id": 100 + i, "name": "github-pages", "expired": False, "size_in_bytes": 1}] for i in (11, 12)}
    fake = _setup_collect(tmp_path, monkeypatch, prs, runs, arts)
    good = fake.download
    monkeypatch.setattr(pp, "gh_download", lambda path, dest: (_broken(kind) if "/112/" in path else good)(path, dest))
    out, manifest = tmp_path / "site", tmp_path / "m.json"
    assert pp.main(["previews", "--out", str(out), "--manifest", str(manifest)]) == 0
    m = json.loads(manifest.read_text())
    assert [p["pr"] for p in m["previews"]] == [1] and m["skipped"] == [{"pr": 2, "reason": "artifact refused"}], m
    assert (out / "pr-1/index.html").exists() and not (out / "pr-2").exists()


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
    pp.main(["comment", "--manifest", str(tmp_path / "m.json"), "--url", "http://example.org/allineate"])
    assert seen and all(u == "https://example.org/allineate/" for u in seen)


def test_production_is_the_newest_main_run_that_published_without_its_previews(tmp_path, monkeypatch):
    """And its number goes to the deploy job (step output main_run), which looks for a newer one right before it publishes."""
    monkeypatch.setenv("GH_REPO", REPO)
    monkeypatch.setenv("GITHUB_OUTPUT", str(tmp_path / "output"))
    runs = [
        {"id": 31, "head_branch": "main", "event": "pull_request", "head_sha": "c" * 40, "head_repository": {"full_name": REPO}},
        {"id": 30, "head_branch": "main", "event": "push", "head_sha": "d" * 40, "head_repository": {"full_name": "someone/allineate"}},
        {"id": 29, "head_branch": "main", "event": "push", "head_sha": "e" * 40, "head_repository": {"full_name": REPO}},
    ]
    fake = FakeGitHub(tmp_path, [], runs, {29: [{"id": 129, "name": "github-pages", "expired": False, "size_in_bytes": 1, "created_at": "2026-12-20T10:00:00Z"}]})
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
    art = lambda aid, when, expired=False: {"id": aid, "name": "github-pages", "expired": expired, "created_at": when}   # noqa: E731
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
    assert "no github-pages artifact left that it published" in capsys.readouterr().err
    fake.published_at.append("2026-12-21T09:30:00Z")     # the second attempt has passed its tests and published
    assert production("c", first, again) == "2"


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
    assert pp.on_main("not-a-sha") is False
