"""Pull request previews on GitHub Pages (.github/workflows/pr-preview.yml, ci.yml; docs/dev/DEPLOY.md, "PR previews").

Pages serves one artifact per deployment, so every deployment holds the production site at the root, the sandbox (the branch
``staging``, if there is one; #377) under ``staging/`` and every live preview under ``pr-<n>/``. Nothing stores the previews:
each deployment collects them again from the ``site`` artifacts that CI uploaded, so a closed pull request drops out at the
next deployment and no workflow writes to the repository. The runtimes (Pyodide, ONNX Runtime) are most of a preview. Where
the live site of the same deployment has the same files, the preview loads them from there and holds no copy (#378).

    pr_previews.py production --out SITE
        The newest CI run on main (push or Run workflow) that published: its `site` artifact, extracted into SITE
        without staging/, pr-<n>/ and pr-previews.json (one from before #443 has them). Writes the run's number as the step output `main_run`.
    pr_previews.py previews --out FOLDER --manifest FILE [--live PAGE_URL]
        For each open pull request from a branch of this repository (not a fork, not a bot's) that changes more than
        texts (docs/, README.md): the newest successful CI run for it, its `site` artifact extracted into FOLDER/pr-<n>/. Those
        marked ready come first, then drafts, each the newest first. Before them the sandbox, into FOLDER/staging/: the newest
        successful CI run on the branch `staging` that has its copy. Writes the manifest, also as FOLDER/pr-previews.json.
        With --live (main, right before it publishes; #443) they are compared with those that the live site lists: when one that
        should be there is missing, all are collected again, up to three times in all.
    pr_previews.py place --previews FOLDER --site SITE --manifest FILE
        Moves the sandbox and these previews into the finished SITE, in that order, while the whole site stays within the size budget (Pages
        publishes at most 1 GB). A runtime of which SITE holds the same files is left out, and the preview's vendor/runtime.js
        then points to SITE's copy. Writes the manifest (also as SITE/pr-previews.json, and as the step output `manifest`).
        If anything goes wrong, SITE is left without previews.
    pr_previews.py comment --manifest FILE --url PAGE_URL
        One comment per pull request, edited in place: the preview's link, "not deployed" when it did not fit the budget,
        and "removed" on pull requests closed in the last two weeks.
    pr_previews.py deployments --manifest FILE --url PAGE_URL
        Every preview that is online as a GitHub deployment of its commit (environment "preview"), so that the pull request shows
        "View deployment", and the others in that environment as inactive (#505). Lists all previews in the run's summary. It asks
        for no new deployment while the commit stays the same, and deletes those that ended more than 30 days ago. A call that GitHub refuses is a warning, never a failure.

Every artifact is a zip holding artifact.tar (actions/upload-pages-artifact). Its sizes are checked before anything is
extracted, and only regular files and directories with relative paths, no "..", are extracted. Inputs from the GitHub API
are used only as numbers, commit hashes and the repository's own names; comments never quote a title, branch or page
content. Talks to GitHub through `gh api` (GH_TOKEN, GH_REPO). Standard library only.
"""

from __future__ import annotations

import argparse
import datetime as dt
import filecmp
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

WORKFLOW = "ci.yml"  # the CI workflow whose `site` artifact is the site
ARTIFACT = "site"  # not github-pages: GitHub seems to keep only about 50 artifacts of that name (#377)
OLD_ARTIFACT = "github-pages"  # its name until December 2026; can go once main and every open pull request have had a CI run since
DEPLOY_JOB, DEPLOY_STEP = "Deploy to GitHub Pages", "Deploy the github-pages artifact"  # of ci.yml: what puts main's site online
ENVIRONMENT = "preview"  # one for all pull requests, so that the repository's list of environments stays short
SITES = ("https://sensein.group/allineate/", "https://sensein.github.io/allineate/")  # the live site's addresses: links go nowhere else
TASK = "preview:pr-"  # and the number: the `task` of a deployment says whose it is
MANIFEST = "pr-previews.json"  # kept at the site root: which previews a deployment holds
MARKER = "<!-- allineate-pr-preview -->"  # the first line of the one comment this script keeps per pull request
COMMENTER = "github-actions[bot]"
SANDBOX = "staging"  # a branch, and the folder its site has in a deployment
NESTED_DIR = re.compile(rf"^(?:pr-\d+|{SANDBOX})$")  # the sites under the live one, as in packages/core/src/nested-site.ts
RUNTIME_DIR = re.compile(r"^vendor/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/$")
SHA = re.compile(r"^[0-9a-f]{40}$")
MB = 1 << 20
TOTAL_MB = int(os.environ.get("PR_PREVIEW_TOTAL_MB", "950"))  # the whole deployment; Pages publishes at most 1 GB
RESERVE_MB = int(os.environ.get("PR_PREVIEW_RESERVE_MB", "200"))  # kept for the production site (62 MB in Dec 2026)
MAX_ARTIFACT_MB = 400  # one site, zipped or as a tar
LIST_BYTES = 1 << 20  # the live site's pr-previews.json
MAX_FILES = 20000  # members of one site's tar
ENDED_DAYS, DELETED_PER_RUN = 30, 50  # a deployment that ended so long ago is deleted, else the list only grows
CLOSED_DAYS = 14  # how far back "removed" comments are written
MISSING = "no successful CI run with a site artifact"
REFUSED, UNFETCHED = "artifact refused", "could not be fetched"  # by the checks here; from GitHub
NO_SITE = "changes only texts that are not on the site"
TRIES, WAIT_S, LAST_TRY_S = 3, 10, 200  # collecting again for a missing preview (#443); none starts later than this
TEXTS = re.compile(r"^(docs/.+|[^/]+\.md)$")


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
    """The run's copy of the site, if it has one that has not expired; with `until`, only one that was there by then."""
    for name in (ARTIFACT, OLD_ARTIFACT):
        arts = gh_json(f"repos/{repo()}/actions/runs/{int(run_id)}/artifacts?name={name}&per_page=10")["artifacts"]
        arts = [a for a in arts if a.get("name") == name and not a.get("expired") and (until is None or a["created_at"] <= until)]
        if arts:
            return max(arts, key=lambda a: a.get("created_at") or "")
    return None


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
    """Extract a site artifact (a zip holding artifact.tar) into `out`; returns the bytes extracted.

    Checks before writing anything: the zip holds artifact.tar only, and at most max_bytes; every member of the tar is a
    regular file or directory with a relative path without '..', at most MAX_FILES of them and max_bytes in all.
    skip_previews: leave out the top-level staging/ and pr-<n>/ folders and pr-previews.json (the production site's copy of them)."""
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
            if rel and (top == MANIFEST or (NESTED_DIR.match(top) and skip_previews)):
                continue
            if rel and NESTED_DIR.match(top):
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


# ---- production


def on_branch(sha: str, branch: str) -> bool:
    """The commit is on the branch: the branch is the commit itself or ahead of it (a tag of that name elsewhere is not)."""
    if not SHA.fullmatch(str(sha)):
        return False
    return gh_json(f"repos/{repo()}/compare/{sha}...{branch}").get("status") in ("identical", "ahead")


def branch_runs(branch: str, only: str = "") -> list[dict]:
    """The CI runs on a branch of this repository (push or Run workflow, never a pull request's), the newest first."""
    runs = gh_json(f"repos/{repo()}/actions/workflows/{WORKFLOW}/runs?branch={branch}{only}&per_page=100")["workflow_runs"]
    runs = [r for r in runs if r.get("event") in ("push", "workflow_dispatch") and r.get("head_branch") == branch and same_repo(r.get("head_repository"))]
    return sorted(runs, key=lambda r: int(r["id"]), reverse=True)


def published(run_id: int) -> str | None:
    """When the run last put its site online, in any of its attempts (a run that is run again is not `success` until it ends)."""
    jobs = gh_json(f"repos/{repo()}/actions/runs/{int(run_id)}/jobs?filter=all&per_page=100", paginate=True)
    steps = [s for j in jobs if j.get("name") == DEPLOY_JOB for s in j.get("steps") or []]
    return max((s["completed_at"] for s in steps if s.get("name") == DEPLOY_STEP and s.get("conclusion") == "success"), default=None)


def latest_main_run() -> dict:
    """The newest CI run on main (push or Run workflow) that published and whose commit is on main's history. The deploy jobs
    of pr-preview.yml and ci.yml ask by the same rule whether a newer one is online by now."""
    for r in branch_runs("main"):
        when = published(r["id"])
        if not when:
            continue
        if on_branch(r.get("head_sha", ""), "main"):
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
        # one from before #443 also carries the previews of its day: the whole deployment's limit applies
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
    return {"pr": int(pr["number"]), "sha": sha if SHA.fullmatch(sha) else "", "run_id": int(run["id"]), "bytes": int(nbytes)}


def only_texts(pr: int) -> bool:
    """The pull request changes only docs/ and Markdown files next to it (README.md, CONTRIBUTING.md): nothing of the site."""
    files = gh_json(f"repos/{repo()}/pulls/{int(pr)}/files?per_page=100", paginate=True)
    names = [n for f in files for n in (f.get("filename"), f.get("previous_filename")) if n]
    return bool(names) and all(TEXTS.match(n) for n in names)


SHORT_NAME = 100  # bytes: a longer name does not fit in the header of a tar entry


def tar_names(folder: Path, at: str) -> dict[Path, str]:
    """A folder and all it holds, each with its name in a tar that has the folder as `at`."""
    return {folder: f"{at}/"} | {f: f"{at}/{f.relative_to(folder).as_posix()}{'/' if f.is_dir() else ''}" for f in folder.rglob("*")}


def tar_bytes(folder: Path, at: str = ".", linked=()) -> int:
    """What a folder takes in a tar, as GNU tar writes it: a header of 512 bytes for each file and folder, a file's content in
    blocks of 512, and for a long name one more header and the name in such blocks. `linked`: files the tar has already."""
    def blocks(n: int) -> int:
        return -(-n // 512) * 512

    total = 0
    for f, name in tar_names(folder, at).items():
        n = len(os.fsencode(name))
        total += 512 + (512 + blocks(n + 1) if n > SHORT_NAME else 0) + (0 if f.is_dir() or f in linked else blocks(f.stat().st_size))
    return total


def link_same(folder: Path, seen: dict, room: int) -> int | None:
    """Every file that an earlier preview holds too (`seen`: size and SHA-256 -> file) becomes a hard link to that one, so a
    runtime all previews carry is on disk once. Returns what the preview adds to a tar of them all, or None, with nothing
    changed, if it is more than `room`."""
    at = f"./{folder.name}"
    # not those with a long name: a tar repeats it for each link
    short = [f for f, name in tar_names(folder, at).items() if f.is_file() and len(os.fsencode(name)) <= SHORT_NAME]
    files = {f: (f.stat().st_size, hashlib.sha256(f.read_bytes()).digest()) for f in short}
    linked = {f: seen[key] for f, key in files.items() if key in seen}
    added = tar_bytes(folder, at, linked)
    if added > room:
        return None
    for f, first in linked.items():
        f.unlink()
        os.link(first, f)
    seen.update({key: f for f, key in files.items() if f not in linked})
    return added


def fetch_copy(art: dict, dest: Path, seen: dict, room: int) -> tuple[int, int | None] | str:
    """A stored copy of a site into `dest`. Returns its bytes and what it adds (link_same), or why it cannot be used: one bad
    copy (refused, malformed, a failed download) is left out, and never stops the others."""
    why = UNFETCHED
    with tempfile.TemporaryDirectory() as tmp:
        try:
            gh_download(f"repos/{repo()}/actions/artifacts/{int(art['id'])}/zip", Path(tmp) / "site.zip")
            why = REFUSED
            return extract_site(Path(tmp) / "site.zip", dest, skip_previews=False), link_same(dest, seen, room)
        except Exception as e:  # noqa: BLE001  whatever an artifact makes zipfile, zlib or tarfile raise
            shutil.rmtree(dest, ignore_errors=True)
            print(f"{dest.name}: {why}: {type(e).__name__}: {str(e)[:200]}", file=sys.stderr)
            if why == UNFETCHED or not isinstance(e, PreviewError):  # no check of this script: a damaged copy, or a fault here
                print(f"::warning title=Preview left out::{dest.name}: {why}, {type(e).__name__}, see the log", file=sys.stderr)
            return why


def sandbox_exists() -> bool:
    refs = gh_json(f"repos/{repo()}/git/matching-refs/heads/{SANDBOX}")  # an empty list, not an error, when there is none
    return f"refs/heads/{SANDBOX}" in [r["ref"] for r in refs]


def collect_sandbox(out: Path, seen: dict) -> tuple[dict, int] | None:
    """The sandbox into `out`/staging/: the newest successful CI run on the branch whose commit is still on it. If its copy is
    missing or cannot be used, the one before, up to five. Returns its entry in the manifest and what it adds; None without the
    branch."""
    if not sandbox_exists():
        return None
    found = False
    for run in branch_runs(SANDBOX, "&status=success")[:5]:
        if not on_branch(run.get("head_sha", ""), SANDBOX):
            continue
        found, art = True, site_artifact(run["id"])
        copy = fetch_copy(art, out / SANDBOX, seen, TOTAL_MB * MB) if art else MISSING
        if not isinstance(copy, str) and copy[1] is not None:
            got, added = copy
            print(f"{SANDBOX}: CI run {run['id']} ({run['head_sha'][:12]}), {got // MB} MB, {added // MB} MB of it new")
            return {"sha": run["head_sha"], "run_id": int(run["id"]), "bytes": got}, added
        shutil.rmtree(out / SANDBOX, ignore_errors=True)  # nothing of a copy that is too large
        print(f"{SANDBOX}: CI run {run['id']} has no copy that can be used", file=sys.stderr)
    if found:
        print("::warning title=No sandbox::none of its newest copies can be used: Run workflow (CI, branch staging) makes a new one", file=sys.stderr)
    return None


def collect(out: Path) -> dict:
    """The sandbox and the previews into `out`, which then always holds the manifest, even when there is no preview. Returns it."""
    out.mkdir(parents=True, exist_ok=True)
    found, skipped, built, seen = [], [], 0, {}
    sandbox, used = collect_sandbox(out, seen) or (None, 0)
    for pr in open_prs():
        if only_texts(pr["number"]):
            skipped.append({"pr": int(pr["number"]), "reason": NO_SITE})
            continue
        run = latest_pr_run(pr)
        built += bool(run)
        art = site_artifact(run["id"]) if run else None
        if not art:
            skipped.append({"pr": int(pr["number"]), "reason": MISSING})
            continue
        found.append((run.get("updated_at") or "", pr, run, art))
    found.sort(key=lambda x: x[0], reverse=True)  # the most recently built first,
    found.sort(key=lambda x: bool(x[1].get("draft")))  # and pull requests marked ready before drafts
    previews = []
    for _, pr, run, art in found:
        n = int(pr["number"])
        copy = fetch_copy(art, out / f"pr-{n}", seen, TOTAL_MB * MB - used)
        if isinstance(copy, str):
            skipped.append({"pr": n, "reason": copy})
            continue
        got, added = copy
        if added is None:  # more than a whole deployment holds, whatever the live site shares
            shutil.rmtree(out / f"pr-{n}")
            skipped.append({"pr": n, "reason": "budget"})
            continue
        used += added
        previews.append(preview_entry(pr, run, got))
        print(f"pr-{n}: CI run {run['id']} ({str(run.get('head_sha', ''))[:12]}), {got // MB} MB, {added // MB} MB of it new")
    if built and not previews:
        print(f"::warning title=No previews::none could be collected, although CI has passed for {built} of the pull requests", file=sys.stderr)
    manifest = {"previews": previews, "skipped": skipped, "total_mb": TOTAL_MB}
    manifest |= {SANDBOX: sandbox} if sandbox else {}
    write_manifest(manifest, out)
    print(f"{len(previews)} previews collected, {len(skipped)} skipped")
    return manifest


def live_list(url: str) -> dict[str, int]:
    """What the live site says it holds (its pr-previews.json): folder -> the CI run it is from. A public page, asked without
    a token; seconds after a deployment GitHub already serves the new one. Empty if it cannot be read: then nothing is compared."""
    try:
        with urllib.request.urlopen(url + MANIFEST, timeout=20) as f:  # noqa: S310  an https address from the workflow
            live = json.loads(f.read(LIST_BYTES))
        runs = {f"pr-{int(p['pr'])}": int(p["run_id"]) for p in live["previews"]}
        return runs | ({SANDBOX: int(live[SANDBOX]["run_id"])} if SANDBOX in live else {})
    except Exception as e:  # noqa: BLE001  whatever the network or the text make it raise
        why = " ".join(f"{type(e).__name__}: {str(e)[:200]}".split())
        print(f"::warning title=Previews not compared::the live site's list cannot be read, nothing is compared: {why}", file=sys.stderr)
        return {}


def still_open(pr: int) -> bool:
    """Asked for one pull request, because GitHub's list of the open ones can lack it. Without an answer it counts as open."""
    try:
        return gh_json(f"repos/{repo()}/pulls/{pr}")["state"] != "closed"
    except Exception as e:  # noqa: BLE001  whatever the network or the answer make it raise
        print(f"pr-{pr}: open or closed? {type(e).__name__}: {str(e)[:200]}", file=sys.stderr)
        return True


def missing(live: dict[str, int], manifest: dict) -> list[str]:
    """What the live site holds and a deployment with `manifest` would take away or set back to an older run. Not what is gone
    on purpose: the pull request is closed, or skipped because it has no space or only texts, or the sandbox has no branch."""
    got = {f"pr-{p['pr']}": p["run_id"] for p in manifest["previews"]}
    got |= {f"pr-{s['pr']}": 0 for s in manifest["skipped"] if s["reason"] not in ("budget", NO_SITE)}
    listed = {f"pr-{p['pr']}" for p in manifest["previews"] + manifest["skipped"]}
    got |= {name: 0 for name in live if name != SANDBOX and name not in listed and still_open(int(name[3:]))}
    if SANDBOX in live and sandbox_exists():
        got[SANDBOX] = manifest.get(SANDBOX, {}).get("run_id", 0)
    return [name for name, run in live.items() if name in got and got[name] < run]


def collect_all_live(out: Path, url: str) -> dict:
    """collect(), and again while one that the live site holds is missing (GitHub's lists can be behind, a download can fail).
    The try with the fewest missing counts. In the end main goes on without them, and pr-preview.yml brings them back."""
    start, best = time.monotonic(), None
    for i in range(TRIES):
        if i:
            if time.monotonic() - start > LAST_TRY_S:
                break
            time.sleep(WAIT_S)
        folder = out.with_name(f"{out.name}-{i + 1}")
        try:
            manifest = collect(folder)
            lost = missing(live_list(url), manifest)  # asked last: what was published while this collected is on it
        except Exception as e:  # noqa: BLE001  one answer of GitHub that is missing must not cost every preview
            print(f"try {i + 1}: {type(e).__name__}: {str(e)[:300]}", file=sys.stderr)
            shutil.rmtree(folder, ignore_errors=True)
            continue
        print(f"try {i + 1}: " + (f"on the live site, but missing here: {', '.join(lost)}" if lost else "nothing of the live site is missing"))
        if best is None or len(lost) < len(best[2]):
            if best:
                shutil.rmtree(best[0])
            best = folder, manifest, lost
        else:
            shutil.rmtree(folder)
        if not lost:
            break
    if best is None:
        raise PreviewError("the previews could not be collected")
    folder, manifest, lost = best
    if lost:
        print(f"::warning title=Previews missing::{', '.join(lost)}: on the live site, but not collected again. The next run of PR previews brings them back", file=sys.stderr)
    folder.rename(out)
    return manifest


def cmd_previews(a) -> int:
    out = Path(a.out)
    write_manifest(collect_all_live(out, page_url(a.live)) if a.live else collect(out), out, a.manifest)
    return 0


def write_manifest(manifest: dict, folder: Path, *others: str) -> None:
    text = json.dumps(manifest, indent=1) + "\n"
    for f in (folder / MANIFEST, *map(Path, others)):
        f.write_text(text)


# ---- into the site: what the live site has too is loaded from there

RUNTIME_JS = "runtime.js"  # packages/app/site/vendor/runtime.js: every address of a runtime comes from its runtimeDir() and runtimeUrl()
OWN_JS = "runtime.own.js"  # a preview's own runtime.js, when the one below takes its place
SHARED_JS = """// Written by scripts/pr_previews.py when this preview was deployed. The runtimes named here are, byte for byte, the ones the
// live site serves at the same address, so this preview has no copy and loads the live site's. All else is in %(own)s.
import * as own from './%(own)s';
export * from './%(own)s';
const SHARED = %(shared)s;
const shared = (rt) => SHARED.includes(own.runtimeDir(rt));
export const runtimeDir = (rt) => (shared(rt) ? '../' : '') + own.runtimeDir(rt);
export const runtimeUrl = (rt) => (shared(rt) ? new URL('../../' + own.runtimeDir(rt), import.meta.url).href : own.runtimeUrl(rt));
"""


def same_folder(a: Path, b: Path) -> bool:
    """The two folders hold the same files, byte for byte."""
    if not (a.is_dir() and b.is_dir()):
        return False
    names = [sorted(str(f.relative_to(d)) for f in d.rglob("*") if not f.is_dir()) for d in (a, b)]
    return names[0] == names[1] and all(filecmp.cmp(a / n, b / n, shallow=False) for n in names[0])


def share_runtimes(site: Path, preview: Path) -> list[str]:
    """Take out of a preview each runtime (vendor/<name>/<version>/) of which the site at the root holds the same files, and
    let the preview load it from there. A runtime with any difference stays, whole. Writes in the preview only."""
    js, own = preview / "vendor" / RUNTIME_JS, preview / "vendor" / OWN_JS
    text = js.read_text(errors="replace") if js.is_file() else ""
    if own.exists() or not all(f"export const {name} = " in text for name in ("runtimeDir", "runtimeUrl")):
        return []  # its page could not be told: it keeps its copies
    dirs = sorted(d.relative_to(preview).as_posix() + "/" for d in preview.glob("vendor/*/*") if d.is_dir())
    shared = [d for d in dirs if RUNTIME_DIR.match(d) and same_folder(preview / d, site / d)]
    if shared:
        js.rename(own)
        js.write_text(SHARED_JS % {"own": OWN_JS, "shared": json.dumps(shared)})
        for d in shared:
            shutil.rmtree(preview / d)
    return shared


def own_files(folder: Path) -> None:
    """Undo link_same: a deployment holds no links (Pages takes none, and extract_site refuses them when it reads main's site)."""
    for f in folder.rglob("*"):
        if f.is_file() and f.stat().st_nlink > 1:
            data = f.read_bytes()
            f.unlink()
            f.write_bytes(data)


def cmd_place(a) -> int:
    site, previews = Path(a.site), Path(a.previews)
    try:
        manifest = json.loads((previews / MANIFEST).read_text())
        left = TOTAL_MB * MB - max(tar_bytes(site), RESERVE_MB * MB)
        placed, skipped = [], list(manifest["skipped"])
        sites = [(SANDBOX, manifest.pop(SANDBOX))] if SANDBOX in manifest else []
        for name, p in sites + [(f"pr-{int(p['pr'])}", p) for p in manifest["previews"]]:  # in the order in which they get the space
            source = previews / name
            shared = share_runtimes(site, source)
            size = tar_bytes(source, f"./{name}")
            if size > left:
                print(f"{name}: {size // MB} MB, no space left")
                if name == SANDBOX:
                    print(f"::warning title=No sandbox::it takes {size // MB} MB, and there is room for {left // MB} MB", file=sys.stderr)
                else:
                    skipped.append({"pr": int(p["pr"]), "reason": "budget"})
                continue
            own_files(source)
            source.rename(site / name)
            left -= size
            p = {**p, "bytes": size, "shared": shared}
            if name == SANDBOX:
                manifest[SANDBOX] = p
            else:
                placed.append(p)
            print(f"{name}: {size // MB} MB, from the live site: {', '.join(shared) or 'nothing'}")
        manifest.update(previews=sorted(placed, key=lambda p: p["pr"]), skipped=sorted(skipped, key=lambda p: p["pr"]))
        write_manifest(manifest, site, a.manifest)
    except Exception:  # the live site goes on without previews, never with half of one
        for d in site.iterdir():
            if NESTED_DIR.match(d.name):
                shutil.rmtree(d)
        (site / MANIFEST).unlink(missing_ok=True)
        raise
    write_output("manifest", json.dumps(manifest, separators=(",", ":")))
    print(f"{len(placed)} previews placed, {len(skipped)} skipped, {left // MB} MB left")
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
        made = f"from commit {sha[:12]} " if SHA.fullmatch(sha) else ""
        return (
            f"{MARKER}\n**Preview:** {link}\n\n"
            f"Built {made}by [CI run {run}]({repo_url}/actions/runs/{run}) (this pull request merged into its base). It is "
            "updated after each push that passes CI and removed when the pull request is closed.\n\n"
            "Drafts and settings in the preview are separate from the live site's. Its code could still read what the live site keeps "
            "in the browser, because both have the same address (docs/dev/DEPLOY.md, PR previews; #68)."
        )
    if status == "budget":
        return (
            f"{MARKER}\n**Preview not deployed:** the Pages site is limited to 1 GB, and the previews of other pull requests fill it "
            "(those marked ready come first, then the most recently built). It is deployed when space frees up."
        )
    if status == "texts":
        return f"{MARKER}\n**No preview:** this pull request changes only texts that are not on the site (docs/, README.md and the like)."
    if status == "missing":
        return (
            f"{MARKER}\n**Preview not deployed:** no successful CI run of this pull request has a site artifact (they are kept for "
            "90 days). It is deployed again after the next push that passes CI."
        )
    if status == "unfetched":
        return f"{MARKER}\n**Preview not deployed:** its site artifact could not be fetched from GitHub. The next deployment tries again."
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


def page_url(url: str) -> str:
    """The address of the live site, with a slash at the end."""
    url = url if url.endswith("/") else url + "/"
    # Pages reports http:// for a custom domain inherited from the owner's site while "Enforce HTTPS" is off; the site is
    # still served over https, and the comments link there
    if url.startswith("http://"):
        url = "https://" + url[len("http://"):]
    if not re.fullmatch(r"https://[A-Za-z0-9.-]+/[A-Za-z0-9._/-]*", url):
        raise PreviewError(f"unexpected page URL {url!r}")
    return url


def link_url(url: str) -> str:
    """The same for the links that are written on GitHub: only the live site's own addresses."""
    if (url := page_url(url)) not in SITES:
        raise PreviewError(f"not the live site: {url!r}")
    return url


def cmd_comment(a) -> int:
    manifest, url = json.loads(Path(a.manifest).read_text()), link_url(a.url)
    for e in manifest.get("previews", []):
        print(f"pr-{e['pr']}: live, comment {upsert_comment(e['pr'], comment_body('live', url, e), create=True)}")
    reasons = {"budget": ("budget", True), REFUSED: ("refused", True), UNFETCHED: ("unfetched", True), MISSING: ("missing", False), NO_SITE: ("texts", False)}
    for s in manifest.get("skipped", []):
        status, create = reasons.get(s.get("reason"), (None, False))
        if status:  # "missing", "texts": only an earlier comment is corrected; a pull request whose CI fails says so itself
            print(f"pr-{s['pr']}: {status}, comment {upsert_comment(s['pr'], comment_body(status, url), create=create)}")
    for n in recently_closed():
        print(f"pr-{n}: closed, comment {upsert_comment(n, comment_body('removed', url), create=False)}")
    return 0


# ---- deployments (#505)

DEPLOYMENTS = """query($owner: String!, $name: String!, $environment: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    deployments(environments: [$environment], first: 100, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { databaseId task commitOid latestStatus { state environmentUrl createdAt } }
    }
  }
}"""
SKIPPED = {
    "budget": "not deployed: no space left, the Pages site is limited to 1 GB",
    REFUSED: "not deployed: its site artifact was refused (see this run's log)",
    UNFETCHED: "not deployed: its site artifact could not be fetched; the next deployment tries again",
    MISSING: "not deployed: no successful CI run with a site artifact",
    NO_SITE: "no preview: changes only texts that are not on the site",
}


def summary(manifest: dict, url: str) -> str:
    """The list for the run's summary. Only numbers, commit hashes, addresses built here and the reasons above."""
    repo_url = f"https://github.com/{repo()}"
    lines = ["### Previews of the pull requests", "", "| Pull request | Preview | Commit |", "| --- | --- | --- |"]
    rows = {}
    for e in manifest.get("previews", []):
        n, sha = int(e["pr"]), str(e.get("sha", ""))
        rows[n] = f"{url}pr-{n}/ | {f'[{sha[:12]}]({repo_url}/commit/{sha})' if SHA.fullmatch(sha) else ''}"
    for s in manifest.get("skipped", []):
        rows[int(s["pr"])] = f"{SKIPPED.get(s.get('reason'), 'not deployed')} | "
    lines += [f"| [#{n}]({repo_url}/pull/{n}) | {rows[n]} |" for n in sorted(rows, reverse=True)]
    return "\n".join(lines if rows else [lines[0], "", "None: no open pull request has one."]) + "\n"


def known_deployments() -> list[dict]:
    """The deployments of the previews, the newest first, with their latest status (REST would need one more call for each)."""
    owner, name = repo().split("/")
    out, after = [], None
    while True:
        variables = {"owner": owner, "name": name, "environment": ENVIRONMENT, "after": after}
        page = gh_json("graphql", method="POST", body={"query": DEPLOYMENTS, "variables": variables})["data"]["repository"]["deployments"]
        out += [d for d in page["nodes"] if re.fullmatch(re.escape(TASK) + r"\d+", d.get("task") or "")]
        if not page["pageInfo"]["hasNextPage"]:
            return out
        after = page["pageInfo"]["endCursor"]


def cmd_deployments(a) -> int:
    manifest, url = json.loads(Path(a.manifest).read_text()), link_url(a.url)
    text = summary(manifest, url)
    print(text)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(text)
    refused = []

    def ask(path: str, body: dict | None, method: str = "POST") -> dict | None:
        try:
            return gh_json(f"repos/{repo()}/deployments{path}", method=method, body=body) or {}
        except (PreviewError, ValueError) as e:  # ValueError: the answer is not JSON
            refused.append(" ".join(str(e).split()))
            print(refused[-1], file=sys.stderr)
            return None

    try:
        known = known_deployments()
    except (PreviewError, ValueError, KeyError, TypeError) as e:  # without the list a new one could be the second of the same commit
        print(f"::warning title=No deployments::GitHub did not list the deployments of the previews: {' '.join(str(e).split())}")
        return 0
    status = lambda d: (d.get("latestStatus") or {}).get("state")  # noqa: E731
    log = {"log_url": f"https://github.com/{repo()}/actions/runs/{int(os.environ['GITHUB_RUN_ID'])}"} if os.environ.get("GITHUB_RUN_ID") else {}
    online = set()  # the deployments of what is online now
    for e in manifest.get("previews", []):
        n, sha, address = int(e["pr"]), str(e.get("sha", "")), f"{url}pr-{int(e['pr'])}/"
        if not SHA.fullmatch(sha):
            continue
        same = [d for d in known if d["task"] == f"{TASK}{n}" and d["commitOid"] == sha]
        there = next((d for d in same if status(d) == "SUCCESS" and d["latestStatus"].get("environmentUrl") == address), None)
        if there:
            online.add(there["databaseId"])
            print(f"pr-{n}: deployment unchanged")
            continue
        half = next((d["databaseId"] for d in same if status(d) is None), None)  # made by an earlier run, whose next call was refused
        # no merge of main into the commit, and no wait for checks: it is online already, and its CI has passed
        made = {"id": half} if half else ask("", {
            "ref": sha, "task": f"{TASK}{n}", "environment": ENVIRONMENT, "auto_merge": False, "required_contexts": [],
            "transient_environment": True, "production_environment": False, "description": f"Preview of pull request {n}"})
        if not made or "id" not in made:
            continue
        online.add(made["id"])
        # auto_inactive would also end those of the other pull requests, if GitHub ever counted them as not transient
        said = ask(f"/{int(made['id'])}/statuses", {
            "state": "success", "environment_url": address, "auto_inactive": False, "description": f"Online, from CI run {int(e['run_id'])}", **log})
        print(f"pr-{n}: {'new deployment' if said is not None else 'deployment without a status'}")
    for d in known:  # an older commit, a closed pull request, or a preview that is not online any more
        if d["databaseId"] not in online and status(d) != "INACTIVE":
            if ask(f"/{int(d['databaseId'])}/statuses", {"state": "inactive", **log}) is not None:
                print(f"{d['task'].removeprefix('preview:')}: older deployment is inactive")
    limit = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=ENDED_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    ended = [d["databaseId"] for d in reversed(known) if status(d) == "INACTIVE" and (d["latestStatus"].get("createdAt") or limit) < limit]
    gone = [i for i in ended[:DELETED_PER_RUN] if ask(f"/{int(i)}", None, "DELETE") is not None]
    if gone:
        print(f"{len(gone)} deployments that ended more than {ENDED_DAYS} days ago are deleted")
    if refused:
        print(f"::warning title=Deployments refused::GitHub refused {len(refused)} calls. The previews are online. The first answer: {refused[0]}")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("production")
    s.add_argument("--out", required=True)
    s = sub.add_parser("previews")
    s.add_argument("--out", required=True)
    s.add_argument("--manifest", required=True)
    s.add_argument("--live", help="the live site's address: collect again when a preview it holds is missing")
    s = sub.add_parser("place")
    s.add_argument("--previews", required=True)
    s.add_argument("--site", required=True)
    s.add_argument("--manifest", required=True)
    s = sub.add_parser("comment")
    s.add_argument("--manifest", required=True)
    s.add_argument("--url", required=True)
    s = sub.add_parser("deployments")
    s.add_argument("--manifest", required=True)
    s.add_argument("--url", required=True)
    a = p.parse_args(argv)
    try:
        commands = {"production": cmd_production, "previews": cmd_previews, "place": cmd_place, "comment": cmd_comment, "deployments": cmd_deployments}
        return commands[a.cmd](a)
    except PreviewError as e:
        print(f"pr_previews: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
