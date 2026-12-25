"""Pull request previews on GitHub Pages (.github/workflows/pr-preview.yml, ci.yml; docs/dev/DEPLOY.md, "PR previews").

Pages serves one artifact per deployment, so every deployment holds the production site at the root and every live preview
under ``pr-<n>/``. Nothing stores the previews: each deployment collects them again from the ``github-pages`` artifacts that
CI uploaded, so a closed pull request drops out at the next deployment and no workflow writes to the repository.

    pr_previews.py production --out SITE
        The newest CI run on main (push or Run workflow) that published: its github-pages artifact, extracted into SITE
        without the pr-<n>/ folders and pr-previews.json it carried. Writes the run's number as the step output `main_run`.
    pr_previews.py previews --out SITE --manifest FILE
        For each open pull request from a branch of this repository (not a fork, not a bot's): the newest successful CI run
        for it, its github-pages artifact extracted into SITE/pr-<n>/, newest first, while the whole site stays within the
        size budget (Pages publishes at most 1 GB). Writes the manifest (also kept as SITE/pr-previews.json, and as the step
        output `manifest`).
    pr_previews.py comment --manifest FILE --url PAGE_URL
        One comment per pull request, edited in place: the preview's link, "not deployed" when it did not fit the budget,
        and "removed" on pull requests closed in the last two weeks.

Every artifact is a zip holding artifact.tar (actions/upload-pages-artifact). Its sizes are checked before anything is
extracted, and only regular files and directories with relative paths, no "..", are extracted. Inputs from the GitHub API
are used only as numbers, commit hashes and the repository's own names; comments never quote a title, branch or page
content. Talks to GitHub through `gh api` (GH_TOKEN, GH_REPO). Standard library only.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.parse
import zipfile
from pathlib import Path

WORKFLOW = "ci.yml"  # the CI workflow whose github-pages artifact is the site
ARTIFACT = "github-pages"
DEPLOY_JOB, DEPLOY_STEP = "Deploy to GitHub Pages", "Deploy the github-pages artifact"  # of ci.yml: what puts main's site online
MANIFEST = "pr-previews.json"  # kept at the site root: which previews a deployment holds
MARKER = "<!-- allineate-pr-preview -->"  # the first line of the one comment this script keeps per pull request
COMMENTER = "github-actions[bot]"
PREVIEW_DIR = re.compile(r"^pr-(\d+)$")
SHA = re.compile(r"^[0-9a-f]{40}$")
MB = 1 << 20
TOTAL_MB = int(os.environ.get("PR_PREVIEW_TOTAL_MB", "950"))  # the whole deployment; Pages publishes at most 1 GB
RESERVE_MB = int(os.environ.get("PR_PREVIEW_RESERVE_MB", "200"))  # kept for the production site (62 MB in Dec 2026)
MAX_ARTIFACT_MB = 400  # one site, zipped or as a tar
MAX_FILES = 20000  # members of one site's tar
CLOSED_DAYS = 14  # how far back "removed" comments are written
MISSING = "no successful CI run with a site artifact"


class PreviewError(RuntimeError):
    pass


# ---- GitHub


def repo() -> str:
    r = os.environ.get("GH_REPO") or os.environ.get("GITHUB_REPOSITORY") or ""
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", r):
        raise PreviewError("set GH_REPO (owner/name)")
    return r


def gh_json(path: str, *, paginate: bool = False, method: str = "GET", body: dict | None = None):
    args = ["gh", "api", "-X", method, path]
    if paginate:
        args += ["--paginate", "--slurp"]
    if body is not None:
        args += ["--input", "-"]
    out = subprocess.run(args, input=json.dumps(body) if body is not None else None, capture_output=True, text=True)
    if out.returncode:
        raise PreviewError(f"gh api {method} {path.split('?')[0]} failed: {out.stderr.strip()[:300]}")
    data = json.loads(out.stdout or "null")
    if paginate:  # --slurp: one list per page
        items = []
        for page in data:
            items += page if isinstance(page, list) else page.get("jobs", [])
        return items
    return data


def gh_download(path: str, dest: Path) -> None:
    with open(dest, "wb") as f:
        out = subprocess.run(["gh", "api", path], stdout=f, stderr=subprocess.PIPE, text=False)
    if out.returncode:
        raise PreviewError(f"download {path} failed: {out.stderr.decode(errors='replace').strip()[:300]}")


def site_artifact(run_id: int, until: str | None = None) -> dict | None:
    """The run's github-pages artifact, if it has one that has not expired; with `until`, only one that was there by then."""
    arts = gh_json(f"repos/{repo()}/actions/runs/{int(run_id)}/artifacts?name={ARTIFACT}&per_page=10")["artifacts"]
    arts = [a for a in arts if a.get("name") == ARTIFACT and not a.get("expired") and (until is None or a["created_at"] <= until)]
    return max(arts, key=lambda a: a.get("created_at") or "", default=None)


def same_repo(run_or_pr_repo: dict | None) -> bool:
    return bool(run_or_pr_repo) and run_or_pr_repo.get("full_name") == repo()


# ---- safe extraction


def _member_path(name: str) -> str | None:
    """A tar member's path relative to the site root, '' for the root itself, None if it is not a safe relative path."""
    if "\\" in name or "\x00" in name or name.startswith("/"):
        return None
    parts = [p for p in name.split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts):
        return None
    return "/".join(parts)


def extract_site(zip_path: Path, out: Path, *, skip_previews: bool, max_bytes: int = MAX_ARTIFACT_MB * MB) -> int:
    """Extract a github-pages artifact (a zip holding artifact.tar) into `out`; returns the bytes extracted.

    Checks before writing anything: the zip holds artifact.tar only, and at most max_bytes; every member of the tar is a
    regular file or directory with a relative path without '..', at most MAX_FILES of them and max_bytes in all.
    skip_previews: leave out the top-level pr-<n>/ folders and pr-previews.json (the production site's copy of them)."""
    with zipfile.ZipFile(zip_path) as z:
        infos = z.infolist()
        if [i.filename for i in infos] != ["artifact.tar"]:
            raise PreviewError(f"the artifact holds {[i.filename for i in infos][:5]}, expected artifact.tar only")
        if infos[0].file_size > max_bytes:
            raise PreviewError(f"artifact.tar is {infos[0].file_size // MB} MB, more than {max_bytes // MB} MB")
        with tempfile.TemporaryDirectory() as tmp:
            tar_path = Path(tmp) / "artifact.tar"
            with z.open(infos[0]) as src, open(tar_path, "wb") as dst:
                copied = 0
                while chunk := src.read(MB):
                    copied += len(chunk)
                    if copied > max_bytes:
                        raise PreviewError("artifact.tar is larger than its zip entry says")
                    dst.write(chunk)
            return _extract_tar(tar_path, out, skip_previews=skip_previews, max_bytes=max_bytes)


def _extract_tar(tar_path: Path, out: Path, *, skip_previews: bool, max_bytes: int) -> int:
    with tarfile.open(tar_path, "r:") as t:
        members, total = [], 0
        for m in t.getmembers():
            rel = _member_path(m.name)
            if rel is None:
                raise PreviewError(f"unsafe path in the artifact: {m.name[:120]!r}")
            if not (m.isfile() or m.isdir()):
                raise PreviewError(f"not a regular file or directory in the artifact: {rel[:120]!r}")
            top = rel.split("/")[0]
            if rel and (top == MANIFEST or (PREVIEW_DIR.match(top) and skip_previews)):
                continue
            if rel and PREVIEW_DIR.match(top):
                raise PreviewError(f"a preview's artifact holds {top}/")
            total += m.size
            members.append((m, rel))
        _check_names(members)
        if len(members) > MAX_FILES or total > max_bytes:
            raise PreviewError(f"the artifact holds {len(members)} files, {total // MB} MB (at most {MAX_FILES}, {max_bytes // MB} MB)")
        out.mkdir(parents=True, exist_ok=True)
        root = out.resolve()
        for m, rel in members:
            dest = (root / rel).resolve() if rel else root
            if dest != root and root not in dest.parents:
                raise PreviewError(f"unsafe path in the artifact: {rel[:120]!r}")
            if m.isdir():
                dest.mkdir(parents=True, exist_ok=True)
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            src = t.extractfile(m)
            with src, open(dest, "wb") as f:
                shutil.copyfileobj(src, f)
            dest.chmod(0o644)
        return total


def _check_names(members) -> None:
    """No file named twice, and no name both a file and a directory (a file `a` and `a/b`, in either order)."""
    files, dirs = set(), set()
    for m, rel in members:
        if not rel:
            continue
        parts = rel.split("/")
        dirs.update("/".join(parts[:i]) for i in range(1, len(parts)))  # every parent is a directory
        if m.isdir():
            dirs.add(rel)
        elif rel in files:
            raise PreviewError(f"a file is named twice in the artifact: {rel[:120]!r}")
        else:
            files.add(rel)
    clash = sorted(files & dirs)
    if clash:
        raise PreviewError(f"a name is both a file and a directory in the artifact: {clash[0][:120]!r}")


def tree_bytes(path: Path) -> int:
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file())


# ---- production


def on_main(sha: str) -> bool:
    """The commit is on main: main is the commit itself or ahead of it (a tag or branch named main elsewhere is not)."""
    if not SHA.match(str(sha)):
        return False
    return gh_json(f"repos/{repo()}/compare/{sha}...main").get("status") in ("identical", "ahead")


def published(run_id: int) -> str | None:
    """When the run last put its site online, in any of its attempts (a run that is run again is not `success` until it ends)."""
    jobs = gh_json(f"repos/{repo()}/actions/runs/{int(run_id)}/jobs?filter=all&per_page=100", paginate=True)
    steps = [s for j in jobs if j.get("name") == DEPLOY_JOB for s in j.get("steps") or []]
    return max((s["completed_at"] for s in steps if s.get("name") == DEPLOY_STEP and s.get("conclusion") == "success"), default=None)


def latest_main_run() -> dict:
    """The newest CI run on main (push or Run workflow) that published and whose commit is on main's history. The deploy jobs
    of pr-preview.yml and ci.yml ask by the same rule whether a newer one is online by now."""
    runs = gh_json(f"repos/{repo()}/actions/workflows/{WORKFLOW}/runs?branch=main&per_page=100")["workflow_runs"]
    runs = [r for r in runs if r.get("event") in ("push", "workflow_dispatch") and r.get("head_branch") == "main" and same_repo(r.get("head_repository"))]
    for r in sorted(runs, key=lambda r: int(r["id"]), reverse=True):  # newest first
        when = published(r["id"])
        if not when:
            continue
        if on_main(r.get("head_sha", "")):
            return {**r, "published_at": when}
        print(f"CI run {r.get('id')}: its commit is not on main, skipped", file=sys.stderr)
    raise PreviewError("no CI run on main has published: run CI on main first (Actions > CI > Run workflow)")


def cmd_production(a) -> int:
    run = latest_main_run()
    # a run that is run again uploads a new copy long before its tests end: only a copy that was published counts
    art = site_artifact(run["id"], run["published_at"])
    if not art:
        raise PreviewError(f"CI run {run['id']} on main has no {ARTIFACT} artifact left that it published: run CI on main again, or let it end")
    out = Path(a.out)
    with tempfile.TemporaryDirectory() as tmp:
        z = Path(tmp) / "site.zip"
        gh_download(f"repos/{repo()}/actions/artifacts/{int(art['id'])}/zip", z)
        # main's artifact also carries the previews of its day (ci.yml, previews job): the whole deployment's limit applies
        n = extract_site(z, out, skip_previews=True, max_bytes=(TOTAL_MB + 50) * MB)
    if not (out / "index.html").is_file():
        raise PreviewError("the production artifact has no index.html")
    write_output("main_run", str(int(run["id"])))
    print(f"production: CI run {run['id']} ({run['head_sha'][:12]}), {n // MB} MB")
    return 0


# ---- previews


def open_prs() -> list[dict]:
    prs = gh_json(f"repos/{repo()}/pulls?state=open&per_page=100", paginate=True)
    return [p for p in prs if same_repo((p.get("head") or {}).get("repo")) and (p.get("user") or {}).get("type") != "Bot"]


def latest_pr_run(pr: dict) -> dict | None:
    """The newest successful CI run of this pull request: on its head branch, from this repository, and either listed for
    the pull request by the API or built from its current head commit."""
    branch = urllib.parse.quote(pr["head"]["ref"], safe="")
    runs = gh_json(f"repos/{repo()}/actions/workflows/{WORKFLOW}/runs?event=pull_request&status=success&branch={branch}&per_page=20")["workflow_runs"]
    for r in runs:  # newest first
        if not same_repo(r.get("head_repository")) or r.get("head_branch") != pr["head"]["ref"]:
            continue
        if pr["number"] in [p.get("number") for p in r.get("pull_requests") or []] or r.get("head_sha") == pr["head"]["sha"]:
            return r
    return None


def preview_entry(pr: dict, run: dict, nbytes: int) -> dict:
    sha = str(run.get("head_sha", ""))
    return {"pr": int(pr["number"]), "sha": sha if SHA.match(sha) else "", "run_id": int(run["id"]), "bytes": int(nbytes)}


def cmd_previews(a) -> int:
    out = Path(a.out)
    base = tree_bytes(out) if out.exists() else 0
    out.mkdir(parents=True, exist_ok=True)  # always there, with the manifest, even when no preview is deployed
    budget = TOTAL_MB * MB - max(base, RESERVE_MB * MB)
    found, skipped = [], []
    for pr in open_prs():
        run = latest_pr_run(pr)
        art = site_artifact(run["id"]) if run else None
        if not art:
            skipped.append({"pr": int(pr["number"]), "reason": MISSING})
            continue
        found.append((run.get("updated_at") or "", pr, run, art))
    found.sort(key=lambda x: x[0], reverse=True)  # the most recently built first
    previews, used = [], 0
    with tempfile.TemporaryDirectory() as tmp:
        for _, pr, run, art in found:
            n = int(pr["number"])
            left = budget - used
            if int(art.get("size_in_bytes") or 0) > left:  # the zip is never larger than the tar it holds (stored or deflated)
                skipped.append({"pr": n, "reason": "budget"})
                continue
            z = Path(tmp) / f"pr-{n}.zip"
            dest = out / f"pr-{n}"
            try:
                gh_download(f"repos/{repo()}/actions/artifacts/{int(art['id'])}/zip", z)
                with zipfile.ZipFile(z) as zz:
                    size = sum(i.file_size for i in zz.infolist())
                if size > left:
                    skipped.append({"pr": n, "reason": "budget"})
                    z.unlink()
                    continue
                shutil.rmtree(dest, ignore_errors=True)
                got = extract_site(z, dest, skip_previews=False, max_bytes=min(left, MAX_ARTIFACT_MB * MB))
            except (PreviewError, OSError, tarfile.TarError, zipfile.BadZipFile) as e:
                # one bad artifact (refused, malformed, a failed download) skips that pull request, never the others
                shutil.rmtree(dest, ignore_errors=True)
                print(f"pr-{n}: refused: {type(e).__name__}: {str(e)[:200]}", file=sys.stderr)
                skipped.append({"pr": n, "reason": "artifact refused"})
                z.unlink(missing_ok=True)
                continue
            z.unlink()
            used += size  # the tar's size: a little more than the files it holds
            previews.append(preview_entry(pr, run, got))
            print(f"pr-{n}: CI run {run['id']} ({str(run.get('head_sha', ''))[:12]}), {got // MB} MB")
    previews.sort(key=lambda p: p["pr"])
    skipped.sort(key=lambda p: p["pr"])
    manifest = {"previews": previews, "skipped": skipped, "total_mb": TOTAL_MB}
    text = json.dumps(manifest, indent=1) + "\n"
    Path(a.manifest).write_text(text)
    (out / MANIFEST).write_text(text)
    write_output("manifest", json.dumps(manifest, separators=(",", ":")))
    print(f"{len(previews)} previews ({used // MB} MB), {len(skipped)} skipped")
    return 0


def write_output(name: str, value: str) -> None:
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a") as f:
            f.write(f"{name}={value}\n")


# ---- comments


def comment_body(status: str, url: str, entry: dict | None = None) -> str:
    """The whole comment for one pull request. Only numbers, commit hashes and URLs built here: nothing quoted."""
    repo_url = f"https://github.com/{repo()}"
    if status == "live":
        n, sha, run = int(entry["pr"]), entry.get("sha", ""), int(entry["run_id"])
        link = f"{url}pr-{n}/"
        made = f"from commit {sha[:12]} " if SHA.match(sha) else ""
        return (
            f"{MARKER}\n**Preview:** {link}\n\n"
            f"Built {made}by [CI run {run}]({repo_url}/actions/runs/{run}) (this pull request merged into its base). It is "
            "updated after each push that passes CI and removed when the pull request is closed.\n\n"
            "The preview shares the live site's origin, so it shares its browser storage and Python approvals "
            "(docs/dev/DEPLOY.md, PR previews; a separate origin is #68)."
        )
    if status == "budget":
        return (
            f"{MARKER}\n**Preview not deployed:** the Pages site is limited to 1 GB, and the previews of more recently built pull "
            "requests fill it. It is deployed when space frees up (a pull request closes) or after the next push that passes CI."
        )
    if status == "missing":
        return (
            f"{MARKER}\n**Preview not deployed:** no successful CI run of this pull request has a site artifact (they are kept for "
            "90 days). It is deployed again after the next push that passes CI."
        )
    if status == "refused":
        return f"{MARKER}\n**Preview not deployed:** its site artifact was refused (see the PR previews run's log)."
    if status == "removed":
        return f"{MARKER}\n**Preview removed:** this pull request is closed, so its preview is no longer deployed."
    raise ValueError(status)


def upsert_comment(pr: int, body: str, *, create: bool) -> str:
    comments = gh_json(f"repos/{repo()}/issues/{int(pr)}/comments?per_page=100", paginate=True)
    mine = [c for c in comments if (c.get("user") or {}).get("login") == COMMENTER and str(c.get("body", "")).startswith(MARKER)]
    if mine:
        if mine[0].get("body") == body:
            return "unchanged"
        gh_json(f"repos/{repo()}/issues/comments/{int(mine[0]['id'])}", method="PATCH", body={"body": body})
        return "edited"
    if not create:
        return "none"
    gh_json(f"repos/{repo()}/issues/{int(pr)}/comments", method="POST", body={"body": body})
    return "created"


def recently_closed(now: dt.datetime | None = None) -> list[int]:
    now = now or dt.datetime.now(dt.timezone.utc)
    prs = gh_json(f"repos/{repo()}/pulls?state=closed&sort=updated&direction=desc&per_page=50")
    out = []
    for p in prs:
        closed = p.get("closed_at")
        if not closed or not same_repo((p.get("head") or {}).get("repo")):
            continue
        if now - dt.datetime.fromisoformat(closed.replace("Z", "+00:00")) <= dt.timedelta(days=CLOSED_DAYS):
            out.append(int(p["number"]))
    return out


def cmd_comment(a) -> int:
    manifest = json.loads(Path(a.manifest).read_text())
    url = a.url if a.url.endswith("/") else a.url + "/"
    # Pages reports http:// for a custom domain inherited from the owner's site while "Enforce HTTPS" is off; the site is
    # still served over https, and the comments link there
    if url.startswith("http://"):
        url = "https://" + url[len("http://"):]
    if not re.fullmatch(r"https://[A-Za-z0-9.-]+/[A-Za-z0-9._/-]*", url):
        raise PreviewError(f"unexpected page URL {url!r}")
    for e in manifest.get("previews", []):
        print(f"pr-{e['pr']}: live, comment {upsert_comment(e['pr'], comment_body('live', url, e), create=True)}")
    reasons = {"budget": ("budget", True), "artifact refused": ("refused", True), MISSING: ("missing", False)}
    for s in manifest.get("skipped", []):
        status, create = reasons.get(s.get("reason"), (None, False))
        if status:  # "missing": only a comment that says live is corrected; a pull request whose CI fails says so itself
            print(f"pr-{s['pr']}: {status}, comment {upsert_comment(s['pr'], comment_body(status, url), create=create)}")
    for n in recently_closed():
        print(f"pr-{n}: closed, comment {upsert_comment(n, comment_body('removed', url), create=False)}")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("production")
    s.add_argument("--out", required=True)
    s = sub.add_parser("previews")
    s.add_argument("--out", required=True)
    s.add_argument("--manifest", required=True)
    s = sub.add_parser("comment")
    s.add_argument("--manifest", required=True)
    s.add_argument("--url", required=True)
    a = p.parse_args(argv)
    try:
        return {"production": cmd_production, "previews": cmd_previews, "comment": cmd_comment}[a.cmd](a)
    except PreviewError as e:
        print(f"pr_previews: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
